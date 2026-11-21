/**
 * Re-vault every existing copy with `protect_content`.
 *
 * The first vault messages were sent without protection, which meant the
 * "cleaned copy" sitting in the operator DM could still be forwarded by hand —
 * exactly what the guard is supposed to prevent. This replaces each one with a
 * protected copy of the same file and deletes the old message. The file_id is
 * reused, so nothing is re-uploaded.
 *
 * Safe to re-run: it always replaces the current message with a protected one.
 *
 *   npx tsx apps/api/prisma/reprotect-vault.ts --limit 200
 */
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();
const token = process.env.TELEGRAM_BOT_TOKEN || '';

function arg(name: string, fallback: string): string {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}

function adminIds(): number[] {
  return (process.env.TELEGRAM_ADMIN_IDS || '')
    .split(',')
    .map((value) => Number(value.trim()))
    .filter((id) => Number.isFinite(id) && id !== 0);
}

async function api(method: string, body: unknown): Promise<Response> {
  return fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

async function reachable(chatId: number): Promise<boolean> {
  try {
    const res = await api('getChat', { chat_id: chatId });
    const json = (await res.json()) as { ok: boolean };
    return json.ok === true;
  } catch {
    return false;
  }
}

async function resolveVault(): Promise<number | null> {
  const configured = (process.env.TELEGRAM_VAULT_CHAT_ID || '').trim();
  if (configured) {
    if (/^-?\d+$/.test(configured)) return Number(configured);
    const res = await api('getChat', { chat_id: configured });
    const json = (await res.json()) as { ok: boolean; result?: { id?: number } };
    if (json.ok && typeof json.result?.id === 'number') return json.result.id;
  }
  const admin = adminIds()[0];
  if (admin && (await reachable(admin))) return admin;
  return null;
}

interface Candidate {
  kind: 'course' | 'resource';
  id: string;
  label: string;
  vaultChatId: bigint | null;
  vaultMessageId: bigint | null;
  vaultFileId: string | null;
}

async function replace(candidate: Candidate, vault: number): Promise<'protected' | 'skipped' | 'failed'> {
  if (!candidate.vaultFileId) return 'skipped';
  try {
    const res = await api('sendDocument', {
      chat_id: vault,
      document: candidate.vaultFileId,
      caption: 'Syncourse vault copy',
      disable_notification: true,
      protect_content: true,
    });
    const json = (await res.json()) as {
      ok: boolean;
      result?: { message_id?: number; document?: { file_id?: string } };
      description?: string;
    };
    if (!json.ok || !json.result?.document?.file_id) {
      console.warn(`  ${candidate.label}: ${json.description ?? 'no file id'}`);
      return 'failed';
    }

    if (candidate.kind === 'course') {
      await prisma.telegramCourseLink.update({
        where: { id: candidate.id },
        data: {
          vaultChatId: BigInt(vault),
          vaultMessageId: BigInt(json.result.message_id ?? 0),
          vaultFileId: json.result.document.file_id,
          vaultedAt: new Date(),
        },
      });
    } else {
      await prisma.resourceMedia.update({
        where: { id: candidate.id },
        data: {
          vaultChatId: BigInt(vault),
          vaultMessageId: BigInt(json.result.message_id ?? 0),
          vaultFileId: json.result.document.file_id,
          vaultedAt: new Date(),
        },
      });
    }

    // Only remove the old message once the replacement exists. Never delete the
    // last copy of a file.
    if (candidate.vaultMessageId && candidate.vaultChatId) {
      await api('deleteMessage', {
        chat_id: Number(candidate.vaultChatId),
        message_id: Number(candidate.vaultMessageId),
      }).catch(() => undefined);
    }
    return 'protected';
  } catch (err) {
    console.warn(`  ${candidate.label}: ${(err as Error).message}`);
    return 'failed';
  }
}

async function main() {
  if (!token) throw new Error('TELEGRAM_BOT_TOKEN is missing');
  const vault = await resolveVault();
  if (!vault) throw new Error('No reachable vault chat: set TELEGRAM_VAULT_CHAT_ID or TELEGRAM_ADMIN_IDS');
  const limit = Math.max(1, Math.min(500, Number(arg('limit', '200')) || 200));

  const courses = await prisma.telegramCourseLink.findMany({
    where: { vaultFileId: { not: null } },
    orderBy: { vaultedAt: 'desc' },
    take: limit,
    select: {
      id: true,
      fileName: true,
      vaultChatId: true,
      vaultMessageId: true,
      vaultFileId: true,
    },
  });
  const remaining = limit - courses.length;
  const resources =
    remaining > 0
      ? await prisma.resourceMedia.findMany({
          where: { vaultFileId: { not: null } },
          orderBy: { vaultedAt: 'desc' },
          take: remaining,
          select: {
            id: true,
            fileName: true,
            vaultChatId: true,
            vaultMessageId: true,
            vaultFileId: true,
          },
        })
      : [];

  const candidates: Candidate[] = [
    ...courses.map((row) => ({ kind: 'course' as const, label: row.fileName ?? row.id, ...row })),
    ...resources.map((row) => ({ kind: 'resource' as const, label: row.fileName ?? row.id, ...row })),
  ];

  console.log(`vault ${vault} · ${candidates.length} copy/copies to protect`);
  let protectedCount = 0;
  let failed = 0;
  for (const candidate of candidates) {
    const result = await replace(candidate, vault);
    if (result === 'protected') {
      protectedCount++;
      console.log(`✓ ${candidate.label}`);
    } else if (result === 'failed') {
      failed++;
    }
  }
  console.log(`done: ${protectedCount} protected, ${failed} failed, ${candidates.length - protectedCount - failed} skipped`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());

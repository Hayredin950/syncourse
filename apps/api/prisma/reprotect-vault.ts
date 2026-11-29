/**
 * Move every old vault copy into the private forum, with `protect_content`.
 *
 * The first vault messages were sent to the operator DM without protection, so
 * they could be forwarded by hand — exactly what the guard is supposed to
 * prevent. This sends the same `file_id` to the course's shelf in the forum,
 * stores the new message, and only then deletes the old DM message. Nothing is
 * re-uploaded.
 *
 * It pages through the backlog itself, so one run finishes the whole remaining
 * set instead of needing repeated batches. Sends are paced and overlap through
 * the shared sender; see `lib/vault-send.ts`.
 *
 *   npx tsx apps/api/prisma/reprotect-vault.ts [--page 200]
 *
 * Required: DATABASE_URL, TELEGRAM_BOT_TOKEN. The vault id comes from the
 * committed `vault-config.json`.
 */
import { PrismaClient } from '@prisma/client';
import { configuredVaultChatId } from '../src/telegram/vault-config';
import { vaultSender } from './lib/vault-send';
import { courseThreadIds, resourceThreadIds } from './lib/vault-topics';

const prisma = new PrismaClient();
const token = (process.env.TELEGRAM_BOT_TOKEN || '').trim();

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

async function reachable(chatId: number): Promise<boolean> {
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/getChat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId }),
      signal: AbortSignal.timeout(30_000),
    });
    const json = (await res.json()) as { ok: boolean };
    return json.ok === true;
  } catch {
    return false;
  }
}

async function resolveVault(): Promise<number | null> {
  const configured = configuredVaultChatId();
  if (configured && (await reachable(configured))) return configured;

  const envValue = (process.env.TELEGRAM_VAULT_CHAT_ID || '').trim();
  if (envValue && /^-?\d+$/.test(envValue)) return Number(envValue);
  const admin = adminIds()[0];
  if (admin && (await reachable(admin))) return admin;
  return null;
}

interface Candidate {
  kind: 'course' | 'resource';
  id: string;
  label: string;
  oldChatId: bigint | null;
  oldMessageId: bigint | null;
  vaultFileId: string;
  threadId?: number;
}

async function main() {
  if (!token) throw new Error('TELEGRAM_BOT_TOKEN is missing');
  const vault = await resolveVault();
  if (!vault) {
    throw new Error('No vault chat configured in vault-config.json');
  }
  const page = Math.max(20, Math.min(500, Number(arg('page', '200')) || 200));
  const sender = vaultSender(token);

  // Only rows that are not already in the target forum. Moving a copy updates
  // `vaultedAt`, so ordering by it alone would re-select the same batch.
  const notInVault = {
    vaultFileId: { not: null },
    OR: [{ vaultChatId: null }, { vaultChatId: { not: BigInt(vault) } }],
  };

  let moved = 0;
  let failed = 0;

  for (let round = 1; ; round++) {
    const [courses, resources] = await Promise.all([
      prisma.telegramCourseLink.findMany({
        where: notInVault,
        orderBy: { vaultedAt: 'desc' },
        take: page,
        select: {
          id: true,
          courseId: true,
          fileName: true,
          vaultChatId: true,
          vaultMessageId: true,
          vaultFileId: true,
        },
      }),
      prisma.resourceMedia.findMany({
        where: notInVault,
        orderBy: { vaultedAt: 'desc' },
        take: page,
        select: {
          id: true,
          resourceId: true,
          fileName: true,
          vaultChatId: true,
          vaultMessageId: true,
          vaultFileId: true,
        },
      }),
    ]);

    if (!courses.length && !resources.length) break;

    const [courseTopics, resourceTopics] = await Promise.all([
      courseThreadIds(prisma, courses.map((row) => row.courseId)),
      resourceThreadIds(prisma, resources.map((row) => row.resourceId)),
    ]);

    const candidates: Candidate[] = [
      ...courses.flatMap((row) =>
        row.vaultFileId
          ? [
              {
                kind: 'course' as const,
                id: row.id,
                label: row.fileName ?? row.id,
                oldChatId: row.vaultChatId,
                oldMessageId: row.vaultMessageId,
                vaultFileId: row.vaultFileId,
                threadId: courseTopics.get(row.courseId),
              },
            ]
          : [],
      ),
      ...resources.flatMap((row) =>
        row.vaultFileId
          ? [
              {
                kind: 'resource' as const,
                id: row.id,
                label: row.fileName ?? row.id,
                oldChatId: row.vaultChatId,
                oldMessageId: row.vaultMessageId,
                vaultFileId: row.vaultFileId,
                threadId: resourceTopics.get(row.resourceId),
              },
            ]
          : [],
      ),
    ];

    console.log(
      `round ${round}: ${candidates.length} copy/copies to move (${courses.length} course, ${resources.length} resource)`,
    );

    await sender.map(candidates, async (candidate) => {
      const sent = await sender.sendDocument(
        vault,
        candidate.vaultFileId,
        candidate.threadId,
      );
      if (!sent) {
        failed++;
        console.warn(`  ${candidate.label}: not sent`);
        return;
      }

      if (candidate.kind === 'course') {
        await prisma.telegramCourseLink.update({
          where: { id: candidate.id },
          data: {
            vaultChatId: BigInt(vault),
            vaultMessageId: BigInt(sent.messageId),
            vaultThreadId: candidate.threadId ?? null,
            vaultFileId: sent.fileId,
            vaultedAt: new Date(),
          },
        });
      } else {
        await prisma.resourceMedia.update({
          where: { id: candidate.id },
          data: {
            vaultChatId: BigInt(vault),
            vaultMessageId: BigInt(sent.messageId),
            vaultThreadId: candidate.threadId ?? null,
            vaultFileId: sent.fileId,
            vaultedAt: new Date(),
          },
        });
      }

      // Only remove the old message once the replacement exists. Never delete
      // the last copy of a file.
      if (candidate.oldChatId && candidate.oldMessageId) {
        await sender.deleteMessage(
          Number(candidate.oldChatId),
          Number(candidate.oldMessageId),
        );
      }
      moved++;
      console.log(
        `✓ ${candidate.label}${candidate.threadId ? ` → topic ${candidate.threadId}` : ' → General'}`,
      );
    });

    if (courses.length < page && resources.length < page) break;
  }

  const [remainingCourses, remainingMedia] = await Promise.all([
    prisma.telegramCourseLink.count({ where: notInVault }),
    prisma.resourceMedia.count({ where: notInVault }),
  ]);
  console.log(
    `done: ${moved} moved, ${failed} failed; ${remainingCourses} course and ${remainingMedia} resource copy/copies still outside the forum`,
  );
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());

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
import { configuredVaultChatId, vaultThreadId } from '../src/telegram/vault-config';
import { vaultTopicForSlugs } from '../src/telegram/vault-plan';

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
  for (let attempt = 0; attempt < 5; attempt++) {
    const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(60_000),
    });
    if (res.status !== 429) return res;
    const json = (await res.clone().json()) as {
      parameters?: { retry_after?: number };
    };
    const wait = Math.min(60, Math.max(1, Number(json.parameters?.retry_after) || 5));
    console.log(`  ${method}: rate limited, waiting ${wait}s`);
    await new Promise((resolve) => setTimeout(resolve, wait * 1000));
  }
  return fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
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
  // The committed config is the normal source. It is written by
  // `vault-group.ts` after the private forum is created.
  const configured = configuredVaultChatId();
  if (configured && (await reachable(configured))) return configured;

  const envValue = (process.env.TELEGRAM_VAULT_CHAT_ID || '').trim();
  if (envValue) {
    if (/^-?\d+$/.test(envValue)) return Number(envValue);
    const res = await api('getChat', { chat_id: envValue });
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
  threadId?: number;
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
      ...(candidate.threadId ? { message_thread_id: candidate.threadId } : {}),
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
          vaultThreadId: candidate.threadId ?? null,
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
          vaultThreadId: candidate.threadId ?? null,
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

/** Shelf for each course, including the parent category slug. */
async function courseThreadIds(
  courseIds: string[],
): Promise<Map<string, number | undefined>> {
  const out = new Map<string, number | undefined>();
  if (!courseIds.length) return out;
  const rows = await prisma.courseCategory.findMany({
    where: { courseId: { in: courseIds } },
    select: {
      courseId: true,
      category: { select: { slug: true, parent: { select: { slug: true } } } },
    },
  });
  const courses = await prisma.course.findMany({
    where: { id: { in: courseIds } },
    select: { id: true, title: true },
  });
  const titles = new Map(courses.map((course) => [course.id, course.title]));
  const slugs = new Map<string, string[]>();
  for (const row of rows) {
    const list = slugs.get(row.courseId) ?? [];
    list.push(row.category.slug);
    if (row.category.parent?.slug) list.push(row.category.parent.slug);
    slugs.set(row.courseId, list);
  }
  for (const id of courseIds) {
    out.set(
      id,
      vaultThreadId(vaultTopicForSlugs(slugs.get(id) ?? [], titles.get(id))),
    );
  }
  return out;
}

/** Shelf for each resource, including the parent category slug. */
async function resourceThreadIds(
  resourceIds: string[],
): Promise<Map<string, number | undefined>> {
  const out = new Map<string, number | undefined>();
  if (!resourceIds.length) return out;
  const rows = await prisma.resource.findMany({
    where: { id: { in: resourceIds } },
    select: {
      id: true,
      title: true,
      category: { select: { slug: true, parent: { select: { slug: true } } } },
    },
  });
  for (const row of rows) {
    out.set(
      row.id,
      vaultThreadId(
        vaultTopicForSlugs(
          [row.category?.slug, row.category?.parent?.slug],
          row.title,
        ),
      ),
    );
  }
  for (const id of resourceIds) {
    if (!out.has(id)) out.set(id, vaultThreadId(vaultTopicForSlugs([])));
  }
  return out;
}

async function main() {
  if (!token) throw new Error('TELEGRAM_BOT_TOKEN is missing');
  const vault = await resolveVault();
  if (!vault) throw new Error('No reachable vault chat: set TELEGRAM_VAULT_CHAT_ID or TELEGRAM_ADMIN_IDS');
  const limit = Math.max(1, Math.min(500, Number(arg('limit', '200')) || 200));

  // Only rows that are not already in the target vault. Moving a copy updates
  // `vaultedAt`, so ordering by it alone would re-select the same newest batch
  // on every run and never reach the rest of the backlog.
  const notInVault = {
    vaultFileId: { not: null },
    OR: [
      { vaultChatId: null },
      { vaultChatId: { not: BigInt(vault) } },
    ],
  };

  const courses = await prisma.telegramCourseLink.findMany({
    where: notInVault,
    orderBy: { vaultedAt: 'desc' },
    take: limit,
    select: {
      id: true,
      courseId: true,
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
          where: notInVault,
          orderBy: { vaultedAt: 'desc' },
          take: remaining,
          select: {
            id: true,
            resourceId: true,
            fileName: true,
            vaultChatId: true,
            vaultMessageId: true,
            vaultFileId: true,
          },
        })
      : [];

  const courseTopics = await courseThreadIds(courses.map((row) => row.courseId));
  const resourceTopics = await resourceThreadIds(
    resources.map((row) => row.resourceId),
  );

  const candidates: Candidate[] = [
    ...courses.map((row) => ({
      kind: 'course' as const,
      id: row.id,
      label: row.fileName ?? row.id,
      vaultChatId: row.vaultChatId,
      vaultMessageId: row.vaultMessageId,
      vaultFileId: row.vaultFileId,
      threadId: courseTopics.get(row.courseId),
    })),
    ...resources.map((row) => ({
      kind: 'resource' as const,
      id: row.id,
      label: row.fileName ?? row.id,
      vaultChatId: row.vaultChatId,
      vaultMessageId: row.vaultMessageId,
      vaultFileId: row.vaultFileId,
      threadId: resourceTopics.get(row.resourceId),
    })),
  ];

  console.log(`vault ${vault} · ${candidates.length} copy/copies to protect`);
  let protectedCount = 0;
  let failed = 0;
  for (const candidate of candidates) {
    const result = await replace(candidate, vault);
    if (result === 'protected') {
      protectedCount++;
      console.log(`✓ ${candidate.label}${candidate.threadId ? ` → topic ${candidate.threadId}` : ''}`);
    } else if (result === 'failed') {
      failed++;
    }
    // The Bot API allows roughly twenty messages a minute to one group. A tight
    // loop moved 27 copies and then had every later call rejected with 429.
    await new Promise((resolve) => setTimeout(resolve, 3200));
  }
  console.log(`done: ${protectedCount} protected, ${failed} failed, ${candidates.length - protectedCount - failed} skipped`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());

/**
 * Fill the vault with files that have never been copied.
 *
 * `vaultPending` in the API does this during the ten-minute guard cron, a few
 * files at a time. That is the right pace for steady state, but it left a large
 * backlog after the private forum was created: every file attached before the
 * forum existed still had no vault copy at all. This script drains that backlog
 * in explicit batches, using the same `sendDocument(file_id)` call and the same
 * shelf routing as the guard.
 *
 * Safe to re-run: it only selects rows whose `vaultFileId` is still null, and it
 * updates the row only after Telegram returns the new message.
 *
 *   npx tsx apps/api/prisma/vault-backfill.ts --limit 200
 *
 * Required: DATABASE_URL, TELEGRAM_BOT_TOKEN. The vault id comes from the
 * committed `vault-config.json`.
 */
import { PrismaClient } from '@prisma/client';
import {
  configuredVaultChatId,
  vaultThreadId,
} from '../src/telegram/vault-config';
import { vaultTopicForSlugs } from '../src/telegram/vault-plan';

const prisma = new PrismaClient();
const token = (process.env.TELEGRAM_BOT_TOKEN || '').trim();

function arg(name: string, fallback: string): string {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}

interface BotReply<T> {
  ok: boolean;
  result?: T;
  description?: string;
  parameters?: { retry_after?: number };
}

/** Bot API call with a bounded 429 retry; one rate limit must not stop a batch. */
async function bot<T>(method: string, body: unknown): Promise<BotReply<T>> {
  for (let attempt = 0; attempt < 4; attempt++) {
    const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(60_000),
    });
    const json = (await res.json()) as BotReply<T>;
    if (json.ok || res.status !== 429) return json;
    const wait = Math.min(30, Math.max(1, Number(json.parameters?.retry_after) || 1));
    console.log(`  ${method}: rate limited, retrying in ${wait}s`);
    await new Promise((resolve) => setTimeout(resolve, wait * 1000));
  }
  return { ok: false, description: 'rate limited' };
}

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
  const vault = configuredVaultChatId();
  if (!vault) {
    throw new Error(
      'No vault chat configured: apps/api/src/telegram/vault-config.json has no chatId',
    );
  }
  const limit = Math.max(1, Math.min(500, Number(arg('limit', '200')) || 200));

  const links = await prisma.telegramCourseLink.findMany({
    where: { vaultFileId: null, fileId: { not: null } },
    orderBy: { createdAt: 'desc' },
    take: limit,
    select: {
      id: true,
      courseId: true,
      fileId: true,
      fileName: true,
      fileSizeMb: true,
    },
  });
  const room = limit - links.length;
  const media =
    room > 0
      ? await prisma.resourceMedia.findMany({
          where: { vaultFileId: null, telegramFileId: { not: null } },
          orderBy: { id: 'asc' },
          take: room,
          select: {
            id: true,
            resourceId: true,
            telegramFileId: true,
            fileName: true,
            fileSizeMb: true,
          },
        })
      : [];

  const courseTopics = await courseThreadIds(links.map((row) => row.courseId));
  const resourceTopics = await resourceThreadIds(
    media.map((row) => row.resourceId),
  );

  console.log(
    `vault ${vault} · ${links.length} course file(s), ${media.length} resource file(s)`,
  );

  // The Bot API allows about twenty messages a minute to one group. Pacing
  // keeps a batch from ending with a wall of 429s; the retry in `bot` is only a
  // safety net.
  const pace = () => new Promise((resolve) => setTimeout(resolve, 3200));

  let done = 0;
  let failed = 0;

  for (const link of links) {
    const threadId = courseTopics.get(link.courseId);
    const reply = await bot<{ message_id?: number; document?: { file_id?: string } }>(
      'sendDocument',
      {
        chat_id: vault,
        document: link.fileId,
        disable_notification: true,
        caption: 'Syncourse vault copy',
        protect_content: true,
        ...(threadId ? { message_thread_id: threadId } : {}),
      },
    );
    await pace();
    if (!reply.ok || !reply.result?.document?.file_id) {
      failed++;
      console.warn(
        `  ${link.fileName ?? link.id}: ${reply.description ?? 'no file id'}`,
      );
      continue;
    }
    await prisma.telegramCourseLink.update({
      where: { id: link.id },
      data: {
        vaultChatId: BigInt(vault),
        vaultMessageId: BigInt(reply.result.message_id ?? 0),
        vaultThreadId: threadId ?? null,
        vaultFileId: reply.result.document.file_id,
        vaultedAt: new Date(),
      },
    });
    done++;
    console.log(
      `✓ ${link.fileName ?? link.id}${threadId ? ` → topic ${threadId}` : ''}`,
    );
  }

  for (const item of media) {
    const threadId = resourceTopics.get(item.resourceId);
    const reply = await bot<{ message_id?: number; document?: { file_id?: string } }>(
      'sendDocument',
      {
        chat_id: vault,
        document: item.telegramFileId,
        disable_notification: true,
        caption: 'Syncourse vault copy',
        protect_content: true,
        ...(threadId ? { message_thread_id: threadId } : {}),
      },
    );
    if (!reply.ok || !reply.result?.document?.file_id) {
      failed++;
      console.warn(
        `  ${item.fileName ?? item.id}: ${reply.description ?? 'no file id'}`,
      );
      continue;
    }
    await prisma.resourceMedia.update({
      where: { id: item.id },
      data: {
        vaultChatId: BigInt(vault),
        vaultMessageId: BigInt(reply.result.message_id ?? 0),
        vaultThreadId: threadId ?? null,
        vaultFileId: reply.result.document.file_id,
        vaultedAt: new Date(),
      },
    });
    done++;
    console.log(
      `✓ ${item.fileName ?? item.id}${threadId ? ` → topic ${threadId}` : ''}`,
    );
  }

  const remaining = await prisma.telegramCourseLink.count({
    where: { vaultFileId: null, fileId: { not: null } },
  });
  const remainingMedia = await prisma.resourceMedia.count({
    where: { vaultFileId: null, telegramFileId: { not: null } },
  });
  console.log(
    `done: ${done} vaulted, ${failed} failed; ${remaining} course file(s) and ${remainingMedia} resource file(s) still pending`,
  );
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());

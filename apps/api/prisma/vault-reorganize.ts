/**
 * Re-file every copy that is already in the forum into the shelf its course or
 * resource actually belongs to.
 *
 * The first forum copies were placed with the old category-only mapping, so
 * uncategorised courses (ethical hacking, RAG, AutoCAD, SOLIDWORKS) all landed
 * in Unsorted. Telegram cannot move a message between topics, so this sends the
 * same `file_id` to the correct topic and deletes the old message only after
 * the new one exists.
 *
 * Safe to re-run: it always replaces the current copy with a copy in the
 * expected topic.
 *
 *   npx tsx apps/api/prisma/vault-reorganize.ts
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

interface BotReply<T> {
  ok: boolean;
  result?: T;
  description?: string;
  parameters?: { retry_after?: number };
}

async function bot<T>(method: string, body: unknown): Promise<BotReply<T>> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(60_000),
    });
    const json = (await res.json()) as BotReply<T>;
    if (json.ok || res.status !== 429) return json;
    const wait = Math.min(60, Math.max(1, Number(json.parameters?.retry_after) || 5));
    console.log(`  ${method}: rate limited, waiting ${wait}s`);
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
  if (!vault) throw new Error('No vault chat configured in vault-config.json');

  const links = await prisma.telegramCourseLink.findMany({
    where: { vaultChatId: BigInt(vault), vaultFileId: { not: null } },
    orderBy: { vaultedAt: 'asc' },
    select: {
      id: true,
      courseId: true,
      vaultFileId: true,
      vaultMessageId: true,
      vaultThreadId: true,
      fileName: true,
    },
  });
  const media = await prisma.resourceMedia.findMany({
    where: { vaultChatId: BigInt(vault), vaultFileId: { not: null } },
    orderBy: { vaultedAt: 'asc' },
    select: {
      id: true,
      resourceId: true,
      vaultFileId: true,
      vaultMessageId: true,
      vaultThreadId: true,
      fileName: true,
    },
  });

  const courseTopics = await courseThreadIds(links.map((row) => row.courseId));
  const resourceTopics = await resourceThreadIds(
    media.map((row) => row.resourceId),
  );

  console.log(
    `vault ${vault} · ${links.length} course copy/copies, ${media.length} resource copy/copies`,
  );
  const dryRun = process.argv.includes('--dry-run');
  const pace = () => new Promise((resolve) => setTimeout(resolve, 3200));
  let moved = 0;
  let skipped = 0;
  let failed = 0;

  for (const link of links) {
    const threadId = courseTopics.get(link.courseId);
    if (threadId !== undefined && link.vaultThreadId === threadId) {
      skipped++;
      continue;
    }
    if (dryRun) {
      console.log(
        `· ${link.fileName ?? link.id}: ${link.vaultThreadId ?? 'General'} → ${threadId ?? 'General'}`,
      );
      moved++;
      continue;
    }
    const reply = await bot<{ message_id?: number; document?: { file_id?: string } }>(
      'sendDocument',
      {
        chat_id: vault,
        document: link.vaultFileId,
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
        vaultMessageId: BigInt(reply.result.message_id ?? 0),
        vaultThreadId: threadId ?? null,
        vaultFileId: reply.result.document.file_id,
        vaultedAt: new Date(),
      },
    });
    if (link.vaultMessageId && Number(link.vaultMessageId) !== reply.result.message_id) {
      await bot('deleteMessage', {
        chat_id: vault,
        message_id: Number(link.vaultMessageId),
      });
    }
    moved++;
    console.log(
      `✓ ${link.fileName ?? link.id}${threadId ? ` → topic ${threadId}` : ' → General'}`,
    );
  }

  for (const item of media) {
    const threadId = resourceTopics.get(item.resourceId);
    if (threadId !== undefined && item.vaultThreadId === threadId) {
      skipped++;
      continue;
    }
    if (dryRun) {
      console.log(
        `· ${item.fileName ?? item.id}: ${item.vaultThreadId ?? 'General'} → ${threadId ?? 'General'}`,
      );
      moved++;
      continue;
    }
    const reply = await bot<{ message_id?: number; document?: { file_id?: string } }>(
      'sendDocument',
      {
        chat_id: vault,
        document: item.vaultFileId,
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
        `  ${item.fileName ?? item.id}: ${reply.description ?? 'no file id'}`,
      );
      continue;
    }
    await prisma.resourceMedia.update({
      where: { id: item.id },
      data: {
        vaultMessageId: BigInt(reply.result.message_id ?? 0),
        vaultThreadId: threadId ?? null,
        vaultFileId: reply.result.document.file_id,
        vaultedAt: new Date(),
      },
    });
    if (item.vaultMessageId && Number(item.vaultMessageId) !== reply.result.message_id) {
      await bot('deleteMessage', {
        chat_id: vault,
        message_id: Number(item.vaultMessageId),
      });
    }
    moved++;
    console.log(
      `✓ ${item.fileName ?? item.id}${threadId ? ` → topic ${threadId}` : ' → General'}`,
    );
  }

  console.log(
    dryRun
      ? `dry run: ${moved} would move, ${skipped} already filed, ${failed} failed`
      : `done: ${moved} moved, ${skipped} already filed, ${failed} failed`,
  );
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());

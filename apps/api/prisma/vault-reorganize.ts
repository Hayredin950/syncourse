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
 * Safe to re-run: `vaultThreadId` records where each copy was filed, so a
 * second pass skips rows that are already on the right shelf.
 *
 *   npx tsx apps/api/prisma/vault-reorganize.ts [--dry-run]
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

interface Move {
  kind: 'course' | 'resource';
  id: string;
  label: string;
  vaultFileId: string;
  vaultMessageId: bigint | null;
  currentThreadId: number | null;
  threadId?: number;
}

async function main() {
  if (!token) throw new Error('TELEGRAM_BOT_TOKEN is missing');
  const vault = configuredVaultChatId();
  if (!vault) throw new Error('No vault chat configured in vault-config.json');

  const dryRun = process.argv.includes('--dry-run');
  const sender = vaultSender(token);

  const [links, media] = await Promise.all([
    prisma.telegramCourseLink.findMany({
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
    }),
    prisma.resourceMedia.findMany({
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
    }),
  ]);

  const [courseTopics, resourceTopics] = await Promise.all([
    courseThreadIds(prisma, links.map((row) => row.courseId)),
    resourceThreadIds(prisma, media.map((row) => row.resourceId)),
  ]);

  const moves: Move[] = [];
  let skipped = 0;

  for (const link of links) {
    if (!link.vaultFileId) continue;
    const threadId = courseTopics.get(link.courseId);
    if ((threadId ?? null) === (link.vaultThreadId ?? null)) {
      skipped++;
      continue;
    }
    moves.push({
      kind: 'course',
      id: link.id,
      label: link.fileName ?? link.id,
      vaultFileId: link.vaultFileId,
      vaultMessageId: link.vaultMessageId,
      currentThreadId: link.vaultThreadId,
      threadId,
    });
  }

  for (const item of media) {
    if (!item.vaultFileId) continue;
    const threadId = resourceTopics.get(item.resourceId);
    if ((threadId ?? null) === (item.vaultThreadId ?? null)) {
      skipped++;
      continue;
    }
    moves.push({
      kind: 'resource',
      id: item.id,
      label: item.fileName ?? item.id,
      vaultFileId: item.vaultFileId,
      vaultMessageId: item.vaultMessageId,
      currentThreadId: item.vaultThreadId,
      threadId,
    });
  }

  console.log(
    `vault ${vault} · ${links.length + media.length} copy/copies, ${moves.length} to re-file, ${skipped} already filed`,
  );

  if (dryRun) {
    for (const move of moves) {
      console.log(
        `· ${move.label}: ${move.currentThreadId ?? 'General'} → ${move.threadId ?? 'General'}`,
      );
    }
    console.log(`dry run: ${moves.length} would move, ${skipped} already filed`);
    return;
  }

  let moved = 0;
  let failed = 0;

  await sender.map(moves, async (move) => {
    const sent = await sender.sendDocument(vault, move.vaultFileId, move.threadId);
    if (!sent) {
      failed++;
      console.warn(`  ${move.label}: not sent`);
      return;
    }

    if (move.kind === 'course') {
      await prisma.telegramCourseLink.update({
        where: { id: move.id },
        data: {
          vaultMessageId: BigInt(sent.messageId),
          vaultThreadId: move.threadId ?? null,
          vaultFileId: sent.fileId,
          vaultedAt: new Date(),
        },
      });
    } else {
      await prisma.resourceMedia.update({
        where: { id: move.id },
        data: {
          vaultMessageId: BigInt(sent.messageId),
          vaultThreadId: move.threadId ?? null,
          vaultFileId: sent.fileId,
          vaultedAt: new Date(),
        },
      });
    }

    if (move.vaultMessageId && Number(move.vaultMessageId) !== sent.messageId) {
      await sender.deleteMessage(vault, Number(move.vaultMessageId));
    }
    moved++;
    console.log(
      `✓ ${move.label}${move.threadId ? ` → topic ${move.threadId}` : ' → General'}`,
    );
  });

  console.log(`done: ${moved} moved, ${skipped} already filed, ${failed} failed`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());

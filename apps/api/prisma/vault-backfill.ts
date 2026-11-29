/**
 * Fill the vault with files that have never been copied.
 *
 * `vaultPending` in the API does this during the ten-minute guard cron, a few
 * files at a time. That is the right pace for steady state, but it left a large
 * backlog after the private forum was created: every file attached before the
 * forum existed still had no vault copy at all. This script drains that backlog
 * in one run, using the same `sendDocument(file_id)` call and the same shelf
 * routing as the guard.
 *
 * Safe to re-run: it only selects rows whose `vaultFileId` is still null, and it
 * updates the row only after Telegram returns the new message.
 *
 *   npx tsx apps/api/prisma/vault-backfill.ts [--page 200]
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

async function main() {
  if (!token) throw new Error('TELEGRAM_BOT_TOKEN is missing');
  const vault = configuredVaultChatId();
  if (!vault) {
    throw new Error(
      'No vault chat configured: apps/api/src/telegram/vault-config.json has no chatId',
    );
  }
  const page = Math.max(20, Math.min(500, Number(arg('page', '200')) || 200));
  const sender = vaultSender(token);

  let done = 0;
  let failed = 0;

  for (let round = 1; ; round++) {
    const [links, media] = await Promise.all([
      prisma.telegramCourseLink.findMany({
        where: { vaultFileId: null, fileId: { not: null } },
        orderBy: { createdAt: 'desc' },
        take: page,
        select: {
          id: true,
          courseId: true,
          fileId: true,
          fileName: true,
        },
      }),
      prisma.resourceMedia.findMany({
        where: { vaultFileId: null, telegramFileId: { not: null } },
        orderBy: { id: 'asc' },
        take: page,
        select: {
          id: true,
          resourceId: true,
          telegramFileId: true,
          fileName: true,
        },
      }),
    ]);

    if (!links.length && !media.length) break;

    const [courseTopics, resourceTopics] = await Promise.all([
      courseThreadIds(prisma, links.map((row) => row.courseId)),
      resourceThreadIds(prisma, media.map((row) => row.resourceId)),
    ]);

    console.log(
      `round ${round}: ${links.length} course file(s), ${media.length} resource file(s)`,
    );

    await sender.map(links, async (link) => {
      const threadId = courseTopics.get(link.courseId);
      const sent = await sender.sendDocument(vault, link.fileId as string, threadId);
      if (!sent) {
        failed++;
        console.warn(`  ${link.fileName ?? link.id}: not sent`);
        return;
      }
      await prisma.telegramCourseLink.update({
        where: { id: link.id },
        data: {
          vaultChatId: BigInt(vault),
          vaultMessageId: BigInt(sent.messageId),
          vaultThreadId: threadId ?? null,
          vaultFileId: sent.fileId,
          vaultedAt: new Date(),
        },
      });
      done++;
      console.log(
        `✓ ${link.fileName ?? link.id}${threadId ? ` → topic ${threadId}` : ' → General'}`,
      );
    });

    await sender.map(media, async (item) => {
      const threadId = resourceTopics.get(item.resourceId);
      const sent = await sender.sendDocument(
        vault,
        item.telegramFileId as string,
        threadId,
      );
      if (!sent) {
        failed++;
        console.warn(`  ${item.fileName ?? item.id}: not sent`);
        return;
      }
      await prisma.resourceMedia.update({
        where: { id: item.id },
        data: {
          vaultChatId: BigInt(vault),
          vaultMessageId: BigInt(sent.messageId),
          vaultThreadId: threadId ?? null,
          vaultFileId: sent.fileId,
          vaultedAt: new Date(),
        },
      });
      done++;
      console.log(
        `✓ ${item.fileName ?? item.id}${threadId ? ` → topic ${threadId}` : ' → General'}`,
      );
    });

    if (links.length < page && media.length < page) break;
  }

  const [remaining, remainingMedia] = await Promise.all([
    prisma.telegramCourseLink.count({
      where: { vaultFileId: null, fileId: { not: null } },
    }),
    prisma.resourceMedia.count({
      where: { vaultFileId: null, telegramFileId: { not: null } },
    }),
  ]);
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

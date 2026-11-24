/**
 * Remove channel announcements that are older than the channel TTL.
 *
 * The Bot API cannot delete messages older than 48 hours, so the half-hourly
 * channel sync only removes fresh posts. This worker logs in over MTProto as
 * the bot, which is not bound by that limit, and clears the channel copies.
 *
 * The community-group mirror is deliberately left in place: the group is the
 * permanent archive, the channel is the rotating storefront.
 *
 *   npx tsx prisma/channel-expire.ts [limit]
 *
 * Required env: DATABASE_URL, TELEGRAM_API_ID, TELEGRAM_API_HASH,
 * TELEGRAM_BOT_TOKEN. Optional: TELEGRAM_CHANNEL_ID,
 * TELEGRAM_CHANNEL_TTL_DAYS (5–7, default 6).
 */
import { PrismaClient } from '@prisma/client';
import bigInt from 'big-integer';
import { TelegramClient } from 'telegram';
import { StringSession } from 'telegram/sessions';

const prisma = new PrismaClient();
const TTL_DAYS = Math.min(Math.max(Number(process.env.TELEGRAM_CHANNEL_TTL_DAYS) || 6, 5), 7);

async function main() {
  const apiId = Number(process.env.TELEGRAM_API_ID);
  const apiHash = process.env.TELEGRAM_API_HASH ?? '';
  const botToken = process.env.TELEGRAM_BOT_TOKEN ?? '';
  const chat = process.env.TELEGRAM_CHANNEL_ID || '-1003936811372';
  const limit = Math.min(Math.max(Number(process.argv[2]) || 100, 1), 100);
  if (!apiId || !apiHash || !botToken) {
    throw new Error('TELEGRAM_API_ID, TELEGRAM_API_HASH and TELEGRAM_BOT_TOKEN are required');
  }

  const cutoff = new Date(Date.now() - TTL_DAYS * 24 * 60 * 60 * 1000);
  const due = await prisma.course.findMany({
    where: {
      channelMessageId: { not: null },
      OR: [{ deletedAt: { not: null } }, { channelPostedAt: { lte: cutoff } }],
    },
    select: { id: true, slug: true, channelMessageId: true, deletedAt: true },
    orderBy: { channelPostedAt: 'asc' },
    take: limit,
  });
  if (!due.length) {
    console.log(`nothing to expire (TTL ${TTL_DAYS} days, cutoff ${cutoff.toISOString()})`);
    return;
  }

  const client = new TelegramClient(new StringSession(''), apiId, apiHash, {
    connectionRetries: 5,
    useWSS: process.env.TELEGRAM_USE_WSS === 'true',
    autoReconnect: true,
    requestRetries: 5,
    floodSleepThreshold: 120,
  });
  await client.start({
    botAuthToken: botToken,
    onError: (err) => {
      throw err;
    },
  });

  const entity = await client.getEntity(/^-?\d+$/.test(chat) ? bigInt(chat) : chat);
  let removed = 0;
  let kept = 0;
  for (const course of due) {
    const messageId = Number(course.channelMessageId);
    try {
      await client.deleteMessages(entity, [messageId], { revoke: true });
      await prisma.course.update({
        where: { id: course.id },
        data: {
          channelMessageId: null,
          channelPostKind: null,
          channelPostHash: null,
          channelPostedAt: null,
        },
      });
      removed++;
      console.log(`✓ ${course.slug} (message ${messageId})${course.deletedAt ? ' · deleted course' : ''}`);
    } catch (err) {
      kept++;
      console.warn(`✗ ${course.slug} (message ${messageId}): ${(err as Error).message}`);
    }
  }
  await client.disconnect().catch(() => undefined);
  console.log(`channel expiry: removed ${removed}, kept ${kept}, TTL ${TTL_DAYS} days`);
  if (kept > 0) process.exitCode = 2;
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect().catch(() => undefined));

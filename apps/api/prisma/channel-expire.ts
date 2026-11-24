/**
 * Remove channel announcements that are older than the channel TTL.
 *
 * The Bot API cannot delete messages older than 48 hours, so the half-hourly
 * channel sync only removes fresh posts. This worker logs in over MTProto as
 * the bot, which is not bound by that limit, and clears the channel copies.
 *
 * The channel copy is archived to the linked community group first: the group is
 * the permanent archive, the channel is the rotating storefront.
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

/**
 * The channel and its discussion group are linked, so Telegram deletes the
 * group's automatic forward when the channel post goes away. Copy the card to
 * the group first so the community keeps a permanent archive copy.
 *
 * A runner can lose DNS for a moment ("fetch failed"); retrying twice costs a
 * few seconds and avoids keeping a post the channel meant to rotate out.
 */
async function copyToGroup(
  botToken: string,
  channel: string,
  group: string,
  messageId: number,
): Promise<number> {
  let lastError: Error | null = null;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      return await copyOnce(botToken, channel, group, messageId);
    } catch (err) {
      lastError = err as Error;
      if (attempt < 3) await new Promise((r) => setTimeout(r, attempt * 2000));
    }
  }
  throw lastError ?? new Error('copyMessage failed');
}

async function copyOnce(botToken: string, channel: string, group: string, messageId: number): Promise<number> {
  const res = await fetch(`https://api.telegram.org/bot${botToken}/copyMessage`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      chat_id: group,
      from_chat_id: channel,
      message_id: messageId,
      disable_notification: true,
    }),
  });
  const json = (await res.json()) as {
    ok: boolean;
    description?: string;
    result?: { message_id?: number };
  };
  if (!json.ok || !json.result?.message_id) {
    throw new Error(json.description ?? 'copyMessage failed');
  }
  return json.result.message_id;
}

async function main() {
  const apiId = Number(process.env.TELEGRAM_API_ID);
  const apiHash = process.env.TELEGRAM_API_HASH ?? '';
  const botToken = process.env.TELEGRAM_BOT_TOKEN ?? '';
  const chat = process.env.TELEGRAM_CHANNEL_ID || '-1003936811372';
  const group = process.env.TELEGRAM_GROUP_ID || '-1003949840205';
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
    select: {
      id: true,
      slug: true,
      channelMessageId: true,
      channelPostKind: true,
      channelPostHash: true,
      groupMessageId: true,
      deletedAt: true,
    },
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
    // Archive first. If the copy fails, keep the channel post: losing the only
    // copy is worse than leaving it up for another run.
    if (!course.groupMessageId && String(group) !== String(chat)) {
      try {
        const groupMessageId = await copyToGroup(botToken, chat, group, messageId);
        await prisma.course.update({
          where: { id: course.id },
          data: {
            groupMessageId: BigInt(groupMessageId),
            groupPostKind: course.channelPostKind,
            groupPostHash: course.channelPostHash,
          },
        });
      } catch (err) {
        kept++;
        const e = err as Error & { cause?: { message?: string } };
        console.warn(
          `✗ archive ${course.slug} (message ${messageId}): ${e.message}${e.cause?.message ? ` (${e.cause.message})` : ''}`,
        );
        continue;
      }
    }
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

import type { PrismaClient } from '@prisma/client';

/**
 * Downgrade every plan whose end date has passed and take back the files the
 * bot delivered while it was active.
 *
 * Access itself is already checked live on every request (`planExpiresAt > now`),
 * so this is not the security boundary. It exists to (a) stop the account from
 * looking Premium in lists and receipts, (b) notify the reader once, and
 * (c) delete the delivered copies while Telegram still allows a bot to delete
 * its own messages. Telegram's 48-hour rule means older copies cannot be
 * recalled — the result reports those as `kept` instead of pretending they are
 * gone. Files already saved to a device are out of reach for the same reason.
 */
export interface PremiumExpiryResult {
  checked: number;
  expired: number;
  deleted: number;
  kept: number;
  notified: number;
}

type Db = Pick<PrismaClient, 'user' | 'telegramDelivery' | 'notification'>;

const HOUR = 60 * 60 * 1000;

async function callTelegram(
  fetchImpl: typeof fetch,
  token: string,
  method: string,
  payload: Record<string, unknown>,
): Promise<boolean> {
  try {
    const res = await fetchImpl(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const json = (await res.json().catch(() => null)) as { ok?: boolean } | null;
    return Boolean(json?.ok);
  } catch {
    return false;
  }
}

export async function expirePremium(
  db: Db,
  options: { now?: Date; botToken?: string; fetchImpl?: typeof fetch } = {},
): Promise<PremiumExpiryResult> {
  const now = options.now ?? new Date();
  const token = (options.botToken ?? process.env.TELEGRAM_BOT_TOKEN ?? '').trim();
  const fetchImpl = options.fetchImpl ?? fetch;
  const appUrl = (process.env.PUBLIC_APP_URL || 'https://syncourse.pages.dev').replace(/\/$/, '');

  const candidates = await db.user.findMany({
    where: { planType: 'premium', planExpiresAt: { lt: now } },
    select: { id: true, telegramId: true },
    take: 500,
  });

  let expired = 0;
  let deleted = 0;
  let kept = 0;
  let notified = 0;

  for (const candidate of candidates) {
    // Conditional update: two schedulers running at once must not notify or
    // delete twice.
    const claim = await db.user.updateMany({
      where: { id: candidate.id, planType: 'premium', planExpiresAt: { lt: now } },
      data: { planType: 'free' },
    });
    if (claim.count === 0) continue;
    expired++;

    const deliveries = await db.telegramDelivery.findMany({
      where: { userId: candidate.id },
      select: { chatId: true, messageId: true, createdAt: true },
      orderBy: { createdAt: 'asc' },
      take: 1000,
    });
    for (const delivery of deliveries) {
      const recent = now.getTime() - delivery.createdAt.getTime() <= 47 * HOUR;
      if (!recent || !token) {
        kept++;
        continue;
      }
      const ok = await callTelegram(fetchImpl, token, 'deleteMessage', {
        chat_id: String(delivery.chatId),
        message_id: Number(delivery.messageId),
      });
      if (ok) deleted++;
      else kept++;
    }
    await db.telegramDelivery.deleteMany({ where: { userId: candidate.id } });

    await db.notification
      .create({
        data: {
          userId: candidate.id,
          type: 'premium_expired',
          title: 'Premium ended',
          body:
            'Your Premium plan ended, so Premium courses, resources and their files are locked again. ' +
            'Renew from the plans page to reopen them.',
          deepLink: '/premium',
        },
      })
      .catch(() => undefined);

    if (token && candidate.telegramId) {
      const ok = await callTelegram(fetchImpl, token, 'sendMessage', {
        chat_id: String(candidate.telegramId),
        text:
          'Your Syncourse Premium plan ended.\n\n' +
          'Premium courses, resources and their files are locked again. ' +
          'Renew to reopen them.',
        reply_markup: JSON.stringify({
          inline_keyboard: [[{ text: 'Renew Premium', url: `${appUrl}/premium` }]],
        }),
      });
      if (ok) notified++;
    }
  }

  return { checked: candidates.length, expired, deleted, kept, notified };
}

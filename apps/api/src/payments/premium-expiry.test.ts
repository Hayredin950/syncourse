import assert from 'node:assert/strict';
import test from 'node:test';
import { expirePremium } from './premium-expiry';

/**
 * The expiry sweep has three jobs that must not drift: claim each lapsed plan
 * once, delete only the deliveries Telegram still allows, and tell the reader.
 * Prisma is replaced with a small in-memory stand-in so these checks run with no
 * database or network.
 */

class FakeDb {
  users = new Map<string, { id: string; planType: string; planExpiresAt: Date | null; telegramId: bigint | null }>();
  deliveries = new Map<string, { userId: string; chatId: bigint; messageId: bigint; createdAt: Date }>();
  notifications: Array<{ userId: string; type: string }> = [];

  user = {
    findMany: async ({ where }: { where: { planExpiresAt?: { lt?: Date } } }) =>
      [...this.users.values()].filter(
        (u) =>
          u.planType === 'premium' &&
          u.planExpiresAt !== null &&
          (!where?.planExpiresAt?.lt || u.planExpiresAt < where.planExpiresAt.lt),
      ),
    updateMany: async ({ where, data }: { where: { id: string }; data: { planType: string } }) => {
      const user = this.users.get(where.id);
      if (!user || user.planType !== 'premium') return { count: 0 };
      user.planType = data.planType;
      return { count: 1 };
    },
  };

  telegramDelivery = {
    findMany: async ({ where }: { where: { userId: string } }) =>
      [...this.deliveries.entries()]
        .filter(([, d]) => d.userId === where.userId)
        .map(([id, d]) => ({ id, ...d })),
    deleteMany: async ({ where }: { where: { userId: string } }) => {
      for (const [id, d] of this.deliveries) if (d.userId === where.userId) this.deliveries.delete(id);
      return { count: 0 };
    },
  };

  notification = {
    create: async ({ data }: { data: { userId: string; type: string } }) => {
      this.notifications.push(data);
      return data;
    },
  };
}

const HOUR = 60 * 60 * 1000;

test('a lapsed plan is downgraded, notified and recent files deleted', async () => {
  const db = new FakeDb();
  const now = new Date('2026-11-26T12:00:00Z');
  db.users.set('u1', {
    id: 'u1',
    planType: 'premium',
    planExpiresAt: new Date(now.getTime() - HOUR),
    telegramId: 42n,
  });
  db.deliveries.set('d1', { userId: 'u1', chatId: 42n, messageId: 100n, createdAt: new Date(now.getTime() - HOUR) });
  db.deliveries.set('d2', { userId: 'u1', chatId: 42n, messageId: 101n, createdAt: new Date(now.getTime() - 72 * HOUR) });

  const calls: Array<{ method: string; body: Record<string, unknown> }> = [];
  const fakeFetch = (async (url: string, init?: RequestInit) => {
    calls.push({ method: url.split('/').pop() ?? '', body: JSON.parse(String(init?.body)) });
    return { json: async () => ({ ok: true }) } as Response;
  }) as typeof fetch;

  const result = await expirePremium(db as never, { now, botToken: 'token', fetchImpl: fakeFetch });

  assert.equal(result.expired, 1);
  assert.equal(result.deleted, 1);
  assert.equal(result.kept, 1, 'the 72-hour-old copy cannot be deleted');
  assert.equal(db.users.get('u1')?.planType, 'free');
  assert.equal(db.notifications.length, 1);
  assert.equal(db.notifications[0].type, 'premium_expired');
  assert.equal(db.deliveries.size, 0, 'delivery rows are cleared after the sweep');

  const deletes = calls.filter((c) => c.method === 'deleteMessage');
  assert.equal(deletes.length, 1);
  assert.equal(deletes[0].body.message_id, 100);
  assert.ok(calls.some((c) => c.method === 'sendMessage'));
});

test('a plan that is claimed by another worker is skipped', async () => {
  const db = new FakeDb();
  db.users.set('u2', {
    id: 'u2',
    planType: 'premium',
    planExpiresAt: new Date('2026-01-01T00:00:00Z'),
    telegramId: null,
  });
  db.user.updateMany = async () => ({ count: 0 });

  const result = await expirePremium(db as never, { now: new Date('2026-11-26T12:00:00Z'), botToken: '', fetchImpl: fetch });
  assert.equal(result.expired, 0);
  assert.equal(db.notifications.length, 0);
});

test('an active plan is left alone', async () => {
  const db = new FakeDb();
  const now = new Date('2026-11-26T12:00:00Z');
  db.users.set('u3', {
    id: 'u3',
    planType: 'premium',
    planExpiresAt: new Date(now.getTime() + HOUR),
    telegramId: 7n,
  });
  const result = await expirePremium(db as never, { now, botToken: '', fetchImpl: fetch });
  assert.equal(result.checked, 0);
  assert.equal(result.expired, 0);
  assert.equal(db.users.get('u3')?.planType, 'premium');
});

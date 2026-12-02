import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PaymentsService } from './payments.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { EmailService } from '../email/email.service';

/**
 * The two money paths that had no tests and failed review: staff approval and
 * the provider webhook. Both are exercised against an in-memory stand-in for
 * Prisma so the conditional claim (the part that makes approval idempotent) is
 * the real code, not a reimplementation in the test.
 */

interface FakeUser {
  id: string;
  email: string;
  name: string;
  isStaff: boolean;
  planType: string;
  planExpiresAt: Date | null;
}

interface FakeSub {
  id: string;
  userId: string;
  planName: string;
  status: string;
  periodStart: Date | null;
  periodEnd: Date | null;
  amount?: number;
  currency?: string;
  actualAmount?: number;
  actualCurrency?: string;
}

class FakeDb {
  users = new Map<string, FakeUser>();
  subs = new Map<string, FakeSub>();
  /** Premium activation writes one in-app receipt; the test asserts on it. */
  notifications: Record<string, unknown>[] = [];

  notification = {
    create: async ({ data }: { data: Record<string, unknown> }) => {
      this.notifications.push(data);
      return { id: `note-${this.notifications.length}`, ...data };
    },
  };

  user = {
    findUnique: async ({ where }: { where: { id: string } }) => this.users.get(where.id) ?? null,
    update: async ({ where, data }: { where: { id: string }; data: Partial<FakeUser> }) => {
      const user = this.users.get(where.id);
      if (!user) throw new Error('missing user');
      Object.assign(user, data);
      return user;
    },
  };

  subscription = {
    findUnique: async ({ where }: { where: { id: string } }) => this.subs.get(where.id) ?? null,
    update: async ({ where, data }: { where: { id: string }; data: Partial<FakeSub> }) => {
      const sub = this.subs.get(where.id);
      if (!sub) throw new Error('missing subscription');
      Object.assign(sub, data);
      return sub;
    },
    // Mirrors the conditional UPDATE in `activate`: only a row that is not
    // already approved is claimed, and the loser sees count 0.
    updateMany: async ({ where, data }: { where: { id: string }; data: Partial<FakeSub> }) => {
      const sub = this.subs.get(where.id);
      if (!sub || sub.status === 'approved') return { count: 0 };
      Object.assign(sub, data);
      return { count: 1 };
    },
  };

  $transaction = async <T>(fn: (tx: FakeDb) => Promise<T>): Promise<T> => fn(this);
}

function setup() {
  const db = new FakeDb();
  db.users.set('staff', {
    id: 'staff',
    email: 'staff@syncourse.app',
    name: 'Staff',
    isStaff: true,
    planType: 'free',
    planExpiresAt: null,
  });
  db.users.set('reader', {
    id: 'reader',
    email: 'reader@syncourse.app',
    name: 'Reader',
    isStaff: false,
    planType: 'free',
    planExpiresAt: null,
  });
  db.subs.set('sub1', {
    id: 'sub1',
    userId: 'reader',
    planName: '1m',
    status: 'pending',
    periodStart: null,
    periodEnd: null,
    amount: 149,
    currency: 'ETB',
  });
  const receipts: Array<{ plan: string; amount: string; method: string }> = [];
  const email = {
    sendReceipt: async (_to: string, _name: string, details: { plan: string; amount: string; method: string }) => {
      receipts.push(details);
      return { sent: true };
    },
  };
  const service = new PaymentsService(
    db as unknown as PrismaService,
    email as unknown as EmailService,
    { configured: false } as never,
    { ensureFresh: async () => undefined, list: async () => [] } as never,
    { extendSubscriptionGrants: async () => ({ count: 0 }) } as never,
  );
  return { db, service, receipts };
}

const status = (e: unknown) => (e as { getStatus?: () => number }).getStatus?.();
const daysAhead = (date: Date) => (date.getTime() - Date.now()) / (24 * 60 * 60 * 1000);

const withEnv = async (vars: Record<string, string | undefined>, run: () => Promise<void>) => {
  const saved = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  for (const [k, v] of Object.entries(vars)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    await run();
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
};

test('a reader cannot approve their own payment', async () => {
  const { db, service } = setup();
  await assert.rejects(
    () => service.verifySubscription('reader', 'sub1', true),
    (e) => status(e) === 403,
  );
  assert.equal(db.subs.get('sub1')?.status, 'pending');
  assert.equal(db.users.get('reader')?.planType, 'free');
});

test('staff approval grants the plan exactly once', async () => {
  const { db, service } = setup();
  await service.verifySubscription('staff', 'sub1', true);

  const sub = db.subs.get('sub1');
  const reader = db.users.get('reader');
  assert.equal(sub?.status, 'approved');
  assert.equal(reader?.planType, 'premium');
  assert.ok(reader?.planExpiresAt);
  assert.ok(Math.abs(daysAhead(reader.planExpiresAt) - 30) < 0.01);
  // Premium is already live, so the bell entry is part of the receipt.
  assert.equal(db.notifications.length, 1);
  assert.equal(db.notifications[0]?.type, 'payment_approved');
  assert.equal(db.notifications[0]?.userId, 'reader');

  // A second click must not award another month.
  await assert.rejects(
    () => service.verifySubscription('staff', 'sub1', true),
    (e) => status(e) === 400,
  );
  assert.ok(Math.abs(daysAhead(db.users.get('reader')!.planExpiresAt!) - 30) < 0.01);
  // A rejected second click must not send a second "Premium is active".
  assert.equal(db.notifications.length, 1);
});

test('staff approval keeps the amount the bank actually reported', async () => {
  const { db, service } = setup();
  // A reviewer may approve a partial transfer for goodwill. The ledger must
  // still say 1 ETB, not silently round it up to the 149 ETB list price.
  db.subs.set('sub1', {
    id: 'sub1',
    userId: 'reader',
    planName: '1m',
    status: 'pending',
    periodStart: null,
    periodEnd: null,
    amount: 149,
    currency: 'ETB',
    actualAmount: 1,
    actualCurrency: 'ETB',
  });
  await service.verifySubscription('staff', 'sub1', true);
  const sub = db.subs.get('sub1');
  assert.equal(sub?.status, 'approved');
  assert.equal(sub?.actualAmount, 1);
  assert.equal(sub?.actualCurrency, 'ETB');
});

test('a replayed webhook acknowledges but does not extend the plan', async () => {
  const { db, service } = setup();
  await withEnv({ PAYMENTS_WEBHOOK_SECRET: 'shared-secret' }, async () => {
    const first = await service.webhookActivate('sub1', 'stripe', 'shared-secret');
    assert.deepEqual(first, { ok: true, provider: 'stripe' });
    const expiresAfterFirst = db.users.get('reader')!.planExpiresAt!.getTime();

    const replay = await service.webhookActivate('sub1', 'stripe', 'shared-secret');
    assert.deepEqual(replay, { ok: true, provider: 'stripe', duplicate: true });
    assert.equal(db.users.get('reader')!.planExpiresAt!.getTime(), expiresAfterFirst);
  });
});

test('a prorated upgrade receipt shows what was charged, not the list price', async () => {
  const { db, service, receipts } = setup();
  // A 3-month upgrade after crediting the live month costs 340 ETB, not 539.
  db.subs.set('sub1', {
    id: 'sub1',
    userId: 'reader',
    planName: '3m',
    status: 'pending',
    periodStart: null,
    periodEnd: null,
    amount: 340,
    currency: 'ETB',
  });
  await withEnv({ PAYMENTS_WEBHOOK_SECRET: 'shared-secret' }, async () => {
    await service.webhookActivate('sub1', 'stripe', 'shared-secret');
  });
  // The receipt is deliberately fire-and-forget; let its microtask run.
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(receipts.length, 1);
  assert.equal(receipts[0]?.amount, '340 ETB');
  assert.equal(receipts[0]?.plan, '3 Months');
});

test('a webhook with the wrong secret changes nothing', async () => {
  const { db, service } = setup();
  await withEnv({ PAYMENTS_WEBHOOK_SECRET: 'shared-secret' }, async () => {
    await assert.rejects(
      () => service.webhookActivate('sub1', 'stripe', 'guess'),
      (e) => status(e) === 401,
    );
    assert.equal(db.subs.get('sub1')?.status, 'pending');
    assert.equal(db.users.get('reader')?.planType, 'free');
  });
});

test('production fails closed when no webhook secret is configured', async () => {
  const { db, service } = setup();
  await withEnv({ PAYMENTS_WEBHOOK_SECRET: undefined, NODE_ENV: 'production' }, async () => {
    await assert.rejects(
      () => service.webhookActivate('sub1', 'stripe', 'anything'),
      (e) => status(e) === 401,
    );
    assert.equal(db.subs.get('sub1')?.status, 'pending');
  });
});

test('the 6-month saving multiplies the price a reader can check', async () => {
  const plans = [
    { id: '1m', name: '1 Month', durationDays: 30, priceEtb: 199, priceUsd: 6.99, weeklyEtb: 46, isBestValue: false },
    { id: '3m', name: '3 Months', durationDays: 90, priceEtb: 539, priceUsd: 18.99, weeklyEtb: 42, isBestValue: false },
    { id: '6m', name: '6 Months', durationDays: 182, priceEtb: 999, priceUsd: 34.99, weeklyEtb: 38, isBestValue: true },
  ];
  const service = new PaymentsService(
    {} as unknown as PrismaService,
    {} as unknown as EmailService,
    { configured: false } as never,
    { currentPhase: async () => 'founding', list: async () => plans } as never,
    {} as never,
  );
  const summary = await service.coursePricingSummary();
  const six = summary.plans.find((p) => p.id === '6m');
  const three = summary.plans.find((p) => p.id === '3m');
  // 6 × 199 = 1,194, so the saving is 195 (16%), not 208 (17%) from 182/30.
  assert.equal(six?.savingsVsMonthlyEtb, 195);
  assert.equal(six?.savingsVsMonthlyPct, 16);
  // 3 × 199 = 597, so the 3-month saving stays 58 (10%).
  assert.equal(three?.savingsVsMonthlyEtb, 58);
  assert.equal(three?.savingsVsMonthlyPct, 10);
  // Downloads still follow the real 182-day pass: six allowances of two.
  assert.equal(six?.downloadsIncluded, 12);
});

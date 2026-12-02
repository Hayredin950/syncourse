import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  DEFAULT_PLANS,
  FOUNDING_MAX_PAID,
  FOUNDING_PLANS,
  PLANS,
  STANDARD_PLANS,
  planChange,
  planForId,
  premiumExpiresAt,
  resetPlans,
  resolvePricingPhase,
  setPlans,
} from './plans';

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date('2026-11-18T12:00:00.000Z');
const daysFrom = (date: Date, days: number) => new Date(date.getTime() + days * DAY);

test('plan ids keep their advertised duration', () => {
  const days = Object.fromEntries(PLANS.map((p) => [p.id, p.durationDays]));
  assert.deepEqual(days, { '1m': 30, '3m': 90, '6m': 182 });
});

test('a six-month purchase grants 182 days, not 30', () => {
  assert.equal(premiumExpiresAt(null, '6m', NOW).toISOString(), daysFrom(NOW, 182).toISOString());
});

test('buying while active stacks on the remaining time', () => {
  const expires = daysFrom(NOW, 10);
  assert.equal(premiumExpiresAt(expires, '1m', NOW).toISOString(), daysFrom(NOW, 40).toISOString());
});

test('buying after expiry starts from now, not from the lapsed date', () => {
  const lapsed = daysFrom(NOW, -10);
  assert.equal(premiumExpiresAt(lapsed, '3m', NOW).toISOString(), daysFrom(NOW, 90).toISOString());
});

test('an unknown plan id falls back to the shortest paid period', () => {
  assert.equal(premiumExpiresAt(null, 'legacy_monthly', NOW).toISOString(), daysFrom(NOW, 30).toISOString());
});

test('legacy word ids still resolve to their real duration', () => {
  assert.equal(planForId('6_months')?.id, '6m');
  assert.equal(premiumExpiresAt(null, '6_months', NOW).toISOString(), daysFrom(NOW, 182).toISOString());
});

test('a first purchase is a new plan, not an upgrade', () => {
  assert.deepEqual(planChange(null, null, '3m', NOW), { kind: 'new' });
});

test('a lapsed pass starts fresh', () => {
  assert.deepEqual(planChange('1m', daysFrom(NOW, -1), '1m', NOW), { kind: 'new' });
});

test('the same or a shorter tier is refused while the pass is live', () => {
  const same = planChange('1m', daysFrom(NOW, 10), '1m', NOW);
  assert.equal(same.kind, 'blocked');
  const shorter = planChange('3m', daysFrom(NOW, 10), '1m', NOW);
  assert.equal(shorter.kind, 'blocked');
});

test('upgrading credits the unused part and charges the difference', () => {
  const change = planChange('1m', daysFrom(NOW, 30), '3m', NOW);
  assert.equal(change.kind, 'upgrade');
  if (change.kind !== 'upgrade') return;
  assert.equal(change.creditEtb, 199);
  assert.equal(change.amountEtb, 340);
  assert.equal(change.targetExpiry.toISOString(), daysFrom(NOW, 90).toISOString());
});

test('an upgrade halfway through credits half the old plan', () => {
  const change = planChange('1m', daysFrom(NOW, 15), '6m', NOW);
  assert.equal(change.kind, 'upgrade');
  if (change.kind !== 'upgrade') return;
  assert.equal(change.creditEtb, 100);
  assert.equal(change.amountEtb, 899);
});

test('stacked time beyond one plan is carried over, not thrown away', () => {
  const change = planChange('1m', daysFrom(NOW, 45), '3m', NOW);
  assert.equal(change.kind, 'upgrade');
  if (change.kind !== 'upgrade') return;
  assert.equal(change.creditEtb, 199);
  // 90 days of the new plan plus the 15 extra days already paid for.
  assert.equal(change.targetExpiry.toISOString(), daysFrom(NOW, 105).toISOString());
});

test('a dashboard price change reaches every pricing path', () => {
  // The banner price is not just a display value: checkout, receipts and
  // proration all resolve the tier through planForId. Proving the override is
  // visible there is what makes "applies everywhere" true.
  setPlans(DEFAULT_PLANS.map((p) => (p.id === '1m' ? { ...p, priceEtb: 259 } : { ...p })));
  try {
    assert.equal(planForId('1m')?.priceEtb, 259);
    const change = planChange('1m', daysFrom(NOW, 30), '3m', NOW);
    assert.equal(change.kind, 'upgrade');
    if (change.kind === 'upgrade') assert.equal(change.creditEtb, 259);
    assert.equal(planForId('3m')?.priceEtb, 539);
  } finally {
    resetPlans();
  }
  assert.equal(planForId('1m')?.priceEtb, 199);
});

test('the shipped books are the approved 199/539/999 and 249/649/1,199', () => {
  const prices = (plans: typeof FOUNDING_PLANS) =>
    Object.fromEntries(plans.map((p) => [p.id, p.priceEtb]));
  assert.deepEqual(prices(FOUNDING_PLANS), { '1m': 199, '3m': 539, '6m': 999 });
  assert.deepEqual(prices(STANDARD_PLANS), { '1m': 249, '3m': 649, '6m': 1_199 });
  // The default is the launch book until the phase flips.
  assert.equal(planForId('1m')?.priceEtb, 199);
});

test('the founding phase holds before the deadline and the customer cap', () => {
  const phase = resolvePricingPhase({
    now: new Date('2026-12-02T00:00:00.000Z'),
    endsAt: new Date('2027-03-02T00:00:00.000Z'),
    paidCount: 12,
  });
  assert.equal(phase.phase, 'founding');
  assert.equal(phase.closedBy, null);
});

test('the founding phase closes on the deadline', () => {
  const phase = resolvePricingPhase({
    now: new Date('2027-03-02T00:00:00.000Z'),
    endsAt: new Date('2027-03-02T00:00:00.000Z'),
    paidCount: 12,
  });
  assert.equal(phase.phase, 'standard');
  assert.equal(phase.closedBy, 'date');
});

test('the founding phase closes at the paid-customer cap, before the date', () => {
  const phase = resolvePricingPhase({
    now: new Date('2027-01-01T00:00:00.000Z'),
    endsAt: new Date('2027-03-02T00:00:00.000Z'),
    paidCount: FOUNDING_MAX_PAID,
  });
  assert.equal(phase.phase, 'standard');
  assert.equal(phase.closedBy, 'count');
});

test('without a configured deadline the cap still guards the offer', () => {
  const open = resolvePricingPhase({ paidCount: FOUNDING_MAX_PAID - 1 });
  assert.equal(open.phase, 'founding');
  assert.equal(open.endsAt, null);
  const capped = resolvePricingPhase({ paidCount: FOUNDING_MAX_PAID });
  assert.equal(capped.phase, 'standard');
  assert.equal(capped.closedBy, 'count');
});

test('the owner can lower the cap from the environment helper input', () => {
  const phase = resolvePricingPhase({ paidCount: 10, maxPaid: 10 });
  assert.equal(phase.phase, 'standard');
  assert.equal(phase.closedBy, 'count');
});

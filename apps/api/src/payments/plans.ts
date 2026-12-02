/**
 * Premium plans and the one piece of arithmetic both activators share.
 *
 * Admin approval and the provider webhook used to compute expiry separately;
 * when their plan ids drifted, every plan silently granted 30 days. Keeping the
 * mapping here means a new plan cannot be cheap in one path and wrong in the
 * other, and the math is testable without a database.
 */
export interface Plan {
  id: string;
  name: string;
  durationDays: number;
  priceEtb: number;
  priceUsd: number;
  weeklyEtb: number;
  isBestValue: boolean;
}

/**
 * The two price books.
 *
 * The founding book is the launch offer the owner approved on 2026-12-02:
 * 199 / 539 / 999 ETB, courses below a month, and no 39% six-month discount.
 * The standard book is the long-term list price: 249 / 649 / 1,199 ETB.
 *
 * `DEFAULT_PLANS` is the founding book because the code ships before launch.
 * PricingService picks the active book from the phase rules below and then
 * overlays any owner-saved `PlanPricing` rows, so a dashboard edit still wins.
 *
 * Names and durations stay code-owned on purpose — they describe what a pass
 * grants, not what it costs, and letting an edit silently change entitlement
 * length is how a "price change" would hand out free months.
 */
export const FOUNDING_PLANS: Plan[] = [
  { id: '1m', name: '1 Month', durationDays: 30, priceEtb: 199, priceUsd: 6.99, weeklyEtb: 46, isBestValue: false },
  { id: '3m', name: '3 Months', durationDays: 90, priceEtb: 539, priceUsd: 18.99, weeklyEtb: 42, isBestValue: false },
  { id: '6m', name: '6 Months', durationDays: 182, priceEtb: 999, priceUsd: 34.99, weeklyEtb: 38, isBestValue: true },
];

export const STANDARD_PLANS: Plan[] = [
  { id: '1m', name: '1 Month', durationDays: 30, priceEtb: 249, priceUsd: 6.99, weeklyEtb: 58, isBestValue: false },
  { id: '3m', name: '3 Months', durationDays: 90, priceEtb: 649, priceUsd: 18.99, weeklyEtb: 50, isBestValue: false },
  { id: '6m', name: '6 Months', durationDays: 182, priceEtb: 1_199, priceUsd: 34.99, weeklyEtb: 46, isBestValue: true },
];

export const DEFAULT_PLANS: Plan[] = FOUNDING_PLANS;

/** The founding window: 90 days or 300 paid customers, whichever is first. */
export const FOUNDING_DAYS = 90;
export const FOUNDING_MAX_PAID = 300;

export type PricingPhase = 'founding' | 'standard';

export interface PricingPhaseState {
  phase: PricingPhase;
  /** Resolved end of the founding window; null means no date limit is set. */
  endsAt: Date | null;
  paidCount: number;
  maxPaid: number;
  /** Why the phase is standard, so the dashboard can explain it. */
  closedBy: 'date' | 'count' | null;
}

export interface PricingPhaseInput {
  now?: Date;
  paidCount?: number;
  /** Explicit deadline. When omitted the window has no date limit. */
  endsAt?: Date | null;
  maxPaid?: number;
}

/**
 * The one place the launch/standard decision lives. Pure on purpose: the API
 * passes the database count and the configured deadline, the tests pass
 * fixtures, and no price path has to re-derive the rule.
 *
 * `paidCount` is distinct paying users, so 300 means 300 customers, not 300
 * renewals. The date rule only applies once the owner has set a deadline at
 * launch (`PRICING_FOUNDING_ENDS_AT`); before that the offer stays open and the
 * 300-customer cap still guards it.
 */
export function resolvePricingPhase(input: PricingPhaseInput = {}): PricingPhaseState {
  const now = input.now ?? new Date();
  const paidCount = Math.max(0, Math.floor(input.paidCount ?? 0));
  const maxPaid = Math.max(1, Math.floor(input.maxPaid ?? FOUNDING_MAX_PAID));
  const endsAt = input.endsAt ?? null;

  if (paidCount >= maxPaid) {
    return { phase: 'standard', endsAt, paidCount, maxPaid, closedBy: 'count' };
  }
  if (endsAt && now.getTime() >= endsAt.getTime()) {
    return { phase: 'standard', endsAt, paidCount, maxPaid, closedBy: 'date' };
  }
  return { phase: 'founding', endsAt, paidCount, maxPaid, closedBy: null };
}

/** The price book for a phase. Returns copies, never the exported arrays. */
export function plansForPhase(phase: PricingPhase): Plan[] {
  return (phase === 'standard' ? STANDARD_PLANS : FOUNDING_PLANS).map((plan) => ({ ...plan }));
}

/** Kept for tests and callers that want the shipped list, never the live one. */
export const PLANS = DEFAULT_PLANS;

/**
 * What the running process actually charges.
 *
 * Every pricing path (`planForId`, checkout, proration, activation) reads this
 * array, so a dashboard save applies to the API, the web and the app at once —
 * not just to the page that rendered the price. It starts as the defaults and
 * is replaced by PricingService after the overrides load, which also means a
 * database hiccup degrades to the last known good prices instead of failing.
 */
let livePlans: Plan[] = DEFAULT_PLANS.map((p) => ({ ...p }));

export function plansList(): Plan[] {
  return livePlans;
}

export function setPlans(next: Plan[]): void {
  livePlans = next.length ? next.map((p) => ({ ...p })) : DEFAULT_PLANS.map((p) => ({ ...p }));
}

export function resetPlans(): void {
  livePlans = DEFAULT_PLANS.map((p) => ({ ...p }));
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Legacy plan ids were stored as words (`1_month`) before the short ids landed.
 * Reading both keeps an old subscription from being treated as an unknown plan
 * — which used to grant 30 days whatever the row actually said.
 */
const PLAN_ALIASES: Record<string, string> = {
  '1_month': '1m',
  '3_months': '3m',
  '6_months': '6m',
  '1month': '1m',
  '3months': '3m',
  '6months': '6m',
};

export function planForId(id: string | null | undefined): Plan | undefined {
  if (!id) return undefined;
  const key = PLAN_ALIASES[id] ?? id;
  return livePlans.find((p) => p.id === key);
}

/** Longest plan wins: a tier can only be replaced by a longer one. */
export const PLAN_RANK: Record<string, number> = { '1m': 1, '3m': 2, '6m': 3 };

export function planRank(id: string | null | undefined): number {
  const plan = planForId(id);
  return plan ? PLAN_RANK[plan.id] ?? 0 : 0;
}

/**
 * What buying `targetPlanId` means for a reader who already has a pass.
 *
 * Three outcomes, and the checkout refuses to guess between them:
 *   - `new`     — no live pass; pay the list price.
 *   - `blocked` — the live pass is the same tier or longer; buying it again
 *                 would stack a second period the reader did not ask for.
 *   - `upgrade` — a longer plan replaces the live one. The unused part of the
 *                 old pass is credited against the new price, so the reader
 *                 pays the difference rather than the whole plan twice.
 */
export type PlanChange =
  | { kind: 'new' }
  | { kind: 'blocked'; currentPlan: Plan; currentExpiry: Date; message: string }
  | {
      kind: 'upgrade';
      currentPlan: Plan;
      creditEtb: number;
      amountEtb: number;
      targetExpiry: Date;
    };

export function planChange(
  currentPlanId: string | null | undefined,
  currentExpiry: Date | null | undefined,
  targetPlanId: string,
  now = new Date(),
): PlanChange {
  const target = planForId(targetPlanId);
  if (!target) return { kind: 'new' };

  const current = planForId(currentPlanId);
  if (!current || !currentExpiry || currentExpiry.getTime() <= now.getTime()) {
    return { kind: 'new' };
  }

  if (planRank(target.id) <= planRank(current.id)) {
    const until = currentExpiry.toLocaleDateString('en-GB', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    });
    return {
      kind: 'blocked',
      currentPlan: current,
      currentExpiry,
      message:
        `Your ${current.name} pass is active until ${until}. ` +
        'Move up to a longer plan now, or buy this one again once it ends.',
    };
  }

  const remainingDays = (currentExpiry.getTime() - now.getTime()) / DAY_MS;
  // Only one plan's worth of time is credited; any stacked extra days are
  // carried over to the new end date instead of being thrown away.
  const creditedDays = Math.min(remainingDays, current.durationDays);
  const creditEtb = Math.round((creditedDays * current.priceEtb) / current.durationDays);
  const amountEtb = Math.max(1, Math.round(target.priceEtb - creditEtb));
  const extraDays = Math.max(0, remainingDays - current.durationDays);
  const targetExpiry = new Date(
    now.getTime() + (target.durationDays + extraDays) * DAY_MS,
  );

  return { kind: 'upgrade', currentPlan: current, creditEtb, amountEtb, targetExpiry };
}

/**
 * Premium is additive: buying while still active extends the existing end
 * date rather than replacing it. An expired (or absent) end date starts from
 * now, so a lapsed member is not charged for the gap.
 */
export function premiumExpiresAt(
  currentExpiry: Date | null | undefined,
  planId: string | null | undefined,
  now = new Date(),
): Date {
  const days = planForId(planId)?.durationDays ?? 30;
  const base = currentExpiry && currentExpiry > now ? currentExpiry : now;
  return new Date(base.getTime() + days * DAY_MS);
}

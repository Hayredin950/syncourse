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
 * The shipped prices. These are the fallback, not the truth: an owner can
 * change any tier from the dashboard, and the change is stored in `PlanPricing`
 * (see PricingService). `livePlans` below is what every runtime path reads.
 *
 * Names and durations stay code-owned on purpose — they describe what a pass
 * grants, not what it costs, and letting an edit silently change entitlement
 * length is how a "price change" would hand out free months.
 */
export const DEFAULT_PLANS: Plan[] = [
  { id: '1m', name: '1 Month', durationDays: 30, priceEtb: 149, priceUsd: 1.99, weeklyEtb: 35, isBestValue: false },
  { id: '3m', name: '3 Months', durationDays: 90, priceEtb: 349, priceUsd: 3.99, weeklyEtb: 27, isBestValue: false },
  { id: '6m', name: '6 Months', durationDays: 182, priceEtb: 549, priceUsd: 5.99, weeklyEtb: 21, isBestValue: true },
];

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

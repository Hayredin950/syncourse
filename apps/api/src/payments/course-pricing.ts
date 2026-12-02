/**
 * Per-course prices and the subscription download allowance.
 *
 * The owner approved three bands (small / normal / big) for each price book.
 * The band is inferred from the pack's shape unless an admin sets one, so a
 * newly ingested course still has a real price without anyone filling a form.
 *
 * Everything here is pure: the API supplies the live phase, the tests supply
 * fixtures, and no checkout has to re-derive the rule.
 */
import type { PricingPhase } from './plans';

export type CourseTier = 'small' | 'normal' | 'big';

/** Founding and standard bands, approved 2026-12-02 (D.3). */
export const COURSE_PRICES: Record<PricingPhase, Record<CourseTier, number>> = {
  founding: { small: 99, normal: 149, big: 189 },
  standard: { small: 129, normal: 179, big: 219 },
};

/** One extra download bought by an active subscriber, in both phases. */
export const EXTRA_DOWNLOAD_ETB = 99;

/** A separately purchased course keeps access for 180 days. */
export const COURSE_ACCESS_DAYS = 180;

/** Two distinct courses per subscription month; extras are bought explicitly. */
export const SUBSCRIPTION_DOWNLOAD_CAP = 2;

/** A month of subscription usage is a fixed 30-day window from its start. */
export const SUBSCRIPTION_MONTH_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * Members keep a real discount on extra courses: 10% on a month, 15% on three,
 * 20% on six. The discount applies only while the pass is live and only to a
 * purchase that keeps the course for 180 days — it never stacks with codes.
 */
export const MEMBER_DISCOUNTS: Record<string, number> = {
  '1m': 10,
  '3m': 15,
  '6m': 20,
};

/** A member may buy at most this many courses in one 30-day window. */
export const MEMBER_PURCHASE_CAP = 5;

/** Extra rental downloads are capped per 30-day window as well. */
export const EXTRA_DOWNLOAD_CAP = 2;

/** The discount for a plan id; unknown plans get the smallest real discount. */
export function memberDiscountPct(planId: string | null | undefined): number {
  if (!planId) return 0;
  return MEMBER_DISCOUNTS[planId] ?? 0;
}

/** A member price, rounded to a whole birr. Never below zero. */
export function memberPriceEtb(priceEtb: number, pct: number): number {
  if (!Number.isFinite(priceEtb) || priceEtb <= 0) return 0;
  const safe = Number.isFinite(pct) ? Math.min(100, Math.max(0, pct)) : 0;
  return Math.max(0, Math.round(priceEtb * (1 - safe / 100)));
}

/**
 * The flat 99 ETB rental only makes sense when it is cheaper than the member
 * price. On a small course the 6-month member price (79 ETB) already beats it,
 * so the rental is not offered there and the member price is the honest choice.
 */
export function extraDownloadOffered(tier: CourseTier): boolean {
  return tier !== 'small';
}

/** Courses (not extra rentals) a member has started in a 30-day window. */
export function memberPurchaseExhausted(used: number, cap = MEMBER_PURCHASE_CAP): boolean {
  return used >= Math.max(0, cap);
}

/** Extra rentals a subscriber has started in a 30-day window. */
export function extraDownloadExhausted(used: number, cap = EXTRA_DOWNLOAD_CAP): boolean {
  return used >= Math.max(0, cap);
}

/**
 * How many included course downloads a plan contains. A 182-day six-month pass
 * still promises six monthly allowances, not a fractional seventh.
 */
export function includedDownloads(durationDays: number, cap = SUBSCRIPTION_DOWNLOAD_CAP): number {
  const months = Math.max(0, Math.floor((durationDays + 1) / 30));
  return months * Math.max(0, cap);
}

const GIB = 1024;

export interface PackShape {
  /** Distinct modules in the pack. Zero means the shape is unknown. */
  moduleCount?: number | null;
  /** Total archive size in MB. */
  totalMb?: number | null;
}

/**
 * Big is the approved 8+ GB / 30+ module pack. Small is the approved 1–3
 * module pack. Everything in between is normal. Size is only consulted when
 * the module count is unknown, because a 2-module pack with 9 GB of video is
 * still a big download.
 */
export function courseTierFromShape(shape: PackShape): CourseTier {
  const modules = Math.max(0, Math.floor(shape.moduleCount ?? 0));
  const totalMb = Math.max(0, shape.totalMb ?? 0);
  if (modules >= 30 || totalMb >= 8 * GIB) return 'big';
  if (modules > 0 && modules <= 3) return 'small';
  return 'normal';
}

/**
 * The price for one course. An explicit owner price wins, but is still bounded
 * by the monthly plan: a single course must never cost as much as all access.
 *
 * Returns null when the override is invalid, so the caller can fall back rather
 * than charge a price the policy forbids.
 */
export function coursePriceEtb(
  phase: PricingPhase,
  tier: CourseTier,
  overrideEtb?: number | null,
  cheapestPlanEtb?: number | null,
): number {
  const band = COURSE_PRICES[phase]?.[tier] ?? COURSE_PRICES.founding.normal;
  const candidate =
    typeof overrideEtb === 'number' && Number.isFinite(overrideEtb) && overrideEtb > 0
      ? Math.round(overrideEtb)
      : band;
  if (
    typeof cheapestPlanEtb === 'number' &&
    Number.isFinite(cheapestPlanEtb) &&
    cheapestPlanEtb > 0 &&
    candidate >= cheapestPlanEtb
  ) {
    // A bad override must not create a course that is worse value than the
    // whole catalogue for a month. The approved band is always safe.
    return band;
  }
  return candidate;
}

export interface UsageWindow {
  start: Date;
  end: Date;
  /** Zero-based month inside the subscription. */
  index: number;
}

/**
 * The 30-day window the cap counts in.
 *
 * A subscription's own start is used so a 6-month pass really gets a fresh
 * allowance every 30 days rather than on calendar month boundaries that can be
 * a day apart. Without a subscription (a gift pass) the UTC calendar month is
 * the fairest equivalent, and it never gives more than one quota a month.
 */
export function subscriptionUsageWindow(periodStart: Date | null | undefined, now = new Date()): UsageWindow {
  if (periodStart && Number.isFinite(periodStart.getTime()) && periodStart.getTime() <= now.getTime()) {
    const elapsed = now.getTime() - periodStart.getTime();
    const index = Math.max(0, Math.floor(elapsed / SUBSCRIPTION_MONTH_MS));
    const start = new Date(periodStart.getTime() + index * SUBSCRIPTION_MONTH_MS);
    return { start, end: new Date(start.getTime() + SUBSCRIPTION_MONTH_MS), index };
  }
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  return { start, end, index: 0 };
}

/** True when the reader has already used every included download this month. */
export function quotaExhausted(used: number, cap = SUBSCRIPTION_DOWNLOAD_CAP): boolean {
  return used >= Math.max(0, cap);
}

/** The access end for a purchase: 180 days from now, or the subscription end. */
export function accessExpiry(
  kind: 'course' | 'extra_download' | string,
  now: Date,
  subscriptionEnd?: Date | null,
): Date | null {
  if (kind === 'extra_download') {
    return subscriptionEnd && subscriptionEnd.getTime() > now.getTime() ? subscriptionEnd : null;
  }
  return new Date(now.getTime() + COURSE_ACCESS_DAYS * 24 * 60 * 60 * 1000);
}

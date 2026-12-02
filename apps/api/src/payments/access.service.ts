import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { plansList } from './plans';
import { PricingService } from './pricing.service';
import {
  COURSE_ACCESS_DAYS,
  EXTRA_DOWNLOAD_CAP,
  EXTRA_DOWNLOAD_ETB,
  MEMBER_DISCOUNTS,
  MEMBER_PURCHASE_CAP,
  SUBSCRIPTION_DOWNLOAD_CAP,
  accessExpiry,
  coursePriceEtb,
  courseTierFromShape,
  extraDownloadOffered,
  memberDiscountPct,
  memberPriceEtb,
  quotaExhausted,
  subscriptionUsageWindow,
  type CourseTier,
} from './course-pricing';

export type AccessReason = 'free' | 'owned' | 'subscription' | 'legacy' | 'locked' | 'quota';

export interface CourseQuota {
  used: number;
  limit: number;
  remaining: number;
  windowStart: Date;
  windowEnd: Date;
}

export interface CourseEntitlement {
  canDownload: boolean;
  reason: AccessReason;
  source: string | null;
  premiumActive: boolean;
  /** True for a paid or admin grant, false for a subscription allowance. */
  owned: boolean;
  expiresAt: Date | null;
  quota: CourseQuota | null;
  extraDownloadEtb: number;
  /** True when the flat rental is offered (small courses use the member price). */
  extraDownloadOffered: boolean;
  /** The member price while a pass is active, null for non-members. */
  memberPriceEtb: number | null;
  memberDiscountPct: number;
  /** Rentals already started in this 30-day window. */
  extraDownloads: { used: number; limit: number } | null;
  /** Member-priced courses already bought in this 30-day window. */
  memberPurchases: { used: number; limit: number } | null;
  /** Present only when a `consume` call actually granted a new row. */
  grantedAccessId?: string;
}

type Tx = Prisma.TransactionClient;

/**
 * The one entitlement gate for premium files.
 *
 * It answers three questions that used to live in three places: does this
 * reader have an active plan, do they own this course, and have they used the
 * two included downloads this subscription month. A result is only a hint on
 * read paths; `consume: true` is the write path that actually stamps the grant.
 *
 * New tables are optional at runtime. If the additive SQL has not been applied
 * yet, the service falls back to the old "active plan means unlimited" rule so
 * a deploy cannot lock every paying reader out of a working site.
 */
@Injectable()
export class AccessService {
  private readonly logger = new Logger(AccessService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly pricing: PricingService,
  ) {}

  /** The active monthly cap, with an env override for a staged rollout. */
  private cap(): number {
    if (process.env.COURSE_DOWNLOAD_CAP_ENABLED === 'false') return Number.POSITIVE_INFINITY;
    const raw = Number(process.env.COURSE_DOWNLOAD_CAP);
    return Number.isFinite(raw) && raw >= 0 ? Math.floor(raw) : SUBSCRIPTION_DOWNLOAD_CAP;
  }

  private async premiumState(
    userId: string | undefined,
    now: Date,
  ): Promise<{ active: boolean; expiresAt: Date | null }> {
    if (!userId) return { active: false, expiresAt: null };
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { planType: true, planExpiresAt: true },
    });
    if (!user || user.planType !== 'premium') return { active: false, expiresAt: null };
    if (user.planExpiresAt && user.planExpiresAt.getTime() <= now.getTime()) {
      return { active: false, expiresAt: user.planExpiresAt };
    }
    return { active: true, expiresAt: user.planExpiresAt };
  }

  /** True while the reader's pass is live. Used by early-access gating. */
  async isPremiumActive(userId: string | undefined, now = new Date()): Promise<boolean> {
    return (await this.premiumState(userId, now)).active;
  }

  private async activeSubscription(userId: string, now: Date) {
    return this.prisma.subscription
      .findFirst({
        where: { userId, status: 'approved', periodEnd: { gt: now } },
        orderBy: { periodEnd: 'desc' },
        select: { id: true, planName: true, periodStart: true, periodEnd: true },
      })
      .catch((err) => {
        if (isMissingTable(err)) return null;
        throw err;
      });
  }

  /**
   * The current active grant for a course, if any. Subscription access and a
   * purchase are deliberately the same shape here: both are a row that either
   * has no end or has not reached it yet.
   */
  private async activeGrant(userId: string, courseId: string, now: Date) {
    return this.prisma.courseAccess.findFirst({
      where: {
        userId,
        courseId,
        status: 'active',
        downloadAllowed: true,
        OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  /**
   * Resolve the per-course price and band.
   *
   * The owner's row wins, but an override that is not below the monthly plan
   * is ignored in favour of the approved band — the policy is enforced at read
   * time, not only in the admin form that wrote it.
   */
  async priceFor(course: { id: string; isPremium: boolean }): Promise<{
    tier: CourseTier;
    priceEtb: number;
    extraDownloadEtb: number;
    extraDownloadOffered: boolean;
    memberPrices: Record<string, number>;
    phase: string;
  }> {
    const [override, files, phase, plans] = await Promise.all([
      this.prisma.coursePricing.findUnique({ where: { courseId: course.id } }).catch((err) => {
        if (isMissingTable(err)) return null;
        throw err;
      }),
      this.prisma.telegramCourseLink
        .findMany({
          where: { courseId: course.id },
          select: { moduleTitle: true, moduleOrder: true, fileSizeMb: true },
        })
        .catch(() => []),
      this.pricing.currentPhase(),
      this.pricing.list(),
    ]);

    const moduleKeys = new Set(
      files.map((f) => f.moduleTitle?.trim() || `order:${f.moduleOrder}`).filter(Boolean),
    );
    const totalMb = files.reduce((sum, f) => sum + (f.fileSizeMb ?? 0), 0);
    const inferred = courseTierFromShape({ moduleCount: moduleKeys.size, totalMb });
    const tier =
      override?.tier === 'small' || override?.tier === 'normal' || override?.tier === 'big'
        ? override.tier
        : inferred;
    const cheapest = Math.min(...plans.map((p) => p.priceEtb));
    const priceEtb = coursePriceEtb(phase, tier, override?.priceEtb, cheapest);
    const memberPrices: Record<string, number> = {};
    for (const [planId, pct] of Object.entries(MEMBER_DISCOUNTS)) {
      memberPrices[planId] = memberPriceEtb(priceEtb, pct);
    }
    return {
      tier,
      priceEtb,
      extraDownloadEtb: EXTRA_DOWNLOAD_ETB,
      extraDownloadOffered: extraDownloadOffered(tier),
      memberPrices,
      phase,
    };
  }

  /**
   * Decide whether this reader may download this course now.
   *
   * `consume` stamps a subscription grant when one is available. Callers that
   * only want to render a lock state must leave it false, so opening a course
   * page never spends one of the two included downloads.
   */
  /** Fill the fields every entitlement shares, so no path can forget a cap. */
  private entitlementBase(
    overrides: Partial<CourseEntitlement> & { canDownload: boolean; reason: AccessReason },
  ): CourseEntitlement {
    return {
      source: null,
      premiumActive: false,
      owned: false,
      expiresAt: null,
      quota: null,
      extraDownloadEtb: EXTRA_DOWNLOAD_ETB,
      extraDownloadOffered: true,
      memberPriceEtb: null,
      memberDiscountPct: 0,
      extraDownloads: null,
      memberPurchases: null,
      ...overrides,
    };
  }

  /**
   * The member view for an active pass: the discount tied to the plan length,
   * the real member price for this course, and the two 30-day caps. The counts
   * come from the same helpers the checkout uses, so a disabled button and a
   * refused order can never disagree.
   */
  private async memberView(
    userId: string,
    sub: { planName?: string | null; periodStart?: Date | null } | null,
    price: { priceEtb: number; extraDownloadOffered: boolean },
    now: Date,
  ) {
    // A gift pass has no Subscription row, so the plan it granted comes from the
    // redemption. Without this a comped member saw 0% on the course page while
    // the checkout (which does read the redemption) applied the real discount.
    let planId = sub?.planName ?? null;
    if (!planId) {
      const redemption = await this.prisma.redeemRedemption
        .findFirst({
          where: { userId },
          orderBy: { redeemedAt: 'desc' },
          include: { code: { select: { planName: true } } },
        })
        .catch((err) => {
          if (isMissingTable(err)) return null;
          throw err;
        });
      planId = redemption?.code.planName ?? null;
    }
    const pct = memberDiscountPct(planId);
    const [extraUsed, purchaseUsed] = await Promise.all([
      this.extraDownloadCount(userId, now),
      this.memberPurchaseCount(userId, now),
    ]);
    return {
      memberDiscountPct: pct,
      memberPriceEtb: memberPriceEtb(price.priceEtb, pct),
      extraDownloadOffered: price.extraDownloadOffered,
      extraDownloads: { used: extraUsed, limit: EXTRA_DOWNLOAD_CAP },
      memberPurchases: { used: purchaseUsed, limit: MEMBER_PURCHASE_CAP },
    };
  }

  /** Rentals started in the rolling 30-day window the checkout enforces. */
  async extraDownloadCount(userId: string, now = new Date()): Promise<number> {
    return this.prisma.courseOrder
      .count({
        where: {
          userId,
          kind: 'extra_download',
          status: { in: ['pending', 'approved'] },
          createdAt: { gte: new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000) },
        },
      })
      .catch((err) => {
        if (isMissingTable(err)) return 0;
        throw err;
      });
  }

  /**
   * Course orders bought below the regular band in the rolling 30-day window.
   * Comparing the charged amount with the live price is what separates a member
   * purchase from a full-price one without adding a column to `CourseOrder`.
   */
  async memberPurchaseCount(userId: string, now = new Date()): Promise<number> {
    const since = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
    const orders = await this.prisma.courseOrder
      .findMany({
        where: {
          userId,
          kind: 'course',
          status: { in: ['pending', 'approved'] },
          createdAt: { gte: since },
        },
        select: { courseId: true, amountEtb: true },
      })
      .catch((err) => {
        if (isMissingTable(err)) return [] as { courseId: string; amountEtb: number }[];
        throw err;
      });
    let discounted = 0;
    for (const order of orders) {
      const course = await this.prisma.course.findUnique({
        where: { id: order.courseId },
        select: { id: true, isPremium: true },
      });
      if (!course) continue;
      const price = await this.priceFor(course);
      if (order.amountEtb < price.priceEtb) discounted += 1;
    }
    return discounted;
  }

  async entitlement(
    userId: string | undefined,
    course: { id: string; isPremium: boolean },
    opts: { consume?: boolean } = {},
  ): Promise<CourseEntitlement> {
    const now = new Date();
    if (!course.isPremium) {
      return this.entitlementBase({ canDownload: true, reason: 'free' });
    }

    const premium = await this.premiumState(userId, now);
    if (!userId) {
      return this.entitlementBase({ canDownload: false, reason: 'locked' });
    }

    let grant: Awaited<ReturnType<AccessService['activeGrant']>> = null;
    let newTables = true;
    try {
      grant = await this.activeGrant(userId, course.id, now);
    } catch (err) {
      if (!isMissingTable(err)) throw err;
      newTables = false;
    }

    const member = premium.active
      ? await this.memberView(
          userId,
          await this.activeSubscription(userId, now),
          await this.priceFor(course),
          now,
        )
      : null;

    if (grant) {
      return this.entitlementBase({
        canDownload: true,
        reason: grant.source === 'subscription' ? 'subscription' : 'owned',
        source: grant.source,
        premiumActive: premium.active,
        owned: grant.source !== 'subscription',
        expiresAt: grant.expiresAt,
        ...(member ?? {}),
      });
    }

    // Pre-migration behaviour: an active plan still unlocks premium files. This
    // is the only path that ignores the cap, and it disappears from every
    // deployment that has the additive SQL applied.
    if (!newTables) {
      return premium.active
        ? this.entitlementBase({
            canDownload: true,
            reason: 'legacy',
            source: 'premium',
            premiumActive: true,
            expiresAt: premium.expiresAt,
            ...(member ?? {}),
          })
        : this.entitlementBase({ canDownload: false, reason: 'locked' });
    }

    if (!premium.active) {
      return this.entitlementBase({ canDownload: false, reason: 'locked' });
    }

    const sub = await this.activeSubscription(userId, now);
    const window = subscriptionUsageWindow(sub?.periodStart, now);
    const limit = this.cap();
    if (!Number.isFinite(limit)) {
      return this.entitlementBase({
        canDownload: true,
        reason: 'subscription',
        source: 'subscription',
        premiumActive: true,
        expiresAt: sub?.periodEnd ?? premium.expiresAt,
        ...(member ?? {}),
      });
    }

    if (!opts.consume) {
      const used = await this.prisma.courseAccess.count({
        where: {
          userId,
          source: 'subscription',
          status: 'active',
          createdAt: { gte: window.start, lt: window.end },
        },
      });
      const quota = {
        used,
        limit,
        remaining: Math.max(0, limit - used),
        windowStart: window.start,
        windowEnd: window.end,
      };
      if (quotaExhausted(used, limit)) {
        return this.entitlementBase({
          canDownload: false,
          reason: 'quota',
          premiumActive: true,
          expiresAt: sub?.periodEnd ?? premium.expiresAt,
          quota,
          ...(member ?? {}),
        });
      }
      return this.entitlementBase({
        canDownload: true,
        reason: 'subscription',
        source: 'subscription',
        premiumActive: true,
        expiresAt: sub?.periodEnd ?? premium.expiresAt,
        quota,
        ...(member ?? {}),
      });
    }

    const consumed = await this.consumeSubscriptionGrant(
      userId,
      course.id,
      sub,
      window,
      premium.expiresAt,
      limit,
    );
    // Re-read the caps after the write so the response counts the allowance it
    // just spent; otherwise the page would say 2 of 2 left immediately after.
    const after = member
      ? await this.memberView(userId, sub, await this.priceFor(course), now)
      : null;
    return this.entitlementBase({
      canDownload: consumed.ok,
      reason: consumed.ok ? 'subscription' : 'quota',
      source: consumed.ok ? 'subscription' : null,
      premiumActive: true,
      expiresAt: consumed.expiresAt ?? sub?.periodEnd ?? premium.expiresAt,
      quota: {
        used: consumed.used,
        limit,
        remaining: Math.max(0, limit - consumed.used),
        windowStart: window.start,
        windowEnd: window.end,
      },
      ...(after ?? member ?? {}),
      ...(consumed.grantedAccessId ? { grantedAccessId: consumed.grantedAccessId } : {}),
    });
  }

  /**
   * Stamp one allowance, serialised per user.
   *
   * Counting and inserting without a lock lets two taps at 1/2 both pass and
   * land a third course. A Postgres transaction advisory lock on the user id
   * makes the count and the insert one decision. A retry after the same course
   * was granted is idempotent through `grantKey`.
   */
  private async consumeSubscriptionGrant(
    userId: string,
    courseId: string,
    sub: { id: string; periodEnd: Date | null } | null,
    window: { start: Date; end: Date },
    planExpiry: Date | null,
    limit: number,
  ): Promise<{ ok: boolean; used: number; expiresAt: Date | null; grantedAccessId?: string }> {
    const expiresAt = sub?.periodEnd ?? planExpiry;
    const grantKey = sub?.id
      ? `sub:${sub.id}:${courseId}`
      : `gift:${userId}:${courseId}:${expiresAt?.toISOString() ?? 'forever'}`;

    try {
      return await this.prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(CAST(${userId} AS text)))`;

        const existing = await tx.courseAccess.findFirst({
          where: {
            userId,
            courseId,
            status: 'active',
            downloadAllowed: true,
            OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
          },
        });
        if (existing) {
          return { ok: true, used: 0, expiresAt: existing.expiresAt, grantedAccessId: existing.id };
        }

        const used = await tx.courseAccess.count({
          where: {
            userId,
            source: 'subscription',
            status: 'active',
            createdAt: { gte: window.start, lt: window.end },
          },
        });
        if (quotaExhausted(used, limit)) {
          return { ok: false, used, expiresAt };
        }

        const row = await tx.courseAccess.create({
          data: {
            userId,
            courseId,
            source: 'subscription',
            grantKey,
            startsAt: new Date(),
            expiresAt,
            downloadAllowed: true,
            status: 'active',
          },
          select: { id: true },
        });
        return { ok: true, used: used + 1, expiresAt, grantedAccessId: row.id };
      });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        // Another request granted the same course between the check and the
        // insert. That is a success for this reader, not a second allowance.
        const existing = await this.activeGrant(userId, courseId, new Date());
        if (existing) return { ok: true, used: 0, expiresAt: existing.expiresAt, grantedAccessId: existing.id };
      }
      throw err;
    }
  }

  /**
   * Grant the access attached to a paid course order. Runs inside the payment
   * claim transaction so a completed payment and its entitlement commit
   * together.
   */
  async grantForOrder(
    tx: Tx,
    order: { id: string; userId: string; courseId: string; kind: string; accessDays: number },
    subscriptionEnd: Date | null,
    now = new Date(),
  ) {
    const source = order.kind === 'extra_download' ? 'extra_download' : 'purchase';
    const expiresAt =
      order.kind === 'extra_download'
        ? accessExpiry('extra_download', now, subscriptionEnd)
        : new Date(now.getTime() + Math.max(1, order.accessDays || COURSE_ACCESS_DAYS) * 24 * 60 * 60 * 1000);
    return tx.courseAccess.upsert({
      where: { orderId: order.id },
      create: {
        userId: order.userId,
        courseId: order.courseId,
        source,
        orderId: order.id,
        grantKey: `order:${order.id}`,
        startsAt: now,
        expiresAt,
        downloadAllowed: true,
        status: 'active',
      },
      update: {},
    });
  }

  /** Admin grant: a real dated row with an audit-friendly source. */
  async grantManual(input: {
    userId: string;
    courseId: string;
    days?: number | null;
    source?: string;
  }) {
    const now = new Date();
    const days = input.days ?? COURSE_ACCESS_DAYS;
    return this.prisma.courseAccess.create({
      data: {
        userId: input.userId,
        courseId: input.courseId,
        source: input.source ?? 'admin',
        startsAt: now,
        expiresAt: days > 0 ? new Date(now.getTime() + days * 24 * 60 * 60 * 1000) : null,
        downloadAllowed: true,
        status: 'active',
      },
    });
  }

  /** Revocation is a status change; the row and its reason stay for support. */
  async revoke(accessId: string, reason: string) {
    const row = await this.prisma.courseAccess.findUnique({ where: { id: accessId } });
    if (!row) throw new NotFoundException('Course access not found');
    return this.prisma.courseAccess.update({
      where: { id: accessId },
      data: { status: 'revoked', revokedAt: new Date(), revokedReason: reason },
    });
  }

  /** Every grant a reader holds, newest first — the Me page library. */
  async mine(userId: string) {
    return this.prisma.courseAccess.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      include: {
        course: { select: { title: true, slug: true, thumbnailUrl: true } },
        order: { select: { kind: true, amountEtb: true, currency: true, approvedAt: true } },
      },
    });
  }

  /** Extend subscription grants when a plan is upgraded or renewed. */
  async extendSubscriptionGrants(userId: string, newEnd: Date) {
    return this.prisma.courseAccess
      .updateMany({
        where: {
          userId,
          source: 'subscription',
          status: 'active',
          OR: [{ expiresAt: null }, { expiresAt: { lt: newEnd } }],
        },
        data: { expiresAt: newEnd },
      })
      .catch((err) => {
        if (isMissingTable(err)) return { count: 0 };
        throw err;
      });
  }

  /** Expire subscription rows once the plan ends. Purchases are untouched. */
  async expireSubscriptionGrants(now = new Date()) {
    return this.prisma.courseAccess
      .updateMany({
        where: { source: 'subscription', status: 'active', expiresAt: { lte: now } },
        data: { status: 'expired' },
      })
      .catch((err) => {
        if (isMissingTable(err)) return { count: 0 };
        this.logger.warn(`Could not expire subscription course access: ${(err as Error).message}`);
        return { count: 0 };
      });
  }
}

/**
 * Prisma reports a missing table as P2021. The message check keeps this safe on
 * the raw-SQL paths that do not carry the code.
 */
export function isMissingTable(err: unknown): boolean {
  if (err instanceof Prisma.PrismaClientKnownRequestError) {
    if (err.code === 'P2021' || err.code === 'P2022') return true;
  }
  const message = err instanceof Error ? err.message : String(err ?? '');
  return /does not exist|relation .* does not exist|column .* does not exist/i.test(message);
}

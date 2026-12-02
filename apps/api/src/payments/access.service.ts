import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { plansList } from './plans';
import { PricingService } from './pricing.service';
import {
  COURSE_ACCESS_DAYS,
  EXTRA_DOWNLOAD_ETB,
  SUBSCRIPTION_DOWNLOAD_CAP,
  accessExpiry,
  coursePriceEtb,
  courseTierFromShape,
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
    return { tier, priceEtb, extraDownloadEtb: EXTRA_DOWNLOAD_ETB, phase };
  }

  /**
   * Decide whether this reader may download this course now.
   *
   * `consume` stamps a subscription grant when one is available. Callers that
   * only want to render a lock state must leave it false, so opening a course
   * page never spends one of the two included downloads.
   */
  async entitlement(
    userId: string | undefined,
    course: { id: string; isPremium: boolean },
    opts: { consume?: boolean } = {},
  ): Promise<CourseEntitlement> {
    const now = new Date();
    if (!course.isPremium) {
      return {
        canDownload: true,
        reason: 'free',
        source: null,
        premiumActive: false,
        owned: false,
        expiresAt: null,
        quota: null,
        extraDownloadEtb: EXTRA_DOWNLOAD_ETB,
      };
    }

    const premium = await this.premiumState(userId, now);
    if (!userId) {
      return {
        canDownload: false,
        reason: 'locked',
        source: null,
        premiumActive: false,
        owned: false,
        expiresAt: null,
        quota: null,
        extraDownloadEtb: EXTRA_DOWNLOAD_ETB,
      };
    }

    let grant: Awaited<ReturnType<AccessService['activeGrant']>> = null;
    let newTables = true;
    try {
      grant = await this.activeGrant(userId, course.id, now);
    } catch (err) {
      if (!isMissingTable(err)) throw err;
      newTables = false;
    }

    if (grant) {
      return {
        canDownload: true,
        reason: grant.source === 'subscription' ? 'subscription' : 'owned',
        source: grant.source,
        premiumActive: premium.active,
        owned: grant.source !== 'subscription',
        expiresAt: grant.expiresAt,
        quota: null,
        extraDownloadEtb: EXTRA_DOWNLOAD_ETB,
      };
    }

    // Pre-migration behaviour: an active plan still unlocks premium files. This
    // is the only path that ignores the cap, and it disappears from every
    // deployment that has the additive SQL applied.
    if (!newTables) {
      return premium.active
        ? {
            canDownload: true,
            reason: 'legacy',
            source: 'premium',
            premiumActive: true,
            owned: false,
            expiresAt: premium.expiresAt,
            quota: null,
            extraDownloadEtb: EXTRA_DOWNLOAD_ETB,
          }
        : {
            canDownload: false,
            reason: 'locked',
            source: null,
            premiumActive: false,
            owned: false,
            expiresAt: null,
            quota: null,
            extraDownloadEtb: EXTRA_DOWNLOAD_ETB,
          };
    }

    if (!premium.active) {
      return {
        canDownload: false,
        reason: 'locked',
        source: null,
        premiumActive: false,
        owned: false,
        expiresAt: null,
        quota: null,
        extraDownloadEtb: EXTRA_DOWNLOAD_ETB,
      };
    }

    const sub = await this.activeSubscription(userId, now);
    const window = subscriptionUsageWindow(sub?.periodStart, now);
    const limit = this.cap();
    if (!Number.isFinite(limit)) {
      return {
        canDownload: true,
        reason: 'subscription',
        source: 'subscription',
        premiumActive: true,
        owned: false,
        expiresAt: sub?.periodEnd ?? premium.expiresAt,
        quota: null,
        extraDownloadEtb: EXTRA_DOWNLOAD_ETB,
      };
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
        return {
          canDownload: false,
          reason: 'quota',
          source: null,
          premiumActive: true,
          owned: false,
          expiresAt: sub?.periodEnd ?? premium.expiresAt,
          quota,
          extraDownloadEtb: EXTRA_DOWNLOAD_ETB,
        };
      }
      return {
        canDownload: true,
        reason: 'subscription',
        source: 'subscription',
        premiumActive: true,
        owned: false,
        expiresAt: sub?.periodEnd ?? premium.expiresAt,
        quota,
        extraDownloadEtb: EXTRA_DOWNLOAD_ETB,
      };
    }

    const consumed = await this.consumeSubscriptionGrant(
      userId,
      course.id,
      sub,
      window,
      premium.expiresAt,
      limit,
    );
    return {
      canDownload: consumed.ok,
      reason: consumed.ok ? 'subscription' : 'quota',
      source: consumed.ok ? 'subscription' : null,
      premiumActive: true,
      owned: false,
      expiresAt: consumed.expiresAt ?? sub?.periodEnd ?? premium.expiresAt,
      quota: {
        used: consumed.used,
        limit,
        remaining: Math.max(0, limit - consumed.used),
        windowStart: window.start,
        windowEnd: window.end,
      },
      extraDownloadEtb: EXTRA_DOWNLOAD_ETB,
      ...(consumed.grantedAccessId ? { grantedAccessId: consumed.grantedAccessId } : {}),
    };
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

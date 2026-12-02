import { BadRequestException, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import type { PlanPricing } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  FOUNDING_MAX_PAID,
  type Plan,
  type PricingPhase,
  type PricingPhaseState,
  plansForPhase,
  resolvePricingPhase,
  plansList,
  setPlans,
} from './plans';

/** A saved price must be positive but not absurd — cents are not a price. */
const MAX_ETB = 1_000_000;
const MAX_USD = 100_000;

/**
 * The bridge between the dashboard's price editor and the running API.
 *
 * Prices used to be constants in `plans.ts`, so changing a tier meant a code
 * change and a redeploy, and the checkout could keep charging the old amount.
 * There are now two shipped books (founding and standard); this service picks
 * the active one from the launch rules, overlays any `PlanPricing` rows, and
 * publishes the result to `livePlans`, which every checkout, proration and
 * activation path reads synchronously.
 *
 * The cache is deliberately short (60 s): a save refreshes immediately, and a
 * container that did not handle the save picks the change up within a minute.
 * A failed read keeps the last good list rather than reverting to old prices.
 */
@Injectable()
export class PricingService implements OnModuleInit {
  private readonly logger = new Logger(PricingService.name);
  private loadedAt = 0;
  private loading: Promise<Plan[]> | null = null;
  private warned = false;
  private phaseState: PricingPhaseState = {
    phase: 'founding',
    endsAt: null,
    paidCount: 0,
    maxPaid: FOUNDING_MAX_PAID,
    closedBy: null,
  };

  constructor(private readonly prisma: PrismaService) {}

  async onModuleInit() {
    // Warm the cache so the first checkout already sees saved prices. A missing
    // table (before the additive SQL is applied) is not fatal: the defaults
    // are a valid price list.
    await this.ensureFresh(true).catch(() => undefined);
  }

  /** The list every runtime path charges from. */
  async list(): Promise<Plan[]> {
    await this.ensureFresh();
    return plansList();
  }

  /** The active book, for per-course bands that must follow the same phase. */
  async currentPhase(): Promise<PricingPhase> {
    await this.ensureFresh();
    return this.phaseState.phase;
  }

  /** What the dashboard and the checkout should say about the founding window. */
  phaseStateView(): PricingPhaseState {
    return { ...this.phaseState };
  }

  async ensureFresh(force = false): Promise<Plan[]> {
    if (!force && Date.now() - this.loadedAt < 60_000) return plansList();
    if (this.loading) return this.loading;
    this.loading = this.load()
      .catch((err) => {
        if (!this.warned) {
          this.warned = true;
          this.logger.warn(
            `Premium prices could not be read; keeping the current list (${(err as Error).message})`,
          );
        }
        return plansList();
      })
      .finally(() => {
        this.loading = null;
      });
    return this.loading;
  }

  private async load(): Promise<Plan[]> {
    const [rows, paidCount] = await Promise.all([
      this.prisma.planPricing.findMany(),
      this.paidCustomerCount(),
    ]);

    const phase = resolvePricingPhase({
      paidCount,
      endsAt: foundingDeadline(),
      maxPaid: foundingMaxPaid(),
    });
    const base = plansForPhase(phase.phase);
    const byId = new Map(rows.map((row) => [row.planId, row]));
    const merged = base.map((plan) => {
      const row = byId.get(plan.id);
      if (!row) return { ...plan };
      return {
        ...plan,
        priceEtb: saneEtb(row.priceEtb, plan.priceEtb),
        priceUsd: saneUsd(row.priceUsd, plan.priceUsd),
        weeklyEtb: saneEtb(row.weeklyEtb, plan.weeklyEtb),
        isBestValue: Boolean(row.isBestValue),
      };
    });
    // Exactly one tier may carry the badge; if two rows somehow both say yes,
    // the longest plan wins rather than the badge flickering between cards.
    const best = [...merged].reverse().find((p) => p.isBestValue);
    merged.forEach((p) => {
      p.isBestValue = p.id === best?.id;
    });
    setPlans(merged);
    this.phaseState = phase;
    this.loadedAt = Date.now();
    return merged;
  }

  /**
   * How many distinct readers have ever paid. This is the 300-customer cap,
   * not a revenue count: a refunded or expired pass still means the launch
   * offer reached a real customer.
   */
  private async paidCustomerCount(): Promise<number> {
    try {
      const rows = await this.prisma.$queryRaw<Array<{ count: bigint | number }>>`
        SELECT COUNT(DISTINCT "userId") AS "count"
        FROM "Subscription"
        WHERE "status" = 'approved'`;
      return Number(rows[0]?.count ?? 0);
    } catch {
      // Before the payments tables exist the count is unknown, not fatal.
      return 0;
    }
  }

  /** Dashboard payload: live prices, active phase, and when/who last changed. */
  async overview() {
    const plans = await this.ensureFresh(true);
    const rows: PlanPricing[] = await this.prisma.planPricing.findMany().catch(() => []);
    const byId = new Map(rows.map((row) => [row.planId, row]));
    const defaults = plansForPhase(this.phaseState.phase);
    return {
      phase: this.phaseState.phase,
      founding: {
        endsAt: this.phaseState.endsAt,
        paidCount: this.phaseState.paidCount,
        maxPaid: this.phaseState.maxPaid,
        closedBy: this.phaseState.closedBy,
      },
      plans: plans.map((plan) => {
        const row = byId.get(plan.id);
        const fallback = defaults.find((p) => p.id === plan.id);
        return {
          ...plan,
          defaultPriceEtb: fallback?.priceEtb ?? plan.priceEtb,
          defaultPriceUsd: fallback?.priceUsd ?? plan.priceUsd,
          defaultWeeklyEtb: fallback?.weeklyEtb ?? plan.weeklyEtb,
          updatedAt: row?.updatedAt ?? null,
          updatedBy: row?.updatedBy ?? null,
        };
      }),
    };
  }

  /**
   * Save one tier's prices. Staff authorisation happens in AdminService; this
   * method only rejects values the checkout could not honour.
   */
  async update(
    actorId: string,
    planId: string,
    patch: { priceEtb?: number; priceUsd?: number; weeklyEtb?: number; isBestValue?: boolean },
  ) {
    const base = plansForPhase(this.phaseState.phase).find((p) => p.id === planId);
    if (!base) throw new BadRequestException('Unknown plan');

    const current = plansList().find((p) => p.id === planId) ?? base;
    const priceEtb = patch.priceEtb ?? current.priceEtb;
    const priceUsd = patch.priceUsd ?? current.priceUsd;
    const weeklyEtb = patch.weeklyEtb ?? current.weeklyEtb;

    if (!Number.isFinite(priceEtb) || priceEtb < 1 || priceEtb > MAX_ETB) {
      throw new BadRequestException('The ETB price must be between 1 and 1,000,000.');
    }
    if (!Number.isFinite(priceUsd) || priceUsd < 0 || priceUsd > MAX_USD) {
      throw new BadRequestException('The USD price must be between 0 and 100,000.');
    }
    if (!Number.isFinite(weeklyEtb) || weeklyEtb < 0 || weeklyEtb > MAX_ETB) {
      throw new BadRequestException('The weekly equivalent must be between 0 and 1,000,000 ETB.');
    }

    const isBestValue = patch.isBestValue ?? current.isBestValue;
    const data = {
      priceEtb: Math.round(priceEtb),
      priceUsd: Math.round(priceUsd * 100) / 100,
      weeklyEtb: Math.round(weeklyEtb),
      isBestValue: Boolean(isBestValue),
      updatedBy: actorId,
    };

    await this.prisma.$transaction(async (tx) => {
      if (data.isBestValue) {
        // The badge is singular: clear the others before saving this one, so
        // the two cards cannot both claim "best value".
        await tx.planPricing.updateMany({
          where: { planId: { not: planId } },
          data: { isBestValue: false },
        });
      }
      await tx.planPricing.upsert({
        where: { planId },
        create: { planId, ...data },
        update: data,
      });
    });

    return this.overview();
  }

  /** Drop the override and go back to the active book's price for this tier. */
  async reset(actorId: string, planId: string) {
    if (!plansForPhase(this.phaseState.phase).some((p) => p.id === planId)) {
      throw new BadRequestException('Unknown plan');
    }
    await this.prisma.planPricing.deleteMany({ where: { planId } });
    await this.ensureFresh(true);
    this.logger.log(`Premium price for ${planId} reset to the phase default by ${actorId}`);
    return this.overview();
  }
}

/**
 * The launch deadline. It is intentionally explicit: the founding offer must
 * not start burning days before the owner actually opens the doors, and the
 * database already contains the owner's test purchases. Set this once, at
 * launch, to the real 90-day deadline.
 */
function foundingDeadline(): Date | null {
  const raw = process.env.PRICING_FOUNDING_ENDS_AT?.trim();
  if (!raw) return null;
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? null : date;
}

function foundingMaxPaid(): number {
  const raw = Number(process.env.PRICING_FOUNDING_MAX_PAID);
  return Number.isFinite(raw) && raw >= 1 ? Math.floor(raw) : FOUNDING_MAX_PAID;
}

function saneEtb(value: number | null | undefined, fallback: number): number {
  return Number.isFinite(value) && (value as number) >= 0 ? Math.round(value as number) : fallback;
}

function saneUsd(value: number | null | undefined, fallback: number): number {
  return Number.isFinite(value) && (value as number) >= 0 ? (value as number) : fallback;
}

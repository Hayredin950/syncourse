import { BadRequestException, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import type { PlanPricing } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  DEFAULT_PLANS,
  type Plan,
  plansList,
  resetPlans,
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
 * Overrides now live in `PlanPricing`; this service merges them into the
 * shipped defaults and publishes the result to `livePlans`, which every
 * checkout, proration and activation path reads synchronously.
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
    const rows = await this.prisma.planPricing.findMany();
    const byId = new Map(rows.map((row) => [row.planId, row]));
    const merged = DEFAULT_PLANS.map((plan) => {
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
    this.loadedAt = Date.now();
    return merged;
  }

  /** Dashboard payload: live prices plus when/who last changed them. */
  async overview() {
    const plans = await this.ensureFresh(true);
    const rows: PlanPricing[] = await this.prisma.planPricing.findMany().catch(() => []);
    const byId = new Map(rows.map((row) => [row.planId, row]));
    return {
      plans: plans.map((plan) => {
        const row = byId.get(plan.id);
        return {
          ...plan,
          defaultPriceEtb: DEFAULT_PLANS.find((p) => p.id === plan.id)?.priceEtb ?? plan.priceEtb,
          defaultPriceUsd: DEFAULT_PLANS.find((p) => p.id === plan.id)?.priceUsd ?? plan.priceUsd,
          defaultWeeklyEtb: DEFAULT_PLANS.find((p) => p.id === plan.id)?.weeklyEtb ?? plan.weeklyEtb,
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
    const base = DEFAULT_PLANS.find((p) => p.id === planId);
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

  /** Drop the override and go back to the shipped price for this tier. */
  async reset(actorId: string, planId: string) {
    if (!DEFAULT_PLANS.some((p) => p.id === planId)) {
      throw new BadRequestException('Unknown plan');
    }
    const deleted = await this.prisma.planPricing.deleteMany({ where: { planId } });
    if (deleted.count === 0) resetPlans();
    await this.ensureFresh(true);
    this.logger.log(`Premium price for ${planId} reset to the default by ${actorId}`);
    return this.overview();
  }
}

function saneEtb(value: number | null | undefined, fallback: number): number {
  return Number.isFinite(value) && (value as number) >= 0 ? Math.round(value as number) : fallback;
}

function saneUsd(value: number | null | undefined, fallback: number): number {
  return Number.isFinite(value) && (value as number) >= 0 ? (value as number) : fallback;
}

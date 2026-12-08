import {
  BadGatewayException,
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { timingSafeEqual } from 'node:crypto';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { pdfText } from '../common/pdf-text';
import { PrismaService } from '../prisma/prisma.service';
import { EmailService } from '../email/email.service';
import { planChange, planForId, plansList, premiumExpiresAt } from './plans';
import { expirePremium, type PremiumExpiryResult } from './premium-expiry';
import { AccessService, isMissingTable } from './access.service';
import {
  COURSE_ACCESS_DAYS,
  COURSE_PRICES,
  EXTRA_DOWNLOAD_CAP,
  EXTRA_DOWNLOAD_ETB,
  MEMBER_DISCOUNTS,
  MEMBER_PURCHASE_CAP,
  SUBSCRIPTION_DOWNLOAD_CAP,
  extraDownloadExhausted,
  includedDownloads,
  memberDiscountPct,
  memberPriceEtb,
  memberPurchaseExhausted,
} from './course-pricing';
import { EARLY_ACCESS_DAYS, isEarlyAccess } from '../common/early-access';
import { assistantDailyCaps } from '../common/assistant-caps';
import { TikurPayClient } from './tikurpay.client';
import { PricingService } from './pricing.service';
import { buildPaymentAlert, type PaymentAlert } from './payment-alert';

/**
 * Kept as a re-export so callers that import plans from the service keep
 * working. The definitions and the expiry math live in `plans.ts` so admin
 * approval and this service can never disagree again.
 */
export { PLANS } from './plans';

@Injectable()
export class PaymentsService {
  private readonly logger = new Logger(PaymentsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly email: EmailService,
    private readonly tikur: TikurPayClient,
    private readonly pricing: PricingService,
    private readonly access: AccessService,
  ) {}

  /**
   * The live price list. Dashboard edits are stored, so the web and the app
   * both read the same numbers the checkout will charge.
   */
  async plans() {
    return this.pricing.list();
  }

  /**
   * The real per-course rules, for the checkout comparison.
   *
   * Every number comes from the same constants the checkout charges, so the
   * page cannot drift into advertising a cap or price the API does not honour.
   */
  async coursePricingSummary() {
    const [phase, plans] = await Promise.all([
      this.pricing.currentPhase(),
      this.pricing.list(),
    ]);
    const bands = COURSE_PRICES[phase] ?? COURSE_PRICES.founding;
    const cheapestPlanEtb = Math.min(...plans.map((p) => p.priceEtb));
    const cheapest = Number.isFinite(cheapestPlanEtb) ? cheapestPlanEtb : null;
    const monthly = plans.find((p) => p.id === '1m') ?? plans[0] ?? null;
    const caps = assistantDailyCaps();
    const discounts = Object.fromEntries(plans.map((p) => [p.id, memberDiscountPct(p.id)]));
    const discountValues = Object.values(discounts).filter((n) => n > 0);
    const minDiscount = discountValues.length ? Math.min(...discountValues) : 0;
    const maxDiscount = discountValues.length ? Math.max(...discountValues) : 0;

    // Table B: every number is derived from the live plan list, so a price
    // change moves the saving, the per-download cost and the member price
    // together. Nothing here is typed into a screen.
    const planRows = plans.map((p) => {
      const months = Math.max(1, Math.round(p.durationDays / 30));
      const downloads = includedDownloads(p.durationDays);
      // Use the advertised whole months, not durationDays / 30. The 6-month pass
      // runs 182 days, so dividing by 30 produced 6.067 months and a saving of
      // 208 ETB while 6 × 199 = 1,194 gives 195 ETB. A reader can check that
      // multiplication, so the page must use the same number.
      const monthlyEquivalent = (monthly?.priceEtb ?? p.priceEtb) * months;
      const savingsVsMonthlyEtb = Math.max(0, Math.round(monthlyEquivalent - p.priceEtb));
      const savingsVsMonthlyPct =
        monthlyEquivalent > 0 ? Math.round((savingsVsMonthlyEtb / monthlyEquivalent) * 100) : 0;
      const discountPct = memberDiscountPct(p.id);
      const buyingSeparatelyEtb = downloads > 0 ? downloads * bands.normal : null;
      return {
        ...p,
        months,
        downloadsIncluded: downloads,
        costPerIncludedCourseEtb: downloads > 0 ? Math.round(p.priceEtb / downloads) : null,
        savingsVsMonthlyEtb,
        savingsVsMonthlyPct,
        memberDiscountPct: discountPct,
        memberPriceNormalEtb: memberPriceEtb(bands.normal, discountPct),
        buyingSeparatelyEtb,
        savingsVsBuyingEtb:
          buyingSeparatelyEtb == null ? null : Math.max(0, buyingSeparatelyEtb - p.priceEtb),
      };
    });

    const included = (text = 'Included') => ({ included: true, text });
    const notIncluded = { included: false, text: '—' };
    const comparison = [
      {
        key: 'browse',
        label: 'Browse the catalogue and module lists',
        free: included(),
        course: included(),
        premium: included(),
      },
      {
        key: 'download',
        label: 'Download course files',
        free: included('Free courses only'),
        course: included('That course only'),
        premium: included(`Any ${SUBSCRIPTION_DOWNLOAD_CAP} courses every 30 days`),
      },
      {
        key: 'access',
        label: 'Access length',
        free: notIncluded,
        course: included(`${COURSE_ACCESS_DAYS} days`),
        premium: included('While the pass is active'),
      },
      {
        key: 'more',
        label: 'More courses after the included ones',
        free: notIncluded,
        course: notIncluded,
        premium: included(
          `Rental ${EXTRA_DOWNLOAD_ETB} ETB (normal/big, max ${EXTRA_DOWNLOAD_CAP}/30 days) or member price ${minDiscount}–${maxDiscount}% off, kept ${COURSE_ACCESS_DAYS} days`,
        ),
      },
      {
        key: 'certificate',
        label: 'Certificate of completion',
        free: included('For free courses you finish'),
        course: included('For the course you buy'),
        premium: included('For every course you finish'),
      },
      {
        key: 'ai',
        label: 'Study assistant',
        free: included(`${caps.free}/day signed out, ${caps.member}/day signed in`),
        course: included(`${caps.member} questions/day`),
        premium: included(`${caps.premium} questions/day`),
      },
      {
        key: 'early',
        label: 'Early access to new courses',
        free: notIncluded,
        course: notIncluded,
        premium: included(`${EARLY_ACCESS_DAYS} days before everyone else`),
      },
      {
        key: 'price',
        label: 'Price',
        free: included('Free'),
        course: included(`${bands.small}–${bands.big} ETB once`),
        premium: included(cheapest != null ? `from ${cheapest} ETB` : 'Monthly pass'),
      },
    ];

    return {
      phase,
      currency: 'ETB',
      extraDownloadEtb: EXTRA_DOWNLOAD_ETB,
      extraDownloadCap: EXTRA_DOWNLOAD_CAP,
      extraDownloadWindowDays: 30,
      extraDownloadTiers: ['normal', 'big'],
      subscriptionDownloadsPerMonth: SUBSCRIPTION_DOWNLOAD_CAP,
      purchaseAccessDays: COURSE_ACCESS_DAYS,
      memberPurchaseCap: MEMBER_PURCHASE_CAP,
      memberDiscounts: discounts,
      cheapestPlanEtb: cheapest,
      bands,
      plans: planRows,
      ai: caps,
      earlyAccess: { days: EARLY_ACCESS_DAYS },
      certificate: {
        name: 'Certificate of completion',
        numbered: true,
        publicVerification: true,
        includedWithPurchase: true,
        includedWithSubscription: true,
      },
      comparison,
      notes: [
        `Downloads reset every 30 days. Unused downloads do not roll over.`,
        `A subscription download ends when the pass ends; a course you buy keeps ${COURSE_ACCESS_DAYS} days.`,
        `The ${EXTRA_DOWNLOAD_ETB} ETB rental is not offered on small courses because the member price is already lower.`,
        `Savings compare with the same number of normal courses bought separately at ${bands.normal} ETB each; a small course costs ${bands.small} ETB and a big one ${bands.big} ETB.`,
      ],
    };
  }

  /**
   * The reader's live pass and what each plan would cost from here.
   *
   * The checkout page used to show three list prices and let a reader buy the
   * same month twice; the API then stacked a second period they never asked
   * for. This is the one place that decides whether a plan is new, an upgrade
   * (with the unused time credited) or refused until the current pass ends.
   */
  async planStatus(userId: string) {
    await this.pricing.ensureFresh();
    const now = new Date();
    const active = await this.activePlan(userId, now);
    return {
      active: active
        ? {
            planId: active.planId,
            planName: planForId(active.planId)?.name ?? active.planName,
            expiresAt: active.periodEnd,
          }
        : null,
      quotes: plansList().map((plan) => {
        const change = planChange(active?.planId, active?.periodEnd, plan.id, now);
        return {
          planId: plan.id,
          kind: change.kind,
          amountEtb: change.kind === 'upgrade' ? change.amountEtb : plan.priceEtb,
          creditEtb: change.kind === 'upgrade' ? change.creditEtb : 0,
          targetExpiry: change.kind === 'upgrade' ? change.targetExpiry : null,
          blockedReason: change.kind === 'blocked' ? change.message : null,
        };
      }),
    };
  }

  /**
   * The plan behind the current entitlement. A paid pass has a subscription
   * row; a gift or comped pass has only a redemption, which still names the
   * plan it granted. Null means "no live pass", and the reader is treated as
   * new rather than guessed at.
   */
  private async activePlan(userId: string, now = new Date()) {
    const sub = await this.prisma.subscription.findFirst({
      where: { userId, status: 'approved', periodEnd: { gt: now } },
      orderBy: { periodEnd: 'desc' },
      select: { id: true, planName: true, periodEnd: true },
    });
    const paidPlan = planForId(sub?.planName);
    if (sub?.periodEnd && paidPlan) {
      return { subscriptionId: sub.id, planId: paidPlan.id, planName: paidPlan.id, periodEnd: sub.periodEnd };
    }

    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { planType: true, planExpiresAt: true },
    });
    if (!user || user.planType !== 'premium' || !user.planExpiresAt || user.planExpiresAt <= now) {
      return null;
    }
    const redemption = await this.prisma.redeemRedemption
      .findFirst({
        where: { userId },
        orderBy: { redeemedAt: 'desc' },
        include: { code: { select: { planName: true } } },
      })
      .catch(() => null);
    const giftPlan = planForId(redemption?.code.planName);
    if (!giftPlan) return null;
    return {
      subscriptionId: null,
      planId: giftPlan.id,
      planName: giftPlan.id,
      periodEnd: user.planExpiresAt,
    };
  }

  /**
   * Create a pending subscription + return method-specific instructions.
   * - telebirr: manual reference flow (STEP 1 send, STEP 2 submit reference)
   * - crypto/stripe: redirect to the hosted processor page (never handle
   *   payment credentials in-house — pattern from the reference web audit)
   */
  async checkout(_userId: string, _planId: string, _method: string, _currency = 'ETB') {
    // Every path now goes through the gateway's hosted checkout. The old manual
    // / crypto / Stripe branches created a pending row and then sent the shopper
    // somewhere that could not confirm it, which is how the review queue filled
    // with orders nobody could settle. Failing before anything is written also
    // means an abandoned attempt leaves no row behind.
    throw new BadRequestException(
      'Payments now open the secure CBE / Telebirr / M-Pesa checkout. Use /payments/tikur/checkout.',
    );
  }

  /** Telebirr manual flow — submit the transaction reference from the SMS. */
  async submitReference(userId: string, subscriptionId: string, reference: string) {
    const raw = reference.trim();
    if (!raw) throw new BadRequestException('Transaction reference is required');
    const sub = await this.prisma.subscription.findUnique({ where: { id: subscriptionId } });
    if (!sub || sub.userId !== userId) throw new NotFoundException('Subscription not found');
    if (sub.status === 'approved') {
      return {
        submitted: true,
        status: 'approved',
        verified: true,
        message: 'This order is already paid — Premium is active.',
      };
    }
    if (sub.status !== 'pending') throw new BadRequestException('That order is no longer open.');

    const normalized = TikurPayClient.normalizeReference(raw);
    // The same transfer must never buy a second account. Check both the
    // automated rail's unique column and previously verified manual claims
    // before spending a gateway credit on the lookup.
    const [tikurUsed, manualUsed] = await Promise.all([
      this.prisma.tikurPayment.findUnique({ where: { reference: normalized }, select: { id: true } }),
      this.prisma.paymentReference.findFirst({
        where: {
          reference: { in: [raw, normalized], mode: 'insensitive' },
          verified: true,
          NOT: { subscriptionId },
        },
        select: { id: true },
      }),
    ]);
    if (tikurUsed || manualUsed) {
      throw new BadRequestException(
        'That receipt has already been used to unlock another account. Each transfer can only be claimed once.',
      );
    }

    const stored = await this.prisma.paymentReference.create({
      data: { subscriptionId, reference: raw },
    });
    const pendingReview = {
      submitted: true,
      status: sub.status,
      verified: false,
      message:
        'Reference received. We could not reach the bank right now, so it is queued for a person to check — you will not be charged twice.',
    };
    const queueForReview = async () => {
      await this.prisma.subscription
        .update({ where: { id: sub.id }, data: { pendingReason: pendingReview.message } })
        .catch(() => undefined);
      return pendingReview;
    };
    if (!this.tikur.configured) return queueForReview();

    /**
     * A receipt the gateway can read and reject is not a maybe. Leaving that
     * order pending was the bug: the fake reference sat in the admin queue
     * forever, the shopper saw "submitted", and nobody was told anything.
     * This closes the order with the bank's own reason so both sides see a
     * decision. An unreachable gateway still falls back to review above.
     */
    const reject = async (message: string) => {
      await this.prisma.subscription.updateMany({
        where: { id: sub.id, status: 'pending' },
        data: { status: 'rejected', txReference: normalized, rejectionReason: message },
      });
      return { submitted: false, status: 'rejected', verified: false, message };
    };

    // The gateway can verify the same receipt against the bank ledger, so try
    // that first and only fall back to human review when the lookup itself
    // failed (timeout, outage, missing key).
    let result;
    try {
      result = await this.tikur.verifyReference(raw, sub.paymentMethod === 'telebirr' ? 'telebirr' : undefined);
    } catch (err) {
      if (err instanceof BadRequestException) {
        // 400/422 means the provider read the receipt and refused it: "no data
        // found", "already claimed". That is a final answer, not a queue item.
        return reject(err.message);
      }
      this.logger.warn(`Manual reference ${raw} could not be auto-verified: ${(err as Error).message}`);
      return queueForReview();
    }

    if (result.verified !== true || result.success === false) {
      return reject(result.message || 'The bank could not find a completed transfer for that receipt.');
    }
    if (typeof result.amount === 'number' && Math.abs(result.amount - sub.amount) > 0.01) {
      return reject(
        `That transfer was ${result.amount.toLocaleString()} ETB but this plan costs ${sub.amount.toLocaleString()} ETB. Nothing was unlocked.`,
      );
    }
    if (!this.receiverIsOurs(result.receiverName)) {
      return reject('That transfer did not land in a Syncourse receiving account. Nothing was unlocked.');
    }

    const activated = await this.activate(sub.userId, sub);
    await this.prisma.paymentReference.update({ where: { id: stored.id }, data: { verified: true } });
    if (activated) {
      await this.prisma.subscription.update({
        where: { id: sub.id },
        data: { txReference: normalized, periodStart: new Date() },
      });
    }
    return {
      submitted: true,
      status: activated ? 'approved' : sub.status,
      verified: activated,
      message: activated
        ? 'Payment verified — Premium is unlocked.'
        : 'That payment was already applied.',
    };
  }

  /**
   * Did this transfer land in one of our configured receiving accounts?
   *
   * Wallet numbers come back masked (`2519****0736`), so the account field is
   * not reliable on its own. The holder name is: the gateway reads it from the
   * bank, and it must contain a token from one of our rails.
   */
  private receiverIsOurs(receiverName: string | null | undefined): boolean {
    const name = (receiverName ?? '').toLowerCase();
    if (!name) return false;
    const tokens = Object.values(this.tikur.rails)
      .map((rail) => rail.accountName?.toLowerCase() ?? '')
      .join(' ')
      .split(/\s+/)
      .filter((token) => token.length >= 3);
    return tokens.some((token) => name.includes(token));
  }

  /**
   * Staff verification (manual reference review) — used by the CMS.
   *
   * The caller is authorised here, not in the controller: this endpoint used to
   * have no guard at all, so any signed-in reader could approve their own
   * subscription by id. Only a pending payment may be approved, and only once —
   * a second approval would extend the same payment twice.
   */
  async verifySubscription(
    actorId: string,
    subscriptionId: string,
    approved: boolean,
    reason?: string,
  ) {
    const actor = await this.prisma.user.findUnique({
      where: { id: actorId },
      select: { isStaff: true },
    });
    if (!actor?.isStaff) throw new ForbiddenException('Staff access required');

    const sub = await this.prisma.subscription.findUnique({ where: { id: subscriptionId } });
    if (!sub) throw new NotFoundException('Subscription not found');
    if (sub.status === 'approved') {
      throw new BadRequestException('That payment has already been approved');
    }
    if (approved) {
      const activated = await this.activate(sub.userId, sub);
      if (!activated) throw new BadRequestException('That payment has already been approved');
      await this.prisma.subscription.update({
        where: { id: subscriptionId },
        data: {
          reviewedBy: actorId,
          reviewedAt: new Date(),
          // Keep the gateway-reported amount when there is one; only fill it
          // from the order when the payment arrived without a bank figure.
          actualAmount: sub.actualAmount ?? sub.amount,
          actualCurrency: sub.actualCurrency ?? sub.currency,
          pendingReason: null,
          rejectionReason: null,
        },
      });
    } else {
      await this.prisma.subscription.update({
        where: { id: subscriptionId },
        data: {
          status: 'rejected',
          rejectionReason: reason?.trim() || 'Rejected by staff review.',
          reviewedBy: actorId,
          reviewedAt: new Date(),
          pendingReason: null,
        },
      });
    }
    return this.prisma.subscription.findUnique({ where: { id: subscriptionId } });
  }

  /**
   * Webhook handler (Stripe/Chapa/OxaPay callback).
   *
   * Providers are not trusted by URL alone: the shared secret must match, and
   * an already-approved subscription is never activated again. Without the
   * idempotency check a replay of the same callback stacked another plan on
   * every request — free premium forever.
   */
  async webhookActivate(subscriptionId: string, provider: string, secret?: string) {
    this.assertWebhookSecret(secret);

    const sub = await this.prisma.subscription.findUnique({ where: { id: subscriptionId } });
    if (!sub) throw new NotFoundException('Subscription not found');
    if (sub.status === 'approved') {
      return { ok: true, provider, duplicate: true };
    }
    if (sub.status !== 'pending') {
      return { ok: true, provider, ignored: true };
    }
    const activated = await this.activate(sub.userId, sub);
    if (!activated) return { ok: true, provider, duplicate: true };
    return { ok: true, provider };
  }

  /**
   * Fail closed in production when no secret is configured. In development a
   * missing secret is allowed so the local redirect flows still work.
   */
  private assertWebhookSecret(secret?: string) {
    const expected = process.env.PAYMENTS_WEBHOOK_SECRET;
    if (!expected) {
      if (process.env.NODE_ENV === 'production') {
        throw new UnauthorizedException('Payment webhook is not configured');
      }
      return;
    }
    const provided = Buffer.from(secret ?? '');
    const wanted = Buffer.from(expected);
    if (provided.length !== wanted.length || !timingSafeEqual(provided, wanted)) {
      throw new UnauthorizedException('Invalid webhook signature');
    }
  }

  /**
   * What the web app is allowed to know about the gateway.
   *
   * `enabled` is the feature flag: false means no key is configured on the
   * server, so the checkout UI shows "payments are briefly unavailable" rather
   * than offering a button that can only fail. The account details returned are
   * the same ones the hosted checkout would display — they are the merchant's
   * receiving account, never a secret.
   */
  tikurConfig() {
    return {
      enabled: this.tikur.configured,
      businessName: (process.env.TIKURPAY_BUSINESS_NAME || 'Syncourse').trim(),
      timeoutMinutes: this.tikur.timeoutMinutes,
      rails: this.tikur.rails,
    };
  }

  /**
   * Open a Tikur Pay session for one plan.
   *
   * The amount is decided here, from the plan table, and sent to the gateway —
   * not echoed back from the browser. The session is single-use and bound to
   * this subscription, so the payment number cannot be recycled for a cheaper
   * plan or a different account.
   */
  async tikurCheckout(userId: string, planId: string) {
    await this.pricing.ensureFresh();
    const plan = planForId(planId);
    if (!plan) throw new BadRequestException('Unknown plan');
    if (!this.tikur.configured) {
      throw new ServiceUnavailableException(
        'Card and wallet checkout is not switched on yet. Please try again shortly.',
      );
    }

    const now = new Date();
    const active = await this.activePlan(userId, now);
    const change = planChange(active?.planId, active?.periodEnd, plan.id, now);
    if (change.kind === 'blocked') throw new BadRequestException(change.message);
    // An upgrade charges the list price minus the unused part of the live
    // pass; a fresh purchase charges the list price.
    const amountEtb = change.kind === 'upgrade' ? change.amountEtb : plan.priceEtb;

    // Only the newest checkout is the one the shopper is looking at. Opening
    // the page a few times used to leave a trail of payable-looking pending
    // orders (and a "finish your payment" nag for a 15-minute session that had
    // already died), so the previous session is retired first.
    await this.prisma.subscription.updateMany({
      where: { userId, status: 'pending', paymentMethod: 'tikurpay' },
      data: { status: 'expired' },
    });

    const subscription = await this.prisma.subscription.create({
      data: {
        userId,
        planName: plan.id,
        paymentMethod: 'tikurpay',
        amount: amountEtb,
        currency: 'ETB',
        status: 'pending',
        // An upgrade replaces the live pass at a known end date. `activate`
        // reads this instead of stacking the full duration on top.
        ...(change.kind === 'upgrade' ? { periodEnd: change.targetExpiry } : {}),
      },
    });

    let session;
    try {
      session = await this.tikur.createCheckout({
        amount: amountEtb,
        currency: 'ETB',
        description: `Syncourse ${plan.name} premium · order ${subscription.id.slice(-6).toUpperCase()}`,
        expiresInMinutes: this.tikur.timeoutMinutes,
      });
    } catch (err) {
      // A subscription with no session can never be paid, so it must not sit in
      // the pending queue looking like an abandoned transfer.
      await this.prisma.subscription
        .update({
          where: { id: subscription.id },
          data: {
            status: 'rejected',
            txReference: 'checkout-failed',
            rejectionReason: 'The payment gateway could not open a checkout session.',
          },
        })
        .catch(() => undefined);
      throw err;
    }

    if (!session?.success || !session.payment_number || !session.checkout_url) {
      await this.prisma.subscription
        .update({
          where: { id: subscription.id },
          data: {
            status: 'rejected',
            txReference: 'checkout-invalid',
            rejectionReason: 'The payment gateway returned an incomplete checkout session.',
          },
        })
        .catch(() => undefined);
      throw new BadGatewayException('The payment gateway did not return a checkout session. Try again.');
    }

    const expiresAt = new Date(session.expires_at);
    const payment = await this.prisma.tikurPayment.create({
      data: {
        subscriptionId: subscription.id,
        paymentNumber: session.payment_number,
        checkoutUrl: session.checkout_url,
        amount: amountEtb,
        currency: session.currency || 'ETB',
        status: 'pending',
        expiresAt: Number.isNaN(expiresAt.getTime()) ? null : expiresAt,
      },
    });

    return {
      subscriptionId: subscription.id,
      plan: { ...plan, amount: plan.priceEtb, currency: 'ETB' },
      status: 'pending',
      paymentNumber: payment.paymentNumber,
      checkoutUrl: payment.checkoutUrl,
      amount: payment.amount,
      currency: payment.currency,
      expiresAt: payment.expiresAt,
      methods: session.payment_methods ?? this.tikur.rails,
    };
  }

  // ---------------------------------------------------------------
  // Per-course checkout
  // ---------------------------------------------------------------

  /** The course row every course checkout prices and grants against. */
  private async sellableCourse(slugOrId: string) {
    const course = await this.prisma.course.findFirst({
      where: { deletedAt: null, OR: [{ slug: slugOrId }, { id: slugOrId }] },
      select: {
        id: true,
        title: true,
        slug: true,
        thumbnailUrl: true,
        isPremium: true,
        publishedAt: true,
      },
    });
    if (!course) throw new NotFoundException('Course not found');
    return course;
  }

  /**
   * What one course costs and whether this reader already has it.
   *
   * Public callers can read the price; the entitlement part is only meaningful
   * for a signed-in reader and never consumes an allowance.
   */
  async courseAccess(userId: string | undefined, slugOrId: string) {
    const course = await this.sellableCourse(slugOrId);
    const [price, entitlement, premiumActive] = await Promise.all([
      this.access.priceFor(course),
      this.access.entitlement(userId, course),
      this.access.isPremiumActive(userId),
    ]);
    // A free course inside its seven-day window is Premium-first, so the same
    // lock the catalogue applies must be reported here too. The web reads this
    // endpoint after the detail payload and would otherwise overwrite the
    // correct lock with `canDownload: true`.
    const earlyLocked =
      isEarlyAccess(course.publishedAt) && !course.isPremium && !premiumActive && !entitlement.owned;
    const access = earlyLocked
      ? { ...entitlement, canDownload: false, reason: 'locked' as const }
      : entitlement;
    return {
      course: {
        id: course.id,
        title: course.title,
        slug: course.slug,
        thumbnailUrl: course.thumbnailUrl,
        isPremium: course.isPremium,
      },
      price,
      access,
    };
  }

  /** The reader's own grants, so the library can show purchased courses. */
  async myCourseAccess(userId: string) {
    return this.access.mine(userId);
  }

  /** Orders the reader has opened, newest first. */
  async myCourseOrders(userId: string) {
    return this.prisma.courseOrder
      .findMany({
        where: { userId },
        orderBy: { createdAt: 'desc' },
        take: 50,
        include: { course: { select: { title: true, slug: true, thumbnailUrl: true } } },
      })
      .catch((err) => {
        if (isMissingTable(err)) return [];
        throw err;
      });
  }

  /**
   * Open a hosted checkout for one course, or for one extra download.
   *
   * The amount is derived here from the phase band. `extra_download` is only
   * sold to an active plan holder, and it is priced at the flat 99 ETB extra
   * rate rather than the course band.
   */
  async tikurCourseCheckout(userId: string, slugOrId: string, kind: 'course' | 'extra_download' = 'course') {
    if (!this.tikur.configured) {
      throw new ServiceUnavailableException(
        'Card and wallet checkout is not switched on yet. Please try again shortly.',
      );
    }
    if (kind !== 'course' && kind !== 'extra_download') {
      throw new BadRequestException('Unknown course order type');
    }
    const course = await this.sellableCourse(slugOrId);
    if (!course.isPremium) {
      throw new BadRequestException('This course is free — open it without buying anything.');
    }

    await this.pricing.ensureFresh();
    const now = new Date();
    const active = await this.activePlan(userId, now);
    if (kind === 'extra_download' && !active) {
      throw new BadRequestException(
        'Extra downloads are for active subscribers. Start a plan first, then buy the extra download.',
      );
    }

    const current = await this.access.entitlement(userId, course);
    if (kind === 'course' && current.owned) {
      throw new BadRequestException('You already own this course.');
    }
    if (kind === 'extra_download' && current.owned) {
      throw new BadRequestException('You already own this course, so no extra download is needed.');
    }

    const price = await this.access.priceFor(course);
    if (kind === 'extra_download' && !price.extraDownloadOffered) {
      throw new BadRequestException(
        'A small course is cheaper at the member price than the 99 ETB rental. Buy it at the member price instead — it also keeps 180 days.',
      );
    }

    // Both extra-course routes are capped in a rolling 30-day window: two
    // rentals, or five member-priced purchases. The counts come from the access
    // service, so the disabled buttons on the course page and the refused order
    // here are the same number.
    if (kind === 'extra_download' && active) {
      const used = await this.access.extraDownloadCount(userId, now);
      if (extraDownloadExhausted(used)) {
        throw new BadRequestException(
          `You have already started ${EXTRA_DOWNLOAD_CAP} extra downloads this month. Use the member price to keep a course for 180 days, or wait for the window to reset.`,
        );
      }
    }

    const discountPct = active ? memberDiscountPct(active.planId) : 0;
    if (kind === 'course' && discountPct > 0) {
      const used = await this.access.memberPurchaseCount(userId, now);
      if (memberPurchaseExhausted(used)) {
        throw new BadRequestException(
          `You have already used ${MEMBER_PURCHASE_CAP} member-priced purchases this month. Wait for the window to reset, or rent a normal or big course for ${EXTRA_DOWNLOAD_ETB} ETB while the pass is active.`,
        );
      }
    }

    const amountEtb =
      kind === 'extra_download'
        ? EXTRA_DOWNLOAD_ETB
        : discountPct > 0
          ? memberPriceEtb(price.priceEtb, discountPct)
          : price.priceEtb;
    if (!(amountEtb > 0)) throw new BadRequestException('This course has no price yet.');

    await this.prisma.courseOrder
      .updateMany({
        where: { userId, courseId: course.id, kind, status: 'pending' },
        data: { status: 'expired' },
      })
      .catch((err) => {
        if (!isMissingTable(err)) throw err;
      });

    let order;
    try {
      order = await this.prisma.courseOrder.create({
        data: {
          userId,
          courseId: course.id,
          kind,
          amountEtb,
          currency: 'ETB',
          status: 'pending',
          paymentMethod: 'tikurpay',
        },
      });
    } catch (err) {
      if (isMissingTable(err)) {
        throw new ServiceUnavailableException(
          'Per-course checkout is being set up. Try again shortly.',
        );
      }
      throw err;
    }

    let session;
    try {
      session = await this.tikur.createCheckout({
        amount: amountEtb,
        currency: 'ETB',
        description:
          kind === 'extra_download'
            ? `Syncourse extra download · ${course.title} · order ${order.id.slice(-6).toUpperCase()}`
            : `Syncourse course · ${course.title} · order ${order.id.slice(-6).toUpperCase()}`,
        expiresInMinutes: this.tikur.timeoutMinutes,
      });
    } catch (err) {
      await this.prisma.courseOrder
        .update({
          where: { id: order.id },
          data: {
            status: 'rejected',
            rejectionReason:
              'The payment gateway could not open a checkout session. Nothing was charged.',
          },
        })
        .catch(() => undefined);
      throw err;
    }

    if (!session?.success || !session.payment_number || !session.checkout_url) {
      await this.prisma.courseOrder
        .update({
          where: { id: order.id },
          data: {
            status: 'rejected',
            rejectionReason:
              'The payment gateway did not return a checkout session. Nothing was charged.',
          },
        })
        .catch(() => undefined);
      throw new BadGatewayException('The payment gateway did not return a checkout session. Try again.');
    }

    const expiresAt = new Date(session.expires_at);
    const payment = await this.prisma.courseTikurPayment.create({
      data: {
        courseOrderId: order.id,
        paymentNumber: session.payment_number,
        checkoutUrl: session.checkout_url,
        amount: amountEtb,
        currency: session.currency || 'ETB',
        status: 'pending',
        expiresAt: Number.isNaN(expiresAt.getTime()) ? null : expiresAt,
      },
    });

    return {
      orderId: order.id,
      kind,
      course: { id: course.id, title: course.title, slug: course.slug },
      status: 'pending',
      paymentNumber: payment.paymentNumber,
      checkoutUrl: payment.checkoutUrl,
      amount: payment.amount,
      currency: payment.currency,
      expiresAt: payment.expiresAt,
      methods: session.payment_methods ?? this.tikur.rails,
    };
  }

  /**
   * Submit a bank receipt for a course order.
   *
   * The same four checks as a subscription: this reader owns the order, the
   * session is open, the gateway confirms the exact amount, and the receipt has
   * not unlocked anything else. A course payment commits its `CourseAccess`
   * row in the same transaction as the claim.
   */
  async tikurCourseVerify(
    userId: string,
    orderId: string,
    transactionLink: string,
    bank?: string,
  ) {
    const order = await this.prisma.courseOrder.findUnique({ where: { id: orderId } });
    if (!order || order.userId !== userId) throw new NotFoundException('Course order not found');
    if (order.status === 'approved') {
      return { status: 'completed', duplicate: true, orderId, message: 'This course is already unlocked.' };
    }
    if (order.status !== 'pending') throw new BadRequestException('That order is no longer open.');

    const payment = await this.prisma.courseTikurPayment.findUnique({ where: { courseOrderId: orderId } });
    if (!payment) throw new BadRequestException('Start a bank checkout before submitting a receipt.');
    if (payment.status === 'completed') {
      return { status: 'completed', duplicate: true, orderId, message: 'This payment is already settled.' };
    }
    if (payment.expiresAt && payment.expiresAt.getTime() < Date.now()) {
      await this.prisma.courseTikurPayment.updateMany({
        where: { id: payment.id, status: 'pending' },
        data: { status: 'expired' },
      });
      await this.prisma.courseOrder
        .updateMany({
          where: { id: order.id, status: 'pending' },
          data: { status: 'expired', pendingReason: null },
        })
        .catch(() => undefined);
      throw new BadRequestException('That checkout window has closed. Start a new one — nothing was charged.');
    }

    const receipt = transactionLink.trim();
    if (receipt.length < 4) {
      throw new BadRequestException('Paste the bank receipt link or the FT transaction number.');
    }

    const normalRef = TikurPayClient.normalizeReference(receipt);
    if (await this.referenceUsedElsewhere(normalRef, payment.id)) {
      throw new BadRequestException(
        'That receipt has already been used to unlock another account. Each transfer can only be claimed once.',
      );
    }

    const result = await this.tikur.verifyReceipt({
      paymentNumber: payment.paymentNumber,
      transactionLink: receipt,
      bank,
    });

    if (!this.tikurSaysPaid(result.status) || result.success !== true) {
      throw new BadRequestException(
        result.message || 'The gateway could not confirm this transfer. Check the receipt and try again.',
      );
    }
    if (result.payment_number && result.payment_number !== payment.paymentNumber) {
      throw new BadRequestException('That receipt belongs to a different checkout.');
    }
    if (typeof result.amount === 'number' && Math.abs(result.amount - payment.amount) > 0.01) {
      const reason = `The transfer was ${result.amount.toLocaleString()} ETB but this order costs ${payment.amount.toLocaleString()} ETB. Nothing was unlocked.`;
      // Park the real figure on the order so the review queue explains the
      // mismatch even though this particular submit got a hard error.
      await this.prisma.courseOrder
        .update({
          where: { id: order.id },
          data: {
            pendingReason: `${reason} Waiting for a person to review the difference.`,
            actualAmount: result.amount,
            actualCurrency: result.currency ?? payment.currency,
            paymentRail: result.bankCode ?? bank ?? null,
            gatewayMetadata: result as unknown as Prisma.InputJsonValue,
          },
        })
        .catch(() => undefined);
      throw new BadRequestException(reason);
    }

    const settled = await this.settleCourseTikur(payment.id, {
      reference: TikurPayClient.normalizeReference(result.verificationId || receipt),
      payerName: result.payerName ?? null,
      bankCode: result.bankCode ?? null,
      verificationId: result.verificationId ?? null,
      raw: result as unknown as Prisma.InputJsonValue,
    });

    return {
      status: 'completed',
      orderId,
      paymentNumber: payment.paymentNumber,
      amount: payment.amount,
      currency: payment.currency,
      duplicate: settled.duplicate,
      payerName: result.payerName ?? null,
      message: settled.duplicate ? 'That payment was already applied.' : 'Payment verified — this course is unlocked.',
    };
  }

  /** Reconcile a course session with the gateway after a redirect. */
  async courseOrderStatus(userId: string, paymentNumber: string) {
    const payment = await this.prisma.courseTikurPayment.findUnique({
      where: { paymentNumber },
      include: { order: { select: { userId: true } } },
    });
    if (!payment || payment.order.userId !== userId) {
      throw new NotFoundException('Checkout not found');
    }
    if (payment.status === 'completed') {
      return {
        status: 'completed',
        paymentNumber,
        amount: payment.amount,
        currency: payment.currency,
        verifiedAt: payment.verifiedAt,
      };
    }

    const remote = await this.tikur.status(paymentNumber).catch(() => null);
    if (!remote) {
      return { status: payment.status, paymentNumber, amount: payment.amount, currency: payment.currency };
    }
    if (this.tikurSaysPaid(remote.status)) {
      if (typeof remote.amount === 'number' && Math.abs(remote.amount - payment.amount) > 0.01) {
        const reason = `The bank settled ${remote.amount.toLocaleString()} ETB but this course costs ${payment.amount.toLocaleString()} ETB. Waiting for a person to review the difference.`;
        this.logger.error(
          `Tikur Pay ${paymentNumber}: settled ${remote.amount} but expected ${payment.amount} — course not unlocked`,
        );
        await this.prisma.courseOrder
          .update({
            where: { id: payment.courseOrderId },
            data: {
              pendingReason: reason,
              actualAmount: remote.amount,
              actualCurrency: remote.currency ?? payment.currency,
              paymentRail: remote.bank ?? payment.bankCode ?? null,
              gatewayMetadata: remote as unknown as Prisma.InputJsonValue,
            },
          })
          .catch(() => undefined);
        return { status: 'review', paymentNumber, amount: payment.amount, currency: payment.currency, reason };
      }
      const ref = remote.verification_id || payment.paymentNumber;
      await this.settleCourseTikur(payment.id, {
        reference: TikurPayClient.normalizeReference(ref),
        payerName: remote.payer ?? null,
        bankCode: null,
        verificationId: remote.verification_id ?? null,
        raw: remote as unknown as Prisma.InputJsonValue,
      });
      return { status: 'completed', paymentNumber, amount: payment.amount, currency: payment.currency };
    }
    if (remote.status === 'expired' && payment.status === 'pending') {
      await this.prisma.courseTikurPayment.updateMany({
        where: { id: payment.id, status: 'pending' },
        data: { status: 'expired' },
      });
      // The checkout window closed with nothing paid, so stop showing the
      // order as a payment a person still has to answer. A late settlement
      // can still flip it back to approved.
      await this.prisma.courseOrder
        .updateMany({
          where: { id: payment.courseOrderId, status: 'pending' },
          data: { status: 'expired', pendingReason: null },
        })
        .catch(() => undefined);
      return { status: 'expired', paymentNumber, amount: payment.amount, currency: payment.currency };
    }
    return { status: payment.status, paymentNumber, amount: payment.amount, currency: payment.currency };
  }

  /**
   * Claim a course receipt once and grant access in the same transaction.
   *
   * Like the subscription path: the conditional update is the lock, and the
   * shared receipt ledger stops the same transfer being used once as a
   * subscription and once as a course.
   */
  private async settleCourseTikur(
    paymentId: string,
    proof: {
      reference: string;
      payerName: string | null;
      bankCode: string | null;
      verificationId: string | null;
      raw: Prisma.InputJsonValue;
    },
  ): Promise<{ duplicate: boolean }> {
    const now = new Date();
    let duplicate = false;
    try {
      duplicate = await this.prisma.$transaction(async (tx) => {
        const claim = await tx.courseTikurPayment.updateMany({
          where: { id: paymentId, status: { not: 'completed' } },
          data: {
            status: 'completed',
            reference: proof.reference,
            payerName: proof.payerName,
            bankCode: proof.bankCode,
            verificationId: proof.verificationId,
            verifiedAt: now,
            raw: proof.raw,
          },
        });
        if (claim.count === 0) return true;

        const payment = await tx.courseTikurPayment.findUniqueOrThrow({
          where: { id: paymentId },
          include: { order: true },
        });
        if (!(payment.order.amountEtb > 0) || Math.abs(payment.order.amountEtb - payment.amount) > 0.01) {
          throw new BadRequestException('The order amount no longer matches the course price.');
        }

        await this.claimReceipt(tx, proof.reference, 'course', payment.order.id);

        await tx.courseOrder.update({
          where: { id: payment.order.id },
          data: {
            status: 'approved',
            approvedAt: now,
            pendingReason: null,
            rejectionReason: null,
            // Settlement is automatic, so there is no reviewer. The bank's
            // own figures are what the admin panel must show.
            actualAmount: payment.amount,
            actualCurrency: payment.currency,
            paymentRail: proof.bankCode,
            gatewayMetadata: proof.raw,
          },
        });

        const live = await tx.subscription.findFirst({
          where: { userId: payment.order.userId, status: 'approved', periodEnd: { gt: now } },
          orderBy: { periodEnd: 'desc' },
          select: { periodEnd: true },
        });
        await this.access.grantForOrder(tx, payment.order, live?.periodEnd ?? null, now);
        return false;
      });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw new BadRequestException(
          'That receipt has already been claimed. Each transfer can only unlock one account.',
        );
      }
      throw err;
    }

    if (duplicate) return { duplicate: true };

    const payment = await this.prisma.courseTikurPayment.findUnique({
      where: { id: paymentId },
      include: {
        order: {
          include: {
            course: { select: { title: true, slug: true } },
            user: { select: { email: true } },
          },
        },
      },
    });
    if (!payment) return { duplicate: false };

    await this.prisma.notification
      .create({
        data: {
          userId: payment.order.userId,
          type: 'course_unlocked',
          title: 'Course unlocked',
          body:
            payment.order.kind === 'extra_download'
              ? `Your extra download for “${payment.order.course.title}” is ready.`
              : `“${payment.order.course.title}” is yours for 180 days. Download it from the course page.`,
          deepLink: `/courses/${payment.order.course.slug}`,
        },
      })
      .catch(() => undefined);

    // Fire-and-forget: a Telegram hiccup must never roll back an entitlement
    // the bank already paid for.
    void this.notifyPaymentVerified({
      kind: 'course',
      amount: payment.amount,
      currency: payment.currency,
      courseTitle: payment.order.course.title,
      orderKind: payment.order.kind,
      rail: proof.bankCode ?? payment.bankCode,
      payerName: proof.payerName,
      reference: proof.reference,
      paymentNumber: payment.paymentNumber,
      account: payment.order.user.email,
    }).catch((err: unknown) =>
      this.logger.warn(`payment alert failed: ${(err as Error).message}`),
    );

    return { duplicate: false };
  }

  /**
   * The shared receipt ledger check. It is optional until the additive SQL is
   * applied; the per-table unique index is still the backstop.
   */
  private receiptLedgerChecked = false;
  private receiptLedgerReady = false;

  private async receiptLedgerAvailable(): Promise<boolean> {
    if (this.receiptLedgerChecked) return this.receiptLedgerReady;
    this.receiptLedgerChecked = true;
    try {
      await this.prisma.$queryRaw`SELECT 1 FROM "ReceiptClaim" LIMIT 1`;
      this.receiptLedgerReady = true;
    } catch {
      this.receiptLedgerReady = false;
    }
    return this.receiptLedgerReady;
  }

  private async claimReceipt(
    tx: Prisma.TransactionClient,
    reference: string,
    kind: 'subscription' | 'course',
    targetId: string,
  ) {
    if (!(await this.receiptLedgerAvailable())) return;
    await tx.receiptClaim.create({ data: { reference, kind, targetId } });
  }

  /** True when either payment table already holds this receipt. */
  private async referenceUsedElsewhere(reference: string, exceptCoursePaymentId?: string): Promise<boolean> {
    const [subscription, course] = await Promise.all([
      this.prisma.tikurPayment.findFirst({ where: { reference }, select: { id: true } }),
      this.prisma.courseTikurPayment
        .findFirst({
          where: { reference, NOT: exceptCoursePaymentId ? { id: exceptCoursePaymentId } : undefined },
          select: { id: true },
        })
        .catch((err) => {
          if (isMissingTable(err)) return null;
          throw err;
        }),
    ]);
    return Boolean(subscription || course);
  }

  /**
   * Accept a bank receipt for a session and decide on the spot.
   *
   * Four things are checked before Premium moves: the session belongs to this
   * user and is still open, the gateway confirms the transfer against the bank
   * ledger, the confirmed amount equals the plan's price, and the receipt has
   * never been used before. The last one is enforced twice — a cheap lookup
   * first so a reused link does not cost a gateway call, and a unique index at
   * claim time so two simultaneous submissions cannot both win.
   */
  async tikurVerify(
    userId: string,
    subscriptionId: string,
    transactionLink: string,
    bank?: string,
  ) {
    const sub = await this.prisma.subscription.findUnique({ where: { id: subscriptionId } });
    if (!sub || sub.userId !== userId) throw new NotFoundException('Subscription not found');
    if (sub.status === 'approved') {
      return { status: 'completed', duplicate: true, subscriptionId, message: 'Premium is already active.' };
    }
    if (sub.status !== 'pending') throw new BadRequestException('That order is no longer open.');

    const payment = await this.prisma.tikurPayment.findUnique({ where: { subscriptionId } });
    if (!payment) throw new BadRequestException('Start a bank checkout before submitting a receipt.');
    if (payment.status === 'completed') {
      return { status: 'completed', duplicate: true, subscriptionId, message: 'This payment is already settled.' };
    }
    if (payment.expiresAt && payment.expiresAt.getTime() < Date.now()) {
      await this.prisma.tikurPayment.updateMany({
        where: { id: payment.id, status: 'pending' },
        data: { status: 'expired' },
      });
      throw new BadRequestException('That checkout window has closed. Start a new one — nothing was charged.');
    }

    const receipt = transactionLink.trim();
    if (receipt.length < 4) {
      throw new BadRequestException('Paste the bank receipt link or the FT transaction number.');
    }

    const normalRef = TikurPayClient.normalizeReference(receipt);
    if (await this.referenceUsedElsewhere(normalRef)) {
      throw new BadRequestException(
        'That receipt has already been used to unlock another account. Each transfer can only be claimed once.',
      );
    }

    const result = await this.tikur.verifyReceipt({
      paymentNumber: payment.paymentNumber,
      transactionLink: receipt,
      bank,
    });

    if (!this.tikurSaysPaid(result.status) || result.success !== true) {
      throw new BadRequestException(
        result.message || 'The gateway could not confirm this transfer. Check the receipt and try again.',
      );
    }
    if (result.payment_number && result.payment_number !== payment.paymentNumber) {
      throw new BadRequestException('That receipt belongs to a different checkout.');
    }
    if (typeof result.amount === 'number' && Math.abs(result.amount - payment.amount) > 0.01) {
      const reason = `The transfer was ${result.amount.toLocaleString()} ETB but this plan costs ${payment.amount.toLocaleString()} ETB. Nothing was unlocked.`;
      await this.prisma.subscription
        .update({
          where: { id: subscriptionId },
          data: {
            pendingReason: reason,
            actualAmount: result.amount,
            actualCurrency: result.currency ?? payment.currency,
            paymentRail: result.bankCode ?? bank ?? null,
            gatewayMetadata: result as unknown as Prisma.InputJsonValue,
          },
        })
        .catch(() => undefined);
      throw new BadRequestException(reason);
    }

    const settled = await this.settleTikur(payment.id, {
      reference: TikurPayClient.normalizeReference(result.verificationId || receipt),
      payerName: result.payerName ?? null,
      bankCode: result.bankCode ?? null,
      verificationId: result.verificationId ?? null,
      raw: result as unknown as Prisma.InputJsonValue,
    });

    return {
      status: 'completed',
      subscriptionId,
      paymentNumber: payment.paymentNumber,
      amount: payment.amount,
      currency: payment.currency,
      duplicate: settled.duplicate,
      payerName: result.payerName ?? null,
      message: settled.duplicate
        ? 'That payment was already applied.'
        : 'Payment verified — Premium is unlocked.',
    };
  }

  /**
   * Reconcile a session with the gateway.
   *
   * This is what makes the flow work when the webhook is late, blocked or
   * simply not configured yet: the gateway keeps authoritative status after it
   * purges the checkout page, and a completed status carries the verification
   * id, so the same claim path can settle the order. Polling never grants twice
   * because settlement is conditional on the row still being pending.
   */
  async tikurStatus(userId: string, paymentNumber: string) {
    const payment = await this.prisma.tikurPayment.findUnique({
      where: { paymentNumber },
      include: { subscription: { select: { userId: true } } },
    });
    if (!payment || payment.subscription.userId !== userId) {
      throw new NotFoundException('Checkout not found');
    }
    if (payment.status === 'completed') {
      return {
        status: 'completed',
        paymentNumber,
        amount: payment.amount,
        currency: payment.currency,
        verifiedAt: payment.verifiedAt,
      };
    }

    const remote = await this.tikur.status(paymentNumber).catch(() => null);
    if (!remote) {
      return { status: payment.status, paymentNumber, amount: payment.amount, currency: payment.currency };
    }

    if (this.tikurSaysPaid(remote.status)) {
      if (typeof remote.amount === 'number' && Math.abs(remote.amount - payment.amount) > 0.01) {
        const reason = `The bank settled ${remote.amount.toLocaleString()} ETB but the plan costs ${payment.amount.toLocaleString()} ETB. Waiting for a person to review the difference.`;
        this.logger.error(
          `Tikur Pay ${paymentNumber}: settled ${remote.amount} but expected ${payment.amount} — not activating`,
        );
        await this.prisma.subscription
          .update({
            where: { id: payment.subscriptionId },
            data: {
              pendingReason: reason,
              actualAmount: remote.amount,
              actualCurrency: remote.currency ?? payment.currency,
              paymentRail: remote.bank ?? payment.bankCode ?? null,
              gatewayMetadata: remote as unknown as Prisma.InputJsonValue,
            },
          })
          .catch(() => undefined);
        return { status: 'review', paymentNumber, amount: payment.amount, currency: payment.currency, reason };
      }
      const ref = remote.verification_id || payment.paymentNumber;
      await this.settleTikur(payment.id, {
        reference: TikurPayClient.normalizeReference(ref),
        payerName: remote.payer ?? null,
        bankCode: remote.bank ?? null,
        verificationId: remote.verification_id ?? null,
        raw: remote as unknown as Prisma.InputJsonValue,
      });
      return {
        status: 'completed',
        paymentNumber,
        amount: payment.amount,
        currency: payment.currency,
      };
    }

    if (remote.status === 'expired' && payment.status === 'pending') {
      await this.prisma.tikurPayment.updateMany({
        where: { id: payment.id, status: 'pending' },
        data: { status: 'expired' },
      });
      return { status: 'expired', paymentNumber, amount: payment.amount, currency: payment.currency };
    }

    return { status: payment.status, paymentNumber, amount: payment.amount, currency: payment.currency };
  }

  /**
   * Signed gateway callback.
   *
   * The bytes are verified before anything is read from them, and an unknown
   * payment number is acknowledged without action — a webhook is a hint that
   * something changed, not a command to unlock an account. Even for a known
   * session, settlement still re-checks the amount and the receipt's single use.
   */
  async tikurWebhook(raw: Buffer | string | undefined, signature: string | undefined, body: unknown) {
    if (!this.tikur.verifyWebhook(raw, signature)) {
      throw new UnauthorizedException('Invalid webhook signature');
    }

    const event = this.readTikurEvent(body);
    if (!event.paymentNumber) {
      this.logger.warn(`Tikur webhook without a payment number (event: ${event.status || 'unknown'})`);
      return { received: true };
    }

    const payment = await this.prisma.tikurPayment.findUnique({
      where: { paymentNumber: event.paymentNumber },
    });
    if (!payment) {
      // Course orders keep their own session table. Check it second so the
      // subscription path above keeps its exact behaviour.
      const coursePayment = await this.prisma.courseTikurPayment.findUnique({
        where: { paymentNumber: event.paymentNumber },
        include: { order: true },
      });
      if (coursePayment) {
        if (this.tikurSaysPaid(event.status)) {
          if (
            typeof event.amount === 'number' &&
            Math.abs(event.amount - coursePayment.amount) > 0.01
          ) {
            const reason = `The bank settled ${event.amount.toLocaleString()} ETB but this course costs ${coursePayment.amount.toLocaleString()} ETB. Waiting for a person to review the difference.`;
            this.logger.error(
              `Tikur webhook ${event.paymentNumber}: amount ${event.amount} does not match course price ${coursePayment.amount}`,
            );
            await this.prisma.courseOrder
              .update({
                where: { id: coursePayment.courseOrderId },
                data: {
                  pendingReason: reason,
                  actualAmount: event.amount,
                  actualCurrency: event.currency ?? coursePayment.currency,
                  paymentRail: event.bankCode ?? coursePayment.bankCode ?? null,
                  gatewayMetadata: body as Prisma.InputJsonValue,
                },
              })
              .catch(() => undefined);
            return { received: true, ignored: 'amount' };
          }
          await this.settleCourseTikur(coursePayment.id, {
            reference: TikurPayClient.normalizeReference(
              event.verificationId || coursePayment.paymentNumber,
            ),
            payerName: event.payerName,
            bankCode: event.bankCode,
            verificationId: event.verificationId,
            raw: body as Prisma.InputJsonValue,
          });
          return { received: true, status: 'completed' };
        }
        if (event.status === 'expired' || event.status === 'failed') {
          await this.prisma.courseTikurPayment.updateMany({
            where: { id: coursePayment.id, status: 'pending' },
            data: { status: 'expired' },
          });
          await this.prisma.courseOrder
            .updateMany({
              where: { id: coursePayment.courseOrderId, status: 'pending' },
              data: { status: 'expired', pendingReason: null },
            })
            .catch(() => undefined);
          return { received: true, status: 'expired' };
        }
        return { received: true, status: 'ignored' };
      }
      // Could be a test ping, or a key rotated on another deployment. Nothing
      // here is allowed to create an entitlement from an unknown id.
      this.logger.warn(`Tikur webhook for unknown session ${event.paymentNumber}`);
      return { received: true };
    }

    if (this.tikurSaysPaid(event.status)) {
      if (typeof event.amount === 'number' && Math.abs(event.amount - payment.amount) > 0.01) {
        const reason = `The bank settled ${event.amount.toLocaleString()} ETB but the plan costs ${payment.amount.toLocaleString()} ETB. Waiting for a person to review the difference.`;
        this.logger.error(
          `Tikur webhook ${event.paymentNumber}: amount ${event.amount} does not match ${payment.amount}`,
        );
        await this.prisma.subscription
          .update({
            where: { id: payment.subscriptionId },
            data: {
              pendingReason: reason,
              actualAmount: event.amount,
              actualCurrency: event.currency ?? payment.currency,
              paymentRail: event.bankCode ?? payment.bankCode ?? null,
              gatewayMetadata: body as Prisma.InputJsonValue,
            },
          })
          .catch(() => undefined);
        return { received: true, ignored: 'amount' };
      }
      await this.settleTikur(payment.id, {
        reference: TikurPayClient.normalizeReference(event.verificationId || payment.paymentNumber),
        payerName: event.payerName,
        bankCode: event.bankCode,
        verificationId: event.verificationId,
        raw: body as Prisma.InputJsonValue,
      });
      return { received: true, status: 'completed' };
    }

    if (event.status === 'expired' || event.status === 'failed') {
      await this.prisma.tikurPayment.updateMany({
        where: { id: payment.id, status: 'pending' },
        data: { status: 'expired' },
      });
      return { received: true, status: 'expired' };
    }

    return { received: true, status: 'ignored' };
  }

  /**
   * Claim a receipt and grant the plan, exactly once.
   *
   * The conditional update is the lock: `status: { not: 'completed' }` means
   * only one concurrent caller can flip the row, and the unique index on
   * `reference` means even a different session cannot reuse the same transfer.
   * Activation runs after the claim commits, so a failed email or a duplicate
   * webhook can never extend the same payment twice.
   */
  private async settleTikur(
    paymentId: string,
    proof: {
      reference: string;
      payerName: string | null;
      bankCode: string | null;
      verificationId: string | null;
      raw: Prisma.InputJsonValue;
    },
  ): Promise<{ duplicate: boolean }> {
    let duplicate = false;
    try {
      duplicate = await this.prisma.$transaction(async (tx) => {
        const claim = await tx.tikurPayment.updateMany({
          where: { id: paymentId, status: { not: 'completed' } },
          data: {
            status: 'completed',
            reference: proof.reference,
            payerName: proof.payerName,
            bankCode: proof.bankCode,
            verificationId: proof.verificationId,
            verifiedAt: new Date(),
            raw: proof.raw,
          },
        });
        if (claim.count === 0) return true;

        const payment = await tx.tikurPayment.findUniqueOrThrow({
          where: { id: paymentId },
          include: { subscription: true },
        });

        // The amount the order was opened for must still be a legitimate
        // price. A plan table edit between checkout and settlement should
        // never make a 199 ETB transfer buy a 999 ETB pass; a prorated upgrade
        // is the one case where the charged amount is below the list price,
        // and it is re-derived from the live pass before it is accepted.
        const plan = planForId(payment.subscription.planName);
        if (plan) {
          const expected = payment.subscription.amount;
          if (!(expected > 0) || expected > plan.priceEtb + 0.01) {
            throw new BadRequestException('The order amount no longer matches the plan.');
          }
          if (Math.abs(expected - plan.priceEtb) > 0.01) {
            const live = await tx.subscription.findFirst({
              where: {
                userId: payment.subscription.userId,
                status: 'approved',
                periodEnd: { gt: new Date() },
                NOT: { id: payment.subscriptionId },
              },
              orderBy: { periodEnd: 'desc' },
            });
            const quote = live
              ? planChange(live.planName, live.periodEnd, plan.id, new Date())
              : null;
            const prorated =
              quote?.kind === 'upgrade' && Math.abs(quote.amountEtb - expected) <= 5;
            if (!prorated) {
              throw new BadRequestException('The order amount no longer matches the plan.');
            }
          }
        }

        await this.claimReceipt(tx, proof.reference, 'subscription', payment.subscriptionId);

        await tx.paymentReference.create({
          data: {
            subscriptionId: payment.subscriptionId,
            reference: proof.reference,
            verified: true,
          },
        });
        await tx.subscription.update({
          where: { id: payment.subscriptionId },
          data: {
            txReference: proof.reference,
            actualAmount: payment.amount,
            actualCurrency: payment.currency,
            paymentRail: proof.bankCode ?? payment.bankCode ?? null,
            gatewayMetadata: proof.raw,
            pendingReason: null,
            rejectionReason: null,
          },
        });
        return false;
      });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        // The unique index caught a second claim of the same receipt.
        throw new BadRequestException(
          'That receipt has already been claimed. Each transfer can only unlock one account.',
        );
      }
      throw err;
    }

    if (duplicate) return { duplicate: true };

    const payment = await this.prisma.tikurPayment.findUnique({
      where: { id: paymentId },
      include: {
        subscription: {
          select: {
            userId: true,
            planName: true,
            id: true,
            periodEnd: true,
            amount: true,
            currency: true,
            paymentMethod: true,
            user: { select: { email: true } },
          },
        },
      },
    });
    if (!payment) return { duplicate: false };

    const activated = await this.activate(payment.subscription.userId, {
      id: payment.subscription.id,
      planName: payment.subscription.planName,
      periodEnd: payment.subscription.periodEnd,
      amount: payment.subscription.amount,
      currency: payment.subscription.currency,
    });
    if (!activated) return { duplicate: true };

    // The transaction committed, so this is a real, first-time settlement.
    void this.notifyPaymentVerified({
      kind: 'subscription',
      amount: payment.amount,
      currency: payment.currency,
      planName: planForId(payment.subscription.planName)?.name ?? payment.subscription.planName,
      rail: proof.bankCode ?? payment.subscription.paymentMethod,
      payerName: proof.payerName,
      reference: proof.reference,
      paymentNumber: payment.paymentNumber,
      account: payment.subscription.user?.email ?? null,
    }).catch((err: unknown) =>
      this.logger.warn(`payment alert failed: ${(err as Error).message}`),
    );

    return { duplicate: false };
  }

  /**
   * Tell the owners a payment settled.
   *
   * Sent from here rather than the gateway's own Telegram setting because this
   * runs for gateway callbacks *and* the in-app verification path, and it can
   * name the plan or course. DMs only: this is operator data, never a public
   * channel. Called fire-and-forget, after the entitlement has committed.
   */
  private async notifyPaymentVerified(alert: PaymentAlert): Promise<void> {
    const token = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
    const recipients = (process.env.TELEGRAM_ADMIN_IDS || '')
      .split(',')
      .map((id) => id.trim())
      .filter(Boolean);
    if (!token || recipients.length === 0) {
      this.logger.warn(
        'payment verified, but TELEGRAM_BOT_TOKEN/TELEGRAM_ADMIN_IDS is not set — no alert sent',
      );
      return;
    }

    const text = buildPaymentAlert(alert);
    await Promise.all(
      recipients.map(async (chatId) => {
        try {
          const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              chat_id: chatId,
              text,
              parse_mode: 'HTML',
              disable_web_page_preview: true,
            }),
            signal: AbortSignal.timeout(10_000),
          });
          if (!res.ok) {
            this.logger.warn(`payment alert to ${chatId} returned ${res.status}`);
          }
        } catch (err) {
          this.logger.warn(`payment alert to ${chatId} failed: ${(err as Error).message}`);
        }
      }),
    );
  }

  /** Both providers spell success differently; accept the documented aliases. */
  private tikurSaysPaid(status: string | undefined | null): boolean {
    const s = String(status ?? '').toLowerCase();
    return s === 'completed' || s === 'complete' || s === 'paid' || s === 'success' || s === 'yes';
  }

  /** Webhook payloads are nested inconsistently; read the shapes the docs show. */
  private readTikurEvent(body: unknown) {
    const root = (body ?? {}) as Record<string, unknown>;
    const data = (root.data ?? root.payload ?? root) as Record<string, unknown>;
    const pick = (...keys: string[]) => {
      for (const key of keys) {
        const v = data[key] ?? root[key];
        if (v !== undefined && v !== null && v !== '') return v;
      }
      return undefined;
    };
    const number = pick('payment_number', 'paymentNumber', 'id');
    return {
      paymentNumber: typeof number === 'string' ? number : undefined,
      status: String(pick('status', 'event', 'type') ?? ''),
      amount: typeof pick('amount') === 'number' ? (pick('amount') as number) : undefined,
      currency: (pick('currency', 'currencyCode') as string | undefined) ?? undefined,
      payerName: (pick('payerName', 'payer', 'customerName') as string | undefined) ?? null,
      bankCode: (pick('bankCode', 'bank') as string | undefined) ?? null,
      verificationId: (pick('verificationId', 'verification_id', 'reference') as string | undefined) ?? null,
    };
  }

  async mySubscription(userId: string) {
    return this.prisma.subscription.findFirst({
      where: { userId, status: 'approved' },
      orderBy: { createdAt: 'desc' },
    });
  }

  // ---------------------------------------------------------------
  // Receipts, perks and gift passes
  // ---------------------------------------------------------------

  /** Every approved payment, newest first — the Me page prints this list. */
  async receipts(userId: string) {
    const rows = await this.prisma.subscription.findMany({
      where: { userId, status: 'approved' },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
    return rows.map((s) => {
      const plan = planForId(s.planName);
      return {
        id: s.id,
        planName: plan?.name ?? s.planName,
        amount: s.amount,
        currency: s.currency,
        method: s.paymentMethod,
        status: s.status,
        periodStart: s.periodStart,
        periodEnd: s.periodEnd,
        reference: s.txReference,
        createdAt: s.createdAt,
        number: receiptNumber(s.id, s.createdAt),
        pdfUrl: `/api/payments/receipts/${s.id}/pdf`,
      };
    });
  }

  /** A one-page A4 invoice for one approved payment. */
  async receiptPdf(userId: string, subscriptionId: string) {
    const sub = await this.prisma.subscription.findFirst({
      where: { id: subscriptionId, userId, status: 'approved' },
      include: { user: { select: { name: true, email: true } } },
    });
    if (!sub) throw new NotFoundException('Receipt not found');

    const plan = planForId(sub.planName);
    const pdf = await PDFDocument.create();
    const page = pdf.addPage([595, 842]);
    const { width, height } = page.getSize();
    const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
    const regular = await pdf.embedFont(StandardFonts.Helvetica);
    const ink = rgb(0.09, 0.08, 0.07);
    const muted = rgb(0.42, 0.41, 0.39);
    const accent = rgb(0.85, 0.6, 0.1);

    page.drawRectangle({ x: 0, y: height - 120, width, height: 120, color: rgb(0.98, 0.97, 0.94) });
    page.drawText('SYNCOURSE', { x: 48, y: height - 62, size: 18, font: bold, color: ink });
    page.drawText('Payment receipt', { x: 48, y: height - 84, size: 11, font: regular, color: muted });
    page.drawText(receiptNumber(sub.id, sub.createdAt), {
      x: width - 48 - bold.widthOfTextAtSize(receiptNumber(sub.id, sub.createdAt), 12),
      y: height - 66,
      size: 12,
      font: bold,
      color: ink,
    });
    page.drawText(new Date(sub.createdAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }), {
      x: width - 48 - regular.widthOfTextAtSize(
        new Date(sub.createdAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }),
        10,
      ),
      y: height - 84,
      size: 10,
      font: regular,
      color: muted,
    });

    let y = height - 170;
    const label = (text: string) => {
      page.drawText(text, { x: 48, y, size: 9, font: bold, color: muted });
      y -= 17;
    };
    const value = (text: string) => {
      page.drawText(text, { x: 48, y, size: 12, font: regular, color: ink });
      y -= 32;
    };

    label('BILLED TO');
    value(pdfText(sub.user.name));
    page.drawText(pdfText(sub.user.email), { x: 48, y: y + 0, size: 10, font: regular, color: muted });
    y -= 38;

    label('PLAN');
    value(pdfText(plan?.name ?? sub.planName));
    label('AMOUNT PAID');
    value(`${sub.amount.toLocaleString()} ${sub.currency}`);
    label('PAYMENT METHOD');
    value(pdfText('Tikur Pay (CBE · Telebirr · M-Pesa)'));
    label('REFERENCE');
    value(pdfText(sub.txReference ?? '—'));
    label('PREMIUM PERIOD');
    value(
      pdfText(
        `${sub.periodStart ? new Date(sub.periodStart).toLocaleDateString('en-GB') : '—'} → ${
          sub.periodEnd ? new Date(sub.periodEnd).toLocaleDateString('en-GB') : '—'
        }`,
      ),
    );

    page.drawLine({ start: { x: 48, y: 112 }, end: { x: width - 48, y: 112 }, thickness: 0.8, color: accent });
    page.drawText('Paid in full. This receipt confirms a completed Premium payment on Syncourse.', {
      x: 48,
      y: 92,
      size: 9,
      font: regular,
      color: muted,
    });
    page.drawText('Questions about this payment? Reply to the email on your account.', {
      x: 48,
      y: 78,
      size: 9,
      font: regular,
      color: muted,
    });

    const bytes = await pdf.save();
    return { bytes: Buffer.from(bytes), fileName: `${receiptNumber(sub.id, sub.createdAt)}.pdf` };
  }

  /**
   * Gift passes. A code extends Premium by its plan length. Redeeming it twice
   * on the same account returns the first result instead of stacking, and the
   * use counter is claimed conditionally so two people cannot spend the last
   * use at the same moment.
   */
  async redeem(userId: string, rawCode: string) {
    const code = (rawCode ?? '').trim().toUpperCase();
    if (!code) throw new BadRequestException('Enter a gift code.');

    const row = await this.prisma.redeemCode.findUnique({ where: { code } });
    if (!row) throw new BadRequestException('That gift code does not exist.');
    if (row.expiresAt && row.expiresAt < new Date()) {
      throw new BadRequestException('That gift code has expired.');
    }

    const already = await this.prisma.redeemRedemption.findUnique({
      where: { codeId_userId: { codeId: row.id, userId } },
    });
    if (already) {
      const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { planExpiresAt: true } });
      return { redeemed: true, already: true, planExpiresAt: user?.planExpiresAt ?? null };
    }

    const result = await this.prisma.$transaction(async (tx) => {
      const claim = await tx.redeemCode.updateMany({
        where: { id: row.id, usedCount: { lt: row.maxUses } },
        data: { usedCount: { increment: 1 } },
      });
      if (claim.count === 0) throw new BadRequestException('That gift code has been fully used.');

      const user = await tx.user.findUnique({ where: { id: userId } });
      const expires = premiumExpiresAt(user?.planExpiresAt, row.planName);
      await tx.user.update({
        where: { id: userId },
        data: { planType: 'premium', planExpiresAt: expires },
      });
      await tx.redeemRedemption.create({ data: { codeId: row.id, userId } });
      return expires;
    });

    return { redeemed: true, already: false, planExpiresAt: result };
  }

  /** Downgrade lapsed plans and recall what Telegram still lets the bot delete. */
  async expirePremium(now?: Date): Promise<PremiumExpiryResult> {
    const result = await expirePremium(this.prisma, { now });
    // Subscription-granted course access is live-checked on every read, but the
    // rows should not keep claiming `active` after the plan that paid for them.
    await this.access.expireSubscriptionGrants(now ?? new Date());
    return result;
  }

  /** What Premium actually unlocks today, plus the optional members' room. */
  async perks(userId: string) {
    const [user, support] = await Promise.all([
      this.prisma.user.findUnique({
        where: { id: userId },
        select: { planType: true, planExpiresAt: true },
      }),
      this.prisma.supportSetting
        .findUnique({ where: { id: 'default' }, select: { email: true } })
        .catch(() => null),
    ]);
    const premiumActive =
      !!user && user.planType === 'premium' && (!user.planExpiresAt || user.planExpiresAt > new Date());
    const caps = assistantDailyCaps();
    return {
      premiumActive,
      planExpiresAt: user?.planExpiresAt ?? null,
      telegramRoomUrl: premiumActive ? process.env.PREMIUM_TELEGRAM_URL || null : null,
      supportEmail: support?.email ?? null,
      aiQuota: caps,
      courseAccess: {
        downloadsPerMonth: SUBSCRIPTION_DOWNLOAD_CAP,
        extraDownloadEtb: EXTRA_DOWNLOAD_ETB,
        extraDownloadCap: EXTRA_DOWNLOAD_CAP,
        purchaseAccessDays: COURSE_ACCESS_DAYS,
        memberDiscounts: MEMBER_DISCOUNTS,
        memberPurchaseCap: MEMBER_PURCHASE_CAP,
      },
      perks: [
        { id: 'certificates', label: 'Certificates of completion', detail: 'A numbered certificate with a public verification page for every course you finish.' },
        {
          id: 'downloads',
          label: `${SUBSCRIPTION_DOWNLOAD_CAP} course downloads a month`,
          detail: `Any ${SUBSCRIPTION_DOWNLOAD_CAP} premium courses every 30 days, or ${EXTRA_DOWNLOAD_ETB} ETB per extra rental. Member prices save ${Math.min(...Object.values(MEMBER_DISCOUNTS))}–${Math.max(...Object.values(MEMBER_DISCOUNTS))}% and keep the course ${COURSE_ACCESS_DAYS} days.`,
        },
        { id: 'ai', label: 'Bigger AI quota', detail: `${caps.premium} assistant questions a day, compared with ${caps.free} for visitors and ${caps.member} for signed-in accounts without a pass.` },
        { id: 'early', label: 'Early access', detail: `New courses published within the programme open to members ${EARLY_ACCESS_DAYS} days before everyone else.` },
      ],
    };
  }

  /**
   * Move a subscription to approved and extend the user's plan.
   *
   * The status claim is a single conditional UPDATE inside the transaction:
   * two webhook retries landing together used to read `pending` at the same
   * time and each add a full plan period. The loser now claims nothing and
   * reports a duplicate instead.
   */
  private async activate(
    userId: string,
    sub: {
      id: string;
      planName: string;
      periodEnd?: Date | null;
      /** What the reader was actually charged — a prorated upgrade is not list price. */
      amount?: number | null;
      currency?: string | null;
    },
  ): Promise<boolean> {
    // A payment can settle on a container that never served the plans page.
    // Load the overrides before computing the grant so the notification and
    // the receipt name the tier the reader actually bought.
    await this.pricing.ensureFresh();
    const plan = planForId(sub.planName);
    const now = new Date();

    const activated = await this.prisma.$transaction(async (tx) => {
      const claim = await tx.subscription.updateMany({
        where: { id: sub.id, status: { not: 'approved' } },
        data: { status: 'approved', periodStart: now },
      });
      if (claim.count === 0) return { activated: false, stacked: null as Date | null };

      const current = await tx.user.findUnique({ where: { id: userId } });
      // An upgrade arrives with the end date it already quoted the reader.
      // A normal purchase has no preset and stacks on whatever is left.
      const preset =
        sub.periodEnd && sub.periodEnd.getTime() > now.getTime() ? sub.periodEnd : null;
      const stacked = preset ?? premiumExpiresAt(current?.planExpiresAt, sub.planName, now);
      await tx.subscription.update({ where: { id: sub.id }, data: { periodEnd: stacked } });
      await tx.user.update({
        where: { id: userId },
        data: { planType: 'premium', planExpiresAt: stacked },
      });
      return { activated: true, stacked };
    });

    if (activated.activated) {
      // Subscription-sourced course access ends with the plan, so an upgrade or
      // renewal stretches the rows that already exist rather than leaving them
      // to expire at the old date.
      if (activated.stacked) {
        await this.access.extendSubscriptionGrants(userId, activated.stacked).catch(() => undefined);
      }
      // In-app notification is part of the receipt: the reader may close the
      // tab before the e-mail arrives, and Premium is already live.
      await this.prisma.notification
        .create({
          data: {
            userId,
            type: 'payment_approved',
            title: 'Premium is active',
            body: `Your ${plan?.name ?? sub.planName} pass is active. Premium downloads are unlocked.`,
            deepLink: '/premium',
          },
        })
        .catch(() => undefined);
      // Best-effort receipt — skipped until BREVO_API_KEY is configured
      const user = await this.prisma.user.findUnique({ where: { id: userId } });
      if (user) {
        // A missing receipt must not block an entitlement that is already
        // granted, but it must not disappear either: the old `void` turned a
        // failed send into silence.
        void this.email
          .sendReceipt(user.email, user.name, {
            plan: plan?.name ?? sub.planName,
            // The list price is wrong after a prorated upgrade: the reader paid
            // the difference, and the receipt has to say what left their wallet.
            amount: `${(sub.amount ?? plan?.priceEtb ?? 0).toLocaleString()} ${sub.currency ?? 'ETB'}`,
            method: 'Syncourse premium',
          })
          .then((result) => {
            if (!result.sent) {
              this.logger.warn(`Receipt not sent for subscription ${sub.id} (${user.email})`);
            }
          })
          .catch((err) => {
            this.logger.warn(
              `Receipt failed for subscription ${sub.id}: ${(err as Error).message}`,
            );
          });
      }
    }
    return activated.activated;
  }
}

/** Human-readable invoice number: stable per row, short enough to read out. */
export function receiptNumber(id: string, createdAt: Date | string): string {
  const d = createdAt instanceof Date ? createdAt : new Date(createdAt);
  const stamp = `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
  return `SYN-${stamp}-${id.slice(-6).toUpperCase()}`;
}

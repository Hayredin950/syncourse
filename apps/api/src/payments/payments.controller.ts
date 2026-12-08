import { Body, Controller, Get, Headers, Param, Post, Query, Req, Res, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import type { RawBodyRequest } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { PaymentsService } from './payments.service';
import { CurrentUser } from '../common/current-user.decorator';
import { AuthUser } from '../common/jwt-auth.guard';
import { Public } from '../common/public.decorator';
import { secretsMatch } from '../common/secure-compare';
import { IsIn, IsOptional, IsString, MinLength } from 'class-validator';

/**
 * Payment endpoints are expensive (a gateway call, a receipt PDF, a DB claim)
 * and are the first place an attacker probes. Twelve attempts a minute per IP
 * leaves room for a retry after a network hiccup without allowing a script.
 * Gift codes get a tighter budget because guessing is the whole attack.
 */
const LIMIT_PAYMENT = { default: { limit: 12, ttl: 60_000 } };
const LIMIT_REDEEM = { default: { limit: 6, ttl: 60_000 } };

class CheckoutDto {
  @IsString()
  planId: string;

  @IsIn(['telebirr', 'crypto', 'stripe', 'patreon'])
  method: string;

  @IsOptional()
  @IsIn(['ETB', 'USD'])
  currency?: 'ETB' | 'USD';
}

/**
 * Tikur Pay picks the rail itself, so the client only sends the plan.
 * Reusing CheckoutDto here required a `method` that neither the web page nor
 * the Flutter app sends, and validation rejected every bank checkout with a
 * 400 before it reached the gateway.
 */
class TikurCheckoutDto {
  @IsString()
  planId: string;
}

class CourseCheckoutDto {
  @IsOptional()
  @IsIn(['course', 'extra_download'])
  kind?: 'course' | 'extra_download';
}

class CourseVerifyDto {
  @IsString()
  orderId: string;

  /** The bank receipt URL or the FT transaction number from the customer. */
  @IsString()
  @MinLength(4)
  transactionLink: string;

  @IsOptional()
  @IsString()
  bank?: string;
}

class ReferenceDto {
  @IsString()
  @MinLength(4)
  reference: string;
}

class TikurVerifyDto {
  @IsString()
  subscriptionId: string;

  /** The bank receipt URL or the FT transaction number from the customer. */
  @IsString()
  @MinLength(4)
  transactionLink: string;

  @IsOptional()
  @IsString()
  bank?: string;
}

class RedeemDto {
  @IsString()
  @MinLength(3)
  code: string;
}

@Controller('payments')
export class PaymentsController {
  constructor(private readonly payments: PaymentsService) {}

  @Public()
  @Get('plans')
  plans() {
    return this.payments.plans();
  }

  /** Real cap, extra-download price and course bands for the comparison view. */
  @Public()
  @Get('course/pricing')
  coursePricing() {
    return this.payments.coursePricingSummary();
  }

  @Throttle(LIMIT_PAYMENT)
  @Post('checkout')
  checkout(@CurrentUser() user: AuthUser, @Body() dto: CheckoutDto) {
    return this.payments.checkout(user.id, dto.planId, dto.method, dto.currency ?? 'ETB');
  }

  @Throttle(LIMIT_PAYMENT)
  @Post('subscriptions/:id/reference')
  submitReference(@Param('id') id: string, @CurrentUser() user: AuthUser, @Body() dto: ReferenceDto) {
    return this.payments.submitReference(user.id, id, dto.reference);
  }

  @Throttle(LIMIT_PAYMENT)
  @Post('subscriptions/:id/verify')
  verify(
    @Param('id') id: string,
    @CurrentUser() user: AuthUser,
    @Query('approved') approved?: string,
    @Body() body: { reason?: string } = {},
  ) {
    return this.payments.verifySubscription(user.id, id, approved !== 'false', body.reason);
  }

  @Public()
  @Post('webhook/:provider/:subscriptionId')
  webhook(
    @Param('provider') provider: string,
    @Param('subscriptionId') subscriptionId: string,
    @Headers('x-webhook-secret') secret?: string,
  ) {
    return this.payments.webhookActivate(subscriptionId, provider, secret);
  }

  @Get('me')
  mySubscription(@CurrentUser() user: AuthUser) {
    return this.payments.mySubscription(user.id);
  }

  /** Live pass + what each plan costs from here (new, upgrade or blocked). */
  @Get('plan-status')
  planStatus(@CurrentUser() user: AuthUser) {
    return this.payments.planStatus(user.id);
  }

  // --- Receipts, perks and gift passes ---------------------------------------

  @Get('receipts')
  receipts(@CurrentUser() user: AuthUser) {
    return this.payments.receipts(user.id);
  }

  @Get('receipts/:id/pdf')
  async receiptPdf(@Param('id') id: string, @CurrentUser() user: AuthUser, @Res() res: Response) {
    const { bytes, fileName } = await this.payments.receiptPdf(user.id, id);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    res.setHeader('Cache-Control', 'private, max-age=300');
    res.end(bytes);
  }

  @Get('perks')
  perks(@CurrentUser() user: AuthUser) {
    return this.payments.perks(user.id);
  }

  @Throttle(LIMIT_REDEEM)
  @Post('redeem')
  redeem(@CurrentUser() user: AuthUser, @Body() dto: RedeemDto) {
    return this.payments.redeem(user.id, dto.code);
  }

  // --- Tikur Pay: Ethiopian bank & wallet transfers, verified automatically --

  /** Feature flag and receiving rails for the checkout page. */
  @Public()
  @Get('tikur/config')
  tikurConfig() {
    return this.payments.tikurConfig();
  }

  @Throttle(LIMIT_PAYMENT)
  @Post('tikur/checkout')
  tikurCheckout(@CurrentUser() user: AuthUser, @Body() dto: TikurCheckoutDto) {
    return this.payments.tikurCheckout(user.id, dto.planId);
  }

  /** Submit the receipt; the gateway decides and Premium follows immediately. */
  @Throttle(LIMIT_PAYMENT)
  @Post('tikur/verify')
  tikurVerify(@CurrentUser() user: AuthUser, @Body() dto: TikurVerifyDto) {
    return this.payments.tikurVerify(user.id, dto.subscriptionId, dto.transactionLink, dto.bank);
  }

  /** Reconcile after a redirect or a delayed webhook. */
  @Get('tikur/status/:paymentNumber')
  tikurStatus(@CurrentUser() user: AuthUser, @Param('paymentNumber') paymentNumber: string) {
    return this.payments.tikurStatus(user.id, paymentNumber);
  }

  // --- Per-course checkout --------------------------------------------------

  /**
   * The price and this reader's entitlement for one course. Public on purpose:
   * a signed-out visitor should see the real price before being asked to sign
   * in. Signing in adds `access`, never a different price.
   */
  @Get('course/mine')
  myCourseAccess(@CurrentUser() user: AuthUser) {
    return this.payments.myCourseAccess(user.id);
  }

  @Get('course/orders')
  myCourseOrders(@CurrentUser() user: AuthUser) {
    return this.payments.myCourseOrders(user.id);
  }

  @Public()
  @Get('course/:slug/access')
  courseAccess(@CurrentUser() user: AuthUser | undefined, @Param('slug') slug: string) {
    return this.payments.courseAccess(user?.id, slug);
  }

  @Throttle(LIMIT_PAYMENT)
  @Post('course/:slug/checkout')
  courseCheckout(
    @CurrentUser() user: AuthUser,
    @Param('slug') slug: string,
    @Body() dto: CourseCheckoutDto,
  ) {
    return this.payments.tikurCourseCheckout(user.id, slug, dto.kind ?? 'course');
  }

  /** Submit the receipt for one course order; access follows immediately. */
  @Throttle(LIMIT_PAYMENT)
  @Post('course/verify')
  courseVerify(@CurrentUser() user: AuthUser, @Body() dto: CourseVerifyDto) {
    return this.payments.tikurCourseVerify(user.id, dto.orderId, dto.transactionLink, dto.bank);
  }

  /** Reconcile a course checkout after a redirect or a delayed webhook. */
  @Get('course/status/:paymentNumber')
  courseStatus(@CurrentUser() user: AuthUser, @Param('paymentNumber') paymentNumber: string) {
    return this.payments.courseOrderStatus(user.id, paymentNumber);
  }

  /**
   * The signed server-to-server callback.
   *
   * Public by necessity — the gateway has no user session — so the HMAC over
   * the raw body is the authentication. `rawBody: true` in main.ts preserves
   * the exact bytes; re-serialising the parsed JSON would break the signature.
   */
  @Public()
  @Post('tikur/webhook')
  tikurWebhook(
    @Req() req: RawBodyRequest<Request>,
    @Headers('x-tikurpay-signature') signature?: string,
    @Body() body?: unknown,
  ) {
    return this.payments.tikurWebhook(req.rawBody, signature, body);
  }

  /**
   * Daily maintenance: downgrade lapsed plans, notify the reader and delete the
   * Premium files Telegram still allows a bot to remove. Protected by a bearer
   * secret so it cannot be used to mass-edit accounts from a browser.
   */
  @Public()
  @Post('maintenance/premium-expiry')
  premiumExpiry(@Headers('authorization') authorization?: string) {
    const secret = (process.env.CRON_SECRET || '').trim();
    if (!secret) {
      throw new ServiceUnavailableException('Set CRON_SECRET to run maintenance.');
    }
    const provided = authorization?.startsWith('Bearer ')
      ? authorization.slice('Bearer '.length)
      : undefined;
    if (!secretsMatch(provided, secret)) throw new UnauthorizedException();
    return this.payments.expirePremium();
  }
}

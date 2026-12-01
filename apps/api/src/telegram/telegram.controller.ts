import { Body, Controller, Delete, ForbiddenException, Get, Headers, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { IsBoolean, IsInt, IsOptional, Max, Min } from 'class-validator';
import { Public } from '../common/public.decorator';
import { CurrentUser } from '../common/current-user.decorator';
import { AuthUser } from '../common/jwt-auth.guard';
import { PrismaService } from '../prisma/prisma.service';
import { PipelineService } from '../pipeline/pipeline.service';
import { ContentGuardService } from './content-guard.service';
import { TelegramService, TelegramUpdate } from './telegram.service';

class ScanGroupDto {
  /** Start after this message id. Omit to resume from the saved cursor. */
  @IsOptional()
  @IsInt()
  @Min(0)
  from?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  max?: number;

  @IsOptional()
  @IsInt()
  topicId?: number;

  /** Ignore the in-flight lock (used by the recovery run). */
  @IsOptional()
  @IsBoolean()
  force?: boolean;
}

class GuardScanDto {
  /** Files to inspect in this call. Small by design: a serverless request. */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(10)
  limit?: number;

  /** Re-upload flagged ZIPs without their ad shortcuts/readmes. */
  @IsOptional()
  @IsBoolean()
  clean?: boolean;
}

@Controller('telegram')
export class TelegramController {
  constructor(
    private readonly telegram: TelegramService,
    private readonly guard: ContentGuardService,
    private readonly prisma: PrismaService,
    private readonly pipeline: PipelineService,
  ) {}

  /**
   * Bot health and activity. This used to be public, which leaked chat ids,
   * channel usernames, file names and who did what to anyone who asked. It is
   * console data for operators, so it now requires staff.
   */
  @Get('status')
  async status(@CurrentUser() user: AuthUser) {
    const dbUser = await this.prisma.user.findUnique({
      where: { id: user.id },
      select: { isStaff: true },
    });
    if (!dbUser?.isStaff) throw new ForbiddenException('Staff access required');
    return this.telegram.status();
  }

  /**
   * The signed one-tap link that binds the signed-in account to a Telegram
   * user. `linked` is the numeric id the bot checks, so a typed username is
   * never enough.
   */
  @Get('link')
  linkStatus(@CurrentUser() user: AuthUser) {
    return this.telegram.linkStatus(user.id);
  }

  /**
   * Mint a fresh one-time connect link. Called on the button tap, never on a
   * poll, so the token the user opened stays valid until the bot claims it.
   */
  @Post('link')
  @HttpCode(HttpStatus.OK)
  createLink(@CurrentUser() user: AuthUser) {
    return this.telegram.createLink(user.id);
  }

  /** Disconnect Telegram. The old account loses bot downloads immediately. */
  @Delete('link')
  unlink(@CurrentUser() user: AuthUser) {
    return this.telegram.unlinkAccount(user.id);
  }

  /**
   * Telegram POSTs every bot update here when the API is deployed on Vercel —
   * a serverless function can't hold the getUpdates long-poll the bot used on
   * Render. Verified with the shared secret Telegram echoes back in the
   * x-telegram-bot-api-secret-token header (see TELEGRAM_WEBHOOK_SECRET).
   */
  @Public()
  @Post('webhook')
  @HttpCode(HttpStatus.OK)
  webhook(
    @Body() update: TelegramUpdate,
    @Headers('x-telegram-bot-api-secret-token') secret?: string,
  ) {
    return this.telegram.handleWebhook(update, secret);
  }

  /**
   * Ingest the group posts that Telegram never delivered.
   *
   * A bot is not sent the messages it posts itself, so a course published as
   * @syncourse_bot is invisible to the webhook. This walks the group's message
   * ids forward, borrows each one, and feeds the bot's own posts to the
   * watcher. Operators can run it from the console; the scheduled workflow uses
   * `scan/cron` with a shared secret.
   */
  @Post('scan')
  @HttpCode(HttpStatus.OK)
  async scan(@Body() body: ScanGroupDto, @CurrentUser() user: AuthUser) {
    const dbUser = await this.prisma.user.findUnique({
      where: { id: user.id },
      select: { isStaff: true },
    });
    if (!dbUser?.isStaff) throw new ForbiddenException('Staff access required');
    return this.telegram.scanOwnPosts(body);
  }

  /** The same scan for a scheduler — no user session, a shared secret instead. */
  @Public()
  @Post('scan/cron')
  @HttpCode(HttpStatus.OK)
  async scanCron(@Headers('x-scan-secret') secret?: string, @Body() body?: ScanGroupDto) {
    const expected = (process.env.TELEGRAM_SCAN_SECRET ?? '').trim();
    if (!expected || secret !== expected) throw new ForbiddenException('invalid scan secret');
    return this.telegram.scanOwnPosts(body);
  }

  /** Content guard summary: vault coverage and everything the scanner flagged. */
  @Get('guard')
  async guardSummary(@CurrentUser() user: AuthUser) {
    const dbUser = await this.prisma.user.findUnique({
      where: { id: user.id },
      select: { isStaff: true },
    });
    if (!dbUser?.isStaff) throw new ForbiddenException('Staff access required');
    return this.guard.summary();
  }

  /** Staff-triggered batch. Reads the next `limit` files and records findings. */
  @Post('guard/scan')
  @HttpCode(HttpStatus.OK)
  async guardScan(@Body() body: GuardScanDto, @CurrentUser() user: AuthUser) {
    const dbUser = await this.prisma.user.findUnique({
      where: { id: user.id },
      select: { isStaff: true },
    });
    if (!dbUser?.isStaff) throw new ForbiddenException('Staff access required');
    return this.guard.run({ limit: body.limit, clean: body.clean });
  }

  /** The scheduled variant. The workflow calls this every half hour. */
  @Public()
  @Post('guard/scan/cron')
  @HttpCode(HttpStatus.OK)
  async guardCron(
    @Headers('x-scan-secret') secret?: string,
    @Body() body?: GuardScanDto,
  ) {
    const expected = (process.env.TELEGRAM_SCAN_SECRET ?? '').trim();
    if (!expected || secret !== expected) throw new ForbiddenException('invalid scan secret');
    const run = await this.guard.run({ limit: body?.limit, clean: body?.clean });
    // Start the MTProto worker from the API as well. GitHub throttles scheduled
    // workflows hard, so the half-hourly watchdog can be hours late; every path
    // that reaches this endpoint (uploads, drafts, the watchdog itself) now also
    // kicks the large worker when a >19 MB archive is waiting. The dispatch is
    // throttled and skipped while a run is active. Files above the bot's ~1900
    // MB ceiling need the dedicated account, so pick that shard first.
    if (run.largePending > 0 || run.largeUserPending > 0) {
      this.pipeline.dispatchLargeGuard(
        'guard-scan',
        run.largeUserPending > 0 ? 'user' : 'bot',
      );
    }
    // Last hop of the pipeline: as soon as a vaulted file settles, try to post
    // its course. The channel copy is idempotent, and any pack still waiting on
    // another file is simply skipped until the next tick. Without this the post
    // could wait half an hour for channel-sync after the pack was ready.
    if (body?.clean) {
      await this.telegram.publishPendingChannelPosts(5).catch(() => undefined);
    }
    // Observability only: the workflow logs this so an operator can see at a
    // glance whether the fast dispatch path is configured. The boolean does not
    // reveal the token, and the workflow has its own `gh` fallback either way.
    return {
      ...run,
      dispatchConfigured: Boolean((process.env.GITHUB_DISPATCH_TOKEN ?? '').trim()),
    };
  }

  /**
   * Scheduled channel sync: post newly settled packs and edit posts whose
   * course changed. Safe to call repeatedly; unchanged posts are left alone.
   */
  @Public()
  @Post('channel/sync/cron')
  @HttpCode(HttpStatus.OK)
  async channelSyncCron(
    @Headers('x-scan-secret') secret?: string,
    @Body() body?: { limit?: number },
  ) {
    const expected = (process.env.TELEGRAM_SCAN_SECRET ?? '').trim();
    if (!expected || secret !== expected) throw new ForbiddenException('invalid scan secret');
    return this.telegram.publishPendingChannelPosts(body?.limit ?? 10);
  }
}

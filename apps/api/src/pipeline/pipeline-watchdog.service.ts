import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { PipelineService } from './pipeline.service';

/**
 * The safety net for the content pipeline.
 *
 * GitHub's `schedule` is best-effort: on this repository the half-hourly
 * `content-guard` cron actually ran only a few times a day, so a newly ingested
 * pack could sit with every part `pending` for hours. The ingest path kicks the
 * pipeline once, but a cold API, a failed dispatch or a run that stopped half
 * way leaves no one to retry.
 *
 * This watchdog runs inside the API (which is kept awake 24/7) and looks at the
 * database itself. Every ten minutes it asks two questions:
 *
 *  1. Are there archives above the Bot API's 19 MB ceiling that still need the
 *     MTProto worker? Dispatch the right shard (the dedicated account above
 *     1900 MB, the bot below it).
 *  2. Are there cleaned archives whose search index is still pending? Dispatch
 *     `index-large`.
 *
 * Dispatch is idempotent: `PipelineService` checks for an active run first, and
 * both workflows are safe to re-run. If `GITHUB_DISPATCH_TOKEN` is absent the
 * watchdog logs once and does nothing, so local development and CI stay quiet.
 */
@Injectable()
export class PipelineWatchdogService implements OnModuleInit {
  private readonly logger = new Logger(PipelineWatchdogService.name);
  /** 19 MB is the Bot API ceiling; 1900 MB is the bot's MTProto upload ceiling. */
  private static readonly BOT_MIN_MB = 19;
  private static readonly BOT_MAX_MB = 1900;
  private static readonly USER_MAX_MB = 4000;
  /** A crashed worker leaves a row in `processing`; reclaim it after an hour. */
  private static readonly STALE_MS = 60 * 60 * 1000;
  private static readonly TICK_MS = 10 * 60 * 1000;

  constructor(
    private readonly prisma: PrismaService,
    private readonly pipeline: PipelineService,
  ) {}

  onModuleInit(): void {
    if ((process.env.PIPELINE_WATCHDOG ?? '').toLowerCase() === 'off') return;
    if (!(process.env.GITHUB_DISPATCH_TOKEN ?? '').trim()) {
      this.logger.warn(
        'pipeline watchdog idle: GITHUB_DISPATCH_TOKEN is not set; only the GitHub schedule will run',
      );
      return;
    }
    this.logger.log('pipeline watchdog every 10 min: large guard + search index');
    // Let the instance finish booting before the first query.
    setTimeout(() => void this.tick(), 90_000).unref();
    setInterval(() => void this.tick(), PipelineWatchdogService.TICK_MS).unref();
  }

  /** Exposed for a future admin endpoint and for tests. */
  async tick(): Promise<void> {
    try {
      const stale = new Date(Date.now() - PipelineWatchdogService.STALE_MS);
      const scanPending = {
        OR: [
          { scanStatus: { in: ['pending', 'too-large', 'failed'] } },
          { scanStatus: 'processing', scannedAt: { lt: stale } },
        ],
      };
      const botBand = { gte: PipelineWatchdogService.BOT_MIN_MB, lte: PipelineWatchdogService.BOT_MAX_MB };
      const userBand = { gt: PipelineWatchdogService.BOT_MAX_MB, lte: PipelineWatchdogService.USER_MAX_MB };

      const [botLinks, botMedia, userLinks, userMedia, indexLinks] = await Promise.all([
        this.prisma.telegramCourseLink.count({ where: { fileSizeMb: botBand, ...scanPending } }),
        this.prisma.resourceMedia.count({ where: { fileSizeMb: botBand, ...scanPending } }),
        this.prisma.telegramCourseLink.count({ where: { fileSizeMb: userBand, ...scanPending } }),
        this.prisma.resourceMedia.count({ where: { fileSizeMb: userBand, ...scanPending } }),
        // The guard builds the manifest and may re-upload the archive, so index
        // only after it has settled. `skipped` is a finished state too.
        this.prisma.telegramCourseLink.count({
          where: {
            indexStatus: { in: ['pending', 'failed'] },
            fileSizeMb: { gte: PipelineWatchdogService.BOT_MIN_MB },
            scanStatus: { in: ['clean', 'cleaned', 'skipped'] },
          },
        }),
      ]);

      const bot = botLinks + botMedia;
      const user = userLinks + userMedia;

      if (user > 0) {
        this.logger.log(`watchdog: ${user} archive(s) above 1900 MB waiting for the user shard`);
        this.pipeline.dispatchLargeGuard('watchdog', 'user');
      } else if (bot > 0) {
        this.logger.log(`watchdog: ${bot} archive(s) waiting for the large guard`);
        this.pipeline.dispatchLargeGuard('watchdog', 'bot');
      }

      if (indexLinks > 0) {
        this.logger.log(`watchdog: ${indexLinks} cleaned archive(s) waiting for the search index`);
        this.pipeline.dispatchIndexLarge('watchdog');
      }
    } catch (err) {
      this.logger.warn(`watchdog tick failed: ${(err as Error).message}`);
    }
  }
}

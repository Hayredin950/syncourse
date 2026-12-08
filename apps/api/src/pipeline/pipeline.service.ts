import { Injectable, Logger } from '@nestjs/common';

/**
 * The "something changed" trigger for the content pipeline.
 *
 * GitHub's `schedule` is best-effort and, on a low-traffic private repo, it can
 * fire hours late — which meant a newly uploaded course sat with `pending`
 * files until the next lucky cron. Every ingest path now calls `kick()` instead:
 * the API immediately asks its own guard endpoint to vault + scan the new
 * files, and (when a token is configured) dispatches the MTProto worker for the
 * archives the Bot API cannot download.
 *
 * The self-call is deliberate: it is a fresh serverless invocation, so the
 * upload request returns without waiting for a 159 MB download. Both calls are
 * idempotent, so a duplicate kick only costs a no-op.
 */
@Injectable()
export class PipelineService {
  private readonly logger = new Logger(PipelineService.name);
  /** Debounce bursts (a draft with 30 files calls this 30 times). */
  private lastKick = 0;
  /** Per shard: a bot dispatch must not suppress a user-shard one. */
  private lastLarge: Record<'bot' | 'user', number> = { bot: 0, user: 0 };
  /** Debounce index dispatches the same way. */
  private lastIndex = 0;
  /** Warn once per instance, not on every upload, so the logs stay useful. */
  private warnedNoToken = false;

  private get apiBase(): string {
    return (
      process.env.API_PUBLIC_URL ||
      process.env.NEXT_PUBLIC_API_URL ||
      'https://syncourse-api-wqif.onrender.com'
    ).replace(/\/$/, '');
  }

  private get scanSecret(): string {
    return (process.env.TELEGRAM_SCAN_SECRET ?? '').trim();
  }

  /**
   * Vault + scan the next small batch. Safe to call from any request: it is
   * fire-and-forget and throttled to one call per 30 seconds per instance.
   */
  kick(reason = 'ingest'): void {
    const now = Date.now();
    if (now - this.lastKick < 30_000) return;
    const secret = this.scanSecret;
    if (!secret) {
      this.logger.warn(`pipeline kick (${reason}) skipped: TELEGRAM_SCAN_SECRET is not set`);
      return;
    }
    this.lastKick = now;
    void fetch(`${this.apiBase}/api/telegram/guard/scan/cron`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-scan-secret': secret },
      body: JSON.stringify({ limit: 2, clean: true }),
    })
      .then((res) => {
        if (!res.ok) {
          this.logger.warn(`pipeline kick (${reason}) returned ${res.status}`);
        }
      })
      .catch((err) => this.logger.warn(`pipeline kick (${reason}) failed: ${(err as Error).message}`));

    // The large worker lives on GitHub Actions because it needs MTProto and a
    // six-hour wall clock. Without a dispatch token the scheduled fallback
    // still runs, just less promptly.
    this.dispatchLargeGuard(reason);
  }

  /**
   * Ask GitHub Actions to run `content-guard-large` now.
   *
   * Requires `GITHUB_DISPATCH_TOKEN` (a fine-grained PAT with Actions: write on
   * this repository) and optionally `GITHUB_REPO`. Returns false when the token
   * is absent so callers can fall back to the schedule without logging an error
   * on every upload.
   */
  dispatchLargeGuard(reason = 'ingest', shard: 'bot' | 'user' = 'bot'): boolean {
    const token = (process.env.GITHUB_DISPATCH_TOKEN ?? '').trim();
    if (!token) {
      if (!this.warnedNoToken) {
        this.warnedNoToken = true;
        this.logger.warn(
          `large-guard dispatch (${reason}) skipped: GITHUB_DISPATCH_TOKEN is not set; ` +
            'the content-guard workflow will dispatch the worker as a fallback',
        );
      }
      return false;
    }
    const now = Date.now();
    if (now - this.lastLarge[shard] < 5 * 60_000) return true;
    this.lastLarge[shard] = now;
    const repo = (process.env.GITHUB_REPO ?? 'Hayredin950/syncourse').trim();
    // A run already holds (or is waiting for) the single MTProto slot. Queueing
    // another one would only pin a session and delay the one that is working.
    void this.hasActiveRun(token, repo, 'content-guard-large.yml')
      .then((active) => {
        if (active) {
          this.logger.log(`large-guard dispatch (${reason}) skipped: a run is already active`);
          return undefined;
        }
        return fetch(
          `https://api.github.com/repos/${repo}/actions/workflows/content-guard-large.yml/dispatches`,
          {
            method: 'POST',
            headers: {
              authorization: `Bearer ${token}`,
              accept: 'application/vnd.github+json',
              'content-type': 'application/json',
              'user-agent': 'syncourse-api',
            },
            body: JSON.stringify({
              ref: process.env.GITHUB_DISPATCH_REF ?? 'main',
              // `limit` is declared required. Send the full batch explicitly so
              // the dispatch is accepted even if GitHub does not fill defaults.
              // Above the bot's ~1900 MB ceiling only the dedicated account can
              // download, so the shard choice decides which files are reachable.
              inputs: {
                limit: '24',
                min_mb: '19',
                max_mb: shard === 'user' ? '3900' : '1900',
                clean: 'true',
                shard,
                ...(shard === 'user' ? { user_session: 'true' } : {}),
              },
            }),
          },
        )
          .then((res) => {
            if (res.ok || res.status === 204) {
              this.logger.log(`large-guard dispatch (${reason}, ${shard}) accepted`);
            } else {
              this.logger.warn(`large-guard dispatch (${reason}, ${shard}) returned ${res.status}`);
            }
          })
          .catch((err) =>
            this.logger.warn(
              `large-guard dispatch (${reason}, ${shard}) failed: ${(err as Error).message}`,
            ),
          );
      })
      .catch((err) =>
        this.logger.warn(`large-guard dispatch (${reason}) failed: ${(err as Error).message}`),
      );
    return true;
  }

  /**
   * Ask GitHub Actions to run `index-large`, which extracts the searchable text
   * from archives the Bot API cannot download.
   *
   * The guard builds the user-facing "What's inside" manifest while it has the
   * ZIP open; this worker fills `ContentChunk` for search. It is dispatched
   * only after the guard marks a file clean, so it never indexes an archive
   * that is about to be replaced.
   */
  dispatchIndexLarge(reason = 'watchdog'): boolean {
    const token = (process.env.GITHUB_DISPATCH_TOKEN ?? '').trim();
    if (!token) return false;
    const now = Date.now();
    if (now - this.lastIndex < 5 * 60_000) return true;
    this.lastIndex = now;
    const repo = (process.env.GITHUB_REPO ?? 'Hayredin950/syncourse').trim();
    void this.hasActiveRun(token, repo, 'index-large.yml')
      .then((active) => {
        if (active) {
          this.logger.log(`index dispatch (${reason}) skipped: a run is already active`);
          return undefined;
        }
        return fetch(
          `https://api.github.com/repos/${repo}/actions/workflows/index-large.yml/dispatches`,
          {
            method: 'POST',
            headers: {
              authorization: `Bearer ${token}`,
              accept: 'application/vnd.github+json',
              'content-type': 'application/json',
              'user-agent': 'syncourse-api',
            },
            body: JSON.stringify({
              ref: process.env.GITHUB_DISPATCH_REF ?? 'main',
              inputs: { limit: '20' },
            }),
          },
        )
          .then((res) => {
            if (res.ok || res.status === 204) {
              this.logger.log(`index dispatch (${reason}) accepted`);
            } else {
              this.logger.warn(`index dispatch (${reason}) returned ${res.status}`);
            }
          })
          .catch((err) =>
            this.logger.warn(`index dispatch (${reason}) failed: ${(err as Error).message}`),
          );
      })
      .catch((err) =>
        this.logger.warn(`index dispatch (${reason}) failed: ${(err as Error).message}`),
      );
    return true;
  }

  /** True when a run of `workflow` is queued or running. */
  private async hasActiveRun(token: string, repo: string, workflow: string): Promise<boolean> {
    const res = await fetch(
      `https://api.github.com/repos/${repo}/actions/workflows/${workflow}/runs?per_page=10`,
      {
        headers: {
          authorization: `Bearer ${token}`,
          accept: 'application/vnd.github+json',
          'user-agent': 'syncourse-api',
        },
        signal: AbortSignal.timeout(5_000),
      },
    );
    if (!res.ok) return false;
    const data = (await res.json()) as { workflow_runs?: Array<{ status?: string }> };
    return (data.workflow_runs ?? []).some((run) =>
      ['queued', 'in_progress', 'waiting', 'requested', 'pending'].includes(run.status ?? ''),
    );
  }
}

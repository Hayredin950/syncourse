/**
 * Shared sender for the vault migration scripts.
 *
 * Telegram allows a bot roughly twenty messages a minute to one group. A tight
 * loop burns through a burst and then every later call comes back
 * `429 Too Many Requests: retry after 40`, which is slower than pacing from the
 * start. This helper does two things:
 *
 *  - a sliding-window limiter, so the group never sees more than N sends a
 *    minute (configurable, default 20);
 *  - a small worker pool, so up to `concurrency` requests are in flight and the
 *    network round-trip is hidden instead of adding to the wait.
 *
 * The rate is still the ceiling; parallelism only removes dead time. A 429 is
 * honoured with the server's `retry_after` and the send is retried, so one
 * penalty does not fail a whole batch.
 *
 * Env: `VAULT_SEND_PER_MINUTE` (default 20), `VAULT_SEND_CONCURRENCY` (default 4).
 */

export interface BotReply<T> {
  ok: boolean;
  result?: T;
  description?: string;
  parameters?: { retry_after?: number };
}

export interface SendDocumentResult {
  messageId: number;
  fileId: string;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Sliding-window limiter shared by every worker in one process. */
class RateWindow {
  private stamps: number[] = [];
  private lastGrant = 0;
  private chain: Promise<void> = Promise.resolve();

  constructor(
    private readonly perMinute: number,
    private readonly windowMs = 60_000,
  ) {}

  acquire(): Promise<void> {
    // Serialise the check so two workers cannot both see a free slot.
    const next = this.chain.then(async () => {
      for (;;) {
        const now = Date.now();
        this.stamps = this.stamps.filter((at) => now - at < this.windowMs);
        // Spread the quota evenly instead of firing twenty in one second:
        // Telegram tolerates the burst less well than a steady trickle.
        const gap = this.windowMs / this.perMinute;
        const waitForGap = this.lastGrant + gap - now;
        if (this.stamps.length < this.perMinute && waitForGap <= 0) {
          this.stamps.push(now);
          this.lastGrant = now;
          return;
        }
        const waitForWindow =
          this.stamps.length >= this.perMinute
            ? this.windowMs - (now - this.stamps[0]) + 20
            : 0;
        await sleep(Math.max(50, waitForWindow, waitForGap));
      }
    });
    this.chain = next.catch(() => undefined);
    return next;
  }

  /** A 429 means the server wants a longer pause; hold every worker. */
  async pause(ms: number): Promise<void> {
    const next = this.chain.then(async () => {
      await sleep(ms);
    });
    this.chain = next.catch(() => undefined);
    await next;
  }
}

function envInt(name: string, fallback: number, min: number, max: number): number {
  const raw = Number(process.env[name]);
  if (!Number.isFinite(raw)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(raw)));
}

export class VaultSender {
  private readonly limiter: RateWindow;
  private readonly concurrency: number;

  constructor(
    private readonly token: string,
    private readonly label = 'vault',
  ) {
    this.limiter = new RateWindow(envInt('VAULT_SEND_PER_MINUTE', 20, 1, 60));
    this.concurrency = envInt('VAULT_SEND_CONCURRENCY', 4, 1, 16);
  }

  private async call<T>(method: string, body: unknown): Promise<BotReply<T>> {
    for (let attempt = 0; attempt < 6; attempt++) {
      let res: Response;
      try {
        res = await fetch(`https://api.telegram.org/bot${this.token}/${method}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(90_000),
        });
      } catch (err) {
        if (attempt === 5) {
          return { ok: false, description: (err as Error).message };
        }
        await sleep(2_000 * (attempt + 1));
        continue;
      }
      const json = (await res.json()) as BotReply<T>;
      if (json.ok) return json;
      if (res.status !== 429 && !/too many requests/i.test(json.description ?? '')) {
        return json;
      }
      const wait = Math.min(
        120,
        Math.max(1, Number(json.parameters?.retry_after) || 10),
      );
      console.log(`  ${method}: rate limited, pausing ${wait}s`);
      await this.limiter.pause(wait * 1_000);
    }
    return { ok: false, description: 'rate limited' };
  }

  /**
   * Send one protected copy to a shelf. Returns `null` when Telegram refuses
   * the file, so a caller can count a failure and keep going.
   */
  async sendDocument(
    chatId: number,
    fileId: string,
    threadId?: number,
    caption = 'Syncourse vault copy',
  ): Promise<SendDocumentResult | null> {
    await this.limiter.acquire();
    const reply = await this.call<{
      message_id?: number;
      document?: { file_id?: string };
    }>('sendDocument', {
      chat_id: chatId,
      document: fileId,
      disable_notification: true,
      caption,
      protect_content: true,
      ...(threadId ? { message_thread_id: threadId } : {}),
    });
    if (!reply.ok || !reply.result?.document?.file_id) {
      return null;
    }
    return {
      messageId: reply.result.message_id ?? 0,
      fileId: reply.result.document.file_id,
    };
  }

  /** Deletions are cheap and not subject to the message quota. */
  async deleteMessage(chatId: number, messageId: number): Promise<void> {
    await this.call('deleteMessage', { chat_id: chatId, message_id: messageId });
  }

  /** Run `task` over `items` with the configured number of workers. */
  async map<T, R>(
    items: T[],
    task: (item: T, index: number) => Promise<R>,
  ): Promise<R[]> {
    const results = new Array<R>(items.length);
    let next = 0;
    const worker = async () => {
      for (;;) {
        const index = next++;
        if (index >= items.length) return;
        results[index] = await task(items[index], index);
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(this.concurrency, items.length) }, worker),
    );
    return results;
  }
}

export function vaultSender(token: string): VaultSender {
  return new VaultSender(token);
}

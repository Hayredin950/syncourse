/**
 * large-guard-worker.ts
 *
 * The content guard's second half: archives the free Bot API refuses to serve
 * (everything above 20 MB). 1,146 of the attached ZIPs are in that band, and
 * the API can only mark them `too-large`.
 *
 * This job logs into MTProto **as the same bot**, downloads one file at a time,
 * runs the same rules as `src/telegram/content-guard.ts`, and — when asked —
 * removes only the packager's ad entries (`.url` shortcuts and promo readmes)
 * before re-uploading the cleaned ZIP to the vault. Course material is never
 * touched. Media files (video, audio, images) pass as `clean` without a
 * download, because they have no text page to carry an ad.
 *
 * It is built for GitHub Actions (free minutes on a public repo, ~14 GB of
 * scratch disk) and is resumable: each finished file is marked in the database,
 * so the next run continues where this one stopped.
 *
 * Requires (Actions secrets, never Vercel):
 *   DATABASE_URL, TELEGRAM_BOT_TOKEN, TELEGRAM_API_ID, TELEGRAM_API_HASH
 * Optional:
 *   TELEGRAM_VAULT_CHAT_ID   numeric private channel id (preferred)
 *   TELEGRAM_ADMIN_IDS       comma-separated operator ids (fallback vault)
 *   TELEGRAM_GUARD_ALLOWED   extra usernames that count as ours
 *
 * Usage (from the repo root):
 *   npx tsx --env-file=apps/api/.env apps/api/prisma/large-guard-worker.ts --dry-run
 *   npx tsx --env-file=apps/api/.env apps/api/prisma/large-guard-worker.ts --limit 2 --clean
 *
 * Flags:
 *   --dry-run        list what would be processed; no network, no writes
 *   --stats          print the scan queue and exit
 *   --probe          log in and print the bot identity; proves the two keys
 *   --limit <n>      files this run (default 3; keep the job under 6 h)
 *   --course <slug>  restrict to one course
 *   --min-mb <n>     lower size bound (default 19 — the Bot API ceiling)
 *   --max-mb <n>     upper size bound (default 1900; MTProto caps bots near 2 GB)
 *   --in-memory-mb   ZIPs up to this size are opened with AdmZip (default 512)
 *   --clean          remove flagged ad entries and re-upload the cleaned ZIP
 *   --force          re-process files already scanned
 *   --reclean        re-open packs already marked clean/cleaned with current rules
 *   --review-needed  re-open only the packs in the "needs review" queue
 */
import { Prisma, PrismaClient } from '@prisma/client';
import { TelegramClient } from 'telegram';
import { StringSession } from 'telegram/sessions';
import { Api } from 'telegram';
import bigInt from 'big-integer';
import {
  mkdir,
  open,
  readFile,
  readdir,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ArchiveManifest,
  GuardFinding,
  GuardReport,
  InspectKind,
  analyzeContent,
  classifyUninspectable,
  extOf,
  inspectKind,
  stripContent,
} from '../src/telegram/content-guard';
import { scanZipPath, stripZipPath } from './lib/zip-guard';
import { assertAutomationAccount } from './lib/automation-account';
import { classifyObvious } from '../src/telegram/content-guard-bulk';

const prisma = new PrismaClient();
const execFileAsync = promisify(execFile);

const DEFAULT_LIMIT = 3;
const DEFAULT_MIN_MB = 19;
/** MTProto lets bots download up to 2 GB; 1900 MB leaves room for the header. */
const HARD_MAX_MB = 1900;
/**
 * A user account can fetch a single file up to 4 GB. Only the dedicated
 * automation session may use this ceiling, and only when `--user-session` is
 * passed, so the bot stays the default for everything else.
 */
const USER_MAX_MB = 3900;
const DEFAULT_IN_MEMORY_MB = 512;
/** Bot API `sendDocument` accepts 50 MB; leave a little headroom. */
const BOT_UPLOAD_MAX = 49 * 1024 * 1024;
/** New uploads jump the backlog for this long, so fresh content is checked first. */
const FRESH_MS = 24 * 60 * 60 * 1000;
/** A single file that hangs is abandoned so the runner can move on. */
const FILE_BUDGET_MS = 45 * 60 * 1000;
/**
 * The download half gets a shorter budget than the whole file. An abandoned
 * `withTimeout` race does not stop the promise it wraps: without a deadline
 * the chunk workers kept downloading after the file was marked failed, so each
 * wave added more stalled streams and split the available bandwidth. Checking
 * this inside the loop makes a timed-out download actually stop.
 */
const DOWNLOAD_BUDGET_MS = 30 * 60 * 1000;
/**
 * Telegram keeps a document filename exactly as sent up to this many
 * characters. Beyond it, both the Bot API and MTProto rewrite the name
 * (spaces and parentheses become underscores, `&` is dropped or spaced), so
 * the two volumes of a split archive can end up with different bases and
 * nothing reassembles. Split names are fitted to this limit.
 */
const TELEGRAM_NAME_MAX = 64;

type GuardStatus =
  | 'clean'
  | 'flagged'
  | 'cleaned'
  | 'kept'
  | 'too-large'
  | 'media-only'
  | 'unsupported'
  | 'failed';

interface Args {
  dryRun: boolean;
  stats: boolean;
  probe: boolean;
  clean: boolean;
  force: boolean;
  /** Re-open packs already called clean/cleaned with the current ad rules. */
  reclean: boolean;
  /** Re-open only the packs sitting in the "needs review" queue. */
  reviewNeeded: boolean;
  /** Print how many eligible files are still queued, then exit. */
  remaining: boolean;
  limit: number;
  minMb: number;
  maxMb: number;
  inMemoryMb: number;
  /** Files processed at the same time inside one run. */
  concurrency: number;
  course?: string;
  /** One-off: join a `.001`/`.002` split ZIP, clean it, and re-split it. */
  joinSplit: boolean;
  /** One-off: re-upload old split archives under a shared, reassemblable base. */
  renameSplit: boolean;
  splitFirst: string;
  splitSecond: string;
  partMb: number;
  /** Opt in to the dedicated user session for files above the bot ceiling. */
  userSession: boolean;
}

/** Whether a dedicated account session is configured for this run. */
function hasUserSession(): boolean {
  return (process.env.TELEGRAM_USER_SESSION ?? '').trim().length > 0;
}

/** Highest file size this run may download, given the chosen login. */
function downloadLimitMb(args: Args): number {
  return args.userSession && hasUserSession() ? USER_MAX_MB : HARD_MAX_MB;
}

function parseArgs(argv: string[]): Args {
  const args: Args = {
    dryRun: false,
    stats: false,
    probe: false,
    clean: false,
    force: false,
    reclean: false,
    reviewNeeded: false,
    remaining: false,
    limit: DEFAULT_LIMIT,
    minMb: DEFAULT_MIN_MB,
    maxMb: HARD_MAX_MB,
    inMemoryMb: DEFAULT_IN_MEMORY_MB,
    concurrency: 3,
    joinSplit: false,
    renameSplit: false,
    splitFirst: '13. Designing Databases.zip.001',
    splitSecond: '13. Designing Databases.zip.002',
    partMb: 1900,
    userSession: false,
  };
  let maxSet = false;
  for (let i = 0; i < argv.length; i++) {
    switch (argv[i]) {
      case '--dry-run': args.dryRun = true; break;
      case '--stats': args.stats = true; break;
      case '--probe': args.probe = true; break;
      case '--clean': args.clean = true; break;
      case '--force': args.force = true; break;
      case '--reclean': args.reclean = true; break;
      case '--review-needed': args.reviewNeeded = true; break;
      case '--remaining': args.remaining = true; break;
      case '--join-split': args.joinSplit = true; break;
      case '--rename-split': args.renameSplit = true; break;
      case '--user-session': args.userSession = true; break;
      case '--split-first': args.splitFirst = argv[++i]; break;
      case '--split-second': args.splitSecond = argv[++i]; break;
      case '--part-mb': args.partMb = Number(argv[++i]); break;
      case '--limit': args.limit = Number(argv[++i]); break;
      case '--course': args.course = argv[++i]; break;
      case '--min-mb': args.minMb = Number(argv[++i]); break;
      case '--max-mb': args.maxMb = Number(argv[++i]); maxSet = true; break;
      case '--in-memory-mb': args.inMemoryMb = Number(argv[++i]); break;
      case '--concurrency': args.concurrency = Number(argv[++i]); break;
      default:
        if (argv[i].startsWith('--')) throw new Error(`Unknown flag: ${argv[i]}`);
    }
  }
  if (!Number.isFinite(args.limit) || args.limit < 1) args.limit = DEFAULT_LIMIT;
  // The wider ceiling is only reachable when the caller explicitly opts into
  // the user session; otherwise a mistyped --max-mb silently becomes a
  // download the bot cannot complete.
  const ceiling = args.userSession && hasUserSession() ? USER_MAX_MB : HARD_MAX_MB;
  if (!maxSet && args.userSession && hasUserSession()) args.maxMb = USER_MAX_MB;
  if (!Number.isFinite(args.maxMb) || args.maxMb > ceiling) args.maxMb = ceiling;
  if (!Number.isFinite(args.inMemoryMb) || args.inMemoryMb < 1) {
    args.inMemoryMb = DEFAULT_IN_MEMORY_MB;
  }
  if (!Number.isFinite(args.concurrency) || args.concurrency < 1) {
    args.concurrency = 3;
  }
  args.concurrency = Math.min(8, Math.floor(args.concurrency));
  if (!Number.isFinite(args.partMb) || args.partMb < 100 || args.partMb > 1900) {
    args.partMb = 1900;
  }
  return args;
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * A dropped MTProto response never rejects on its own, so every network call
 * gets a deadline. Without this a single lost chunk hangs a runner until the
 * six-hour job timeout and its files stay claimed.
 */
function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`${label} timed out after ${Math.round(ms / 1000)}s`)),
      ms,
    );
  });
  return Promise.race([
    promise.finally(() => clearTimeout(timer)),
    deadline,
  ]);
}

/** Telegram's own retry hint, when the error carries one. */
function retryDelayMs(err: unknown, attempt: number): number {
  const seconds = (err as { seconds?: number })?.seconds;
  const hinted = Number.isFinite(seconds) && seconds && seconds > 0 ? seconds * 1000 : 0;
  return Math.min(120_000, Math.max(3_000 * attempt, hinted));
}

// ---------------------------------------------------------------
// Selection
// ---------------------------------------------------------------

function whereFor(args: Args, take: number, freshOnly = false) {
  const freshSince = new Date(Date.now() - FRESH_MS);
  return {
    where: {
      ...(args.course ? { course: { slug: args.course } } : {}),
      fileSizeMb: { gte: args.minMb, lte: args.maxMb },
      ...(args.reviewNeeded
        ? // The operator asked us to clear the "needs review" queue: take the
          // rows the scanner could not settle itself, whatever their status.
          { reviewNeeded: true }
        : args.reclean
          ? // Re-open packs already declared settled. The rules got stricter
            // (shortcuts to any website, not just t.me), so a `clean` row can
            // still carry an ad sheet that the old scan ignored.
            { scanStatus: { in: ['clean', 'cleaned'] } }
          : freshOnly
            ? { createdAt: { gte: freshSince } }
            : { createdAt: { lt: freshSince } }),
      ...(args.reclean || args.force || args.reviewNeeded
        ? {}
        : { scanStatus: { in: ['pending', 'too-large', 'failed'] } }),
    },
    // Smallest first: more files finished per run, and a failure early costs
    // less bandwidth. The giant 2 GB archives are handled last on purpose.
    orderBy: freshOnly
      ? [{ createdAt: 'desc' as const }]
      : [{ fileSizeMb: 'asc' as const }, { createdAt: 'asc' as const }],
    include: { course: { select: { id: true, slug: true } } },
    take,
  };
}

/** The `--dry-run`/`--force` mirror of `claimMediaBatch`, kept separate because
 * resource media has no `createdAt` and therefore no fresh/backlog split. */
function mediaWhereFor(args: Args, take: number) {
  return {
    where: {
      ...(args.course ? { resource: { slug: args.course } } : {}),
      fileSizeMb: { gte: args.minMb, lte: args.maxMb },
      ...(args.force
        ? {}
        : args.reviewNeeded
          ? { reviewNeeded: true }
          : args.reclean
            ? { scanStatus: { in: ['clean', 'cleaned'] } }
            : { scanStatus: { in: ['pending', 'too-large', 'failed'] } }),
    },
    orderBy: [
      { fileSizeMb: 'asc' as const },
      { scannedAt: 'asc' as const },
    ],
    include: { resource: { select: { id: true, slug: true } } },
    take,
  };
}

async function printStats() {
  const [course, media, bands] = await Promise.all([
    prisma.telegramCourseLink.groupBy({ by: ['scanStatus'], _count: { _all: true } }),
    prisma.resourceMedia.groupBy({ by: ['scanStatus'], _count: { _all: true } }),
    prisma.$queryRaw<Array<{ band: string; n: bigint; mb: number | null }>>`
      SELECT CASE
               WHEN coalesce("fileSizeMb", 0) < 19 THEN '0-19'
               WHEN coalesce("fileSizeMb", 0) <= 25 THEN '19-25'
               WHEN coalesce("fileSizeMb", 0) <= 100 THEN '25-100'
               WHEN coalesce("fileSizeMb", 0) <= 500 THEN '100-500'
               WHEN coalesce("fileSizeMb", 0) <= 1900 THEN '500-1900'
               ELSE '>1900'
             END AS band,
             count(*) AS n,
             round(sum(coalesce("fileSizeMb", 0))::numeric, 0)::float8 AS mb
      FROM "TelegramCourseLink"
      WHERE "scanStatus" IN ('pending', 'too-large', 'failed')
        AND lower(coalesce("fileName", '')) LIKE '%.zip'
      GROUP BY 1
      ORDER BY 1
    `,
  ]);

  console.log('courses:');
  for (const row of course) console.log(`  ${row.scanStatus.padEnd(12)} ${Number(row._count._all)}`);
  console.log('resources:');
  for (const row of media) console.log(`  ${row.scanStatus.padEnd(12)} ${Number(row._count._all)}`);
  console.log('pending ZIPs by size:');
  for (const row of bands) {
    console.log(`  ${row.band.padEnd(10)} ${Number(row.n).toString().padStart(5)}  ${Math.round(row.mb ?? 0)} MB`);
  }
}

// ---------------------------------------------------------------
// Telegram (MTProto)
// ---------------------------------------------------------------

/**
 * A dead connection to a DC can leave `connect()` pending forever: GramJS's
 * auto-reconnect keeps retrying but never rejects. Both the socket open and the
 * bot authorization therefore get a deadline, so one bad attempt costs a minute
 * instead of the whole six-hour job.
 */
const CONNECT_ATTEMPT_MS = 60_000;
const LOGIN_ATTEMPT_MS = 150_000;

/** Close a half-open client so its socket and server-side slot are released. */
async function dropClient(client: TelegramClient): Promise<void> {
  await withTimeout(client.destroy(), 10_000, 'disconnect').catch(() => undefined);
}

async function connectBot(): Promise<TelegramClient> {
  const apiId = Number(process.env.TELEGRAM_API_ID);
  const apiHash = process.env.TELEGRAM_API_HASH;
  const botToken = process.env.TELEGRAM_BOT_TOKEN;

  if (!Number.isFinite(apiId) || apiId <= 0) {
    throw new Error('TELEGRAM_API_ID is missing — add it to apps/api/.env and the Actions secrets');
  }
  if (!apiHash) throw new Error('TELEGRAM_API_HASH is missing');
  if (!botToken) throw new Error('TELEGRAM_BOT_TOKEN is missing');

  // A saved session skips `auth.ImportBotAuthorization`. Telegram rate-limits
  // that call hard (FloodWait of ~40 min), so a worker that re-authorizes on
  // every run fails whenever two runs are close together. Once a session is
  // stored, the bot connects straight away.
  const saved = (process.env.TELEGRAM_BOT_SESSION ?? '').trim();
  const client = new TelegramClient(new StringSession(saved), apiId, apiHash, {
    connectionRetries: 5,
    // Plain TCP measured ~2x faster than WSS on GitHub runners, and parallel
    // chunk reads gain another ~2.5x on top of that. Set TELEGRAM_USE_WSS=true
    // to fall back if a network path blocks TCP.
    useWSS: process.env.TELEGRAM_USE_WSS === 'true',
    autoReconnect: true,
    requestRetries: 5,
    floodSleepThreshold: 120,
  });

  if (saved) {
    try {
      await withTimeout(client.connect(), CONNECT_ATTEMPT_MS, 'connect');
      if (await client.isUserAuthorized()) return client;
    } catch (err) {
      await dropClient(client);
      throw err;
    }
    console.warn(
      'TELEGRAM_BOT_SESSION is no longer valid; falling back to a fresh bot login',
    );
  }

  try {
    await withTimeout(
      client.start({
        botAuthToken: botToken,
        onError: (err) => {
          throw err;
        },
      }),
      LOGIN_ATTEMPT_MS,
      'bot login',
    );
  } catch (err) {
    await dropClient(client);
    throw err;
  }
  return client;
}

async function connect(preferUserSession = false): Promise<TelegramClient> {
  const apiId = Number(process.env.TELEGRAM_API_ID);
  const apiHash = process.env.TELEGRAM_API_HASH;
  const userSession = (process.env.TELEGRAM_USER_SESSION ?? '').trim();

  if (!Number.isFinite(apiId) || apiId <= 0) {
    throw new Error('TELEGRAM_API_ID is missing — add it to apps/api/.env and the Actions secrets');
  }
  if (!apiHash) throw new Error('TELEGRAM_API_HASH is missing');

  // The saved session is opt-in and reserved for files the bot cannot fetch.
  // Without `--user-session` the bot stays in charge, even when the secret is
  // present, so normal scanning never burns the dedicated account's quota.
  if (preferUserSession && !userSession) {
    console.warn(
      '--user-session was passed but TELEGRAM_USER_SESSION is not set; ' +
        'falling back to the bot, so files above the bot ceiling stay held.',
    );
  }
  // It must be the dedicated automation account; the id is checked before any
  // file is touched so the owner's main account can never be used by mistake.
  if (preferUserSession && userSession) {
    const userClient = new TelegramClient(new StringSession(userSession), apiId, apiHash, {
      connectionRetries: 5,
      useWSS: process.env.TELEGRAM_USE_WSS === 'true',
      autoReconnect: true,
      requestRetries: 5,
      floodSleepThreshold: 120,
    });
    try {
      await withTimeout(userClient.connect(), CONNECT_ATTEMPT_MS, 'connect');
      assertAutomationAccount((await userClient.getMe()) as { id?: unknown } | null);
      return userClient;
    } catch (err) {
      await dropClient(userClient);
      throw err;
    }
  }

  return connectBot();
}

/**
 * A killed runner can leave an auth key bound to a dead connection. The server
 * then answers the next login with `406: AUTH_KEY_DUPLICATED`, or (when the
 * closed socket is never acknowledged) with no answer at all until our connect
 * deadline fires. Both mean "wait for the stale connection to expire", not
 * "the session is broken", so retry them; every other error fails fast.
 */
function isStaleConnection(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return /AUTH_KEY_DUPLICATED/i.test(message) || /connect timed out/i.test(message);
}

/**
 * Telegram binds an auth key to one live connection. A runner that was killed
 * (cancelled job, evicted runner, network drop) leaves that binding on the
 * server for a few minutes, so the next login with the same saved session is
 * refused even though nothing is running here. Wait for the stale connection
 * to time out instead of failing the batch and re-claiming every file on the
 * next watchdog tick.
 */
async function connectWaitingForAuthKey(preferUserSession: boolean): Promise<TelegramClient> {
  // One quick retry covers a transient socket error. A key that is genuinely
  // held by a dead runner needs the old connection to expire, which can take
  // tens of minutes; retrying that inside this process risks keeping the key
  // pinned ourselves, so the workflow restarts the worker after a spaced delay
  // instead (see `retry_depth` in content-guard-large.yml).
  const waits = [0, 20_000];
  let last: unknown;
  for (let i = 0; i < waits.length; i++) {
    const wait = waits[i];
    if (wait > 0) {
      console.warn(
        `auth key is still held by a stale connection; retrying in ${wait / 1000}s` +
          ` (attempt ${i + 1}/${waits.length})`,
      );
      await sleep(wait);
    }
    try {
      return await connect(preferUserSession);
    } catch (err) {
      if (!isStaleConnection(err)) throw err;
      last = err;
      console.warn(`connect failed: ${(err as Error).message}`);
    }
  }
  throw last;
}

/** Retry only the network step: a corrupt archive should fail, not loop. */
async function withRetry<T>(label: string, fn: () => Promise<T>, attempts = 3): Promise<T> {
  let last: unknown;
  for (let i = 1; i <= attempts; i++) {
    try {
      return await fn();
    } catch (err) {
      last = err;
      if (i === attempts) break;
      const wait = retryDelayMs(err, i);
      console.warn(`${label}: attempt ${i} failed (${(err as Error).message}); retrying in ${wait / 1000}s`);
      await sleep(wait);
    }
  }
  throw last;
}

/** MTProto caps one `upload.getFile` response at 512 KB. */
const DOWNLOAD_CHUNK = 512 * 1024;
/** How many chunks to fetch at once; Telegram tolerates this well over TCP. */
const DOWNLOAD_WORKERS = Math.max(
  1,
  Math.min(16, Number(process.env.TELEGRAM_DOWNLOAD_WORKERS) || 8),
);

async function downloadToFile(
  client: TelegramClient,
  chatId: bigint,
  messageId: bigint,
  dest: string,
  tag = '',
  meta?: { mime?: string | null },
) {
  const messages = await client.getMessages(bigInt(chatId.toString()), {
    ids: [Number(messageId)],
  });
  const message = messages?.[0];
  if (!message || !message.media) {
    throw new Error('the message is gone or has no downloadable media');
  }

  const doc = message.document;
  if (meta) {
    meta.mime =
      (message.document?.mimeType ?? message.video?.mimeType ?? message.audio?.mimeType) ?? null;
  }
  const size = doc ? Number(doc.size) : 0;
  if (!doc || !Number.isFinite(size) || size <= 0) {
    // Unknown shape or size: fall back to the library's sequential download.
    await withTimeout(
      client.downloadMedia(message, { outputFile: dest }),
      20 * 60 * 1000,
      'downloadMedia',
    );
    const info = await stat(dest);
    if (info.size === 0) throw new Error('the download produced an empty file');
    return info.size;
  }

  const location = new Api.InputDocumentFileLocation({
    id: doc.id,
    accessHash: doc.accessHash,
    fileReference: doc.fileReference,
    thumbSize: '',
  });
  const total = Math.ceil(size / DOWNLOAD_CHUNK);
  let next = 0;
  let received = 0;
  let lastPct = -1;
  const deadline = Date.now() + DOWNLOAD_BUDGET_MS;
  const checkDeadline = () => {
    if (Date.now() >= deadline) {
      throw new Error(
        `download exceeded ${Math.round(DOWNLOAD_BUDGET_MS / 60_000)} min ` +
          `(${Math.round(received / 1024 / 1024)} of ${Math.round(size / 1024 / 1024)} MB)`,
      );
    }
  };

  const handle = await open(dest, 'w');
  try {
    const worker = async () => {
      for (;;) {
        const index = next++;
        if (index >= total) return;
        checkDeadline();
        const offset = index * DOWNLOAD_CHUNK;
        // `limit` must stay a multiple of 4096; the API returns a short read for
        // the final chunk, which is how we detect the end.
        const limit = DOWNLOAD_CHUNK;
        let bytes: Buffer | null = null;
        for (let attempt = 1; attempt <= 5; attempt++) {
          try {
            // Borrow the sender per request. `getSender` disconnects an
            // exported (other-DC) sender 30 s after it was last borrowed, so a
            // cached one dies mid-download on anything above ~100 MB.
            const result = await withTimeout(
              (async () => {
                const sender = await client.getSender(doc.dcId);
                return client.invokeWithSender(
                  new Api.upload.GetFile({
                    location,
                    offset: bigInt(offset),
                    limit,
                    precise: true,
                    cdnSupported: false,
                  }),
                  sender,
                );
              })(),
              90_000,
              'upload.getFile',
            );
            if (result instanceof Api.upload.FileCdnRedirect) {
              throw new Error('Telegram returned a CDN redirect');
            }
            bytes = result.bytes;
            break;
          } catch (err) {
            if (attempt === 5) throw err;
            checkDeadline();
            await sleep(retryDelayMs(err, attempt));
          }
        }
        if (!bytes?.length) throw new Error(`empty chunk at ${offset}`);
        await handle.write(bytes, 0, bytes.length, offset);
        received += bytes.length;
        const pct = Math.floor((received / size) * 100);
        if (pct >= lastPct + 10) {
          lastPct = pct;
          console.log(`${tag}    ${pct}% (${Math.round(received / 1024 / 1024)} MB)`);
        }
      }
    };
    await Promise.all(Array.from({ length: DOWNLOAD_WORKERS }, worker));
  } finally {
    await handle.close();
  }

  const info = await stat(dest);
  if (info.size !== size) {
    throw new Error(`downloaded ${info.size} of ${size} bytes`);
  }
  return info.size;
}

// ---------------------------------------------------------------
// Vault + Bot API upload
// ---------------------------------------------------------------

interface StoredRef {
  chatId: number;
  messageId: number;
  fileId: string;
}

/**
 * How a cleaned archive becomes a vault message.
 *
 * Telegram invalidates an auth key used from two connections at once
 * (`AUTH_KEY_DUPLICATED`), so a runner must never open the bot's MTProto session
 * while the bot shard is using it. The bot shard stages the upload in an
 * operator DM; the dedicated account instead stages it in its own DM with the
 * bot and lets the Bot API forward that copy into the vault. Both paths mint the
 * same protected `file_id`, but only the bot shard ever owns the bot session.
 */
interface UploadSink {
  client: TelegramClient;
  /** Unprotected chat the MTProto upload lands in (id, or a bot username). */
  staging: number | string;
  /** Chat id the Bot API reads those staged messages from. */
  forwardFrom: number;
  /** Additional chats a staged message may be forwarded into. */
  extraTargets: number[];
}

function token(): string {
  return process.env.TELEGRAM_BOT_TOKEN || '';
}

function adminIds(): number[] {
  return (process.env.TELEGRAM_ADMIN_IDS || '')
    .split(',')
    .map((value) => Number(value.trim()))
    .filter((id) => Number.isFinite(id) && id !== 0);
}

async function botChatId(raw: string): Promise<number | null> {
  if (/^-?\d+$/.test(raw)) return Number(raw);
  try {
    const res = await fetch(
      `https://api.telegram.org/bot${token()}/getChat?chat_id=${encodeURIComponent(raw)}`,
    );
    const json = (await res.json()) as { ok: boolean; result?: { id?: number } };
    return typeof json.result?.id === 'number' ? json.result.id : null;
  } catch {
    return null;
  }
}

async function reachableChat(chatId: number): Promise<boolean> {
  try {
    const res = await fetch(
      `https://api.telegram.org/bot${token()}/getChat?chat_id=${chatId}`,
    );
    const json = (await res.json()) as { ok: boolean };
    return json.ok === true;
  } catch {
    return false;
  }
}

/**
 * The private channel when one is configured, then an operator DM from the
 * environment, then the first staff account the bot can actually reach. The
 * last fallback means the worker can clean files without a dedicated channel,
 * but it validates each candidate so a stale demo account cannot swallow the
 * upload.
 */
async function resolveVault(): Promise<number | null> {
  const configured = (process.env.TELEGRAM_VAULT_CHAT_ID || '').trim();
  if (configured) {
    const id = await botChatId(configured);
    if (id != null) return id;
  }

  const admin = adminIds()[0];
  if (admin && (await reachableChat(admin))) return admin;

  const staff = await prisma.user.findMany({
    where: { isStaff: true, telegramId: { not: null } },
    orderBy: { createdAt: 'asc' },
    take: 10,
    select: { telegramId: true },
  });
  for (const row of staff) {
    const id = Number(row.telegramId);
    if (!Number.isFinite(id) || id === 0) continue;
    if (await reachableChat(id)) return id;
  }
  return null;
}

/** Stage in an operator DM the bot can read, then let the bot forward it. */
function botUploadSink(client: TelegramClient, vault: number): UploadSink {
  const staging = adminIds().find((id) => id !== vault) ?? vault;
  return { client, staging, forwardFrom: staging, extraTargets: adminIds() };
}

/**
 * Pick the upload path for this run. The vault only accepts posts from the bot,
 * so even a run that downloads with the dedicated account connects a separate
 * bot client for the upload. Workflow concurrency guarantees no other runner is
 * using that bot auth key at the same time.
 */
function uploadSinkFor(
  client: TelegramClient,
  uploadClient: TelegramClient,
  vault: number | null,
  args: Args,
): UploadSink {
  if (!(args.userSession && hasUserSession()) || vault == null) {
    return botUploadSink(client, vault ?? adminIds()[0] ?? 0);
  }
  return botUploadSink(uploadClient, vault);
}

/** GramJS needs an access hash; recent dialogs populate its entity cache. */
async function entityFor(client: TelegramClient, chatId: number | string) {
  // A username needs no dialogs: Telegram resolves it by itself. The dedicated
  // account uses this to reach the bot's DM even before the first upload.
  if (typeof chatId === 'string') return client.getInputEntity(chatId);
  try {
    await client.getDialogs({ limit: 100 });
  } catch {
    // A bot with no dialogs can still try the raw id below.
  }
  try {
    return await client.getInputEntity(bigInt(chatId));
  } catch {
    return bigInt(chatId);
  }
}

async function botUpload(chatId: number, path: string, name: string): Promise<StoredRef | null> {
  try {
    const buf = await readFile(path);
    const form = new FormData();
    form.append('chat_id', String(chatId));
    form.append('disable_notification', 'true');
    form.append('caption', `Syncourse cleaned copy · ${name}`);
    form.append('protect_content', 'true');
    form.append(
      'document',
      new Blob([new Uint8Array(buf)], { type: 'application/zip' }),
      name,
    );
    const res = await fetch(`https://api.telegram.org/bot${token()}/sendDocument`, {
      method: 'POST',
      body: form,
    });
    const json = (await res.json()) as {
      ok: boolean;
      result?: { message_id?: number; document?: { file_id?: string } };
      description?: string;
    };
    if (!json.ok || !json.result?.document?.file_id) {
      console.warn(`  bot upload failed: ${json.description ?? 'no file id'}`);
      return null;
    }
    return {
      chatId,
      messageId: json.result.message_id ?? 0,
      fileId: json.result.document.file_id,
    };
  } catch (err) {
    console.warn(`  bot upload error: ${(err as Error).message}`);
    return null;
  }
}

async function botForward(
  fromChatId: number,
  messageId: number,
  toChatId = fromChatId,
): Promise<StoredRef | null> {
  try {
    const res = await fetch(`https://api.telegram.org/bot${token()}/forwardMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: toChatId,
        from_chat_id: fromChatId,
        message_id: messageId,
        disable_notification: true,
        // The forwarded copy is the one deliveries reuse, so it must be the
        // protected one. Telegram applies the flag to the new message even when
        // the source was sent without it.
        protect_content: true,
      }),
    });
    const json = (await res.json()) as {
      ok: boolean;
      result?: { message_id?: number; document?: { file_id?: string } };
      description?: string;
    };
    if (!json.ok || !json.result?.document?.file_id) {
      console.warn(`  forward failed: ${json.description ?? 'no document'}`);
      return null;
    }
    return {
      chatId: toChatId,
      messageId: json.result.message_id ?? 0,
      fileId: json.result.document.file_id,
    };
  } catch (err) {
    console.warn(`  forward error: ${(err as Error).message}`);
    return null;
  }
}

/**
 * Upload the cleaned ZIP to the vault. Small files go through the Bot API and
 * come back with a reusable file_id immediately. Larger ones go through
 * MTProto (Bot API uploads stop at 50 MB); forwarding that message back through
 * the Bot API is what turns it into the file_id deliveries use.
 */
async function uploadCleaned(
  sink: UploadSink,
  vault: number,
  path: string,
  name: string,
): Promise<StoredRef | null> {
  const size = (await stat(path)).size;
  if (size <= BOT_UPLOAD_MAX) {
    const direct = await botUpload(vault, path, name);
    if (direct) return direct;
  }

  // The vault is a forum with "Restrict saving content" on, so a message
  // *inside* it cannot be forwarded — not even by the bot that sent it. That
  // made every cleaned archive over 49 MB fail with "message has protected
  // content and can't be forwarded". Stage the upload in an unprotected DM
  // instead, then forward that copy into the vault; the forward is what mints
  // the Bot API file_id deliveries use.
  const entity = await entityFor(sink.client, sink.staging);
  const sent = await withRetry(
    'upload',
    () =>
      withTimeout(
        sink.client.sendFile(entity, {
          file: path,
          forceDocument: true,
          caption: `Syncourse cleaned copy · ${name}`,
          attributes: [new Api.DocumentAttributeFilename({ fileName: name })],
          supportsStreaming: true,
          workers: 4,
        }),
        30 * 60 * 1000,
        'upload',
      ),
    2,
  );

  const direct = await botForward(sink.forwardFrom, sent.id, vault);
  if (direct) {
    await dropUnprotected(sink.client, entity, sent.id);
    return direct;
  }

  // Some chats refuse a forward to themselves; another operator DM is the next
  // best home. The file_id is valid from any chat, so delivery does not care.
  for (const target of sink.extraTargets) {
    if (target === vault) continue;
    const ref = await botForward(sink.forwardFrom, sent.id, target);
    if (ref) {
      await dropUnprotected(sink.client, entity, sent.id);
      return ref;
    }
  }

  // No protected copy exists, so the raw MTProto message is the only copy —
  // and it is forwardable. Delete it rather than leave a leak; the row stays
  // flagged and the next run re-downloads the source.
  await dropUnprotected(sink.client, entity, sent.id);
  return null;
}

/** Remove the unprotected MTProto upload once a protected copy exists. */
async function dropUnprotected(
  client: TelegramClient,
  entity: Awaited<ReturnType<typeof entityFor>>,
  messageId: number,
): Promise<void> {
  try {
    await client.deleteMessages(entity, [messageId], { revoke: true });
  } catch (err) {
    console.warn(`  could not delete the unprotected upload: ${(err as Error).message}`);
  }
}

// ---------------------------------------------------------------
// Scanning
// ---------------------------------------------------------------

type LinkRow = Prisma.TelegramCourseLinkGetPayload<{
  include: { course: { select: { id: true; slug: true } } };
}>;

/**
 * A resource's attached archive. Resource media carries a Bot API `file_id`
 * but no source chat/message, so a large one has no message to download from
 * until the bot re-sends the `file_id` into the vault (see `mediaVaultCopy`).
 */
type MediaRow = Prisma.ResourceMediaGetPayload<{
  include: { resource: { select: { id: true; slug: true } } };
}>;

type WorkItem =
  | { kind: 'link'; row: LinkRow }
  | { kind: 'media'; row: MediaRow };

/** A claim older than this is treated as abandoned by a crashed runner. */
const CLAIM_STALE_MS = 60 * 60 * 1000;

/**
 * Put back rows a killed runner left in `processing`. Without this, a cancelled
 * job would silently remove its files from the queue for good.
 */
async function reclaimStale(): Promise<number> {
  const cutoff = new Date(Date.now() - CLAIM_STALE_MS);
  const links = await prisma.$queryRaw<Array<{ id: string }>>`
    UPDATE "TelegramCourseLink"
    SET "scanStatus" = 'pending', "scannedAt" = NULL
    WHERE "scanStatus" = 'processing'
      AND ("scannedAt" IS NULL OR "scannedAt" < ${cutoff})
    RETURNING "id"
  `;
  const media = await prisma.$queryRaw<Array<{ id: string }>>`
    UPDATE "ResourceMedia"
    SET "scanStatus" = 'pending', "scannedAt" = NULL
    WHERE "scanStatus" = 'processing'
      AND ("scannedAt" IS NULL OR "scannedAt" < ${cutoff})
    RETURNING "id"
  `;
  return links.length + media.length;
}

/**
 * Atomically take the next `take` files. `FOR UPDATE SKIP LOCKED` lets several
 * runners work the same queue without ever downloading the same archive twice.
 */
async function claimBatch(args: Args, take: number, freshOnly: boolean): Promise<LinkRow[]> {
  if (take <= 0) return [];
  const freshSince = new Date(Date.now() - FRESH_MS);
  // `--reclean` and `--review-needed` re-open rows the normal queue no longer
  // selects. The dry-run query already knew this; the claim must use the same
  // predicate or a real run quietly scans the pending backlog instead.
  const selective = args.reclean || args.reviewNeeded;
  const statusFilter = args.reviewNeeded
    ? Prisma.sql`c."reviewNeeded" = true`
    : args.reclean
      ? Prisma.sql`c."scanStatus" IN ('clean', 'cleaned')`
      : Prisma.sql`c."scanStatus" IN ('pending', 'too-large', 'failed')`;
  const rows = await prisma.$queryRaw<Array<{ id: string }>>`
    UPDATE "TelegramCourseLink" AS l
    SET "scanStatus" = 'processing', "scannedAt" = now()
    WHERE l."id" IN (
      SELECT c."id"
      FROM "TelegramCourseLink" c
      ${args.course ? Prisma.sql`JOIN "Course" co ON co."id" = c."courseId"` : Prisma.empty}
      WHERE ${statusFilter}
        AND c."fileSizeMb" >= ${args.minMb}
        AND c."fileSizeMb" <= ${args.maxMb}
        ${args.course ? Prisma.sql`AND co."slug" = ${args.course}` : Prisma.empty}
        ${
          selective
            ? Prisma.empty
            : freshOnly
              ? Prisma.sql`AND c."createdAt" >= ${freshSince}`
              : Prisma.sql`AND c."createdAt" < ${freshSince}`
        }
      ORDER BY ${
        selective || !freshOnly
          ? Prisma.sql`c."scanPriorityAt" DESC NULLS LAST, c."fileSizeMb" ASC, c."createdAt" ASC`
          : Prisma.sql`c."createdAt" DESC`
      }
      LIMIT ${take}
      FOR UPDATE SKIP LOCKED
    )
    RETURNING l."id"
  `;
  if (!rows.length) return [];
  const ids = rows.map((row) => row.id);
  const links = await prisma.telegramCourseLink.findMany({
    where: { id: { in: ids } },
    include: { course: { select: { id: true, slug: true } } },
  });
  const position = new Map(ids.map((id, index) => [id, index]));
  return links.sort((a, b) => (position.get(a.id) ?? 0) - (position.get(b.id) ?? 0));
}

/** The media half of the queue. Resource media has no `createdAt`, so there is
 * no fresh/backlog split: the smallest archives go first, then the rest. */
async function claimMediaBatch(args: Args, take: number): Promise<MediaRow[]> {
  if (take <= 0) return [];
  const selective = args.reclean || args.reviewNeeded;
  const statusFilter = args.reviewNeeded
    ? Prisma.sql`m."reviewNeeded" = true`
    : args.reclean
      ? Prisma.sql`m."scanStatus" IN ('clean', 'cleaned')`
      : Prisma.sql`m."scanStatus" IN ('pending', 'too-large', 'failed')`;
  const rows = await prisma.$queryRaw<Array<{ id: string }>>`
    UPDATE "ResourceMedia" AS m
    SET "scanStatus" = 'processing', "scannedAt" = now()
    WHERE m."id" IN (
      SELECT c."id"
      FROM "ResourceMedia" c
      ${args.course ? Prisma.sql`JOIN "Resource" r ON r."id" = c."resourceId"` : Prisma.empty}
      WHERE ${statusFilter}
        AND c."fileSizeMb" >= ${args.minMb}
        AND c."fileSizeMb" <= ${args.maxMb}
        ${args.course ? Prisma.sql`AND r."slug" = ${args.course}` : Prisma.empty}
      ORDER BY c."fileSizeMb" ASC, c."scannedAt" ASC NULLS FIRST
      LIMIT ${take}
      FOR UPDATE SKIP LOCKED
    )
    RETURNING m."id"
  `;
  if (!rows.length) return [];
  const ids = rows.map((row) => row.id);
  const media = await prisma.resourceMedia.findMany({
    where: { id: { in: ids } },
    include: { resource: { select: { id: true, slug: true } } },
  });
  const position = new Map(ids.map((id, index) => [id, index]));
  return media.sort((a, b) => (position.get(a.id) ?? 0) - (position.get(b.id) ?? 0));
}

/** Put a claimed batch back on the queue when login fails after claiming. */
async function releaseBatch(batch: WorkItem[]): Promise<void> {
  const linkIds = batch.filter((item) => item.kind === 'link').map((item) => item.row.id);
  const mediaIds = batch.filter((item) => item.kind === 'media').map((item) => item.row.id);
  await Promise.all([
    linkIds.length
      ? prisma.telegramCourseLink.updateMany({
          where: { id: { in: linkIds }, scanStatus: 'processing' },
          data: { scanStatus: 'pending', scannedAt: null },
        })
      : Promise.resolve(),
    mediaIds.length
      ? prisma.resourceMedia.updateMany({
          where: { id: { in: mediaIds }, scanStatus: 'processing' },
          data: { scanStatus: 'pending', scannedAt: null },
        })
      : Promise.resolve(),
  ]).catch(() => undefined);
}

/**
 * Count the files this run could still claim, including fresh uploads. Used by
 * the workflow to chain another batch immediately instead of waiting for the
 * ten-minute watchdog, and to stop chaining once the queue is empty.
 */
async function remainingCount(args: Args): Promise<{ links: number; media: number }> {
  const size = { fileSizeMb: { gte: args.minMb, lte: args.maxMb } };
  const scanStatus = { in: ['pending', 'too-large', 'failed'] };
  const [links, media] = await Promise.all([
    prisma.telegramCourseLink.count({
      where: {
        scanStatus,
        ...size,
        ...(args.course ? { course: { slug: args.course } } : {}),
      },
    }),
    prisma.resourceMedia.count({
      where: {
        scanStatus,
        ...size,
        ...(args.course ? { resource: { slug: args.course } } : {}),
      },
    }),
  ]);
  return { links, media };
}

/** How much work each half of the queue has, so a deep course backlog cannot
 * starve resource archives the way it did before media was claimed. */
async function eligibleCounts(args: Args): Promise<{ links: number; media: number }> {
  const selective = args.reclean || args.reviewNeeded;
  const linkStatus = args.force
    ? {}
    : args.reviewNeeded
      ? { reviewNeeded: true }
      : args.reclean
        ? { scanStatus: { in: ['clean', 'cleaned'] } }
        : { scanStatus: { in: ['pending', 'too-large', 'failed'] } };
  const mediaStatus = linkStatus;
  const size = { fileSizeMb: { gte: args.minMb, lte: args.maxMb } };
  const [links, media] = await Promise.all([
    prisma.telegramCourseLink.count({
      where: {
        ...linkStatus,
        ...size,
        ...(args.course ? { course: { slug: args.course } } : {}),
        ...(selective ? {} : { createdAt: { lt: new Date(Date.now() - FRESH_MS) } }),
      },
    }),
    prisma.resourceMedia.count({
      where: {
        ...mediaStatus,
        ...size,
        ...(args.course ? { resource: { slug: args.course } } : {}),
      },
    }),
  ]);
  return { links, media };
}

/** Bot API `sendDocument` accepts an existing `file_id` at any size, so a large
 * resource archive can be given a message of its own before MTProto reads it. */
async function mediaVaultCopy(
  fileId: string,
  vault: number,
): Promise<StoredRef | null> {
  try {
    const res = await fetch(`https://api.telegram.org/bot${token()}/sendDocument`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: vault,
        document: fileId,
        disable_notification: true,
        caption: 'Syncourse vault copy',
        protect_content: true,
      }),
    });
    const json = (await res.json()) as {
      ok: boolean;
      result?: { message_id?: number; document?: { file_id?: string } };
      description?: string;
    };
    if (!json.ok || !json.result?.document?.file_id) {
      console.warn(`  vault copy failed: ${json.description ?? 'no file id'}`);
      return null;
    }
    return {
      chatId: vault,
      messageId: json.result.message_id ?? 0,
      fileId: json.result.document.file_id,
    };
  } catch (err) {
    console.warn(`  vault copy error: ${(err as Error).message}`);
    return null;
  }
}

function allowed(): string[] {
  const configured = (process.env.TELEGRAM_GUARD_ALLOWED || '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
  return [
    'syncourse',
    (process.env.TELEGRAM_BOT_USERNAME || 'syncourse_bot').trim(),
    ...configured,
  ];
}

function findingsJson(findings: GuardFinding[]): string | null {
  return findings.length ? JSON.stringify(findings.slice(0, 60)) : null;
}

function parseEntries(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed)
      ? parsed.filter(
          (value): value is string =>
            typeof value === 'string' && value.length > 0 && value !== '(archive)',
        )
      : [];
  } catch {
    return [];
  }
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

async function record(
  id: string,
  status: GuardStatus,
  findings: GuardFinding[],
  ref?: StoredRef | null,
  opts: { reviewNeeded?: boolean; manifest?: ArchiveManifest | null } = {},
): Promise<void> {
  const reviewNeeded = opts.reviewNeeded === true;
  await prisma.telegramCourseLink.update({
    where: { id },
    data: {
      scanStatus: status,
      scanFindings: findingsJson(findings),
      scannedAt: new Date(),
      reviewNeeded,
      ...(reviewNeeded ? {} : { reviewAlertedAt: null }),
      scanRemoveEntries: null,
      scanReviewAction: null,
      ...(opts.manifest
        ? { manifestJson: JSON.stringify(opts.manifest), manifestAt: new Date() }
        : {}),
      ...(ref
        ? {
            vaultChatId: BigInt(ref.chatId),
            vaultMessageId: BigInt(ref.messageId),
            vaultFileId: ref.fileId,
            vaultedAt: new Date(),
          }
        : {}),
    },
  });
}

async function recordMedia(
  id: string,
  status: GuardStatus,
  findings: GuardFinding[],
  ref?: StoredRef | null,
  opts: { reviewNeeded?: boolean; manifest?: ArchiveManifest | null } = {},
): Promise<void> {
  const reviewNeeded = opts.reviewNeeded === true;
  await prisma.resourceMedia.update({
    where: { id },
    data: {
      scanStatus: status,
      scanFindings: findingsJson(findings),
      scannedAt: new Date(),
      reviewNeeded,
      ...(reviewNeeded ? {} : { reviewAlertedAt: null }),
      scanRemoveEntries: null,
      scanReviewAction: null,
      ...(opts.manifest
        ? { manifestJson: JSON.stringify(opts.manifest), manifestAt: new Date() }
        : {}),
      ...(ref
        ? {
            vaultChatId: BigInt(ref.chatId),
            vaultMessageId: BigInt(ref.messageId),
            vaultFileId: ref.fileId,
            // Deliveries use this first; keep it on the cleaned copy.
            telegramFileId: ref.fileId,
            vaultedAt: new Date(),
          }
        : {}),
    },
  });
}

/**
 * One message per review row. The cleaned copy is already deliverable; this
 * only makes sure a residual ad cannot sit unnoticed in the admin list.
 */
interface ReviewSubject {
  table: 'link' | 'media';
  id: string;
  fileName: string | null;
  /** Course or resource slug, shown as the heading. */
  label: string;
  reviewAlertedAt: Date | null;
}

async function sendReviewAlert(
  subject: ReviewSubject,
  status: string,
  findings: GuardFinding[],
  vault: number | null,
): Promise<void> {
  if (!findings.length || subject.reviewAlertedAt) return;
  const chatId = vault ?? adminIds()[0];
  if (!chatId) return;
  const appUrl = (
    process.env.PUBLIC_APP_URL ||
    process.env.APP_URL ||
    'https://syncourse.pages.dev'
  ).replace(/\/$/, '');
  const lines = findings
    .slice(0, 5)
    .map((finding) => `• ${escapeHtml(finding.detail ?? finding.url ?? finding.entry)}`)
    .join('\n');
  const text =
    `⚠️ <b>Needs review</b>\n\n` +
    `<b>${escapeHtml(subject.label)}</b>\n` +
    `<code>${escapeHtml(subject.fileName ?? subject.id)}</code>\n` +
    `${escapeHtml(status)}\n` +
    `${lines}\n\n` +
    `<a href="${appUrl}/admin/telegram">Open the review list</a>`;
  try {
    const res = await fetch(
      `https://api.telegram.org/bot${token()}/sendMessage`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: chatId,
          text,
          parse_mode: 'HTML',
          disable_web_page_preview: true,
          protect_content: true,
        }),
      },
    );
    const json = (await res.json()) as { ok: boolean; description?: string };
    if (!json.ok) {
      console.warn(`  review alert failed: ${json.description ?? 'unknown error'}`);
      return;
    }
    if (subject.table === 'link') {
      await prisma.telegramCourseLink.update({
        where: { id: subject.id },
        data: { reviewAlertedAt: new Date() },
      });
    } else {
      await prisma.resourceMedia.update({
        where: { id: subject.id },
        data: { reviewAlertedAt: new Date() },
      });
    }
  } catch (err) {
    console.warn(`  review alert error: ${(err as Error).message}`);
  }
}

function notifyReview(
  link: LinkRow,
  status: string,
  findings: GuardFinding[],
  vault: number | null,
): Promise<void> {
  return sendReviewAlert(
    {
      table: 'link',
      id: link.id,
      fileName: link.fileName,
      label: link.course.slug,
      reviewAlertedAt: link.reviewAlertedAt,
    },
    status,
    findings,
    vault,
  );
}

function notifyMediaReview(
  media: MediaRow,
  status: string,
  findings: GuardFinding[],
  vault: number | null,
): Promise<void> {
  return sendReviewAlert(
    {
      table: 'media',
      id: media.id,
      fileName: media.fileName,
      label: media.resource.slug,
      reviewAlertedAt: media.reviewAlertedAt,
    },
    status,
    findings,
    vault,
  );
}

/**
 * Read the first bytes of a downloaded file when its name did not say what it
 * is. Telegram strips extensions occasionally, and a renamed pack would
 * otherwise be rejected as "unsupported" without ever being opened.
 */
async function sniffKind(path: string, name: string, mime = ''): Promise<InspectKind> {
  const declared = inspectKind(name);
  if (declared !== 'media') return declared;
  // A `.docx`/`.pptx` is a ZIP container too, but it is not a course pack the
  // guard should strip. Only a file with no usable extension is sniffed.
  if (extOf(name) !== '') return 'media';

  // Telegram keeps the uploader's MIME type even when the filename lost its
  // extension. It is a hint, not proof: the archive still has to open, and a
  // lying label just fails the scan. This is what recovered the 426 MB
  // "Migrating from AutoCAD to MicroStation" pack, which Telegram reports as
  // application/zip while the first bytes alone did not identify it.
  if (/^application\/(x-)?zip/i.test(mime)) return 'zip';

  const handle = await open(path, 'r');
  try {
    const head = Buffer.alloc(8);
    const { bytesRead } = await handle.read(head, 0, head.length, 0);
    const buf = head.subarray(0, bytesRead);
    if (
      buf.length >= 4 &&
      buf[0] === 0x50 &&
      buf[1] === 0x4b &&
      (buf[2] === 0x03 || buf[2] === 0x05 || buf[2] === 0x07)
    ) {
      return 'zip';
    }
    if (buf.subarray(0, 5).toString('latin1') === '%PDF-') return 'pdf';
    const textish =
      buf.length > 0 &&
      [...buf].every(
        (byte) => byte === 0x09 || byte === 0x0a || byte === 0x0d || (byte >= 0x20 && byte < 0x7f),
      );
    if (textish) return 'text';
    // A ZIP whose first bytes are a self-extractor stub still ends with the
    // end-of-central-directory record; scan the legal 64 KiB tail window.
    const info = await handle.stat();
    if (info.size > 22) {
      const tailLen = Math.min(65_557, info.size);
      const tail = Buffer.alloc(tailLen);
      const { bytesRead: got } = await handle.read(tail, 0, tailLen, info.size - tailLen);
      if (tail.subarray(0, got).includes(Buffer.from([0x50, 0x4b, 0x05, 0x06]))) {
        return 'zip';
      }
    }
    return 'media';
  } finally {
    await handle.close();
  }
}

async function scanDownloaded(
  path: string,
  name: string,
  sizeMb: number,
  args: Args,
  extraRemovable: string[] = [],
  kind: InspectKind = inspectKind(name),
): Promise<{
  report: GuardReport;
  cleanedPath: string | null;
  residual: GuardFinding[];
  /** Manifest of the deliverable copy (cleaned when present, else original). */
  manifest?: ArchiveManifest;
}> {
  if (kind !== 'zip') {
    if (sizeMb > args.inMemoryMb) {
      // A giant PDF would need the whole file in the heap. Report the limit
      // honestly instead of risking the runner.
      const report: GuardReport = {
        status: 'flagged',
        findings: [
          {
            kind: 'promo',
            entry: name,
            detail: `larger than the ${args.inMemoryMb} MB in-memory scan limit`,
          },
        ],
        removable: [],
        entries: 0,
      };
      return { report, cleanedPath: null, residual: report.findings };
    }
    const buf = await readFile(path);
    const report = analyzeContent(name, buf, { allowed: allowed() });
    return { report, cleanedPath: null, residual: report.findings };
  }

  const clean = args.clean || extraRemovable.length > 0;

  if (sizeMb <= args.inMemoryMb) {
    const buf = await readFile(path);
    const report = analyzeContent(name, buf, { allowed: allowed() });
    const removable = [...new Set([...report.removable, ...extraRemovable])];
    if (!clean || !removable.length) {
      return { report, cleanedPath: null, residual: report.findings };
    }

    const cleaned = stripContent(buf, removable);
    if (!cleaned) return { report, cleanedPath: null, residual: report.findings };
    const cleanedPath = `${path}.clean`;
    await writeFile(cleanedPath, cleaned);
    // Only findings that survive the strip belong in the review list.
    const cleanedReport = analyzeContent(name, cleaned, { allowed: allowed() });
    return {
      report,
      cleanedPath,
      residual: cleanedReport.findings,
      manifest: cleanedReport.manifest,
    };
  }

  const report = await scanZipPath(path, { allowed: allowed() });
  const removable = [...new Set([...report.removable, ...extraRemovable])];
  if (!clean || !removable.length) {
    return { report, cleanedPath: null, residual: report.findings };
  }
  const stripped = await stripZipPath(path, removable);
  if (!stripped) return { report, cleanedPath: null, residual: report.findings };
  const cleanedReport = await scanZipPath(path, { allowed: allowed() });
  return {
    report,
    cleanedPath: path,
    residual: cleanedReport.findings,
    manifest: cleanedReport.manifest,
  };
}

/**
 * Re-split a cleaned archive that is still above the delivery ceiling, upload
 * every part, and make the course list exactly those parts.
 *
 * A pack fetched with the dedicated user session can be up to ~4 GB, but the
 * bot can only send ~2 GB, so the cleaned copy must be split before upload.
 * The first part updates the original row; extra parts become new rows in the
 * same module. Returns the part count, or null when an upload failed.
 */
async function uploadSplitPack(
  sink: UploadSink,
  vault: number,
  cleanedPath: string,
  name: string,
  base: LinkRow,
  residual: GuardFinding[],
  partMb: number,
  manifest?: ArchiveManifest,
): Promise<number | null> {
  const work = join(tmpdir(), `syncourse-resplit-${base.id}-${Date.now()}`);
  await mkdir(work, { recursive: true });
  const outBase = join(work, 'cleaned.zip');
  try {
    await execFileAsync(
      'zip',
      ['-q', '-s', `${partMb}m`, cleanedPath, '--out', outBase],
      { maxBuffer: 8 * 1024 * 1024 },
    );
    const parts = (await readdir(work))
      .filter((part) => part.startsWith('cleaned.'))
      .sort((a, b) => splitPartOrder(a) - splitPartOrder(b));
    if (parts.length === 0) throw new Error('cleaned archive produced no split parts');
    console.log(`  re-split into ${parts.length} part(s)`);

    const baseTitle = name.replace(/\.[^.]+$/, '') || name;
    const uploaded: Array<{ name: string; sizeMb: number; ref: StoredRef }> = [];
    for (const part of parts) {
      const ext = part.split('.').pop() ?? 'zip';
      const partName = splitVolumeName(baseTitle, base.partIndex, ext);
      const path = join(work, part);
      const sizeMb = (await stat(path)).size / 1024 / 1024;
      console.log(`↑ ${partName} (${sizeMb.toFixed(0)} MB)`);
      const ref = await uploadCleaned(sink, vault, path, partName);
      if (!ref) return null;
      uploaded.push({ name: partName, sizeMb, ref });
    }

    await prisma.$transaction(async (tx) => {
      // Splitting one part turns it into several, so the parts after it in the
      // same module must move down by the number of extra parts. Renumbering
      // from 1 (as an earlier version did) collides with the module's real
      // parts and scrambles the delivery order.
      const extra = uploaded.length - 1;
      if (extra > 0) {
        await tx.telegramCourseLink.updateMany({
          where: {
            courseId: base.courseId,
            moduleOrder: base.moduleOrder,
            partIndex: { gt: base.partIndex },
          },
          data: { partIndex: { increment: extra } },
        });
      }

      for (const [index, item] of uploaded.entries()) {
        const data = {
          fileName: item.name,
          fileSizeMb: item.sizeMb,
          moduleTitle: base.moduleTitle ?? baseTitle,
          moduleOrder: base.moduleOrder,
          fileId: item.ref.fileId,
          vaultChatId: BigInt(item.ref.chatId),
          vaultMessageId: BigInt(item.ref.messageId),
          vaultFileId: item.ref.fileId,
          vaultedAt: new Date(),
          scanStatus: 'cleaned',
          scanFindings: findingsJson(residual),
          scannedAt: new Date(),
          reviewNeeded: residual.length > 0,
          reviewAlertedAt: null,
          scanRemoveEntries: null,
          scanReviewAction: null,
          ...(manifest
            ? { manifestJson: JSON.stringify(manifest), manifestAt: new Date() }
            : {}),
          // Keep the original position instead of restarting at 1.
          partIndex: base.partIndex + index,
        };
        if (index === 0) {
          await tx.telegramCourseLink.update({ where: { id: base.id }, data });
        } else {
          await tx.telegramCourseLink.create({
            data: {
              courseId: base.courseId,
              sectionId: base.sectionId,
              chatId: BigInt(item.ref.chatId),
              messageThreadId: base.messageThreadId,
              fileMessageId: BigInt(item.ref.messageId),
              createdById: base.createdById,
              ...data,
            },
          });
        }
      }
    });

    for (const item of uploaded) {
      if (residual.length) {
        await notifyReview({ ...base, fileName: item.name }, 'cleaned', residual, vault);
      }
    }
    // The original pack is now represented by its cleaned parts.
    await dropOldVaultCopy(sink.client, base);
    return uploaded.length;
  } finally {
    await rm(work, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function processLink(
  client: TelegramClient,
  sink: UploadSink,
  link: LinkRow,
  args: Args,
  vault: number | null,
): Promise<GuardStatus> {
  const name = link.fileName ?? link.id;
  const label = `${link.course.slug} · ${name} (${link.fileSizeMb?.toFixed(0) ?? '?'} MB)`;

  const quick = classifyUninspectable(name);
  if (quick?.status === 'clean') {
    await record(link.id, 'clean', []);
    console.log(`– ${label}: media, nothing to inspect`);
    return 'clean';
  }
  if (quick?.status === 'unsupported') {
    const findings: GuardFinding[] = [
      {
        kind: 'promo',
        entry: name,
        detail: quick.detail ?? 'file type the guard cannot open',
      },
    ];
    await record(link.id, 'unsupported', findings);
    console.log(`– ${label}: unsupported format`);
    return 'unsupported';
  }
  const limitMb = downloadLimitMb(args);
  if ((link.fileSizeMb ?? 0) > limitMb) {
    const findings: GuardFinding[] = [
      {
        kind: 'promo',
        entry: name,
        detail: `larger than the ${limitMb} MB MTProto limit`,
      },
    ];
    await record(link.id, 'too-large', findings);
    console.log(`– ${label}: beyond the MTProto limit`);
    return 'too-large';
  }

  // Prefer the vault copy: it outlives a deleted source post.
  const chatId = link.vaultMessageId != null && link.vaultChatId != null
    ? link.vaultChatId
    : link.chatId;
  const messageId = link.vaultMessageId != null && link.vaultChatId != null
    ? link.vaultMessageId
    : link.fileMessageId;

  const ext = name.includes('.') ? name.split('.').pop()!.slice(0, 7) : 'bin';
  const dest = join(tmpdir(), `syncourse-guard-${link.id}.${ext}`);

  try {
    console.log(`↓ ${label}`);
    const meta: { mime?: string | null } = {};
    const bytes = await withRetry('download', () =>
      downloadToFile(client, chatId, messageId, dest, `[${name.slice(0, 22)}]`, meta),
    );
    const sizeMb = bytes / 1024 / 1024;
    console.log(`  downloaded ${sizeMb.toFixed(0)} MB`);

    if (sizeMb > limitMb) {
      const findings: GuardFinding[] = [
        {
          kind: 'promo',
          entry: name,
          detail: `larger than the ${limitMb} MB MTProto limit`,
        },
      ];
      await record(link.id, 'too-large', findings);
      return 'too-large';
    }

    const extra = parseEntries(link.scanRemoveEntries);
    const kind = await sniffKind(dest, name, meta.mime ?? '');
    if (kind === 'media') {
      await record(link.id, 'unsupported', [
        { kind: 'promo', entry: name, detail: 'file type the guard cannot open' },
      ]);
      console.log(`– ${label}: unrecognised container`);
      return 'unsupported';
    }
    const { report, cleanedPath, residual, manifest } = await scanDownloaded(
      dest,
      name,
      sizeMb,
      args,
      extra,
      kind,
    );
    console.log(
      `  ${report.status}: ${report.findings.length} finding(s), ` +
        `${report.removable.length + extra.length} removable, ` +
        `${residual.length} residual`,
    );

    if (report.status === 'clean') {
      // `clean` is a verdict, not a location. A pack that is already clean can
      // still be sitting outside the vault — legacy rows, or a >49 MB cleaned
      // copy the old code had to stage in the admin DM because the protected
      // vault refuses a forwarded message. Move it into the vault now, so
      // "no findings" never means "left behind".
      const notInVault = vault != null && Number(link.vaultChatId ?? 0n) !== vault;
      if (notInVault) {
        const cleanMb = (await stat(dest)).size / 1024 / 1024;
        if (cleanMb > HARD_MAX_MB) {
          const parts = await uploadSplitPack(
            sink,
            vault,
            dest,
            name,
            link,
            report.findings,
            args.partMb,
            report.manifest,
          );
          if (parts) {
            console.log(`✓ ${label}: clean copy moved to vault as ${parts} part(s)`);
            return 'cleaned';
          }
          await record(link.id, 'failed', report.findings);
          console.warn(`  clean copy could not be uploaded; queued to retry`);
          return 'failed';
        }
        const ref = await uploadCleaned(sink, vault, dest, name);
        if (ref) {
          await record(link.id, 'clean', [], ref, { manifest: report.manifest });
          await dropOldVaultCopy(client, link);
          console.log(`✓ ${label}: clean copy moved to vault`);
          return 'clean';
        }
        await record(link.id, 'failed', report.findings);
        console.warn(`  clean copy could not be uploaded; queued to retry`);
        return 'failed';
      }
      await record(link.id, 'clean', [], undefined, { manifest: report.manifest });
      return 'clean';
    }

    if (cleanedPath && vault) {
      // The download may have used the dedicated session (up to ~4 GB), but the
      // bot can only send ~2 GB. Anything still over the delivery ceiling is
      // re-split into bot-sized parts before upload.
      const cleanedMb = (await stat(cleanedPath)).size / 1024 / 1024;
      if (cleanedMb > HARD_MAX_MB) {
        const parts = await uploadSplitPack(
          sink,
          vault,
          cleanedPath,
          name,
          link,
          residual,
          args.partMb,
          manifest,
        );
        if (parts) {
          console.log(
            `✓ ${label}: cleaned copy uploaded as ${parts} part(s)` +
              (residual.length ? ` (${residual.length} residual)` : ''),
          );
          return 'cleaned';
        }
        await record(link.id, 'failed', report.findings);
        console.warn(`  cleaned copy could not be uploaded; queued to retry`);
        return 'failed';
      }

      // Upload through the bot's API: the vault only accepts posts from it.
      // The dedicated account stages in its own DM and the bot forwards that.
      const ref = await uploadCleaned(sink, vault, cleanedPath, name);
      if (ref) {
        await record(link.id, 'cleaned', residual, ref, {
          reviewNeeded: residual.length > 0,
          manifest,
        });
        if (residual.length) await notifyReview(link, 'cleaned', residual, vault);
        // The row now points at the cleaned message; the earlier vault copy is
        // unreferenced, so drop it instead of holding the same bytes twice.
        await dropOldVaultCopy(client, link);
        console.log(
          `✓ ${label}: cleaned copy uploaded` +
            (residual.length ? ` (${residual.length} residual)` : ''),
        );
        return 'cleaned';
      }
      // The ads were removable, so this is a transient upload failure, not a
      // content decision. `failed` is retried; `flagged` would sit forever.
      await record(link.id, 'failed', report.findings);
      console.warn(`  cleaned copy could not be uploaded; queued to retry`);
      return 'failed';
    }

    await record(link.id, 'flagged', residual, undefined, {
      reviewNeeded: true,
      manifest,
    });
    await notifyReview(link, 'flagged', residual, vault);
    console.log(`! ${label}: flagged`);
    return 'flagged';
  } catch (err) {
    const message = (err as Error).message.slice(0, 400);
    const findings: GuardFinding[] = [{ kind: 'promo', entry: name, detail: message }];
    await record(link.id, 'failed', findings);
    console.error(`✗ ${label}: ${message}`);
    return 'failed';
  } finally {
    await rm(dest, { force: true }).catch(() => undefined);
    await rm(`${dest}.clean`, { force: true }).catch(() => undefined);
  }
}

async function dropOldVaultCopy(client: TelegramClient, link: LinkRow): Promise<void> {
  if (link.vaultChatId == null || link.vaultMessageId == null) return;
  // Never delete the source post: vault fields normally point at a bot-owned
  // copy, but a legacy row may reuse the group message.
  if (link.vaultChatId === link.chatId && link.vaultMessageId === link.fileMessageId) {
    return;
  }
  const entity = await entityFor(client, Number(link.vaultChatId));
  await client
    .deleteMessages(entity, [Number(link.vaultMessageId)], { revoke: true })
    .catch((err) =>
      console.warn(`  could not delete the old vault copy: ${(err as Error).message}`),
    );
}

/**
 * Resource media is an attached file, not a course pack: it has a Bot API
 * `file_id` but no source chat/message. When no vault copy exists yet, the bot
 * re-sends the `file_id` to the vault to create a message MTProto can read.
 * The cleaned copy replaces the row's `telegramFileId` so deliveries use it.
 */
async function processMedia(
  client: TelegramClient,
  sink: UploadSink,
  media: MediaRow,
  args: Args,
  vault: number | null,
): Promise<GuardStatus> {
  const name = media.fileName ?? media.id;
  const label = `${media.resource.slug} · ${name} (${media.fileSizeMb?.toFixed(0) ?? '?'} MB)`;

  const quick = classifyUninspectable(name);
  if (quick?.status === 'clean') {
    await recordMedia(media.id, 'clean', []);
    console.log(`– ${label}: media, nothing to inspect`);
    return 'clean';
  }
  if (quick?.status === 'unsupported') {
    await recordMedia(media.id, 'unsupported', [
      {
        kind: 'promo',
        entry: name,
        detail: quick.detail ?? 'file type the guard cannot open',
      },
    ]);
    console.log(`– ${label}: unsupported format`);
    return 'unsupported';
  }
  const limitMb = downloadLimitMb(args);
  if ((media.fileSizeMb ?? 0) > limitMb) {
    await recordMedia(media.id, 'too-large', [
      {
        kind: 'promo',
        entry: name,
        detail: `larger than the ${limitMb} MB MTProto limit`,
      },
    ]);
    console.log(`– ${label}: beyond the MTProto limit`);
    return 'too-large';
  }

  let chatId = media.vaultChatId;
  let messageId = media.vaultMessageId;
  if (chatId == null || messageId == null) {
    if (!media.telegramFileId || !vault) {
      await recordMedia(media.id, 'failed', [
        {
          kind: 'promo',
          entry: name,
          detail: 'no Telegram message to download; run with --clean so a vault copy can be made',
        },
      ]);
      console.log(`– ${label}: no downloadable copy`);
      return 'failed';
    }
    const copy = await mediaVaultCopy(media.telegramFileId, vault);
    if (!copy) {
      await recordMedia(media.id, 'failed', [
        { kind: 'promo', entry: name, detail: 'could not create a vault copy' },
      ]);
      return 'failed';
    }
    chatId = BigInt(copy.chatId);
    messageId = BigInt(copy.messageId);
    await prisma.resourceMedia.update({
      where: { id: media.id },
      data: {
        vaultChatId: BigInt(copy.chatId),
        vaultMessageId: BigInt(copy.messageId),
        vaultFileId: copy.fileId,
        vaultedAt: new Date(),
      },
    });
  }

  const ext = name.includes('.') ? name.split('.').pop()!.slice(0, 7) : 'bin';
  const dest = join(tmpdir(), `syncourse-media-guard-${media.id}.${ext}`);
  const oldVaultChat = media.vaultChatId;
  const oldVaultMessage = media.vaultMessageId;

  try {
    console.log(`↓ ${label}`);
    const bytes = await withRetry('download', () =>
      downloadToFile(client, chatId as bigint, messageId as bigint, dest, `[${name.slice(0, 22)}]`),
    );
    const sizeMb = bytes / 1024 / 1024;
    console.log(`  downloaded ${sizeMb.toFixed(0)} MB`);

    if (sizeMb > limitMb) {
      await recordMedia(media.id, 'too-large', [
        {
          kind: 'promo',
          entry: name,
          detail: `larger than the ${limitMb} MB MTProto limit`,
        },
      ]);
      return 'too-large';
    }

    const extra = parseEntries(media.scanRemoveEntries);
    const kind = await sniffKind(dest, name);
    if (kind === 'media') {
      await recordMedia(media.id, 'unsupported', [
        { kind: 'promo', entry: name, detail: 'file type the guard cannot open' },
      ]);
      console.log(`– ${label}: unrecognised container`);
      return 'unsupported';
    }
    const { report, cleanedPath, residual, manifest } = await scanDownloaded(
      dest,
      name,
      sizeMb,
      args,
      extra,
      kind,
    );
    console.log(
      `  ${report.status}: ${report.findings.length} finding(s), ` +
        `${report.removable.length + extra.length} removable, ` +
        `${residual.length} residual`,
    );

    if (report.status === 'clean') {
      await recordMedia(media.id, 'clean', [], undefined, { manifest: report.manifest });
      return 'clean';
    }

    if (cleanedPath && vault) {
      const cleanedMb = (await stat(cleanedPath)).size / 1024 / 1024;
      if (cleanedMb > HARD_MAX_MB) {
        // Splitting a resource attachment into several rows is a course-only
        // concept; the API guard already holds files this large.
        await recordMedia(media.id, 'too-large', report.findings);
        console.warn(`  cleaned copy is ${cleanedMb.toFixed(0)} MB, over the delivery ceiling`);
        return 'too-large';
      }
      const ref = await uploadCleaned(sink, vault, cleanedPath, name);
      if (ref) {
        await recordMedia(media.id, 'cleaned', residual, ref, {
          reviewNeeded: residual.length > 0,
          manifest,
        });
        if (residual.length) await notifyMediaReview(media, 'cleaned', residual, vault);
        console.log(
          `✓ ${label}: cleaned copy uploaded` +
            (residual.length ? ` (${residual.length} residual)` : ''),
        );
        // The row now points at the cleaned message; the earlier vault copy is
        // unreferenced, so drop it instead of holding the same bytes twice.
        if (oldVaultChat != null && oldVaultMessage != null) {
          const entity = await entityFor(client, Number(oldVaultChat));
          await client
            .deleteMessages(entity, [Number(oldVaultMessage)], { revoke: true })
            .catch((err) =>
              console.warn(`  could not delete the old vault copy: ${(err as Error).message}`),
            );
        }
        return 'cleaned';
      }
      await recordMedia(media.id, 'failed', report.findings);
      console.warn(`  cleaned copy could not be uploaded; queued to retry`);
      return 'failed';
    }

    await recordMedia(media.id, 'flagged', residual, undefined, {
      reviewNeeded: true,
      manifest,
    });
    await notifyMediaReview(media, 'flagged', residual, vault);
    console.log(`! ${label}: flagged`);
    return 'flagged';
  } catch (err) {
    const message = (err as Error).message.slice(0, 400);
    const findings: GuardFinding[] = [{ kind: 'promo', entry: name, detail: message }];
    await recordMedia(media.id, 'failed', findings);
    console.error(`✗ ${label}: ${message}`);
    return 'failed';
  } finally {
    await rm(dest, { force: true }).catch(() => undefined);
    await rm(`${dest}.clean`, { force: true }).catch(() => undefined);
  }
}

/** `.z01`, `.z02`, …, `.zip` — the final `.zip` is the last part. */
function splitPartOrder(name: string): number {
  if (name.endsWith('.zip')) return 9999;
  const match = name.match(/\.z(\d+)$/);
  return match ? Number(match[1]) : 0;
}

/**
 * Make a title safe to use as the shared base of a split archive.
 *
 * `&` is the trap: MTProto keeps it but rewrites `(part 9)` to `_part_9`,
 * while the Bot API turns it into a space. Either way the `.z01` and `.zip`
 * stop sharing a base. Spelling it out and dropping every other character
 * Telegram might touch keeps both volumes byte-identical across both upload
 * paths.
 */
function splitBase(title: string): string {
  return title
    .replace(/&/g, 'and')
    .replace(/[^\p{L}\p{N} ._()-]/gu, '_')
    .replace(/\s+/g, ' ')
    .replace(/_+/g, '_')
    .trim();
}

/**
 * Name one volume of a split archive.
 *
 * A spanning ZIP only reassembles when `archive.z01` and `archive.zip` share
 * the base `archive`; 7-Zip, WinRAR and macOS derive the volume names from the
 * `.zip` filename. Naming the volumes "part 1 of 2" and "part 2 of 2" gives
 * them different bases, so the `.zip` looks for a `.z01` that does not exist.
 * The label therefore identifies the *archive* (its module position), and the
 * extension identifies the volume. Two archives with the same original
 * filename still get distinct names because their part numbers differ.
 *
 * The base is truncated so `base + " (part N).ext"` fits in
 * `TELEGRAM_NAME_MAX`; otherwise Telegram rewrites the suffix away and the
 * volumes no longer share a base. Every volume uses a three-character
 * extension (`.zip`/`.z01`), so both volumes of one archive compute the same
 * base.
 */
function splitVolumeName(baseTitle: string, partNumber: number, ext: string): string {
  const suffix = ` (part ${partNumber}).${ext}`;
  const room = Math.max(1, TELEGRAM_NAME_MAX - suffix.length);
  const safe = splitBase(baseTitle);
  const base = safe.length > room ? safe.slice(0, room).trimEnd() : safe;
  return `${base}${suffix}`;
}

async function downloadRow(
  client: TelegramClient,
  row: LinkRow,
  dest: string,
): Promise<number> {
  const chatId =
    row.vaultMessageId != null && row.vaultChatId != null
      ? row.vaultChatId
      : row.chatId;
  const messageId =
    row.vaultMessageId != null && row.vaultChatId != null
      ? row.vaultMessageId
      : row.fileMessageId;
  return withRetry('download', () => downloadToFile(client, chatId, messageId, dest));
}

/**
 * One-off repair for a ZIP that arrived as `.001` + `.002`.
 *
 * The two halves are downloaded, joined, scanned, stripped of the same ad
 * entries the normal guard removes, then re-split into parts the bot can
 * deliver (each under ~1.9 GB). The two existing rows are repointed at the
 * cleaned parts, so the course page needs no manual edit.
 */
async function joinSplitZip(args: Args): Promise<void> {
  const rows = await prisma.telegramCourseLink.findMany({
    where: { fileName: { in: [args.splitFirst, args.splitSecond] } },
    include: { course: { select: { id: true, slug: true } } },
  });
  if (rows.length !== 2) {
    throw new Error(
      `expected two rows (${args.splitFirst}, ${args.splitSecond}), found ${rows.length}`,
    );
  }
  const first = rows.find((row) => row.fileName === args.splitFirst);
  const second = rows.find((row) => row.fileName === args.splitSecond);
  if (!first || !second || first.courseId !== second.courseId) {
    throw new Error('the two split parts do not belong to the same course');
  }
  // Join in part order, not argument order: `.002` may be passed first by a
  // caller, and the byte stream only makes sense in numeric order. The two
  // rows arrive as separate modules (both `partIndex = 1`), so module order is
  // the reliable key; the numeric file suffix breaks any remaining tie.
  const ordered = [first, second].sort(
    (a, b) =>
      a.moduleOrder - b.moduleOrder ||
      (a.fileName ?? '').localeCompare(b.fileName ?? '', undefined, { numeric: true }),
  );
  // The joined pack is one module, even though it arrived as two. Use the
  // earliest module order and a title without the split suffix.
  const base = ordered[0];
  const baseTitle = (base.fileName ?? args.splitFirst).replace(/\.zip\.\d+$/i, '');

  console.log(
    `split ZIP: ${first.course.slug} · ${args.splitFirst} + ${args.splitSecond}`,
  );
  if (args.dryRun) {
    console.log('dry run: nothing downloaded or written');
    return;
  }

  const vault = await resolveVault();
  if (!vault) {
    throw new Error(
      'no reachable vault target: set TELEGRAM_VAULT_CHAT_ID or TELEGRAM_ADMIN_IDS',
    );
  }

  const work = join(tmpdir(), `syncourse-split-${first.id}`);
  await mkdir(work, { recursive: true });
  const part1 = join(work, 'part.001');
  const part2 = join(work, 'part.002');
  const joined = join(work, 'joined.zip');
  const outBase = join(work, 'cleaned.zip');

  const client = await connectWaitingForAuthKey(false);
  try {
    console.log(`↓ ${ordered[0].fileName ?? args.splitFirst}`);
    await downloadRow(client, ordered[0], part1);
    console.log(`↓ ${ordered[1].fileName ?? args.splitSecond}`);
    await downloadRow(client, ordered[1], part2);

    const size1 = (await stat(part1)).size;
    const size2 = (await stat(part2)).size;
    await execFileAsync('bash', [
      '-lc',
      `cat '${part1}' '${part2}' > '${joined}'`,
    ]);
    const joinedSize = (await stat(joined)).size;
    if (joinedSize !== size1 + size2) {
      throw new Error(
        `joined size ${joinedSize} does not match ${size1 + size2} bytes`,
      );
    }
    // Free the halves before `zip -d` needs its own temporary copy.
    await rm(part1, { force: true });
    await rm(part2, { force: true });
    console.log(`  joined ${(joinedSize / 1024 / 1024).toFixed(0)} MB`);

    const report = await scanZipPath(joined, { allowed: allowed() });
    console.log(
      `  scan: ${report.status}, ${report.findings.length} finding(s), ` +
        `${report.removable.length} removable`,
    );

    // Joining a split pack exists to clean it, so strip whatever the rules can
    // remove without asking for a second flag. Findings that survive are kept
    // for the review list; they never block delivery, because a clean-looking
    // pack with an embedded ad is still better than an unjoinable one.
    let residual = report.findings;
    let manifest = report.manifest;
    if (report.removable.length) {
      const stripped = await stripZipPath(joined, report.removable);
      if (!stripped) throw new Error('could not remove the ad entries');
      const residualReport = await scanZipPath(joined, { allowed: allowed() });
      residual = residualReport.findings;
      manifest = residualReport.manifest;
      console.log(`  cleaned; ${residual.length} residual finding(s)`);
    } else if (report.findings.length) {
      console.log('  no removable entries; delivering as-is for manual review');
    }

    await execFileAsync('zip', [
      '-q',
      '-s',
      `${args.partMb}m`,
      joined,
      '--out',
      outBase,
    ], { maxBuffer: 8 * 1024 * 1024 });

    const parts = (await readdir(work))
      .filter((name) => name.startsWith('cleaned.'))
      .sort((a, b) => splitPartOrder(a) - splitPartOrder(b));
    if (parts.length === 0) {
      throw new Error('cleaned archive produced no split parts');
    }
    await rm(joined, { force: true });
    console.log(`  split into ${parts.length} part(s)`);

    const uploaded: Array<{
      row: LinkRow;
      name: string;
      sizeMb: number;
      ref: StoredRef;
    }> = [];
    for (const [index, part] of parts.entries()) {
      const ext = part.split('.').pop() ?? 'zip';
      const name = splitVolumeName(baseTitle, base.partIndex, ext);
      const path = join(work, part);
      const sizeMb = (await stat(path)).size / 1024 / 1024;
      console.log(`↑ ${name} (${sizeMb.toFixed(0)} MB)`);
      const ref = await uploadCleaned(botUploadSink(client, vault), vault, path, name);
      if (!ref) throw new Error(`upload failed for ${name}`);
      // The first N parts update the rows that already exist; any beyond that
      // are created below, so the placeholder is only a shape to type against.
      uploaded.push({
        row: ordered[Math.min(index, ordered.length - 1)],
        name,
        sizeMb,
        ref,
      });
    }

    // A cleaned archive can split into more parts than it arrived in (if the
    // cleaner had to recompress) or fewer (if stripping ads dropped it under
    // the limit). The course must list exactly the files that exist, so create
    // rows for extras and remove rows that no longer have a file.
    const extra = parts.length - ordered.length;
    if (extra > 0) console.log(`  adding ${extra} new row(s) for the extra part(s)`);
    if (extra < 0) console.log(`  removing ${-extra} row(s) that no longer have a file`);

    await prisma.$transaction(async (tx) => {
      for (const [index, item] of uploaded.entries()) {
        const data = {
          fileName: item.name,
          fileSizeMb: item.sizeMb,
          moduleTitle: baseTitle,
          moduleOrder: base.moduleOrder,
          fileId: item.ref.fileId,
          vaultChatId: BigInt(item.ref.chatId),
          vaultMessageId: BigInt(item.ref.messageId),
          vaultFileId: item.ref.fileId,
          vaultedAt: new Date(),
          scanStatus: 'cleaned',
          scanFindings: findingsJson(residual),
          scannedAt: new Date(),
          reviewNeeded: residual.length > 0,
          reviewAlertedAt: null,
          scanRemoveEntries: null,
          scanReviewAction: null,
          ...(manifest
            ? { manifestJson: JSON.stringify(manifest), manifestAt: new Date() }
            : {}),
          partIndex: index + 1,
        };
        if (index < ordered.length) {
          await tx.telegramCourseLink.update({
            where: { id: ordered[index].id },
            data,
          });
        } else {
          const created = await tx.telegramCourseLink.create({
            data: {
              courseId: base.courseId,
              sectionId: base.sectionId,
              chatId: BigInt(item.ref.chatId),
              messageThreadId: base.messageThreadId,
              fileMessageId: BigInt(item.ref.messageId),
              createdById: base.createdById,
              ...data,
            },
          });
          item.row = { ...base, id: created.id };
        }
      }
      if (extra < 0) {
        const stale = ordered.slice(uploaded.length).map((row) => row.id);
        if (stale.length) {
          await tx.telegramCourseLink.deleteMany({ where: { id: { in: stale } } });
        }
      }
    });

    for (const item of uploaded) {
      if (residual.length) {
        await notifyReview(
          { ...item.row, fileName: item.name },
          'cleaned',
          residual,
          vault,
        );
      }
    }

    console.log(
      `done: ${uploaded.length} cleaned part(s); ` +
        `${residual.length ? `${residual.length} residual finding(s) need review` : 'no residual findings'}`,
    );
  } finally {
    await client.destroy().catch(() => undefined);
    await rm(work, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** Split volumes made by older runs: `<base> (part 1 of 2).z01` etc. */
const OLD_SPLIT_NAME = /^(.*?) \(part \d+ of \d+\)\.(z\d+|zip)$/i;
/** Split volumes made by the first repair: `<base> (part 9).z01` etc. */
const SPLIT_VOLUME_NAME = /^(.*?) \(part \d+\)\.(z\d+|zip)$/i;

/** Strip the volume label from a split filename, leaving the archive's base. */
function splitBaseFromName(fileName: string): string | null {
  const old = fileName.match(OLD_SPLIT_NAME);
  if (old) return old[1];
  const current = fileName.match(SPLIT_VOLUME_NAME);
  if (current) return current[1];
  return null;
}

/**
 * One-off repair: give the volumes of an existing split archive a shared base.
 *
 * Older runs named the two volumes "part 1 of 2" and "part 2 of 2", so the
 * `.zip` looked for a `.z01` with a different base and nothing could be
 * extracted. Each archive is downloaded from the vault and re-uploaded as
 * `<base> (part <N>).<ext>`, where N is the archive's position in the module.
 * Both volumes of an archive share that base; the extension names the volume.
 *
 * A second pass also catches names longer than Telegram's 64-character limit:
 * the first repair produced correct DB names, but Telegram silently dropped
 * the `(part N)` suffix when it stored them, so the actual documents still
 * did not reassemble.
 */
async function renameSplitPacks(args: Args): Promise<void> {
  const vault = await resolveVault();
  if (!vault) throw new Error('no vault chat is reachable');

  const rows = await prisma.telegramCourseLink.findMany({
    where: { fileName: { contains: '(part ' } },
    include: { course: { select: { id: true, slug: true } } },
    orderBy: [
      { courseId: 'asc' },
      { moduleOrder: 'asc' },
      { partIndex: 'asc' },
      { createdAt: 'asc' },
    ],
  });
  const split = rows.filter((row) => {
    const name = row.fileName ?? '';
    if (OLD_SPLIT_NAME.test(name)) return true;
    // A name within the limit is stored exactly as written; only longer names
    // were rewritten by Telegram and need the fitting pass.
    return SPLIT_VOLUME_NAME.test(name) && name.length > TELEGRAM_NAME_MAX;
  });
  if (!split.length) {
    console.log('no split archives need renaming');
    return;
  }

  // Group consecutive volumes per course: a `.z01`/`.z02`/… starts an archive
  // and the following `.zip` closes it.
  const groups: LinkRow[][] = [];
  let pending: LinkRow[] = [];
  let courseId = '';
  for (const row of split) {
    if (row.courseId !== courseId) {
      if (pending.length) groups.push(pending);
      pending = [];
      courseId = row.courseId;
    }
    if (/\.z\d+$/i.test(row.fileName ?? '')) {
      if (pending.length) groups.push(pending);
      pending = [row];
    } else if (pending.length) {
      pending.push(row);
      if (/\.zip$/i.test(row.fileName ?? '')) {
        groups.push(pending);
        pending = [];
      }
    }
  }
  if (pending.length) groups.push(pending);

  console.log(`${groups.length} split archive(s) across ${split.length} row(s)`);

  // Work out the new names before touching the network so `--dry-run` can
  // prove both volumes of every archive share a base.
  const plans = groups.map((group) => {
    const first = group[0];
    const baseTitle = splitBaseFromName(first.fileName ?? '') ?? (first.fileName ?? '');
    const partNumber = first.partIndex;
    // A title that still carries the split suffix is replaced with the clean
    // base; a human module title is left alone.
    const moduleTitle =
      first.moduleTitle && !/\.(zip|z\d+)(\.\d+)?$/i.test(first.moduleTitle)
        ? first.moduleTitle
        : baseTitle;
    const volumes = group
      .map((row) => {
        const ext = (row.fileName ?? '').match(/\.(z\d+|zip)$/i)?.[1];
        return ext ? { row, name: splitVolumeName(baseTitle, partNumber, ext) } : null;
      })
      .filter((item): item is { row: LinkRow; name: string } => item !== null);
    return { first, moduleTitle, volumes };
  });

  for (const plan of plans) {
    console.log(`\n${plan.first.course.slug} · module ${plan.first.moduleOrder}`);
    for (const { row, name } of plan.volumes) {
      const status =
        name === row.fileName && row.vaultMessageId ? 'unchanged' : 're-upload';
      console.log(
        `  ${status}: ${row.fileName} (${(row.fileName ?? '').length})` +
          `\n    -> ${name} (${name.length})`,
      );
    }
  }
  if (args.dryRun) {
    console.log('\ndry run: nothing downloaded or written');
    return;
  }

  const client = await connectWaitingForAuthKey(false);
  try {
    for (const plan of plans) {
      const { first, moduleTitle, volumes } = plan;
      const label = `${first.course.slug} · ${first.fileName}`;
      if (!first.vaultMessageId || !first.vaultChatId) {
        console.warn(`– ${label}: no vault copy, skipped`);
        continue;
      }

      for (const { row, name: newName } of volumes) {
        if (newName === row.fileName && row.vaultMessageId) {
          console.log(`– ${newName}: already named correctly`);
          continue;
        }
        const dest = join(tmpdir(), `syncourse-rename-${row.id}-${Date.now()}`);
        const oldChat = row.vaultChatId ?? row.chatId;
        const oldMessage = row.vaultMessageId ?? row.fileMessageId;
        try {
          const size = await downloadRow(client, row, dest);
          console.log(`↓ ${row.fileName} (${(size / 1024 / 1024).toFixed(0)} MB)`);
          const ref = await uploadCleaned(botUploadSink(client, vault), vault, dest, newName);
          if (!ref) {
            console.warn(`✗ ${newName}: upload failed, keeping the old copy`);
            continue;
          }
          await prisma.telegramCourseLink.update({
            where: { id: row.id },
            data: {
              fileName: newName,
              moduleTitle,
              moduleOrder: first.moduleOrder,
              chatId: BigInt(ref.chatId),
              fileMessageId: BigInt(ref.messageId),
              fileId: ref.fileId,
              vaultChatId: BigInt(ref.chatId),
              vaultMessageId: BigInt(ref.messageId),
              vaultFileId: ref.fileId,
              vaultedAt: new Date(),
            },
          });
          // The old copy is now unreferenced. Delete it so the vault does not
          // hold the same gigabytes twice.
          if (row.vaultMessageId) {
            const entity = await entityFor(client, Number(oldChat));
            await client
              .deleteMessages(entity, [Number(oldMessage)], { revoke: true })
              .catch((err) =>
                console.warn(`  could not delete the old copy: ${(err as Error).message}`),
              );
          }
          console.log(`↑ ${newName}`);
        } catch (err) {
          console.warn(`✗ ${row.fileName}: ${(err as Error).message}`);
        } finally {
          await rm(dest, { force: true }).catch(() => undefined);
        }
      }
    }
  } finally {
    await client.destroy().catch(() => undefined);
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));

  if (args.stats) {
    await printStats();
    return;
  }

  if (args.remaining) {
    const left = await remainingCount(args);
    console.log(JSON.stringify(left));
    return;
  }

  if (args.probe) {
    const client = await connectWaitingForAuthKey(args.userSession);
    try {
      const me = await client.getMe();
      const username = 'username' in me && me.username ? `@${me.username}` : `id ${me.id}`;
      console.log(`MTProto login works: ${username}`);
    } finally {
      await client.destroy().catch(() => undefined);
    }
    return;
  }

  if (args.renameSplit) {
    await renameSplitPacks(args);
    return;
  }

  if (args.joinSplit) {
    await joinSplitZip(args);
    return;
  }

  if (!args.dryRun) {
    const reclaimed = await reclaimStale();
    if (reclaimed) console.log(`reclaimed ${reclaimed} stale claim(s)`);

    const classified = await classifyObvious(prisma);
    if (classified) console.log(`classified ${classified} media/unsupported row(s) without downloading`);

    // Anything past this run's ceiling cannot be opened. Say so once, with the
    // right reason, instead of leaving the API's "Bot API limit" note forever.
    const limitMb = downloadLimitMb(args);
    const beyond = await prisma.telegramCourseLink.findMany({
      where: {
        scanStatus: { in: ['pending', 'too-large', 'failed'] },
        fileSizeMb: { gt: limitMb },
      },
      select: { id: true, fileName: true },
      take: 100,
    });
    for (const row of beyond) {
      await record(row.id, 'too-large', [
        {
          kind: 'promo',
          entry: row.fileName ?? '(file)',
          detail: `larger than the ${limitMb} MB MTProto limit`,
        },
      ]);
    }
    const beyondMedia = await prisma.resourceMedia.findMany({
      where: {
        scanStatus: { in: ['pending', 'too-large', 'failed'] },
        fileSizeMb: { gt: limitMb },
      },
      select: { id: true, fileName: true },
      take: 100,
    });
    for (const row of beyondMedia) {
      await recordMedia(row.id, 'too-large', [
        {
          kind: 'promo',
          entry: row.fileName ?? '(file)',
          detail: `larger than the ${limitMb} MB MTProto limit`,
        },
      ]);
    }
    if (beyond.length || beyondMedia.length) {
      console.log(
        `marked ${beyond.length + beyondMedia.length} file(s) beyond the MTProto limit`,
      );
    }
  }

  // Fresh uploads first so nothing new waits behind the 400 GB backlog, then
  // files a reader just asked for, then the oldest/smallest backlog. Resource
  // media gets a proportional share of the batch so a deep course backlog can
  // never starve it again. Claims are atomic, so a matrix of jobs can share
  // the queue safely.
  const counts = await eligibleCounts(args);
  const mediaShare =
    counts.media === 0
      ? 0
      : Math.max(
          1,
          Math.min(
            args.limit,
            Math.round((args.limit * counts.media) / Math.max(1, counts.links + counts.media)),
          ),
        );
  const linkBudget = args.limit - mediaShare;

  let batch: WorkItem[] = [];
  let freshCount = 0;
  if (args.force) {
    const links = await prisma.telegramCourseLink.findMany(
      whereFor(args, linkBudget, false),
    );
    const media = await prisma.resourceMedia.findMany(
      mediaWhereFor(args, args.limit - links.length),
    );
    batch = [
      ...links.map((row) => ({ kind: 'link' as const, row })),
      ...media.map((row) => ({ kind: 'media' as const, row })),
    ];
  } else if (args.dryRun) {
    const fresh = await prisma.telegramCourseLink.findMany(
      whereFor(args, linkBudget, true),
    );
    const freshIds = new Set(fresh.map((row) => row.id));
    const remaining = linkBudget - fresh.length;
    const backlog =
      remaining > 0
        ? (await prisma.telegramCourseLink.findMany(whereFor(args, remaining * 5))).filter(
            (row) => !freshIds.has(row.id),
          )
        : [];
    freshCount = Math.min(fresh.length, linkBudget);
    const links = [...fresh, ...backlog].slice(0, linkBudget);
    const media = await prisma.resourceMedia.findMany(
      mediaWhereFor(args, args.limit - links.length),
    );
    batch = [
      ...links.map((row) => ({ kind: 'link' as const, row })),
      ...media.map((row) => ({ kind: 'media' as const, row })),
    ];
  } else {
    const fresh = await claimBatch(args, linkBudget, true);
    const backlog = await claimBatch(args, linkBudget - fresh.length, false);
    freshCount = fresh.length;
    const links = [...fresh, ...backlog];
    const media = await claimMediaBatch(args, args.limit - links.length);
    batch = [
      ...links.map((row) => ({ kind: 'link' as const, row })),
      ...media.map((row) => ({ kind: 'media' as const, row })),
    ];
    // If resource media had less work than its share, give the slot back to
    // the course queue instead of finishing the run early.
    const leftover = args.limit - batch.length;
    if (leftover > 0 && links.length >= linkBudget) {
      const extra = await claimBatch(args, leftover, false);
      batch.push(...extra.map((row) => ({ kind: 'link' as const, row })));
    }
  }

  console.log(
    `${batch.length} file(s) between ${args.minMb} and ${args.maxMb} MB ` +
      `${args.dryRun ? 'selected' : 'claimed'}; ` +
      `processing ${batch.length}` +
      (freshCount ? ` (${freshCount} fresh)` : '') +
      (args.dryRun ? ' — dry run' : ''),
  );

  if (args.dryRun) {
    for (const item of batch) {
      if (item.kind === 'link') {
        const link = item.row;
        const quick = classifyUninspectable(link.fileName);
        console.log(
          `  course ${link.course.slug} · ${link.fileName} (${link.fileSizeMb?.toFixed(1)} MB) ` +
            `[${quick?.status ?? inspectKind(link.fileName ?? '')}]`,
        );
      } else {
        const media = item.row;
        const quick = classifyUninspectable(media.fileName);
        console.log(
          `  resource ${media.resource.slug} · ${media.fileName} (${media.fileSizeMb?.toFixed(1)} MB) ` +
            `[${quick?.status ?? inspectKind(media.fileName ?? '')}]`,
        );
      }
    }
    return;
  }

  const vault = args.clean ? await resolveVault() : null;
  if (vault) {
    console.log(`vault target: ${vault}`);
  } else if (args.clean) {
    console.warn(
      'No reachable vault target: set TELEGRAM_VAULT_CHAT_ID or TELEGRAM_ADMIN_IDS. ' +
        'Scanning will continue, but cleaned copies cannot be uploaded.',
    );
  }

  // A lost MTProto login can sit in its own retry loop for a very long time.
  // Cap it so a stuck band releases its concurrency slot and the next run can
  // reclaim the files it already claimed, instead of blocking the queue for
  // the whole six-hour job timeout.
  const client = await withTimeout(
    connectWaitingForAuthKey(args.userSession),
    5 * 60 * 1000,
    'connect',
  ).catch(async (err) => {
    // Nothing has been downloaded yet, so exiting is safe. Without it the
    // half-open sockets keep the process alive and the band stays "running"
    // until the six-hour job timeout. Hand the claims back first: a FloodWait
    // on login must not park 20 files for an hour.
    console.error(`${(err as Error).message}; releasing claims and exiting`);
    await releaseBatch(batch);
    return process.exit(1);
  });
  // The dedicated account can fetch big files but cannot post into the bot's
  // operator DM, so uploads always go through the bot. When no user session is
  // in play the same client serves both roles.
  const uploadClient =
    args.userSession && hasUserSession()
      ? await withTimeout(connectWaitingForAuthKey(false), 5 * 60 * 1000, 'connect (upload)').catch(
          async (err) => {
            console.error(`${(err as Error).message}; releasing claims and exiting`);
            await releaseBatch(batch);
            return process.exit(1);
          },
        )
      : client;
  const sink = uploadSinkFor(client, uploadClient, vault, args);
  const tally: Record<string, number> = {};
  try {
    const maxConcurrency = Math.max(1, Math.min(args.concurrency, batch.length));
    // Start conservatively and add a file only after two quick successes. A
    // timeout or FloodWait drops straight back. This finds the fastest rate the
    // account will sustain without hard-coding one number that is too slow on a
    // good day and gets throttled on a busy one.
    let limit = Math.max(1, Math.min(2, maxConcurrency));
    let busy = 0;
    let cursor = 0;
    let finished = 0;
    let successStreak = 0;
    console.log(`\nprocessing up to ${maxConcurrency} file(s) at a time (starting ${limit})`);
    const runOne = async (item: WorkItem, index: number): Promise<GuardStatus> => {
      console.log(`\n[${index + 1}/${batch.length}]`);
      const label = item.row.fileName ?? item.row.id;
      const status = await withTimeout(
        item.kind === 'link'
          ? processLink(client, sink, item.row, args, vault)
          : processMedia(client, sink, item.row, args, vault),
        FILE_BUDGET_MS,
        `file ${label}`,
      ).catch(async (err) => {
        const message = (err as Error).message.slice(0, 400);
        const findings: GuardFinding[] = [{ kind: 'promo', entry: label, detail: message }];
        if (item.kind === 'link') {
          await record(item.row.id, 'failed', findings).catch(() => undefined);
        } else {
          await recordMedia(item.row.id, 'failed', findings).catch(() => undefined);
        }
        console.error(`✗ ${label}: ${message}`);
        return 'failed' as GuardStatus;
      });
      tally[status] = (tally[status] ?? 0) + 1;
      return status;
    };
    await new Promise<void>((resolve, reject) => {
      const pump = () => {
        while (busy < limit && cursor < batch.length) {
          const index = cursor++;
          busy++;
          void runOne(batch[index], index)
            .then((status) => {
              busy--;
              finished++;
              if (status === 'failed') {
                // Back off: the account is unhappy, so a wider batch would only
                // turn one timeout into several.
                if (limit > 1) {
                  limit--;
                  console.log(`  concurrency -> ${limit} (backing off after a failure)`);
                }
                successStreak = 0;
              } else {
                successStreak++;
                if (successStreak >= 2 && limit < maxConcurrency) {
                  limit++;
                  successStreak = 0;
                  console.log(`  concurrency -> ${limit} (ramping up)`);
                }
              }
              pump();
            })
            .catch(reject);
        }
        if (finished >= batch.length) resolve();
      };
      pump();
    });
  } finally {
    await client.destroy().catch(() => undefined);
    if (uploadClient !== client) {
      await uploadClient.destroy().catch(() => undefined);
    }
  }

  console.log(
    `\ndone: ${Object.entries(tally)
      .map(([status, n]) => `${n} ${status}`)
      .join(', ') || 'nothing to do'}. ` +
      'Re-run the workflow to continue with the next batch.',
  );
  if (tally.failed) process.exitCode = 1;
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());

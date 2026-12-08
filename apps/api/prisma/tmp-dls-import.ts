/**
 * One-off Deep Learning Specialization importer (temporary).
 *
 * The owner posted the pack to the public channel as two ~2 GB archives
 * (messages 3017 and 3018). The free Bot API cannot upload new files above
 * 50 MB, so this runs on a GitHub runner:
 *
 *   download  — the dedicated automation account (TELEGRAM_USER_SESSION)
 *               fetches both archives; the bot ignores files above ~2 GB.
 *   split     — a Python step repacks them store-only into five per-course
 *               ZIPs, so no video byte is re-encoded.
 *   upload    — the bot uploads each per-course ZIP over MTProto into the
 *               private vault ("ai" topic, 5) and asks the Bot API for a
 *               reusable file_id, which is what the delivery path uses.
 *
 * Delete this file and its workflow once the course is live.
 *
 *   npx tsx apps/api/prisma/tmp-dls-import.ts --step download
 *   npx tsx apps/api/prisma/tmp-dls-import.ts --step upload
 */
import { TelegramClient, Api } from 'telegram';
import { StringSession } from 'telegram/sessions';
import { appendFileSync, existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { assertAutomationAccount } from './lib/automation-account';

const CHANNEL_ID = -1004340808889; // t.me/c/4340808889
const SOURCE_IDS = [3017, 3018];
const VAULT = -1005774572662;
const TOPIC = 5; // "ai" shelf
const DIR = process.env.DLS_DIR || '/tmp/dl';
const SRC = join(DIR, 'src');
const OUT = join(DIR, 'out');

const apiId = Number(process.env.TELEGRAM_API_ID);
const apiHash = process.env.TELEGRAM_API_HASH ?? '';
const botToken = process.env.TELEGRAM_BOT_TOKEN ?? '';
const userSession = (process.env.TELEGRAM_USER_SESSION ?? '').trim();

const mb = (b: number) => Math.round((b / 1024 / 1024) * 10) / 10;

function step(): string {
  const i = process.argv.indexOf('--step');
  return i >= 0 ? process.argv[i + 1] : 'probe';
}

async function userClient(): Promise<TelegramClient> {
  if (!userSession) throw new Error('TELEGRAM_USER_SESSION is not set');
  const client = new TelegramClient(new StringSession(userSession), apiId, apiHash, {
    connectionRetries: 5,
    useWSS: false,
  });
  await client.connect();
  if (!(await client.isUserAuthorized())) throw new Error('user session is not authorised');
  const me = await client.getMe();
  assertAutomationAccount(me as { id?: unknown; username?: string | null });
  return client;
}

/** The channel entity, from the numeric id or, failing that, the dialog list. */
async function channelEntity(client: TelegramClient) {
  try {
    return await client.getInputEntity(CHANNEL_ID);
  } catch {
    const dialogs = await client.getDialogs({ limit: 300 });
    const hit = dialogs.find((d) => String(d.entity?.id) === '4340808889');
    if (!hit) throw new Error('channel 4340808889 is not in this account\'s dialogs');
    return hit.inputEntity;
  }
}

async function botClient(): Promise<TelegramClient> {
  if (!botToken) throw new Error('TELEGRAM_BOT_TOKEN is not set');
  const client = new TelegramClient(new StringSession(''), apiId, apiHash, {
    connectionRetries: 5,
    useWSS: false,
  });
  await client.start({ botAuthToken: botToken });
  return client;
}

async function botApi(method: string, body: Record<string, unknown>) {
  const res = await fetch(`https://api.telegram.org/bot${botToken}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return (await res.json()) as {
    ok: boolean;
    description?: string;
    result?: { message_id?: number; document?: { file_id?: string } };
  };
}

async function download() {
  mkdirSync(SRC, { recursive: true });
  const client = await userClient();
  const me = (await client.getMe()) as { username?: string; id?: unknown };
  console.log('user session:', me.username, String(me.id));

  const channel = await channelEntity(client);
  const messages = await client.getMessages(channel, { ids: SOURCE_IDS });
  console.log('resolved', messages.length, 'messages');
  for (const [i, msg] of messages.entries()) {
    const doc = msg?.document as unknown as { size?: number; attributes?: unknown[] } | undefined;
    if (!msg || !doc) {
      console.log(`  message ${SOURCE_IDS[i]} has no document`);
      continue;
    }
    const dest = join(SRC, `source-${i + 1}.zip`);
    console.log(`  ${SOURCE_IDS[i]}: ${mb(Number(doc.size ?? 0))} MB -> ${dest}`);
    if (existsSync(dest) && statSync(dest).size === Number(doc.size)) {
      console.log('    already downloaded');
      continue;
    }
    let last = -10;
    const started = Date.now();
    const onProgress = (rawDone: unknown, rawTotal: unknown) => {
      const done = Number(rawDone);
      const total = Number(rawTotal) || 1;
      const pct = Math.floor((done / total) * 100);
      if (pct >= last + 10) {
        last = pct;
        const secs = Math.max(1, Math.round((Date.now() - started) / 1000));
        console.log(`    ${pct}% · ${mb(done)} MB · ${secs}s`);
      }
    };
    await client.downloadMedia(msg, {
      outputFile: dest,
      // GramJS declares the counters as BigInteger; they are plain numbers here.
      progressCallback: onProgress as never,
    });
    console.log('    saved', mb(statSync(dest).size), 'MB');
  }
  await client.disconnect();
}

async function upload() {
  const client = await botClient();
  const me = (await client.getMe()) as { username?: string; id?: unknown };
  console.log('bot:', me.username, String(me.id));
  const entity = await client.getInputEntity(VAULT);

  const files = readdirSync(OUT)
    .filter((f) => f.toLowerCase().endsWith('.zip'))
    .sort();
  if (files.length !== 5) throw new Error(`expected 5 ZIPs in ${OUT}, found ${files.length}`);

  const summaryFile = process.env.GITHUB_STEP_SUMMARY;
  if (summaryFile) {
    appendFileSync(
      summaryFile,
      '| # | Course | File | MB | Vault message | file_id |\n|---|---|---|---:|---|---|\n',
    );
  }

  const done: Array<Record<string, unknown>> = [];
  for (const [i, name] of files.entries()) {
    const path = join(OUT, name);
    const size = statSync(path).size;
    const n = i + 1;
    const caption =
      `📦 Deep Learning Specialization · Course ${n}/5\n` +
      `🎓 ${name.replace(/^\d+_/, '').replace(/\.zip$/i, '').replace(/_/g, ' ')}\n` +
      `🗜 ${name} · ${mb(size)} MB`;
    console.log(`uploading ${n}/5 ${name} (${mb(size)} MB)`);
    let last = -10;
    const started = Date.now();
    const msg = await client.sendFile(entity, {
      file: path,
      caption,
      forceDocument: true,
      topMsgId: TOPIC,
      workers: 3,
      attributes: [new Api.DocumentAttributeFilename({ fileName: name })],
      progressCallback: (p: number) => {
        const pct = Math.floor(p * 100);
        if (pct >= last + 10) {
          last = pct;
          const secs = Math.max(1, Math.round((Date.now() - started) / 1000));
          console.log(`  ${pct}% · ${secs}s`);
        }
      },
    });
    const messageId = (msg as { id: number }).id;
    console.log('  message', messageId);

    // The bot API file_id is what `sendDocument` in the delivery path takes; a
    // bot cannot reuse a file_id minted for another account. Forwarding the
    // message the bot itself uploaded is the documented way to obtain one.
    let fileId: string | null = null;
    const forward = await botApi('forwardMessage', {
      chat_id: String(VAULT),
      from_chat_id: String(VAULT),
      message_id: messageId,
      disable_notification: true,
    });
    if (forward.ok && forward.result?.message_id) {
      fileId = forward.result.document?.file_id ?? null;
      await botApi('deleteMessage', {
        chat_id: String(VAULT),
        message_id: forward.result.message_id,
      });
    } else {
      console.log('  forward for file_id failed:', forward.description);
    }

    done.push({
      n,
      title: name.replace(/^\d+_/, '').replace(/\.zip$/i, '').replace(/_/g, ' '),
      fileName: name,
      sizeBytes: size,
      sizeMb: mb(size),
      vaultChatId: VAULT,
      vaultMessageId: messageId,
      fileId,
    });
    writeFileSync(join(OUT, 'uploaded.json'), JSON.stringify(done, null, 2));
    const summary = process.env.GITHUB_STEP_SUMMARY;
    if (summary) {
      appendFileSync(
        summary,
        `| ${n} | ${String(done[done.length - 1].title)} | ${name} | ${mb(size)} | ${messageId} | ${fileId ? 'yes' : 'no'} |\n`,
      );
    }
  }
  console.log('UPLOADED_JSON ' + JSON.stringify(done));
  await client.disconnect();
}

async function main() {
  if (!apiId || !apiHash) throw new Error('TELEGRAM_API_ID/HASH missing');
  const s = step();
  if (s === 'download') return download();
  if (s === 'upload') return upload();
  // probe
  const u = await userClient();
  const me = (await u.getMe()) as { username?: string; id?: unknown };
  console.log('user ok:', me.username, String(me.id));
  const channel = await channelEntity(u);
  const messages = await u.getMessages(channel, { ids: SOURCE_IDS });
  for (const [i, msg] of messages.entries()) {
    const doc = msg?.document as unknown as { size?: number } | undefined;
    console.log(`  ${SOURCE_IDS[i]}:`, doc ? `${mb(Number(doc.size ?? 0))} MB` : 'no document');
  }
  await u.disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

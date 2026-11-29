/**
 * Create (or repair) the private Syncourse vault.
 *
 * The vault is a **forum supergroup** owned by the dedicated automation
 * account, with the bot and the owner as the only members. Every cleaned
 * course/resource copy is stored there once, sorted into one topic per shelf,
 * so the bot's DM stays quiet and a deleted source post cannot break a
 * download.
 *
 * Why this runs in GitHub Actions: creating a group needs a user session
 * (MTProto); the Bot API cannot create groups. The user session, API id/hash
 * and bot token are repository secrets, so they never touch a laptop. The
 * script writes `apps/api/src/telegram/vault-config.json`; the workflow commits
 * that file, which is how the API and the re-vault migration learn the chat id
 * and topic ids.
 *
 * Safe to re-run: an existing group is reused, missing topics are created, the
 * title/about/photo are refreshed, and the guide is not posted twice.
 *
 * Required secrets: TELEGRAM_API_ID, TELEGRAM_API_HASH, TELEGRAM_USER_SESSION,
 * TELEGRAM_BOT_TOKEN. Optional: TELEGRAM_VAULT_OWNER_ID (defaults to the
 * owner's numeric id), TELEGRAM_VAULT_TITLE.
 */
import { TelegramClient, Api } from 'telegram';
import { StringSession } from 'telegram/sessions';
import bigInt from 'big-integer';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { assertAutomationAccount } from './lib/automation-account';
import {
  VAULT_TOPICS,
  type VaultTopicKey,
} from '../src/telegram/vault-plan';

const CONFIG_PATH = join(__dirname, '..', 'src', 'telegram', 'vault-config.json');
const AVATAR_PATH = join(
  __dirname,
  '..',
  '..',
  'web',
  'public',
  'vault-avatar.png',
);

const BOT_TOKEN = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
const API_ID = Number(process.env.TELEGRAM_API_ID);
const API_HASH = (process.env.TELEGRAM_API_HASH || '').trim();
const USER_SESSION = (process.env.TELEGRAM_USER_SESSION || '').trim();
const OWNER_ID = Number(process.env.TELEGRAM_VAULT_OWNER_ID || '2078574296');
const TITLE = (process.env.TELEGRAM_VAULT_TITLE || 'Syncourse Vault').trim();
const ABOUT = (
  process.env.TELEGRAM_VAULT_ABOUT ||
  'Private, ad-free archive of every Syncourse course and resource. Cleaned files live here once, sorted by subject. Only the Syncourse bot and the owner can open this group. Catalogue: https://syncourse.pages.dev'
).trim();

interface VaultConfig {
  chatId: number | null;
  rawId: string | null;
  accessHash: string | null;
  title: string;
  about: string;
  createdAt: string | null;
  topics: Partial<Record<VaultTopicKey, number>>;
  guideMessageId: number | null;
}

const EMPTY_CONFIG: VaultConfig = {
  chatId: null,
  rawId: null,
  accessHash: null,
  title: TITLE,
  about: ABOUT,
  createdAt: null,
  topics: {},
  guideMessageId: null,
};

async function readConfig(): Promise<VaultConfig> {
  try {
    const parsed = JSON.parse(await readFile(CONFIG_PATH, 'utf8')) as Partial<VaultConfig>;
    return { ...EMPTY_CONFIG, ...parsed, topics: parsed.topics ?? {} };
  } catch {
    return { ...EMPTY_CONFIG };
  }
}

interface BotResult<T> {
  ok: boolean;
  result?: T;
  description?: string;
  parameters?: { retry_after?: number };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Bot API call with a hard timeout and `429` retry.
 *
 * Creating fourteen topics in a row can trip Telegram's per-chat limit; a
 * plain fetch would either fail the whole setup or, worse, hang forever with
 * no log line. A short, bounded retry keeps the run moving, and the timeout
 * makes a stuck request visible instead of leaving the job "in progress".
 */
async function bot<T = unknown>(
  method: string,
  body: unknown,
): Promise<BotResult<T>> {
  let last: BotResult<T> = { ok: false, description: 'request did not run' };
  for (let attempt = 0; attempt < 4; attempt++) {
    const res = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
    const json = (await res.json()) as BotResult<T>;
    if (json.ok) return json;
    last = json;
    const wait = Math.min(30, Math.max(1, Number(json.parameters?.retry_after) || 0));
    if (res.status !== 429) break;
    console.log(`  ${method}: rate limited, retrying in ${wait}s`);
    await sleep(wait * 1000);
  }
  return last;
}

function fail(label: string, result: BotResult<unknown>): never {
  throw new Error(`${label}: ${result.description ?? 'Telegram refused the call'}`);
}

const GUIDE = `🔐 <b>Syncourse Vault</b>

This is the private archive behind the catalogue. Every cleaned course and resource file is stored here once, sorted by subject, and delivered through the bot.

<b>How it works</b>
• Open the topic for the subject you need.
• Files keep their original names; the caption says which course/resource they belong to.
• Nothing here is public — only the Syncourse bot and the owner can open this group.

<b>Shelves</b>
🤖 AI &amp; Machine Learning · ✨ Gen AI · 📊 Data Science
💻 Programming · 🌐 Web Development · 📱 Mobile
☁️ DevOps &amp; Networking · 🎨 Design · 💼 Business
📿 Quran &amp; Tafseer · 📖 Books &amp; Notes · 🎓 Ethiopian
🗂 Unsorted

🌐 <a href="https://syncourse.pages.dev">syncourse.pages.dev</a>`;

async function main(): Promise<void> {
  if (!BOT_TOKEN) throw new Error('TELEGRAM_BOT_TOKEN is missing');
  if (!Number.isFinite(API_ID) || API_ID <= 0) {
    throw new Error('TELEGRAM_API_ID is missing');
  }
  if (!API_HASH) throw new Error('TELEGRAM_API_HASH is missing');
  if (!USER_SESSION) {
    throw new Error(
      'TELEGRAM_USER_SESSION is missing — creating a group needs the dedicated account',
    );
  }

  let config = await readConfig();

  const client = new TelegramClient(
    new StringSession(USER_SESSION),
    API_ID,
    API_HASH,
    {
      connectionRetries: 5,
      useWSS: true,
      autoReconnect: true,
      requestRetries: 5,
      floodSleepThreshold: 120,
    },
  );
  await client.connect();
  assertAutomationAccount((await client.getMe()) as { id?: unknown } | null);
  console.log('signed in as the dedicated automation account');

  let channel: Api.InputChannel | null = null;
  let chatId = config.chatId;
  let rawId = config.rawId;
  let accessHash = config.accessHash;

  if (chatId && rawId && accessHash) {
    channel = new Api.InputChannel({
      channelId: bigInt(rawId),
      accessHash: bigInt(accessHash),
    });
    try {
      await client.invoke(new Api.channels.GetFullChannel({ channel }));
      console.log(`reusing vault ${chatId}`);
    } catch (err) {
      console.warn(
        `stored vault is not reachable (${(err as Error).message}); creating a new one`,
      );
      channel = null;
    }
  }

  if (!channel) {
    // A previous run may have created the group but failed before writing the
    // config (rate limit, network drop). Reuse it instead of leaving an orphan
    // and creating a second vault on the retry.
    try {
      const dialogs = await client.getDialogs({ limit: 100 });
      const match = dialogs.find((dialog) => {
        const entity = dialog.entity as Api.Channel | undefined;
        return (
          entity?.className === 'Channel' &&
          entity.title === TITLE &&
          entity.megagroup === true &&
          entity.creator === true &&
          entity.accessHash != null
        );
      });
      const entity = match?.entity as Api.Channel | undefined;
      if (entity && entity.accessHash != null) {
        channel = new Api.InputChannel({
          channelId: entity.id,
          accessHash: entity.accessHash,
        });
        rawId = String(entity.id);
        accessHash = String(entity.accessHash);
        chatId = Number(`-100${rawId}`);
        console.log(`found an earlier ${TITLE} (${chatId}); reusing it`);
      }
    } catch (err) {
      console.warn(`dialog scan failed: ${(err as Error).message}`);
    }
  }

  if (!channel) {
    let created: unknown;
    try {
      created = await client.invoke(
        new Api.channels.CreateChannel({
          megagroup: true,
          forum: true,
          title: TITLE,
          about: ABOUT,
        }),
      );
    } catch (err) {
      // Older layers do not accept `forum` at creation; create a normal
      // megagroup and switch it on in the next step.
      console.warn(`forum create failed (${(err as Error).message}); retrying`);
      created = await client.invoke(
        new Api.channels.CreateChannel({
          megagroup: true,
          title: TITLE,
          about: ABOUT,
        }),
      );
      const chat = (created as { chats?: Api.Channel[] }).chats?.[0];
      if (chat && chat.accessHash != null) {
        await client
          .invoke(
            new Api.channels.ToggleForum({
              channel: new Api.InputChannel({
                channelId: chat.id,
                accessHash: chat.accessHash,
              }),
              enabled: true,
            }),
          )
          .catch((toggleErr) =>
            console.warn(`toggle forum failed: ${(toggleErr as Error).message}`),
          );
      }
    }

    const chat = (created as { chats?: Api.Channel[] }).chats?.[0];
    if (!chat || chat.id == null || chat.accessHash == null) {
      throw new Error('Telegram created the group but returned no channel id');
    }
    rawId = String(chat.id);
    accessHash = String(chat.accessHash);
    chatId = Number(`-100${rawId}`);
    channel = new Api.InputChannel({
      channelId: chat.id,
      accessHash: chat.accessHash,
    });
    console.log(`created vault ${chatId}`);
  }

  // Make sure the forum flag is on (idempotent; Telegram returns true when it
  // already is).
  await client
    .invoke(new Api.channels.ToggleForum({ channel, enabled: true }))
    .catch(() => undefined);

  // ---- the bot -----------------------------------------------------------
  const me = await bot<{ id: number; username?: string }>('getMe', {});
  if (!me.ok || !me.result?.username) {
    fail('getMe', me);
  }
  const botUsername = me.result!.username!;
  const botEntity = await client.getInputEntity(`@${botUsername}`);

  const invite = async (entity: Api.TypeEntityLike) => {
    try {
      await client.invoke(
        new Api.channels.InviteToChannel({ channel, users: [entity] }),
      );
      return true;
    } catch (err) {
      if (/ALREADY|PARTICIPANT/i.test((err as Error).message)) return false;
      throw err;
    }
  };

  const fullRights = new Api.ChatAdminRights({
    changeInfo: true,
    postMessages: true,
    editMessages: true,
    deleteMessages: true,
    banUsers: true,
    inviteUsers: true,
    pinMessages: true,
    addAdmins: true,
    anonymous: false,
    manageCall: true,
    other: true,
    manageTopics: true,
  });

  await invite(botEntity);
  await client.invoke(
    new Api.channels.EditAdmin({
      channel,
      userId: botEntity,
      adminRights: fullRights,
      rank: 'Vault',
    }),
  );
  console.log(`bot @${botUsername} is an admin`);

  // ---- the owner ---------------------------------------------------------
  let ownerEntity: Api.TypeEntityLike | null = null;
  try {
    ownerEntity = await client.getInputEntity(OWNER_ID);
  } catch {
    try {
      ownerEntity = await client.getInputEntity('@HayreKhan');
    } catch {
      ownerEntity = null;
    }
  }

  if (ownerEntity) {
    await invite(ownerEntity);
    await client.invoke(
      new Api.channels.EditAdmin({
        channel,
        userId: ownerEntity,
        adminRights: fullRights,
        rank: 'Owner',
      }),
    );
    console.log(`owner ${OWNER_ID} is an admin`);
  } else {
    const exported = await client.invoke(
      new Api.messages.ExportChatInvite({
        peer: channel,
        title: 'Syncourse Vault · owner',
      }),
    );
    const link = (exported as Api.ChatInviteExported).link;
    await bot('sendMessage', {
      chat_id: OWNER_ID,
      text:
        `🔐 <b>${TITLE}</b>\n\n` +
        `The private vault is ready. Join once with this single-use link; ` +
        `the bot will promote you on the next setup run.\n\n${link}`,
      parse_mode: 'HTML',
      disable_web_page_preview: true,
    });
    console.log(`owner could not be resolved; sent an invite to ${OWNER_ID}`);
  }

  // ---- look and privacy --------------------------------------------------
  await bot('setChatTitle', { chat_id: chatId, title: TITLE });
  await bot('setChatDescription', { chat_id: chatId, description: ABOUT });

  try {
    const avatar = await readFile(AVATAR_PATH);
    const form = new FormData();
    form.append('chat_id', String(chatId));
    form.append(
      'photo',
      new Blob([new Uint8Array(avatar)], { type: 'image/png' }),
      'vault-avatar.png',
    );
    const res = await fetch(
      `https://api.telegram.org/bot${BOT_TOKEN}/setChatPhoto`,
      { method: 'POST', body: form, signal: AbortSignal.timeout(60_000) },
    );
    const json = (await res.json()) as BotResult<unknown>;
    if (!json.ok) console.warn(`setChatPhoto: ${json.description}`);
  } catch (err) {
    console.warn(`avatar skipped: ${(err as Error).message}`);
  }

  // ---- topics ------------------------------------------------------------
  const existing = new Map<string, number>();
  try {
    const listed = await client.invoke(
      new Api.channels.GetForumTopics({
        channel,
        offsetDate: 0,
        offsetId: 0,
        offsetTopic: 0,
        limit: 100,
      }),
    );
    for (const topic of (listed as { topics?: Api.ForumTopic[] }).topics ?? []) {
      if (topic?.title && typeof topic.id === 'number') {
        existing.set(topic.title, topic.id);
      }
    }
  } catch (err) {
    console.warn(`topic listing failed: ${(err as Error).message}`);
  }

  const topics: Partial<Record<VaultTopicKey, number>> = {};
  let createdTopics = 0;
  for (const spec of VAULT_TOPICS) {
    const found = existing.get(spec.title);
    if (found) {
      topics[spec.key] = found;
      continue;
    }
    const result = await bot<{ message_thread_id: number }>('createForumTopic', {
      chat_id: chatId,
      name: spec.title,
      icon_color: spec.color,
    });
    if (!result.ok || !result.result?.message_thread_id) {
      fail(`createForumTopic ${spec.title}`, result);
    }
    topics[spec.key] = result.result!.message_thread_id;
    createdTopics++;
    console.log(`  + ${spec.title}`);
  }
  console.log(
    `topics: ${Object.keys(topics).length} ready (${createdTopics} created)`,
  );

  // ---- pinned guide ------------------------------------------------------
  if (topics.start && !config.guideMessageId) {
    const sent = await bot<{ message_id: number }>('sendMessage', {
      chat_id: chatId,
      message_thread_id: topics.start,
      text: GUIDE,
      parse_mode: 'HTML',
      disable_web_page_preview: true,
    });
    if (sent.ok && sent.result?.message_id) {
      config.guideMessageId = sent.result.message_id;
      await bot('pinChatMessage', {
        chat_id: chatId,
        message_id: sent.result.message_id,
        disable_notification: true,
      });
      console.log('pinned the Start Here guide');
    } else {
      console.warn(`guide not sent: ${sent.description ?? 'unknown error'}`);
    }
  }

  config = {
    chatId,
    rawId,
    accessHash,
    title: TITLE,
    about: ABOUT,
    createdAt: config.createdAt ?? new Date().toISOString(),
    topics,
    guideMessageId: config.guideMessageId ?? null,
  };
  await writeFile(CONFIG_PATH, `${JSON.stringify(config, null, 2)}\n`);

  // ---- privacy -----------------------------------------------------------
  // These are the last calls on purpose: the group, topics and guide are
  // already written to the config above, so a rate limit or a dropped
  // connection here cannot lose the vault itself.
  await client
    .invoke(new Api.messages.ToggleNoForwards({ peer: channel, enabled: true }))
    .catch((err) => console.warn(`no-forwards: ${(err as Error).message}`));
  await client
    .invoke(
      new Api.channels.ToggleParticipantsHidden({ channel, enabled: true }),
    )
    .catch((err) => console.warn(`hidden members: ${(err as Error).message}`));
  await client
    .invoke(new Api.channels.TogglePreHistoryHidden({ channel, enabled: true }))
    .catch((err) => console.warn(`hidden history: ${(err as Error).message}`));
  await client
    .invoke(new Api.channels.ToggleJoinRequest({ channel, enabled: false }))
    .catch(() => undefined);
  console.log('privacy: no forwards, hidden members, hidden history, invite-only');

  console.log('');
  console.log('vault ready');
  console.log(`  title:  ${TITLE}`);
  console.log(`  chat:   ${chatId}`);
  console.log(`  topics: ${Object.keys(topics).length}`);
  console.log(`  config: ${CONFIG_PATH}`);
}

main()
  .catch((err) => {
    console.error(err);
    // `process.exitCode` leaves the GramJS socket and update loop open, so a
    // revoked session or a failed RPC kept the step "in progress" until the
    // job timeout. Exiting here surfaces the real error immediately.
    process.exit(1);
  });

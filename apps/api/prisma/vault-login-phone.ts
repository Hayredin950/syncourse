/**
 * Phone-code login for the dedicated automation account, split into two runs.
 *
 * The QR flow is fast but its token lives for about thirty seconds, and
 * GitHub's raw-file cache is longer than that. The phone code is valid for
 * several minutes, which gives a person time to read it from the app.
 *
 *   MODE=send   TELEGRAM_AUTOMATION_PHONE=+... npx tsx apps/api/prisma/vault-login-phone.ts
 *   MODE=signin CODE=12345 npx tsx apps/api/prisma/vault-login-phone.ts
 *
 * `send` stores the unauthorised StringSession and the `phoneCodeHash` on the
 * temporary `vault-login-state` branch. `signin` reads it back, completes the
 * login and prints the final StringSession. Both branches are deleted after
 * the session is stored as the TELEGRAM_USER_SESSION secret.
 */
import { TelegramClient, Api } from 'telegram';
import { StringSession } from 'telegram/sessions';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { assertAutomationAccount, AUTOMATION_USER_ID } from './lib/automation-account';

const BRANCH = process.env.VAULT_LOGIN_STATE_BRANCH || 'vault-login-state';
const STATE_PATH = 'vault-login-state.json';
const MODE = (process.env.MODE || '').trim();
const PHONE = (process.env.TELEGRAM_AUTOMATION_PHONE || '').trim();
const CODE = (process.env.CODE || '').trim();
const PASSWORD = (process.env.TELEGRAM_AUTOMATION_PASSWORD || '').trim();
const API_ID = Number(process.env.TELEGRAM_API_ID);
const API_HASH = (process.env.TELEGRAM_API_HASH || '').trim();

interface LoginState {
  session: string;
  phone: string;
  phoneCodeHash: string;
}

function git(args: string[]): string {
  return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
}

function saveState(state: LoginState): void {
  writeFileSync(STATE_PATH, `${JSON.stringify(state)}\n`);
  git(['checkout', '-B', BRANCH]);
  git(['add', STATE_PATH]);
  git(['commit', '-m', 'vault login: phone-code state']);
  git(['push', '-f', 'origin', BRANCH]);
  console.log(`state saved to ${BRANCH}/${STATE_PATH}`);
}

function loadState(): LoginState {
  git(['fetch', 'origin', BRANCH]);
  return JSON.parse(git(['show', `origin/${BRANCH}:${STATE_PATH}`])) as LoginState;
}

async function send(): Promise<void> {
  if (!PHONE) throw new Error('TELEGRAM_AUTOMATION_PHONE is missing');
  const session = new StringSession('');
  const client = new TelegramClient(session, API_ID, API_HASH, {
    connectionRetries: 5,
    useWSS: false,
  });
  await client.connect();
  try {
    const sent = (await client.invoke(
      new Api.auth.SendCode({
        phoneNumber: PHONE,
        apiId: API_ID,
        apiHash: API_HASH,
        settings: new Api.CodeSettings({}),
      }),
    )) as Api.auth.SentCode;
    saveState({
      session: session.save(),
      phone: PHONE,
      phoneCodeHash: sent.phoneCodeHash,
    });
    console.log('CODE_SENT');
    console.log(`type: ${sent.type.className}`);
    if (sent.nextType) console.log(`next: ${sent.nextType.className}`);
  } finally {
    await client.disconnect().catch(() => undefined);
  }
}

async function signin(): Promise<void> {
  if (!CODE) throw new Error('CODE is missing');
  const state = loadState();
  const session = new StringSession(state.session);
  const client = new TelegramClient(session, API_ID, API_HASH, {
    connectionRetries: 5,
    useWSS: false,
  });
  await client.connect();
  try {
    try {
      await client.invoke(
        new Api.auth.SignIn({
          phoneNumber: state.phone,
          phoneCodeHash: state.phoneCodeHash,
          phoneCode: CODE,
        }),
      );
    } catch (err) {
      if ((err as { errorMessage?: string }).errorMessage !== 'SESSION_PASSWORD_NEEDED') {
        throw err;
      }
      if (!PASSWORD) {
        throw new Error(
          'Two-step verification is on. Add TELEGRAM_AUTOMATION_PASSWORD and re-run the signin step.',
        );
      }
      await client.signInWithPassword(
        { apiId: API_ID, apiHash: API_HASH },
        {
          password: async () => PASSWORD,
          onError: async (err) => {
            console.error(`Two-step error: ${err.message}`);
            return true;
          },
        },
      );
    }

    const me = await client.getMe();
    assertAutomationAccount(me as { id?: unknown } | null);
    console.log(`Logged in as @${(me as { username?: string }).username ?? 'unknown'} (${String((me as { id?: unknown }).id)}).`);
    console.log('Expected automation account:', AUTOMATION_USER_ID);
    console.log('SESSION_BEGIN');
    console.log(session.save());
    console.log('SESSION_END');
  } finally {
    await client.disconnect().catch(() => undefined);
  }
}

async function main(): Promise<void> {
  if (!Number.isFinite(API_ID) || API_ID <= 0) throw new Error('TELEGRAM_API_ID is missing');
  if (!API_HASH) throw new Error('TELEGRAM_API_HASH is missing');
  if (MODE === 'send') return send();
  if (MODE === 'signin') return signin();
  throw new Error('MODE must be "send" or "signin"');
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });

/**
 * One-time login for the dedicated Telegram automation account.
 *
 * Run this locally, never in CI:
 *
 *   TELEGRAM_API_ID=… TELEGRAM_API_HASH=… TELEGRAM_AUTOMATION_PHONE=… \
 *     npx tsx prisma/automation-login.ts
 *
 * It asks Telegram for the login code and, when 2FA is enabled, the password.
 * The resulting StringSession is printed once. Put it in the GitHub secret
 * `TELEGRAM_USER_SESSION`; do not commit it, paste it in chat, or store it in
 * Vercel.
 *
 * The account id is checked against TELEGRAM_AUTOMATION_USER_ID (default
 * 8935285901, the dedicated syncourse101 account) before the session is
 * printed. A wrong account — including the owner's main account — aborts and
 * prints nothing.
 */
import { TelegramClient } from 'telegram';
import { StringSession } from 'telegram/sessions';
import { createInterface } from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { assertAutomationAccount, AUTOMATION_USER_ID } from './lib/automation-account';

async function main() {
  const apiId = Number(process.env.TELEGRAM_API_ID);
  const apiHash = process.env.TELEGRAM_API_HASH ?? '';
  const phone = (process.env.TELEGRAM_AUTOMATION_PHONE ?? '').trim();

  if (!Number.isFinite(apiId) || apiId <= 0) {
    throw new Error('TELEGRAM_API_ID is missing.');
  }
  if (!apiHash) throw new Error('TELEGRAM_API_HASH is missing.');
  if (!phone) {
    throw new Error(
      'TELEGRAM_AUTOMATION_PHONE is missing. Use the dedicated account number, never the main one.',
    );
  }

  const rl = createInterface({ input, output });
  const session = new StringSession('');
  const client = new TelegramClient(session, apiId, apiHash, {
    connectionRetries: 5,
    useWSS: false,
  });

  try {
    await client.start({
      phoneNumber: async () => phone,
      phoneCode: async () => (await rl.question('Telegram login code: ')).trim(),
      password: async () => (await rl.question('Two-step password: ')).trim(),
      onError: (err) => {
        console.error(err.message);
      },
    });

    const me = (await client.getMe()) as { id?: unknown; username?: string | null };
    assertAutomationAccount(me);
    console.log(`\nLogged in as @${me.username ?? 'unknown'} (${String(me.id)}).`);
    console.log('Expected automation account:', AUTOMATION_USER_ID);
    console.log('\nTELEGRAM_USER_SESSION (store as a GitHub secret, then clear your shell):\n');
    console.log(session.save());
    console.log('\nDone. Do not commit this string.');
  } finally {
    rl.close();
    await client.disconnect().catch(() => undefined);
  }
}

main().catch((err) => {
  console.error(`\nAborted: ${(err as Error).message}`);
  process.exitCode = 1;
});

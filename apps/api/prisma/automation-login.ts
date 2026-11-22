/**
 * One-time login for the dedicated Telegram automation account.
 *
 * Run this locally, never in CI:
 *
 *   npx tsx --env-file=.env prisma/automation-login.ts
 *
 * QR is the default because Telegram often will not send an SMS to an account
 * that is already active on a phone. Scan the printed code with the target
 * account (syncourse101):
 *
 *   Telegram → Settings → Devices → Link Desktop Device
 *
 * If QR is not possible, the phone-code flow is still available:
 *
 *   TELEGRAM_AUTOMATION_PHONE=… npx tsx --env-file=.env prisma/automation-login.ts --phone
 *
 * The script asks for the 2FA password when Telegram requires it. The resulting
 * StringSession is printed once. Put it in the GitHub secret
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
import { toQR } from 'toqr';
import { assertAutomationAccount, AUTOMATION_USER_ID } from './lib/automation-account';

/** Render a QR as two-character blocks, with a two-module quiet zone. */
function renderQr(text: string): void {
  const modules = toQR(text);
  const size = Math.round(Math.sqrt(modules.length));
  // Four modules of quiet zone is what the QR spec asks for; two often scans
  // but four is the difference between "works" and "works every time".
  const quiet = 4;
  const dark = '██';
  const light = '  ';
  const lines: string[] = [];
  for (let y = -quiet; y < size + quiet; y++) {
    let line = '';
    for (let x = -quiet; x < size + quiet; x++) {
      const on =
        x >= 0 && x < size && y >= 0 && y < size && modules[y * size + x] === 1;
      line += on ? dark : light;
    }
    lines.push(line);
  }
  // A dark-on-light terminal is the common case; keep the QR inside a light
  // block so the scanner sees the quiet zone even on a dark theme.
  console.log(lines.join('\n'));
}

async function main() {
  const apiId = Number(process.env.TELEGRAM_API_ID);
  const apiHash = process.env.TELEGRAM_API_HASH ?? '';
  const phone = (process.env.TELEGRAM_AUTOMATION_PHONE ?? '').trim();
  const usePhone = process.argv.includes('--phone') || process.argv.includes('--code');

  if (!Number.isFinite(apiId) || apiId <= 0) {
    throw new Error('TELEGRAM_API_ID is missing.');
  }
  if (!apiHash) throw new Error('TELEGRAM_API_HASH is missing.');
  if (usePhone && !phone) {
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
    await client.connect();

    let me: { id?: unknown; username?: string | null };
    if (usePhone) {
      console.log('Phone-code login. If no SMS arrives, rerun without --phone for QR.\n');
      me = (await client.signInUser(
        { apiId, apiHash },
        {
          phoneNumber: async () => phone,
          phoneCode: async (isCodeViaApp) => {
            console.log(
              isCodeViaApp
                ? 'Telegram sent the code to the app (not SMS). Check the active session on syncourse101.'
                : 'Telegram sent the code by SMS.',
            );
            return (await rl.question('Telegram login code: ')).trim();
          },
          password: async (hint) =>
            (await rl.question(`Two-step password${hint ? ` (${hint})` : ''}: `)).trim(),
          onError: async (err) => {
            console.error(`Login error: ${err.message}`);
            return true;
          },
        },
      )) as { id?: unknown; username?: string | null };
    } else {
      console.log(
        '\nQR login. Scan this with the Telegram app on syncourse101:\n' +
          '  Settings → Devices → Link Desktop Device\n',
      );
      me = (await client.signInUserWithQrCode(
        { apiId, apiHash },
        {
          qrCode: async (code) => {
            const url = `tg://login?token=${code.token.toString('base64url')}`;
            const left = Math.max(0, Math.round(code.expires - Date.now() / 1000));
            // Clear the previous code so only one scannable QR is on screen.
            if (process.stdout.isTTY) process.stdout.write('\x1b[2J\x1b[H');
            console.log(
              `Scan with syncourse101 (${left}s left — a fresh code replaces this one):\n`,
            );
            renderQr(url);
            console.log('\nWaiting for the scan…');
          },
          password: async (hint) =>
            (await rl.question(`Two-step password${hint ? ` (${hint})` : ''}: `)).trim(),
          onError: async (err) => {
            console.error(`\nLogin error: ${err.message}`);
            return true;
          },
        },
      )) as { id?: unknown; username?: string | null };
    }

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

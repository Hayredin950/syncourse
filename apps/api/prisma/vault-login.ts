/**
 * Re-login the dedicated automation account and publish a scannable QR.
 *
 * The normal flow is `automation-login.ts` on a laptop: it prints a terminal QR
 * and the resulting StringSession. This variant exists for the case where the
 * saved session was revoked and nobody is at a terminal. It renders the QR to
 * `qr.png`, force-pushes it to a temporary branch, and waits for the scan. The
 * QR rotates every ~30 seconds, so the file is replaced on every refresh.
 *
 * The session string is printed only after the account id has been checked.
 * Run this in the private repository and delete the run afterwards.
 *
 *   npx tsx apps/api/prisma/vault-login.ts
 *
 * Optional: TELEGRAM_AUTOMATION_PASSWORD for two-step verification.
 */
import { TelegramClient } from 'telegram';
import { StringSession } from 'telegram/sessions';
import { execFileSync } from 'node:child_process';
import sharp from 'sharp';
import { toQR } from 'toqr';
import { assertAutomationAccount, AUTOMATION_USER_ID } from './lib/automation-account';

const BRANCH = process.env.VAULT_LOGIN_BRANCH || 'vault-login-qr';
const QR_PATH = 'qr.png';

async function publishQr(url: string): Promise<void> {
  const modules = toQR(url);
  const size = Math.round(Math.sqrt(modules.length));
  const quiet = 4;
  const scale = 10;
  const dim = (size + quiet * 2) * scale;
  const raw = Buffer.alloc(dim * dim * 3, 255);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (modules[y * size + x] !== 1) continue;
      for (let dy = 0; dy < scale; dy++) {
        for (let dx = 0; dx < scale; dx++) {
          const px = ((y + quiet) * scale + dy) * dim + (x + quiet) * scale + dx;
          raw[px * 3] = 0;
          raw[px * 3 + 1] = 0;
          raw[px * 3 + 2] = 0;
        }
      }
    }
  }

  await sharp(raw, { raw: { width: dim, height: dim, channels: 3 } })
    .png()
    .toFile(QR_PATH);

  try {
    execFileSync('git', ['checkout', '-B', BRANCH], { stdio: 'inherit' });
    execFileSync('git', ['add', QR_PATH], { stdio: 'inherit' });
    execFileSync('git', ['commit', '-m', 'vault login: refresh QR'], {
      stdio: 'inherit',
    });
    execFileSync('git', ['push', '-f', 'origin', BRANCH], { stdio: 'inherit' });
    console.log(`QR published to ${BRANCH}/${QR_PATH}`);
  } catch (err) {
    console.warn(`QR push failed: ${(err as Error).message}`);
  }
}

async function main() {
  const apiId = Number(process.env.TELEGRAM_API_ID);
  const apiHash = (process.env.TELEGRAM_API_HASH || '').trim();
  const password = (process.env.TELEGRAM_AUTOMATION_PASSWORD || '').trim();
  if (!Number.isFinite(apiId) || apiId <= 0) throw new Error('TELEGRAM_API_ID is missing');
  if (!apiHash) throw new Error('TELEGRAM_API_HASH is missing');

  const session = new StringSession('');
  const client = new TelegramClient(session, apiId, apiHash, {
    connectionRetries: 5,
    useWSS: false,
  });

  try {
    await client.connect();
    console.log('Waiting for a scan by syncourse101…');
    const me = (await client.signInUserWithQrCode(
      { apiId, apiHash },
      {
        qrCode: async (code) => {
          const url = `tg://login?token=${code.token.toString('base64url')}`;
          const left = Math.max(0, Math.round(code.expires - Date.now() / 1000));
          console.log(`new QR (${left}s left)`);
          await publishQr(url);
        },
        password: async (hint) => {
          if (!password) {
            const suffix = hint ? ` (${hint})` : '';
            throw new Error(
              `Two-step verification is on${suffix}. Add the repository secret TELEGRAM_AUTOMATION_PASSWORD and re-run.`,
            );
          }
          return password;
        },
        onError: async (err) => {
          console.error(`Login error: ${err.message}`);
          return true;
        },
      },
    )) as { id?: unknown; username?: string | null };

    assertAutomationAccount(me);
    console.log(`Logged in as @${me.username ?? 'unknown'} (${String(me.id)}).`);
    console.log('Expected automation account:', AUTOMATION_USER_ID);
    console.log('SESSION_BEGIN');
    console.log(session.save());
    console.log('SESSION_END');
  } finally {
    await client.disconnect().catch(() => undefined);
  }
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });

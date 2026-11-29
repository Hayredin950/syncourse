/**
 * Read-only diagnostic for the vault automation account.
 *
 * Prints the signed-in account and the groups/channels it owns, then exits.
 * It never creates, edits or deletes anything. Use it when `vault-group.ts`
 * appears stuck: it answers "is the session valid?" and "was the group already
 * created by an interrupted run?" without touching the config.
 */
import { TelegramClient, Api } from 'telegram';
import { StringSession } from 'telegram/sessions';
import { assertAutomationAccount } from './lib/automation-account';

const client = new TelegramClient(
  new StringSession((process.env.TELEGRAM_USER_SESSION || '').trim()),
  Number(process.env.TELEGRAM_API_ID),
  (process.env.TELEGRAM_API_HASH || '').trim(),
  {
    connectionRetries: 3,
    useWSS: true,
    autoReconnect: false,
    requestRetries: 2,
    floodSleepThreshold: 30,
  },
);

async function main() {
  console.log('connecting…');
  await client.connect();
  console.log('connected');

  const me = await client.getMe();
  const id = String((me as { id?: unknown })?.id ?? '');
  console.log(
    'me',
    JSON.stringify({ id, username: (me as { username?: string })?.username }),
  );
  assertAutomationAccount(me as { id?: unknown } | null);

  const dialogs = await client.getDialogs({ limit: 100 });
  console.log('dialogs', dialogs.length);
  for (const dialog of dialogs) {
    const entity = dialog.entity as Api.Channel;
    if (entity?.className === 'Channel') {
      console.log(
        JSON.stringify({
          id: String(entity.id),
          title: entity.title,
          megagroup: !!entity.megagroup,
          creator: !!entity.creator,
          forum: !!(entity as { forum?: boolean }).forum,
        }),
      );
    }
  }
}

main()
  .then(() => client.disconnect())
  .then(() => process.exit(0))
  .catch(async (err) => {
    console.error(err);
    try {
      await client.disconnect();
    } catch {
      /* ignore */
    }
    process.exit(1);
  });

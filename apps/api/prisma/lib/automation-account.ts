/**
 * The one Telegram account automation is allowed to log in as.
 *
 * Scanning and large downloads run as the bot by default. When a personal
 * account is needed (the bot MTProto ceiling is ~2 GB), it must be the
 * dedicated automation account — never the owner's main account. The id is
 * checked after login and before any file is touched, so a stale or wrong
 * session string fails closed instead of quietly working from the wrong
 * identity.
 */
export const AUTOMATION_USER_ID =
  (process.env.TELEGRAM_AUTOMATION_USER_ID ?? '8935285901').trim();

export interface SessionIdentity {
  id?: unknown;
  username?: string | null;
}

export function assertAutomationAccount(me: SessionIdentity | null | undefined): void {
  const id = me?.id == null ? '' : String(me.id);
  if (!id) {
    throw new Error('Could not read the Telegram account id after login.');
  }
  if (id !== AUTOMATION_USER_ID) {
    throw new Error(
      `Refusing to run as ${id}. Automation must use the dedicated account ` +
        `${AUTOMATION_USER_ID} (syncourse101), not the owner's main account.`,
    );
  }
}

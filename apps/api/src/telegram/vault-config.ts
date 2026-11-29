/**
 * Runtime view of the vault configuration written by
 * `apps/api/prisma/vault-group.ts`.
 *
 * The chat id and topic thread ids are not secrets — they only address a
 * private group — so they are committed instead of being duplicated into a
 * Vercel environment variable. `TELEGRAM_VAULT_CHAT_ID` still wins when it is
 * set, which keeps existing deployments and one-off scripts working.
 */
import raw from './vault-config.json';
import type { VaultTopicKey } from './vault-plan';

export interface VaultConfigFile {
  chatId: number | null;
  title: string;
  about: string;
  createdAt: string | null;
  topics: Partial<Record<VaultTopicKey, number>>;
}

export const VAULT_CONFIG = raw as VaultConfigFile;

/** The configured vault, or `null` when the group has not been created yet. */
export function configuredVaultChatId(): number | null {
  const fromEnv = (process.env.TELEGRAM_VAULT_CHAT_ID || '').trim();
  if (fromEnv) {
    const id = Number(fromEnv);
    if (Number.isFinite(id) && id !== 0) return id;
  }
  const id = VAULT_CONFIG.chatId;
  return typeof id === 'number' && Number.isFinite(id) && id !== 0 ? id : null;
}

/** The topic a shelf should be posted to, or `undefined` for General. */
export function vaultThreadId(key: VaultTopicKey): number | undefined {
  const id = VAULT_CONFIG.topics[key];
  return typeof id === 'number' && id > 0 ? id : undefined;
}

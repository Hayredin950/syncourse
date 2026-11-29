/**
 * Runtime view of the vault configuration written by
 * `apps/api/prisma/vault-group.ts`.
 *
 * The chat id and topic thread ids are not secrets — they only address a
 * private group — so they are committed instead of being duplicated into a
 * Vercel environment variable. The committed file wins; `TELEGRAM_VAULT_CHAT_ID`
 * is only a fallback for a deployment that has no config yet. A stale env value
 * used to override the file, which silently sent new copies back to the old
 * admin DM after the forum existed.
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
  const id = VAULT_CONFIG.chatId;
  if (typeof id === 'number' && Number.isFinite(id) && id !== 0) return id;
  const fromEnv = (process.env.TELEGRAM_VAULT_CHAT_ID || '').trim();
  if (fromEnv) {
    const envId = Number(fromEnv);
    if (Number.isFinite(envId) && envId !== 0) return envId;
  }
  return null;
}

/** The topic a shelf should be posted to, or `undefined` for General. */
export function vaultThreadId(key: VaultTopicKey): number | undefined {
  const id = VAULT_CONFIG.topics[key];
  return typeof id === 'number' && id > 0 ? id : undefined;
}

/**
 * Bot links: the URLs the bot shows as buttons, and the membership gate.
 *
 * Pure helpers only — no Nest or Prisma imports — so the admin API, the bot and
 * the web console's validation all read a link the same way. A link is stored
 * in one of three shapes:
 *
 *   telegram  a public channel/group. `chatRef` is what getChatMember needs.
 *   external  any http(s) URL.
 *   internal  a path on this site (`/premium`) or a full URL; a path is
 *             expanded with the app URL when shown. Custom schemes are refused
 *             because Telegram only accepts http(s) in a URL button.
 *
 * Only a telegram link with a public @username can be a gate, because Telegram
 * will not tell a bot who is in a private invite. The admin UI and the API both
 * refuse to save one that could never pass.
 */

export const BOT_LINK_KINDS = ['telegram', 'external', 'internal'] as const;
export type BotLinkKind = (typeof BOT_LINK_KINDS)[number];

export const BOT_LINK_ACTIONS = ['join', 'view', 'open'] as const;
export type BotLinkAction = (typeof BOT_LINK_ACTIONS)[number];

export interface BotLinkInput {
  label?: string;
  url?: string;
  kind?: string;
  action?: string;
  chatRef?: string | null;
  requireJoin?: boolean;
  enabled?: boolean;
  position?: number;
}

export interface BotLinkShape {
  url: string;
  kind: BotLinkKind;
  action: BotLinkAction;
  chatRef: string | null;
  label: string;
  requireJoin: boolean;
}

const ACTION_WORD: Record<BotLinkAction, string> = {
  join: 'Join',
  view: 'View',
  open: 'Open',
};

/** The verb to put in front of a link's label. */
export function actionWord(action: string): string {
  return ACTION_WORD[(BOT_LINK_ACTIONS as readonly string[]).includes(action) ? (action as BotLinkAction) : 'open'];
}

/**
 * Read a Telegram link or @username. Returns the canonical web URL and the
 * `@username` (or numeric id) that getChatMember accepts.
 *
 * Invite links (`t.me/+hash`, `t.me/joinchat/…`) are kept as URLs but have no
 * chatRef: a bot cannot ask who is in them.
 */
export function parseTelegramLink(
  raw: string,
): { url: string; chatRef: string | null } | null {
  const value = raw.trim();
  if (!value) return null;

  const username = value.match(/^@([A-Za-z][A-Za-z0-9_]{3,31})$/);
  if (username) {
    return { url: `https://t.me/${username[1]}`, chatRef: `@${username[1]}` };
  }

  const tgResolve = value.match(/^tg:\/\/resolve\?(?:[^#]*&)?domain=([A-Za-z][A-Za-z0-9_]{3,31})/i);
  if (tgResolve) {
    return { url: `https://t.me/${tgResolve[1]}`, chatRef: `@${tgResolve[1]}` };
  }

  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? value : `https://${value}`);
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  if (host !== 't.me' && host !== 'telegram.me' && host !== 'telegram.dog') return null;

  const path = url.pathname.replace(/^\/+/, '');
  if (!path) return { url: `https://t.me/${path}`, chatRef: null };
  // Invite / joinchat / addstickers / share links are not a chat identity.
  if (path.startsWith('+') || /^(joinchat|addstickers|share|s)\//i.test(path)) {
    return { url: `https://t.me/${path}`, chatRef: null };
  }
  const userPart = path.split('/')[0].replace(/^@/, '');
  if (!/^[A-Za-z][A-Za-z0-9_]{3,31}$/.test(userPart)) {
    return { url: `https://t.me/${path}`, chatRef: null };
  }
  return { url: `https://t.me/${userPart}`, chatRef: `@${userPart}` };
}

/** Numeric chat ids (`-100…`) and `@usernames` both work as chatRef values. */
export function normaliseChatRef(raw: string | null | undefined): string | null {
  const value = (raw ?? '').trim();
  if (!value) return null;
  if (/^-?\d{5,}$/.test(value)) return value;
  const username = value.replace(/^@/, '');
  return /^[A-Za-z][A-Za-z0-9_]{3,31}$/.test(username) ? `@${username}` : null;
}

/**
 * The gate links that still need an action.
 *
 * Telegram's answer is authoritative: `joined: true` means the reader is
 * already in that chat, so the prompt must not offer the same join button
 * again. `null` means "could not ask" and stays in the list with the fallback
 * wording, because hiding it would lock out a member during an API outage.
 */
export function pendingGateLinks<T>(
  checks: { link: T; joined: boolean | null }[],
): T[] {
  return checks.filter((check) => check.joined !== true).map((check) => check.link);
}

/**
 * Validate and canonicalise a dashboard link. Returns an error string instead
 * of throwing so the caller can pick its own HTTP shape.
 */
export function prepareBotLink(
  input: BotLinkInput,
): { value: BotLinkShape } | { error: string } {
  const label = (input.label ?? '').trim();
  if (!label) return { error: 'A button label is required.' };
  if (label.length > 64) return { error: 'Keep the button label under 64 characters.' };

  const kind = ((BOT_LINK_KINDS as readonly string[]).includes(input.kind ?? '')
    ? input.kind
    : 'telegram') as BotLinkKind;
  const action = ((BOT_LINK_ACTIONS as readonly string[]).includes(input.action ?? '')
    ? input.action
    : kind === 'telegram'
      ? 'join'
      : 'open') as BotLinkAction;

  const raw = (input.url ?? '').trim();
  if (!raw) return { error: 'A link or @username is required.' };

  let url = raw;
  let chatRef = normaliseChatRef(input.chatRef);

  if (kind === 'telegram') {
    const parsed = parseTelegramLink(raw);
    if (!parsed) {
      return { error: 'Use a public t.me link or an @username for a Telegram link.' };
    }
    url = parsed.url;
    chatRef = chatRef ?? parsed.chatRef;
  } else if (kind === 'external') {
    try {
      const parsed = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`);
      if (!/^https?:$/.test(parsed.protocol)) throw new Error('not http');
      url = parsed.toString();
    } catch {
      return { error: 'An external link must start with http:// or https://.' };
    }
    chatRef = null;
  } else {
    // internal: a page on this site. Bot API buttons need http(s), so a custom
    // scheme is refused here rather than producing a message Telegram rejects.
    if (!raw.startsWith('/') && !/^https?:\/\//i.test(raw)) {
      return { error: 'An internal link must be a path like /premium.' };
    }
    url = raw;
    chatRef = null;
  }

  const requireJoin = input.requireJoin === true && kind === 'telegram';
  if (input.requireJoin === true && kind !== 'telegram') {
    return { error: 'Only a Telegram channel or group can be required before using the bot.' };
  }
  if (requireJoin && !chatRef) {
    return {
      error:
        'Membership cannot be checked for a private invite link. Use the channel or group’s public @username.',
    };
  }

  return {
    value: {
      label,
      url,
      kind,
      action,
      chatRef: chatRef ?? null,
      requireJoin,
    },
  };
}

/**
 * The URL to put in an inline button. Telegram accepts http(s) URLs; internal
 * paths are expanded against the site so a tap opens the web app.
 */
export function botLinkHref(
  link: { url: string; kind: string },
  appUrl: string,
): string {
  const base = appUrl.replace(/\/+$/, '');
  if (link.kind === 'internal' && link.url.startsWith('/')) return `${base}${link.url}`;
  return link.url;
}

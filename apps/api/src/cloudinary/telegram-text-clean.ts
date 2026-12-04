/**
 * Telegram link guard for text fields.
 *
 * Resource notes, summaries and course descriptions are copied from the same
 * source posts as the images, so they can carry the original channel's
 * `t.me/...` link or `@handle`. The pixel guard cannot see those, and leaving
 * them means a reader is sent to someone else's channel. This is the text
 * equivalent: every foreign Telegram link/handle becomes ours.
 *
 * Only Telegram-shaped text is touched. Ordinary prose, emails and code blocks
 * are left exactly as written.
 */
import { DEFAULT_CHANNEL_URL, isOurHandle } from './channel';
import { isCodeDecorator } from './telegram-text-guard';

export interface TextRedaction {
  text: string;
  replaced: string[];
}

/** `https://t.me/Name/123`, `t.me/Name`, `telegram.me/Name`, … */
const TELEGRAM_URL = /(?<![\w/])(?:https?:\/\/)?(?:www\.)?(?:t\.me|telegram\.me|telegram\.dog)\/[^\s<>"'`)\]]+/gi;
/** A bare `@name` that is not part of an email or another word. */
const TELEGRAM_HANDLE = /(?<![\w@/])@([A-Za-z][A-Za-z0-9_]{4,31})\b/g;

/** A URL's channel name, or null when it is an invite link / unparseable. */
function urlHandle(match: string): string | null {
  const name = /(?:t\.me|telegram\.me|telegram\.dog)\/([^/?#\s]+)/i.exec(match)?.[1];
  if (!name) return null;
  return decodeURIComponent(name).replace(/^@/, '').replace(/[.,;:!?]+$/, '');
}

function replaceUrls(segment: string, channelUrl: string, replaced: string[]): string {
  let out = segment.replace(TELEGRAM_URL, (match) => {
    const name = urlHandle(match);
    // Invite links are never ours; a plain `t.me/<name>` that already points at
    // us is left byte-identical.
    if (name && !name.startsWith('+') && isOurHandle(name, channelUrl)) return match;
    replaced.push(match);
    return channelUrl;
  });
  out = out.replace(TELEGRAM_HANDLE, (match, name: string) => {
    if (isCodeDecorator(name) || isOurHandle(name, channelUrl)) return match;
    replaced.push(match);
    return `@${(new URL(channelUrl).pathname.replace(/^\//, '') || 'syncourse1').replace(/^@/, '')}`;
  });
  return out;
}

/**
 * Replace foreign Telegram URLs and handles in a piece of text.
 *
 * Fenced and inline code are preserved: a Python decorator or an email in a
 * note is not a channel link.
 */
export function redactTelegramTextInString(
  input: string | null | undefined,
  channelUrl = DEFAULT_CHANNEL_URL,
): TextRedaction {
  if (!input) return { text: input ?? '', replaced: [] };
  const replaced: string[] = [];

  // Split on fenced code, keeping the fences in the output.
  const parts = input.split(/(```[\s\S]*?```)/g);
  const out = parts.map((part) => {
    if (part.startsWith('```')) return part;
    // Protect inline code spans too.
    const pieces = part.split(/(`[^`]*`)/g);
    return pieces
      .map((piece) => (piece.startsWith('`') ? piece : replaceUrls(piece, channelUrl, replaced)))
      .join('');
  });

  return { text: out.join(''), replaced };
}

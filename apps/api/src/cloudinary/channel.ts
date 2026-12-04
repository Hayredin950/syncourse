/**
 * The channel every cleaned image should point at.
 *
 * Kept in its own module so the QR guard and the handle guard agree on what
 * "ours" means without importing each other.
 */
export const DEFAULT_CHANNEL_URL = 'https://t.me/syncourse1';

/** The channel's @name, lower-cased, or null when the URL is not a t.me link. */
export function channelUsername(channelUrl = DEFAULT_CHANNEL_URL): string | null {
  try {
    const url = new URL(channelUrl);
    if (!/(^|\.)t\.me$/i.test(url.hostname) && !/(^|\.)telegram\.me$/i.test(url.hostname)) {
      return null;
    }
    const first = url.pathname.split('/').filter(Boolean)[0];
    return first ? decodeURIComponent(first).replace(/^@/, '').toLowerCase() : null;
  } catch {
    return null;
  }
}

/** The handle to paint on a cleaned image, e.g. `@syncourse1`. */
export function channelHandle(channelUrl = DEFAULT_CHANNEL_URL): string {
  return `@${channelUsername(channelUrl) ?? 'syncourse1'}`;
}

/** Levenshtein distance, capped at `max` to keep the scan cheap. */
function editDistance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      const value = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + cost);
      row.push(value);
      if (value < best) best = value;
    }
    if (best > max) return max + 1;
    prev = row;
  }
  return prev[b.length];
}

/**
 * True when a handle belongs to us.
 *
 * OCR misreads our own handle in small type — `syncourse1` becomes
 * `syncourseI` or even `Asyncoursel` when the `@` bleeds into the next glyph —
 * so an exact match is not enough. Anything within a couple of edits of our
 * name counts as ours. Without that, a cleaned cover would be repainted again
 * on every scan.
 */
export function isOurHandle(name: string, channelUrl = DEFAULT_CHANNEL_URL): boolean {
  const clean = name
    .trim()
    .replace(/^@/, '')
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, '');
  if (!clean) return false;
  const mine = (channelUsername(channelUrl) ?? 'syncourse1').replace(/[^a-z0-9_]/g, '');
  if (clean === mine) return true;
  return editDistance(clean, mine, 2) <= 2;
}

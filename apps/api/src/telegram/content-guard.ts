/**
 * Content guard — the pure half.
 *
 * Course packs are usually somebody else's ZIP, and many carry the packager's
 * own advertising: `.url` shortcuts and a `Readme.txt` pointing at other
 * Telegram channels. Those files do two bad things at once. They send our
 * readers to a competitor, and they make a paid Syncourse pack look like a
 * re-share of a free channel dump.
 *
 * This module opens the archive and answers one question: what is in here that
 * we did not put here? It never touches the network or the database, so the
 * rules can be unit-tested against real samples and reused by the scheduled
 * scanner and the admin console.
 */
import AdmZip from 'adm-zip';

export interface GuardFinding {
  /** `shortcut` = a .url file, `telegram-link` = an ad in text, `promo` = ad copy, `ad-name` = a filename that itself carries a t.me link. */
  kind: 'shortcut' | 'telegram-link' | 'promo' | 'ad-name';
  /** Archive entry (or the file name for a bare file). */
  entry: string;
  /** The link, when the finding is link-shaped. */
  url?: string;
  /** Short human note for the admin console. */
  detail?: string;
}

export interface GuardReport {
  status: 'clean' | 'flagged';
  findings: GuardFinding[];
  /**
   * Entries that are safe to drop from a ZIP: ad shortcuts and promo readmes.
   * Course material — videos, PDFs, notes, exercises — is never listed here.
   */
  removable: string[];
  /** How many entries were inspected (ZIP only). */
  entries: number;
}

export interface GuardOptions {
  /** Telegram usernames we consider ours (`syncourse`, `syncourse_bot`…). */
  allowed?: Iterable<string>;
  /** Give up on absurd archives instead of inflating a zip bomb. */
  maxEntries?: number;
  maxEntryBytes?: number;
  maxTotalBytes?: number;
}

const TEXT_EXTS = new Set([
  'txt', 'md', 'markdown', 'url', 'nfo', 'html', 'htm', 'rtf', 'ini',
  'json', 'csv', 'xml', 'yaml', 'yml', 'srt', 'vtt',
]);
const PDF_EXTS = new Set(['pdf']);
const ZIP_EXTS = new Set(['zip']);

/** `t.me/name`, `telegram.me/name`, `https://t.me/joinchat/abc`, `t.me/+invite`. */
const TG_LINK =
  /(?:https?:\/\/)?(?:t|telegram)\.me\/(?:joinchat\/)?([A-Za-z0-9_+\-]{2,})/gi;

/** Promo copy that shows up in packager readmes and one-line text files. */
const PROMO_COPY =
  /(?:to download more|more courses like|join (?:our|the|my) (?:channel|group)|free courses|daily (?:courses|updates)|subscribe to (?:our|the|my)|for more (?:courses|content))/i;

/** A readme-ish file whose whole job is advertising. */
const PROMO_NAME = /(?:^|\/)(?:readme|download|more|join|free|links?|info)(?:[^\/]*)\.(?:txt|md|url|html?|nfo)$/i;

/** The one file name a real packer uses for its ad sheet. */
const PROMO_NAME_HINT = /(?:download|more|join|free|visit|readme)/i;

function extOf(name: string): string {
  const clean = name.split('?')[0].split('#')[0];
  const m = clean.match(/\.([A-Za-z0-9]{1,7})$/);
  return m ? m[1].toLowerCase() : '';
}

function baseName(name: string): string {
  return (name.split(/[\\/]/).pop() ?? name).trim();
}

function normalizeUser(value: string): string {
  return value.replace(/^@/, '').toLowerCase();
}

function isForeign(raw: string, allowed: Set<string>): boolean {
  const name = normalizeUser(raw);
  // `+hash` is an invite link, `c/123` is a private-chat path; neither can be
  // matched against a username, so treat them as foreign unless the allowlist
  // names the exact token.
  return !allowed.has(name);
}

function linksIn(text: string): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  for (const match of text.matchAll(TG_LINK)) {
    const raw = match[1];
    if (!raw || seen.has(raw.toLowerCase())) continue;
    seen.add(raw.toLowerCase());
    found.push(raw);
  }
  return found;
}

/** PDF link annotations are plain text even when the page stream is compressed. */
function linksInPdf(buf: Buffer): string[] {
  const raw = buf.toString('latin1');
  const found = new Set<string>();
  for (const match of raw.matchAll(TG_LINK)) {
    if (match[1]) found.add(match[1]);
  }
  return [...found];
}

function scanTextEntry(
  entry: string,
  text: string,
  allowed: Set<string>,
  removable: string[],
): GuardFinding[] {
  const findings: GuardFinding[] = [];
  const isShortcut = extOf(entry) === 'url';
  for (const user of linksIn(text)) {
    if (!isForeign(user, allowed)) continue;
    findings.push({
      kind: isShortcut ? 'shortcut' : 'telegram-link',
      entry,
      url: `https://t.me/${user}`,
      detail: isShortcut
        ? `.url shortcut to another Telegram channel (@${user})`
        : `link to another Telegram channel (@${user})`,
    });
  }

  const promo = PROMO_COPY.test(text);
  const foreignCount = findings.length;
  const nameHint = PROMO_NAME_HINT.test(baseName(entry));
  if (promo && (foreignCount > 0 || nameHint)) {
    findings.push({
      kind: 'promo',
      entry,
      detail: 'advertising copy for another channel',
    });
  }

  // Only drop things that cannot be course material: a `.url` shortcut that
  // points away from us, or a readme-ish text file whose body is an ad.
  const drop =
    (extOf(entry) === 'url' && foreignCount > 0) ||
    (foreignCount > 0 && (promo || PROMO_NAME.test(entry)));
  if (drop && !removable.includes(entry)) removable.push(entry);
  return findings;
}

function dedupe(findings: GuardFinding[], limit = 60): GuardFinding[] {
  const seen = new Set<string>();
  const out: GuardFinding[] = [];
  for (const finding of findings) {
    const key = `${finding.kind}|${finding.entry}|${finding.url ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(finding);
    if (out.length >= limit) break;
  }
  return out;
}

function report(findings: GuardFinding[], removable: string[], entries: number): GuardReport {
  const unique = dedupe(findings);
  return {
    status: unique.length ? 'flagged' : 'clean',
    findings: unique,
    removable: [...new Set(removable)],
    entries,
  };
}

function scanArchive(buf: Buffer, opts: GuardOptions): GuardReport {
  const allowed = new Set([...opts.allowed ?? []].map(normalizeUser));
  const maxEntries = opts.maxEntries ?? 4000;
  const maxEntryBytes = opts.maxEntryBytes ?? 2 * 1024 * 1024;
  const maxTotalBytes = opts.maxTotalBytes ?? 48 * 1024 * 1024;

  let zip: AdmZip;
  try {
    zip = new AdmZip(buf);
  } catch {
    return report(
      [
        {
          kind: 'promo',
          entry: '(archive)',
          detail: 'archive could not be opened (corrupt or encrypted)',
        },
      ],
      [],
      0,
    );
  }

  const findings: GuardFinding[] = [];
  const removable: string[] = [];
  let inspected = 0;
  let inflated = 0;

  for (const entry of zip.getEntries()) {
    if (entry.isDirectory) continue;
    if (inspected >= maxEntries || inflated >= maxTotalBytes) break;
    inspected++;

    const name = entry.entryName;
    const inName = linksIn(name);
    for (const user of inName) {
      if (isForeign(user, allowed)) {
        findings.push({
          kind: 'ad-name',
          entry: name,
          url: `https://t.me/${user}`,
          detail: 'file name carries a Telegram link',
        });
      }
    }

    const ext = extOf(name);
    const size = entry.header.size;
    if (size > maxEntryBytes) continue;
    if (!TEXT_EXTS.has(ext) && !PDF_EXTS.has(ext)) continue;

    let data: Buffer;
    try {
      data = entry.getData();
    } catch {
      continue;
    }
    inflated += data.length;

    if (PDF_EXTS.has(ext)) {
      findings.push(
        ...linksInPdf(data)
          .filter((user) => isForeign(user, allowed))
          .map((user) => ({
            kind: 'telegram-link' as const,
            entry: name,
            url: `https://t.me/${user}`,
            detail: `link inside a PDF (@${user})`,
          })),
      );
      continue;
    }

    findings.push(...scanTextEntry(name, data.toString('utf8'), allowed, removable));
  }

  return report(findings, removable, inspected);
}

/**
 * Inspect a course file. Text, PDFs and ZIPs are read; media is left alone
 * because a 2 GB video is not an ad and should never be inflated in memory.
 */
export function analyzeContent(
  fileName: string,
  buf: Buffer,
  opts: GuardOptions = {},
): GuardReport {
  const allowed = new Set([...opts.allowed ?? []].map(normalizeUser));
  const ext = extOf(fileName);
  if (ZIP_EXTS.has(ext)) return scanArchive(buf, opts);

  const findings: GuardFinding[] = [];
  const removable: string[] = [];

  if (TEXT_EXTS.has(ext)) {
    findings.push(
      ...scanTextEntry(fileName, buf.toString('utf8'), allowed, removable),
    );
  } else if (PDF_EXTS.has(ext)) {
    findings.push(
      ...linksInPdf(buf)
        .filter((user) => isForeign(user, allowed))
        .map((user) => ({
          kind: 'telegram-link' as const,
          entry: fileName,
          url: `https://t.me/${user}`,
          detail: `link inside a PDF (@${user})`,
        })),
    );
  }

  return report(findings, removable, 1);
}

/** Remove the flagged ad entries and return a fresh ZIP. */
export function stripContent(buf: Buffer, removable: string[]): Buffer | null {
  if (!removable.length) return null;
  let zip: AdmZip;
  try {
    zip = new AdmZip(buf);
  } catch {
    return null;
  }
  const names = new Set(removable.map((name) => name.replace(/\\/g, '/')));
  let removed = 0;
  for (const entry of zip.getEntries()) {
    if (entry.isDirectory) continue;
    if (!names.has(entry.entryName.replace(/\\/g, '/'))) continue;
    zip.deleteFile(entry.entryName);
    removed++;
  }
  return removed ? zip.toBuffer() : null;
}

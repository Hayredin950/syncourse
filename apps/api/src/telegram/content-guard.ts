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
  /**
   * A read-only table of contents for a ZIP: what the reader would find inside,
   * without ever extracting it. Absent for non-archives and unreadable packs.
   */
  manifest?: ArchiveManifest;
}

/** One row of the archive preview. */
export interface ArchiveManifestEntry {
  /** Relative path inside the archive, with `..` and leading slashes removed. */
  name: string;
  /** Uncompressed size in bytes. */
  size: number;
  /** Friendly bucket: video | audio | pdf | image | document | slides | sheet | archive | code | text | other. */
  kind: string;
}

export interface ArchiveManifest {
  /** Every non-directory entry, including ones not listed in `entries`. */
  entryCount: number;
  /** Sum of uncompressed entry sizes in bytes. */
  totalBytes: number;
  /** True when `entries` is a capped sample rather than the whole archive. */
  truncated: boolean;
  entries: ArchiveManifestEntry[];
  kinds: { label: string; count: number; bytes: number }[];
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
  'txt', 'md', 'markdown', 'url', 'lnk', 'webloc', 'desktop', 'nfo', 'html',
  'htm', 'rtf', 'ini', 'json', 'csv', 'xml', 'yaml', 'yml', 'srt', 'vtt',
]);
const PDF_EXTS = new Set(['pdf']);
const ZIP_EXTS = new Set(['zip']);
/** Shortcut files whose only job is to open a link. Never course material. */
const SHORTCUT_EXTS = new Set(['url', 'lnk', 'webloc', 'desktop']);
/** Image files a shortcut uses as its icon/logo. */
const ICON_EXTS = new Set(['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'ico']);

/** `t.me/name`, `telegram.me/name`, `https://t.me/joinchat/abc`, `t.me/+invite`. */
const TG_LINK =
  /(?:https?:\/\/)?(?:t|telegram)\.me\/(?:joinchat\/)?([A-Za-z0-9_+\-]{2,})/gi;

/** Promo copy that shows up in packager readmes and one-line text files. */
const PROMO_COPY =
  /(?:to download more|more courses like|join (?:our|the|my) (?:channel|group)|free courses|daily (?:courses|updates)|subscribe to (?:our|the|my)|for more (?:courses|content)|follow (?:us|our)|visit (?:our|the) (?:site|website|channel))/i;

/**
 * Any web address, not just Telegram. Packagers advertise their own sites,
 * WhatsApp groups and invite pages, and a shortcut to `udemy.com` is exactly as
 * much an ad as one to `t.me`. The old rules only looked for `t.me`, so packs
 * full of `.url` files and "download more" readmes were marked clean.
 */
const ANY_URL = /(?:https?:\/\/|www\.)[^\s<>"']+/i;

/** A readme-ish file whose whole job is advertising. */
const PROMO_NAME =
  /(?:^|\/)(?:read ?me|download|more|join|free|links?|info|promo|advert|follow|subscribe)(?:[^\/]*)\.(?:txt|md|url|lnk|webloc|desktop|html?|nfo)$/i;

/** The one file name a real packer uses for its ad sheet. */
const PROMO_NAME_HINT = /(?:download|more|join|free|visit|read ?me|promo|advert|follow|subscribe)/i;

/**
 * Channels whose ad sheets keep reappearing across packs. `00 ReadMe.txt` in
 * the Cisco labs and `assets/IMPORTANT.txt` in the TensorFlow packs contain
 * nothing but one of these links, sometimes without a promo phrase and
 * sometimes larger than the tiny-file threshold. A text file that names one is
 * an ad sheet whatever its size.
 */
const KNOWN_AD_CHANNELS = new Set(['the_coding_space', 'udemypie']);

/**
 * Branding images that ship with a packager's ad sheet. The LinkedIn Learning
 * packs often contain no `.url` shortcut at all — just `LinkedIn_Learning.jpg`
 * and a placeholder page — so the icon-sibling rule never sees them and the
 * pack was called clean with the logo still inside.
 */
const KNOWN_BRAND_ICON =
  /(?:^|\/)(?:linkedin[ _-]?learning|udemy[ _-]?pie|the[ _-]?coding[ _-]?space)[^\/]*\.(?:jpe?g|png|gif|webp|bmp|ico)$/i;

export function extOf(name: string): string {
  // Strip a URL's query/fragment, but never a filename's: `C# Advanced
  // Topics.zip` and `project#3.zip` are real filenames, and truncating at `#`
  // hid their extension (they were marked "unsupported").
  const isUrl = /^[a-z][a-z0-9+.-]*:\/\//i.test(name);
  const clean = isUrl ? name.split('?')[0].split('#')[0] : name;
  const m = clean.match(/\.([A-Za-z0-9]{1,7})$/);
  return m ? m[1].toLowerCase() : '';
}

/** How a file can be inspected: opened as a ZIP, read as text, read as a PDF, or not at all. */
export type InspectKind = 'zip' | 'text' | 'pdf' | 'media';

export function inspectKind(name: string): InspectKind {
  const ext = extOf(name);
  if (ZIP_EXTS.has(ext)) return 'zip';
  if (TEXT_EXTS.has(ext)) return 'text';
  if (PDF_EXTS.has(ext)) return 'pdf';
  return 'media';
}

/** Extensions that are media by definition: no text a guard could read. */
const MEDIA_EXTS = new Set([
  'mp4', 'mkv', 'avi', 'mov', 'webm', 'm4v', 'flv', 'wmv', 'mpg', 'mpeg',
  'ts', 'm2ts', 'mp3', 'm4a', 'aac', 'wav', 'flac', 'ogg', 'opus', 'wma',
  'jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'tif', 'tiff', 'heic',
]);

export function isMediaFile(name: string): boolean {
  return MEDIA_EXTS.has(extOf(name));
}

/** Archive/container formats the guard cannot open. Marked, never called clean. */
const UNSUPPORTED_EXTS = new Set([
  'rar', '7z', 'tar', 'gz', 'tgz', 'bz2', 'xz', 'zst', 'lz', 'lzma',
  'cab', 'iso', 'dmg', 'img', 'apk', 'exe', 'msi', 'deb', 'rpm',
]);

/** For the bulk SQL pass; keep the sets above as the single source of truth. */
export const MEDIA_EXTENSIONS = [...MEDIA_EXTS];
export const UNSUPPORTED_EXTENSIONS = [...UNSUPPORTED_EXTS];

export function isUnsupportedArchive(name: string): boolean {
  const ext = extOf(name);
  if (UNSUPPORTED_EXTS.has(ext)) return true;
  // Multi-part archives: .001, .002, .r00, .z01 …
  return /^(?:[0-9]{3}|r[0-9]{2}|z[0-9]{2})$/.test(ext);
}

/**
 * Rows that need no download: real media has no text to inspect, so there is
 * nothing an uploader could hide in it — it is clean and no further processing
 * is needed. An archive/container the guard cannot open must be marked, not
 * called clean. Returns null when the file is worth opening.
 */
export function classifyUninspectable(
  fileName: string | null | undefined,
): { status: 'clean' | 'unsupported'; detail?: string } | null {
  const name = fileName ?? '';
  if (!name) return null;
  if (isUnsupportedArchive(name)) {
    return { status: 'unsupported', detail: 'archive format the guard cannot open' };
  }
  if (inspectKind(name) === 'media') {
    // A video, audio track or image has no text page to carry an ad, so it
    // passes without a download.
    if (isMediaFile(name)) return { status: 'clean' };
    // A name with no extension at all may be a renamed ZIP or a file whose
    // suffix Telegram dropped, so let the caller download and sniff the bytes.
    // A known-but-unopenable type (.docx, .pptx) stays unsupported: those are
    // ZIP containers, but not course packs the guard should strip.
    return extOf(name) === ''
      ? null
      : { status: 'unsupported', detail: 'file type the guard cannot open' };
  }
  return null;
}

/** Normalise the allowlist once, for callers that inspect many entries. */
export function allowedSet(opts: GuardOptions = {}): Set<string> {
  return new Set([...opts.allowed ?? []].map(normalizeUser));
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

/** Findings for a file name that itself carries a foreign Telegram link. */
export function inspectEntryName(
  entry: string,
  allowed: Set<string>,
): GuardFinding[] {
  const findings: GuardFinding[] = [];
  for (const user of linksIn(entry)) {
    if (!isForeign(user, allowed)) continue;
    findings.push({
      kind: 'ad-name',
      entry,
      url: `https://t.me/${user}`,
      detail: 'file name carries a Telegram link',
    });
  }
  return findings;
}

/** Findings for a PDF's link annotations. */
export function inspectPdfEntry(
  entry: string,
  data: Buffer,
  allowed: Set<string>,
): GuardFinding[] {
  return linksInPdf(data)
    .filter((user) => isForeign(user, allowed))
    .map((user) => ({
      kind: 'telegram-link' as const,
      entry,
      url: `https://t.me/${user}`,
      detail: `link inside a PDF (@${user})`,
    }));
}

export function inspectTextEntry(
  entry: string,
  text: string,
  allowed: Set<string>,
  removable: string[],
): GuardFinding[] {
  const findings: GuardFinding[] = [];
  const isShortcut = SHORTCUT_EXTS.has(extOf(entry));
  const foreignLinks: string[] = [];
  for (const user of linksIn(text)) {
    if (!isForeign(user, allowed)) continue;
    foreignLinks.push(user);
    findings.push({
      kind: isShortcut ? 'shortcut' : 'telegram-link',
      entry,
      url: `https://t.me/${user}`,
      detail: isShortcut
        ? `.url shortcut to another Telegram channel (@${user})`
        : `link to another Telegram channel (@${user})`,
    });
  }

  // A shortcut is never course material. Even when it points at a website
  // rather than Telegram (the LinkedIn Learning packs ship `Zero_to_mastery.url`
  // and `Linkedin_Learning.url`), it exists only to send the reader somewhere
  // else. Flag it even when the body has no recognisable link at all.
  if (isShortcut && foreignLinks.length === 0) {
    const external = text.match(ANY_URL)?.[0];
    findings.push({
      kind: 'shortcut',
      entry,
      url: external,
      detail: external
        ? `shortcut to an external site (${external.slice(0, 120)})`
        : 'shortcut file with no course content',
    });
  }

  const promo = PROMO_COPY.test(text);
  const hasUrl = ANY_URL.test(text);
  const nameHint = PROMO_NAME_HINT.test(baseName(entry));
  if (promo && (foreignLinks.length > 0 || hasUrl || nameHint)) {
    findings.push({
      kind: 'promo',
      entry,
      detail: 'advertising copy for another channel',
    });
  }

  // Only drop things that cannot be course material: any shortcut, or a
  // readme-ish text file whose body is an ad. The old rule required a `t.me`
  // link *and* a promo keyword, so `00 ReadMe.txt` and `assets/IMPORTANT.txt`
  // survived with a bare channel link and were reported as residual. A small
  // text file whose only payload is a foreign link is an ad sheet, whatever it
  // is called.
  const tiny = text.length <= 4 * 1024;
  const ext = extOf(entry);
  const adText = !['md', 'markdown', 'srt', 'vtt'].includes(ext);
  const knownAd = foreignLinks.some((user) =>
    KNOWN_AD_CHANNELS.has(normalizeUser(user)),
  );
  const drop =
    isShortcut ||
    (knownAd && adText) ||
    (foreignLinks.length > 0 && (promo || PROMO_NAME.test(entry) || (tiny && adText))) ||
    (promo && (PROMO_NAME.test(entry) || hasUrl));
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

export const MANIFEST_MAX_ENTRIES = 120;
const MANIFEST_MAX_NAME = 160;

const VIDEO_EXTS = new Set(['mp4', 'mkv', 'avi', 'mov', 'wmv', 'flv', 'webm', 'm4v', 'mpg', 'mpeg', 'ts', '3gp']);
const AUDIO_EXTS = new Set(['mp3', 'wav', 'aac', 'm4a', 'ogg', 'flac', 'wma', 'opus', 'aiff']);
const DOC_EXTS = new Set(['doc', 'docx', 'odt', 'pages', 'rtf']);
const SLIDE_EXTS = new Set(['ppt', 'pptx', 'odp', 'key']);
const SHEET_EXTS = new Set(['xls', 'xlsx', 'ods', 'csv']);
const ARCHIVE_EXTS = new Set(['zip', 'rar', '7z', 'tar', 'gz', 'bz2', 'xz']);
const CODE_EXTS = new Set([
  'js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx', 'py', 'java', 'c', 'cpp', 'h', 'hpp',
  'cs', 'go', 'rb', 'php', 'html', 'htm', 'css', 'scss', 'json', 'xml', 'yaml',
  'yml', 'sql', 'sh', 'bash', 'env', 'ipynb',
]);

/** Friendly bucket for a file, used by the archive preview. */
export function manifestKindOf(name: string): string {
  const ext = extOf(name);
  if (VIDEO_EXTS.has(ext)) return 'video';
  if (AUDIO_EXTS.has(ext)) return 'audio';
  if (PDF_EXTS.has(ext)) return 'pdf';
  if (ICON_EXTS.has(ext)) return 'image';
  if (DOC_EXTS.has(ext)) return 'document';
  if (SLIDE_EXTS.has(ext)) return 'slides';
  if (SHEET_EXTS.has(ext)) return 'sheet';
  if (ARCHIVE_EXTS.has(ext)) return 'archive';
  if (CODE_EXTS.has(ext)) return 'code';
  if (TEXT_EXTS.has(ext)) return 'text';
  return 'other';
}

/** Entry names are shown to readers, so drop absolute prefixes and traversal. */
function safeEntryName(name: string): string {
  const parts = name
    .replace(/\\/g, '/')
    .split('/')
    .filter((part) => part && part !== '.' && part !== '..');
  const clean = parts.join('/');
  return clean.length > MANIFEST_MAX_NAME ? `${clean.slice(0, MANIFEST_MAX_NAME - 1)}…` : clean;
}

/** Read a manifest back out of the JSON column, tolerating old/blank rows. */
export function parseManifest(json: string | null | undefined): ArchiveManifest | null {
  if (!json) return null;
  try {
    const parsed = JSON.parse(json) as ArchiveManifest;
    if (!parsed || !Array.isArray(parsed.entries)) return null;
    return parsed;
  } catch {
    return null;
  }
}

/**
 * One manifest row for an archive entry. Shared by the in-memory scanner
 * (`buildManifest`) and the streamed scanner (`scanZipPath`) so a large pack's
 * preview looks exactly like a small one's.
 */
export function makeManifestEntry(name: string, size: number): ArchiveManifestEntry {
  return { name: safeEntryName(name), size, kind: manifestKindOf(name) };
}

/** Read the ZIP central directory only — nothing is inflated or written. */
function buildManifest(zip: AdmZip): ArchiveManifest {
  const entries: ArchiveManifestEntry[] = [];
  const kinds = new Map<string, { label: string; count: number; bytes: number }>();
  let entryCount = 0;
  let totalBytes = 0;

  for (const entry of zip.getEntries()) {
    if (entry.isDirectory) continue;
    entryCount++;
    const size = entry.header.size ?? 0;
    totalBytes += size;
    const label = manifestKindOf(entry.entryName);
    const bucket = kinds.get(label) ?? { label, count: 0, bytes: 0 };
    bucket.count++;
    bucket.bytes += size;
    kinds.set(label, bucket);
    if (entries.length < MANIFEST_MAX_ENTRIES) {
      entries.push({ name: safeEntryName(entry.entryName), size, kind: label });
    }
  }

  return {
    entryCount,
    totalBytes,
    truncated: entryCount > entries.length,
    entries,
    kinds: [...kinds.values()].sort((a, b) => b.count - a.count || b.bytes - a.bytes),
  };
}

export function makeReport(
  findings: GuardFinding[],
  removable: string[],
  entries: number,
  manifest?: ArchiveManifest,
): GuardReport {
  const unique = dedupe(findings);
  // A brand icon or a bare shortcut can be removable without producing a link
  // finding. Still surface it, otherwise the caller sees "clean" and never
  // applies the strip.
  if (unique.length === 0) {
    for (const entry of removable) {
      unique.push({
        kind: 'promo',
        entry,
        detail: 'packager branding or ad file',
      });
    }
  }
  return {
    status: unique.length ? 'flagged' : 'clean',
    findings: unique,
    removable: [...new Set(removable)],
    entries,
    ...(manifest ? { manifest } : {}),
  };
}

/**
 * A promo `.url` often ships with its own logo (`Linkedin_Learning.url` +
 * `LinkedIn_Learning.jpg`). Removing only the shortcut leaves the branding
 * behind, so this returns same-named icon files in the same folder. Course
 * material is never named after an ad shortcut, so the rule stays narrow.
 */
export function iconSiblings(removable: string[], names: string[]): string[] {
  const extra: string[] = [];
  for (const removed of removable) {
    if (!SHORTCUT_EXTS.has(extOf(removed))) continue;
    const normalized = removed.replace(/\\/g, '/');
    const slash = normalized.lastIndexOf('/');
    const dir = slash >= 0 ? normalized.slice(0, slash + 1) : '';
    const file = slash >= 0 ? normalized.slice(slash + 1) : normalized;
    const stem = file.replace(/\.[^.]+$/, '').toLowerCase();
    for (const candidate of names) {
      if (removable.includes(candidate) || extra.includes(candidate)) continue;
      const normalizedCandidate = candidate.replace(/\\/g, '/');
      const cSlash = normalizedCandidate.lastIndexOf('/');
      const cDir = cSlash >= 0 ? normalizedCandidate.slice(0, cSlash + 1) : '';
      if (cDir.toLowerCase() !== dir.toLowerCase()) continue;
      const cFile =
        cSlash >= 0 ? normalizedCandidate.slice(cSlash + 1) : normalizedCandidate;
      const ext = extOf(cFile);
      if (!ICON_EXTS.has(ext)) continue;
      const cStem = cFile.slice(0, cFile.length - ext.length - 1).toLowerCase();
      if (cStem === stem) extra.push(candidate);
    }
  }
  return extra;
}

function scanArchive(buf: Buffer, opts: GuardOptions): GuardReport {
  const allowed = allowedSet(opts);
  const maxEntries = opts.maxEntries ?? 4000;
  const maxEntryBytes = opts.maxEntryBytes ?? 2 * 1024 * 1024;
  const maxTotalBytes = opts.maxTotalBytes ?? 48 * 1024 * 1024;

  let zip: AdmZip;
  try {
    zip = new AdmZip(buf);
  } catch {
    return makeReport(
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

  const manifest = buildManifest(zip);
  const findings: GuardFinding[] = [];
  const removable: string[] = [];
  let inspected = 0;
  let inflated = 0;

  for (const entry of zip.getEntries()) {
    if (entry.isDirectory) continue;
    if (inspected >= maxEntries || inflated >= maxTotalBytes) break;
    inspected++;

    const name = entry.entryName;
    findings.push(...inspectEntryName(name, allowed));

    const kind = inspectKind(name);
    if (kind !== 'text' && kind !== 'pdf') continue;
    const size = entry.header.size;
    if (size > maxEntryBytes) continue;

    let data: Buffer;
    try {
      data = entry.getData();
    } catch {
      continue;
    }
    inflated += data.length;

    if (kind === 'pdf') {
      findings.push(...inspectPdfEntry(name, data, allowed));
      continue;
    }

    findings.push(...inspectTextEntry(name, data.toString('utf8'), allowed, removable));
  }

  // A promo `.url` often ships with its own logo (`Linkedin_Learning.url` +
  // `LinkedIn_Learning.jpg`). Removing only the shortcut leaves the branding
  // behind, so drop a same-named icon in the same folder too.
  const names = zip
    .getEntries()
    .filter((entry) => !entry.isDirectory)
    .map((entry) => entry.entryName);
  removable.push(...iconSiblings(removable, names));
  // Branding images are never course material, even when the matching `.url`
  // shortcut was already dropped by the packager.
  for (const name of names) {
    if (KNOWN_BRAND_ICON.test(name) && !removable.includes(name)) removable.push(name);
  }

  return makeReport(findings, removable, inspected, manifest);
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
  const allowed = allowedSet(opts);
  const kind = inspectKind(fileName);
  if (kind === 'zip') return scanArchive(buf, opts);

  const findings: GuardFinding[] = [];
  const removable: string[] = [];

  if (kind === 'text') {
    findings.push(
      ...inspectTextEntry(fileName, buf.toString('utf8'), allowed, removable),
    );
  } else if (kind === 'pdf') {
    findings.push(...inspectPdfEntry(fileName, buf, allowed));
  }

  return makeReport(findings, removable, 1);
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

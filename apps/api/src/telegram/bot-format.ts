/**
 * Text for the bot's cards.
 *
 * Telegram messages have no colour, so the "design" is carried by a small,
 * fixed set of emoji chips, a divider, a bold title and a tight metadata line —
 * the same shape the reference cards use. Keeping the builders pure means the
 * HTML can be asserted in a test without a bot token or a database, and every
 * course-provided string is escaped in exactly one place.
 */

export const BOT_DIV = '━━━━━━━━━━━━━━━━━━';

/** Escape user/course-provided text for safe use inside HTML parse_mode messages. */
export function esc(s: string | null | undefined): string {
  if (s == null) return '';
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** "6.2 GB" / "133 MB" — course archives get large enough for MB to read badly. */
export function fmtSize(mb: number): string {
  if (!mb) return '—';
  return mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${Math.round(mb)} MB`;
}

/** 1,234 → "1.2K"; 1,234,567 → "1.2M". Ratings and downloads are read at a glance. */
export function compact(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0';
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
  return n.toLocaleString('en-US');
}

/** Shorten without leaving a dangling word or an unclosed tag. */
export function clip(text: string | null | undefined, max: number): string {
  const clean = (text ?? '').replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max);
  const space = cut.lastIndexOf(' ');
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).trim()}…`;
}

export function hashtags(names: string[], extra: string[] = ['Syncourse']): string {
  const seen = new Set<string>();
  for (const name of [...names, ...extra]) {
    const tag = `#${name.replace(/[^A-Za-z0-9]+/g, '')}`;
    if (tag.length > 1) seen.add(tag);
    if (seen.size >= 6) break;
  }
  return [...seen].join(' ');
}

/** The one-line header every screen shares. */
export function botHeader(title: string): string {
  return `🎓 <b>SYNCOURSE</b> <i>· ${esc(title)}</i>\n${BOT_DIV}`;
}

/**
 * A big, unmistakable glyph for an A–Z bucket.
 *
 * Telegram has no font-size control, so the squared-letter emoji are the only
 * way to make a single letter read at a glance in a button or a heading. They
 * are followed by VS16 so every client draws the emoji form, not a tiny glyph.
 */
export function letterEmoji(letter: string): string {
  if (letter === '0-9') return '0️⃣';
  if (letter === '#') return '#️⃣';
  const index = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.indexOf(letter.toUpperCase());
  if (index < 0) return '🔤';
  const glyphs = Array.from(
    '🅰🅱🅲🅳🅴🅵🅶🅷🅸🅹🅺🅻🅼🅽🅾🅿🆀🆁🆂🆃🆄🆅🆆🆇🆈🆉',
  );
  return `${glyphs[index]}\uFE0F`;
}

/** The letter bucket's display label. */
export function letterLabel(letter: string): string {
  return letter === '0-9' ? '0–9' : letter;
}

export interface CourseCardFacts {
  title: string;
  slug: string;
  description: string | null;
  typeLabel: string;
  level: string | null;
  lecturer: string | null;
  categories: string[];
  tags: string[];
  ratingAvg: number;
  ratingCount: number;
  downloads: number;
  lessons: number;
  fileCount: number;
  moduleCount: number;
  totalMb: number;
  fileName: string | null;
  fileSizeMb: number | null;
  isPremium: boolean;
  price: number | null;
  originalPrice: number | null;
  premiumActive: boolean;
  appUrl: string;
  inside: string | null;
  /** Published in the last 7 days — the live card badges it. */
  isNew: boolean;
}

function ratingChip(ratingAvg: number, ratingCount: number): string {
  return ratingCount > 0 ? `⭐ <b>${ratingAvg.toFixed(1)}</b>` : '⭐ <i>new</i>';
}

/** Auto-drafted descriptions often repeat the title; do not print it twice. */
function storyFor(description: string | null, title: string): string {
  const story = (description ?? '').replace(/\s+/g, ' ').trim();
  if (!story) return '';
  return story.toLowerCase().startsWith(title.trim().toLowerCase()) ? '' : story;
}

export function priceLine(
  f: Pick<CourseCardFacts, 'isPremium' | 'price' | 'originalPrice'> & { premiumActive?: boolean },
): string {
  if (f.isPremium) {
    if (f.premiumActive) return '👑 <b>Premium</b> · ✅ your plan covers this';
    const price = f.price != null ? ` · ${f.price.toLocaleString('en-US')} ETB` : '';
    return `👑 <b>Premium</b>${price} · 🔒 unlock on the web`;
  }
  if (f.price != null) {
    const was =
      f.originalPrice != null && f.originalPrice > f.price
        ? ` · <s>${f.originalPrice.toLocaleString('en-US')} ETB</s>`
        : '';
    return `💵 <b>${f.price.toLocaleString('en-US')} ETB</b>${was}`;
  }
  return '🎁 <b>Free</b> · open to everyone';
}

/** The course card: title, one fact line, the files, the price. Nothing else. */
export function courseCardHtml(f: CourseCardFacts): string {
  const meta = [
    f.isNew ? '🆕 New' : null,
    f.typeLabel,
    f.level ? `🎚 ${esc(f.level)}` : null,
    ratingChip(f.ratingAvg, f.ratingCount),
  ]
    .filter(Boolean)
    .join(' · ');
  // The archive preview already names the file count and size, so do not print
  // the same numbers twice. Without a preview, fall back to the plain file line.
  const files =
    f.inside ??
    (f.fileCount > 1
      ? `📦 <b>${f.fileCount} files</b> · ${fmtSize(f.totalMb)}`
      : f.fileCount === 1
        ? `📦 <b>${esc(f.fileName ?? 'File ready')}</b>${f.fileSizeMb ? ` · ${fmtSize(f.fileSizeMb)}` : ''}`
        : '📦 <i>Files are being added</i>');

  const story = storyFor(f.description, f.title);

  return (
    `${botHeader('Course')}\n` +
    `🎬 <b>${esc(f.title)}</b>\n` +
    `${meta}\n\n` +
    (story ? `${esc(clip(story, 260))}\n\n` : '') +
    `${files}\n` +
    (f.lecturer ? `👨‍🏫 ${esc(f.lecturer)}\n` : '') +
    `\n${priceLine(f)}\n` +
    `${BOT_DIV}\n` +
    `🔗 <a href="${esc(f.appUrl)}/courses/${esc(f.slug)}">Open on the web →</a>`
  );
}

export interface CatalogRow {
  title: string;
  slug: string;
  deepLink: string | null;
  typeLabel: string;
  level: string | null;
  ratingAvg: number;
  ratingCount: number;
  isPremium: boolean;
  lecturer: string | null;
  categories: string[];
  tags: string[];
  fileCount: number;
  sizeMb: number;
  firstName: string | null;
}

/** One row in /courses — title, one fact line, the instructor, one file line. */
export function catalogRowHtml(c: CatalogRow, index: number): string {
  const title = c.deepLink
    ? `<a href="${esc(c.deepLink)}"><b>${esc(c.title)}</b></a>`
    : `<b>${esc(c.title)}</b>`;
  const meta = [
    c.typeLabel,
    c.level ? `🎚 ${esc(c.level)}` : null,
    ratingChip(c.ratingAvg, c.ratingCount),
    c.isPremium ? '👑 Premium' : null,
  ]
    .filter(Boolean)
    .join(' · ');
  const file =
    c.fileCount > 0
      ? `📦 ${c.fileCount > 1 ? `${c.fileCount} files · ${fmtSize(c.sizeMb)}` : `${esc(c.firstName ?? 'file')}${c.sizeMb ? ` · ${fmtSize(c.sizeMb)}` : ''}`}`
      : '📭 <i>no file yet</i>';
  return (
    `<b>${String(index).padStart(2, '0')}</b> ▸ ${title}\n` +
    `${meta}\n` +
    // People follow teachers, so a known instructor is part of choosing a
    // course — never a line the reader has to open the card to find.
    (c.lecturer ? `👨‍🏫 ${esc(c.lecturer)}\n` : '') +
    `${file}`
  );
}

export interface ChannelFacts {
  title: string;
  description: string;
  typeLabel: string;
  level: string | null;
  lecturer: string | null;
  categories: string[];
  tags: string[];
  ratingAvg: number;
  ratingCount: number;
  downloads: number;
  fileCount: number;
  moduleCount: number;
  totalMb: number;
  isPremium: boolean;
  price: number | null;
  originalPrice: number | null;
  appUrl: string;
}

/** A channel post is one compact card; the caption cap is 1024 characters. */
export function channelCaptionHtml(f: ChannelFacts): string {
  const meta = [
    f.typeLabel,
    f.level ? `🎚 ${esc(f.level)}` : null,
    ratingChip(f.ratingAvg, f.ratingCount),
  ]
    .filter(Boolean)
    .join(' · ');
  // Hashtags stay in the channel because they are how Telegram search finds a
  // post; they are noise inside a private card, so the bot card omits them.
  const tags = hashtags(f.categories, f.tags);

  // Trim the story, never the footer: a truncated caption that loses the link
  // is worse than one with a shorter description. Try progressively smaller
  // slices until the whole card fits with room to spare.
  const build = (description: string, title: string) =>
    `🎬 <b>${esc(title)}</b>\n` +
    `${meta}\n` +
    `${BOT_DIV}\n` +
    (description ? `${esc(description)}\n\n` : '') +
    `📦 ${f.fileCount} file${f.fileCount === 1 ? '' : 's'} · ${fmtSize(f.totalMb)}\n` +
    (f.lecturer ? `👨‍🏫 ${esc(f.lecturer)}\n` : '') +
    `${priceLine(f)}\n` +
    `${BOT_DIV}\n` +
    (tags ? `${tags}\n` : '') +
    `🌐 <a href="${esc(f.appUrl)}">Browse every course →</a>`;

  const story = storyFor(f.description, f.title);
  for (const max of [220, 160, 120, 80, 40, 0]) {
    const caption = build(clip(story, max), f.title);
    if (caption.length <= 1000) return caption;
  }
  // A pathological title still has to fit; the description is already gone.
  return build('', clip(f.title, 80));
}

export interface WelcomeFacts {
  courses: number;
  files: number;
  channelUrl: string;
  groupUrl: string;
  appUrl: string;
}

export function welcomeHtml(f: WelcomeFacts): string {
  return (
    `${botHeader('Premium Course Delivery')}\n` +
    `👋 <b>Welcome to Syncourse!</b>\n` +
    `Complete course files, delivered to this chat.\n\n` +
    `📚 <b>${compact(f.courses)}</b> courses · 📦 <b>${compact(f.files)}</b> files\n\n` +
    `Browse the catalogue, search by name, or open the A–Z index.\n` +
    `${BOT_DIV}\n` +
    `📣 <a href="${esc(f.channelUrl)}">Channel</a> · 💬 <a href="${esc(f.groupUrl)}">Community</a>\n` +
    `🔗 <a href="${esc(f.appUrl)}">Open the web app →</a>`
  );
}

/** The A–Z index: the fastest way in when someone does not know a title. */
export function letterIndexHtml(f: { courses: number; letters: number }): string {
  return (
    `${botHeader('A–Z Index')}\n\n` +
    `🔤 <b>A–Z</b>\n` +
    `🗂 <b>Browse every course by letter.</b>\n` +
    `Pick a letter to see its courses, then tap one to open its card.\n\n` +
    `📚 <b>${compact(f.courses)}</b> courses · 🔡 <b>${f.letters}</b> letters\n` +
    `${BOT_DIV}\n` +
    `<i>Numbers are under 0–9. Titles in other scripts are under #.</i>`
  );
}

/** One letter's list, with the rows appended by the caller. */
export function letterListHtml(f: {
  letter: string;
  total: number;
  page: number;
  pages: number;
  rows: string;
}): string {
  const label = letterLabel(f.letter);
  return (
    `${botHeader(`Letter ${label}`)}\n` +
    `${letterEmoji(f.letter)}  <b>${esc(label)}</b>\n\n` +
    `<b>${compact(f.total)}</b> course${f.total === 1 ? '' : 's'} · page ${f.page + 1}/${f.pages}\n\n` +
    `${f.rows}\n\n${BOT_DIV}\n` +
    `<i>Tap a course title to open its card.</i>`
  );
}

/** Search prompt — short, with examples instead of a wall of instructions. */
export function searchPromptHtml(): string {
  return (
    `${botHeader('Search')}\n\n` +
    `🔍 <b>What do you want to learn?</b>\n` +
    `Type a course name, topic, category, or instructor.\n\n` +
    `Try <i>machine learning</i>, <i>python</i>, <i>Mosh Hamedani</i> — or tap a topic below.`
  );
}

/** The two directory styles, so their headings stay in one place. */
export type FacetKind = 'category' | 'instructor';

const FACET = {
  category: { emoji: '🗂', noun: 'category', plural: 'categories' },
  instructor: { emoji: '👨‍🏫', noun: 'instructor', plural: 'instructors' },
} as const;

/** The category / instructor directory: one screen per facet, like A–Z. */
export function facetIndexHtml(f: { kind: FacetKind; groups: number; courses: number }): string {
  const meta = FACET[f.kind];
  const article = f.kind === 'instructor' ? 'an' : 'a';
  return (
    `${botHeader(`By ${meta.noun}`)}\n\n` +
    `${meta.emoji} <b>Browse by ${meta.noun}</b>\n` +
    `Pick ${article} ${meta.noun} to see every course ${f.kind === 'instructor' ? 'they teach' : 'in it'}, then tap a title to open the card.\n\n` +
    `📚 <b>${compact(f.courses)}</b> courses · ${meta.emoji} <b>${compact(f.groups)}</b> ${meta.plural}\n` +
    `${BOT_DIV}\n` +
    `<i>Not listed? Tap 🔍 Search and type a name.</i>`
  );
}

/** One category / instructor's course list, with the rows appended by the caller. */
export function facetListHtml(f: {
  kind: FacetKind;
  name: string;
  total: number;
  page: number;
  pages: number;
  rows: string;
}): string {
  const meta = FACET[f.kind];
  const pageNote = f.pages > 1 ? ` · page ${f.page + 1}/${f.pages}` : '';
  return (
    `${botHeader(meta.plural.replace(/^./, (c) => c.toUpperCase()))}\n` +
    `${meta.emoji} <b>${esc(f.name)}</b>\n\n` +
    `📚 <b>${compact(f.total)}</b> course${f.total === 1 ? '' : 's'}${pageNote}\n\n` +
    `${f.rows}\n\n${BOT_DIV}\n` +
    `<i>Tap a course title to open its banner, files and price.</i>`
  );
}

/** The channel's pinned A–Z map. Buttons jump to the letter posts below. */
export function channelIndexHtml(f: { courses: number; letters: number; botUrl: string }): string {
  return (
    `${botHeader('Course Index')}\n\n` +
    `🔤 <b>A–Z</b>\n` +
    `🗂 <b>Browse every course by letter.</b>\n` +
    `Tap a letter below to jump to its list in this channel, then tap a course to open it in the bot.\n\n` +
    `📚 <b>${compact(f.courses)}</b> courses · 🔡 <b>${f.letters}</b> letters\n` +
    `${BOT_DIV}\n` +
    `🤖 <a href="${esc(f.botUrl)}">Open @syncourse_bot →</a>`
  );
}

export interface ChannelLetterRow {
  title: string;
  url: string;
  meta: string;
  /** Instructor line, when the course credits one. */
  by?: string | null;
}

/** One title in a channel letter post. */
export function channelLetterRowHtml(row: ChannelLetterRow, index: number): string {
  return (
    `<b>${String(index).padStart(2, '0')}</b> ▸ <a href="${esc(row.url)}"><b>${esc(row.title)}</b></a>\n` +
    `${row.meta}` +
    (row.by ? `\n👨‍🏫 ${esc(row.by)}` : '')
  );
}

/** One letter's post in the channel, with the rows appended by the caller. */
export function channelLetterHtml(f: {
  letter: string;
  total: number;
  rows: string;
  channelUrl: string;
}): string {
  const label = letterLabel(f.letter);
  return (
    `${botHeader(`Letter ${label}`)}\n` +
    `${letterEmoji(f.letter)}  <b>${esc(label)}</b>\n\n` +
    `📚 <b>${compact(f.total)}</b> course${f.total === 1 ? '' : 's'} starting with <b>${esc(label)}</b>\n\n` +
    `${f.rows}\n\n${BOT_DIV}\n` +
    `<i>Tap a title to open its banner, price and files in the bot.</i>\n` +
    `🔙 <a href="${esc(f.channelUrl)}">Back to the A–Z index</a>`
  );
}

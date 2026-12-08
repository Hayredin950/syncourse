import { ForbiddenException, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import { Prisma, type TelegramCourseLink } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CloudinaryService } from '../cloudinary/cloudinary.service';
import { partFromFile, organizeParts } from '../telegram-ingest/telegram-feed.parser';
import { IngestDraftService } from '../telegram-ingest/draft.service';
import type { DraftPayload } from '../telegram-ingest/draft-parser';
import { autoPublishBlockers } from '../telegram-ingest/draft-fields';
import { withPartNumbers } from './part-numbering';
import { isUnsupportedArchive, parseManifest, type ArchiveManifest } from './content-guard';
import { PipelineService } from '../pipeline/pipeline.service';
import { HAS_BYTES_WHERE, HAS_FILES_WHERE, hasBytes, mbFromBytes } from '../common/file-rules';
import { isNewContent } from '../common/new-content';
import { secretsMatch } from '../common/secure-compare';
import { botLinkHref, pendingGateLinks } from '../common/bot-links';
import {
  botHeader,
  catalogRowHtml,
  channelCaptionHtml,
  channelIndexHtml,
  channelLetterHtml,
  channelLetterRowHtml,
  courseCardHtml,
  facetIndexHtml,
  facetListHtml,
  letterEmoji,
  letterIndexHtml,
  letterListHtml,
  searchPromptHtml,
  welcomeHtml,
  type FacetKind,
} from './bot-format';
import { SupportService } from '../support/support.service';
import { plansList } from '../payments/plans';
import { AccessService } from '../payments/access.service';
import { EXTRA_DOWNLOAD_ETB } from '../payments/course-pricing';

/** One attached Telegram file row — a course has many (one per module part). */
type TelegramFileRow = TelegramCourseLink;

/** Outcome of attaching one file, shaped so both the bot and the web can format it. */
export type AttachResult =
  | { ok: true; created: boolean; fileName: string | null; fileSizeMb: number | null }
  | { ok: false; code: 'unparsable' | 'unresolved' | 'unreachable' | 'nofile'; detail?: string };

/** Outcome of a bulk channel import. */
export interface ImportResult {
  files: number;
  created: number;
  updated: number;
  skipped: number;
  unreadable: number;
  totalMb: number;
  modules: { title: string; parts: number }[];
}

/** What the web admin shows about the bot's health. */
export interface BotStatus {
  configured: boolean;
  online: boolean;
  username: string | null;
  error: string | null;
  courses: number;
  linkedFiles: number;
  pairedUsers: number;
  downloads: number;
  recent: { at: Date; kind: string; detail: string }[];
}

export interface TelegramUpdate {
  update_id: number;
  message?: {
    message_id: number;
    chat: { id: number; type: string; username?: string; title?: string };
    message_thread_id?: number;
    from?: { id: number; username?: string; first_name?: string; is_bot?: boolean };
    text?: string;
    caption?: string;
    /** Telegram album id; every frame of one album carries the same value. */
    media_group_id?: string;
    forum_topic_created?: { name?: string };
    /**
     * True on the linked discussion group's copy of a channel post. Telegram
     * creates that copy itself, so it is our own announcement rather than new
     * material and must not be ingested a second time.
     */
    is_automatic_forward?: boolean;
    /** Set on channel posts and anonymous admins; identifies the origin chat. */
    sender_chat?: { id: number; type?: string; username?: string; title?: string };
    date: number;
    document?: { file_id: string; file_name?: string; file_size?: number; mime_type?: string };
    video?: { file_id: string; file_name?: string; file_size?: number };
    audio?: { file_id: string; file_name?: string; file_size?: number };
    photo?: { file_id: string }[];
    reply_to_message?: {
      message_id: number;
      message_thread_id?: number;
      text?: string;
      caption?: string;
      document?: { file_id: string; file_name?: string; file_size?: number; mime_type?: string };
      video?: { file_id: string; file_name?: string; file_size?: number };
      audio?: { file_id: string; file_name?: string; file_size?: number };
    };
    /** Present when the message was forwarded; `channel` is what the watcher flags. */
    forward_origin?: { type: 'user' | 'chat' | 'channel' | 'hidden_user'; chat?: { id: number } };
  };
  callback_query?: {
    id: string;
    from: { id: number; username?: string; first_name?: string };
    data?: string;
    message?: { message_id: number; chat: { id: number; type: string } };
  };
  /**
   * A request to join the linked group while "Approve members" is on. Handling
   * it here means the bot can welcome the reader and alert the operator instead
   * of leaving the request sitting in Telegram's UI.
   */
  chat_join_request?: {
    chat: { id: number; title?: string; username?: string };
    from: { id: number; username?: string; first_name?: string; is_bot?: boolean };
    date: number;
    invite_link?: { invite_link?: string };
  };
}

interface TelegramMessage {
  ok: boolean;
  result?: {
    message_id: number;
    chat?: { id: number; username?: string };
    message_thread_id?: number;
    document?: { file_id: string; file_name?: string; file_size?: number; mime_type?: string };
    video?: { file_id: string; file_name?: string; file_size?: number; mime_type?: string };
    audio?: { file_id: string; file_name?: string; file_size?: number; mime_type?: string };
    photo?: { file_id: string; file_size?: number }[];
    text?: string;
    caption?: string;
  };
  description?: string;
}

/** The fields a `forwardMessage` copy carries back about its original. */
interface TelegramForwardFields {
  message_id: number;
  date: number;
  text?: string;
  caption?: string;
  media_group_id?: string;
  document?: { file_id: string; file_name?: string; file_size?: number; mime_type?: string };
  video?: { file_id: string; file_name?: string; file_size?: number };
  audio?: { file_id: string; file_name?: string; file_size?: number };
  photo?: { file_id: string }[];
  forward_origin?: {
    type: 'user' | 'chat' | 'channel' | 'hidden_user';
    /** Unix seconds of the original post. */
    date?: number;
    sender_user?: { id: number; is_bot?: boolean; username?: string };
    sender_chat?: { id: number };
    chat?: { id: number };
  };
  forward_from?: { id: number; is_bot?: boolean; username?: string };
  /** Unix seconds, older Bot API shape. */
  forward_date?: number;
}

/** Inline keyboard button — either a callback button or a URL button. */
interface KbButton {
  text: string;
  callback_data?: string;
  url?: string;
  /** Bot API 9.4+: "success" (green), "primary" (blue), "danger" (red). */
  style?: 'success' | 'primary' | 'danger';
}

/** A dashboard-managed bot link, as the bot reads it. */
interface BotLinkRow {
  id: string;
  label: string;
  url: string;
  kind: string;
  action: string;
  chatRef: string | null;
  requireJoin: boolean;
  enabled: boolean;
  position: number;
}

/** Interactive wizard state, keyed by Telegram user id — persisted to Postgres
 *  so a Render restart/redeploy mid-flow never loses the user's progress. */
interface CourseWizard {
  kind: 'course' | 'search' | 'download' | 'broadcast' | 'coursefind' | 'edit' | 'draftfield' | 'support';
  step:
    | 'title'
    | 'instructor'
    | 'category'
    | 'level'
    | 'type'
    | 'price'
    | 'image'
    | 'confirm'
    | 'keyword'
    | 'pick'
    | 'text'
    | 'name'
    | 'field'
    | 'value'
    | 'message'
    | 'confirm';
  data: {
    title?: string;
    instructor?: string;
    categoryId?: string;
    levelName?: string;
    contentType?: string;
    price?: number | null;
    imageUrl?: string | null;
    imageIsTelegram?: boolean; // imageUrl is a Telegram file_id, not an http URL
    keyword?: string;
    /** /edit wizard — the course being edited */
    editCourseId?: string;
    editCourseSlug?: string;
    /** /edit wizard — which of the 7 fields is being edited */
    editField?: 'title' | 'instructor' | 'category' | 'level' | 'type' | 'price' | 'image';
    /** `draftfield` — the pending draft and the field being corrected */
    draftId?: string;
    draftField?: string;
    /** `support` — the open ticket this conversation belongs to */
    supportTicketId?: string;
    /** `support` — a free-text message waiting for the user's confirmation */
    supportDraft?: string;
  };
  /** the bot's wizard bubble — edited in place on every step (Argo-style) */
  messageId?: number;
  expiresAt: number;
}

const WIZARD_TTL_MS = 30 * 60 * 1000; // wizard expires after 30 min

/** One entry in the user's navigation history (browser-style back/forward). */
interface NavEntry {
  key:
    | 'home'
    | 'courses'
    | 'courselist'
    | 'letters'
    | 'letter'
    | 'facetIndex'
    | 'facet'
    | 'help'
    | 'stats'
    | 'course'
    | 'search'
    | 'support';
  arg?: string; // course slug / search keyword / letter / facet kind or "kind:id"
  page?: number; // catalog page for 'courses'
}

/** Per-user nav stack, keyed by Telegram user id. */
interface NavState {
  history: NavEntry[];
  index: number;
}

const BOT_USERNAME = process.env.TELEGRAM_BOT_USERNAME || 'syncourse_bot';
const APP_URL = process.env.PUBLIC_APP_URL || 'https://syncourse.pages.dev';
/** Public community surfaces. Both are fixed product links, not per-course data. */
const CHANNEL_URL = process.env.TELEGRAM_PUBLIC_CHANNEL || 'https://t.me/syncourse1';
const GROUP_URL = process.env.TELEGRAM_PUBLIC_GROUP || 'https://t.me/syncourse_chat';
/** Handle used to build `t.me/<handle>/<id>` links to a channel post. */
const CHANNEL_HANDLE = (process.env.TELEGRAM_CHANNEL_HANDLE || 'syncourse1').replace(/^@/, '');
/** Community-group archive. Course posts stay here after the channel copy expires. */
const GROUP_CHAT_ID = process.env.TELEGRAM_GROUP_ID || '-1003949840205';

/**
 * Telegram caps a `/start` deep-link payload at 64 characters.
 *
 * Course slugs are long enough that `dl_` + slug can exceed that, and the
 * channel's Download button then arrives truncated — the bot sees a slug that
 * does not exist and answers "course not found". Every course link therefore
 * addresses the row by its cuid, which is stable and ~25 characters.
 */
const START_PAYLOAD_MAX = 64;
export function botStartLink(payload: string): string {
  if (payload.length > START_PAYLOAD_MAX && process.env.NODE_ENV !== 'production') {
    throw new Error(
      `Telegram start payload is ${payload.length} chars (max ${START_PAYLOAD_MAX}): ${payload}`,
    );
  }
  return `https://t.me/${BOT_USERNAME}?start=${encodeURIComponent(payload)}`;
}

/**
 * The persistent buttons under the message box. Telegram keeps a reply
 * keyboard until another one replaces it, so every /start sets it once and the
 * reader can always get back to Browse, Search, the A–Z index or Support
 * without remembering a command.
 */
const QUICK = {
  browse: '📚 Browse courses',
  search: '🔍 Search',
  index: '🗂 A–Z index',
  categories: '🗂 Categories',
  instructors: '👨‍🏫 Instructors',
  random: '🎲 Surprise me',
  support: '🆘 Support',
  links: '🔗 Links',
  help: '❓ Help',
  home: '🏠 Home',
} as const;

const QUICK_ACTIONS = new Set<string>(Object.values(QUICK));
const LETTERS = ['0-9', ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split(''), '#'] as const;
const LETTERS_PER_PAGE = 8;

/**
 * What a Course may be. Cheat-sheets, roadmaps and notes are Resources now — one
 * post with its files and body, no lecturer, no curriculum, no price — so the bot
 * offering them here only ever produced a course nobody could fill in. Mirrors
 * `CONTENT_TYPES` in `apps/web/src/components/admin/CourseForm.tsx`.
 */
const COURSE_TYPES = ['course', 'mini-course'] as const;
/** Includes the retired values so an existing row still prints its own label. */
const TYPE_LABELS: Record<string, string> = {
  course: '📘 Course',
  'mini-course': '📗 Mini-course',
  'cheat-sheet': '📋 Cheat-sheet',
  roadmap: '🗺️ Roadmap',
};
/** Falls back to `course` rather than throwing: a bot typo shouldn't lose the row. */
const courseType = (value?: string | null): string =>
  (COURSE_TYPES as readonly string[]).includes(value ?? '') ? value! : 'course';

/**
 * Teacher names for a bot listing. A course can be taught by several people, so
 * every credit is selected, ordered the way the course credits them.
 */
const LECTURER_SELECT = {
  lecturers: { select: { lecturer: { select: { name: true } } }, orderBy: { orderIndex: 'asc' as const } },
};

/** Course with `LECTURER_SELECT` applied — the only shape `lecturerLine` needs. */
type WithLecturers = { lecturers: { lecturer: { name: string } }[] };

/** "Andrei Neagoie, Daniel Bourke", or null when nobody is credited yet. */
const lecturerLine = (c: WithLecturers): string | null =>
  c.lecturers.map((cl) => cl.lecturer.name).join(', ') || null;

/** The columns every catalogue list row needs (letter, category, instructor). */
type BotRowCourse = {
  id: string;
  title: string;
  slug: string;
  ratingAvg: number;
  ratingCount: number;
  isPremium: boolean;
  contentType: string;
  level: { name: string } | null;
  categories: { category: { name: string } }[];
  tags: { tag: string }[];
  lecturers: { lecturer: { name: string } }[];
};

/**
 * One typed teacher list. The bot asks for a single line, so a co-taught course
 * is entered the way the source post writes it — "Andrei Neagoie, Daniel Bourke"
 * — split on the separators `parseCourse` already splits "Taught By" on, and
 * capped at the same four names.
 */
const splitLecturers = (input: string): string[] => {
  const seen = new Set<string>();
  const names: string[] = [];
  for (const raw of input.split(/[,&/]/)) {
    const name = raw.trim();
    if (!name || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    names.push(name);
  }
  return names.slice(0, 4);
};

// ---------------------------------------------------------------------------
// Premium design system — every bot message follows the same visual language:
//   • ━━ divider bars for section separation
//   • Bold brand header, emoji accents, <code> for slugs/commands
//   • <a> links to the web app, inline keyboards for one-tap actions
// ---------------------------------------------------------------------------
const DIV = '━━━━━━━━━━━━━━━━━━';

@Injectable()
export class TelegramService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('TelegramBot');
  private polling = false;
  private stopped = false;
  private lastPollAt: Date | null = null;
  private lastUpdateAt: Date | null = null;
  private pollErrors = 0;
  private lastError: { at: string; message: string; stack?: string } | null = null;
  /** `getMe` is stable for the life of a deploy; cache it for the scanner. */
  private cachedBotId: number | null = null;
  /** Last rejection Telegram gave for a channel write, surfaced in cron output. */
  private lastChannelError: string | null = null;
  /** Deep link to the pinned A–Z index, cached so a batch of cards costs one read. */
  private indexUrlCache: { url: string | null; at: number } | null = null;
  /** Per-user cache of the most recent file the user forwarded/sent to the bot —
   *  keyed by Telegram user id so `/link` works from any chat (DM, group, topic). */
  private lastFileByUser = new Map<
    number,
    { messageId: number; fileId: string; fileName: string | null; fileSize: number | null }
  >();

  /** Per-user cache of the most recent PHOTO the user sent — used to set a
   *  course cover/banner directly from an image instead of a URL. */
  private lastPhotoByUser = new Map<number, { fileId: string; updatedAt: number }>();

  /** Message ids of bot bubbles that are PHOTOS (course cards with a cover).
   *  A photo message can't be editMessageText'd into another view, so when a
   *  button on a photo bubble is tapped we delete it and send the target as a
   *  fresh message instead (Argo-style replace, no dead bubbles). */
  private photoBubbles = new Map<number, Set<number>>();

  /**
   * Membership results for the join gate, keyed `${userId}:${chatRef}`.
   *
   * A joined answer is kept for five minutes: getChatMember is a network round
   * trip on every message otherwise, and /start plus every download force a
   * fresh check anyway. A "not joined" answer expires in twenty seconds so the
   * check right after a reader taps the channel and returns is fresh instead of
   * replaying the old no. Unknown (Telegram refused) is not cached at all.
   */
  private readonly membershipCache = new Map<
    string,
    { joined: boolean; at: number }
  >();
  /** Last time a gate message was sent to a user, so a burst of messages does
   *  not produce a burst of identical join prompts. */
  private readonly gateSentAt = new Map<number, number>();
  private botIdCache: { id: number | null; at: number } | null = null;
  /** Staff answers, cached five minutes. The gate asks per private message; a
   *  role change is not urgent enough to pay a database read every time. */
  private readonly adminCache = new Map<number, { value: boolean; at: number }>();
  /**
   * Enabled bot links, shared by the gate and `/links`.
   *
   * The gate runs on every private message; a database round trip there would
   * tax every interaction for a list that changes maybe once a month. The cache
   * is one minute old at most, and every admin write clears it immediately.
   */
  private botLinksCache: { links: BotLinkRow[]; at: number } | null = null;

  private async deleteMessage(chatId: number, messageId: number) {
    try {
      await this.api('deleteMessage', { chat_id: chatId, message_id: messageId });
    } catch {
      /* ignore */
    }
  }

  /** Active wizards, keyed by Telegram user id (memory cache over Postgres). */
  private courseWizards = new Map<number, CourseWizard>();

  /** Per-user nav stacks (memory cache over Postgres). */
  private navStates = new Map<number, NavState>();

  private async loadNav(userId: number): Promise<NavState | null> {
    const mem = this.navStates.get(userId);
    if (mem) return mem;
    const row = await this.prisma.telegramNav
      .findUnique({ where: { userId: BigInt(userId) } })
      .catch(() => null);
    if (!row) return null;
    const state: NavState = {
      history: (row.history as unknown as NavEntry[]) ?? [],
      index: row.index ?? 0,
    };
    this.navStates.set(userId, state);
    return state;
  }

  private async saveNav(userId: number, state: NavState) {
    this.navStates.set(userId, state);
    await this.prisma.telegramNav
      .upsert({
        where: { userId: BigInt(userId) },
        create: { userId: BigInt(userId), history: (state.history as unknown) as object, index: state.index },
        update: { history: (state.history as unknown) as object, index: state.index },
      })
      .catch((e) => this.logger.error(`saveNav failed: ${(e as Error).message}`));
  }

  /** Push a new view onto the stack (truncating any forward history). */
  private async pushNav(userId: number, entry: NavEntry) {
    const state = (await this.loadNav(userId)) ?? { history: [], index: -1 };
    state.history = state.history.slice(0, state.index + 1);
    state.history.push(entry);
    state.index = state.history.length - 1;
    await this.saveNav(userId, state);
  }

  /**
   * Browser-style back/forward row for a given user. ◀️ Back appears when
   * history exists behind, ▶️ Forward appears when there's history ahead
   * (i.e. after the user went back). Both edit the tapped message in place.
   */
  private async navRowFor(userId: number): Promise<KbButton[]> {
    const state = await this.loadNav(userId);
    if (!state || state.history.length === 0) return [];
    const row: KbButton[] = [];
    if (state.index > 0) row.push({ text: '◀️ Back', callback_data: 'nav:back' });
    if (state.index < state.history.length - 1) row.push({ text: 'Forward ▶️', callback_data: 'nav:fwd' });
    return row;
  }

  /** Go back one view — re-render the previous entry into the tapped message. */
  private async navBack(chatId: number, userId: number, messageId?: number) {
    const state = await this.loadNav(userId);
    if (!state || state.index <= 0) return;
    state.index--;
    await this.saveNav(userId, state);
    const entry = state.history[state.index];
    if (entry) await this.renderNavEntry(chatId, userId, entry, messageId);
  }

  /** Go forward one view (redo) — re-render the next entry into the message. */
  private async navFwd(chatId: number, userId: number, messageId?: number) {
    const state = await this.loadNav(userId);
    if (!state || state.index >= state.history.length - 1) return;
    state.index++;
    await this.saveNav(userId, state);
    const entry = state.history[state.index];
    if (entry) await this.renderNavEntry(chatId, userId, entry, messageId);
  }

  /** Re-render a nav entry (used by back/forward). */
  private async renderNavEntry(chatId: number, userId: number, entry: NavEntry, messageId?: number) {
    switch (entry.key) {
      case 'home':
        await this.sendWelcome(chatId, undefined, messageId, userId);
        break;
      case 'courses':
        await this.sendCourseList(chatId, undefined, entry.page ?? 0, messageId, userId);
        break;
      case 'courselist':
        await this.sendCoursePicker(chatId, undefined, entry.page ?? 0, messageId, userId);
        break;
      case 'help':
        await this.sendHelp(chatId, undefined, false, messageId, userId);
        break;
      case 'support':
        await this.showSupport(chatId, undefined, messageId, userId);
        break;
      case 'stats':
        await this.sendStats(chatId, undefined, messageId, userId);
        break;
      case 'course':
        await this.sendCourseCard(chatId, entry.arg ?? '', undefined, messageId, userId);
        break;
      case 'search':
        await this.searchCourses(chatId, entry.arg ?? '', undefined, messageId, userId, entry.page ?? 0);
        break;
      case 'facetIndex':
        await this.sendFacetIndex(
          chatId,
          (entry.arg as FacetKind) ?? 'category',
          entry.page ?? 0,
          undefined,
          messageId,
          userId,
        );
        break;
      case 'facet': {
        const [kind, id] = (entry.arg ?? '').split(':');
        await this.sendFacetList(
          chatId,
          (kind as FacetKind) ?? 'category',
          id ?? '',
          entry.page ?? 0,
          undefined,
          messageId,
          userId,
        );
        break;
      }
    }
  }

  private async loadWizard(userId: number): Promise<CourseWizard | null> {
    const mem = this.courseWizards.get(userId);
    if (mem) return mem;
    const row = await this.prisma.telegramWizard
      .findUnique({ where: { userId: BigInt(userId) } })
      .catch(() => null);
    if (!row) return null;
    const wizard: CourseWizard = {
      kind: row.kind as CourseWizard['kind'],
      step: row.step as CourseWizard['step'],
      data: (row.data as Record<string, unknown>) ?? {},
      messageId: row.messageId ? Number(row.messageId) : undefined,
      expiresAt: row.expiresAt.getTime(),
    };
    if (wizard.expiresAt < Date.now()) {
      await this.clearWizard(userId);
      return null;
    }
    this.courseWizards.set(userId, wizard);
    return wizard;
  }

  private async saveWizard(userId: number, wizard: CourseWizard) {
    this.courseWizards.set(userId, wizard);
    await this.prisma.telegramWizard
      .upsert({
        where: { userId: BigInt(userId) },
        create: {
          userId: BigInt(userId),
          kind: wizard.kind,
          step: wizard.step,
          data: (wizard.data as unknown) as object,
          messageId: wizard.messageId ? BigInt(wizard.messageId) : null,
          expiresAt: new Date(wizard.expiresAt),
        },
        update: {
          kind: wizard.kind,
          step: wizard.step,
          data: (wizard.data as unknown) as object,
          messageId: wizard.messageId ? BigInt(wizard.messageId) : null,
          expiresAt: new Date(wizard.expiresAt),
        },
      })
      .catch((e) => this.logger.error(`saveWizard failed: ${(e as Error).message}`));
  }

  private async clearWizard(userId: number) {
    this.courseWizards.delete(userId);
    await this.prisma.telegramWizard
      .deleteMany({ where: { userId: BigInt(userId) } })
      .catch(() => undefined);
  }

  constructor(
    private readonly prisma: PrismaService,
    private readonly cloudinary: CloudinaryService,
    private readonly drafts: IngestDraftService,
    private readonly support: SupportService,
    private readonly pipeline: PipelineService,
    private readonly access: AccessService,
  ) {}

  private get token(): string {
    return process.env.TELEGRAM_BOT_TOKEN || '';
  }

  private get enabled(): boolean {
    return Boolean(this.token);
  }

  private api(method: string, body?: unknown): Promise<Response> {
    return fetch(`https://api.telegram.org/bot${this.token}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
  }

  /**
   * Telegram delivery model.
   *
   * A Vercel Function only exists while a request is in flight — an in-process
   * `getUpdates` loop would stall the moment the instance is frozen, so the bot
   * would silently stop answering. When we're on Vercel (or TELEGRAM_MODE says
   * so) updates arrive over the webhook instead and polling stays off. Set
   * TELEGRAM_MODE=polling to force the old behaviour (Render, local dev).
   */
  private get webhookMode(): boolean {
    const mode = (process.env.TELEGRAM_MODE || '').trim().toLowerCase();
    if (mode === 'webhook') return true;
    if (mode === 'polling') return false;
    // Any host that can hold a socket open for the duration of a POST can take
    // the webhook — that is Render and a VPS just as much as Vercel. Before
    // this, only VERCEL turned the webhook on, so a container on Render fell
    // back to long polling and collided with whatever webhook was registered.
    return Boolean(process.env.TELEGRAM_WEBHOOK_URL || process.env.VERCEL);
  }

  /** Public https URL Telegram should POST updates to. */
  private get webhookUrl(): string | null {
    const configured = (process.env.TELEGRAM_WEBHOOK_URL || '').trim();
    if (configured) return configured;
    const base =
      (process.env.TELEGRAM_WEBHOOK_BASE_URL || '').trim() ||
      (process.env.VERCEL_PROJECT_PRODUCTION_URL
        ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
        : '') ||
      (process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : '');
    if (!base) return null;
    return `${base.replace(/\/+$/, '')}/api/telegram/webhook`;
  }

  /** Register (or re-register) the webhook. Idempotent, so it is safe to call
   *  on every cold start — it also self-heals a webhook Telegram dropped. */
  /** Keep Telegram's command menu in sync with the commands we actually serve. */
  private async syncCommands() {
    try {
      const res = await this.api('setMyCommands', {
        commands: [
          { command: 'start', description: 'Welcome, banner and quick buttons' },
          { command: 'courses', description: 'Browse every course' },
          { command: 'index', description: 'A–Z course index' },
          { command: 'categories', description: 'Browse courses by category' },
          { command: 'instructors', description: 'Browse courses by instructor' },
          { command: 'search', description: 'Search by name, topic or instructor' },
          { command: 'random', description: 'Surprise me with a course' },
          { command: 'download', description: 'Get the files for a course' },
          { command: 'support', description: 'Message the team' },
          { command: 'links', description: 'Channels, groups and pages' },
          { command: 'help', description: 'All commands' },
        ],
      });
      const json = (await res.json()) as { ok: boolean; description?: string };
      if (!json.ok) this.logger.warn(`setMyCommands failed: ${json.description ?? 'unknown'}`);
    } catch (err) {
      this.logger.warn(`setMyCommands error: ${(err as Error).message}`);
    }
  }

  private async syncWebhook() {
    const url = this.webhookUrl;
    if (!url) {
      this.logger.warn('Telegram webhook mode, but no public URL — set TELEGRAM_WEBHOOK_URL');
      return;
    }
    try {
      const body: Record<string, unknown> = {
        url,
        allowed_updates: ['message', 'callback_query', 'chat_join_request'],
      };
      const secret = (process.env.TELEGRAM_WEBHOOK_SECRET || '').trim();
      if (secret) body.secret_token = secret;
      const res = await this.api('setWebhook', body);
      const json = (await res.json()) as { ok: boolean; description?: string };
      if (json.ok) this.logger.log(`Telegram webhook registered → ${url}`);
      else this.logger.error(`setWebhook failed: ${json.description}`);
    } catch (err) {
      this.logger.error(`setWebhook error: ${(err as Error).message}`);
    }
  }

  async onModuleInit() {
    if (!this.enabled) {
      this.logger.warn('TELEGRAM_BOT_TOKEN not set — bot disabled');
      return;
    }
    if (this.webhookMode) {
      this.polling = false;
      this.logger.log('Telegram bot running in WEBHOOK mode');
      // fire-and-forget: registering must not delay the first request
      void this.syncWebhook();
      void this.syncCommands();
      // Telegram keeps exactly one webhook URL, and every deployment process
      // calls setWebhook on boot — the paused Vercel project re-registers its
      // own URL the moment it wakes. Re-assert this host every 30 minutes so a
      // stray boot cannot silently move the bot onto a host that is out of
      // quota. 48 calls a day; idempotent and cheap.
      setInterval(() => void this.syncWebhook(), 30 * 60 * 1000).unref();
      return;
    }
    this.polling = true;
    // small delay so the HTTP server is ready before the first request
    setTimeout(() => void this.pollLoop(), 3000);
    void this.syncCommands();
  }

  onModuleDestroy() {
    this.stopped = true;
  }

  /** How many delivered update ids we remember to swallow Telegram webhook
   *  retries (Telegram re-sends an update when it doesn't get a 2xx in time). */
  private seenUpdates = new Set<number>();

  private rememberUpdate(id: number) {
    this.seenUpdates.add(id);
    if (this.seenUpdates.size > 500) {
      const oldest = this.seenUpdates.values().next().value;
      if (oldest !== undefined) this.seenUpdates.delete(oldest);
    }
  }

  /**
   * One Telegram update, delivered by webhook (POST /api/telegram/webhook).
   * Errors are swallowed and reported as ok so Telegram doesn't enter an
   * infinite redelivery loop over a permanently failing update.
   */
  async handleWebhook(
    update: TelegramUpdate,
    secret?: string,
  ): Promise<{ ok: boolean; status?: string }> {
    const expected = (process.env.TELEGRAM_WEBHOOK_SECRET || '').trim();
    // Fail closed in production: a webhook without its shared secret lets
    // anyone POST forged updates (and forged file/link commands) to the bot.
    if (!expected && process.env.NODE_ENV === 'production') {
      throw new ForbiddenException('webhook secret is not configured');
    }
    if (expected && !secretsMatch(secret, expected)) {
      throw new ForbiddenException('invalid webhook secret');
    }
    if (!this.enabled) return { ok: true, status: 'disabled' };
    if (!update || typeof update.update_id !== 'number') return { ok: true, status: 'ignored' };
    if (this.seenUpdates.has(update.update_id)) return { ok: true, status: 'duplicate' };
    this.rememberUpdate(update.update_id);
    this.lastUpdateAt = new Date();
    try {
      await this.handleUpdate(update);
    } catch (err) {
      const e = err as Error;
      this.pollErrors++;
      this.lastError = { at: new Date().toISOString(), message: e.message, stack: e.stack };
      this.logger.error(`webhook update ${update.update_id} failed: ${e.message}\n${e.stack ?? ''}`);
    }
    return { ok: true };
  }

  private async pollLoop() {
    let offset = 0;
    let conflictBackoff = 0;
    while (this.polling && !this.stopped) {
      try {
        this.lastPollAt = new Date();
        const res = await fetch(
          `https://api.telegram.org/bot${this.token}/getUpdates?timeout=25&offset=${offset}&allowed_updates=${encodeURIComponent(
            JSON.stringify(['message', 'callback_query', 'chat_join_request']),
          )}`,
        );
        const data = (await res.json()) as { ok: boolean; result?: TelegramUpdate[]; description?: string };
        if (!data.ok) {
          if (data.description?.includes('409')) {
            // Another instance (old deploy) holds the poll lock. It will die on
            // its own during the deploy — back off and RETRY instead of giving
            // up forever, otherwise the bot stays dead after every redeploy.
            conflictBackoff = Math.min(conflictBackoff + 5, 60);
            this.pollErrors++;
            this.logger.warn(`409 conflict (another instance polling) — retrying in ${conflictBackoff}s`);
            await this.sleep(conflictBackoff * 1000);
            continue;
          }
          conflictBackoff = 0;
          this.pollErrors++;
          this.logger.warn(`getUpdates failed: ${data.description}`);
          await this.sleep(2000);
          continue;
        }
        conflictBackoff = 0;
        const updates = data.result ?? [];
        for (const update of updates) {
          offset = Math.max(offset, update.update_id + 1);
          this.lastUpdateAt = new Date();
          try {
            await this.handleUpdate(update);
          } catch (err) {
            this.pollErrors++;
            const e = err as Error;
            this.lastError = { at: new Date().toISOString(), message: e.message, stack: e.stack };
            this.logger.error(`update ${update.update_id} failed: ${e.message}\n${e.stack ?? ''}`);
          }
        }
      } catch (err) {
        if (this.stopped) return;
        this.pollErrors++;
        this.logger.warn(`poll error: ${(err as Error).message} — retrying`);
        await this.sleep(2000);
      }
    }
  }

  private sleep(ms: number) {
    return new Promise((r) => setTimeout(r, ms));
  }

  // ---------------------------------------------------------------
  // Update dispatch
  // ---------------------------------------------------------------

  private async handleUpdate(update: TelegramUpdate) {
    if (update.callback_query) {
      await this.handleCallback(update.callback_query);
      return;
    }
    if (update.chat_join_request) {
      await this.handleJoinRequest(update.chat_join_request);
      return;
    }
    const msg = update.message;
    if (!msg) return;
    const chatId = msg.chat.id;
    const threadId = msg.message_thread_id ?? null;
    // Remember which forum topic content actually lands in, so a recovered bot
    // post is filed beside its neighbours instead of the General topic.
    if ((msg.chat.type === 'group' || msg.chat.type === 'supergroup') && threadId) {
      void this.rememberScanTopic(chatId, threadId);
    }

    // Cache the most recent file per USER so `/link <slug>` works as a plain
    // message right after forwarding a ZIP anywhere (no reply gesture needed).
    // Persisted to Postgres so API restarts (Render free tier) don't lose it.
    const msgDoc = msg.document ?? msg.video ?? msg.audio;
    const fromId = msg.from?.id ?? chatId;
    // The vault cleaner stages archives over the Bot API ceiling in its own DM
    // with the bot. Telegram still delivers those updates here, but they are
    // machinery, not a reader: never cache them or send a join gate back.
    if (msg.chat.type === 'private' && fromId === automationUserId()) return;
    // The join gate runs before anything else in a private chat: no catalogue,
    // no file and no wizard until the reader is in the channel(s) the owner
    // marked as required. Staff bypass it (they must be able to run the bot).
    // A Telegram error never locks everyone out — see membershipGate.
    const forceGate = (msg.text ?? '').trim().startsWith('/start');
    if (
      msg.chat.type === 'private' &&
      !(await this.membershipGate(chatId, fromId, threadId, forceGate))
    ) {
      return;
    }
    // remember the most recent photo — used by the wizard to set a cover
    const photo = msg.photo && msg.photo.length > 0 ? msg.photo[msg.photo.length - 1] : undefined;
    if (photo) {
      this.lastPhotoByUser.set(fromId, { fileId: photo.file_id, updatedAt: Date.now() });
    }
    // Telegram Desktop sends a dragged-in image as a DOCUMENT, so a cover
    // upload used to overwrite this cache and get attached as the course
    // download (a 0.2 MB jpg standing in for a 133 MB ZIP). Covers are never
    // the course file, so keep them out of the cache — an admin who really
    // wants to ship an image or PDF can still reply to it with /link <slug>.
    if (msgDoc && isCoverImage(msgDoc)) {
      this.lastPhotoByUser.set(fromId, { fileId: msgDoc.file_id, updatedAt: Date.now() });
      this.logger.log(`Ignoring image document as course file: ${msgDoc.file_name ?? 'unnamed'} (treated as a cover)`);
    } else if (msgDoc) {
      this.lastFileByUser.set(fromId, {
        messageId: msg.message_id,
        fileId: msgDoc.file_id,
        fileName: msgDoc.file_name ?? null,
        fileSize: msgDoc.file_size ?? null,
      });
      await this.prisma.telegramUserFile
        .upsert({
          where: { userId: BigInt(fromId) },
          create: {
            userId: BigInt(fromId),
            fileId: msgDoc.file_id,
            fileName: msgDoc.file_name ?? null,
            fileSizeMb: msgDoc.file_size == null ? null : mbFromBytes(msgDoc.file_size),
          },
          update: {
            fileId: msgDoc.file_id,
            fileName: msgDoc.file_name ?? null,
            fileSizeMb: msgDoc.file_size == null ? null : mbFromBytes(msgDoc.file_size),
          },
        })
        .catch((e) => this.logger.error(`persist user file failed: ${(e as Error).message}`));
      await this.logActivity(fromId, chatId, 'file', `${msgDoc.file_name ?? 'file'} (${(msgDoc.file_size ?? 0) / 1024 / 1024} MB) cached`);
    }

    // If an interactive wizard is in progress, plain text feeds it — unless
    // the user explicitly sends /cancel (handled below). Loaded from Postgres
    // so a deploy mid-flow doesn't lose the wizard. Loaded *before* the watcher
    // because a photo being used to correct a draft must not also be attached
    // to that draft as a second image.
    const wizard = await this.loadWizard(fromId);

    if (
      photo &&
      !msg.text &&
      wizard?.kind === 'draftfield' &&
      wizard.step === 'value' &&
      wizard.data.draftField &&
      TelegramService.DRAFT_IMAGE_FIELDS.has(wizard.data.draftField)
    ) {
      if (msg.chat.type === 'private') await this.deleteMessage(chatId, msg.message_id);
      await this.applyDraftPhoto(chatId, fromId, threadId, wizard, photo.file_id);
      return;
    }

    // Phase 3 — the group watcher. This only ever writes an `IngestDraft`; the
    // catalog changes when an admin taps Create. It runs before the wizard and
    // the `!msg.text` return because ZIP posts carry no text.
    await this.observeGroupMessage(msg);

    // A photo at the cover-image step sets the banner directly (no URL needed).
    // NOTE: this MUST run before the `if (!msg.text) return;` below — photos
    // carry no text, so the early return would silently drop them.
    if (wizard && photo && !msg.text) {
      // the user's input photo is consumed by the wizard — remove it so the
      // chat stays clean (single morphing bubble, no pile-up)
      if (msg.chat.type === 'private') await this.deleteMessage(chatId, msg.message_id);
      if (wizard.kind === 'course' && wizard.step === 'image') {
        wizard.data.imageUrl = photo.file_id;
        wizard.data.imageIsTelegram = true;
        wizard.step = 'confirm';
        await this.saveWizard(fromId, wizard);
        await this.showWizardConfirm(chatId, fromId, threadId);
        return;
      }
      if (wizard.kind === 'edit' && wizard.step === 'value' && wizard.data.editField === 'image') {
        await this.applyEditField(chatId, fromId, threadId, wizard, { imageTelegramFileId: photo.file_id });
        return;
      }
    }

    if (!msg.text) return;
    const text = msg.text.trim();
    const [command, ...rest] = text.split(/\s+/);
    const arg = rest.join(' ').trim();
    // The persistent reply keyboard sends its labels as ordinary text. Handle
    // them before the wizard/assistant so the bottom buttons always work.
    if (QUICK_ACTIONS.has(text) && msg.chat.type === 'private') {
      await this.deleteMessage(chatId, msg.message_id);
      await this.clearWizard(fromId).catch(() => undefined);
      await this.handleQuickAction(chatId, fromId, text, threadId);
      return;
    }
    if (wizard && !text.startsWith('/') && !command.startsWith('wz:')) {
      // the answer feeds the wizard — remove the user's input message too
      if (msg.chat.type === 'private') await this.deleteMessage(chatId, msg.message_id);
      await this.handleWizardText(chatId, fromId, text, threadId, wizard, msg.from?.username);
      return;
    }

    // A private message that is not a command is a question. If a support
    // thread is already open, append to it; otherwise ask before filing one, so
    // a stray "hi" never becomes a ticket.
    if (!text.startsWith('/') && msg.chat.type === 'private') {
      await this.deleteMessage(chatId, msg.message_id);
      await this.handleFreeText(chatId, fromId, text, threadId, msg.from?.username);
      return;
    }

    switch (command) {
      case '/start': {
        const payload = arg.replace(/^@\w+\s*/, '');
        if (payload.startsWith('view_')) {
          // A channel post's "Open in bot" button lands here: the reader sees
          // the same card the channel advertised, with download buttons.
          await this.sendCourseCard(chatId, payload.slice(5), threadId, undefined, fromId);
        } else if (payload === 'index' || payload === 'letters') {
          await this.pushNav(fromId, { key: 'letters' });
          await this.sendLetterIndex(chatId, threadId, undefined, fromId);
        } else if (payload === 'browse') {
          await this.pushNav(fromId, { key: 'courses', page: 0 });
          await this.sendCourseList(chatId, threadId, 0, undefined, fromId);
        } else if (payload === 'search') {
          await this.startSearchWizard(chatId, fromId, threadId);
        } else if (payload === 'random') {
          await this.sendRandomCourse(chatId, threadId, undefined, fromId);
        } else if (payload === 'categories') {
          await this.pushNav(fromId, { key: 'facetIndex', arg: 'category', page: 0 });
          await this.sendFacetIndex(chatId, 'category', 0, threadId, undefined, fromId);
        } else if (payload === 'instructors') {
          await this.pushNav(fromId, { key: 'facetIndex', arg: 'instructor', page: 0 });
          await this.sendFacetIndex(chatId, 'instructor', 0, threadId, undefined, fromId);
        } else if (payload.startsWith('cat_')) {
          await this.pushNav(fromId, { key: 'facet', arg: `category:${payload.slice(4)}`, page: 0 });
          await this.sendFacetList(chatId, 'category', payload.slice(4), 0, threadId, undefined, fromId);
        } else if (payload.startsWith('lec_')) {
          await this.pushNav(fromId, { key: 'facet', arg: `instructor:${payload.slice(4)}`, page: 0 });
          await this.sendFacetList(chatId, 'instructor', payload.slice(4), 0, threadId, undefined, fromId);
        } else if (payload.startsWith('letter_')) {
          const raw = payload.slice(7).toUpperCase();
          const letter = raw === 'OTHER' ? '#' : raw;
          await this.pushNav(fromId, { key: 'letter', arg: letter });
          await this.sendLetterList(chatId, letter, 0, threadId, undefined, fromId);
        } else if (payload.startsWith('dlf_')) {
          await this.sendLinkedFile(chatId, payload.slice(4), 'file', threadId);
        } else if (payload.startsWith('dlmod_')) {
          await this.sendLinkedFile(chatId, payload.slice(6), 'module', threadId);
        } else if (payload.startsWith('dlm_')) {
          await this.sendResourceMedia(chatId, payload.slice(4), threadId);
        } else if (payload.startsWith('dl_')) {
          await this.sendCourseFile(chatId, payload.slice(3), threadId);
        } else if (payload.startsWith('download_')) {
          await this.sendLessonLink(chatId, payload.slice(9));
        } else if (payload.startsWith('pair_')) {
          await this.pairFromStart(chatId, payload, msg.from, threadId);
        } else {
          await this.pushNav(fromId, { key: 'home' });
          await this.sendWelcome(chatId, threadId, undefined, fromId);
        }
        break;
      }
      case '/report': {
        if (msg.chat.type === 'private') {
          await this.sendText(
            chatId,
            'Use /report in the community group, replying to the message you want a moderator to see.',
            threadId,
          );
          break;
        }
        const replied = msg.reply_to_message;
        const who = msg.from?.username ? `@${msg.from.username}` : msg.from?.first_name ?? String(fromId);
        const about = replied
          ? `message ${replied.message_id}: ${(replied.text ?? replied.caption ?? 'a file').slice(0, 300)}`
          : 'no message was replied to';
        await this.alertAdmins(
          `🚩 Report in ${msg.chat.title ?? 'the group'}\n\nFrom ${who} (id ${fromId})\nAbout ${about}`,
        );
        await this.sendText(chatId, 'Report sent to the moderators. Thank you.', threadId);
        break;
      }
      case '/links':
        await this.sendBotLinks(chatId, threadId, undefined, fromId);
        break;
      case '/help':
        await this.pushNav(fromId, { key: 'help' });
        await this.sendHelp(chatId, threadId, undefined, undefined, fromId);
        break;
      case '/support':
        if (msg.chat.type !== 'private') {
          await this.sendRich(
            chatId,
            `${this.brandHeader('Support')}\n\n🔒 Support conversations are private.\n\nOpen a direct chat with me: <a href="https://t.me/${BOT_USERNAME}">@${BOT_USERNAME}</a> and send <code>/support</code> there.`,
            threadId,
          );
          break;
        }
        await this.pushNav(fromId, { key: 'support' });
        await this.showSupport(chatId, threadId, undefined, fromId);
        break;
      case '/done':
        if ((await this.loadWizard(fromId))?.kind === 'support') {
          await this.clearWizard(fromId);
          await this.sendRich(
            chatId,
            `${this.brandHeader('Support')}\n\n✅ Conversation saved. The team will reply here when there is an update.\n\nYou can start again any time with <code>/support</code>.`,
            threadId,
          );
        } else {
          await this.sendText(chatId, 'Nothing to finish.', threadId);
        }
        break;
      case '/courselist':
        // picker: tap a course button to see its details card
        await this.pushNav(fromId, { key: 'courselist', page: 0 });
        await this.sendCoursePicker(chatId, threadId, 0, undefined, fromId);
        break;
      case '/index':
      case '/letters':
      case '/az':
        await this.pushNav(fromId, { key: 'letters' });
        await this.sendLetterIndex(chatId, threadId, undefined, fromId);
        break;
      case '/categories':
      case '/category':
        await this.pushNav(fromId, { key: 'facetIndex', arg: 'category', page: 0 });
        await this.sendFacetIndex(chatId, 'category', 0, threadId, undefined, fromId);
        break;
      case '/instructors':
      case '/instructor':
      case '/lecturers':
      case '/lecturer':
        await this.pushNav(fromId, { key: 'facetIndex', arg: 'instructor', page: 0 });
        await this.sendFacetIndex(chatId, 'instructor', 0, threadId, undefined, fromId);
        break;
      case '/random':
        await this.sendRandomCourse(chatId, threadId, undefined, fromId);
        break;
      case '/menu':
        await this.pushNav(fromId, { key: 'home' });
        await this.sendWelcome(chatId, threadId, undefined, fromId);
        break;
      case '/courses':
        // catalog: paginated list, titles deep-link straight to download
        await this.pushNav(fromId, { key: 'courses', page: 0 });
        await this.sendCourseList(chatId, threadId, 0, undefined, fromId);
        break;
      case '/course-detail':
      case '/course': // alias kept for backward compatibility
        if (arg) {
          await this.pushNav(fromId, { key: 'course', arg });
          await this.sendCourseCard(chatId, arg, threadId, undefined, fromId);
        } else {
          // interactive: prompt for a name/slug and find a match
          await this.startCourseLookup(chatId, fromId, threadId);
        }
        break;
      case '/edit':
        if (await this.isAdmin(fromId)) {
          if (arg) {
            const tokens = arg.split(/\s+/);
            const fieldToken = (tokens[1] ?? '').toLowerCase().replace(/^--/, '');
            const EDIT_FIELDS = ['title', 'instructor', 'category', 'level', 'type', 'price', 'image', 'cover'];
            if (tokens.length >= 3 && EDIT_FIELDS.includes(fieldToken)) {
              // one-line: /edit <title> <field> <value>
              const field = fieldToken === 'cover' ? 'image' : fieldToken;
              await this.editCourseOneLine(chatId, fromId, tokens[0], field, tokens.slice(2).join(' ').trim(), threadId);
            } else {
              await this.startEditWizard(chatId, fromId, arg, threadId);
            }
          } else {
            await this.pickerFor(chatId, fromId, 'edit', 0, undefined, threadId);
          }
        } else {
          await this.sendText(chatId, '⛔ This command is for admins only.', threadId);
        }
        break;
      case '/search':
        if (arg) {
          await this.pushNav(fromId, { key: 'search', arg });
          await this.searchCourses(chatId, arg, threadId, undefined, fromId);
        } else {
          // interactive: ask for a keyword
          await this.startSearchWizard(chatId, fromId, threadId);
        }
        break;
      case '/download': {
        // Accept a slug OR a title (case-insensitive):
        //   /download complete-machine-learning-and-data-science-2021
        //   /download Complete Machine Learning and Data Science 2021
        if (!arg) {
          // interactive: ask which course
          await this.startDownloadWizard(chatId, fromId, threadId);
          break;
        }
        const slug = await this.resolveSlugByArg(arg);
        if (!slug) {
          await this.sendRich(
            chatId,
            `${this.brandHeader('Download')}\n\n` +
              `❌ Couldn't find a course matching <code>${esc(arg)}</code>.\n\n` +
              `Try <code>/search &lt;keyword&gt;</code> or see all with <code>/courses</code>.`,
            threadId,
          );
        } else {
          await this.sendCourseFile(chatId, slug, threadId);
        }
        break;
      }
      case '/link':
        await this.logActivity(fromId, chatId, 'command', `/link ${arg}`);
        if (await this.isAdmin(fromId)) {
          if (arg) await this.linkCourse(chatId, arg, msg, threadId, fromId);
          else await this.startLinkWizard(chatId, fromId, threadId);
        } else {
          await this.sendText(chatId, '⛔ This command is for admins only.', threadId);
        }
        break;
      case '/unlink':
        if (await this.isAdmin(fromId)) {
          if (arg) await this.unlinkCourse(chatId, arg, threadId);
          else await this.startUnlinkWizard(chatId, fromId, threadId);
        } else {
          await this.sendText(chatId, '⛔ This command is for admins only.', threadId);
        }
        break;
      case '/import':
        if (await this.isAdmin(fromId)) {
          await this.importRange(chatId, arg, threadId);
        } else {
          await this.sendText(chatId, '⛔ This command is for admins only.', threadId);
        }
        break;
      case '/newcourse':
        if (await this.isAdmin(fromId)) {
          if (arg.split('|').length >= 2 && arg.split('|')[0]?.trim() && arg.split('|')[1]?.trim()) {
            // one-line format still supported: /newcourse Title | Instructor | ...
            await this.newCourse(chatId, arg, threadId);
          } else {
            // otherwise start the guided wizard
            await this.startCourseWizard(chatId, fromId, threadId);
          }
        } else {
          await this.sendText(chatId, '⛔ This command is for admins only.', threadId);
        }
        break;
      case '/cancel':
        if (await this.loadWizard(fromId)) {
          await this.clearWizard(fromId);
          await this.sendRich(
            chatId,
            `${this.brandHeader('Cancelled')}\n\n` +
              `❌ Wizard cancelled. No changes were made.`,
            threadId,
          );
        } else {
          await this.sendText(chatId, 'Nothing to cancel — no wizard in progress.', threadId);
        }
        break;
      case '/broadcast':
        if (await this.isAdmin(fromId)) {
          if (arg) await this.broadcast(chatId, arg, threadId);
          else await this.startBroadcastWizard(chatId, fromId, threadId);
        } else {
          await this.sendText(chatId, '⛔ This command is for admins only.', threadId);
        }
        break;
      case '/lockgroup':
      case '/unlockgroup':
        if (!(await this.isAdmin(fromId))) {
          await this.sendText(chatId, '⛔ This command is for admins only.', threadId);
        } else if (msg.chat.type !== 'group' && msg.chat.type !== 'supergroup') {
          await this.sendText(chatId, 'Use this command inside the community group.', threadId);
        } else {
          await this.sendText(chatId, await this.setGroupLock(chatId, command === '/lockgroup'), threadId);
        }
        break;
      case '/stats':
        if (await this.isAdmin(fromId)) {
          await this.pushNav(fromId, { key: 'stats' });
          await this.sendStats(chatId, threadId, undefined, fromId);
        } else {
          await this.sendText(chatId, '⛔ This command is for admins only.', threadId);
        }
        break;
      case '/drafts':
        if (await this.isAdmin(fromId)) {
          await this.sendDraftList(chatId, threadId);
        } else {
          await this.sendText(chatId, '⛔ This command is for admins only.', threadId);
        }
        break;
      case '/draft':
        if (await this.isAdmin(fromId)) {
          if (arg) await this.sendDraftDetail(chatId, arg, threadId);
          else await this.sendDraftList(chatId, threadId);
        } else {
          await this.sendText(chatId, '⛔ This command is for admins only.', threadId);
        }
        break;
      case '/approve':
        if (await this.isAdmin(fromId)) {
          if (arg) await this.approveDraft(chatId, fromId, arg, threadId);
          else await this.sendText(chatId, 'Usage: /approve <draft id> — see /drafts', threadId);
        } else {
          await this.sendText(chatId, '⛔ This command is for admins only.', threadId);
        }
        break;
      case '/discard':
        if (await this.isAdmin(fromId)) {
          if (arg) await this.discardDraft(chatId, arg, threadId);
          else await this.sendText(chatId, 'Usage: /discard <draft id> — see /drafts', threadId);
        } else {
          await this.sendText(chatId, '⛔ This command is for admins only.', threadId);
        }
        break;
      case '/tickets':
        if (await this.isAdmin(fromId)) {
          await this.sendSupportTickets(chatId, threadId);
        } else {
          await this.sendText(chatId, '⛔ This command is for admins only.', threadId);
        }
        break;
      case '/channelindex':
        if (await this.isAdmin(fromId)) {
          const r = await this.publishChannelIndex();
          const pendingNote =
            r.pending && r.pending > 0
              ? `\n\n⏳ <b>${r.pending}</b> letters are still queued. Telegram rate-limits the channel, so run this again in a minute.`
              : '';
          await this.sendText(
            chatId,
            r.posted
              ? `${r.updated ? '♻️ Index refreshed' : '✅ Index posted and pinned'} (message ${r.messageId ?? '—'}).${pendingNote}`
              : `❌ ${r.reason ?? 'Could not publish the index.'}`,
            threadId,
          );
        } else {
          await this.sendText(chatId, '⛔ This command is for admins only.', threadId);
        }
        break;
      case '/channelwelcome':
        if (await this.isAdmin(fromId)) {
          const r = await this.publishChannelWelcome();
          await this.sendText(
            chatId,
            r.posted
              ? `${r.updated ? '♻️ Welcome refreshed' : '✅ Welcome posted and pinned'}.`
              : `❌ ${r.reason ?? 'Could not publish the welcome.'}`,
            threadId,
          );
        } else {
          await this.sendText(chatId, '⛔ This command is for admins only.', threadId);
        }
        break;
      case '/channelpost':
        if (await this.isAdmin(fromId)) {
          if (!arg) {
            await this.sendText(chatId, 'Usage: /channelpost <course title or slug>', threadId);
            break;
          }
          const slug = await this.resolveSlugByArg(arg);
          if (!slug) {
            await this.sendText(chatId, `❌ No course matches “${arg}”.`, threadId);
            break;
          }
          const r = await this.publishCourseToChannel(slug, { force: true });
          await this.sendText(
            chatId,
            r.posted
              ? r.unchanged && r.reason
                ? `ℹ️ ${r.reason}`
                : `${r.updated ? '♻️ Channel post updated' : '✅ Channel post published'}.`
              : `❌ ${r.reason ?? 'Could not publish the post.'}`,
            threadId,
          );
        } else {
          await this.sendText(chatId, '⛔ This command is for admins only.', threadId);
        }
        break;
      case '/channelsweep':
        if (await this.isAdmin(fromId)) {
          const deleted = await this.removeDeletedCoursePosts(30);
          await this.sendText(
            chatId,
            `🧹 <b>Channel sweep</b>\n\n` +
              `🗑 Deleted courses: <b>${deleted.removed}</b> removed · <b>${deleted.kept}</b> kept.\n` +
              `📌 Live announcements are kept indefinitely — the channel is an archive now.`,
            threadId,
          );
        } else {
          await this.sendText(chatId, '⛔ This command is for admins only.', threadId);
        }
        break;
      case '/channeldoctor':
        if (await this.isAdmin(fromId)) {
          const d = await this.channelDoctor(arg === 'fix');
          const roleIcon = (r: string) => (/administrator|creator/.test(r) ? '✅' : '❌');
          await this.sendRich(
            chatId,
            `${this.brandHeader('Channel Doctor')}\n\n` +
              `${roleIcon(d.channel)} <b>Channel</b> · <code>${esc(d.channel)}</code>\n` +
              `${roleIcon(d.group)} <b>Group</b> · <code>${esc(d.group)}</code>\n` +
              `${DIV}\n` +
              `📚 <b>${d.total}</b> courses · 📣 <b>${d.announced}</b> announced · 🟢 <b>${d.live}</b> live\n` +
              `🆕 <b>${d.neverAnnounced}</b> never announced · 🗄 <b>${d.missingGroupCopy}</b> without a group copy\n` +
              (d.fixed
                ? `${DIV}\n✅ Repaired: ${d.fixed.posted} posted · ${d.fixed.updated} updated · ${d.fixed.deleted} removed\n`
                : '') +
              (roleIcon(d.channel) === '❌' || roleIcon(d.group) === '❌'
                ? `${DIV}\n<b>Fix access</b>\n` +
                  `1. <a href="https://t.me/${BOT_USERNAME}?startchannel=true">Add @${BOT_USERNAME} to the channel</a>\n` +
                  `2. <a href="https://t.me/${BOT_USERNAME}?startgroup=true">Add @${BOT_USERNAME} to the group</a>\n` +
                  `3. Grant <b>Post, Edit, Delete and Pin</b> in both.\n` +
                  `4. Run <code>/channeldoctor fix</code>.`
                : `${DIV}\n<i>Run /channeldoctor fix to post pending courses and clear expired ones.</i>`),
            threadId,
          );
        } else {
          await this.sendText(chatId, '⛔ This command is for admins only.', threadId);
        }
        break;
      case '/reply':
        if (await this.isAdmin(fromId)) {
          const [ticketId, ...replyParts] = rest;
          const reply = replyParts.join(' ').trim();
          if (!ticketId || !reply) {
            await this.sendText(
              chatId,
              'Usage: /reply <ticket id> <message>\nSee /tickets for the open queue.',
              threadId,
            );
          } else {
            await this.replyFromTelegram(chatId, fromId, ticketId, reply, threadId);
          }
        } else {
          await this.sendText(chatId, '⛔ This command is for admins only.', threadId);
        }
        break;
      default:
        if (text.startsWith('/')) {
          await this.sendText(chatId, `Unknown command. Send /help for the list of commands.`, threadId);
        }
    }
  }

  private async handleCallback(cb: NonNullable<TelegramUpdate['callback_query']>) {
    const chatId = cb.message?.chat.id ?? cb.from.id;
    const messageId = cb.message?.message_id;
    const data = cb.data ?? '';
    try {
      await this.api('answerCallbackQuery', { callback_query_id: cb.id });
    } catch {
      /* ignore */
    }
    const uid = cb.from.id;
    // The gate's own button must always be processed, even though the reader is
    // still outside the channel. Everything else in a private chat is gated.
    if (data === 'gate:check') {
      await this.recheckGate(chatId, uid, null);
      return;
    }
    // Anything that hands over a file is checked fresh, not from the five-
    // minute cache: leaving the channel must cost the service at the next
    // download or /start.
    const forceGate = data.startsWith('dl') || data.startsWith('download_');
    if (
      cb.message?.chat.type === 'private' &&
      !(await this.membershipGate(chatId, uid, null, forceGate))
    ) {
      return;
    }
    // If the tapped bubble is a PHOTO (course card with a cover), it can't be
    // edited into a text view — delete it and render the target as a fresh
    // message instead (Argo-style replace, keeps the chat clean).
    const isPhotoBubble = messageId != null && (this.photoBubbles.get(uid)?.has(messageId) ?? false);
    if (isPhotoBubble) {
      await this.deleteMessage(chatId, messageId!);
      this.photoBubbles.get(uid)?.delete(messageId!);
    }
    const msgId = isPhotoBubble ? undefined : messageId;
    if (data.startsWith('dl:')) {
      // sending a file is a new message by nature (can't edit into a document)
      await this.sendCourseFile(chatId, await this.slugFromPayload(data.slice(3)));
      // a download tap completes the interactive download picker
      await this.clearWizard(uid);
    } else if (data.startsWith('dlmp:')) {
      // dlmp:<courseId>:<moduleIndex> — list that module's parts as buttons
      const [, courseId, idx] = data.split(':');
      await this.sendModuleParts(chatId, courseId, Number(idx));
    } else if (data.startsWith('dlp:')) {
      // dlp:<courseId>:<moduleIndex>:<partOrdinal> — send one chosen part
      const [, courseId, idx, part] = data.split(':');
      await this.sendCoursePart(chatId, courseId, Number(idx), Number(part));
      await this.clearWizard(uid);
    } else if (data.startsWith('dlm:')) {
      // dlm:<courseId>:<moduleIndex> — send one module's parts
      const [, courseId, idx] = data.split(':');
      await this.sendCourseModule(chatId, courseId, Number(idx));
      await this.clearWizard(uid);
    } else if (data.startsWith('dlall:')) {
      await this.sendCourseModule(chatId, data.slice(6), null);
      await this.clearWizard(uid);
    } else if (data === 'nav:back') {
      await this.navBack(chatId, uid, msgId);
    } else if (data === 'nav:fwd') {
      await this.navFwd(chatId, uid, msgId);
    } else if (data.startsWith('pg:')) {
      const page = Number(data.slice(3));
      if (!Number.isNaN(page)) {
        // update the top nav entry's page instead of stacking a new one
        const state = await this.loadNav(uid);
        if (state && state.history.length) {
          const top = state.history[state.index];
          if (top && top.key === 'courses') top.page = page;
          await this.saveNav(uid, state);
        }
        await this.sendCourseList(chatId, undefined, page, msgId, uid);
      }
    } else if (data.startsWith('clp:')) {
      const page = Number(data.slice(4));
      if (!Number.isNaN(page)) {
        const state = await this.loadNav(uid);
        if (state && state.history.length) {
          const top = state.history[state.index];
          if (top && top.key === 'courselist') top.page = page;
          await this.saveNav(uid, state);
        }
        await this.sendCoursePicker(chatId, undefined, page, msgId, uid);
      }
    } else if (data.startsWith('course:')) {
      const slug = await this.slugFromPayload(data.slice(7));
      await this.pushNav(uid, { key: 'course', arg: slug });
      await this.sendCourseCard(chatId, slug, undefined, msgId, uid);
    } else if (data.startsWith('edit:')) {
      const slug = await this.slugFromPayload(data.slice(5));
      await this.startEditWizard(chatId, uid, slug);
    } else if (data.startsWith('epg:')) {
      const page = Number(data.slice(4));
      if (!Number.isNaN(page)) {
        await this.pickerFor(chatId, uid, 'edit', page, msgId);
      }
    } else if (data.startsWith('ul:')) {
      await this.unlinkCourse(chatId, await this.slugFromPayload(data.slice(3)));
    } else if (data === 'noop') {
      /* the "Page X/Y" label is not clickable */
    } else if (data === 'courses') {
      await this.pushNav(uid, { key: 'courses', page: 0 });
      await this.sendCourseList(chatId, undefined, 0, msgId, uid);
    } else if (data === 'courselist') {
      await this.pushNav(uid, { key: 'courselist', page: 0 });
      await this.sendCoursePicker(chatId, undefined, 0, msgId, uid);
    } else if (data === 'random') {
      await this.sendRandomCourse(chatId, undefined, msgId, uid);
    } else if (data === 'letters') {
      await this.pushNav(uid, { key: 'letters' });
      await this.sendLetterIndex(chatId, undefined, msgId, uid);
    } else if (data.startsWith('letter:')) {
      const letter = data.slice(7);
      await this.pushNav(uid, { key: 'letter', arg: letter });
      await this.sendLetterList(chatId, letter, 0, undefined, msgId, uid);
    } else if (data.startsWith('lt:')) {
      const [, letter, rawPage] = data.split(':');
      const page = Number(rawPage);
      if (letter && !Number.isNaN(page)) {
        const state = await this.loadNav(uid);
        if (state && state.history.length) {
          const top = state.history[state.index];
          if (top && top.key === 'letter') top.page = page;
          await this.saveNav(uid, state);
        }
        await this.sendLetterList(chatId, letter, page, undefined, msgId, uid);
      }
    } else if (data === 'categories' || data === 'instructors') {
      const kind: FacetKind = data === 'categories' ? 'category' : 'instructor';
      await this.pushNav(uid, { key: 'facetIndex', arg: kind, page: 0 });
      await this.sendFacetIndex(chatId, kind, 0, undefined, msgId, uid);
    } else if (data.startsWith('fct:')) {
      const [, code, id] = data.split(':');
      const kind: FacetKind = code === 'c' ? 'category' : 'instructor';
      if (id) {
        await this.pushNav(uid, { key: 'facet', arg: `${kind}:${id}`, page: 0 });
        await this.sendFacetList(chatId, kind, id, 0, undefined, msgId, uid);
      }
    } else if (data.startsWith('fcp:')) {
      const [, code, raw] = data.split(':');
      const kind: FacetKind = code === 'c' ? 'category' : 'instructor';
      const page = Number(raw);
      if (!Number.isNaN(page)) {
        const state = await this.loadNav(uid);
        const top = state?.history[state.index];
        if (state && top && top.key === 'facetIndex') {
          top.page = page;
          await this.saveNav(uid, state);
        }
        await this.sendFacetIndex(chatId, kind, page, undefined, msgId, uid);
      }
    } else if (data.startsWith('fcl:')) {
      const [, code, id, raw] = data.split(':');
      const kind: FacetKind = code === 'c' ? 'category' : 'instructor';
      const page = Number(raw);
      if (id && !Number.isNaN(page)) {
        const state = await this.loadNav(uid);
        const top = state?.history[state.index];
        if (state && top && top.key === 'facet') {
          top.page = page;
          await this.saveNav(uid, state);
        }
        await this.sendFacetList(chatId, kind, id, page, undefined, msgId, uid);
      }
    } else if (data === 'search') {
      await this.pushNav(uid, { key: 'search' });
      await this.startSearchWizard(chatId, uid, undefined, msgId);
    } else if (data.startsWith('sq:')) {
      const category = await this.prisma.category
        .findUnique({ where: { slug: data.slice(3) }, select: { name: true } })
        .catch(() => null);
      if (category) {
        await this.clearWizard(uid);
        await this.pushNav(uid, { key: 'search', arg: category.name });
        await this.searchCourses(chatId, category.name, undefined, msgId, uid);
      }
    } else if (data.startsWith('srch:')) {
      const page = Number(data.slice(5));
      if (!Number.isNaN(page) && page >= 0) {
        const state = await this.loadNav(uid);
        const top = state?.history[state.index];
        if (state && top && top.key === 'search') {
          top.page = page;
          await this.saveNav(uid, state);
          await this.searchCourses(chatId, top.arg ?? '', undefined, msgId, uid, page);
        }
      }
    } else if (data === 'help') {
      await this.pushNav(uid, { key: 'help' });
      await this.sendHelp(chatId, undefined, false, msgId, uid);
    } else if (data === 'support') {
      if (cb.message?.chat.type !== 'private') {
        await this.sendRich(
          chatId,
          `${this.brandHeader('Support')}\n\n🔒 Support conversations are private. Open a direct chat with me: <a href="https://t.me/${BOT_USERNAME}">@${BOT_USERNAME}</a>.`,
        );
      } else {
        await this.pushNav(uid, { key: 'support' });
        await this.showSupport(chatId, undefined, msgId, uid);
      }
    } else if (data === 'support:new') {
      if (cb.message?.chat.type !== 'private') {
        await this.sendRich(
          chatId,
          `${this.brandHeader('Support')}\n\n🔒 Support conversations are private. Open a direct chat with me: <a href="https://t.me/${BOT_USERNAME}">@${BOT_USERNAME}</a>.`,
        );
      } else {
        await this.startSupportWizard(chatId, uid, undefined, msgId);
      }
    } else if (data === 'support:done') {
      await this.clearWizard(uid);
      await this.sendRich(
        chatId,
        `${this.brandHeader('Support')}\n\n✅ Conversation saved. We will reply here when there is an update.\n\nStart again any time with <code>/support</code>.`,
        undefined,
      );
    } else if (data === 'support:send') {
      const w = await this.loadWizard(uid);
      const draft = w?.kind === 'support' && w.step === 'confirm' ? w.data.supportDraft : undefined;
      if (!w || !draft) {
        await this.sendText(chatId, 'That message expired. Send /support to start again.');
      } else {
        w.step = 'message';
        w.data.supportDraft = undefined;
        w.messageId = messageId ?? undefined;
        w.expiresAt = Date.now() + 24 * 60 * 60 * 1000;
        await this.saveWizard(uid, w);
        await this.handleSupportText(chatId, uid, draft, undefined, w, cb.from.username);
      }
    } else if (data === 'support:cancel') {
      await this.clearWizard(uid);
      await this.sendRich(chatId, `${this.brandHeader('Support')}\n\nNo problem — nothing was sent.`, undefined);
    } else if (data === 'home' || data === 'start') {
      await this.pushNav(uid, { key: 'home' });
      await this.sendWelcome(chatId, undefined, msgId, uid);
    } else if (data === 'links') {
      await this.sendBotLinks(chatId, undefined, msgId, uid);
    } else if (data === 'stats') {
      await this.pushNav(uid, { key: 'stats' });
      await this.sendStats(chatId, undefined, msgId, uid);
    } else if (data === 'drafts') {
      if (await this.isAdmin(uid)) await this.sendDraftList(chatId, undefined, msgId);
      else await this.sendText(chatId, '⛔ This action is for admins only.');
    } else if (data.startsWith('dr:')) {
      // Draft review buttons carry the full draft id: `dr:ok:<id>`.
      const [, action, draftId] = data.split(':');
      if (!(await this.isAdmin(uid))) {
        await this.sendText(chatId, '⛔ Only admins can review drafts.');
      } else if (!draftId) {
        await this.sendText(chatId, '❌ That button is missing its draft id. Run /drafts.');
      } else if (action === 'ok') {
        await this.approveDraft(chatId, uid, draftId, undefined, msgId);
      } else if (action === 'no') {
        await this.discardDraft(chatId, draftId, undefined, msgId);
      }
    } else if (data.startsWith('drx:')) {
      const draftId = data.slice(4);
      await this.clearWizard(uid);
      const draft = await this.drafts.get(draftId);
      const payload = draft.payload as unknown as DraftPayload;
      await this.editRich(
        chatId,
        messageId ?? payload.cardMessageId ?? 0,
        this.draftCard(draftId, payload),
        this.draftKeyboard(draftId, draft.status),
      );
    } else if (data.startsWith('dre:')) {
      const draftId = data.slice(4);
      if (!(await this.isAdmin(uid))) await this.sendText(chatId, '⛔ Only admins can edit drafts.');
      else await this.sendDraftFieldPicker(chatId, draftId, undefined, msgId);
    } else if (data.startsWith('drf:')) {
      const [, draftId, field] = data.split(':');
      if (!(await this.isAdmin(uid))) await this.sendText(chatId, '⛔ Only admins can edit drafts.');
      else await this.startDraftFieldEdit(chatId, uid, draftId, field, undefined, msgId);
    } else if (data.startsWith('drb:')) {
      const draftId = data.slice(4);
      if (!(await this.isAdmin(uid))) await this.sendText(chatId, '⛔ Only admins can edit drafts.');
      else {
        const draft = await this.drafts.get(draftId);
        const payload = draft.payload as unknown as DraftPayload;
        await this.editRich(
          chatId,
          msgId ?? 0,
          this.draftCard(draftId, payload),
          this.draftKeyboard(draftId, draft.status),
        );
      }
    } else if (data.startsWith('wz:')) {
      await this.handleWizardCallback(chatId, cb.from.id, data, messageId);
    } else if (data.startsWith('link:')) {
      const slug = await this.slugFromPayload(data.slice(5));
      await this.sendRich(
        chatId,
        `${this.brandHeader('Link a File')}\n\n` +
          `📎 Now attach the file for <code>${esc(slug)}</code>:\n\n` +
          `1️⃣ In the group, <b>REPLY to the ZIP message</b> with <code>/link ${esc(slug)}</code>\n` +
          `2️⃣ Or <b>forward the ZIP</b> to this bot, then send <code>/link ${esc(slug)}</code>\n\n` +
          `I'll confirm the moment it's linked ✅`,
      );
    }
  }

  // ---------------------------------------------------------------
  // Premium message templates
  // ---------------------------------------------------------------

  /** Brand header used at the top of most messages. */
  private brandHeader(title: string): string {
    return botHeader(title);
  }

  private async sendWelcome(chatId: number, threadId?: number | null, editMessageId?: number, userId?: number) {
    const [courseCount, linkedCount] = await Promise.all([
      this.prisma.course.count({ where: { deletedAt: null } }),
      this.prisma.telegramCourseLink.count(),
    ]);
    const settings = await this.support.getSettings().catch(() => null);
    const html = welcomeHtml({
      courses: courseCount,
      files: linkedCount,
      channelUrl: settings?.telegram || CHANNEL_URL,
      groupUrl: settings?.groupUrl || GROUP_URL,
      appUrl: APP_URL,
    });
    if (editMessageId) {
      // Editing cannot attach a reply keyboard, but the one set by /start is
      // persistent. Keep a compact inline row for readers who dismissed it.
      const kb: KbButton[][] = [
        [
          { text: '📚 Browse', callback_data: 'courses', style: 'success' },
          { text: '🔍 Search', callback_data: 'search', style: 'primary' },
        ],
        [
          { text: '🗂 A–Z', callback_data: 'letters' },
          { text: '🎲 Surprise me', callback_data: 'random' },
        ],
        [
          { text: '🗂 Categories', callback_data: 'categories' },
          { text: '👨‍🏫 Instructors', callback_data: 'instructors' },
        ],
        [{ text: '🔗 Links', callback_data: 'links' }],
      ];
      if (userId) {
        const nav = await this.navRowFor(userId);
        if (nav.length) kb.push(nav);
      }
      await this.editRich(chatId, editMessageId, html, kb);
      return;
    }
    // A picture first: the same social preview the website uses. If Telegram
    // cannot fetch it, the text welcome still carries every link.
    const mid = await this.sendPhoto(chatId, `${APP_URL}/social-preview.png`, html, undefined, threadId, true);
    if (!mid) await this.sendRich(chatId, html, threadId, undefined, true);
  }

  /** The persistent reply-keyboard labels. Each one opens a full screen. */
  private async handleQuickAction(chatId: number, userId: number, label: string, threadId?: number | null) {
    switch (label) {
      case QUICK.browse:
        await this.pushNav(userId, { key: 'courses', page: 0 });
        await this.sendCourseList(chatId, threadId, 0, undefined, userId);
        break;
      case QUICK.search:
        await this.startSearchWizard(chatId, userId, threadId);
        break;
      case QUICK.index:
        await this.pushNav(userId, { key: 'letters' });
        await this.sendLetterIndex(chatId, threadId, undefined, userId);
        break;
      case QUICK.categories:
        await this.pushNav(userId, { key: 'facetIndex', arg: 'category', page: 0 });
        await this.sendFacetIndex(chatId, 'category', 0, threadId, undefined, userId);
        break;
      case QUICK.instructors:
        await this.pushNav(userId, { key: 'facetIndex', arg: 'instructor', page: 0 });
        await this.sendFacetIndex(chatId, 'instructor', 0, threadId, undefined, userId);
        break;
      case QUICK.random:
        await this.sendRandomCourse(chatId, threadId, undefined, userId);
        break;
      case QUICK.links:
        await this.sendBotLinks(chatId, threadId, undefined, userId);
        break;
      case QUICK.support:
        await this.pushNav(userId, { key: 'support' });
        await this.showSupport(chatId, threadId, undefined, userId);
        break;
      case QUICK.help:
        await this.pushNav(userId, { key: 'help' });
        await this.sendHelp(chatId, threadId, undefined, undefined, userId);
        break;
      case QUICK.home:
      default:
        await this.pushNav(userId, { key: 'home' });
        await this.sendWelcome(chatId, threadId, undefined, userId);
        break;
    }
  }

  private async sendHelp(chatId: number, threadId?: number | null, isAdmin = false, editMessageId?: number, userId?: number) {
    const html =
      `${this.brandHeader('Help Centre')}\n\n` +
      // Grouped by what someone is trying to do, not by command name: a reader
      // who wants a file should not have to know it is called /course-detail.
      `✦ <b>📚 Find something to learn</b>\n` +
      `${DIV}\n` +
      `<code>/courses</code> — browse everything, newest first\n` +
      `<code>/courselist</code> — the same catalog as tap-friendly cards\n` +
      `<code>/index</code> — A–Z index, letter by letter\n` +
      `<code>/categories</code> — browse by topic\n` +
      `<code>/instructors</code> — browse by teacher\n` +
      `<code>/search</code> — search by course name, topic, category or instructor\n` +
      `<code>/random</code> — open a random course\n` +
      `<code>/course-detail</code> — one course's rating, price and files\n` +
      `<code>/menu</code> — show the quick buttons again\n\n` +
      `✦ <b>⬇️ Get the files</b>\n` +
      `${DIV}\n` +
      `Tap <b>📥 Download</b> on any course card, or send <code>/download</code>.\n` +
      `Multi-part packs list each part; <b>Send everything</b> grabs the lot.\n` +
      `👑 Premium packs show a lock until your plan is active and Telegram is connected.\n\n` +
      `✦ <b>🆘 Get help</b>\n` +
      `${DIV}\n` +
      `<code>/support</code> — message the team; replies arrive in this chat\n` +
      `<code>/done</code> — close the current conversation when it is solved\n` +
      `<code>/links</code> — every channel, group and page in one place\n` +
      `In the group, reply to a bad message with <code>/report</code> to flag it.\n\n` +
      `✦ <b>⚙️ Your account</b>\n` +
      `${DIV}\n` +
      `<code>/start</code> — welcome screen and quick actions\n` +
      `Connect Telegram from <a href="${APP_URL}/account">your account page</a> to link Premium and downloads.\n\n` +
      `<i>💡 Commands work two ways: send them bare for a step-by-step walkthrough, or in one line:</i>\n` +
      `<code>/course-detail Complete Machine Learning</code>\n` +
      `<code>/search machine learning</code>\n` +
      `<code>/download Complete Machine Learning</code>\n\n` +
      (isAdmin
        ? `✦ <b>🛡️ Admin tools</b>\n${DIV}\n` +
          `<b>Interactive:</b> <code>/edit</code> → pick course → pick field → new value\n` +
          `<b>One line:</b> <code>/edit &lt;title&gt; &lt;field&gt; &lt;value&gt;</code> — fields: title | instructor | category | level | type | price | image\n` +
          `<code>/newcourse</code> — create a course (guided wizard, 7 steps)\n` +
          `<b>One line:</b> <code>/newcourse Title | Instructor | Category | type | price | image-url</code>\n` +
          `<b>No-typing ingestion:</b> post the course in the group, then its ZIPs. Photo captions work as roles — <code>cover</code>, <code>lecturer</code>, <code>org: Udemy</code> — and optional lines <code>category:</code>, <code>level:</code>, <code>price:</code>, <code>tags:</code> refine the draft. A complete post publishes itself; anything missing waits under <code>/drafts</code> with tap-to-fix fields.\n` +
          `<b>Resources:</b> post <code>resource: Title</code>, then the body and files. Approved from <code>/drafts</code> → published under Resources.\n` +
          `<b>Uploads:</b> one ZIP per course is best. Split packs (<code>.zip.001</code>, <code>.002</code>) are joined, cleaned and re-split automatically; RAR/7z are held for manual review.\n` +
          `<code>/link &lt;slug&gt;</code> — attach a file to a course (reply to the ZIP, or forward it first)\n` +
          `<code>/import &lt;channel&gt; &lt;from&gt;-&lt;to&gt; &lt;slug&gt;</code> — attach a whole course at once 📦\n` +
          `<i>e.g. <code>/import @machine_learning_courses 4-38 complete-machine-learning</code></i>\n` +
          `<code>/unlink &lt;slug&gt;</code> — detach the file\n` +
          `<code>/drafts</code> — review courses auto-drafted from the group 📥\n` +
          `<code>/approve &lt;id&gt;</code> / <code>/discard &lt;id&gt;</code> — publish or drop a draft\n` +
          `<code>/broadcast &lt;text&gt;</code> — message all linked users 📢\n` +
          `<code>/channelindex</code> — rebuild the A–Z letters and pinned index 🗂\n` +
          `<code>/channelpost &lt;slug&gt;</code> — publish or update one course post 📣\n` +
          `<code>/channelwelcome</code> — refresh the pinned channel guide 📌\n` +
          `<code>/channelsweep</code> — clear expired channel posts 🧹\n` +
          `<code>/channeldoctor</code> — check channel/group health, or <code>fix</code> 🩺\n` +
          `<code>/lockgroup</code> / <code>/unlockgroup</code> — stop or allow member files &amp; invite links in the group 🔒\n` +
          `<code>/tickets</code> — the support queue 🆘\n` +
          `<code>/reply &lt;id&gt; &lt;text&gt;</code> — answer a ticket\n` +
          `<code>/stats</code> — platform dashboard 📊\n\n`
        : '') +
      `💡 Tip: on any course, tap <b>📥 Download</b> under its listing.\n` +
      `🔗 <a href="${APP_URL}">Explore the full catalog on the web →</a>`;
    const kb: KbButton[][] = [
      [{ text: '📚 Browse courses', callback_data: 'courses', style: 'success' }],
      [
        { text: '🆘 Support', callback_data: 'support', style: 'primary' },
        { text: '📣 Channel', url: CHANNEL_URL },
      ],
      [
        { text: '💬 Community', url: GROUP_URL },
        { text: '🌐 Web app', url: APP_URL },
      ],
      [{ text: '🏠 Home', callback_data: 'home' }],
    ];
    if (userId) {
      const nav = await this.navRowFor(userId);
      if (nav.length) kb.push(nav);
    }
    if (editMessageId) await this.editRich(chatId, editMessageId, html, kb);
    else await this.sendRich(chatId, html, threadId, kb);
  }

  // ---------------------------------------------------------------
  // Support
  // ---------------------------------------------------------------

  /** The contact card plus a one-tap way to start a real conversation. */
  private async showSupport(
    chatId: number,
    threadId?: number | null,
    editMessageId?: number,
    userId?: number,
  ) {
    const s = await this.support.getSettings();
    const contact: string[] = [];
    if (s.email) contact.push(`📧 <b>Email</b> · <a href="mailto:${esc(s.email)}">${esc(s.email)}</a>`);
    if (s.telegram) contact.push(`📣 <b>Channel</b> · <a href="${esc(s.telegram)}">${esc(channelLabel(s.telegram))}</a>`);
    if (s.groupUrl) contact.push(`💬 <b>Community</b> · <a href="${esc(s.groupUrl)}">${esc(channelLabel(s.groupUrl))}</a>`);
    if (s.whatsapp) contact.push(`📱 <b>WhatsApp</b> · ${esc(s.whatsapp)}`);
    if (s.phone) contact.push(`☎️ <b>Phone</b> · ${esc(s.phone)}`);

    const html =
      `${this.brandHeader('Support')}\n\n` +
      `👋 <b>How can we help?</b>\n\n` +
      `Ask about a payment, Premium access, a broken download, or anything that looks wrong. ` +
      `A real person reads every message — and replies here in this chat.\n\n` +
      (contact.length ? `${DIV}\n${contact.join('\n')}\n${DIV}\n\n` : '') +
      (s.hours ? `⏱ ${esc(s.hours)}\n` : '') +
      (s.note ? `\n<i>${esc(s.note)}</i>\n` : '') +
      `\nTap <b>✉️ Send a message</b> to open a ticket.`;

    const kb: KbButton[][] = [
      [{ text: '✉️ Send a message', callback_data: 'support:new', style: 'primary' }],
      [{ text: '🌐 Support page', url: `${APP_URL}/support` }],
    ];
    if (userId) {
      const nav = await this.navRowFor(userId);
      if (nav.length) kb.push(nav);
    }
    if (editMessageId) await this.editRich(chatId, editMessageId, html, kb);
    else await this.sendRich(chatId, html, threadId, kb);
  }

  /** Enter conversation mode; follow-ups append to the same open ticket. */
  private async startSupportWizard(
    chatId: number,
    userId: number,
    threadId?: number | null,
    editMessageId?: number,
  ) {
    const existing = await this.support.openTicketForTelegram(userId).catch(() => null);
    const wizard: CourseWizard = {
      kind: 'support',
      step: 'message',
      data: existing ? { supportTicketId: existing.id } : {},
      messageId: editMessageId,
      // A support thread is not a 30-minute wizard: give the person a day to
      // come back to it before the bot stops listening.
      expiresAt: Date.now() + 24 * 60 * 60 * 1000,
    };
    await this.saveWizard(userId, wizard);
    const html = existing
      ? `${this.brandHeader('Support')}\n\n💬 <b>Conversation #${shortId(existing.id)}</b> is still open.\n\n` +
        `Write your follow-up below and I'll add it to the same thread.\n\n` +
        `<i>Send /done when you're finished.</i>`
      : `${this.brandHeader('Support')}\n\n✍️ <b>Tell us what you need help with.</b>\n\n` +
        `Include the course or resource name when you can — it helps us find it faster.\n\n` +
        `<i>Send /done when you're finished.</i>`;
    await this.sendWizardStep(
      chatId,
      userId,
      html,
      [[{ text: '✅ Done', callback_data: 'support:done', style: 'success' }]],
      threadId,
    );
  }

  /** A private, non-command message: continue support or offer to file it. */
  private async handleFreeText(
    chatId: number,
    userId: number,
    text: string,
    threadId: number | null | undefined,
    telegramUsername?: string,
  ) {
    const existing = await this.support.openTicketForTelegram(userId).catch(() => null);
    if (existing) {
      const wizard: CourseWizard = {
        kind: 'support',
        step: 'message',
        data: { supportTicketId: existing.id },
        expiresAt: Date.now() + 24 * 60 * 60 * 1000,
      };
      await this.handleSupportText(chatId, userId, text, threadId, wizard, telegramUsername);
      return;
    }

    if (text.length < 8) {
      await this.sendRich(
        chatId,
        `${this.brandHeader('Support')}\n\n` +
          `👋 I didn't catch a command.\n\n` +
          `Browse with <code>/courses</code>, search with <code>/search</code>, or ask the team a question with <code>/support</code>.`,
        threadId,
        [[{ text: '🆘 Support', callback_data: 'support' }]],
      );
      return;
    }

    const wizard: CourseWizard = {
      kind: 'support',
      step: 'confirm',
      data: { supportDraft: text.slice(0, 2000) },
      expiresAt: Date.now() + 10 * 60 * 1000,
    };
    await this.saveWizard(userId, wizard);
    await this.sendRich(
      chatId,
      `${this.brandHeader('Support')}\n\n` +
        `📨 <b>Send this to the team?</b>\n\n` +
        `<i>${esc(text.slice(0, 600))}</i>\n\n` +
        `A real person reads it and replies here.`,
      threadId,
      [
        [
          { text: '✅ Send to support', callback_data: 'support:send' },
          { text: 'Cancel', callback_data: 'support:cancel', style: 'danger' },
        ],
      ],
    );
  }

  /** A plain-text message while the support wizard is active. */
  private async handleSupportText(
    chatId: number,
    userId: number,
    text: string,
    threadId: number | null | undefined,
    wizard: CourseWizard,
    telegramUsername?: string,
  ) {
    const user = await this.prisma.user
      .findUnique({
        where: { telegramId: BigInt(userId) },
        select: { id: true, name: true, username: true, email: true },
      })
      .catch(() => null);
    const name = user?.name ?? user?.username ?? telegramUsername ?? `Telegram ${userId}`;

    let ticketId = wizard.data.supportTicketId;
    if (ticketId) {
      try {
        await this.support.addUserMessage(ticketId, text, name);
      } catch {
        // The thread was closed or removed; open a fresh one rather than
        // swallowing the person's message.
        ticketId = undefined;
      }
    }
    if (!ticketId) {
      const ticket = await this.support.createTicket({
        userId: user?.id ?? null,
        telegramId: userId,
        telegramUsername: telegramUsername ?? user?.username ?? null,
        name,
        contactEmail: user?.email ?? null,
        message: text,
      });
      ticketId = ticket.id;
    }

    wizard.data.supportTicketId = ticketId;
    wizard.expiresAt = Date.now() + 24 * 60 * 60 * 1000;
    await this.saveWizard(userId, wizard);
    await this.sendWizardStep(
      chatId,
      userId,
      `${this.brandHeader('Support')}\n\n` +
        `✅ Received — ticket <code>#${shortId(ticketId)}</code>.\n\n` +
        `The team will reply here. You can add more detail below, or send /done.`,
      [[{ text: '✅ Done', callback_data: 'support:done', style: 'success' }]],
      threadId,
    );
  }

  /** Staff-only: the live queue, with full ids so `/reply` can address one. */
  private async sendSupportTickets(chatId: number, threadId?: number | null) {
    const [open, answered] = await Promise.all([
      this.support.listTickets('open'),
      this.support.listTickets('answered'),
    ]);
    const rows = [...open, ...answered].slice(0, 10);
    if (!rows.length) {
      await this.sendRich(
        chatId,
        `${this.brandHeader('Support')}\n\n🎉 No open tickets. Everything is answered.`,
        threadId,
      );
      return;
    }
    const lines = rows.map((t) => {
      const from = t.name ?? t.telegramUsername ?? t.contactEmail ?? t.user?.email ?? 'unknown';
      const last = t.lastMessage?.body.replace(/\s+/g, ' ').slice(0, 90) ?? '';
      return (
        `#<code>${esc(t.id)}</code>\n` +
        `👤 ${esc(from)} · <b>${esc(t.status)}</b> · ${t.messageCount} msg\n` +
        `💬 ${esc(last)}`
      );
    });
    await this.sendRich(
      chatId,
      `${this.brandHeader('Support queue')}\n\n${lines.join('\n\n')}\n\n` +
        `${DIV}\nReply with <code>/reply &lt;id&gt; &lt;message&gt;</code>`,
      threadId,
    );
  }

  /** Staff-only: answer a ticket from Telegram and relay it to the person. */
  private async replyFromTelegram(
    chatId: number,
    adminFromId: number,
    ticketId: string,
    body: string,
    threadId?: number | null,
  ) {
    const ticket = await this.support.getTicket(ticketId).catch(() => null);
    if (!ticket) {
      await this.sendText(chatId, `❌ No ticket with id ${ticketId}. Run /tickets for the queue.`, threadId);
      return;
    }
    const staff = await this.prisma.user.findFirst({
      where: { telegramId: BigInt(adminFromId), isStaff: true },
      select: { id: true, name: true },
    });
    await this.support.addAdminReply(ticket.id, staff?.id ?? null, body, staff?.name ?? 'Syncourse team');
    const delivered = ticket.telegramId
      ? await this.sendSupportReply(Number(ticket.telegramId), ticket.id, body)
      : false;
    // A signed-in reader gets the answer in the bell too. The Telegram copy is
    // the fast path, but not every account links one, and a reply that only
    // exists in a chat the reader never opened is not an answer.
    if (ticket.userId) {
      await this.prisma.notification
        .create({
          data: {
            userId: ticket.userId,
            type: 'support_reply',
            title: 'Support replied',
            body: body.length > 240 ? `${body.slice(0, 237)}…` : body,
            deepLink: `/support?ticket=${ticket.id}`,
          },
        })
        .catch(() => undefined);
    }
    await this.sendRich(
      chatId,
      delivered
        ? `${this.brandHeader('Support')}\n\n✅ Reply delivered to the ticket holder.`
        : `${this.brandHeader('Support')}\n\n✅ Reply saved. This ticket has no Telegram recipient, so answer it from Admin → Support.`,
      threadId,
    );
  }

  /** Deliver an operator's answer into the ticket holder's chat. */
  async sendSupportReply(chatId: number, ticketId: string, body: string): Promise<boolean> {
    const mid = await this.sendRich(
      chatId,
      `${this.brandHeader('Support')}\n\n` +
        `💬 <b>Syncourse team</b> · ticket <code>#${shortId(ticketId)}</code>\n\n` +
        `${esc(body)}\n\n` +
        `<i>Reply below to continue this conversation.</i>`,
      undefined,
      [[{ text: '💬 Reply', callback_data: 'support:new' }]],
    );
    return mid !== null;
  }

  /** Page size for the /courses catalog. */
  private static readonly CATALOG_PAGE = 8;
  /** Telegram's hard limit on inline-button callback_data (Bot API). */
  private static readonly MAX_CALLBACK_BYTES = 64;

  /**
   * Paginated course buttons (8/page) for the /courselist picker. Each button
   * opens that course's details card.
   */
  private async pickerButtonsFor(page = 0): Promise<KbButton[][]> {
    const total = await this.prisma.course.count({ where: { deletedAt: null } });
    if (total === 0) return [];
    const pages = Math.ceil(total / TelegramService.CATALOG_PAGE);
    const safePage = Math.min(Math.max(page, 0), pages - 1);
    const courses = await this.prisma.course.findMany({
      where: { deletedAt: null },
      orderBy: [{ createdAt: 'desc' }, { title: 'asc' }],
      skip: safePage * TelegramService.CATALOG_PAGE,
      take: TelegramService.CATALOG_PAGE,
      select: { id: true, title: true, slug: true },
    });
    const kb: KbButton[][] = [];
    // Two columns, numbered like the reference index: easy to scan, and a long
    // title still gets a readable amount of room before the truncation.
    const keycaps = ['1️⃣', '2️⃣', '3️⃣', '4️⃣', '5️⃣', '6️⃣', '7️⃣', '8️⃣'];
    for (let i = 0; i < courses.length; i += 2) {
      kb.push(
        courses.slice(i, i + 2).map((c, j) => ({
          // id, not slug: a long slug would push callback_data past Telegram's
          // 64-byte cap and make it reject the whole message (buttons and all)
          text: `${keycaps[i + j] ?? '🎴'} ${c.title.slice(0, 26)}`,
          callback_data: `course:${c.id}`,
        })),
      );
    }
    const navRow: KbButton[] = [];
    if (safePage > 0) navRow.push({ text: '◀️ Prev', callback_data: `clp:${safePage - 1}` });
    navRow.push({ text: `📄 ${safePage + 1}/${pages}`, callback_data: 'noop' });
    if (safePage < pages - 1) navRow.push({ text: 'Next ▶️', callback_data: `clp:${safePage + 1}` });
    kb.push(navRow);
    return kb;
  }

  /**
   * /courselist — paginated PICKER of courses. Tap a button to see that
   * course's details card. 8 buttons per page with ◀️/▶️ navigation, edited in
   * place (Argo-style) so the chat never spams new messages.
   */
  private async sendCoursePicker(chatId: number, threadId?: number | null, page = 0, editMessageId?: number, userId?: number) {
    const total = await this.prisma.course.count({ where: { deletedAt: null } });
    if (total === 0) {
      return this.sendRich(
        chatId,
        `${this.brandHeader('Course Card')}\n\n` +
          `📭 <b>No courses yet.</b>\n\n` +
          `The catalog is filling up — check back soon.`,
        threadId,
        [[{ text: '🌐 Web app', url: APP_URL }]],
      );
    }
    const pages = Math.ceil(total / TelegramService.CATALOG_PAGE);
    const safePage = Math.min(Math.max(page, 0), pages - 1);
    const kb = await this.pickerButtonsFor(safePage);
    kb.push([
      { text: '📜 List view', callback_data: 'courses' },
      { text: '🗂 A–Z', callback_data: 'letters' },
    ]);
    kb.push([
      { text: '🗂 Categories', callback_data: 'categories' },
      { text: '👨‍🏫 Instructors', callback_data: 'instructors' },
    ]);
    kb.push([
      { text: '🔍 Search', callback_data: 'search' },
      { text: '🎲 Surprise me', callback_data: 'random', style: 'primary' },
      { text: '🏠 Home', callback_data: 'home' },
    ]);
    if (userId) {
      const nav = await this.navRowFor(userId);
      if (nav.length) kb.push(nav);
    }
    const html =
      `${this.brandHeader('Browse')}\n\n` +
      `🎴 <b>Pick a course</b>\n` +
      `Tap a card, or type a title.\n\n` +
      `<i>${total} courses · page ${safePage + 1}/${pages}</i>`;
    if (editMessageId) await this.editRich(chatId, editMessageId, html, kb);
    else await this.sendRich(chatId, html, threadId, kb);
  }

  /**
   * /random — one course, chosen at random. A learner who does not know what
   * to pick gets a complete card instead of a wall of options.
   */
  private async sendRandomCourse(chatId: number, threadId?: number | null, editMessageId?: number, userId?: number) {
    const base: Prisma.CourseWhereInput = { deletedAt: null, ...HAS_FILES_WHERE };
    // Surprise a reader with something they can actually open: free courses for
    // everyone, the whole library only when a plan is active. If nothing free is
    // linked yet, fall back to the full set rather than showing an empty screen.
    const premiumOk = await this.canDownloadPremium(chatId).catch(() => false);
    let where: Prisma.CourseWhereInput = base;
    let total = await this.prisma.course.count({ where });
    if (!premiumOk) {
      where = { ...base, isPremium: false };
      total = await this.prisma.course.count({ where });
      if (total === 0) {
        where = base;
        total = await this.prisma.course.count({ where });
      }
    }
    if (total === 0) {
      return this.sendRich(
        chatId,
        `${this.brandHeader('Surprise me')}\n\n` +
          `📭 <b>No course files yet.</b>\n\n` +
          `Browse the catalogue to see what is coming.`,
        threadId,
        [[{ text: '📚 Browse courses', callback_data: 'courses', style: 'primary' }]],
      );
    }
    const [course] = await this.prisma.course.findMany({
      where,
      orderBy: { id: 'asc' },
      skip: Math.floor(Math.random() * total),
      take: 1,
      select: { slug: true },
    });
    if (!course) return this.sendCoursePicker(chatId, threadId, 0, editMessageId, userId);
    if (userId) await this.pushNav(userId, { key: 'course', arg: course.slug });
    await this.sendCourseCard(chatId, course.slug, threadId, editMessageId, userId);
  }

  /**
   * /index — the A–Z map. One tap per letter, then one tap per course. This is
   * the screen for a reader who knows the name but not the category.
   */
  private async sendLetterIndex(chatId: number, threadId?: number | null, editMessageId?: number, userId?: number) {
    const total = await this.prisma.course.count({ where: { deletedAt: null } });
    const kb: KbButton[][] = [];
    let row: KbButton[] = [];
    for (const letter of LETTERS) {
      row.push({
        text: letterEmoji(letter),
        callback_data: `letter:${letter}`,
        style: letter === '0-9' ? 'primary' : undefined,
      });
      if (row.length === 5) {
        kb.push(row);
        row = [];
      }
    }
    if (row.length) kb.push(row);
    kb.push([
      { text: '🗂 Categories', callback_data: 'categories' },
      { text: '👨‍🏫 Instructors', callback_data: 'instructors' },
    ]);
    kb.push([
      { text: '📚 All courses', callback_data: 'courses', style: 'success' },
      { text: '🔍 Search', callback_data: 'search', style: 'primary' },
    ]);
    if (userId) {
      const nav = await this.navRowFor(userId);
      if (nav.length) kb.push(nav);
    }
    const html = letterIndexHtml({ courses: total, letters: LETTERS.length });
    if (editMessageId) await this.editRich(chatId, editMessageId, html, kb);
    else await this.sendRich(chatId, html, threadId, kb);
  }

  /** The where-clause for one A–Z bucket. `#` is everything not A–Z or 0–9. */
  private letterWhere(letter: string) {
    const mode = 'insensitive' as const;
    if (letter === '0-9') {
      return { OR: '0123456789'.split('').map((d) => ({ title: { startsWith: d, mode } })) };
    }
    if (letter === '#') {
      const known = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ', ...'0123456789'];
      return { NOT: { OR: known.map((ch) => ({ title: { startsWith: ch, mode } })) } };
    }
    return { title: { startsWith: letter, mode } };
  }

  /** One letter's course list, paginated. Titles deep-link to the course card. */
  private async sendLetterList(
    chatId: number,
    letter: string,
    page = 0,
    threadId?: number | null,
    editMessageId?: number,
    userId?: number,
  ) {
    const bucket = (LETTERS as readonly string[]).includes(letter) ? letter : 'A';
    const where = { deletedAt: null, ...this.letterWhere(bucket) };
    const total = await this.prisma.course.count({ where });
    if (total === 0) {
      const html =
        `${this.brandHeader(`Letter ${bucket === '0-9' ? '0–9' : bucket}`)}\n\n` +
        `📭 <b>No courses here yet.</b>\n\n` +
        `Try another letter, or browse the full catalogue.`;
      const kb: KbButton[][] = [
        [
          { text: '🔙 Letters', callback_data: 'letters' },
          { text: '📚 All courses', callback_data: 'courses', style: 'primary' },
        ],
      ];
      if (editMessageId) await this.editRich(chatId, editMessageId, html, kb);
      else await this.sendRich(chatId, html, threadId, kb);
      return;
    }
    const pages = Math.ceil(total / LETTERS_PER_PAGE);
    const safePage = Math.min(Math.max(page, 0), pages - 1);
    const courses = await this.prisma.course.findMany({
      where,
      orderBy: [{ title: 'asc' }],
      skip: safePage * LETTERS_PER_PAGE,
      take: LETTERS_PER_PAGE,
      select: {
        id: true,
        title: true,
        slug: true,
        ratingAvg: true,
        ratingCount: true,
        isPremium: true,
        contentType: true,
        level: { select: { name: true } },
        categories: { select: { category: { select: { name: true } } } },
        tags: { select: { tag: true } },
        ...LECTURER_SELECT,
      },
    });
    const rows = await this.rowsForCourses(courses, safePage * LETTERS_PER_PAGE);
    const kb: KbButton[][] = [];
    const navRow: KbButton[] = [];
    if (safePage > 0) navRow.push({ text: '◀️ Prev', callback_data: `lt:${bucket}:${safePage - 1}` });
    navRow.push({ text: `📄 ${safePage + 1}/${pages}`, callback_data: 'noop' });
    if (safePage < pages - 1) navRow.push({ text: 'Next ▶️', callback_data: `lt:${bucket}:${safePage + 1}` });
    kb.push(navRow);
    kb.push([
      { text: '🔙 Letters', callback_data: 'letters' },
      { text: '🔍 Search', callback_data: 'search', style: 'primary' },
      { text: '🏠 Home', callback_data: 'home' },
    ]);
    if (userId) {
      const nav = await this.navRowFor(userId);
      if (nav.length) kb.push(nav);
    }
    const html = letterListHtml({
      letter: bucket,
      total,
      page: safePage,
      pages,
      rows,
    });
    if (editMessageId) await this.editRich(chatId, editMessageId, html, kb);
    else await this.sendRich(chatId, html, threadId, kb);
  }

  /**
   * Rows shared by every catalogue-style screen (letter, category, instructor).
   * One renderer keeps the instructor line and deep-link shape identical
   * wherever a course is listed.
   */
  private async rowsForCourses(courses: BotRowCourse[], offset: number): Promise<string> {
    const linkByCourse = await this.fileSummaryByCourse(courses.map((c) => c.id));
    const deepLinkBase = `https://t.me/${BOT_USERNAME}?start=`;
    return courses
      .map((c, i) => {
        const l = linkByCourse.get(c.id);
        return catalogRowHtml(
          {
            title: c.title,
            slug: c.slug,
            // Open the card, not the raw file: the card shows the banner first.
            // Address by id — a long slug overflows Telegram's start payload.
            deepLink: `${deepLinkBase}view_${c.id}`,
            typeLabel: TYPE_LABELS[c.contentType] ?? '📘 Course',
            level: c.level?.name ?? null,
            ratingAvg: c.ratingAvg,
            ratingCount: c.ratingCount,
            isPremium: c.isPremium,
            lecturer: lecturerLine(c),
            categories: c.categories.map((cc) => cc.category.name),
            tags: c.tags.map((t) => t.tag),
            fileCount: l?.count ?? 0,
            sizeMb: l?.sizeMb ?? 0,
            firstName: l?.firstName ?? null,
          },
          offset + i + 1,
        );
      })
      .join('\n\n');
  }

  /** The categories or instructors that actually have a live course. */
  private async facetOptions(kind: FacetKind) {
    if (kind === 'category') {
      const rows = await this.prisma.category
        .findMany({
          where: { courses: { some: { course: { deletedAt: null } } } },
          select: { id: true, name: true, icon: true, _count: { select: { courses: true } } },
          orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
        })
        .catch(() => []);
      return rows.map((c) => ({ id: c.id, name: c.name, icon: c.icon || '📚', count: c._count.courses }));
    }
    const rows = await this.prisma.lecturer
      .findMany({
        where: { courseLinks: { some: { course: { deletedAt: null } } } },
        select: { id: true, name: true, _count: { select: { courseLinks: true } } },
        orderBy: { name: 'asc' },
      })
      .catch(() => []);
    return rows.map((l) => ({ id: l.id, name: l.name, icon: '👨‍🏫', count: l._count.courseLinks }));
  }

  private static readonly FACET_PAGE = 12;

  /**
   * /categories and /instructors — the same one-tap-per-facet idea as A–Z, for
   * readers who remember a topic or a teacher rather than a title.
   */
  private async sendFacetIndex(
    chatId: number,
    kind: FacetKind,
    page = 0,
    threadId?: number | null,
    editMessageId?: number,
    userId?: number,
  ) {
    const [options, courses] = await Promise.all([
      this.facetOptions(kind),
      this.prisma.course.count({ where: { deletedAt: null } }),
    ]);
    const code = kind === 'category' ? 'c' : 'l';
    const per = TelegramService.FACET_PAGE;
    const pages = Math.max(1, Math.ceil(options.length / per));
    const safePage = Math.min(Math.max(page, 0), pages - 1);
    const slice = options.slice(safePage * per, safePage * per + per);
    const kb: KbButton[][] = [];
    for (let i = 0; i < slice.length; i += 2) {
      kb.push(
        slice.slice(i, i + 2).map((o) => ({
          // The count rides in the button so a reader can see where the courses
          // are without opening every name.
          text: `${o.icon} ${o.name} · ${o.count}`.slice(0, 48),
          callback_data: `fct:${code}:${o.id}`,
        })),
      );
    }
    if (pages > 1) {
      const nav: KbButton[] = [];
      if (safePage > 0) nav.push({ text: '◀️ Prev', callback_data: `fcp:${code}:${safePage - 1}` });
      nav.push({ text: `📄 ${safePage + 1}/${pages}`, callback_data: 'noop' });
      if (safePage < pages - 1) nav.push({ text: 'Next ▶️', callback_data: `fcp:${code}:${safePage + 1}` });
      kb.push(nav);
    }
    kb.push([
      { text: '📚 All courses', callback_data: 'courses', style: 'success' },
      { text: '🔍 Search', callback_data: 'search', style: 'primary' },
    ]);
    kb.push([
      { text: '🗂 A–Z index', callback_data: 'letters' },
      kind === 'category'
        ? { text: '👨‍🏫 Instructors', callback_data: 'instructors' }
        : { text: '🗂 Categories', callback_data: 'categories' },
    ]);
    if (userId) {
      const nav = await this.navRowFor(userId);
      if (nav.length) kb.push(nav);
    }
    const html = facetIndexHtml({ kind, groups: options.length, courses });
    if (editMessageId) await this.editRich(chatId, editMessageId, html, kb);
    else await this.sendRich(chatId, html, threadId, kb);
  }

  /** One category's or instructor's courses, paginated like a letter list. */
  private async sendFacetList(
    chatId: number,
    kind: FacetKind,
    id: string,
    page = 0,
    threadId?: number | null,
    editMessageId?: number,
    userId?: number,
  ) {
    const code = kind === 'category' ? 'c' : 'l';
    const facet =
      kind === 'category'
        ? await this.prisma.category.findUnique({ where: { id }, select: { name: true } }).catch(() => null)
        : await this.prisma.lecturer.findUnique({ where: { id }, select: { name: true } }).catch(() => null);
    const name = facet?.name ?? null;
    if (!name) {
      const html =
        `${this.brandHeader('Not found')}\n\n` +
        `📭 <b>That ${kind} is no longer in the catalogue.</b>\n\n` +
        `Pick another one, or browse everything.`;
      const kb: KbButton[][] = [
        [
          { text: kind === 'category' ? '🔙 Categories' : '🔙 Instructors', callback_data: `fcp:${code}:0` },
          { text: '📚 All courses', callback_data: 'courses', style: 'primary' },
        ],
      ];
      if (editMessageId) await this.editRich(chatId, editMessageId, html, kb);
      else await this.sendRich(chatId, html, threadId, kb);
      return;
    }
    const where =
      kind === 'category'
        ? { deletedAt: null, categories: { some: { categoryId: id } } }
        : { deletedAt: null, lecturers: { some: { lecturerId: id } } };
    const total = await this.prisma.course.count({ where });
    const per = LETTERS_PER_PAGE;
    const pages = Math.max(1, Math.ceil(total / per));
    const safePage = Math.min(Math.max(page, 0), pages - 1);
    const backRow: KbButton[] = [
      { text: kind === 'category' ? '🔙 Categories' : '🔙 Instructors', callback_data: `fcp:${code}:0` },
      { text: '🔍 Search', callback_data: 'search', style: 'primary' },
      { text: '🏠 Home', callback_data: 'home' },
    ];
    if (total === 0) {
      const html = facetListHtml({
        kind,
        name,
        total,
        page: 0,
        pages: 1,
        rows: '📭 <i>No live courses here yet.</i>',
      });
      if (editMessageId) await this.editRich(chatId, editMessageId, html, [backRow]);
      else await this.sendRich(chatId, html, threadId, [backRow]);
      return;
    }
    const courses = await this.prisma.course.findMany({
      where,
      orderBy: [{ title: 'asc' }],
      skip: safePage * per,
      take: per,
      select: {
        id: true,
        title: true,
        slug: true,
        ratingAvg: true,
        ratingCount: true,
        isPremium: true,
        contentType: true,
        level: { select: { name: true } },
        categories: { select: { category: { select: { name: true } } } },
        tags: { select: { tag: true } },
        ...LECTURER_SELECT,
      },
    });
    const rows = await this.rowsForCourses(courses, safePage * per);
    const kb: KbButton[][] = [];
    if (pages > 1) {
      const nav: KbButton[] = [];
      if (safePage > 0) nav.push({ text: '◀️ Prev', callback_data: `fcl:${code}:${id}:${safePage - 1}` });
      nav.push({ text: `📄 ${safePage + 1}/${pages}`, callback_data: 'noop' });
      if (safePage < pages - 1) nav.push({ text: 'Next ▶️', callback_data: `fcl:${code}:${id}:${safePage + 1}` });
      kb.push(nav);
    }
    kb.push(backRow);
    if (userId) {
      const nav = await this.navRowFor(userId);
      if (nav.length) kb.push(nav);
    }
    const html = facetListHtml({ kind, name, total, page: safePage, pages, rows });
    if (editMessageId) await this.editRich(chatId, editMessageId, html, kb);
    else await this.sendRich(chatId, html, threadId, kb);
  }

  /**
   * /courses — paginated catalog of ALL courses. 8 per page with ◀️/▶️
   * navigation. Download buttons only appear for courses that have a linked
   * file; the rest show 📭 no file yet. When called from a button tap
   * (editMessageId set) it EDITs the tapped message in place — no message
   * spam, just like Argo Search's pagination.
   */
  private async sendCourseList(chatId: number, threadId?: number | null, page = 0, editMessageId?: number, userId?: number) {
    const total = await this.prisma.course.count({ where: { deletedAt: null } });
    if (total === 0) {
      return this.sendRich(
        chatId,
        `${this.brandHeader('Catalog')}\n\n` +
          `📭 <b>No courses yet.</b>\n\n` +
          `The catalog is filling up — check back soon, or browse the web app in the meantime.`,
        threadId,
        [[{ text: '🌐 Web app', url: APP_URL }]],
      );
    }
    const pages = Math.ceil(total / TelegramService.CATALOG_PAGE);
    const safePage = Math.min(Math.max(page, 0), pages - 1);
    const courses = await this.prisma.course.findMany({
      where: { deletedAt: null },
      orderBy: [{ createdAt: 'desc' }, { title: 'asc' }],
      skip: safePage * TelegramService.CATALOG_PAGE,
      take: TelegramService.CATALOG_PAGE,
      select: {
        id: true,
        title: true,
        slug: true,
        ratingAvg: true,
        ratingCount: true,
        isPremium: true,
        contentType: true,
        level: { select: { name: true } },
        categories: { select: { category: { select: { name: true } } } },
        tags: { select: { tag: true } },
        ...LECTURER_SELECT,
      },
    });
    const linkByCourse = await this.fileSummaryByCourse(courses.map((c) => c.id));
    const deepLinkBase = `https://t.me/${BOT_USERNAME}?start=dl_`;
    const startIdx = safePage * TelegramService.CATALOG_PAGE;
    const rows = courses
      .map((c, i) => {
        const l = linkByCourse.get(c.id);
        return catalogRowHtml(
          {
            title: c.title,
            slug: c.slug,
            // title itself is a t.me deep-link when the file is ready — tap it
            // anywhere to receive the file; no per-course buttons needed.
            // By id: a long slug overflows Telegram's 64-char start payload.
            deepLink: l ? `${deepLinkBase}${c.id}` : null,
            typeLabel: TYPE_LABELS[c.contentType] ?? '📘 Course',
            level: c.level?.name ?? null,
            ratingAvg: c.ratingAvg,
            ratingCount: c.ratingCount,
            isPremium: c.isPremium,
            lecturer: lecturerLine(c),
            categories: c.categories.map((cc) => cc.category.name),
            tags: c.tags.map((t) => t.tag),
            fileCount: l?.count ?? 0,
            sizeMb: l?.sizeMb ?? 0,
            firstName: l?.firstName ?? null,
          },
          startIdx + i + 1,
        );
      })
      .join('\n\n');

    const kb: KbButton[][] = [];
    // Pagination row: ◀️ Prev · Page X/Y · Next ▶️
    const navRow: KbButton[] = [];
    if (safePage > 0) navRow.push({ text: '◀️ Prev', callback_data: `pg:${safePage - 1}` });
    navRow.push({ text: `📄 ${safePage + 1}/${pages}`, callback_data: 'noop' });
    if (safePage < pages - 1) navRow.push({ text: 'Next ▶️', callback_data: `pg:${safePage + 1}` });
    kb.push(navRow);
    // Search and surprise sit on every list, so a reader never has to type /search.
    kb.push([
      { text: '🎲 Surprise me', callback_data: 'random', style: 'primary' },
      { text: '🗂 A–Z index', callback_data: 'letters' },
    ]);
    kb.push([
      { text: '🗂 Categories', callback_data: 'categories' },
      { text: '👨‍🏫 Instructors', callback_data: 'instructors' },
    ]);
    kb.push([
      { text: '🎴 Card view', callback_data: 'courselist' },
      { text: '🔍 Search', callback_data: 'search' },
      { text: '🏠 Home', callback_data: 'home' },
    ]);
    if (userId) {
      const nav = await this.navRowFor(userId);
      if (nav.length) kb.push(nav);
    }

    const html =
      `${this.brandHeader('Courses')}\n\n` +
      `<b>${total}</b> courses · page ${safePage + 1}/${pages}\n\n` +
      `${rows}\n\n${DIV}\n` +
      `<i>Tap a course title to download it.</i>`;
    if (editMessageId) {
      await this.editRich(chatId, editMessageId, html, kb);
    } else {
      await this.sendRich(chatId, html, threadId, kb);
    }
  }

  /** /course-detail <title-or-slug> — premium course details card with one-tap actions. */
  private async sendCourseCard(chatId: number, arg: string, threadId?: number | null, editMessageId?: number, userId?: number) {
    if (!arg) {
      return this.sendRich(
        chatId,
        `${this.brandHeader('Course Card')}\n\n` +
          `Usage: <code>/course-detail &lt;title or slug&gt;</code>\n\n` +
          `Example: <code>/course-detail Complete Machine Learning</code>\n` +
          `Or browse with <code>/courses</code>.`,
        threadId,
      );
    }
    const course = await this.resolveCourseByArg(arg);
    if (!course) {
      const suggestions = await this.titleSuggestions(arg);
      return this.sendRich(
        chatId,
          `${this.brandHeader('Course Card')}\n\n` +
          `❌ No course matches <code>${esc(arg)}</code>.\n\n` +
          (suggestions.length
            ? `Did you mean:\n${suggestions}\n\n`
            : '') +
          `Try <code>/search &lt;keyword&gt;</code> or <code>/courses</code>.`,
        threadId,
      );
    }
    const files = await this.prisma.telegramCourseLink.findMany({
      where: { courseId: course.id, ...HAS_BYTES_WHERE },
      orderBy: [{ moduleOrder: 'asc' }, { partIndex: 'asc' }],
    });
    const link = files[0] ?? null;
    const totalMb = files.reduce((n, f) => n + (f.fileSizeMb ?? 0), 0);
    const moduleCount = new Set(files.map((f) => f.moduleTitle).filter(Boolean)).size;
    /* The lock has to be readable before the button is tapped. A Premium reader
       with an active plan sees "unlocked"; everyone else sees the price and
       where to unlock it, so the download tap is never a surprise. */
    const premiumAccess = course.isPremium ? await this.canDownloadPremium(chatId) : true;
    const html = courseCardHtml({
      title: course.title,
      slug: course.slug,
      description: course.description,
      typeLabel: TYPE_LABELS[course.contentType] ?? '📘 Course',
      level: course.level?.name ?? null,
      lecturer: lecturerLine(course),
      categories: course.categories.map((cc) => cc.category.name),
      tags: course.tags.map((t) => t.tag),
      ratingAvg: course.ratingAvg,
      ratingCount: course.ratingCount,
      downloads: course.downloadCount,
      lessons: course._count.lessons,
      fileCount: files.length,
      moduleCount,
      totalMb,
      fileName: link?.fileName ?? null,
      fileSizeMb: link?.fileSizeMb ?? null,
      isPremium: course.isPremium,
      price: course.price,
      originalPrice: course.originalPrice,
      premiumActive: premiumAccess,
      appUrl: APP_URL,
      inside: this.manifestSummary(files) || null,
      isNew: isNewContent(course.publishedAt),
    });
    const shareUrl =
      `https://t.me/share/url?url=${encodeURIComponent(`${APP_URL}/courses/${course.slug}`)}` +
      `&text=${encodeURIComponent(course.title)}`;
    const kb: KbButton[][] = [];
    if (course.isPremium && !premiumAccess) {
      kb.push([{ text: '👑 Unlock Premium', url: `${APP_URL}/premium`, style: 'primary' }]);
    } else if (link) {
      kb.push([{ text: '📥 Get the files', callback_data: `dl:${course.id}`, style: 'success' }]);
    }
    kb.push([
      { text: '🔗 Share', url: shareUrl },
      { text: '📚 All courses', callback_data: 'courses', style: 'primary' },
    ]);
    if (userId) {
      const nav = await this.navRowFor(userId);
      if (nav.length) kb.push(nav);
    }
    const imageUrl = course.bannerUrl ?? course.thumbnailUrl;
    if (imageUrl) {
      // photo card — send as a NEW message (a photo can't be edited into a
      // text view). Its buttons are handled by handleCallback: the bubble is
      // deleted and the tapped view is sent fresh (Argo-style replace).
      const mid = await this.sendPhoto(chatId, imageUrl, html, kb, threadId);
      if (mid && userId) {
        const set = this.photoBubbles.get(userId) ?? new Set();
        set.add(mid);
        this.photoBubbles.set(userId, set);
      }
      if (mid) return;
      // photo failed (e.g. t.me link isn't a real image) — fall back to text
    }
    if (editMessageId) await this.editRich(chatId, editMessageId, html, kb);
    else await this.sendRich(chatId, html, threadId, kb);
  }

  /**
   * The pinned A–Z index as a t.me deep link, so a channel button can jump to
   * it without leaving the channel. Cached for five minutes: the message id
   * changes at most once per rebuild.
   */
  private async channelIndexUrl(): Promise<string | null> {
    const now = Date.now();
    if (this.indexUrlCache && now - this.indexUrlCache.at < 5 * 60 * 1000) {
      return this.indexUrlCache.url;
    }
    // Neon occasionally drops the first query of a request (cold pooler). Retry
    // instead of caching the failure: a null here silently builds a card
    // without the A–Z row, and its hash then matches the old one, so the post
    // is skipped.
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const row = await this.prisma.channelPost.findUnique({
          where: { key: 'index' },
          select: { messageId: true },
        });
        if (!row?.messageId) return null;
        const url = `https://t.me/${CHANNEL_HANDLE}/${row.messageId}`;
        this.indexUrlCache = { url, at: now };
        return url;
      } catch {
        if (attempt < 3) await this.sleep(1000 * (attempt + 1));
      }
    }
    return null;
  }

  /**
   * Post one course to the public channel in the house template.
   *
   * A channel post is a promise that the pack is ready: every linked file must
   * be settled first. `pending`, `flagged`, `failed`, `too-large` and
   * `unsupported` are refused here, so the channel never advertises a download
   * the bot will hold back.
   */
  async publishCourseToChannel(
    slug: string,
    opts: { refreshIndex?: boolean; force?: boolean } = {},
  ): Promise<{ posted: boolean; updated?: boolean; unchanged?: boolean; reason?: string; messageId?: number }> {
    const refreshIndex = opts.refreshIndex !== false;
    const course = await this.prisma.course.findUnique({
      where: { slug },
      include: {
        telegramFiles: { where: HAS_BYTES_WHERE },
        tags: true,
        categories: { include: { category: true } },
        level: true,
        lecturers: { include: { lecturer: true }, orderBy: { orderIndex: 'asc' } },
      },
    });
    if (!course || course.deletedAt) return { posted: false, reason: 'Course not found' };
    if (course.telegramFiles.length === 0) {
      return { posted: false, reason: 'No deliverable files are linked to this course yet' };
    }
    const settled = new Set(['clean', 'cleaned', 'media-only', 'kept']);
    // `kept` is an explicit operator decision to deliver the original after a
    // review; without it here, "Keep as-is" released the bot download but the
    // channel still refused the pack forever.
    const held = course.telegramFiles.filter((f) => !settled.has(f.scanStatus));
    if (held.length) {
      return {
        posted: false,
        reason: `${held.length} file(s) are not settled yet (${[...new Set(held.map((f) => f.scanStatus))].join(', ')})`,
      };
    }

    const totalMb = course.telegramFiles.reduce((n, f) => n + (f.fileSizeMb ?? 0), 0);
    const moduleCount = new Set(course.telegramFiles.map((f) => f.moduleTitle).filter(Boolean)).size;
    const caption = channelCaptionHtml({
      title: course.title,
      description: course.description ?? '',
      typeLabel: TYPE_LABELS[course.contentType] ?? '📘 Course',
      level: course.level?.name ?? null,
      lecturer: course.lecturers.map((l) => l.lecturer.name).join(', ') || null,
      categories: course.categories.map((cc) => cc.category.name),
      tags: course.tags.map((t) => t.tag),
      ratingAvg: course.ratingAvg,
      ratingCount: course.ratingCount,
      downloads: course.downloadCount,
      fileCount: course.telegramFiles.length,
      moduleCount,
      totalMb,
      isPremium: course.isPremium,
      price: course.price,
      originalPrice: course.originalPrice,
      appUrl: APP_URL,
    });

    const kb: KbButton[][] = [
      [{ text: '📥 Open in bot', url: botStartLink(`view_${course.id}`), style: 'primary' }],
      [
        { text: '⬇️ Download', url: botStartLink(`dl_${course.id}`), style: 'success' },
        { text: '🌐 Catalogue', url: `${APP_URL}/browse` },
      ],
    ];
    // The newest post is the one sitting just above the message box, so a
    // full-width A–Z row at the bottom of it is the closest a channel can get
    // to the bot's persistent keyboard (Telegram does not support reply
    // keyboards in channels).
    const azUrl = await this.channelIndexUrl();
    if (azUrl) kb.push([{ text: '🗂 A–Z index', url: azUrl }]);
    const chat = process.env.TELEGRAM_CHANNEL_ID || '@syncourse1';
    const image = course.bannerUrl ?? course.thumbnailUrl;
    const hash = this.channelHash(caption, kb, image);
    // A course announced once keeps `channelAnnouncedAt` forever. After its
    // channel copy expires, routine edits must not re-announce it and bump the
    // channel; only an explicit /channelpost (force) does that.
    const channelExpired = !!course.channelAnnouncedAt && !course.channelMessageId && !opts.force;
    let channel: Awaited<ReturnType<TelegramService['upsertChannelPost']>> | null = null;
    if (!channelExpired) {
      channel = await this.upsertChannelPost(
        chat,
        { messageId: course.channelMessageId, kind: course.channelPostKind, hash: course.channelPostHash },
        caption,
        kb,
        image,
        hash,
      );
      if (!channel.posted) return { posted: false, reason: channel.reason ?? 'Telegram rejected the post' };
      if (!channel.unchanged) {
        await this.prisma.course
          .update({
            where: { slug },
            data: {
              channelMessageId: BigInt(channel.messageId!),
              channelPostKind: channel.kind,
              channelPostHash: hash,
              // An edit keeps the original date, so refreshing metadata never
              // extends how long the announcement sits in the channel.
              ...(course.channelMessageId ? {} : { channelPostedAt: new Date() }),
              channelAnnouncedAt: course.channelAnnouncedAt ?? new Date(),
            },
          })
          .catch(() => undefined);
      }
    }
    // The channel and its discussion group are linked, so Telegram already
    // posts every live announcement to the group. Mirroring it again would
    // duplicate the card. The group's permanent archive copy is created by the
    // expiry worker just before the channel post is deleted; after that, an
    // edit here refreshes that archived copy in place.
    if (channelExpired) {
      const group =
        String(GROUP_CHAT_ID) === String(chat)
          ? null
          : await this.upsertChannelPost(
              GROUP_CHAT_ID,
              { messageId: course.groupMessageId, kind: course.groupPostKind, hash: course.groupPostHash },
              caption,
              kb,
              image,
              hash,
              true,
            ).catch(() => null);
      if (group?.posted && !group.unchanged && group.messageId) {
        await this.prisma.course
          .update({
            where: { slug },
            data: {
              groupMessageId: BigInt(group.messageId),
              groupPostKind: group.kind,
              groupPostHash: hash,
            },
          })
          .catch(() => undefined);
      }
    }
    // Keep the pinned index and letter lists in step with the catalogue.
    if (channel && !channel.unchanged && refreshIndex) {
      void this.publishChannelIndex().catch(() => undefined);
    }
    if (!channel) {
      return { posted: true, unchanged: true, reason: 'channel post expired; group copy kept' };
    }
    return {
      posted: true,
      updated: channel.updated,
      unchanged: channel.unchanged,
      messageId: channel.messageId,
    };
  }

  /**
   * Post a card to one chat, editing the stored message when there is one.
   *
   * The fingerprint makes the cron idempotent: an unchanged caption and
   * keyboard costs zero Telegram calls. If the old message was deleted by
   * hand, the edit fails and a fresh post is created.
   */
  private async upsertChannelPost(
    chat: string | number,
    existing: { messageId: bigint | null; kind: string | null; hash: string | null },
    caption: string,
    kb: KbButton[][],
    image: string | null,
    hash: string,
    silent = false,
  ): Promise<{
    posted: boolean;
    updated: boolean;
    unchanged: boolean;
    messageId?: number;
    kind: 'photo' | 'text';
    reason?: string;
  }> {
    const kind = existing.kind === 'photo' ? 'photo' : 'text';
    this.lastChannelError = null;
    if (existing.messageId && existing.hash === hash) {
      return { posted: true, updated: false, unchanged: true, messageId: Number(existing.messageId), kind };
    }
    if (existing.messageId) {
      const edited = await this.editChannelPost(chat, Number(existing.messageId), existing.kind, caption, kb, image);
      if (edited) {
        return {
          posted: true,
          updated: true,
          unchanged: false,
          messageId: Number(existing.messageId),
          kind,
        };
      }
    }
    let newKind: 'photo' | 'text' = 'text';
    let messageId: number | null = null;
    if (image) {
      messageId = await this.sendPhoto(chat, image, caption, kb, undefined, false, silent);
      if (messageId) newKind = 'photo';
      // A t.me or private URL may not be fetchable by Telegram; the text post
      // below is still a complete announcement.
    }
    if (!messageId) messageId = await this.sendChannelText(chat, caption, kb, silent);
    if (!messageId) {
      return {
        posted: false,
        updated: false,
        unchanged: false,
        kind: 'text',
        reason: this.lastChannelError
          ? `Telegram rejected the post (${this.lastChannelError})`
          : 'Telegram rejected the post',
      };
    }
    return { posted: true, updated: false, unchanged: false, messageId, kind: newKind };
  }

  /** Stable fingerprint of a channel post, so an unchanged course is not re-edited. */
  private channelHash(caption: string, keyboard: KbButton[][], image?: string | null): string {
    return createHash('sha256')
      .update(caption)
      .update(JSON.stringify(keyboard))
      .update(image ?? '')
      .digest('hex')
      .slice(0, 20);
  }

  /** Edit a channel post in place; returns false when Telegram no longer has it. */
  private async editChannelPost(
    chat: string | number,
    messageId: number,
    kind: string | null,
    caption: string,
    keyboard: KbButton[][],
    image?: string | null,
  ): Promise<boolean> {
    if (!this.enabled) return false;
    const safeKb = this.safeKeyboard(keyboard) ?? [];
    // A photo post needs `editMessageMedia` to replace the picture; editing
    // only the caption leaves the old cover (and any leak on it) in place.
    if (kind === 'photo' && image) {
      const body: Record<string, unknown> = {
        chat_id: chat,
        message_id: messageId,
        media: { type: 'photo', media: image, caption, parse_mode: 'HTML' },
        reply_markup: { inline_keyboard: safeKb },
      };
      try {
        const res = await this.api('editMessageMedia', body);
        const json = (await res.json()) as { ok: boolean; description?: string };
        if (json.ok || /not modified/i.test(json.description ?? '')) return true;
        this.logger.warn(`channel media edit rejected (${messageId}): ${json.description ?? 'unknown'}`);
        // Fall through: keeping the old photo is better than duplicating the post.
      } catch (err) {
        this.logger.warn(`channel media edit failed (${messageId}): ${(err as Error).message}`);
      }
    }
    const body: Record<string, unknown> = {
      chat_id: chat,
      message_id: messageId,
      parse_mode: 'HTML',
      reply_markup: { inline_keyboard: safeKb },
    };
    if (kind === 'photo') body.caption = caption;
    else {
      body.text = caption;
      body.disable_web_page_preview = true;
    }
    try {
      const res = await this.api(kind === 'photo' ? 'editMessageCaption' : 'editMessageText', body);
      const json = (await res.json()) as { ok: boolean; description?: string };
      if (json.ok) return true;
      if (/not modified/i.test(json.description ?? '')) return true;
      this.logger.warn(`channel edit rejected (${messageId}): ${json.description ?? 'unknown'}`);
      return false;
    } catch (err) {
      this.logger.warn(`channel edit failed (${messageId}): ${(err as Error).message}`);
      return false;
    }
  }

  /**
   * One channel message per A–Z bucket. These are the lists the pinned
   * alphabet jumps to; the master index stores their message ids as buttons.
   *
   * Idempotent: a letter whose content has not changed is left alone. A course
   * moving from B to C updates both posts on the next run because each letter
   * is rebuilt from the database.
   */
  async publishChannelLetterPosts(
    opts: { budget?: number } = {},
  ): Promise<{
    letters: Array<{ letter: string; messageId: number; total: number; created: boolean }>;
    failed: string[];
    pending: number;
  }> {
    const chat = process.env.TELEGRAM_CHANNEL_ID || '@syncourse1';
    const bot = `https://t.me/${BOT_USERNAME}`;
    // Telegram rate-limits a channel to roughly 20 messages a minute. A full
    // rebuild is 28 writes, so do a batch per run and let the next cron finish
    // the rest; the pinned index links to the bot until a letter exists.
    const WRITE_BUDGET = Math.min(Math.max(opts.budget ?? 9, 1), 20);
    const WRITE_GAP_MS = 3500;
    const indexRow = await this.prisma.channelPost.findUnique({ where: { key: 'index' } }).catch(() => null);
    const channelUrl = indexRow
      ? `https://t.me/${CHANNEL_HANDLE}/${indexRow.messageId}`
      : `https://t.me/${CHANNEL_HANDLE}`;
    // A Telegram text message is capped at 4096 characters. A letter that ever
    // grows past this still has its full list in the bot; the channel shows the
    // first page and a search hint instead of silently truncating.
    const MAX_ROWS = 60;
    // One catalogue read for all 28 letters beats 28 count+findMany pairs and
    // keeps the whole refresh inside a single serverless request.
    const all = await this.prisma.course.findMany({
      where: { deletedAt: null },
      orderBy: [{ title: 'asc' }],
      select: {
        id: true,
        title: true,
        slug: true,
        ratingAvg: true,
        ratingCount: true,
        isPremium: true,
        contentType: true,
        ...LECTURER_SELECT,
      },
    });
    const summary = await this.fileSummaryByCourse(all.map((c) => c.id));
    const buckets = new Map<string, typeof all>();
    for (const course of all) {
      const first = course.title.trim().charAt(0).toUpperCase();
      const bucket = /^[0-9]$/.test(first) ? '0-9' : /^[A-Z]$/.test(first) ? first : '#';
      const list = buckets.get(bucket) ?? [];
      list.push(course);
      buckets.set(bucket, list);
    }
    const letters: Array<{ letter: string; messageId: number; total: number; created: boolean }> = [];
    let writes = 0;
    const failed: string[] = [];
    for (const letter of LETTERS) {
      const bucketCourses = buckets.get(letter) ?? [];
      const total = bucketCourses.length;
      // Stop before Telegram's 4096-character ceiling, not at an arbitrary row
      // count: a long title costs more than a short one.
      const rowLines: string[] = [];
      let rowLength = 0;
      for (let i = 0; i < bucketCourses.length && rowLines.length < MAX_ROWS; i++) {
        const c = bucketCourses[i];
        const s = summary.get(c.id);
        const file = s?.count
          ? `📦 ${s.count > 1 ? `${s.count} files` : '1 file'} · ${fmtSize(s.sizeMb)}`
          : '📭 <i>no file yet</i>';
        const meta = [
          file,
          c.isPremium ? '👑 Premium' : null,
          c.ratingCount > 0 ? `⭐ ${c.ratingAvg.toFixed(1)}` : null,
        ]
          .filter(Boolean)
          .join(' · ');
        const line = channelLetterRowHtml(
          {
            title: c.title,
            // Open the card, not the raw file: the banner comes first.
            url: botStartLink(`view_${c.id}`),
            meta,
            by: lecturerLine(c),
          },
          i + 1,
        );
        if (rowLength + line.length > 3400) break;
        rowLines.push(line);
        rowLength += line.length + 2;
      }
      const rows = rowLines.join('\n\n');
      const extra = total - rowLines.length;
      const html =
        channelLetterHtml({
          letter,
          total,
          rows: rows || '<i>No courses in this letter yet.</i>',
          channelUrl,
        }) + (extra > 0 ? `\n<i>…and ${extra} more — search them in the bot.</i>` : '');
      const kb: KbButton[][] = [
        [
          { text: '🤖 Open the bot', url: bot, style: 'primary' },
          { text: '🔍 Search', url: `${bot}?start=search`, style: 'success' },
        ],
      ];
      // No extra button here: the body already ends with a "Back to the A–Z
      // index" link, and refreshing 28 letter keyboards competes with new
      // course posts for Telegram's channel write budget.
      const key = `letter:${letter}`;
      const hash = this.channelHash(html, kb);
      const existing = await this.prisma.channelPost.findUnique({ where: { key } }).catch(() => null);
      if (existing && existing.hash === hash) {
        letters.push({ letter, messageId: Number(existing.messageId), total, created: false });
        continue;
      }
      // An existing message is still a valid index target even when this run
      // cannot afford to edit it.
      if (existing && writes >= WRITE_BUDGET) {
        letters.push({ letter, messageId: Number(existing.messageId), total, created: false });
        continue;
      }
      if (existing) {
        const edited = await this.editChannelPost(chat, Number(existing.messageId), existing.kind, html, kb);
        writes++;
        if (edited) {
          await this.prisma.channelPost
            .update({ where: { key }, data: { hash } })
            .catch(() => undefined);
          letters.push({ letter, messageId: Number(existing.messageId), total, created: false });
          if (writes < WRITE_BUDGET) await this.sleep(WRITE_GAP_MS);
          continue;
        }
      }
      if (writes >= WRITE_BUDGET) continue;
      const messageId = await this.sendChannelText(chat, html, kb);
      writes++;
      if (!messageId) {
        failed.push(letter);
        // Flood control applies to the whole chat, not one letter. Stop and
        // let the next run continue instead of burning every remaining letter.
        if (/too many requests|retry after/i.test(this.lastChannelError ?? '')) break;
        continue;
      }
      await this.prisma.channelPost
        .upsert({
          where: { key },
          create: { key, messageId: BigInt(messageId), kind: 'text', hash },
          update: { messageId: BigInt(messageId), kind: 'text', hash },
        })
        .catch(() => undefined);
      letters.push({ letter, messageId, total, created: true });
      if (writes < WRITE_BUDGET) await this.sleep(WRITE_GAP_MS);
    }
    const ready = new Set(letters.map((l) => l.letter));
    return { letters, failed, pending: LETTERS.filter((l) => !ready.has(l)).length };
  }

  /**
   * Post or refresh the pinned A–Z index. Each letter button is a link to that
   * letter's own post in this channel, so one tap jumps straight to the list.
   */
  async publishChannelIndex(
    opts: { letterBudget?: number } = {},
  ): Promise<{
    posted: boolean;
    updated: boolean;
    messageId?: number;
    pending?: number;
    reason?: string;
  }> {
    const chat = process.env.TELEGRAM_CHANNEL_ID || '@syncourse1';
    const total = await this.prisma.course.count({ where: { deletedAt: null } });
    const bot = `https://t.me/${BOT_USERNAME}`;
    // The letter posts have to exist before the alphabet can point at them.
    const { letters, failed, pending } = await this.publishChannelLetterPosts({
      budget: opts.letterBudget,
    });
    const byLetter = new Map(letters.map((l) => [l.letter, l]));
    const kb: KbButton[][] = [];
    let row: KbButton[] = [];
    for (const letter of LETTERS) {
      const posted = byLetter.get(letter);
      row.push({
        text: letterEmoji(letter),
        // A letter that failed to post falls back to the bot so the button is
        // never dead.
        url: posted
          ? `https://t.me/${CHANNEL_HANDLE}/${posted.messageId}`
          : `${bot}?start=letter_${letter === '#' ? 'OTHER' : letter}`,
      });
      if (row.length === 5) {
        kb.push(row);
        row = [];
      }
    }
    if (row.length) kb.push(row);
    kb.push([
      { text: '📚 Browse all', url: `${bot}?start=browse`, style: 'success' },
      { text: '🔍 Search', url: `${bot}?start=search`, style: 'primary' },
    ]);
    kb.push([
      { text: '🗂 Categories', url: `${bot}?start=categories` },
      { text: '👨‍🏫 Instructors', url: `${bot}?start=instructors` },
    ]);
    const html = channelIndexHtml({ courses: total, letters: LETTERS.length, botUrl: bot });
    const hash = this.channelHash(html, kb);
    const existing = await this.prisma.channelPost.findUnique({ where: { key: 'index' } }).catch(() => null);
    if (existing && existing.hash === hash) {
      return { posted: true, updated: false, messageId: Number(existing.messageId), pending };
    }
    if (existing) {
      const edited = await this.editChannelPost(chat, Number(existing.messageId), existing.kind, html, kb);
      if (edited) {
        await this.prisma.channelPost
          .update({ where: { key: 'index' }, data: { hash } })
          .catch(() => undefined);
        return { posted: true, updated: true, messageId: Number(existing.messageId), pending };
      }
    }
    const messageId = await this.sendChannelText(chat, html, kb);
    if (!messageId) {
      const detail = this.lastChannelError ? ` — ${this.lastChannelError}` : '';
      const still =
        pending > 0
          ? ` (${pending} letters still pending${failed.length ? `; rejected this run: ${failed.join(', ')}` : ''})`
          : '';
      return {
        posted: false,
        updated: false,
        pending,
        reason: `Telegram rejected the index${still}${detail}`,
      };
    }
    await this.prisma.channelPost
      .upsert({
        where: { key: 'index' },
        create: { key: 'index', messageId: BigInt(messageId), kind: 'text', hash },
        update: { messageId: BigInt(messageId), kind: 'text', hash },
      })
      .catch(() => undefined);
    try {
      await this.api('pinChatMessage', { chat_id: chat, message_id: messageId, disable_notification: true });
    } catch {
      // Pinning is a convenience; the post is still live.
    }
    return { posted: true, updated: false, messageId, pending };
  }

  /**
   * Post (and pin) the channel's "How this channel works" explainer.
   *
   * The avatar and cover are uploaded once from Telegram's own UI; the Bot API
   * has no URL-based photo setter. This post is the part a bot can automate.
   */
  async publishChannelWelcome(): Promise<{ posted: boolean; pinned: boolean; updated?: boolean; reason?: string }> {
    const chat = process.env.TELEGRAM_CHANNEL_ID || '@syncourse1';
    const html =
      `${DIV}\n` +
      `🎓 <b>How this channel works</b>\n` +
      `${DIV}\n\n` +
      `Every post is one course or resource. Tap <b>Open in bot</b> to see its modules, rating and price, then download the files in a direct chat.\n\n` +
      `• The pinned <b>A–Z index</b> jumps to each letter's full list.\n` +
      `• New courses stay here for a few days, then the channel is cleared.\n` +
      `• The <a href="${GROUP_URL}">community group</a> keeps every post as the archive.\n` +
      `• Files are delivered by the bot, never posted here.\n` +
      `• Premium packs are marked 👑 and need a pass.\n` +
      `• Ask for anything with /search in the bot.\n` +
      `• Leaked packs are removed; please report them.\n\n` +
      `${DIV}\n` +
      `📣 Channel · @syncourse1\n` +
      `💬 Community · @syncourse_chat`;
    const azUrl = await this.channelIndexUrl();
    const kb: KbButton[][] = [
      [
        { text: '📥 Open the bot', url: `https://t.me/${BOT_USERNAME}`, style: 'primary' },
        { text: '🗂 A–Z index', url: azUrl ?? `https://t.me/${BOT_USERNAME}?start=index` },
      ],
      [{ text: '🌐 Browse on the web', url: `${APP_URL}/browse` }],
    ];
    const existing = await this.prisma.channelPost.findUnique({ where: { key: 'welcome' } }).catch(() => null);
    if (existing) {
      const edited = await this.editChannelPost(chat, Number(existing.messageId), existing.kind, html, kb);
      if (edited) return { posted: true, pinned: true, updated: true };
    }
    const messageId = await this.sendChannelText(chat, html, kb);
    if (!messageId) {
      return {
        posted: false,
        pinned: false,
        reason: this.lastChannelError
          ? `Telegram rejected the post (${this.lastChannelError})`
          : 'Telegram rejected the post',
      };
    }
    await this.prisma.channelPost
      .upsert({
        where: { key: 'welcome' },
        create: { key: 'welcome', messageId: BigInt(messageId), kind: 'text' },
        update: { messageId: BigInt(messageId), kind: 'text' },
      })
      .catch(() => undefined);
    try {
      const res = await this.api('pinChatMessage', {
        chat_id: chat,
        message_id: messageId,
        disable_notification: true,
      });
      const json = (await res.json()) as { ok: boolean; description?: string };
      return { posted: true, pinned: json.ok, reason: json.ok ? undefined : json.description };
    } catch (err) {
      return { posted: true, pinned: false, reason: (err as Error).message };
    }
  }

  /**
   * A soft-deleted course must disappear from the channel. The group post is
   * the archive and is intentionally left alone.
   */
  async removeDeletedCoursePosts(limit = 20): Promise<{ checked: number; removed: number; kept: number }> {
    const chat = process.env.TELEGRAM_CHANNEL_ID || '@syncourse1';
    const courses = await this.prisma.course
      .findMany({
        where: { deletedAt: { not: null }, channelMessageId: { not: null } },
        select: { id: true, channelMessageId: true },
        take: Math.min(Math.max(limit, 1), 50),
      })
      .catch(() => []);
    let removed = 0;
    let kept = 0;
    for (const course of courses) {
      const ok = await this.deleteChannelMessage(chat, Number(course.channelMessageId));
      if (!ok) {
        kept++;
        continue;
      }
      await this.prisma.course
        .update({
          where: { id: course.id },
          data: {
            channelMessageId: null,
            channelPostKind: null,
            channelPostHash: null,
            channelPostedAt: null,
          },
        })
        .catch(() => undefined);
      removed++;
    }
    return { checked: courses.length, removed, kept };
  }

  /** Best-effort delete; false means Telegram refused or the bot lost access. */
  private async deleteChannelMessage(chat: string | number, messageId: number): Promise<boolean> {
    if (!this.enabled) return false;
    try {
      const res = await this.api('deleteMessage', { chat_id: chat, message_id: messageId });
      const json = (await res.json()) as { ok: boolean; description?: string };
      if (json.ok) return true;
      this.logger.warn(`channel delete refused (${messageId}): ${json.description ?? 'unknown'}`);
      return false;
    } catch (err) {
      this.logger.warn(`channel delete failed (${messageId}): ${(err as Error).message}`);
      return false;
    }
  }

  /**
   * A read-only health check for the channel automation. It answers the two
   * questions an operator actually has: can the bot post, and is anything out
   * of sync? `/channeldoctor fix` runs the repair pass when both roles are OK.
   */
  async channelDoctor(fix = false): Promise<{
    channel: string;
    group: string;
    botId: number | null;
    total: number;
    announced: number;
    live: number;
    neverAnnounced: number;
    missingGroupCopy: number;
    fixed?: { posted: number; updated: number; deleted: number };
  }> {
    const channel = process.env.TELEGRAM_CHANNEL_ID || '@syncourse1';
    const group = GROUP_CHAT_ID;
    let botId: number | null = null;
    try {
      const me = (await (await this.api('getMe')).json()) as { ok: boolean; result?: { id?: number } };
      botId = me.result?.id ?? null;
    } catch {
      botId = null;
    }
    const role = async (chat: string | number): Promise<string> => {
      if (!botId) return 'bot disabled';
      try {
        const res = await this.api('getChatMember', { chat_id: chat, user_id: botId });
        const json = (await res.json()) as {
          ok: boolean;
          result?: { status?: string };
          description?: string;
        };
        if (!json.ok) return `not a member (${json.description ?? 'no access'})`;
        return json.result?.status ?? 'unknown';
      } catch (err) {
        return `check failed (${(err as Error).message})`;
      }
    };
    const [channelRole, groupRole] = await Promise.all([role(channel), role(group)]);
    const settled = ['clean', 'cleaned', 'media-only', 'kept'];
    const settledWhere: Prisma.CourseWhereInput = {
      deletedAt: null,
      telegramFiles: {
        some: HAS_BYTES_WHERE,
        none: { AND: [HAS_BYTES_WHERE, { scanStatus: { notIn: settled } }] },
      },
    };
    const [total, announced, live, neverAnnounced, missingGroupCopy] = await Promise.all([
      this.prisma.course.count({ where: { deletedAt: null } }),
      this.prisma.course.count({ where: { deletedAt: null, channelAnnouncedAt: { not: null } } }),
      this.prisma.course.count({ where: { deletedAt: null, channelMessageId: { not: null } } }),
      this.prisma.course.count({ where: { ...settledWhere, channelAnnouncedAt: null } }),
      this.prisma.course.count({
        // A live post already appears in the linked discussion group. Only an
        // expired announcement needs a bot-made archive copy.
        where: {
          ...settledWhere,
          channelMessageId: null,
          groupMessageId: null,
          channelAnnouncedAt: { not: null },
        },
      }),
    ]);
    let fixed: { posted: number; updated: number; deleted: number } | undefined;
    const canFix =
      /administrator|creator/.test(channelRole) && /administrator|creator|member/.test(groupRole);
    if (fix && canFix) {
      const run = await this.publishPendingChannelPosts(20);
      fixed = {
        posted: run.posted,
        updated: run.updated,
        deleted: run.deleted.removed,
      };
    }
    return {
      channel: channelRole,
      group: groupRole,
      botId,
      total,
      announced,
      live,
      neverAnnounced,
      missingGroupCopy,
      fixed,
    };
  }

  /**
   * Scheduler entry point: publish or refresh the newest settled packs.
   *
   * `publishCourseToChannel` is idempotent (same caption + keyboard = no edit),
   * so this can run on a timer without spamming the channel.
   */
  async publishPendingChannelPosts(limit = 10): Promise<{
    checked: number;
    posted: number;
    updated: number;
    skipped: number;
    failed: number;
    errors: Array<{ slug: string; reason: string }>;
    expired: { checked: number; removed: number; kept: number };
    deleted: { checked: number; removed: number; kept: number };
    index: { posted: boolean; updated?: boolean; reason?: string };
  }> {
    const settled = ['clean', 'cleaned', 'media-only', 'kept'];
    const settledWhere: Prisma.CourseWhereInput = {
      deletedAt: null,
      telegramFiles: {
        some: HAS_BYTES_WHERE,
        none: { AND: [HAS_BYTES_WHERE, { scanStatus: { notIn: settled } }] },
      },
    };
    // First fill the channel with courses that were never posted; only then
    // spend the remaining budget refreshing posts that may have changed. A
    // newest-first-only query would starve older courses forever.
    const unposted = await this.prisma.course
      .findMany({
        where: { ...settledWhere, channelAnnouncedAt: null },
        select: { slug: true },
        orderBy: { createdAt: 'asc' },
        take: Math.min(Math.max(limit, 1), 30),
      })
      .catch(() => []);
    const remaining = Math.max(0, Math.min(Math.max(limit, 1), 30) - unposted.length);
    const changed =
      remaining > 0
        ? await this.prisma.course
            .findMany({
              where: { ...settledWhere, channelMessageId: { not: null } },
              select: { slug: true },
              orderBy: { updatedAt: 'desc' },
              take: remaining,
            })
            .catch(() => [])
        : [];
    // Courses announced before the group mirror existed still need their
    // permanent archive copy. They are filled in with whatever budget is left,
    // oldest first, so nothing is starved.
    const mirrorBudget = Math.max(0, remaining - changed.length);
    const alreadyQueued = [...unposted, ...changed].map((c) => c.slug);
    const unmirrored =
      mirrorBudget > 0
        ? await this.prisma.course
            .findMany({
              where: {
                ...settledWhere,
                groupMessageId: null,
                channelAnnouncedAt: { not: null },
                // Live posts are already in the linked group. Backfill only
                // announcements whose channel copy has expired.
                channelMessageId: null,
                slug: { notIn: alreadyQueued },
              },
              select: { slug: true },
              orderBy: { channelPostedAt: 'asc' },
              take: mirrorBudget,
            })
            .catch(() => [])
        : [];
    const courses = [...unposted, ...changed, ...unmirrored];
    // Channel announcements are permanent now: only posts for soft-deleted
    // courses leave. Everything else is edited in place, never aged out.
    const deleted = await this.removeDeletedCoursePosts(limit).catch(() => ({ checked: 0, removed: 0, kept: 0 }));
    const expired = { checked: 0, removed: 0, kept: 0 };
    let posted = 0;
    let updated = 0;
    let skipped = 0;
    let failed = 0;
    let writes = 0;
    const errors: Array<{ slug: string; reason: string }> = [];
    for (const [i, course] of courses.entries()) {
      try {
        const r = await this.publishCourseToChannel(course.slug, { refreshIndex: false });
        if (!r.posted) {
          failed++;
          errors.push({ slug: course.slug, reason: r.reason ?? 'unknown' });
        } else if (r.unchanged) skipped++;
        else if (r.updated) {
          updated++;
          writes++;
        } else {
          posted++;
          writes++;
        }
      } catch (err) {
        failed++;
        errors.push({ slug: course.slug, reason: (err as Error).message });
      }
      // Spread the writes: the channel accepts roughly 20 a minute, and the
      // A–Z refresh below needs some of that budget too.
      if (i < courses.length - 1) await this.sleep(2000);
    }
    // Course posts and letter posts share one rate limit. Leave room for the
    // index itself so a full run never trips flood control.
    const letterBudget = Math.max(2, Math.min(9, 16 - writes));
    const index = await this.publishChannelIndex({ letterBudget }).catch((err: Error) => ({
      posted: false,
      reason: err.message,
    }));
    return { checked: courses.length, posted, updated, skipped, failed, errors, expired, deleted, index };
  }

  /** Channel posts have no thread and no per-user navigation row. */
  private async sendChannelText(
    chat: string | number,
    html: string,
    keyboard: KbButton[][],
    silent = false,
  ): Promise<number | null> {
    if (!this.enabled) return null;
    try {
      const body: Record<string, unknown> = {
        chat_id: chat,
        text: html,
        parse_mode: 'HTML',
        disable_web_page_preview: true,
        ...(silent ? { disable_notification: true } : {}),
      };
      const safeKb = this.safeKeyboard(keyboard);
      if (safeKb) body.reply_markup = { inline_keyboard: safeKb };
      const res = await this.api('sendMessage', body);
      const json = (await res.json()) as { ok: boolean; description?: string; result?: { message_id?: number } };
      if (!json.ok) {
        this.lastChannelError = json.description ?? 'unknown error';
        this.logger.warn(`Channel post rejected (${chat}): ${json.description ?? 'unknown'}`);
        return null;
      }
      return json.result?.message_id ?? null;
    } catch (err) {
      this.lastChannelError = (err as Error).message;
      this.logger.error(`Channel post failed: ${(err as Error).message}`);
      return null;
    }
  }

  /** Route wizard button presses (category / level / type / confirm / cancel). */
  private async handleWizardCallback(
    chatId: number,
    userId: number,
    data: string,
    messageId?: number,
  ) {
    const wizard = await this.loadWizard(userId);
    if (!wizard) {
      await this.sendText(chatId, 'No wizard in progress — send /newcourse to start one.');
      return;
    }
    if (Date.now() > wizard.expiresAt) {
      await this.clearWizard(userId);
      await this.sendText(chatId, '⏳ The wizard expired (30 min). Send /newcourse to start over.');
      return;
    }
    // the tapped message IS the wizard bubble — remember it for in-place edits
    if (messageId) wizard.messageId = messageId;
    await this.saveWizard(userId, wizard);
    if (data.startsWith('wz:cat:')) {
      wizard.data.categoryId = data.slice(7);
      wizard.step = 'level';
      await this.askWizardLevel(chatId, userId);
    } else if (data.startsWith('wz:lvl:')) {
      wizard.data.levelName = data.slice(7);
      wizard.step = 'type';
      await this.askWizardType(chatId, userId);
    } else if (data.startsWith('wz:type:')) {
      wizard.data.contentType = data.slice(8);
      wizard.step = 'price';
      await this.sendWizardStep(
        chatId,
        userId,
        `${this.brandHeader('New Course Wizard')}\n\n` +
          `<b>Step 6/7 · Price</b>\n\n` +
          `💵 What's the <b>price in USD</b>?\n` +
          `Type a number like <code>49.99</code>, or <code>free</code>.`,
      );
    } else if (data.startsWith('wz:ef:')) {
      const field = data.slice(6) as CourseWizard['data']['editField'];
      await this.askEditValue(chatId, userId, field);
    } else if (data.startsWith('wz:ev:cat:')) {
      wizard.data.editField = 'category';
      await this.saveWizard(userId, wizard);
      await this.applyEditChoice(chatId, userId, undefined, data.slice(10));
    } else if (data.startsWith('wz:ev:lvl:')) {
      wizard.data.editField = 'level';
      await this.saveWizard(userId, wizard);
      await this.applyEditChoice(chatId, userId, undefined, data.slice(10));
    } else if (data.startsWith('wz:ev:type:')) {
      wizard.data.editField = 'type';
      await this.saveWizard(userId, wizard);
      await this.applyEditChoice(chatId, userId, undefined, data.slice(11));
    } else if (data === 'wz:create') {
      await this.createCourseFromWizard(chatId, userId);
    } else if (data === 'wz:cancel') {
      await this.clearWizard(userId);
      await this.sendRich(
        chatId,
        `${this.brandHeader('Cancelled')}\n\n` +
          `❌ Course creation cancelled. No changes were made.`,
      );
    }
  }

  // ---------------------------------------------------------------
  // Admin commands
  // ---------------------------------------------------------------

  // ---------------------------------------------------------------
  // Bot links + join gate
  // ---------------------------------------------------------------

  /**
   * Can the dashboard trust a membership check for this chat? The bot has to be
   * an administrator in a channel (and, in practice, in a supergroup) before
   * getChatMember answers about someone else. Used by the admin health row so a
   * gate that can never pass is visible instead of silently failing open.
   */
  async canVerifyMembership(chatRef: string): Promise<{ ok: boolean; detail?: string }> {
    if (!this.enabled) return { ok: false, detail: 'The bot token is not configured.' };
    const ref = (chatRef ?? '').trim();
    if (!ref) return { ok: false, detail: 'No public @username is saved for this link.' };
    const id = await this.botId();
    if (!id) return { ok: false, detail: 'The bot could not identify itself to Telegram.' };
    try {
      const json = (await (await this.api('getChatMember', { chat_id: ref, user_id: id })).json()) as {
        ok: boolean;
        result?: { status?: string };
        description?: string;
      };
      if (!json.ok) {
        return { ok: false, detail: json.description ?? 'Telegram refused the check.' };
      }
      const status = json.result?.status ?? 'unknown';
      return {
        ok: status === 'administrator' || status === 'creator',
        detail:
          status === 'administrator' || status === 'creator'
            ? 'The bot is an administrator here.'
            : `The bot is “${status}” — promote it to administrator so it can see who joined.`,
      };
    } catch (err) {
      return { ok: false, detail: (err as Error).message };
    }
  }

  /**
   * Membership of one reader in one chat.
   *
   * true/false is Telegram's answer; null means "could not ask" (the bot lost
   * admin rights, the chat was deleted, the network failed). The caller treats
   * null as "let them through after they tap the button" — a permissions
   * mistake must never lock every reader out of the service.
   */
  private async membership(chatRef: string, userId: number): Promise<boolean | null> {
    const key = `${userId}:${chatRef}`;
    const hit = this.membershipCache.get(key);
    // A member who leaves is stopped at the next /start or download, which
    // force a fresh check; five minutes otherwise keeps scrolling free of
    // Telegram round trips.
    if (hit && Date.now() - hit.at < (hit.joined ? 5 * 60_000 : 20_000)) return hit.joined;
    try {
      const json = (await (
        await this.api('getChatMember', { chat_id: chatRef, user_id: userId })
      ).json()) as {
        ok: boolean;
        result?: { status?: string; is_member?: boolean };
        description?: string;
      };
      if (!json.ok) {
        const description = json.description ?? '';
        // A user who never joined is reported as "user not found" /
        // USER_NOT_PARTICIPANT; that is a definitive no. A missing chat or
        // missing rights is not.
        if (/user not found|participant not found|USER_NOT_PARTICIPANT/i.test(description)) {
          this.membershipCache.set(key, { joined: false, at: Date.now() });
          return false;
        }
        this.logger.warn(`getChatMember(${chatRef}, ${userId}) failed: ${description}`);
        return null;
      }
      const status = json.result?.status;
      const joined =
        status === 'creator' ||
        status === 'administrator' ||
        status === 'member' ||
        (status === 'restricted' && json.result?.is_member === true);
      this.membershipCache.set(key, { joined, at: Date.now() });
      return joined;
    } catch (err) {
      this.logger.warn(`getChatMember(${chatRef}, ${userId}) error: ${(err as Error).message}`);
      return null;
    }
  }

  /** Enabled links, cached for a minute; empty (never fatal) if the table is absent. */
  private async enabledBotLinks(): Promise<BotLinkRow[]> {
    if (this.botLinksCache && Date.now() - this.botLinksCache.at < 60_000) {
      return this.botLinksCache.links;
    }
    try {
      const links = (await this.prisma.botLink.findMany({
        where: { enabled: true },
        orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
      })) as BotLinkRow[];
      this.botLinksCache = { links, at: Date.now() };
      return links;
    } catch (err) {
      // The table may not exist yet on an older database. A missing gate is
      // better than a bot that cannot start for anyone.
      this.logger.warn(`bot links unavailable: ${(err as Error).message}`);
      return this.botLinksCache?.links ?? [];
    }
  }

  /** Called by the admin API after any write, so a new link is live at once. */
  invalidateBotLinksCache() {
    this.botLinksCache = null;
  }

  /** Enabled links the owner marked as "join before using the bot". */
  private async requiredBotLinks() {
    return (await this.enabledBotLinks()).filter(
      (link) => link.requireJoin && link.kind === 'telegram' && link.chatRef,
    );
  }

  /**
   * The single entry point for the gate. Returns true when the reader may use
   * the bot, false when a join prompt was sent (or is still fresh).
   */
  private async membershipGate(
    chatId: number,
    userId: number,
    threadId?: number | null,
    force = false,
  ): Promise<boolean> {
    if (!this.enabled) return true;
    // Order matters for speed: the cached link list answers "is the gate even
    // on?" without touching the database, so an un-gated bot pays nothing.
    const checkable = await this.requiredBotLinks();
    if (!checkable.length) return true;
    // Only a gated bot asks whether this reader is staff — one indexed lookup,
    // and never while the gate is off.
    if (await this.isAdmin(userId)) return true;

    const checks = await Promise.all(
      checkable.map(async (link) => {
        // /start and a download always ask Telegram again, so a reader who
        // joined earlier and left later is stopped on the next request.
        if (force) this.membershipCache.delete(`${userId}:${link.chatRef!}`);
        return { link, joined: await this.membership(link.chatRef!, userId) };
      }),
    );
    // null is not a pass on its own: the reader still gets the prompt, but the
    // prompt tells them the button will let them in if the check is broken.
    if (checks.every(({ joined }) => joined === true)) return true;

    const last = this.gateSentAt.get(userId) ?? 0;
    if (Date.now() - last < 15_000) return false;
    this.gateSentAt.set(userId, Date.now());
    // Only ask for the chats Telegram says they are not in. Offering a join
    // button for a channel the reader already joined is confusing and makes
    // the gate look broken.
    const missing = pendingGateLinks(checks);
    await this.sendGate(
      chatId,
      missing,
      threadId,
      checks.some(({ joined }) => joined === null),
    );
    return false;
  }

  private gateKeyboard(
    links: { label: string; url: string; action: string; kind: string }[],
  ): KbButton[][] {
    const rows: KbButton[][] = links.map((link) => [
      {
        text: `${link.action === 'join' ? '📢' : '🔗'} ${link.label}`.slice(0, 64),
        url: botLinkHref(link, APP_URL),
      },
    ]);
    rows.push([{ text: '✅ I joined — check again', callback_data: 'gate:check', style: 'success' }]);
    return rows;
  }

  private async sendGate(
    chatId: number,
    links: { label: string; url: string; action: string; kind: string }[],
    threadId?: number | null,
    unverifiable = false,
  ) {
    const names = links.map((link) => `<b>${esc(link.label)}</b>`).join(', ');
    await this.sendRich(
      chatId,
      `${this.brandHeader('One quick step')}\n\n` +
        `Join ${names} to unlock the catalogue and downloads.\n\n` +
        `Tap the button, join, then come back here — the bot checks automatically ` +
        `when you open it again, or tap <b>I joined</b> below.\n` +
        (unverifiable
          ? `\n<i>If you have already joined and the check keeps failing, the button still lets you in.</i>`
          : ''),
      threadId,
      this.gateKeyboard(links),
    );
  }

  /** The "I joined" button: re-ask Telegram, then start the service. */
  private async recheckGate(chatId: number, userId: number, threadId?: number | null) {
    const links = (await this.requiredBotLinks()).filter((link) => link.chatRef);
    if (!links.length) {
      await this.pushNav(userId, { key: 'home' });
      await this.sendWelcome(chatId, threadId, undefined, userId);
      return;
    }
    for (const link of links) this.membershipCache.delete(`${userId}:${link.chatRef!}`);
    const checks = await Promise.all(
      links.map(async (link) => ({ link, joined: await this.membership(link.chatRef!, userId) })),
    );
    if (checks.every(({ joined }) => joined === true)) {
      this.gateSentAt.delete(userId);
      await this.pushNav(userId, { key: 'home' });
      await this.sendWelcome(chatId, threadId, undefined, userId);
      return;
    }
    // Fail open only when nothing said no. A definitive "not a member" on any
    // required link always wins: an error on another link must not be used to
    // slip past a check that did succeed in saying no.
    if (!checks.some(({ joined }) => joined === false)) {
      this.logger.warn(`Gate check unavailable; admitting ${userId} on their confirmation.`);
      this.gateSentAt.delete(userId);
      await this.pushNav(userId, { key: 'home' });
      await this.sendWelcome(chatId, threadId, undefined, userId);
      return;
    }
    // Only re-offer the chats Telegram still says they are outside, so a
    // reader who already joined the channel is not asked to join it again.
    const missing = pendingGateLinks(checks);
    await this.sendRich(
      chatId,
      `${this.brandHeader('Not yet')}\n\n` +
        `We still need you to join ${missing.map((l) => `<b>${esc(l.label)}</b>`).join(', ')}.\n` +
        `Join first, then tap the button again.` +
        (checks.some(({ joined }) => joined === null)
          ? `\n\n<i>If you have already joined and the check keeps failing, tap the button again.</i>`
          : ''),
      threadId,
      this.gateKeyboard(missing),
    );
  }

  /**
   * `/links` and the Home button: every channel, group and page the owner has
   * added, as URL buttons. Internal paths open the web app; external links open
   * where they point.
   *
   * When a Telegram user id is supplied, a chat the reader has already joined
   * is not offered again. The check is deliberately per link and never fatal:
   * a chat Telegram cannot answer for stays visible with its join button.
   */
  private async sendBotLinks(
    chatId: number,
    threadId?: number | null,
    editMessageId?: number,
    userId?: number,
  ) {
    const all = await this.enabledBotLinks();
    if (!all.length) {
      await this.sendText(
        chatId,
        'No links have been added yet. Ask an admin to add one in the dashboard.',
        threadId,
      );
      return;
    }
    let links = all;
    if (userId) {
      const checks = await Promise.all(
        all.map(async (link) => ({
          link,
          joined:
            link.kind === 'telegram' && link.chatRef
              ? await this.membership(link.chatRef, userId)
              : null,
        })),
      );
      // `null` means "not checkable" or "could not ask" and stays visible.
      links = pendingGateLinks(checks);
    }
    if (!links.length) {
      await this.sendRich(
        chatId,
        `${this.brandHeader('Links')}\n\n` +
          `You are already in every channel and group this bot links to. Nothing left to join.`,
        threadId,
        [],
      );
      return;
    }
    const rows: KbButton[][] = links.map((link) => [
      {
        text: `${link.action === 'join' ? '📢' : link.action === 'view' ? '👁' : '🔗'} ${link.label}`.slice(0, 64),
        url: botLinkHref(link, APP_URL),
      },
    ]);
    const html =
      `${this.brandHeader('Links')}\n\n` +
      `Everything worth opening, in one place. ${
        links.some((l) => l.requireJoin) ? 'Joining the channel unlocks the bot.' : ''
      }`;
    if (editMessageId) await this.editRich(chatId, editMessageId, html, rows);
    else await this.sendRich(chatId, html, threadId, rows);
  }

  private async isAdmin(fromId: number): Promise<boolean> {
    const envAdmins = (process.env.TELEGRAM_ADMIN_IDS || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .map(Number);
    if (envAdmins.includes(fromId)) return true;
    const cached = this.adminCache.get(fromId);
    if (cached && Date.now() - cached.at < 5 * 60_000) return cached.value;
    const staff = await this.prisma.user.findFirst({
      where: { telegramId: BigInt(fromId), isStaff: true },
      select: { id: true },
    });
    const value = Boolean(staff);
    this.adminCache.set(fromId, { value, at: Date.now() });
    return value;
  }

  // ---------------------------------------------------------------
  // Interactive wizards (course creation / search / download)
  // ---------------------------------------------------------------

  /**
   * Show the next wizard step. If the wizard already has a bubble, EDIT it in
   * place (Argo-style, no message spam); otherwise send a new one. Always
   * persists so a restart can't lose the flow.
   */
  private async sendWizardStep(
    chatId: number,
    userId: number,
    html: string,
    keyboard?: KbButton[][],
    threadId?: number | null,
  ) {
    const wizard = await this.loadWizard(userId);
    if (!wizard) return;
    if (wizard.messageId) {
      await this.editRich(chatId, wizard.messageId, html, keyboard);
    } else {
      const mid = await this.sendRich(chatId, html, threadId, keyboard);
      if (mid) wizard.messageId = mid;
      await this.saveWizard(userId, wizard);
    }
  }

  // ----- course creation wizard -----

  /** Begin the guided course creation flow. */
  private async startCourseWizard(chatId: number, userId: number, threadId?: number | null) {
    await this.clearWizard(userId);
    const wizard: CourseWizard = {
      kind: 'course',
      step: 'title',
      data: {},
      expiresAt: Date.now() + WIZARD_TTL_MS,
    };
    await this.saveWizard(userId, wizard);
    await this.sendWizardStep(
      chatId,
      userId,
      `${this.brandHeader('New Course Wizard')}\n\n` +
        `Let's create a course together — 7 quick steps, no command syntax needed. ✨\n\n` +
        `<b>Step 1/7 · Title</b>\n\n` +
        `📝 What is the course <b>title</b>?\n` +
        `Just type it, e.g. <i>Hands-On AI: Building Your First LLM-Powered App</i>\n\n` +
        `Send <code>/cancel</code> anytime to abort.`,
      undefined,
      threadId,
    );
  }

  /** Feed plain-text answers into the active wizard. */
  private async handleWizardText(
    chatId: number,
    userId: number,
    text: string,
    threadId: number | null | undefined,
    wizard: CourseWizard,
    telegramUsername?: string,
  ) {
    if (Date.now() > wizard.expiresAt) {
      await this.clearWizard(userId);
      await this.sendText(chatId, '⏳ The wizard expired (30 min). Start over with /newcourse.', threadId);
      return;
    }
    if (wizard.kind === 'support' && wizard.step === 'message') {
      await this.handleSupportText(chatId, userId, text, threadId, wizard, telegramUsername);
      return;
    }
    if (wizard.kind === 'draftfield' && wizard.step === 'value') {
      await this.applyDraftField(chatId, userId, threadId ?? null, wizard, text);
      return;
    }
    if (wizard.kind === 'search' && wizard.step === 'keyword') {
      // Pass the user id so the query is remembered in nav state; otherwise the
      // Next/Previous buttons have nothing to page through.
      await this.searchCourses(chatId, text, threadId, wizard.messageId, userId, 0);
      await this.clearWizard(userId);
      return;
    }
    if (wizard.kind === 'broadcast' && wizard.step === 'text') {
      await this.broadcast(chatId, text, threadId);
      await this.clearWizard(userId);
      return;
    }
    if (wizard.kind === 'download' && wizard.step === 'pick') {
      const slug = await this.resolveSlugByArg(text);
      if (slug) {
        await this.clearWizard(userId);
        await this.sendCourseFile(chatId, slug, threadId);
      } else {
        await this.sendWizardStep(
          chatId,
          userId,
          `${this.brandHeader('Download')}\n\n` +
            `❌ Couldn't find <code>${esc(text)}</code>. Type a course <b>title</b>, or tap a button below 👇`,
          await this.downloadPickerButtons(),
          threadId,
        );
      }
      return;
    }
    // /course-detail with no args — user types a name or slug, we find the match
    if (wizard.kind === 'coursefind' && wizard.step === 'name') {
      const slug = await this.resolveSlugByArg(text);
      if (slug) {
        const mid = wizard.messageId;
        await this.clearWizard(userId);
        await this.sendCourseCard(chatId, slug, threadId, mid, userId);
      } else {
        const suggestions = await this.titleSuggestions(text);
        await this.sendWizardStep(
          chatId,
          userId,
          `${this.brandHeader('Course Card')}\n\n` +
            `❌ No course matches <code>${esc(text)}</code>.\n\n` +
            (suggestions.length ? `Did you mean:\n${suggestions}\n\n` : '') +
            `Type a course <b>name or slug</b> — or send <code>/courses</code> to browse the catalog.`,
          undefined,
          threadId,
        );
      }
      return;
    }
    // /edit — the user typed the new value for the field they chose
    if (wizard.kind === 'edit' && wizard.step === 'value') {
      await this.applyEditField(chatId, userId, threadId, wizard, { textValue: text });
      return;
    }
    switch (wizard.step) {
      case 'title':
        wizard.data.title = text;
        wizard.step = 'instructor';
        await this.saveWizard(userId, wizard);
        await this.sendWizardStep(
          chatId,
          userId,
          `${this.brandHeader('New Course Wizard')}\n\n` +
            `✅ Title: <b>“${esc(text)}”</b>\n\n` +
            `<b>Step 2/7 · Instructor</b>\n\n` +
            `👨‍🏫 Who <b>teaches</b> it? (name)\n` +
            `e.g. <i>Han-chung Lee</i> — several teachers? separate them with commas: <i>Andrei Neagoie, Daniel Bourke</i>`,
          undefined,
          threadId,
        );
        break;
      case 'instructor':
        wizard.data.instructor = text;
        wizard.step = 'category';
        await this.saveWizard(userId, wizard);
        await this.askWizardCategory(chatId, userId, threadId);
        break;
      case 'price': {
        const cleaned = text.replace(/[$,]/g, '').trim();
        const lower = cleaned.toLowerCase();
        if (lower === 'free' || lower === '0' || lower === '') {
          wizard.data.price = null;
        } else {
          const num = Number(cleaned);
          if (Number.isNaN(num) || num < 0) {
            await this.sendWizardStep(
              chatId,
              userId,
              `${this.brandHeader('New Course Wizard')}\n\n` +
                `⚠️ <b>Step 6/7 · Price</b>\n\n` +
                `That doesn't look like a price. Send a number like <code>49.99</code>, or <code>free</code>.`,
              undefined,
              threadId,
            );
            return;
          }
          wizard.data.price = num;
        }
        wizard.step = 'image';
        await this.saveWizard(userId, wizard);
        await this.sendWizardStep(
          chatId,
          userId,
          `${this.brandHeader('New Course Wizard')}\n\n` +
            `✅ Price: <b>${wizard.data.price == null ? 'Free' : `$${wizard.data.price}`}</b>\n\n` +
            `<b>Step 7/7 · Cover image</b> (optional)\n\n` +
            `🖼️ <b>Send a photo</b> directly here, paste an <b>image URL</b>, or send <code>skip</code>.`,
          undefined,
          threadId,
        );
        break;
      }
      case 'image':
        wizard.data.imageUrl = text.toLowerCase() === 'skip' ? null : text;
        wizard.data.imageIsTelegram = false;
        wizard.step = 'confirm';
        await this.saveWizard(userId, wizard);
        await this.showWizardConfirm(chatId, userId, threadId);
        break;
      default:
        await this.sendText(chatId, 'Please use the buttons below.', threadId);
    }
  }

  /** Step 3 — pick a category from the catalog (button list). */
  private async askWizardCategory(chatId: number, userId: number, threadId?: number | null) {
    const cats = await this.prisma.category.findMany({ orderBy: { name: 'asc' } });
    const kb: KbButton[][] = [];
    for (let i = 0; i < cats.length; i += 2) {
      const row: KbButton[] = [];
      if (cats[i]) row.push({ text: `🏷️ ${cats[i].name}`, callback_data: `wz:cat:${cats[i].id}` });
      if (cats[i + 1]) row.push({ text: `🏷️ ${cats[i + 1].name}`, callback_data: `wz:cat:${cats[i + 1].id}` });
      kb.push(row);
    }
    await this.sendWizardStep(
      chatId,
      userId,
      `${this.brandHeader('New Course Wizard')}\n\n` +
        `<b>Step 3/7 · Category</b>\n\n` +
        `🏷️ Pick a <b>category</b> from the buttons below 👇`,
      kb,
      threadId,
    );
  }

  /** Step 4 — pick a level (button list). */
  private async askWizardLevel(chatId: number, userId: number, threadId?: number | null) {
    const levels = ['Beginner', 'Intermediate', 'Advanced', 'All Levels'];
    const kb: KbButton[][] = [levels.slice(0, 2).map((l) => ({ text: `🔰 ${l}`, callback_data: `wz:lvl:${l}` }))];
    kb.push(levels.slice(2).map((l) => ({ text: `🔰 ${l}`, callback_data: `wz:lvl:${l}` })));
    await this.sendWizardStep(
      chatId,
      userId,
      `${this.brandHeader('New Course Wizard')}\n\n` +
        `<b>Step 4/7 · Level</b>\n\n` +
        `🔰 What <b>level</b> is this course?`,
      kb,
      threadId,
    );
  }

  /** Step 5 — pick content type (button list). */
  private async askWizardType(chatId: number, userId: number, threadId?: number | null) {
    const kb: KbButton[][] = [
      [
        { text: '📘 Course', callback_data: 'wz:type:course' },
        { text: '📗 Mini-course', callback_data: 'wz:type:mini-course' },
      ],
    ];
    await this.sendWizardStep(
      chatId,
      userId,
      `${this.brandHeader('New Course Wizard')}\n\n` +
        `<b>Step 5/7 · Content type</b>\n\n` +
        `📦 What kind of content is this?\n\n` +
        `<i>Cheat-sheets, roadmaps and notes are Resources, not courses — add those under Admin → Resources.</i>`,
      kb,
      threadId,
    );
  }

  /** Final review — show everything and let the admin confirm. */
  private async showWizardConfirm(chatId: number, userId: number, threadId?: number | null) {
    const wizard = await this.loadWizard(userId);
    if (!wizard) return;
    const d = wizard.data;
    const cat = d.categoryId
      ? await this.prisma.category.findUnique({ where: { id: d.categoryId }, select: { name: true } })
      : null;
    await this.sendWizardStep(
      chatId,
      userId,
      `${this.brandHeader('New Course Wizard')}\n\n` +
        `📋 <b>Review your course</b> — everything correct?\n\n` +
        `${DIV}\n` +
        `📝 <b>${esc(d.title ?? '—')}</b>\n` +
        `👨‍🏫 ${esc(d.instructor ?? '—')}\n` +
        `🏷️ ${cat ? esc(cat.name) : '—'}\n` +
        `🔰 ${esc(d.levelName ?? '—')}\n` +
        `📦 ${TYPE_LABELS[d.contentType ?? ''] ?? '—'}\n` +
        `💵 ${d.price == null ? 'Free' : `$${d.price}`}\n` +
        (d.imageUrl ? `🖼️ <a href="${esc(d.imageUrl)}">cover</a>\n` : '') +
        `${DIV}\n\n` +
        `Tap <b>✅ Create course</b> to publish it instantly — it will appear on the site and in <code>/courses</code>.`,
      [
        [{ text: '✅ Create course', callback_data: 'wz:create' }],
        [{ text: '❌ Cancel', callback_data: 'wz:cancel', style: 'danger' }],
      ],
      threadId,
    );
  }

  /**
   * Upsert every teacher on a typed line and return their ids in credited order.
   * The bot has one instructor field, so a co-taught course is typed the way the
   * source post writes it and split here rather than losing everyone but the first.
   */
  private async upsertLecturers(input: string): Promise<string[]> {
    const ids: string[] = [];
    for (const name of splitLecturers(input)) {
      const lecturer = await this.prisma.lecturer.upsert({
        where: { slug: slugify(name) },
        update: {},
        create: { name, slug: slugify(name) },
      });
      // Two spellings can share a slug ("J. Doe" / "J Doe"); one credit each.
      if (!ids.includes(lecturer.id)) ids.push(lecturer.id);
    }
    return ids;
  }

  /** Actually create the course from wizard data. */
  private async createCourseFromWizard(chatId: number, userId: number) {
    const wizard = await this.loadWizard(userId);
    if (!wizard) return;
    const d = wizard.data;
    if (!d.title || !d.instructor) {
      await this.sendText(chatId, 'Wizard data is incomplete — start over with /newcourse.');
      await this.clearWizard(userId);
      return;
    }
    try {
      const lecturerIds = await this.upsertLecturers(d.instructor);
      const level = d.levelName
        ? await this.prisma.level.findFirst({ where: { name: d.levelName } })
        : null;
      const slug = await this.uniqueCourseSlug(slugify(d.title));
      const coverUrl = d.imageUrl ? await this.resolveImageUrl(d.imageUrl, Boolean(d.imageIsTelegram)) : null;
      const course = await this.prisma.course.create({
        data: {
          title: d.title,
          slug,
          description: `Learn ${d.title} — brought to you by Syncourse. Start learning today.`,
          lecturerId: lecturerIds[0] ?? null,
          lecturers: { create: lecturerIds.map((lecturerId, i) => ({ lecturerId, orderIndex: i })) },
          levelId: level?.id ?? null,
          contentType: courseType(d.contentType),
          price: d.price ?? null,
          originalPrice: d.price ?? null,
          thumbnailUrl: coverUrl,
          ...(d.categoryId
            ? { categories: { create: [{ categoryId: d.categoryId }] } }
            : {}),
        },
      });
      const catName = d.categoryId
        ? (await this.prisma.category.findUnique({ where: { id: d.categoryId }, select: { name: true } }))?.name
        : null;
      await this.clearWizard(userId);
      await this.logActivity(userId, chatId, 'course', `created ${slug}`);
      await this.sendRich(
        chatId,
        `${this.brandHeader('Course Created')}\n\n` +
          `✅ <b>“${esc(course.title)}”</b> is live on the site!\n\n` +
          `👨‍🏫 ${esc(d.instructor)}${catName ? ` · 🏷️ ${esc(catName)}` : ''}${d.price != null ? ` · 💵 $${d.price}` : ' · 💵 Free'}\n` +
          `🔗 <a href="${APP_URL}/courses/${course.slug}">Open the course →</a>\n\n` +
          `<b>Next:</b> attach the file — forward the ZIP to this bot, then send:\n<code>/link ${course.slug}</code>`,
        undefined,
        [[{ text: '🔗 Link a file', callback_data: `link:${course.id}` }], [{ text: '📊 Stats', callback_data: 'stats' }]],
      );
    } catch (err) {
      this.logger.error(`createCourseFromWizard failed: ${(err as Error).message}`);
      await this.sendText(chatId, 'Could not create the course — something went wrong. Try again with /newcourse.');
    }
  }

  // ----- search wizard -----

  /** /search with no args — ask for a keyword (single bubble, edited in place). */
  private async startSearchWizard(
    chatId: number,
    userId: number,
    threadId?: number | null,
    editMessageId?: number,
  ) {
    await this.clearWizard(userId);
    const wizard: CourseWizard = {
      kind: 'search',
      step: 'keyword',
      data: {},
      // A menu button edits the message it was tapped on instead of stacking
      // another prompt on top of it.
      messageId: editMessageId,
      expiresAt: Date.now() + WIZARD_TTL_MS,
    };
    await this.saveWizard(userId, wizard);
    // Topics are a faster entry than typing. Only categories that actually
    // have a live course are offered, so every button returns something.
    const topics = await this.prisma.category
      .findMany({
        where: { courses: { some: { course: { deletedAt: null } } } },
        select: { slug: true, name: true, icon: true },
        orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
        take: 6,
      })
      .catch(() => []);
    const kb: KbButton[][] = [];
    for (let i = 0; i < topics.length; i += 2) {
      kb.push(
        topics.slice(i, i + 2).map((t) => ({
          text: `${t.icon || '📚'} ${t.name}`.slice(0, 32),
          callback_data: `sq:${t.slug}`,
        })),
      );
    }
    kb.push([
      { text: '🗂 A–Z index', callback_data: 'letters', style: 'primary' },
      { text: '📚 Browse all', callback_data: 'courses', style: 'success' },
    ]);
    kb.push([
      { text: '🗂 Categories', callback_data: 'categories' },
      { text: '👨‍🏫 Instructors', callback_data: 'instructors' },
    ]);
    await this.sendWizardStep(chatId, userId, searchPromptHtml(), kb, threadId);
  }

  // ----- download wizard -----

  /** Buttons for the interactive download picker (only courses with files). */
  private async downloadPickerButtons(): Promise<KbButton[][]> {
    // group by course — a multi-part course would otherwise render one
    // identical button per file
    const courses = await this.prisma.course.findMany({
      where: { deletedAt: null, ...HAS_FILES_WHERE },
      select: {
        id: true,
        title: true,
        _count: { select: { telegramFiles: { where: HAS_BYTES_WHERE } } },
      },
      orderBy: { createdAt: 'desc' },
      take: 20,
    });
    return courses.map((c) => [
      {
        text: `📥 ${c.title.slice(0, 36)}${c._count.telegramFiles > 1 ? ` (${c._count.telegramFiles})` : ''}`,
        callback_data: `dl:${c.id}`,
      },
    ]);
  }

  /** /download with no args — ask which course (single bubble, edited in place). */
  private async startDownloadWizard(chatId: number, userId: number, threadId?: number | null) {
    await this.clearWizard(userId);
    const wizard: CourseWizard = {
      kind: 'download',
      step: 'pick',
      data: {},
      expiresAt: Date.now() + WIZARD_TTL_MS,
    };
    await this.saveWizard(userId, wizard);
    const buttons = await this.downloadPickerButtons();
    await this.sendWizardStep(
      chatId,
      userId,
      `${this.brandHeader('Download')}\n\n` +
        `📥 Which course would you like?\n` +
        `Tap a button below, or type a course <b>title</b>.`,
      buttons,
      threadId,
    );
  }

  // ----- course lookup (/course-detail) -----

  /** /course-detail with no args — prompt for a name or slug, then find the match. */
  private async startCourseLookup(chatId: number, userId: number, threadId?: number | null) {
    await this.clearWizard(userId);
    const wizard: CourseWizard = {
      kind: 'coursefind',
      step: 'name',
      data: {},
      expiresAt: Date.now() + WIZARD_TTL_MS,
    };
    await this.saveWizard(userId, wizard);
    await this.sendWizardStep(
      chatId,
      userId,
      `${this.brandHeader('Course Card')}\n\n` +
        `🎴 Which course do you want to see?\n` +
        `Type the course <b>name</b> or <b>slug</b> — e.g. <i>machine learning</i>\n\n` +
        `💡 Tip: use <code>/courselist</code> to pick one from buttons instead.`,
      undefined,
      threadId,
    );
  }

  // ----- link wizard (/link) -----

  /** /link with no args — pick the course, then guide the file attach. */
  private async startLinkWizard(chatId: number, userId: number, threadId?: number | null) {
    const courses = await this.prisma.course.findMany({
      where: { deletedAt: null },
      orderBy: { title: 'asc' },
      select: { id: true, title: true, slug: true },
      take: 20,
    });
    if (courses.length === 0) {
      return this.sendRich(
        chatId,
        `${this.brandHeader('Link a File')}\n\n` +
          `📭 <b>No courses yet.</b> Create one with <code>/newcourse</code> first.`,
        threadId,
      );
    }
    const kb: KbButton[][] = courses.map((c) => [
      { text: `🔗 ${c.title.slice(0, 42)}`, callback_data: `link:${c.id}` },
    ]);
    kb.push([{ text: '🏠 Home', callback_data: 'home' }]);
    await this.sendRich(
      chatId,
      `${this.brandHeader('Link a File')}\n\n` +
        `🔗 Which course should get the file?\n` +
        `Tap a course below, then forward the ZIP / reply to it.`,
      threadId,
      kb,
    );
  }

  // ----- unlink wizard (/unlink) -----

  /** /unlink with no args — pick a linked course to detach. */
  private async startUnlinkWizard(chatId: number, userId: number, threadId?: number | null) {
    // group by course, else a 35-part course fills the picker with itself
    const courses = await this.prisma.course.findMany({
      where: { deletedAt: null, ...HAS_FILES_WHERE },
      select: {
        id: true,
        title: true,
        _count: { select: { telegramFiles: { where: HAS_BYTES_WHERE } } },
      },
      orderBy: { createdAt: 'desc' },
      take: 20,
    });
    if (courses.length === 0) {
      return this.sendRich(
        chatId,
        `${this.brandHeader('Unlink')}\n\n` +
          `📭 <b>No linked files.</b> Link one first with <code>/link</code>.`,
        threadId,
      );
    }
    const kb: KbButton[][] = courses.map((c) => [
      {
        text: `🗑️ ${c.title.slice(0, 36)}${c._count.telegramFiles > 1 ? ` (${c._count.telegramFiles} files)` : ''}`,
        callback_data: `ul:${c.id}`,
      },
    ]);
    kb.push([{ text: '🏠 Home', callback_data: 'home' }]);
    await this.sendRich(
      chatId,
      `${this.brandHeader('Unlink')}\n\n` +
        `🗑️ Which course should have its file${courses.some((c) => c._count.telegramFiles > 1) ? '(s)' : ''} <b>detached</b>?`,
      threadId,
      kb,
    );
  }

  // ----- broadcast wizard (/broadcast) -----

  /** /broadcast with no args — ask for the message text. */
  private async startBroadcastWizard(chatId: number, userId: number, threadId?: number | null) {
    await this.clearWizard(userId);
    const wizard: CourseWizard = {
      kind: 'broadcast',
      step: 'text',
      data: {},
      expiresAt: Date.now() + WIZARD_TTL_MS,
    };
    await this.saveWizard(userId, wizard);
    await this.sendWizardStep(
      chatId,
      userId,
      `${this.brandHeader('Broadcast')}\n\n` +
        `📢 What message should I send to <b>all linked users</b>?\n` +
        `Type it below — it goes out to everyone instantly.`,
      undefined,
      threadId,
    );
  }

  // ----- edit course wizard (/edit) -----

  /** Generic paginated course picker (8/page, single bubble). Used by /edit. */
  private async pickerFor(
    chatId: number,
    userId: number,
    kind: 'edit',
    page = 0,
    editMessageId?: number,
    threadId?: number | null,
  ) {
    const total = await this.prisma.course.count({ where: { deletedAt: null } });
    if (total === 0) {
      return this.sendRich(
        chatId,
        `${this.brandHeader('Edit Course')}\n\n` +
          `📭 <b>No courses yet.</b> Create one with <code>/newcourse</code> first.`,
        threadId,
      );
    }
    const PAGE = 8;
    const pages = Math.ceil(total / PAGE);
    const safePage = Math.min(Math.max(page, 0), pages - 1);
    const courses = await this.prisma.course.findMany({
      where: { deletedAt: null },
      orderBy: { title: 'asc' },
      skip: safePage * PAGE,
      take: PAGE,
      select: { id: true, title: true, slug: true },
    });
    const kb: KbButton[][] = courses.map((c) => [
      { text: `✏️ ${c.title.slice(0, 44)}`, callback_data: `edit:${c.id}` },
    ]);
    const navRow: KbButton[] = [];
    if (safePage > 0) navRow.push({ text: '◀️ Prev', callback_data: `epg:${safePage - 1}` });
    navRow.push({ text: `📄 ${safePage + 1}/${pages}`, callback_data: 'noop' });
    if (safePage < pages - 1) navRow.push({ text: 'Next ▶️', callback_data: `epg:${safePage + 1}` });
    kb.push(navRow);
    kb.push([{ text: '🏠 Home', callback_data: 'home' }]);
    const html =
      `${this.brandHeader('Edit Course')}\n\n` +
      `✏️ Which course do you want to <b>edit</b>?\n` +
      `Tap a course below, or send <code>/edit &lt;title&gt;</code> directly.\n\n` +
      `${DIV}\n<i>${total} courses · page ${safePage + 1}/${pages}</i>`;
    if (editMessageId) await this.editRich(chatId, editMessageId, html, kb);
    else await this.sendRich(chatId, html, threadId, kb);
  }

  /**
   * One-line edit for power users: /edit <title> <field> <value>
   * Fields: title | instructor | category | level | type | price | image
   * Reuses the wizard machinery so validation + confirmation are identical.
   */
  private async editCourseOneLine(
    chatId: number,
    userId: number,
    titleArg: string,
    field: string,
    value: string,
    threadId?: number | null,
  ) {
    const slug = await this.resolveSlugByArg(titleArg);
    if (!slug) {
      return this.sendRich(
        chatId,
        `${this.brandHeader('Edit Course')}\n\n` +
          `❌ No course matches <code>${esc(titleArg)}</code>.\n\n` +
          `Usage: <code>/edit &lt;title&gt; &lt;field&gt; &lt;value&gt;</code>\n` +
          `Fields: <code>title | instructor | category | level | type | price | image</code>`,
        threadId,
      );
    }
    if (!value) {
      return this.sendRich(
        chatId,
        `${this.brandHeader('Edit Course')}\n\n` +
          `❌ Missing the new value.\n\n` +
          `Usage: <code>/edit &lt;title&gt; &lt;field&gt; &lt;value&gt;</code>`,
        threadId,
      );
    }
    const course = await this.prisma.course.findUnique({ where: { slug }, select: { id: true } });
    if (!course) return;
    if (!['title', 'instructor', 'category', 'level', 'type', 'price', 'image'].includes(field)) {
      return this.sendRich(
        chatId,
        `${this.brandHeader('Edit Course')}\n\n` +
          `❌ Unknown field <code>${esc(field)}</code>.\n\n` +
          `Fields: <code>title | instructor | category | level | type | price | image</code>`,
        threadId,
      );
    }
    const wizard: CourseWizard = {
      kind: 'edit',
      step: 'value',
      data: { editCourseId: course.id, editCourseSlug: slug, editField: field as CourseWizard['data']['editField'] },
      expiresAt: Date.now() + WIZARD_TTL_MS,
    };
    await this.saveWizard(userId, wizard);
    if (field === 'category') {
      let cat = await this.prisma.category.findFirst({
        where: { OR: [{ slug: slugify(value) }, { name: { equals: value, mode: 'insensitive' } }] },
      });
      if (!cat) {
        cat = await this.prisma.category.create({ data: { name: value, slug: slugify(value), icon: '📚' } });
      }
      await this.applyEditChoice(chatId, userId, threadId, cat.id);
    } else if (field === 'level' || field === 'type') {
      await this.applyEditChoice(chatId, userId, threadId, value);
    } else {
      await this.applyEditField(chatId, userId, threadId, wizard, { textValue: value });
    }
  }

  /** /edit <title-or-slug> — pick a field, then change it. */
  private async startEditWizard(chatId: number, userId: number, arg: string, threadId?: number | null) {
    const slug = await this.resolveSlugByArg(arg);
    if (!slug) {
      const suggestions = await this.titleSuggestions(arg);
      return this.sendRich(
        chatId,
        `${this.brandHeader('Edit Course')}\n\n` +
          `❌ No course matches <code>${esc(arg)}</code>.\n\n` +
          (suggestions.length ? `Did you mean:\n${suggestions}\n\n` : '') +
          `Try <code>/edit &lt;title&gt;</code> or send <code>/edit</code> to pick from a list.`,
        threadId,
      );
    }
    const course = await this.prisma.course.findUnique({
      where: { slug },
      select: { id: true, slug: true, title: true },
    });
    if (!course) return;
    await this.clearWizard(userId);
    const wizard: CourseWizard = {
      kind: 'edit',
      step: 'field',
      data: { editCourseId: course.id, editCourseSlug: course.slug },
      expiresAt: Date.now() + WIZARD_TTL_MS,
    };
    await this.saveWizard(userId, wizard);
    await this.sendWizardStep(
      chatId,
      userId,
      `${this.brandHeader('Edit Course')}\n\n` +
        `✏️ Editing <b>“${esc(course.title)}”</b>\n\n` +
        `What would you like to <b>change</b>?`,
      [
        [
          { text: '📝 Title', callback_data: 'wz:ef:title' },
          { text: '👨‍🏫 Instructor', callback_data: 'wz:ef:instructor' },
        ],
        [
          { text: '🏷️ Category', callback_data: 'wz:ef:category' },
          { text: '🔰 Level', callback_data: 'wz:ef:level' },
        ],
        [
          { text: '📦 Content type', callback_data: 'wz:ef:type' },
          { text: '💵 Price', callback_data: 'wz:ef:price' },
        ],
        [{ text: '🖼️ Cover image', callback_data: 'wz:ef:image' }],
        [{ text: '❌ Cancel', callback_data: 'wz:cancel', style: 'danger' }],
      ],
      threadId,
    );
  }

  /** Human label for an editable field. */
  private editFieldLabel(field: CourseWizard['data']['editField']): string {
    const map: Record<string, string> = {
      title: 'Title',
      instructor: 'Instructor',
      category: 'Category',
      level: 'Level',
      type: 'Content type',
      price: 'Price',
      image: 'Cover image',
    };
    return field ? (map[field] ?? field) : '';
  }

  /** Ask for the new value of the chosen field (text prompts + button pickers). */
  private async askEditValue(
    chatId: number,
    userId: number,
    field: CourseWizard['data']['editField'],
    threadId?: number | null,
  ) {
    const wizard = await this.loadWizard(userId);
    if (!wizard) return;
    wizard.data.editField = field;
    wizard.step = 'value';
    await this.saveWizard(userId, wizard);
    const header = `${this.brandHeader('Edit Course')}\n\n✏️ <b>${esc(this.editFieldLabel(field))}</b> — new value:\n\n`;
    if (field === 'category') {
      const cats = await this.prisma.category.findMany({ orderBy: { name: 'asc' } });
      const kb: KbButton[][] = [];
      for (let i = 0; i < cats.length; i += 2) {
        const row: KbButton[] = [];
        if (cats[i]) row.push({ text: `🏷️ ${cats[i].name}`, callback_data: `wz:ev:cat:${cats[i].id}` });
        if (cats[i + 1]) row.push({ text: `🏷️ ${cats[i + 1].name}`, callback_data: `wz:ev:cat:${cats[i + 1].id}` });
        kb.push(row);
      }
      await this.sendWizardStep(chatId, userId, header + `Tap the new <b>category</b> 👇`, kb, threadId);
    } else if (field === 'level') {
      const levels = ['Beginner', 'Intermediate', 'Advanced', 'All Levels'];
      const kb: KbButton[][] = [
        levels.slice(0, 2).map((l) => ({ text: `🔰 ${l}`, callback_data: `wz:ev:lvl:${l}` })),
        levels.slice(2).map((l) => ({ text: `🔰 ${l}`, callback_data: `wz:ev:lvl:${l}` })),
      ];
      await this.sendWizardStep(chatId, userId, header + `Tap the new <b>level</b> 👇`, kb, threadId);
    } else if (field === 'type') {
      const kb: KbButton[][] = [
        [
          { text: '📘 Course', callback_data: 'wz:ev:type:course' },
          { text: '📗 Mini-course', callback_data: 'wz:ev:type:mini-course' },
        ],
      ];
      await this.sendWizardStep(chatId, userId, header + `Tap the new <b>content type</b> 👇`, kb, threadId);
    } else if (field === 'image') {
      await this.sendWizardStep(
        chatId,
        userId,
        header +
          `🖼️ <b>Send a photo</b> directly here, paste an <b>image URL</b>, or send <code>skip</code> to keep the current cover.`,
        undefined,
        threadId,
      );
    } else if (field === 'price') {
      await this.sendWizardStep(
        chatId,
        userId,
        header + `💵 Type the new <b>price in USD</b> (e.g. <code>49.99</code>) or <code>free</code>.`,
        undefined,
        threadId,
      );
    } else {
      const hint =
        field === 'title'
          ? `e.g. <i>Hands-On AI: Building Your First LLM-Powered App</i>\n`
          : field === 'instructor'
            ? `e.g. <i>Han-chung Lee</i>, or several separated by commas: <i>Andrei Neagoie, Daniel Bourke</i>\n`
            : '';
      await this.sendWizardStep(chatId, userId, header + `${hint}Just type the new value.`, undefined, threadId);
    }
  }

  /** Apply a text-based edit (title / instructor / price / image URL). */
  private async applyEditField(
    chatId: number,
    userId: number,
    threadId: number | null | undefined,
    wizard: CourseWizard,
    input: { textValue?: string; imageTelegramFileId?: string },
  ) {
    const field = wizard.data.editField;
    const courseId = wizard.data.editCourseId;
    if (!field || !courseId) {
      await this.sendText(chatId, 'Edit session is incomplete — start over with /edit.', threadId);
      await this.clearWizard(userId);
      return;
    }
    const course = await this.prisma.course.findUnique({
      where: { id: courseId },
      select: { id: true, title: true, slug: true },
    });
    if (!course) {
      await this.clearWizard(userId);
      return;
    }
    let valueLabel = '';
    try {
      if (field === 'title' && input.textValue) {
        const title = input.textValue.trim();
        if (!title) {
          await this.sendWizardStep(chatId, userId, `${this.brandHeader('Edit Course')}\n\n⚠️ Title can't be empty.`, undefined, threadId);
          return;
        }
        const newSlug = await this.uniqueCourseSlug(slugify(title));
        await this.prisma.course.update({ where: { id: course.id }, data: { title, slug: newSlug } });
        valueLabel = `📝 <b>“${esc(title)}”</b>`;
      } else if (field === 'instructor' && input.textValue) {
        const name = input.textValue.trim();
        if (!name) {
          await this.sendWizardStep(chatId, userId, `${this.brandHeader('Edit Course')}\n\n⚠️ Instructor can't be empty.`, undefined, threadId);
          return;
        }
        const lecturerIds = await this.upsertLecturers(name);
        if (lecturerIds.length === 0) {
          await this.sendWizardStep(chatId, userId, `${this.brandHeader('Edit Course')}\n\n⚠️ Instructor can't be empty.`, undefined, threadId);
          return;
        }
        // The typed line is the whole credit list, so it replaces what was there.
        await this.prisma.course.update({
          where: { id: course.id },
          data: {
            lecturerId: lecturerIds[0],
            lecturers: {
              deleteMany: {},
              create: lecturerIds.map((lecturerId, i) => ({ lecturerId, orderIndex: i })),
            },
          },
        });
        valueLabel = `👨‍🏫 ${esc(name)}`;
      } else if (field === 'price') {
        const cleaned = (input.textValue ?? '').replace(/[$,]/g, '').trim();
        const lower = cleaned.toLowerCase();
        if (lower === 'free' || lower === '0' || lower === '') {
          await this.prisma.course.update({ where: { id: course.id }, data: { price: null } });
          valueLabel = '💵 <b>Free</b>';
        } else {
          const num = Number(cleaned);
          if (Number.isNaN(num) || num < 0) {
            await this.sendWizardStep(
              chatId,
              userId,
              `${this.brandHeader('Edit Course')}\n\n⚠️ That doesn't look like a price. Send a number like <code>49.99</code>, or <code>free</code>.`,
              undefined,
              threadId,
            );
            return;
          }
          await this.prisma.course.update({ where: { id: course.id }, data: { price: num } });
          valueLabel = `💵 <b>$${num}</b>`;
        }
      } else if (field === 'image') {
        if (input.imageTelegramFileId) {
          const url = await this.resolveImageUrl(input.imageTelegramFileId, true);
          await this.prisma.course.update({ where: { id: course.id }, data: { thumbnailUrl: url } });
          valueLabel = '🖼️ new cover uploaded ✅';
        } else if (input.textValue && input.textValue.toLowerCase() !== 'skip') {
          await this.prisma.course.update({ where: { id: course.id }, data: { thumbnailUrl: input.textValue } });
          valueLabel = '🖼️ cover updated';
        } else {
          valueLabel = '🖼️ cover unchanged';
        }
      } else {
        await this.sendText(chatId, 'Please use the buttons below.', threadId);
        return;
      }
    } catch (err) {
      this.logger.error(`applyEditField failed: ${(err as Error).message}`);
      await this.sendText(chatId, 'Could not save that change — something went wrong.', threadId);
      return;
    }
    const mid = wizard.messageId;
    await this.clearWizard(userId);
    await this.logActivity(userId, chatId, 'course', `edited ${course.slug} (${field})`);
    const updated = `${this.brandHeader('Course Updated')}\n\n` +
      `✅ <b>“${esc(course.title)}”</b> — ${esc(this.editFieldLabel(field))} saved\n\n` +
      `${valueLabel}\n\n` +
      `${DIV}\nChanges are live on the site and in the bot instantly.`;
    const kb = [[{ text: '🎴 View updated card', callback_data: `course:${course.id}` }], [{ text: '🏠 Home', callback_data: 'home' }]];
    if (mid) await this.editRich(chatId, mid, updated, kb);
    else await this.sendRich(chatId, updated, threadId, kb);
  }

  /** Apply a button-based edit (category / level / content type). */
  private async applyEditChoice(chatId: number, userId: number, threadId: number | null | undefined, value: string) {
    const wizard = await this.loadWizard(userId);
    if (!wizard) return;
    const field = wizard.data.editField;
    const courseId = wizard.data.editCourseId;
    if (!field || !courseId || !['category', 'level', 'type'].includes(field)) return;
    const course = await this.prisma.course.findUnique({ where: { id: courseId }, select: { id: true, slug: true, title: true } });
    if (!course) {
      await this.clearWizard(userId);
      return;
    }
    let valueLabel = '';
    try {
      if (field === 'category') {
        const cat = await this.prisma.category.findUnique({ where: { id: value }, select: { id: true, name: true } });
        if (!cat) return;
        await this.prisma.courseCategory.deleteMany({ where: { courseId: course.id } });
        await this.prisma.courseCategory.create({ data: { courseId: course.id, categoryId: cat.id } });
        valueLabel = `🏷️ ${esc(cat.name)}`;
      } else if (field === 'level') {
        const level = await this.prisma.level.findFirst({ where: { name: value } });
        await this.prisma.course.update({ where: { id: course.id }, data: { levelId: level?.id ?? null } });
        valueLabel = `🔰 ${esc(value)}`;
      } else if (field === 'type') {
        const next = courseType(value);
        await this.prisma.course.update({ where: { id: course.id }, data: { contentType: next } });
        valueLabel = `📦 ${esc(next)}`;
      }
    } catch (err) {
      this.logger.error(`applyEditChoice failed: ${(err as Error).message}`);
      await this.sendText(chatId, 'Could not save that change — something went wrong.', threadId);
      return;
    }
    const mid = wizard.messageId;
    await this.clearWizard(userId);
    await this.logActivity(userId, chatId, 'course', `edited ${course.slug} (${field})`);
    const updated = `${this.brandHeader('Course Updated')}\n\n` +
      `✅ <b>“${esc(course.title)}”</b> — ${esc(this.editFieldLabel(field))} saved\n\n` +
      `${valueLabel}\n\n` +
      `${DIV}\nChanges are live on the site and in the bot instantly.`;
    const kb = [[{ text: '🎴 View updated card', callback_data: `course:${course.id}` }], [{ text: '🏠 Home', callback_data: 'home' }]];
    if (mid) await this.editRich(chatId, mid, updated, kb);
    else await this.sendRich(chatId, updated, threadId, kb);
  }

  /**
   * /link <course-slug> [t.me link]
   * Easiest: in the group, REPLY to the ZIP message with /link <course-slug> —
   * the bot grabs the file straight from the reply. Alternatively pass a
   * t.me/group/TOPIC/MESSAGE link in the DM.
   */
  private async linkCourse(
    chatId: number,
    arg: string,
    msg?: NonNullable<TelegramUpdate['message']>,
    threadId?: number | null,
    fromId?: number,
  ) {
    // Accept both argument orders:
    //   /link <slug> <t.me link>          (classic)
    //   /link <t.me link> <slug>          (link first — easier to paste)
    const tokens = arg.split(/\s+/).filter(Boolean);
    let slug = tokens[0] ?? '';
    let url = tokens[1] ?? '';
    const looksLikeLink = (t: string) =>
      t.startsWith('http://') || t.startsWith('https://') || t.startsWith('t.me/');
    if (tokens[0] && looksLikeLink(tokens[0])) {
      url = tokens[0];
      slug = tokens[1] ?? '';
    }
    if (!slug || slug.includes('<') || slug.includes('>')) {
      return this.sendRich(
        chatId,
        `${this.brandHeader('Link a File')}\n\n` +
          `<b>Easiest way:</b> in the group, <b>REPLY to the ZIP message</b> with:\n` +
          `<code>/link &lt;course-slug&gt;</code>\n\n` +
          `<b>Or in the DM (either order):</b>\n` +
          `<code>/link &lt;slug&gt; &lt;t.me/group/TOPIC/MESSAGE&gt;</code>\n` +
          `<code>/link &lt;t.me/group/TOPIC/MESSAGE&gt; &lt;slug&gt;</code>\n\n` +
          `Pick a real slug from this list:\n\n${await this.courseSlugList()}`,
        threadId,
      );
    }
    const course = await this.prisma.course.findUnique({
      where: { slug },
      select: { id: true, title: true, slug: true, deletedAt: true },
    });
    if (!course || course.deletedAt) {
      return this.sendRich(
        chatId,
        `${this.brandHeader('Link a File')}\n\n` +
          `❌ Course <code>${esc(slug)}</code> not found.\n\n` +
          `Choose a real slug:\n\n${await this.courseSlugList()}`,
        threadId,
      );
    }

    // Mode 1: a file to attach — from a reply, or the last file this user
    // forwarded to the bot (persisted in Postgres, so it survives restarts).
    // NOTE: a t.me URL takes priority over the cached file, so pasting
    // `/link <t.me link> <slug>` always attaches the file AT that link — it
    // never silently reuses a photo the user sent earlier.
    const reply = msg?.reply_to_message;
    const replyDoc = reply ? (reply.document ?? reply.video ?? reply.audio) : undefined;
    const cachedMem = fromId ? this.lastFileByUser.get(fromId) : undefined;
    const cachedDb = fromId
      ? await this.prisma.telegramUserFile
          .findUnique({ where: { userId: BigInt(fromId) } })
          .catch(() => null)
      : null;
    const cached = cachedMem ?? (cachedDb ? { fileId: cachedDb.fileId, fileName: cachedDb.fileName, fileSize: cachedDb.fileSizeMb ? cachedDb.fileSizeMb * 1024 * 1024 : null } : undefined);
    const doc = replyDoc
      ? { file_id: replyDoc.file_id, file_name: replyDoc.file_name, file_size: replyDoc.file_size }
      : cached && !reply && !url
        ? { file_id: cached.fileId, file_name: cached.fileName, file_size: cached.fileSize }
        : null;
    if (doc) {
      const sourceName = replyDoc ? 'the file you replied to' : 'the last file you sent/forwarded to the bot';
      await this.saveLink({
        courseId: course.id,
        chatId: BigInt(chatId),
        chatUsername: msg?.chat.username ?? null,
        messageThreadId: reply?.message_thread_id ? BigInt(reply.message_thread_id) : null,
        fileMessageId: BigInt(reply?.message_id ?? msg?.message_id ?? 0),
        fileId: doc.file_id,
        fileName: doc.file_name ?? null,
        fileSizeMb: doc.file_size == null ? null : mbFromBytes(doc.file_size),
        caption: null,
      });
      await this.logActivity(fromId ?? null, chatId, 'link', `✅ linked ${course.slug} -> ${doc.file_name ?? 'file'}`);
      // Once the guard marks the file clean, the same call posts the course to
      // the channel. It is a no-op while the pack is still scanning.
      void this.publishCourseToChannel(course.slug).catch(() => undefined);
      const kb: KbButton[][] = [
        [{ text: '📥 Test download', callback_data: `dl:${course.id}` }],
        [{ text: '📚 Catalog', callback_data: 'courses' }, { text: '📊 Stats', callback_data: 'stats' }],
      ];
      return this.sendRich(
        chatId,
        `${this.brandHeader('File Linked')}\n\n` +
          `✅ <b>“${esc(course.title)}”</b> is now linked to ${sourceName}.\n\n` +
          `📦 <b>${esc(doc.file_name ?? 'file')}</b>${doc.file_size ? ` · ${(doc.file_size / 1024 / 1024).toFixed(1)} MB` : ''}\n` +
          `🔑 <code>/download ${course.slug}</code>\n\n` +
          `Users can grab it from the bot or the <a href="${APP_URL}/courses/${course.slug}">app</a>.`,
        threadId,
        kb,
      );
    }
    if (reply && !url) {
      return this.sendText(chatId, 'The message you replied to does not contain a file (ZIP/video/audio). Reply to the file message itself.', threadId);
    }

    // Mode 2: no file cached yet — guide the admin clearly.
    if (!url) {
      await this.logActivity(fromId ?? null, chatId, 'link', `no file for ${slug} — guided admin`);
      return this.sendRich(
        chatId,
        `${this.brandHeader('Link a File')}\n\n` +
          `📭 I don't have a file for <code>${esc(slug)}</code> yet.\n\n` +
          `${DIV}\n<b>✅ No membership needed</b>\n` +
          `1️⃣ <b>Forward the course ZIP to me here</b>\n` +
          `2️⃣ Send <code>/link ${slug}</code>\n\n` +
          `<b>Or point me at a message</b> — I must be in that chat:\n` +
          `• <b>Reply</b> to the ZIP in the group with <code>/link ${slug}</code>\n` +
          `• <code>/link &lt;t.me link&gt; ${slug}</code> — needs <b>@${BOT_USERNAME}</b> in that group (admin if it's a channel)\n\n` +
          `⚠️ Send the <b>ZIP</b>, not a cover image — I ignore images here so a banner can't become the download.`,
        threadId,
      );
    }
    const parsed = parseTelegramLink(url);
    if (!parsed) return this.sendText(chatId, 'Could not parse that t.me link. It should look like https://t.me/group/2/41', threadId);

    const res = await this.attachFromMessageLink(course.id, url, chatId);
    if (!res.ok) {
      if (res.code === 'unresolved') {
        return this.sendText(chatId, `Could not resolve the group: ${res.detail}`, threadId);
      }
      if (res.code === 'nofile') {
        return this.sendText(chatId, 'That message does not contain a file (document/video/audio). Attach a ZIP or video and try again.', threadId);
      }
      return this.sendRich(
        chatId,
        `${this.brandHeader('Link a File')}\n\n` +
          `❌ I can't read message <b>${parsed.messageId}</b> in that chat.\n` +
          `<i>${esc(res.detail ?? 'not found')}</i>\n\n` +
          `${DIV}\n` +
          `<b>Linking by t.me link needs me to be in that chat.</b>\n` +
          `• Group → add <b>@${BOT_USERNAME}</b> as a member\n` +
          `• Channel → add <b>@${BOT_USERNAME}</b> as an <b>admin</b>\n\n` +
          `<b>No membership needed — do this instead:</b>\n` +
          `1️⃣ Forward the ZIP straight to me here\n` +
          `2️⃣ Send <code>/link ${esc(course.slug)}</code>\n\n` +
          `That works for any file you can open, wherever it lives.`,
        threadId,
      );
    }
    void this.publishCourseToChannel(course.slug).catch(() => undefined);
    return this.sendRich(
      chatId,
      `${this.brandHeader('File Linked')}\n\n` +
        `✅ <b>“${esc(course.title)}”</b> is now linked.\n` +
        `📦 <b>${esc(res.fileName ?? 'file')}</b>${res.fileSizeMb ? ` · ${res.fileSizeMb.toFixed(1)} MB` : ''}\n` +
        `🔑 <code>/download ${course.slug}</code>\n\n` +
        `Users can grab it from the bot or the <a href="${APP_URL}/courses/${course.slug}">app</a>.`,
      threadId,
      [[{ text: '📥 Test download', callback_data: `dl:${course.id}` }]],
    );
  }

  /**
   * Attach the file sitting at a t.me message link to a course.
   *
   * Shared by `/link` and the web admin. The Bot API has no "read a message by
   * id" method — `getMessage` does not exist and 404s exactly like a misspelled
   * method would. The only way for a bot to inspect an existing message is to
   * forward it to a chat it can post in, read the file off the copy, then delete
   * the copy. That scratch chat is `viaChatId`: the admin's own DM with the bot.
   * It needs the bot to be a MEMBER of the source chat (admin for channels);
   * otherwise Telegram answers "message to forward not found".
   */
  async attachFromMessageLink(courseId: string, url: string, viaChatId: number): Promise<AttachResult> {
    const parsed = parseTelegramLink(url);
    if (!parsed) return { ok: false, code: 'unparsable' };
    try {
      const chatRes = parsed.chatUsername
        ? await this.api('getChat', { chat_id: `@${parsed.chatUsername}` })
        : await this.api('getChat', { chat_id: parsed.chatId });
      const chatJson = (await chatRes.json()) as { ok: boolean; result?: { id: number; username?: string }; description?: string };
      if (!chatJson.ok || !chatJson.result) {
        return { ok: false, code: 'unresolved', detail: chatJson.description ?? 'unknown chat' };
      }
      const groupChatId = chatJson.result.id;

      const fwdRes = await this.api('forwardMessage', {
        chat_id: viaChatId,
        from_chat_id: groupChatId,
        message_id: parsed.messageId,
        disable_notification: true,
      });
      const msgJson = (await fwdRes.json()) as TelegramMessage;
      if (!msgJson.ok || !msgJson.result) {
        return { ok: false, code: 'unreachable', detail: msgJson.description ?? 'not found' };
      }
      const m = msgJson.result;
      // clean up the temporary copy — the admin doesn't need to see it
      if (m.message_id) await this.deleteMessage(viaChatId, m.message_id);
      const doc = m.document ?? m.video ?? m.audio;
      if (!doc) return { ok: false, code: 'nofile' };

      const saved = await this.saveLink({
        courseId,
        chatId: BigInt(groupChatId),
        chatUsername: parsed.chatUsername ?? chatJson.result.username ?? null,
        messageThreadId: parsed.messageThreadId ? BigInt(parsed.messageThreadId) : null,
        fileMessageId: BigInt(parsed.messageId),
        fileId: doc.file_id,
        fileName: doc.file_name ?? null,
        fileSizeMb: doc.file_size == null ? null : mbFromBytes(doc.file_size),
        caption: m.caption ?? null,
      });
      return {
        ok: true,
        created: saved.created,
        fileName: doc.file_name ?? null,
        fileSizeMb: doc.file_size == null ? null : mbFromBytes(doc.file_size),
      };
    } catch (err) {
      this.logger.error(`link failed: ${(err as Error).message}`);
      return { ok: false, code: 'unreachable', detail: (err as Error).message };
    }
  }

  /**
   * Import the picture or attachment at a t.me message link into Cloudinary.
   *
   * The admin console lets an operator paste a Telegram link instead of
   * uploading from disk. Bot API has no `getMessage`, so the message is
   * forwarded to the operator's DM, read, and deleted again. Images go through
   * the same QR-cleaning path as a direct upload; documents keep their bytes.
   */
  async importMediaFromMessageLink(
    url: string,
    viaChatId: number,
  ): Promise<
    | { ok: true; url: string; fileName: string | null; kind: string; bytes: number }
    | { ok: false; code: 'unparsable' | 'unresolved' | 'unreachable' | 'nofile' | 'too-large'; detail?: string }
  > {
    const parsed = parseTelegramLink(url);
    if (!parsed) return { ok: false, code: 'unparsable' };
    try {
      const chatRes = parsed.chatUsername
        ? await this.api('getChat', { chat_id: `@${parsed.chatUsername}` })
        : await this.api('getChat', { chat_id: parsed.chatId });
      const chatJson = (await chatRes.json()) as {
        ok: boolean;
        result?: { id: number; username?: string };
        description?: string;
      };
      if (!chatJson.ok || !chatJson.result) {
        return { ok: false, code: 'unresolved', detail: chatJson.description ?? 'unknown chat' };
      }

      const fwdRes = await this.api('forwardMessage', {
        chat_id: viaChatId,
        from_chat_id: chatJson.result.id,
        message_id: parsed.messageId,
        disable_notification: true,
      });
      const msgJson = (await fwdRes.json()) as TelegramMessage;
      if (!msgJson.ok || !msgJson.result) {
        return { ok: false, code: 'unreachable', detail: msgJson.description ?? 'not found' };
      }
      const m = msgJson.result;
      if (m.message_id) await this.deleteMessage(viaChatId, m.message_id);

      const photo = m.photo && m.photo.length > 0 ? m.photo[m.photo.length - 1] : undefined;
      const doc = m.document ?? m.video ?? m.audio;
      const fileId = photo?.file_id ?? doc?.file_id;
      if (!fileId) return { ok: false, code: 'nofile' };

      // Bot API getFile only serves files up to 20 MB. Check the declared size
      // first so a big video fails with a useful message instead of a 400.
      const declared = (photo?.file_size ?? doc?.file_size ?? 0) / 1024 / 1024;
      if (declared > 19.5) {
        return { ok: false, code: 'too-large', detail: `${declared.toFixed(1)} MB (Telegram's bot download ceiling is 20 MB)` };
      }

      const fileRes = await this.api('getFile', { file_id: fileId });
      const fileJson = (await fileRes.json()) as {
        ok: boolean;
        result?: { file_path?: string; file_size?: number };
        description?: string;
      };
      if (!fileJson.ok || !fileJson.result?.file_path) {
        return { ok: false, code: 'unreachable', detail: fileJson.description ?? 'no file path' };
      }
      const sizeMb = (fileJson.result.file_size ?? 0) / 1024 / 1024;
      if (sizeMb > 19.5) {
        return { ok: false, code: 'too-large', detail: `${sizeMb.toFixed(1)} MB (Telegram's bot download ceiling is 20 MB)` };
      }

      const bytesRes = await fetch(
        `https://api.telegram.org/file/bot${this.token}/${fileJson.result.file_path}`,
      );
      if (!bytesRes.ok) {
        return { ok: false, code: 'unreachable', detail: `download failed (${bytesRes.status})` };
      }
      const buffer = Buffer.from(new Uint8Array(await bytesRes.arrayBuffer()));
      const mime =
        doc?.mime_type ??
        bytesRes.headers.get('content-type') ??
        (photo ? 'image/jpeg' : 'application/octet-stream');
      const fileName = doc?.file_name ?? null;

      if (mime.startsWith('image/')) {
        const upload = await this.cloudinary.uploadBuffer(buffer, mime, 'covers', { textGuard: true });
        return { ok: true, url: upload.url, fileName, kind: 'image', bytes: buffer.length };
      }
      if (mime.startsWith('video/') || mime.startsWith('audio/')) {
        const upload = await this.cloudinary.uploadFile(
          buffer,
          mime,
          'syncourse/uploads',
          'video',
          fileName,
        );
        return { ok: true, url: upload.url, fileName, kind: mime.split('/')[0], bytes: buffer.length };
      }
      // Cloudinary's free raw bucket stops at 10 MB; Telegram's ceiling is 20.
      if (sizeMb > 9.5) {
        return { ok: false, code: 'too-large', detail: `${sizeMb.toFixed(1)} MB (document ceiling is 10 MB)` };
      }
      const upload = await this.cloudinary.uploadFile(
        buffer,
        mime,
        'syncourse/documents',
        'raw',
        fileName,
      );
      return { ok: true, url: upload.url, fileName, kind: 'file', bytes: buffer.length };
    } catch (err) {
      this.logger.error(`import media failed: ${(err as Error).message}`);
      return { ok: false, code: 'unreachable', detail: (err as Error).message };
    }
  }

  private async unlinkCourse(chatId: number, slug: string, threadId?: number | null) {
    if (!slug) return this.sendText(chatId, 'Usage: /unlink <course-slug>', threadId);
    const course = await this.prisma.course.findUnique({ where: { slug }, select: { id: true, title: true } });
    if (!course) {
      return this.sendRich(
        chatId,
        `${this.brandHeader('Unlink')}\n\n❌ Course <code>${esc(slug)}</code> not found.`,
        threadId,
      );
    }
    await this.prisma.telegramCourseLink.deleteMany({ where: { courseId: course.id } });
    await this.logActivity(null, chatId, 'link', `unlinked ${slug}`);
    return this.sendRich(
      chatId,
      `${this.brandHeader('Unlinked')}\n\n` +
        `🗑️ <b>“${esc(course.title)}”</b> — the Telegram file is no longer served.\n` +
        `Re-link anytime with <code>/link ${slug}</code>.`,
      threadId,
    );
  }

  /**
   * /newcourse Title | Instructor | Category | contentType | price | imageUrl
   * Creates a course that immediately appears on the site.
   */
  private async newCourse(chatId: number, arg: string, threadId?: number | null) {
    const parts = arg.split('|').map((p) => p.trim());
    const [title, instructor, category, contentType, price, imageUrl] = parts;
    if (!title || !instructor) {
      return this.sendRich(
        chatId,
        `${this.brandHeader('New Course')}\n\n` +
          `<b>Usage:</b>\n<code>/newcourse Title | Instructor | Category | type | price | image-url</code>\n\n` +
          `<b>Example:</b>\n<code>/newcourse Complete ML | Andrei Neagoie, Daniel Bourke | Data Science | course | 64.99 | https://…/cover.jpg</code>\n\n` +
          `<i>Only Title and Instructor are required — list co-teachers separated by commas. Type: course | mini-course — cheat-sheets and roadmaps are Resources, added under Admin → Resources.</i>`,
        threadId,
      );
    }
    try {
      const lecturerIds = await this.upsertLecturers(instructor);
      const level = await this.prisma.level.findFirst({ where: { name: 'Beginner' } });
      const slug = await this.uniqueCourseSlug(slugify(title));
      const categoryRow = category
        ? await this.prisma.category.upsert({
            where: { slug: slugify(category) },
            update: {},
            create: { name: category, slug: slugify(category), icon: '📚' },
          })
        : null;
      const course = await this.prisma.course.create({
        data: {
          title,
          slug,
          description: `Learn ${title} — brought to you by Syncourse. Start learning today.`,
          lecturerId: lecturerIds[0] ?? null,
          lecturers: { create: lecturerIds.map((lecturerId, i) => ({ lecturerId, orderIndex: i })) },
          levelId: level?.id ?? null,
          contentType: courseType(contentType),
          price: price ? Number(price) : null,
          originalPrice: price ? Number(price) : null,
          thumbnailUrl: imageUrl || null,
          ...(categoryRow
            ? { categories: { create: [{ categoryId: categoryRow.id }] } }
            : {}),
        },
      });
      await this.logActivity(null, chatId, 'course', `created ${slug}`);
      return this.sendRich(
        chatId,
        `${this.brandHeader('Course Created')}\n\n` +
          `✅ <b>“${esc(course.title)}”</b> is live on the site!\n\n` +
          `👨‍🏫 ${esc(instructor)}${category ? ` · 🏷️ ${esc(category)}` : ''}${price ? ` · 💵 $${price}` : ''}\n` +
          `🔗 <a href="${APP_URL}/courses/${course.slug}">Open the course →</a>\n\n` +
          `<b>Next:</b> attach the file — reply to the ZIP with:\n<code>/link ${course.slug}</code>`,
        threadId,
        [[{ text: '🔗 Link a file', callback_data: `link:${course.id}` }], [{ text: '📊 Stats', callback_data: 'stats' }]],
      );
    } catch (err) {
      this.logger.error(`newCourse failed: ${(err as Error).message}`);
      return this.sendText(chatId, 'Could not create the course — check the format and try again.', threadId);
    }
  }

  private async broadcast(chatId: number, text: string, threadId?: number | null) {
    if (!text) return this.sendText(chatId, 'Usage: /broadcast <message text>', threadId);
    const { sent, total } = await this.broadcastToLinkedUsers(text);
    return this.sendRich(
      chatId,
      `${this.brandHeader('Broadcast')}\n\n` +
        `📢 Sent to <b>${sent}/${total}</b> linked users.\n\n` +
        `${esc(text.slice(0, 120))}${text.length > 120 ? '…' : ''}`,
      threadId,
    );
  }

  /** /stats — admin platform dashboard. */
  private async sendStats(chatId: number, threadId?: number | null, editMessageId?: number, userId?: number) {
    const [courses, users, links, downloads, lessons, reviews, courseStatus, mediaStatus, lastScan] =
      await Promise.all([
        this.prisma.course.count({ where: { deletedAt: null } }),
        this.prisma.user.count(),
        this.prisma.telegramCourseLink.count({ where: HAS_BYTES_WHERE }),
        this.prisma.downloadEvent.count(),
        this.prisma.lesson.count(),
        this.prisma.review.count(),
        this.prisma.telegramCourseLink.groupBy({ by: ['scanStatus'], _count: { _all: true } }),
        this.prisma.resourceMedia.groupBy({ by: ['scanStatus'], _count: { _all: true } }),
        this.prisma.telegramCourseLink.aggregate({ _max: { scannedAt: true } }),
      ]);
    // The cleaning queue is the part of the pipeline an operator cannot see
    // from the catalogue. Show whether it is moving, empty, or stuck.
    const tally = (
      rows: Array<{ scanStatus: string; _count: { _all: number } }>,
      key: string,
    ) => rows.find((r) => r.scanStatus === key)?._count._all ?? 0;
    const pending = tally(courseStatus, 'pending') + tally(mediaStatus, 'pending');
    const processing = tally(courseStatus, 'processing') + tally(mediaStatus, 'processing');
    const failed = tally(courseStatus, 'failed') + tally(mediaStatus, 'failed');
    const tooLarge = tally(courseStatus, 'too-large') + tally(mediaStatus, 'too-large');
    const waiting = pending + tooLarge + failed;
    const lastAt = lastScan._max.scannedAt;
    const sinceMin = lastAt ? Math.floor((Date.now() - lastAt.getTime()) / 60_000) : null;
    const workerLine =
      waiting === 0 && processing === 0
        ? '⚪ idle — queue empty'
        : processing > 0 || (sinceMin !== null && sinceMin <= 20)
          ? `🟢 working — ${pending + tooLarge} queued, ${processing} processing${failed ? `, ${failed} retrying` : ''}`
          : `🔴 failed/stalled — ${waiting} waiting${sinceMin === null ? ' for its first run' : `, last finished ${sinceMin} min ago`}`;
    // distinct courses — a 35-part import would otherwise fill this with one title
    const recentCourses = await this.prisma.course.findMany({
      where: { deletedAt: null, ...HAS_FILES_WHERE },
      select: {
        title: true,
        slug: true,
        _count: { select: { telegramFiles: { where: HAS_BYTES_WHERE } } },
      },
      orderBy: { updatedAt: 'desc' },
      take: 5,
    });
    const recent = recentCourses.length
      ? recentCourses
          .map(
            (c) =>
              `• <b>${esc(c.title)}</b>${c._count.telegramFiles > 1 ? ` <i>(${c._count.telegramFiles} files)</i>` : ''} — <code>/download ${c.slug}</code>`,
          )
          .join('\n')
      : '• <i>No files linked yet.</i>';
    const html =
      `${this.brandHeader('Platform Dashboard')}\n\n` +
      `📚 <b>${courses}</b> courses\n` +
      `👥 <b>${users}</b> users\n` +
      `📦 <b>${links}</b> files linked\n` +
      `⬇️ <b>${downloads}</b> bot downloads\n` +
      `🎬 <b>${lessons}</b> lessons\n` +
      `⭐ <b>${reviews}</b> reviews\n` +
      `🛠 <b>Worker:</b> ${workerLine}\n` +
      `${DIV}\n` +
      `<b>Recently linked:</b>\n${recent}\n` +
      `${DIV}\n` +
      `🔗 <a href="${APP_URL}/admin">Open the admin console →</a>`;
    const kb: KbButton[][] = [
      [{ text: '📚 Catalog', callback_data: 'courses' }, { text: '🏠 Home', callback_data: 'home' }],
    ];
    if (userId) {
      const nav = await this.navRowFor(userId);
      if (nav.length) kb.push(nav);
    }
    if (editMessageId) await this.editRich(chatId, editMessageId, html, kb);
    else await this.sendRich(chatId, html, threadId, kb);
  }

  // ---------------------------------------------------------------
  // Drafts proposed from the group
  // ---------------------------------------------------------------

  /**
   * Feed one group message to the watcher and, when it opens a draft, post the
   * review card in that topic. The card is the only output of the watcher;
   * files join the draft silently so a 20-part course does not fill the chat.
   */
  /**
   * Restrict what ordinary members can post in the group.
   *
   * Telegram enforces this itself, so a member cannot upload a pack even if the
   * bot is offline. Admins are exempt from default permissions, which keeps the
   * ingest workflow working. `locked=false` restores the usual chat.
   */
  private async setGroupLock(chatId: number, locked: boolean): Promise<string> {
    const media = !locked;
    try {
      const res = await this.api('setChatPermissions', {
        chat_id: chatId,
        permissions: {
          can_send_messages: true,
          can_send_audios: media,
          can_send_documents: media,
          can_send_photos: media,
          can_send_videos: media,
          can_send_video_notes: media,
          can_send_voice_notes: media,
          can_send_polls: media,
          can_send_other_messages: media,
          can_add_web_page_previews: media,
          can_change_info: false,
          can_invite_users: !locked,
          can_pin_messages: false,
        },
      });
      const json = (await res.json()) as { ok: boolean; description?: string };
      if (!json.ok) return `Telegram refused: ${json.description ?? 'unknown error'}`;
      return locked
        ? 'Group locked: members can talk, but cannot post files, media, polls, invite links or pins.'
        : 'Group unlocked: members can post media and invite links again.';
    } catch (err) {
      return `Could not change permissions: ${(err as Error).message}`;
    }
  }

  /** Tell every configured operator about something that needs a human. */
  private async alertAdmins(text: string) {
    const ids = (process.env.TELEGRAM_ADMIN_IDS || '')
      .split(',')
      .map((value) => Number(value.trim()))
      .filter((value) => Number.isFinite(value) && value > 0);
    for (const id of ids) await this.sendText(id, text);
  }

  /**
   * A new request to join the community group.
   *
   * The bot approves it, sends the rules in a DM when the reader has started
   * the bot, and tells the operator. Approving automatically is deliberate: a
   * request queue nobody watches is a dead end, and the real leak controls are
   * the file/link moderation below, not a manual click.
   */
  private async handleJoinRequest(request: NonNullable<TelegramUpdate['chat_join_request']>) {
    const name = request.from.username
      ? `@${request.from.username}`
      : request.from.first_name || String(request.from.id);
    try {
      await this.api('approveChatJoinRequest', {
        chat_id: request.chat.id,
        user_id: request.from.id,
      });
    } catch (err) {
      this.logger.warn(`approveChatJoinRequest failed: ${(err as Error).message}`);
    }
    await this.sendText(
      request.from.id,
      `Welcome to ${request.chat.title ?? 'the Syncourse community'}.\n\n` +
        'House rules:\n' +
        '• Courses and files are delivered by this bot in a direct chat — never post a pack in the group.\n' +
        '• Invite links and ads for other channels are removed automatically.\n' +
        '• Reply to a message with /report to bring a moderator in.\n\n' +
        'Ask for any course with /search or /courses.',
    );
    await this.alertAdmins(
      `New group member\n\n${name} (id ${request.from.id}) joined ${request.chat.title ?? 'the group'}.`,
    );
  }

  /**
   * Keep the community group a discussion space, not a second catalogue.
   *
   * Admins still post packs to build drafts; everyone else may chat, but a file
   * or an invite link is removed and reported. Ordinary URLs are only reported,
   * because sharing an article is not the same as leaking a paid pack. Returns
   * true when the message was handled (deleted or reported) and must not also
   * feed the draft watcher.
   */
  private async moderateGroupMessage(msg: NonNullable<TelegramUpdate['message']>): Promise<boolean> {
    const group = msg.chat.type === 'group' || msg.chat.type === 'supergroup';
    if (!group) return false;
    const fromId = msg.from?.id;
    if (!fromId || msg.from?.is_bot) return false;
    if (await this.isAdmin(fromId)) return false;

    const text = `${msg.text ?? ''}\n${msg.caption ?? ''}`.trim();
    const doc = msg.document ?? msg.video ?? msg.audio;
    const invite = /(?:https?:\/\/)?(?:t(?:elegram)?\.me\/(?:\+|joinchat\/)|t\.me\/[A-Za-z0-9_]{4,})/i.test(text);
    const knownAd = /@(?:udempie|the_coding_space)\b/i.test(text);
    const forwardedFromChannel = msg.forward_origin?.type === 'channel';
    const who = msg.from?.username ? `@${msg.from.username}` : msg.from?.first_name ?? String(fromId);
    const where = msg.chat.title ?? 'the group';

    if (doc || invite || knownAd) {
      await this.deleteMessage(msg.chat.id, msg.message_id);
      const why = doc
        ? 'Files are delivered by the bot in a direct chat, not posted here.'
        : knownAd
          ? 'Ads for that channel are not allowed here.'
          : 'Invite links are not allowed here.';
      await this.sendText(msg.chat.id, `${who} — ${why} Ask @${BOT_USERNAME} for any course.`, msg.message_thread_id ?? null);
      await this.alertAdmins(
        `Group moderation\n\n${who} (id ${fromId}) posted ${
          doc ? `a file (${doc.file_name ?? 'unnamed'})` : 'a blocked link or ad'
        } in ${where}.\nDeleted message ${msg.message_id}.`,
      );
      return true;
    }

    if (forwardedFromChannel || /https?:\/\//i.test(text)) {
      // Our own channel captions end with a call-to-action link. Telegram
      // flattens the anchor to plain text when the post is copied into the
      // group, so quoting the caption would show "Browse every course →" as
      // dead text. Drop that line from the alert.
      const alertText = text
        .replace(/^.*🌐\s*Browse every course\s*→?\s*$/gim, '')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
      await this.alertAdmins(
        `Group link watch\n\n${who} (id ${fromId}) shared a link in ${where}:\n${alertText.slice(0, 400) || '(forwarded post)'}`,
      );
    }
    return false;
  }

  private async observeGroupMessage(msg: NonNullable<TelegramUpdate['message']>) {
    if (msg.forum_topic_created) return;
    // The channel and its discussion group are linked, so Telegram copies every
    // channel post into the group as an automatic forward. That copy carries the
    // same title and caption the bot just published; feeding it back to the
    // watcher created a duplicate "cheat-sheet" Resource (with only the course
    // banner) for every announcement. The channel post is already the source of
    // truth, so its group copy is never new material.
    if (msg.is_automatic_forward) return;
    const ownChannelId = (process.env.TELEGRAM_CHANNEL_ID ?? '').trim();
    if (
      ownChannelId &&
      ((msg.sender_chat && String(msg.sender_chat.id) === ownChannelId) ||
        (msg.forward_origin?.type === 'channel' &&
          msg.forward_origin.chat &&
          String(msg.forward_origin.chat.id) === ownChannelId))
    ) {
      return;
    }
    // Our own receipts, archive copies and pinned guides are bot-authored.
    // They are not user material; a couple of them repeat a course title and
    // used to be picked up as new posts.
    if (msg.from?.is_bot && msg.from.username === BOT_USERNAME) return;
    if (await this.moderateGroupMessage(msg)) return;
    const doc = msg.document ?? msg.video ?? msg.audio;
    const photo = msg.photo && msg.photo.length > 0 ? msg.photo[msg.photo.length - 1] : undefined;
    let result;
    try {
      result = await this.drafts.observe({
        messageId: msg.message_id,
        chat: msg.chat,
        threadId: msg.message_thread_id ?? null,
        from: msg.from
          ? {
              id: msg.from.id,
              username: msg.from.username ?? null,
              firstName: msg.from.first_name ?? null,
              isBot: msg.from.is_bot ?? false,
            }
          : null,
        text: msg.text ?? msg.caption ?? null,
        date: new Date(msg.date * 1000),
        file: doc
          ? {
              messageId: msg.message_id,
              fileId: doc.file_id,
              fileName: doc.file_name ?? `file-${msg.message_id}`,
              fileSize: doc.file_size ?? null,
              mimeType: (doc as { mime_type?: string }).mime_type ?? null,
            }
          : null,
        image: photo
          ? {
              messageId: msg.message_id,
              fileId: photo.file_id,
              caption: msg.caption ?? null,
            }
          : null,
        // An album is several messages; the id is what lets them become one post.
        mediaGroupId: msg.media_group_id ?? null,
      });
    } catch (err) {
      // A watcher failure must never break the bot's normal commands.
      this.logger.warn(`draft watcher failed: ${(err as Error).message}`);
      return;
    }

    if (result.action === 'published') {
      // Announce the pack in the public channel as soon as it is settled. The
      // publisher is a no-op while any file is still scanning, so this cannot
      // advertise a download the bot will hold back.
      if (result.courseSlug) {
        void this.publishCourseToChannel(result.courseSlug).catch(() => undefined);
      }
      // Files keep joining an auto-published draft; only announce the publish
      // once, and keep it short — the course page is the real confirmation.
      if (!result.payload.signals.includes('auto-published-notice')) {
        result.payload.signals.push('auto-published-notice');
        const html = this.publishedCard(result.payload, result.courseSlug);
        if (result.payload.cardMessageId) {
          // Turn the review card into the receipt, and drop its review buttons:
          // there is nothing left to approve or discard.
          await this.editRich(msg.chat.id, result.payload.cardMessageId, html, undefined, true);
        } else {
          // A resource published straight from its own post has a picture the
          // operator can recognise at a glance, so the receipt carries it. The
          // caption limit is Telegram's 1024; a longer card stays text.
          const photo =
            (result.payload.kind ?? 'course') === 'resource'
              ? await this.resourceReceiptPhoto(result.courseSlug)
              : null;
          const card =
            photo && html.length <= 1024
              ? await this.sendPhoto(msg.chat.id, photo, html, undefined, msg.message_thread_id ?? null)
              : null;
          if (!card) {
            const sent = await this.sendRich(msg.chat.id, html, msg.message_thread_id ?? null);
            if (sent) result.payload.cardMessageId = sent;
          }
          // A photo receipt is not recorded as the draft's card: a later ZIP
          // edits a card as text, and a media message has no text to edit. The
          // resource page stays the live count either way.
        }
        await this.drafts.rememberNotice(result.draftId, result.payload.cardMessageId ?? undefined);
      }
      return;
    }

    if (result.action === 'announcement' && result.created) {
      const card = await this.sendRich(
        msg.chat.id,
        this.draftCard(result.draftId, result.payload),
        msg.message_thread_id ?? null,
        this.draftKeyboard(result.draftId, 'pending'),
      );
      if (card) await this.drafts.rememberCard(result.draftId, card);
      return;
    }

    // A photo, an extra ZIP or a description continuation changes the card's
    // numbers; edit it in place rather than posting a new bubble for every part.
    if (
      (result.action === 'file' || result.action === 'image' || result.action === 'field') &&
      result.payload.cardMessageId
    ) {
      await this.editRich(
        msg.chat.id,
        result.payload.cardMessageId,
        this.draftCard(result.draftId, result.payload),
        this.draftKeyboard(result.draftId, 'pending'),
      );
    }
  }

  // ---------------------------------------------------------------
  // Self-post scanner
  // ---------------------------------------------------------------

  /**
   * Read the group's own bot posts and feed them to the watcher.
   *
   * Telegram does not deliver a bot the messages that bot posts. A course
   * published as @syncourse_bot therefore never reaches the webhook, and the
   * only Bot API way to read such a message afterwards is `forwardMessage`:
   * borrow it into a scratch chat, read the copy, delete it. That is what this
   * does, so the operator can post straight into the group instead of
   * forwarding everything to the bot by hand.
   *
   * The cursor advances only over messages that actually exist. A run stops
   * after a few consecutive "not found" answers and leaves the cursor at the
   * last real message, so a run never skips past a post that has not been
   * written yet. Messages from humans are left alone — the webhook already
   * saw them; only the bot's own copies are ingested here.
   */
  async scanOwnPosts(opts?: {
    from?: number;
    max?: number;
    topicId?: number | null;
    force?: boolean;
  }): Promise<{
    ok: boolean;
    status: string;
    chatId?: string;
    from?: number;
    cursor?: number;
    scanned?: number;
    ingested?: number;
    published?: number;
    skipped?: number;
    detail?: string;
    messages?: { id: number; action: string; title?: string }[];
  }> {
    if (!this.enabled) return { ok: false, status: 'disabled' };
    const chat = await this.scanChat();
    if (!chat) return { ok: false, status: 'no-chat', detail: 'no group known yet — post once or set TELEGRAM_SCAN_CHAT' };
    const scratch = await this.scanScratchChat();
    if (!scratch) return { ok: false, status: 'no-scratch', detail: 'no admin DM to borrow messages through' };
    if (scratch === chat.id) return { ok: false, status: 'bad-scratch', detail: 'scratch chat cannot be the group itself' };
    const botId = await this.botId();
    if (!botId) return { ok: false, status: 'no-bot', detail: 'getMe failed' };

    const now = new Date();
    const state = await this.prisma.telegramScanState.upsert({
      where: { chatId: BigInt(chat.id) },
      create: {
        chatId: BigInt(chat.id),
        lastMessageId: BigInt(Math.max(0, Math.floor(opts?.from ?? 0))),
        scratchChatId: BigInt(scratch),
      },
      update: { scratchChatId: BigInt(scratch) },
    });
    if (!opts?.force && state.scanUntil && state.scanUntil > now) {
      return { ok: true, status: 'busy', chatId: String(chat.id) };
    }

    const base = opts?.from ?? Number(state.lastMessageId);
    const limit = Math.min(Math.max(opts?.max ?? 25, 1), 100);
    const topicId =
      opts?.topicId ??
      (state.topicId === null ? null : Number(state.topicId)) ??
      (process.env.TELEGRAM_SCAN_TOPIC ? Number(process.env.TELEGRAM_SCAN_TOPIC) : null);

    // Mute the scratch DM while the borrowed copies exist. The webhook sees
    // them as ordinary forwarded files and would otherwise cache them as if a
    // human had sent them.
    await this.prisma.telegramScanState
      .update({
        where: { chatId: BigInt(chat.id) },
        data: { scanUntil: new Date(Date.now() + 3 * 60 * 1000) },
      })
      .catch(() => undefined);

    let cursor = base;
    let misses = 0;
    let scanned = 0;
    let ingested = 0;
    let published = 0;
    const messages: { id: number; action: string; title?: string }[] = [];
    let detail: string | undefined;

    try {
      for (let step = 0; step < limit; step++) {
        const id = base + step + 1;
        const copy = await this.borrowMessage(scratch, chat.id, id);
        scanned++;
        if (!copy.ok) {
          const near = /not found|MESSAGE_ID_INVALID|can't be forwarded|cannot be forwarded|could not/i.test(
            copy.description ?? '',
          );
          if (near) {
            misses++;
            // Deleted posts leave gaps in the id sequence, so a miss is not the
            // end of the group. Keep walking; only a long empty stretch means
            // we have caught up with the newest message.
            if (misses >= 20) break;
            continue;
          }
          detail = copy.description;
          break;
        }

        misses = 0;
        const m = copy.message;
        // Always clean up before doing any work, so a slow draft cannot leave
        // the borrowed copy visible in the operator's DM.
        await this.deleteMessage(scratch, m.message_id);

        const origin = this.forwardOrigin(m);
        const own = Boolean(origin && origin.userId === botId);
        // The mirror reposts a source channel's content as its own bot account,
        // so most content in the group is authored by that bot, not by us.
        // Telegram never delivers a bot the messages of another bot either, so
        // the same borrow-and-read path has to carry both.
        const otherBot = Boolean(
          (origin && origin.isBot && origin.userId !== botId) ||
            (m.forward_from?.is_bot && m.forward_from.id !== botId),
        );
        // A forwarded channel post is content too; it may be the mirror falling
        // back to a server-side forward. The message-id check below keeps the
        // webhook's copy from being ingested twice.
        const fromChannel = Boolean(origin && (origin.type === 'channel' || origin.type === 'chat'));
        // A forward from our own channel is the linked group's copy of a post
        // the bot already published. Scanning it created a duplicate resource
        // for every channel announcement, so it is never ingested.
        const ownChannelId = (process.env.TELEGRAM_CHANNEL_ID ?? '').trim();
        const ownChannel = Boolean(
          ownChannelId && origin && origin.type === 'channel' && String(origin.userId) === ownChannelId,
        );
        const media = Boolean(m.document ?? m.video ?? m.audio ?? (m.photo && m.photo.length > 0));
        const body = (m.caption ?? m.text ?? '').trim();
        const card = this.isWatcherText(body);
        // Own posts are only interesting when they carry media (course posts and
        // their ZIPs). Another bot's text post can be the whole announcement.
        const readable = media || (!own && body.length > 0);
        if ((!own && !otherBot && !fromChannel) || ownChannel || !readable || card) {
          cursor = id;
          messages.push({ id, action: ownChannel ? 'channel-forward' : own ? (card ? 'card' : 'no-media') : 'not-mine' });
          continue;
        }

        // A human already fed the webhook this message (for example a forwarded
        // channel post); the scan exists for what the webhook cannot see.
        const already = await this.prisma.ingestDraft.findFirst({
          where: { chatId: BigInt(chat.id), messageIds: { has: BigInt(id) } },
          select: { id: true },
        });
        if (already) {
          cursor = id;
          messages.push({ id, action: 'known' });
          continue;
        }

        await this.observeGroupMessage({
          message_id: id,
          chat: {
            id: chat.id,
            type: 'supergroup',
            username: chat.username ?? undefined,
            title: chat.title ?? undefined,
          },
          message_thread_id: topicId ?? undefined,
          from: {
            id: origin?.userId ?? botId,
            is_bot: true,
            username: origin?.username ?? (own ? BOT_USERNAME : undefined),
            first_name: own ? 'Syncourse' : 'Mirror',
          },
          text: m.text,
          caption: m.caption,
          date: origin?.date ?? m.date,
          document: m.document,
          video: m.video,
          audio: m.audio,
          photo: m.photo,
          media_group_id: m.media_group_id,
        });

        const title = (m.caption ?? m.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);
        messages.push({ id, action: 'ingested', title });
        ingested++;
        cursor = id;
      }
    } finally {
      await this.prisma.telegramScanState
        .update({
          where: { chatId: BigInt(chat.id) },
          data: {
            lastMessageId: BigInt(Math.max(base, cursor)),
            scanUntil: null,
            ...(topicId ? { topicId: BigInt(topicId) } : {}),
          },
        })
        .catch(() => undefined);
    }

    return {
      ok: true,
      status: detail ? 'stopped' : 'ok',
      chatId: String(chat.id),
      from: base,
      cursor: Math.max(base, cursor),
      scanned,
      ingested,
      published,
      skipped: scanned - ingested,
      detail,
      messages,
    };
  }

  /** Borrow one group message into the scratch chat, or report why not. */
  private async borrowMessage(
    scratch: number,
    chatId: number,
    messageId: number,
  ): Promise<
    | { ok: true; message: NonNullable<TelegramMessage['result']> & TelegramForwardFields }
    | { ok: false; description: string }
  > {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await this.api('forwardMessage', {
          chat_id: scratch,
          from_chat_id: chatId,
          message_id: messageId,
          disable_notification: true,
        });
        const json = (await res.json()) as TelegramMessage & { result?: TelegramForwardFields };
        if (json.ok && json.result) return { ok: true, message: json.result };
        const description = json.description ?? 'forward failed';
        const wait = /retry after (\d+)/i.exec(description);
        if (wait && attempt === 0) {
          await sleep(Math.min(Number(wait[1]) || 1, 5) * 1000);
          continue;
        }
        return { ok: false, description };
      } catch (err) {
        if (attempt === 0) {
          await sleep(1000);
          continue;
        }
        return { ok: false, description: (err as Error).message };
      }
    }
    return { ok: false, description: 'retry exhausted' };
  }

  /** Who wrote the original message a forward points back to. */
  private forwardOrigin(m: TelegramForwardFields): {
    userId: number | null;
    date: number | null;
    isBot: boolean;
    username?: string;
    type: 'user' | 'chat' | 'channel' | 'hidden_user' | null;
  } | null {
    const origin = m.forward_origin;
    if (origin) {
      const date = typeof origin.date === 'number' ? origin.date : null;
      if (origin.type === 'user') {
        return {
          userId: origin.sender_user?.id ?? null,
          date,
          isBot: origin.sender_user?.is_bot ?? false,
          username: origin.sender_user?.username,
          type: 'user',
        };
      }
      if (origin.type === 'chat') return { userId: origin.sender_chat?.id ?? null, date, isBot: false, type: 'chat' };
      if (origin.type === 'channel') return { userId: origin.chat?.id ?? null, date, isBot: false, type: 'channel' };
      return { userId: null, date, isBot: false, type: 'hidden_user' };
    }
    if (m.forward_from) {
      return {
        userId: m.forward_from.id,
        date: typeof m.forward_date === 'number' ? m.forward_date : null,
        isBot: m.forward_from.is_bot ?? false,
        username: m.forward_from.username,
        type: 'user',
      };
    }
    return null;
  }

  private isWatcherText(text: string | null): boolean {
    return /\b(?:course|resource)\s+published\b|\bnew\s+(?:course|resource)\s+draft\b|approve[\s\S]{0,120}discard/i.test(
      text ?? '',
    );
  }

  private async botId(): Promise<number | null> {
    if (this.cachedBotId) return this.cachedBotId;
    try {
      const res = await this.api('getMe');
      const json = (await res.json()) as { ok: boolean; result?: { id: number } };
      if (json.ok && json.result) this.cachedBotId = json.result.id;
    } catch {
      /* no network */
    }
    return this.cachedBotId;
  }

  /** The group the watcher watches: an explicit setting, else the newest draft. */
  private async scanChat(): Promise<{ id: number; username: string | null; title: string | null } | null> {
    const configured = (process.env.TELEGRAM_SCAN_CHAT ?? '').trim();
    if (configured) {
      const ref = /^-?\d+$/.test(configured) ? Number(configured) : configured;
      const chat = await this.getChatRef(ref);
      if (chat) return chat;
    }
    const row = await this.prisma.ingestDraft
      .findFirst({
        where: { chatId: { lt: 0 } },
        orderBy: { createdAt: 'desc' },
        select: { chatId: true, chatUsername: true },
      })
      .catch(() => null);
    if (row) {
      const chat = await this.getChatRef(Number(row.chatId));
      if (chat) return chat;
      return { id: Number(row.chatId), username: row.chatUsername ?? null, title: null };
    }
    return null;
  }

  private async getChatRef(ref: number | string) {
    try {
      const res = await this.api('getChat', { chat_id: ref });
      const json = (await res.json()) as {
        ok: boolean;
        result?: { id: number; username?: string; title?: string; type?: string };
      };
      if (!json.ok || !json.result) return null;
      return {
        id: json.result.id,
        username: json.result.username ?? null,
        title: json.result.title ?? null,
        type: json.result.type ?? null,
      };
    } catch {
      return null;
    }
  }

  /** A DM the bot can post to: an explicit setting, else a staff account the bot
   *  can actually reach. `User.telegramId` alone is not enough — a staff row may
   *  hold an id from a different bot, and forwarding to it silently fails. */
  private async scanScratchChat(): Promise<number | null> {
    const configured = (process.env.TELEGRAM_SCAN_SCRATCH_CHAT ?? '').trim();
    if (/^-?\d+$/.test(configured)) return Number(configured);

    const admins = (process.env.TELEGRAM_ADMIN_IDS ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter((s) => /^\d+$/.test(s))
      .map(Number);
    const staff = await this.prisma.user
      .findMany({
        where: { isStaff: true, telegramId: { not: null } },
        orderBy: { createdAt: 'desc' },
        take: 8,
        select: { telegramId: true },
      })
      .catch(() => []);
    const candidates = [
      ...admins,
      ...staff.map((u) => (u.telegramId ? Number(u.telegramId) : 0)).filter(Boolean),
    ];
    for (const id of [...new Set(candidates)]) {
      const chat = await this.getChatRef(id);
      if (chat && (chat as { type?: string }).type === 'private') return id;
    }
    return candidates[0] ?? null;
  }

  /** Keep the scanner's topic in step with real traffic. Never creates a row:
   *  a row with no cursor would make the first scan walk from message 1. */
  private async rememberScanTopic(chatId: number, threadId: number): Promise<void> {
    await this.prisma.telegramScanState
      .updateMany({ where: { chatId: BigInt(chatId) }, data: { topicId: BigInt(threadId) } })
      .catch(() => undefined);
  }

  /**
   * The picture a published resource should show on its receipt.
   *
   * A resource can arrive as an album whose first frame became the cover, or as
   * a body-only note with pictures in `media`. Prefer the cover because it is
   * what the resource page and the catalogue card use, then fall back to the
   * first stored image. Null means the receipt stays a text card.
   */
  private async resourceReceiptPhoto(slug: string | null): Promise<string | null> {
    if (!slug) return null;
    try {
      const row = await this.prisma.resource.findUnique({
        where: { slug },
        select: {
          coverUrl: true,
          media: {
            where: { kind: 'image', url: { not: null } },
            orderBy: { orderIndex: 'asc' },
            take: 1,
            select: { url: true },
          },
        },
      });
      return row?.coverUrl ?? row?.media[0]?.url ?? null;
    } catch {
      return null;
    }
  }

  /** What the review card becomes once the draft published itself. */
  private publishedCard(payload: DraftPayload, slug: string | null): string {
    const a = payload.announcement;
    const f = payload.fields ?? {};
    const files = payload.files ?? [];
    const images = payload.images ?? [];
    const who = (f.lecturerNames ?? a.lecturerNames ?? []).join(', ');
    const isResource = (payload.kind ?? 'course') === 'resource';
    const totalMb = files.reduce((n, file) => n + (file.fileSizeMb ?? 0), 0);
    const photoPart =
      isResource && images.length > 0
        ? `🖼️ ${images.length} photo${images.length === 1 ? '' : 's'}${files.length ? ' · ' : ''}`
        : '';
    return (
      `${DIV}\n✅ <b>${isResource ? 'RESOURCE PUBLISHED' : 'COURSE PUBLISHED'}</b> <i>· automatically</i>\n${DIV}\n\n` +
      `<b>${esc(f.title ?? a.title)}</b>\n` +
      (who ? `👤 ${esc(who)}\n` : '') +
      photoPart +
      (files.length > 0
        ? `📎 ${files.length} file${files.length === 1 ? '' : 's'}` +
          (totalMb > 0
            ? ` · ${totalMb >= 1024 ? `${(totalMb / 1024).toFixed(1)} GB` : `${Math.round(totalMb)} MB`}`
            : '')
        : '') +
      `\n` +
      (slug
        ? `🔗 <a href="${APP_URL}/${isResource ? 'resources' : 'courses'}/${slug}">Open ${isResource ? 'the resource' : 'the course'} →</a>\n`
        : '') +
      `\n<i>Title, ${isResource ? 'body' : 'lecturer, description'} ${files.length ? 'and files were' : 'were'} all present, so it skipped the queue.</i>\n` +
      (isResource
        ? `Files and photos posted in this topic keep joining it for 12 hours.`
        : `ZIPs posted in this topic keep joining it for 12 hours.`) +
      `\n<code>${payload.announcement.slug}</code>`
    );
  }

  /** The review card — every number here comes from the parsed post. */
  private draftCard(draftId: string, payload: DraftPayload): string {
    const a = payload.announcement;
    const files = payload.files ?? [];
    const images = payload.images ?? [];
    const f = payload.fields ?? {};
    const isResource = (payload.kind ?? 'course') === 'resource';
    const totalMb = files.reduce((n, f) => n + (f.fileSizeMb ?? 0), 0);
    const hours = a.durationMin
      ? a.durationMin >= 60
        ? `⏱ ${Math.floor(a.durationMin / 60)}h${a.durationMin % 60 ? ` ${a.durationMin % 60}m` : ''}`
        : `⏱ ${a.durationMin}m`
      : null;
    const lessons = a.lessonCount ? `📦 ${a.lessonCount}` : null;
    const price = a.originalPrice !== null ? `💰 $${a.originalPrice}` : null;
    const kind = isResource ? `📄 ${f.resourceType ?? 'note'}` : null;
    const meta = [kind, hours, lessons, price].filter(Boolean).join(' · ');
    const tags = (f.tags ?? a.hashtags ?? []).slice(0, 6).map((t) => `#${t}`).join(' ');
    const who = (f.lecturerNames ?? a.lecturerNames ?? []).join(', ');
    const exists = payload.signals.includes('course-exists');
    const galleryCount = images.filter((i) => i.role === 'gallery').length;

    const imageBadges = [
      images.some((i) => i.role === 'cover') ? '🖼️ cover' : null,
      galleryCount > 0 ? `🖼️ ${galleryCount} photo${galleryCount === 1 ? '' : 's'}` : null,
      images.some((i) => i.role === 'lecturer') ? '👤 lecturer photo' : null,
      images.some((i) => i.role === 'organization') ? '🏛️ logo' : null,
    ].filter(Boolean);

    const missing = autoPublishBlockers(payload);
    const blockReason =
      missing.length > 0
        ? `\n⏳ Waiting for: <b>${missing.map(missingLabel).join(', ')}</b> — tap a field below to fill it, or just keep posting.`
        : `\n✅ Every required field is present — this will publish on its own unless auto-publish is off.`;

    return (
      `${DIV}\n${isResource ? '📄 <b>NEW RESOURCE DRAFT</b>' : '📥 <b>NEW COURSE DRAFT</b>'} <i>· review</i>\n${DIV}\n\n` +
      `<b>${esc(f.title ?? a.title)}</b>\n` +
      (f.organizationName ? `🏛️ ${esc(f.organizationName)}\n` : '') +
      (who ? `👤 ${esc(who)}\n` : '') +
      (meta ? `${meta}\n` : '') +
      (tags ? `${esc(tags)}\n` : '') +
      (imageBadges.length ? `${imageBadges.join(' · ')}\n` : '') +
      (isResource
        ? `\n🖼️ <b>${images.length}</b> photo${images.length === 1 ? '' : 's'} · 📎 <b>${files.length}</b> file${files.length === 1 ? '' : 's'}` +
          (totalMb > 0 ? ` · ${totalMb >= 1024 ? `${(totalMb / 1024).toFixed(1)} GB` : `${Math.round(totalMb)} MB`}` : '')
        : `\n📎 <b>${files.length}</b> file${files.length === 1 ? '' : 's'}` +
          (totalMb > 0 ? ` · ${totalMb >= 1024 ? `${(totalMb / 1024).toFixed(1)} GB` : `${Math.round(totalMb)} MB`}` : '')) +
      `\n🎯 confidence <b>${Math.round(payload.confidence * 100)}%</b> <i>(${esc(payload.signals.filter((s) => s !== 'auto-published-notice').join(', ') || 'none')})</i>\n` +
      (exists ? `\n⚠️ A course with this title already exists — publishing adds the new files to it.\n` : '') +
      blockReason +
      `\n\n${DIV}\n${isResource ? 'Files and photos posted here become its attachments.' : 'ZIPs posted in this topic are attached automatically.'}\n` +
      `Nothing is published until the fields are complete.\n` +
      `<code>${draftId.slice(0, 8)}</code>`
    );
  }

  private draftKeyboard(draftId: string, status: string): KbButton[][] | undefined {
    if (status !== 'pending') return undefined;
    return [
      [
        { text: '✅ Publish', callback_data: `dr:ok:${draftId}` },
        { text: '🗑 Discard', callback_data: `dr:no:${draftId}` },
      ],
      [{ text: '✏️ Fix a field', callback_data: `dre:${draftId}` }],
    ];
  }

  /** The field picker behind "✏️ Fix a field". */
  private draftFieldKeyboard(draftId: string): KbButton[][] {
    return [
      [
        { text: '📝 Title', callback_data: `drf:${draftId}:title` },
        { text: '👤 Lecturer', callback_data: `drf:${draftId}:lecturerNames` },
      ],
      [
        { text: '📄 Description', callback_data: `drf:${draftId}:description` },
        { text: '🏛️ Organisation', callback_data: `drf:${draftId}:organizationName` },
      ],
      [
        { text: '🏷️ Category', callback_data: `drf:${draftId}:categorySlugs` },
        { text: '🔰 Level', callback_data: `drf:${draftId}:levelName` },
      ],
      [
        { text: '💵 Price', callback_data: `drf:${draftId}:price` },
        { text: '📦 Type', callback_data: `drf:${draftId}:contentType` },
      ],
      [
        { text: '🖼️ Cover photo', callback_data: `drf:${draftId}:coverImage` },
        { text: '👤 Lecturer photo', callback_data: `drf:${draftId}:lecturerImage` },
      ],
      [
        { text: '🏛️ Org logo', callback_data: `drf:${draftId}:organizationLogo` },
        { text: '🔙 Back to draft', callback_data: `drb:${draftId}` },
      ],
    ];
  }

  private async sendDraftFieldPicker(
    chatId: number,
    draftId: string,
    threadId?: number | null,
    editMessageId?: number,
  ) {
    let payload: DraftPayload;
    try {
      const draft = await this.drafts.get(draftId);
      payload = draft.payload as unknown as DraftPayload;
    } catch (err) {
      await this.sendText(chatId, `❌ ${(err as Error).message}`, threadId);
      return;
    }
    const f = payload.fields ?? {};
    const html =
      `${DIV}\n✏️ <b>FIX A FIELD</b>\n${DIV}\n\n` +
      `Tap what is wrong, then send the correct value.\n` +
      `For a photo, tap <b>Cover photo</b> or <b>Lecturer photo</b> and send the image next.\n\n` +
      `${DIV}\n` +
      `📝 ${esc(f.title ?? payload.announcement.title)}\n` +
      `👤 ${esc((f.lecturerNames ?? payload.announcement.lecturerNames ?? []).join(', ') || '—')}\n` +
      `🏛️ ${esc(f.organizationName ?? '—')}\n` +
      `🏷️ ${esc((f.categorySlugs ?? payload.categorySlugs ?? []).join(', ') || '—')}\n` +
      `🔰 ${esc(f.levelName ?? '—')} · 💵 ${f.price === null ? 'Free' : f.price !== undefined ? `$${f.price}` : payload.announcement.originalPrice !== null ? `$${payload.announcement.originalPrice}` : 'Free'}\n` +
      `📦 ${esc(f.contentType ?? 'course')}`;
    if (editMessageId) await this.editRich(chatId, editMessageId, html, this.draftFieldKeyboard(draftId));
    else await this.sendRich(chatId, html, threadId, this.draftFieldKeyboard(draftId));
  }

  /** Redraw the stored review card after a field edit. */
  private async refreshDraftCard(chatId: number, draftId: string, threadId?: number | null) {
    const draft = await this.drafts.get(draftId);
    const payload = draft.payload as unknown as DraftPayload;
    if (payload.cardMessageId) {
      await this.editRich(
        chatId,
        payload.cardMessageId,
        this.draftCard(draftId, payload),
        this.draftKeyboard(draftId, draft.status),
      );
    } else {
      const card = await this.sendRich(
        chatId,
        this.draftCard(draftId, payload),
        threadId,
        this.draftKeyboard(draftId, draft.status),
      );
      if (card) await this.drafts.rememberCard(draftId, card);
    }
  }

  /** Fields the review card can correct. Image fields expect a photo next. */
  private static readonly DRAFT_IMAGE_FIELDS = new Set(['coverImage', 'lecturerImage', 'organizationLogo']);

  private static readonly DRAFT_FIELD_PROMPTS: Record<string, string> = {
    title: 'Send the correct <b>title</b>.',
    lecturerNames: 'Send the <b>lecturer</b> name(s), comma-separated for co-teachers.',
    description: 'Send the <b>description</b> — a paragraph is fine.',
    organizationName: 'Send the <b>organisation</b> name (publisher, university or company).',
    categorySlugs: 'Send the <b>category</b> — a name or slug, e.g. <code>mobile-development</code>.',
    levelName: 'Send the <b>level</b> — Beginner, Intermediate, Advanced or All Levels.',
    contentType: 'Send the <b>type</b> — <code>course</code> or <code>mini-course</code>.',
    price: 'Send the <b>price</b> in USD, or <code>free</code>.',
    originalPrice: 'Send the <b>original price</b> in USD, or <code>free</code>.',
    tags: 'Send the <b>tags</b>, comma-separated.',
    language: 'Send the <b>language</b>, e.g. English.',
    coverImage: 'Send the <b>cover photo</b> now.',
    lecturerImage: "Send the <b>lecturer's photo</b> now.",
    organizationLogo: 'Send the <b>organisation logo</b> now.',
  };

  private async startDraftFieldEdit(
    chatId: number,
    userId: number,
    draftId: string,
    field: string,
    threadId?: number | null,
    editMessageId?: number,
  ) {
    const prompt = TelegramService.DRAFT_FIELD_PROMPTS[field];
    if (!prompt) {
      await this.sendText(chatId, 'That field cannot be edited from here. Use /drafts to review the draft.');
      return;
    }
    await this.clearWizard(userId);
    const wizard: CourseWizard = {
      kind: 'draftfield',
      step: 'value',
      data: { draftId, draftField: field },
      expiresAt: Date.now() + WIZARD_TTL_MS,
    };
    await this.saveWizard(userId, wizard);
    const html =
      `${DIV}\n✏️ <b>EDIT DRAFT</b>\n${DIV}\n\n` +
      `${prompt}\n\n` +
      `${DIV}\nSend <code>/cancel</code> to stop.`;
    const kb: KbButton[][] = [[{ text: '🔙 Back to draft', callback_data: `drx:${draftId}` }]];
    if (editMessageId) await this.editRich(chatId, editMessageId, html, kb);
    else await this.sendRich(chatId, html, threadId, kb);
  }

  private async applyDraftField(
    chatId: number,
    userId: number,
    threadId: number | null,
    wizard: CourseWizard,
    value: string,
  ) {
    const draftId = wizard.data.draftId;
    const field = wizard.data.draftField;
    if (!draftId || !field) {
      await this.clearWizard(userId);
      await this.sendText(chatId, 'That edit expired — open /drafts and try again.');
      return;
    }
    try {
      await this.drafts.updateField(draftId, field as never, value);
      await this.clearWizard(userId);
      await this.refreshDraftCard(chatId, draftId, threadId);
      await this.sendText(chatId, '✅ Updated. The card above now reflects the change.');
    } catch (err) {
      await this.sendText(chatId, `❌ ${(err as Error).message}`);
    }
  }

  private async applyDraftPhoto(
    chatId: number,
    userId: number,
    threadId: number | null,
    wizard: CourseWizard,
    fileId: string,
  ) {
    const draftId = wizard.data.draftId;
    const field = wizard.data.draftField;
    if (!draftId || !field) {
      await this.clearWizard(userId);
      return;
    }
    try {
      await this.drafts.updateField(draftId, field as never, fileId);
      await this.clearWizard(userId);
      await this.refreshDraftCard(chatId, draftId, threadId);
      await this.sendText(chatId, '✅ Photo updated. The card above now reflects the change.');
    } catch (err) {
      await this.sendText(chatId, `❌ ${(err as Error).message}`);
    }
  }

  /** `/drafts` — the pending queue, with one approval row per draft. */
  private async sendDraftList(chatId: number, threadId?: number | null, editMessageId?: number) {
    const [stats, rows] = await Promise.all([this.drafts.stats(), this.drafts.list('pending', 8)]);
    const header =
      `${this.brandHeader('Drafts')}\n\n` +
      `⏳ <b>${stats.pending}</b> pending · ✅ ${stats.approved} approved · 🗑 ${stats.discarded} discarded` +
      (stats.failed ? ` · ⚠️ ${stats.failed} failed` : '');

    if (rows.length === 0) {
      const html = `${header}\n\nNothing to review. Post a course in the group and I will draft it here.`;
      if (editMessageId) await this.editRich(chatId, editMessageId, html);
      else await this.sendRich(chatId, html, threadId);
      return;
    }

    const lines = rows.map((d, i) => {
      const p = d.payload as unknown as DraftPayload;
      const files = p?.files?.length ?? 0;
      return (
        `${i + 1}. <b>${esc(p?.announcement?.title ?? 'Untitled')}</b>\n` +
        `   ${files} file${files === 1 ? '' : 's'} · ${Math.round((p?.confidence ?? 0) * 100)}% · <code>${d.shortId}</code>`
      );
    });

    const keyboard: KbButton[][] = rows.map((d, i) => [
      { text: `✅ ${i + 1}`, callback_data: `dr:ok:${d.id}` },
      { text: `🗑 ${i + 1}`, callback_data: `dr:no:${d.id}` },
    ]);
    const html = `${header}\n\n${lines.join('\n\n')}\n\n${DIV}\nTap a number to approve or discard.`;
    if (editMessageId) await this.editRich(chatId, editMessageId, html, keyboard);
    else await this.sendRich(chatId, html, threadId, keyboard);
  }

  /** `/draft <id>` — the full card for one draft, including every file. */
  private async sendDraftDetail(chatId: number, arg: string, threadId?: number | null) {
    try {
      const draft = await this.drafts.get(arg);
      const payload = draft.payload as unknown as DraftPayload;
      const files = (payload?.files ?? [])
        .slice(0, 40)
        .map((f) => `• ${esc(f.fileName)}${f.fileSizeMb !== null ? ` <i>(${f.fileSizeMb} MB)</i>` : ''}`)
        .join('\n');
      const more = (payload?.files?.length ?? 0) > 40 ? `\n<i>…and ${payload.files.length - 40} more</i>` : '';
      const html =
        `${this.draftCard(draft.id, payload)}\n` +
        (files ? `\n<b>Files</b>\n${files}${more}\n` : '') +
        `\n<b>Categories</b> ${esc((payload?.categorySlugs ?? []).join(', ') || 'none matched')}`;
      await this.sendRich(chatId, html, threadId, this.draftKeyboard(draft.id, draft.status));
    } catch (err) {
      await this.sendText(chatId, `❌ ${(err as Error).message}`, threadId);
    }
  }

  /** Shared by the buttons and `/approve`, so both paths behave identically. */
  private async approveDraft(
    chatId: number,
    actorId: number,
    arg: string,
    threadId?: number | null,
    editMessageId?: number,
  ) {
    try {
      const r = await this.drafts.approve(arg, { telegramId: actorId });
      const slug = r.course?.slug ?? r.resource?.slug ?? '';
      if (r.course?.slug) {
        // The pack may still be scanning; the publisher refuses until it is
        // settled, and the guard worker calls the same method when it finishes.
        void this.publishCourseToChannel(r.course.slug).catch(() => undefined);
      }
      const isResource = Boolean(r.resource);
      const title = r.course?.title ?? r.resource?.title ?? 'Draft';
      const html =
        `${DIV}\n✅ <b>${isResource ? 'RESOURCE LIVE' : 'COURSE LIVE'}</b>\n${DIV}\n\n` +
        `<b>${esc(title)}</b>\n` +
        (r.alreadyApproved
          ? `Already published — ${isResource ? `${r.mediaAdded ?? 0} new attachment${r.mediaAdded === 1 ? '' : 's'}` : `${r.filesAdded} new file${r.filesAdded === 1 ? '' : 's'}`} added.`
          : isResource
            ? `${r.filesAdded} attachment${r.filesAdded === 1 ? '' : 's'} · published under Resources`
            : `${r.filesAdded} file${r.filesAdded === 1 ? '' : 's'} attached · ${r.modules} module${r.modules === 1 ? '' : 's'}`) +
        `\n\n${isResource ? '' : `<b>/download ${esc(slug)}</b>\n`}` +
        `<i>Tap below to open the published ${isResource ? 'resource' : 'course'}.</i>`;
      const kb: KbButton[][] = slug
        ? [
            isResource
              ? [{ text: '📄 Open resource', url: `${APP_URL}/resources/${slug}` }]
              : [{ text: '📚 Open course', callback_data: `course:${slug}` }],
            [{ text: '📥 Drafts', callback_data: 'drafts' }],
          ]
        : [[{ text: '📥 Drafts', callback_data: 'drafts' }]];
      if (editMessageId) await this.editRich(chatId, editMessageId, html, kb);
      else await this.sendRich(chatId, html, threadId, kb);
    } catch (err) {
      const message = `❌ Could not create the course: ${(err as Error).message}`;
      if (editMessageId) await this.editRich(chatId, editMessageId, message);
      else await this.sendText(chatId, message, threadId);
    }
  }

  private async discardDraft(chatId: number, arg: string, threadId?: number | null, editMessageId?: number) {
    try {
      await this.drafts.discard(arg);
      const html = `${DIV}\n🗑 <b>Draft discarded</b>\n${DIV}\n\nIt stays on record, so the same post will not be proposed again.`;
      if (editMessageId) await this.editRich(chatId, editMessageId, html);
      else await this.sendRich(chatId, html, threadId);
    } catch (err) {
      const message = `❌ ${(err as Error).message}`;
      if (editMessageId) await this.editRich(chatId, editMessageId, message);
      else await this.sendText(chatId, message, threadId);
    }
  }

  // ---------------------------------------------------------------
  // User-facing download flow
  // ---------------------------------------------------------------

  /** Send the course file (or forward it) to a chat — premium caption + actions. */
  private async sendCourseFile(chatId: number, slug: string, threadId?: number | null) {
    // The channel's Download button carries the cuid (Telegram truncates long
    // start payloads); older links may still carry a slug. Accept either.
    const course = await this.prisma.course.findFirst({
      where: { deletedAt: null, OR: [{ id: slug }, { slug }] },
      select: {
        id: true,
        title: true,
        slug: true,
        ratingAvg: true,
        price: true,
        isPremium: true,
        bannerUrl: true,
        thumbnailUrl: true,
      },
    });
    if (!course) return this.sendText(chatId, `Course “${slug}” not found. Try /courses.`);
    // Link first, then entitlement. An unlinked reader is told the one thing
    // that unlocks everything, instead of being sold Premium they cannot use.
    if (!(await this.ensureLinked(chatId, threadId))) return;
    // Gate before the picker, not after: showing the module list first and then
    // refusing the file is a bait-and-switch. deliverFiles re-checks as the
    // single choke point for every direct callback (dlp/dlm/dlall/linked file).
    if (course.isPremium) {
      const check = await this.courseAccessFor(chatId, course);
      if (!check.ok) {
        return check.reason === 'quota'
          ? this.denyQuotaDownload(chatId, course, threadId)
          : this.denyPremiumDownload(chatId, course.title, threadId);
      }
    }
    const modules = await this.courseModules(course.id);
    const fileCount = modules.reduce((n, m) => n + m.files.length, 0);
    if (fileCount === 0) {
      return this.sendRich(
        chatId,
        `${this.brandHeader('Download')}\n\n` +
          `📭 <b>“${esc(course.title)}”</b> has no Telegram file linked yet.\n` +
          `Try again later — the team adds files daily.`,
        threadId,
        [[{ text: '📚 All courses', callback_data: 'courses' }]],
      );
    }
    // A single ungrouped file (a plain /link) still goes straight out — no
    // point making someone tap a picker to choose from one option.
    if (fileCount === 1) {
      return this.deliverFiles(chatId, course, modules[0].files, threadId);
    }
    // One module, several parts: a module list of exactly one row was the bug
    // users hit — "Files · 3 parts" and "Send everything" were two buttons doing
    // the same thing. Skip straight to the part picker.
    if (modules.length === 1) {
      return this.sendModuleParts(chatId, course.id, 0, threadId);
    }
    // Multi-module course: offer a module per button rather than dumping several
    // GB into the chat unasked. A module with parts opens its part picker; a
    // one-file module has nothing to choose, so it sends on the first tap.
    const totalMb = modules.reduce((n, m) => n + m.sizeMb, 0);
    const kb: KbButton[][] = modules.map((m, i) => [
      {
        text: `${m.title ? m.title.slice(0, 36) : 'Files'} · ${m.files.length > 1 ? `${m.files.length} parts` : fmtSize(m.sizeMb)}`,
        callback_data: m.files.length > 1 ? `dlmp:${course.id}:${i}` : `dlm:${course.id}:${i}`,
      },
    ]);
    kb.push([{ text: `⬇️ Send everything (${fmtSize(totalMb)})`, callback_data: `dlall:${course.id}`, style: 'success' }]);
    kb.push([{ text: '📚 All courses', callback_data: 'courses' }, { text: '🏠 Home', callback_data: 'home' }]);
    const inside = this.manifestSummary(modules.flatMap((m) => m.files));
    return this.sendDownloadBanner(
      chatId,
      course,
      `${this.brandHeader('Download')}\n\n` +
        `🎴 <b>${esc(course.title)}</b>\n` +
        `${DIV}\n` +
        `📦 <b>${fileCount}</b> file${fileCount === 1 ? '' : 's'} · ${fmtSize(totalMb)} · ` +
        `<b>${modules.length}</b> module${modules.length === 1 ? '' : 's'}\n` +
        (inside ? `${inside}\n` : '') +
        `\nPick a module below, or grab the whole course at once.`,
      kb,
      threadId,
    );
  }

  /**
   * The parts of one module, one button each.
   *
   * A 283 MB course arriving unasked is worse than a second tap: mobile data,
   * a full Telegram cache, and no way to re-request just the part that failed.
   * So a multi-part module lists its parts and sends only what is chosen, with
   * "all parts" still one tap away.
   */
  private async sendModuleParts(chatId: number, courseId: string, moduleIndex: number, threadId?: number | null) {
    const course = await this.prisma.course.findUnique({
      where: { id: courseId },
      select: { id: true, title: true, slug: true, bannerUrl: true, thumbnailUrl: true },
    });
    if (!course) return this.sendText(chatId, 'That course is no longer available.', threadId);
    const modules = await this.courseModules(course.id);
    const mod = modules[moduleIndex];
    if (!mod) return this.sendText(chatId, 'That module no longer exists — open the course again.', threadId);

    const kb: KbButton[][] = mod.files.map((f, i) => [
      {
        // The stored part number is what the website shows, so the button has to
        // agree with it — the array index is only the callback's addressing.
        text: `⬇️ Part ${f.partIndex}${f.fileSizeMb ? ` · ${fmtSize(f.fileSizeMb)}` : ''}`,
        callback_data: `dlp:${course.id}:${moduleIndex}:${i}`,
        style: 'primary',
      },
    ]);
    kb.push([
      {
        text: `📦 All ${mod.files.length} parts (${fmtSize(mod.sizeMb)})`,
        callback_data: `dlm:${course.id}:${moduleIndex}`,
        style: 'success',
      },
    ]);
    kb.push(
      modules.length > 1
        ? [
            { text: '⬅️ Modules', callback_data: `dl:${course.id}` },
            { text: '🏠 Home', callback_data: 'home' },
          ]
        : [
            { text: '📚 All courses', callback_data: 'courses' },
            { text: '🏠 Home', callback_data: 'home' },
          ],
    );
    const inside = this.manifestSummary(mod.files);
    // The banner is the header for the part list; tapping a part then sends the
    // file without repeating the same banner a second time.
    return this.sendDownloadBanner(
      chatId,
      course,
      `${this.brandHeader('Download')}\n\n` +
        `🎴 <b>${esc(course.title)}</b>\n` +
        (mod.title ? `📂 <b>${esc(mod.title)}</b>\n` : '') +
        `${DIV}\n` +
        `📦 <b>${mod.files.length}</b> parts · ${fmtSize(mod.sizeMb)}\n` +
        (inside ? `${inside}\n` : '') +
        `\nTap a part to get just that file, or send them all at once.`,
      kb,
      threadId,
    );
  }

  /** Deliver a single part out of a module — the `dlp:` button. */
  private async sendCoursePart(
    chatId: number,
    courseId: string,
    moduleIndex: number,
    partOrdinal: number,
    threadId?: number | null,
  ) {
    const course = await this.prisma.course.findUnique({
      where: { id: courseId },
      select: {
        id: true,
        title: true,
        slug: true,
        ratingAvg: true,
        isPremium: true,
        bannerUrl: true,
        thumbnailUrl: true,
      },
    });
    if (!course) return this.sendText(chatId, 'That course is no longer available.', threadId);
    const modules = await this.courseModules(course.id);
    const file = modules[moduleIndex]?.files[partOrdinal];
    if (!file) {
      return this.sendText(chatId, 'That part is no longer attached — open the course again.', threadId);
    }
    // The part list already showed the banner, so do not repeat it here.
    return this.deliverFiles(chatId, course, [file], threadId, modules[moduleIndex].title, false);
  }

  /**
   * Deliver one specific attachment — or its whole module — addressed by the
   * `TelegramCourseLink` id.
   *
   * The website's per-part Download buttons can't reuse the `dlp:` callback
   * data, because callback buttons only exist on a message already in the chat;
   * a website link has to arrive as a `/start` payload. That payload is capped
   * at 64 characters of `A-Za-z0-9_-`, which a slug plus module plus part does
   * not reliably fit, and positional addressing breaks the moment a module is
   * re-imported in a different order. A link cuid is 25 characters and stable.
   */
  private async sendLinkedFile(
    chatId: number,
    linkId: string,
    scope: 'file' | 'module',
    threadId?: number | null,
  ) {
    const link = await this.prisma.telegramCourseLink.findUnique({
      where: { id: linkId },
      select: { id: true, courseId: true },
    });
    if (!link) {
      return this.sendText(chatId, 'That file is no longer attached — open the course again.', threadId);
    }
    const course = await this.prisma.course.findUnique({
      where: { id: link.courseId },
      select: {
        id: true,
        title: true,
        slug: true,
        ratingAvg: true,
        isPremium: true,
        bannerUrl: true,
        thumbnailUrl: true,
      },
    });
    if (!course) return this.sendText(chatId, 'That course is no longer available.', threadId);
    // Grouping goes through courseModules so a part sent from the website gets
    // the same module caption and part number as one sent from a bot button.
    const modules = await this.courseModules(course.id);
    const mod = modules.find((m) => m.files.some((f) => f.id === link.id));
    if (!mod) {
      return this.sendText(chatId, 'That file is no longer attached — open the course again.', threadId);
    }
    const files = scope === 'module' ? mod.files : mod.files.filter((f) => f.id === link.id);
    return this.deliverFiles(chatId, course, files, threadId, mod.title);
  }

  /**
   * Deliver one attachment of a resource.
   *
   * A video, recording or document can be larger than anything a serverless
   * response may carry (and larger than `getFile` will hand out at all), so the
   * original stays in Telegram. Tapping "Watch on Telegram" on the resource
   * page opens the bot with the row id and the file arrives in this chat.
   */
  private async sendResourceMedia(
    chatId: number,
    mediaId: string,
    threadId?: number | null,
  ) {
    const media = await this.prisma.resourceMedia.findUnique({
      where: { id: mediaId },
      select: {
        id: true,
        scanStatus: true,
        telegramFileId: true,
        vaultFileId: true,
        fileName: true,
        fileSizeMb: true,
        resource: { select: { id: true, title: true, slug: true, isPremium: true } },
      },
    });
    if (!media?.telegramFileId && !media?.vaultFileId) {
      return this.sendText(chatId, 'That file is no longer attached — open the resource again.', threadId);
    }
    if (!(await this.ensureLinked(chatId, threadId))) return;
    if (media.resource.isPremium && !(await this.canDownloadPremium(chatId))) {
      return this.denyPremiumDownload(chatId, media.resource.title, threadId);
    }

    const caption =
      `📄 <b>${esc(media.resource.title)}</b>\n` +
      (media.fileName ? `📦 ${esc(media.fileName)}\n` : '') +
      (media.fileSizeMb ? `⚖️ ${media.fileSizeMb} MB\n` : '') +
      `${DIV}\n` +
      `🔗 <a href="${APP_URL}/resources/${media.resource.slug}">View resource page</a>`;

    const outcome = await this.sendOneFile(
      chatId,
      {
        id: media.id,
        scanStatus: media.scanStatus,
        // Prefer the vault copy so a deleted source message cannot break it.
        fileId: media.vaultFileId ?? media.telegramFileId,
        vaultFileId: null,
        fileName: media.fileName,
        fileSizeMb: media.fileSizeMb,
      } as unknown as TelegramFileRow,
      caption,
      threadId,
      'resource',
    );
    if (outcome.status === 'preparing') {
      return this.sendText(
        chatId,
        'This file is being checked for the uploader\'s ads before it goes out. Try again in a few minutes.',
        threadId,
      );
    }
    if (outcome.status !== 'sent') {
      return this.sendText(
        chatId,
        'Could not send that file. The bot may have lost access to the source chat — please contact support.',
        threadId,
      );
    }
    if (media.resource.isPremium && outcome.messageId && chatId > 0) {
      const reader = await this.prisma.user
        .findUnique({ where: { telegramId: BigInt(chatId) }, select: { id: true } })
        .catch(() => null);
      if (reader) {
        await this.prisma.telegramDelivery
          .create({
            data: {
              userId: reader.id,
              chatId: BigInt(chatId),
              messageId: BigInt(outcome.messageId),
              resourceId: media.resource.id,
              fileName: media.fileName,
            },
          })
          .catch(() => undefined);
      }
    }
    await this.prisma.resource
      .update({ where: { id: media.resource.id }, data: { downloadCount: { increment: 1 } } })
      .catch(() => undefined);
  }

  /**
   * True when the Telegram account behind a DM has an active Premium plan.
   * In a DM the chat id *is* the Telegram user id (see deliverFiles), so no
   * separate viewer parameter is needed. `planExpiresAt` null means lifetime.
   */
  private async canDownloadPremium(chatId: number): Promise<boolean> {
    if (chatId <= 0) return false;
    const user = await this.prisma.user
      .findUnique({
        where: { telegramId: BigInt(chatId) },
        select: { planType: true, planExpiresAt: true },
      })
      .catch(() => null);
    return (
      !!user &&
      user.planType === 'premium' &&
      (!user.planExpiresAt || user.planExpiresAt > new Date())
    );
  }

  /**
   * Read-only access check for the picker. It deliberately does not spend one
   * of the two included downloads: opening the module list must not use up an
   * allowance before the reader asks for a file. `deliverFiles` does the write.
   */
  private async courseAccessFor(
    chatId: number,
    course: { id: string; isPremium?: boolean },
  ): Promise<{ ok: boolean; reason: string }> {
    if (!course.isPremium) return { ok: true, reason: 'free' };
    if (chatId <= 0) return { ok: false, reason: 'locked' };
    const user = await this.prisma.user
      .findUnique({ where: { telegramId: BigInt(chatId) }, select: { id: true } })
      .catch(() => null);
    if (!user) return { ok: false, reason: 'locked' };
    const ent = await this.access
      .entitlement(user.id, { id: course.id, isPremium: true })
      .catch(() => null);
    return ent
      ? { ok: ent.canDownload, reason: ent.reason }
      : { ok: false, reason: 'locked' };
  }

  /** The upgrade message every premium file request ends on. */
  private async denyPremiumDownload(chatId: number, title: string, threadId?: number | null) {
    const cheapest = Math.min(...plansList().map((plan) => plan.priceEtb));
    const from = Number.isFinite(cheapest) ? cheapest : 199;
    await this.sendRich(
      chatId,
      `${this.brandHeader('Premium')}\n\n` +
        `⭐ <b>“${esc(title)}”</b> is a Premium course.\n` +
        `${DIV}\n` +
        `Activate a plan on the website to unlock its files. Plans start at ${from} ETB.\n\n` +
        `<i>Already Premium? Connect Telegram from your account page so I can see your plan.</i>`,
      threadId,
      [
        [{ text: '⭐ Go Premium', url: `${APP_URL}/premium` }],
        [
          { text: '📚 All courses', callback_data: 'courses' },
          { text: '🏠 Home', callback_data: 'home' },
        ],
      ],
    );
  }

  /**
   * The subscription includes two course downloads a month. When both are
   * spent, the honest answer is the real price of one more — not a dead end
   * and not a promise that the cap does not exist.
   */
  private async denyQuotaDownload(
    chatId: number,
    course: { title: string; slug: string },
    threadId?: number | null,
  ) {
    const courseUrl = `${APP_URL}/courses/${course.slug}`;
    await this.sendRich(
      chatId,
      `${this.brandHeader('Download allowance')}\n\n` +
        `📦 <b>“${esc(course.title)}”</b>\n` +
        `${DIV}\n` +
        `Your plan includes <b>2 course downloads each month</b>, and both are already used.\n\n` +
        `You can buy one extra download for this course for <b>${EXTRA_DOWNLOAD_ETB} ETB</b>, ` +
        `or wait for your allowance to reset.`,
      threadId,
      [
        [{ text: `🔓 Extra download · ${EXTRA_DOWNLOAD_ETB} ETB`, url: courseUrl, style: 'primary' }],
        [
          { text: '📚 All courses', callback_data: 'courses' },
          { text: '🏠 Home', callback_data: 'home' },
        ],
      ],
    );
  }

  /**
   * The branded header that sits above a download screen.
   *
   * Telegram cannot put a photo inside a text message, so the course banner is
   * sent as its own message immediately above the file list. When a course has
   * no image, the same caption goes out as text so the header is never missing.
   */
  private async sendDownloadBanner(
    chatId: number,
    course: { title: string; slug: string; bannerUrl?: string | null; thumbnailUrl?: string | null },
    caption: string,
    keyboard?: KbButton[][],
    threadId?: number | null,
  ) {
    const image = course.bannerUrl ?? course.thumbnailUrl;
    if (image) {
      const mid = await this.sendPhoto(chatId, image, caption, keyboard, threadId);
      if (mid) return;
      // Telegram could not fetch the image; the caption is still complete.
    }
    await this.sendRich(chatId, caption, threadId, keyboard);
  }

  /**
   * Send a set of files in order.
   *
   * Telegram rate-limits messages to a chat, so a 6-part module sent in a tight
   * loop draws a 429 and the tail is silently lost. Files go out one at a time
   * with a gap between them, and a 429 is honoured by waiting out `retry_after`.
   */
  private async deliverFiles(
    chatId: number,
    course: {
      id: string;
      title: string;
      slug: string;
      ratingAvg: number;
      isPremium?: boolean;
      bannerUrl?: string | null;
      thumbnailUrl?: string | null;
    },
    files: TelegramFileRow[],
    threadId?: number | null,
    moduleTitle?: string | null,
    banner = true,
  ) {
    // The one place every delivery passes through. An unlinked Telegram user
    // gets the connect prompt; a group chat (negative id) has no identity to
    // bind and is left to its operator.
    if (!(await this.ensureLinked(chatId, threadId))) return;
    // Premium courses stay locked until the Telegram account linked to this
    // chat has an active plan, owns the course, or spends one of the two
    // included subscription downloads this month. Group chat ids are negative
    // and match no user, so they fail closed rather than dumping paid files
    // into a shared room.
    const reader = chatId > 0
      ? await this.prisma.user
          .findFirst({
            where: { telegramId: BigInt(chatId) },
            select: { id: true, username: true },
          })
          .catch(() => null)
      : null;
    if (course.isPremium) {
      if (!reader) return this.denyPremiumDownload(chatId, course.title, threadId);
      // This is the delivery choke point, so it is where a subscription
      // allowance is stamped. The grant is idempotent per course, so sending a
      // second module does not spend a second download.
      const ent = await this.access.entitlement(
        reader.id,
        { id: course.id, isPremium: course.isPremium === true },
        { consume: true },
      );
      if (!ent.canDownload) {
        return ent.reason === 'quota'
          ? this.denyQuotaDownload(chatId, course, threadId)
          : this.denyPremiumDownload(chatId, course.title, threadId);
      }
    }
    // Final choke point for every callback (dlp/dlm/dlall). A 0 MB row is an
    // empty upload: it must not be sent, and it must not pad the banner count.
    files = files.filter(hasBytes);
    if (files.length === 0) {
      return this.sendText(chatId, 'That upload is empty, so there is nothing to send.', threadId);
    }
    // The banner stays at the top of the chat while the files land below it.
    // Pickers pass `banner = false` because their own header is already visible.
    if (banner && files.length) {
      const totalMb = files.reduce((n, f) => n + (f.fileSizeMb ?? 0), 0);
      const courseUrl = `${APP_URL}/courses/${course.slug}`;
      await this.sendDownloadBanner(
        chatId,
        course,
        `${this.brandHeader('Download')}\n\n` +
          `🎓 <b>${esc(course.title)}</b>\n` +
          (moduleTitle ? `📂 ${esc(moduleTitle)}\n` : '') +
          `${DIV}\n` +
          `📦 <b>${files.length}</b> file${files.length === 1 ? '' : 's'} · ${fmtSize(totalMb)}\n` +
          `🔗 <a href="${courseUrl}">View course page</a>`,
        [
          [{ text: '🌐 Course page', url: courseUrl, style: 'primary' }],
          [{ text: '📚 All courses', callback_data: 'courses' }],
        ],
        threadId,
      );
    }
    // In a DM the chat id *is* the Telegram user id; group ids are negative and
    // match nobody. The username is printed on every premium file so a leaked
    // screenshot can be traced back to the account that pulled it.
    const license =
      course.isPremium && reader?.username
        ? `🔒 Licensed to <b>@${esc(reader.username)}</b> · personal use only\n`
        : '';
    let sent = 0;
    let preparing = 0;
    for (const [i, f] of files.entries()) {
      // Label from the stored part number, not the loop index: sending part 2 on
      // its own must still say "part 2", and it has to match what the website
      // and the picker buttons show.
      const partLabel = f.partIndex > 1 || files.length > 1 ? `🧩 Part ${f.partIndex}\n` : '';
      const caption =
        `🎓 <b>${esc(course.title)}</b>\n` +
        (moduleTitle ? `📂 ${esc(moduleTitle)}\n` : '') +
        partLabel +
        `${DIV}\n` +
        (f.fileSizeMb ? `📦 ${esc(f.fileName ?? 'file')} · ${f.fileSizeMb} MB\n` : '') +
        (this.manifestSummary([f]) ? `${this.manifestSummary([f])}\n` : '') +
        license +
        `${DIV}\n` +
        `🔗 <a href="${APP_URL}/courses/${course.slug}">View course page</a>`;
      const outcome = await this.sendOneFile(chatId, f, caption, threadId);
      if (outcome.status === 'sent') {
        sent++;
        // Only paid files are tracked: expiry deletes these from the DM while
        // Telegram still permits it. Free files stay put.
        if (course.isPremium && reader?.id && outcome.messageId) {
          await this.prisma.telegramDelivery
            .create({
              data: {
                userId: reader.id,
                chatId: BigInt(chatId),
                messageId: BigInt(outcome.messageId),
                courseId: course.id,
                fileName: f.fileName ?? null,
              },
            })
            .catch(() => undefined);
        }
      } else if (outcome.status === 'preparing') preparing++;
      else this.logger.error(`delivery failed for ${f.fileName} (course ${course.slug})`);
      if (i < files.length - 1) await sleep(1200);
    }
    if (sent === 0) {
      if (preparing > 0) {
        return this.sendRich(
          chatId,
          `${this.brandHeader('One moment')}\n\n` +
            `This pack is being checked for the uploader's ads before it goes out. ` +
            `I've moved it to the front of the queue — please try again in a few minutes.`,
          threadId,
          [[{ text: '📚 All courses', callback_data: 'courses' }]],
        );
      }
      return this.sendText(
        chatId,
        'Could not send the file. The bot may have lost access to the source chat — please contact support.',
        threadId,
      );
    }
    await this.prisma.course
      .update({ where: { id: course.id }, data: { downloadCount: { increment: 1 } } })
      .catch(() => undefined);
    // Attribute the delivery when the chat belongs to a paired reader.
    await this.prisma.downloadEvent
      .create({ data: { courseId: course.id, userId: reader?.id ?? null, method: 'bot' } })
      .catch(() => undefined);
    const missing = files.length - sent - preparing;
    await this.sendRich(
      chatId,
      `${this.brandHeader('Enjoy!')}\n\n` +
        `✅ <b>${sent}</b>${files.length > 1 ? ` of ${files.length}` : ''} file${sent === 1 ? '' : 's'} delivered — ` +
        `<b>“${esc(course.title)}”</b>${moduleTitle ? ` · ${esc(moduleTitle)}` : ''}.\n` +
        (preparing > 0
          ? `🧹 ${preparing} archive${preparing === 1 ? '' : 's'} still being checked for the uploader's ads — try again in a few minutes.\n`
          : '') +
        (missing > 0 ? `⚠️ ${missing} could not be sent — try that module again.\n` : '') +
        `Want more? Browse the full catalog below. 👇`,
      threadId,
      [
        [{ text: '📚 All courses', callback_data: 'courses' }],
        [{ text: '🏠 Home', callback_data: 'home' }, { text: '❓ Help', callback_data: 'help' }],
      ],
    );
  }

  /** Send one attached file, honouring Telegram's 429 back-off. */
  private async sendOneFile(
    chatId: number,
    f: TelegramFileRow,
    caption: string,
    threadId?: number | null,
    source: 'course' | 'resource' = 'course',
  ): Promise<{ status: 'sent' | 'failed' | 'preparing'; messageId?: number }> {
    // A paid pack must never go out with another channel's ads still inside it.
    // Archives the guard has not finished are held back and moved to the front
    // of the cleaning queue; the reader is told to try again shortly.
    // `too-large` and `unsupported` are held too: the bot cannot prove those
    // files are clean, and an unscanned pack must not go out. Media passes as
    // `clean` (and legacy `media-only`) because a video/MP3 has no text page to
    // carry an ad.
    const unsettled = [
      'pending',
      'processing',
      'flagged',
      'failed',
      'too-large',
      'unsupported',
    ];
    const lowerName = f.fileName?.toLowerCase() ?? '';
    // Every archive the guard can scan (`zip`) or merely recognise
    // (`rar`/`7z`/`.001`/`.z01`/…) is held until it is settled. Checking only
    // `.zip` let an `unsupported` RAR through, which is exactly the pack the
    // guard cannot vouch for.
    const archive = lowerName.endsWith('.zip') || isUnsupportedArchive(lowerName);
    if (archive && unsettled.includes(f.scanStatus ?? '')) {
      if (f.id && source === 'course') {
        await this.prisma.telegramCourseLink
          .update({ where: { id: f.id }, data: { scanPriorityAt: new Date() } })
          .catch(() => undefined);
        // Moving the row to the front is not enough: something has to start
        // the worker. Ask for the MTProto runner directly (a null size may be
        // an unresolved large link), and let small files use the normal kick.
        this.pipeline.dispatchLargeGuard('delivery-hold');
        if ((f.fileSizeMb ?? 0) < 19) {
          this.pipeline.kick('delivery-hold');
        }
      }
      return { status: 'preparing' };
    }

    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        let res: Response;
        // Deliver from the vault copy when the guard has made one: the vault
        // message is ours, so a deleted source post cannot break this.
        const fileId = f.vaultFileId ?? f.fileId;
        if (fileId) {
          const body: Record<string, unknown> = {
            chat_id: chatId,
            document: fileId,
            caption,
            parse_mode: 'HTML',
            // Stops the recipient forwarding the file to someone else or
            // saving it to their own Telegram cloud. It cannot stop a screen
            // recording or a re-upload, which is why the caption is licensed.
            protect_content: true,
          };
          if (threadId) body.message_thread_id = threadId;
          res = await this.api('sendDocument', body);
        } else {
          const body: Record<string, unknown> = {
            chat_id: chatId,
            from_chat_id: String(f.chatId),
            message_id: Number(f.fileMessageId),
            protect_content: true,
          };
          // the old code dropped this, landing forum files in the wrong topic
          if (threadId) body.message_thread_id = threadId;
          res = await this.api('forwardMessage', body);
        }
        const json = (await res.json()) as {
          ok: boolean;
          description?: string;
          parameters?: { retry_after?: number };
          result?: { message_id?: number };
        };
        if (json.ok) {
          if (!fileId) await this.sendText(chatId, caption, threadId);
          return { status: 'sent', messageId: json.result?.message_id };
        }
        const wait = json.parameters?.retry_after;
        if (wait) {
          this.logger.warn(`rate limited sending ${f.fileName}; waiting ${wait}s`);
          await sleep((wait + 1) * 1000);
          continue;
        }
        this.logger.error(`send failed for ${f.fileName}: ${json.description}`);
        return { status: 'failed' };
      } catch (err) {
        this.logger.error(`send threw for ${f.fileName}: ${(err as Error).message}`);
        await sleep(1000);
      }
    }
    return { status: 'failed' };
  }

  /**
   * Deliver one module of a course, or the whole course when `moduleIndex` is
   * null. Called from the picker buttons.
   */
  private async sendCourseModule(chatId: number, courseId: string, moduleIndex: number | null, threadId?: number | null) {
    const course = await this.prisma.course.findUnique({
      where: { id: courseId },
      select: {
        id: true,
        title: true,
        slug: true,
        ratingAvg: true,
        isPremium: true,
        bannerUrl: true,
        thumbnailUrl: true,
      },
    });
    if (!course) return this.sendText(chatId, 'That course is no longer available.', threadId);
    const modules = await this.courseModules(course.id);
    if (modules.length === 0) return this.sendText(chatId, 'No files are attached to that course yet.', threadId);

    if (moduleIndex === null) {
      const all = modules.flatMap((m) => m.files);
      const totalMb = modules.reduce((n, m) => n + m.sizeMb, 0);
      const courseUrl = `${APP_URL}/courses/${course.slug}`;
      // One banner says "sending everything"; the files follow underneath.
      await this.sendDownloadBanner(
        chatId,
        course,
        `${this.brandHeader('Download')}\n\n` +
          `🎓 <b>${esc(course.title)}</b>\n` +
          `${DIV}\n` +
          `⬇️ Sending <b>${all.length}</b> files · ${fmtSize(totalMb)}\n` +
          `🔗 <a href="${courseUrl}">View course page</a>\n` +
          `<i>They arrive one at a time — give it a minute.</i>`,
        [[{ text: '📚 All courses', callback_data: 'courses' }]],
        threadId,
      );
      return this.deliverFiles(chatId, course, all, threadId, undefined, false);
    }
    const mod = modules[moduleIndex];
    if (!mod) return this.sendText(chatId, 'That module no longer exists — open the course again.', threadId);
    // The module picker's banner is already above; the files land under it.
    return this.deliverFiles(chatId, course, mod.files, threadId, mod.title, false);
  }

  /**
   * Per-course file summary for list views. A course has many files, so this
   * aggregates them — collapsing the rows into a Map keyed by courseId would
   * silently report only one of them.
   */
  private async fileSummaryByCourse(
    courseIds: string[],
  ): Promise<Map<string, { count: number; sizeMb: number; firstName: string | null }>> {
    const rows = await this.prisma.telegramCourseLink.findMany({
      where: { courseId: { in: courseIds }, ...HAS_BYTES_WHERE },
      select: { courseId: true, fileName: true, fileSizeMb: true, moduleOrder: true, partIndex: true },
      orderBy: [{ moduleOrder: 'asc' }, { partIndex: 'asc' }],
    });
    const out = new Map<string, { count: number; sizeMb: number; firstName: string | null }>();
    for (const r of rows) {
      const cur = out.get(r.courseId);
      if (cur) {
        cur.count++;
        cur.sizeMb += r.fileSizeMb ?? 0;
      } else {
        out.set(r.courseId, { count: 1, sizeMb: r.fileSizeMb ?? 0, firstName: r.fileName });
      }
    }
    return out;
  }

  // ----- bulk import (/import) -----

  /**
   * `/import <channel> <from>-<to> <course-slug>`
   *
   * Attaches a whole range of channel messages to one course. The Bot API has
   * no way to read an existing message, so each one is forwarded here, its file
   * read off the copy, and the copy deleted (see linkCourse for the same trick).
   * That means the bot must be a MEMBER of the source chat — admin for channels.
   *
   * Filenames are grouped into modules + parts by the feed parser, so
   * "9. Scikit-learn … - Part 01/02/03.zip" becomes one module with three parts.
   */
  private async importRange(chatId: number, arg: string, threadId?: number | null) {
    const parts = arg.trim().split(/\s+/);
    if (parts.length < 3) {
      return this.sendRich(
        chatId,
        `${this.brandHeader('Bulk Import')}\n\n` +
          `📥 <b>Import a whole course at once.</b>\n\n` +
          `<code>/import &lt;channel&gt; &lt;from&gt;-&lt;to&gt; &lt;course-slug&gt;</code>\n\n` +
          `Example:\n<code>/import @machine_learning_courses 4-38 complete-machine-learning</code>\n\n` +
          `${DIV}\n` +
          `• I must be in that chat — <b>admin</b> if it's a channel\n` +
          `• Non-file messages in the range are skipped\n` +
          `• Module names and Part 01/02/03 are read from the filenames\n` +
          `• Re-running the same range updates instead of duplicating`,
        threadId,
      );
    }
    // Left as pasted: importFilesFromChannel() understands @name, a t.me message
    // link and a numeric id, and it is the only place that should decide.
    const channel = parts[0];
    const channelLabel = parseChatRef(channel)?.username ?? null;
    const channelName = channelLabel ? `@${esc(channelLabel)}` : esc(channel);
    const rangeMatch = parts[1].match(/^(\d+)\s*-\s*(\d+)$/);
    const slug = parts.slice(2).join(' ');
    if (!rangeMatch) {
      return this.sendText(chatId, 'The range should look like 4-38 (first message id to last).', threadId);
    }
    const from = Number(rangeMatch[1]);
    const to = Number(rangeMatch[2]);
    if (to < from) return this.sendText(chatId, 'The range end must not be before the start.', threadId);
    const MAX_RANGE = 200;
    if (to - from + 1 > MAX_RANGE) {
      return this.sendText(chatId, `That range is ${to - from + 1} messages — please import at most ${MAX_RANGE} at a time.`, threadId);
    }

    const course = await this.resolveCourseByArg(slug);
    if (!course) {
      return this.sendRich(
        chatId,
        `${this.brandHeader('Bulk Import')}\n\n` +
          `❌ No course matches <code>${esc(slug)}</code>.\n\n` +
          `Choose a real slug:\n\n${await this.courseSlugList()}`,
        threadId,
      );
    }

    const progressId = await this.sendRich(
      chatId,
      `${this.brandHeader('Bulk Import')}\n\n` +
        `⏳ Reading <b>${to - from + 1}</b> messages from <b>${channelName}</b>…\n` +
        `<i>This takes a moment — I read them one at a time.</i>`,
      threadId,
    );

    const res = await this.importFilesFromChannel({
      courseId: course.id,
      channel,
      from,
      to,
      viaChatId: chatId,
    });
    const say = async (html: string, kb?: KbButton[][]) => {
      if (progressId) await this.editRich(chatId, progressId, html, kb);
      else await this.sendRich(chatId, html, threadId, kb);
    };

    if (!res.ok) {
      return say(`${this.brandHeader('Bulk Import')}\n\n❌ ${esc(res.error)}`);
    }
    if (res.files === 0) {
      return say(
        `${this.brandHeader('Bulk Import')}\n\n` +
          `❌ Found no files in <b>${channelName}</b> messages ${from}–${to}.\n\n` +
          (res.unreadable > 0
            ? `<b>${res.unreadable}</b> messages were unreadable — I'm probably not in that chat.\n` +
              `Add <b>@${BOT_USERNAME}</b> as an admin and try again.\n\n`
            : `<b>${res.skipped}</b> messages had no attached file.\n\n`) +
          `Check the ids by tapping a ZIP → Copy link.`,
      );
    }

    await this.logActivity(null, chatId, 'link', `imported ${res.files} files -> ${course.slug}`);
    return say(
      `${this.brandHeader('Bulk Import')}\n\n` +
        `✅ <b>“${esc(course.title)}”</b> now has <b>${res.files}</b> files.\n` +
        `${DIV}\n` +
        `📂 <b>${res.modules.length}</b> module${res.modules.length === 1 ? '' : 's'} · ${fmtSize(res.totalMb)}\n` +
        `🆕 ${res.created} added${res.updated ? ` · ♻️ ${res.updated} updated` : ''}` +
        (res.skipped ? ` · ⏭️ ${res.skipped} non-file skipped` : '') +
        (res.unreadable ? ` · ⚠️ ${res.unreadable} unreadable` : '') +
        `\n${DIV}\n` +
        res.modules
          .slice(0, 12)
          .map((m, i) => `${String(i + 1).padStart(2, '0')}. ${esc(m.title.slice(0, 44))}${m.parts > 1 ? ` <i>(${m.parts} parts)</i>` : ''}`)
          .join('\n') +
        (res.modules.length > 12 ? `\n<i>…and ${res.modules.length - 12} more</i>` : ''),
      [
        [{ text: '📥 Test download', callback_data: `dl:${course.id}` }],
        [{ text: '📚 Catalog', callback_data: 'courses' }, { text: '📊 Stats', callback_data: 'stats' }],
      ],
    );
  }

  /**
   * Read a range of channel messages and attach every file to a course.
   *
   * Shared by `/import` and the web admin, so both agree on how a filename maps
   * to a module + part. `viaChatId` is the scratch chat the messages are
   * forwarded through and immediately deleted from — see
   * {@link attachFromMessageLink} for why a forward is the only way to read an
   * existing message.
   */
  async importFilesFromChannel(input: {
    courseId: string;
    channel: string;
    from: number;
    to: number;
    viaChatId: number;
  }): Promise<({ ok: true } & ImportResult) | { ok: false; error: string }> {
    const { courseId, channel, from, to, viaChatId } = input;
    const ref = parseChatRef(channel);
    if (!ref) {
      return {
        ok: false,
        error:
          `“${channel}” is not a chat I can look up. Give the channel's @username, ` +
          `a link to any message in it (https://t.me/name/41), or its numeric id (-1001234567890).`,
      };
    }
    const chatRes = await this.api('getChat', { chat_id: ref.chatId });
    const chatJson = (await chatRes.json()) as {
      ok: boolean;
      result?: { id: number; username?: string; title?: string };
      description?: string;
    };
    if (!chatJson.ok || !chatJson.result) {
      const why = chatJson.description ?? 'unknown error';
      return {
        ok: false,
        error:
          `Could not open ${ref.chatId}: ${why}. ` +
          (ref.username
            ? `Check the spelling, and add @${BOT_USERNAME} to that chat — as an admin if it is a channel. ` +
              `Private channels have no @username: open a message there, Copy Link, and paste that instead.`
            : `Private chats need @${BOT_USERNAME} added as an admin before it can read them.`),
      };
    }
    const sourceChatId = chatJson.result.id;
    // Prefer the username Telegram reports over whatever was pasted: it is the
    // one that makes `https://t.me/<username>/<id>` work in the admin panel, and
    // a numeric ref has no username to paste in the first place.
    const sourceUsername = chatJson.result.username ?? ref.username ?? null;

    type Found = { fileName: string; fileId: string; fileSizeMb: number | null; messageId: number; threadId: number | null };
    const found: Found[] = [];
    let skipped = 0;
    let unreadable = 0;
    let lastError: string | null = null;
    let retries = 0;

    for (let id = from; id <= to; id++) {
      const fwd = await this.api('forwardMessage', {
        chat_id: viaChatId,
        from_chat_id: sourceChatId,
        message_id: id,
        disable_notification: true,
      });
      const json = (await fwd.json()) as TelegramMessage & {
        parameters?: { retry_after?: number };
        description?: string;
      };
      if (!json.ok || !json.result) {
        // A 429 is worth waiting out, but not forever: a chat that keeps
        // throttling would otherwise pin the request open until the gateway
        // gives up, with nothing to show for it.
        if (json.parameters?.retry_after && retries < 8) {
          retries++;
          await sleep((json.parameters.retry_after + 1) * 1000);
          id--; // retry this id
          continue;
        }
        unreadable++;
        lastError = json.description ?? lastError;
        // Every message failing means the bot cannot read the chat at all, not
        // that the range is empty. Say so after a few tries instead of grinding
        // through 200 ids at a second each to report "0 attached".
        if (unreadable >= 5 && found.length === 0 && skipped === 0) {
          return {
            ok: false,
            error:
              `I could not read any of the first ${unreadable} messages in ` +
              `${sourceUsername ? `@${sourceUsername}` : String(sourceChatId)} (${lastError ?? 'not found'}). ` +
              `Add @${BOT_USERNAME} to that chat — as an admin if it is a channel — then try again. ` +
              `Or forward the files to the bot and attach them one at a time.`,
          };
        }
        continue;
      }
      const m = json.result;
      if (m.message_id) await this.deleteMessage(viaChatId, m.message_id);
      const doc = m.document ?? m.video ?? m.audio;
      if (!doc || (m.document && isCoverImage(m.document))) {
        skipped++;
      } else {
        found.push({
          fileName: doc.file_name ?? `file-${id}`,
          fileId: doc.file_id,
          fileSizeMb: doc.file_size == null ? null : mbFromBytes(doc.file_size),
          messageId: id,
          threadId: m.message_thread_id ?? null,
        });
      }
      await sleep(900); // stay well under Telegram's per-chat rate limit
    }

    const empty = { files: 0, created: 0, updated: 0, skipped, unreadable, totalMb: 0, modules: [] };
    if (found.length === 0) return { ok: true, ...empty };

    // Group into modules using the feed parser, so /import and the feed importer
    // agree on how a filename maps to a module + part.
    // Index by orderIndex, NOT filename: channels post the same filename more
    // than once (the 6 identical 14_Neural_Networks uploads), and a filename
    // key would collapse those into one row and silently drop files.
    const sections = organizeParts(found.map((f, i) => partFromFile(f.fileName, i, null, null)));

    // Only build Sections when the course has none. A seeded or feed-imported
    // course already has a curriculum, and adding module rows next to it would
    // duplicate the outline — courseModules() groups on moduleTitle anyway, so
    // sectionId is a convenience, not a requirement.
    const hasCurriculum = (await this.prisma.section.count({ where: { courseId } })) > 0;

    let created = 0;
    let updated = 0;
    for (const [order, section] of sections.entries()) {
      let sectionId: string | null = null;
      if (!hasCurriculum) {
        const deterministicId = `${courseId}-m${order}`; // keeps re-imports idempotent
        const dbSection = await this.prisma.section.upsert({
          where: { id: deterministicId },
          create: { id: deterministicId, courseId, title: section.title, orderIndex: order },
          update: { title: section.title, orderIndex: order },
        });
        sectionId = dbSection.id;
      }
      for (const [pi, part] of section.parts.entries()) {
        const f = found[part.orderIndex];
        if (!f) continue;
        const saved = await this.saveLink({
          courseId,
          chatId: BigInt(sourceChatId),
          chatUsername: sourceUsername,
          messageThreadId: f.threadId ? BigInt(f.threadId) : null,
          fileMessageId: BigInt(f.messageId),
          fileId: f.fileId,
          fileName: f.fileName,
          fileSizeMb: f.fileSizeMb,
          caption: null,
          sectionId,
          moduleTitle: section.title,
          moduleOrder: order,
          partIndex: part.partNo ?? pi + 1,
        });
        if (saved.created) created++;
        else updated++;
      }
    }

    return {
      ok: true,
      files: found.length,
      created,
      updated,
      skipped,
      unreadable,
      totalMb: found.reduce((n, f) => n + (f.fileSizeMb ?? 0), 0),
      modules: sections.map((s) => ({ title: s.title, parts: s.parts.length })),
    };
  }

  /** start=download_<lessonId> — legacy flow: send the lesson link text. */
  private async sendLessonLink(chatId: number, lessonId: string, threadId?: number | null) {
    const lesson = await this.prisma.lesson.findUnique({
      where: { id: lessonId },
      include: { course: true },
    });
    if (!lesson) return this.sendText(chatId, 'Lesson not found.', threadId);
    const text = `📚 Syncourse\n\n${lesson.course.title}\n${lesson.title}\n\n${APP_URL}/courses/${lesson.course.slug}/lessons/${lesson.id}`;
    await this.sendText(chatId, text, threadId);
  }

  /**
   * Resolve a course from a user-friendly query: exact slug → exact title →
   * title contains (case-insensitive). Lets users type the course name.
   */
  private async resolveCourseByArg(arg: string) {
    const select = {
      id: true,
      title: true,
      slug: true,
      description: true,
      ratingAvg: true,
      ratingCount: true,
      price: true,
      originalPrice: true,
      isPremium: true,
      publishedAt: true,
      contentType: true,
      thumbnailUrl: true,
      bannerUrl: true,
      downloadCount: true,
      ...LECTURER_SELECT,
      level: { select: { name: true } },
      categories: { include: { category: { select: { name: true } } } },
      tags: { select: { tag: true } },
      _count: { select: { lessons: true } },
    } as const;
    const firstToken = arg.split(/\s+/)[0] ?? '';
    // 0) exact id. Telegram `/start` payloads are capped at 64 characters, so
    //    every bot deep link carries the cuid (25 chars) rather than a slug
    //    that can be longer than the whole payload once `view_`/`dl_` is added.
    const byId = await this.prisma.course.findFirst({
      where: { id: firstToken, deletedAt: null },
      select,
    });
    if (byId) return byId;
    // 1) exact slug
    const bySlug = await this.prisma.course.findUnique({ where: { slug: firstToken }, select });
    if (bySlug) return bySlug;
    // 2) exact title (case-insensitive)
    const byTitle = await this.prisma.course.findFirst({
      where: { deletedAt: null, title: { equals: arg, mode: 'insensitive' } },
      select,
    });
    if (byTitle) return byTitle;
    // 3) title contains (case-insensitive)
    const byContains = await this.prisma.course.findFirst({
      where: { deletedAt: null, title: { contains: arg, mode: 'insensitive' } },
      select,
    });
    if (byContains) return byContains;
    // 4) tolerate trailing junk like "(file name)" — match on the first token
    const byFirstToken = await this.prisma.course.findFirst({
      where: { deletedAt: null, title: { contains: firstToken, mode: 'insensitive' } },
      select,
    });
    return byFirstToken ?? null;
  }

  /** Resolve just the slug from a title-or-slug query (for /download). */
  private async resolveSlugByArg(arg: string): Promise<string | null> {
    const course = await this.resolveCourseByArg(arg);
    return course?.slug ?? null;
  }

  /**
   * Convert a callback payload back into a course slug.
   *
   * Inline buttons carry the course **id** rather than the slug: Telegram caps
   * callback_data at 64 bytes, and a long slug blows past it (e.g.
   * `course:mastering-reasoning-models-algorithms-optimization-and-appli` is
   * 67 bytes). An over-limit button makes Telegram reject the *entire*
   * message, so the whole keyboard silently disappears. A cuid is a fixed
   * 25 chars, which keeps every payload comfortably inside the cap.
   *
   * Buttons already sitting in users' chats still carry slugs, so accept both
   * forms — a cuid never contains a dash, so the two can't be confused.
   */
  private async slugFromPayload(payload: string): Promise<string> {
    if (!/^c[a-z0-9]{24}$/.test(payload)) return payload; // legacy slug button
    const course = await this.prisma.course.findUnique({
      where: { id: payload },
      select: { slug: true },
    });
    return course?.slug ?? payload;
  }

  /** Up to 5 matching course titles + slugs, for "did you mean" suggestions. */
  private async titleSuggestions(arg: string): Promise<string> {
    const firstToken = arg.split(/\s+/)[0] ?? '';
    if (!firstToken) return '';
    const matches = await this.prisma.course.findMany({
      where: { deletedAt: null, title: { contains: firstToken, mode: 'insensitive' } },
      select: { title: true, slug: true },
      take: 5,
    });
    return matches.map((m) => `• <code>${esc(m.slug)}</code> — ${esc(m.title)}`).join('\n');
  }

  /** Results per page: courses and resources paginate independently. */
  private static readonly SEARCH_COURSES = 8;
  private static readonly SEARCH_RESOURCES = 6;

  /** /search <keyword> — find courses and resources by keyword. */
  private async searchCourses(
    chatId: number,
    arg: string,
    threadId?: number | null,
    editMessageId?: number,
    userId?: number,
    page = 0,
  ) {
    const words = arg.split(/\s+/).filter(Boolean);
    const safePage = Math.max(0, page);
    if (!arg || words.length === 0) {
      return this.sendRich(
        chatId,
        `${this.brandHeader('Search')}\n\n` +
          `Usage: <code>/search &lt;keyword&gt;</code>\n\n` +
          `Example: <code>/search machine learning</code>`,
        threadId,
      );
    }
    const courseTake = TelegramService.SEARCH_COURSES;
    const resourceTake = TelegramService.SEARCH_RESOURCES;
    const [courseRaw, resourceRaw] = await Promise.all([
      this.prisma.course.findMany({
        where: {
          deletedAt: null,
          AND: words.map((w) => ({
            OR: [
              { title: { contains: w, mode: 'insensitive' } },
              { tags: { some: { tag: { contains: w, mode: 'insensitive' } } } },
              { categories: { some: { category: { name: { contains: w, mode: 'insensitive' } } } } },
              { lecturers: { some: { lecturer: { name: { contains: w, mode: 'insensitive' } } } } },
            ],
          })),
        },
        select: {
          id: true,
          title: true,
          slug: true,
          ratingAvg: true,
          ratingCount: true,
          isPremium: true,
          contentType: true,
          level: { select: { name: true } },
          categories: { select: { category: { select: { name: true } } } },
          tags: { select: { tag: true } },
          ...LECTURER_SELECT,
        },
        orderBy: [{ ratingAvg: 'desc' }, { title: 'asc' }],
        skip: safePage * courseTake,
        take: courseTake + 1,
      }),
      this.prisma.resource.findMany({
        where: {
          deletedAt: null,
          AND: words.map((w) => ({
            OR: [
              { title: { contains: w, mode: 'insensitive' } },
              { summary: { contains: w, mode: 'insensitive' } },
              { tags: { some: { tag: { contains: w, mode: 'insensitive' } } } },
            ],
          })),
        },
        select: {
          id: true,
          title: true,
          slug: true,
          type: true,
          isPremium: true,
          media: {
            where: {
              OR: [
                { telegramFileId: { not: null } },
                { vaultFileId: { not: null } },
              ],
            },
            orderBy: { orderIndex: 'asc' },
            take: 2,
            select: { id: true, fileName: true, fileSizeMb: true },
          },
        },
        orderBy: [{ isFeatured: 'desc' }, { title: 'asc' }],
        skip: safePage * resourceTake,
        take: resourceTake + 1,
      }),
    ]);
    // Fetch one extra per section to know whether a Next page exists.
    const moreCourses = courseRaw.length > courseTake;
    const moreResources = resourceRaw.length > resourceTake;
    const matches = courseRaw.slice(0, courseTake);
    const resources = resourceRaw.slice(0, resourceTake);
    if (matches.length === 0 && resources.length === 0) {
      const html =
        `${this.brandHeader('Search')}\n\n` +
        (safePage > 0
          ? `🔍 No more results for <code>${esc(arg)}</code>.`
          : `🔍 No results for <code>${esc(arg)}</code>.\n\nTry fewer words, or browse <code>/courses</code>.`);
      const backKb: KbButton[][] =
        safePage > 0
          ? [
              [{ text: '⬅️ Previous', callback_data: `srch:${safePage - 1}` }],
              [
                { text: '🔍 New search', callback_data: 'search', style: 'primary' },
                { text: '🗂 A–Z index', callback_data: 'letters' },
              ],
              [{ text: '🏠 Home', callback_data: 'home' }],
            ]
          : [
              [{ text: '🔍 New search', callback_data: 'search', style: 'primary' }],
              [
                { text: '🗂 A–Z index', callback_data: 'letters' },
                { text: '📚 Browse all', callback_data: 'courses', style: 'success' },
              ],
              [{ text: '🏠 Home', callback_data: 'home' }],
            ];
      if (editMessageId) await this.editRich(chatId, editMessageId, html, backKb);
      else await this.sendRich(chatId, html, threadId, backKb);
      return;
    }

    // Remember the query so a page button only has to carry the page number.
    if (userId) {
      const state = await this.loadNav(userId);
      const top = state?.history[state.index];
      if (state && top && top.key === 'search' && top.arg === arg) {
        top.page = safePage;
        await this.saveNav(userId, state);
      } else {
        await this.pushNav(userId, { key: 'search', arg, page: safePage });
      }
    }

    const linkByCourse = await this.fileSummaryByCourse(matches.map((m) => m.id));
    const deepLinkBase = `https://t.me/${BOT_USERNAME}?start=`;
    const courseRows = matches
      .map((c, i) => {
        const l = linkByCourse.get(c.id);
        return catalogRowHtml(
          {
            title: c.title,
            slug: c.slug,
            // Open the card, not the raw file: the banner and price come first.
            deepLink: `${deepLinkBase}view_${c.id}`,
            typeLabel: TYPE_LABELS[c.contentType] ?? '📘 Course',
            level: c.level?.name ?? null,
            ratingAvg: c.ratingAvg,
            ratingCount: c.ratingCount,
            isPremium: c.isPremium,
            lecturer: lecturerLine(c),
            categories: c.categories.map((cc) => cc.category.name),
            tags: c.tags.map((t) => t.tag),
            fileCount: l?.count ?? 0,
            sizeMb: l?.sizeMb ?? 0,
            firstName: l?.firstName ?? null,
          },
          i + 1,
        );
      })
      .join('\n\n');

    const resourceRows = resources
      .map((r, i) => {
        const files = r.media
          .map((m) => `<a href="${deepLinkBase}dlm_${m.id}">${esc(m.fileName ?? 'file')}</a>${m.fileSizeMb ? ` · ${fmtSize(m.fileSizeMb)}` : ''}`)
          .join('\n   ');
        return (
          `<b>${String(i + 1).padStart(2, '0')}</b> ▸ <b>${esc(r.title)}</b>\n` +
          `📄 ${esc(r.type.replace(/-/g, ' '))}${r.isPremium ? ' · 👑 Premium' : ''}\n` +
          (files ? `   ${files}` : '📭 <i>no file yet</i>')
        );
      })
      .join('\n\n');

    const sections = [
      courseRows ? `✦ <b>📚 Courses</b>\n\n${courseRows}` : '',
      resourceRows ? `✦ <b>🗂 Resources</b>\n\n${resourceRows}` : '',
    ].filter(Boolean);

    const kb: KbButton[][] = [];
    const pager: KbButton[] = [];
    if (safePage > 0) pager.push({ text: '⬅️ Previous', callback_data: `srch:${safePage - 1}` });
    if (moreCourses || moreResources) pager.push({ text: 'Next ➡️', callback_data: `srch:${safePage + 1}` });
    if (pager.length) kb.push(pager);
    kb.push([
      { text: '🔍 New search', callback_data: 'search', style: 'primary' },
      { text: '🗂 A–Z index', callback_data: 'letters' },
    ]);
    kb.push([
      { text: '🗂 Categories', callback_data: 'categories' },
      { text: '👨‍🏫 Instructors', callback_data: 'instructors' },
    ]);
    kb.push([
      { text: '📚 Browse all', callback_data: 'courses', style: 'success' },
      { text: '🏠 Home', callback_data: 'home' },
    ]);
    if (userId) {
      const nav = await this.navRowFor(userId);
      if (nav.length) kb.push(nav);
    }
    const pageLabel = safePage > 0 ? ` · page ${safePage + 1}` : '';
    const html = `${this.brandHeader('Search Results')}\n\n${sections.join(`\n\n${DIV}\n\n`)}\n\n${DIV}\n<i>🔍 Results for “${esc(arg)}”${pageLabel}</i>`;
    if (editMessageId) await this.editRich(chatId, editMessageId, html, kb);
    else await this.sendRich(chatId, html, threadId, kb);
  }

  /** Numbered list of every course slug — shown when /link can't find one. */
  private async courseSlugList(): Promise<string> {
    const courses = await this.prisma.course.findMany({
      where: { deletedAt: null },
      orderBy: { title: 'asc' },
      select: { slug: true, title: true },
      take: 60,
    });
    if (courses.length === 0) return 'No courses yet — create one with /newcourse.\n';
    return courses.map((c) => `• <code>${esc(c.slug)}</code>`).join('\n') + '\n';
  }

  /**
   * A Telegram file_id is only usable by the bot — download the image bytes
   * and mirror them to Cloudinary so the web app can serve it as a cover.
   */
  private async resolveImageUrl(raw: string, isTelegram: boolean): Promise<string> {
    if (!isTelegram) return raw; // already an http(s) URL
    try {
      const res = await this.api('getFile', { file_id: raw });
      const json = (await res.json()) as { ok: boolean; result?: { file_path?: string }; description?: string };
      if (!json.ok || !json.result?.file_path) {
        this.logger.warn(`getFile failed for cover: ${json.description ?? 'no path'}`);
        return raw;
      }
      const bytes = await fetch(`https://api.telegram.org/file/bot${this.token}/${json.result.file_path}`);
      if (!bytes.ok) return raw;
      const buffer = Buffer.from(new Uint8Array(await bytes.arrayBuffer()));
      const mime = bytes.headers.get('content-type') ?? 'image/jpeg';
      const upload = await this.cloudinary.uploadBuffer(buffer, mime, 'covers', { textGuard: true });
      return upload.url;
    } catch (err) {
      this.logger.error(`resolveImageUrl failed: ${(err as Error).message}`);
      return raw;
    }
  }

  /**
   * Attach a Telegram file to a course.
   *
   * A real course is published as many ZIPs, so this APPENDS rather than
   * replacing. Identity is (courseId, chatId, fileMessageId) — re-running an
   * import updates the existing row instead of creating duplicates, while a
   * genuinely new file is added alongside the others.
   */
  private async saveLink(input: {
    courseId: string;
    chatId: bigint;
    chatUsername: string | null;
    messageThreadId: bigint | null;
    fileMessageId: bigint;
    fileId: string | null;
    fileName: string | null;
    fileSizeMb: number | null;
    caption: string | null;
    sectionId?: string | null;
    moduleTitle?: string | null;
    moduleOrder?: number;
    partIndex?: number;
  }) {
    const existing = await this.prisma.telegramCourseLink.findFirst({
      where: {
        courseId: input.courseId,
        chatId: input.chatId,
        fileMessageId: input.fileMessageId,
      },
      select: { id: true, partIndex: true },
    });
    if (existing) {
      // Keep the part number the row already has: a re-import must not shuffle
      // numbering that students have already seen.
      await this.prisma.telegramCourseLink.update({
        where: { id: existing.id },
        data: { ...input, partIndex: input.partIndex ?? existing.partIndex },
      });
      return { created: false };
    }
    const created = await this.prisma.telegramCourseLink.create({
      data: { ...input, partIndex: input.partIndex ?? (await this.nextPartIndex(input)) },
    });
    // Newly linked file → vault + scan + channel post now, not at the next
    // cron tick hours from now.
    this.pipeline.kick('link');
    return { created: true };
  }

  /**
   * The next free part number inside a module, 1-based.
   *
   * `/import` derives part numbers from the filenames, but every other attach
   * path — a forwarded ZIP, a t.me link, the web panel — adds one file at a time
   * and cannot know how many came before it. Those relied on the column default
   * of 1, so a three-ZIP course ended up with three rows all claiming to be
   * part 1. Numbering is per module (`moduleTitle`), matching how
   * `courseModules()` groups for delivery.
   */
  private async nextPartIndex(input: { courseId: string; moduleTitle?: string | null }): Promise<number> {
    const top = await this.prisma.telegramCourseLink.aggregate({
      where: { courseId: input.courseId, moduleTitle: input.moduleTitle ?? null },
      _max: { partIndex: true },
    });
    return (top._max.partIndex ?? 0) + 1;
  }

  /**
   * Close the gaps after a detach, so a module that lost part 2 reads 1, 2, 3
   * rather than 1, 3, 4. Ordering is the delivery order, so renumbering never
   * reorders anything — it only relabels.
   */
  private async renumberModule(courseId: string, moduleTitle: string | null) {
    const rows = await this.prisma.telegramCourseLink.findMany({
      where: { courseId, moduleTitle },
      orderBy: [{ partIndex: 'asc' }, { createdAt: 'asc' }],
      select: { id: true, partIndex: true },
    });
    await Promise.all(
      rows.map((r, i) =>
        r.partIndex === i + 1
          ? null
          : this.prisma.telegramCourseLink.update({ where: { id: r.id }, data: { partIndex: i + 1 } }),
      ),
    );
    return rows.length;
  }

  /**
   * A course's files grouped into modules, ordered for display and delivery.
   * Files with no module (a plain single-ZIP `/link`) fall into one unnamed
   * group so callers can treat both shapes the same way.
   */
  /**
   * One line of "what's inside" from the manifests the guard cached. Empty
   * when no file in the group has one, so cards for RAR/7z or unscanned packs
   * stay exactly as they were.
   */
  private manifestSummary(files: TelegramFileRow[]): string {
    const manifests = files
      .map((f) => parseManifest(f.manifestJson))
      .filter((m): m is ArchiveManifest => !!m);
    if (!manifests.length) return '';
    let entryCount = 0;
    let totalBytes = 0;
    const kinds = new Map<string, number>();
    for (const m of manifests) {
      entryCount += m.entryCount;
      totalBytes += m.totalBytes;
      for (const k of m.kinds) kinds.set(k.label, (kinds.get(k.label) ?? 0) + k.count);
    }
    const kindLine = [...kinds.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 4)
      .map(([label, count]) => `${count} ${label}`)
      .join(' · ');
    return `📄 <b>${entryCount}</b> files inside · ${fmtSize(totalBytes / (1024 * 1024))}${kindLine ? ` · ${kindLine}` : ''}`;
  }

  private async courseModules(courseId: string): Promise<
    { title: string | null; order: number; sizeMb: number; files: TelegramFileRow[] }[]
  > {
    const files = withPartNumbers(
      await this.prisma.telegramCourseLink.findMany({
        where: { courseId, ...HAS_BYTES_WHERE },
        orderBy: [{ moduleOrder: 'asc' }, { partIndex: 'asc' }, { createdAt: 'asc' }],
      }),
    );
    const groups = new Map<string, { title: string | null; order: number; sizeMb: number; files: TelegramFileRow[] }>();
    for (const f of files) {
      const key = f.moduleTitle ?? '__ungrouped__';
      let g = groups.get(key);
      if (!g) {
        g = { title: f.moduleTitle, order: f.moduleOrder, sizeMb: 0, files: [] };
        groups.set(key, g);
      }
      g.files.push(f);
      g.sizeMb += f.fileSizeMb ?? 0;
    }
    return [...groups.values()].sort((a, b) => a.order - b.order);
  }

  // ---------------------------------------------------------------
  // Account pairing — the join between a Syncourse login and a Telegram user
  // ---------------------------------------------------------------

  /**
   * `User.telegramId` is what makes the bot and the web the same system: it is
   * how `/broadcast` finds recipients, how a staff account gets bot admin
   * without being listed in TELEGRAM_ADMIN_IDS, and how the web admin borrows
   * an operator's DM as the scratch chat for reading channel files.
   *
   * Pairing is a one-time token rather than a signed id: a row in
   * `TelegramLinkToken` is bound to one account, expires in 10 minutes, and is
   * marked used the first time the bot sees it. A leaked link therefore cannot
   * be replayed, and minting a fresh link invalidates any older unused one.
   */
  private static readonly PAIR_WINDOW_MS = 10 * 60 * 1000;

  /**
   * Mint a fresh one-time link for an account. Only the newest unused token is
   * kept, so tapping Connect twice does not leave a trail of valid links.
   */
  async pairingLink(appUserId: string): Promise<string> {
    const token = randomBytes(24).toString('base64url');
    const expiresAt = new Date(Date.now() + TelegramService.PAIR_WINDOW_MS);
    await this.prisma.$transaction([
      this.prisma.telegramLinkToken.deleteMany({
        where: {
          userId: appUserId,
          OR: [{ usedAt: null }, { expiresAt: { lt: new Date() } }],
        },
      }),
      this.prisma.telegramLinkToken.create({
        data: { userId: appUserId, token, expiresAt },
      }),
    ]);
    return `https://t.me/${BOT_USERNAME}?start=pair_${token}`;
  }

  /** One-time token plus the human-readable lifetime for the connect card. */
  async createLink(appUserId: string) {
    return {
      link: await this.pairingLink(appUserId),
      expiresInMinutes: Math.round(TelegramService.PAIR_WINDOW_MS / 60_000),
    };
  }

  /** Claim a token exactly once; returns the bound account or null. */
  private async verifyPairing(payload: string): Promise<string | null> {
    if (!payload.startsWith('pair_')) return null;
    const token = payload.slice('pair_'.length);
    if (!token) return null;
    const row = await this.prisma.telegramLinkToken.findUnique({
      where: { token },
      select: { id: true, userId: true, expiresAt: true, usedAt: true },
    });
    if (!row || row.usedAt || row.expiresAt <= new Date()) return null;
    const claimed = await this.prisma.telegramLinkToken.updateMany({
      where: { id: row.id, usedAt: null },
      data: { usedAt: new Date() },
    });
    return claimed.count === 1 ? row.userId : null;
  }

  /** The Syncourse account bound to this Telegram user, or null. */
  private async linkedUser(chatId: number) {
    if (chatId <= 0) return null;
    return this.prisma.user
      .findUnique({
        where: { telegramId: BigInt(chatId) },
        select: { id: true, username: true, name: true, email: true },
      })
      .catch(() => null);
  }

  /**
   * Bot downloads are for linked accounts only — free and Premium alike.
   *
   * A username is not proof of ownership, so the gate reads the numeric id the
   * web/mobile connect flow wrote after the HMAC-signed deep link was opened.
   * Group chats have no personal identity to bind, so they are left alone; the
   * personal DM is where a download can be traced to one account.
   */
  private async ensureLinked(chatId: number, threadId?: number | null): Promise<boolean> {
    // A group has no numeric Telegram id to bind, so it can never prove who is
    // asking. Files are DM-only: that is what makes every download traceable
    // and keeps a shared room from pulling the library anonymously.
    if (chatId <= 0) {
      await this.sendRich(
        chatId,
        `${this.brandHeader('Download in DM')}\n\n` +
          `🔒 Files are delivered in a private chat, where a download can be tied to one account.\n\n` +
          `Open @${BOT_USERNAME} and tap <b>Start</b> to download.`,
        threadId,
      );
      return false;
    }
    if (await this.linkedUser(chatId)) return true;
    await this.sendRich(
      chatId,
      `${this.brandHeader('Connect Account')}\n\n` +
        `🔗 <b>Link your Syncourse account first.</b>\n` +
        `${DIV}\n` +
        `Bot downloads go only to a linked account — free and Premium alike — so a forwarded post cannot pull the library.\n\n` +
        `Open your account page and tap <b>Connect Telegram</b>. One tap, and Telegram brings you back here already linked.`,
      threadId,
      [[{ text: '🔗 Connect Telegram', url: `${APP_URL}/me?connect=telegram` }]],
    );
    return false;
  }

  /**
   * State for the account page. `linked` means a numeric id, not a username.
   *
   * It deliberately does NOT mint a link: the page polls this endpoint while it
   * waits for the bot, and minting on every poll would invalidate the token the
   * user already opened. The button calls `createLink` exactly once instead.
   */
  async linkStatus(appUserId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: appUserId },
      select: { telegramId: true, telegramUsername: true },
    });
    return {
      linked: user?.telegramId != null,
      telegramId: user?.telegramId != null ? String(user.telegramId) : null,
      username: user?.telegramId != null ? (user.telegramUsername ?? null) : null,
      botUsername: BOT_USERNAME,
      expiresInMinutes: Math.round(TelegramService.PAIR_WINDOW_MS / 60_000),
    };
  }

  /**
   * Remove the numeric link. The old Telegram account immediately loses bot
   * downloads, because every gate reads `telegramId`.
   */
  async unlinkAccount(appUserId: string) {
    await this.prisma.user.update({
      where: { id: appUserId },
      data: { telegramId: null, telegramUsername: null },
    });
    return { linked: false };
  }

  /** `/start pair_…` — bind this Telegram account to the Syncourse account. */
  private async pairFromStart(
    chatId: number,
    payload: string,
    from: { id: number; username?: string } | undefined,
    threadId?: number | null,
  ) {
    if (!from) return;
    const appUserId = await this.verifyPairing(payload);
    if (!appUserId) {
      return this.sendRich(
        chatId,
        `${this.brandHeader('Connect Account')}\n\n` +
          `⌛ That connect link has expired.\n\n` +
          `Open <a href="${APP_URL}/me?connect=telegram">your account page</a> in Syncourse and tap <b>Connect Telegram</b> again — links are good for about 10 minutes.`,
        threadId,
      );
    }
    const user = await this.prisma.user.findUnique({
      where: { id: appUserId },
      select: { id: true, name: true, email: true, isStaff: true },
    });
    if (!user) return this.sendText(chatId, 'That account no longer exists.', threadId);

    const tgId = BigInt(from.id);
    // telegramId is unique — release it from any other account before claiming
    // it, so re-pairing to a different login just works instead of erroring.
    // Clearing the username too means the old account stops *looking* linked.
    await this.prisma.user.updateMany({
      where: { telegramId: tgId, id: { not: user.id } },
      data: { telegramId: null, telegramUsername: null },
    });
    await this.prisma.user.update({
      where: { id: user.id },
      data: { telegramId: tgId, telegramUsername: from.username ?? null },
    });
    await this.logActivity(from.id, chatId, 'pair', `paired ${user.email}`);
    return this.sendRich(
      chatId,
      `${this.brandHeader('Connected')}\n\n` +
        `✅ This Telegram account is now linked to <b>${esc(user.name || user.email)}</b>.\n\n` +
        `${DIV}\n` +
        (user.isStaff
          ? `🛠 You have <b>admin</b> rights here — <code>/link</code>, <code>/import</code>, <code>/newcourse</code>, <code>/broadcast</code> and <code>/stats</code> are all open to you.\n` +
            `The web admin can now attach channel files on your behalf: forward a ZIP to me and it appears there.\n\n`
          : `🔓 Bot downloads are now unlocked for this account — free and Premium.\n` +
            `⭐ A Premium plan unlocks the paid packs; the rest of the library is open.\n\n`) +
        `<a href="${APP_URL}">Open Syncourse →</a>`,
      threadId,
    );
  }

  // ---------------------------------------------------------------
  // Web admin bridge — the same operations as the bot commands, callable
  // from the admin console. Formatting stays in the bot; these return data.
  // ---------------------------------------------------------------

  /** A course's attached files, grouped into modules exactly as the bot shows them. */
  async courseFiles(courseId: string) {
    return this.courseModules(courseId);
  }

  /** Detach one file. Returns false when the row is already gone. */
  async unlinkFile(courseId: string, linkId: string): Promise<boolean> {
    const row = await this.prisma.telegramCourseLink.findFirst({
      where: { id: linkId, courseId },
      select: { id: true, moduleTitle: true },
    });
    if (!row) return false;
    await this.prisma.telegramCourseLink.delete({ where: { id: row.id } });
    await this.renumberModule(courseId, row.moduleTitle);
    return true;
  }

  /** Detach every file from a course — the `/unlink <slug>` equivalent. */
  async unlinkAllFiles(courseId: string): Promise<number> {
    const { count } = await this.prisma.telegramCourseLink.deleteMany({ where: { courseId } });
    return count;
  }

  /** The last file this Telegram user forwarded to the bot, if any. */
  async forwardedFile(telegramUserId: bigint) {
    return this.prisma.telegramUserFile.findUnique({ where: { userId: telegramUserId } });
  }

  /**
   * Attach the file an operator forwarded to the bot — the web equivalent of
   * `/link <slug>` with no arguments. Telegram delivers by `fileId`, so the
   * chat/message pair is only a fallback for the copyMessage path; a forwarded
   * DM has no meaningful message id of its own, hence the synthetic one.
   */
  async attachForwardedFile(input: {
    courseId: string;
    telegramUserId: bigint;
    viaChatId: number;
  }): Promise<AttachResult> {
    const cached = await this.forwardedFile(input.telegramUserId);
    if (!cached) return { ok: false, code: 'nofile' };
    const dupe = await this.prisma.telegramCourseLink.findFirst({
      where: { courseId: input.courseId, fileId: cached.fileId },
      select: { id: true },
    });
    if (dupe) {
      return { ok: true, created: false, fileName: cached.fileName, fileSizeMb: cached.fileSizeMb };
    }
    await this.saveLink({
      courseId: input.courseId,
      chatId: BigInt(input.viaChatId),
      chatUsername: null,
      messageThreadId: null,
      fileMessageId: BigInt(Date.now()),
      fileId: cached.fileId,
      fileName: cached.fileName,
      fileSizeMb: cached.fileSizeMb,
      caption: null,
    });
    return { ok: true, created: true, fileName: cached.fileName, fileSizeMb: cached.fileSizeMb };
  }

  /** Send a course's files to a chat — "test download" from the web. */
  async deliverCourseTo(chatId: number, slug: string) {
    await this.sendCourseFile(chatId, slug);
  }

  /** Bot health plus the numbers `/stats` reports, for the admin console. */
  async botStatus(): Promise<BotStatus> {
    const [courses, linkedFiles, pairedUsers, downloads, recent] = await Promise.all([
      this.prisma.course.count({ where: { deletedAt: null } }),
      this.prisma.telegramCourseLink.count(),
      this.prisma.user.count({ where: { telegramId: { not: null } } }),
      this.prisma.downloadEvent.count({ where: { method: 'bot' } }),
      this.prisma.telegramActivity.findMany({
        orderBy: { at: 'desc' },
        take: 12,
        select: { at: true, kind: true, detail: true },
      }),
    ]);
    const base = { configured: this.enabled, courses, linkedFiles, pairedUsers, downloads, recent };
    if (!this.enabled) {
      return { ...base, online: false, username: null, error: 'TELEGRAM_BOT_TOKEN is not set' };
    }
    try {
      const res = await this.api('getMe');
      const json = (await res.json()) as { ok: boolean; result?: { username?: string }; description?: string };
      return {
        ...base,
        online: json.ok,
        username: json.result?.username ?? null,
        error: json.ok ? null : (json.description ?? 'getMe failed'),
      };
    } catch (err) {
      return { ...base, online: false, username: null, error: (err as Error).message };
    }
  }

  /** `/broadcast` from the web. Only reaches accounts that completed pairing. */
  async broadcastToLinkedUsers(text: string): Promise<{ sent: number; total: number }> {
    const users = await this.prisma.user.findMany({
      where: { telegramId: { not: null } },
      select: { telegramId: true },
      take: 500,
    });
    const html =
      `${this.brandHeader('Announcement')}\n\n` +
      `${esc(text)}\n\n` +
      `${DIV}\n` +
      `🎓 <b>Syncourse</b> · <a href="${APP_URL}">Open the app →</a>`;
    let sent = 0;
    for (const u of users) {
      try {
        const res = await this.api('sendMessage', {
          chat_id: String(u.telegramId),
          text: html,
          parse_mode: 'HTML',
          disable_web_page_preview: true,
          protect_content: true,
        });
        if (((await res.json()) as { ok: boolean }).ok) sent++;
      } catch {
        /* skip */
      }
      await sleep(120); // 30 messages/second is the documented ceiling
    }
    await this.logActivity(null, 0, 'broadcast', `web broadcast sent ${sent}/${users.length}`);
    return { sent, total: users.length };
  }

  // ---------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------

  /** Persist a bot event so /telegram/status can show what happened. */
  private async logActivity(userId: number | null, chatId: number, kind: string, detail: string) {
    try {
      await this.prisma.telegramActivity.create({
        data: {
          userId: userId ? BigInt(userId) : null,
          chatId: BigInt(chatId),
          kind,
          detail: detail.slice(0, 400),
        },
      });
      // keep the table small
      await this.prisma.telegramActivity
        .deleteMany({ where: { at: { lt: new Date(Date.now() - 7 * 24 * 3600 * 1000) } } })
        .catch(() => undefined);
    } catch {
      /* never break the bot because logging failed */
    }
  }

  /**
   * Telegram rejects a whole message — keyboard *and* text — if any button's
   * callback_data exceeds 64 bytes. Losing one button beats losing the entire
   * keyboard, so drop the offenders here and log loudly instead of letting the
   * send fail and silently fall back to a keyboard-less plain-text message.
   */
  private quickKeyboard() {
    return {
      keyboard: [
        [{ text: QUICK.browse }, { text: QUICK.search }],
        [{ text: QUICK.index }, { text: QUICK.categories }],
        [{ text: QUICK.instructors }, { text: QUICK.random }],
        [{ text: QUICK.support }, { text: QUICK.links }],
        [{ text: QUICK.help }],
      ],
      resize_keyboard: true,
      is_persistent: true,
      input_field_placeholder: 'Search a course, or pick a button…',
    };
  }

  private safeKeyboard(keyboard?: KbButton[][]): KbButton[][] | undefined {
    if (!keyboard) return undefined;
    const safe = keyboard
      .map((row) =>
        row.filter((btn) => {
          const bytes = btn.callback_data ? Buffer.byteLength(btn.callback_data, 'utf8') : 0;
          if (bytes <= TelegramService.MAX_CALLBACK_BYTES) return true;
          this.logger.error(
            `Dropping button “${btn.text}”: callback_data is ${bytes} bytes ` +
              `(max ${TelegramService.MAX_CALLBACK_BYTES}) — “${btn.callback_data}”`,
          );
          return false;
        }),
      )
      .filter((row) => row.length > 0);
    return safe.length ? safe : undefined;
  }

  /**
   * Premium rich-text sender: parse_mode HTML + optional inline keyboard.
   * All dynamic content MUST be passed through esc() before reaching here —
   * raw <angle brackets> in user data would otherwise break the message.
   */
  /**
   * Premium rich-text sender: parse_mode HTML + optional inline keyboard.
   * All dynamic content MUST be passed through esc() before reaching here —
   * raw <angle brackets> in user data would otherwise break the message.
   * Returns the sent message id (used by the wizard to edit in place), or null.
   */
  private async sendRich(
    chatId: number,
    html: string,
    threadId?: number | null,
    keyboard?: KbButton[][],
    replyKeyboard = false,
  ): Promise<number | null> {
    if (!this.enabled) return null;
    try {
      const body: Record<string, unknown> = {
        chat_id: chatId,
        text: html,
        parse_mode: 'HTML',
        disable_web_page_preview: true,
        // Catalog pages, download links and course cards are the product. They
        // must not be copy-pasted or forwarded into another channel, so every
        // bot message is protected by default. Users still reach everything
        // through the bot's own buttons and links.
        protect_content: true,
      };
      if (threadId) body.message_thread_id = threadId;
      if (replyKeyboard) {
        body.reply_markup = this.quickKeyboard();
      } else {
        const safeKb = this.safeKeyboard(keyboard);
        if (safeKb) {
          body.reply_markup = { inline_keyboard: safeKb };
        }
      }
      const res = await this.api('sendMessage', body);
      const json = (await res.json()) as { ok: boolean; description?: string; result?: { message_id?: number } };
      if (!json.ok) {
        this.logger.error(`sendRich rejected (${chatId}): ${json.description} — text: ${html.slice(0, 200)} — keyboard: ${JSON.stringify(keyboard ?? []).slice(0, 300)}`);
        // Fall back to plain text so the user always gets an answer
        const plain = html
          .replace(/<b>(.*?)<\/b>/g, '$1')
          .replace(/<i>(.*?)<\/i>/g, '$1')
          .replace(/<s>(.*?)<\/s>/g, '$1')
          .replace(/<code>(.*?)<\/code>/g, '$1')
          .replace(/<a href="[^"]*">(.*?)<\/a>/g, '$1');
        await this.sendText(chatId, plain, threadId);
        return null;
      }
      return json.result?.message_id ?? null;
    } catch (err) {
      this.logger.error(`sendRich failed: ${(err as Error).message}`);
      return null;
    }
  }

  /** Send a photo with an HTML caption + inline keyboard (course cards).
   *  Returns the message id, or null on failure (caller falls back to text). */
  private async sendPhoto(
    chatId: number | string,
    photoUrl: string,
    caption: string,
    keyboard?: KbButton[][],
    threadId?: number | null,
    replyKeyboard = false,
    silent = false,
  ): Promise<number | null> {
    if (!this.enabled) return null;
    try {
      const body: Record<string, unknown> = {
        chat_id: chatId,
        photo: photoUrl,
        caption,
        parse_mode: 'HTML',
        protect_content: true,
        ...(silent ? { disable_notification: true } : {}),
      };
      if (threadId) body.message_thread_id = threadId;
      if (replyKeyboard) {
        body.reply_markup = this.quickKeyboard();
      } else {
        const safeKb = this.safeKeyboard(keyboard);
        if (safeKb) body.reply_markup = { inline_keyboard: safeKb };
      }
      const res = await this.api('sendPhoto', body);
      const json = (await res.json()) as { ok: boolean; description?: string; result?: { message_id?: number } };
      if (!json.ok) {
        this.logger.warn(`sendPhoto rejected (${chatId}): ${json.description} — url: ${photoUrl.slice(0, 120)}`);
        return null;
      }
      return json.result?.message_id ?? null;
    } catch (err) {
      this.logger.error(`sendPhoto failed: ${(err as Error).message}`);
      return null;
    }
  }

  /**
   * Edit an existing bot message in place (Argo-style pagination). Used for
   * navigation taps so the conversation doesn't fill up with new messages.
   */
  private async editRich(chatId: number, messageId: number, html: string, keyboard?: KbButton[][], clearKeyboard = false) {
    if (!this.enabled) return;
    try {
      const body: Record<string, unknown> = {
        chat_id: chatId,
        message_id: messageId,
        text: html,
        parse_mode: 'HTML',
        disable_web_page_preview: true,
      };
      if (clearKeyboard) {
        body.reply_markup = { inline_keyboard: [] };
      } else {
        const safeKb = this.safeKeyboard(keyboard);
        if (safeKb) body.reply_markup = { inline_keyboard: safeKb };
      }
      const res = await this.api('editMessageText', body);
      const json = (await res.json()) as { ok: boolean; description?: string };
      if (!json.ok) {
        this.logger.error(`editMessageText rejected (${chatId}/${messageId}): ${json.description}`);
        // fall back to a fresh message so navigation still works
        await this.sendRich(chatId, html, undefined, keyboard);
      }
    } catch (err) {
      this.logger.error(`editMessageText failed: ${(err as Error).message}`);
      await this.sendRich(chatId, html, undefined, keyboard);
    }
  }

  private async sendText(chatId: number, text: string, threadId?: number | null) {
    if (!this.enabled) return;
    try {
      const body: Record<string, unknown> = {
        chat_id: chatId,
        text,
        disable_web_page_preview: true,
        protect_content: true,
      };
      if (threadId) body.message_thread_id = threadId;
      const res = await this.api('sendMessage', body);
      const json = (await res.json()) as { ok: boolean; description?: string };
      if (!json.ok) {
        this.logger.error(`sendMessage rejected (${chatId}): ${json.description}`);
      }
    } catch (err) {
      this.logger.error(`sendMessage failed: ${(err as Error).message}`);
    }
  }

  private async uniqueCourseSlug(base: string): Promise<string> {
    let slug = base;
    let i = 2;
    while (await this.prisma.course.findUnique({ where: { slug }, select: { id: true } })) {
      slug = `${base}-${i}`;
      i++;
    }
    return slug;
  }

  /** Bot status + linked courses + recent activity — /telegram/status endpoint. */
  async status() {
    // one entry per course, not per file
    const linked = await this.prisma.course.findMany({
      where: { deletedAt: null, ...HAS_FILES_WHERE },
      select: {
        title: true,
        slug: true,
        telegramFiles: {
          where: HAS_BYTES_WHERE,
          select: { fileName: true, chatUsername: true, fileSizeMb: true },
          orderBy: [{ moduleOrder: 'asc' }, { partIndex: 'asc' }],
        },
      },
    });
    const activity = await this.prisma.telegramActivity
      .findMany({ orderBy: { at: 'desc' }, take: 15 })
      .catch(() => []);
    const filesCached = await this.prisma.telegramUserFile.count().catch(() => 0);
    return {
      enabled: this.enabled,
      polling: this.polling,
      mode: this.webhookMode ? 'webhook' : 'polling',
      botUsername: `@${BOT_USERNAME}`,
      lastPollAt: this.lastPollAt ? this.lastPollAt.toISOString() : null,
      lastUpdateAt: this.lastUpdateAt ? this.lastUpdateAt.toISOString() : null,
      pollErrors: this.pollErrors,
      lastError: this.lastError,
      filesCached,
      linkedCourses: linked.map((c) => ({
        slug: c.slug,
        title: c.title,
        fileName: c.telegramFiles[0]?.fileName ?? null,
        fileCount: c.telegramFiles.length,
        totalSizeMb: Math.round(c.telegramFiles.reduce((n, f) => n + (f.fileSizeMb ?? 0), 0)),
        chatUsername: c.telegramFiles[0]?.chatUsername ?? null,
      })),
      recentActivity: activity.map((a) => ({
        at: a.at.toISOString(),
        kind: a.kind,
        userId: a.userId ? a.userId.toString() : null,
        chatId: a.chatId ? a.chatId.toString() : null,
        detail: a.detail,
      })),
    };
  }
}

/**
 * The dedicated vault/cleaner account (never the owner's main account). The
 * worker uses its DM with the bot to stage uploads the Bot API must forward.
 */
function automationUserId(): number {
  const raw = (process.env.TELEGRAM_AUTOMATION_USER_ID ?? '8935285901').trim();
  const id = Number(raw);
  return Number.isFinite(id) && id !== 0 ? id : 8935285901;
}

/**
 * True when a document is really a cover image rather than a course file.
 * Telegram Desktop sends dragged-in images as documents, so this is what keeps
 * a banner upload from being cached and attached as the course download.
 */
function isCoverImage(doc: { file_name?: string; mime_type?: string }): boolean {
  if (doc.mime_type?.startsWith('image/')) return true;
  return /\.(jpe?g|png|gif|webp|bmp|heic|heif|avif|tiff?)$/i.test(doc.file_name ?? '');
}

/** Pause between Telegram sends so a multi-part module doesn't trip a 429. */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** "6.2 GB" / "133 MB" — course archives get large enough for MB to read badly. */
function fmtSize(mb: number): string {
  if (!mb) return '—';
  return mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${Math.round(mb)} MB`;
}

function slugify(s: string): string {
  return (
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'item'
  );
}

/**
 * Normalise whatever an operator pasted into a chat reference the Bot API will
 * accept.
 *
 * `@channel_username` is the documented form, but it is not what anyone has to
 * hand — what they have is a link copied off a message, which carries topic and
 * message ids. Passing those through unchanged is what produced
 * `Could not resolve @syncourse/2: Bad Request: chat not found`: only the
 * leading `@` and `https://t.me/` were stripped, so the message id stayed glued
 * to the username. Forms handled:
 *
 *   @name · name · t.me/name · https://t.me/name/2 · t.me/name/2/41
 *   t.me/c/1234567890/41 (private, no username) · -1001234567890
 *
 * `messageId` is the trailing id when the paste was a message link, so a caller
 * can offer it as the range bound instead of making someone retype it.
 */
export function parseChatRef(
  raw: string,
): { chatId: string; username: string | null; messageId: number | null } | null {
  const text = raw.trim().replace(/^<|>$/g, '');
  if (!text) return null;
  const url = text.replace(/^https?:\/\//i, '').replace(/^(www\.)?(t|telegram)\.me\//i, '');
  const segs = url.split('/').filter(Boolean);
  if (segs.length === 0) return null;

  const tail = segs.slice(1).filter((s) => /^\d+$/.test(s));
  const messageId = tail.length ? Number(tail[tail.length - 1]) : null;
  const head = segs[0].replace(/^@/, '');

  // t.me/c/<internal id>/… — a private channel with no username. The Bot API
  // wants the -100-prefixed form.
  if (head === 'c' && /^\d+$/.test(segs[1] ?? '')) {
    const rest = segs.slice(2).filter((s) => /^\d+$/.test(s));
    return {
      chatId: `-100${segs[1]}`,
      username: null,
      messageId: rest.length ? Number(rest[rest.length - 1]) : null,
    };
  }
  // A raw chat id, as printed by /stats and the console.
  if (/^-\d+$/.test(head)) return { chatId: head, username: null, messageId };
  // A bare internal id, the number out of a t.me/c/ link pasted on its own.
  if (/^\d{9,}$/.test(head)) return { chatId: `-100${head}`, username: null, messageId };
  if (!/^[A-Za-z0-9_]{4,32}$/.test(head)) return null;
  return { chatId: `@${head}`, username: head, messageId };
}

function parseTelegramLink(
  url: string,
): { chatUsername?: string; chatId?: string; messageThreadId?: number; messageId: number } | null {  try {
    const u = new URL(url);
    if (u.hostname !== 't.me') return null;
    const segs = u.pathname.split('/').filter(Boolean);
    if (segs.length < 2) return null;
    const chat = segs[0];
    if (chat === 'c' && segs.length >= 3) {
      return { chatId: segs[1], messageThreadId: segs.length === 4 ? Number(segs[2]) : undefined, messageId: Number(segs[segs.length - 1]) };
    }
    if (segs.length === 2) return { chatUsername: chat, messageId: Number(segs[1]) };
    return { chatUsername: chat, messageThreadId: Number(segs[1]), messageId: Number(segs[2]) };
  } catch {
    return null;
  }
}

/** Escape user/course-provided text for safe use inside HTML parse_mode messages. */
function esc(s: string | null | undefined): string {
  if (s == null) return '';
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Why a draft is still waiting, in words an operator can act on. */
function missingLabel(key: string): string {
  switch (key) {
    case 'title':
      return 'title';
    case 'lecturer':
      return 'lecturer';
    case 'description':
      return 'description';
    case 'files':
      return 'at least one file';
    case 'body':
      return 'a body or attachment';
    case 'course-exists':
      return 'your decision (course exists)';
    case 'low-confidence':
      return 'a clearer post';
    default:
      return key;
  }
}

/** A support ticket id is a cuid; the last six characters are enough to read. */
function shortId(id: string): string {
  return id.slice(-6);
}

/** `https://t.me/syncourse1` → `@syncourse1` for a button-sized label. */
function channelLabel(url: string): string {
  const handle = url.match(/(?:t\.me|telegram\.me)\/([A-Za-z0-9_]+)/i)?.[1];
  return handle ? `@${handle}` : url.replace(/^https?:\/\//i, '');
}

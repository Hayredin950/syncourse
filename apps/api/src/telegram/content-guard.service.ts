/**
 * Content guard — the network + database half.
 *
 * Two jobs, one pass:
 *
 * 1. **Vault.** Every attached file gets a second, bot-owned message in a
 *    private chat. Deliveries use that copy, so deleting the original post in
 *    the group no longer breaks a download people already have access to.
 * 2. **Scan.** Archives are opened and inspected for third-party Telegram ad
 *    links and `.url` shortcuts. A flagged ZIP can be re-uploaded without those
 *    entries; the original vault message is left in place, so nothing is lost.
 *
 * The Bot API can only download files up to 20 MB. Larger ones are marked
 * `too-large` and stay visible in the admin console instead of silently passing
 * as "clean"; `prisma/large-guard-worker.ts` (GitHub Actions, MTProto) opens
 * those and uploads the cleaned copies.
 */
import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import type { ResourceMedia, TelegramCourseLink } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  GuardFinding,
  GuardReport,
  analyzeContent,
  type ArchiveManifest,
  classifyUninspectable,
  stripContent,
} from './content-guard';
import { classifyObvious as classifyObviousRows } from './content-guard-bulk';
import { configuredVaultChatId, vaultThreadId } from './vault-config';
import { vaultTopicForSlugs, type VaultTopicKey } from './vault-plan';

export type GuardStatus =
  | 'pending'
  | 'clean'
  | 'flagged'
  | 'cleaned'
  | 'kept'
  | 'too-large'
  | 'media-only'
  | 'unsupported'
  | 'no-file'
  | 'failed';

interface StoredRef {
  chatId: number;
  messageId: number;
  fileId: string;
  /** Forum topic the copy was filed under; absent for General. */
  threadId?: number;
}

export interface GuardRunResult {
  vaulted: number;
  scanned: number;
  flagged: number;
  cleaned: number;
  /** Rows cleared in bulk as clean/unsupported before the batch scan. */
  classified: number;
  skipped: number;
  vaultConfigured: boolean;
  /** Archives at/above the Bot API ceiling still waiting for the MTProto worker. */
  largePending: number;
  /** Waiting archives only the dedicated account can fetch (> 1900 MB). */
  largeUserPending: number;
  results: {
    kind: 'course' | 'resource';
    id: string;
    name: string;
    status: GuardStatus;
    findings: number;
  }[];
}

export interface GuardReviewRow {
  kind: 'course' | 'resource';
  id: string;
  title: string;
  slug: string;
  fileName: string | null;
  status: string;
  findings: GuardFinding[];
  scannedAt: string | null;
  reviewNeeded: boolean;
  action: string | null;
  entries: string[];
}

export interface GuardSummary {
  vaultConfigured: boolean;
  vaultTarget: 'channel' | 'admin-dm' | 'off';
  maxMb: number;
  courses: Record<string, number>;
  resources: Record<string, number>;
  vault: { covered: number; total: number };
  /** Rows that need a person: flagged, or cleaned with residual findings. */
  review: GuardReviewRow[];
  /** Kept for the existing console; `review` is the actionable list. */
  flagged: GuardReviewRow[];
}

@Injectable()
export class ContentGuardService {
  private readonly logger = new Logger(ContentGuardService.name);

  constructor(private readonly prisma: PrismaService) {}

  private get token(): string {
    return process.env.TELEGRAM_BOT_TOKEN || '';
  }

  /**
   * The private forum if one is configured; otherwise the first operator's DM
   * with the bot. The committed `vault-config.json` is the normal source; the
   * environment variable still wins for one-off runs and older deployments.
   */
  private get vaultChatId(): number | null {
    const configured = configuredVaultChatId();
    if (configured) return configured;
    const admin = (process.env.TELEGRAM_ADMIN_IDS || '')
      .split(',')
      .map((value) => Number(value.trim()))
      .find((id) => Number.isFinite(id) && id > 0);
    return admin ?? null;
  }

  private get vaultTarget(): 'channel' | 'admin-dm' | 'off' {
    if (configuredVaultChatId()) return 'channel';
    return this.vaultChatId ? 'admin-dm' : 'off';
  }

  /** The shelf a course's files belong to, including its parent category. */
  private async courseThreadId(courseId: string): Promise<number | undefined> {
    try {
      const rows = await this.prisma.courseCategory.findMany({
        where: { courseId },
        select: {
          category: {
            select: { slug: true, parent: { select: { slug: true } } },
          },
        },
      });
      const course = await this.prisma.course.findUnique({
        where: { id: courseId },
        select: { title: true },
      });
      const slugs = rows.flatMap((row) => [
        row.category.slug,
        row.category.parent?.slug,
      ]);
      return vaultThreadId(vaultTopicForSlugs(slugs, course?.title));
    } catch (err) {
      this.logger.warn(`vault topic lookup failed: ${(err as Error).message}`);
      return undefined;
    }
  }

  /** The shelf a resource's files belong to, including its parent category. */
  private async resourceThreadId(
    resourceId: string,
  ): Promise<number | undefined> {
    try {
      const row = await this.prisma.resource.findUnique({
        where: { id: resourceId },
        select: {
          title: true,
          category: {
            select: { slug: true, parent: { select: { slug: true } } },
          },
        },
      });
      return vaultThreadId(
        vaultTopicForSlugs(
          [row?.category?.slug, row?.category?.parent?.slug],
          row?.title,
        ),
      );
    } catch (err) {
      this.logger.warn(`vault topic lookup failed: ${(err as Error).message}`);
      return undefined;
    }
  }

  /** Bot API `getFile` refuses anything above 20 MB; 19 leaves headroom. */
  private get maxBytes(): number {
    const mb = Number(process.env.TELEGRAM_GUARD_MAX_MB) || 19;
    return Math.max(1, Math.min(19, mb)) * 1024 * 1024;
  }

  /** Usernames that are ours; everything else in a pack is advertising. */
  private allowed(): string[] {
    const configured = (process.env.TELEGRAM_GUARD_ALLOWED || '')
      .split(',')
      .map((v) => v.trim())
      .filter(Boolean);
    return [
      'syncourse',
      (process.env.TELEGRAM_BOT_USERNAME || 'syncourse_bot').trim(),
      ...configured,
    ];
  }

  private api(method: string, body?: unknown): Promise<Response> {
    return fetch(`https://api.telegram.org/bot${this.token}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
  }

  private async download(
    fileId: string,
  ): Promise<
    | { ok: true; buf: Buffer }
    | { ok: false; reason: 'too-large' | 'unreachable'; detail?: string }
  > {
    const res = await this.api('getFile', { file_id: fileId });
    const json = (await res.json()) as {
      ok: boolean;
      result?: { file_path?: string; file_size?: number };
      description?: string;
    };
    if (!json.ok || !json.result?.file_path) {
      // Telegram answers "file is too big" here rather than returning a size,
      // so treat it as a limit, not a transient failure to retry forever.
      const tooBig = /too (?:big|large)/i.test(json.description ?? '');
      return {
        ok: false,
        reason: tooBig ? 'too-large' : 'unreachable',
        detail: json.description,
      };
    }
    if ((json.result.file_size ?? 0) > this.maxBytes) {
      return { ok: false, reason: 'too-large' };
    }
    const fileRes = await fetch(
      `https://api.telegram.org/file/bot${this.token}/${json.result.file_path}`,
    );
    if (!fileRes.ok) {
      return { ok: false, reason: 'unreachable', detail: `file HTTP ${fileRes.status}` };
    }
    return { ok: true, buf: Buffer.from(await fileRes.arrayBuffer()) };
  }

  /**
   * Put a copy in the vault. Sending the existing `file_id` creates a new
   * message that owns the file; a legacy row with no `file_id` is forwarded
   * instead, and its copy's id is stored.
   */
  private async vaultCopy(
    fileId: string | null,
    chatId?: bigint | null,
    messageId?: bigint | null,
    threadId?: number,
  ): Promise<StoredRef | null> {
    const vault = this.vaultChatId;
    if (!vault) return null;
    try {
      if (fileId) {
        const res = await this.api('sendDocument', {
          chat_id: vault,
          document: fileId,
          disable_notification: true,
          caption: 'Syncourse vault copy',
          // The vault message itself must not be forwardable: an operator (or
          // anyone who gets into the vault chat) should not be able to pass the
          // file on. Delivery still re-sends the same file_id with its own
          // protection, so this does not break downloads.
          protect_content: true,
          ...(threadId ? { message_thread_id: threadId } : {}),
        });
        const json = (await res.json()) as {
          ok: boolean;
          result?: { message_id?: number; document?: { file_id?: string } };
          description?: string;
        };
        if (!json.ok || !json.result?.document?.file_id) {
          this.logger.warn(`vault copy failed: ${json.description ?? 'no file id'}`);
          return null;
        }
        return {
          chatId: vault,
          messageId: json.result.message_id ?? 0,
          fileId: json.result.document.file_id,
          threadId,
        };
      }
      if (chatId != null && messageId != null) {
        const res = await this.api('forwardMessage', {
          chat_id: vault,
          from_chat_id: Number(chatId),
          message_id: Number(messageId),
          disable_notification: true,
          protect_content: true,
          ...(threadId ? { message_thread_id: threadId } : {}),
        });
        const json = (await res.json()) as {
          ok: boolean;
          result?: {
            message_id?: number;
            document?: { file_id?: string };
            video?: { file_id?: string };
            audio?: { file_id?: string };
          };
          description?: string;
        };
        const file =
          json.result?.document?.file_id ??
          json.result?.video?.file_id ??
          json.result?.audio?.file_id;
        if (!json.ok || !file) {
          this.logger.warn(`vault forward failed: ${json.description ?? 'no file id'}`);
          return null;
        }
        return {
          chatId: vault,
          messageId: json.result?.message_id ?? 0,
          fileId: file,
          threadId,
        };
      }
    } catch (err) {
      this.logger.warn(`vault copy error: ${(err as Error).message}`);
    }
    return null;
  }

  private async upload(
    fileName: string,
    buf: Buffer,
    threadId?: number,
  ): Promise<StoredRef | null> {
    const vault = this.vaultChatId;
    if (!vault) return null;
    try {
      const form = new FormData();
      form.append('chat_id', String(vault));
      form.append('disable_notification', 'true');
      form.append('caption', `Syncourse cleaned copy · ${fileName}`);
      form.append('protect_content', 'true');
      if (threadId) form.append('message_thread_id', String(threadId));
      form.append(
        'document',
        new Blob([new Uint8Array(buf)], { type: 'application/zip' }),
        fileName,
      );
      const res = await fetch(
        `https://api.telegram.org/bot${this.token}/sendDocument`,
        { method: 'POST', body: form },
      );
      const json = (await res.json()) as {
        ok: boolean;
        result?: { message_id?: number; document?: { file_id?: string } };
        description?: string;
      };
      if (!json.ok || !json.result?.document?.file_id) {
        this.logger.warn(`clean upload failed: ${json.description ?? 'no file id'}`);
        return null;
      }
      return {
        chatId: vault,
        messageId: json.result.message_id ?? 0,
        fileId: json.result.document.file_id,
        threadId,
      };
    } catch (err) {
      this.logger.warn(`clean upload error: ${(err as Error).message}`);
      return null;
    }
  }

  private findingsJson(findings: GuardFinding[]): string | null {
    return findings.length ? JSON.stringify(findings.slice(0, 60)) : null;
  }

  /** Entries an admin explicitly asked the worker to remove. */
  private parseEntries(raw: string | null | undefined): string[] {
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw) as unknown;
      return Array.isArray(parsed)
        ? parsed.filter(
            (value): value is string =>
              typeof value === 'string' && value.length > 0 && value !== '(archive)',
          )
        : [];
    } catch {
      return [];
    }
  }

  private escapeHtml(value: string): string {
    return value
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  private async recordCourse(
    id: string,
    data: {
      status: GuardStatus;
      findings: GuardFinding[];
      ref?: StoredRef | null;
      reviewNeeded?: boolean;
      scanRemoveEntries?: string | null;
      scanReviewAction?: string | null;
      manifest?: ArchiveManifest | null;
    },
  ): Promise<void> {
    const ref = data.ref;
    const reviewNeeded = data.reviewNeeded === true;
    await this.prisma.telegramCourseLink.update({
      where: { id },
      data: {
        scanStatus: data.status,
        scanFindings: this.findingsJson(data.findings),
        scannedAt: new Date(),
        reviewNeeded,
        // A row that leaves review can alert again if the problem returns.
        ...(reviewNeeded ? {} : { reviewAlertedAt: null }),
        scanRemoveEntries: data.scanRemoveEntries ?? null,
        scanReviewAction: data.scanReviewAction ?? null,
        ...(data.manifest
          ? { manifestJson: JSON.stringify(data.manifest), manifestAt: new Date() }
          : {}),
        ...(ref
          ? {
              vaultChatId: BigInt(ref.chatId),
              vaultMessageId: BigInt(ref.messageId),
              vaultThreadId: ref.threadId ?? null,
              vaultFileId: ref.fileId,
              vaultedAt: new Date(),
            }
          : {}),
      },
    });
  }

  private async recordResource(
    id: string,
    data: {
      status: GuardStatus;
      findings: GuardFinding[];
      ref?: StoredRef | null;
      reviewNeeded?: boolean;
      scanRemoveEntries?: string | null;
      scanReviewAction?: string | null;
      manifest?: ArchiveManifest | null;
    },
  ): Promise<void> {
    const ref = data.ref;
    const reviewNeeded = data.reviewNeeded === true;
    await this.prisma.resourceMedia.update({
      where: { id },
      data: {
        scanStatus: data.status,
        scanFindings: this.findingsJson(data.findings),
        scannedAt: new Date(),
        reviewNeeded,
        ...(reviewNeeded ? {} : { reviewAlertedAt: null }),
        scanRemoveEntries: data.scanRemoveEntries ?? null,
        scanReviewAction: data.scanReviewAction ?? null,
        ...(data.manifest
          ? { manifestJson: JSON.stringify(data.manifest), manifestAt: new Date() }
          : {}),
        ...(ref
          ? {
              vaultChatId: BigInt(ref.chatId),
              vaultMessageId: BigInt(ref.messageId),
              vaultThreadId: ref.threadId ?? null,
              vaultFileId: ref.fileId,
              vaultedAt: new Date(),
            }
          : {}),
      },
    });
  }

  /**
   * Tell the operator once that a cleaned pack still needs a person. The
   * cleaned file is already deliverable; this is a queue note, not a hold.
   */
  private async alertReview(
    kind: 'course' | 'resource',
    id: string,
    status: string,
    findings: GuardFinding[],
  ): Promise<void> {
    if (!findings.length) return;
    const chatId = this.vaultChatId;
    if (!chatId) return;

    let title = 'Untitled';
    let fileName = '(file)';
    let alertedAt: Date | null = null;
    if (kind === 'course') {
      const row = await this.prisma.telegramCourseLink.findUnique({
        where: { id },
        select: {
          reviewAlertedAt: true,
          fileName: true,
          course: { select: { title: true } },
        },
      });
      if (!row) return;
      title = row.course.title;
      fileName = row.fileName ?? fileName;
      alertedAt = row.reviewAlertedAt;
    } else {
      const row = await this.prisma.resourceMedia.findUnique({
        where: { id },
        select: {
          reviewAlertedAt: true,
          fileName: true,
          resource: { select: { title: true } },
        },
      });
      if (!row) return;
      title = row.resource.title;
      fileName = row.fileName ?? fileName;
      alertedAt = row.reviewAlertedAt;
    }
    if (alertedAt) return;

    const appUrl = (
      process.env.PUBLIC_APP_URL ||
      process.env.APP_URL ||
      'https://syncourse.pages.dev'
    ).replace(/\/$/, '');
    const lines = findings
      .slice(0, 5)
      .map((finding) => `• ${this.escapeHtml(finding.detail ?? finding.url ?? finding.entry)}`)
      .join('\n');
    const text =
      `⚠️ <b>Needs review</b>\n\n` +
      `<b>${this.escapeHtml(title)}</b>\n` +
      `<code>${this.escapeHtml(fileName)}</code>\n` +
      `${this.escapeHtml(status)}\n` +
      `${lines}\n\n` +
      `<a href="${appUrl}/admin/telegram">Open the review list</a>`;

    try {
      const res = await this.api('sendMessage', {
        chat_id: chatId,
        text,
        parse_mode: 'HTML',
        disable_web_page_preview: true,
        protect_content: true,
      });
      const json = (await res.json()) as { ok: boolean; description?: string };
      if (!json.ok) {
        this.logger.warn(`review alert failed: ${json.description ?? 'unknown error'}`);
        return;
      }
      if (kind === 'course') {
        await this.prisma.telegramCourseLink.update({
          where: { id },
          data: { reviewAlertedAt: new Date() },
        });
      } else {
        await this.prisma.resourceMedia.update({
          where: { id },
          data: { reviewAlertedAt: new Date() },
        });
      }
    } catch (err) {
      this.logger.warn(`review alert error: ${(err as Error).message}`);
    }
  }

  /** Vault-only pass: cheap, no download. */
  async vaultPending(limit = 20): Promise<number> {
    if (!this.vaultChatId) return 0;
    // Fresh attachments are vaulted first for the same reason they are scanned
    // first: their delivery should not depend on a source post that may be
    // deleted before the backlog reaches them.
    const freshSince = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const freshLinks = await this.prisma.telegramCourseLink.findMany({
      where: {
        vaultFileId: null,
        fileId: { not: null },
        createdAt: { gte: freshSince },
      },
      orderBy: { createdAt: 'desc' },
      take: limit,
      select: { id: true, courseId: true, fileId: true, chatId: true, fileMessageId: true },
    });
    const olderRoom = limit - freshLinks.length;
    const links =
      olderRoom > 0
        ? [
            ...freshLinks,
            ...(await this.prisma.telegramCourseLink.findMany({
              where: {
                vaultFileId: null,
                fileId: { not: null },
                createdAt: { lt: freshSince },
              },
              orderBy: { createdAt: 'asc' },
              take: olderRoom,
              select: { id: true, courseId: true, fileId: true, chatId: true, fileMessageId: true },
            })),
          ]
        : freshLinks;
    const media = await this.prisma.resourceMedia.findMany({
      where: { vaultFileId: null, telegramFileId: { not: null } },
      orderBy: { id: 'asc' },
      take: limit,
      select: { id: true, resourceId: true, telegramFileId: true },
    });
    let done = 0;
    for (const link of links) {
      const ref = await this.vaultCopy(
        link.fileId,
        link.chatId,
        link.fileMessageId,
        await this.courseThreadId(link.courseId),
      );
      if (!ref) continue;
      await this.prisma.telegramCourseLink.update({
        where: { id: link.id },
        data: {
          vaultChatId: BigInt(ref.chatId),
          vaultMessageId: BigInt(ref.messageId),
          vaultThreadId: ref.threadId ?? null,
          vaultFileId: ref.fileId,
          vaultedAt: new Date(),
        },
      });
      done++;
    }
    for (const item of media) {
      const ref = await this.vaultCopy(
        item.telegramFileId,
        undefined,
        undefined,
        await this.resourceThreadId(item.resourceId),
      );
      if (!ref) continue;
      await this.prisma.resourceMedia.update({
        where: { id: item.id },
        data: {
          vaultChatId: BigInt(ref.chatId),
          vaultMessageId: BigInt(ref.messageId),
          vaultThreadId: ref.threadId ?? null,
          vaultFileId: ref.fileId,
          vaultedAt: new Date(),
        },
      });
      done++;
    }
    return done;
  }

  /**
   * A file that cannot contain a text ad does not need to be downloaded.
   * Videos, audio and images pass as `clean` because there is no text page an
   * uploader could put an ad on; RAR/7z/split archives are `unsupported`
   * because they might contain one and the guard cannot open them.
   */
  private classifyFile(
    fileName: string | null,
  ): { status: GuardStatus; findings: GuardFinding[] } | null {
    const quick = classifyUninspectable(fileName);
    if (!quick) return null;
    if (quick.status === 'clean') {
      return { status: 'clean', findings: [] };
    }
    return {
      status: 'unsupported',
      findings: [
        {
          kind: 'promo',
          entry: fileName || '(file)',
          detail: quick.detail ?? 'file type the guard cannot open',
        },
      ],
    };
  }

  /**
   * Clear the obvious rows in bulk so the scheduled scanner spends its small
   * batch on real archives instead of re-discovering that an MP3 has no text.
   */
  private async classifyObvious(): Promise<number> {
    return classifyObviousRows(this.prisma);
  }

  async scanCourseLink(
    link: Pick<
      TelegramCourseLink,
      | 'id'
      | 'courseId'
      | 'fileName'
      | 'fileSizeMb'
      | 'fileId'
      | 'vaultFileId'
      | 'vaultChatId'
      | 'vaultMessageId'
      | 'chatId'
      | 'fileMessageId'
      | 'scanRemoveEntries'
    >,
    opts: { clean?: boolean } = {},
  ): Promise<{ status: GuardStatus; findings: GuardFinding[] }> {
    const quick = this.classifyFile(link.fileName);
    if (quick) {
      await this.recordCourse(link.id, {
        status: quick.status,
        findings: quick.findings,
        reviewNeeded: false,
      });
      return quick;
    }

    let ref: StoredRef | null = link.vaultFileId
      ? {
          chatId: Number(link.vaultChatId ?? 0),
          messageId: Number(link.vaultMessageId ?? 0),
          fileId: link.vaultFileId,
        }
      : null;

    // A copy first: if the source disappears tomorrow, the scan still has a
    // file to read and delivery still has something to send.
    if (!ref) {
      ref = await this.vaultCopy(
        link.fileId,
        link.chatId,
        link.fileMessageId,
        await this.courseThreadId(link.courseId),
      );
      if (ref) {
        await this.prisma.telegramCourseLink.update({
          where: { id: link.id },
          data: {
            vaultChatId: BigInt(ref.chatId),
            vaultMessageId: BigInt(ref.messageId),
            vaultFileId: ref.fileId,
            vaultedAt: new Date(),
          },
        });
      }
    }

    const fileId = ref?.fileId ?? link.vaultFileId ?? link.fileId;
    if (!fileId) {
      await this.recordCourse(link.id, { status: 'no-file', findings: [] });
      return { status: 'no-file', findings: [] };
    }
    if (link.fileSizeMb && link.fileSizeMb * 1024 * 1024 > this.maxBytes) {
      const findings: GuardFinding[] = [
        {
          kind: 'promo',
          entry: link.fileName ?? '(file)',
          detail: `larger than the ${Math.round(this.maxBytes / 1024 / 1024)} MB Bot API limit`,
        },
      ];
      await this.recordCourse(link.id, { status: 'too-large', findings });
      return { status: 'too-large', findings };
    }

    const downloaded = await this.download(fileId);
    if (!downloaded.ok) {
      const status: GuardStatus =
        downloaded.reason === 'too-large' ? 'too-large' : 'failed';
      await this.recordCourse(link.id, {
        status,
        findings: [
          {
            kind: 'promo',
            entry: link.fileName ?? '(file)',
            detail:
              downloaded.reason === 'too-large'
                ? `larger than the ${Math.round(this.maxBytes / 1024 / 1024)} MB Bot API limit`
                : `could not download: ${downloaded.detail ?? 'unknown error'}`,
          },
        ],
      });
      return { status, findings: [] };
    }

    // A real zero-byte upload is not content. Record it as `no-file` so it is
    // never counted, published, or offered as a download.
    if (downloaded.buf.length === 0) {
      await this.recordCourse(link.id, { status: 'no-file', findings: [] });
      return { status: 'no-file', findings: [] };
    }

    const report: GuardReport = analyzeContent(
      link.fileName ?? 'course.zip',
      downloaded.buf,
      { allowed: this.allowed() },
    );

    // An archive that opens but holds no files is an empty pack, not a course.
    if (report.manifest && report.manifest.entryCount === 0) {
      await this.recordCourse(link.id, { status: 'no-file', findings: [] });
      return { status: 'no-file', findings: [] };
    }

    // A review action from the console carries the exact entries to remove,
    // even when the filename rules would not have caught them.
    const extra = this.parseEntries(link.scanRemoveEntries);
    const removable = [...new Set([...report.removable, ...extra])];
    const shouldClean = opts.clean === true || extra.length > 0;

    if (shouldClean && removable.length) {
      const cleaned = stripContent(downloaded.buf, removable);
      if (cleaned) {
        const uploaded = await this.upload(
          link.fileName ?? 'course.zip',
          cleaned,
          await this.courseThreadId(link.courseId),
        );
        if (uploaded) {
          // Re-scan the copy we are about to deliver. Only findings that
          // survived the strip belong in the review list.
          const residualReport = analyzeContent(
            link.fileName ?? 'course.zip',
            cleaned,
            { allowed: this.allowed() },
          );
          const residual = residualReport.findings;
          await this.recordCourse(link.id, {
            status: 'cleaned',
            findings: residual,
            reviewNeeded: residual.length > 0,
            scanRemoveEntries: null,
            scanReviewAction: null,
            manifest: residualReport.manifest,
            ref: uploaded,
          });
          if (residual.length) {
            await this.alertReview('course', link.id, 'cleaned', residual);
          }
          return { status: 'cleaned', findings: residual };
        }
        // The ads were removable, so this is a transient upload failure, not a
        // content decision. `failed` is retried; `flagged` would sit forever.
        if (this.vaultChatId) {
          await this.recordCourse(link.id, {
            status: 'failed',
            findings: report.findings,
            reviewNeeded: false,
            scanRemoveEntries: null,
            scanReviewAction: null,
            manifest: report.manifest,
          });
          return { status: 'failed', findings: report.findings };
        }
      }
    }

    const status: GuardStatus = report.findings.length ? 'flagged' : 'clean';
    await this.recordCourse(link.id, {
      status,
      findings: report.findings,
      reviewNeeded: report.findings.length > 0,
      scanRemoveEntries: null,
      manifest: report.manifest,
      scanReviewAction: null,
      ref: ref ?? undefined,
    });
    if (report.findings.length) {
      await this.alertReview('course', link.id, status, report.findings);
    }
    return { status, findings: report.findings };
  }

  async scanResource(
    media: Pick<
      ResourceMedia,
      | 'id'
      | 'resourceId'
      | 'fileName'
      | 'fileSizeMb'
      | 'telegramFileId'
      | 'vaultFileId'
      | 'vaultChatId'
      | 'vaultMessageId'
      | 'scanRemoveEntries'
    >,
    opts: { clean?: boolean } = {},
  ): Promise<{ status: GuardStatus; findings: GuardFinding[] }> {
    const quick = this.classifyFile(media.fileName);
    if (quick) {
      await this.recordResource(media.id, {
        status: quick.status,
        findings: quick.findings,
        reviewNeeded: false,
      });
      return quick;
    }

    let ref: StoredRef | null = media.vaultFileId
      ? {
          chatId: Number(media.vaultChatId ?? 0),
          messageId: Number(media.vaultMessageId ?? 0),
          fileId: media.vaultFileId,
        }
      : null;
    if (!ref) {
      ref = await this.vaultCopy(
        media.telegramFileId,
        undefined,
        undefined,
        await this.resourceThreadId(media.resourceId),
      );
      if (ref) {
        await this.prisma.resourceMedia.update({
          where: { id: media.id },
          data: {
            vaultChatId: BigInt(ref.chatId),
            vaultMessageId: BigInt(ref.messageId),
            vaultFileId: ref.fileId,
            vaultedAt: new Date(),
          },
        });
      }
    }

    const fileId = ref?.fileId ?? media.vaultFileId ?? media.telegramFileId;
    if (!fileId) {
      await this.recordResource(media.id, { status: 'no-file', findings: [] });
      return { status: 'no-file', findings: [] };
    }
    if (media.fileSizeMb && media.fileSizeMb * 1024 * 1024 > this.maxBytes) {
      const findings: GuardFinding[] = [
        {
          kind: 'promo',
          entry: media.fileName ?? '(file)',
          detail: `larger than the ${Math.round(this.maxBytes / 1024 / 1024)} MB Bot API limit`,
        },
      ];
      await this.recordResource(media.id, { status: 'too-large', findings });
      return { status: 'too-large', findings };
    }

    const downloaded = await this.download(fileId);
    if (!downloaded.ok) {
      const status: GuardStatus =
        downloaded.reason === 'too-large' ? 'too-large' : 'failed';
      await this.recordResource(media.id, {
        status,
        findings: [
          {
            kind: 'promo',
            entry: media.fileName ?? '(file)',
            detail:
              downloaded.reason === 'too-large'
                ? `larger than the ${Math.round(this.maxBytes / 1024 / 1024)} MB Bot API limit`
                : `could not download: ${downloaded.detail ?? 'unknown error'}`,
          },
        ],
      });
      return { status, findings: [] };
    }

    // A real zero-byte upload is not content. Record it as `no-file` so it is
    // never counted, published, or offered as a download.
    if (downloaded.buf.length === 0) {
      await this.recordResource(media.id, { status: 'no-file', findings: [] });
      return { status: 'no-file', findings: [] };
    }

    const report = analyzeContent(media.fileName ?? 'resource', downloaded.buf, {
      allowed: this.allowed(),
    });

    // An archive that opens but holds no files is an empty pack, not content.
    if (report.manifest && report.manifest.entryCount === 0) {
      await this.recordResource(media.id, { status: 'no-file', findings: [] });
      return { status: 'no-file', findings: [] };
    }

    const extra = this.parseEntries(media.scanRemoveEntries);
    const removable = [...new Set([...report.removable, ...extra])];
    const shouldClean = opts.clean === true || extra.length > 0;

    if (shouldClean && removable.length) {
      const cleaned = stripContent(downloaded.buf, removable);
      if (cleaned) {
        const uploaded = await this.upload(
          media.fileName ?? 'resource.zip',
          cleaned,
          await this.resourceThreadId(media.resourceId),
        );
        if (uploaded) {
          const residualReport = analyzeContent(
            media.fileName ?? 'resource',
            cleaned,
            { allowed: this.allowed() },
          );
          const residual = residualReport.findings;
          await this.recordResource(media.id, {
            status: 'cleaned',
            findings: residual,
            reviewNeeded: residual.length > 0,
            scanRemoveEntries: null,
            scanReviewAction: null,
            manifest: residualReport.manifest,
            ref: uploaded,
          });
          if (residual.length) {
            await this.alertReview('resource', media.id, 'cleaned', residual);
          }
          return { status: 'cleaned', findings: residual };
        }
        if (this.vaultChatId) {
          await this.recordResource(media.id, {
            status: 'failed',
            findings: report.findings,
            reviewNeeded: false,
            scanRemoveEntries: null,
            scanReviewAction: null,
            manifest: report.manifest,
          });
          return { status: 'failed', findings: report.findings };
        }
      }
    }

    const status: GuardStatus = report.findings.length ? 'flagged' : 'clean';
    await this.recordResource(media.id, {
      status,
      findings: report.findings,
      reviewNeeded: report.findings.length > 0,
      scanRemoveEntries: null,
      manifest: report.manifest,
      scanReviewAction: null,
    });
    if (report.findings.length) {
      await this.alertReview('resource', media.id, status, report.findings);
    }
    return { status, findings: report.findings };
  }

  /** Scan a small batch. Two files per scheduled run keeps a serverless call short. */
  async run(opts: { limit?: number; clean?: boolean; vault?: boolean } = {}): Promise<GuardRunResult> {
    const limit = Math.max(1, Math.min(20, opts.limit ?? 2));
    const clean = opts.clean === true;
    const vaultConfigured = Boolean(this.vaultChatId);

    const classified = await this.classifyObvious();
    const vaulted = opts.vault === false ? 0 : await this.vaultPending(limit * 3);

    // Fresh uploads jump the backlog: a file attached today must not wait
    // behind hundreds of older rows. Once they are done, the oldest pending
    // rows fill the rest of the batch.
    const freshSince = new Date(Date.now() - 24 * 60 * 60 * 1000);
    // The API can only download ~19 MB. Larger files belong to the MTProto
    // worker; picking them here wasted the small batch by re-marking them
    // `too-large` on every run.
    const maxMb = this.maxBytes / 1024 / 1024;
    const smallEnough = {
      OR: [{ fileSizeMb: null }, { fileSizeMb: { lte: maxMb } }],
    };
    const freshLinks = await this.prisma.telegramCourseLink.findMany({
      where: {
        scanStatus: { in: ['pending', 'failed'] },
        createdAt: { gte: freshSince },
        ...smallEnough,
      },
      orderBy: { createdAt: 'desc' },
      take: limit,
      select: {
        id: true,
        courseId: true,
        fileName: true,
        fileSizeMb: true,
        fileId: true,
        vaultFileId: true,
        vaultChatId: true,
        vaultMessageId: true,
        chatId: true,
        fileMessageId: true,
        scanRemoveEntries: true,
      },
    });
    const olderRoom = limit - freshLinks.length;
    const links =
      olderRoom > 0
        ? [
            ...freshLinks,
            ...(await this.prisma.telegramCourseLink.findMany({
              where: {
                scanStatus: { in: ['pending', 'failed'] },
                createdAt: { lt: freshSince },
                ...smallEnough,
              },
              orderBy: { createdAt: 'asc' },
              take: olderRoom,
              select: {
                id: true,
                courseId: true,
                fileName: true,
                fileSizeMb: true,
                fileId: true,
                vaultFileId: true,
                vaultChatId: true,
                vaultMessageId: true,
                chatId: true,
                fileMessageId: true,
                scanRemoveEntries: true,
              },
            })),
          ]
        : freshLinks;
    const media = await this.prisma.resourceMedia.findMany({
      where: {
        scanStatus: { in: ['pending', 'failed'] },
        telegramFileId: { not: null },
        ...smallEnough,
      },
      orderBy: { id: 'asc' },
      take: Math.max(1, limit - links.length),
      select: {
        id: true,
        resourceId: true,
        fileName: true,
        fileSizeMb: true,
        telegramFileId: true,
        vaultFileId: true,
        vaultChatId: true,
        vaultMessageId: true,
        scanRemoveEntries: true,
      },
    });

    const results: GuardRunResult['results'] = [];
    let scanned = 0;
    let flagged = 0;
    let cleaned = 0;

    const courseNames = new Map<string, string>();
    if (links.length) {
      const courses = await this.prisma.course.findMany({
        where: { id: { in: links.map((l) => l.courseId) } },
        select: { id: true, title: true },
      });
      for (const course of courses) courseNames.set(course.id, course.title);
    }

    for (const link of links) {
      const out = await this.scanCourseLink(link, { clean });
      scanned++;
      if (out.status === 'flagged') flagged++;
      if (out.status === 'cleaned') cleaned++;
      results.push({
        kind: 'course',
        id: link.id,
        name: `${courseNames.get(link.courseId) ?? link.courseId} · ${link.fileName ?? 'file'}`,
        status: out.status,
        findings: out.findings.length,
      });
    }

    const resourceNames = new Map<string, string>();
    if (media.length) {
      const resources = await this.prisma.resource.findMany({
        where: { id: { in: media.map((m) => m.resourceId) } },
        select: { id: true, title: true },
      });
      for (const resource of resources) resourceNames.set(resource.id, resource.title);
    }

    for (const item of media) {
      const out = await this.scanResource(item, { clean });
      scanned++;
      if (out.status === 'flagged') flagged++;
      if (out.status === 'cleaned') cleaned++;
      results.push({
        kind: 'resource',
        id: item.id,
        name: `${resourceNames.get(item.resourceId) ?? item.resourceId} · ${item.fileName ?? 'file'}`,
        status: out.status,
        findings: out.findings.length,
      });
    }

    // The API cannot fetch these itself; they are the MTProto worker's queue.
    // Reporting the count lets the small guard workflow wake that worker
    // instead of leaving a >19 MB pack waiting for an unreliable hourly cron.
    // A crashed run leaves rows in `processing`; the worker reclaims them after
    // an hour, so an old claim also counts as work waiting.
    const staleClaim = new Date(Date.now() - 60 * 60 * 1000);
    const pendingWhere = {
      fileSizeMb: { gte: maxMb, lte: 1900 },
      OR: [
        { scanStatus: { in: ['pending', 'too-large', 'failed'] } },
        { scanStatus: 'processing', scannedAt: { lt: staleClaim } },
      ],
    };
    const [largeLinks, largeMedia] = await Promise.all([
      this.prisma.telegramCourseLink.count({ where: pendingWhere }),
      this.prisma.resourceMedia.count({ where: pendingWhere }),
    ]);
    const largePending = largeLinks + largeMedia;

    // Above the bot's 1900 MB ceiling only the dedicated account can fetch the
    // file. Count those separately so the watchdog starts the right shard
    // instead of waking the bot worker forever on a file it cannot open.
    const userWhere = {
      fileSizeMb: { gt: 1900, lte: 4000 },
      OR: pendingWhere.OR,
    };
    const [largeUserLinks, largeUserMedia] = await Promise.all([
      this.prisma.telegramCourseLink.count({ where: userWhere }),
      this.prisma.resourceMedia.count({ where: userWhere }),
    ]);
    const largeUserPending = largeUserLinks + largeUserMedia;

    return {
      vaulted,
      scanned,
      flagged,
      cleaned,
      classified,
      skipped: Math.max(0, limit - links.length - media.length),
      vaultConfigured,
      largePending,
      largeUserPending,
      results,
    };
  }

  private parseFindings(raw: string | null): GuardFinding[] {
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw) as GuardFinding[];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  async summary(): Promise<GuardSummary> {
    const [
      courseCounts,
      resourceCounts,
      links,
      unsupportedLinks,
      media,
      unsupportedMedia,
      courseCovered,
      mediaCovered,
      linkTotal,
      mediaTotal,
    ] = await Promise.all([
      this.prisma.telegramCourseLink.groupBy({
        by: ['scanStatus'],
        _count: { _all: true },
      }),
      this.prisma.resourceMedia.groupBy({
        by: ['scanStatus'],
        _count: { _all: true },
      }),
      this.prisma.telegramCourseLink.findMany({
        where: { scanStatus: { in: ['flagged', 'cleaned'] } },
        orderBy: { scannedAt: 'desc' },
        take: 40,
        select: {
          id: true,
          courseId: true,
          fileName: true,
          scanStatus: true,
          scanFindings: true,
          scannedAt: true,
          reviewNeeded: true,
          scanReviewAction: true,
          scanRemoveEntries: true,
        },
      }),
      // An unopenable archive is old news by `scannedAt` and would fall out of
      // the 40-row window behind newer cleaned packs. It still needs a person,
      // so keep it in its own small list and merge it below.
      this.prisma.telegramCourseLink.findMany({
        where: { scanStatus: 'unsupported' },
        orderBy: { scannedAt: 'desc' },
        take: 20,
        select: {
          id: true,
          courseId: true,
          fileName: true,
          scanStatus: true,
          scanFindings: true,
          scannedAt: true,
          reviewNeeded: true,
          scanReviewAction: true,
          scanRemoveEntries: true,
        },
      }),
      this.prisma.resourceMedia.findMany({
        where: { scanStatus: { in: ['flagged', 'cleaned'] } },
        orderBy: { scannedAt: 'desc' },
        take: 40,
        select: {
          id: true,
          resourceId: true,
          fileName: true,
          scanStatus: true,
          scanFindings: true,
          scannedAt: true,
          reviewNeeded: true,
          scanReviewAction: true,
          scanRemoveEntries: true,
        },
      }),
      this.prisma.resourceMedia.findMany({
        where: { scanStatus: 'unsupported' },
        orderBy: { scannedAt: 'desc' },
        take: 20,
        select: {
          id: true,
          resourceId: true,
          fileName: true,
          scanStatus: true,
          scanFindings: true,
          scannedAt: true,
          reviewNeeded: true,
          scanReviewAction: true,
          scanRemoveEntries: true,
        },
      }),
      this.prisma.telegramCourseLink.count({ where: { vaultFileId: { not: null } } }),
      this.prisma.resourceMedia.count({ where: { vaultFileId: { not: null } } }),
      this.prisma.telegramCourseLink.count(),
      this.prisma.resourceMedia.count(),
    ]);

    links.unshift(...unsupportedLinks);
    media.unshift(...unsupportedMedia);

    const courses = Object.fromEntries(
      courseCounts.map((row) => [row.scanStatus, row._count._all]),
    );
    const resources = Object.fromEntries(
      resourceCounts.map((row) => [row.scanStatus, row._count._all]),
    );

    const courseIds = [...new Set(links.map((l) => l.courseId))];
    const resourceIds = [...new Set(media.map((m) => m.resourceId))];
    const [courseRows, resourceRows] = await Promise.all([
      this.prisma.course.findMany({
        where: { id: { in: courseIds } },
        select: { id: true, title: true, slug: true },
      }),
      this.prisma.resource.findMany({
        where: { id: { in: resourceIds } },
        select: { id: true, title: true, slug: true },
      }),
    ]);
    const courseMap = new Map(courseRows.map((c) => [c.id, c]));
    const resourceMap = new Map(resourceRows.map((r) => [r.id, r]));

    const rows: GuardSummary['flagged'] = [
      ...links.map((link) => {
        const course = courseMap.get(link.courseId);
        return {
          kind: 'course' as const,
          id: link.id,
          title: course?.title ?? link.courseId,
          slug: course?.slug ?? '',
          fileName: link.fileName,
          status: link.scanStatus,
          findings: this.parseFindings(link.scanFindings),
          scannedAt: link.scannedAt?.toISOString() ?? null,
          reviewNeeded: link.reviewNeeded,
          action: link.scanReviewAction,
          entries: this.parseEntries(link.scanRemoveEntries),
        };
      }),
      ...media.map((item) => {
        const resource = resourceMap.get(item.resourceId);
        return {
          kind: 'resource' as const,
          id: item.id,
          title: resource?.title ?? item.resourceId,
          slug: resource?.slug ?? '',
          fileName: item.fileName,
          status: item.scanStatus,
          findings: this.parseFindings(item.scanFindings),
          scannedAt: item.scannedAt?.toISOString() ?? null,
          reviewNeeded: item.reviewNeeded,
          action: item.scanReviewAction,
          entries: this.parseEntries(item.scanRemoveEntries),
        };
      }),
    ].sort((a, b) => (b.scannedAt ?? '').localeCompare(a.scannedAt ?? ''));

    // `flagged` is the whole recent list; `review` is the actionable subset.
    // Legacy flagged rows predate `reviewNeeded`, so include them too — unless
    // an operator already chose `replace`, which holds the pack deliberately
    // and must not keep asking for the same decision.
    const review = rows.filter(
      (row) =>
        row.action !== 'replace' &&
        (row.reviewNeeded || row.status === 'flagged' || row.status === 'unsupported'),
    );

    return {
      vaultConfigured: Boolean(this.vaultChatId),
      vaultTarget: this.vaultTarget,
      maxMb: Math.round(this.maxBytes / 1024 / 1024),
      courses,
      resources,
      vault: { covered: courseCovered + mediaCovered, total: linkTotal + mediaTotal },
      review,
      flagged: rows,
    };
  }

  /**
   * Apply an operator's review choice.
   *
   * `remove` does not rewrite anything here; it queues the exact entries for
   * the next worker pass and clears the alert flag so a new alert can fire if
   * the residual is still there. `keep` accepts the pack as it is. `replace`
   * takes it out of review and holds it until the operator uploads a new pack.
   */
  async review(
    kind: 'course' | 'resource',
    id: string,
    action: 'remove' | 'keep' | 'replace',
    entries?: string[],
  ): Promise<{ ok: true; action: string; entries: string[] }> {
    if (kind === 'course') {
      const row = await this.prisma.telegramCourseLink.findUnique({
        where: { id },
        select: { scanFindings: true, scanStatus: true },
      });
      if (!row) throw new BadRequestException('That course file no longer exists.');

      if (action === 'remove') {
        const chosen =
          entries?.filter(Boolean) ??
          this.parseFindings(row.scanFindings)
            .map((finding) => finding.entry)
            .filter((entry) => entry && entry !== '(archive)');
        const unique = [...new Set(chosen)];
        if (!unique.length) {
          throw new BadRequestException(
            'No removable entry was found. Use Keep as-is or Replace the pack instead.',
          );
        }
        await this.prisma.telegramCourseLink.update({
          where: { id },
          data: {
            scanStatus: 'pending',
            scanPriorityAt: new Date(),
            reviewNeeded: true,
            reviewAlertedAt: null,
            scanRemoveEntries: JSON.stringify(unique),
            scanReviewAction: 'remove',
          },
        });
        return { ok: true, action, entries: unique };
      }

      if (action === 'keep') {
        await this.prisma.telegramCourseLink.update({
          where: { id },
          data: {
            // A flagged or unopenable row has no cleaned copy; `kept` means
            // "deliver the original after review". A cleaned row stays
            // `cleaned`, because its stripped copy is already the better one.
            scanStatus:
              row.scanStatus === 'flagged' || row.scanStatus === 'unsupported'
                ? 'kept'
                : row.scanStatus,
            reviewNeeded: false,
            scanRemoveEntries: null,
            scanReviewAction: 'kept',
          },
        });
        return { ok: true, action, entries: [] };
      }

      await this.prisma.telegramCourseLink.update({
        where: { id },
        data: {
          // Stay held until a replacement is attached. Do not requeue the old
          // file, or the same finding simply comes back.
          scanStatus: 'flagged',
          reviewNeeded: false,
          reviewAlertedAt: null,
          scanRemoveEntries: null,
          scanReviewAction: 'replace',
        },
      });
      return { ok: true, action, entries: [] };
    }

    const row = await this.prisma.resourceMedia.findUnique({
      where: { id },
      select: { scanFindings: true, scanStatus: true },
    });
    if (!row) throw new BadRequestException('That resource file no longer exists.');

    if (action === 'remove') {
      const chosen =
        entries?.filter(Boolean) ??
        this.parseFindings(row.scanFindings)
          .map((finding) => finding.entry)
          .filter((entry) => entry && entry !== '(archive)');
      const unique = [...new Set(chosen)];
      if (!unique.length) {
        throw new BadRequestException(
          'No removable entry was found. Use Keep as-is or Replace the pack instead.',
        );
      }
      await this.prisma.resourceMedia.update({
        where: { id },
        data: {
          scanStatus: 'pending',
          reviewNeeded: true,
          reviewAlertedAt: null,
          scanRemoveEntries: JSON.stringify(unique),
          scanReviewAction: 'remove',
        },
      });
      return { ok: true, action, entries: unique };
    }

    if (action === 'keep') {
      await this.prisma.resourceMedia.update({
        where: { id },
        data: {
          scanStatus: row.scanStatus === 'flagged' ? 'kept' : row.scanStatus,
          reviewNeeded: false,
          scanRemoveEntries: null,
          scanReviewAction: 'kept',
        },
      });
      return { ok: true, action, entries: [] };
    }

    await this.prisma.resourceMedia.update({
      where: { id },
      data: {
        scanStatus: 'flagged',
        reviewNeeded: false,
        reviewAlertedAt: null,
        scanRemoveEntries: null,
        scanReviewAction: 'replace',
      },
    });
    return { ok: true, action, entries: [] };
  }
}

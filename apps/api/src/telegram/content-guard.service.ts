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
import { Injectable, Logger } from '@nestjs/common';
import type { ResourceMedia, TelegramCourseLink } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  GuardFinding,
  GuardReport,
  analyzeContent,
  classifyUninspectable,
  stripContent,
} from './content-guard';
import { classifyObvious as classifyObviousRows } from './content-guard-bulk';

export type GuardStatus =
  | 'pending'
  | 'clean'
  | 'flagged'
  | 'cleaned'
  | 'too-large'
  | 'media-only'
  | 'unsupported'
  | 'no-file'
  | 'failed';

interface StoredRef {
  chatId: number;
  messageId: number;
  fileId: string;
}

export interface GuardRunResult {
  vaulted: number;
  scanned: number;
  flagged: number;
  cleaned: number;
  /** Rows cleared in bulk as media-only/unsupported before the batch scan. */
  classified: number;
  skipped: number;
  vaultConfigured: boolean;
  results: {
    kind: 'course' | 'resource';
    id: string;
    name: string;
    status: GuardStatus;
    findings: number;
  }[];
}

export interface GuardSummary {
  vaultConfigured: boolean;
  vaultTarget: 'channel' | 'admin-dm' | 'off';
  maxMb: number;
  courses: Record<string, number>;
  resources: Record<string, number>;
  vault: { covered: number; total: number };
  flagged: {
    kind: 'course' | 'resource';
    id: string;
    title: string;
    slug: string;
    fileName: string | null;
    status: string;
    findings: GuardFinding[];
    scannedAt: string | null;
  }[];
}

@Injectable()
export class ContentGuardService {
  private readonly logger = new Logger(ContentGuardService.name);

  constructor(private readonly prisma: PrismaService) {}

  private get token(): string {
    return process.env.TELEGRAM_BOT_TOKEN || '';
  }

  /**
   * The private channel if one is configured; otherwise the first operator's
   * DM with the bot. The DM fallback needs no setup and still gives the file a
   * bot-owned message that outlives the source post — it is simply less tidy
   * than a dedicated channel.
   */
  private get vaultChatId(): number | null {
    const raw = (process.env.TELEGRAM_VAULT_CHAT_ID || '').trim();
    if (raw) {
      const id = Number(raw);
      if (Number.isFinite(id)) return id;
    }
    const admin = (process.env.TELEGRAM_ADMIN_IDS || '')
      .split(',')
      .map((value) => Number(value.trim()))
      .find((id) => Number.isFinite(id) && id > 0);
    return admin ?? null;
  }

  private get vaultTarget(): 'channel' | 'admin-dm' | 'off' {
    if ((process.env.TELEGRAM_VAULT_CHAT_ID || '').trim()) return 'channel';
    return this.vaultChatId ? 'admin-dm' : 'off';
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
        };
      }
      if (chatId != null && messageId != null) {
        const res = await this.api('forwardMessage', {
          chat_id: vault,
          from_chat_id: Number(chatId),
          message_id: Number(messageId),
          disable_notification: true,
          protect_content: true,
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
  ): Promise<StoredRef | null> {
    const vault = this.vaultChatId;
    if (!vault) return null;
    try {
      const form = new FormData();
      form.append('chat_id', String(vault));
      form.append('disable_notification', 'true');
      form.append('caption', `Syncourse cleaned copy · ${fileName}`);
      form.append('protect_content', 'true');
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
      };
    } catch (err) {
      this.logger.warn(`clean upload error: ${(err as Error).message}`);
      return null;
    }
  }

  private findingsJson(findings: GuardFinding[]): string | null {
    return findings.length ? JSON.stringify(findings) : null;
  }

  private async recordCourse(
    id: string,
    data: {
      status: GuardStatus;
      findings: GuardFinding[];
      ref?: StoredRef | null;
    },
  ): Promise<void> {
    const ref = data.ref;
    await this.prisma.telegramCourseLink.update({
      where: { id },
      data: {
        scanStatus: data.status,
        scanFindings: this.findingsJson(data.findings),
        scannedAt: new Date(),
        ...(ref
          ? {
              vaultChatId: BigInt(ref.chatId),
              vaultMessageId: BigInt(ref.messageId),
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
    },
  ): Promise<void> {
    const ref = data.ref;
    await this.prisma.resourceMedia.update({
      where: { id },
      data: {
        scanStatus: data.status,
        scanFindings: this.findingsJson(data.findings),
        scannedAt: new Date(),
        ...(ref
          ? {
              vaultChatId: BigInt(ref.chatId),
              vaultMessageId: BigInt(ref.messageId),
              vaultFileId: ref.fileId,
              vaultedAt: new Date(),
            }
          : {}),
      },
    });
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
      select: { id: true, fileId: true, chatId: true, fileMessageId: true },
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
              select: { id: true, fileId: true, chatId: true, fileMessageId: true },
            })),
          ]
        : freshLinks;
    const media = await this.prisma.resourceMedia.findMany({
      where: { vaultFileId: null, telegramFileId: { not: null } },
      orderBy: { id: 'asc' },
      take: limit,
      select: { id: true, telegramFileId: true },
    });
    let done = 0;
    for (const link of links) {
      const ref = await this.vaultCopy(link.fileId, link.chatId, link.fileMessageId);
      if (!ref) continue;
      await this.prisma.telegramCourseLink.update({
        where: { id: link.id },
        data: {
          vaultChatId: BigInt(ref.chatId),
          vaultMessageId: BigInt(ref.messageId),
          vaultFileId: ref.fileId,
          vaultedAt: new Date(),
        },
      });
      done++;
    }
    for (const item of media) {
      const ref = await this.vaultCopy(item.telegramFileId);
      if (!ref) continue;
      await this.prisma.resourceMedia.update({
        where: { id: item.id },
        data: {
          vaultChatId: BigInt(ref.chatId),
          vaultMessageId: BigInt(ref.messageId),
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
   * Videos, audio and images are `media-only`; RAR/7z/split archives are
   * `unsupported`. Neither is ever reported as `clean`, because we did not
   * inspect them.
   */
  private classifyFile(
    fileName: string | null,
  ): { status: GuardStatus; findings: GuardFinding[] } | null {
    const quick = classifyUninspectable(fileName);
    if (!quick) return null;
    if (quick.status === 'media-only') {
      return { status: 'media-only', findings: [] };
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
    >,
    opts: { clean?: boolean } = {},
  ): Promise<{ status: GuardStatus; findings: GuardFinding[] }> {
    const quick = this.classifyFile(link.fileName);
    if (quick) {
      await this.recordCourse(link.id, { status: quick.status, findings: quick.findings });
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
      ref = await this.vaultCopy(link.fileId, link.chatId, link.fileMessageId);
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

    const report: GuardReport = analyzeContent(
      link.fileName ?? 'course.zip',
      downloaded.buf,
      { allowed: this.allowed() },
    );

    if (opts.clean && report.removable.length) {
      const cleaned = stripContent(downloaded.buf, report.removable);
      if (cleaned) {
        const uploaded = await this.upload(
          link.fileName ?? 'course.zip',
          cleaned,
        );
        if (uploaded) {
          await this.recordCourse(link.id, {
            status: 'cleaned',
            findings: report.findings,
            ref: uploaded,
          });
          return { status: 'cleaned', findings: report.findings };
        }
      }
    }

    const status: GuardStatus = report.findings.length ? 'flagged' : 'clean';
    await this.recordCourse(link.id, {
      status,
      findings: report.findings,
      ref: ref ?? undefined,
    });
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
    >,
    opts: { clean?: boolean } = {},
  ): Promise<{ status: GuardStatus; findings: GuardFinding[] }> {
    const quick = this.classifyFile(media.fileName);
    if (quick) {
      await this.recordResource(media.id, { status: quick.status, findings: quick.findings });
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
      ref = await this.vaultCopy(media.telegramFileId);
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

    const report = analyzeContent(media.fileName ?? 'resource', downloaded.buf, {
      allowed: this.allowed(),
    });

    if (opts.clean && report.removable.length) {
      const cleaned = stripContent(downloaded.buf, report.removable);
      if (cleaned) {
        const uploaded = await this.upload(media.fileName ?? 'resource.zip', cleaned);
        if (uploaded) {
          await this.recordResource(media.id, {
            status: 'cleaned',
            findings: report.findings,
            ref: uploaded,
          });
          return { status: 'cleaned', findings: report.findings };
        }
      }
    }

    const status: GuardStatus = report.findings.length ? 'flagged' : 'clean';
    await this.recordResource(media.id, { status, findings: report.findings });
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
    const freshLinks = await this.prisma.telegramCourseLink.findMany({
      where: {
        scanStatus: { in: ['pending', 'failed'] },
        createdAt: { gte: freshSince },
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
              },
            })),
          ]
        : freshLinks;
    const media = await this.prisma.resourceMedia.findMany({
      where: {
        scanStatus: { in: ['pending', 'failed'] },
        telegramFileId: { not: null },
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

    return {
      vaulted,
      scanned,
      flagged,
      cleaned,
      classified,
      skipped: Math.max(0, limit - links.length - media.length),
      vaultConfigured,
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
    const [courseCounts, resourceCounts, links, media, courseCovered, mediaCovered, linkTotal, mediaTotal] =
      await Promise.all([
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
          },
        }),
        this.prisma.telegramCourseLink.count({ where: { vaultFileId: { not: null } } }),
        this.prisma.resourceMedia.count({ where: { vaultFileId: { not: null } } }),
        this.prisma.telegramCourseLink.count(),
        this.prisma.resourceMedia.count(),
      ]);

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

    const flagged: GuardSummary['flagged'] = [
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
        };
      }),
    ].sort((a, b) => (b.scannedAt ?? '').localeCompare(a.scannedAt ?? ''));

    return {
      vaultConfigured: Boolean(this.vaultChatId),
      vaultTarget: this.vaultTarget,
      maxMb: Math.round(this.maxBytes / 1024 / 1024),
      courses,
      resources,
      vault: { covered: courseCovered + mediaCovered, total: linkTotal + mediaTotal },
      flagged,
    };
  }
}

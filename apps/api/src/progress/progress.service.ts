import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { PDFDocument, PDFFont, StandardFonts, rgb } from 'pdf-lib';
import { PrismaService } from '../prisma/prisma.service';
import { earlyAccessUntil, isEarlyAccess } from '../common/early-access';
import { pdfText } from '../common/pdf-text';
import { HAS_BYTES_WHERE } from '../common/file-rules';
import { AccessService } from '../payments/access.service';

const APP_URL = () => (process.env.PUBLIC_APP_URL || 'https://syncourse.pages.dev').replace(/\/+$/, '');

/** Two short groups, easy to read over the phone and impossible to guess. */
function newSerial(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = randomBytes(8);
  const chars = Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('');
  return `SYN-${chars.slice(0, 4)}-${chars.slice(4, 8)}`;
}

@Injectable()
export class ProgressService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
  ) {}

  private async isPremium(userId?: string): Promise<boolean> {
    if (!userId) return false;
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { planType: true, planExpiresAt: true },
    });
    return !!user && user.planType === 'premium' && (!user.planExpiresAt || user.planExpiresAt > new Date());
  }

  /**
   * A purchased course is unlocked even without a plan, and a subscription
   * grant counts as unlocked for the course it covers. Early access still needs
   * either a plan or a grant for that course — a free course inside its
   * Premium-first week is not open just because it is free.
   */
  private async courseUnlocked(
    userId: string | undefined,
    course: { id: string; isPremium: boolean; publishedAt?: Date | null },
  ): Promise<boolean> {
    const early = isEarlyAccess(course.publishedAt);
    if (!course.isPremium && !early) return true;
    if (await this.isPremium(userId)) return true;
    if (!userId) return false;
    const ent = await this.access.entitlement(userId, course).catch(() => null);
    // A free course's entitlement says `canDownload: true` for everyone, so an
    // early-access free course may only be unlocked by a real grant.
    return course.isPremium ? Boolean(ent?.canDownload) : Boolean(ent?.owned);
  }

  /**
   * Mark one lesson complete (or clear it). Progress is free, but a locked
   * premium lesson cannot be marked by someone who has not unlocked it.
   */
  async setLessonProgress(userId: string, lessonId: string, completed: boolean) {
    const lesson = await this.prisma.lesson.findUnique({
      where: { id: lessonId },
      select: { course: { select: { slug: true } } },
    });
    if (!lesson) throw new NotFoundException('Lesson not found');
    return this.setCourseUnitProgress(userId, lesson.course.slug, lessonId, completed);
  }

  /**
   * Mark one unit of a course complete. A course with Lesson rows uses lessons;
   * a Telegram archive (no lessons) uses each file as the unit instead, so the
   * same progress bar and certificate work for the content that actually exists.
   */
  async setCourseUnitProgress(
    userId: string,
    courseIdOrSlug: string,
    unitId: string,
    completed: boolean,
  ) {
    const course = await this.prisma.course.findFirst({
      where: { deletedAt: null, OR: [{ id: courseIdOrSlug }, { slug: courseIdOrSlug }] },
      select: {
        id: true,
        slug: true,
        isPremium: true,
        publishedAt: true,
        sections: { select: { lessons: { select: { id: true, isPreview: true } } } },
        telegramFiles: { where: HAS_BYTES_WHERE, select: { id: true } },
      },
    });
    if (!course) throw new NotFoundException('Course not found');

    const lessons = course.sections.flatMap((s) => s.lessons);
    if (lessons.length > 0) {
      const lesson = lessons.find((l) => l.id === unitId);
      if (!lesson) throw new NotFoundException('That lesson is not part of this course.');

      const early = isEarlyAccess(course.publishedAt);
      if ((early || (course.isPremium && !lesson.isPreview)) && !(await this.courseUnlocked(userId, course))) {
        throw new ForbiddenException(
          early
            ? 'This lesson opens to everyone soon — Premium members have it first'
            : 'This lesson is part of Premium',
        );
      }

      if (completed) {
        await this.prisma.lessonProgress.upsert({
          where: { userId_lessonId: { userId, lessonId: unitId } },
          create: { userId, lessonId: unitId },
          update: {},
        });
      } else {
        await this.prisma.lessonProgress.deleteMany({ where: { userId, lessonId: unitId } });
      }
    } else {
      const file = course.telegramFiles.find((f) => f.id === unitId);
      if (!file) throw new NotFoundException('That module is not part of this course.');

      if (completed) {
        // Progress is a record of what the reader actually has. Marking before
        // downloading made the bar and the certificate meaningless; the bot and
        // the app both write a DownloadEvent when a file is delivered.
        const downloaded = await this.prisma.downloadEvent.count({
          where: { userId, courseId: course.id },
        });
        if (downloaded === 0) {
          throw new BadRequestException(
            'Download this course first — progress starts once the files are in your library.',
          );
        }
        if (!(await this.courseUnlocked(userId, course))) {
          throw new ForbiddenException(
            isEarlyAccess(course.publishedAt)
              ? 'This course opens to everyone soon — Premium members have it first'
              : 'This course is part of Premium',
          );
        }
        await this.prisma.courseFileProgress.upsert({
          where: { userId_courseFileId: { userId, courseFileId: unitId } },
          create: { userId, courseFileId: unitId, courseId: course.id },
          update: {},
        });
      } else {
        await this.prisma.courseFileProgress.deleteMany({
          where: { userId, courseFileId: unitId },
        });
      }
    }

    return this.courseProgress(course.slug, userId);
  }

  /** Progress for one course, plus the certificate if it exists. */
  async courseProgress(slug: string, userId?: string) {
    const course = await this.prisma.course.findUnique({
      where: { slug },
      select: {
        id: true,
        slug: true,
        title: true,
        isPremium: true,
        publishedAt: true,
        sections: {
          orderBy: { orderIndex: 'asc' },
          select: {
            title: true,
            lessons: {
              orderBy: { orderIndex: 'asc' },
              select: { id: true, title: true, durationSec: true, isPreview: true },
            },
          },
        },
        telegramFiles: {
          where: HAS_BYTES_WHERE,
          orderBy: [{ moduleOrder: 'asc' }, { partIndex: 'asc' }],
          select: {
            id: true,
            fileName: true,
            caption: true,
            fileSizeMb: true,
            moduleTitle: true,
            partIndex: true,
          },
        },
        certificates: userId
          ? { where: { userId }, select: { serial: true, issuedAt: true } }
          : false,
      },
    });
    if (!course) throw new NotFoundException('Course not found');

    const lessonUnits = course.sections.flatMap((s) =>
      s.lessons.map((l) => ({
        id: l.id,
        title: l.title,
        sectionTitle: s.title,
        durationSec: l.durationSec,
        isPreview: l.isPreview,
        sizeMb: null as number | null,
      })),
    );
    const fileUnits = course.telegramFiles.map((f, i) => {
      const base =
        f.caption?.trim() ||
        f.fileName?.trim() ||
        (f.moduleTitle ? `${f.moduleTitle} — part ${f.partIndex}` : `Module ${i + 1}`);
      return {
        id: f.id,
        // Part 2 of a module often repeats the same file name; the suffix is
        // what makes two rows distinguishable in the list.
        title:
          f.partIndex > 1 && !base.toLowerCase().includes(`part ${f.partIndex}`)
            ? `${base} (part ${f.partIndex})`
            : base,
        sectionTitle: f.moduleTitle,
        durationSec: 0,
        isPreview: false,
        sizeMb: f.fileSizeMb,
      };
    });

    // Lessons win when a course has them; otherwise the archive files are the
    // units. A course with neither has nothing to track.
    const unitType: 'lesson' | 'file' | 'none' =
      lessonUnits.length > 0 ? 'lesson' : fileUnits.length > 0 ? 'file' : 'none';
    const units = unitType === 'lesson' ? lessonUnits : unitType === 'file' ? fileUnits : [];

    let completedIds = new Set<string>();
    if (userId && units.length > 0) {
      if (unitType === 'lesson') {
        const rows = await this.prisma.lessonProgress.findMany({
          where: { userId, lessonId: { in: units.map((u) => u.id) } },
          select: { lessonId: true },
        });
        completedIds = new Set(rows.map((r) => r.lessonId));
      } else {
        const rows = await this.prisma.courseFileProgress.findMany({
          where: { userId, courseFileId: { in: units.map((u) => u.id) } },
          select: { courseFileId: true },
        });
        completedIds = new Set(rows.map((r) => r.courseFileId));
      }
    }

    const total = units.length;
    const completed = units.filter((u) => completedIds.has(u.id)).length;
    const pct = total === 0 ? 0 : Math.round((completed / total) * 100);
    const premiumActive = await this.isPremium(userId);
    // Archive progress can only be marked after the reader has actually taken
    // the course. A lesson-mode course is watched in place, so its download
    // event is not a prerequisite.
    const downloaded =
      userId && unitType === 'file'
        ? (await this.prisma.downloadEvent.count({
            where: { userId, courseId: course.id },
          })) > 0
        : false;
    const certificate = userId ? course.certificates?.[0] ?? null : null;
    // A certificate belongs to the course, not to the plan: a bought course
    // qualifies even after a subscription ends, and a free course always does.
    const unlocked = await this.courseUnlocked(userId, course);

    return {
      courseId: course.id,
      slug: course.slug,
      title: course.title,
      unitType,
      unitLabel: unitType === 'file' ? 'module' : 'lesson',
      total,
      completed,
      pct,
      premiumActive,
      downloaded,
      earlyAccessUntil: isEarlyAccess(course.publishedAt)
        ? earlyAccessUntil(course.publishedAt)?.toISOString() ?? null
        : null,
      canIssue: Boolean(userId) && unlocked && total > 0 && completed === total && !certificate,
      certificate: certificate
        ? {
            serial: certificate.serial,
            issuedAt: certificate.issuedAt,
            verifyUrl: `${APP_URL()}/certificates/${certificate.serial}`,
            pdfUrl: `${APP_URL()}/api/certificates/${certificate.serial}/pdf`,
          }
        : null,
      units: units.map((u) => ({ ...u, completed: completedIds.has(u.id) })),
      // Older clients read `lessons`; keep the key valid without pretending an
      // archive file is a lesson.
      lessons:
        unitType === 'lesson'
          ? units.map((u) => ({ ...u, completed: completedIds.has(u.id) }))
          : [],
    };
  }

  /**
   * Issue the certificate of completion once every lesson is marked complete.
   * A finished course qualifies whether it was opened by a pass or bought on
   * its own, so a purchase does not lose a benefit the comparison promises.
   * Idempotent: asking twice returns the same serial instead of minting a
   * second one, and the unique (user, course) index is the real guard.
   */
  async issueCertificate(userId: string, courseIdOrSlug: string) {
    const course = await this.prisma.course.findFirst({
      where: {
        deletedAt: null,
        OR: [{ id: courseIdOrSlug }, { slug: courseIdOrSlug }],
      },
      select: {
        id: true,
        slug: true,
        title: true,
        isPremium: true,
        publishedAt: true,
        sections: { select: { lessons: { select: { id: true } } } },
        telegramFiles: { where: HAS_BYTES_WHERE, select: { id: true } },
      },
    });
    if (!course) throw new NotFoundException('Course not found');

    const existing = await this.prisma.certificate.findUnique({
      where: { userId_courseId: { userId, courseId: course.id } },
    });
    if (existing) return this.certificatePayload(existing.serial);

    if (!(await this.courseUnlocked(userId, course))) {
      throw new ForbiddenException('Unlock this course before issuing its certificate');
    }

    const lessonIds = course.sections.flatMap((s) => s.lessons.map((l) => l.id));
    const fileIds = course.telegramFiles.map((f) => f.id);
    const isFileMode = lessonIds.length === 0;
    const unitIds = isFileMode ? fileIds : lessonIds;
    if (unitIds.length === 0) {
      throw new BadRequestException('This course has no trackable modules yet.');
    }

    const completed = isFileMode
      ? await this.prisma.courseFileProgress.count({
          where: { userId, courseId: course.id, courseFileId: { in: unitIds } },
        })
      : await this.prisma.lessonProgress.count({
          where: { userId, lessonId: { in: unitIds } },
        });
    if (completed < unitIds.length) {
      throw new BadRequestException(
        `Mark all ${unitIds.length} ${isFileMode ? 'modules' : 'lessons'} complete first — ${completed} done.`,
      );
    }

    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        const row = await this.prisma.certificate.create({
          data: { serial: newSerial(), userId, courseId: course.id },
        });
        return this.certificatePayload(row.serial);
      } catch {
        // A serial collision is vanishingly rare; a concurrent second request
        // for the same user+course is not, so look that one up and return it.
        const raced = await this.prisma.certificate.findUnique({
          where: { userId_courseId: { userId, courseId: course.id } },
        });
        if (raced) return this.certificatePayload(raced.serial);
      }
    }
    throw new BadRequestException('Could not issue a certificate. Try again.');
  }

  private async certificatePayload(serial: string) {
    const row = await this.prisma.certificate.findUnique({
      where: { serial },
      include: {
        course: {
          select: { title: true, slug: true, _count: { select: { lessons: true } } },
        },
        user: { select: { name: true } },
      },
    });
    if (!row) throw new NotFoundException('Certificate not found');
    return {
      serial: row.serial,
      issuedAt: row.issuedAt,
      learnerName: row.user.name,
      courseTitle: row.course.title,
      courseSlug: row.course.slug,
      unitLabel: row.course._count.lessons > 0 ? 'lesson' : 'module',
      verifyUrl: `${APP_URL()}/certificates/${row.serial}`,
      pdfUrl: `${APP_URL()}/api/certificates/${row.serial}/pdf`,
    };
  }

  /** Public verification payload. No email, no account id, no payment data. */
  async verify(serial: string) {
    const row = await this.prisma.certificate.findUnique({
      where: { serial: serial.trim().toUpperCase() },
      include: {
        course: {
          select: {
            title: true,
            slug: true,
            thumbnailUrl: true,
            _count: { select: { lessons: true } },
          },
        },
        user: { select: { name: true } },
      },
    });
    if (!row) throw new NotFoundException('No certificate matches that number.');
    return {
      valid: true,
      serial: row.serial,
      issuedAt: row.issuedAt,
      learnerName: row.user.name,
      courseTitle: row.course.title,
      courseSlug: row.course.slug,
      unitLabel: row.course._count.lessons > 0 ? 'lesson' : 'module',
      thumbnailUrl: row.course.thumbnailUrl,
      verifyUrl: `${APP_URL()}/certificates/${row.serial}`,
    };
  }

  async myCertificates(userId: string) {
    const rows = await this.prisma.certificate.findMany({
      where: { userId },
      orderBy: { issuedAt: 'desc' },
      include: { course: { select: { title: true, slug: true, thumbnailUrl: true } } },
    });
    return rows.map((r) => ({
      serial: r.serial,
      issuedAt: r.issuedAt,
      courseTitle: r.course.title,
      courseSlug: r.course.slug,
      thumbnailUrl: r.course.thumbnailUrl,
      verifyUrl: `${APP_URL()}/certificates/${r.serial}`,
      pdfUrl: `${APP_URL()}/api/certificates/${r.serial}/pdf`,
    }));
  }

  /** A printable A4-landscape certificate. Standard fonts keep it dependency-free. */
  async certificatePdf(serial: string) {
    const row = await this.prisma.certificate.findUnique({
      where: { serial: serial.trim().toUpperCase() },
      include: {
        user: { select: { name: true } },
        course: {
          select: { title: true, _count: { select: { lessons: true } } },
        },
      },
    });
    if (!row) throw new NotFoundException('Certificate not found');

    const pdf = await PDFDocument.create();
    const page = pdf.addPage([842, 595]);
    const { width, height } = page.getSize();
    const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
    const regular = await pdf.embedFont(StandardFonts.Helvetica);
    const ink = rgb(0.09, 0.08, 0.07);
    const accent = rgb(0.98, 0.72, 0.18);
    const muted = rgb(0.38, 0.37, 0.35);

    page.drawRectangle({ x: 22, y: 22, width: width - 44, height: height - 44, borderColor: accent, borderWidth: 3 });
    page.drawRectangle({ x: 32, y: 32, width: width - 64, height: height - 64, borderColor: rgb(0.85, 0.82, 0.75), borderWidth: 0.7 });

    const center = (text: string, y: number, size: number, font: PDFFont, color = ink) => {
      const clean = pdfText(text);
      const w = font.widthOfTextAtSize(clean, size);
      page.drawText(clean, { x: (width - w) / 2, y, size, font, color });
    };

    center('SYNCOURSE', 500, 13, bold, accent);
    center('CERTIFICATE OF COMPLETION', 456, 29, bold);
    center('This certifies that', 414, 12, regular, muted);
    center(row.user.name, 370, row.user.name.length > 34 ? 26 : 36, bold);

    const title = row.course.title;
    const titleLines = wrap(pdfText(title), bold, 19, 600);
    titleLines.slice(0, 2).forEach((line, i) => center(line, 326 - i * 24, 19, bold));
    const unitLabel = row.course._count.lessons > 0 ? 'lesson' : 'module';
    center(`completed every ${unitLabel} in this course on Syncourse.`, 270, 12, regular, muted);

    page.drawLine({ start: { x: 250, y: 232 }, end: { x: width - 250, y: 232 }, thickness: 0.8, color: rgb(0.8, 0.77, 0.7) });
    center(new Date(row.issuedAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }), 208, 12, regular);
    center(`Certificate ${row.serial}`, 182, 11, bold, muted);
    center(`${APP_URL()}/certificates/${row.serial}`, 164, 9, regular, muted);

    const bytes = await pdf.save();
    return { bytes: Buffer.from(bytes), fileName: `Syncourse-${row.serial}.pdf` };
  }
}

/** Greedy word wrap for the two lines a long course title may need. */
function wrap(text: string, font: PDFFont, size: number, maxWidth: number): string[] {
  const words = text.split(/\s+/);
  const lines: string[] = [];
  let line = '';
  for (const word of words) {
    const next = line ? `${line} ${word}` : word;
    if (font.widthOfTextAtSize(next, size) > maxWidth && line) {
      lines.push(line);
      line = word;
    } else {
      line = next;
    }
  }
  if (line) lines.push(line);
  return lines;
}

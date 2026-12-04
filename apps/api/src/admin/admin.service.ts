import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CloudinaryService, type UploadKind } from '../cloudinary/cloudinary.service';
import { redactTelegramTextInString } from '../cloudinary/telegram-text-clean';
import { parseChatRef, TelegramService } from '../telegram/telegram.service';
import { ContentGuardService } from '../telegram/content-guard.service';
import { PipelineService } from '../pipeline/pipeline.service';
import { SupportService, type SupportSettingsInput } from '../support/support.service';
import { planForId, plansList, premiumExpiresAt } from '../payments/plans';
import { PricingService } from '../payments/pricing.service';
import { AccessService } from '../payments/access.service';
import { HAS_BYTES_WHERE } from '../common/file-rules';
import {
  botLinkHref,
  prepareBotLink,
  type BotLinkInput,
} from '../common/bot-links';
import { bumpVersion, legalTitle } from '../legal/legal.constants';
import { matchRows } from '../common/match-rows';

export interface AdminLessonInput {
  /** Existing row being edited (absent for a new lesson). */
  id?: string;
  title: string;
  type?: string;
  durationSec?: number;
  videoUrl?: string;
  isPreview?: boolean;
  /** Downloadable file attached to this lesson (ZIPs, PDFs…). */
  fileUrl?: string;
  fileLabel?: string;
  fileSizeMb?: number;
}

export interface AdminSectionInput {
  /** Existing row being edited (absent for a new section). */
  id?: string;
  title: string;
  lessons?: AdminLessonInput[];
}

export interface AdminCourseInput {
  title?: string;
  description?: string;
  categoryNames?: string[];
  levelName?: string;
  /** Every teacher credited on the course, in the order they should be printed. */
  lecturerNames?: string[];
  /**
   * Deprecated single-teacher field. Still honoured so a client that has not
   * been redeployed keeps working; treated as a one-name `lecturerNames`.
   */
  lecturerName?: string;
  organizationName?: string;
  language?: string;
  originalPrice?: number;
  price?: number;
  isPremium?: boolean;
  isFeatured?: boolean;
  contentType?: string;
  tags?: string[];
  audience?: string[];
  prerequisites?: string;
  thumbnailUrl?: string;
  bannerUrl?: string;
  previewVideoUrl?: string;
  sections?: AdminSectionInput[];
}

/** Fields an operator can apply to many courses at once. */
export type AdminBatchField =
  | 'lecturer'
  | 'organization'
  | 'category'
  | 'level'
  | 'prerequisites'
  | 'audience'
  | 'tags'
  | 'isPremium';

export type AdminBatchMode = 'add' | 'remove' | 'replace';

export interface AdminBatchInput {
  field: AdminBatchField;
  mode?: AdminBatchMode;
  /** One name (lecturer, organisation, category, level) or one value per line. */
  value: string;
  courseIds: string[];
}

/**
 * What each selected course looked like before a batch ran. Returned to the
 * browser so the operator can undo the whole batch without the API keeping
 * server-side session state (the console is stateless and multi-tenant).
 */
export interface AdminBatchSnapshot {
  field: AdminBatchField;
  mode: AdminBatchMode;
  value: string;
  entries: Array<{
    courseId: string;
    lecturerIds?: string[];
    legacyLecturerId?: string | null;
    organizationId?: string | null;
    categoryIds?: string[];
    levelId?: string | null;
    prerequisites?: string | null;
    audience?: string[];
    tags?: string[];
    isPremium?: boolean;
  }>;
}

export interface AdminLecturerInput {
  name?: string;
  bio?: string;
  photoUrl?: string;
}

export interface AdminPublisherInput {
  name?: string;
  orgType?: string;
  logoUrl?: string;
  description?: string;
}

export interface AdminCategoryInput {
  name?: string;
  icon?: string;
  sortOrder?: number;
  /**
   * Whether readers see the shelf. Staff always do; this is how an unfinished
   * branch is authored without appearing in browse or the category tree.
   */
  visible?: boolean;
}

export interface AdminResourceMediaInput {
  kind?: string;
  url?: string;
  fileName?: string;
  fileSizeMb?: number;
  caption?: string;
}

export interface AdminResourceInput {
  type?: string;
  title?: string;
  summary?: string;
  bodyMd?: string;
  coverUrl?: string;
  categoryName?: string;
  lecturerName?: string;
  organizationName?: string;
  tags?: string[];
  isPremium?: boolean;
  isFeatured?: boolean;
  sourceUrl?: string;
  readMinutes?: number;
  /** Book shelf metadata (type `book`). */
  bookAuthor?: string;
  bookIsbn?: string;
  bookEdition?: string;
  bookPublisher?: string;
  bookYear?: number;
  /** Study material metadata (notes, slides, tests, mids, exams). */
  yearOfStudy?: number;
  courseCode?: string;
  /** Whole list, replacing whatever is stored — same contract as course sections. */
  media?: AdminResourceMediaInput[];
}

export interface AdminLegalInput {
  type?: string;
  title?: string;
  version?: string;
  bodyMd?: string;
  changeSummary?: string;
  requiresAcceptance?: boolean;
  effectiveAt?: string;
  /**
   * Fix a typo without bumping the version or prompting anyone. Any version
   * typed alongside it is ignored — see updateLegal for why.
   */
  minorEdit?: boolean;
}

@Injectable()
export class AdminService {
  private readonly logger = new Logger('Admin');

  constructor(
    private readonly prisma: PrismaService,
    private readonly cloudinary: CloudinaryService,
    private readonly telegram: TelegramService,
    private readonly guard: ContentGuardService,
    private readonly support: SupportService,
    private readonly pipeline: PipelineService,
    private readonly pricing: PricingService,
    private readonly access: AccessService,
  ) {}

  /**
   * Run an authoring image through the QR guard.
   *
   * The bot's covers pass through `CloudinaryService.uploadBuffer`, but the
   * admin form uploads straight from the browser. This catches that path when
   * the course is saved. A fetch failure keeps the original URL and logs: a
   * cover is decoration, and the scheduled scan will try again.
   */
  private async cleanImageUrl(url: string | null | undefined): Promise<string | null | undefined> {
    if (!url || !/^https?:\/\//i.test(url)) return url;
    try {
      return await this.cloudinary.sanitizeRemoteUrl(url);
    } catch (err) {
      this.logger.warn(`QR guard could not inspect ${url}: ${(err as Error).message}`);
      return url;
    }
  }

  private async assertStaff(userId: string): Promise<void> {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { isStaff: true } });
    if (!user?.isStaff) throw new ForbiddenException('Staff access required');
  }

  /** All courses (including soft-deleted) for the CMS dashboard. */
  async listCourses(userId: string) {
    await this.assertStaff(userId);
    const courses = await this.prisma.course.findMany({
      orderBy: { createdAt: 'desc' },
      include: {
        level: true,
        lecturers: { include: { lecturer: true }, orderBy: { orderIndex: 'asc' } },
        organization: true,
        _count: { select: { sections: true, telegramFiles: { where: HAS_BYTES_WHERE } } },
      },
    });
    return courses.map((c) => ({
      id: c.id,
      title: c.title,
      slug: c.slug,
      contentType: c.contentType,
      thumbnailUrl: c.thumbnailUrl,
      isPremium: c.isPremium,
      isFeatured: c.isFeatured,
      ratingAvg: c.ratingAvg,
      downloadCount: c.downloadCount,
      deleted: c.deletedAt !== null,
      sectionCount: c._count.sections,
      fileCount: c._count.telegramFiles,
      createdAt: c.createdAt,
      publishedAt: c.publishedAt,
      updatedAt: c.updatedAt,
      level: c.level?.name ?? null,
      // One cell, every teacher: "Andrei Neagoie, Daniel Bourke".
      lecturer: c.lecturers.map((cl) => cl.lecturer.name).join(', ') || null,
      organization: c.organization?.name ?? null,
    }));
  }

  /** Full course (with sections + lessons) for the edit form. */
  async getCourse(userId: string, slug: string) {
    await this.assertStaff(userId);
    const course = await this.prisma.course.findUnique({
      where: { slug },
      include: {
        level: true,
        lecturers: { include: { lecturer: true }, orderBy: { orderIndex: 'asc' } },
        organization: true,
        categories: { include: { category: true } },
        tags: true,
        audience: true,
        sections: {
          orderBy: { orderIndex: 'asc' },
          include: { lessons: { orderBy: { orderIndex: 'asc' }, include: { attachments: true } } },
        },
      },
    });
    if (!course) throw new NotFoundException('Course not found');
    return {
      id: course.id,
      title: course.title,
      slug: course.slug,
      description: course.description,
      categoryNames: course.categories.map((cc) => cc.category.name),
      levelName: course.level?.name ?? null,
      lecturerNames: course.lecturers.map((cl) => cl.lecturer.name),
      // Kept so a form loaded from an older build still fills its one field.
      lecturerName: course.lecturers[0]?.lecturer.name ?? null,
      organizationName: course.organization?.name ?? null,
      language: course.language,
      originalPrice: course.originalPrice,
      price: course.price,
      isPremium: course.isPremium,
      isFeatured: course.isFeatured,
      contentType: course.contentType,
      tags: course.tags.map((t) => t.tag),
      audience: course.audience.map((a) => a.audienceTag),
      prerequisites: course.prerequisites,
      thumbnailUrl: course.thumbnailUrl,
      bannerUrl: course.bannerUrl,
      previewVideoUrl: course.previewVideoUrl,
      sections: course.sections.map((s) => ({
        id: s.id,
        title: s.title,
        lessons: s.lessons.map((l) => ({
          id: l.id,
          title: l.title,
          type: l.type,
          durationSec: l.durationSec,
          videoUrl: l.videoUrl,
          isPreview: l.isPreview,
          fileUrl: l.attachments[0]?.fileUrl ?? null,
          fileLabel: l.attachments[0] ? labelFromUrl(l.attachments[0].fileUrl) : null,
          fileSizeMb: l.attachments[0]?.sizeMb ?? null,
        })),
      })),
    };
  }

  /** Create a course with nested sections/lessons. */
  async createCourse(userId: string, dto: AdminCourseInput) {
    await this.assertStaff(userId);
    if (!dto.title?.trim()) throw new BadRequestException('Title is required');
    if (!dto.description?.trim()) throw new BadRequestException('Description is required');
    const title = dto.title.trim();
    const description = dto.description.trim();
    const thumbnailUrl = await this.cleanImageUrl(dto.thumbnailUrl);
    const bannerUrl = await this.cleanImageUrl(dto.bannerUrl);

    const slug = await this.uniqueSlug(slugify(title));
    const { levelId, lecturerIds, organizationId, categoryIds } = await this.resolveRefs(dto);

    const course = await this.prisma.$transaction(async (tx) => {
      const c = await tx.course.create({
        data: {
          title,
          slug,
          description,
          language: dto.language || 'English',
          levelId,
          // Mirror of the first credit, kept only while the deprecated column lives.
          lecturerId: lecturerIds[0] ?? null,
          organizationId,
          originalPrice: dto.originalPrice ?? null,
          price: dto.price ?? dto.originalPrice ?? null,
          isPremium: dto.isPremium ?? false,
          isFeatured: dto.isFeatured ?? false,
          contentType: dto.contentType || 'course',
          prerequisites: dto.prerequisites || null,
          thumbnailUrl: thumbnailUrl || null,
          bannerUrl: bannerUrl || null,
          previewVideoUrl: dto.previewVideoUrl || null,
          categories: { create: categoryIds.map((categoryId) => ({ categoryId })) },
          lecturers: { create: lecturerIds.map((lecturerId, i) => ({ lecturerId, orderIndex: i })) },
          tags: { create: (dto.tags ?? []).map((tag) => ({ tag: tag.trim() })) },
          audience: { create: (dto.audience ?? []).map((a) => ({ audienceTag: a.trim() })) },
        },
      });
      await this.createSections(tx, c.id, dto.sections ?? []);
      return c;
    });
    // A course with settled files belongs in the public channel. The publisher
    // refuses packs that are not ready, so this is safe for empty drafts too.
    void this.telegram.publishCourseToChannel(course.slug).catch(() => undefined);
    return { id: course.id, slug: course.slug, title: course.title };
  }

  /**
   * Tell every verified reader about a course.
   *
   * This is a deliberate action rather than a side effect of `createCourse`:
   * the ingest workflow can create dozens of courses in one run, and a bell
   * with forty "new course" rows is noise, not a notification.
   */
  async announceCourse(userId: string, slug: string) {
    await this.assertStaff(userId);
    const course = await this.prisma.course.findUnique({
      where: { slug },
      select: { id: true, title: true, slug: true, isPremium: true, deletedAt: true },
    });
    if (!course || course.deletedAt) throw new NotFoundException('Course not found');
    const users = await this.prisma.user.findMany({
      where: { isVerified: true },
      select: { id: true },
      take: 5000,
    });
    if (users.length) {
      await this.prisma.notification.createMany({
        data: users.map((u) => ({
          userId: u.id,
          type: 'new_course',
          title: 'New on Syncourse',
          body: `${course.title}${course.isPremium ? ' · Premium' : ''}`,
          deepLink: `/courses/${course.slug}`,
        })),
      });
    }
    return { notified: users.length, slug: course.slug };
  }

  /** Staff-only. Post and pin the channel's "How this channel works" guide. */
  async publishChannelWelcome(userId: string) {
    await this.assertStaff(userId);
    return this.telegram.publishChannelWelcome();
  }

  /** Staff-only. Post or refresh the pinned A–Z course index. */
  async publishChannelIndex(userId: string) {
    await this.assertStaff(userId);
    return this.telegram.publishChannelIndex();
  }

  /** Staff-only. Post the cleaned pack to the public channel in the house template. */
  async publishCourseToChannel(userId: string, slug: string) {
    await this.assertStaff(userId);
    // A manual publish is an explicit re-announcement, even if the course's
    // earlier channel copy already expired.
    return this.telegram.publishCourseToChannel(slug, { force: true });
  }

  /** Update a course: metadata + optional section/lesson replacement. */
  async updateCourse(userId: string, slug: string, dto: AdminCourseInput) {
    await this.assertStaff(userId);
    const existing = await this.prisma.course.findUnique({ where: { slug } });
    if (!existing || existing.deletedAt) throw new NotFoundException('Course not found');

    const { levelId, lecturerIds, organizationId, categoryIds } = await this.resolveRefs(dto, existing);
    const lecturerNames = requestedLecturers(dto);
    // Only re-inspect an image that actually changed. Re-uploading an unchanged
    // cover on every save would churn the URL and the CDN cache.
    const thumbnailUrl =
      dto.thumbnailUrl !== undefined && dto.thumbnailUrl !== existing.thumbnailUrl
        ? await this.cleanImageUrl(dto.thumbnailUrl)
        : dto.thumbnailUrl;
    const bannerUrl =
      dto.bannerUrl !== undefined && dto.bannerUrl !== existing.bannerUrl
        ? await this.cleanImageUrl(dto.bannerUrl)
        : dto.bannerUrl;

    const data: Prisma.CourseUpdateInput = {
      ...(dto.title !== undefined ? { title: dto.title.trim() } : {}),
      ...(dto.description !== undefined ? { description: dto.description.trim() } : {}),
      ...(dto.language !== undefined ? { language: dto.language } : {}),
      ...(dto.levelName !== undefined ? { level: levelId ? { connect: { id: levelId } } : { disconnect: true } } : {}),
      ...(lecturerNames !== undefined
        ? {
            // Whole credit list replaced, and the deprecated single link follows the
            // first name so both shapes agree until the column goes.
            lecturers: {
              deleteMany: {},
              create: lecturerIds.map((lecturerId, i) => ({ lecturerId, orderIndex: i })),
            },
            lecturer: lecturerIds[0] ? { connect: { id: lecturerIds[0] } } : { disconnect: true },
          }
        : {}),
      ...(dto.organizationName !== undefined
        ? { organization: organizationId ? { connect: { id: organizationId } } : { disconnect: true } }
        : {}),
      ...(dto.originalPrice !== undefined ? { originalPrice: dto.originalPrice } : {}),
      ...(dto.price !== undefined ? { price: dto.price } : {}),
      ...(dto.isPremium !== undefined ? { isPremium: dto.isPremium } : {}),
      ...(dto.isFeatured !== undefined ? { isFeatured: dto.isFeatured } : {}),
      ...(dto.contentType !== undefined ? { contentType: dto.contentType } : {}),
      ...(dto.prerequisites !== undefined ? { prerequisites: dto.prerequisites || null } : {}),
      ...(dto.thumbnailUrl !== undefined ? { thumbnailUrl: thumbnailUrl || null } : {}),
      ...(dto.bannerUrl !== undefined ? { bannerUrl: bannerUrl || null } : {}),
      ...(dto.previewVideoUrl !== undefined ? { previewVideoUrl: dto.previewVideoUrl || null } : {}),
      ...(dto.categoryNames !== undefined
        ? { categories: { deleteMany: {}, create: categoryIds.map((categoryId) => ({ categoryId })) } }
        : {}),
      ...(dto.tags !== undefined
        ? { tags: { deleteMany: {}, create: dto.tags.map((tag) => ({ tag: tag.trim() })) } }
        : {}),
      ...(dto.audience !== undefined
        ? { audience: { deleteMany: {}, create: dto.audience.map((a) => ({ audienceTag: a.trim() })) } }
        : {}),
    };

    const updated = await this.prisma.$transaction(async (tx) => {
      const u = await tx.course.update({ where: { slug }, data });
      if (dto.sections !== undefined) {
        await this.syncSections(tx, existing.id, dto.sections);
      }
      return u;
    });
    // If this course was already announced, the post is edited in place.
    void this.telegram.publishCourseToChannel(updated.slug).catch(() => undefined);
    return { id: updated.id, slug: updated.slug, title: updated.title };
  }

  /**
   * Apply an edited curriculum without destroying what lives on it.
   *
   * The form posts the whole section/lesson tree, so the old implementation
   * deleted every section (cascading through lessons and attachments) and
   * recreated it. That silently wiped editor notes, extra files and the
   * reader's download history on every save. Match by title, then position,
   * update in place, and remove only what the form no longer contains.
   */
  private async syncSections(
    tx: Prisma.TransactionClient,
    courseId: string,
    sections: AdminSectionInput[],
  ): Promise<void> {
    const existingSections = await tx.section.findMany({
      where: { courseId },
      include: {
        lessons: {
          include: { attachments: { orderBy: { id: 'asc' } } },
          orderBy: { orderIndex: 'asc' },
        },
      },
      orderBy: { orderIndex: 'asc' },
    });
    const keptLessonIds = new Set<string>();

    const rows = sections.filter((s) => s.title?.trim());

    // Titles first, then position — see matchRows. Matching per-iteration
    // would let an inserted section steal the row a later one claims by title.
    const sectionFor = matchRows(
      rows,
      existingSections,
      (s, x) => s.title.trim() === x.title,
      (_s, x, i) => x.orderIndex === i,
      (s, x) => !!s.id && s.id === x.id,
    );
    const keptSectionIds = new Set(
      sectionFor.filter((x): x is (typeof existingSections)[number] => !!x).map((x) => x.id),
    );

    for (const [si, s] of rows.entries()) {
      const title = s.title.trim();
      const prior = sectionFor[si];

      let sectionId: string;
      let priorLessons: (typeof existingSections)[number]['lessons'] = [];
      if (prior) {
        sectionId = prior.id;
        priorLessons = prior.lessons;
        if (prior.title !== title || prior.orderIndex !== si) {
          await tx.section.update({ where: { id: prior.id }, data: { title, orderIndex: si } });
        }
      } else {
        const created = await tx.section.create({ data: { courseId, title, orderIndex: si } });
        sectionId = created.id;
      }

      const lessons = (s.lessons ?? []).filter((l) => l.title?.trim());
      const lessonFor = matchRows(
        lessons,
        priorLessons,
        (l, x) => l.title.trim() === x.title,
        (_l, x, i) => x.orderIndex === i,
        (l, x) => !!l.id && l.id === x.id,
      );

      for (const [li, l] of lessons.entries()) {
        const lessonTitle = l.title.trim();
        const priorLesson = lessonFor[li];

        const fileUrl = l.fileUrl?.trim() || null;
        // The form sends no size (it does not know one for an existing
        // upload). Only overwrite sizeMb when the request actually supplies
        // it, otherwise every save would reset the label to 0 MB.
        const attachmentData = fileUrl
          ? {
              fileUrl,
              fileType: fileTypeOf(fileUrl),
              ...(typeof l.fileSizeMb === 'number' ? { sizeMb: l.fileSizeMb } : {}),
            }
          : null;

        if (priorLesson) {
          keptLessonIds.add(priorLesson.id);
          await tx.lesson.update({
            where: { id: priorLesson.id },
            data: {
              sectionId,
              title: lessonTitle,
              orderIndex: li,
              type: l.type || 'video',
              durationSec: l.durationSec ?? 0,
              videoUrl: l.videoUrl || null,
              isPreview: l.isPreview ?? false,
            },
          });

          // The form models one attachment per lesson, so edit that row in
          // place instead of recreating it. Attachments added anywhere other
          // than this form are left alone.
          const editable =
            (fileUrl && priorLesson.attachments.find((a) => a.fileUrl === fileUrl)) ||
            priorLesson.attachments[0];
          if (attachmentData) {
            if (editable) {
              await tx.attachment.update({ where: { id: editable.id }, data: attachmentData });
            } else {
              await tx.attachment.create({
                data: {
                  ...attachmentData,
                  sizeMb: attachmentData.sizeMb ?? 0,
                  lessonId: priorLesson.id,
                  courseId,
                },
              });
            }
          } else if (editable) {
            await tx.attachment.delete({ where: { id: editable.id } });
          }
        } else {
          const created = await tx.lesson.create({
            data: {
              courseId,
              sectionId,
              title: lessonTitle,
              orderIndex: li,
              type: l.type || 'video',
              durationSec: l.durationSec ?? 0,
              videoUrl: l.videoUrl || null,
              isPreview: l.isPreview ?? false,
              ...(attachmentData
                ? {
                    attachments: {
                      create: {
                        ...attachmentData,
                        sizeMb: attachmentData.sizeMb ?? 0,
                        courseId,
                      },
                    },
                  }
                : {}),
            },
          });
          keptLessonIds.add(created.id);
        }
      }
    }

    // Download history is a reader's library, not analytics noise. Detach it
    // from lessons that are actually gone before the lesson rows go.
    const staleLessons = existingSections
      .flatMap((s) => s.lessons)
      .filter((l) => !keptLessonIds.has(l.id));
    if (staleLessons.length > 0) {
      const staleIds = staleLessons.map((l) => l.id);
      await tx.downloadEvent.updateMany({
        where: { lessonId: { in: staleIds } },
        data: { lessonId: null },
      });
      await tx.lesson.deleteMany({ where: { id: { in: staleIds } } });
    }

    // Remove modules the form dropped, but only once they are empty. A section
    // that still owns a lesson (added in the admin but not visible in this
    // payload) must not disappear with its children.
    for (const s of existingSections.filter((x) => !keptSectionIds.has(x.id))) {
      const remaining = await tx.lesson.count({ where: { sectionId: s.id } });
      if (remaining === 0) await tx.section.delete({ where: { id: s.id } });
    }
  }

  /** Create sections + lessons inside a transaction (createMany needs the known courseId). */
  private async createSections(
    tx: Prisma.TransactionClient,
    courseId: string,
    sections: AdminSectionInput[],
  ): Promise<void> {
    for (const [si, s] of sections.entries()) {
      if (!s.title?.trim()) continue;
      const section = await tx.section.create({
        data: { courseId, title: s.title.trim(), orderIndex: si },
      });
      const lessons = (s.lessons ?? [])
        .filter((l) => l.title?.trim())
        .map((l, li) => ({
          courseId,
          sectionId: section.id,
          title: l.title.trim(),
          type: l.type || 'video',
          durationSec: l.durationSec ?? 0,
          videoUrl: l.videoUrl || null,
          isPreview: l.isPreview ?? false,
          orderIndex: li,
          ...(l.fileUrl?.trim()
            ? {
                attachments: {
                  create: {
                    fileUrl: l.fileUrl.trim(),
                    fileType: fileTypeOf(l.fileUrl.trim()),
                    sizeMb: l.fileSizeMb ?? 0,
                  },
                },
              }
            : {}),
        }));
      for (const data of lessons) {
        await tx.lesson.create({ data });
      }
    }
  }

  /** Soft-delete a course (rows stay, so reviews and download history survive). */
  async deleteCourse(userId: string, slug: string) {
    await this.assertStaff(userId);
    const existing = await this.prisma.course.findUnique({ where: { slug } });
    if (!existing || existing.deletedAt) throw new NotFoundException('Course not found');
    await this.prisma.course.update({ where: { slug }, data: { deletedAt: new Date() } });
    // Take the announcement out of the channel and the A–Z lists. The group
    // mirror is the archive and stays in place.
    void this.telegram.removeDeletedCoursePosts(1).catch(() => undefined);
    void this.telegram.publishChannelIndex().catch(() => undefined);
    return { deleted: true, slug };
  }

  /** All users for the admin Users tab (staff can promote/demote). */
  async listUsers(userId: string) {
    await this.assertStaff(userId);
    const users = await this.prisma.user.findMany({
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        name: true,
        email: true,
        username: true,
        avatarUrl: true,
        isStaff: true,
        isVerified: true,
        planType: true,
        planExpiresAt: true,
        bannedAt: true,
        suspendedAt: true,
        premiumRevokedAt: true,
        createdAt: true,
        _count: {
          select: { downloads: true, reviews: true, lists: true, subscriptions: true, courseOrders: true },
        },
      },
    });
    const now = new Date();
    return users.map((u) => ({
      id: u.id,
      name: u.name,
      email: u.email,
      username: u.username,
      avatarUrl: u.avatarUrl,
      isStaff: u.isStaff,
      isVerified: u.isVerified,
      planType: u.planType,
      planExpiresAt: u.planExpiresAt,
      premiumActive:
        u.planType === 'premium' && (!u.planExpiresAt || u.planExpiresAt > now) && !u.premiumRevokedAt,
      premiumRevokedAt: u.premiumRevokedAt,
      bannedAt: u.bannedAt,
      suspendedAt: u.suspendedAt,
      state: u.bannedAt ? 'banned' : u.suspendedAt ? 'suspended' : 'active',
      createdAt: u.createdAt,
      downloads: u._count.downloads,
      reviews: u._count.reviews,
      lists: u._count.lists,
      subscriptions: u._count.subscriptions,
      courseOrders: u._count.courseOrders,
    }));
  }

  /**
   * Everything the console knows about one account, in one response.
   *
   * The old page composed the platform-wide review and payment lists, which
   * were capped at 100 rows. A long-standing account could therefore look
   * quieter than it really was. This reads the user's own relations instead:
   * no cross-platform cap, and every row carries the real amount, rail,
   * reviewer and reason.
   */
  async userProfile(userId: string, targetId: string) {
    await this.assertStaff(userId);
    const now = new Date();
    const user = await this.prisma.user.findUnique({
      where: { id: targetId },
      select: {
        id: true,
        name: true,
        username: true,
        email: true,
        avatarUrl: true,
        gender: true,
        isVerified: true,
        isStaff: true,
        planType: true,
        planExpiresAt: true,
        createdAt: true,
        updatedAt: true,
        onboardedAt: true,
        yearOfStudy: true,
        department: true,
        university: true,
        telegramId: true,
        telegramUsername: true,
        googleId: true,
        githubId: true,
        bannedAt: true,
        bannedReason: true,
        bannedBy: true,
        suspendedAt: true,
        suspendedReason: true,
        suspendedBy: true,
        premiumRevokedAt: true,
        premiumRevokedReason: true,
        premiumRevokedBy: true,
        _count: {
          select: {
            downloads: true,
            reviews: true,
            lists: true,
            subscriptions: true,
            courseOrders: true,
            courseAccess: true,
            certificates: true,
            supportTickets: true,
            sessions: true,
          },
        },
      },
    });
    if (!user) throw new NotFoundException('User not found');

    const [
      subscriptions,
      courseOrders,
      courseAccess,
      redemptions,
      reviews,
      downloads,
      certificates,
      tickets,
      sessions,
      activeSessions,
      audit,
    ] = await Promise.all([
      this.prisma.subscription.findMany({
        where: { userId: targetId },
        orderBy: { createdAt: 'desc' },
        include: { paymentRefs: true, tikur: true },
      }),
      this.prisma.courseOrder.findMany({
        where: { userId: targetId },
        orderBy: { createdAt: 'desc' },
        include: {
          course: { select: { id: true, title: true, slug: true, thumbnailUrl: true } },
          tikur: true,
          access: true,
        },
      }),
      this.prisma.courseAccess.findMany({
        where: { userId: targetId },
        orderBy: { createdAt: 'desc' },
        include: { course: { select: { id: true, title: true, slug: true, thumbnailUrl: true } } },
      }),
      this.prisma.redeemRedemption.findMany({
        where: { userId: targetId },
        orderBy: { redeemedAt: 'desc' },
        include: { code: { select: { code: true, planName: true, maxUses: true, usedCount: true } } },
      }),
      this.prisma.review.findMany({
        where: { userId: targetId },
        orderBy: { createdAt: 'desc' },
        take: 100,
        include: {
          course: { select: { id: true, title: true, slug: true } },
          _count: { select: { replies: true, upvotedBy: true } },
        },
      }),
      this.prisma.downloadEvent.findMany({
        where: { userId: targetId },
        orderBy: { createdAt: 'desc' },
        take: 50,
        include: {
          course: { select: { id: true, title: true, slug: true } },
          lesson: { select: { id: true, title: true } },
        },
      }),
      this.prisma.certificate.findMany({
        where: { userId: targetId },
        orderBy: { issuedAt: 'desc' },
        include: { course: { select: { id: true, title: true, slug: true } } },
      }),
      this.prisma.supportTicket.findMany({
        where: { userId: targetId },
        orderBy: { lastMessageAt: 'desc' },
        take: 50,
        select: {
          id: true,
          subject: true,
          status: true,
          priority: true,
          createdAt: true,
          updatedAt: true,
          lastMessageAt: true,
          repliedAt: true,
          _count: { select: { messages: true } },
        },
      }),
      this.prisma.session.findMany({
        where: { userId: targetId },
        orderBy: { createdAt: 'desc' },
        take: 12,
        select: { id: true, device: true, ip: true, active: true, createdAt: true },
      }),
      this.prisma.session.count({ where: { userId: targetId, active: true } }),
      this.prisma.adminAuditLog.findMany({
        where: { method: { not: 'GET' }, path: { contains: targetId } },
        orderBy: { createdAt: 'desc' },
        take: 50,
      }),
    ]);

    // One name lookup covers every reviewer and moderator id in one response.
    const actorIds = [
      ...new Set(
        [
          ...subscriptions.flatMap((s) => [s.reviewedBy, s.revokedBy]),
          ...courseOrders.map((o) => o.reviewedBy),
          user.bannedBy,
          user.suspendedBy,
          user.premiumRevokedBy,
        ].filter((id): id is string => Boolean(id)),
      ),
    ];
    const actors = actorIds.length
      ? await this.prisma.user.findMany({
          where: { id: { in: actorIds } },
          select: { id: true, name: true, email: true },
        })
      : [];
    const actorName = new Map(actors.map((a) => [a.id, a.name || a.email]));
    const nameOf = (id: string | null | undefined) =>
      id ? actorName.get(id) ?? id : null;
    const planLabel = (id: string) => planForId(id)?.name ?? id.replace(/_/g, ' ');

    const activeSubscription = subscriptions.find(
      (s) =>
        s.status === 'approved' &&
        !s.revokedAt &&
        (s.periodEnd === null || s.periodEnd > now),
    );
    const latestApproved = subscriptions.find((s) => s.status === 'approved' && !s.revokedAt);
    const latestRedemption = redemptions[0] ?? null;
    const premiumActive =
      user.planType === 'premium' && (!user.planExpiresAt || user.planExpiresAt > now);
    const revokedSubscription = subscriptions.find((s) => s.revokedAt);

    const premiumSource = activeSubscription
      ? {
          kind: 'subscription' as const,
          label: `${planLabel(activeSubscription.planName)} plan`,
          detail: activeSubscription.paymentMethod,
          at: activeSubscription.reviewedAt ?? activeSubscription.createdAt,
          subscriptionId: activeSubscription.id,
        }
      : latestRedemption
        ? {
            kind: 'redemption' as const,
            label: `Redeem code ${latestRedemption.code.code}`,
            detail: planLabel(latestRedemption.code.planName),
            at: latestRedemption.redeemedAt,
            subscriptionId: null,
          }
        : latestApproved
        ? {
            kind: 'subscription' as const,
            label: `${planLabel(latestApproved.planName)} plan`,
            detail:
              latestApproved.periodEnd && latestApproved.periodEnd <= now
                ? 'expired'
                : latestApproved.status,
            at: latestApproved.reviewedAt ?? latestApproved.createdAt,
            subscriptionId: latestApproved.id,
          }
        : user.premiumRevokedAt
          ? {
              kind: 'revoked' as const,
              label: 'Premium revoked by staff',
              detail: user.premiumRevokedReason,
              at: user.premiumRevokedAt,
              subscriptionId: null,
            }
          : user.planType === 'premium' || user.planExpiresAt
            ? {
                kind: 'manual' as const,
                label: 'Granted by staff',
                detail: 'No subscription or redeem code on record',
                at: user.createdAt,
                subscriptionId: null,
              }
            : null;

    const round2 = (n: number) => Math.round(n * 100) / 100;
    const spendRows = [
      ...subscriptions
        .filter((s) => s.status === 'approved')
        .map((s) => ({
          amount: s.actualAmount ?? s.amount,
          currency: s.actualCurrency ?? s.currency,
        })),
      ...courseOrders
        .filter((o) => o.status === 'approved')
        .map((o) => ({
          amount: o.actualAmount ?? o.amountEtb,
          currency: o.actualCurrency ?? o.currency,
        })),
    ];
    const spendByCurrency: Record<string, number> = {};
    for (const row of spendRows) {
      spendByCurrency[row.currency] = round2((spendByCurrency[row.currency] ?? 0) + row.amount);
    }

    const subscriptionCounts = {
      total: subscriptions.length,
      approved: subscriptions.filter((s) => s.status === 'approved').length,
      pending: subscriptions.filter((s) => s.status === 'pending').length,
      rejected: subscriptions.filter((s) => s.status === 'rejected').length,
      revoked: subscriptions.filter((s) => s.revokedAt).length,
    };
    const orderCounts = {
      total: courseOrders.length,
      approved: courseOrders.filter((o) => o.status === 'approved').length,
      pending: courseOrders.filter((o) => o.status === 'pending').length,
      rejected: courseOrders.filter((o) => o.status === 'rejected').length,
      refunded: courseOrders.filter((o) => o.status === 'refunded').length,
    };

    const subscriptionRows = subscriptions.map((s) => ({
      id: s.id,
      planName: s.planName,
      planLabel: planLabel(s.planName),
      paymentMethod: s.paymentMethod,
      amount: s.amount,
      currency: s.currency,
      status: s.status,
      txReference: s.txReference,
      createdAt: s.createdAt,
      rejectionReason: s.rejectionReason,
      pendingReason: s.pendingReason,
      actualAmount: s.actualAmount,
      actualCurrency: s.actualCurrency,
      paymentRail: s.paymentRail,
      reviewedBy: s.reviewedBy,
      reviewedByName: nameOf(s.reviewedBy),
      reviewedAt: s.reviewedAt,
      gatewayMetadata: s.gatewayMetadata,
      periodStart: s.periodStart,
      periodEnd: s.periodEnd,
      revokedAt: s.revokedAt,
      revokedBy: s.revokedBy,
      revokedByName: nameOf(s.revokedBy),
      revokeReason: s.revokeReason,
      references: s.paymentRefs,
      tikur: s.tikur
        ? {
            paymentNumber: s.tikur.paymentNumber,
            status: s.tikur.status,
            amount: s.tikur.amount,
            currency: s.tikur.currency,
            reference: s.tikur.reference,
            payerName: s.tikur.payerName,
            bankCode: s.tikur.bankCode,
            verificationId: s.tikur.verificationId,
            verifiedAt: s.tikur.verifiedAt,
            expiresAt: s.tikur.expiresAt,
            raw: s.tikur.raw,
          }
        : null,
    }));

    const orderRows = courseOrders.map((o) => ({
      id: o.id,
      kind: o.kind,
      amountEtb: o.amountEtb,
      currency: o.currency,
      status: o.status,
      paymentMethod: o.paymentMethod,
      accessDays: o.accessDays,
      createdAt: o.createdAt,
      approvedAt: o.approvedAt,
      rejectionReason: o.rejectionReason,
      pendingReason: o.pendingReason,
      actualAmount: o.actualAmount,
      actualCurrency: o.actualCurrency,
      paymentRail: o.paymentRail,
      reviewedBy: o.reviewedBy,
      reviewedByName: nameOf(o.reviewedBy),
      reviewedAt: o.reviewedAt,
      gatewayMetadata: o.gatewayMetadata,
      course: o.course,
      access: o.access
        ? {
            id: o.access.id,
            status: o.access.status,
            source: o.access.source,
            startsAt: o.access.startsAt,
            expiresAt: o.access.expiresAt,
            downloadAllowed: o.access.downloadAllowed,
          }
        : null,
      tikur: o.tikur
        ? {
            paymentNumber: o.tikur.paymentNumber,
            status: o.tikur.status,
            amount: o.tikur.amount,
            currency: o.tikur.currency,
            reference: o.tikur.reference,
            payerName: o.tikur.payerName,
            bankCode: o.tikur.bankCode,
            verificationId: o.tikur.verificationId,
            verifiedAt: o.tikur.verifiedAt,
            expiresAt: o.tikur.expiresAt,
            raw: o.tikur.raw,
          }
        : null,
    }));

    // ---- One reverse-chronological account history ----
    type ProfileEvent = {
      id: string;
      kind: string;
      title: string;
      detail?: string | null;
      at: Date;
      amount?: number | null;
      currency?: string | null;
      status?: string | null;
    };
    const events: ProfileEvent[] = [
      {
        id: `user-${user.id}`,
        kind: 'account',
        title: 'Account created',
        detail: user.email,
        at: user.createdAt,
        status: 'created',
      },
    ];
    for (const s of subscriptions) {
      events.push({
        id: `sub-${s.id}`,
        kind: 'premium',
        title: `Premium payment ${s.status} — ${planLabel(s.planName)}`,
        detail: `${(s.actualAmount ?? s.amount).toLocaleString('en-US')} ${s.actualCurrency ?? s.currency}${
          s.paymentRail || s.paymentMethod ? ` · ${s.paymentRail ?? s.paymentMethod}` : ''
        }${s.rejectionReason || s.pendingReason ? ` · ${s.rejectionReason ?? s.pendingReason}` : ''}`,
        at: s.reviewedAt ?? s.createdAt,
        amount: s.actualAmount ?? s.amount,
        currency: s.actualCurrency ?? s.currency,
        status: s.status,
      });
      if (s.revokedAt) {
        events.push({
          id: `sub-revoke-${s.id}`,
          kind: 'moderation',
          title: 'Premium pass revoked',
          detail: `${nameOf(s.revokedBy) ?? 'Staff'}${s.revokeReason ? ` — ${s.revokeReason}` : ''}`,
          at: s.revokedAt,
          status: 'revoked',
        });
      }
    }
    for (const o of courseOrders) {
      events.push({
        id: `order-${o.id}`,
        kind: o.kind === 'extra_download' ? 'extra-download' : 'purchase',
        title: `${o.kind === 'extra_download' ? 'Extra download' : 'Course purchase'} ${o.status} — ${o.course.title}`,
        detail: `${(o.actualAmount ?? o.amountEtb).toLocaleString('en-US')} ${o.actualCurrency ?? o.currency}${
          o.rejectionReason || o.pendingReason ? ` · ${o.rejectionReason ?? o.pendingReason}` : ''
        }`,
        at: o.approvedAt ?? o.reviewedAt ?? o.createdAt,
        amount: o.actualAmount ?? o.amountEtb,
        currency: o.actualCurrency ?? o.currency,
        status: o.status,
      });
    }
    for (const a of courseAccess) {
      events.push({
        id: `access-${a.id}`,
        kind: 'access',
        title: `Course access ${a.status} — ${a.course.title}`,
        detail: `${a.source}${a.expiresAt ? ` · until ${a.expiresAt.toISOString().slice(0, 10)}` : ' · no end date'}${
          a.revokedReason ? ` · ${a.revokedReason}` : ''
        }`,
        at: a.revokedAt ?? a.createdAt,
        status: a.status,
      });
    }
    for (const r of redemptions) {
      events.push({
        id: `redeem-${r.id}`,
        kind: 'redeem',
        title: `Redeem code used — ${planLabel(r.code.planName)}`,
        detail: r.code.code,
        at: r.redeemedAt,
        status: 'redeemed',
      });
    }
    for (const r of reviews) {
      events.push({
        id: `review-${r.id}`,
        kind: 'review',
        title: `Review written — ${r.course.title}`,
        detail: r.body.slice(0, 200),
        at: r.createdAt,
        status: 'published',
      });
    }
    for (const d of downloads) {
      events.push({
        id: `download-${d.id}`,
        kind: 'download',
        title: `Downloaded — ${d.course.title}`,
        detail: [d.lesson?.title, d.method, d.quality].filter(Boolean).join(' · '),
        at: d.createdAt,
        status: 'downloaded',
      });
    }
    for (const c of certificates) {
      events.push({
        id: `cert-${c.id}`,
        kind: 'certificate',
        title: `Certificate issued — ${c.course.title}`,
        detail: c.serial,
        at: c.issuedAt,
        status: 'issued',
      });
    }
    for (const t of tickets) {
      events.push({
        id: `ticket-${t.id}`,
        kind: 'support',
        title: `Support ticket ${t.status}${t.subject ? ` — ${t.subject}` : ''}`,
        detail: `${t._count.messages} message${t._count.messages === 1 ? '' : 's'}${t.repliedAt ? ' · replied' : ''}`,
        at: t.lastMessageAt,
        status: t.status,
      });
    }
    const actionLabel = (path: string) => {
      if (path.includes('/premium/revoke')) return 'Premium revoked';
      if (path.includes('/premium/restore')) return 'Premium restored';
      if (path.includes('/ban')) return 'Account banned';
      if (path.includes('/unban')) return 'Account unbanned';
      if (path.includes('/suspend')) return 'Account suspended';
      if (path.includes('/restore-suspension')) return 'Suspension lifted';
      if (path.includes('/role')) return 'Staff role changed';
      return 'Account updated';
    };
    for (const row of audit) {
      let reason = '';
      try {
        const body = JSON.parse(row.summary ?? '{}') as { reason?: unknown; isStaff?: unknown };
        if (typeof body.reason === 'string') reason = body.reason;
        else if (typeof body.isStaff === 'boolean') reason = body.isStaff ? 'made staff' : 'staff access removed';
      } catch {
        /* a malformed audit row is still worth showing */
      }
      events.push({
        id: `audit-${row.id}`,
        kind: 'moderation',
        title: actionLabel(row.path),
        detail: `${row.actor ?? 'Staff'}${reason ? ` — ${reason}` : ''}${row.status >= 400 ? ` (failed: ${row.result ?? row.status})` : ''}`,
        at: row.createdAt,
        status: row.status >= 400 ? 'failed' : 'done',
      });
    }
    events.sort((a, b) => b.at.getTime() - a.at.getTime());

    return {
      user: {
        ...user,
        telegramId: user.telegramId === null ? null : String(user.telegramId),
        googleLinked: Boolean(user.googleId),
        githubLinked: Boolean(user.githubId),
        state: user.bannedAt ? 'banned' : user.suspendedAt ? 'suspended' : 'active',
        bannedByName: nameOf(user.bannedBy),
        suspendedByName: nameOf(user.suspendedBy),
        premiumRevokedByName: nameOf(user.premiumRevokedBy),
      },
      premium: {
        active: premiumActive,
        planType: user.planType,
        expiresAt: user.planExpiresAt,
        source: premiumSource,
        revokedAt: user.premiumRevokedAt,
        revokeReason: user.premiumRevokedReason,
        revokedByName: nameOf(user.premiumRevokedBy),
        activeSubscriptionId: activeSubscription?.id ?? null,
        revokedSubscription: revokedSubscription
          ? {
              id: revokedSubscription.id,
              planName: revokedSubscription.planName,
              revokedAt: revokedSubscription.revokedAt,
              revokeReason: revokedSubscription.revokeReason,
              revokedByName: nameOf(revokedSubscription.revokedBy),
            }
          : null,
      },
      counts: {
        ...user._count,
        activeSessions,
        approvedSubscriptions: subscriptionCounts.approved,
        pendingSubscriptions: subscriptionCounts.pending,
        approvedCourseOrders: orderCounts.approved,
        pendingCourseOrders: orderCounts.pending,
        activeCourseAccess: courseAccess.filter((a) => a.status === 'active').length,
        totalSpentEtb: spendByCurrency.ETB ?? 0,
      },
      spend: {
        byCurrency: spendByCurrency,
        rows: spendRows.length,
      },
      subscriptionCounts,
      orderCounts,
      subscriptions: subscriptionRows,
      courseOrders: orderRows,
      courseAccess: courseAccess.map((a) => ({
        id: a.id,
        source: a.source,
        status: a.status,
        startsAt: a.startsAt,
        expiresAt: a.expiresAt,
        downloadAllowed: a.downloadAllowed,
        revokedAt: a.revokedAt,
        revokedReason: a.revokedReason,
        createdAt: a.createdAt,
        course: a.course,
      })),
      redemptions: redemptions.map((r) => ({
        id: r.id,
        redeemedAt: r.redeemedAt,
        code: r.code.code,
        planName: r.code.planName,
        planLabel: planLabel(r.code.planName),
        maxUses: r.code.maxUses,
        usedCount: r.code.usedCount,
      })),
      reviews: reviews.map((r) => ({
        id: r.id,
        body: r.body,
        containsSpoilers: r.containsSpoilers,
        createdAt: r.createdAt,
        upvoteCount: r._count.upvotedBy,
        replyCount: r._count.replies,
        course: r.course,
      })),
      downloads: downloads.map((d) => ({
        id: d.id,
        createdAt: d.createdAt,
        method: d.method,
        quality: d.quality,
        lesson: d.lesson,
        course: d.course,
      })),
      certificates: certificates.map((c) => ({
        id: c.id,
        serial: c.serial,
        issuedAt: c.issuedAt,
        course: c.course,
      })),
      tickets,
      sessions: { total: user._count.sessions, active: activeSessions, recent: sessions },
      history: events.slice(0, 150).map((event) => ({
        ...event,
        at: event.at.toISOString(),
      })),
    };
  }

  /** A moderation reason is required and must say something real. */
  private moderationReason(raw: unknown): string {
    const reason = typeof raw === 'string' ? raw.trim() : '';
    if (reason.length < 3) {
      throw new BadRequestException('A reason of at least 3 characters is required');
    }
    if (reason.length > 500) {
      throw new BadRequestException('Keep the reason under 500 characters');
    }
    return reason;
  }

  /** Staff-only target lookup that also refuses actions against yourself. */
  private async moderationTarget(actorId: string, targetId: string) {
    await this.assertStaff(actorId);
    if (actorId === targetId) {
      throw new BadRequestException('You cannot moderate your own account');
    }
    const target = await this.prisma.user.findUnique({
      where: { id: targetId },
      select: {
        id: true,
        email: true,
        name: true,
        planType: true,
        planExpiresAt: true,
        bannedAt: true,
        suspendedAt: true,
        premiumRevokedAt: true,
      },
    });
    if (!target) throw new NotFoundException('User not found');
    return target;
  }

  /**
   * Stop a pass without losing the record of it. The expiry is kept so Restore
   * can distinguish "still inside the paid period" from "the pass ran out".
   */
  async revokePremium(actorId: string, targetId: string, body: { reason?: string }) {
    const reason = this.moderationReason(body.reason);
    const target = await this.moderationTarget(actorId, targetId);
    if (!target.planType || target.planType !== 'premium') {
      throw new BadRequestException('This account is not on Premium');
    }
    const now = new Date();
    await this.prisma.$transaction([
      this.prisma.user.update({
        where: { id: targetId },
        data: {
          planType: 'free',
          premiumRevokedAt: now,
          premiumRevokedReason: reason,
          premiumRevokedBy: actorId,
        },
      }),
      this.prisma.subscription.updateMany({
        where: {
          userId: targetId,
          status: 'approved',
          revokedAt: null,
          OR: [{ periodEnd: null }, { periodEnd: { gt: now } }],
        },
        data: { revokedAt: now, revokedBy: actorId, revokeReason: reason },
      }),
      // A pass can have unlocked specific courses. Those are plan-derived
      // (`source: 'subscription'`), not purchases, so they stop with the pass.
      // An `extra_download` grant was paid for as its own order and must stay.
      this.prisma.courseAccess.updateMany({
        where: {
          userId: targetId,
          status: 'active',
          source: 'subscription',
        },
        data: { status: 'revoked', revokedAt: now, revokedReason: `Premium revoked: ${reason}` },
      }),
    ]);
    return {
      planType: 'free',
      premiumRevokedAt: now,
      message: `Premium revoked for ${target.email}. ${target.planExpiresAt ? `The paid period ran to ${target.planExpiresAt.toISOString().slice(0, 10)}.` : ''}`.trim(),
    };
  }

  /** Undo a revocation while the paid period is still running. */
  async restorePremium(actorId: string, targetId: string, body: { reason?: string } = {}) {
    await this.assertStaff(actorId);
    const target = await this.moderationTarget(actorId, targetId);
    if (target.bannedAt || target.suspendedAt) {
      throw new BadRequestException('Restore the account before restoring Premium');
    }
    if (!target.premiumRevokedAt) {
      throw new BadRequestException('Premium is not revoked on this account');
    }
    if (target.planExpiresAt && target.planExpiresAt <= new Date()) {
      throw new BadRequestException(
        `The paid period ended on ${target.planExpiresAt.toISOString().slice(0, 10)} — grant a new plan instead.`,
      );
    }
    const note = body.reason?.trim() ? ` — ${body.reason.trim().slice(0, 500)}` : '';
    await this.prisma.$transaction([
      this.prisma.user.update({
        where: { id: targetId },
        data: {
          planType: 'premium',
          premiumRevokedAt: null,
          premiumRevokedReason: null,
          premiumRevokedBy: null,
        },
      }),
      this.prisma.subscription.updateMany({
        where: {
          userId: targetId,
          status: 'approved',
          revokedAt: { not: null },
          OR: [{ periodEnd: null }, { periodEnd: { gt: new Date() } }],
        },
        data: { revokedAt: null, revokedBy: null, revokeReason: null },
      }),
    ]);
    return {
      planType: 'premium',
      message: `Premium restored for ${target.email}${note}`,
    };
  }

  /** Temporary lock: the account can be restored without losing its history. */
  async suspendUser(actorId: string, targetId: string, body: { reason?: string }) {
    const reason = this.moderationReason(body.reason);
    const target = await this.moderationTarget(actorId, targetId);
    if (target.bannedAt) throw new BadRequestException('This account is banned; lift the ban first');
    const now = new Date();
    await this.prisma.$transaction([
      this.prisma.user.update({
        where: { id: targetId },
        data: { suspendedAt: now, suspendedReason: reason, suspendedBy: actorId },
      }),
      this.prisma.session.updateMany({ where: { userId: targetId, active: true }, data: { active: false } }),
    ]);
    return { state: 'suspended', suspendedAt: now, message: `${target.email} is suspended` };
  }

  async restoreSuspendedUser(actorId: string, targetId: string) {
    const target = await this.moderationTarget(actorId, targetId);
    if (target.bannedAt) throw new BadRequestException('This account is banned; lift the ban first');
    if (!target.suspendedAt) throw new BadRequestException('This account is not suspended');
    await this.prisma.user.update({
      where: { id: targetId },
      data: { suspendedAt: null, suspendedReason: null, suspendedBy: null },
    });
    return { state: 'active', message: `${target.email} can sign in again` };
  }

  /** Permanent lock until an admin lifts it. Existing sessions end at once. */
  async banUser(actorId: string, targetId: string, body: { reason?: string }) {
    const reason = this.moderationReason(body.reason);
    const target = await this.moderationTarget(actorId, targetId);
    const now = new Date();
    await this.prisma.$transaction([
      this.prisma.user.update({
        where: { id: targetId },
        data: {
          bannedAt: now,
          bannedReason: reason,
          bannedBy: actorId,
          suspendedAt: null,
          suspendedReason: null,
          suspendedBy: null,
        },
      }),
      this.prisma.session.updateMany({ where: { userId: targetId, active: true }, data: { active: false } }),
    ]);
    return { state: 'banned', bannedAt: now, message: `${target.email} is banned` };
  }

  async unbanUser(actorId: string, targetId: string) {
    const target = await this.moderationTarget(actorId, targetId);
    if (!target.bannedAt) throw new BadRequestException('This account is not banned');
    await this.prisma.user.update({
      where: { id: targetId },
      data: { bannedAt: null, bannedReason: null, bannedBy: null },
    });
    return { state: target.suspendedAt ? 'suspended' : 'active', message: `${target.email} can sign in again` };
  }

  /** Promote/demote a user to/from staff. Staff can't demote themselves (no lockout). */
  async setUserRole(userId: string, targetId: string, body: { isStaff?: boolean }) {
    await this.assertStaff(userId);
    if (targetId === userId) {
      throw new BadRequestException('You cannot change your own admin role');
    }
    const target = await this.prisma.user.findUnique({
      where: { id: targetId },
      select: { id: true, email: true, isStaff: true },
    });
    if (!target) throw new NotFoundException('User not found');
    const isStaff = body.isStaff ?? false;
    const updated = await this.prisma.user.update({
      where: { id: targetId },
      data: { isStaff },
      select: { id: true, email: true, isStaff: true },
    });
    return {
      ...updated,
      message: isStaff
        ? `${target.email} is now an admin`
        : `${target.email} is no longer an admin`,
    };
  }

  /** Cover update (kept from the earlier admin pass). */
  async updateCourseCover(
    userId: string,
    slug: string,
    body: { thumbnailUrl?: string; bannerUrl?: string },
  ) {
    await this.assertStaff(userId);
    if (body.thumbnailUrl === undefined && body.bannerUrl === undefined) {
      throw new BadRequestException('Provide thumbnailUrl and/or bannerUrl');
    }
    const url = body.thumbnailUrl ?? body.bannerUrl;
    if (url && !/^https?:\/\//.test(url)) {
      throw new BadRequestException('Image URLs must start with http(s)://');
    }
    const course = await this.prisma.course.findUnique({ where: { slug } });
    if (!course) throw new NotFoundException('Course not found');
    const thumbnailUrl =
      body.thumbnailUrl !== undefined && body.thumbnailUrl !== course.thumbnailUrl
        ? await this.cleanImageUrl(body.thumbnailUrl)
        : body.thumbnailUrl;
    const bannerUrl =
      body.bannerUrl !== undefined && body.bannerUrl !== course.bannerUrl
        ? await this.cleanImageUrl(body.bannerUrl)
        : body.bannerUrl;
    const updated = await this.prisma.course.update({
      where: { slug },
      data: {
        ...(body.thumbnailUrl !== undefined ? { thumbnailUrl: thumbnailUrl || null } : {}),
        ...(body.bannerUrl !== undefined ? { bannerUrl: bannerUrl || null } : {}),
      },
      select: { slug: true, title: true, thumbnailUrl: true, bannerUrl: true },
    });
    return updated;
  }

  /**
   * Walk course covers and repaint any leaked Telegram QR.
   *
   * The ingestion and save paths clean images as they arrive; this is the
   * safety net for anything that predates the guard or slipped through a
   * browser-direct upload. It is idempotent — a cleaned cover has the owner's
   * QR, which the guard leaves alone — so a scheduler can run it repeatedly.
   *
   * `userId` is null for the shared-secret cron route, which has already
   * checked the scan secret in the controller.
   */
  async scanCourseCovers(
    userId: string | null,
    options: { limit?: number; sinceDays?: number; slug?: string; offset?: number } = {},
  ) {
    if (userId) await this.assertStaff(userId);
    const limit = Math.min(Math.max(Math.round(options.limit ?? 25), 1), 200);
    const sinceDays = Math.min(Math.max(Math.round(options.sinceDays ?? 30), 1), 3650);
    const offset = Math.max(0, Math.round(options.offset ?? 0));
    const since = new Date(Date.now() - sinceDays * 86_400_000);
    const rows = await this.prisma.course.findMany({
      where: {
        deletedAt: null,
        OR: [{ thumbnailUrl: { not: null } }, { bannerUrl: { not: null } }],
        ...(options.slug ? { slug: options.slug } : { updatedAt: { gte: since } }),
      },
      // Stable order so updating a row mid-sweep cannot make the next page
      // skip or repeat rows (updating changes `updatedAt`).
      orderBy: { id: 'asc' },
      skip: offset,
      take: limit,
      select: { id: true, slug: true, thumbnailUrl: true, bannerUrl: true },
    });

    const cleaned: { kind: 'course' | 'resource'; slug: string; field: string; url: string }[] = [];
    let failed = 0;
    for (const row of rows) {
      const data: { thumbnailUrl?: string; bannerUrl?: string } = {};
      for (const field of ['thumbnailUrl', 'bannerUrl'] as const) {
        const url = row[field];
        if (!url) continue;
        try {
          const next = await this.cloudinary.sanitizeRemoteUrl(url, 'covers', { textTimeoutMs: 20_000, thorough: true });
          if (next !== url) {
            data[field] = next;
            cleaned.push({ kind: 'course', slug: row.slug, field, url: next });
          }
        } catch (err) {
          failed++;
          this.logger.warn(`Media scan could not inspect ${row.slug}/${field}: ${(err as Error).message}`);
        }
      }
      if (Object.keys(data).length > 0) {
        await this.prisma.course.update({ where: { id: row.id }, data });
      }
    }

    // Resource covers are the other place a channel banner gets pasted in.
    const resourceRows = await this.prisma.resource.findMany({
      where: {
        deletedAt: null,
        coverUrl: { not: null },
        ...(options.slug ? { slug: options.slug } : { updatedAt: { gte: since } }),
      },
      orderBy: { id: 'asc' },
      skip: offset,
      take: limit,
      select: { id: true, slug: true, coverUrl: true },
    });
    for (const row of resourceRows) {
      const url = row.coverUrl;
      if (!url) continue;
      try {
        const next = await this.cloudinary.sanitizeRemoteUrl(url, 'covers', { textTimeoutMs: 20_000, thorough: true });
        if (next !== url) {
          await this.prisma.resource.update({ where: { id: row.id }, data: { coverUrl: next } });
          cleaned.push({ kind: 'resource', slug: row.slug, field: 'coverUrl', url: next });
        }
      } catch (err) {
        failed++;
        this.logger.warn(`Media scan could not inspect resource ${row.slug}/coverUrl: ${(err as Error).message}`);
      }
    }

    // Text copied from the source post carries the same leak the image did.
    // Notes and summaries are rendered as markdown, so a foreign t.me link
    // there sends the reader to another channel just like a burned-in handle.
    const channel = this.cloudinary.channel;
    const textCleaned: { kind: 'course' | 'resource'; slug: string; field: string; replaced: string[] }[] = [];
    const resourceText = await this.prisma.resource.findMany({
      where: { deletedAt: null },
      select: { id: true, slug: true, title: true, summary: true, bodyMd: true },
    });
    for (const row of resourceText) {
      const title = redactTelegramTextInString(row.title, channel);
      const summary = redactTelegramTextInString(row.summary, channel);
      const body = redactTelegramTextInString(row.bodyMd, channel);
      const replaced = [...title.replaced, ...summary.replaced, ...body.replaced];
      if (replaced.length === 0) continue;
      const data: { title?: string; summary?: string; bodyMd?: string } = {};
      if (title.text !== row.title) data.title = title.text;
      if (summary.text !== (row.summary ?? '')) data.summary = summary.text;
      if (body.text !== row.bodyMd) data.bodyMd = body.text;
      await this.prisma.resource.update({ where: { id: row.id }, data });
      textCleaned.push({ kind: 'resource', slug: row.slug, field: 'text', replaced });
    }
    const courseText = await this.prisma.course.findMany({
      where: { deletedAt: null },
      select: { id: true, slug: true, title: true, description: true, prerequisites: true },
    });
    for (const row of courseText) {
      const title = redactTelegramTextInString(row.title, channel);
      const description = redactTelegramTextInString(row.description, channel);
      const prerequisites = redactTelegramTextInString(row.prerequisites, channel);
      const replaced = [...title.replaced, ...description.replaced, ...prerequisites.replaced];
      if (replaced.length === 0) continue;
      const data: { title?: string; description?: string; prerequisites?: string } = {};
      if (title.text !== row.title) data.title = title.text;
      if (description.text !== row.description) data.description = description.text;
      if (prerequisites.text !== (row.prerequisites ?? '')) data.prerequisites = prerequisites.text;
      await this.prisma.course.update({ where: { id: row.id }, data });
      textCleaned.push({ kind: 'course', slug: row.slug, field: 'text', replaced });
    }

    return {
      scanned: rows.length + resourceRows.length,
      cleaned: cleaned.length,
      failed,
      cleanedCovers: cleaned,
      textCleaned,
    };
  }

  // ================= Admin console: dashboard + moderation =================

  /** Platform overview numbers for the Dashboard. */
  /**
   * The console's own audit trail. A derived "activity" feed shows what users
   * did; this shows what staff changed, including the redacted payload and the
   * outcome. `q` matches the actor or the route so "who deleted a course" is a
   * single search.
   */
  async auditLog(userId: string, options: { take?: number; q?: string } = {}) {
    await this.assertStaff(userId);
    const take = Math.min(200, Math.max(1, Math.trunc(options.take ?? 80)));
    const q = options.q?.trim();
    const rows = await this.prisma.adminAuditLog.findMany({
      where: q
        ? {
            OR: [
              { actor: { contains: q, mode: 'insensitive' } },
              { path: { contains: q, mode: 'insensitive' } },
            ],
          }
        : undefined,
      orderBy: { createdAt: 'desc' },
      take,
    });
    return rows.map((row) => ({
      id: row.id,
      userId: row.userId,
      actor: row.actor,
      method: row.method,
      path: row.path,
      status: row.status,
      ip: row.ip,
      summary: row.summary,
      result: row.result,
      createdAt: row.createdAt,
    }));
  }

  async stats(userId: string) {
    await this.assertStaff(userId);
    const now = new Date();
    const monthAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
    // `reviews7d` really is seven days — it used a 30-day window and reported
    // a month of reviews under a weekly label.
    const weekAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    const [courses, users, premium, revenue, pendingPayments, reviewsTotal, reviews7d, lists, circles] =
      await Promise.all([
        this.prisma.course.count({ where: { deletedAt: null } }),
        this.prisma.user.count(),
        // An expired plan is not a subscriber. Null expiry means lifetime.
        this.prisma.user.count({
          where: {
            planType: 'premium',
            OR: [{ planExpiresAt: null }, { planExpiresAt: { gt: now } }],
          },
        }),
        // Money is per currency, not one mixed number: summing ETB and USD
        // produced a figure with no unit. ETB is the primary market, so it
        // stays in `revenue30d` for compatibility and USD gets its own field.
        this.prisma.subscription.groupBy({
          by: ['currency'],
          where: { status: 'approved', createdAt: { gte: monthAgo } },
          _sum: { amount: true },
        }),
        this.prisma.subscription.count({ where: { status: 'pending' } }),
        this.prisma.review.count(),
        this.prisma.review.count({ where: { createdAt: { gte: weekAgo } } }),
        this.prisma.collectionList.count(),
        this.prisma.circle.count(),
      ]);
    return {
      courses,
      users,
      premiumSubscribers: premium,
      revenue30d: revenue.find((r) => r.currency === 'ETB')?._sum.amount ?? 0,
      revenue30dUsd: revenue.find((r) => r.currency === 'USD')?._sum.amount ?? 0,
      pendingPayments,
      reviewsTotal,
      reviews7d,
      lists,
      circles,
    };
  }

  /** Recent platform events (signups, reviews, subscriptions, courses) for the Dashboard feed. */
  async activity(userId: string) {
    await this.assertStaff(userId);
    const [users, reviews, subs, courses] = await Promise.all([
      this.prisma.user.findMany({
        orderBy: { createdAt: 'desc' },
        take: 5,
        select: { id: true, name: true, email: true, createdAt: true },
      }),
      this.prisma.review.findMany({
        orderBy: { createdAt: 'desc' },
        take: 5,
        include: {
          user: { select: { name: true } },
          course: { select: { title: true } },
        },
      }),
      this.prisma.subscription.findMany({
        orderBy: { createdAt: 'desc' },
        take: 5,
        include: { user: { select: { name: true } } },
      }),
      this.prisma.course.findMany({
        where: { deletedAt: null },
        orderBy: { createdAt: 'desc' },
        take: 5,
        select: { id: true, title: true, createdAt: true },
      }),
    ]);
    const events: Array<{
      type: 'user' | 'review' | 'payment' | 'course';
      title: string;
      detail?: string;
      createdAt: Date;
    }> = [
      ...users.map((u) => ({
        type: 'user' as const,
        title: `${u.name} joined`,
        detail: u.email,
        createdAt: u.createdAt,
      })),
      ...reviews.map((r) => ({
        type: 'review' as const,
        title: `${r.user.name} reviewed “${r.course.title}”`,
        detail: r.body.slice(0, 80),
        createdAt: r.createdAt,
      })),
      ...subs.map((s) => ({
        type: 'payment' as const,
        title: `${s.user.name} — ${s.planName} (${s.paymentMethod})`,
        detail: s.status,
        createdAt: s.createdAt,
      })),
      ...courses.map((c) => ({
        type: 'course' as const,
        title: `Course published: ${c.title}`,
        createdAt: c.createdAt,
      })),
    ];
    events.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    return events.slice(0, 12);
  }

  /** All reviews (with course + author) for moderation. */
  async listReviews(userId: string) {
    await this.assertStaff(userId);
    const reviews = await this.prisma.review.findMany({
      orderBy: { createdAt: 'desc' },
      take: 100,
      include: {
        user: { select: { id: true, name: true, email: true, avatarUrl: true } },
        course: { select: { id: true, slug: true, title: true, thumbnailUrl: true } },
        _count: { select: { replies: true, upvotedBy: true } },
      },
    });
    return reviews.map((r) => ({
      id: r.id,
      body: r.body,
      containsSpoilers: r.containsSpoilers,
      createdAt: r.createdAt,
      author: r.user,
      course: r.course,
      replyCount: r._count.replies,
      upvoteCount: r._count.upvotedBy,
    }));
  }

  /** Hard-delete a review (and its threaded replies). */
  async removeReview(userId: string, reviewId: string) {
    await this.assertStaff(userId);
    const review = await this.prisma.review.findUnique({ where: { id: reviewId } });
    if (!review) throw new NotFoundException('Review not found');
    await this.prisma.review.delete({ where: { id: reviewId } }); // cascades replies
    return { deleted: true, id: reviewId };
  }

  /** Payment queue: every pending subscription, then recent history. */
  async listPayments(userId: string) {
    await this.assertStaff(userId);
    // Newest-100 alone is not a queue: once a hundred newer subscriptions
    // existed, an older pending payment vanished from the console and nobody
    // was told. Pending rows are fetched in full (oldest first, so the longest
    // wait sits at the top) and the recent history is appended for the other
    // tabs.
    const [pending, recent] = await Promise.all([
      this.prisma.subscription.findMany({
        where: { status: 'pending' },
        orderBy: { createdAt: 'asc' },
        take: 200,
        include: {
          user: { select: { id: true, name: true, email: true, telegramUsername: true } },
          paymentRefs: true,
          tikur: true,
        },
      }),
      this.prisma.subscription.findMany({
        orderBy: { createdAt: 'desc' },
        take: 100,
        include: {
          user: { select: { id: true, name: true, email: true, telegramUsername: true } },
          paymentRefs: true,
          tikur: true,
        },
      }),
    ]);
    const seen = new Set(pending.map((s) => s.id));
    const subs = [...pending, ...recent.filter((s) => !seen.has(s.id))];
    const reviewerIds = [...new Set(subs.map((s) => s.reviewedBy).filter(Boolean))] as string[];
    const reviewers = reviewerIds.length
      ? await this.prisma.user.findMany({
          where: { id: { in: reviewerIds } },
          select: { id: true, name: true, email: true },
        })
      : [];
    const reviewerName = new Map(reviewers.map((r) => [r.id, r.name || r.email]));
    return subs.map((s) => ({
      id: s.id,
      planName: s.planName,
      paymentMethod: s.paymentMethod,
      amount: s.amount,
      currency: s.currency,
      status: s.status,
      txReference: s.txReference,
      createdAt: s.createdAt,
      rejectionReason: s.rejectionReason,
      pendingReason: s.pendingReason,
      actualAmount: s.actualAmount,
      actualCurrency: s.actualCurrency,
      paymentRail: s.paymentRail,
      reviewedBy: s.reviewedBy,
      reviewedByName: s.reviewedBy ? reviewerName.get(s.reviewedBy) ?? s.reviewedBy : null,
      reviewedAt: s.reviewedAt,
      gatewayMetadata: s.gatewayMetadata,
      user: s.user,
      references: s.paymentRefs,
      tikur: s.tikur
        ? {
            paymentNumber: s.tikur.paymentNumber,
            status: s.tikur.status,
            amount: s.tikur.amount,
            currency: s.tikur.currency,
            reference: s.tikur.reference,
            payerName: s.tikur.payerName,
            bankCode: s.tikur.bankCode,
            verificationId: s.tikur.verificationId,
            verifiedAt: s.tikur.verifiedAt,
            expiresAt: s.tikur.expiresAt,
            raw: s.tikur.raw,
          }
        : null,
    }));
  }

  // --- Premium pricing ---

  /** The current price of every tier plus its shipped default. */
  async planPricing(userId: string) {
    await this.assertStaff(userId);
    return this.pricing.overview();
  }

  /**
   * Change what a tier costs. This writes the override the checkout reads, so
   * the new price applies to the API, the web and the app — not just to the
   * admin page that saved it.
   */
  async updatePlanPricing(
    userId: string,
    planId: string,
    patch: { priceEtb?: number; priceUsd?: number; weeklyEtb?: number; isBestValue?: boolean },
  ) {
    await this.assertStaff(userId);
    return this.pricing.update(userId, planId, patch);
  }

  async resetPlanPricing(userId: string, planId: string) {
    await this.assertStaff(userId);
    return this.pricing.reset(userId, planId);
  }

  /** Approve/reject a payment. Approving also upgrades the user to premium. */
  async reviewPayment(
    userId: string,
    subscriptionId: string,
    status: 'approved' | 'rejected',
    reason?: string,
  ) {
    await this.assertStaff(userId);
    const sub = await this.prisma.subscription.findUnique({
      where: { id: subscriptionId },
      include: { user: true },
    });
    if (!sub) throw new NotFoundException('Subscription not found');
    if (sub.status === status) {
      return {
        id: sub.id,
        status: sub.status,
        message: status === 'approved' ? `${sub.user.name} is already Premium` : 'That payment is already rejected',
      };
    }
    if (sub.status === 'approved') {
      throw new BadRequestException('Approved payments cannot be changed here');
    }

    // The stored planName is a PLANS id (`1m`/`3m`/`6m`). The old comparison
    // used `1_month`/`3_months`/`6_months`, which never matched, so every plan
    // granted 30 days. Remaining time is preserved (stacked), as in
    // PaymentsService.activate — resetting it silently stole paid days.
    const plan = planForId(sub.planName);
    const now = new Date();
    const expiresAt = premiumExpiresAt(sub.user.planExpiresAt, sub.planName, now);

    const updated = await this.prisma.$transaction(async (tx) => {
      const s = await tx.subscription.update({
        where: { id: subscriptionId },
        data: {
          status,
          periodStart: status === 'approved' ? now : undefined,
          periodEnd: status === 'approved' ? expiresAt : undefined,
          reviewedBy: userId,
          reviewedAt: now,
          pendingReason: null,
          rejectionReason: status === 'rejected' ? reason?.trim() || 'Rejected by staff review.' : null,
          // Never replace what the gateway says actually arrived with the list
          // price. A partial transfer stays visible after a manual approval; it
          // is the one number a reviewer must be able to trust later.
          actualAmount: status === 'approved' ? sub.actualAmount ?? sub.amount : undefined,
          actualCurrency: status === 'approved' ? sub.actualCurrency ?? sub.currency : undefined,
        },
      });
      if (status === 'approved') {
        await tx.user.update({
          where: { id: sub.userId },
          data: {
            planType: 'premium',
            planExpiresAt: expiresAt,
          },
        });
        await tx.notification.create({
          data: {
            userId: sub.userId,
            type: 'system',
            title: 'Premium activated 🎉',
            body: `Your ${plan?.name ?? sub.planName} plan is active. Every premium course, resource and download is open now.`,
          },
        });
      }
      return s;
    });
    return {
      id: updated.id,
      status: updated.status,
      message: status === 'approved' ? `${sub.user.name} is now Premium` : 'Payment rejected',
    };
  }

  /**
   * Course sales queue: every pending course order, then recent history.
   *
   * Same shape as the subscription queue so a reviewer learns one panel. Pending
   * rows come in full and oldest-first, so an underpayment the gateway parked
   * for review cannot fall off the bottom and be forgotten.
   */
  async listCourseOrders(userId: string) {
    await this.assertStaff(userId);
    const include = {
      user: { select: { id: true, name: true, email: true, telegramUsername: true } },
      course: { select: { id: true, title: true, slug: true, thumbnailUrl: true } },
      tikur: true,
    } as const;
    const [pending, recent] = await Promise.all([
      this.prisma.courseOrder.findMany({
        where: { status: 'pending' },
        orderBy: { createdAt: 'asc' },
        take: 200,
        include,
      }),
      this.prisma.courseOrder.findMany({
        orderBy: { createdAt: 'desc' },
        take: 100,
        include,
      }),
    ]);
    const seen = new Set(pending.map((o) => o.id));
    const orders = [...pending, ...recent.filter((o) => !seen.has(o.id))];
    const reviewerIds = [...new Set(orders.map((o) => o.reviewedBy).filter(Boolean))] as string[];
    const reviewers = reviewerIds.length
      ? await this.prisma.user.findMany({
          where: { id: { in: reviewerIds } },
          select: { id: true, name: true, email: true },
        })
      : [];
    const reviewerName = new Map(reviewers.map((r) => [r.id, r.name || r.email]));
    return orders.map((o) => ({
      id: o.id,
      kind: o.kind,
      amountEtb: o.amountEtb,
      currency: o.currency,
      status: o.status,
      paymentMethod: o.paymentMethod,
      accessDays: o.accessDays,
      createdAt: o.createdAt,
      approvedAt: o.approvedAt,
      rejectionReason: o.rejectionReason,
      pendingReason: o.pendingReason,
      actualAmount: o.actualAmount,
      actualCurrency: o.actualCurrency,
      paymentRail: o.paymentRail,
      reviewedBy: o.reviewedBy,
      reviewedByName: o.reviewedBy ? reviewerName.get(o.reviewedBy) ?? o.reviewedBy : null,
      reviewedAt: o.reviewedAt,
      gatewayMetadata: o.gatewayMetadata,
      user: o.user,
      course: o.course,
      tikur: o.tikur
        ? {
            paymentNumber: o.tikur.paymentNumber,
            status: o.tikur.status,
            amount: o.tikur.amount,
            currency: o.tikur.currency,
            reference: o.tikur.reference,
            payerName: o.tikur.payerName,
            bankCode: o.tikur.bankCode,
            verificationId: o.tikur.verificationId,
            verifiedAt: o.tikur.verifiedAt,
            expiresAt: o.tikur.expiresAt,
            raw: o.tikur.raw,
          }
        : null,
    }));
  }

  /**
   * Approve or reject one course order.
   *
   * Approving grants the same CourseAccess row a gateway settlement would, so
   * a reviewer resolving an underpayment is not a second, different entitlement
   * path. The claim is conditional so two reviewers cannot both approve.
   */
  async reviewCourseOrder(
    userId: string,
    orderId: string,
    status: 'approved' | 'rejected',
    reason?: string,
  ) {
    await this.assertStaff(userId);
    const order = await this.prisma.courseOrder.findUnique({
      where: { id: orderId },
      include: {
        user: { select: { id: true, name: true } },
        course: { select: { title: true, slug: true } },
      },
    });
    if (!order) throw new NotFoundException('Course order not found');
    if (order.status === status) {
      return {
        id: order.id,
        status: order.status,
        message:
          status === 'approved'
            ? `${order.user.name} already owns “${order.course.title}”`
            : 'That course payment is already rejected',
      };
    }
    if (order.status === 'approved') {
      throw new BadRequestException('Approved course payments cannot be changed here');
    }
    if (status === 'rejected' && !reason?.trim()) {
      throw new BadRequestException('Say why the course payment is being rejected.');
    }

    const now = new Date();
    const updated = await this.prisma.$transaction(async (tx) => {
      const claim = await tx.courseOrder.updateMany({
        where: { id: orderId, status: { not: 'approved' } },
        data: {
          status,
          approvedAt: status === 'approved' ? now : null,
          reviewedBy: userId,
          reviewedAt: now,
          pendingReason: null,
          rejectionReason: status === 'rejected' ? reason!.trim() : null,
        },
      });
      if (claim.count === 0) return null;

      const fresh = await tx.courseOrder.findUniqueOrThrow({ where: { id: orderId } });
      if (status === 'approved') {
        // Never replace a bank figure written by the gateway between the read
        // and this approval. Only fill the ledger when nothing was recorded.
        if (fresh.actualAmount == null) {
          await tx.courseOrder.update({
            where: { id: orderId },
            data: {
              actualAmount: fresh.amountEtb,
              actualCurrency: fresh.currency,
            },
          });
        }
        const live = await tx.subscription.findFirst({
          where: { userId: fresh.userId, status: 'approved', periodEnd: { gt: now } },
          orderBy: { periodEnd: 'desc' },
          select: { periodEnd: true },
        });
        await this.access.grantForOrder(tx, fresh, live?.periodEnd ?? null, now);
        await tx.notification.create({
          data: {
            userId: fresh.userId,
            type: 'course_unlocked',
            title: 'Course unlocked',
            body:
              fresh.kind === 'extra_download'
                ? `Your extra download for “${order.course.title}” is ready.`
                : `“${order.course.title}” is yours for 180 days. Download it from the course page.`,
            deepLink: `/courses/${order.course.slug}`,
          },
        });
      }
      return fresh;
    });

    if (!updated) {
      return {
        id: order.id,
        status: 'approved',
        message: `${order.user.name} already owns “${order.course.title}”`,
      };
    }
    return {
      id: updated.id,
      status: updated.status,
      message:
        status === 'approved'
          ? `“${order.course.title}” is now open for ${order.user.name}`
          : 'Course payment rejected',
    };
  }

  // --- Gift passes ---

  async listRedeemCodes(userId: string) {
    await this.assertStaff(userId);
    const rows = await this.prisma.redeemCode.findMany({
      orderBy: { createdAt: 'desc' },
      take: 200,
      include: {
        redemptions: {
          orderBy: { redeemedAt: 'desc' },
          take: 10,
          include: { user: { select: { name: true, username: true } } },
        },
      },
    });
    return rows.map((r) => ({
      id: r.id,
      code: r.code,
      planName: r.planName,
      maxUses: r.maxUses,
      usedCount: r.usedCount,
      expiresAt: r.expiresAt,
      createdAt: r.createdAt,
      redemptions: r.redemptions.map((x) => ({
        userName: x.user.name,
        username: x.user.username,
        redeemedAt: x.redeemedAt,
      })),
    }));
  }

  async createRedeemCode(
    userId: string,
    input: { planName: string; maxUses?: number; expiresAt?: string | null; code?: string },
  ) {
    await this.assertStaff(userId);
    if (!plansList().some((p) => p.id === input.planName)) {
      throw new BadRequestException('Pick a real plan (1m, 3m or 6m).');
    }
    const maxUses = Math.max(1, Math.min(1000, Math.trunc(input.maxUses ?? 1)));
    const raw = (input.code ?? '').trim().toUpperCase().replace(/[^A-Z0-9-]/g, '');
    const code =
      raw ||
      Array.from({ length: 10 }, () =>
        'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[Math.floor(Math.random() * 32)],
      ).join('');

    const exists = await this.prisma.redeemCode.findUnique({ where: { code } });
    if (exists) throw new BadRequestException('That code already exists. Try another.');

    const row = await this.prisma.redeemCode.create({
      data: {
        code,
        planName: input.planName,
        maxUses,
        expiresAt: input.expiresAt ? new Date(input.expiresAt) : null,
        createdBy: userId,
      },
    });
    return { id: row.id, code: row.code, planName: row.planName, maxUses: row.maxUses, expiresAt: row.expiresAt };
  }

  async deleteRedeemCode(userId: string, id: string) {
    await this.assertStaff(userId);
    const row = await this.prisma.redeemCode.findUnique({ where: { id } });
    if (!row) throw new NotFoundException('Code not found');
    await this.prisma.redeemCode.delete({ where: { id } });
    return { deleted: true, id };
  }

  // --- Lecturers / Publishers / Categories management ---

  async listLecturers(userId: string) {
    await this.assertStaff(userId);
    const rows = await this.prisma.lecturer.findMany({
      orderBy: { name: 'asc' },
      include: { _count: { select: { courseLinks: true } } },
    });
    return rows.map((l) => ({
      id: l.id,
      name: l.name,
      slug: l.slug,
      photoUrl: l.photoUrl,
      bio: l.bio,
      credentials: l.credentials,
      courseCount: l._count.courseLinks,
      createdAt: l.createdAt,
    }));
  }

  async createLecturer(userId: string, dto: AdminLecturerInput) {
    await this.assertStaff(userId);
    if (!dto.name?.trim()) throw new BadRequestException('Name is required');
    const name = dto.name.trim();
    const lecturer = await this.prisma.lecturer.create({
      data: {
        name,
        slug: await this.uniqueSlugFor('lecturer', slugify(name)),
        bio: dto.bio || null,
        photoUrl: dto.photoUrl || null,
      },
    });
    return { id: lecturer.id, name: lecturer.name, slug: lecturer.slug };
  }

  async updateLecturer(userId: string, id: string, dto: AdminLecturerInput) {
    await this.assertStaff(userId);
    const existing = await this.prisma.lecturer.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Lecturer not found');
    const updated = await this.prisma.lecturer.update({
      where: { id },
      data: {
        ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
        ...(dto.bio !== undefined ? { bio: dto.bio || null } : {}),
        ...(dto.photoUrl !== undefined ? { photoUrl: dto.photoUrl || null } : {}),
      },
    });
    return { id: updated.id, name: updated.name };
  }

  async removeLecturer(userId: string, id: string) {
    await this.assertStaff(userId);
    // Counted through the join table: a co-teacher who is nobody's first credit
    // is still teaching, and deleting them would silently cascade the link away.
    const count = await this.prisma.course.count({
      where: { deletedAt: null, lecturers: { some: { lecturerId: id } } },
    });
    if (count > 0) {
      throw new BadRequestException(`This lecturer teaches ${count} course(s) — reassign them first.`);
    }
    await this.prisma.lecturer.delete({ where: { id } });
    return { deleted: true, id };
  }

  async listPublishers(userId: string) {
    await this.assertStaff(userId);
    const rows = await this.prisma.organization.findMany({
      orderBy: { name: 'asc' },
      include: { _count: { select: { courses: true } } },
    });
    return rows.map((o) => ({
      id: o.id,
      name: o.name,
      slug: o.slug,
      logoUrl: o.logoUrl,
      orgType: o.orgType,
      description: o.description,
      subscribers: o.subscribers,
      courseCount: o._count.courses,
      createdAt: o.createdAt,
    }));
  }

  async createPublisher(userId: string, dto: AdminPublisherInput) {
    await this.assertStaff(userId);
    if (!dto.name?.trim()) throw new BadRequestException('Name is required');
    const name = dto.name.trim();
    const org = await this.prisma.organization.create({
      data: {
        name,
        slug: await this.uniqueSlugFor('organization', slugify(name)),
        orgType: dto.orgType || 'publisher',
        logoUrl: dto.logoUrl || null,
        description: dto.description || null,
      },
    });
    return { id: org.id, name: org.name, slug: org.slug };
  }

  async updatePublisher(userId: string, id: string, dto: AdminPublisherInput) {
    await this.assertStaff(userId);
    const existing = await this.prisma.organization.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Publisher not found');
    const updated = await this.prisma.organization.update({
      where: { id },
      data: {
        ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
        ...(dto.orgType !== undefined ? { orgType: dto.orgType } : {}),
        ...(dto.logoUrl !== undefined ? { logoUrl: dto.logoUrl || null } : {}),
        ...(dto.description !== undefined ? { description: dto.description || null } : {}),
      },
    });
    return { id: updated.id, name: updated.name };
  }

  async removePublisher(userId: string, id: string) {
    await this.assertStaff(userId);
    const count = await this.prisma.course.count({ where: { organizationId: id, deletedAt: null } });
    if (count > 0) {
      throw new BadRequestException(`This publisher has ${count} course(s) — reassign them first.`);
    }
    await this.prisma.organization.delete({ where: { id } });
    return { deleted: true, id };
  }

  async listCategories(userId: string) {
    await this.assertStaff(userId);
    const rows = await this.prisma.category.findMany({
      orderBy: { sortOrder: 'asc' },
      include: { _count: { select: { courses: true } } },
    });
    return rows.map((c) => ({
      id: c.id,
      name: c.name,
      slug: c.slug,
      icon: c.icon,
      coverImage: c.coverImage,
      sortOrder: c.sortOrder,
      visible: c.visible,
      courseCount: c._count.courses,
      createdAt: c.createdAt,
    }));
  }

  async createCategory(userId: string, dto: AdminCategoryInput) {
    await this.assertStaff(userId);
    if (!dto.name?.trim()) throw new BadRequestException('Name is required');
    const name = dto.name.trim();
    const existing = await this.prisma.category.findFirst({ where: { name } });
    if (existing) throw new BadRequestException(`Category “${name}” already exists`);
    const max = await this.prisma.category.aggregate({ _max: { sortOrder: true } });
    const category = await this.prisma.category.create({
      data: {
        name,
        slug: await this.uniqueSlugFor('category', slugify(name)),
        icon: dto.icon || '📚',
        sortOrder: dto.sortOrder ?? (max._max.sortOrder ?? 0) + 1,
        ...(dto.visible !== undefined ? { visible: dto.visible } : {}),
      },
    });
    return { id: category.id, name: category.name, slug: category.slug };
  }

  async updateCategory(userId: string, id: string, dto: AdminCategoryInput) {
    await this.assertStaff(userId);
    const existing = await this.prisma.category.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Category not found');
    const updated = await this.prisma.category.update({
      where: { id },
      data: {
        ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
        ...(dto.icon !== undefined ? { icon: dto.icon } : {}),
        ...(dto.sortOrder !== undefined ? { sortOrder: dto.sortOrder } : {}),
        ...(dto.visible !== undefined ? { visible: dto.visible } : {}),
      },
    });
    return { id: updated.id, name: updated.name, visible: updated.visible };
  }

  async removeCategory(userId: string, id: string) {
    await this.assertStaff(userId);
    const count = await this.prisma.courseCategory.count({ where: { categoryId: id } });
    if (count > 0) {
      throw new BadRequestException(`This category is used by ${count} course(s).`);
    }
    await this.prisma.category.delete({ where: { id } });
    return { deleted: true, id };
  }

  // --- Resources: cheat-sheets, roadmaps, notes ---

  /**
   * The catalogue's short-form half. Kept apart from courses because the two
   * have almost nothing in common on the form: a resource has no level, no
   * price, no curriculum and no duration, and a course has no attachment list.
   */
  async listResources(userId: string) {
    await this.assertStaff(userId);
    const rows = await this.prisma.resource.findMany({
      orderBy: [{ publishedAt: 'desc' }],
      include: {
        category: { select: { name: true, icon: true } },
        lecturer: { select: { name: true } },
        organization: { select: { name: true } },
        tags: true,
        _count: { select: { media: true } },
      },
    });
    return rows.map((r) => ({
      id: r.id,
      type: r.type,
      title: r.title,
      slug: r.slug,
      summary: r.summary,
      coverUrl: r.coverUrl,
      isPremium: r.isPremium,
      isFeatured: r.isFeatured,
      viewCount: r.viewCount,
      downloadCount: r.downloadCount,
      mediaCount: r._count.media,
      // A resource whose body and attachments are both empty is a stub the
      // operator started and never finished — worth flagging in the list.
      isEmpty: !r.bodyMd.trim() && r._count.media === 0,
      categoryName: r.category?.name ?? null,
      categoryIcon: r.category?.icon ?? null,
      lecturerName: r.lecturer?.name ?? null,
      organizationName: r.organization?.name ?? null,
      tags: r.tags.map((t) => t.tag),
      publishedAt: r.publishedAt,
      updatedAt: r.updatedAt,
      deletedAt: r.deletedAt,
    }));
  }

  /** One resource in the shape the form edits — names, not ids. */
  async getResource(userId: string, slug: string) {
    await this.assertStaff(userId);
    const r = await this.prisma.resource.findUnique({
      where: { slug },
      include: {
        category: true,
        lecturer: true,
        organization: true,
        tags: true,
        media: { orderBy: { orderIndex: 'asc' } },
      },
    });
    if (!r) throw new NotFoundException('Resource not found');
    return {
      id: r.id,
      type: r.type,
      title: r.title,
      slug: r.slug,
      summary: r.summary ?? '',
      bodyMd: r.bodyMd,
      coverUrl: r.coverUrl,
      categoryName: r.category?.name ?? '',
      lecturerName: r.lecturer?.name ?? '',
      organizationName: r.organization?.name ?? '',
      tags: r.tags.map((t) => t.tag),
      isPremium: r.isPremium,
      isFeatured: r.isFeatured,
      sourceUrl: r.sourceUrl ?? '',
      readMinutes: r.readMinutes,
      bookAuthor: r.bookAuthor ?? '',
      bookIsbn: r.bookIsbn ?? '',
      bookEdition: r.bookEdition ?? '',
      bookPublisher: r.bookPublisher ?? '',
      bookYear: r.bookYear,
      yearOfStudy: r.yearOfStudy,
      courseCode: r.courseCode ?? '',
      viewCount: r.viewCount,
      downloadCount: r.downloadCount,
      publishedAt: r.publishedAt,
      updatedAt: r.updatedAt,
      deletedAt: r.deletedAt,
      media: r.media.map((m) => ({
        id: m.id,
        kind: m.kind,
        url: m.url ?? '',
        fileName: m.fileName ?? '',
        fileSizeMb: m.fileSizeMb,
        caption: m.caption ?? '',
        orderIndex: m.orderIndex,
      })),
    };
  }

  async createResource(userId: string, dto: AdminResourceInput) {
    await this.assertStaff(userId);
    const title = dto.title?.trim();
    if (!title) throw new BadRequestException('Title is required');
    const type = resourceType(dto.type);
    const refs = await this.resolveResourceRefs(dto);
    const slug = await this.uniqueSlugFor('resource', slugify(title));
    const coverUrl = await this.cleanImageUrl(dto.coverUrl);

    const resource = await this.prisma.resource.create({
      data: {
        type,
        title,
        slug,
        summary: dto.summary?.trim() || null,
        bodyMd: dto.bodyMd ?? '',
        coverUrl: coverUrl || null,
        categoryId: refs.categoryId,
        lecturerId: refs.lecturerId,
        organizationId: refs.organizationId,
        isPremium: dto.isPremium ?? false,
        isFeatured: dto.isFeatured ?? false,
        sourceUrl: dto.sourceUrl?.trim() || null,
        readMinutes: Math.max(0, Math.round(dto.readMinutes ?? 0)),
        bookAuthor: dto.bookAuthor?.trim() || null,
        bookIsbn: dto.bookIsbn?.trim() || null,
        bookEdition: dto.bookEdition?.trim() || null,
        bookPublisher: dto.bookPublisher?.trim() || null,
        bookYear: yearOrNull(dto.bookYear),
        yearOfStudy: yearOrNull(dto.yearOfStudy),
        courseCode: dto.courseCode?.trim() || null,
        tags: { create: cleanTags(dto.tags).map((tag) => ({ tag })) },
        media: { create: mediaRows(dto.media) },
      },
    });
    return { id: resource.id, slug: resource.slug, title: resource.title };
  }

  async updateResource(userId: string, slug: string, dto: AdminResourceInput) {
    await this.assertStaff(userId);
    const existing = await this.prisma.resource.findUnique({
      where: { slug },
      select: { id: true, coverUrl: true },
    });
    if (!existing) throw new NotFoundException('Resource not found');
    const refs = await this.resolveResourceRefs(dto, existing);
    const coverUrl =
      dto.coverUrl !== undefined && dto.coverUrl !== existing.coverUrl
        ? await this.cleanImageUrl(dto.coverUrl)
        : dto.coverUrl;

    const updated = await this.prisma.$transaction(async (tx) => {
      const row = await tx.resource.update({
        where: { id: existing.id },
        data: {
          ...(dto.type !== undefined ? { type: resourceType(dto.type) } : {}),
          ...(dto.title !== undefined ? { title: dto.title.trim() } : {}),
          ...(dto.summary !== undefined ? { summary: dto.summary.trim() || null } : {}),
          ...(dto.bodyMd !== undefined ? { bodyMd: dto.bodyMd } : {}),
          ...(dto.coverUrl !== undefined ? { coverUrl: coverUrl || null } : {}),
          ...(dto.categoryName !== undefined ? { categoryId: refs.categoryId } : {}),
          ...(dto.lecturerName !== undefined ? { lecturerId: refs.lecturerId } : {}),
          ...(dto.organizationName !== undefined ? { organizationId: refs.organizationId } : {}),
          ...(dto.isPremium !== undefined ? { isPremium: dto.isPremium } : {}),
          ...(dto.isFeatured !== undefined ? { isFeatured: dto.isFeatured } : {}),
          ...(dto.sourceUrl !== undefined ? { sourceUrl: dto.sourceUrl.trim() || null } : {}),
          ...(dto.readMinutes !== undefined ? { readMinutes: Math.max(0, Math.round(dto.readMinutes)) } : {}),
          ...(dto.bookAuthor !== undefined ? { bookAuthor: dto.bookAuthor.trim() || null } : {}),
          ...(dto.bookIsbn !== undefined ? { bookIsbn: dto.bookIsbn.trim() || null } : {}),
          ...(dto.bookEdition !== undefined ? { bookEdition: dto.bookEdition.trim() || null } : {}),
          ...(dto.bookPublisher !== undefined ? { bookPublisher: dto.bookPublisher.trim() || null } : {}),
          ...(dto.bookYear !== undefined ? { bookYear: yearOrNull(dto.bookYear) } : {}),
          ...(dto.yearOfStudy !== undefined ? { yearOfStudy: yearOrNull(dto.yearOfStudy) } : {}),
          ...(dto.courseCode !== undefined ? { courseCode: dto.courseCode.trim() || null } : {}),
        },
      });
      // Tags and media are replaced wholesale: the form always posts the full
      // list, and diffing rows the operator can reorder freely buys nothing.
      if (dto.tags !== undefined) {
        await tx.resourceTag.deleteMany({ where: { resourceId: row.id } });
        const tags = cleanTags(dto.tags);
        if (tags.length) {
          await tx.resourceTag.createMany({ data: tags.map((tag) => ({ resourceId: row.id, tag })) });
        }
      }
      if (dto.media !== undefined) {
        await tx.resourceMedia.deleteMany({ where: { resourceId: row.id } });
        const rows = mediaRows(dto.media);
        if (rows.length) {
          await tx.resourceMedia.createMany({ data: rows.map((m) => ({ ...m, resourceId: row.id })) });
        }
      }
      return row;
    });
    return { id: updated.id, slug: updated.slug, title: updated.title };
  }

  /** Soft delete, so a link shared in a channel dies with a 404 and not a gap. */
  async deleteResource(userId: string, slug: string) {
    await this.assertStaff(userId);
    const existing = await this.prisma.resource.findUnique({ where: { slug }, select: { id: true, deletedAt: true } });
    if (!existing) throw new NotFoundException('Resource not found');
    await this.prisma.resource.update({
      where: { id: existing.id },
      data: { deletedAt: existing.deletedAt ? null : new Date() },
    });
    return { id: existing.id, slug, deleted: !existing.deletedAt };
  }

  /**
   * Category, lecturer and publisher resolve by name exactly as they do for a
   * course, so typing "Machine Learning" on a cheat-sheet reuses the category
   * the courses already sit in instead of forking a second one.
   */
  private async resolveResourceRefs(
    dto: AdminResourceInput,
    existing?: { id: string },
  ): Promise<{ categoryId: string | null; lecturerId: string | null; organizationId: string | null }> {
    void existing; // an explicit empty name clears the field; absence leaves it

    let categoryId: string | null = null;
    if (dto.categoryName?.trim()) {
      const name = dto.categoryName.trim();
      const found = await this.prisma.category.findFirst({ where: { name } });
      const cat =
        found ??
        (await this.prisma.category.create({
          data: { name, slug: await this.uniqueSlugFor('category', slugify(name)) },
        }));
      categoryId = cat.id;
    }

    let lecturerId: string | null = null;
    if (dto.lecturerName?.trim()) {
      const name = dto.lecturerName.trim();
      const found = await this.prisma.lecturer.findFirst({ where: { name } });
      const lecturer =
        found ??
        (await this.prisma.lecturer.create({
          data: { name, slug: await this.uniqueSlugFor('lecturer', slugify(name)) },
        }));
      lecturerId = lecturer.id;
    }

    let organizationId: string | null = null;
    if (dto.organizationName?.trim()) {
      const name = dto.organizationName.trim();
      const found = await this.prisma.organization.findFirst({ where: { name } });
      const org =
        found ??
        (await this.prisma.organization.create({
          data: { name, slug: await this.uniqueSlugFor('organization', slugify(name)) },
        }));
      organizationId = org.id;
    }

    return { categoryId, lecturerId, organizationId };
  }

  // --- Legal documents ---

  /**
   * Every document plus how far its current version has spread. `acceptedCurrent`
   * against `eligibleUsers` is the number an operator actually wants after
   * publishing a change: how many people have caught up.
   */
  async listLegal(userId: string) {
    await this.assertStaff(userId);
    const docs = await this.prisma.legalDocument.findMany({
      orderBy: { type: 'asc' },
      include: { updatedBy: { select: { name: true, username: true } } },
    });
    const [eligibleUsers, counts] = await Promise.all([
      this.prisma.user.count(),
      this.prisma.legalAcceptance.groupBy({
        by: ['documentId', 'version'],
        _count: { _all: true },
      }),
    ]);
    return docs.map((d) => ({
      id: d.id,
      type: d.type,
      title: legalTitle(d.type, d.title),
      customTitle: d.title,
      version: d.version,
      bodyMd: d.bodyMd,
      changeSummary: d.changeSummary,
      requiresAcceptance: d.requiresAcceptance,
      effectiveAt: d.effectiveAt,
      updatedAt: d.updatedAt,
      updatedBy: d.updatedBy?.name ?? null,
      acceptedCurrent: counts
        .filter((c) => c.documentId === d.id && c.version === d.version)
        .reduce((s, c) => s + c._count._all, 0),
      acceptedAnyVersion: counts
        .filter((c) => c.documentId === d.id)
        .reduce((s, c) => s + c._count._all, 0),
      eligibleUsers,
    }));
  }

  async createLegal(userId: string, dto: AdminLegalInput) {
    await this.assertStaff(userId);
    const type = dto.type?.trim().toLowerCase();
    if (!type) throw new BadRequestException('A type is required (terms, privacy, refund…)');
    if (!/^[a-z0-9-]+$/.test(type)) {
      throw new BadRequestException('Type may only contain lowercase letters, numbers and dashes');
    }
    if (!dto.bodyMd?.trim()) throw new BadRequestException('The document body cannot be empty');
    const existing = await this.prisma.legalDocument.findUnique({ where: { type } });
    if (existing) throw new BadRequestException(`A “${type}” document already exists — edit that one.`);

    const doc = await this.prisma.legalDocument.create({
      data: {
        type,
        title: dto.title?.trim() || null,
        version: dto.version?.trim() || '1.0',
        bodyMd: dto.bodyMd.trim(),
        changeSummary: dto.changeSummary?.trim() || null,
        requiresAcceptance: dto.requiresAcceptance ?? true,
        effectiveAt: dto.effectiveAt ? new Date(dto.effectiveAt) : new Date(),
        updatedById: userId,
      },
    });
    return { id: doc.id, type: doc.type, version: doc.version, notified: 0 };
  }

  /**
   * Publish an edit.
   *
   * A version change is what invalidates consent — acceptance rows are keyed by
   * version, so bumping it puts the document back in front of everyone. That
   * makes "version changed" and "users are re-prompted" the same event, and this
   * method keeps them inseparable: a republish always notifies, and a minorEdit
   * never changes the version. Letting an admin bump the version quietly would
   * silently revoke everyone's consent with nothing to tell them why.
   */
  async updateLegal(userId: string, type: string, dto: AdminLegalInput) {
    await this.assertStaff(userId);
    const existing = await this.prisma.legalDocument.findUnique({ where: { type } });
    if (!existing) throw new NotFoundException(`No “${type}” document — create it first.`);

    const bodyMd = dto.bodyMd !== undefined ? dto.bodyMd.trim() : existing.bodyMd;
    if (!bodyMd) throw new BadRequestException('The document body cannot be empty');
    const typed = dto.version?.trim();
    const republish = !dto.minorEdit && (bodyMd !== existing.bodyMd || (!!typed && typed !== existing.version));
    const version = dto.minorEdit
      ? existing.version
      : republish
        ? typed || bumpVersion(existing.version)
        : typed || existing.version;
    const requiresAcceptance = dto.requiresAcceptance ?? existing.requiresAcceptance;
    const label = legalTitle(type, dto.title ?? existing.title);
    const summary = dto.changeSummary !== undefined ? dto.changeSummary.trim() : existing.changeSummary;

    const { doc, notified } = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.legalDocument.update({
        where: { type },
        data: {
          bodyMd,
          version,
          requiresAcceptance,
          ...(dto.title !== undefined ? { title: dto.title.trim() || null } : {}),
          ...(dto.changeSummary !== undefined ? { changeSummary: summary || null } : {}),
          ...(dto.effectiveAt ? { effectiveAt: new Date(dto.effectiveAt) } : {}),
          ...(republish && !dto.effectiveAt ? { effectiveAt: new Date() } : {}),
          updatedById: userId,
        },
      });

      if (!republish || !requiresAcceptance) return { doc: updated, notified: 0 };

      // Whose agreement just went stale: anyone holding an acceptance for some
      // other version of this document and none for the new one.
      const [previous, current] = await Promise.all([
        tx.legalAcceptance.findMany({
          where: { documentId: updated.id, version: { not: version } },
          select: { userId: true },
          distinct: ['userId'],
        }),
        tx.legalAcceptance.findMany({
          where: { documentId: updated.id, version },
          select: { userId: true },
        }),
      ]);
      const alreadyOnNew = new Set(current.map((r) => r.userId));
      const targets = previous.map((r) => r.userId).filter((id) => !alreadyOnNew.has(id));
      if (targets.length === 0) return { doc: updated, notified: 0 };

      const created = await tx.notification.createMany({
        data: targets.map((target) => ({
          userId: target,
          type: 'legal_update',
          title: `${label} updated`,
          body:
            summary ||
            `We've published version ${version}. Please review and accept the updated ${label.toLowerCase()}.`,
          deepLink: `/legal/${type}`,
        })),
      });
      return { doc: updated, notified: created.count };
    });

    return {
      id: doc.id,
      type: doc.type,
      version: doc.version,
      republished: republish,
      notified,
      message: republish
        ? `${label} published as v${doc.version}${notified > 0 ? ` — ${notified} user${notified === 1 ? '' : 's'} notified to re-accept` : ''}`
        : `${label} saved without a version change — nobody was prompted`,
    };
  }

  // --- Batch editing ---

  /**
   * Everything the batch wizard needs in one call: the catalogue rows an
   * operator can filter/select, plus the values already on file so a single
   * field can be filled from a dropdown instead of typed from memory.
   */
  async batchOptions(userId: string) {
    await this.assertStaff(userId);
    const [courses, lecturers, organizations, categories, levels, tags, audience] = await Promise.all([
      this.prisma.course.findMany({
        where: { deletedAt: null },
        orderBy: { title: 'asc' },
        select: {
          id: true,
          slug: true,
          title: true,
          contentType: true,
          isPremium: true,
          level: { select: { name: true } },
          organization: { select: { name: true } },
          lecturers: { orderBy: { orderIndex: 'asc' }, select: { lecturer: { select: { name: true } } } },
          categories: { select: { category: { select: { name: true } } } },
          tags: { select: { tag: true } },
          audience: { select: { audienceTag: true } },
          prerequisites: true,
        },
      }),
      this.prisma.lecturer.findMany({ orderBy: { name: 'asc' }, select: { id: true, name: true } }),
      this.prisma.organization.findMany({ orderBy: { name: 'asc' }, select: { id: true, name: true } }),
      this.prisma.category.findMany({ orderBy: { name: 'asc' }, select: { id: true, name: true } }),
      this.prisma.level.findMany({ orderBy: { name: 'asc' }, select: { id: true, name: true } }),
      this.prisma.courseTag.findMany({ distinct: ['tag'], orderBy: { tag: 'asc' }, select: { tag: true } }),
      this.prisma.courseAudience.findMany({
        distinct: ['audienceTag'],
        orderBy: { audienceTag: 'asc' },
        select: { audienceTag: true },
      }),
    ]);

    return {
      courses: courses.map((c) => ({
        id: c.id,
        slug: c.slug,
        title: c.title,
        contentType: c.contentType,
        isPremium: c.isPremium,
        level: c.level?.name ?? null,
        organization: c.organization?.name ?? null,
        lecturers: c.lecturers.map((l) => l.lecturer.name),
        categories: c.categories.map((x) => x.category.name),
        tags: c.tags.map((t) => t.tag),
        audience: c.audience.map((a) => a.audienceTag),
        prerequisites: c.prerequisites,
      })),
      lecturers,
      organizations,
      categories,
      levels,
      tags: tags.map((t) => t.tag),
      audience: audience.map((a) => a.audienceTag),
    };
  }

  /**
   * Apply one field to every selected course and return a snapshot of exactly
   * what changed, so the console can offer Undo. A failure inside the batch
   * rolls every row back rather than leaving half a catalogue relabelled.
   */
  async batchApply(userId: string, input: AdminBatchInput) {
    await this.assertStaff(userId);
    const field = input.field;
    const mode: AdminBatchMode = input.mode ?? (field === 'organization' || field === 'level' || field === 'isPremium' ? 'replace' : 'add');
    const courseIds = [...new Set((input.courseIds ?? []).filter(Boolean))];
    if (courseIds.length === 0) throw new BadRequestException('Select at least one course');
    if (courseIds.length > 200) throw new BadRequestException('A batch can change at most 200 courses at once');

    const raw = (input.value ?? '').trim();
    if (field === 'isPremium' && !/^(premium|free|true|false)$/i.test(raw)) {
      throw new BadRequestException('Premium batches use "premium" or "free"');
    }
    const values = raw
      .split(/\r?\n|,(?![^(]*\))/)
      .map((v) => v.trim())
      .filter(Boolean);
    if (values.length === 0) throw new BadRequestException('Type the value to apply');

    const courses = await this.prisma.course.findMany({
      where: { id: { in: courseIds }, deletedAt: null },
      select: {
        id: true,
        isPremium: true,
        lecturerId: true,
        organizationId: true,
        levelId: true,
        prerequisites: true,
        lecturers: { orderBy: { orderIndex: 'asc' }, select: { lecturerId: true } },
        categories: { select: { categoryId: true } },
        audience: { select: { audienceTag: true } },
        tags: { select: { tag: true } },
      },
    });
    if (courses.length === 0) throw new NotFoundException('None of those courses exist');

    // Resolve (and create) the named values once, before touching any course.
    let lecturerId: string | null = null;
    let organizationId: string | null = null;
    let categoryId: string | null = null;
    let levelId: string | null = null;
    if (field === 'lecturer' && mode !== 'remove' && values[0]) {
      lecturerId = await this.batchLecturer(values[0]);
    }
    if (field === 'organization' && mode !== 'remove' && values[0]) {
      organizationId = await this.batchOrganization(values[0]);
    }
    if (field === 'category' && mode === 'add' && values[0]) {
      categoryId = await this.batchCategory(values[0]);
    }
    if (field === 'level' && mode !== 'remove' && values[0]) {
      levelId = await this.batchLevel(values[0]);
    }

    const snapshot: AdminBatchSnapshot = { field, mode, value: raw, entries: [] };

    await this.prisma.$transaction(
      async (tx) => {
        for (const course of courses) {
          if (field === 'lecturer') {
            snapshot.entries.push({
              courseId: course.id,
              lecturerIds: course.lecturers.map((l) => l.lecturerId),
              legacyLecturerId: course.lecturerId,
            });
            if (mode === 'remove') {
              const byName = await tx.lecturer.findMany({
                where: { name: { in: values, mode: 'insensitive' } },
                select: { id: true },
              });
              // Values may also be ids when a script calls the endpoint.
              const removeIds = new Set([
                ...byName.map((l) => l.id),
                ...values.filter((v) => course.lecturers.some((l) => l.lecturerId === v)),
              ]);
              if (removeIds.size > 0) {
                await tx.courseLecturer.deleteMany({
                  where: { courseId: course.id, lecturerId: { in: [...removeIds] } },
                });
              }
            } else {
              if (mode === 'replace') {
                await tx.courseLecturer.deleteMany({ where: { courseId: course.id } });
              }
              if (lecturerId) {
                const last = await tx.courseLecturer.aggregate({
                  where: { courseId: course.id },
                  _max: { orderIndex: true },
                });
                await tx.courseLecturer.upsert({
                  where: { courseId_lecturerId: { courseId: course.id, lecturerId } },
                  update: {},
                  create: {
                    courseId: course.id,
                    lecturerId,
                    orderIndex: (last._max.orderIndex ?? -1) + 1,
                  },
                });
              }
            }
            await this.syncLegacyLecturer(tx, course.id);
          } else if (field === 'organization') {
            snapshot.entries.push({ courseId: course.id, organizationId: course.organizationId });
            await tx.course.update({
              where: { id: course.id },
              data: { organizationId: mode === 'remove' ? null : organizationId },
            });
          } else if (field === 'category') {
            snapshot.entries.push({ courseId: course.id, categoryIds: course.categories.map((c) => c.categoryId) });
            if (mode === 'remove') {
              const byName = await tx.category.findMany({
                where: { name: { in: values, mode: 'insensitive' } },
                select: { id: true },
              });
              const ids = new Set([...byName.map((c) => c.id), ...values]);
              await tx.courseCategory.deleteMany({ where: { courseId: course.id, categoryId: { in: [...ids] } } });
            } else {
              if (mode === 'replace') {
                await tx.courseCategory.deleteMany({ where: { courseId: course.id } });
              }
              const targetIds: string[] = [];
              for (const value of values) {
                targetIds.push(await this.batchCategory(value, tx));
              }
              for (const categoryId of targetIds) {
                await tx.courseCategory.upsert({
                  where: { courseId_categoryId: { courseId: course.id, categoryId } },
                  update: {},
                  create: { courseId: course.id, categoryId },
                });
              }
            }
          } else if (field === 'level') {
            snapshot.entries.push({ courseId: course.id, levelId: course.levelId });
            await tx.course.update({
              where: { id: course.id },
              data: { levelId: mode === 'remove' ? null : levelId },
            });
          } else if (field === 'prerequisites') {
            snapshot.entries.push({ courseId: course.id, prerequisites: course.prerequisites });
            const next =
              mode === 'remove'
                ? null
                : mode === 'replace'
                  ? raw
                  : course.prerequisites?.trim()
                    ? `${course.prerequisites.trim()}\n\n${raw}`
                    : raw;
            await tx.course.update({ where: { id: course.id }, data: { prerequisites: next } });
          } else if (field === 'isPremium') {
            snapshot.entries.push({ courseId: course.id, isPremium: course.isPremium });
            await tx.course.update({
              where: { id: course.id },
              data: { isPremium: !/^(free|false)$/i.test(raw) },
            });
          } else if (field === 'audience' || field === 'tags') {
            const before =
              field === 'audience' ? course.audience.map((a) => a.audienceTag) : course.tags.map((t) => t.tag);
            snapshot.entries.push(field === 'audience' ? { courseId: course.id, audience: before } : { courseId: course.id, tags: before });
            if (field === 'audience') {
              if (mode === 'replace' || mode === 'remove') {
                await tx.courseAudience.deleteMany({ where: { courseId: course.id } });
              }
              if (mode !== 'remove') {
                const have = new Set(before.map((v) => v.toLowerCase()));
                for (const value of values) {
                  if (mode === 'add' && have.has(value.toLowerCase())) continue;
                  await tx.courseAudience.create({ data: { courseId: course.id, audienceTag: value } });
                }
              }
            } else {
              if (mode === 'replace' || mode === 'remove') {
                await tx.courseTag.deleteMany({ where: { courseId: course.id } });
              }
              if (mode !== 'remove') {
                const have = new Set(before.map((v) => v.toLowerCase()));
                for (const value of values) {
                  if (mode === 'add' && have.has(value.toLowerCase())) continue;
                  await tx.courseTag.create({ data: { courseId: course.id, tag: value } });
                }
              }
            }
          }
        }
      },
      { timeout: 60_000 },
    );

    return {
      applied: courses.length,
      field,
      mode,
      value: raw,
      snapshot,
    };
  }

  /** Undo a batch from the snapshot the apply call returned. */
  async batchRevert(userId: string, snapshot: AdminBatchSnapshot) {
    await this.assertStaff(userId);
    if (!snapshot || !Array.isArray(snapshot.entries) || snapshot.entries.length === 0) {
      throw new BadRequestException('There is nothing to undo');
    }
    await this.prisma.$transaction(
      async (tx) => {
        for (const entry of snapshot.entries) {
          const courseId = entry.courseId;
          if (snapshot.field === 'lecturer') {
            await tx.courseLecturer.deleteMany({ where: { courseId } });
            const ids = entry.lecturerIds ?? [];
            for (const [i, lecturerId] of ids.entries()) {
              await tx.courseLecturer.create({ data: { courseId, lecturerId, orderIndex: i } });
            }
            await tx.course.update({
              where: { id: courseId },
              data: { lecturerId: entry.legacyLecturerId ?? ids[0] ?? null },
            });
          } else if (snapshot.field === 'organization') {
            await tx.course.update({
              where: { id: courseId },
              data: { organizationId: entry.organizationId ?? null },
            });
          } else if (snapshot.field === 'category') {
            await tx.courseCategory.deleteMany({ where: { courseId } });
            for (const categoryId of entry.categoryIds ?? []) {
              await tx.courseCategory.create({ data: { courseId, categoryId } });
            }
          } else if (snapshot.field === 'level') {
            await tx.course.update({ where: { id: courseId }, data: { levelId: entry.levelId ?? null } });
          } else if (snapshot.field === 'prerequisites') {
            await tx.course.update({
              where: { id: courseId },
              data: { prerequisites: entry.prerequisites ?? null },
            });
          } else if (snapshot.field === 'isPremium') {
            await tx.course.update({
              where: { id: courseId },
              data: { isPremium: entry.isPremium ?? false },
            });
          } else if (snapshot.field === 'audience') {
            await tx.courseAudience.deleteMany({ where: { courseId } });
            for (const value of entry.audience ?? []) {
              await tx.courseAudience.create({ data: { courseId, audienceTag: value } });
            }
          } else if (snapshot.field === 'tags') {
            await tx.courseTag.deleteMany({ where: { courseId } });
            for (const value of entry.tags ?? []) {
              await tx.courseTag.create({ data: { courseId, tag: value } });
            }
          }
        }
      },
      { timeout: 60_000 },
    );
    return { reverted: snapshot.entries.length };
  }

  /** Keep the deprecated one-lecturer column in step with the credit list. */
  private async syncLegacyLecturer(tx: Prisma.TransactionClient, courseId: string): Promise<void> {
    const first = await tx.courseLecturer.findFirst({
      where: { courseId },
      orderBy: { orderIndex: 'asc' },
      select: { lecturerId: true },
    });
    await tx.course.update({ where: { id: courseId }, data: { lecturerId: first?.lecturerId ?? null } });
  }

  private async batchLecturer(name: string): Promise<string> {
    const trimmed = name.trim();
    const existing = await this.prisma.lecturer.findFirst({
      where: { name: { equals: trimmed, mode: 'insensitive' } },
    });
    if (existing) return existing.id;
    const created = await this.prisma.lecturer.create({
      data: { name: trimmed, slug: await this.uniqueSlugFor('lecturer', slugify(trimmed)) },
    });
    return created.id;
  }

  private async batchOrganization(name: string): Promise<string> {
    const trimmed = name.trim();
    const existing = await this.prisma.organization.findFirst({
      where: { name: { equals: trimmed, mode: 'insensitive' } },
    });
    if (existing) return existing.id;
    const created = await this.prisma.organization.create({
      data: { name: trimmed, slug: await this.uniqueSlugFor('organization', slugify(trimmed)) },
    });
    return created.id;
  }

  private async batchCategory(name: string, tx?: Prisma.TransactionClient): Promise<string> {
    const db = tx ?? this.prisma;
    const trimmed = name.trim();
    const existing = await db.category.findFirst({
      where: { name: { equals: trimmed, mode: 'insensitive' } },
    });
    if (existing) return existing.id;
    const created = await db.category.create({
      data: { name: trimmed, slug: await this.uniqueSlugFor('category', slugify(trimmed)) },
    });
    return created.id;
  }

  private async batchLevel(name: string): Promise<string> {
    const trimmed = name.trim();
    const existing = await this.prisma.level.findFirst({
      where: { name: { equals: trimmed, mode: 'insensitive' } },
    });
    if (existing) return existing.id;
    const created = await this.prisma.level.create({ data: { name: trimmed } });
    return created.id;
  }

  // --- helpers ---

  private async uniqueSlug(base: string): Promise<string> {
    let slug = base;
    let i = 2;
    while (await this.prisma.course.findUnique({ where: { slug }, select: { id: true } })) {
      slug = `${base}-${i}`;
      i++;
    }
    return slug;
  }

  private async resolveRefs(
    dto: AdminCourseInput,
    existing?: { id: string },
  ): Promise<{ levelId: string | null; lecturerIds: string[]; organizationId: string | null; categoryIds: string[] }> {
    let levelId: string | null = null;
    if (dto.levelName) {
      const level = await this.prisma.level.upsert({
        where: { name: dto.levelName.trim() },
        update: {},
        create: { name: dto.levelName.trim() },
      });
      levelId = level.id;
    } else if (existing && dto.levelName !== undefined) {
      levelId = null;
    }

    // Every credited teacher, in the order the form lists them; names not on file
    // yet are created, exactly as categories are. Duplicates collapse, so pasting
    // "Andrei Neagoie, Andrei Neagoie" cannot break the composite primary key.
    const lecturerIds: string[] = [];
    const seenLecturers = new Set<string>();
    for (const name of requestedLecturers(dto) ?? []) {
      const trimmed = name.trim();
      const key = trimmed.toLowerCase();
      if (!trimmed || seenLecturers.has(key)) continue;
      seenLecturers.add(key);
      const existingLecturer = await this.prisma.lecturer.findFirst({ where: { name: trimmed } });
      const lecturer =
        existingLecturer ??
        (await this.prisma.lecturer.create({
          data: { name: trimmed, slug: await this.uniqueSlugFor('lecturer', slugify(trimmed)) },
        }));
      lecturerIds.push(lecturer.id);
    }

    let organizationId: string | null = null;
    if (dto.organizationName) {
      const trimmed = dto.organizationName.trim();
      const existingOrg = await this.prisma.organization.findFirst({ where: { name: trimmed } });
      const org =
        existingOrg ??
        (await this.prisma.organization.create({
          data: { name: trimmed, slug: await this.uniqueSlugFor('organization', slugify(trimmed)) },
        }));
      organizationId = org.id;
    } else if (existing && dto.organizationName !== undefined) {
      organizationId = null;
    }

    const categoryIds: string[] = [];
    for (const name of dto.categoryNames ?? []) {
      const trimmed = name.trim();
      if (!trimmed) continue;
      const existingCat = await this.prisma.category.findFirst({ where: { name: trimmed } });
      const category =
        existingCat ??
        (await this.prisma.category.create({
          data: { name: trimmed, slug: await this.uniqueSlugFor('category', slugify(trimmed)) },
        }));
      categoryIds.push(category.id);
    }
    return { levelId, lecturerIds, organizationId, categoryIds };
  }

  /** Slug is the only unique field on Category/Lecturer/Organization — generate one. */
  private async uniqueSlugFor(
    model: 'category' | 'lecturer' | 'organization' | 'resource',
    base: string,
  ): Promise<string> {
    let slug = base;
    let i = 2;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const table = this.prisma[model] as any;
    while (await table.findUnique({ where: { slug }, select: { id: true } })) {
      slug = `${base}-${i}`;
      i++;
    }
    return slug;
  }

  // ---------------------------------------------------------------
  // Direct uploads
  // ---------------------------------------------------------------

  /**
   * Hand the browser a Cloudinary signature so the file never passes through
   * this API. Staff-only: an upload spends storage and bandwidth, and the
   * public avatar path (`POST /images/upload`) already covers ordinary users.
   */
  async signUpload(userId: string, kind: UploadKind) {
    await this.assertStaff(userId);
    try {
      return this.cloudinary.signUpload(kind);
    } catch (e) {
      throw new BadRequestException(e instanceof Error ? e.message : 'Could not sign the upload');
    }
  }

  /**
   * Import the picture/file at a pasted t.me link into Cloudinary.
   *
   * The console's upload fields accept a Telegram message link as an
   * alternative to choosing a file from disk. The bot reads the message by
   * forwarding it to the operator's DM, then the bytes go through the same
   * Cloudinary path (and QR cleaning) as a direct upload.
   */
  async importTelegramMedia(userId: string, link: string) {
    await this.assertStaff(userId);
    const trimmed = link.trim();
    if (!trimmed) throw new BadRequestException('Paste a Telegram message link first.');
    const { chatId } = await this.operatorChat(userId);
    const res = await this.telegram.importMediaFromMessageLink(trimmed, chatId);
    if (!res.ok) {
      const messages: Record<typeof res.code, (detail?: string) => string> = {
        unparsable: () =>
          'That does not look like a t.me message link. In Telegram: open the post → ⋯ → Copy Link.',
        unresolved: (d) => `Could not find that chat: ${d ?? 'unknown'}. Check the @username.`,
        unreachable: (d) =>
          `The bot cannot read that message (${d ?? 'not found'}). Add @syncourse_bot to the chat ` +
          '(admin if it is a channel), or upload the file from this machine instead.',
        nofile: () => 'That message has no photo, video, audio or document attached.',
        'too-large': (d) =>
          `That file is too large to import through the bot${d ? ` (${d})` : ''}. Upload it from this machine instead.`,
      };
      throw new BadRequestException(messages[res.code](res.detail));
    }
    return { url: res.url, fileName: res.fileName, kind: res.kind, bytes: res.bytes };
  }

  // ---------------------------------------------------------------
  // Telegram bridge — the bot's file commands, driven from the console
  // ---------------------------------------------------------------

  /**
   * Reading an existing Telegram message means forwarding it somewhere the bot
   * can post, so every web-driven link needs one operator's DM as scratch
   * space. That is what pairing buys, and why these calls fail with an
   * actionable message rather than a 500 when the operator hasn't paired.
   */
  private async operatorChat(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { telegramId: true },
    });
    if (!user?.telegramId) {
      throw new BadRequestException(
        'Connect your Telegram account first — open Admin → Telegram and tap Connect Telegram.',
      );
    }
    return { chatId: Number(user.telegramId), telegramUserId: user.telegramId };
  }

  private async courseBySlug(slug: string) {
    const course = await this.prisma.course.findUnique({
      where: { slug },
      select: { id: true, title: true, slug: true, deletedAt: true },
    });
    if (!course || course.deletedAt) throw new NotFoundException('Course not found');
    return course;
  }

  /** Bot health, this operator's pairing state, and the pending forwarded file. */
  async telegramConsole(userId: string) {
    await this.assertStaff(userId);
    const [status, user] = await Promise.all([
      this.telegram.botStatus(),
      this.prisma.user.findUnique({
        where: { id: userId },
        select: { telegramId: true, telegramUsername: true },
      }),
    ]);
    const forwarded = user?.telegramId ? await this.telegram.forwardedFile(user.telegramId) : null;
    return {
      ...status,
      paired: Boolean(user?.telegramId),
      telegramUsername: user?.telegramUsername ?? null,
      pairingLink: await this.telegram.pairingLink(userId),
      forwarded: forwarded
        ? { fileName: forwarded.fileName, fileSizeMb: forwarded.fileSizeMb, at: forwarded.updatedAt }
        : null,
    };
  }

  /** Vault coverage + everything the content guard flagged. */
  async guardSummary(userId: string) {
    await this.assertStaff(userId);
    return this.guard.summary();
  }

  /** Run a guard batch from the console (vault copies + leak scan). */
  async guardScan(userId: string, body: { limit?: number; clean?: boolean }) {
    await this.assertStaff(userId);
    return this.guard.run({ limit: body.limit, clean: body.clean });
  }

  /**
   * Staff-only. Run the whole content pipeline once for the current backlog:
   * vault + scan the next small files, then publish every settled pack to the
   * channel, then ask the GitHub worker to pick up archives above the Bot API
   * ceiling. The scheduled workflows still run; this is the manual lever when
   * an upload should be live now.
   */
  async runPipeline(userId: string) {
    await this.assertStaff(userId);
    const guard = await this.guard.run({ limit: 2, clean: true });
    const channel = await this.telegram.publishPendingChannelPosts(10);
    const largeDispatched = this.pipeline.dispatchLargeGuard('admin-run');
    return { guard, channel, largeDispatched };
  }

  /** Apply remove / keep / replace on a row in the review list. */
  async guardReview(
    userId: string,
    body: {
      kind: 'course' | 'resource';
      id: string;
      action: 'remove' | 'keep' | 'replace';
      entries?: string[];
    },
  ) {
    await this.assertStaff(userId);
    return this.guard.review(body.kind, body.id, body.action, body.entries);
  }

  /** The files attached to a course, grouped into modules. */
  async courseTelegramFiles(userId: string, slug: string) {
    await this.assertStaff(userId);
    const course = await this.courseBySlug(slug);
    const modules = await this.telegram.courseFiles(course.id);
    return {
      modules: modules.map((m) => ({
        title: m.title,
        order: m.order,
        sizeMb: Number(m.sizeMb.toFixed(1)),
        files: m.files.map((f) => ({
          id: f.id,
          fileName: f.fileName,
          fileSizeMb: f.fileSizeMb,
          partIndex: f.partIndex,
          chatUsername: f.chatUsername,
          messageId: String(f.fileMessageId),
          hasFileId: Boolean(f.fileId),
          createdAt: f.createdAt,
        })),
      })),
    };
  }

  /** `/link <t.me link> <slug>` from the web. */
  async attachTelegramLink(userId: string, slug: string, url: string) {
    await this.assertStaff(userId);
    const course = await this.courseBySlug(slug);
    const { chatId } = await this.operatorChat(userId);
    const res = await this.telegram.attachFromMessageLink(course.id, url, chatId);
    if (!res.ok) throw new BadRequestException(ATTACH_ERRORS[res.code](res.detail));
    return { attached: true, created: res.created, fileName: res.fileName, fileSizeMb: res.fileSizeMb };
  }

  /** `/link <slug>` with a file already forwarded to the bot. */
  async attachForwardedFile(userId: string, slug: string) {
    await this.assertStaff(userId);
    const course = await this.courseBySlug(slug);
    const { chatId, telegramUserId } = await this.operatorChat(userId);
    const res = await this.telegram.attachForwardedFile({ courseId: course.id, telegramUserId, viaChatId: chatId });
    if (!res.ok) {
      throw new BadRequestException(
        'No forwarded file waiting. Send or forward the ZIP to the bot in Telegram, then try again.',
      );
    }
    return { attached: true, created: res.created, fileName: res.fileName, fileSizeMb: res.fileSizeMb };
  }

  /** `/import <channel> <from>-<to> <slug>` from the web. */
  async importTelegramRange(
    userId: string,
    slug: string,
    input: { channel: string; from: number; to: number },
  ) {
    await this.assertStaff(userId);
    const course = await this.courseBySlug(slug);
    const { chatId } = await this.operatorChat(userId);
    // Whatever was pasted is handed to the bot as-is: parseChatRef there is the
    // single place that knows @name from a t.me link from a -100 id. Stripping
    // only "@" and "https://t.me/" here is what turned a copied message link
    // into the unresolvable chat "@syncourse/2".
    const channel = input.channel.trim();
    const ref = parseChatRef(channel);
    if (!ref) {
      throw new BadRequestException(
        'Which channel? Give its @username, a link to any message in it (https://t.me/name/41), ' +
          'or its numeric id (-1001234567890).',
      );
    }
    if (!Number.isInteger(input.from) || !Number.isInteger(input.to) || input.from < 1) {
      throw new BadRequestException('The message ids must be whole numbers.');
    }
    if (input.to < input.from) throw new BadRequestException('The range end must not be before the start.');
    if (input.to - input.from + 1 > MAX_IMPORT_RANGE) {
      throw new BadRequestException(
        `That range is ${input.to - input.from + 1} messages — import at most ${MAX_IMPORT_RANGE} at a time.`,
      );
    }
    const res = await this.telegram.importFilesFromChannel({
      courseId: course.id,
      channel,
      from: input.from,
      to: input.to,
      viaChatId: chatId,
    });
    if (!res.ok) throw new BadRequestException(res.error);
    return res;
  }

  /** Detach one file, or every file when `linkId` is omitted. */
  async removeTelegramFile(userId: string, slug: string, linkId?: string) {
    await this.assertStaff(userId);
    const course = await this.courseBySlug(slug);
    if (!linkId) return { removed: await this.telegram.unlinkAllFiles(course.id) };
    const gone = await this.telegram.unlinkFile(course.id, linkId);
    if (!gone) throw new NotFoundException('That file is already detached');
    return { removed: 1 };
  }

  /** Send the course's files to the operator's own DM, to check delivery works. */
  async testTelegramDelivery(userId: string, slug: string) {
    await this.assertStaff(userId);
    const course = await this.courseBySlug(slug);
    const { chatId } = await this.operatorChat(userId);
    await this.telegram.deliverCourseTo(chatId, course.slug);
    return { sent: true };
  }

  /** `/broadcast` from the web. Reaches paired accounts only. */
  async broadcastTelegram(userId: string, text: string) {
    await this.assertStaff(userId);
    const body = text.trim();
    if (body.length < 4) throw new BadRequestException('Write the announcement first.');
    if (body.length > 3000) throw new BadRequestException('Telegram caps a message at about 4000 characters.');
    return this.telegram.broadcastToLinkedUsers(body);
  }

  // -----------------------------------------------------------------
  // Support — contact card + ticket inbox
  // -----------------------------------------------------------------

  // -----------------------------------------------------------------
  // Bot links — dashboard-managed buttons and the join gate
  // -----------------------------------------------------------------

  /** Staff-only. Every bot button in display order, with its final href. */
  async listBotLinks(userId: string) {
    await this.assertStaff(userId);
    const rows = await this.prisma.botLink.findMany({
      orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
    });
    return rows.map((row) => this.botLinkView(row));
  }

  private botLinkView<T extends { url: string; kind: string; chatRef: string | null }>(row: T) {
    const appUrl = process.env.PUBLIC_APP_URL || 'https://syncourse.pages.dev';
    return {
      ...row,
      href: botLinkHref(row, appUrl),
      // A gate can only be enforced when Telegram knows the chat and the bot
      // is allowed to ask. `health` confirms the second half.
      checkable: row.kind === 'telegram' && Boolean(row.chatRef),
    };
  }

  /** Staff-only. Can the bot actually see each required link's members? */
  async botLinksHealth(userId: string) {
    await this.assertStaff(userId);
    const links = await this.prisma.botLink.findMany({
      where: { enabled: true, requireJoin: true },
      orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
    });
    const checks = await Promise.all(
      links.map(async (link) => ({
        id: link.id,
        label: link.label,
        chatRef: link.chatRef,
        ...(await this.telegram.canVerifyMembership(link.chatRef ?? '')),
      })),
    );
    return { links: checks };
  }

  async createBotLink(userId: string, input: BotLinkInput) {
    await this.assertStaff(userId);
    const prepared = prepareBotLink(input);
    if ('error' in prepared) throw new BadRequestException(prepared.error);
    const last = await this.prisma.botLink.aggregate({ _max: { position: true } });
    const created = await this.prisma.botLink.create({
      data: {
        ...prepared.value,
        enabled: input.enabled !== false,
        position: input.position ?? (last._max.position ?? -1) + 1,
      },
    });
    // The bot caches the enabled list for a minute; a save must be visible now.
    this.telegram.invalidateBotLinksCache();
    return this.botLinkView(created);
  }

  async updateBotLink(userId: string, id: string, input: BotLinkInput) {
    await this.assertStaff(userId);
    const existing = await this.prisma.botLink.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('That bot link no longer exists.');

    // A partial edit still has to be validated as a whole row: switching a
    // channel link to an external URL must drop its chatRef and its gate.
    const merged = {
      label: input.label ?? existing.label,
      url: input.url ?? existing.url,
      kind: input.kind ?? existing.kind,
      action: input.action ?? existing.action,
      chatRef: input.chatRef === undefined ? existing.chatRef : input.chatRef,
      requireJoin: input.requireJoin ?? existing.requireJoin,
    };
    const prepared = prepareBotLink(merged);
    if ('error' in prepared) throw new BadRequestException(prepared.error);

    const updated = await this.prisma.botLink.update({
      where: { id },
      data: {
        ...prepared.value,
        ...(input.enabled === undefined ? {} : { enabled: input.enabled }),
        ...(input.position === undefined ? {} : { position: input.position }),
      },
    });
    this.telegram.invalidateBotLinksCache();
    return this.botLinkView(updated);
  }

  async deleteBotLink(userId: string, id: string) {
    await this.assertStaff(userId);
    const existing = await this.prisma.botLink.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('That bot link no longer exists.');
    await this.prisma.botLink.delete({ where: { id } });
    this.telegram.invalidateBotLinksCache();
    return { ok: true };
  }

  async getSupportSettings(userId: string) {
    await this.assertStaff(userId);
    return this.support.getSettings();
  }

  async updateSupportSettings(userId: string, dto: SupportSettingsInput) {
    await this.assertStaff(userId);
    return this.support.updateSettings(userId, dto);
  }

  async listSupportTickets(userId: string, status?: string) {
    await this.assertStaff(userId);
    return this.support.listTickets(status);
  }

  async supportCounts(userId: string) {
    await this.assertStaff(userId);
    return this.support.counts();
  }

  async getSupportTicket(userId: string, ticketId: string) {
    await this.assertStaff(userId);
    return this.support.getTicket(ticketId);
  }

  /**
   * Answer a ticket. The thread is stored first, then relayed to the person's
   * Telegram when they have one; a web-only ticket stays readable in the inbox.
   */
  async replySupportTicket(userId: string, ticketId: string, message: string) {
    await this.assertStaff(userId);
    const ticket = await this.support.addAdminReply(ticketId, userId, message);
    const delivered = ticket.telegramId
      ? await this.telegram.sendSupportReply(Number(ticket.telegramId), ticket.id, message)
      : false;
    // A signed-in reader who wrote from the web gets the answer in the bell too,
    // not only in a Telegram DM they may not have linked.
    if (ticket.userId) {
      await this.prisma.notification
        .create({
          data: {
            userId: ticket.userId,
            type: 'support_reply',
            title: 'Support replied',
            body: message.length > 240 ? `${message.slice(0, 237)}…` : message,
            // Straight to the conversation, not the top of the support page:
            // the answer is only useful next to the question it replies to.
            deepLink: `/support?ticket=${ticket.id}`,
          },
        })
        .catch(() => undefined);
    }
    return { ok: true, delivered, ticketId: ticket.id };
  }

  async setSupportTicketStatus(userId: string, ticketId: string, status: 'open' | 'answered' | 'closed') {
    await this.assertStaff(userId);
    return this.support.setStatus(ticketId, status);
  }
}

/** Same wording the bot uses, so an operator gets one explanation, not two. */
const ATTACH_ERRORS: Record<string, (detail?: string) => string> = {
  unparsable: () => 'That does not look like a t.me message link. Tap a file in Telegram → Copy Link.',
  unresolved: (d) => `Could not find that chat: ${d ?? 'unknown'}. Check the @username.`,
  unreachable: (d) =>
    `The bot cannot read that message (${d ?? 'not found'}). Add it to the chat — as an admin if it is a channel — ` +
    'or forward the file to the bot and use "Attach forwarded file" instead.',
  nofile: () => 'That message has no file attached (document, video or audio).',
};

/** Telegram is read one message at a time, so a big range means a long request. */
const MAX_IMPORT_RANGE = 200;

function slugify(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80) || 'course';
}

const RESOURCE_TYPES = ['cheat-sheet', 'roadmap', 'note'];

/** Anything unrecognised becomes a cheat-sheet rather than a row nothing lists. */
/** 1–7 is a real study year; anything else is stored as "not set". */
function yearOrNull(value?: number): number | null {
  return Number.isFinite(value) && (value as number) > 0 && (value as number) <= 7
    ? Math.trunc(value as number)
    : null;
}

function resourceType(type?: string): string {
  const t = type?.trim();
  return t && RESOURCE_TYPES.includes(t) ? t : 'cheat-sheet';
}

const MEDIA_KINDS = [
  'image',
  'video',
  'audio',
  'pdf',
  'doc',
  'sheet',
  'slide',
  'archive',
  'code',
  'link',
  'other',
];

/**
 * Which viewer a client should reach for. The operator picks this in the form,
 * but a URL pasted without one still lands somewhere sensible.
 */
function mediaKind(kind: string | undefined, url: string): string {
  const k = kind?.trim().toLowerCase();
  if (k && MEDIA_KINDS.includes(k)) return k;
  const ext = url.split('?')[0].split('#')[0].split('.').pop()?.toLowerCase() ?? '';
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'svg'].includes(ext)) return 'image';
  if (['mp4', 'webm', 'mov', 'mkv'].includes(ext)) return 'video';
  if (['mp3', 'm4a', 'ogg', 'wav'].includes(ext)) return 'audio';
  if (ext === 'pdf') return 'pdf';
  if (['doc', 'docx', 'rtf', 'txt', 'md'].includes(ext)) return 'doc';
  if (['xls', 'xlsx', 'csv'].includes(ext)) return 'sheet';
  if (['ppt', 'pptx'].includes(ext)) return 'slide';
  if (['zip', 'rar', '7z', 'tar', 'gz'].includes(ext)) return 'archive';
  return url ? 'link' : 'other';
}

function cleanTags(tags?: string[]): string[] {
  const seen = new Set<string>();
  for (const t of tags ?? []) {
    const trimmed = t.trim();
    if (trimmed) seen.add(trimmed);
  }
  return [...seen];
}

/**
 * The teachers a request is asking for, whichever field it used: `lecturerNames`
 * from a current client, `lecturerName` from one that predates co-teaching.
 * `undefined` means the request never mentioned teachers, so the existing
 * credits must be left alone — an empty array means "clear them".
 */
function requestedLecturers(dto: AdminCourseInput): string[] | undefined {
  if (dto.lecturerNames !== undefined) return cleanTags(dto.lecturerNames);
  if (dto.lecturerName !== undefined) return cleanTags([dto.lecturerName]);
  return undefined;
}

/** Drop blank rows, normalise the kind, and let list order set orderIndex. */
function mediaRows(media?: AdminResourceMediaInput[]) {
  return (media ?? [])
    .filter((m) => (m.url ?? '').trim() || (m.caption ?? '').trim())
    .map((m, i) => {
      const url = (m.url ?? '').trim();
      return {
        kind: mediaKind(m.kind, url),
        url: url || null,
        fileName: m.fileName?.trim() || (url ? labelFromUrl(url) : null),
        fileSizeMb: typeof m.fileSizeMb === 'number' && m.fileSizeMb > 0 ? m.fileSizeMb : null,
        caption: m.caption?.trim() || null,
        orderIndex: i,
      };
    });
}

function fileTypeOf(url: string): string {
  try {
    const name = new URL(url).pathname.split('/').pop() ?? '';
    const ext = name.split('.').pop()?.toLowerCase() ?? '';
    if (ext === 'zip') return 'application/zip';
    if (ext === 'pdf') return 'application/pdf';
    if (['mp4', 'mkv', 'webm'].includes(ext)) return `video/${ext}`;
    if (['mp3', 'm4a'].includes(ext)) return `audio/${ext}`;
    return ext ? `application/${ext}` : 'application/octet-stream';
  } catch {
    return 'application/octet-stream';
  }
}

function labelFromUrl(url: string): string {
  try {
    const name = decodeURIComponent(new URL(url).pathname.split('/').pop() ?? '').trim();
    return name || 'Course file';
  } catch {
    return 'Course file';
  }
}

import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { FeatureService, resourceCategoryFilter } from '../features/features.service';
import { parseManifest } from '../telegram/content-guard';

/**
 * Cheat-sheets, roadmaps and notes.
 *
 * These used to be Courses carrying `contentType: 'cheat-sheet'`, which meant a
 * one-image PDF answered with a curriculum, a duration and a lesson count that
 * could never be filled in. They are short enough to publish in full, so the
 * body travels with the row and the clients render all of it.
 */

/**
 * Every kind of resource the library holds.
 *
 * `book` is a shelf, not a format: it renders with author/ISBN/edition instead
 * of a reading time. The Ethiopian study types (`notes` … `exam`) are the
 * material a student uploads per course, so they carry `yearOfStudy` and
 * `courseCode` and are browsable by category (university → year → course).
 */
export const RESOURCE_TYPES = [
  'cheat-sheet',
  'roadmap',
  'note',
  'book',
  'notes',
  'lecture-notes',
  'slides',
  'test',
  'mid',
  'exam',
] as const;
export type ResourceType = (typeof RESOURCE_TYPES)[number];

/** Types that belong to the Ethiopian study shelves. */
export const STUDY_TYPES = ['notes', 'lecture-notes', 'slides', 'test', 'mid', 'exam'] as const;

/** "New" is a short welcome, matching the course badge (one week). */
const NEW_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * The library is three different things wearing one URL. A reader looking for a
 * reference sheet is not shopping the exam shelf, so the index groups the types
 * instead of printing one eleven-item strip. The API filters by the group so
 * pagination and counts stay correct; the client never filters a partial page.
 */
export const RESOURCE_GROUPS = {
  reference: ['cheat-sheet', 'roadmap', 'note'],
  books: ['book'],
  coursework: ['notes', 'lecture-notes', 'slides'],
  exams: ['test', 'mid', 'exam'],
} as const;
export type ResourceGroup = keyof typeof RESOURCE_GROUPS;

export function groupTypes(group: string | undefined): readonly string[] | null {
  // `in` would accept prototype keys (`toString`, `constructor`) and hand a
  // function to Prisma's `in` filter, turning a stray query string into a 500.
  if (!group || !Object.prototype.hasOwnProperty.call(RESOURCE_GROUPS, group)) return null;
  return RESOURCE_GROUPS[group as ResourceGroup];
}

const resourceInclude = {
  category: true,
  organization: true,
  lecturer: true,
  tags: true,
  media: { orderBy: { orderIndex: 'asc' } },
} satisfies Prisma.ResourceInclude;

type ResourceWith = Prisma.ResourceGetPayload<{ include: typeof resourceInclude }>;

/** Words per minute for the reading estimate — deliberately slow, these are dense. */
const WPM = 180;

/**
 * The one frame a video-only resource gets to show.
 *
 * A post that is just a video has no cover image, so its card and its banner
 * were blank. Cloudinary can hand back a representative still from a video it
 * already hosts (`so_auto`), as a JPEG, with no extra upload: the poster is a
 * URL transformation of the file that is already there. Anything not on our
 * Cloudinary video path returns null and the client falls back to the player.
 */
export function posterForVideo(url: string | null | undefined, width = 640): string | null {
  if (!url) return null;
  const m = /^(https:\/\/res\.cloudinary\.com\/[^/]+\/video\/upload\/)(.*)$/.exec(url);
  if (!m) return null;
  if (!m[2] || m[2].startsWith('so_')) return null;
  return `${m[1]}so_auto,w_${width},c_limit,q_auto,f_auto/${m[2].replace(/\.[a-z0-9]{2,5}$/i, '')}.jpg`;
}

/** The cover to show: the author's own, or a video still, or nothing. */
function coverOf(r: ResourceWith): string | null {
  if (r.coverUrl) return r.coverUrl;
  const video = r.media.find((m) => m.kind === 'video' && m.url);
  return posterForVideo(video?.url);
}

/**
 * Media that could not be mirrored (a 149 MB podcast, for instance) is handed
 * to the bot by row id rather than raw `file_id`: a start payload is capped at
 * 64 characters and a Telegram file id is often longer than that.
 */
const BOT_USERNAME = process.env.TELEGRAM_BOT_USERNAME || 'syncourse_bot';

/**
 * Reading time, when the author has not set one. Counting words in the markdown
 * source over-counts link targets and code, so both are dropped first.
 */
export function estimateReadMinutes(bodyMd: string): number {
  const prose = bodyMd
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[#>*_~`|-]/g, ' ');
  const words = prose.split(/\s+/).filter(Boolean).length;
  return Math.max(1, Math.round(words / WPM));
}

@Injectable()
export class ResourcesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly feature: FeatureService,
  ) {}

  /** Card shape — everything a grid tile needs, and no body. */
  private summary(r: ResourceWith) {
    return {
      id: r.id,
      type: r.type,
      title: r.title,
      slug: r.slug,
      summary: r.summary,
      coverUrl: coverOf(r),
      isPremium: r.isPremium,
      isFeatured: r.isFeatured,
      readMinutes: r.readMinutes || estimateReadMinutes(r.bodyMd),
      viewCount: r.viewCount,
      downloadCount: r.downloadCount,
      publishedAt: r.publishedAt,
      /** True for the first week after publishing — drives the card badge. */
      isNew: Date.now() - r.publishedAt.getTime() < NEW_WINDOW_MS,
      // Book shelf + study material metadata. Null for the older types, so a
      // card only renders the line it actually has.
      bookAuthor: r.bookAuthor,
      bookIsbn: r.bookIsbn,
      bookEdition: r.bookEdition,
      bookPublisher: r.bookPublisher,
      bookYear: r.bookYear,
      yearOfStudy: r.yearOfStudy,
      courseCode: r.courseCode,
      category: r.category ? { name: r.category.name, slug: r.category.slug, icon: r.category.icon } : null,
      organization: r.organization ? { name: r.organization.name, slug: r.organization.slug } : null,
      lecturer: r.lecturer ? { name: r.lecturer.name, slug: r.lecturer.slug } : null,
      tags: r.tags.map((t) => t.tag),
      mediaCount: r.media.length,
      // The kinds present drive the "3 images · 1 PDF" line on a card without
      // shipping every attachment to the index.
      mediaKinds: [...new Set(r.media.map((m) => m.kind))],
    };
  }

  private detail(r: ResourceWith, locked = false) {
    return {
      ...this.summary(r),
      /** True when the body/media require Premium and the viewer has none. */
      locked,
      bodyMd: locked ? '' : r.bodyMd,
      // The source post is the resource itself (that is where the body came
      // from), so it must not be a free back door around the paywall.
      sourceUrl: locked ? null : r.sourceUrl,
      updatedAt: r.updatedAt,
      media: locked
        ? []
        : r.media.map((m) => ({
            id: m.id,
            kind: m.kind,
            url: m.url,
            // A file with no public URL is not gone: the bot still holds the
            // original and can deliver it on request. The web page renders the
            // row and links here instead of hiding the attachment.
            telegramUrl:
              !m.url && m.telegramFileId
                ? `https://t.me/${BOT_USERNAME}?start=dlm_${m.id}`
                : null,
            fileName: m.fileName,
            fileSizeMb: m.fileSizeMb,
            caption: m.caption,
            orderIndex: m.orderIndex,
            manifest: parseManifest(m.manifestJson),
          })),
    };
  }

  /**
   * Search hits for the global box: title, summary, body and tags.
   *
   * The main search box used to answer with courses only, so a reader looking
   * for "MIT books" or "n8n roadmap" was told nothing matched while the
   * resource sat in the library. The same query now returns cards from both.
   */
  async search(q: string, limit = 8, userId?: string) {
    return (await this.searchPage(q, limit, 0, userId)).resources;
  }

  /**
   * The same search, pageable.
   *
   * The global search page can now be filtered to resources alone, which means
   * it needs a real count and a real offset rather than the fixed eight rows a
   * mixed result page can afford.
   */
  async searchPage(q: string, limit = 8, offset = 0, userId?: string) {
    const query = q.trim();
    if (query.length < 2) return { resources: [], total: 0 };
    const insensitive = { contains: query, mode: 'insensitive' as const };
    const viewer = await this.feature.viewer(userId);
    const gated = resourceCategoryFilter(viewer.excludedCategoryIds);
    const where: Prisma.ResourceWhereInput = {
      deletedAt: null,
      ...(gated ? { AND: [gated] } : {}),
      OR: [
        { title: insensitive },
        { summary: insensitive },
        { bodyMd: insensitive },
        { tags: { some: { tag: insensitive } } },
        { category: { name: insensitive } },
        { lecturer: { name: insensitive } },
        { organization: { name: insensitive } },
      ],
    };
    const take = Math.min(Math.max(limit, 1), 40);
    const skip = Math.max(offset, 0);
    const [rows, total] = await Promise.all([
      this.prisma.resource.findMany({
        where,
        include: resourceInclude,
        // Featured first, then the most read; a body-only match should not
        // outrank the resource whose title says exactly what was typed.
        orderBy: [{ isFeatured: 'desc' }, { viewCount: 'desc' }, { publishedAt: 'desc' }],
        take,
        skip,
      }),
      this.prisma.resource.count({ where }),
    ]);
    return { resources: rows.map((r) => this.summary(r)), total };
  }

  /**
   * Cards for the "For your year" shelf: the categories that match a reader's
   * university/department/year plus their study-type tags. Same shape as the
   * library, so a shelf tile and a library tile cannot drift apart.
   */
  async shelf(slugs: string[], tags: string[], limit = 8, userId?: string) {
    if (slugs.length === 0 && tags.length === 0) return [];
    const viewer = await this.feature.viewer(userId);
    const gated = resourceCategoryFilter(viewer.excludedCategoryIds);
    const where: Prisma.ResourceWhereInput = {
      deletedAt: null,
      ...(gated ? { AND: [gated] } : {}),
      OR: [
        ...(slugs.length ? [{ category: { slug: { in: slugs } } }] : []),
        ...(tags.length ? [{ tags: { some: { tag: { in: tags } } } }] : []),
      ],
    };
    const rows = await this.prisma.resource.findMany({
      where,
      include: resourceInclude,
      orderBy: [{ publishedAt: 'desc' }],
      take: Math.min(Math.max(limit, 1), 24),
    });
    return rows.map((r) => this.summary(r));
  }

  async list(filters: {
    type?: string;
    group?: string;
    category?: string;
    organization?: string;
    lecturer?: string;
    tag?: string;
    q?: string;
    sort?: string;
    year?: number;
    limit?: number;
    offset?: number;
  }, userId?: string) {
    const where: Prisma.ResourceWhereInput = { deletedAt: null };
    const viewer = await this.feature.viewer(userId);
    const gated = resourceCategoryFilter(viewer.excludedCategoryIds);
    if (gated) where.AND = [gated];
    const typesInGroup = groupTypes(filters.group);
    if (filters.type && RESOURCE_TYPES.includes(filters.type as ResourceType)) where.type = filters.type;
    else if (typesInGroup) where.type = { in: [...typesInGroup] };
    if (filters.category) where.category = { slug: filters.category };
    if (Number.isFinite(filters.year)) where.yearOfStudy = filters.year;
    if (filters.organization) where.organization = { slug: filters.organization };
    if (filters.lecturer) where.lecturer = { slug: filters.lecturer };
    if (filters.tag) where.tags = { some: { tag: filters.tag } };
    if (filters.q) {
      where.OR = [
        { title: { contains: filters.q, mode: 'insensitive' } },
        { summary: { contains: filters.q, mode: 'insensitive' } },
        { bodyMd: { contains: filters.q, mode: 'insensitive' } },
        { tags: { some: { tag: { contains: filters.q, mode: 'insensitive' } } } },
      ];
    }

    const orderBy: Prisma.ResourceOrderByWithRelationInput[] =
      filters.sort === 'popular'
        ? [{ viewCount: 'desc' }, { publishedAt: 'desc' }]
        : filters.sort === 'a-z'
          ? [{ title: 'asc' }]
          : [{ publishedAt: 'desc' }];

    const limit = Number.isFinite(filters.limit)
      ? Math.min(Math.max(Math.trunc(filters.limit as number), 1), 100)
      : 30;
    const offset = Number.isFinite(filters.offset)
      ? Math.max(Math.trunc(filters.offset as number), 0)
      : 0;

    const [total, rows, counts, catGroups] = await Promise.all([
      this.prisma.resource.count({ where }),
      this.prisma.resource.findMany({ where, orderBy, take: limit, skip: offset, include: resourceInclude }),
      // Tab counts are for the whole library, not the filtered slice, so the
      // "Roadmaps 4" chip does not drop to 0 the moment you filter to notes.
      this.prisma.resource.groupBy({ by: ['type'], where: { deletedAt: null }, _count: true }),
      // Same reasoning for the category pills, and it has to come from here
      // rather than GET /categories: that list is course-driven and hides a
      // category whose only content is a cheat-sheet.
      this.prisma.resource.groupBy({
        by: ['categoryId'],
        where: { deletedAt: null, categoryId: { not: null } },
        _count: true,
      }),
    ]);

    const catIds = catGroups.map((c) => c.categoryId).filter((id): id is string => !!id);
    const catRows = catIds.length
      ? (
          await this.prisma.category.findMany({
            where: { id: { in: catIds } },
            select: { id: true, name: true, slug: true, icon: true },
            orderBy: { name: 'asc' },
          })
        ).filter((c) => viewer.canSeeCategory(c.id))
      : [];
    const catCount = new Map(catGroups.map((c) => [c.categoryId, c._count]));

    return {
      total,
      results: rows.map((r) => this.summary(r)),
      counts: Object.fromEntries(counts.map((c) => [c.type, c._count])) as Record<string, number>,
      categories: catRows.map((c) => ({
        name: c.name,
        slug: c.slug,
        icon: c.icon,
        count: catCount.get(c.id) ?? 0,
      })),
    };
  }

  /** Detail plus a short "more like this" rail, so the page is never a dead end. */
  async detailBySlug(slug: string, userId?: string, countView = true) {
    const row = await this.prisma.resource.findUnique({ where: { slug }, include: resourceInclude });
    if (!row || row.deletedAt) throw new NotFoundException('Resource not found');
    // A direct link must not open a resource on an unreleased shelf.
    const viewer = await this.feature.viewer(userId);
    if (!viewer.canSeeCategory(row.categoryId)) throw new NotFoundException('Resource not found');

    // Premium resources are public to list but not to read: the body and every
    // attachment need an active plan. Previously the full body and all raw
    // media URLs were returned to anonymous callers.
    let premiumActive = false;
    if (row.isPremium && userId) {
      const user = await this.prisma.user.findUnique({ where: { id: userId } });
      premiumActive =
        !!user && user.planType === 'premium' && (!user.planExpiresAt || user.planExpiresAt > new Date());
    }
    const locked = row.isPremium && !premiumActive;

    // Fire-and-forget: a failed counter must not fail the read. Prefetches are
    // skipped so a crawler or a hover does not read as engagement.
    if (countView) {
      this.prisma.resource
        .update({ where: { id: row.id }, data: { viewCount: { increment: 1 } } })
        .catch(() => undefined);
    }

    const relatedFilter = resourceCategoryFilter(viewer.excludedCategoryIds);
    const related = await this.prisma.resource.findMany({
      where: {
        deletedAt: null,
        id: { not: row.id },
        ...(relatedFilter ? { AND: [relatedFilter] } : {}),
        OR: [
          row.categoryId ? { categoryId: row.categoryId } : {},
          { type: row.type },
        ].filter((c) => Object.keys(c).length > 0),
      },
      orderBy: [{ viewCount: 'desc' }, { publishedAt: 'desc' }],
      take: 6,
      include: resourceInclude,
    });

    return { ...this.detail(row, locked), related: related.map((r) => this.summary(r)) };
  }

  /** Counted separately from views so "opened" and "kept" stay distinguishable. */
  async countDownload(slug: string) {
    const row = await this.prisma.resource.findUnique({ where: { slug }, select: { id: true } });
    if (!row) throw new NotFoundException('Resource not found');
    const updated = await this.prisma.resource.update({
      where: { id: row.id },
      data: { downloadCount: { increment: 1 } },
      select: { downloadCount: true },
    });
    return { ok: true, downloadCount: updated.downloadCount };
  }
}

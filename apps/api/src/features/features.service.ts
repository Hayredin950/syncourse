import { BadRequestException, ForbiddenException, Injectable, NotFoundException, OnModuleInit } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { filterVisibleCategories } from '../catalog/category-visibility';

/**
 * A product surface that can be released independently of a deploy.
 *
 * Keep the default at `admin`: a feature added to this list is invisible to
 * readers until an admin flips it. That is the whole safety property — an
 * unfinished shelf can ship in the build without shipping to the public.
 */
export type FeatureStage = 'admin' | 'public' | 'off';

export interface FeatureDefinition {
  key: string;
  label: string;
  description: string;
  stage: FeatureStage;
  categorySlug?: string;
  deepLink?: string;
  sortOrder?: number;
}

/**
 * Features the server knows about. `onModuleInit` inserts any missing rows with
 * the stage below; it never overwrites an admin's decision.
 *
 * Add a new feature here (stage `admin`), give its route or category a
 * `FeatureService` check, and it is born behind the gate.
 */
export const FEATURE_REGISTRY: FeatureDefinition[] = [
  {
    key: 'ethiopian',
    label: 'Ethiopian study material',
    description: 'Notes, slides and exams grouped by year, department and course.',
    stage: 'admin',
    categorySlug: 'ethiopian',
    deepLink: '/ethiopian',
    sortOrder: 10,
  },
  {
    key: 'books',
    label: 'Books',
    description: 'Open-licensed and public-domain titles by shelf.',
    stage: 'admin',
    categorySlug: 'books',
    deepLink: '/books',
    sortOrder: 20,
  },
  {
    key: 'circles',
    label: 'Study circles',
    description: 'Shared study walls, members and progress.',
    stage: 'public',
    deepLink: '/circles',
    sortOrder: 30,
  },
  {
    key: 'assistant',
    label: 'Ask Syncourse',
    description: 'The catalogue assistant and its answers.',
    stage: 'public',
    deepLink: '/assistant',
    sortOrder: 40,
  },
  {
    key: 'premium',
    label: 'Premium plans',
    description: 'Paid plans, gifting and the Premium shelf.',
    stage: 'public',
    deepLink: '/premium',
    sortOrder: 50,
  },
  {
    key: 'recommendations',
    label: 'For you',
    description: 'Personalised course and resource picks.',
    stage: 'public',
    deepLink: '/recommendations',
    sortOrder: 60,
  },
];

const STAGES: FeatureStage[] = ['admin', 'public', 'off'];
const CACHE_MS = 10_000;

interface FeatureRow {
  key: string;
  label: string;
  description: string;
  stage: string;
  categorySlug: string | null;
  deepLink: string | null;
  releasedAt: Date | null;
  announceOnRelease: boolean;
  sortOrder: number;
  updatedAt: Date;
}

interface CategoryRow {
  id: string;
  slug: string;
  parentId: string | null;
  visible: boolean;
}

/**
 * One request's answer to "what may this viewer see?".
 *
 * Controllers pass a userId, services ask for a viewer once, and then every
 * list/detail check is a set lookup. The excluded ids are what make the gate
 * real: they are applied to the Prisma query, not just to the rendered card.
 */
export interface FeatureViewer {
  userId?: string;
  isStaff: boolean;
  features: FeatureRow[];
  stages: Map<string, FeatureStage>;
  excludedCategoryIds: string[];
  canSee(key: string): boolean;
  canSeeCategory(categoryId: string | null | undefined): boolean;
  canSeeAnyCategory(categoryIds: string[]): boolean;
  feature(key: string): FeatureRow | undefined;
}

export interface FeaturePayload {
  key: string;
  label: string;
  description: string;
  stage: FeatureStage;
  categorySlug: string | null;
  deepLink: string | null;
  releasedAt: Date | null;
  announceOnRelease: boolean;
  sortOrder: number;
}

export interface ReleasePayload {
  id: string;
  featureKey: string;
  title: string;
  body: string;
  deepLink: string | null;
  releasedAt: Date;
}

export interface FeatureCatalog {
  isStaff: boolean;
  features: FeaturePayload[];
  /** Newest release this reader has not dismissed, if any. */
  release: ReleasePayload | null;
}

/** Prisma fragment for resources: null category stays visible, gated ids do not. */
export function resourceCategoryFilter(excluded: string[]): Prisma.ResourceWhereInput | null {
  if (excluded.length === 0) return null;
  return { OR: [{ categoryId: null }, { categoryId: { notIn: excluded } }] };
}

/** Prisma fragment for courses: drop any course filed under a gated shelf. */
export function courseCategoryFilter(excluded: string[]): Prisma.CourseWhereInput | null {
  if (excluded.length === 0) return null;
  return { NOT: { categories: { some: { categoryId: { in: excluded } } } } };
}

function stageOf(value: string): FeatureStage {
  return STAGES.includes(value as FeatureStage) ? (value as FeatureStage) : 'admin';
}

@Injectable()
export class FeatureService implements OnModuleInit {
  private featureCache: { at: number; rows: FeatureRow[] } | null = null;
  private categoryCache: { at: number; rows: CategoryRow[] } | null = null;

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Register anything new in the code registry. `skipDuplicates` is the point:
   * a feature that already exists keeps the stage the admin chose, so a deploy
   * cannot accidentally re-hide a live shelf or expose an unfinished one.
   */
  async onModuleInit() {
    await this.prisma.feature.createMany({
      data: FEATURE_REGISTRY.map((f) => ({
        key: f.key,
        label: f.label,
        description: f.description,
        stage: f.stage,
        categorySlug: f.categorySlug ?? null,
        deepLink: f.deepLink ?? null,
        sortOrder: f.sortOrder ?? 0,
      })),
      skipDuplicates: true,
    });
    this.invalidate();
  }

  /** Drop the cached flags after any admin write, so a pull-back is immediate. */
  invalidate() {
    this.featureCache = null;
    this.categoryCache = null;
  }

  private async featureRows(): Promise<FeatureRow[]> {
    if (this.featureCache && Date.now() - this.featureCache.at < CACHE_MS) {
      return this.featureCache.rows;
    }
    const rows = await this.prisma.feature.findMany({
      orderBy: [{ sortOrder: 'asc' }, { label: 'asc' }],
      select: {
        key: true,
        label: true,
        description: true,
        stage: true,
        categorySlug: true,
        deepLink: true,
        releasedAt: true,
        announceOnRelease: true,
        sortOrder: true,
        updatedAt: true,
      },
    });
    this.featureCache = { at: Date.now(), rows };
    return rows;
  }

  private async categoryRows(): Promise<CategoryRow[]> {
    if (this.categoryCache && Date.now() - this.categoryCache.at < CACHE_MS) {
      return this.categoryCache.rows;
    }
    const rows = await this.prisma.category.findMany({
      select: { id: true, slug: true, parentId: true, visible: true },
    });
    this.categoryCache = { at: Date.now(), rows };
    return rows;
  }

  async isStaff(userId?: string): Promise<boolean> {
    if (!userId) return false;
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { isStaff: true },
    });
    return !!user?.isStaff;
  }

  /** All category ids under the given roots, roots included. */
  private subtreeIds(rootIds: Iterable<string>, rows: CategoryRow[]): Set<string> {
    const children = new Map<string, string[]>();
    for (const row of rows) {
      if (!row.parentId) continue;
      const list = children.get(row.parentId) ?? [];
      list.push(row.id);
      children.set(row.parentId, list);
    }
    const out = new Set<string>();
    const stack = [...rootIds];
    while (stack.length) {
      const id = stack.pop()!;
      if (out.has(id)) continue;
      out.add(id);
      for (const child of children.get(id) ?? []) stack.push(child);
    }
    return out;
  }

  /**
   * Build the viewer once per request.
   *
   * For a reader, a category is excluded when it is hidden in the catalogue or
   * belongs to a feature that is not public. For staff, only an `off` feature is
   * excluded — `admin` features are exactly what they are previewing.
   */
  async viewer(userId?: string): Promise<FeatureViewer> {
    const [isStaff, features, categories] = await Promise.all([
      this.isStaff(userId),
      this.featureRows(),
      this.categoryRows(),
    ]);

    const stages = new Map<string, FeatureStage>();
    for (const f of features) stages.set(f.key, stageOf(f.stage));

    const excluded = new Set<string>();

    // Hidden catalogue rows are hidden for readers, exactly as
    // filterVisibleCategories already enforces on the tree.
    if (!isStaff) {
      const visible = new Set(filterVisibleCategories(categories, false).map((c) => c.id));
      for (const c of categories) if (!visible.has(c.id)) excluded.add(c.id);
    }

    const gatedSlugs = features
      .filter((f) => {
        const stage = stageOf(f.stage);
        return f.categorySlug && (isStaff ? stage === 'off' : stage !== 'public');
      })
      .map((f) => f.categorySlug!);
    const rootIds = categories.filter((c) => gatedSlugs.includes(c.slug)).map((c) => c.id);
    for (const id of this.subtreeIds(rootIds, categories)) excluded.add(id);

    const canSee = (key: string): boolean => {
      const stage = stages.get(key);
      // Unknown keys are denied: adding a feature to code without registering
      // it must fail closed, not leak a half-built surface.
      if (!stage) return false;
      if (stage === 'public') return true;
      if (stage === 'admin') return isStaff;
      return false;
    };

    const excludedCategoryIds = [...excluded];
    const excludedSet = excluded;

    return {
      userId,
      isStaff,
      features,
      stages,
      excludedCategoryIds,
      canSee,
      canSeeCategory: (id) => !id || !excludedSet.has(id),
      canSeeAnyCategory: (ids) => ids.every((id) => !excludedSet.has(id)),
      feature: (key) => features.find((f) => f.key === key),
    };
  }

  private payload(f: FeatureRow): FeaturePayload {
    return {
      key: f.key,
      label: f.label,
      description: f.description,
      stage: stageOf(f.stage),
      categorySlug: f.categorySlug,
      deepLink: f.deepLink,
      releasedAt: f.releasedAt,
      announceOnRelease: f.announceOnRelease,
      sortOrder: f.sortOrder,
    };
  }

  /**
   * The public feature list, plus the one release notice this reader still has
   * to see. Readers only ever receive public features; staff receive every row
   * so the app can show a preview badge and the admin console can offer the
   * controls.
   */
  async catalog(userId?: string): Promise<FeatureCatalog> {
    const viewer = await this.viewer(userId);
    const visible = viewer.features.filter((f) => viewer.canSee(f.key));
    return {
      isStaff: viewer.isStaff,
      features: visible.map((f) => this.payload(f)),
      release: userId ? await this.unseenRelease(userId) : null,
    };
  }

  /**
   * The newest release notice the reader has not acknowledged.
   *
   * A notice only counts while its feature is still public: if an admin pulls a
   * shelf back before the reader opens the app, they must not be told to go and
   * look at something that is no longer there. Releases from before the account
   * existed are skipped too — a new reader should not get a backlog of "new".
   */
  async unseenRelease(userId: string): Promise<ReleasePayload | null> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { createdAt: true },
    });
    if (!user) return null;
    const row = await this.prisma.featureRelease.findFirst({
      where: {
        releasedAt: { gte: user.createdAt },
        seen: { none: { userId } },
        feature: { stage: 'public' },
      },
      orderBy: { releasedAt: 'desc' },
    });
    return row
      ? {
          id: row.id,
          featureKey: row.featureKey,
          title: row.title,
          body: row.body,
          deepLink: row.deepLink,
          releasedAt: row.releasedAt,
        }
      : null;
  }

  async markReleaseSeen(userId: string, releaseId: string) {
    const release = await this.prisma.featureRelease.findUnique({ where: { id: releaseId } });
    if (!release) throw new NotFoundException('Release not found');
    await this.prisma.featureReleaseSeen.upsert({
      where: { releaseId_userId: { releaseId, userId } },
      create: { releaseId, userId },
      update: {},
    });
    return { seen: true };
  }

  /** Staff-only list for the admin console, including preview and off rows. */
  async adminList(actorId: string) {
    await this.assertStaff(actorId);
    const features = await this.featureRows();
    const releases = await this.prisma.featureRelease.findMany({
      orderBy: { releasedAt: 'desc' },
      select: { id: true, featureKey: true, title: true, releasedAt: true },
    });
    const latest = new Map<string, { id: string; title: string; releasedAt: Date }>();
    for (const r of releases) {
      if (!latest.has(r.featureKey)) latest.set(r.featureKey, r);
    }
    return features.map((f) => ({
      ...this.payload(f),
      lastRelease: latest.get(f.key) ?? null,
    }));
  }

  /**
   * Flip a feature's stage. Going public writes a release row and one in-app
   * notification per reader; going back to admin/off is silent and immediate.
   */
  async setStage(
    actorId: string,
    key: string,
    input: {
      stage?: string;
      label?: string;
      description?: string;
      categorySlug?: string | null;
      deepLink?: string | null;
      announceOnRelease?: boolean;
      sortOrder?: number;
    },
  ) {
    await this.assertStaff(actorId);
    if (input.stage !== undefined && !STAGES.includes(input.stage as FeatureStage)) {
      throw new BadRequestException('stage must be admin, public or off');
    }

    const existing = await this.prisma.feature.findUnique({ where: { key } });
    const nextStage = input.stage !== undefined ? stageOf(input.stage) : undefined;
    const goingPublic = nextStage === 'public' && existing?.stage !== 'public';
    const label = input.label?.trim() || existing?.label;
    if (!label) throw new BadRequestException('label is required for a new feature');

    const data: Prisma.FeatureUpdateInput = {
      ...(input.label !== undefined ? { label: input.label.trim() } : {}),
      ...(input.description !== undefined ? { description: input.description } : {}),
      ...(input.categorySlug !== undefined ? { categorySlug: input.categorySlug || null } : {}),
      ...(input.deepLink !== undefined ? { deepLink: input.deepLink || null } : {}),
      ...(input.announceOnRelease !== undefined ? { announceOnRelease: input.announceOnRelease } : {}),
      ...(input.sortOrder !== undefined ? { sortOrder: input.sortOrder } : {}),
      ...(nextStage ? { stage: nextStage } : {}),
      ...(goingPublic ? { releasedAt: new Date() } : {}),
    };

    const row = existing
      ? await this.prisma.feature.update({ where: { key }, data })
      : await this.prisma.feature.create({
          data: {
            key,
            label: label!,
            description: input.description ?? '',
            stage: nextStage ?? 'admin',
            categorySlug: input.categorySlug ?? null,
            deepLink: input.deepLink ?? null,
            announceOnRelease: input.announceOnRelease ?? true,
            sortOrder: input.sortOrder ?? 0,
            releasedAt: goingPublic ? new Date() : null,
          },
        });

    this.invalidate();

    let release: ReleasePayload | null = null;
    if (goingPublic && row.announceOnRelease) {
      release = await this.createRelease(row);
    }

    return { ...this.payload(row as FeatureRow), release };
  }

  private releaseLink(feature: FeatureRow): string {
    if (feature.deepLink) return feature.deepLink;
    if (feature.categorySlug) return `/resources?category=${encodeURIComponent(feature.categorySlug)}`;
    return '/';
  }

  private async createRelease(feature: FeatureRow): Promise<ReleasePayload> {
    const title = `${feature.label} is live`;
    const body =
      feature.description?.trim() ||
      `${feature.label} is now open to everyone. Tap to take a look.`;
    const deepLink = this.releaseLink(feature);

    const created = await this.prisma.featureRelease.create({
      data: {
        featureKey: feature.key,
        title,
        body,
        deepLink,
      },
    });

    // One bell entry per reader. The launch dialog reads FeatureRelease
    // directly; the notification is the durable copy for anyone who dismisses
    // the dialog and wants to find the feature again later.
    const users = await this.prisma.user.findMany({
      where: { isStaff: false },
      select: { id: true },
    });
    if (users.length > 0) {
      await this.prisma.notification.createMany({
        data: users.map((u) => ({
          userId: u.id,
          type: 'feature_release',
          title,
          body,
          deepLink,
        })),
      });
    }

    return {
      id: created.id,
      featureKey: created.featureKey,
      title: created.title,
      body: created.body,
      deepLink: created.deepLink,
      releasedAt: created.releasedAt,
    };
  }

  async assertFeature(key: string, userId?: string) {
    const viewer = await this.viewer(userId);
    if (!viewer.canSee(key)) throw new NotFoundException('Not found');
    return viewer;
  }

  async assertStaff(userId?: string) {
    if (!(await this.isStaff(userId))) throw new ForbiddenException('Staff access required');
  }
}

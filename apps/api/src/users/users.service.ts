import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import * as bcrypt from 'bcryptjs';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';

/** shape of a course the user has engaged with (downloaded/saved/liked) */
type EngagedCourse = {
  id: string;
  title: string;
  language: string;
  contentType: string;
  lecturers: { lecturer: { name: string; photoUrl: string | null } }[];
  level: { name: string } | null;
  categories: { category: { name: string } | null }[];
  tags: { tag: string }[];
};

@Injectable()
export class UsersService {
  constructor(private readonly prisma: PrismaService) {}

  /** Profile page stat grid: Downloaded / Saved / Liked / Lists / Reviews. */
  async profile(userId: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new NotFoundException('User not found');

    const [downloadedCourses, saved, liked, lists, reviews, sessions, pendingSub] = await Promise.all([
      // Distinct courses, not raw deliveries: six parts of one course is one
      // course taken.
      this.prisma.downloadEvent.findMany({
        where: { userId },
        distinct: ['courseId'],
        select: { courseId: true },
      }),
      this.prisma.savedCourse.count({ where: { userId } }),
      this.prisma.likedCourse.count({ where: { userId } }),
      this.prisma.collectionList.count({ where: { userId } }),
      this.prisma.review.count({ where: { userId, parentId: null } }),
      this.prisma.session.findMany({
        where: { userId },
        orderBy: { createdAt: 'desc' },
        take: 10,
      }),
      this.prisma.subscription.findFirst({
        where: { userId, status: 'pending' },
        orderBy: { createdAt: 'desc' },
      }),
    ]);

    // A pending banner is a prompt to finish a payment that can still land.
    // Two things make that untrue: the account already has an active plan (the
    // banner would nag someone who has paid), and the order is older than the
    // rail's own window (Tikur sessions die after 15 minutes, so a day-old
    // "pending" row is just abandoned). Neither case is shown; the admin queue
    // still has the row for a person to review.
    const now = Date.now();
    const premiumActive =
      user.planType === 'premium' &&
      (!user.planExpiresAt || user.planExpiresAt.getTime() > now);
    const pendingTtlMs = pendingSub?.paymentMethod === 'tikurpay' ? 20 * 60_000 : 24 * 60 * 60_000;
    const payablePending =
      !premiumActive && pendingSub && now - pendingSub.createdAt.getTime() <= pendingTtlMs
        ? pendingSub
        : null;

    return {
      id: user.id,
      name: user.name,
      username: user.username,
      email: user.email,
      avatarUrl: user.avatarUrl,
      gender: user.gender,
      isVerified: user.isVerified,
      isStaff: user.isStaff,
      planType: user.planType,
      planExpiresAt: user.planExpiresAt,
      telegramLinked: user.telegramId != null,
      telegramUsername: user.telegramId != null ? user.telegramUsername : null,
      onboardedAt: user.onboardedAt,
      interests: user.interests,
      yearOfStudy: user.yearOfStudy,
      department: user.department,
      university: user.university,
      settings: user.settings as Record<string, unknown> | null,
      privacy: user.privacy as Record<string, string> | null,
      hasGoogle: !!user.googleId,
      hasGithub: !!user.githubId,
      hasPassword: !!user.passwordHash,
      pendingPayment: payablePending
        ? { id: payablePending.id, planName: payablePending.planName, paymentMethod: payablePending.paymentMethod, amount: payablePending.amount }
        : null,
      memberSince: user.createdAt,
      stats: { downloaded: downloadedCourses.length, saved, liked, lists, reviews },
      sessions: sessions.map((s) => ({
        id: s.id,
        device: s.device,
        ip: s.ip,
        active: s.active,
        createdAt: s.createdAt,
      })),
    };
  }

  async updateProfile(
    userId: string,
    data: {
      name?: string;
      username?: string;
      gender?: string | null;
      avatarUrl?: string;
      yearOfStudy?: number | null;
      department?: string | null;
      university?: string | null;
      interests?: string[];
      settings?: Record<string, unknown>;
      privacy?: Record<string, string>;
    },
  ) {
    let username = data.username?.trim().replace(/^@/, '');
    if (username && !/^[a-zA-Z0-9_]{3,24}$/.test(username)) {
      throw new BadRequestException('Username must be 3–24 characters (letters, numbers, underscore)');
    }
    if (username) {
      const taken = await this.prisma.user.findUnique({ where: { username } });
      if (taken && taken.id !== userId) {
        throw new BadRequestException('That username is already taken');
      }
    }
    const user = await this.prisma.user.update({
      where: { id: userId },
      data: {
        ...(data.name ? { name: data.name } : {}),
        ...(username ? { username } : {}),
        // An explicit null/empty means "prefer not to say" and must clear the
        // column; skipping it left the old value stuck forever.
        ...(data.gender !== undefined ? { gender: data.gender || null } : {}),
        ...(data.avatarUrl ? { avatarUrl: data.avatarUrl } : {}),
        // Study profile: 1–7 is a real year; anything else clears it. The shelf
        // treats a missing value as "no year", never as year 0.
        ...(data.yearOfStudy !== undefined
          ? { yearOfStudy: Number.isFinite(data.yearOfStudy) && data.yearOfStudy! > 0 && data.yearOfStudy! <= 7 ? data.yearOfStudy : null }
          : {}),
        ...(data.department !== undefined ? { department: data.department?.trim() || null } : {}),
        ...(data.university !== undefined ? { university: data.university?.trim() || null } : {}),
        // Same normalisation as onboarding, so a topic cannot be stored twice
        // or in a different case from the one the recommender looks up.
        ...(data.interests !== undefined ? { interests: cleanInterests(data.interests) } : {}),
        ...(data.settings !== undefined ? { settings: data.settings as Prisma.InputJsonValue } : {}),
        ...(data.privacy !== undefined ? { privacy: data.privacy as Prisma.InputJsonValue } : {}),
      },
    });
    return {
      id: user.id,
      name: user.name,
      username: user.username,
      gender: user.gender,
      avatarUrl: user.avatarUrl,
      yearOfStudy: user.yearOfStudy,
      department: user.department,
      university: user.university,
      settings: user.settings as Record<string, unknown> | null,
      privacy: user.privacy as Record<string, string> | null,
    };
  }

  /**
   * Finish the welcome flow. Interests are stored as topic slugs and are used
   * only to seed the home shelves; skipping still sets `onboardedAt` so the
   * flow does not reappear on every visit.
   */
  async completeOnboarding(userId: string, interests: string[]) {
    const clean = [...new Set(interests.map((i) => i.trim().toLowerCase()).filter(Boolean))].slice(0, 12);
    const user = await this.prisma.user.update({
      where: { id: userId },
      data: { onboardedAt: new Date(), interests: clean },
      select: { onboardedAt: true, interests: true },
    });
    return { onboardedAt: user.onboardedAt, interests: user.interests };
  }

  /** Full phonofilm-style stats dashboard for the profile Stats tab. */
  async stats(userId: string) {
    const now = new Date();

    // courses the user has engaged with (downloaded + saved + liked), deduped by course
    const courseInclude = {
      include: {
        categories: { include: { category: true } },
        tags: true,
        level: true,
        lecturers: { include: { lecturer: true }, orderBy: { orderIndex: 'asc' } },
      },
    } as const;
    const [saved, liked, ratings, reviews, downloads, user] = await Promise.all([
      this.prisma.savedCourse.findMany({ where: { userId }, include: { course: courseInclude } }),
      this.prisma.likedCourse.findMany({ where: { userId }, include: { course: courseInclude } }),
      this.prisma.rating.findMany({ where: { userId }, orderBy: { createdAt: 'asc' } }),
      this.prisma.review.findMany({ where: { userId, parentId: null }, include: { course: true } }),
      this.prisma.downloadEvent.findMany({
        where: { userId },
        orderBy: { createdAt: 'asc' },
        include: { course: courseInclude },
      }),
      this.prisma.user.findUnique({ where: { id: userId } }),
    ]);
    if (!user) throw new NotFoundException('User not found');

    // --- dedupe engaged courses (downloaded first, then saved, then liked) ---
    const byId = new Map<string, EngagedCourse>();
    const downloadedIds = new Set<string>();
    for (const d of downloads) {
      byId.set(d.course.id, d.course);
      downloadedIds.add(d.course.id);
    }
    for (const s of saved) if (!byId.has(s.course.id)) byId.set(s.course.id, s.course);
    for (const l of liked) if (!byId.has(l.course.id)) byId.set(l.course.id, l.course);
    const engaged = [...byId.values()];

    const monthKey = (d: Date) => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
    const last12: string[] = [];
    for (let i = 11; i >= 0; i--) {
      const d = new Date(now.getUTCFullYear(), now.getUTCMonth() - i, 1);
      last12.push(monthKey(d));
    }

    // --- monthly downloads (learning rhythm) ---
    // Counted per course per month, so pulling eight parts of one archive in
    // one month reads as one course rather than eight.
    const monthlyDownloads = last12.map((k) => ({ month: k, count: 0 }));
    const compIdx = new Map(last12.map((k, i) => [k, i]));
    const seenPerMonth = new Set<string>();
    for (const d of downloads) {
      const k = monthKey(d.createdAt);
      const i = compIdx.get(k);
      if (i === undefined) continue;
      const key = `${k}::${d.courseId}`;
      if (seenPerMonth.has(key)) continue;
      seenPerMonth.add(key);
      monthlyDownloads[i].count++;
    }

    // --- rating distribution (0.5..5) ---
    const ratingDistribution: { stars: number; count: number }[] = [];
    const starCounts = new Map<number, number>();
    for (const r of ratings) starCounts.set(r.stars, (starCounts.get(r.stars) ?? 0) + 1);
    for (let s = 5; s >= 1; s--) ratingDistribution.push({ stars: s, count: starCounts.get(s) ?? 0 });

    // --- ranked bars: categories / instructors / languages ---
    const countBy = <T>(arr: T[], key: (t: T) => string | null) => {
      const m = new Map<string, number>();
      for (const x of arr) {
        const k = key(x);
        if (!k) continue;
        m.set(k, (m.get(k) ?? 0) + 1);
      }
      return [...m.entries()]
        .map(([label, count]) => ({ label, count }))
        .sort((a, b) => b.count - a.count)
        .slice(0, 8);
    };
    const categoryCounts = countBy(
      engaged.flatMap((c) => c.categories.map((cc) => cc.category?.name ?? null)),
      (x) => x,
    );
    // Co-taught courses count for every teacher credited, the same way they
    // count for every category they sit in.
    const instructorCounts = countBy(
      engaged.flatMap((c) => c.lecturers.map((cl) => cl.lecturer.name)),
      (x) => x,
    );
    const languageCounts = countBy(engaged, (c) => c.language);

    // --- instructors you learn from most (avatar grid) ---
    const instructorPhotos = new Map<string, string | null>();
    for (const c of engaged)
      for (const cl of c.lecturers)
        if (!instructorPhotos.has(cl.lecturer.name))
          instructorPhotos.set(cl.lecturer.name, cl.lecturer.photoUrl);
    const topInstructors = instructorCounts.slice(0, 8).map((row) => ({
      name: row.label,
      count: row.count,
      photoUrl: instructorPhotos.get(row.label) ?? null,
    }));

    // --- content type breakdown ---
    const typeCounts = new Map<string, number>();
    for (const c of engaged) typeCounts.set(c.contentType, (typeCounts.get(c.contentType) ?? 0) + 1);
    const totalTypes = engaged.length || 1;
    const contentTypeBreakdown = [...typeCounts.entries()]
      .map(([label, count]) => ({ label, count, pct: Math.round((count / totalTypes) * 100) }))
      .sort((a, b) => b.count - a.count);

    // --- difficulty breakdown ---
    const diffCounts = new Map<string, number>();
    for (const c of engaged) diffCounts.set(c.level?.name ?? 'Unspecified', (diffCounts.get(c.level?.name ?? 'Unspecified') ?? 0) + 1);
    const totalDiff = engaged.length || 1;
    const difficultyBreakdown = [...diffCounts.entries()]
      .map(([label, count]) => ({ label, count, pct: Math.round((count / totalDiff) * 100) }))
      .sort((a, b) => b.count - a.count);

    // --- your week (activity by weekday) ---
    const weekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const weekdayCounts = new Array(7).fill(0);
    const bumpDay = (d: Date) => {
      weekdayCounts[d.getUTCDay()]++;
    };
    for (const r of reviews) bumpDay(r.createdAt);
    for (const d of downloads) bumpDay(d.createdAt);
    const yourWeek = weekdays.map((day, i) => ({ day, count: weekdayCounts[i] }));

    // --- watchlist growth (12 months of saved items) ---
    const watchlistGrowth = last12.map((k) => ({ month: k, count: 0 }));
    for (const s of saved) {
      const i = compIdx.get(monthKey(s.createdAt));
      if (i !== undefined) watchlistGrowth[i].count++;
    }

    // --- top tags ---
    const tagCounts = countBy(engaged.flatMap((c) => c.tags.map((t) => t.tag)), (x) => x);
    const topTags = tagCounts.slice(0, 8);

    // --- curated learning-path progress ---
    const pathCourses = await this.prisma.learningPathCourse.findMany({
      where: { courseId: { in: engaged.map((c) => c.id) } },
      include: { path: true },
    });
    const pathIds = [...new Set(pathCourses.map((pc) => pc.pathId))];
    const pathProgress = await Promise.all(
      pathIds.slice(0, 5).map(async (pathId) => {
        const path = await this.prisma.learningPath.findUnique({
          where: { id: pathId },
          include: { courses: true },
        });
        if (!path) return null;
        const total = path.courses.length || 1;
        // "Progress" through a path is how much of it you have actually taken:
        // in your library at all, versus downloaded.
        const inLibrary = path.courses.filter((pc) => byId.has(pc.courseId)).length;
        const downloaded = path.courses.filter((pc) => downloadedIds.has(pc.courseId)).length;
        return {
          id: path.id,
          title: path.title,
          coverUrl: path.coverUrl,
          inLibrary,
          downloaded,
          total,
          pct: Math.round((downloaded / total) * 100),
        };
      }),
    );

    return {
      engagedTotal: engaged.length,
      ratingDistribution,
      monthlyDownloads,
      categoryCounts,
      instructorCounts,
      languageCounts,
      topInstructors,
      contentTypeBreakdown,
      difficultyBreakdown,
      yourWeek,
      watchlistGrowth,
      topTags,
      pathProgress: pathProgress.filter(Boolean),
      // auth/sign-in methods for Settings
      hasGoogle: !!user.googleId,
      hasPassword: !!user.passwordHash,
      emailVerified: user.isVerified,
    };
  }

  async unlinkGoogle(userId: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new NotFoundException('User not found');
    if (!user.googleId) throw new BadRequestException('Google is not linked to this account');
    if (!user.passwordHash) {
      throw new BadRequestException('Set a password first so you can still sign in');
    }
    await this.prisma.user.update({ where: { id: userId }, data: { googleId: null } });
    return { unlinked: true };
  }

  async unlinkGithub(userId: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new NotFoundException('User not found');
    if (!user.githubId) throw new BadRequestException('GitHub is not linked to this account');
    if (!user.passwordHash) {
      throw new BadRequestException('Set a password first so you can still sign in');
    }
    await this.prisma.user.update({ where: { id: userId }, data: { githubId: null } });
    return { unlinked: true };
  }

  async changePassword(
    userId: string,
    currentSessionId: string | undefined,
    currentPassword: string | undefined,
    newPassword: string,
  ) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new NotFoundException('User not found');
    if (newPassword.length < 8) throw new BadRequestException('Password must be at least 8 characters');
    if (user.passwordHash) {
      if (!currentPassword || !bcrypt.compareSync(currentPassword, user.passwordHash)) {
        throw new BadRequestException('Current password is incorrect');
      }
    }
    await this.prisma.user.update({
      where: { id: userId },
      data: { passwordHash: bcrypt.hashSync(newPassword, 10) },
    });
    // A password change must end every other session. The device doing the
    // change stays signed in, which matches what the settings screen promises.
    await this.prisma.session.updateMany({
      where: { userId, ...(currentSessionId ? { id: { not: currentSessionId } } : {}) },
      data: { active: false },
    });
    return { changed: true };
  }

  /** Toggle follow on another user — returns new state. */
  async toggleFollow(followerId: string, followeeId: string) {
    if (followerId === followeeId) throw new BadRequestException('You cannot follow yourself');
    const target = await this.prisma.user.findUnique({ where: { id: followeeId } });
    if (!target) throw new NotFoundException('User not found');
    const existing = await this.prisma.follow.findUnique({
      where: { followerId_followeeId: { followerId, followeeId } },
    });
    if (existing) {
      await this.prisma.follow.delete({ where: { followerId_followeeId: { followerId, followeeId } } });
      return { following: false };
    }
    await this.prisma.follow.create({ data: { followerId, followeeId } });
    return { following: true };
  }

  async following(userId: string) {
    const rows = await this.prisma.follow.findMany({
      where: { followerId: userId },
      orderBy: { createdAt: 'desc' },
      include: { followee: { select: { id: true, name: true, username: true, avatarUrl: true } } },
    });
    return rows.map((r) => ({ id: r.followee.id, name: r.followee.name, username: r.followee.username, avatarUrl: r.followee.avatarUrl }));
  }

  /**
   * A profile as another reader sees it.
   *
   * The switches on /me (download history, reviews, saved, likes) were only
   * honoured inside the Circles feed, so "Only me" did not stop anything from
   * being visible on a real profile page. Each section is filtered here, before
   * the response is built, and an off section is omitted entirely rather than
   * returned as an empty list.
   *
   * `friends` means either direction of a follow — the same audience the
   * Circles feed uses — and a signed-out visitor is never a friend.
   */
  async publicProfile(username: string, viewerId?: string) {
    const handle = String(username ?? '')
      .trim()
      .replace(/^@/, '')
      .toLowerCase();
    if (!handle) throw new NotFoundException('Profile not found');

    const user = await this.prisma.user.findFirst({
      // Handles are stored as typed; a profile link should not depend on the
      // case someone used in the address bar.
      where: { username: { equals: handle, mode: 'insensitive' } },
      select: {
        id: true,
        name: true,
        username: true,
        avatarUrl: true,
        createdAt: true,
        privacy: true,
        university: true,
        department: true,
        yearOfStudy: true,
      },
    });
    if (!user) throw new NotFoundException('Profile not found');

    const privacy = (user.privacy ?? {}) as Record<string, string>;
    let friend = viewerId === user.id;
    if (viewerId && !friend) {
      const link = await this.prisma.follow.findFirst({
        where: {
          OR: [
            { followerId: viewerId, followeeId: user.id },
            { followerId: user.id, followeeId: viewerId },
          ],
        },
        select: { followerId: true },
      });
      friend = !!link;
    }
    const allowed = (key: string) => {
      const audience = privacy[key] ?? 'everyone';
      if (audience === 'everyone') return true;
      if (audience === 'nobody') return false;
      return friend;
    };

    const showDownloads = allowed('downloadHistory');
    const showReviews = allowed('reviews');
    const showSaved = allowed('watchlist');
    const showLikes = allowed('likes');

    const course = { select: { id: true, title: true, slug: true, thumbnailUrl: true } } as const;

    const [followers, following, downloads, reviews, saved, likes, viewerFollow] = await Promise.all([
      this.prisma.follow.count({ where: { followeeId: user.id } }),
      this.prisma.follow.count({ where: { followerId: user.id } }),
      showDownloads
        ? this.prisma.downloadEvent.findMany({
            where: { userId: user.id, course: { deletedAt: null } },
            orderBy: { createdAt: 'desc' },
            distinct: ['courseId'],
            take: 12,
            select: { id: true, createdAt: true, course },
          })
        : Promise.resolve([]),
      showReviews
        ? this.prisma.review.findMany({
            where: { userId: user.id, parentId: null, course: { deletedAt: null } },
            orderBy: { createdAt: 'desc' },
            take: 12,
            select: { id: true, body: true, createdAt: true, course },
          })
        : Promise.resolve([]),
      showSaved
        ? this.prisma.savedCourse.findMany({
            where: { userId: user.id, course: { deletedAt: null } },
            orderBy: { createdAt: 'desc' },
            take: 12,
            select: { createdAt: true, course },
          })
        : Promise.resolve([]),
      showLikes
        ? this.prisma.likedCourse.findMany({
            where: { userId: user.id, course: { deletedAt: null } },
            orderBy: { createdAt: 'desc' },
            take: 12,
            select: { createdAt: true, course },
          })
        : Promise.resolve([]),
      // Directional, unlike `friend` above: the button says "Follow", not
      // "You know each other". A signed-out visitor is never following.
      viewerId && viewerId !== user.id
        ? this.prisma.follow.findUnique({
            where: { followerId_followeeId: { followerId: viewerId, followeeId: user.id } },
            select: { followerId: true },
          })
        : Promise.resolve(null),
    ]);

    const reviewRatings =
      showReviews && reviews.length
        ? await this.prisma.rating.findMany({
            where: { userId: user.id, courseId: { in: reviews.map((r) => r.course.id) } },
            select: { courseId: true, stars: true },
          })
        : [];
    const starsByCourse = new Map(reviewRatings.map((r) => [r.courseId, r.stars]));

    return {
      id: user.id,
      name: user.name,
      username: user.username,
      avatarUrl: user.avatarUrl,
      memberSince: user.createdAt,
      isSelf: viewerId === user.id,
      following: !!viewerFollow,
      study: {
        university: user.university,
        department: user.department,
        yearOfStudy: user.yearOfStudy,
      },
      counts: { followers, following },
      sections: {
        ...(showDownloads ? { downloads } : {}),
        ...(showReviews
          ? {
              reviews: reviews.map((r) => ({
                ...r,
                rating: starsByCourse.get(r.course.id) ?? 0,
              })),
            }
          : {}),
        ...(showSaved ? { saved } : {}),
        ...(showLikes ? { likes } : {}),
      },
    };
  }

  async terminateSession(userId: string, sessionId: string) {
    await this.prisma.session.updateMany({
      where: { id: sessionId, userId },
      data: { active: false },
    });
    return { terminated: true };
  }

  async terminateAllSessions(userId: string) {
    await this.prisma.session.updateMany({ where: { userId }, data: { active: false } });
    return { terminated: true };
  }
}

/** Topic slugs are lowercase, unique and capped so one request cannot bloat the row. */
function cleanInterests(values: string[]): string[] {
  return [...new Set(values.map((v) => v.trim().toLowerCase()).filter(Boolean))].slice(0, 12);
}

import type { CourseSummary } from "@/lib/types";

/**
 * The last courses a reader opened on this device.
 *
 * Deliberately client-side: the point is to be useful before sign-in, and a
 * course page should not need a write request just to remember that someone
 * looked at it. Only the summary fields a card renders are stored, so the list
 * stays small and never carries a course's lessons or reviews into storage.
 */
export type RecentCourse = CourseSummary & { viewedAt: number };

const KEY = "syncourse.recent-courses.v1";
const MAX = 10;

function summary(course: CourseSummary): Omit<RecentCourse, "viewedAt"> {
  return {
    id: course.id,
    title: course.title,
    slug: course.slug,
    description: course.description ?? "",
    thumbnailUrl: course.thumbnailUrl ?? null,
    level: course.level,
    durationMin: course.durationMin,
    lessonCount: course.lessonCount,
    ratingAvg: course.ratingAvg,
    ratingCount: course.ratingCount,
    downloadCount: course.downloadCount,
    isPremium: course.isPremium,
    isFeatured: course.isFeatured,
    contentType: course.contentType,
    categoryNames: course.categoryNames ?? [],
    lecturerName: course.lecturerName ?? null,
    lecturerNames: course.lecturerNames ?? [],
    organizationName: course.organizationName ?? null,
    publishedAt: course.publishedAt ?? "",
    saved: course.saved,
    isNew: course.isNew,
  };
}

export function readRecentCourses(): RecentCourse[] {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((row): row is RecentCourse => {
        if (!row || typeof row !== "object") return false;
        const r = row as Partial<RecentCourse>;
        return typeof r.id === "string" && typeof r.slug === "string" && typeof r.title === "string";
      })
      .slice(0, MAX);
  } catch {
    return [];
  }
}

export function rememberCourse(course: CourseSummary) {
  try {
    const next: RecentCourse = { ...summary(course), viewedAt: Date.now() };
    const rest = readRecentCourses().filter((row) => row.slug !== course.slug);
    localStorage.setItem(KEY, JSON.stringify([next, ...rest].slice(0, MAX)));
  } catch {
    // A private window or a full quota: history is a convenience, not a feature
    // the page depends on.
  }
}

export function clearRecentCourses() {
  try {
    localStorage.removeItem(KEY);
  } catch {
    // Nothing to clear.
  }
}

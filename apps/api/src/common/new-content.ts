/**
 * How long new content wears the "New" badge.
 *
 * A month made half the catalogue look fresh; a week is long enough to notice
 * a drop and short enough to stay meaningful. Courses and resources must agree,
 * so the window lives here instead of being re-declared per service.
 */
export const NEW_CONTENT_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/** True while `publishedAt` is inside the one-week welcome window. */
export function isNewContent(
  publishedAt: Date | string | null | undefined,
  now: Date = new Date(),
): boolean {
  if (!publishedAt) return false;
  const published = publishedAt instanceof Date ? publishedAt : new Date(publishedAt);
  if (Number.isNaN(published.getTime())) return false;
  return now.getTime() - published.getTime() < NEW_CONTENT_WINDOW_MS;
}

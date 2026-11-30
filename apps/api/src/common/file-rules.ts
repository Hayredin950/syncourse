import { Prisma } from '@prisma/client';

/**
 * A linked course file only exists when it has bytes.
 *
 * Older imports recorded an unreadable or empty upload as `fileSizeMb: 0` — for
 * example a ZIP that Telegram stored with no data. Counting such a row makes a
 * course advertise a download the bot cannot deliver, and the picker offers a
 * dead button. `null` means "size unknown", which is still worth offering, so
 * only an explicit zero is treated as empty.
 *
 * This is the one definition every counting and delivery path shares. Query
 * filters use `HAS_BYTES_WHERE` (or `HAS_FILES_WHERE` for a course); in-memory
 * rows use `hasBytes`.
 */
export function hasBytes(file: { fileSizeMb?: number | null }): boolean {
  return file.fileSizeMb == null || file.fileSizeMb > 0;
}

const ONE_MB = 1024 * 1024;

/**
 * Convert Telegram's byte count into the megabytes we persist.
 *
 * A real exercise ZIP of 27 KB is 0.026 MB; rounded to one decimal it became
 * `0.0`, which `hasBytes` then read as an empty upload. That silently dropped
 * the file from counts, the download picker, the vault and the channel card.
 * Keep three decimals and never round a non-empty file down to zero.
 */
export function mbFromBytes(bytes: number | null | undefined): number | null {
  // `null` is "Telegram did not say" (still worth offering). An explicit zero
  // is an empty upload and must stay zero so `hasBytes` excludes it.
  if (bytes == null || !Number.isFinite(bytes)) return null;
  if (bytes <= 0) return 0;
  return Math.max(0.001, Math.round((bytes / ONE_MB) * 1000) / 1000);
}

/** Prisma filter matching `hasBytes` for `TelegramCourseLink` queries. */
export const HAS_BYTES_WHERE: Prisma.TelegramCourseLinkWhereInput = {
  OR: [{ fileSizeMb: null }, { fileSizeMb: { gt: 0 } }],
};

/** A course that still has at least one deliverable linked file. */
export const HAS_FILES_WHERE: Prisma.CourseWhereInput = {
  telegramFiles: { some: HAS_BYTES_WHERE },
};

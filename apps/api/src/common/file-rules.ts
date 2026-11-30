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

/** Prisma filter matching `hasBytes` for `TelegramCourseLink` queries. */
export const HAS_BYTES_WHERE: Prisma.TelegramCourseLinkWhereInput = {
  OR: [{ fileSizeMb: null }, { fileSizeMb: { gt: 0 } }],
};

/** A course that still has at least one deliverable linked file. */
export const HAS_FILES_WHERE: Prisma.CourseWhereInput = {
  telegramFiles: { some: HAS_BYTES_WHERE },
};

/**
 * Bulk classification shared by the API cron and the MTProto worker.
 *
 * Media and unopenable containers need no download. Doing this in SQL clears
 * the whole queue in one pass instead of only the oldest few hundred rows that
 * a `findMany({ take })` would return.
 */
import type { PrismaClient } from '@prisma/client';
import { MEDIA_EXTENSIONS, UNSUPPORTED_EXTENSIONS } from './content-guard';

export async function classifyObvious(prisma: PrismaClient): Promise<number> {
  const media = `\\.(${MEDIA_EXTENSIONS.join('|')})$`;
  const unsupported = `\\.(${[
    ...UNSUPPORTED_EXTENSIONS,
    '[0-9]{3}',
    'r[0-9]{2}',
    'z[0-9]{2}',
  ].join('|')})$`;

  const [courseMedia, courseUnsupported, resourceMedia, resourceUnsupported] =
    await prisma.$transaction([
      prisma.$executeRaw`
        UPDATE "TelegramCourseLink"
        SET "scanStatus" = 'clean', "scanFindings" = NULL, "scannedAt" = now()
        WHERE "scanStatus" IN ('pending', 'failed', 'media-only')
          AND lower(coalesce("fileName", '')) ~ ${media}
      `,
      prisma.$executeRaw`
        UPDATE "TelegramCourseLink"
        SET "scanStatus" = 'unsupported',
            "scanFindings" = json_build_array(json_build_object(
              'kind', 'promo',
              'entry', coalesce("fileName", '(file)'),
              'detail', 'file type the guard cannot open'
            ))::text,
            "scannedAt" = now()
        WHERE "scanStatus" IN ('pending', 'failed')
          AND lower(coalesce("fileName", '')) ~ ${unsupported}
      `,
      prisma.$executeRaw`
        UPDATE "ResourceMedia"
        SET "scanStatus" = 'clean', "scanFindings" = NULL, "scannedAt" = now()
        WHERE "scanStatus" IN ('pending', 'failed', 'media-only')
          AND (
            lower(coalesce("fileName", '')) ~ ${media}
            -- Web-hosted attachments have no filename, only a kind. An image,
            -- video or audio track still has no text page to carry an ad.
            OR ("fileName" IS NULL AND "kind" IN ('image', 'video', 'audio'))
          )
      `,
      prisma.$executeRaw`
        UPDATE "ResourceMedia"
        SET "scanStatus" = 'unsupported',
            "scanFindings" = json_build_array(json_build_object(
              'kind', 'promo',
              'entry', coalesce("fileName", '(file)'),
              'detail', 'file type the guard cannot open'
            ))::text,
            "scannedAt" = now()
        WHERE "scanStatus" IN ('pending', 'failed')
          AND lower(coalesce("fileName", '')) ~ ${unsupported}
      `,
    ]);

  return courseMedia + courseUnsupported + resourceMedia + resourceUnsupported;
}

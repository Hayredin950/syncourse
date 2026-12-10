/**
 * The one place extracted text becomes `ContentChunk` rows.
 *
 * Both indexing waves call this, so the dedupe key and the replace-by-kind rule
 * cannot drift between the Bot API job and the large-file worker.
 */
import type { PrismaClient } from '@prisma/client';
import { ChunkRow, hash, stripNul } from './text-extract';

export async function writeLinkChunks(
  prisma: PrismaClient,
  linkId: string,
  courseId: string,
  rows: ChunkRow[],
  replaceKinds: string[],
): Promise<number> {
  const data = rows
    .filter((r) => r.text.trim())
    .map((r) => {
      const text = stripNul(r.text);
      return {
        courseId,
        linkId,
        sourceKind: stripNul(r.sourceKind),
        sourceName: stripNul(r.sourceName),
        moduleTitle: r.moduleTitle === null ? null : stripNul(r.moduleTitle),
        partIndex: r.partIndex,
        ordinal: r.ordinal,
        text,
        charCount: text.length,
        contentHash: hash(`${r.sourceName}\u0000${r.ordinal}\u0000${text}`),
      };
    });

  // A long backfill runs for an hour over a serverless database; a dropped
  // connection in the middle of one file is transient, not a bad archive.
  // Retrying the write keeps the file from being marked `failed` and downloaded
  // again on the next run. A validation error still fails on the first try.
  const transient = /connection|timeout|terminated|ECONNRESET|P1001|P1002|P1017|P2028/i;
  for (let attempt = 1; ; attempt++) {
    try {
      await prisma.$transaction([
        prisma.contentChunk.deleteMany({ where: { linkId, sourceKind: { in: replaceKinds } } }),
        ...(data.length ? [prisma.contentChunk.createMany({ data, skipDuplicates: true })] : []),
      ]);
      return data.length;
    } catch (err) {
      const message = (err as Error).message ?? '';
      if (attempt >= 3 || !transient.test(message)) throw err;
      await new Promise((resolve) => setTimeout(resolve, attempt * 1500));
    }
  }
}

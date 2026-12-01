/**
 * Convert Telegram drafts the watcher read as resources into courses, in place.
 *
 * Usage:
 *   npx tsx --env-file=.env prisma/reclassify-course.ts <draft-id> [<draft-id>...]
 *
 * Runs the same `IngestDraftService.reclassifyAsCourse()` the staff endpoint
 * `POST /telegram-ingest/drafts/:id/reclassify-course` calls, so the result is
 * identical to an operator-triggered conversion. Keeps the draft id and the
 * imported file ids; deletes the old resource page only after the course is
 * published.
 */
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../src/prisma/prisma.service';
import { CloudinaryService } from '../src/cloudinary/cloudinary.service';
import { TelegramMediaResolver } from '../src/telegram-ingest/media-resolver.service';
import { PipelineService } from '../src/pipeline/pipeline.service';
import { IngestDraftService } from '../src/telegram-ingest/draft.service';

async function main() {
  const ids = process.argv.slice(2).filter((a) => !a.startsWith('-'));
  if (ids.length === 0) {
    console.error('usage: tsx --env-file=.env prisma/reclassify-course.ts <draft-id> [...]');
    process.exit(2);
  }

  const prisma = new PrismaService();
  await prisma.$connect();
  const service = new IngestDraftService(
    prisma,
    new TelegramMediaResolver(new CloudinaryService(new ConfigService())),
    new PipelineService(),
  );

  let failed = 0;
  try {
    for (const id of ids) {
      try {
        const result = await service.reclassifyAsCourse(id);
        console.log(
          JSON.stringify(
            {
              id,
              ok: true,
              reclassifiedFrom: result.reclassifiedFrom ?? null,
              course: result.course ?? null,
              filesAdded: result.filesAdded,
              modules: result.modules,
              categories: result.categories ?? [],
            },
            null,
            2,
          ),
        );
      } catch (err) {
        failed++;
        console.error(`[${id}] reclassify failed: ${(err as Error).message}`);
      }
    }
  } finally {
    await prisma.$disconnect();
  }
  process.exit(failed > 0 ? 1 : 0);
}

void main();

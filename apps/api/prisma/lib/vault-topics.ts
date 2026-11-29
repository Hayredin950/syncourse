/**
 * Resolve a course/resource to its vault topic.
 *
 * Shared by the re-file, re-protect and backfill scripts so all three put a
 * file on the same shelf: the category (and its parent) first, then a clear
 * title signal when the category is missing or too broad.
 */
import type { PrismaClient } from '@prisma/client';
import { vaultThreadId } from '../../src/telegram/vault-config';
import { vaultTopicForSlugs } from '../../src/telegram/vault-plan';

export async function courseThreadIds(
  prisma: PrismaClient,
  courseIds: string[],
): Promise<Map<string, number | undefined>> {
  const out = new Map<string, number | undefined>();
  if (!courseIds.length) return out;

  const [rows, courses] = await Promise.all([
    prisma.courseCategory.findMany({
      where: { courseId: { in: courseIds } },
      select: {
        courseId: true,
        category: { select: { slug: true, parent: { select: { slug: true } } } },
      },
    }),
    prisma.course.findMany({
      where: { id: { in: courseIds } },
      select: { id: true, title: true },
    }),
  ]);

  const titles = new Map(courses.map((course) => [course.id, course.title]));
  const slugs = new Map<string, string[]>();
  for (const row of rows) {
    const list = slugs.get(row.courseId) ?? [];
    list.push(row.category.slug);
    if (row.category.parent?.slug) list.push(row.category.parent.slug);
    slugs.set(row.courseId, list);
  }
  for (const id of courseIds) {
    out.set(
      id,
      vaultThreadId(vaultTopicForSlugs(slugs.get(id) ?? [], titles.get(id))),
    );
  }
  return out;
}

export async function resourceThreadIds(
  prisma: PrismaClient,
  resourceIds: string[],
): Promise<Map<string, number | undefined>> {
  const out = new Map<string, number | undefined>();
  if (!resourceIds.length) return out;

  const rows = await prisma.resource.findMany({
    where: { id: { in: resourceIds } },
    select: {
      id: true,
      title: true,
      category: { select: { slug: true, parent: { select: { slug: true } } } },
    },
  });
  for (const row of rows) {
    out.set(
      row.id,
      vaultThreadId(
        vaultTopicForSlugs(
          [row.category?.slug, row.category?.parent?.slug],
          row.title,
        ),
      ),
    );
  }
  for (const id of resourceIds) {
    if (!out.has(id)) out.set(id, vaultThreadId(vaultTopicForSlugs([])));
  }
  return out;
}

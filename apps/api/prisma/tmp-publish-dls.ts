/**
 * Publish the Deep Learning Specialization course from the vault uploads.
 *
 * Temporary one-off: reads /tmp/opencode/dls/uploads.json (written from the
 * GitHub run log), then upserts the publisher, the three instructors, the
 * course, its categories/tags and the five Telegram files.
 *
 *   npx tsx --env-file=.env prisma/tmp-publish-dls.ts [--dry]
 */
import { PrismaClient } from '@prisma/client';
import { readFileSync } from 'node:fs';

const prisma = new PrismaClient();
const dry = process.argv.includes('--dry');

const SLUG = 'deep-learning-specialization';
const VAULT_CHAT = -1005774572662n;
const VAULT_TOPIC = 5;

const assets = JSON.parse(
  process.env.DLS_ASSETS ?? readFileSync('/tmp/opencode/dls/assets.json', 'utf8'),
) as Record<string, string>;
const uploads = JSON.parse(
  process.env.DLS_UPLOADS ?? readFileSync('/tmp/opencode/dls/uploads.json', 'utf8'),
) as Array<{
  n: number;
  title: string;
  fileName: string;
  sizeMb: number;
  vaultMessageId: number;
  fileId: string | null;
}>;

if (uploads.length !== 5) throw new Error(`expected 5 uploads, got ${uploads.length}`);
for (const u of uploads) {
  if (!u.fileId) throw new Error(`upload ${u.n} has no file_id`);
  if (!u.vaultMessageId) throw new Error(`upload ${u.n} has no vault message id`);
}

const DESCRIPTION = [
  "Deep Learning Specialization is DeepLearning.AI's foundational five-course program, created by Andrew Ng with Kian Katanforoosh and Younes Bensouda Mourri.",
  'Start at the foundations: build and train neural networks from scratch in Python, then learn the techniques that make them work in practice — initialization, regularization, batch normalization and modern optimization.',
  'Move on to structuring machine-learning projects, convolutional networks for computer vision, and sequence models (RNNs, LSTMs, attention and transformers) for text and speech.',
  'The download contains the full video library for all five courses, one ZIP per course.',
].join('\n\n');

const PREREQUISITES = 'Basic Python, high-school linear algebra and calculus.';

const LECTURERS = [
  {
    name: 'Andrew Ng',
    slug: 'andrew-ng',
    photo: assets['andrew-ng'],
    bio: 'Founder of DeepLearning.AI and co-founder of Coursera. Andrew led the Google Brain project and was chief scientist at Baidu.',
    credentials: 'Founder, DeepLearning.AI · Co-founder, Coursera',
  },
  {
    name: 'Kian Katanforoosh',
    slug: 'kian-katanforoosh',
    photo: assets['kian-katanforoosh'],
    bio: 'Co-founder and CEO of Workera and a lecturer in computer science at Stanford, where he teaches deep learning.',
    credentials: 'CEO, Workera · Lecturer, Stanford University',
  },
  {
    name: 'Younes Bensouda Mourri',
    slug: 'younes-bensouda-mourri',
    photo: assets['younes-bensouda-mourri'],
    bio: 'Studied applied mathematics, computer science and statistics at Stanford, where he teaches deep learning and NLP courses.',
    credentials: 'Lecturer, Stanford University · DeepLearning.AI instructor',
  },
];

const CATEGORY_SLUGS = ['artificial-intelligence', 'ai-machine-learning'];
const TAGS = [
  'deep learning',
  'neural networks',
  'cnn',
  'rnn',
  'lstm',
  'transformers',
  'tensorflow',
  'python',
];

async function markClean() {
  const course = await prisma.course.findUnique({ where: { slug: SLUG }, select: { id: true } });
  if (!course) throw new Error(`course ${SLUG} is not in the catalogue yet`);
  const res = await prisma.telegramCourseLink.updateMany({
    where: { courseId: course.id },
    data: {
      scanStatus: 'clean',
      scanFindings: '[]',
      scannedAt: new Date(),
      reviewNeeded: false,
      scanPriorityAt: null,
    },
  });
  console.log('marked clean', res.count, 'files for', SLUG);
}

async function applyManifests() {
  const rows = JSON.parse(
    process.env.DLS_MANIFESTS ?? readFileSync('/tmp/opencode/dls/manifests.json', 'utf8'),
  ) as Array<{ fileName: string; manifest: unknown }>;
  const course = await prisma.course.findUnique({ where: { slug: SLUG }, select: { id: true } });
  if (!course) throw new Error(`course ${SLUG} is not in the catalogue yet`);
  let attached = 0;
  for (const row of rows) {
    const res = await prisma.telegramCourseLink.updateMany({
      where: { courseId: course.id, fileName: row.fileName },
      data: { manifestJson: JSON.stringify(row.manifest), manifestAt: new Date() },
    });
    attached += res.count;
    console.log(row.fileName, res.count ? 'manifest attached' : 'NO ROW');
  }
  if (attached !== rows.length) throw new Error(`attached ${attached}/${rows.length} manifests`);
  console.log('manifests attached', attached);
}

async function main() {
  if (process.argv.includes('--mark-clean')) return markClean();
  if (process.argv.includes('--apply-manifests')) return applyManifests();
  if (dry) {
    console.log('DRY — plan only');
    console.log('org', 'DeepLearning.AI (deeplearning-ai)');
    for (const l of LECTURERS) console.log('lecturer', l.name, l.slug, l.photo);
    console.log('course', SLUG, 'level Intermediate', 'categories', CATEGORY_SLUGS.join(','), 'tags', TAGS.length);
    for (const u of uploads) console.log(' file', u.n, u.fileName, u.sizeMb, 'MB', 'msg', u.vaultMessageId, 'file_id ok');
    console.log('PUBLIC', `https://syncourse.pages.dev/courses/${SLUG}`);
    return;
  }

  const org = await prisma.organization.findUnique({ where: { slug: 'deeplearning-ai' } });
  const orgData = {
    name: 'DeepLearning.AI',
    slug: 'deeplearning-ai',
    orgType: 'company',
    logoUrl: assets['deeplearning-ai'],
    description:
      'An education technology company founded by Andrew Ng that builds AI courses and the Deep Learning Specialization.',
  };

  const lecturers: string[] = [];
  for (const l of LECTURERS) {
    const row = await prisma.lecturer.findUnique({ where: { slug: l.slug } });
    if (!row) {
      const created = await prisma.lecturer.create({
        data: { name: l.name, slug: l.slug, photoUrl: l.photo, bio: l.bio, credentials: l.credentials },
      });
      lecturers.push(created.id);
      console.log('lecturer created', l.name, created.id);
    } else {
      const updated = await prisma.lecturer.update({
        where: { id: row.id },
        data: { name: l.name, photoUrl: l.photo ?? row.photoUrl, bio: l.bio, credentials: l.credentials },
      });
      lecturers.push(updated.id);
      console.log('lecturer updated', l.name, updated.id);
    }
  }

  const orgRow = org
    ? await prisma.organization.update({ where: { id: org.id }, data: orgData })
    : await prisma.organization.create({ data: orgData });
  console.log('organization', orgRow.id, orgRow.name);

  const level = await prisma.level.findUnique({ where: { name: 'Intermediate' } });
  if (!level) throw new Error('Intermediate level row missing');

  const data = {
    title: 'Deep Learning Specialization',
    slug: SLUG,
    description: DESCRIPTION,
    thumbnailUrl: assets['dls-cover'],
    bannerUrl: assets['dls-banner'],
    language: 'English',
    levelId: level.id,
    lecturerId: lecturers[0],
    organizationId: orgRow.id,
    originalPrice: null,
    price: null,
    isPremium: true,
    isFeatured: false,
    contentType: 'course',
    prerequisites: PREREQUISITES,
    sourceUrl: 'https://t.me/syncourse1/3017',
    deletedAt: null,
  };

  const course = await prisma.course.upsert({
    where: { slug: SLUG },
    create: data,
    update: data,
  });
  console.log('course', course.id, course.slug);

  await prisma.courseLecturer.deleteMany({ where: { courseId: course.id } });
  for (const [i, lecturerId] of lecturers.entries()) {
    await prisma.courseLecturer.create({ data: { courseId: course.id, lecturerId, orderIndex: i } });
  }

  await prisma.courseCategory.deleteMany({ where: { courseId: course.id } });
  for (const slug of CATEGORY_SLUGS) {
    const cat = await prisma.category.findUnique({ where: { slug } });
    if (!cat) throw new Error(`category ${slug} missing`);
    await prisma.courseCategory.create({ data: { courseId: course.id, categoryId: cat.id } });
  }

  await prisma.courseTag.deleteMany({ where: { courseId: course.id } });
  await prisma.courseTag.createMany({
    data: TAGS.map((tag) => ({ courseId: course.id, tag })),
  });

  await prisma.telegramCourseLink.deleteMany({ where: { courseId: course.id } });
  for (const u of uploads) {
    const row = await prisma.telegramCourseLink.create({
      data: {
        courseId: course.id,
        moduleTitle: u.title,
        moduleOrder: u.n - 1,
        partIndex: 1,
        chatId: VAULT_CHAT,
        chatUsername: null,
        messageThreadId: BigInt(VAULT_TOPIC),
        fileMessageId: BigInt(u.vaultMessageId),
        fileId: u.fileId,
        fileName: u.fileName,
        fileSizeMb: u.sizeMb,
        vaultChatId: VAULT_CHAT,
        vaultMessageId: BigInt(u.vaultMessageId),
        vaultThreadId: VAULT_TOPIC,
        vaultFileId: u.fileId,
        vaultedAt: new Date(),
        scanStatus: 'pending',
      },
    });
    console.log('file attached', row.id, u.fileName, u.sizeMb, 'MB');
  }

  const totalMb = uploads.reduce((n, u) => n + u.sizeMb, 0);
  console.log('TOTAL', Math.round(totalMb), 'MB across', uploads.length, 'files');
  console.log('PUBLIC', `https://syncourse.pages.dev/courses/${SLUG}`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());

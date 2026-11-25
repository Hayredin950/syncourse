import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import AdmZip from 'adm-zip';
import { listZipNames, scanZipPath, stripZipPath } from './zip-guard';

const PROMO = `To Download More Courses Like This One:
Java, C++, C#, Python and More: https://t.me/The_Coding_Space
`;

function zip(files: Record<string, string>): Buffer {
  const z = new AdmZip();
  for (const [name, body] of Object.entries(files)) z.addFile(name, Buffer.from(body));
  return z.toBuffer();
}

async function withZip<T>(files: Record<string, string>, fn: (path: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), 'syncourse-zip-guard-'));
  const path = join(dir, 'course.zip');
  await writeFile(path, zip(files));
  try {
    return await fn(path);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('streams a ZIP and flags the packager readme and shortcut', async () => {
  await withZip(
    {
      'Readme.txt': PROMO,
      'The_Coding_Space.url': 'URL=https://t.me/The_Coding_Space\n',
      'notes/week-1.md': '# Week 1\n\nWrite your first function.',
    },
    async (path) => {
      const report = await scanZipPath(path, { allowed: ['syncourse', 'syncourse_bot'] });
      assert.equal(report.status, 'flagged');
      assert.ok(report.removable.includes('Readme.txt'));
      assert.ok(report.removable.includes('The_Coding_Space.url'));
      assert.ok(!report.removable.includes('notes/week-1.md'));
    },
  );
});

test('streams a ZIP and drops the logo that belongs to a promo shortcut', async () => {
  await withZip(
    {
      'The_Coding_Space.url': 'URL=https://t.me/The_Coding_Space\n',
      'The_Coding_Space.jpg': 'logo bytes',
      '01 Introduction.mp4': 'video bytes',
    },
    async (path) => {
      const report = await scanZipPath(path, { allowed: ['syncourse', 'syncourse_bot'] });
      assert.ok(report.removable.includes('The_Coding_Space.url'));
      assert.ok(report.removable.includes('The_Coding_Space.jpg'));
      assert.ok(!report.removable.includes('01 Introduction.mp4'));
    },
  );
});

test('leaves a clean archive alone', async () => {
  await withZip(
    {
      'README.md': 'Join the community: https://t.me/syncourse\n',
      'lesson.md': 'Open https://syncourse.pages.dev to track progress.',
    },
    async (path) => {
      const report = await scanZipPath(path, { allowed: ['syncourse'] });
      assert.equal(report.status, 'clean');
      assert.deepEqual(report.removable, []);
    },
  );
});

test('strips only the ad entries from a ZIP on disk', async () => {
  await withZip(
    {
      'Readme.txt': PROMO,
      'The_Coding_Space.url': 'URL=https://t.me/The_Coding_Space\n',
      '01 Introduction.mp4': 'video bytes',
    },
    async (path) => {
      assert.equal(await stripZipPath(path, ['Readme.txt', 'The_Coding_Space.url']), true);
      const names = (await listZipNames(path)).sort();
      assert.deepEqual(names, ['01 Introduction.mp4']);
      const report = await scanZipPath(path, { allowed: ['syncourse'] });
      assert.equal(report.status, 'clean');
    },
  );
});

test('strips bracketed shortcut names literally, not as wildcards', async () => {
  // `zip -d` treats `[...]` as a character class unless `-nw` is passed, so
  // `[CourseClub.Me].url` used to survive while `zip` still exited 0.
  await withZip(
    {
      '[DesireCourse.Net].url': 'URL=https://desirecourse.com/\n',
      '[CourseClub.Me].url': 'URL=https://courseclub.me/\n',
      '01 Introduction.mp4': 'video bytes',
    },
    async (path) => {
      assert.equal(
        await stripZipPath(path, ['[DesireCourse.Net].url', '[CourseClub.Me].url']),
        true,
      );
      assert.deepEqual(await listZipNames(path), ['01 Introduction.mp4']);
    },
  );
});

test('reports a corrupt archive instead of calling it clean', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'syncourse-zip-guard-'));
  const path = join(dir, 'broken.zip');
  await writeFile(path, 'not a zip at all');
  try {
    const report = await scanZipPath(path, { allowed: ['syncourse'] });
    assert.equal(report.status, 'flagged');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

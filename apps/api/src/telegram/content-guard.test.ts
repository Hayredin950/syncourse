import { test } from 'node:test';
import assert from 'node:assert/strict';
import AdmZip from 'adm-zip';
import { analyzeContent, classifyUninspectable, extOf, inspectKind, stripContent } from './content-guard';

/** The exact ad sheet found inside a re-shared LinkedIn Learning pack. */
const PROMO_README = `To Download More Courses Like This One:

Java, C++, C#, Python and More: https://t.me/The_Coding_Space

Linkedin Courses: https://t.me/Linkedin_Learning

Python Courses: https://t.me/LearnPython3

Udemy Courses: https://t.me/Zero_To_Mastery

Codedamn Courses: https://t.me/codedamn

Javascript Courses: https://t.me/JavaScript_Trainings

Web development Courses: https://t.me/webdev_trainings

React and Nextjs Courses: https://t.me/React_Training
`;

function zip(files: Record<string, string>): Buffer {
  const z = new AdmZip();
  for (const [name, body] of Object.entries(files)) z.addFile(name, Buffer.from(body));
  return z.toBuffer();
}

test('flags a packager readme and .url shortcut as removable', () => {
  const buf = zip({
    'Readme.txt': PROMO_README,
    'Linkedin_Learning.url': '[InternetShortcut]\r\nURL=https://t.me/Linkedin_Learning\r\n',
    '01 Introduction.mp4': 'not really a video',
    'notes/week-1.md': '# Week 1\n\nWrite your first function.',
  });
  const report = analyzeContent('linkedin-learning.zip', buf, {
    allowed: ['syncourse', 'syncourse_bot'],
  });
  assert.equal(report.status, 'flagged');
  assert.ok(report.removable.includes('Readme.txt'));
  assert.ok(report.removable.includes('Linkedin_Learning.url'));
  // Course material is never in the removal list.
  assert.ok(!report.removable.includes('notes/week-1.md'));
  assert.ok(report.findings.some((f) => f.kind === 'shortcut'));
  assert.ok(report.findings.some((f) => f.kind === 'promo'));
  assert.ok(report.findings.some((f) => f.url === 'https://t.me/Linkedin_Learning'));
});

test('removes other shortcut formats and their logo siblings', () => {
  const buf = zip({
    'Join our channel.lnk': 'https://t.me/foreign_channel\n',
    'Join our channel.png': 'logo bytes',
    'Course.webloc': 'https://t.me/another_channel\n',
    'Course.desktop': '[Desktop Entry]\nURL=https://t.me/third_channel\n',
    'lesson.md': 'Real course notes.',
  });
  const report = analyzeContent('course.zip', buf, {
    allowed: ['syncourse', 'syncourse_bot'],
  });
  assert.ok(report.removable.includes('Join our channel.lnk'));
  assert.ok(report.removable.includes('Join our channel.png'));
  assert.ok(report.removable.includes('Course.webloc'));
  assert.ok(report.removable.includes('Course.desktop'));
  assert.ok(!report.removable.includes('lesson.md'));
});

test('removes an ad HTML page but keeps a real course page', () => {
  const buf = zip({
    'Download More Courses.html':
      '<a href="https://t.me/foreign_channel">Join our channel for more courses</a>',
    'lesson.html': '<h1>Week 1</h1><p>Real lesson.</p>',
  });
  const report = analyzeContent('course.zip', buf, {
    allowed: ['syncourse', 'syncourse_bot'],
  });
  assert.ok(report.removable.includes('Download More Courses.html'));
  assert.ok(!report.removable.includes('lesson.html'));
});

test('drops the logo that belongs to a promo shortcut', () => {
  const buf = zip({
    'Linkedin_Learning.url': 'URL=https://t.me/Linkedin_Learning\n',
    'LinkedIn_Learning.jpg': 'logo bytes',
    '01 Introduction.mp4': 'not really a video',
  });
  const report = analyzeContent('linkedin-learning.zip', buf, {
    allowed: ['syncourse', 'syncourse_bot'],
  });
  assert.ok(report.removable.includes('Linkedin_Learning.url'));
  assert.ok(report.removable.includes('LinkedIn_Learning.jpg'));
  assert.ok(!report.removable.includes('01 Introduction.mp4'));
});

test('leaves our own channel links alone', () => {  const buf = zip({
    'README.md': 'Join the community: https://t.me/syncourse\n',
    'lesson.md': 'Open https://syncourse.pages.dev to track progress.',
  });
  const report = analyzeContent('course.zip', buf, {
    allowed: ['syncourse', 'syncourse_bot'],
  });
  assert.equal(report.status, 'clean');
  assert.deepEqual(report.removable, []);
});

test('flags a foreign link but does not remove real notes that mention it', () => {
  const buf = zip({
    'notes.md': 'Credits: the author posts at https://t.me/some_author\n',
  });
  const report = analyzeContent('course.zip', buf, {
    allowed: ['syncourse', 'syncourse_bot'],
  });
  assert.equal(report.status, 'flagged');
  assert.deepEqual(report.removable, []);
});

test('plain text ad is flagged', () => {
  const report = analyzeContent('download-more.txt', Buffer.from(PROMO_README), {
    allowed: ['syncourse'],
  });
  assert.equal(report.status, 'flagged');
  assert.ok(report.findings.length >= 2);
});

test('strips only the flagged entries', () => {
  const buf = zip({
    'Readme.txt': PROMO_README,
    'Linkedin_Learning.url': 'URL=https://t.me/Linkedin_Learning\n',
    '01 Introduction.mp4': 'video bytes',
  });
  const cleaned = stripContent(buf, ['Readme.txt', 'Linkedin_Learning.url']);
  assert.ok(cleaned);
  const zipAfter = new AdmZip(cleaned!);
  const names = zipAfter.getEntries().map((e) => e.entryName).sort();
  assert.deepEqual(names, ['01 Introduction.mp4']);
  // The cleaned archive passes the guard.
  const report = analyzeContent('course.zip', cleaned!, { allowed: ['syncourse'] });
  assert.equal(report.status, 'clean');
});

test('removes shortcuts and readmes that advertise a website, not just t.me', () => {
  const buf = zip({
    'Zero_to_mastery.url': '[InternetShortcut]\r\nURL=https://www.udemy.com/course/zero-to-mastery/\r\n',
    'Readme.txt':
      'To Download More Courses Like This One visit https://freecourses.example.com\r\n',
    'Linkedin_Learning.url': '[InternetShortcut]\r\nURL=https://www.linkedin.com/learning/\r\n',
    '01 Introduction.mp4': 'video bytes',
    'notes/week-1.md': '# Week 1\n\nWrite your first function.',
  });
  const report = analyzeContent('course.zip', buf, {
    allowed: ['syncourse', 'syncourse_bot'],
  });
  assert.equal(report.status, 'flagged');
  assert.ok(report.removable.includes('Zero_to_mastery.url'));
  assert.ok(report.removable.includes('Readme.txt'));
  assert.ok(report.removable.includes('Linkedin_Learning.url'));
  assert.ok(!report.removable.includes('01 Introduction.mp4'));
  assert.ok(!report.removable.includes('notes/week-1.md'));

  const cleaned = stripContent(buf, report.removable);
  assert.ok(cleaned);
  const names = new AdmZip(cleaned!).getEntries().map((e) => e.entryName).sort();
  assert.deepEqual(names, ['01 Introduction.mp4', 'notes/week-1.md']);
});

test('leaves a readme that only links to our own site alone', () => {
  const buf = zip({
    'README.md': 'Download the app at https://syncourse.pages.dev/download\n',
  });
  const report = analyzeContent('course.zip', buf, { allowed: ['syncourse'] });
  assert.equal(report.status, 'clean');
  assert.deepEqual(report.removable, []);
});

test('removes the known Cisco and UdemyPie ad sheets even without a promo phrase', () => {
  const buf = zip({
    // The exact shape of the residual files in the Cisco labs and TensorFlow packs.
    '00 ReadMe.txt': 'https://t.me/The_Coding_Space\n',
    'assets/IMPORTANT.txt': 'More packs: https://t.me/UdemyPie\n',
    // A long, ordinary notes file that happens to mention another channel is
    // not an ad sheet and must survive.
    'week-notes.txt': `${'Networking notes. '.repeat(400)}\nhttps://t.me/SomeOtherChannel\n`,
    'lesson.md': 'https://t.me/The_Coding_Space\n',
    '01 Welcome.mp4': 'video bytes',
  });
  const report = analyzeContent('course.zip', buf, { allowed: ['syncourse'] });
  assert.equal(report.status, 'flagged');
  assert.ok(report.removable.includes('00 ReadMe.txt'));
  assert.ok(report.removable.includes('assets/IMPORTANT.txt'));
  assert.ok(!report.removable.includes('week-notes.txt'));
  assert.ok(!report.removable.includes('lesson.md'));
  assert.ok(!report.removable.includes('01 Welcome.mp4'));

  const cleaned = stripContent(buf, report.removable);
  assert.ok(cleaned);
  const names = new AdmZip(cleaned!).getEntries().map((e) => e.entryName).sort();
  assert.deepEqual(names, ['01 Welcome.mp4', 'lesson.md', 'week-notes.txt']);
});

test('removes a branding-only LinkedIn Learning icon even with no .url shortcut', () => {
  const buf = zip({
    'LinkedIn_Learning.jpg': 'jpeg bytes',
    '003 TensorFlow Certificate.html':
      '<html><body>Take the <a href="https://www.tensorflow.org/certificate">exam</a>.</body></html>',
  });
  const report = analyzeContent('15 Where To Go From Here.zip', buf, {
    allowed: ['syncourse'],
  });
  assert.equal(report.status, 'flagged');
  assert.ok(report.removable.includes('LinkedIn_Learning.jpg'));
  assert.ok(!report.removable.includes('003 TensorFlow Certificate.html'));

  const cleaned = stripContent(buf, report.removable);
  assert.ok(cleaned);
  const names = new AdmZip(cleaned!).getEntries().map((e) => e.entryName);
  assert.deepEqual(names, ['003 TensorFlow Certificate.html']);
});

test('a corrupt archive is reported, never silently clean', () => {
  const report = analyzeContent('broken.zip', Buffer.from('not a zip at all'), {
    allowed: ['syncourse'],
  });
  assert.equal(report.status, 'flagged');
});

test('a filename with # keeps its extension', () => {
  // `#` starts a URL fragment, but it is an ordinary character in a filename.
  // Truncating at it made every C# course ZIP look like an unknown file.
  assert.equal(extOf('3. C# Advanced Topics - Prepare for Technical Interviews.zip'), 'zip');
  assert.equal(inspectKind('project#3.zip'), 'zip');
  assert.equal(classifyUninspectable('3. C# Advanced Topics.zip'), null);
  // A real URL still drops its query and fragment first.
  assert.equal(extOf('https://example.com/pack.zip?dl=1'), 'zip');
  assert.equal(extOf('https://example.com/pack.zip#download'), 'zip');
  // A name with no extension is deferred to a byte sniff, not rejected.
  assert.equal(classifyUninspectable('Migrating from AutoCAD to MicroStation'), null);
  assert.equal(classifyUninspectable('notes.docx')?.status, 'unsupported');
});

test('media passes as clean; unopenable containers are marked, not called clean', () => {
  // Video/audio/images have no text page to hide an ad on, so they need no
  // download and no further processing.
  assert.equal(classifyUninspectable('lesson.mp4')?.status, 'clean');
  assert.equal(classifyUninspectable('audio.MP3')?.status, 'clean');
  assert.equal(classifyUninspectable('cover.PNG')?.status, 'clean');
  assert.equal(classifyUninspectable('pack.rar')?.status, 'unsupported');
  assert.equal(classifyUninspectable('split.001')?.status, 'unsupported');
  // A DOCX is a ZIP, but not one this guard opens; be honest about it.
  assert.equal(classifyUninspectable('notes.docx')?.status, 'unsupported');
  // These are worth opening.
  assert.equal(classifyUninspectable('course.zip'), null);
  assert.equal(classifyUninspectable('readme.txt'), null);
  assert.equal(classifyUninspectable('guide.pdf'), null);
  assert.equal(classifyUninspectable(null), null);
});

test('builds a table of contents without extracting anything', () => {
  const z = new AdmZip();
  z.addFile('Module 01/01 Welcome.mp4', Buffer.from('video bytes'));
  z.addFile('Module 01/02 Notes.pdf', Buffer.from('%PDF-1.4 notes'));
  z.addFile('Module 01/03 Worksheet.xlsx', Buffer.from('sheet bytes'));
  z.addFile('Module 02/../../escape.txt', Buffer.from('ignore me'));
  const report = analyzeContent('pack.zip', z.toBuffer());

  assert.ok(report.manifest, 'a readable ZIP always has a manifest');
  assert.equal(report.manifest!.entryCount, 4);
  assert.equal(report.manifest!.truncated, false);
  assert.deepEqual(
    [...report.manifest!.entries.map((e) => e.name)].sort(),
    ['Module 01/01 Welcome.mp4', 'Module 01/02 Notes.pdf', 'Module 01/03 Worksheet.xlsx', 'escape.txt'].sort(),
  );
  const byName = Object.fromEntries(report.manifest!.entries.map((e) => [e.name, e.kind]));
  assert.equal(byName['Module 01/01 Welcome.mp4'], 'video');
  assert.equal(byName['Module 01/02 Notes.pdf'], 'pdf');
  assert.equal(byName['Module 01/03 Worksheet.xlsx'], 'sheet');
  // Traversal segments never reach a reader.
  assert.ok(!report.manifest!.entries.some((e) => e.name.includes('..')));
  const kinds = Object.fromEntries(report.manifest!.kinds.map((k) => [k.label, k.count]));
  assert.equal(kinds.video, 1);
  assert.equal(kinds.pdf, 1);
});

test('a non-archive has no manifest', () => {
  const report = analyzeContent('notes.md', Buffer.from('# Hello\n\nNo links here.'));
  assert.equal(report.manifest, undefined);
});

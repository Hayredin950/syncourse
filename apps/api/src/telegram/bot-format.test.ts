import assert from 'node:assert/strict';
import test from 'node:test';
import {
  botHeader,
  catalogRowHtml,
  channelCaptionHtml,
  channelIndexHtml,
  channelLetterHtml,
  channelLetterRowHtml,
  compact,
  courseCardHtml,
  facetIndexHtml,
  facetListHtml,
  hashtags,
  letterEmoji,
  letterIndexHtml,
  letterListHtml,
  priceLine,
  searchPromptHtml,
  type CourseCardFacts,
} from './bot-format';

/**
 * Pure checks for the bot's card text. No token, no database: these are the
 * strings Telegram will render, so escaping and length limits are the parts
 * that must never regress silently.
 */

const base: CourseCardFacts = {
  title: 'Complete Machine Learning & Data Science',
  slug: 'complete-machine-learning',
  description: 'A long, practical course that starts from the basics and ends with real projects.',
  typeLabel: '📘 Course',
  level: 'Beginner',
  lecturer: 'Andrei Neagoie',
  categories: ['Data Science', 'Machine Learning'],
  tags: ['python'],
  ratingAvg: 4.83,
  ratingCount: 1234,
  downloads: 12345,
  lessons: 42,
  fileCount: 12,
  moduleCount: 8,
  totalMb: 3500,
  fileName: 'complete.zip',
  fileSizeMb: 3500,
  isPremium: true,
  price: 499,
  originalPrice: 999,
  premiumActive: false,
  appUrl: 'https://syncourse.pages.dev',
  inside: '📄 <b>120</b> files inside · 3.4 GB · 90 video',
  isNew: false,
};

test('the header is the same on every screen', () => {
  assert.match(botHeader('Course'), /SYNCOURSE/);
  assert.match(botHeader('Course'), /Course/);
  assert.match(botHeader('Course'), /━/);
});

test('a course card shows only what a reader needs', () => {
  const html = courseCardHtml(base);
  assert.match(html, /🎬 <b>Complete Machine Learning/);
  assert.match(html, /📘 Course · 🎚 Beginner · ⭐ <b>4\.8<\/b>/);
  assert.match(html, /📄 <b>120<\/b> files inside/);
  assert.match(html, /👨‍🏫 Andrei Neagoie/);
  assert.match(html, /🔒 unlock on the web/);
  assert.match(html, /https:\/\/syncourse\.pages\.dev\/courses\/complete-machine-learning/);
  // Counters and hashtags belong to the catalogue/channel, not the card.
  assert.doesNotMatch(html, /downloads/);
  assert.doesNotMatch(html, /At a glance/);
  assert.doesNotMatch(html, /#DataScience/);
});

test('an active plan is shown as covered, not as a price', () => {
  const html = courseCardHtml({ ...base, premiumActive: true });
  assert.match(html, /✅ your plan covers this/);
  assert.doesNotMatch(html, /unlock on the web/);
});

test('a free course says so without a price', () => {
  assert.match(priceLine({ isPremium: false, price: null, originalPrice: null }), /Free/);
  assert.match(
    priceLine({ isPremium: false, price: 100, originalPrice: 200 }),
    /100 ETB.*<s>200 ETB<\/s>/,
  );
});

test('course-provided text is escaped, never interpreted as HTML', () => {
  const html = courseCardHtml({
    ...base,
    title: 'Rust <script>alert(1)</script> & friends',
    lecturer: 'A & B <b>bold</b>',
  });
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /&lt;script&gt;/);
  assert.match(html, /A &amp; B &lt;b&gt;bold&lt;\/b&gt;/);
});

test('the channel caption stays under the 1024-character caption cap', () => {
  const caption = channelCaptionHtml({
    title: 'A very long course title '.repeat(20),
    description: 'word '.repeat(400),
    typeLabel: '📘 Course',
    level: 'All levels',
    lecturer: 'Someone With A Long Name',
    categories: ['Data Science', 'Machine Learning', 'Deep Learning'],
    tags: ['python', 'pytorch', 'tensorflow', 'pandas'],
    ratingAvg: 4.5,
    ratingCount: 10,
    downloads: 4,
    fileCount: 3,
    moduleCount: 2,
    totalMb: 700,
    isPremium: false,
    price: null,
    originalPrice: null,
    appUrl: 'https://syncourse.pages.dev',
  });
  assert.ok(caption.length <= 1000, `caption was ${caption.length} characters`);
  assert.match(caption, /📦 3 files · 700 MB/);
  // The domain stays in the href, but readers see a sentence, not a raw URL.
  assert.match(caption, /Browse every course →/);
  assert.match(caption, /https:\/\/syncourse\.pages\.dev/);
});

test('a catalog row links its title and names the file', () => {
  const html = catalogRowHtml(
    {
      title: 'Docker & Kubernetes',
      slug: 'docker-kubernetes',
      deepLink: 'https://t.me/syncourse_bot?start=dl_docker-kubernetes',
      typeLabel: '📗 Mini-course',
      level: 'Intermediate',
      ratingAvg: 4.2,
      ratingCount: 20,
      isPremium: false,
      lecturer: 'Someone',
      categories: ['DevOps'],
      tags: ['docker'],
      fileCount: 3,
      sizeMb: 2048,
      firstName: 'docker.zip',
    },
    9,
  );
  assert.match(html, /^<b>09<\/b> ▸ <a href="https:\/\/t\.me\/syncourse_bot\?start=dl_docker-kubernetes"><b>Docker &amp; Kubernetes<\/b><\/a>/);
  assert.match(html, /📗 Mini-course · 🎚 Intermediate · ⭐ <b>4\.2<\/b>/);
  // The teacher is part of choosing a course, so the row names them.
  assert.match(html, /👨‍🏫 Someone/);
  assert.match(html, /📦 3 files · 2\.0 GB/);
  assert.doesNotMatch(html, /#DevOps/);
});

test('numbers are compact and hashtags are safe', () => {
  assert.equal(compact(999), '999');
  assert.equal(compact(1234), '1.2K');
  assert.equal(compact(1_000_000), '1M');
  assert.equal(compact(0), '0');
  assert.equal(hashtags(['A B', 'C++', 'A B']), '#AB #C #Syncourse');
  assert.equal(hashtags(Array.from({ length: 9 }, (_, i) => `Tag ${i}`)).split(' ').length, 6);
});

test('the A–Z index and a letter list stay short and scannable', () => {
  const index = letterIndexHtml({ courses: 1234, letters: 28 });
  assert.match(index, /A–Z Index/);
  assert.match(index, /1\.2K/);
  assert.match(index, /28/);
  assert.match(index, /0–9/);

  const list = letterListHtml({
    letter: '0-9',
    total: 12,
    page: 0,
    pages: 2,
    rows: '<b>01</b> ▸ Course',
  });
  assert.match(list, /Letter 0–9/);
  assert.match(list, /12<\/b> courses/);
  assert.match(list, /page 1\/2/);
  assert.match(list, /Course/);
});

test('letter buckets use a large squared-letter emoji', () => {
  assert.ok(letterEmoji('A').includes('🅰'));
  assert.ok(letterEmoji('L').includes('🅻'));
  assert.ok(letterEmoji('L').endsWith('\uFE0F'));
  assert.equal(letterEmoji('0-9'), '0️⃣');
  assert.equal(letterEmoji('#'), '#️⃣');
  assert.equal(letterEmoji('?'), '🔤');

  const html = letterListHtml({
    letter: 'L',
    total: 6,
    page: 0,
    pages: 1,
    rows: '<b>01</b> ▸ Course',
  });
  assert.ok(html.includes('🅻'));
  assert.match(html, /<b>L<\/b>/);
});

test('the search prompt offers examples, not a wall of text', () => {
  const html = searchPromptHtml();
  assert.match(html, /What do you want to learn/);
  assert.match(html, /machine learning/);
  assert.match(html, /topic/);
});

test('the channel index is a map into the channel letters', () => {
  const html = channelIndexHtml({
    courses: 500,
    letters: 28,
    botUrl: 'https://t.me/syncourse_bot',
  });
  assert.match(html, /Course Index/);
  assert.match(html, /Browse every course by letter/);
  assert.match(html, /jump to its list in this channel/);
  assert.match(html, /https:\/\/t\.me\/syncourse_bot/);
});

test('a channel letter post lists linked titles and a way back', () => {
  const row = channelLetterRowHtml(
    {
      title: 'Angular 4 <Beginner>',
      url: 'https://t.me/syncourse_bot?start=view_angular-4',
      meta: '📦 3 files · 425 MB · 👑 Premium',
      by: 'Mosh Hamedani',
    },
    1,
  );
  assert.match(row, /01<\/b> ▸ <a href="https:\/\/t\.me\/syncourse_bot\?start=view_angular-4">/);
  assert.match(row, /Angular 4 &lt;Beginner&gt;/);
  assert.match(row, /425 MB/);
  assert.match(row, /👨‍🏫 Mosh Hamedani/);

  const html = channelLetterHtml({
    letter: 'A',
    total: 12,
    rows: row,
    channelUrl: 'https://t.me/syncourse1',
  });
  assert.match(html, /Letter A/);
  assert.match(html, /12<\/b> courses/);
  assert.match(html, /Back to the A–Z index/);
});

test('categories and instructors get the same browse screens as A–Z', () => {
  const index = facetIndexHtml({ kind: 'category', groups: 12, courses: 91 });
  assert.match(index, /By category/);
  assert.match(index, /91/);
  assert.match(index, /12/);
  assert.match(index, /every course in it/);

  const byTeacher = facetIndexHtml({ kind: 'instructor', groups: 40, courses: 91 });
  assert.match(byTeacher, /By instructor/);
  assert.match(byTeacher, /they teach/);

  const list = facetListHtml({
    kind: 'instructor',
    name: 'Mosh <Hamedani>',
    total: 19,
    page: 0,
    pages: 3,
    rows: '<b>01</b> ▸ Course',
  });
  assert.match(list, /Instructors/);
  assert.match(list, /Mosh &lt;Hamedani&gt;/);
  assert.match(list, /19<\/b> courses · page 1\/3/);
  assert.match(list, /Course/);
});

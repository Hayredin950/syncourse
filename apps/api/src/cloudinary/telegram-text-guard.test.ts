import assert from 'node:assert/strict';
import test from 'node:test';
import sharp from 'sharp';
import { DEFAULT_CHANNEL_URL } from './channel';
import { sanitizeImage } from './image-sanitizer';
import {
  detectLeakedHandles,
  handleGlyphPaths,
  handleSpansFromLine,
  isCodeDecorator,
  isLeakedHandle,
} from './telegram-text-guard';

const CHANNEL = DEFAULT_CHANNEL_URL;

/** A cover-sized card with `text` drawn in the embedded handle glyphs. */
async function coverWithText(
  text: string,
  options: { background?: string; color?: string; fontSize?: number } = {},
): Promise<Buffer> {
  const width = 720;
  const height = 420;
  const fontSize = options.fontSize ?? 40;
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">` +
    `<rect width="${width}" height="${height}" fill="${options.background ?? '#1f2933'}"/>` +
    `<g fill="${options.color ?? '#ffffff'}">${handleGlyphPaths(text, fontSize, 48, 336)}</g>` +
    '</svg>';
  return sharp(Buffer.from(svg)).jpeg({ quality: 95 }).toBuffer();
}

/** A synthetic OCR line with roughly positioned words. */
function ocrLine(text: string): {
  text: string;
  bbox: { x0: number; y0: number; x1: number; y1: number };
  words: { text: string; bbox: { x0: number; y0: number; x1: number; y1: number } }[];
} {
  let x = 0;
  const words = text.split(/\s+/).filter(Boolean).map((word) => {
    const width = Math.max(10, word.length * 18);
    const box = { x0: x, y0: 0, x1: x + width, y1: 40 };
    x += width + 8;
    return { text: word, bbox: box };
  });
  return { text, bbox: { x0: 0, y0: 0, x1: Math.max(1, x), y1: 40 }, words };
}

test('leaked handles and links are recognised, ours and noise are not', () => {
  assert.equal(isLeakedHandle('@SomeChannel', CHANNEL), true);
  assert.equal(isLeakedHandle('@LearnPython3', CHANNEL), true);
  assert.equal(isLeakedHandle('@SQL_Databases', CHANNEL), true);
  assert.equal(isLeakedHandle('https://t.me/OtherChannel', CHANNEL), true);
  assert.equal(isLeakedHandle('t.me/OtherChannel', CHANNEL), true);
  assert.equal(isLeakedHandle('https://t.me/+abc123', CHANNEL), true);

  assert.equal(isLeakedHandle('@syncourse1', CHANNEL), false);
  assert.equal(isLeakedHandle('@syncourse', CHANNEL), false);
  assert.equal(isLeakedHandle('@syncourseI', CHANNEL), false);
  // OCR can glue the `@` into the first glyph of our own painted handle.
  assert.equal(isLeakedHandle('@Asyncoursel', CHANNEL), false);
  assert.equal(isLeakedHandle('@Syncourse_l', CHANNEL), false);
  assert.equal(isLeakedHandle('https://t.me/syncourse1', CHANNEL), false);
  // A different channel that merely shares the prefix is still a leak.
  assert.equal(isLeakedHandle('@syncoursemusic', CHANNEL), true);
  assert.equal(isLeakedHandle('@syncoursefan', CHANNEL), true);

  assert.equal(isLeakedHandle('@a', CHANNEL), false);
  assert.equal(isLeakedHandle('@', CHANNEL), false);
  assert.equal(isLeakedHandle('@api_view', CHANNEL), false);
  assert.equal(isLeakedHandle('@Override', CHANNEL), false);
  assert.equal(isCodeDecorator('api_view'), true);
  assert.equal(isCodeDecorator('LearnPython3'), false);
});

test('OCR noise is reconstructed into one handle span', () => {
  const cases = [
    ['@Machinel Learning Courses', '@MachinelLearningCourses'],
    ['@Machine_Learning_ Courses', '@Machine_Learning_Courses'],
    ['@Artificial Intelligence COM', '@ArtificialIntelligenceCOM'],
    ['@LearnPythons3;', '@LearnPythons3'],
    ['| @JavaScript_Trainings', '@JavaScript_Trainings'],
  ];
  for (const [text, expected] of cases) {
    const spans = handleSpansFromLine(ocrLine(text), CHANNEL);
    assert.equal(spans.length, 1, text);
    assert.equal(spans[0].text, expected, text);
  }
});

test('lone @, short tokens and code decorators are rejected', () => {
  for (const text of ['@', '/ @a \\', 'lwiisle@igi)', "@api_view(['GET'", '@Override']) {
    assert.deepEqual(handleSpansFromLine(ocrLine(text), CHANNEL), [], text);
  }
});

test('a standalone @ inside a code line is not a handle', () => {
  // OCR read `from sklearn import datasets` as `from sklear @ tasets`.
  assert.deepEqual(handleSpansFromLine(ocrLine('from sklear @ tasets I is'), CHANNEL), []);

  const spans = handleSpansFromLine(ocrLine('@ Artificial Intelligence COM'), CHANNEL);
  assert.equal(spans.length, 1);
  assert.equal(spans[0].text, '@ArtificialIntelligenceCOM');
});

test('a handle whose @ OCR dropped is recovered as a bare name', () => {
  // Real reads from the SolidWorks covers: the `@` and often the first letter
  // disappear, leaving `earn_Solidworks` / `_earn_Solidworks`.
  const cases = [
    ['_earn_Solidworks', '@earn_Solidworks'],
    ['earn_Solidworks', '@earn_Solidworks'],
    ['iwAutocad_Explained', '@iwAutocad_Explained'],
    ['Learn_Salidworks,', '@Learn_Salidworks'],
  ];
  for (const [text, expected] of cases) {
    const spans = handleSpansFromLine(ocrLine(text), CHANNEL);
    assert.equal(spans.length, 1, text);
    assert.equal(spans[0].text, expected, text);
    // The paint box must reach left over the missing `@`/first letter.
    assert.ok((spans[0].bleedLeft ?? 0) > 0, `${text} needs a left bleed`);
  }
});

test('ordinary snake_case text is not treated as a bare handle', () => {
  for (const text of ['user_id', 'some_variable_name', 'from x import user_id', 'id']) {
    assert.deepEqual(handleSpansFromLine(ocrLine(text), CHANNEL), [], text);
  }
});

test('a leaked handle is repainted and no longer detected', async () => {
  const input = await coverWithText('@SomeChannel');
  const result = await sanitizeImage(input, 'image/jpeg', { channelUrl: CHANNEL });

  assert.equal(result.changed, true);
  assert.equal(result.mime, 'image/jpeg');
  assert.ok(
    (result.handlesReplaced ?? []).some((handle) => /somechan/i.test(handle)),
    `expected @SomeChannel in ${JSON.stringify(result.handlesReplaced)}`,
  );
  assert.equal(result.textGuardError, undefined);

  const after = await detectLeakedHandles(result.buffer, { channelUrl: CHANNEL });
  assert.equal(
    after.filter((handle) => /somechan/i.test(handle.text)).length,
    0,
    `leaked handle still readable: ${JSON.stringify(after)}`,
  );
});

test('a split, noisy handle is repainted', async () => {
  const input = await coverWithText('@Machinel Learning Courses');
  const result = await sanitizeImage(input, 'image/jpeg', { channelUrl: CHANNEL });
  assert.equal(result.changed, true);
  const after = await detectLeakedHandles(result.buffer, { channelUrl: CHANNEL });
  assert.equal(after.filter((handle) => /machin/i.test(handle.text)).length, 0);
});

test('a plain Telegram URL is repainted', async () => {
  const input = await coverWithText('t.me/OtherChannel');
  const result = await sanitizeImage(input, 'image/jpeg', { channelUrl: CHANNEL });
  assert.equal(result.changed, true);
  const after = await detectLeakedHandles(result.buffer, { channelUrl: CHANNEL });
  assert.equal(after.filter((handle) => /otherchannel/i.test(handle.text)).length, 0);
});

test('a handle drawn without its @ is still repainted', async () => {
  const input = await coverWithText('Learn_Solidworks', {
    background: '#0b3d91',
    color: '#ffffff',
  });
  const result = await sanitizeImage(input, 'image/jpeg', { channelUrl: CHANNEL });
  assert.equal(result.changed, true);
  assert.ok(
    (result.handlesReplaced ?? []).some((handle) => /solidworks/i.test(handle)),
    `expected Learn_Solidworks in ${JSON.stringify(result.handlesReplaced)}`,
  );
  const after = await detectLeakedHandles(result.buffer, { channelUrl: CHANNEL });
  assert.equal(after.filter((handle) => /solidworks/i.test(handle.text)).length, 0);
});

test('our own handle is left alone', async () => {
  const input = await coverWithText('@syncourse1');
  const result = await sanitizeImage(input, 'image/jpeg', { channelUrl: CHANNEL });
  assert.equal(result.changed, false);
  assert.equal(result.buffer, input);
});

test('a code decorator is left alone', async () => {
  const input = await coverWithText('@api_view');
  const result = await sanitizeImage(input, 'image/jpeg', { channelUrl: CHANNEL });
  assert.equal(result.changed, false);
  assert.equal(result.buffer, input);
});

test('an image with no text is returned untouched', async () => {
  const input = await sharp({
    create: { width: 640, height: 360, channels: 4, background: '#1a1815' },
  })
    .jpeg()
    .toBuffer();
  const result = await sanitizeImage(input, 'image/jpeg', { channelUrl: CHANNEL });
  assert.equal(result.changed, false);
  assert.equal(result.buffer, input);
});

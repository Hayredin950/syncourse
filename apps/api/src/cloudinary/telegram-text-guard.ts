/**
 * Telegram handle guard.
 *
 * Covers imported from other people's channels often have that channel's
 * handle burned into the artwork (`@LearnPython3`, `t.me/OtherChannel`, …).
 * Publishing them advertises someone else, so this module reads the image with
 * a local OCR engine, finds any handle that is not ours, paints the original
 * pixels away and draws our handle in the same place.
 *
 * Design choices that matter in production:
 * - OCR runs locally (tesseract.js), so there is no API key, quota or network
 *   dependency beyond the one-time language model.
 * - The replacement glyphs are embedded outlines, so the text renders on a
 *   serverless host that has no fonts installed.
 * - Detection is deliberately tolerant of OCR noise (`@LlearnPython3`,
 *   `@Machinel Learning Courses`); the whole handle is repainted, so reading
 *   every character exactly is not required.
 * - Any failure returns the original image. A guard must never block an
 *   upload or lose a cover.
 */
import { existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { createWorker } from 'tesseract.js';
import { DEFAULT_CHANNEL_URL, channelHandle, isOurHandle } from './channel';
import { HANDLE_GLYPHS, HANDLE_GLYPH_UNITS_PER_EM } from './handle-glyphs';

/**
 * Force the serverless file tracer to bundle Tesseract's WASM core.
 *
 * `tesseract.js-core` loads `tesseract-core-simd.wasm` at runtime through an
 * Emscripten `__dirname` lookup, which Node's static tracer cannot see, so a
 * Vercel deployment ships the JS but not the binary and every OCR call dies
 * with `ENOENT …/tesseract-core-simd.wasm`. Resolving the paths here puts them
 * in the traced dependency graph. The non-SIMD copy is a fallback for a host
 * whose WebAssembly lacks SIMD.
 */
for (const core of ['tesseract-core-simd.wasm', 'tesseract-core.wasm']) {
  try {
    // A template literal is not statically analysable by the tracer, so keep
    // both branches as literal `require.resolve` calls.
    if (core === 'tesseract-core-simd.wasm') {
      require.resolve('tesseract.js-core/tesseract-core-simd.wasm');
    } else {
      require.resolve('tesseract.js-core/tesseract-core.wasm');
    }
  } catch {
    // Local dev may have a different layout; the runtime error is clearer than
    // a startup crash if the package is genuinely missing.
  }
}

export interface TextGuardOptions {
  /** Where the replacement handle should point. Defaults to the channel. */
  channelUrl?: string;
  /** Budget for OCR + paint, in milliseconds. */
  timeoutMs?: number;
  /**
   * Scan corner crops and colour variants as well as the whole image.
   *
   * The full-image pass is enough for most covers and is what uploads use. The
   * scheduled scan turns this on: small corner handles and text over a coloured
   * banner are often only readable after a crop is enlarged, and the crop is
   * also where the previous full-image pass missed them.
   */
  thorough?: boolean;
}

export interface LeakedHandle {
  /** The handle or link as OCR read it, e.g. `@LearnPython3`. */
  text: string;
  /** Bounding box in the original image's pixels. */
  box: { x0: number; y0: number; x1: number; y1: number };
}

export interface TextGuardResult {
  buffer: Buffer;
  mime: string;
  changed: boolean;
  /** Handles that were painted over. */
  replaced: string[];
  /** Set when OCR could not run; the caller keeps the original image. */
  error?: string;
}

interface OcrBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

interface Region {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface OcrWord {
  text: string;
  bbox: OcrBox;
  confidence?: number;
}

interface OcrLine {
  text: string;
  bbox: OcrBox;
  words?: OcrWord[];
}

interface HandleSpan {
  /** Normalised handle text, e.g. `@LearnPython3`. */
  text: string;
  /** Start/end of the painted region in the OCR image's coordinates. */
  startX: number;
  endX: number;
  lineBox: OcrBox;
  words: OcrWord[];
  /**
   * The read ended at the line edge, so OCR may have clipped the tail of the
   * handle (`@Autocad_Expla` instead of `@Autocad_Explained`). The paint box is
   * extended to the edge for these, otherwise the dropped letters stay visible.
   */
  atLineEnd?: boolean;
  /**
   * Extra pixels (in OCR coordinates) to paint left of `startX`. OCR often drops
   * the `@` and the first letter of a handle (`earn_Solidworks`), so a bare
   * read needs a wider box to cover the missing glyphs.
   */
  bleedLeft?: number;
}

type OcrVariant = 'plain' | 'gray' | 'invert' | 'thr-low' | 'thr-light';

interface RawImage {
  data: Buffer;
  width: number;
  height: number;
  channels: number;
}

interface Overlay {
  input: Buffer;
  left: number;
  top: number;
}

const FORMAT_MIME: Record<string, string> = {
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
};

/** Target size of the OCR copy; large enough for small banner text. */
const OCR_MAX_SIDE = 2000;
/** Never upscale past this, and never analyse more than ~4 MP. */
const OCR_MAX_SCALE = 4;
const OCR_MAX_PIXELS = 4_000_000;

/**
 * Decorator names that look exactly like handles on programming-course covers.
 * `@api_view(['GET'` is already rejected by the following-character rule; this
 * list covers decorators that stand alone on the line.
 */
const CODE_DECORATORS = new Set([
  'abstractmethod',
  'action',
  'afterall',
  'aftereach',
  'apiview',
  'app',
  'argument',
  'attr',
  'autowired',
  'await',
  'beanname',
  'beforeall',
  'beforeeach',
  'blueprint',
  'cacheable',
  'classmethod',
  'click',
  'column',
  'command',
  'component',
  'dataclass',
  'deletemapping',
  'deprecated',
  'email',
  'entity',
  'enum',
  'fixture',
  'functionalinterface',
  'generatedvalue',
  'getmapping',
  'id',
  'injectable',
  'jsonignore',
  'jsonproperty',
  'mark',
  'max',
  'min',
  'nonnull',
  'notblank',
  'notempty',
  'notnull',
  'nullable',
  'option',
  'override',
  'param',
  'parameterizedtest',
  'parametrize',
  'patchmapping',
  'pattern',
  'postmapping',
  'property',
  'putmapping',
  'pytest',
  'qualifier',
  'repository',
  'requestmapping',
  'restcontroller',
  'return',
  'returns',
  'route',
  'safevarargs',
  'scheduled',
  'service',
  'size',
  'staticmethod',
  'suppresswarnings',
  'table',
  'template',
  'test',
  'throws',
  'transactional',
  'type',
  'unique',
  'valid',
  'validated',
]);

const TELEGRAM_URL = /(?:https?:\/\/)?(?:www\.)?(?:t\.me|telegram\.me|telegram\.dog)\/[A-Za-z0-9_+%-]+(?:\/[A-Za-z0-9_?&=#%+-]*)?/i;
const TELEGRAM_URL_ANCHORED = /^(?:https?:\/\/)?(?:www\.)?(?:t\.me|telegram\.me|telegram\.dog)\/([A-Za-z0-9_+%-]+)/i;

/**
 * Lines that are source code rather than artwork text.
 *
 * A standalone `@` is easily hallucinated inside a code line: on the
 * "Develop ML Models" cover OCR read `from sklearn import datasets` as
 * `from sklear @ tasets` and the guard painted over `datasets`. When the `@`
 * is not at the start of a line and the line looks like code, treat it as OCR
 * noise rather than a channel handle.
 */
function looksLikeCode(line: string): boolean {
  return /\b(?:from|import|def|class|return|print|const|let|var|function|public|private|protected|void|int|float|double|string|bool|select|insert|update|delete|where|join|async|await|yield|lambda|struct|enum|interface|package|namespace|using|include|require|module|export|new|this|self)\b|\/\/|\/\*|#\s/i.test(
    line,
  );
}

/** True for a name that is a code decorator, not a channel. */
export function isCodeDecorator(name: string): boolean {
  const clean = name.trim().replace(/^@/, '').toLowerCase();
  return CODE_DECORATORS.has(clean) || CODE_DECORATORS.has(clean.replace(/_/g, ''));
}

/**
 * True when a single token is a Telegram handle/link that is not ours.
 *
 * Accepts `@Name`, `t.me/Name`, `https://telegram.me/Name` and invite links.
 * Short tokens (`@a`) are rejected: they are almost always OCR noise.
 */
export function isLeakedHandle(text: string, channelUrl = DEFAULT_CHANNEL_URL): boolean {
  const raw = text.trim();
  const url = TELEGRAM_URL_ANCHORED.exec(raw);
  if (url) {
    const name = url[1].replace(/^@/, '');
    if (name.startsWith('+')) return true; // invite link — never our channel
    return !isOurHandle(name, channelUrl);
  }
  const match = /^@([A-Za-z][A-Za-z0-9_]{0,40})$/.exec(raw);
  if (!match) return false;
  const name = match[1];
  if (name.length < 5 || name.length > 32) return false;
  if (isCodeDecorator(name)) return false;
  return !isOurHandle(name, channelUrl);
}

function lineHeight(line: OcrLine, word?: OcrWord): number {
  const lineH = line.bbox.y1 - line.bbox.y0;
  if (lineH > 0) return lineH;
  return Math.max(1, (word?.bbox.y1 ?? 0) - (word?.bbox.y0 ?? 0));
}

/** The words of a line, with a fallback for OCR results that omit them. */
function lineWords(line: OcrLine): OcrWord[] {
  if (line.words && line.words.length > 0) return line.words;
  return [{ text: line.text, bbox: line.bbox }];
}

/**
 * True when a word looks like a handle whose leading `@` OCR dropped
 * (`earn_Solidworks`, `iwAutocad_Explained`). Requires an underscore plus a
 * capital or digit so ordinary snake_case identifiers are not repainted.
 */
function bareHandleName(token: string): string | null {
  const trimmed = token.trim();
  const match = /^_?([A-Za-z][A-Za-z0-9]*(?:_[A-Za-z0-9]+)+)$/.exec(trimmed);
  if (!match) return null;
  const name = match[1];
  if (name.length < 8 || name.length > 32) return null;
  if (!/[A-Z]/.test(name.slice(1)) && !/[0-9]/.test(name)) return null;
  if (isCodeDecorator(name)) return null;
  return name;
}

/**
 * Find every handle/link in one OCR line.
 *
 * Handles are allowed to be split across words by OCR (`@Machine_Learning_
 * Courses`) and to carry trailing punctuation (`@LearnPythons3;`). The whole
 * run is treated as one span so the repaint covers all of it.
 */
export function handleSpansFromLine(line: OcrLine, channelUrl = DEFAULT_CHANNEL_URL): HandleSpan[] {
  const words = lineWords(line);

  // A plain Telegram URL wins over the `@` scan: `t.me/@Name` is one leak.
  const urlMatch = TELEGRAM_URL.exec(line.text);
  if (urlMatch) {
    const startIndex = words.findIndex((w) => /t\.me|telegram\.(?:me|dog)/i.test(w.text));
    if (startIndex >= 0) {
      const picked: OcrWord[] = [words[startIndex]];
      let last = words[startIndex];
      let compact = urlMatch[0].replace(/^https?:\/\/(?:www\.)?/i, '');
      const height = lineHeight(line, last);
      for (let i = startIndex + 1; i < words.length && compact.length < 80; i++) {
        const candidate = words[i];
        const gap = candidate.bbox.x0 - last.bbox.x1;
        if (gap > height * 0.45) break;
        const token = candidate.text.trim();
        if (!/^[A-Za-z0-9_+/?#=&.%:-]+$/.test(token)) break;
        picked.push(candidate);
        compact += token;
        last = candidate;
      }
      const text = `https://${compact.replace(/^https?:\/\//i, '')}`;
      if (isLeakedHandle(text, channelUrl)) {
        const spanHeight = lineHeight(line, last);
        return [
          {
            text,
            startX: picked[0].bbox.x0,
            endX: last.bbox.x1,
            lineBox: line.bbox,
            words: picked,
            atLineEnd: line.bbox.x1 - last.bbox.x1 <= spanHeight * 1.5,
          },
        ];
      }
    }
  }

  const spans: HandleSpan[] = [];
  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    const at = word.text.indexOf('@');
    if (at < 0) {
      // OCR frequently drops the `@` and even the first letter of a corner
      // handle (`_earn_Solidworks`, `iwAutocad_Explained`). Recover those bare
      // reads so the guard does not leave the handle on the cover.
      const bare = bareHandleName(word.text.replace(/[.,;:!?)\]}>|]+$/, ''));
      if (!bare) continue;
      const height = lineHeight(line, word);
      const atLineStart = word.bbox.x0 - line.bbox.x0 <= height * 1.5;
      const atLineEnd = line.bbox.x1 - word.bbox.x1 <= height * 2;
      if (!atLineStart && !atLineEnd) continue;
      if (looksLikeCode(line.text)) continue;
      if (isOurHandle(bare, channelUrl)) continue;
      let paintEndX = word.bbox.x1;
      let tail = word;
      for (let j = i + 1; j < words.length; j++) {
        const candidate = words[j];
        const gap = candidate.bbox.x0 - tail.bbox.x1;
        if (gap > height * 0.3) break;
        const token = candidate.text.trim();
        if (!/^[A-Za-z]{1,16}$/.test(token)) break;
        paintEndX = candidate.bbox.x1;
        tail = candidate;
      }
      spans.push({
        text: `@${bare}`,
        startX: atLineStart ? line.bbox.x0 : word.bbox.x0,
        endX: paintEndX,
        lineBox: line.bbox,
        words: [word],
        atLineEnd,
        bleedLeft: Math.round(height * 1.6),
      });
      i = words.indexOf(tail);
      continue;
    }
    // An email-like token (`someone@example.com`) has no boundary before `@`.
    if (at > 0 && word.text[at - 1] === '@') continue;

    const height = lineHeight(line, word);
    const tail = word.text.slice(at + 1);
    const nameMatch = /^([A-Za-z][A-Za-z0-9_]*)/.exec(tail);
    let name = nameMatch?.[1] ?? '';
    let picked: OcrWord[] = [];
    let startX = word.bbox.x0;

    if (name) {
      const after = tail.slice(name.length);
      // Code decorators are followed by their arguments: `@api_view(['GET'`.
      if (after && '([{.'.includes(after[0])) continue;
      picked = [word];
      if (at > 0) {
        const ratio = at / Math.max(1, word.text.length);
        startX = word.bbox.x0 + Math.round((word.bbox.x1 - word.bbox.x0) * ratio);
      }
    }

    // `@` recognised as its own word, with the name in the next one.
    let separatedAt = false;
    if (name.length < 5 && word.text.replace(/[^\w@]/g, '') === '@') {
      const next = words[i + 1];
      if (next && next.bbox.x0 - word.bbox.x1 <= height * 0.6) {
        const nextName = /^([A-Za-z][A-Za-z0-9_]{4,31})/.exec(next.text.trim());
        if (nextName) {
          const startsLine = word.bbox.x0 - line.bbox.x0 <= height * 1.5;
          // `from sklear @ tasets` is code, not a channel handle.
          if (!startsLine && looksLikeCode(line.text)) continue;
          name = nextName[1];
          picked = [word, next];
          startX = word.bbox.x0;
          separatedAt = true;
        }
      }
    }

    if (name.length < 5) continue;
    if (name.length > 32) name = name.slice(0, 32);
    if (isCodeDecorator(name)) continue;
    if (isOurHandle(name, channelUrl)) continue;

    let compact = name;
    let last = picked[picked.length - 1];
    // Continuation words are only folded in when the handle starts the line;
    // otherwise a handle inside a sentence would swallow the sentence.
    const atLineStart = startX - line.bbox.x0 <= height * 1.5;
    let absorbed = 0;
    for (let j = i + 1; j < words.length && compact.length < 32 && atLineStart && absorbed < 3; j++, absorbed++) {
      const candidate = words[j];
      if (picked.includes(candidate)) continue;
      const gap = candidate.bbox.x0 - last.bbox.x1;
      if (gap > height * 0.85) break;
      const token = candidate.text.trim();
      const fragment = /^([A-Za-z0-9_]+)([.,;:!?)\]}>|]*)$/.exec(token);
      if (!fragment) break;
      if (fragment[2] && '([{'.includes(fragment[2][0])) break;
      if (compact.length + fragment[1].length > 32) break;
      picked.push(candidate);
      compact += fragment[1];
      last = candidate;
    }

    const atLineEnd = line.bbox.x1 - last.bbox.x1 <= height * 2;
    // OCR sometimes splits the tail of a handle into its own word
    // (`@Autocad_Exp` + `ained`). Absorb tightly-glued letter fragments into
    // the paintable area even though they are not part of the reconstructed
    // name, otherwise the dropped letters stay visible after repainting.
    let paintEndX = last.bbox.x1;
    if (!looksLikeCode(line.text)) {
      let tail = last;
      for (let j = words.indexOf(last) + 1; j < words.length; j++) {
        const candidate = words[j];
        const gap = candidate.bbox.x0 - tail.bbox.x1;
        if (gap > height * 0.3) break;
        const token = candidate.text.trim();
        if (!/^[A-Za-z]{1,16}$/.test(token)) break;
        paintEndX = candidate.bbox.x1;
        tail = candidate;
      }
    }
    const strong = compact.includes('_') || /^(?:https?:\/\/)?(?:www\.)?(?:t\.me|telegram\.)/i.test(compact);
    // OCR can split our own handle (`@syncou` + `rsel`); the first word alone
    // is not close enough to recognise, but the absorbed run is. Re-check the
    // assembled name so a cleaned image is not repainted on every scan.
    if (isOurHandle(compact, channelUrl)) continue;
    // When `/@` was read as its own token, the next word can be brand text
    // rather than a handle: the Python logo on a shirt reads as `@ python`.
    // A real channel name carries a signal — underscore, digit, CamelCase or a
    // t.me link — so an all-lowercase single word after a separate `@` is not
    // painted.
    if (separatedAt && !strong && !/[_0-9]/.test(compact) && !/[A-Z]/.test(compact.slice(1))) continue;
    // A bare `@word` in the middle of a line is usually OCR noise: a code
    // fragment (`from sklear @ tasets`) or a word that happened to gain an @.
    // Only an explicit link or an underscored handle is trusted there.
    if (!atLineStart && !atLineEnd && !strong) continue;
    // Code lines carry decorators and identifiers; only a strong link is safe.
    if (looksLikeCode(line.text) && !strong) continue;

    spans.push({
      text: `@${compact}`,
      startX,
      endX: paintEndX,
      lineBox: line.bbox,
      words: picked,
      atLineEnd,
    });
    i = words.indexOf(last);
  }
  return spans;
}

// ---------------------------------------------------------------------------
// OCR
// ---------------------------------------------------------------------------

let ocrQueue: Promise<unknown> = Promise.resolve();

/** OCR workers are heavy; run one at a time so parallel uploads cannot pile up. */
function serialize<T>(task: () => Promise<T>): Promise<T> {
  const run = ocrQueue.then(task, task);
  ocrQueue = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), Math.max(1, ms));
    timer.unref?.();
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function cacheDir(): string {
  const dir = join(tmpdir(), 'syncourse-ocr');
  try {
    mkdirSync(dir, { recursive: true });
  } catch {
    // A read-only tmp is not fatal; tesseract falls back to its own cache.
  }
  return dir;
}

/** The bundled model, if the deployment included `assets/tessdata`. */
function modelDir(): string | null {
  const candidates = [
    join(__dirname, '..', '..', 'assets', 'tessdata'),
    join(process.cwd(), 'assets', 'tessdata'),
    join(process.cwd(), 'apps', 'api', 'assets', 'tessdata'),
  ];
  for (const dir of candidates) {
    if (existsSync(join(dir, 'eng.traineddata.gz')) || existsSync(join(dir, 'eng.traineddata'))) {
      return dir;
    }
  }
  return null;
}

function ocrScale(width: number, height: number): number {
  const bySide = Math.min(OCR_MAX_SCALE, Math.max(1, OCR_MAX_SIDE / Math.max(width, height)));
  const byPixels = Math.sqrt(OCR_MAX_PIXELS / Math.max(1, width * height));
  // Large posters must be downscaled; only small crops get the upscale.
  return Math.min(OCR_MAX_SCALE, bySide, byPixels);
}

function linesFromPage(page: unknown): OcrLine[] {
  const out: OcrLine[] = [];
  const blocks = (page as { blocks?: unknown[] } | null)?.blocks;
  for (const rawBlock of blocks ?? []) {
    const paragraphs = (rawBlock as { paragraphs?: unknown[] }).paragraphs ?? [];
    for (const rawParagraph of paragraphs) {
      const lines = (rawParagraph as { lines?: unknown[] }).lines ?? [];
      for (const rawLine of lines) {
        const line = rawLine as OcrLine;
        if (!line?.bbox) continue;
        out.push({
          text: String(line.text ?? ''),
          bbox: line.bbox,
          words: Array.isArray(line.words) ? line.words : undefined,
        });
      }
    }
  }
  if (out.length === 0) {
    const fallback = (page as { lines?: unknown[] } | null)?.lines ?? [];
    for (const rawLine of fallback) {
      const line = rawLine as OcrLine;
      if (line?.bbox) {
        out.push({ text: String(line.text ?? ''), bbox: line.bbox, words: line.words });
      }
    }
  }
  return out;
}

async function runOcrJobs(
  input: Buffer,
  jobs: Array<{ region: Region; scale: number; variant: OcrVariant }>,
  timeoutMs: number,
): Promise<unknown[]> {
  const deadline = Date.now() + timeoutMs;
  const remaining = () => Math.max(1, deadline - Date.now());
  const options: Record<string, unknown> = {
    logger: () => {},
    errorHandler: () => {},
    cachePath: cacheDir(),
  };
  const bundled = modelDir();
  if (bundled) options.langPath = bundled;

  let worker: Awaited<ReturnType<typeof createWorker>> | undefined;
  const creating = createWorker('eng', 1, options as never);
  const pages: unknown[] = [];
  try {
    worker = await withTimeout(creating, remaining(), 'OCR engine load timed out');
    for (const job of jobs) {
      // Keep a little headroom so a slow final crop cannot blow the whole
      // budget; whatever was already read is still painted.
      if (deadline - Date.now() < 400) break;
      let pipeline = sharp(input)
        .extract(job.region)
        .resize({ width: Math.max(1, Math.round(job.region.width * job.scale)), kernel: 'lanczos3' });
      if (job.variant === 'gray') pipeline = pipeline.grayscale().normalise();
      if (job.variant === 'invert') pipeline = pipeline.grayscale().normalise().negate();
      // Binarising isolates a solid-colour handle from busy artwork. A very low
      // threshold keeps pure-black text even when it sits on dark bike tubes or
      // a red render; the light copy does the same for white-on-dark banners.
      if (job.variant === 'thr-low') pipeline = pipeline.grayscale().threshold(10);
      if (job.variant === 'thr-light') pipeline = pipeline.grayscale().threshold(200).negate();
      const buffer = await pipeline.png().toBuffer();
      try {
        const result = await withTimeout(
          worker.recognize(buffer, {}, { blocks: true }),
          remaining(),
          'OCR timed out',
        );
        pages.push(result.data);
      } catch (error) {
        // A single unreadable crop is not fatal; keep the pages we have.
        if (/timed out/i.test((error as Error).message)) break;
      }
    }
    return pages;
  } finally {
    if (worker) await worker.terminate().catch(() => undefined);
    else creating.then((late) => late.terminate()).catch(() => undefined);
  }
}

function mapSpanToOriginal(span: HandleSpan, region: Region, scale: number): HandleSpan {
  const x = (value: number) => region.left + value / scale;
  const y = (value: number) => region.top + value / scale;
  const mapped: HandleSpan = {
    ...span,
    startX: x(span.startX),
    endX: x(span.endX),
    lineBox: {
      x0: x(span.lineBox.x0),
      y0: y(span.lineBox.y0),
      x1: x(span.lineBox.x1),
      y1: y(span.lineBox.y1),
    },
  };
  if (span.atLineEnd) {
    // OCR often drops the last letters of a handle that runs into the edge
    // (`@Autocad_Expla` for `@Autocad_Explained`). When the read already ends
    // within a line-height or two of the region edge, the dropped letters are
    // between the read and that edge, so paint the whole way across. The cap
    // keeps a handle that merely happens to sit at the end of a short line from
    // painting a wide empty band.
    const right = region.left + region.width;
    const height = mapped.lineBox.y1 - mapped.lineBox.y0;
    if (right - mapped.endX > 0 && right - mapped.endX <= Math.max(height * 3, 48)) {
      mapped.endX = right;
    }
  }
  return mapped;
}

/** Drop the same handle found by more than one pass, keeping the tightest read. */
function mergeSpans(spans: HandleSpan[]): HandleSpan[] {
  const unique: HandleSpan[] = [];
  for (const span of spans) {
    const index = unique.findIndex((other) => overlapRatio(other, span) > 0.4);
    if (index < 0) {
      unique.push(span);
      continue;
    }
    const kept = unique[index];
    const keptHeight = kept.lineBox.y1 - kept.lineBox.y0;
    const spanHeight = span.lineBox.y1 - span.lineBox.y0;
    // A full-image pass sometimes merges the handle into a whole row of
    // artwork, making a 300px-tall "line". The crop pass reads the same handle
    // tightly, so prefer a clearly shorter line. When the heights are close,
    // prefer the longer name: another pass may have read more of the handle
    // (`@LinuxMastery` vs a clipped `@anuxMa`).
    if (spanHeight * 1.25 < keptHeight) {
      unique[index] = span;
    } else if (keptHeight * 1.25 < spanHeight) {
      // keep the tighter existing read
    } else if (span.text.length > kept.text.length) {
      unique[index] = span;
    }
  }
  return unique;
}

function ocrJobs(width: number, height: number, thorough: boolean): Array<{
  region: Region;
  scale: number;
  variant: OcrVariant;
}> {
  const jobs: Array<{ region: Region; scale: number; variant: OcrVariant }> = [];
  const add = (region: Region, variants: OcrVariant[]) => {
    const scale = ocrScale(region.width, region.height);
    for (const variant of variants) jobs.push({ region, scale, variant });
  };

  if (width < 96 || height < 96) {
    add({ left: 0, top: 0, width, height }, ['plain', 'gray']);
    return jobs;
  }

  // Corner handles are usually solid black or white on busy artwork. A
  // binarised crop reads them where plain OCR sees a mess: black text on black
  // bike tubes (`@Learn_Solidworks`) only separates at a very low threshold,
  // and white text on a dark render needs the light copy. These run first (and
  // on every upload) so a slow later pass cannot starve the corner scan.
  const cornerWidth = Math.max(96, Math.round(width * 0.45));
  const cornerHeight = Math.max(48, Math.round(height * 0.2));
  for (const left of [width - cornerWidth, 0]) {
    add(
      { left, top: height - cornerHeight, width: cornerWidth, height: cornerHeight },
      ['thr-low', 'thr-light'],
    );
  }

  // Plain colour reads white-on-green and white-on-blue banners that
  // grayscale+normalise turns into mush; the gray pass still wins on low
  // contrast light backgrounds, so run both.
  add({ left: 0, top: 0, width, height }, ['plain', 'gray']);
  if (!thorough) return jobs;

  // Most handles sit in the bottom band. A full-width bottom strip keeps a
  // long handle from being cut at a quadrant boundary, and the grey/inverted
  // copies rescue text blended into a coloured banner.
  const stripHeight = Math.max(48, Math.round(height * 0.45));
  add({ left: 0, top: height - stripHeight, width, height: stripHeight }, ['plain', 'gray', 'invert']);
  // Crops narrower than the full width are OCRed at a higher scale, which is
  // what turns a split read (`@The Coding. Space`) back into one handle token.
  const halfWidth = Math.max(96, Math.round(width * 0.6));
  for (const left of [0, width - halfWidth]) {
    add({ left, top: height - stripHeight, width: halfWidth, height: stripHeight }, ['plain', 'gray']);
  }
  // The right band catches a handle printed up the side instead of the bottom.
  const rightWidth = Math.max(64, Math.round(width * 0.45));
  add({ left: width - rightWidth, top: 0, width: rightWidth, height }, ['plain']);
  return jobs;
}

async function analyze(
  input: Buffer,
  channelUrl: string,
  timeoutMs: number,
  thorough: boolean,
): Promise<{ spans: HandleSpan[]; scale: number }> {
  const meta = await sharp(input).metadata();
  if (!meta.width || !meta.height) return { spans: [], scale: 1 };
  const jobs = ocrJobs(meta.width, meta.height, thorough);
  const pages = await runOcrJobs(input, jobs, timeoutMs);
  const collected: HandleSpan[] = [];
  for (let i = 0; i < pages.length; i++) {
    const job = jobs[i];
    for (const line of linesFromPage(pages[i])) {
      for (const span of handleSpansFromLine(line, channelUrl)) {
        collected.push(mapSpanToOriginal(span, job.region, job.scale));
      }
    }
  }
  const all = mergeSpans(collected).filter((span) => {
    // An OCR line that swallowed a whole artwork row is not a handle. The
    // crop passes give the same text a tight box, so dropping the merged one
    // costs nothing when a crop saw it and prevents painting half the cover
    // when no crop did. Paint width is capped separately by `spanTightBox`, so
    // a genuinely long handle that reaches the edge is still kept.
    const lineHeight = span.lineBox.y1 - span.lineBox.y0;
    return lineHeight <= meta.height * 0.4;
  });
  // If the cover already has a clear link (an underscored handle or a t.me
  // URL), do not also repaint a bare `@word` elsewhere: on a real banner the
  // second hit is almost always OCR noise rather than another channel.
  const strong = all.filter((span) => span.text.includes('_') || /t\.me|telegram\./i.test(span.text));
  const spans = strong.length > 0 ? strong : all;
  return { spans, scale: 1 };
}

// ---------------------------------------------------------------------------
// Pixel work
// ---------------------------------------------------------------------------

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function luminance(rgb: [number, number, number]): number {
  return 0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2];
}

function pixel(raw: RawImage, x: number, y: number): [number, number, number] {
  const i = (y * raw.width + x) * raw.channels;
  return [raw.data[i], raw.data[i + 1], raw.data[i + 2]];
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

function medianColor(pixels: [number, number, number][]): [number, number, number] {
  return [median(pixels.map((p) => p[0])), median(pixels.map((p) => p[1])), median(pixels.map((p) => p[2]))];
}

function stdDev(values: number[]): number {
  if (values.length === 0) return 0;
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  return Math.sqrt(values.reduce((a, b) => a + (b - mean) ** 2, 0) / values.length);
}

/** Pixels in a thin frame just outside the text, used for the background. */
function ringPixels(raw: RawImage, box: OcrBox): [number, number, number][] {
  const out: [number, number, number][] = [];
  const stepX = Math.max(1, Math.round((box.x1 - box.x0) / 200));
  const stepY = Math.max(1, Math.round((box.y1 - box.y0) / 60));
  for (let x = box.x0; x < box.x1; x += stepX) {
    if (box.y0 - 2 >= 0) out.push(pixel(raw, x, box.y0 - 2));
    if (box.y1 + 1 < raw.height) out.push(pixel(raw, x, box.y1 + 1));
  }
  for (let y = box.y0; y < box.y1; y += stepY) {
    if (box.x0 - 2 >= 0) out.push(pixel(raw, box.x0 - 2, y));
    if (box.x1 + 1 < raw.width) out.push(pixel(raw, box.x1 + 1, y));
  }
  return out;
}

/** The colour of the text inside the tight box, or a readable fallback. */
function foregroundColor(raw: RawImage, box: OcrBox, background: [number, number, number]): [number, number, number] {
  const bgLum = luminance(background);
  const dark: [number, number, number][] = [];
  const light: [number, number, number][] = [];
  const stepX = Math.max(1, Math.floor((box.x1 - box.x0) / 160));
  const stepY = Math.max(1, Math.floor((box.y1 - box.y0) / 40));
  for (let y = box.y0; y < box.y1; y += stepY) {
    for (let x = box.x0; x < box.x1; x += stepX) {
      const value = pixel(raw, x, y);
      const lum = luminance(value);
      if (lum < bgLum - 60) dark.push(value);
      else if (lum > bgLum + 60) light.push(value);
    }
  }
  const group = dark.length >= light.length ? dark : light;
  if (group.length >= 8) {
    const color = medianColor(group);
    if (Math.abs(luminance(color) - bgLum) >= 70) return color;
  }
  return bgLum > 128 ? [16, 16, 16] : [250, 250, 250];
}

function regionStats(
  raw: RawImage,
  rect: { left: number; top: number; width: number; height: number },
): { sd: number; mean: number } {
  const stepX = Math.max(1, Math.floor(rect.width / 80));
  const stepY = Math.max(1, Math.floor(rect.height / 30));
  const values: number[] = [];
  const right = Math.min(raw.width, rect.left + rect.width);
  const bottom = Math.min(raw.height, rect.top + rect.height);
  for (let y = Math.max(0, rect.top); y < bottom; y += stepY) {
    for (let x = Math.max(0, rect.left); x < right; x += stepX) {
      values.push(luminance(pixel(raw, x, y)));
    }
  }
  const mean = values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0;
  return { sd: stdDev(values), mean };
}

/**
 * A smooth four-corner gradient for flat or gently graded backgrounds.
 *
 * Cloning a strip from the left of a horizontal gradient leaves a visible band;
 * a bilinear surface built from the four corners follows the gradient instead.
 */
async function gradientOverlay(
  raw: RawImage,
  box: { left: number; top: number; width: number; height: number },
): Promise<Overlay> {
  const inset = Math.max(2, Math.round(Math.min(box.width, box.height) * 0.08));
  const patch = (x: number, y: number): [number, number, number] => {
    const pixels: [number, number, number][] = [];
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        pixels.push(pixel(raw, clamp(x + dx, 0, raw.width - 1), clamp(y + dy, 0, raw.height - 1)));
      }
    }
    return medianColor(pixels);
  };
  const topLeft = patch(box.left + inset, box.top + inset);
  const topRight = patch(box.left + box.width - inset - 1, box.top + inset);
  const bottomLeft = patch(box.left + inset, box.top + box.height - inset - 1);
  const bottomRight = patch(box.left + box.width - inset - 1, box.top + box.height - inset - 1);
  const corners = Buffer.from([
    ...topLeft,
    ...topRight,
    ...bottomLeft,
    ...bottomRight,
  ]);
  const png = await sharp(corners, { raw: { width: 2, height: 2, channels: 3 } })
    .resize({ width: box.width, height: box.height, fit: 'fill', kernel: 'cubic' })
    .png()
    .toBuffer();
  return { input: png, left: box.left, top: box.top };
}

/**
 * Paint the old pixels away.
 *
 * A flat strip is filled with the sampled colour. A gentle gradient gets a
 * four-corner surface. A photo gets a clone of the nearest quiet strip: a
 * solid rectangle on the Autocad cover was visible, a blurred clone was not.
 */
async function backgroundOverlay(
  raw: RawImage,
  box: { left: number; top: number; width: number; height: number },
  ringSd: number,
  background: [number, number, number],
): Promise<Overlay> {
  const solid = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${box.width}" height="${box.height}">` +
      `<rect width="${box.width}" height="${box.height}" fill="rgb(${background.join(',')})"/>` +
      '</svg>',
  );
  const solidOverlay: Overlay = { input: solid, left: box.left, top: box.top };
  if (ringSd < 14) return solidOverlay;

  const candidates: {
    kind: 'left' | 'right' | 'above' | 'below';
    left: number;
    top: number;
    width: number;
    height: number;
  }[] = [];
  if (box.left - box.width >= 0) {
    candidates.push({ kind: 'left', left: box.left - box.width, top: box.top, width: box.width, height: box.height });
  }
  if (box.left + box.width * 2 <= raw.width) {
    candidates.push({ kind: 'right', left: box.left + box.width, top: box.top, width: box.width, height: box.height });
  }
  if (box.top - box.height >= 0) {
    candidates.push({ kind: 'above', left: box.left, top: box.top - box.height, width: box.width, height: box.height });
  }
  if (box.top + box.height * 2 <= raw.height) {
    candidates.push({ kind: 'below', left: box.left, top: box.top + box.height, width: box.width, height: box.height });
  }
  if (candidates.length === 0) {
    try {
      return await gradientOverlay(raw, box);
    } catch {
      return solidOverlay;
    }
  }

  const bgLum = luminance(background);
  const scored = candidates.map((candidate) => {
    const stats = regionStats(raw, candidate);
    return { ...candidate, ...stats, delta: Math.abs(stats.mean - bgLum) };
  });
  const quiet = scored.filter((candidate) => candidate.sd <= Math.max(ringSd * 1.5, 14));
  const pool = quiet.length > 0 ? quiet : scored;
  // A strip directly above/below keeps the horizontal gradient and texture of
  // the row it replaces; a strip from the side only matches by accident.
  const sameColumn = pool.filter((candidate) => candidate.kind === 'above' || candidate.kind === 'below');
  const best = (sameColumn.length > 0 ? sameColumn : pool).sort(
    (a, b) => a.delta - b.delta || a.sd - b.sd,
  )[0];
  if (!best) return solidOverlay;

  const feather = Math.max(1, Math.round(box.height * 0.05));
  const mask = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${box.width}" height="${box.height}">` +
      `<defs><filter id="f" x="-20%" y="-20%" width="140%" height="140%">` +
      `<feGaussianBlur stdDeviation="${feather}"/></filter></defs>` +
      `<rect x="${feather}" y="${feather}" width="${Math.max(1, box.width - feather * 2)}" ` +
      `height="${Math.max(1, box.height - feather * 2)}" fill="#ffffff" filter="url(#f)"/>` +
      '</svg>',
  );

  // Match the clone's overall brightness to the strip it replaces; without
  // this a clone from the left of a horizontal gradient leaves a visible band.
  const brightness = Math.max(-80, Math.min(80, bgLum - best.mean));
  try {
    const strip = await sharp(raw.data, {
      raw: { width: raw.width, height: raw.height, channels: raw.channels as 1 | 2 | 3 | 4 },
    })
      .extract({ left: best.left, top: best.top, width: best.width, height: best.height })
      .removeAlpha()
      .linear(1, brightness)
      .blur(Math.max(1.5, box.height * 0.08))
      .ensureAlpha()
      .composite([{ input: mask, blend: 'dest-in' }])
      .png()
      .toBuffer();
    return { input: strip, left: box.left, top: box.top };
  } catch {
    return solidOverlay;
  }
}

function measureUnits(text: string): number {
  let units = 0;
  for (const char of text) {
    if (char === ' ') {
      units += HANDLE_GLYPH_UNITS_PER_EM * 0.28;
      continue;
    }
    units += HANDLE_GLYPHS[char]?.adv ?? HANDLE_GLYPHS['_']?.adv ?? HANDLE_GLYPH_UNITS_PER_EM * 0.6;
  }
  return units;
}

/** SVG path elements for `text`, in the coordinate space of the caller's SVG. */
export function handleGlyphPaths(text: string, fontSize: number, x: number, baseline: number): string {
  const scale = fontSize / HANDLE_GLYPH_UNITS_PER_EM;
  let pen = 0;
  const parts: string[] = [];
  for (const char of text) {
    if (char === ' ') {
      pen += HANDLE_GLYPH_UNITS_PER_EM * 0.28;
      continue;
    }
    const glyph = HANDLE_GLYPHS[char] ?? HANDLE_GLYPHS[char.toLowerCase()];
    if (!glyph) continue;
    parts.push(
      `<path d="${glyph.d}" transform="translate(${(x + pen * scale).toFixed(2)} ${baseline.toFixed(2)}) ` +
        `scale(${scale.toFixed(5)} ${(-scale).toFixed(5)})"/>`,
    );
    pen += glyph.adv;
  }
  return parts.join('');
}

/** True for a handle with no explicit link marker (no `_`, no t.me). */
function isWeakHandle(text: string): boolean {
  return !text.includes('_') && !/t\.me|telegram\./i.test(text);
}

/** The text's tight box in original-image pixels, or null when too small. */
function spanTightBox(span: HandleSpan, scale: number, raw: RawImage): OcrBox | null {
  const lineH = Math.max(1, span.lineBox.y1 - span.lineBox.y0);
  const compactLen = span.text.replace(/^@/, '').length;
  // OCR can merge a distant line fragment into the handle; cap the paint width
  // to what the characters can plausibly occupy — unless the span already runs
  // to the end of its line, where the cap would cut off letters OCR dropped
  // from the name (`@anuxMa` for `@LinuxMastery`).
  const atLineEnd = span.lineBox.x1 - span.endX <= Math.max(lineH, 6);
  const maxWidth = Math.max(lineH * 2, (compactLen + 2) * 0.8 * lineH);
  // OCR sometimes reports a box that starts at the first letter but includes
  // `@` in the text, leaving the original `@` visible left of the new handle.
  // A small left bleed on `@` spans covers it without touching anything else.
  // A bare read needs a wider bleed: the `@` and often the first letter were
  // dropped entirely (`earn_Solidworks`), so those glyphs sit left of the box.
  const bleed =
    span.bleedLeft ?? (span.text.startsWith('@') ? Math.round(lineH * 0.55) : 0);
  const startX = Math.max(0, span.startX - bleed);
  const endX = atLineEnd ? span.endX : Math.min(span.endX, span.startX + maxWidth);
  const tight: OcrBox = {
    x0: clamp(Math.floor(startX / scale), 0, raw.width - 1),
    y0: clamp(Math.floor(span.lineBox.y0 / scale), 0, raw.height - 1),
    x1: clamp(Math.ceil(endX / scale), 1, raw.width),
    y1: clamp(Math.ceil(span.lineBox.y1 / scale), 1, raw.height),
  };
  if (tight.x1 - tight.x0 < 6 || tight.y1 - tight.y0 < 6) return null;
  return tight;
}

/** The text's tight box and the padded box used for repainting. */
function spanBoxes(
  span: HandleSpan,
  scale: number,
  raw: RawImage,
): { tight: OcrBox; box: { left: number; top: number; width: number; height: number } } | null {
  const tight = spanTightBox(span, scale, raw);
  if (!tight) return null;
  const tightW = tight.x1 - tight.x0;
  const tightH = tight.y1 - tight.y0;
  const padX = Math.max(2, Math.round(tightH * 0.35));
  const padY = Math.max(1, Math.round(tightH * 0.25));
  const box = {
    left: clamp(tight.x0 - padX, 0, raw.width - 1),
    top: clamp(tight.y0 - padY, 0, raw.height - 1),
    width: 0,
    height: clamp(tightH + padY * 2, 1, raw.height),
  };
  // Never let the paint box run past the canvas: an SVG wider than the space
  // left of the edge is clipped, and the replacement handle loses characters.
  box.width = clamp(tightW + padX * 2, 1, raw.width - box.left);
  if (box.width < 8 || box.height < 8) return null;
  return { tight, box };
}

/** A slightly expanded box just outside the text, used to sample the background. */
function ringBoxFor(tight: OcrBox, raw: RawImage): OcrBox {
  const margin = Math.min(8, Math.max(2, Math.round((tight.y1 - tight.y0) * 0.1)));
  return {
    x0: clamp(tight.x0 - margin, 0, raw.width - 1),
    y0: clamp(tight.y0 - margin, 0, raw.height - 1),
    x1: clamp(tight.x1 + margin, 1, raw.width),
    y1: clamp(tight.y1 + margin, 1, raw.height),
  };
}

/** Background variation around a span; used to tell a banner from artwork/code. */
function spanBackgroundSd(raw: RawImage, span: HandleSpan, scale: number): number | null {
  const boxes = spanBoxes(span, scale, raw);
  if (!boxes) return null;
  // Sample just outside the text: the padded paint box can reach a banner edge
  // or the line above it, which would make a real handle look busy.
  const ring = ringPixels(raw, ringBoxFor(boxes.tight, raw));
  if (ring.length === 0) return null;
  return stdDev(ring.map(luminance));
}

/** Above this background variation a weak handle is probably code/text, not a banner link. */
const WEAK_HANDLE_MAX_SD = 30;

async function paintSpan(
  raw: RawImage,
  span: HandleSpan,
  scale: number,
  replacement: string,
): Promise<Overlay[] | null> {
  const boxes = spanBoxes(span, scale, raw);
  if (!boxes) return null;
  const { tight, box } = boxes;
  const tightH = tight.y1 - tight.y0;

  const ring = ringPixels(raw, ringBoxFor(tight, raw));
  if (ring.length === 0) return null;
  const background = medianColor(ring);
  const ringSd = stdDev(ring.map(luminance));
  // A bare `@word` on a busy background is usually a code fragment or artwork
  // text. Real channel handles sit on a flat/gradient banner, so their ring is
  // quiet. Underscored handles and t.me links are trusted anywhere.
  if (isWeakHandle(span.text) && ringSd > WEAK_HANDLE_MAX_SD) return null;
  const foreground = foregroundColor(raw, tight, background);

  const overlays: Overlay[] = [await backgroundOverlay(raw, box, ringSd, background)];

  const units = measureUnits(replacement);
  const fontScale = units / HANDLE_GLYPH_UNITS_PER_EM;
  const natural = Math.round(tightH * 0.95);
  const localX = Math.max(2, tight.x0 - box.left);
  // Fit inside the space actually left in the paint box, not the full box.
  const fit = fontScale > 0 ? Math.floor((box.width - localX - 4) / fontScale) : natural;
  const fontSize = Math.max(7, Math.min(natural, fit));
  const baseline = Math.round(box.height / 2 + fontSize * 0.34);
  const fgLum = luminance(foreground);
  const stroke =
    ringSd >= 16
      ? ` stroke="${fgLum > 140 ? 'rgba(0,0,0,0.55)' : 'rgba(255,255,255,0.65)'}"` +
        ` stroke-width="${Math.max(1, Math.round(fontSize * 0.05))}" paint-order="stroke"`
      : '';
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${box.width}" height="${box.height}">` +
    `<g fill="rgb(${foreground.join(',')})"${stroke}>` +
    `${handleGlyphPaths(replacement, fontSize, localX, baseline)}</g></svg>`;
  overlays.push({ input: Buffer.from(svg), left: box.left, top: box.top });
  return overlays;
}

function overlapRatio(a: HandleSpan, b: HandleSpan): number {
  const ax0 = Math.min(a.startX, a.endX);
  const ax1 = Math.max(a.startX, a.endX);
  const bx0 = Math.min(b.startX, b.endX);
  const bx1 = Math.max(b.startX, b.endX);
  const overlapX = Math.max(0, Math.min(ax1, bx1) - Math.max(ax0, bx0));
  const overlapY = Math.max(0, Math.min(a.lineBox.y1, b.lineBox.y1) - Math.max(a.lineBox.y0, b.lineBox.y0));
  const areaA = Math.max(1, (ax1 - ax0) * (a.lineBox.y1 - a.lineBox.y0));
  const areaB = Math.max(1, (bx1 - bx0) * (b.lineBox.y1 - b.lineBox.y0));
  return (overlapX * overlapY) / Math.min(areaA, areaB);
}

function clampTimeout(value?: number): number {
  return Math.min(30_000, Math.max(1_500, Math.round(value ?? 7_000)));
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Read an image and report every leaked Telegram handle/link, without changing
 * it. Useful for a dry run before a backfill.
 */
export async function detectLeakedHandles(
  input: Buffer,
  options: TextGuardOptions = {},
): Promise<LeakedHandle[]> {
  const channelUrl = options.channelUrl?.trim() || DEFAULT_CHANNEL_URL;
  const timeoutMs = clampTimeout(options.timeoutMs);
  return serialize(async () => {
    const meta = await sharp(input).metadata();
    if (!meta.width || !meta.height || (meta.pages ?? 1) > 1) return [];
    const { spans, scale } = await analyze(input, channelUrl, timeoutMs, options.thorough ?? true);
    if (spans.length === 0) return [];
    const rawInfo = await sharp(input).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const raw: RawImage = {
      data: rawInfo.data,
      width: rawInfo.info.width,
      height: rawInfo.info.height,
      channels: rawInfo.info.channels,
    };
    return spans
      .filter((span) => {
        if (!isWeakHandle(span.text)) return true;
        const sd = spanBackgroundSd(raw, span, scale);
        return sd !== null && sd <= WEAK_HANDLE_MAX_SD;
      })
      .map((span) => ({
        text: span.text,
        box: {
          x0: Math.max(0, Math.floor((span.startX - (span.bleedLeft ?? 0)) / scale)),
          y0: Math.floor(span.lineBox.y0 / scale),
          x1: Math.ceil(span.endX / scale),
          y1: Math.ceil(span.lineBox.y1 / scale),
        },
      }));
  });
}

/**
 * Replace every leaked Telegram handle/link in an image with our handle.
 *
 * Returns the original buffer untouched when there is nothing to fix. Any OCR
 * or paint failure is reported in `error` and the original buffer is returned.
 */
export async function redactTelegramText(
  input: Buffer,
  options: TextGuardOptions = {},
): Promise<TextGuardResult> {
  const channelUrl = options.channelUrl?.trim() || DEFAULT_CHANNEL_URL;
  const timeoutMs = clampTimeout(options.timeoutMs);
  try {
    return await serialize(async () => {
      const meta = await sharp(input).metadata();
      if (!meta.width || !meta.height || (meta.pages ?? 1) > 1) {
        return { buffer: input, mime: 'application/octet-stream', changed: false, replaced: [] };
      }
      const format = meta.format ?? '';
      if (!FORMAT_MIME[format]) {
        return { buffer: input, mime: 'application/octet-stream', changed: false, replaced: [] };
      }

      const { spans, scale } = await analyze(input, channelUrl, timeoutMs, options.thorough === true);
      if (spans.length === 0) {
        return { buffer: input, mime: FORMAT_MIME[format], changed: false, replaced: [] };
      }

      const rawInfo = await sharp(input).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      const raw: RawImage = {
        data: rawInfo.data,
        width: rawInfo.info.width,
        height: rawInfo.info.height,
        channels: rawInfo.info.channels,
      };
      const replacement = channelHandle(channelUrl);
      const overlays: Overlay[] = [];
      const replaced: string[] = [];
      const painted: HandleSpan[] = [];
      for (const span of spans) {
        if (painted.some((other) => overlapRatio(other, span) > 0.5)) continue;
        const overlaysForSpan = await paintSpan(raw, span, scale, replacement);
        if (!overlaysForSpan) continue;
        overlays.push(...overlaysForSpan);
        replaced.push(span.text);
        painted.push(span);
      }
      if (overlays.length === 0) {
        return { buffer: input, mime: FORMAT_MIME[format], changed: false, replaced: [] };
      }

      const pipeline = sharp(input).composite(overlays);
      const output =
        format === 'jpeg'
          ? await pipeline.jpeg({ quality: 92 }).toBuffer()
          : format === 'webp'
            ? await pipeline.webp({ quality: 92 }).toBuffer()
            : await pipeline.png().toBuffer();
      return { buffer: output, mime: FORMAT_MIME[format], changed: true, replaced };
    });
  } catch (error) {
    return {
      buffer: input,
      mime: 'application/octet-stream',
      changed: false,
      replaced: [],
      error: (error as Error).message,
    };
  }
}



/**
 * Image QR guard.
 *
 * Course covers arrive from other people's Telegram channels, and a lot of them
 * carry that channel's QR in a corner. Publishing the image as-is advertises a
 * channel we do not control, so every image that passes through the API is
 * checked here first: a QR that points at Telegram but not at our channel is
 * painted over with the channel's own QR.
 *
 * Pure functions on purpose. `CloudinaryService` calls them before upload, the
 * admin course save calls them for browser-direct uploads, and the scheduled
 * scan uses the same code. Keeping the pixel work out of Nest makes it testable
 * without a database or a Cloudinary account.
 */
import sharp from 'sharp';
import jsQR from 'jsqr';
import QRCode from 'qrcode';
import { DEFAULT_CHANNEL_URL, channelUsername } from './channel';
import { redactTelegramText } from './telegram-text-guard';

export { DEFAULT_CHANNEL_URL };

/** QR modules plus the quiet zone the old image usually had around them. */
const QR_COVER_SCALE = 1.34;
/** A cover never needs more than a handful; this also bounds a malicious image. */
const MAX_QR_PASSES = 4;

export interface SanitizeOptions {
  /** Where the replacement QR/handle should point. Defaults to the Syncourse channel. */
  channelUrl?: string;
  /**
   * Set to false to skip the OCR handle guard (used when a caller already ran
   * it, and by the QR-only tests).
   */
  textGuard?: boolean;
  /** Budget for the OCR handle guard, in milliseconds. */
  textTimeoutMs?: number;
  /** Scan corner crops and colour variants too. The scheduled scan sets this. */
  thorough?: boolean;
}

export interface SanitizeResult {
  buffer: Buffer;
  mime: string;
  /** Payloads of the QR codes that were replaced, in the order they were found. */
  replaced: string[];
  changed: boolean;
  /** Raw OCR text of leaked handles that were repainted. */
  handlesReplaced?: string[];
  /** Present when the handle guard could not run; the image was still returned. */
  textGuardError?: string;
}

const OUTPUT_MIME: Record<string, string> = {
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
};

function telegramTarget(payload: string): string | null {
  const text = payload.trim();
  const url = /^(?:https?:\/\/)?(?:www\.)?(?:t\.me|telegram\.me|telegram\.dog)\/([^/?#\s]+)/i.exec(text);
  if (url) return url[1].replace(/^@/, '').toLowerCase();
  const tg = /^tg:\/\/resolve\?domain=([^&#\s]+)/i.exec(text);
  if (tg) return decodeURIComponent(tg[1]).replace(/^@/, '').toLowerCase();
  return null;
}

function isTelegramQr(payload: string): boolean {
  return /^(?:https?:\/\/)?(?:www\.)?(?:t\.me|telegram\.me|telegram\.dog)\//i.test(payload.trim()) ||
    /^tg:\/\//i.test(payload.trim());
}

/** True when a QR payload is a Telegram link that is not the owner's channel. */
export function isLeakedTelegramQr(payload: string, channelUrl = DEFAULT_CHANNEL_URL): boolean {
  if (!payload || !isTelegramQr(payload)) return false;
  const target = telegramTarget(payload);
  const mine = channelUsername(channelUrl);
  if (!target || !mine) return true; // A Telegram link we cannot compare is still not ours.
  return target !== mine;
}

interface Box {
  left: number;
  top: number;
  side: number;
}

/** A square that covers the QR modules and the white quiet zone around them. */
function boxFor(points: Array<{ x: number; y: number }>, width: number, height: number): Box {
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const side = Math.min(
    Math.max(32, Math.round(Math.max(maxX - minX, maxY - minY) * QR_COVER_SCALE)),
    width,
    height,
  );
  const left = Math.max(0, Math.min(Math.round((minX + maxX) / 2 - side / 2), width - side));
  const top = Math.max(0, Math.min(Math.round((minY + maxY) / 2 - side / 2), height - side));
  return { left, top, side };
}

interface Region {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface DetectedQr {
  payload: string;
  box: Box;
}

/**
 * The regions to scan for a QR.
 *
 * A single full-image pass misses small corner codes: `jsQR` finds the modules
 * but fails to decode them at 1200px while the same code decodes in a crop.
 * Scanning four overlapping quadrants as well makes corner QRs reliable
 * without shrinking the whole cover.
 */
function scanRegions(width: number, height: number): Region[] {
  const regions: Region[] = [{ left: 0, top: 0, width, height }];
  if (width < 96 || height < 96) return regions;
  const regionWidth = Math.max(64, Math.round(width * 0.55));
  const regionHeight = Math.max(64, Math.round(height * 0.55));
  const xs = [0, width - regionWidth];
  const ys = [0, height - regionHeight];
  for (const left of xs) {
    for (const top of ys) {
      regions.push({ left, top, width: regionWidth, height: regionHeight });
    }
  }
  return regions;
}

/** Drop the same QR found by both the full pass and a quadrant pass. */
function dedupeQr(found: DetectedQr[]): DetectedQr[] {
  const unique: DetectedQr[] = [];
  for (const item of found) {
    const x = item.box.left + item.box.side / 2;
    const y = item.box.top + item.box.side / 2;
    const duplicate = unique.some((other) => {
      const otherX = other.box.left + other.box.side / 2;
      const otherY = other.box.top + other.box.side / 2;
      const tolerance = Math.max(other.box.side, item.box.side) * 0.5;
      return Math.abs(x - otherX) < tolerance && Math.abs(y - otherY) < tolerance;
    });
    if (!duplicate) unique.push(item);
  }
  return unique;
}

/** Every leaked Telegram QR in `source`, with boxes in source coordinates. */
async function detectLeakedQrBoxes(
  source: Buffer,
  width: number,
  height: number,
  channelUrl: string,
): Promise<DetectedQr[]> {
  const found: DetectedQr[] = [];
  for (const region of scanRegions(width, height)) {
    let data: Buffer;
    let info: { width: number; height: number; channels: number };
    try {
      const raw = await sharp(source)
        .extract(region)
        .ensureAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });
      data = raw.data;
      info = raw.info;
    } catch {
      continue;
    }
    if (info.channels !== 4) continue;
    const pixels = new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength);
    const code = jsQR(pixels, info.width, info.height, { inversionAttempts: 'attemptBoth' });
    if (!code || !isLeakedTelegramQr(code.data, channelUrl)) continue;

    const location = code.location;
    const shift = (point: { x: number; y: number }) => ({
      x: point.x + region.left,
      y: point.y + region.top,
    });
    const points = [
      shift(location.topLeftCorner),
      shift(location.topRightCorner),
      shift(location.bottomRightCorner),
      shift(location.bottomLeftCorner),
    ];
    found.push({ payload: code.data, box: boxFor(points, width, height) });
  }
  return dedupeQr(found);
}

/** A white rounded card with the channel QR centred on it. */
async function badgeFor(channelUrl: string, side: number): Promise<Buffer> {
  const qrSide = Math.max(48, Math.round(side * 0.76));
  const qr = await QRCode.toBuffer(channelUrl, {
    type: 'png',
    errorCorrectionLevel: 'M',
    margin: 1,
    width: qrSide,
    color: { dark: '#0e0e0d', light: '#ffffff' },
  });
  const radius = Math.max(4, Math.round(side * 0.1));
  const panel = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${side}" height="${side}">` +
      `<rect width="${side}" height="${side}" rx="${radius}" ry="${radius}" fill="#ffffff"/>` +
      '</svg>',
  );
  return sharp(panel)
    .composite([{ input: qr, gravity: 'center' }])
    .png()
    .toBuffer();
}

async function encode(buffer: Buffer, format: string): Promise<{ buffer: Buffer; mime: string }> {
  const out = sharp(buffer);
  if (format === 'jpeg') {
    return { buffer: await out.jpeg({ quality: 90 }).toBuffer(), mime: 'image/jpeg' };
  }
  if (format === 'webp') {
    return { buffer: await out.webp({ quality: 90 }).toBuffer(), mime: 'image/webp' };
  }
  return { buffer: await out.png().toBuffer(), mime: 'image/png' };
}

/**
 * Replace every leaked Telegram QR in an image with the owner's channel QR.
 *
 * Returns the original buffer untouched when there is nothing to fix, so the
 * caller can skip a re-upload. Animated images are left alone: decoding one
 * frame and re-encoding it would flatten the animation.
 */
async function sanitizeQr(
  input: Buffer,
  mime: string,
  options: SanitizeOptions = {},
): Promise<SanitizeResult> {
  const channelUrl = options.channelUrl?.trim() || DEFAULT_CHANNEL_URL;
  const meta = await sharp(input).metadata();
  if (!meta.width || !meta.height || (meta.pages ?? 1) > 1) {
    return { buffer: input, mime, replaced: [], changed: false };
  }

  const format = meta.format && OUTPUT_MIME[meta.format] ? meta.format : 'png';
  const width = meta.width ?? 0;
  const height = meta.height ?? 0;
  // jsQR is linear in pixels. Covers are small, but a 10 MB upload can be
  // 5000px wide; detect on a 2400px copy and scale the box back for the paint.
  const detectScale = width && height ? Math.min(1, 2400 / Math.max(width, height)) : 1;
  const replaced: string[] = [];
  let current = input;

  for (let pass = 0; pass < MAX_QR_PASSES; pass++) {
    const detectWidth = Math.max(1, Math.round(width * detectScale));
    const detectHeight = Math.max(1, Math.round(height * detectScale));
    const detectBuffer = detectScale < 1
      ? await sharp(current)
          .resize({ width: detectWidth, height: detectHeight, fit: 'inside' })
          .toBuffer()
      : current;

    const found = await detectLeakedQrBoxes(detectBuffer, detectWidth, detectHeight, channelUrl);
    if (found.length === 0) break;

    const boxes = found.map((item) => {
      const scaled = detectScale < 1
        ? {
            left: Math.round(item.box.left / detectScale),
            top: Math.round(item.box.top / detectScale),
            side: Math.round(item.box.side / detectScale),
          }
        : item.box;
      const side = Math.min(Math.max(32, scaled.side), width, height);
      return {
        side,
        left: Math.max(0, Math.min(scaled.left, width - side)),
        top: Math.max(0, Math.min(scaled.top, height - side)),
      };
    });

    const composites: Array<{ input: Buffer; left: number; top: number }> = [];
    for (const box of boxes) {
      composites.push({ input: await badgeFor(channelUrl, box.side), left: box.left, top: box.top });
    }
    const painted = await sharp(current).composite(composites).toBuffer();
    current = (await encode(painted, format)).buffer;
    for (const item of found) {
      if (!replaced.includes(item.payload)) replaced.push(item.payload);
    }
  }

  if (replaced.length === 0) {
    return { buffer: input, mime, replaced, changed: false };
  }
  const encoded = await encode(current, format);
  return { buffer: encoded.buffer, mime: encoded.mime, replaced, changed: true };
}

/**
 * Clean one image: leaked Telegram QRs first, then leaked handles/links.
 *
 * The two guards are separate so each can be tested on its own, but every
 * caller gets both by default. A failure in the OCR guard is reported rather
 * than thrown: the image is still published, and the scheduled scan retries it.
 */
export async function sanitizeImage(
  input: Buffer,
  mime: string,
  options: SanitizeOptions = {},
): Promise<SanitizeResult> {
  const qr = await sanitizeQr(input, mime, options);
  if (options.textGuard === false) return qr;

  const text = await redactTelegramText(qr.buffer, {
    channelUrl: options.channelUrl,
    timeoutMs: options.textTimeoutMs,
    thorough: options.thorough,
  });
  if (!text.changed) {
    return { ...qr, handlesReplaced: [], textGuardError: text.error };
  }
  return {
    buffer: text.buffer,
    mime: text.mime,
    replaced: qr.replaced,
    changed: true,
    handlesReplaced: text.replaced,
    textGuardError: text.error,
  };
}


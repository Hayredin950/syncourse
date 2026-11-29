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

export const DEFAULT_CHANNEL_URL = 'https://t.me/syncourse1';

/** QR modules plus the quiet zone the old image usually had around them. */
const QR_COVER_SCALE = 1.34;
/** A cover never needs more than a handful; this also bounds a malicious image. */
const MAX_QR_PASSES = 4;

export interface SanitizeOptions {
  /** Where the replacement QR should point. Defaults to the Syncourse channel. */
  channelUrl?: string;
}

export interface SanitizeResult {
  buffer: Buffer;
  mime: string;
  /** Payloads of the QR codes that were replaced, in the order they were found. */
  replaced: string[];
  changed: boolean;
}

const OUTPUT_MIME: Record<string, string> = {
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
};

/** The channel's @name, lower-cased, or null when the URL is not a t.me link. */
function channelUsername(channelUrl: string): string | null {
  try {
    const url = new URL(channelUrl);
    if (!/(^|\.)t\.me$/i.test(url.hostname) && !/(^|\.)telegram\.me$/i.test(url.hostname)) {
      return null;
    }
    const first = url.pathname.split('/').filter(Boolean)[0];
    return first ? decodeURIComponent(first).replace(/^@/, '').toLowerCase() : null;
  } catch {
    return null;
  }
}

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
function boxFor(location: NonNullable<ReturnType<typeof jsQR>>['location'], width: number, height: number): Box {
  const points = [
    location.topLeftCorner,
    location.topRightCorner,
    location.bottomRightCorner,
    location.bottomLeftCorner,
  ];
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
export async function sanitizeImage(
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
    const pipeline = detectScale < 1
      ? sharp(current).resize({
          width: Math.max(1, Math.round(width * detectScale)),
          height: Math.max(1, Math.round(height * detectScale)),
          fit: 'inside',
        })
      : sharp(current);
    const { data, info } = await pipeline.ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    if (info.channels !== 4) break;
    const pixels = new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength);
    const code = jsQR(pixels, info.width, info.height, { inversionAttempts: 'attemptBoth' });
    if (!code || !isLeakedTelegramQr(code.data, channelUrl)) break;

    const found = boxFor(code.location, info.width, info.height);
    const scaled = detectScale < 1
      ? {
          left: Math.round(found.left / detectScale),
          top: Math.round(found.top / detectScale),
          side: Math.round(found.side / detectScale),
        }
      : found;
    const side = Math.min(scaled.side, width, height);
    const box = {
      side,
      left: Math.max(0, Math.min(scaled.left, width - side)),
      top: Math.max(0, Math.min(scaled.top, height - side)),
    };
    const badge = await badgeFor(channelUrl, box.side);
    const painted = await sharp(current)
      .composite([{ input: badge, left: box.left, top: box.top }])
      .toBuffer();
    current = (await encode(painted, format)).buffer;
    replaced.push(code.data);
  }

  if (replaced.length === 0) {
    return { buffer: input, mime, replaced, changed: false };
  }
  const encoded = await encode(current, format);
  return { buffer: encoded.buffer, mime: encoded.mime, replaced, changed: true };
}

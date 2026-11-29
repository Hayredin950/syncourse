import assert from 'node:assert/strict';
import test from 'node:test';
import sharp from 'sharp';
import jsQR from 'jsqr';
import QRCode from 'qrcode';
import { isLeakedTelegramQr, sanitizeImage } from './image-sanitizer';

const CHANNEL = 'https://t.me/syncourse1';

/** A cover-sized white card with `payload`'s QR in the top-right corner. */
async function coverWithQr(payload: string): Promise<Buffer> {
  const qr = await QRCode.toBuffer(payload, {
    type: 'png',
    width: 140,
    margin: 2,
    color: { dark: '#4b2a86', light: '#ffffff' },
  });
  const base = await sharp({
    create: { width: 600, height: 340, channels: 4, background: '#d8d2c8' },
  })
    .png()
    .toBuffer();
  return sharp(base)
    .composite([{ input: qr, left: 440, top: 20 }])
    .jpeg({ quality: 92 })
    .toBuffer();
}

/** Read the first QR in a buffer, or null. */
async function decodeQr(buffer: Buffer): Promise<string | null> {
  const { data, info } = await sharp(buffer).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const code = jsQR(new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength), info.width, info.height, {
    inversionAttempts: 'attemptBoth',
  });
  return code?.data ?? null;
}

test('a leaked Telegram QR is repainted with the channel QR', async () => {
  const input = await coverWithQr('https://t.me/SomeOtherChannel');
  const result = await sanitizeImage(input, 'image/jpeg', { channelUrl: CHANNEL });

  assert.equal(result.changed, true);
  assert.deepEqual(result.replaced, ['https://t.me/SomeOtherChannel']);
  assert.equal(result.mime, 'image/jpeg');
  assert.equal(await decodeQr(result.buffer), CHANNEL);
});

test('the owner channel QR is left alone', async () => {
  const input = await coverWithQr(CHANNEL);
  const result = await sanitizeImage(input, 'image/jpeg', { channelUrl: CHANNEL });

  assert.equal(result.changed, false);
  assert.deepEqual(result.replaced, []);
  assert.equal(result.buffer, input);
});

test('a non-Telegram QR is left alone', async () => {
  const input = await coverWithQr('https://example.com/a-course');
  const result = await sanitizeImage(input, 'image/jpeg', { channelUrl: CHANNEL });

  assert.equal(result.changed, false);
  assert.equal(await decodeQr(result.buffer), 'https://example.com/a-course');
});

test('an image with no QR is returned untouched', async () => {
  const input = await sharp({
    create: { width: 600, height: 340, channels: 4, background: '#1a1815' },
  })
    .jpeg()
    .toBuffer();
  const result = await sanitizeImage(input, 'image/jpeg', { channelUrl: CHANNEL });

  assert.equal(result.changed, false);
  assert.equal(result.buffer, input);
});

test('Telegram links are compared by channel name, not by full URL', () => {
  assert.equal(isLeakedTelegramQr('https://t.me/OtherChannel', CHANNEL), true);
  assert.equal(isLeakedTelegramQr('https://t.me/syncourse_chat', CHANNEL), true);
  assert.equal(isLeakedTelegramQr('tg://resolve?domain=OtherChannel', CHANNEL), true);
  assert.equal(isLeakedTelegramQr('https://t.me/syncourse1', CHANNEL), false);
  assert.equal(isLeakedTelegramQr('https://t.me/syncourse1/42', CHANNEL), false);
  assert.equal(isLeakedTelegramQr('https://example.com', CHANNEL), false);
});

/**
 * Diagnostic: how fast can this runner pull bytes from Telegram?
 *
 * Compares a sequential `upload.getFile` loop with the same number of requests
 * issued concurrently, and repeats it over WSS or plain TCP. The answer decides
 * whether the backlog is drained by one worker or by a parallel one.
 *
 *   npx tsx apps/api/prisma/download-bench.ts
 */
import { PrismaClient } from '@prisma/client';
import { Api, TelegramClient } from 'telegram';
import { StringSession } from 'telegram/sessions';
import bigInt from 'big-integer';

const prisma = new PrismaClient();
const MB = 1024 * 1024;
const CHUNK = 512 * 1024;
const REQUESTS = 24;
const useWss = process.env.TELEGRAM_USE_WSS !== 'false';

async function connect(): Promise<TelegramClient> {
  const apiId = Number(process.env.TELEGRAM_API_ID);
  const apiHash = process.env.TELEGRAM_API_HASH || '';
  const botToken = process.env.TELEGRAM_BOT_TOKEN || '';
  if (!apiId || !apiHash || !botToken) {
    throw new Error('TELEGRAM_API_ID, TELEGRAM_API_HASH and TELEGRAM_BOT_TOKEN are required');
  }
  const client = new TelegramClient(new StringSession(''), apiId, apiHash, {
    connectionRetries: 3,
    useWSS: useWss,
    autoReconnect: true,
    requestRetries: 3,
    floodSleepThreshold: 120,
  });
  await client.start({ botAuthToken: botToken, onError: (err) => { throw err; } });
  return client;
}

async function main() {
  const row = await prisma.telegramCourseLink.findFirst({
    where: {
      fileSizeMb: { gt: 100 },
    },
    orderBy: { fileSizeMb: 'asc' },
    select: { fileName: true, fileSizeMb: true, chatId: true, fileMessageId: true },
  });
  if (!row?.chatId || !row.fileMessageId) throw new Error('no large file to test');

  const client = await connect();
  const messages = await client.getMessages(bigInt(row.chatId.toString()), {
    ids: [Number(row.fileMessageId)],
  });
  const message = messages?.[0];
  const doc = message?.document;
  if (!doc) throw new Error('the message has no document');
  const location = new Api.InputDocumentFileLocation({
    id: doc.id,
    accessHash: doc.accessHash,
    fileReference: doc.fileReference,
    thumbSize: '',
  });
  const get = async (offset: number) => {
    // Borrow per request: an exported sender is disconnected 30 s after the
    // last borrow, which is why a cached one ends the run with TIMEOUT.
    const sender = await client.getSender(doc.dcId);
    const result = await client.invokeWithSender(
      new Api.upload.GetFile({
        location,
        offset: bigInt(offset),
        limit: CHUNK,
        precise: true,
        cdnSupported: false,
      }),
      sender,
    );
    if (result instanceof Api.upload.FileCdnRedirect) {
      throw new Error('CDN redirect is not supported');
    }
    return result.bytes.length;
  };

  console.log(
    `file: ${row.fileName} (${row.fileSizeMb?.toFixed(1)} MB) · ` +
      `transport: ${useWss ? 'WSS' : 'TCP'} · ${REQUESTS} requests of ${CHUNK / 1024} KB`,
  );

  let started = Date.now();
  for (let i = 0; i < REQUESTS; i++) await get(i * CHUNK);
  let seconds = (Date.now() - started) / 1000;
  console.log(
    `sequential: ${(REQUESTS * CHUNK / MB / seconds).toFixed(2)} MB/s ` +
      `(${(REQUESTS * CHUNK / MB).toFixed(1)} MB in ${seconds.toFixed(1)}s)`,
  );

  started = Date.now();
  await Promise.all(Array.from({ length: REQUESTS }, (_, i) => get(i * CHUNK)));
  seconds = (Date.now() - started) / 1000;
  console.log(
    `parallel:   ${(REQUESTS * CHUNK / MB / seconds).toFixed(2)} MB/s ` +
      `(${(REQUESTS * CHUNK / MB).toFixed(1)} MB in ${seconds.toFixed(1)}s)`,
  );

  await client.disconnect();
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());

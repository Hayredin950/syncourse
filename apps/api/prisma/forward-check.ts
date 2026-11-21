/**
 * Diagnostic: what can actually be forwarded from the bot?
 *
 * Run from GitHub Actions (the bot token lives there). It sends a few test
 * messages to the operator DM and tries to forward each one back into the same
 * chat, then checks a real vault copy. Nothing is printed except the verdicts.
 *
 *   npx tsx apps/api/prisma/forward-check.ts
 */
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();
const token = process.env.TELEGRAM_BOT_TOKEN || '';
const admin = Number(
  (process.env.TELEGRAM_ADMIN_IDS || '')
    .split(',')
    .map((value) => value.trim())
    .find((value) => /^\d+$/.test(value)) ?? 0,
);

interface ApiResult {
  ok: boolean;
  result?: {
    message_id?: number;
    document?: { file_id?: string };
    text?: string;
  };
  description?: string;
}

async function api(method: string, body: unknown): Promise<ApiResult> {
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return (await res.json()) as ApiResult;
}

async function forward(messageId: number, from = admin): Promise<ApiResult> {
  return api('forwardMessage', {
    chat_id: admin,
    from_chat_id: from,
    message_id: messageId,
    disable_notification: true,
  });
}

async function cleanup(...ids: Array<number | undefined>) {
  for (const id of ids) {
    if (id) await api('deleteMessage', { chat_id: admin, message_id: id });
  }
}

async function main() {
  if (!token) throw new Error('TELEGRAM_BOT_TOKEN is missing');
  if (!admin) throw new Error('TELEGRAM_ADMIN_IDS has no numeric id');

  console.log(`testing in chat ${admin}`);

  // 1. Text: protected vs unprotected.
  const protectedText = await api('sendMessage', {
    chat_id: admin,
    text: 'Syncourse forwarding check · protected text',
    protect_content: true,
    disable_notification: true,
  });
  const protectedTextForward = await forward(protectedText.result?.message_id ?? 0);
  console.log(
    `protected text: ${protectedTextForward.ok ? 'FORWARDABLE' : `blocked (${protectedTextForward.description})`}`,
  );

  const plainText = await api('sendMessage', {
    chat_id: admin,
    text: 'Syncourse forwarding check · plain text',
    disable_notification: true,
  });
  const plainTextForward = await forward(plainText.result?.message_id ?? 0);
  console.log(
    `plain text: ${plainTextForward.ok ? 'FORWARDABLE' : `blocked (${plainTextForward.description})`}`,
  );

  // 2. A real file, once protected and once not.
  const sample = await prisma.telegramCourseLink.findFirst({
    where: {
      vaultFileId: { not: null },
      fileSizeMb: { lt: 10 },
    },
    orderBy: { vaultedAt: 'desc' },
    select: { fileName: true, vaultFileId: true },
  });

  let protectedDocId: number | undefined;
  let protectedDocForwardId: number | undefined;
  let plainDocId: number | undefined;
  let plainDocForwardId: number | undefined;

  if (sample?.vaultFileId) {
    const protectedDoc = await api('sendDocument', {
      chat_id: admin,
      document: sample.vaultFileId,
      caption: 'Syncourse forwarding check · protected file',
      protect_content: true,
      disable_notification: true,
    });
    protectedDocId = protectedDoc.result?.message_id;
    const protectedDocForward = await forward(protectedDocId ?? 0);
    protectedDocForwardId = protectedDocForward.result?.message_id;
    console.log(
      `protected file (${sample.fileName}): ${
        protectedDocForward.ok ? 'FORWARDABLE' : `blocked (${protectedDocForward.description})`
      }`,
    );

    const plainDoc = await api('sendDocument', {
      chat_id: admin,
      document: sample.vaultFileId,
      caption: 'Syncourse forwarding check · plain file',
      disable_notification: true,
    });
    plainDocId = plainDoc.result?.message_id;
    const plainDocForward = await forward(plainDocId ?? 0);
    plainDocForwardId = plainDocForward.result?.message_id;
    console.log(
      `plain file (${sample.fileName}): ${
        plainDocForward.ok ? 'FORWARDABLE' : `blocked (${plainDocForward.description})`
      }`,
    );
  } else {
    console.log('no small vault file found for the file test');
  }

  // 3. The actual vault copy the delivery path relies on.
  const vault = await prisma.telegramCourseLink.findFirst({
    where: { vaultFileId: { not: null }, vaultMessageId: { not: null } },
    orderBy: { vaultedAt: 'desc' },
    select: { fileName: true, vaultChatId: true, vaultMessageId: true },
  });
  let vaultForwardId: number | undefined;
  if (vault?.vaultChatId && vault.vaultMessageId) {
    const result = await forward(Number(vault.vaultMessageId), Number(vault.vaultChatId));
    vaultForwardId = result.result?.message_id;
    console.log(
      `vault copy (${vault.fileName}): ${
        result.ok ? 'FORWARDABLE' : `blocked (${result.description})`
      }`,
    );
  }

  await cleanup(
    protectedText.result?.message_id,
    protectedTextForward.result?.message_id,
    plainText.result?.message_id,
    plainTextForward.result?.message_id,
    protectedDocId,
    protectedDocForwardId,
    plainDocId,
    plainDocForwardId,
    vaultForwardId,
  );
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());

-- Premium expiry: remember which files the bot delivered so a lapsed plan can
-- take them back out of the reader's DM.
--
-- Telegram only lets a bot delete its own messages for 48 hours, so older
-- copies cannot be recalled. The live plan check still re-locks the web app and
-- every new download; this table handles the part that is technically possible.
--
-- Additive only. Safe to run more than once.

CREATE TABLE IF NOT EXISTS "TelegramDelivery" (
  "id"         TEXT         NOT NULL,
  "userId"     TEXT         NOT NULL,
  "chatId"     BIGINT       NOT NULL,
  "messageId"  BIGINT       NOT NULL,
  "courseId"   TEXT,
  "resourceId" TEXT,
  "fileName"   TEXT,
  "createdAt"  TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "TelegramDelivery_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "TelegramDelivery_userId_createdAt_idx"
  ON "TelegramDelivery"("userId", "createdAt");

CREATE INDEX IF NOT EXISTS "TelegramDelivery_chatId_idx"
  ON "TelegramDelivery"("chatId");

DO $$
BEGIN
  ALTER TABLE "TelegramDelivery"
    ADD CONSTRAINT "TelegramDelivery_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

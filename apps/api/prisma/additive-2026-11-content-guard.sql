-- Additive migration: durable vault copies + content guard.
--
-- Production is a managed Neon database and the project rules forbid
-- `prisma db push`. Every statement here is safe to run more than once.
--
-- Why: a course download is a Telegram `file_id`, and a file_id stops working
-- when the source message is deleted. A private vault chat keeps a second
-- message that the bot owns, so deliveries survive group cleanup. The guard
-- columns record what a scan found inside each attached archive (third-party
-- Telegram ad links, `.url` shortcuts) so the admin console can show it.

ALTER TABLE "TelegramCourseLink"
  ADD COLUMN IF NOT EXISTS "vaultChatId" BIGINT,
  ADD COLUMN IF NOT EXISTS "vaultMessageId" BIGINT,
  ADD COLUMN IF NOT EXISTS "vaultFileId" TEXT,
  ADD COLUMN IF NOT EXISTS "vaultedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "scanStatus" TEXT NOT NULL DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS "scanFindings" TEXT,
  ADD COLUMN IF NOT EXISTS "scannedAt" TIMESTAMP(3);

CREATE INDEX IF NOT EXISTS "TelegramCourseLink_scanStatus_idx"
  ON "TelegramCourseLink"("scanStatus");

ALTER TABLE "ResourceMedia"
  ADD COLUMN IF NOT EXISTS "vaultChatId" BIGINT,
  ADD COLUMN IF NOT EXISTS "vaultMessageId" BIGINT,
  ADD COLUMN IF NOT EXISTS "vaultFileId" TEXT,
  ADD COLUMN IF NOT EXISTS "vaultedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "scanStatus" TEXT NOT NULL DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS "scanFindings" TEXT,
  ADD COLUMN IF NOT EXISTS "scannedAt" TIMESTAMP(3);

CREATE INDEX IF NOT EXISTS "ResourceMedia_scanStatus_idx"
  ON "ResourceMedia"("scanStatus");

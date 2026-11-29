-- Vault topic audit (item 21 follow-up).
--
-- A vault copy is filed into a forum topic, but only the message id was stored.
-- That made a re-file pass re-send every file, because it could not tell whether
-- a row was already on the right shelf. The thread id is nullable and additive,
-- so older rows keep working; the next re-file pass fills them in.

ALTER TABLE "TelegramCourseLink" ADD COLUMN IF NOT EXISTS "vaultThreadId" INTEGER;
ALTER TABLE "ResourceMedia" ADD COLUMN IF NOT EXISTS "vaultThreadId" INTEGER;

-- Additive only. A reader who asks for an archive the guard has not cleaned
-- yet should not wait behind 400 GB of backlog, so delivery stamps a priority
-- time and the worker sorts on it after fresh uploads.
ALTER TABLE "TelegramCourseLink"
  ADD COLUMN IF NOT EXISTS "scanPriorityAt" TIMESTAMP(3);

CREATE INDEX IF NOT EXISTS "TelegramCourseLink_scanStatus_scanPriorityAt_idx"
  ON "TelegramCourseLink" ("scanStatus", "scanPriorityAt");

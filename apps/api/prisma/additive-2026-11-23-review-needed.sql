-- Content-guard review state.
--
-- `reviewNeeded` is separate from `scanStatus` on purpose: a pack can be
-- `cleaned` (deliverable) and still contain an ad embedded inside real course
-- material. That row must stay available to readers but appear in the admin
-- "Needs review" list. `scanRemoveEntries` carries a targeted removal request
-- from the console into the worker, and `scanReviewAction` records what the
-- operator chose.
--
-- Additive only. Safe to run more than once.

ALTER TABLE "TelegramCourseLink"
  ADD COLUMN IF NOT EXISTS "reviewNeeded" boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "reviewAlertedAt" timestamp(3),
  ADD COLUMN IF NOT EXISTS "scanRemoveEntries" text,
  ADD COLUMN IF NOT EXISTS "scanReviewAction" text;

ALTER TABLE "ResourceMedia"
  ADD COLUMN IF NOT EXISTS "reviewNeeded" boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "reviewAlertedAt" timestamp(3),
  ADD COLUMN IF NOT EXISTS "scanRemoveEntries" text,
  ADD COLUMN IF NOT EXISTS "scanReviewAction" text;

CREATE INDEX IF NOT EXISTS "TelegramCourseLink_reviewNeeded_idx"
  ON "TelegramCourseLink" ("reviewNeeded");

CREATE INDEX IF NOT EXISTS "ResourceMedia_reviewNeeded_idx"
  ON "ResourceMedia" ("reviewNeeded");

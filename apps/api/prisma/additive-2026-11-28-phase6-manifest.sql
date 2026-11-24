-- Phase 6 — archive manifest preview (item 29).
--
-- The guard already downloads and opens every ZIP to look for ads. While it has
-- the archive in memory it now reads the central directory and stores a small
-- JSON table of contents, so the site and the bot can show "what's inside"
-- without extracting anything or paying for storage.
--
-- Additive only: both columns are nullable, so existing rows and older code
-- keep working until the next guard pass fills them.

ALTER TABLE "TelegramCourseLink" ADD COLUMN IF NOT EXISTS "manifestJson" TEXT;
ALTER TABLE "TelegramCourseLink" ADD COLUMN IF NOT EXISTS "manifestAt" TIMESTAMP(3);

ALTER TABLE "ResourceMedia" ADD COLUMN IF NOT EXISTS "manifestJson" TEXT;
ALTER TABLE "ResourceMedia" ADD COLUMN IF NOT EXISTS "manifestAt" TIMESTAMP(3);

-- Public-channel automation: remember the message a course was posted as, and
-- the bot-owned index message, so a later edit updates that post in place.
--
-- Additive and idempotent. Apply with:
--   npx prisma db execute --file prisma/additive-2026-11-channel-posts.sql \
--     --schema prisma/schema.prisma

ALTER TABLE "Course"
  ADD COLUMN IF NOT EXISTS "channelMessageId" BIGINT,
  ADD COLUMN IF NOT EXISTS "channelPostKind" TEXT,
  ADD COLUMN IF NOT EXISTS "channelPostHash" TEXT,
  ADD COLUMN IF NOT EXISTS "channelPostedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "channelAnnouncedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "groupMessageId" BIGINT,
  ADD COLUMN IF NOT EXISTS "groupPostKind" TEXT,
  ADD COLUMN IF NOT EXISTS "groupPostHash" TEXT;

CREATE TABLE IF NOT EXISTS "ChannelPost" (
  "key"       TEXT NOT NULL,
  "messageId" BIGINT NOT NULL,
  "kind"      TEXT NOT NULL DEFAULT 'text',
  "hash"      TEXT,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ChannelPost_pkey" PRIMARY KEY ("key")
);

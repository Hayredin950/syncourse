-- Phase 2: onboarding, release notes and house promotions.
--
-- Additive only. Safe to run more than once.

-- Onboarding: null means "not seen yet", so existing accounts get the welcome
-- flow once instead of never.
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "onboardedAt" TIMESTAMP(3);
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "interests" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

CREATE TABLE IF NOT EXISTS "ReleaseNote" (
  "id"          TEXT         NOT NULL,
  "version"     TEXT         NOT NULL,
  "title"       TEXT         NOT NULL,
  "body"        TEXT         NOT NULL,
  "published"   BOOLEAN      NOT NULL DEFAULT true,
  "publishedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "createdAt"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ReleaseNote_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "ReleaseNote_published_publishedAt_idx"
  ON "ReleaseNote"("published", "publishedAt");

CREATE TABLE IF NOT EXISTS "Promotion" (
  "id"             TEXT         NOT NULL,
  "kind"           TEXT         NOT NULL DEFAULT 'promo',
  "title"          TEXT         NOT NULL,
  "body"           TEXT,
  "imageUrl"       TEXT,
  "linkUrl"        TEXT,
  "ctaLabel"       TEXT,
  "placement"      TEXT         NOT NULL DEFAULT 'home',
  "active"         BOOLEAN      NOT NULL DEFAULT true,
  "startsAt"       TIMESTAMP(3),
  "endsAt"         TIMESTAMP(3),
  "frequencyHours" INTEGER      NOT NULL DEFAULT 0,
  "views"          INTEGER      NOT NULL DEFAULT 0,
  "clicks"         INTEGER      NOT NULL DEFAULT 0,
  "createdAt"      TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"      TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Promotion_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "Promotion_active_placement_idx"
  ON "Promotion"("active", "placement");

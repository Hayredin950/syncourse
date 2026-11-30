-- Additive migration: admin-controlled feature releases.
--
-- Every gated surface (a category shelf, a page, a future app feature) has one
-- row in "Feature". The API checks that row on the server before it returns the
-- content, so a modified web bundle or a decompiled APK cannot expose something
-- the admin has not released. `stage` is:
--
--   admin  -> staff only (the default: unfinished work stays in preview)
--   public -> everyone
--   off    -> nobody, including staff (emergency pull-back)
--
-- Safe to run more than once. Production is managed Neon; this project uses
-- additive SQL rather than `prisma db push`.

CREATE TABLE IF NOT EXISTS "Feature" (
  "key"               TEXT NOT NULL,
  "label"             TEXT NOT NULL,
  "description"       TEXT NOT NULL DEFAULT '',
  "stage"             TEXT NOT NULL DEFAULT 'admin',
  "categorySlug"      TEXT,
  "deepLink"          TEXT,
  "releasedAt"        TIMESTAMP(3),
  "announceOnRelease" BOOLEAN NOT NULL DEFAULT true,
  "sortOrder"         INTEGER NOT NULL DEFAULT 0,
  "createdAt"         TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"         TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Feature_pkey" PRIMARY KEY ("key")
);

CREATE INDEX IF NOT EXISTS "Feature_stage_idx" ON "Feature"("stage");
CREATE INDEX IF NOT EXISTS "Feature_categorySlug_idx" ON "Feature"("categorySlug");

CREATE TABLE IF NOT EXISTS "FeatureRelease" (
  "id"         TEXT NOT NULL,
  "featureKey" TEXT NOT NULL,
  "title"      TEXT NOT NULL,
  "body"       TEXT NOT NULL,
  "deepLink"   TEXT,
  "releasedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "FeatureRelease_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "FeatureRelease_featureKey_releasedAt_idx"
  ON "FeatureRelease"("featureKey", "releasedAt");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'FeatureRelease_featureKey_fkey'
  ) THEN
    ALTER TABLE "FeatureRelease"
      ADD CONSTRAINT "FeatureRelease_featureKey_fkey"
      FOREIGN KEY ("featureKey") REFERENCES "Feature"("key")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS "FeatureReleaseSeen" (
  "releaseId" TEXT NOT NULL,
  "userId"    TEXT NOT NULL,
  "seenAt"    TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "FeatureReleaseSeen_pkey" PRIMARY KEY ("releaseId", "userId")
);

CREATE INDEX IF NOT EXISTS "FeatureReleaseSeen_userId_idx"
  ON "FeatureReleaseSeen"("userId");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'FeatureReleaseSeen_releaseId_fkey'
  ) THEN
    ALTER TABLE "FeatureReleaseSeen"
      ADD CONSTRAINT "FeatureReleaseSeen_releaseId_fkey"
      FOREIGN KEY ("releaseId") REFERENCES "FeatureRelease"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

-- The two unfinished shelves start in admin preview. Existing shipped
-- surfaces are public so the registry is complete and future code can gate on
-- them without a migration. ON CONFLICT DO NOTHING keeps an admin's choice.
INSERT INTO "Feature" ("key", "label", "description", "stage", "categorySlug", "deepLink", "sortOrder")
VALUES
  ('ethiopian', 'Ethiopian study material',
   'Notes, slides and exams grouped by year, department and course.',
   'admin', 'ethiopian', '/ethiopian', 10),
  ('books', 'Books',
   'Open-licensed and public-domain titles by shelf.',
   'admin', 'books', '/books', 20),
  ('circles', 'Study circles',
   'Shared study walls, members and progress.',
   'public', NULL, '/circles', 30),
  ('assistant', 'Ask Syncourse',
   'The catalogue assistant and its answers.',
   'public', NULL, '/assistant', 40),
  ('premium', 'Premium plans',
   'Paid plans, gifting and the Premium shelf.',
   'public', NULL, '/premium', 50),
  ('recommendations', 'For you',
   'Personalised course and resource picks.',
   'public', NULL, '/recommendations', 60)
ON CONFLICT ("key") DO NOTHING;

-- Phase 3 — Ethiopian study material, books, GitHub login.
--
-- Additive only: every statement can run twice safely against the live database.
-- Run with:
--   npx prisma db execute --file prisma/additive-2026-11-28-phase3.sql --schema prisma/schema.prisma

-- ---------------------------------------------------------------
-- Category tree (Ethiopian > Freshman / Engineering / University, Books > …)
-- ---------------------------------------------------------------
ALTER TABLE "Category" ADD COLUMN IF NOT EXISTS "parentId" TEXT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'Category_parentId_fkey'
  ) THEN
    ALTER TABLE "Category"
      ADD CONSTRAINT "Category_parentId_fkey"
      FOREIGN KEY ("parentId") REFERENCES "Category"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS "Category_parentId_sortOrder_idx"
  ON "Category"("parentId", "sortOrder");

-- ---------------------------------------------------------------
-- Resource: book + study-material metadata
-- ---------------------------------------------------------------
ALTER TABLE "Resource" ADD COLUMN IF NOT EXISTS "bookAuthor" TEXT;
ALTER TABLE "Resource" ADD COLUMN IF NOT EXISTS "bookIsbn" TEXT;
ALTER TABLE "Resource" ADD COLUMN IF NOT EXISTS "bookEdition" TEXT;
ALTER TABLE "Resource" ADD COLUMN IF NOT EXISTS "bookPublisher" TEXT;
ALTER TABLE "Resource" ADD COLUMN IF NOT EXISTS "bookYear" INTEGER;
ALTER TABLE "Resource" ADD COLUMN IF NOT EXISTS "yearOfStudy" INTEGER;
ALTER TABLE "Resource" ADD COLUMN IF NOT EXISTS "courseCode" TEXT;

CREATE INDEX IF NOT EXISTS "Resource_yearOfStudy_idx" ON "Resource"("yearOfStudy");

-- ---------------------------------------------------------------
-- User: study profile + GitHub identity
-- ---------------------------------------------------------------
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "yearOfStudy" INTEGER;
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "department" TEXT;
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "university" TEXT;
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "githubId" TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS "User_githubId_key" ON "User"("githubId");

-- ---------------------------------------------------------------
-- Seed the Ethiopian taxonomy and the book shelves.
-- `sortOrder` keeps the intended reading order in every list.
-- ---------------------------------------------------------------
INSERT INTO "Category" ("id", "name", "slug", "icon", "sortOrder")
VALUES
  ('cat_et',        'Ethiopian',   'ethiopian',                  '🇪🇹', 100),
  ('cat_et_fresh',  'Freshman',    'ethiopian-freshman',         '🎒', 101),
  ('cat_et_fy1',    'Freshman year 1', 'ethiopian-freshman-year-1', '1️⃣', 102),
  ('cat_et_fy2',    'Freshman year 2', 'ethiopian-freshman-year-2', '2️⃣', 103),
  ('cat_et_eng',    'Engineering', 'ethiopian-engineering',      '🛠️', 104),
  ('cat_et_elec',   'Electrical',  'ethiopian-engineering-electrical', '⚡', 105),
  ('cat_et_mech',   'Mechanical',  'ethiopian-engineering-mechanical', '⚙️', 106),
  ('cat_et_uni',    'University',  'ethiopian-university',       '🏛️', 107),
  ('cat_books',     'Books',       'books',                      '📖', 110),
  ('cat_books_psy', 'Psychology',  'books-psychology',           '🧠', 111),
  ('cat_books_phi', 'Philosophy',  'books-philosophy',           '🕯️', 112),
  ('cat_books_eng', 'Engineering books', 'books-engineering',    '📐', 113),
  ('cat_books_cs',  'Computer science books', 'books-computer-science', '💻', 114)
ON CONFLICT ("slug") DO NOTHING;

UPDATE "Category" SET "parentId" = 'cat_et'       WHERE "slug" IN ('ethiopian-freshman', 'ethiopian-engineering', 'ethiopian-university') AND "parentId" IS NULL;
UPDATE "Category" SET "parentId" = 'cat_et_fresh' WHERE "slug" IN ('ethiopian-freshman-year-1', 'ethiopian-freshman-year-2') AND "parentId" IS NULL;
UPDATE "Category" SET "parentId" = 'cat_et_eng'   WHERE "slug" IN ('ethiopian-engineering-electrical', 'ethiopian-engineering-mechanical') AND "parentId" IS NULL;
UPDATE "Category" SET "parentId" = 'cat_books'    WHERE "slug" IN ('books-psychology', 'books-philosophy', 'books-engineering', 'books-computer-science') AND "parentId" IS NULL;

-- Per-course access: purchases, extra downloads, and the subscription cap.
--
-- Additive only. No existing table is altered, so the subscription checkout and
-- the current deploy keep working while this runs. The API detects a missing
-- table and falls back to the old "active plan = unlimited" rule, which means
-- the order of deploy vs. apply does not matter.
--
-- Apply with:
--   psql "$DATABASE_URL" -f apps/api/prisma/additive-2026-12-02-course-access.sql
--
-- Safe to re-run: every statement is IF NOT EXISTS.

-- Owner override for a course tier or price. A missing row means "infer from
-- the pack", so deleting a row is a clean reset.
CREATE TABLE IF NOT EXISTS "CoursePricing" (
    "courseId"  TEXT NOT NULL,
    "tier"      TEXT,
    "priceEtb"  INTEGER,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "updatedBy" TEXT,
    CONSTRAINT "CoursePricing_pkey" PRIMARY KEY ("courseId")
);

-- One per-course purchase (the course itself, or one extra download for an
-- active subscriber). The amount is frozen when the order opens.
CREATE TABLE IF NOT EXISTS "CourseOrder" (
    "id"            TEXT NOT NULL,
    "userId"        TEXT NOT NULL,
    "courseId"      TEXT NOT NULL,
    "kind"          TEXT NOT NULL DEFAULT 'course',
    "amountEtb"     DOUBLE PRECISION NOT NULL,
    "currency"      TEXT NOT NULL DEFAULT 'ETB',
    "status"        TEXT NOT NULL DEFAULT 'pending',
    "paymentMethod" TEXT NOT NULL DEFAULT 'tikurpay',
    "accessDays"    INTEGER NOT NULL DEFAULT 180,
    "createdAt"     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "approvedAt"    TIMESTAMP(3),
    CONSTRAINT "CourseOrder_pkey" PRIMARY KEY ("id")
);

-- A gateway session bound to exactly one course order. Mirrors TikurPayment
-- rather than altering it, so the subscription receipt lock is untouched.
CREATE TABLE IF NOT EXISTS "CourseTikurPayment" (
    "id"             TEXT NOT NULL,
    "courseOrderId"  TEXT NOT NULL,
    "paymentNumber"  TEXT NOT NULL,
    "checkoutUrl"    TEXT,
    "amount"         DOUBLE PRECISION NOT NULL,
    "currency"       TEXT NOT NULL DEFAULT 'ETB',
    "status"         TEXT NOT NULL DEFAULT 'pending',
    "reference"      TEXT,
    "payerName"      TEXT,
    "bankCode"       TEXT,
    "verificationId" TEXT,
    "expiresAt"      TIMESTAMP(3),
    "verifiedAt"     TIMESTAMP(3),
    "raw"            JSONB,
    "createdAt"      TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt"      TIMESTAMP(3) NOT NULL,
    CONSTRAINT "CourseTikurPayment_pkey" PRIMARY KEY ("id")
);

-- One grant of download access to one course. Revocation is a status change,
-- never a delete, so support keeps the history.
CREATE TABLE IF NOT EXISTS "CourseAccess" (
    "id"              TEXT NOT NULL,
    "userId"          TEXT NOT NULL,
    "courseId"        TEXT NOT NULL,
    "source"          TEXT NOT NULL,
    "orderId"         TEXT,
    "grantKey"        TEXT,
    "startsAt"        TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt"       TIMESTAMP(3),
    "downloadAllowed" BOOLEAN NOT NULL DEFAULT true,
    "status"          TEXT NOT NULL DEFAULT 'active',
    "revokedAt"       TIMESTAMP(3),
    "revokedReason"   TEXT,
    "createdAt"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt"       TIMESTAMP(3) NOT NULL,
    CONSTRAINT "CourseAccess_pkey" PRIMARY KEY ("id")
);

-- A bank receipt can unlock one thing across both payment tables.
CREATE TABLE IF NOT EXISTS "ReceiptClaim" (
    "reference" TEXT NOT NULL,
    "kind"      TEXT NOT NULL,
    "targetId"  TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ReceiptClaim_pkey" PRIMARY KEY ("reference")
);

-- Foreign keys. Dropped first so a re-run repairs a half-created table.
ALTER TABLE "CoursePricing" DROP CONSTRAINT IF EXISTS "CoursePricing_courseId_fkey";
ALTER TABLE "CoursePricing" ADD CONSTRAINT "CoursePricing_courseId_fkey"
    FOREIGN KEY ("courseId") REFERENCES "Course"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "CourseOrder" DROP CONSTRAINT IF EXISTS "CourseOrder_userId_fkey";
ALTER TABLE "CourseOrder" ADD CONSTRAINT "CourseOrder_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CourseOrder" DROP CONSTRAINT IF EXISTS "CourseOrder_courseId_fkey";
ALTER TABLE "CourseOrder" ADD CONSTRAINT "CourseOrder_courseId_fkey"
    FOREIGN KEY ("courseId") REFERENCES "Course"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "CourseTikurPayment" DROP CONSTRAINT IF EXISTS "CourseTikurPayment_courseOrderId_fkey";
ALTER TABLE "CourseTikurPayment" ADD CONSTRAINT "CourseTikurPayment_courseOrderId_fkey"
    FOREIGN KEY ("courseOrderId") REFERENCES "CourseOrder"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "CourseAccess" DROP CONSTRAINT IF EXISTS "CourseAccess_userId_fkey";
ALTER TABLE "CourseAccess" ADD CONSTRAINT "CourseAccess_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CourseAccess" DROP CONSTRAINT IF EXISTS "CourseAccess_courseId_fkey";
ALTER TABLE "CourseAccess" ADD CONSTRAINT "CourseAccess_courseId_fkey"
    FOREIGN KEY ("courseId") REFERENCES "Course"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CourseAccess" DROP CONSTRAINT IF EXISTS "CourseAccess_orderId_fkey";
ALTER TABLE "CourseAccess" ADD CONSTRAINT "CourseAccess_orderId_fkey"
    FOREIGN KEY ("orderId") REFERENCES "CourseOrder"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Uniques and indexes.
CREATE UNIQUE INDEX IF NOT EXISTS "CourseTikurPayment_courseOrderId_key"
    ON "CourseTikurPayment"("courseOrderId");
CREATE UNIQUE INDEX IF NOT EXISTS "CourseTikurPayment_paymentNumber_key"
    ON "CourseTikurPayment"("paymentNumber");
CREATE UNIQUE INDEX IF NOT EXISTS "CourseTikurPayment_reference_key"
    ON "CourseTikurPayment"("reference");
CREATE UNIQUE INDEX IF NOT EXISTS "CourseAccess_orderId_key"
    ON "CourseAccess"("orderId");
CREATE UNIQUE INDEX IF NOT EXISTS "CourseAccess_grantKey_key"
    ON "CourseAccess"("grantKey");

CREATE INDEX IF NOT EXISTS "CourseOrder_userId_status_idx"
    ON "CourseOrder"("userId", "status");
CREATE INDEX IF NOT EXISTS "CourseOrder_courseId_idx"
    ON "CourseOrder"("courseId");
CREATE INDEX IF NOT EXISTS "CourseAccess_userId_courseId_status_idx"
    ON "CourseAccess"("userId", "courseId", "status");
CREATE INDEX IF NOT EXISTS "CourseAccess_userId_source_createdAt_idx"
    ON "CourseAccess"("userId", "source", "createdAt");
CREATE INDEX IF NOT EXISTS "CourseAccess_courseId_idx"
    ON "CourseAccess"("courseId");

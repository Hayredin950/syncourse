-- Course-order review metadata.
--
-- Mirrors the Subscription review columns so a course sale is as explainable
-- as a plan payment: why it was rejected, why it is waiting for a person, what
-- the bank actually settled, which rail carried it, and who decided.
--
-- Additive only: every column is nullable, so the current deploy keeps writing
-- course orders while this runs. Apply with:
--   psql "$DATABASE_URL" -f apps/api/prisma/additive-2026-12-02-course-order-review.sql
--
-- Safe to re-run: every statement is IF NOT EXISTS.

ALTER TABLE "CourseOrder" ADD COLUMN IF NOT EXISTS "rejectionReason" TEXT;
ALTER TABLE "CourseOrder" ADD COLUMN IF NOT EXISTS "pendingReason" TEXT;
ALTER TABLE "CourseOrder" ADD COLUMN IF NOT EXISTS "actualAmount" DOUBLE PRECISION;
ALTER TABLE "CourseOrder" ADD COLUMN IF NOT EXISTS "actualCurrency" TEXT;
ALTER TABLE "CourseOrder" ADD COLUMN IF NOT EXISTS "paymentRail" TEXT;
ALTER TABLE "CourseOrder" ADD COLUMN IF NOT EXISTS "reviewedBy" TEXT;
ALTER TABLE "CourseOrder" ADD COLUMN IF NOT EXISTS "reviewedAt" TIMESTAMP(3);
ALTER TABLE "CourseOrder" ADD COLUMN IF NOT EXISTS "gatewayMetadata" JSONB;

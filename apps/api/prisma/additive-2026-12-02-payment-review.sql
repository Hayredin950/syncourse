-- Payment review metadata.
--
-- Additive only: every column is nullable, so the current deploy keeps writing
-- subscriptions while this runs. Apply with:
--   psql "$DATABASE_URL" -f apps/api/prisma/additive-2026-12-02-payment-review.sql
--
-- Safe to re-run: every statement is IF NOT EXISTS.

ALTER TABLE "Subscription" ADD COLUMN IF NOT EXISTS "rejectionReason" TEXT;
ALTER TABLE "Subscription" ADD COLUMN IF NOT EXISTS "pendingReason" TEXT;
ALTER TABLE "Subscription" ADD COLUMN IF NOT EXISTS "actualAmount" DOUBLE PRECISION;
ALTER TABLE "Subscription" ADD COLUMN IF NOT EXISTS "actualCurrency" TEXT;
ALTER TABLE "Subscription" ADD COLUMN IF NOT EXISTS "paymentRail" TEXT;
ALTER TABLE "Subscription" ADD COLUMN IF NOT EXISTS "reviewedBy" TEXT;
ALTER TABLE "Subscription" ADD COLUMN IF NOT EXISTS "reviewedAt" TIMESTAMP(3);
ALTER TABLE "Subscription" ADD COLUMN IF NOT EXISTS "gatewayMetadata" JSONB;

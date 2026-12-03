-- Account moderation + Premium revocation.
--
-- Additive only: every column is nullable and has no default, so the existing
-- API keeps serving if this has not been applied yet. Apply with:
--   npx prisma db execute --file prisma/additive-2026-12-03-moderation.sql --schema prisma/schema.prisma
--
-- banned/suspended are enforced by the JWT guard and the sign-in gate; the
-- reason and actor are what the account page shows back to staff.

ALTER TABLE "User"
  ADD COLUMN IF NOT EXISTS "bannedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "bannedReason" TEXT,
  ADD COLUMN IF NOT EXISTS "bannedBy" TEXT,
  ADD COLUMN IF NOT EXISTS "suspendedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "suspendedReason" TEXT,
  ADD COLUMN IF NOT EXISTS "suspendedBy" TEXT,
  ADD COLUMN IF NOT EXISTS "premiumRevokedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "premiumRevokedReason" TEXT,
  ADD COLUMN IF NOT EXISTS "premiumRevokedBy" TEXT;

ALTER TABLE "Subscription"
  ADD COLUMN IF NOT EXISTS "revokedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "revokedBy" TEXT,
  ADD COLUMN IF NOT EXISTS "revokeReason" TEXT;

CREATE INDEX IF NOT EXISTS "User_bannedAt_idx" ON "User" ("bannedAt");
CREATE INDEX IF NOT EXISTS "User_suspendedAt_idx" ON "User" ("suspendedAt");

-- Every mutating request to the admin console leaves one row: who, what,
-- when, and the redacted payload. No foreign key to User on purpose: deleting
-- an account must not erase the record of what it did.
--
-- Additive only. Safe to run more than once.

CREATE TABLE IF NOT EXISTS "AdminAuditLog" (
  "id"        TEXT         NOT NULL,
  "userId"    TEXT,
  "actor"     TEXT,
  "method"    TEXT         NOT NULL,
  "path"      TEXT         NOT NULL,
  "status"    INTEGER      NOT NULL DEFAULT 200,
  "ip"        TEXT,
  "summary"   TEXT,
  "result"    TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AdminAuditLog_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "AdminAuditLog_createdAt_idx"
  ON "AdminAuditLog"("createdAt");

CREATE INDEX IF NOT EXISTS "AdminAuditLog_userId_createdAt_idx"
  ON "AdminAuditLog"("userId", "createdAt");

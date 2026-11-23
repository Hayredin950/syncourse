-- Support: operator-editable contact settings + a ticket inbox.
--
-- The contact card used to be a hardcoded `support@syncourse.app` sprinkled
-- through the web app and the API. One row now holds the real channels, and the
-- admin settings screen edits it, so changing an email never needs a deploy.
--
-- Additive only. Safe to run more than once.

CREATE TABLE IF NOT EXISTS "SupportSetting" (
  "id"          TEXT         NOT NULL DEFAULT 'default',
  "email"       TEXT         NOT NULL DEFAULT 'syncourse7@gmail.com',
  "telegram"    TEXT         DEFAULT 'https://t.me/syncourse1',
  "groupUrl"    TEXT         DEFAULT 'https://t.me/syncourse_chat',
  "phone"       TEXT,
  "whatsapp"    TEXT,
  "hours"       TEXT         DEFAULT 'We usually reply within one business day.',
  "note"        TEXT,
  "updatedAt"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedById" TEXT,
  CONSTRAINT "SupportSetting_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "SupportTicket" (
  "id"               TEXT         NOT NULL,
  "userId"           TEXT,
  "telegramId"       BIGINT,
  "telegramUsername" TEXT,
  "name"             TEXT,
  "contactEmail"     TEXT,
  "subject"          TEXT,
  "status"           TEXT         NOT NULL DEFAULT 'open',
  "priority"         TEXT         NOT NULL DEFAULT 'normal',
  "createdAt"        TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"        TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lastMessageAt"    TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "repliedAt"        TIMESTAMP(3),
  "repliedById"      TEXT,
  CONSTRAINT "SupportTicket_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "SupportMessage" (
  "id"         TEXT         NOT NULL,
  "ticketId"   TEXT         NOT NULL,
  "direction"  TEXT         NOT NULL,
  "body"       TEXT         NOT NULL,
  "authorName" TEXT,
  "createdAt"  TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "SupportMessage_pkey" PRIMARY KEY ("id")
);

-- Added after the first draft of this migration; keeps a re-run idempotent for
-- a database that already had the table.
ALTER TABLE "SupportTicket" ADD COLUMN IF NOT EXISTS "contactEmail" TEXT;

CREATE INDEX IF NOT EXISTS "SupportTicket_status_lastMessageAt_idx"
  ON "SupportTicket" ("status", "lastMessageAt");

CREATE INDEX IF NOT EXISTS "SupportTicket_telegramId_idx"
  ON "SupportTicket" ("telegramId");

CREATE INDEX IF NOT EXISTS "SupportTicket_userId_idx"
  ON "SupportTicket" ("userId");

CREATE INDEX IF NOT EXISTS "SupportMessage_ticketId_createdAt_idx"
  ON "SupportMessage" ("ticketId", "createdAt");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'SupportSetting_updatedById_fkey'
  ) THEN
    ALTER TABLE "SupportSetting"
      ADD CONSTRAINT "SupportSetting_updatedById_fkey"
      FOREIGN KEY ("updatedById") REFERENCES "User" ("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'SupportTicket_userId_fkey'
  ) THEN
    ALTER TABLE "SupportTicket"
      ADD CONSTRAINT "SupportTicket_userId_fkey"
      FOREIGN KEY ("userId") REFERENCES "User" ("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'SupportTicket_repliedById_fkey'
  ) THEN
    ALTER TABLE "SupportTicket"
      ADD CONSTRAINT "SupportTicket_repliedById_fkey"
      FOREIGN KEY ("repliedById") REFERENCES "User" ("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'SupportMessage_ticketId_fkey'
  ) THEN
    ALTER TABLE "SupportMessage"
      ADD CONSTRAINT "SupportMessage_ticketId_fkey"
      FOREIGN KEY ("ticketId") REFERENCES "SupportTicket" ("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END
$$;

-- The singleton row. `ON CONFLICT DO NOTHING` keeps an operator's edits.
INSERT INTO "SupportSetting" ("id")
VALUES ('default')
ON CONFLICT ("id") DO NOTHING;

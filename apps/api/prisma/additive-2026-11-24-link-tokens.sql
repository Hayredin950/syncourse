-- One-time Telegram connect tokens.
--
-- The Connect / Move Telegram deep link used to be a bare HMAC over the user id
-- with a 10-minute window, which meant it could be replayed until it expired.
-- A token now lives in a row: it is bound to one account, expires in 10
-- minutes, and is marked used the first time the bot sees it.
--
-- Additive only. Safe to run more than once.

CREATE TABLE IF NOT EXISTS "TelegramLinkToken" (
  "id"        TEXT         NOT NULL,
  "userId"    TEXT         NOT NULL,
  "token"     TEXT         NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "usedAt"    TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "TelegramLinkToken_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "TelegramLinkToken_token_key"
  ON "TelegramLinkToken" ("token");

CREATE INDEX IF NOT EXISTS "TelegramLinkToken_userId_expiresAt_idx"
  ON "TelegramLinkToken" ("userId", "expiresAt");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'TelegramLinkToken_userId_fkey'
  ) THEN
    ALTER TABLE "TelegramLinkToken"
      ADD CONSTRAINT "TelegramLinkToken_userId_fkey"
      FOREIGN KEY ("userId") REFERENCES "User" ("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END
$$;

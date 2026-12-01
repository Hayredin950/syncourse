-- Bot links: dashboard-managed buttons and the "join before use" gate.
--
-- Additive and idempotent. Run against Neon before deploying the API that
-- reads the table. The seed gives the gate one working channel by default;
-- deleting every row turns the gate off again.

CREATE TABLE IF NOT EXISTS "BotLink" (
  "id"          TEXT NOT NULL,
  "label"       TEXT NOT NULL,
  "url"         TEXT NOT NULL,
  "kind"        TEXT NOT NULL DEFAULT 'telegram',
  "action"      TEXT NOT NULL DEFAULT 'join',
  "chatRef"     TEXT,
  "requireJoin" BOOLEAN NOT NULL DEFAULT false,
  "enabled"     BOOLEAN NOT NULL DEFAULT true,
  "position"    INTEGER NOT NULL DEFAULT 0,
  "createdAt"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"   TIMESTAMP(3) NOT NULL,
  CONSTRAINT "BotLink_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "BotLink_enabled_position_idx"
  ON "BotLink" ("enabled", "position");

-- The public channel is the one place the bot can already verify membership
-- (it posts there, so it is an administrator). Seeded only when the table is
-- empty so a later edit is never overwritten.
INSERT INTO "BotLink" (
  "id", "label", "url", "kind", "action", "chatRef",
  "requireJoin", "enabled", "position", "createdAt", "updatedAt"
)
SELECT
  'seed-channel', 'Join our channel', 'https://t.me/syncourse1', 'telegram', 'join', '@syncourse1',
  true, true, 0, now(), now()
WHERE NOT EXISTS (SELECT 1 FROM "BotLink");

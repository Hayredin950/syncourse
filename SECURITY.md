# Security and privacy runbook

This is the operator-facing companion to the code. It covers the four surfaces
an attacker can reach — the web app, the API, Telegram, and the admin console —
and states plainly which controls are automatic and which are a one-time
setting in Telegram's UI.

Canonical site: `https://syncourse.pages.dev` · API: `https://syncourse-api-wqif.onrender.com/api`
Bot: `@syncourse_bot` · Public channel: `https://t.me/syncourse1` · Group: `https://t.me/syncourse_chat`

---

## 1. What the code already enforces

| Surface | Control | Where |
|---|---|---|
| API | Strict CORS allowlist, validation pipe, request ids, security headers, production secret assertion | `apps/api/src/main.ts` |
| API | Per-route throttles on sign-in, sign-up, e-mail, assistant, downloads, payments, redeem and support | controllers |
| API | Bot refuses every group-chat download; files are DM-only | `telegram.service.ts` |
| API | Only `8935285901` may hold the MTProto user session; the main account cannot run scraping | `assertAutomationAccount()` |
| API | Admin writes require a session created in the last 12 hours | `admin-audit.interceptor.ts` |
| API | Every admin write is logged with actor, route, IP and a redacted payload | `AdminAuditLog`, `/admin/audit` |
| Web | CSP, HSTS, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy`, `nosniff` | `apps/web/vercel.json`, `apps/web/public/_headers` |
| CI | Production dependency audit fails on high/critical | `.github/workflows/ci.yml` |
| CI | Secret scan (gitleaks) on every push and PR | `.gitleaks.toml` |
| Telegram | Non-admin files, invite links and known ad channels are deleted and reported; ordinary links are reported | `moderateGroupMessage()` |
| Telegram | `/report` flags a replied message to every operator | `telegram.service.ts` |
| Telegram | `/lockgroup` makes Telegram itself refuse member media/invites; `/unlockgroup` restores it | `setGroupLock()` |
| Telegram | Join requests are approved, welcomed by DM and reported | `handleJoinRequest()` |

Premium gating is checked live on every request, so a lapsed plan re-locks the
site even if a page was left open. The daily expiry sweep also deletes Premium
files the bot delivered in the last 48 hours (Telegram will not let a bot delete
older messages; the sweep reports those as `kept` instead of pretending).

---

## 2. Channel (`t.me/syncourse1`)

Only the main account (`HayreKhan`, id `2078574296`) posts. Everything below is
a one-time Telegram setting; there is no Bot API switch for it.

1. **Two-step verification** on both accounts (Settings → Privacy and Security).
2. Channel → Administrators: only the main account and the bot. Remove anyone
   else; review the list monthly.
3. Channel → Administrators → the main account → turn **off** "Add
   Subscribers". New members must arrive through an invite link you control.
4. Channel → Administrators → the main account → turn **off** "Remain
   Anonymous" only if you want the post to show the account; either is fine,
   but decide once.
5. Channel → Manage → **Restrict Saving Content** (where available) and keep
   forwarding disabled for posts that carry a download button.
6. Invite links: single-use, 1-day expiry for a specific person; one permanent
   link for the public channel. Revoke anything you did not create.
7. Post only cleaned packs. The publisher action must run after the guard marks
   a pack `clean` or `cleaned`; the bot's delivery gate already refuses an
   unsettled archive.

## 3. Group (`t.me/syncourse_chat`)

1. Group → Administrators: main account + bot only.
2. Group → Manage → **Approve new members** on. The bot approves requests and
   sends the rules in a DM (a user who has never started the bot cannot receive
   that DM, which is fine — the rules are also pinned).
3. In the group send **`/lockgroup`** once. Telegram then refuses member media,
   polls, invite links and pins even when the bot is down. Admins keep posting
   packs for the ingest workflow. Send `/unlockgroup` only if you deliberately
   want an open media group.
4. Group → Manage → **Slow mode** 30 s; **Restrict saving content** on.
5. Pin a "How this group works" post: courses are delivered by the bot in a DM,
   never posted here; reply to a bad message with `/report`.
6. Report every leaked pack to Telegram (⋮ → Report) and delete it. The bot
   already deletes member files and invite links automatically.

## 4. Bot

1. Keep the token only in GitHub Secrets / Vercel env. Rotate it with
   `/revoke` in @BotFather if it ever appears in a screenshot, log or repo.
2. `TELEGRAM_WEBHOOK_SECRET` is set; the webhook rejects a request without it.
3. `TELEGRAM_ADMIN_IDS=2078574296` — the only account that can run admin
   commands. Never add the automation account.
4. The bot never echoes a `file_id` in a public chat, never downloads in a
   group, and never re-sends an unscanned archive.
5. If a broadcast is abused, the audit trail and `/stats` show who ran it.

## 5. Admin console

- Writes after 12 hours ask for a fresh sign-in. Reads stay open, so a long
  editing session is not interrupted.
- `/admin/audit` lists every write: account, route, status, IP and the redacted
  body. Passwords, tokens and gift codes are never stored.
- Destructive actions still have their own confirm step (`ConfirmButton`); the
  audit row is the record of what happened, not a replacement for the prompt.

## 6. Dependency and secret hygiene

```bash
npm audit --omit=dev --audit-level=high -w apps/api
npm audit --omit=dev --audit-level=high -w apps/web
gitleaks detect --no-git --redact --config .gitleaks.toml
```

Both audit commands and the secret scan run in CI. Dev-only advisories are
ignored on purpose; the two shipped apps are what an attacker can reach.

## 7. Backup and restore drill

A weekly `db-backup` workflow dumps the database with a PostgreSQL 18 client and
keeps the custom-format file as a private artifact for seven days.

**Restore drill (do this quarterly, never straight over production):**

1. Create a scratch Neon branch from the current production branch.
2. Download the newest `db-backup-*` artifact and unzip it.
3. Restore into the scratch branch:
   ```bash
   pg_restore --clean --if-exists --no-owner --no-privileges \
     -d "$SCRATCH_DATABASE_URL" syncourse.dump
   ```
4. Check the important counts: `User`, `Course`, `TelegramCourseLink`,
   `Subscription`, `SupportTicket`, `AdminAuditLog`.
5. Point a local API at the scratch branch (`DATABASE_URL=…`) and open
   `/api/catalog/courses`; a 200 with rows is the pass condition.
6. Delete the scratch branch. Record the date and result in the ops log.

If the dump is missing or the artifact expired, take a fresh one with
**Actions → db-backup → Run workflow** before touching anything.

## 8. What cannot be promised

- A bot cannot delete its own messages older than 48 hours. Premium expiry
  re-locks access and stops re-delivery, but a copy already saved to a device
  cannot be recalled. The UI says this.
- Telegram cannot prevent a screen recording or a re-upload. `protect_content`
  stops forwarding and saving inside Telegram, not a camera.
- A compromised admin account is a compromised channel. Two-step verification,
  a short admin list and the audit trail are the controls that matter.

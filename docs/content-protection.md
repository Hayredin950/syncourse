# Content protection

Syncourse sells access to course archives that live on Telegram. A Telegram
file is a set of bytes that Telegram hosts, and a bot hands it over with a
`file_id`. Nothing about that is DRM — once a ZIP is on someone's disk it can be
re-uploaded. The goal is therefore narrower and achievable:

1. Only the account that is entitled to a file can make the bot send it.
2. A normal Telegram user cannot forward or save the delivered message.
3. Every premium delivery is visibly licensed to one account, so a leak can be
   traced and acted on.
4. Deleting the original group post cannot break a download that already exists.
5. Other channels' advertising inside a course pack is found and removed instead
   of being re-sold under the Syncourse name.

## 1. Entitlement (server side)

`deliverFiles()` is the single choke point every course download passes
through — `dl:`, `dlp:`, `dlm:`, `dlall:`, `/download`, the web button and the
bot picker all end there.

- A premium course checks `canDownloadPremium(chatId)`. In a DM the chat id is
  the Telegram user id, so it resolves to a linked account with an active plan.
  Group ids are negative and match no user, which fails closed: the bot never
  dumps paid files into a shared room, even if a premium member asks there.
- App-hosted lessons use signed, short-lived URLs after the same
  `isPremium`/early-access check (`content.service.ts`).
- Progress and certificates are separate; certificates do not unlock files.

## 2. Telegram `protect_content`

Every outgoing bot message sets `protect_content: true`: the text helpers
(`sendRich`, `sendText`, `sendPhoto`), the broadcast, notifications, the file
delivery in `sendOneFile()`, and the vault copies. Telegram then refuses to
forward or save those messages from the recipient's client, so the course
catalog, download links and delivered files cannot be passed into another chat.
It does not stop a screenshot, a screen recording or a re-upload of a downloaded
file; layers 3–5 cover those.

A quick diagnostic (`prisma/forward-check.ts`, run by the `forward-check`
workflow) sends a protected and an unprotected copy of text and a file to the
operator DM and tries to forward each one back. It is the check to run after
touching this code, because Telegram's behaviour depends on the message type and
on whether the source message was itself protected.

## 3. Durable vault copies

`TELEGRAM_VAULT_CHAT_ID` names a private channel where the bot is an admin.
The content guard copies each attached file there with the bot's own `file_id`
and stores the new chat/message/file id on the row:

```
TelegramCourseLink.vaultChatId / vaultMessageId / vaultFileId / vaultedAt
ResourceMedia.vault* (same columns)
```

Delivery prefers `vaultFileId`. Deleting the post in the public group therefore
does not break anything: the vault message still owns the bytes.

The vault message itself is sent with `protect_content: true`, so the copy in
the operator DM or private channel cannot be forwarded either. Copies created
before that flag existed are migrated by the `revault` workflow
(`prisma/reprotect-vault.ts`): it re-sends the same `file_id` as a protected
message, updates the row, then deletes the old message. Safe to run again.

Why this matters: a `file_id` is a reference, not a URL. When the last message
holding a file is deleted, Telegram can garbage-collect the file and the
`file_id` stops resolving ("file is unavailable"). Telegram is not a backup
service. The vault makes Syncourse independent of the public group's history.

### Setup

1. Create a **private channel** (or a private group) — e.g. “Syncourse vault”.
2. Add `@syncourse_bot` as an **admin** with permission to post.
3. Copy its numeric id (forward any message to `@userinfobot`, or use
   `getChat`) — it starts with `-100`.
4. Set `TELEGRAM_VAULT_CHAT_ID` on the API (Vercel production) and redeploy.
   Add the same value as a **GitHub Actions secret** so the large-file worker
   can put cleaned copies in the same channel.
5. Open Admin → Telegram → Content guard and run “Scan next 3”; the vault
   coverage tile should start moving. The scheduled workflow continues after
   that.

If `TELEGRAM_VAULT_CHAT_ID` is unset, the guard falls back to the first numeric
id in `TELEGRAM_ADMIN_IDS` — that operator's DM with the bot. Copies are durable
there too, but they clutter that chat, so a dedicated channel is the better
long-term home. With neither configured the bot keeps working exactly as before,
the console shows “Vault is off”, and downloads still depend on the source
message.

## 4. Visible license

Premium file captions include:

```
🔒 Licensed to @username · personal use only
```

The username comes from the linked account, never from a free-text input. A
screenshot or re-share of the file carries the account that pulled it. The
`DownloadEvent` row written at the same moment records `userId`, course and time,
which is the second half of the trail.

## 5. Content guard (the “agent”)

`src/telegram/content-guard.ts` opens an attached ZIP and reports:

| Finding | What it is |
| --- | --- |
| `shortcut` | A `.url` file pointing at another Telegram channel |
| `telegram-link` | A `t.me/…` link in a text/readme/PDF entry |
| `promo` | Ad copy (“To download more courses…”, “Join our channel”) |
| `ad-name` | A file name that itself contains a `t.me/…` link |

Links to our own accounts (`syncourse`, the configured bot username and
`TELEGRAM_GUARD_ALLOWED`) are ignored. Everything else is foreign.

The scanner only *removes* entries that can never be course material: a `.url`
shortcut to a foreign channel, and a readme-ish text file whose body is an ad.
Videos, PDFs, notes, exercises and code are never touched. Removal is
non-destructive: the cleaned ZIP is uploaded as a new vault message, the row
points at it, and the original vault message is kept.

Run it:

- **Automatically, small files** — `.github/workflows/content-guard.yml` calls
  `POST /api/telegram/guard/scan/cron` twice every ten minutes with
  `{"limit":2,"clean":true}`. Each pass also clears up to 300 obvious rows in
  bulk: audio/video/images become `media-only`, and RAR/7z/split archives
  become `unsupported`. Neither is ever called `clean`.
- **Automatically, large files** — `.github/workflows/content-guard-large.yml`
  runs hourly with `--limit 8 --clean`. It logs into MTProto as the same bot,
  downloads archives the Bot API refuses (up to 1.9 GB), applies the same
  rules, and uploads a cleaned copy to the vault. Cleaned copies under 50 MB
  go through the Bot API; larger ones go through MTProto and are forwarded once
  through the Bot API to obtain the reusable `file_id` deliveries need.
- **From the console** — Admin → Telegram → Content guard → “Scan next 3” or
  “Scan & clean 3”.
- **By hand** — `POST /api/telegram/guard/scan` with a staff token, body
  `{"limit":3,"clean":false}`.
- **The large queue** — `npx tsx apps/api/prisma/large-guard-worker.ts --stats`
  prints the remaining bands; `--dry-run --limit 10` lists the next files.

Statuses are honest:

| Status | Meaning |
| --- | --- |
| `clean` | Opened and nothing foreign was found |
| `flagged` | Something was found and left in place for a human |
| `cleaned` | Ad entries were removed and the cleaned copy is the vault file |
| `too-large` | Beyond the 1.9 GB MTProto limit, or waiting for the large worker |
| `media-only` | Video/audio/image — no text to inspect, not “clean” |
| `unsupported` | RAR/7z/split archive the guard cannot open |
| `no-file` / `failed` | No downloadable copy, or the download failed |

The large worker needs the same four MTProto secrets as the indexer
(`DATABASE_URL`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_API_ID`, `TELEGRAM_API_HASH`).
`TELEGRAM_VAULT_CHAT_ID` or `TELEGRAM_ADMIN_IDS` is optional but required for
cleaning: without a vault target it still scans and flags, it just cannot
upload a cleaned copy. If neither is set, it falls back to the first staff
account paired with the bot.

Bandwidth: the queue is ~1,146 ZIPs / ~410 GB. The worker handles the smallest
first, so the quick wins land early; the handful of 1–2.6 GB archives come
last. A 2.6 GB file is beyond the bot MTProto limit and stays `too-large`
rather than being silently skipped.

### Draining the backlog in parallel

One worker moves roughly 3–5 MB/s, so 410 GB would take days. The bulk workflow
(`content-guard-bulk.yml`) splits the queue into eight size bands and runs one
runner per band. Each runner reads four 512 KB chunks at a time over plain TCP,
which measured about 2.5× faster than the library's sequential WSS download.

Claims are atomic (`FOR UPDATE SKIP LOCKED`), so two runners can never download
the same archive. A runner marks its files `processing`; a claim older than an
hour is returned to `pending`, so a cancelled job does not strand its files.
Every network call has a deadline and a whole file is abandoned after 45
minutes — a dropped MTProto response would otherwise hang until the job
timeout.

If a reader asks for an archive that has not been cleaned yet, delivery holds
it back, stamps `scanPriorityAt`, and asks them to try again shortly. The next
claim in that band takes priority rows first. This is the only place a paid
delivery is delayed: clean, cleaned, media-only and beyond-MTProto files go out
immediately.

GitHub Actions minutes are free on this public repository, so the parallel
runners cost nothing. A VPS is not required; it would only help if the work
needed to run continuously without GitHub's schedule.

## 6. When a leak is found

1. Identify the account from the `@username` on the delivered caption and the
   `DownloadEvent` row for that course/time.
2. Suspend the account (`PATCH /admin/users/:id` → status/ban) and revoke any
   active plan. The bot checks the plan on every request, so the next download
   is refused immediately.
3. Remove the leaked copy where you can (Telegram report, host abuse desk).
4. Re-run the guard after replacing any file that was taken from a channel
   whose posts are now public again.

What is **not** claimed: a downloaded ZIP can always be re-uploaded. No client
can prevent that. The controls above make the common path (forward from
Telegram, share the message) fail, make the remaining path attributable, and
make the product stop carrying other channels' ads.

## Optional next layer: per-buyer watermarks

For app-hosted lessons (the non-Telegram path) a per-user watermark is feasible:
stamp the PDF/ZIP at download time with the user id and a receipt serial, and
store the serial so a leaked copy can be matched to the buyer. That belongs
with the lesson delivery work, not with Telegram archive delivery, because it
requires re-uploading a per-user copy of every file.

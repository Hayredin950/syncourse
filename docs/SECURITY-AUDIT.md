# Security review and penetration-test handover

**Date:** 2026-12-08
**Scope:** `apps/api` (NestJS), the Cloudflare Pages web app and its same-origin
API proxy (`functions/api/[[path]].js`), the Telegram ingestion/vault pipeline,
and the payment webhooks. Mobile clients were reviewed only where they call the
API.
**Status:** living document. It records what was checked, what changed, and what
is deliberately left as accepted risk. It does **not** claim the system is
"impenetrable"; no such claim is true for any internet-facing service.

---

## 1. How this was reviewed

- Route-by-route read of every controller and the service methods it calls.
- Authentication and authorisation boundaries traced from the global guards to
  each public route and each file-download path.
- Input handling: DTO validation, body size, SQL construction, URL fetching,
  uploads, webhook signatures.
- Dependency audit (`npm audit`) and a secret scan (gitleaks runs in CI).
- Live smoke checks against the deployed API and web app.

The route inventory is in the appendix. It is generated from the decorators, so
it matches the code rather than a hand-maintained list.

---

## 2. Fixed in this pass

### 2.1 Proxy-aware rate limiting (`apps/api/src/main.ts`, `src/common/app-throttler.guard.ts`)

The API sits behind Render's proxy, and the web app reaches it through the
Cloudflare Pages proxy. Without `trust proxy`, Express reported the proxy's
address as `req.ip`, so every reader shared one throttler bucket. That was both
unfair (one busy reader could exhaust the 300/min budget for everyone) and a
cheap denial-of-service lever.

- `trust proxy` is set to exactly **one** hop. A caller cannot prepend an
  arbitrary `X-Forwarded-For` chain and choose its own address.
- Signed-in requests are keyed by the session's **user id**, which is stable and
  not spoofable. Anonymous requests use the address Express resolved after the
  trusted hop.
- Login remains per-IP here; the account-level lockout below is the
  authoritative brute-force control.

### 2.2 Per-account login lockout (`src/auth/auth.service.ts`, `prisma/schema.prisma`)

Per-IP throttling cannot stop a distributed password guess against one address.
After five consecutive wrong passwords the account is locked for fifteen
minutes. The counter and `lockedUntil` live in the database, so a redeploy does
not reset an attacker's budget. A correct password clears an expired lock; a
locked account refuses even the correct password until the lock expires. The
responses use `429` for the locked state and the same generic `401` for an
ordinary wrong password.

The unknown-email path still burns a dummy bcrypt round, so response time does
not reveal whether an address has a password account.

### 2.3 Route-scoped body limits (`src/main.ts`)

The API used to accept **15 MB of JSON on every route**. Only
`POST /api/images/upload` carries base64 image bytes. A global ceiling let any
caller make the single free Render CPU parse 15 MB per request.

- `POST /api/images/upload`: 15 MB.
- `/api/admin/*`: 2 MB (batch edits).
- Everything else: 1 MB.

The `rawBody` capture used by the signed payment webhooks is preserved.

### 2.4 Timing-safe shared-secret checks (`src/common/secure-compare.ts`)

The cron and webhook endpoints compared secrets with `!==`, which returns as
soon as the first byte differs. All of them now use `timingSafeEqual` with a
length-mismatch path that does not leak length:

- `POST /api/telegram/scan/cron`
- `POST /api/telegram/guard/scan/cron`
- `POST /api/telegram/channel/sync/cron`
- `POST /api/admin/media/qr/scan/cron`
- `POST /api/payments/maintenance/premium-expiry`
- the Telegram bot webhook (`TELEGRAM_WEBHOOK_SECRET`)

A missing configured secret now **fails closed**: the route is disabled instead
of accepting an empty header. The Telegram webhook additionally refuses to run
in production without its secret, because an unauthenticated webhook lets anyone
inject forged updates and bot commands.

### 2.5 Defence in depth for staff routes (`src/common/staff.guard.ts`)

Every `/admin` controller now has a controller-level `StaffGuard` that loads
`user.isStaff` once. The service methods already call `assertStaff`; the guard
means a future route that forgets that call is denied by default instead of
being reachable by any signed-in reader. `@Public()` cron routes are skipped
because they authenticate with their own shared secret.

### 2.6 No hand-parsed `X-Forwarded-For`

The admin audit log and the assistant quota used the **first** entry of
`X-Forwarded-For`. That is a value the caller can set, so an audit row could name
any address, and a caller could choose its own assistant quota bucket. Both now
use `req.ip`, which Express derived from the trusted hop.

### 2.7 Error responses

`AllExceptionsFilter` returns a stable shape with an `x-request-id`. Internal
exception text and stacks are logged server-side and never sent to the client.
The request id is echoed in the body so a tester can quote one failing request.

### 2.8 Pipeline reliability (not a vulnerability, but a data-integrity control)

A stalled content pipeline leaves a published course with unscanned files. The
API now runs `PipelineWatchdogService` every ten minutes: it reads the database
and dispatches the large-file guard or the search indexer when work is waiting.
It does not depend on GitHub's best-effort scheduler, which was running a
half-hourly cron only a few times a day. See `TASKS.md` T-055.

---

## 3. Authentication and authorisation boundaries

### 3.1 Global session guard

`JwtAuthGuard` is registered globally. Every route requires a Bearer access
token unless it is marked `@Public()`. A token is valid only while:

- its `sid` claim points at a live `Session` row,
- the session is `active`,
- the session's user is not banned or suspended.

Sign-out, "sign out everywhere" and a password reset deactivate the session, so
the token stops working immediately instead of surviving for its seven-day
lifetime.

### 3.2 Public routes

Public routes are the sign-in/sign-up/recovery flows, public catalogue and
resource reads, public lesson previews, certificate verification, support
settings, the contact form, public promotion counters, and the webhook/cron
endpoints that authenticate with a signature or shared secret. Each is listed in
the appendix. Public **reads** still accept an optional Bearer token so
per-viewer fields (`saved`, `myRating`, entitlement) are correct.

### 3.3 Staff routes

`/admin`, `/admin/features`, `/admin/promotions`, `/admin/updates` require a
signed-in user with `isStaff = true`. The `StaffGuard` and the service-level
`assertStaff` both enforce it.

### 3.4 File delivery

Locked readers can see a course/module name, size and ZIP manifest, but never a
download id or link. `ContentService` checks course visibility and entitlement
(`assertCanDownload`) before minting a signed URL or sending a file through
Telegram. `ResourcesService` returns `locked: true` with the body and source URL
removed for premium resources without an active plan. This is enforced
server-side, not by hiding buttons.

### 3.5 Payments

Checkout is created server-side; the browser never receives a gateway secret.
The Tikur Pay webhook verifies an HMAC over the **raw** body with
`timingSafeEqual`; the generic payment webhook requires
`PAYMENTS_WEBHOOK_SECRET`. Every payment row keeps the real amount, rail,
timestamp, reviewer and gateway metadata.

---

## 4. Accepted risk and residual findings

| Item | Severity | Status | Reason |
| --- | --- | --- | --- |
| `npm audit`: 10 advisories (3 high, 7 moderate, 0 critical) | Moderate | Accepted / monitor | The high items are `decode-uri-component` and `query-string` reached through `expo-router` (mobile/web build tooling), not the API runtime. The Nest `file-type` advisory is not reachable because the API has no multipart/`FileInterceptor` route. Fixing them requires a major Expo/Nest upgrade; scheduled separately. |
| No MFA / TOTP | Medium | Accepted for now | Not required for the current reader product; the owner should enable it for staff accounts before opening admin access widely. |
| Rate limits are best-effort behind proxies | Low | Accepted | Per-account lockout is authoritative for passwords. Cloudflare absorbs volumetric traffic; DoS testing is out of scope. |
| Email/account enumeration on registration and reset | Low | Accepted | Registering an existing address returns a conflict, and reset sends mail only for real accounts. This is a common trade-off; responses are otherwise uniform. |
| No CSRF tokens | Low | Not applicable | Authentication is a Bearer header, not a cookie. There is no ambient credential a cross-site form can ride. |
| OAuth callbacks return the access token in the URL query | Low | Accepted / monitor | The callback appends the token to the allowlisted redirect origin over HTTPS, and the API sends `Referrer-Policy: no-referrer`. A URL fragment or a one-time code would be stricter, but the token is session-bound and revocable from the account page. |
| Free Render instance is a single point of failure | Medium | Accepted / operational | A deliberate cost trade-off. The web app now serves cached catalogue reads from the edge and keeps the API warm; a paid instance is the real fix if traffic grows. |
| Telegram vault and MTProto sessions are owner-controlled | High if leaked | Operational | Session files and API hashes must stay out of the repo and out of CI logs. Rotate them if a runner is ever suspected. |

---

## 5. Test environment and accounts

**Do not run the test against production payments or other readers' data.**

The concrete runbook (Neon project, Render service, env vars, seed, the three
accounts, verification and teardown) is in
[`PENTEST-SETUP.md`](./PENTEST-SETUP.md).

Preferred setup:

1. The owner provisions a staging API + database (a second Render service and a
   Neon branch are enough) with the same code and non-production secrets.
2. The owner creates three accounts **in that environment** and shares the
   passwords through a password manager, never in the repo or chat:
   - `pentest-reader` — free plan, verified email.
   - `pentest-premium` — active Premium plan, for entitlement tests.
   - `pentest-staff` — `isStaff = true`, for admin-boundary tests. Give this
     account a disposable password and revoke it after the test.
3. If staging is not possible, the owner must give **written** permission and an
   explicit scope for production, and the tester must use only the test accounts
   above, read-only where possible.

The API base is `https://syncourse-api-wqif.onrender.com/api`; the web app is
`https://syncourse.pages.dev` and proxies `/api/*` from the same origin. Both are
public URLs and are safe to name in a report. No tokens, cookies, session files
or environment values belong in the report.

---

## 6. Rules of engagement

### Allowed

- Read-only enumeration of public routes and response shapes.
- Authentication and session tests against the test accounts (wrong password,
  expired/revoked token, lockout behaviour, sign-out).
- Authorisation tests using **your own** test accounts (IDOR attempts between
  `pentest-reader` and `pentest-premium`, staff-boundary attempts from a
  non-staff account).
- Input validation: malformed JSON, oversized bodies, unexpected types, path
  traversal attempts, SQL/NoSQL injection strings, XSS payloads in text fields.
- Webhook signature forgery attempts with clearly invalid signatures.
- Low-volume rate-limit checks (stay under a few requests per second; do not
  flood).
- TLS/header review of the web app and API.

### Not allowed

- Denial of service, stress testing, or high-volume fuzzing against the free
  Render instance.
- Real payments, real gateway credentials, or attempts to move money.
- Accessing, modifying or deleting another reader's data, even if an
  authorisation flaw is found. Stop, record the request id, and report it.
- Destructive admin actions (delete course, ban user, send broadcast) even from
  the staff test account.
- Uploading malware, phishing content, or illegal material.
- Social engineering, phishing the owner, or attacking Telegram, Cloudflare,
  Render, Neon or the payment gateway.
- Attempting to obtain other users' tokens, session files or environment
  secrets.

### Stop conditions

Stop and report immediately if you:

- reach another user's data or an admin action without authorisation,
- cause a 5xx spike, timeouts, or a service restart,
- find a live secret, token, session file, or private key,
- believe a test is affecting real readers.

Include the `x-request-id` from the response and the UTC timestamp. Do not paste
secrets into the report; say where you found them and rotate with the owner.

---

## 7. How the fixes were verified

```bash
# API typecheck and production build
npx tsc --noEmit -p apps/api/tsconfig.json
npm run build -w apps/api

# Focused tests (all pass at the time of writing)
npm run test:auth -w apps/api            # includes lockout cases
npm run test:admin-audit -w apps/api     # audit ip uses req.ip, not first XFF
npm run test:secure-compare -w apps/api  # timing-safe secret comparison
npm run test:pipeline-watchdog -w apps/api
npm run test:guard -w apps/api
npm run test:payments -w apps/api
```

The live deployment was checked with `GET /api/health` (200, `database: ok`) and
the watchdog logs (`pipeline watchdog every 10 min`).

Auth boundaries were spot-checked against production on 2026-12-08:

```text
PATCH /api/users/me                  -> 401 Missing bearer token
POST  /api/payments/checkout         -> 401 Missing bearer token
POST  /api/payments/course/x/checkout-> 401 Missing bearer token
GET   /api/activity                  -> 401 Missing bearer token
GET   /api/lessons/abc/video-url     -> 401 Missing bearer token
POST  /api/circles                   -> 401 Missing bearer token
POST  /api/courses/x/progress        -> 401 Missing bearer token
GET   /api/search?q=python           -> 200 (public controller)
GET   /api/courses/<slug>            -> 200 (public controller)
POST  /api/assistant/ask             -> 400 validation (public controller)
```

Security headers observed on `GET /api/health`: `content-security-policy:
default-src 'none'; frame-ancestors 'none'`, `strict-transport-security:
max-age=63072000; includeSubDomains`, `x-content-type-options: nosniff`,
`x-frame-options: DENY`, `referrer-policy: no-referrer`, and an `x-request-id`.
The Pages app adds HSTS with `preload`, a `default-src 'self'` CSP,
`permissions-policy`, and the same framing/nosniff/referrer protections.

The lockout adds two columns to `User`. They were applied to production with:

```sql
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "loginFailures" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "lockedUntil" TIMESTAMP(3);
```

A fresh environment must apply them before starting this build — either with
`npm run db:push -w apps/api` or the two statements above.

---

## 8. Secrets hygiene

- No secrets are committed. CI runs gitleaks on every push.
- Secrets pasted into chat or a terminal during setup should be treated as
  exposed and rotated: Cloudflare API token, any Telegram API hash/session, the
  GitHub token used for workflow dispatch, and any gateway key.
- Prefer a fine-grained GitHub token limited to this repository and to
  **Actions: write** for `GITHUB_DISPATCH_TOKEN`, instead of a broad OAuth token.
- The tester receives test-account passwords only, never service credentials.

---

## Appendix — route inventory

Generated from the controller decorators with the TypeScript AST, so a
class-level `@Public()` and a method-level `@Public()` are attributed to the
right routes. `Public` means no Bearer token is required; `Bearer` means the
global session guard applies. Some `Public` routes still authenticate with a
shared secret or signature, as noted in section 3.

A first regex-generated draft of this table mis-attributed `@Public()` to the
route *after* the decorated one. That draft is superseded; the table below was
re-generated and spot-checked live on 2026-12-08 (`PATCH /users/me`,
`POST /payments/checkout`, `GET /activity`, `GET /lessons/:id/video-url` and
`POST /circles` return 401 without a token; `GET /search`, `GET /courses/:slug`
and `GET /recommendations/*` return 200 because their controllers are
class-level public).

| Route | Auth | Source |
| --- | --- | --- |
| `Get /` | Public | app.controller.ts |
| `Get /activity` | Bearer | circles.controller.ts |
| `Get /admin/activity` | Bearer | admin.controller.ts |
| `Get /admin/audit` | Bearer | admin.controller.ts |
| `Post /admin/batch/apply` | Bearer | admin.controller.ts |
| `Get /admin/batch/options` | Bearer | admin.controller.ts |
| `Post /admin/batch/revert` | Bearer | admin.controller.ts |
| `Get /admin/bot-links` | Bearer | admin.controller.ts |
| `Post /admin/bot-links` | Bearer | admin.controller.ts |
| `Delete /admin/bot-links/:id` | Bearer | admin.controller.ts |
| `Patch /admin/bot-links/:id` | Bearer | admin.controller.ts |
| `Get /admin/bot-links/health` | Bearer | admin.controller.ts |
| `Get /admin/categories` | Bearer | admin.controller.ts |
| `Post /admin/categories` | Bearer | admin.controller.ts |
| `Delete /admin/categories/:id` | Bearer | admin.controller.ts |
| `Patch /admin/categories/:id` | Bearer | admin.controller.ts |
| `Post /admin/channel/index` | Bearer | admin.controller.ts |
| `Post /admin/channel/welcome` | Bearer | admin.controller.ts |
| `Get /admin/course-orders` | Bearer | admin.controller.ts |
| `Patch /admin/course-orders/:id` | Bearer | admin.controller.ts |
| `Get /admin/courses` | Bearer | admin.controller.ts |
| `Post /admin/courses` | Bearer | admin.controller.ts |
| `Delete /admin/courses/:slug` | Bearer | admin.controller.ts |
| `Get /admin/courses/:slug` | Bearer | admin.controller.ts |
| `Patch /admin/courses/:slug` | Bearer | admin.controller.ts |
| `Post /admin/courses/:slug/announce` | Bearer | admin.controller.ts |
| `Post /admin/courses/:slug/channel` | Bearer | admin.controller.ts |
| `Post /admin/courses/:slug/cover` | Bearer | admin.controller.ts |
| `Delete /admin/courses/:slug/telegram` | Bearer | admin.controller.ts |
| `Get /admin/courses/:slug/telegram` | Bearer | admin.controller.ts |
| `Delete /admin/courses/:slug/telegram/:linkId` | Bearer | admin.controller.ts |
| `Post /admin/courses/:slug/telegram/forwarded` | Bearer | admin.controller.ts |
| `Post /admin/courses/:slug/telegram/import` | Bearer | admin.controller.ts |
| `Post /admin/courses/:slug/telegram/link` | Bearer | admin.controller.ts |
| `Post /admin/courses/:slug/telegram/test` | Bearer | admin.controller.ts |
| `Get /admin/features` | Bearer | features.controller.ts |
| `Patch /admin/features/:key` | Bearer | features.controller.ts |
| `Get /admin/lecturers` | Bearer | admin.controller.ts |
| `Post /admin/lecturers` | Bearer | admin.controller.ts |
| `Delete /admin/lecturers/:id` | Bearer | admin.controller.ts |
| `Patch /admin/lecturers/:id` | Bearer | admin.controller.ts |
| `Get /admin/legal` | Bearer | admin.controller.ts |
| `Post /admin/legal` | Bearer | admin.controller.ts |
| `Patch /admin/legal/:type` | Bearer | admin.controller.ts |
| `Post /admin/media/qr/scan` | Bearer | admin.controller.ts |
| `Post /admin/media/qr/scan/cron` | Public | admin.controller.ts |
| `Get /admin/payments` | Bearer | admin.controller.ts |
| `Patch /admin/payments/:id` | Bearer | admin.controller.ts |
| `Post /admin/pipeline/run` | Bearer | admin.controller.ts |
| `Get /admin/plan-pricing` | Bearer | admin.controller.ts |
| `Patch /admin/plan-pricing/:planId` | Bearer | admin.controller.ts |
| `Post /admin/plan-pricing/:planId/reset` | Bearer | admin.controller.ts |
| `Get /admin/promotions` | Bearer | promotions.controller.ts |
| `Post /admin/promotions` | Bearer | promotions.controller.ts |
| `Delete /admin/promotions/:id` | Bearer | promotions.controller.ts |
| `Patch /admin/promotions/:id` | Bearer | promotions.controller.ts |
| `Get /admin/publishers` | Bearer | admin.controller.ts |
| `Post /admin/publishers` | Bearer | admin.controller.ts |
| `Delete /admin/publishers/:id` | Bearer | admin.controller.ts |
| `Patch /admin/publishers/:id` | Bearer | admin.controller.ts |
| `Get /admin/redeem-codes` | Bearer | admin.controller.ts |
| `Post /admin/redeem-codes` | Bearer | admin.controller.ts |
| `Delete /admin/redeem-codes/:id` | Bearer | admin.controller.ts |
| `Get /admin/resources` | Bearer | admin.controller.ts |
| `Post /admin/resources` | Bearer | admin.controller.ts |
| `Delete /admin/resources/:slug` | Bearer | admin.controller.ts |
| `Get /admin/resources/:slug` | Bearer | admin.controller.ts |
| `Patch /admin/resources/:slug` | Bearer | admin.controller.ts |
| `Get /admin/reviews` | Bearer | admin.controller.ts |
| `Delete /admin/reviews/:id` | Bearer | admin.controller.ts |
| `Get /admin/stats` | Bearer | admin.controller.ts |
| `Get /admin/support/counts` | Bearer | admin.controller.ts |
| `Get /admin/support/settings` | Bearer | admin.controller.ts |
| `Patch /admin/support/settings` | Bearer | admin.controller.ts |
| `Get /admin/support/tickets` | Bearer | admin.controller.ts |
| `Get /admin/support/tickets/:id` | Bearer | admin.controller.ts |
| `Patch /admin/support/tickets/:id` | Bearer | admin.controller.ts |
| `Post /admin/support/tickets/:id/reply` | Bearer | admin.controller.ts |
| `Get /admin/telegram` | Bearer | admin.controller.ts |
| `Post /admin/telegram/broadcast` | Bearer | admin.controller.ts |
| `Get /admin/telegram/guard` | Bearer | admin.controller.ts |
| `Post /admin/telegram/guard/review` | Bearer | admin.controller.ts |
| `Post /admin/telegram/guard/scan` | Bearer | admin.controller.ts |
| `Get /admin/updates` | Bearer | updates.controller.ts |
| `Post /admin/updates` | Bearer | updates.controller.ts |
| `Delete /admin/updates/:id` | Bearer | updates.controller.ts |
| `Patch /admin/updates/:id` | Bearer | updates.controller.ts |
| `Post /admin/uploads/sign` | Bearer | admin.controller.ts |
| `Post /admin/uploads/telegram` | Bearer | admin.controller.ts |
| `Get /admin/users` | Bearer | admin.controller.ts |
| `Get /admin/users/:id` | Bearer | admin.controller.ts |
| `Post /admin/users/:id/ban` | Bearer | admin.controller.ts |
| `Post /admin/users/:id/premium/restore` | Bearer | admin.controller.ts |
| `Post /admin/users/:id/premium/revoke` | Bearer | admin.controller.ts |
| `Post /admin/users/:id/restore-suspension` | Bearer | admin.controller.ts |
| `Patch /admin/users/:id/role` | Bearer | admin.controller.ts |
| `Post /admin/users/:id/suspend` | Bearer | admin.controller.ts |
| `Post /admin/users/:id/unban` | Bearer | admin.controller.ts |
| `Get /app-versions` | Public | catalog.controller.ts |
| `Post /assistant/actions/confirm` | Bearer | assistant.controller.ts |
| `Post /assistant/actions/propose` | Bearer | assistant.controller.ts |
| `Post /assistant/ask` | Public | assistant.controller.ts |
| `Get /assistant/status` | Public | assistant.controller.ts |
| `Post /auth/forgot-password` | Public | auth.controller.ts |
| `Get /auth/github` | Public | auth.controller.ts |
| `Get /auth/github/callback` | Public | auth.controller.ts |
| `Post /auth/github/exchange` | Public | auth.controller.ts |
| `Get /auth/google` | Public | auth.controller.ts |
| `Get /auth/google/callback` | Public | auth.controller.ts |
| `Post /auth/google/exchange` | Public | auth.controller.ts |
| `Post /auth/google/id-token` | Public | auth.controller.ts |
| `Post /auth/link-telegram` | Bearer | auth.controller.ts |
| `Post /auth/login` | Public | auth.controller.ts |
| `Get /auth/me` | Bearer | auth.controller.ts |
| `Get /auth/providers` | Public | auth.controller.ts |
| `Post /auth/register` | Public | auth.controller.ts |
| `Post /auth/resend-verification` | Public | auth.controller.ts |
| `Post /auth/reset-password` | Public | auth.controller.ts |
| `Post /auth/verify` | Public | auth.controller.ts |
| `Post /auth/verify-reset` | Public | auth.controller.ts |
| `Get /categories` | Public | catalog.controller.ts |
| `Get /categories/:slug/courses` | Public | catalog.controller.ts |
| `Get /categories/tree` | Public | catalog.controller.ts |
| `Get /certificates/:serial` | Public | progress.controller.ts |
| `Get /certificates/:serial/pdf` | Public | progress.controller.ts |
| `Get /certificates/me` | Bearer | progress.controller.ts |
| `Get /circles` | Public | circles.controller.ts |
| `Post /circles` | Bearer | circles.controller.ts |
| `Delete /circles/:id` | Bearer | circles.controller.ts |
| `Get /circles/:id` | Public | circles.controller.ts |
| `Patch /circles/:id` | Bearer | circles.controller.ts |
| `Post /circles/:id/join` | Bearer | circles.controller.ts |
| `Post /circles/:id/leave` | Bearer | circles.controller.ts |
| `Delete /circles/:id/members/:memberId` | Bearer | circles.controller.ts |
| `Post /circles/:id/posts` | Bearer | circles.controller.ts |
| `Delete /circles/:id/posts/:postId` | Bearer | circles.controller.ts |
| `Get /courses` | Public | catalog.controller.ts |
| `Get /courses/:courseId/downloads/stats` | Public | content.controller.ts |
| `Get /courses/:id/discussion` | Public | discussions.controller.ts |
| `Post /courses/:id/discussion` | Bearer | discussions.controller.ts |
| `Post /courses/:id/like` | Bearer | library.controller.ts |
| `Post /courses/:id/rate` | Bearer | reviews.controller.ts |
| `Get /courses/:id/reviews` | Public | reviews.controller.ts |
| `Post /courses/:id/reviews` | Bearer | reviews.controller.ts |
| `Post /courses/:id/save` | Bearer | library.controller.ts |
| `Get /courses/:slug` | Public | catalog.controller.ts |
| `Post /courses/:slug/certificate` | Bearer | progress.controller.ts |
| `Get /courses/:slug/offline-manifest` | Bearer | content.controller.ts |
| `Get /courses/:slug/progress` | Public | progress.controller.ts |
| `Post /courses/:slug/progress` | Bearer | progress.controller.ts |
| `Post /discussion/:reviewId/upvote` | Bearer | discussions.controller.ts |
| `Get /features` | Public | features.controller.ts |
| `Post /features/releases/:id/seen` | Bearer | features.controller.ts |
| `Get /health` | Public | app.controller.ts |
| `Get /health` | Public | catalog.controller.ts |
| `Get /home` | Public | catalog.controller.ts |
| `Post /images/upload` | Bearer | cloudinary.controller.ts |
| `Get /learning-paths` | Public | catalog.controller.ts |
| `Get /learning-paths/:id` | Public | catalog.controller.ts |
| `Get /lecturers` | Public | catalog.controller.ts |
| `Get /lecturers/:slug` | Public | catalog.controller.ts |
| `Get /legal` | Public | catalog.controller.ts |
| `Post /legal/accept` | Bearer | legal.controller.ts |
| `Get /legal/pending` | Bearer | legal.controller.ts |
| `Get /lessons/:id` | Public | content.controller.ts |
| `Post /lessons/:id/download` | Bearer | content.controller.ts |
| `Post /lessons/:id/download-to-telegram` | Bearer | content.controller.ts |
| `Get /lessons/:id/file-url` | Bearer | content.controller.ts |
| `Post /lessons/:id/progress` | Bearer | progress.controller.ts |
| `Get /lessons/:id/video-url` | Bearer | content.controller.ts |
| `Get /levels` | Public | catalog.controller.ts |
| `Get /lists` | Public | collections.controller.ts |
| `Post /lists` | Bearer | collections.controller.ts |
| `Delete /lists/:id` | Bearer | collections.controller.ts |
| `Get /lists/:id` | Public | collections.controller.ts |
| `Patch /lists/:id` | Bearer | collections.controller.ts |
| `Post /lists/:id/items` | Bearer | collections.controller.ts |
| `Delete /lists/:id/items/:courseId` | Bearer | collections.controller.ts |
| `Post /lists/:id/save` | Bearer | collections.controller.ts |
| `Get /me/learning` | Bearer | library.controller.ts |
| `Get /me/lists` | Bearer | collections.controller.ts |
| `Get /me/lists/for-course` | Bearer | collections.controller.ts |
| `Get /notifications` | Bearer | notifications.controller.ts |
| `Post /notifications/read` | Bearer | notifications.controller.ts |
| `Post /notifications/read/:id` | Bearer | notifications.controller.ts |
| `Post /notifications/send` | Bearer | notifications.controller.ts |
| `Get /organizations` | Public | catalog.controller.ts |
| `Get /organizations/:slug` | Public | catalog.controller.ts |
| `Post /payments/checkout` | Bearer | payments.controller.ts |
| `Get /payments/course/:slug/access` | Public | payments.controller.ts |
| `Post /payments/course/:slug/checkout` | Bearer | payments.controller.ts |
| `Get /payments/course/mine` | Bearer | payments.controller.ts |
| `Get /payments/course/orders` | Bearer | payments.controller.ts |
| `Get /payments/course/pricing` | Public | payments.controller.ts |
| `Get /payments/course/status/:paymentNumber` | Bearer | payments.controller.ts |
| `Post /payments/course/verify` | Bearer | payments.controller.ts |
| `Post /payments/maintenance/premium-expiry` | Public | payments.controller.ts |
| `Get /payments/me` | Bearer | payments.controller.ts |
| `Get /payments/perks` | Bearer | payments.controller.ts |
| `Get /payments/plan-status` | Bearer | payments.controller.ts |
| `Get /payments/plans` | Public | payments.controller.ts |
| `Get /payments/receipts` | Bearer | payments.controller.ts |
| `Get /payments/receipts/:id/pdf` | Bearer | payments.controller.ts |
| `Post /payments/redeem` | Bearer | payments.controller.ts |
| `Post /payments/subscriptions/:id/reference` | Bearer | payments.controller.ts |
| `Post /payments/subscriptions/:id/verify` | Bearer | payments.controller.ts |
| `Post /payments/tikur/checkout` | Bearer | payments.controller.ts |
| `Get /payments/tikur/config` | Public | payments.controller.ts |
| `Get /payments/tikur/status/:paymentNumber` | Bearer | payments.controller.ts |
| `Post /payments/tikur/verify` | Bearer | payments.controller.ts |
| `Post /payments/tikur/webhook` | Public | payments.controller.ts |
| `Post /payments/webhook/:provider/:subscriptionId` | Public | payments.controller.ts |
| `Get /promotions` | Public | promotions.controller.ts |
| `Post /promotions/:id/click` | Public | promotions.controller.ts |
| `Post /promotions/:id/view` | Public | promotions.controller.ts |
| `Get /recommendations/for-year` | Public | recommendations.controller.ts |
| `Get /recommendations/for-you` | Public | recommendations.controller.ts |
| `Get /recommendations/similar/:slug` | Public | recommendations.controller.ts |
| `Get /resources` | Public | resources.controller.ts |
| `Get /resources/:slug` | Public | resources.controller.ts |
| `Post /resources/:slug/download` | Bearer | resources.controller.ts |
| `Delete /reviews/:id` | Bearer | reviews.controller.ts |
| `Patch /reviews/:id` | Bearer | reviews.controller.ts |
| `Get /search` | Public | search.controller.ts |
| `Post /search/click` | Public | search.controller.ts |
| `Get /search/trending` | Public | search.controller.ts |
| `Get /support/settings` | Public | support.controller.ts |
| `Get /support/tickets` | Bearer | support.controller.ts |
| `Post /support/tickets` | Public | support.controller.ts |
| `Get /support/tickets/:id` | Bearer | support.controller.ts |
| `Post /support/tickets/:id/messages` | Bearer | support.controller.ts |
| `Get /telegram-ingest/drafts` | Bearer | telegram-ingest.controller.ts |
| `Get /telegram-ingest/drafts/:id` | Bearer | telegram-ingest.controller.ts |
| `Post /telegram-ingest/drafts/:id/approve` | Bearer | telegram-ingest.controller.ts |
| `Post /telegram-ingest/drafts/:id/discard` | Bearer | telegram-ingest.controller.ts |
| `Post /telegram-ingest/drafts/:id/reclassify-course` | Bearer | telegram-ingest.controller.ts |
| `Post /telegram-ingest/import` | Bearer | telegram-ingest.controller.ts |
| `Post /telegram-ingest/import-paste` | Bearer | telegram-ingest.controller.ts |
| `Get /telegram-ingest/preview` | Bearer | telegram-ingest.controller.ts |
| `Post /telegram-ingest/preview-paste` | Bearer | telegram-ingest.controller.ts |
| `Post /telegram/channel/sync/cron` | Public | telegram.controller.ts |
| `Get /telegram/guard` | Bearer | telegram.controller.ts |
| `Post /telegram/guard/scan` | Bearer | telegram.controller.ts |
| `Post /telegram/guard/scan/cron` | Public | telegram.controller.ts |
| `Delete /telegram/link` | Bearer | telegram.controller.ts |
| `Get /telegram/link` | Bearer | telegram.controller.ts |
| `Post /telegram/link` | Bearer | telegram.controller.ts |
| `Post /telegram/scan` | Bearer | telegram.controller.ts |
| `Post /telegram/scan/cron` | Public | telegram.controller.ts |
| `Get /telegram/status` | Bearer | telegram.controller.ts |
| `Post /telegram/webhook` | Public | telegram.controller.ts |
| `Get /updates` | Public | updates.controller.ts |
| `Post /users/:id/follow` | Bearer | users.controller.ts |
| `Get /users/me` | Bearer | users.controller.ts |
| `Patch /users/me` | Bearer | users.controller.ts |
| `Post /users/me/change-password` | Bearer | users.controller.ts |
| `Get /users/me/following` | Bearer | users.controller.ts |
| `Post /users/me/onboarding` | Bearer | users.controller.ts |
| `Get /users/me/stats` | Bearer | users.controller.ts |
| `Post /users/me/unlink-github` | Bearer | users.controller.ts |
| `Post /users/me/unlink-google` | Bearer | users.controller.ts |
| `Post /users/sessions/:id/terminate` | Bearer | users.controller.ts |
| `Post /users/sessions/terminate-all` | Bearer | users.controller.ts |
| `Get /users/u/:username` | Public | users.controller.ts |

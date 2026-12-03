# Task list

Single source of truth for what was asked, what is done, and what still needs
work. Update this file in the same response where a status changes. See
`AGENTS.md` for the definition of `done`.

Statuses: `todo` · `in-progress` · `blocked` · `done` · `dropped`

---

## T-001 — Record every request and enforce verification

**Request.** "record them at least so that you can remember them and update the
agent.md so that every request from the user should not be forgotten or assumed
done without actually doing and checking they are done or testing, and for the
tasks it should create tasks list md for it."

**Acceptance.** Root `AGENTS.md` states the record/verify rules; `TASKS.md`
exists and lists every open request with status and evidence.

**Status:** done
**Evidence:** `AGENTS.md`, this file.

---

## T-002 — Course tags invisible until hovered

**Request.** "why still the tag is not good visible unless hovered over it."

**Root cause.** `globals.css` set tag colours as CSS custom properties on
`.tag-pill`, but `phono.css` loads later and defines `.badge` with literal
`color`/`background`. The literal declaration won, leaving dark text on the dark
page.

**Fix.** `.badge.tag-pill` in `apps/web/src/app/globals.css` now sets literal
`color: #f5f2ea`, a visible surface and border; hover is explicit too.

**Acceptance.** Built CSS contains `.badge.tag-pill{color:#f5f2ea;…}` after the
`.badge{…}` rule, and the pill is readable without hovering.

**Status:** done (code + render verified); deploy pending in T-008
**Evidence:** built CSS contains `.badge.tag-pill{color:#f5f2ea;…}` after the
`.badge{…}` rule. A headless render of the built page with a `.badge.tag-pill`
computed `color: rgb(245, 242, 234)`, `background: rgba(245, 242, 234, 0.14)`,
`border: rgba(245, 242, 234, 0.36)` on `#161513` — readable without hovering.

---

## T-003 — ML course page missing its module list

**Request.** "why still the list of the course it not visible" on
`/courses/complete-machine-learning-and-data-science-2021`.

**Root cause (not a render bug).** The catalogue has 103 courses; the API caps
`limit` at 100. `courseSlugs()` fetched a single page of 100, so 3 courses —
including the ML course — were never statically exported. Those URLs were
answered by the 404 fallback, which Cloudflare cached for 7 days
(`s-maxage=604800`, `cf-cache-status: HIT`, age ~37,000 s), so visitors kept an
older bundle with no module list.

**Fix.**
1. `apps/web/src/lib/static-params.ts` now pages through every result.
2. `apps/web/public/_headers` makes HTML revalidate (`max-age=0,
   must-revalidate`) while hashed assets keep their long cache.

**Acceptance.** Static export contains an HTML file for all 103 courses,
including the ML course; the exported ML page renders the module list when
opened with a fresh cache.

**Status:** done (code + render verified); deploy pending in T-008
**Evidence:** `ls apps/web/out/courses/*.html | wc -l` → `103`;
`out/courses/complete-machine-learning-and-data-science-2021.html` exists.
A headless render of that exported page (CORS bypassed only for the local test)
shows `These files are part of Premium`, `Show all 14 modules` and four
`file-module__title` rows, so the 80-file/14-module list is present.

---

## T-004 — Savings arithmetic must add up

**Request (agent proposal, to audit).** The plans table claims 6 months saves
208 ETB (17%), but 6 × 199 = 1,194, so the real saving is 195 ETB (16%).

**Finding.** Confirmed. `payments.service.ts` multiplies the monthly price by
`durationDays / 30`; the 6-month pass is 182 days, so it uses 6.067 months while
the 3-month pass uses exactly 3.

**Fix.** Use the advertised whole months (`Math.round(durationDays / 30)`) for
the monthly-equivalent calculation so the displayed saving matches the price the
user can multiply.

**Acceptance.** 6-month row shows 195 ETB (16%); 3-month row stays consistent;
a pricing test covers the arithmetic.

**Status:** done
**Evidence:** `payments.service.ts` now multiplies by `months`;
`npm run test:payments -w apps/api` passes 8/8, including
"the 6-month saving multiplies the price a reader can check" (195 ETB / 16%
for 6 months, 58 ETB / 10% for 3 months, 12 included downloads).

---

## T-005 — Audit the forwarded premium-page proposal

**Request.** "read it and compare it with our current and take only the useful
and defendable part."

**Status:** done
**Evidence:** `docs/premium-proposal-audit.md` maps every suggestion to
already true / adopted / worth doing / rejected with the reason and source file.

---

## T-006 — Audit the forwarded under/overpayment proposal

**Request.** Same message: compare the proposed ledger/states with the current
payment code and take only what is real and safe.

**Status:** done (audit); implementation split out as T-010
**Evidence:** `docs/premium-proposal-audit.md` §B. Confirmed already true:
server-confirmed activation, price stored on the order, real amount/rail/
reviewer/reason/metadata persisted. Missing: partial-payment ledger,
overpayment excess, refund action, unmatched queue.

---

## T-007 — Audit the forwarded support/ticket proposal

**Request.** Same message: one ticketing system across app, bot and email.

**Status:** done (audit); implementation split out as T-011
**Evidence:** `docs/premium-proposal-audit.md` §C. Confirmed the app and bot
already share tickets; email intake, categories and prefill are the real gaps.

---

## T-008 — Deploy and purge the stale course cache

**Request.** Implicit in T-002/T-003: the live site must show the fixes.

**Acceptance.** After deploy, `/courses/complete-machine-learning-and-data-science-2021`
returns a MISS/REVALIDATED HTML response with the new bundle; tags are readable
without hover; the 14-module list renders.

**Status:** done
**Evidence (live, after commit `9649a07`):**
- CI run `46904963879` succeeded (typecheck API/web/Expo, audit, secret scan,
  unit checks, builds).
- `https://syncourse.pages.dev/courses/complete-machine-learning-and-data-science-2021`
  now returns `Cache-Control: public, max-age=0, must-revalidate`; the
  week-old `cf-cache-status: HIT` entry is gone.
- Headless render of that live URL shows `These files are part of Premium`,
  `Show all 14 modules` and four `file-module__title` rows.
- Live computed `.tag-pill` is `color: rgb(245, 242, 234)` on
  `rgba(245, 242, 234, 0.14)` with a visible border — readable without hover.
- `/premium` serves the new "Browse everything." headline, `premium-steps`
  and `method-single`; `/support` serves the anti-phishing line.
- Vercel already serves the same HTML with `max-age=0, must-revalidate`.
**Note.** No manual cache purge was needed: the new deployment replaced the
cached entry and the new header prevents a week-long repeat. See the purge
explanation in the reply.

---

## T-009 — Premium page improvements

**Status:** in-progress — honesty/clarity batch done; layout batch still open.
**Done (code + build verified):**
- honest headline: "Browse everything. Download 2 courses a month."
- plan rows say "30 days of Premium · no auto-renewal".
- removed "Limits enforced by the API" and tiny mono labels.
- single configured rail renders as a plain row, not a fake radio.
- comparison tables have a "Recommended" badge and real action buttons.
- savings assumption caption and a bordered "Good to know" box.
- three-step "how it works" strip.
- support link says "we reply within 3 business days" (matches policy).
- five benefit cards wrap instead of leaving orphan slots.
- touched body text moved from 11–12 px to 12–13 px.

**Open (needs confirmation/design):**
- live "from X ETB" + "Choose a plan" CTA in the hero.
- plan cards vs rows; sticky mobile checkout bar.
- sticky table header and a mobile stacked-card table.
- cut comparison rows / move detail rows into an expander.
- "How many courses do you need?" helper and FAQ.
- live course count.
- sticky section menu.
- full typography/contrast audit.
**Evidence:** `docs/premium-proposal-audit.md`; `npm run build:pages -w apps/web`
succeeds; `out/premium.html` contains the new headline and steps markup.

---

## T-010 — Payment ledger improvements

**Status:** todo — audit done in T-006.
Need a design + schema before code:
- `Payment` ledger with one row per verified transfer, never edited.
- partial payment: show "150 of 199", top-up window, auto-activate on total.
- overpayment: activate at the real price, record excess, user chooses refund
  or credit.
- refund action with required reason, reviewer and timestamp.
- unmatched-payments queue keyed by transaction ID/amount/time.
- owner-configurable shortfall tolerance, never a code constant.
- price lock is already true (`amountEtb`/`amount` stored on the order).
- do not publish new refund wording until legal review; the current policy
  mentions crypto/USD while checkout is ETB.

---

## T-011 — Support improvements

**Status:** todo — audit done in T-007.
- email-to-ticket intake (app + bot already share tickets).
- optional category selector and pre-filled account/plan/order context.
- "Contact support" at every failure point (pending payment, locked download,
  failed delivery).
- canned bot answers for the top three issues.
- keep the published 3-business-day reply target; do not promise "fast".
- confirm whether replies are also emailed before claiming it.

---

## T-012 — Mobile premium parity

**Status:** todo — read `apps/mobile-expo/app/premium.tsx` and keep its claims,
prices and limits in step with the web page after T-009.

---

## T-013 — Hero price CTA

**Status:** todo — depends on T-009. Show the server's cheapest live price and a
button that selects the plans tab; never hard-code the number.

---

## T-014 — Comparison-table polish

**Status:** todo — sticky header, fewer decision rows, expandable details, and a
stacked-card layout below 600 px. Keep the server-derived numbers.

---

## T-015 — FAQ + course-count helper

**Status:** todo — content must match the published refund policy; course count
must come from the live `/courses` total.

---

## T-016 — Legibility pass

**Status:** todo — audit 10–11 px labels and low-contrast muted text across the
premium/compare surfaces; target 14 px body / 12 px captions and WCAG AA
contrast, without breaking dense admin tables.

---

## T-017 — Join gate should not re-offer joined chats

**Request.** "for the telegram bot links [if already some of them are connected
or joined it should not show them it should only show those which are not
connected or linked yet]."

**Root cause.** `membershipGate` and `recheckGate` checked every required link
but then passed the whole list to `sendGate`/`gateKeyboard`, so a reader who
had joined the channel was still shown "Join our channel".

**Fix.** `pendingGateLinks()` keeps only checks whose Telegram answer is not
`true`. `joined: null` (could not ask) stays visible so an API outage cannot
hide the last way in. Both the first prompt and the "Not yet" recheck use the
filtered list.

**Acceptance.** With channel joined and group not joined, only the group button
appears; an unverifiable link stays. Covered by a unit test.

**Status:** done (unit + typecheck + deployed in `9649a07`); live behaviour
depends on Telegram's `getChatMember` answer for the reader.
**Evidence:** `apps/api/src/common/bot-links.test.ts` → `test:bot-links` 5/5;
`npm run typecheck -w apps/api` passes; CI `46904963879` succeeded.

---

## T-018 — `/links` must hide joined chats

**Request.** "if still a problem fix it check the current situation and what
happened after". Confirmed still open: `sendBotLinks()` takes no `userId` and
lists every enabled Telegram link, so a reader who joined the channel is still
offered it.

**Acceptance.** A signed-in reader sees only Telegram links Telegram says they
are not in; unverifiable checks (`null`) stay visible; non-Telegram and
non-gated links are unchanged; a reader with no user id still gets the full
directory.

**Status:** done
**Evidence:** `sendBotLinks()` now takes an optional Telegram user id and filters
the enabled list through `pendingGateLinks()` after `membership()` per chat; the
`/links` command, the `links` callback button and `QUICK.links` all pass the
caller's id. Empty state reads “You are already in every channel and group this
bot links to. Nothing left to join.” `npm run test:bot-links -w apps/api` 5/5 and
`npm run typecheck -w apps/api` pass. Live `getChatMember` could not be exercised
locally because `TELEGRAM_BOT_TOKEN` is empty; a `null` answer deliberately stays
visible, so the deployed bot is the only place the join answer is known.

---

## T-019 — Admin user 360 profile

**Request.** "the admin should now every thing about its user like if they are
premium or not when they joined, do they have subscription, or have they bought
a single courses, how they acquired the premium service if they do how many
time they bought it, their complete history".

**Acceptance.** `GET /admin/users/:id` returns, for one user only: account and
status, Premium state + expiry + source, every subscription with amount/rail/
reviewer/reason, every course order and course access grant, redemptions,
counts (downloads, reviews, lists, certificates, tickets, sessions), and a
reverse-chronological history. No platform-wide 100-row cap.

**Status:** done
**Evidence:** `GET /api/admin/users/:id` returned `HTTP 200` on two real
accounts. Rovo: Premium active, source `Redeem code MU4FL7NF58`, 1 subscription,
1 redemption, 2 sessions, history present. sadam: Free, 16 subscriptions (1
pending), correct counts and history. Response is 3.6 KB for the sparse account
and grows with the user's own relations, not a platform-wide 100-row list.
`npm run typecheck -w apps/api` and `-w apps/web` pass; `npm run build -w apps/api`
passes.

---

## T-020 — Admin moderation actions

**Request.** "if there is some problem he can restrict their premium access, or
revert, or suspend the account, or ban".

**Acceptance.** Revoke/restore Premium, suspend/restore account, ban/unban,
each requiring a reason, writing reviewer + timestamp, recorded in the admin
audit log, and enforced on the next request (banned/suspended cannot open a
session or use an existing token; sessions deactivated on ban/suspend).

**Status:** done
**Evidence:** Against a temporary test user, all six endpoints returned
`HTTP 201` in order: `premium/revoke`, `premium/restore`, `suspend`,
`restore-suspension`, `ban`, `unban`; the final profile showed all 7 history
events (account created + six actions). A suspended user's existing token
returned `HTTP 401`; after lifting the suspension the old token still returned
`401` because sessions are ended (expected — a fresh sign-in is required). Test
user, its sessions and its audit rows were deleted afterwards. A focused check
with two grants on one course confirmed that revoking Premium stops the
plan-derived `subscription` grant but leaves a paid `extra_download` grant
active. `npm run test:guard -w apps/api` 11/11 (includes banned/suspended token
tests), API typecheck and build pass. The first attempt hit the 12-hour
recent-login rule (`403`), which is the intended safety check; verification
continued with a fresh session.

---

## T-021 — Redesigned admin user detail UI

**Request.** "it should present everything to the admin in beautiful and good
designed UI and layout".

**Acceptance.** The admin user page shows a status header (Premium, account
state), a summary strip, Premium/source card, subscriptions and purchases with
receipts in dialogs, history timeline, and the moderation actions; readable
contrast, responsive down to mobile, empty states, and no row-expanding payment
details.

**Status:** done
**Evidence:** Rendered against the live API in headless Chrome at 1440×900 and
390×844. Desktop `scrollWidth 1430 = clientWidth 1430`; mobile
`scrollWidth 390 = clientWidth 390` — no horizontal overflow. Real data shown
for sadam: account banner, state/premium badges, six summary tiles, Premium
source card, tabs (Purchases 16 / Course access 0 / Activity 17 / Support 0),
payment table (amount, status, reviewer, date), Account and Sessions cards.
Receipt opens in a dialog (never expands the row) with amount, rail, status,
submitted/reviewed timestamps, reviewer, reference, paid period and gateway
metadata; pending rows say “Requested amount — this payment is not settled”
instead of claiming payment. The moderation dialog requires a reason and shows
the consequence before confirming. Users list renders Premium/Staff/
Suspended/Banned/Free badges plus the “Any state” filter. `npm run typecheck
-w apps/web`, `npm run build:pages -w apps/web` and `npm run typecheck -w
apps/api` pass.

---

## Standing constraints (apply to every task)

- ETB primary; no streaming, USD, fake discount or unsupported perk claims.
- Locked readers see names, sizes and ZIP manifests, never download IDs/links.
- Admin payment details open in a dialog; payments use separate tabs.
- Every payment exposes real amount, rail, timestamp, reviewer, reason and
  gateway metadata.
- Hands off `apps/mobile-expo/app/(tabs)/lists.tsx`,
  `apps/mobile-expo/lib/api.ts`, `.github/workflows/build-android-selfhosted.yml`
  unless the user says otherwise.
- No commit/push/deploy without confirmation.

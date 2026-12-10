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

---

## T-022 — Replace every leaked Telegram handle/link burned into course images

**Request.** Covers imported from other channels carry that channel's handle
(`@LearnPython3`, `@JavaScript_Trainings`, `@SQL_Databases`, `@Learn_Solidworks`,
`@Autocad_Explained`, …) or a plain `t.me/...` link. The user listed only some
examples; the guard must catch **any** leaked Telegram handle or link, not a
fixed list, and replace it with ours (`@syncourse1` from
`TELEGRAM_CHANNEL_URL`). The `https://t.me/syncourse1` / `@syncourse` strings
are the **replacement target**, not text observed in the banners. This must
also apply to future uploads and imports, not just a one-time cleanup.

**Acceptance.**
1. An image with any `@handle` (5–32 chars) or `t.me`/`telegram.me`/
   `telegram.dog` link that is not our channel is repainted to show
   `@syncourse1`; our own handle is left alone.
2. Detection tolerates OCR noise (`@LlearnPython3`, `@Machinel Learning
   Courses`) and rejects false positives (lone `@`, `/ @a \`,
   `lwiisle@igi)`, code decorators such as `@api_view(['GET'`).
3. Runs on every upload (`CloudinaryService.uploadBuffer` /
   `sanitizeRemoteUrl`) and on the scheduled/backfill scan
   (`scanCourseCovers`), so new and existing covers are both covered.
4. Clean images are returned byte-identical; failures degrade to the original
   image rather than blocking an upload.
5. Verified by tests and by re-OCRing real covers after the backfill.

**Status:** done

**Implementation.**
- `apps/api/src/cloudinary/telegram-text-guard.ts` OCRs the image with a
  bundled `tesseract.js` v6 model (`apps/api/assets/tessdata/eng.traineddata.gz`),
  finds handle/link spans, and paints our handle in their place using the
  embedded glyph outlines in `handle-glyphs.ts`.
- `apps/api/src/cloudinary/channel.ts` is the single source of truth for what
  "ours" means (`DEFAULT_CHANNEL_URL`, `channelUsername`, `channelHandle`,
  `isOurHandle`).
- `CloudinaryService.uploadBuffer` / `sanitizeRemoteUrl` run the guard on every
  upload; `AdminService.scanCourseCovers` is the backfill/cron scan.
- Detection is liberal, repaint is guarded: code-keyword lines, decorators,
  standalone-`@` code fragments, mid-line bare handles on busy backgrounds and
  weak spans are rejected; tight-box ring sampling and a max paint width keep
  the brush off neighbouring text.

**Evidence.**
- `npm run test:handles -w apps/api` → 10/10 pass (includes OCR-noise,
  decorator, `@tasets`, own-handle and second-link cases).
- `npm run test:qr -w apps/api` → 5/5 pass.
- `npm run typecheck -w apps/api` → clean.
- Backfill of all 117 covers: 26 changed (25 handles, 2 QR codes on `028.jpg`
  and `029.jpg`); painted files and verification in `/tmp/opencode/painted2`;
  0 remaining leaks after re-OCR.
- 26 course `thumbnailUrl`s updated in production via Cloudinary
  (`/tmp/opencode/rebackfill-log.json`).
- Live check of all 26 channel posts (`t.me/syncourse1/<id>` → `og:image`):
  guard re-run on each downloaded photo returns 0 leaks after the own-handle
  fuzzy fix (T-027).

---

## T-023 — Replace leaked Telegram QR codes on covers

**Request.** "Also in 028.jpg there is a green QR code, it is not ours" —
replace a burned-in QR that is not ours, even when it is not a text handle.

**Acceptance.** Any QR that decodes to a Telegram link other than ours is
covered with our own QR; non-Telegram QRs are left alone; the QR guard runs on
every sanitize.

**Status:** done

**Implementation.** `apps/api/src/cloudinary/image-sanitizer.ts` scans the full
image and four overlapping quadrants, maps boxes back to original coordinates,
decodes with `jsQR`, and paints our QR when the payload is a foreign Telegram
link. Ours is left untouched; unrelated QRs (e.g. a generic URL) are kept.

**Evidence.** `npm run test:qr -w apps/api` → 5/5 pass. `028.jpg` green QR
(`https://t.me/Artificial_Intelligence_COM`) and `029.jpg`
(`https://t.me/The_Coding_Space`) replaced; re-check finds only
`https://t.me/syncourse1`. A non-Telegram QR on
`css-and-javascript-library-integration` is left intact.

---

## T-024 — Harden the image guard against false positives

**Request.** Replacement must not repaint code or ordinary text; only
Telegram handles/links. Heuristics may be relaxed where they cause false
positives, or replaced with a better method.

**Acceptance.** Real covers keep their code/banner text; noisy OCR such as
`from sklearn import datasets` is not repainted; no legitimate handle is missed.

**Status:** done

**Implementation.** Added `looksLikeCode` line rejection, standalone-`@` code
rejection (e.g. `from sklear @ tasets`), line-start/line-end trust rules, a
strong-marker filter (handles with `_` or explicit `t.me` links), a
background-variance guard (`WEAK_HANDLE_MAX_SD = 30`), tighter ring sampling
with 2–8px margin, and a `0.8` max paint-width factor. `detectLeakedHandles`
applies the same background filter so dry runs match painting.

**Evidence.** `@tasets` on `028.jpg` no longer repainted while
`from sklearn import datasets` stays readable; test suite 10/10; visual
inspection of `025.jpg`, `028.jpg`, `032.jpg`.

---

## T-025 — Update Telegram post images when a cover changes

**Request.** "when you change the cover also update the images of the telegram
posts."

**Acceptance.** Every Telegram channel/group post whose course cover changed is
updated to the new image; unchanged posts cost no Telegram call.

**Status:** done

**Implementation.** `TelegramService.channelHash` now includes the image URL;
`editChannelPost` takes the image and calls `editMessageMedia` for photo posts,
falling back to a caption edit. All call sites updated.

**Evidence.** `tmp-update-tg-media.ts` (temporary, not committed) updated 26
channel posts and 8 group posts; final pass reported
`done channel 1 group 0 failed 0` after earlier runs covered the rest.
`channelPostHash`/`groupPostHash` written so the cron is idempotent. Live
`og:image` check of all 26 posts confirms the new media.

---

## T-026 — Clean leaked handles from course banners

**Request.** The same replacement must apply to banner images, not only cover
thumbnails.

**Acceptance.** All Cloudinary-hosted course `bannerUrl`s are scanned; any leak
is replaced and the banner URL updated.

**Status:** done

**Implementation.** Pulled all 13 distinct banners, ran `sanitizeImage`, and
re-uploaded changed ones.

**Evidence.** `/tmp/opencode/banner-scan.json`: 13 scanned, 1 changed
(`applied-ai-getting-started-with-hugging-face-transformers`,
`@Machine_Learning_Courses`). New banner:
`https://res.cloudinary.com/ebmwfu39/image/upload/v1796320617/covers/npol6sxhx8zvmi343a5p.jpg`.
Its Telegram post image was updated too.

---

## T-027 — Treat OCR noise on our own painted handle as ours

**Request (implicit).** A cleaned cover must not be repainted forever because
OCR misreads our handle.

**Acceptance.** `@syncourse1` misread as `@Asyncoursel`/`@syncourseI` is not
flagged; a genuinely different channel such as `@syncoursemusic` still is.

**Status:** done

**Implementation.** `isOurHandle` now compares against our handle with a
Levenshtein distance ≤ 2 (normalised alphanumerics), instead of an exact/common
prefix match.

**Evidence.** Added cases to `telegram-text-guard.test.ts`
(`@Asyncoursel`, `@Syncourse_l` → ours; `@syncoursemusic`, `@syncoursefan` →
leak). `npm run test:handles -w apps/api` → 10/10 pass. The live
`css-and-javascript-library-integration` photo, which previously re-flagged
`@Asyncoursel`, now yields `detectLeakedHandles → []`.

---

## T-028 — Catch every leaked handle/QR, including corner, blended and resource images

**Request.** "you said one but there are a bunch of them mostly those that do
not have qr code and the channel link is on the right bottom side but also
other even those with qr codes and those other with color blending … and the
scanner that fix this should be automatic and automated without human
intervention, and also consider checking the resources images specially and
their note and description in case they contain tg links."

**Root cause.** The guard OCRed one grayscale+normalise copy of the whole
image. That preprocessing erases white-on-green/blue banner text, and small
corner handles are too small at full-cover scale. The scan also only looked at
recent rows, so old resources were never revisited; text fields were not
checked at all.

**Acceptance.**
1. Handles in a bottom/right corner, on coloured or busy backgrounds, and on
   resource images are detected and repainted.
2. Resource `title`/`summary`/`bodyMd` and course `description`/`prerequisites`
   that contain foreign `t.me` links or `@handles` point at our channel instead.
3. Clean images/text are untouched; code blocks, emails and decorators survive.
4. The scheduled scan revisits the whole catalogue automatically, not only
   items edited in the last two weeks.

**Status:** done (superseded for bare corner handles by T-030)

**Follow-up.** The full-sweep `0 cleaned` result below was a false negative for
handles whose `@` OCR drops (`earn_Solidworks`); T-030 adds binarised corner
passes and bare-name recovery.

**Verification.** The guard and scan code are committed as `5940be0` and live
on the API. A manual production recent-window run (`media-guard` run
`47280261160`, 3m17s) returned `{"scanned":6,"cleaned":0,"failed":0}` — the
freshly cleaned images are idempotent. The first full-catalogue run
(`47286422154`) exposed a pagination bug: `call_api` echoed `scan: …` to
stdout, which polluted the captured JSON and made every sweep stop after page
one. Fixed in `1fad0a9` (diagnostic to stderr, defensive last-line parse, fail
loudly when a page fails twice). The rerun `47287150239` completed successfully:
**40 pages, 142 images scanned** (117 courses + 25 resources), **0 cleaned,
0 failed, 0 text changes**, stopping at offset 117. The whole catalogue was
revisited with no residual leak.

**Evidence.**
- `telegram-text-clean.ts` + 5/5 text tests.
- `scanCourseCovers` pages with `offset`, scans resource and course text, and
  orders by `id asc` so an update mid-sweep cannot skip a row. Text fields are
  read in full every run (the regex is cheap), not only the recent window.
- `.github/workflows/qr-guard.yml` (`media-guard`) runs every 6 hours for recent
  rows and a weekly full paged sweep. Pages are 3 items because one request can
  inspect a thumbnail, a banner and a resource cover (up to 9 OCR passes); each
  request has 20s per image and the job 350 minutes. YAML validated.
- Multi-pass OCR reads the whole cover in plain and grey, a full-width bottom
  strip (plain/grey/inverted), bottom-left/right half crops at a higher scale,
  and a right band. This recovered handles the old single grey pass missed,
  including `@The_Coding_Space` on `029.jpg`, `@SQL_Databases`,
  `@Learn_Solidworks` and `@LinuxMastery`.
- Paint box extends to the edge when OCR clips a handle's tail
  (`@Autocad_Expla` → `@Autocad_Explained`), absorbs a tightly-glued tail word,
  bleeds slightly left so the original `@` is covered, and is clamped to the
  canvas. Verified on `083.jpg`, `060.jpg`, `027.jpg`.
- A separated `@` followed by an all-lowercase word is no longer painted
  (`007.jpg`'s Python shirt logo read as `@ python`); underscores, digits and
  CamelCase still pass. `007.jpg` now stays clean.
- Our own painted handle is recognised even when OCR splits it
  (`@syncou` + `rsel`): the assembled name is re-checked after continuation
  absorption. Without this, `025.jpg` was repainted on every scan.
- **Covers:** re-scanned all 117 stored originals: **34 changed, 0 errors**
  (`/tmp/opencode/final-all-*.jsonl`). Includes `012`, `015`, `019`–`032`,
  `046`, `059`–`061`, `064`, `069`, `070`, `073`, `074`, `078`–`080`, `083`,
  `090`, `093`, `095`, `096`, `101`. `028`/`029` also had foreign QRs.
- **Banners:** 13 scanned, 1 changed — `003.jpg`
  (`applied-ai-getting-started-with-hugging-face-transformers`,
  `@Machine_Learning_Courses`).
- **Resources:** all 25 resource cover images scanned: **0 changed, 0 errors**
  (already clean; originals carry no foreign handle/QR).
- **Text:** `tmp-scan-text.ts` dry run over every resource (`title`, `summary`,
  `bodyMd`) and course (`title`, `description`, `prerequisites`): **0 changes**
  (the one foreign `t.me` link found earlier is already sanitized in the DB).
- **Idempotency:** all 35 finalized images re-OCRed; 35/35 pass (no residual
  handle or QR). Resource/lecturer/organization profile scans: 0 changed;
  organization 10/10, lecturer 12/35 before the report-only scan was stopped.
- **Upload:** 35/35 uploaded to Cloudinary and the DB updated
  (`tmp-upload-images.ts`, 0 skipped, 0 failed).
- `npm run test:handles` 10/10, `test:qr` 5/5, `test:text-clean` 5/5;
  `npm run typecheck -w apps/api` and `npm run build -w apps/api` pass.
- Telegram post media refresh: completed and verified in T-029 (33 posts
  edited + 1 already current, 0 failures).

---

## T-029 — Refresh the 34 changed course posts on Telegram

**Request.** "when you change the cover also update the images of the telegram
posts."

**Acceptance.** Each of the 34 courses whose thumbnail/banner changed has its
channel and group photo edited in place to the new image; unchanged posts cost
no Telegram call; live `og:image` shows no leaked handle/QR.

**Status:** done

**Deployment.** Commit `5940be0` is pushed to `main`; Vercel production
deployment `dpl_8ZYts6gf73CqcD6xQtjA6iU7rct6` is Ready and aliased to
`syncourse-api.vercel.app`. The API has `editMessageMedia` for photo posts, and
the post hash now includes the image URL.

**Evidence.**
- `channel-sync` run `47278643658`:
  `{"checked":30,"updated":29,"skipped":1,"failed":0}`.
- The 4 rows with the oldest `updatedAt`
  (`develop-ml-models-with-python-and-t-sql`,
  `prompting-with-agentic-techniques`,
  `advanced-geospatial-data-analytics-in-python`,
  `numpy-essential-training-1-foundations-of-numpy`) were bumped to `now()`;
  run `47278979089` then returned
  `{"checked":10,"updated":4,"skipped":6,"failed":0}`.
- All 34 live channel posts were fetched from `t.me/syncourse1/<id>` and each
  `og:image` compared to the DB image with a 64-bit dHash (Hamming 4–11): all
  match the cleaned source. 33 previews also passed the OCR/QR guard directly.
  The one flag, `solidworks-advanced-engineering-drawings` (message 65), is the
  320×180 preview merging our painted `@syncourse1` with the adjacent
  "Drawing View3" text (`@DrawinoViaw`); the full 1200×675 source re-checks
  clean (`[]`) and the crop shows only our handle.
- Web: `syncourse-web.vercel.app` and `syncourse.pages.dev` both serve the new
  `028` image id `mqnrstgrxbeeypyuxzzh` on the live course page.
- No post failed; the one skipped post was already current.

---

## T-030 — Catch corner handles that OCR reads without the `@`

**Request.** "still those have telegram handle or link on them specialy those
who do not have qr and it is mostly at teh right bottom" — with nine screenshots
of current AutoCAD/SolidWorks course covers that still show
`@Autocad_Explained` / `@Learn_Solidworks`.

**Root cause.** The T-028 sweep returned `0 cleaned` as a false negative. On
these covers Tesseract drops the `@` and often the first letter, reading
`earn_Solidworks` / `_earn_Solidworks`, and the guard only accepted tokens with
`@` or `t.me`. The remaining passes also used plain/grey/invert, which merge a
solid black handle into dark artwork (bike tubes, red renders) or a green
background.

**Acceptance.**
1. The nine reported covers (`migrating-from-autocad-to-microstation`,
   `solidworks-2020-essential-training`,
   `autocad-facilities-management-returning-to-the-workplace`,
   `autocad-electrical-essential-training`, `solidworks-tools-suite`,
   `autocad-2020-essential-training`, `solidworks-2024-essential-training`,
   `solidworks-modeling-a-bicycle`, `learning-mastercam-for-solidworks`) no
   longer show a foreign handle, both in the DB image and on the live web page
   and Telegram post.
2. A bare `Name_Name` read (no `@`) is repainted, with the paint box reaching
   left over the missing `@`/first letter.
3. Ordinary snake_case text/code is not repainted.
4. A second scan of the repainted image finds nothing (idempotent).
5. The full catalogue is rescanned and every remaining leak is fixed.

**Status:** done

**Implementation.**
- `ocrJobs` now runs two binarised bottom-corner crops on every image, before
  the slower full/strip passes: `threshold(10)` for solid black text (works on
  black-on-black bike tubes) and `threshold(200).negate()` for white-on-dark.
- `handleSpansFromLine` recovers a bare `Name_Name` token when OCR dropped the
  `@`; it requires an underscore plus a capital/digit, rejects code lines and
  decorators, and records `bleedLeft` so the paint box covers the missing `@`
  and first letter.
- `spanTightBox`/`detectLeakedHandles` honour `bleedLeft`.

**Evidence (local).**
- Raw Tesseract on the nine covers before the fix: `earn_Solidworks`,
  `_earn_Solidworks`, `@L r`, empty.
- With the new corner pass, `detectLeakedHandles({thorough:true})` returns the
  handle on all nine; `15-solidworks-advanced-engineering-drawings` (already
  ours) returns `[]`.
- Repainted all nine local copies and re-scanned each: every one
  `changed: true`, the old handle is gone (`after: []`), and a second repaint
  is a no-op (`idempotent: true`):
  `01-autocad-2020-essential-training`, `05-autocad-electrical-essential-training`,
  `06-autocad-facilities-management-returning-to-the-workplace`,
  `08-learning-mastercam-for-solidworks`,
  `10-migrating-from-autocad-to-microstation`,
  `12-solidworks-2020-essential-training`,
  `13-solidworks-2024-essential-training`,
  `17-solidworks-modeling-a-bicycle`, `20-solidworks-tools-suite`.
  Outputs and corner crops are in `/tmp/opencode/repainted/`.
- `test:handles` 13/13 (adds bare-name unit cases and a drawn-without-`@`
  repaint case), `test:qr` 5/5, `test:text-clean` 5/5; API typecheck passes.

**Deployment blocker found and fixed.** The first post-fix production scan still
returned `cleaned: 0`; Vercel logs showed
`ENOENT …/node_modules/tesseract.js-core/tesseract-core-simd.wasm`. Tesseract's
Emscripten loader reads the sibling `.wasm` through `__dirname`, which Node's
file tracer cannot see, so the deployment shipped the JS core without the
binary. `telegram-text-guard.ts` now calls `require.resolve` on the SIMD and
non-SIMD `.wasm` files (literal paths, so the tracer includes them).
`vercel build --prod` now emits
`.vercel/output/functions/index.func/node_modules/tesseract.js-core/tesseract-core-simd.wasm`
(3.4 MB) and the tessdata model at
`apps/api/assets/tessdata/eng.traineddata.gz`.

**Deployment.** Commit `c1a3014` is pushed to `main`; Vercel production
deployment `dpl_4Du3cmEH1wvYX7Yogw7KNDVWpbBb` is Ready and aliased to
`syncourse-api.vercel.app`.

**Production sweep.** `qr-guard` run `47393461167` (full, limit 3, since 3650
days) reached the end of the catalogue. Every page reported `failed: 0`; the
last page returned `{"scanned":0,…}`. It cleaned 10 covers (the nine reported
plus two more: `solidworks-simulation-for-finite-element-analysis` and
`autocad-developing-a-prefab-unit`). The targeted run `47392921179` had already
cleaned `solidworks-modeling-a-bicycle`, so all eleven now point at new
Cloudinary URLs.

**Post-sweep verification.**
- Re-downloaded the eleven DB thumbnails from Cloudinary and ran
  `detectLeakedHandles({thorough:true})` on each: all returned `hits: []`
  (`/tmp/opencode/verify-live.log`).
- `channel-sync` run `47398918498`:
  `{"checked":30,"posted":0,"updated":11,"skipped":19,"failed":0,"errors":[]}`.
  Every refreshed post was accepted by Telegram.
- Fetched the public post photos for message IDs 130, 116, 105, 104, 99, 55,
  53, 52 and 48 from `t.me/syncourse1/<id>`: all nine show `@syncourse1` in the
  bottom-right corner and no foreign handle (`/tmp/opencode/tg-contact.jpg`).
- `https://syncourse-api.vercel.app/api/courses/solidworks-modeling-a-bicycle`
  returns the cleaned URL
  `…/v1796407197/covers/kltopt5x4ujcnupe6lrs.jpg`; the live course page renders
  `course.bannerUrl || course.thumbnailUrl` from that API response.


**Known follow-up (not part of this task).** The Cloudflare Pages build
(`syncourse.pages.dev`) is a static export deployed manually by
`apps/web/deploy-pages.sh`, so its `og:image` meta still points at the
pre-clean image until the web app is rebuilt and redeployed. The visible cover
on the page is current because it comes from the API at runtime.

---

## T-031 — Rebuild and redeploy the Cloudflare Pages bundle

**Request.** "rebuild and redeploy the Pages bundle to refresh link previews."

**Context.** `syncourse.pages.dev` is a static export: `og:image` is baked at
build time, so the cleaned covers only appear in previews after a rebuild.

**Acceptance.**
1. A new Pages deployment is built from the current `main`.
2. Every reported course page returns its cleaned Cloudinary cover in
   `og:image`.
3. The Vercel web mirror (`syncourse-web.vercel.app`) matches.

**Status:** done

**Credentials note.** No `CLOUDFLARE_API_TOKEN` / `CLOUDFLARE_ACCOUNT_ID` is
configured locally and the wrangler OAuth token expired on 2026-10-20, so a
manual `wrangler pages deploy` cannot run from this shell. The Pages project is
wired to the repository, so a push to `main` is the deploy trigger.

**Evidence.**
- Push `0874481` (19:26 UTC) triggered the repository's Pages build; the
  sibling `syncourse-web` Vercel deployment `dae7jwi98` went Ready in 48s.
- The Pages HTML `etag` for the course page changed from
  `c0322b048a62b2fbd83345215669fa05` (before the build) to
  `61e5790abb78aba452c4fee446f30760` (after), so a new bundle is live.
- All nine course pages on `https://syncourse.pages.dev` now return a cleaned
  Cloudinary cover in `og:image`:
  `plcrhhcpld65taixilge`, `ae8silfzdzy1jb6btlmw`,
  `wb5aouncphfitctitalf`, `q6ceh8nq0y8akbuytcze`,
  `qgqiqdo7vnku514wyu6q`, `uyr5172hagtaxhoh7f32`,
  `brqzaimjt6a0tdrclfr7`, `kltopt5x4ujcnupe6lrs`,
  `phlko4pgsokhyljkm9s0`.
- `https://syncourse-web.vercel.app/courses/solidworks-modeling-a-bicycle`
  returns the same cleaned image, so both public origins agree.

---

## T-032 — A standalone "Full description" post must extend the open course

**Request.** "the system is doing good except here when the description is on
its own in a new line it treats it as a note" — with source posts
`https://t.me/c/4340808889/994/2504` and
`https://t.me/c/4340808889/994/2512`.

**Reproduction (production DB).** Message 2507 opens a course draft
`cmx9vc8zr0000yk51th3a51sj` (`Building Tools with Python`). Message 2508 posts
`📝 Full description` followed by the real prose. The watcher ignores it as an
announcement, so `observeStandalone` creates resource draft
`cmx9vc9g00001yk51msojmc1t` titled `Full description`. ZIPs 2509 and 2510 then
join that resource instead of the course.

**Acceptance.**
1. A text-only post whose label line is `Full description`, `Description`,
   `Course description`, `Long/Complete/Extended description`, with optional
   emoji/`#` decoration and an optional inline `: body`, is attached to the
   newest open **course** draft in the same chat/topic within the 12-hour
   collect window.
2. The course draft's description becomes the longer prose body; the message ID
   is recorded so following ZIPs attach to the course, not to a note.
3. A label such as `Description of the course` (prose title, not a label) and
   any post with a body under 40 characters still fall through to the normal
   standalone path.
4. The review card is edited in place, not duplicated.
5. Redelivery of the same message does not attach it twice.
6. Pure rules are unit-tested; the API typechecks.

**Status:** done

**Implementation.**
- `descriptionContinuation()` in `apps/api/src/telegram-ingest/draft-fields.ts`
  recognises `Full/Long/Complete/Extended/Course description` and bare
  `Description`, with optional `📝`/`#`/`**` decoration and an optional inline
  `: body`. It requires a body of at least 40 characters and rejects
  `Description of …` titles.
- `IngestDraftService.observeDescriptionContinuation()` in
  `draft.service.ts` runs after `observeAnnouncement` returns `ignored` and
  before `observeStandalone`. It selects the newest non-resource draft in the
  same chat/topic within the 12-hour window, replaces the description only when
  the new body is longer, records the message ID, adds the `description`
  signal and raises confidence to 0.8.
- New `field` action on `ObserveResult`; the Telegram caller edits the existing
  review card for it alongside `file`/`image`.

**Verification.**
- `npx tsx src/telegram-ingest/draft-fields.test.ts` → **113 checks passed**,
  including label variants, inline bodies, `#description`, a trailing full
  stop, short bodies, `Description of …`, and boilerplate removal.
- `npx tsx src/telegram-ingest/draft-parser.test.ts` → 46 assertions;
  `parser.test.ts` → 38 assertions.
- `npx tsc --noEmit -p tsconfig.json` → clean.
- Replayed the real production payloads through `IngestDraftService.observe`
  with an in-memory Prisma (`/tmp/opencode/t032-harness.ts`):
  - message 2508 now returns `field` on course
    `cmx9vc8zr0000yk51th3a51sj`, sets its description to the 753-character
    prose, records 2508, and creates **no** resource draft;
  - ZIP 2509 then returns `file` on the same course; the course holds the ZIP
    and no resource draft exists;
  - a newer unrelated note does not steal the description;
  - with no open course the post falls through to the old path and the note is
    untouched;
  - redelivery records message 2508 exactly once, and the payload carries
    `cardMessageId` so the caller edits the existing card.

**Production data repair (confirmed by the user).**
- Backed up both rows to `/tmp/opencode/t032-backup.json` before writing.
- Course `cmx9vc8zr0000yk51th3a51sj` now has messages `2507,2508,2509,2510`,
  the 753-character prose, both ZIPs, confidence `0.8` and signals
  `taught-by,hours,description,merged-description`.
- Note `cmx9vc9g00001yk51msojmc1t` is `discarded` and marked
  `merged-into-course`, so it can no longer receive ZIPs.
- The two Telegram review cards were refreshed: course card 2511 now shows
  `2 files · 220 MB · 80%` and the Publish/Discard buttons; note card 2512 was
  replaced with a "merged into the course draft" notice and its buttons were
  removed (Bot API `editMessageText` returned `ok` for both).

**Deployment.**
- Commit `6635e69` pushed to `main` at 07:03 UTC.
- Vercel production deployment `dpl_64Mi8hGfrupXeR5KmxUiBB3q7n6L`
  (`https://syncourse-9qxtpbmvw-hayredins-projects.vercel.app`) is Ready and
  aliased to `https://syncourse-api.vercel.app`.
- `GET https://syncourse-api.vercel.app/api/health` → HTTP 200
  `{"status":"ok","service":"syncourse-api","database":"ok",...}`.

**Publish (confirmed by the user).**
- Published through the bot's own `dr:ok` callback with a fake Telegram webhook
  update (secret from the production env), using staff Telegram ID `2078574296`.
  The endpoint returned `HTTP 200 {"ok":true}`.
- Draft `cmx9vc8zr0000yk51th3a51sj` is `approved` and points at course
  `cmx9wtwqh00035bb8eefpmdip`; slug `building-tools-with-python`, description
  753 characters, `publishedAt` `2026-12-05T03:44:21Z`, not deleted.
- `GET https://syncourse-api.vercel.app/api/courses/building-tools-with-python`
  → HTTP 200 with the correct title, the 753-character description and the
  Cloudinary cover.
- `GET https://syncourse-web.vercel.app/courses/building-tools-with-python`
  → HTTP 200; `<title>Building Tools with Python — Syncourse</title>`,
  matching `og:title`/`og:description`/`og:image`.
- Locked access is correct: `access: { canDownload: false, reason: 'locked' }`.
  The two `telegramFiles` entries expose module titles, sizes `143.285` MB and
  `76.577` MB, and the 24-entry ZIP manifest, with `id` and `fileName` null.
- Both `TelegramCourseLink` rows are scanned and vaulted:
  `Building Tools with Python.zip` → `scan=cleaned`, vaulted
  `2026-12-05 04:28:05Z`, manifest present; `Ex_Files_Building_Tools_Python.zip`
  → `scan=clean`, vaulted `2026-12-05 04:26:07Z`, manifest present.
- Push `edd2098` (07:04 UTC) triggered the repository's Pages build.
  `https://syncourse.pages.dev/courses/building-tools-with-python` now returns
  **HTTP 200** (was 404) with `etag: "e35fea86d9175ec14be05030787a0412"` (the
  pre-publish bundle was `b04179e3…`).
- The static HTML carries
  `<title>Building Tools with Python — Syncourse</title>`, the matching
  `og:title`, the 753-character `og:description` and the cleaned Cloudinary
  cover in `og:image`.
- Rendered in headless Chromium, the Pages course page shows both module names
  (`Building Tools with Python`, `Ex Files Building Tools Python`), the
  `143 MB` / `77 MB` sizes, and the manifest summaries
  (`28 files · 151 MB · 14 video · 14 text`,
  `24 files · 77.8 MB · 10 code · 8 slides · 4 file · 2 PDF`), each marked
  `LOCKED`, with no `t.me` link and no per-file download href (only the
  app-level `/download` link).
- Channel announcement posted through the bot's own `/channelpost
  building-tools-with-python` command (fake private-chat webhook update from
  staff ID `2078574296`) → `HTTP 200 {"ok":true}`. `Course.channelMessageId`
  is `155`, `channelPostKind` `photo`, `channelAnnouncedAt`
  `2026-12-05 04:28:35Z`; `https://t.me/syncourse1/155` is the new post.
  The public preview shows "Please open Telegram to view this post" because
  the channel restricts media previews, so the DB row plus the live post id
  are the evidence.

---

## T-033 — Vercel Hobby Fluid Active CPU is at 75%

**Request.** "does this affect my future work or just i should not deploy any
more project to preserve my old ones … what issue it may cause and how it may
affect syncourse in the future" — with Vercel's notice that the free team
`hayredins-projects` has used 75% of the included 4 CPU-hours for Fluid Active
CPU.

**Risk.** The allowance is shared by every project on the team. At 100% Vercel
can pause production deployments (`503 DEPLOYMENT_PAUSED`), which would stop the
Telegram webhook, the API and the Vercel web mirror. Cloudflare Pages would keep
serving static HTML, but its API calls would fail. Data in Postgres, Cloudinary
and the Telegram vault is not deleted.

**Likely driver (not yet measured).** The API is woken by GitHub Actions every
5 minutes (`telegram-scan`), every 10 minutes (`content-guard`, four passes),
every 30 minutes (`channel-sync`) and hourly (`content-guard-large`); the guard
unpacks/scans ZIPs and the QR guard does image work, all inside Vercel Functions.

**Acceptance.**
1. `vercel billing usage --since 30d --group-by project` (or the Usage page)
   identifies the project/route consuming the CPU.
2. A decision is recorded: throttle the crons, add CDN caching / move heavy
   scanning off Vercel, upgrade to Pro, or migrate the API.
3. If throttling is chosen, the workflows are changed and the next usage window
   shows the reduction.
4. No new active project is added to `hayredins-projects` until the decision is
   made.

**User decision (2026-12-05).** CPU-heavy projects that are not syncourse will
move to a separate Vercel account/team, so they no longer share this team's
quota. Usage is per team, so a genuinely separate team does get its own 4-hour
Hobby allowance. This removes cross-project competition but does not raise
syncourse's own ceiling; splitting syncourse itself across teams to avoid the
cap would be limit circumvention under the fair-use guidelines.

**Team audit (2026-12-05).** `vercel projects ls` shows 18 projects on
`hayredins-projects`; only `syncourse-api` and `syncourse-web` were updated
recently (44/45 minutes). The others are 37–203 days old, so they are unlikely
to be the driver. The CLI cannot show per-project CPU on Hobby
(`vercel usage` returns 404; `vercel metrics` requires Observability Plus), so
the dashboard Usage page remains the only per-project view.

**Mitigation prepared locally (not pushed).**
- `telegram-scan`: every 5 → 10 minutes.
- `content-guard`: every 10 → 30 minutes (four passes per run unchanged).
- `channel-sync`: every 30 → 60 minutes.
- Approximate scheduled calls drop from ~28k to ~11k per month (~60% less).
- YAML parsed successfully; the diff is limited to the three workflow files.

**Status:** in-progress (account split decided; throttle prepared locally and
awaiting an explicit push; per-project CPU still unmeasured)

---

## T-034 — Bring the shipped mobile client (Flutter) to parity with the web

**Request.** "now finish t eh mobile parity with the web app the flutter one and
all feature we implment in the web should be there too in theweb app" and, when
asked which client is distributed: "what is the mobile app that is already
appear when downloding the apps if it is flutter do it if not expo isaid flutter
since i donto know shat we used".

**Which client ships.** `apps/mobile` (Flutter). `README.md` says it is the
native client whose platform folders are generated by
`.github/workflows/build-apps.yml`; `/download` serves its APK/Windows/Linux/
macOS assets from the rolling `app-latest` release. `apps/mobile-expo` remains
the zero-install/Expo path. Work therefore targets Flutter; Expo stays as-is.

**Scope — user-facing web behaviour added in the recent passes.**
1. Premium page uses tabs (Plans / Compare / Included), not one long column.
2. Comparison tables and plan metrics come from `/payments/course/pricing`;
   nothing is typed into the screen.
3. Pricing is server-authoritative: the app refetches before checkout and shows
   the amount the server actually charged, with a stale-price notice.
4. Course detail shows locked module titles, part counts, sizes and ZIP
   manifests, but never a download id/link.
5. Per-course purchase and the capped extra rental are offered on the course
   page, with the member price, 180-day ownership and the rolling 30-day caps.
6. Early-access courses say when they open instead of offering a purchase.
7. Claims match policy: no "answer fast"; support target is 3 business days.

**Acceptance.**
- `flutter analyze` reports no errors.
- Signed-out, free, premium, owned and quota-exhausted paths render without a
  crash; a locked course payload with `id: null` loads.
- No hard-coded plan price, member price, download cap or rental cap appears in
  the Flutter source.
- A locked course never renders a `t.me`/bot/downlink for a file.
- Premium tabs switch between Plans, Compare and Included.
- Evidence recorded here and in the final reply.

**Evidence (2026-12-07).**
- `cd apps/mobile && flutter analyze` → `54 issues found`, all info-level
  (`prefer_const_*`, `use_build_context_synchronously`, etc.); no errors and no
  warnings from the changed files.
- `cd apps/mobile && flutter test` → 10 tests passed:
  - `test/plan_status_test.dart` (3 existing tests).
  - `test/course_payload_test.dart` (new): a locked `telegramFiles[]` row with
    `id: null` parses, keeps its module title/manifest, and exposes no file name
    or chat handle; `earlyAccessUntil` parses.
  - `test/parity_smoke_test.dart` (new): renders the premium screen against a
    loopback fixture server and switches Plans → Compare → Included; renders a
    locked pack (module preview, no download action, no `t.me`), a
    quota-exhausted pass (rental + member price), an owned pack (Download all,
    no purchase panel) and an early-access free course (opening date, no
    purchase button).
- `cd apps/mobile && flutter build linux --debug` → `✓ Built
  build/linux/x64/debug/bundle/syncourse`.
- `npm run typecheck -w apps/web` → passed after the support-copy change.
- `grep` on `apps/mobile/lib/screens/premium_screen.dart` and
  `course_detail_screen.dart` finds no hard-coded plan/member price, download
  cap or rental cap; numeric copy now comes from `/payments/course/pricing` and
  is omitted when that call fails.
- `api.dart` gained a `baseUrl` seam (defaults to the compile-time `apiBase`)
  only so the widget tests can point at a loopback server.

**Changed for this task.**
- `apps/mobile/lib/screens/premium_screen.dart` — three tabs, server-driven
  comparison/plan cards, server-fresh checkout with a stale-price notice,
  dynamic benefit copy, truthful support wording.
- `apps/mobile/lib/screens/course_detail_screen.dart` — embedded + live access
  state, purchase/rental panel, locked module/manifest preview, reason-aware
  download sheet, lifecycle refresh on return from checkout.
- `apps/mobile/lib/models.dart` — nullable file id, `earlyAccessUntil`, embedded
  course `access`.
- `apps/mobile/lib/api.dart` — pricing/access/checkout/status methods and the
  test base URL seam.
- `apps/mobile/lib/screens/profile_screen.dart`, `apps/web/src/app/me/page.tsx` —
  support reply copy now says 3 business days.
- `apps/mobile/test/course_payload_test.dart`,
  `apps/mobile/test/parity_smoke_test.dart` — new.

**Status:** done

---

## T-035 — Commit, push, deploy and install T-034 on the phone

**Request.** "commit , push and deploy and install on my mobile phone".

**Acceptance.**
- T-034's files are committed on `main` and pushed to
  `github.com/Hayredin950/syncourse`.
- The web/API deployment on the push succeeds.
- `Build apps` publishes a new signed `syncourse-android.apk` with
  `version.json` bumped past 0.5.4+19.
- The APK installs over `et.syncourse.syncourse` on the connected phone
  (`SM A245F`, Android 16) and the app launches.
- Evidence recorded here.

**Evidence (2026-12-07).**
- Commit `4171b8e` `feat(mobile): bring Flutter premium and course access to
  web parity` pushed to `origin/main`; CI run `47758269111` passed.
- Vercel production: `syncourse-api` deployment `syncourse-4oo2xpygm` Ready
  (56s) and `syncourse-web` deployment `syncourse-5lvcoywjq` Ready (49s); both
  from the push. Cloudflare Pages is wired to the repository and rebuilt from
  the same push.
- `gh workflow run build-apps.yml --ref main` → run `47758487781` completed
  `success` (05:52:58Z).
- `https://github.com/Hayredin950/syncourse-downloads/releases/download/app-latest/version.json`
  now reports `version 0.5.5`, `build 20`,
  `sha256 ef5da7dc880c7ee16045ea52b98aefcd1bcf14cb61aea1517db98a4f49f51c51`.
- Downloaded `syncourse-android.apk` from the public mirror
  (76,343,614 bytes) and confirmed the same SHA-256 locally.
- `adb install -r -d` → `Success`. `dumpsys package et.syncourse.syncourse`
  shows `versionCode=20`, `versionName=0.5.5`, `lastUpdateTime 2026-12-07
  09:48:51`; the previous install was `19` / `0.5.4`.
- `am start` + `logcat` → `ActivityTaskManager: Displayed
  et.syncourse.syncourse/.MainActivity for user 0: +1s64ms`; the process stayed
  alive with no `FATAL EXCEPTION`. Screenshot capture is black because the
  phone's keyguard is up and the display is dozing; visual confirmation waits
  for the phone to be unlocked.

**Status:** done

---

## T-036 — Keep the project online past the Vercel free-tier pause (2026-12-08)

**Request.** "what should i do now what is my best choice now to make it strom
from stoping my prject in 24hr" with the Vercel email: free team
`hayredins-projects` used 100% of the included Fluid Active CPU (4 hours);
account pauses on December 08, 2026.

**Why it matters.** The shipped app compiles
`API_URL=https://syncourse-api.vercel.app` as its default (no `--dart-define`
in `.github/workflows/build-apps.yml`), and the web calls the same host. A
paused Vercel team therefore takes the API down for web, Flutter and Expo at
once.

**Diagnosis (2026-12-07).**
- Team plan is Hobby (`GET /v2/teams` → `plan: hobby`, `planIteration:
  legacy`); the usage endpoint returns `plan_upgrade_required`, so no
  per-project breakdown is available without Pro.
- The API runs `telegram-scan` every 10 minutes, `content-guard` every 30
  minutes, `channel-sync` hourly, `content-guard-large` hourly and `qr-guard`
  every 6 hours; each scheduled job calls a `*/cron` endpoint on the Vercel
  function (`telegram.controller.ts`, `admin.controller.ts`) that does
  Telegram I/O, DB work and sometimes `sharp` image work. Uploads also
  self-trigger `guard/scan/cron` via `pipeline.kick`.
- Pro is $20/month and includes a $20 usage credit; Fluid Active CPU is
  $0.128/hour, so the credit covers roughly 156 CPU-hours — about 39× the
  4-hour Hobby allowance. The current 4 hours would have cost about $0.51.

**Options and recommendation.**
1. **Upgrade to Pro now — recommended.** Only option that lifts the pause
   without touching the app, the API URL or the webhooks inside 24 hours.
2. Migrate the API to a cheaper fixed host (Railway/Fly, ~$5/month). Needs a
   new app release with a new API base, web env update, CORS and Tikur webhook
   update, plus keeping the Vercel API up until the new build is installed.
   Too much surface for a 24-hour deadline.
3. Reduce usage and hope the pause is not triggered. Not guaranteed: the
   monthly quota is already spent, and Hobby only unpauses after upgrading.

**Follow-up work to make Hobby viable again (after the pause is lifted).**
- Cut cron burn: `telegram-scan` 10 → 30/60 minutes, `content-guard` 30 → 60.
- Add `Cache-Control: public, s-maxage=…` on public GETs so the CDN answers
  repeat reads without function CPU.
- Decide whether the Vercel `syncourse-web` project (Next server) should be
  retired in favour of Cloudflare Pages, which already serves the site.
- Re-check usage after one month and downgrade to Hobby or keep Pro.

**Owner decision (2026-12-07).** No paid plan, no Oracle (card), no own-PC
hosting (the machine is shut down), and Render's idle cold start is not
acceptable as-is.

**Chosen free path.** Render Free (no credit card, Docker, 750 instance
hours/month) plus an external keep-warm ping every 5 minutes, so the free
instance never reaches its 15-minute idle spin-down. 744 running hours fit in
a 31-day month; the existing 10-minute Telegram scan is a second keep-warm
signal. Northflank and Koyeb both require a payment method; Cloudflare Workers
cannot run NestJS + Prisma without a rewrite.

**Prepared and verified.**
- `apps/api/Dockerfile` + `.dockerignore` build and boot outside Vercel:
  `docker run` → `/api/health` → `{"status":"ok","database":"ok"}`.
- `node dist/main.js` also boots from the repo with the 69 production env vars
  pulled from Vercel; Neon is reachable from outside Vercel.
- `/tmp/opencode/api-prod-clean.env` holds the unquoted production env for the
  Render dashboard (secrets; not committed).

**Remaining steps.** Push the Dockerfile; owner creates the Render account and
connects GitHub; create the free Docker web service; paste env; verify health;
add keep-warm ping; release app 0.5.6 with the Render URL; set the Pages env
and rebuild; update the `API_URL` in the five cron workflows; set
`TELEGRAM_WEBHOOK_URL`; update the Tikur merchant webhook if it points at
Vercel.

5. Deploy `dep-dcbo7glg1s2s73a6kv00` went live in 2 min; the public
   `https://syncourse-api-wqif.onrender.com/api/health` answers 200 in ~0.4 s
   with `{"status":"ok","service":"syncourse-api","database":"ok"}`, and
   `/api/courses?limit=2` returns the real catalogue (`total: 120`) and
   `/api/payments/plans` the ETB prices.
6. Telegram: Render's boot had registered the new webhook, but the still-live
   Vercel deployment re-registered the old one (both run `setWebhook` on boot).
   Re-set it explicitly with the Render URL and the existing secret;
   `getWebhookInfo` now shows
   `https://syncourse-api-wqif.onrender.com/api/telegram/webhook`, 0 pending,
   no error.
7. Repointed every client to Render: `apps/mobile/lib/api.dart` default,
   `apps/web/.env.production`, the Pages CSP (`apps/web/public/_headers`) and
   preconnect (`layout.tsx`), the five cron workflows' `API_URL`, and Render's
   `NEXT_PUBLIC_API_URL` (used by `pipeline.kick`). Vercel URL kept in the CSP
   as a fallback; nothing on Vercel deleted, disabled or downgraded.
8. Added two keep-warm layers: `KEEP_WARM_URL` makes the API ping its own
   health every 4 min, and `.github/workflows/keep-warm.yml` pings it every 5
   min from outside so a stopped process can still be woken.
9. `webhookMode` no longer requires `VERCEL`; a configured
   `TELEGRAM_WEBHOOK_URL` is enough for any long-lived host.
10. App bumped to `0.5.6+21` so the installed build carries the Render URL.

**Verified end to end (2026-12-08).**
- Render: `syncourse-api` (`srv-dcbo6qetlv9c7383f4n0`), free Docker plan,
  Frankfurt, deploy `dep-dcboe93tqb8s73fldjqg` live at `cb42a1b`. Auto-deploy
  on push is enabled.
- `GET /api/health` → 200 in ~0.4 s, `{"status":"ok","database":"ok"}`;
  `uptime` passed 1008 s without a reset, i.e. the instance never hit Render's
  15-minute idle spin-down with the keep-warm timer running.
- `GET /api/courses?limit=2` → `total: 120`; `GET /api/payments/plans` → ETB
  prices (`priceEtb: 199` for 1 month).
- Telegram: `getWebhookInfo` → `https://syncourse-api-wqif.onrender.com/api/telegram/webhook`,
  0 pending updates, no error. The five cron workflows now call the same host,
  and `.github/workflows/keep-warm.yml` pings `/api/health` every 5 minutes.
- Web: Cloudflare Pages rebuilt from the push on its own (no token needed).
  Live `https://syncourse.pages.dev` embeds only the Render API host, its CSP
  header allows it, a real course page returns 200 with the right title, and
  the API answers the Pages origin with
  `access-control-allow-origin: https://syncourse.pages.dev`.
- App: `app-latest` is `0.5.6` build `21`, sha256
  `9745b46b9ee8f3c16a3309109c2e585f0ac2be43610caf14f7de77a382d12ca4`.
  Installed over `0.5.5` on `R58W703D4GA` (`versionName=0.5.6`,
  `versionCode=21`), launched, and a course detail page rendered modules, file
  sizes, instructor, rating and "More like this" from the API. The APK's
  `libapp.so` contains the Render host once and the Vercel host zero times.
- Vercel kept intact: no project, domain, deployment or secret was deleted.
  The only change is `TELEGRAM_MODE=polling` in the production env, so a
  Vercel deployment that wakes after the pause cannot take the webhook from
  Render; revert it to `webhook` if the API ever moves back.
- `apps/web/vercel.json` still names only the Vercel API in its CSP. That is
  the paused mirror, not the canonical site; leave it or update it if the
  mirror is revived.

- Final check on the shipping build `f8579a5`: CI passed (verify + mobile),
  `gh workflow run keep-warm.yml` succeeded, GitHub's `releases/latest` is
  `app-latest`, and `uptime` reached 1028 s — past Render's 15-minute idle
  window — with the service still answering. The keep-warm design works.
- Vercel inventory confirmed after the cutover: `syncourse-api`,
  `syncourse-web`, `forno` and `addisfurnish` all still exist, no custom
  domains were attached (0), and the only env edit is
  `TELEGRAM_MODE=polling` in production.

**Status:** done. Owner actions that cannot be done from here, tracked as
T-038.

---

## T-038 — Owner-only steps after the Render cutover

**1. GitHub sign-in.** The OAuth app accepts one callback URL. Replace
`https://syncourse-api.vercel.app/api/auth/github/callback` with
`https://syncourse-api-wqif.onrender.com/api/auth/github/callback` at
github.com/settings/developers → Syncourse → Authorization callback URL.
`GITHUB_REDIRECT_URI` is already set to that value on Render.
The Render env also needs `GITHUB_CLIENT_ID` and a freshly generated
`GITHUB_CLIENT_SECRET`; both came across empty (see T-042).

**2. Google sign-in.** Google Cloud Console → APIs & Services → Credentials →
the OAuth web client → add
`https://syncourse-api-wqif.onrender.com/api/auth/google/callback` as an
authorised redirect URI. Google allows several, so the Vercel one can stay.
`GOOGLE_REDIRECT_URI` is already set to the Render value.
The app's native flow (`GOOGLE_MOBILE_REDIRECT_URI=syncourse://auth`) does not
depend on the API host and needs no change.

**3. Tikur Pay.** In the Tikur merchant dashboard set the callback to
`https://syncourse-api-wqif.onrender.com/api/payments/tikur/webhook`, and paste
the gateway's `TIKURPAY_API_KEY` into the Render environment. Without the key,
`/api/payments/tikur/config` stays `enabled: false` and online checkout cannot
start; without the callback, a manual transfer is only confirmed when the
reader returns to the app. Confirm `TIKURPAY_WEBHOOK_SECRET` matches the
dashboard before enabling the webhook.

**4. Rotate both API keys pasted in chat.** Render → Account Settings → API
Keys → revoke, create a new one. cron-job.org → Settings → API key → rotate;
rotating it does **not** stop job 9032837, only API access. Neither key was
committed (both live under `/tmp/opencode`, mode 600).

**5. Watch the free-tier meters** at dashboard.render.com/billing#included-usage
for the first week: 750 instance hours, 5 GB outbound, 500 build minutes.

**Status:** todo (owner).

### T-036 · Render free-tier accounting (verified 2026-12-08)

Question: "how many hours does render give per month … I don't want to be
suspended again by Render."

Source: <https://render.com/docs/free>, <https://render.com/docs/outbound-bandwidth>,
<https://render.com/docs/build-pipeline> (all fetched 2026-12-08).

**Instance hours.** 750 per workspace per calendar month, reset on the 1st,
no rollover. A running free web service consumes hours by wall clock; a
spun-down one consumes none. 24/7 uptime is 672 h (Feb), 720 h (30-day),
744 h (31-day) — all below 750, so **one** always-on free service cannot run
out of hours. A second always-on free web service would (1,344–1,488 h).

**Other monthly pools on the free (Hobby) workspace.**
- Outbound bandwidth: **5 GB** (earlier "100 GB" assumption was wrong — see
  docs above). Exhausting it without a payment method spins down all free
  services until the 1st.
- Build pipeline minutes: 500 (Starter tier, 2 CPU / 8 GB). Exhausting it
  disables new builds until the 1st; running services keep serving.
- Service-initiated traffic: Render "may suspend" a free service that
  initiates an uncommonly high volume of public-internet traffic. Restoring
  requires a paid plan — this is the one trigger the keep-warm design must
  avoid, and it is why the API must not proxy media.

**Why bandwidth should stay far under 5 GB.** Delivery uses Telegram
`file_id` (verified `apps/api/src/telegram/telegram.service.ts` ~line 7452),
so course bytes never transit Render. Images live on Cloudinary, data on
Neon. The only file responses are receipt and progress PDFs
(`payments.controller.ts:161`, `progress.controller.ts:67`). JSON only:
at ~30 KB per response, 5 GB is ~170,000 responses/month, versus ~8,900
keep-warm pings (≈3 MB) plus real traffic.

**Suspension length.** Hours/bandwidth exhaustion suspends free web services
until the **1st of the next month** (not a 30-day rolling window like Vercel).
Worst case is therefore ~30 days if it happens on the 1st, usually days.

**Headroom.** 31-day month at 24/7 leaves 6 h. Zero-downtime deploys overlap
the old and new instance for well under a minute, so even 100 deploys add
<2 h. If more margin is wanted, a nightly 2-hour window without pings saves
~60 h and costs one ~1-minute cold start at that hour only.

**Status:** answered; no code changed.

---

## T-037 — Move the API to Render Free (owner-supplied API key, 2026-12-08)

**Request.** "here it is a render api key […] make the best choice you ever
could and do not wipe out the vercel setup incase in the future we may need it
and use it."

**Interpretation.** Authorises creating the Render service and wiring the
migration, and explicitly forbids deleting or disabling the Vercel projects,
env vars or domains. Vercel therefore stays exactly as it is; Render is added
alongside it and becomes the URL the clients use. Nothing on Vercel is
removed, renamed or downgraded.

**Security.** The key is stored only at `/tmp/opencode/render.key` (mode 600)
and is never written into the repo or committed. It was pasted in chat, so it
should be revoked/rotated once the migration is verified.

**Steps and state.**
1. Verified key: workspace `Hayredin's workspace`
   (`tea-dcbo4rgm7kps73ct1jp0`), zero existing services.
2. Created free Docker web service `syncourse-api`
   (`srv-dcbo6qetlv9c7383f4n0`), region Frankfurt, health check
   `/api/health`, root dir `apps/api`, public URL
   `https://syncourse-api-wqif.onrender.com`.
3. Pushed 49 production env vars (all Vercel/Turbo/NX platform vars dropped),
   with `NEXT_PUBLIC_API_URL` and `TELEGRAM_WEBHOOK_URL` pointed at the Render
   host so the app's self-kick and the bot webhook do not call the paused
   Vercel API.
4. `apps/api/Dockerfile` + `.dockerignore` committed and pushed (Render builds
   from the public repo).

5. Deploy `dep-dcbo7glg1s2s73a6kv00` went live in 2 min; the public
   `https://syncourse-api-wqif.onrender.com/api/health` answers 200 in ~0.4 s
   with `{"status":"ok","service":"syncourse-api","database":"ok"}`, and
   `/api/courses?limit=2` returns the real catalogue (`total: 120`) and
   `/api/payments/plans` the ETB prices.
6. Telegram: Render's boot had registered the new webhook, but the still-live
   Vercel deployment re-registered the old one (both run `setWebhook` on boot).
   Re-set it explicitly with the Render URL and the existing secret;
   `getWebhookInfo` now shows
   `https://syncourse-api-wqif.onrender.com/api/telegram/webhook`, 0 pending,
   no error.
7. Repointed every client to Render: `apps/mobile/lib/api.dart` default,
   `apps/web/.env.production`, the Pages CSP (`apps/web/public/_headers`) and
   preconnect (`layout.tsx`), the five cron workflows' `API_URL`, and Render's
   `NEXT_PUBLIC_API_URL` (used by `pipeline.kick`). Vercel URL kept in the CSP
   as a fallback; nothing on Vercel deleted, disabled or downgraded.
8. Added two keep-warm layers: `KEEP_WARM_URL` makes the API ping its own
   health every 4 min, and `.github/workflows/keep-warm.yml` pings it every 5
   min from outside so a stopped process can still be woken.
9. `webhookMode` no longer requires `VERCEL`; a configured
   `TELEGRAM_WEBHOOK_URL` is enough for any long-lived host.
10. App bumped to `0.5.6+21` so the installed build carries the Render URL.

**Verified end to end (2026-12-08).**
- Render: `syncourse-api` (`srv-dcbo6qetlv9c7383f4n0`), free Docker plan,
  Frankfurt, deploy `dep-dcboe93tqb8s73fldjqg` live at `cb42a1b`. Auto-deploy
  on push is enabled.
- `GET /api/health` → 200 in ~0.4 s, `{"status":"ok","database":"ok"}`;
  `uptime` passed 1008 s without a reset, i.e. the instance never hit Render's
  15-minute idle spin-down with the keep-warm timer running.
- `GET /api/courses?limit=2` → `total: 120`; `GET /api/payments/plans` → ETB
  prices (`priceEtb: 199` for 1 month).
- Telegram: `getWebhookInfo` → `https://syncourse-api-wqif.onrender.com/api/telegram/webhook`,
  0 pending updates, no error. The five cron workflows now call the same host,
  and `.github/workflows/keep-warm.yml` pings `/api/health` every 5 minutes.
- Web: Cloudflare Pages rebuilt from the push on its own (no token needed).
  Live `https://syncourse.pages.dev` embeds only the Render API host, its CSP
  header allows it, a real course page returns 200 with the right title, and
  the API answers the Pages origin with
  `access-control-allow-origin: https://syncourse.pages.dev`.
- App: `app-latest` is `0.5.6` build `21`, sha256
  `9745b46b9ee8f3c16a3309109c2e585f0ac2be43610caf14f7de77a382d12ca4`.
  Installed over `0.5.5` on `R58W703D4GA` (`versionName=0.5.6`,
  `versionCode=21`), launched, and a course detail page rendered modules, file
  sizes, instructor, rating and "More like this" from the API. The APK's
  `libapp.so` contains the Render host once and the Vercel host zero times.
- Vercel kept intact: no project, domain, deployment or secret was deleted.
  The only change is `TELEGRAM_MODE=polling` in the production env, so a
  Vercel deployment that wakes after the pause cannot take the webhook from
  Render; revert it to `webhook` if the API ever moves back.
- `apps/web/vercel.json` still names only the Vercel API in its CSP. That is
  the paused mirror, not the canonical site; leave it or update it if the
  mirror is revived.

- Final check on the shipping build `f8579a5`: CI passed (verify + mobile),
  `gh workflow run keep-warm.yml` succeeded, GitHub's `releases/latest` is
  `app-latest`, and `uptime` reached 1028 s — past Render's 15-minute idle
  window — with the service still answering. The keep-warm design works.
- Vercel inventory confirmed after the cutover: `syncourse-api`,
  `syncourse-web`, `forno` and `addisfurnish` all still exist, no custom
  domains were attached (0), and the only env edit is
  `TELEGRAM_MODE=polling` in production.

**Status:** done. Owner actions that cannot be done from here, tracked as
T-038.

---

## T-038 — Owner-only steps after the Render cutover

**1. GitHub sign-in.** The OAuth app accepts one callback URL. Replace
`https://syncourse-api.vercel.app/api/auth/github/callback` with
`https://syncourse-api-wqif.onrender.com/api/auth/github/callback` at
github.com/settings/developers → Syncourse → Authorization callback URL.
`GITHUB_REDIRECT_URI` is already set to that value on Render.
The Render env also needs `GITHUB_CLIENT_ID` and a freshly generated
`GITHUB_CLIENT_SECRET`; both came across empty (see T-042).

**2. Google sign-in.** Google Cloud Console → APIs & Services → Credentials →
the OAuth web client → add
`https://syncourse-api-wqif.onrender.com/api/auth/google/callback` as an
authorised redirect URI. Google allows several, so the Vercel one can stay.
`GOOGLE_REDIRECT_URI` is already set to the Render value.
The app's native flow (`GOOGLE_MOBILE_REDIRECT_URI=syncourse://auth`) does not
depend on the API host and needs no change.

**3. Tikur Pay.** In the Tikur merchant dashboard set the callback to
`https://syncourse-api-wqif.onrender.com/api/payments/tikur/webhook`, and paste
the gateway's `TIKURPAY_API_KEY` into the Render environment. Without the key,
`/api/payments/tikur/config` stays `enabled: false` and online checkout cannot
start; without the callback, a manual transfer is only confirmed when the
reader returns to the app. Confirm `TIKURPAY_WEBHOOK_SECRET` matches the
dashboard before enabling the webhook.

**4. Rotate both API keys pasted in chat.** Render → Account Settings → API
Keys → revoke, create a new one. cron-job.org → Settings → API key → rotate;
rotating it does **not** stop job 9032837, only API access. Neither key was
committed (both live under `/tmp/opencode`, mode 600).

**5. Watch the free-tier meters** at dashboard.render.com/billing#included-usage
for the first week: 750 instance hours, 5 GB outbound, 500 build minutes.

**Status:** todo (owner).

---

## T-039 — Independent keep-warm + alerting (user request, 2026-12-08)

**Request.** "if the github is weak then we may use also another alternative as
backup or fallback instead of relying on sht that may fail but in the way that
benefits us and our project live longer", with three comparison links
(UptimeRobot alternatives, Better Stack alternatives, OpenAlternative).

**Audited against the providers' own pricing pages, not the blog posts
(2026-12-08).**
- UptimeRobot Free: 50 monitors, **5-minute** interval, no credit card, email
  alerts, re-checks from other data centres before alerting.
- Better Stack free: 10 monitors + 10 heartbeats, 1 status page, Slack/email
  alerts; the free uptime interval is not stated on the pricing page.
- cron-job.org: free, no card, jobs up to **once per minute** (60/hour),
  execution history, email/webhook/Telegram/Discord alerts on failure and
  recovery, REST API, GPL, running 15+ years.

**Owner decision (2026-12-08).** Supplied the cron-job.org API key:
"i loged into [cron-job.org] and here is the api key … but how do you planed to
prevent the suspention and make the project stay on in the most needed time".
So: create the job now, 5-minute interval, alerts on.

**Built (job 9032837).**
- `PUT /jobs` → jobId `9032837`; `GET /jobs/9032837` confirms: enabled, GET,
  URL `https://syncourse-api-wqif.onrender.com/api/health`, `requestTimeout`
  60 s, timezone `Africa/Addis_Ababa`, minutes `0,5,…,55`, hours
  `[0,1,2,5,…,23]` (i.e. no runs at 03:00 or 04:00), `saveResponses` on.
- Notifications: on failure (2 consecutive, so a single 05:00 cold-start
  timeout does not email), on recovery, on auto-disable, and 7 days before the
  TLS certificate expires. Channel mode 1 = the account's email.
- First execution `2026-12-08 05:30:00Z` (08:30 EAT): HTTP **200**, 2.676 s,
  body `{"status":"ok","service":"syncourse-api","database":"ok",…}`.
  Predictions: 08:35, 08:40, 08:45 EAT.
- This job is an independent waker *and* the alarm that was missing: if the
  API fails twice in a row, the owner's email hears about it.

**Status:** done (2026-12-08).

---

## T-040 — Nightly quiet window to protect the 750-hour meter (owner question, 2026-12-08)

**Request.** "how much it worth and how much it give us and buy us or how much
we lose, [the lever is a 2-hour nightly sleep window (saves ~60 h)] … how do you
planed to prevent the suspention adn make the project stay on in the most needed
time".

**Decision.** Sleep 03:00–05:00 Africa/Addis_Ababa (UTC+3, no DST) every day.
The honest saving is **not** the full 2 h: the last external ping is ~02:55 and
Render only spins down after 15 idle minutes, so the instance is off for about
**1 h 50 min**. That is ~55 h in a 30-day month and ~57 h in a 31-day month.
The 31-day month moves from 744 h used against 750 h (**6 h** margin) to
~687 h used (**~63 h** margin). All three keep-warm layers must go quiet
together or the self-ping immediately undoes the window:
1. in-process self-ping (code gate),
2. GitHub `keep-warm.yml` (cron in UTC: skip 00:00–02:00 UTC),
3. cron-job.org (schedule in Africa/Addis_Ababa: skip hours 3 and 4).

**Cost of the window.** ~1 min cold start for anyone who opens the app between
03:00 and 05:00 EAT, and Telegram holds (and retries) bot updates until the
service wakes. No messages are lost. If the owner later dislikes it, setting
`KEEP_WARM_QUIET_HOURS` to empty on Render turns it off without a deploy.

**Acceptance criteria.**
- `parseQuietWindow`/`inQuietWindow` unit-tested for normal, wrapping and
  invalid input, and for the EAT conversion.
- `/api/health` still 200 after deploy, and the boot log states the window.
- GitHub cron and the cron-job.org schedule both exclude the window.
- `TASKS.md` carries the evidence.

**Verified (2026-12-08).**
- `npm run test:keep-warm -w apps/api` → 5/5 pass (plain window, malformed
  input, EAT conversion, 03:00–05:00 boundaries, post-midnight wrap);
  `npx tsc --noEmit -p apps/api/tsconfig.json` → exit 0; wired into CI.
- Render env has `KEEP_WARM_QUIET_HOURS=3-5` and
  `KEEP_WARM_TZ=Africa/Addis_Ababa` (52 vars total). Deploy `a01bf71` is live
  and its boot log says
  `keep-warm every 4 min; quiet 03:00-05:00 Africa/Addis_Ababa`.
- `/api/health` → 200 after the deploy; CI on `a01bf71` passed.
- GitHub `keep-warm.yml` now runs `*/5 2-23 * * *` (UTC) = 05:00–02:59 EAT;
  a manual dispatch after the edit passed. cron-job.org job 9032837 excludes
  hours 3 and 4.
- **The other five API crons would have defeated the window.** `telegram-scan`
  calls the API every 10 min and the hourly/half-hourly guards run straight
  through 03:00–05:00 EAT, so Render would never have idled the 15 minutes it
  needs. Each scheduled run now exits before its first API call inside the
  window (manual dispatches still run), and `content-guard-large`'s chain step
  is held too, because a chained run is a `workflow_dispatch` and would slip
  past a schedule-only guard. All six workflow files parse; dispatches of
  `telegram-scan` and `channel-sync` passed on `f61d32a`.
- Cost is bounded and reversible: an empty `KEEP_WARM_QUIET_HOURS` on Render
  restores 24/7 without a code change.

**Status:** done (implementation). The first real overnight window is
2026-12-09 03:00–05:00 EAT; observing it is T-041.

---

## T-041 — Watch the first quiet window and the hour meter (2026-12-09)

**What.** At ~05:05 EAT confirm the 05:00 cron-job execution woke the instance
(window from cron-job.org history + `/api/health` uptime), then read
dashboard.render.com/billing#included-usage and confirm one service and the
month's instance hours are tracking. This is the only acceptance criterion of
T-040 that a calendar, not a command, can prove.

**Status:** todo (2026-12-09). Also confirm the first scheduled
`telegram-scan`/`channel-sync` runs after 05:00 are green (the scan secret was
rotated on 2026-12-08, see T-042), and that no chained `content-guard-large`
run appears between 03:00 and 05:00.

---

## T-042 — Sensitive env vars lost in the Vercel → Render move (found 2026-12-08)

**How it was found.** The first verification dispatch of `telegram-scan` and
`channel-sync` returned `403 invalid scan secret`. The cause was not the
quiet-window change: `vercel env pull` writes Vercel **Sensitive** variables as
empty strings, and Render's env had been seeded from that file. 21 keys were
empty. The crons had worked against Vercel until the cutover (last scheduled
success: 2026-12-08T01:52Z), which confirms the values existed but were
unreadable.

**Fixed.**
- `TELEGRAM_SCAN_SECRET` was unrecoverable, so it was rotated: a new 64-char
  value is on Render *and* in the GitHub repo secret. Direct
  `POST /api/telegram/scan/cron` → `{"ok":true,...}` (HTTP 200), and fresh
  dispatches of `telegram-scan` and `channel-sync` both succeeded on `f61d32a`.
- Restored from the owner's own `apps/api/.env`: `GEMINI_API_KEY`,
  `TELEBIRR_ACCOUNT_NAME`, `TELEBIRR_ACCOUNT_NUMBER`, `TIKURPAY_BASE_URL`,
  `TIKURPAY_BUSINESS_NAME`, `TIKURPAY_CBE_ACCOUNT`, `TIKURPAY_CBE_NAME`,
  `TIKURPAY_CHECKOUT_TIMEOUT_MINUTES`, `TIKURPAY_MPESA_NAME`,
  `TIKURPAY_MPESA_PHONE`, `TIKURPAY_TELEBIRR_NAME`,
  `TIKURPAY_TELEBIRR_PHONE`, `TIKURPAY_WEBHOOK_SECRET`.
  `GET /api/payments/tikur/config` now answers with the real rails:
  CBE `1000849201938`, telebirr `0940522137`, M-Pesa `0777522137`.
- Telegram IDs are explicit now: `TELEGRAM_CHANNEL_ID=-1003936811372`,
  `TELEGRAM_GROUP_ID=-1003949840205`, `TELEGRAM_ADMIN_IDS=2078574296`.
  The group creator was confirmed with `getChatAdministrators`; the channel ID
  must be numeric because the duplicate-post guard compares it to
  `sender_chat.id` (the code's `@syncourse1` fallback can never match).

**Still empty — owner-only; no copy exists on this machine.**
- `TIKURPAY_API_KEY` → **fixed 2026-12-08**: set from the owner's key, see
  T-043. `/api/payments/tikur/config` now reports `enabled: true`.
- `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` → still empty on Render, so
  GitHub sign-in is still off (Google sign-in is on). See T-046.
- `GITHUB_DISPATCH_TOKEN` → still empty; the API cannot dispatch
  `channel-sync` immediately after a Telegram post, the 10-minute scan still
  picks new posts up. Optional, see T-046.
- `TIKURPAY_WEBHOOK_SECRET`: the gateway's 64-char value restored from
  `apps/api/.env` shares its first 52 characters with the dashboard value
  visible in the owner's screenshot (`0ee90394…3c07`), so it is the same
  secret, not a stale one. Signed webhook verified in T-043.

**Status:** done for the cron/secret recovery. The remaining GitHub OAuth
values are tracked separately as T-046 so this task does not hide them.

---

## T-043 — Finish the Tikur Pay wiring (owner supplied, 2026-12-08)

**Request.** "i have added what you told me in github and google and tikurpay
… tp_live_cad258e58b3966b07b213840285f5f98", with screenshots showing the
webhook now saved as
`https://syncourse-api-wqif.onrender.com/api/payments/tikur/webhook` and the
HMAC signing secret `0ee90394…3c07`.

**Acceptance.**
- `TIKURPAY_API_KEY` set on Render (never committed) and
  `TIKURPAY_WEBHOOK_SECRET` equal to the dashboard's HMAC secret.
- `GET /api/payments/tikur/config` reports `enabled: true`.
- A signed synthetic webhook gets `{"received":true}`; a wrong signature gets
  401.
- The gateway account is reachable with the key (`GET /api/account`).

**Evidence (2026-12-08).**
- Render env `TIKURPAY_API_KEY` set to the 40-char `tp_live_…` key (value
  never printed into the repo); a fresh deploy
  `dep-dcbq2je8bjmc73a0gbpg` of `cebd5e0` went live at 06:19:31Z.
- `GET https://syncourse-api-wqif.onrender.com/api/payments/tikur/config` →
  `{"enabled":true,…}` with the three rails.
- `GET https://tikurpays.et/api/account` (with the key) → 200,
  `businessName: "Syncourse"`, `isSuspended: false`,
  `webhookUrl: https://syncourse-api-wqif.onrender.com/api/payments/tikur/webhook`,
  `webhookConfigured: true`, `hasWebhookSecret: true`,
  `telegramAlertsEnabled: false`.
- Signed synthetic `payment.completed` (HMAC-SHA256 hex over the raw body) →
  HTTP 201 `{"received":true}`; the same body with the `sha256=` prefix → 201;
  a forged signature → HTTP 401 `Invalid webhook signature`.
- Render logs show the new boot line
  `keep-warm every 4 min; quiet 03:00-05:00 Africa/Addis_Ababa` and the
  expected `Tikur webhook for unknown session SMOKE-UNKNOWN-001` warning —
  the live code handled the test, not a stale container.

**Open discrepancy:** the gateway's merchant profile lists CBE
`1000490528575`, while `TIKURPAY_CBE_ACCOUNT` (and therefore the fallback
checkout panel) said `1000849201938`. Names matched; the account number did
not. **Resolved 2026-12-08** in favour of the gateway value — see T-045.

**Status:** done.

---

## T-044 — Telegram alert on every verified payment (owner request, 2026-12-08)

**Request.** "you can add also the sending notification on every verified
payment", with a screenshot of Tikur's own Telegram Alerts (off).

**Decision.** Send it from our API instead of Tikur's dashboard: the dashboard
cannot be edited from here, and the API's hook also covers in-app/manual
verification and can name the plan or course, the real amount, the rail and the
payer. The message goes only to `TELEGRAM_ADMIN_IDS` DMs — never a public
channel, because it contains payer data. Fire-and-forget so a Telegram outage
can never fail a settlement.

**Acceptance.**
- `buildPaymentAlert` unit-tested (subscription + course, HTML escaping,
  amount formatting).
- Subscription and course settlements both notify once, and only when the
  settlement is not a duplicate replay.
- A real message reaches the owner's Telegram.

**Evidence (2026-12-08).**
- `apps/api/src/payments/payment-alert.ts` + `.test.ts` (4 tests) and
  `payment-alert-delivery.test.ts` (2 tests): the delivery test stubs `fetch`
  and asserts the exact URL (`/bottest-token/sendMessage`), both admin chat
  ids, `parse_mode: HTML`, `disable_web_page_preview: true`, and that a
  missing token/owner list sends nothing. `npm run test:payment-alert -w
  apps/api` → 6/6 pass; `tsc --noEmit` → exit 0.
- Live in `cebd5e0`. A real message built by the same formatter (prefixed
  `🧪 Test alert — no money moved`) was delivered to chat `2078574296`:
  Telegram returned `ok: true`, `message_id: 5455`, showing the plan, amount,
  rail, escaped payer name, reference and payment number.
- Both settlement hooks (`settleTikur`, `settleCourseTikur`) call the sender
  only after a first-time claim and only when activation succeeded, so a
  replayed webhook stays silent. Delivery is fire-and-forget.
- Tikur's own dashboard Telegram Alerts stays **off** so the owner does not
  receive duplicate notifications.

**Status:** done. The first real customer payment is the final field check;
the message shape and delivery are already proven above.

---

## T-045 — CBE receiving account disagrees with the gateway (found 2026-12-08)

**Request.** The owner supplied the live Tikur key; the gateway's merchant
profile is the authority for where transfers are verified.

**Finding.** `GET https://tikurpays.et/api/account` reports the CBE rail as
`1000490528575` (`Hayredin Mohammed`). Render's
`TIKURPAY_CBE_ACCOUNT` — restored from `apps/api/.env` — is
`1000849201938`. Telebirr and M-Pesa match. A customer who sees the fallback
rail would transfer to a number the gateway profile does not name.

**Acceptance.**
- Owner confirms which CBE account receives customer transfers.
- If the gateway is right, update `TIKURPAY_CBE_ACCOUNT` on Render to
  `1000490528575`; `GET /api/payments/tikur/config` then matches
  `/api/account`.
- If the env value is right, update the receiving account in the Tikur
  dashboard; the hosted checkout's `payment_methods` is what customers
  actually see.

**Resolution (2026-12-08).** Owner chose the gateway account. Render
`TIKURPAY_CBE_ACCOUNT` set to `1000490528575`, deploy
`dep-dcbq8uuc6qcc73ck259g` live, and
`GET /api/payments/tikur/config` now reports CBE
`1000490528575` / `Hayredin Mohammed`, matching `/api/account`.
`apps/api/.env` was updated too (untracked).

**Status:** done.

---

## T-046 — GitHub OAuth values are not on Render (found 2026-12-08)

**Request.** The owner said Google and GitHub were configured.

**Finding.** `GET /api/auth/providers` → `{"google":true,"github":false}`.
Render still has `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET` empty.
Google works (`GOOGLE_CLIENT_ID` is set and providers reports `google: true`).
Google/GitHub console callback URLs both already point at
`https://syncourse-api-wqif.onrender.com/api/auth/…`.

**Acceptance.**
- `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET` added to the **Render**
  service's environment (not only GitHub Actions secrets — the API reads the
  Render env).
- `GET /api/auth/providers` reports `"github": true`.
- Optional: `GITHUB_DISPATCH_TOKEN` on Render so a new Telegram post can
  trigger `channel-sync` immediately.

**Update (2026-12-08).** The Vercel copy is unrecoverable: Vercel stores these
as type `sensitive`, and both `vercel env pull` and the REST API with
`decrypt=true` return empty strings. The owner supplied two GitHub OAuth app
credential pairs. The newer app (`4071534`, client
`Ov23liS5…`) was added to Render. `GET /api/auth/providers` now reports
`{"google":true,"github":true}`, and `GET /api/auth/github` returns a 302 to
GitHub with `client_id=Ov23liS5…` and
`redirect_uri=https://syncourse-api-wqif.onrender.com/api/auth/github/callback`.
The secret is not printed or committed. A real sign-in still has to be
confirmed by the owner (the app's registered callback must be the Render URL).

**Status:** in-progress (values live; waiting on one real GitHub sign-in).

---

## T-047 — Move the nightly quiet window to 02:00–04:00 EAT (owner choice, 2026-12-08)

**Request.** "make the downtime form 2AM to 4Am [02:00–04:00
Africa/Addis_Ababa.] instead of 03:00–05:00 Africa/Addis_Ababa."

**Decision.** 02:00–04:00 is the same two-hour length as 03:00–05:00, so it
saves the same ~56 h in a 31-day month. It shifts the cold hour from
04:00–05:00 to 02:00–03:00, which is the quieter hour, and leaves the service
warm for the 04:00–05:00 pre-dawn users and the 05:00 content runs. It is the
better two-hour window; it is not the maximum-margin option (01:00–05:00 saves
about twice as much).

**Acceptance.**
- Render `KEEP_WARM_QUIET_HOURS=2-4`; boot log says
  `quiet 02:00-04:00 Africa/Addis_Ababa`.
- GitHub keep-warm cron `*/5 1-22 * * *` UTC (05:00–01:55 EAT).
- cron-job.org job 9032837 hours exclude 2 and 3.
- `telegram-scan`, `channel-sync`, `content-guard`, `content-guard-large`
  (post + chain) and `qr-guard` skip 02:00–04:00 EAT.
- All workflow YAML parses; `test:keep-warm` passes.

**Evidence (2026-12-08).**
- Render env set to `2-4`; deploy live; log line
  `keep-warm every 4 min; quiet 02:00-04:00 Africa/Addis_Ababa` at
  07:17:45Z.
- cron-job.org GET returns hours `[0,1,4,…,23]` in
  `Africa/Addis_Ababa`.
- Workflow guards use `case "$hour" in 02|03)`; all 23 workflow files parse.
- `npm run test:keep-warm -w apps/api` → 5/5 pass.

**Status:** done.

---

## T-048 — Publish Deep Learning Specialization with five ZIPs (owner request, 2026-12-08)

**Request.** The owner forwarded the Deep Learning Specialization pack to
Telegram (`t.me/c/4340808889/1/3017` and `.../3018`, about 1.82 GB + 1.98 GB)
and asked to add it to the catalogue with the correct description, banner,
instructor photo, publisher and organisation, then make it live. They also
asked to split the pack into **five ZIPs, one per course**, instead of the two
forwarded parts. They supplied candidate images in `/home/hayredin/Pictures`
and said the archives are already clean, so no further cleaning is needed.

**Acceptance.**
- A public course `Deep Learning Specialization` exists with the real
  description, publisher `DeepLearning.AI`, the three instructors, level
  `Intermediate`, the AI/ML categories and the requested tags.
- Banner and instructor photo are real assets (not an AI-generated portrait),
  stored in the same place the catalogue uses for covers.
- Five course ZIPs/modules: Neural Networks and Deep Learning; Improving Deep
  Neural Networks; Structuring Machine Learning Projects; Convolutional Neural
  Networks; Sequence Models.
- Each ZIP is attached to the course and downloadable through the normal
  Premium gate; locked readers see names/sizes but no file IDs or links.
- The course is visible on the public catalogue and the web page renders.
- No fake price, size, rating or discount; unknown values stay blank.

**Progress (2026-12-08).**
- The two local archives were inspected and split store-only as a rehearsal:
  five ZIPs of 0.54-1.04 GiB, 194 MP4 entries, zero non-video entries, every
  archive passes `testzip`/`unzip -t`. A local upload proved the bot can log
  in over MTProto and resolve the vault, but the owner's upstream is too slow
  to push ~4 GB, so the real run moves to a GitHub runner (the pattern the
  cleaning worker already uses).
- Temporary workflow `.github/workflows/dls-import.yml` +
  `apps/api/prisma/tmp-dls-import.ts`: the automation account downloads source
  messages 3017/3018, Python repacks five per-course ZIPs (no re-encode), the
  bot uploads them to vault chat `-1005774572662` topic `5`, then forwards each
  once through the Bot API to mint a reusable `file_id` and deletes the copy.
  Both files are deleted after the one-off run.

- The pack was split on the runner in 9 minutes: 45+37+24+51+37 = 194 video
  entries, 0.54-1.04 GiB per ZIP, every archive passes `testzip`. ZIPs are
  stored (no video re-encode) and the sum of entries matches the sources
  (4046 MiB uncompressed), so nothing was dropped or duplicated. They were
  uploaded to the vault as messages **4517-4521** (topic 5): 879.2, 1061.3,
  553.9, 977, 575 MB.
- The Bot API refused to forward the vault messages ("message has protected
  content and can't be forwarded") because the vault has *restrict saving
  content* on. That is what delayed this run: a bot cannot call
  `messages.toggleNoForwards` (`BOT_METHOD_INVALID`), so the automation account
  that owns the vault lifts the flag, the Bot API forwards each message once,
  the copy is deleted, and the flag is restored. Telegram applies the change
  with a delay, so the script polls `getChat.has_protected_content` instead of
  assuming. Run 48046864620: five file_ids minted, copies 4523-4527 deleted,
  `restrict-saving restored` at 11:11:50Z.
- File ids validated with `getFile` (each answers "file is too big", i.e. the
  id resolves; the 20 MB cap is the Bot API download limit, not the send one).
- Catalogue written by run 48049392961 at 11:24:46Z: organization
  `DeepLearning.AI`, lecturers `andrew-ng`, `kian-katanforoosh`,
  `younes-bensouda-mourri`, course `deep-learning-specialization`
  (Intermediate, premium, price null) and five `TelegramCourseLink` rows.
- `GET https://syncourse-api-wqif.onrender.com/api/courses/deep-learning-specialization`
  returns 200 with banner/cover, the three lecturers, both categories, eight
  tags and five modules (locked reader sees module titles + sizes, no file
  names or ids: `telegramFiles[].id` and `.fileName` are null, `access.reason`
  is `locked`).

- The owner said the pack is already clean, so the scan was cancelled and the
  five rows were set to `scanStatus: clean` (run 48051460255). The archive
  manifest ("What's inside") was built from the ZIP central directories and
  attached (run 48052554727); the API shows 45/37/24/51/37 video entries with
  paths exactly as stored (`week_1/…`, no course folder prefix).
- **Outage found while verifying the page (2026-12-08 14:40 EAT).** The
  deployed `syncourse.pages.dev` bundle still calls
  `https://syncourse-api.vercel.app`, and Vercel paused the free team
  (`DEPLOYMENT_DISABLED`, 105% of Fluid Active CPU) at 14:40. Fresh visitors
  see "We couldn't load the catalogue" and the admin console lists 0 courses.
  Nothing is lost: the Neon rows are intact and the Render API answers
  `GET /api/courses` with `total: 121`, including Deep Learning Specialization.
- The repo's `apps/web/.env.production` already points at
  `https://syncourse-api-wqif.onrender.com`; the Cloudflare Pages project must
  carry an older `NEXT_PUBLIC_API_URL` override (build-time env wins over the
  file). Fix: set the Pages project env var to the Render URL and deploy a
  fresh static export. Wrangler's stored OAuth token is expired and cannot
  refresh, and there is no Cloudflare API token in the Render env or the repo
  secrets, so the deploy needs a token from the owner (or a dashboard edit).

- The Pages project env var `NEXT_PUBLIC_API_URL` was corrected to
  `https://syncourse-api-wqif.onrender.com` (all four production vars kept) and
  deployment `42a33669-5ddb-4b1f-ab3d-c47eeadb6bd0` finished `deploy success`
  (2026-12-08 15:2x EAT). Live checks: home loads the catalogue and includes
  Deep Learning Specialization; the course page returns 200 with the banner,
  three instructors, `DeepLearning.AI`, `879 MB`, `Premium`, 13 images loaded,
  and five collapsible "What's inside" manifests (45/37/24/51/37 rows, first
  entry `week_1/index (2).mp4`).
- Channel post published through the production admin path
  (`POST /api/admin/courses/deep-learning-specialization/channel`) at
  12:46:00Z: `posted: true`, photo post, `channelMessageId: 157`,
  `channelPostKind: photo`, `channelAnnouncedAt`/`channelPostedAt` set.
  `https://t.me/syncourse1/157` shows the real title, 5 files / 4.0 GB,
  instructors, `Premium`, tags and the browse link. The channel is linked to
  the community group `-1003949840205` (`linked_chat_id`), so Telegram mirrors
  the post into `@syncourse_chat`; the bot cannot read group history to assert
  the mirror, but the link is confirmed by `getChat`.
- The `⭐ 5.0` in the caption is a real local rating (one 5-star row by the
  owner, created 12:23Z), not a fabricated value. No price/discount was added.

**Status:** done (2026-12-08). Evidence above; a banner redesign is a separate
owner request (T-051).

---

## T-049 — Post Deep Learning Specialization to the Telegram channel (owner request, 2026-12-08)

**Request.** "still not posted on telegram channel" — the course must have a
live announcement in `@syncourse1` (and therefore in the linked community
group), not only a catalogue page.

**Acceptance.**
- A public post exists in `t.me/syncourse1` with the real title, file count,
  size, instructors, Premium badge and no invented price or discount.
- `Course.channelMessageId` / `channelPostKind` / `channelPostedAt` are set so
  later edits refresh the same post instead of duplicating it.
- The group mirror is either visible or its absence is explained.

**Evidence (2026-12-08 12:46:00Z).**
- `POST https://syncourse-api-wqif.onrender.com/api/admin/courses/deep-learning-specialization/channel`
  with a short-lived staff session returned `201`
  `{"posted":true,"updated":false,"unchanged":false,"messageId":157}`.
- DB: `channelMessageId 157`, `channelPostKind photo`, `channelAnnouncedAt` and
  `channelPostedAt 2026-12-08T12:46:00.417Z`; the temporary session was deleted.
- `https://t.me/syncourse1/157` preview: `🎬 Deep Learning Specialization`,
  `📘 Course · 🎚 Intermediate · ⭐ 5.0`, `📦 5 files · 4.0 GB`, the three
  instructors, `👑 Premium · 🔒 unlock on the web`, tags and browse link.
- `getChat` confirms the channel (`-1003936811372`) is linked to the community
  group (`-1003949840205`), so Telegram mirrors the post there. The Bot API
  cannot read group history, so the mirror is verified by the link, not a
  message id.

**Status:** done.

---

## T-050 — Catalogue fails until a hard refresh / mobile cannot recover (owner report, 2026-12-08)

**Request.** "why it is not working unless we use hard refresh like ctrl shift R;
mobile has no hard refresh ... fix it so that it works smoothly every time,
without refresh too."

**Cause.** Each page made one `fetch` for `/api/home`. Render's free instance
sleeps when idle (and is deliberately asleep 02:00–04:00 EAT); a cold start
answers `502/503` or drops the socket. The rejected promise set the page's
error state and nothing retried, so the tab stayed on "We couldn't load the
catalogue" until a full reload — which happened to be the second request, after
the instance was awake. Screenshot at 03:40 EAT is inside the quiet window.

**Change.**
- `apps/web/src/lib/api.ts`: reads (`GET`/`HEAD`) retry on network errors and
  `408/425/429/500/502/503/504` with six attempts and ~25 s of jittered
  backoff, each capped at 30 s. Writes (`POST/PATCH/DELETE`) are never retried,
  so a payment cannot be charged twice. Caller aborts are respected.
- `apps/web/src/app/page.tsx`: "Try again" re-runs the catalogue request in
  place (state counter) instead of forcing a whole-page reload; the effect is
  cancellation-safe.

**Verification.**
- `npx tsc --noEmit` in `apps/web`: exit 0.
- Local harness (`/tmp/opencode/dls/retry-check.ts`): a server returning 503
  twice then 200 produced `GET recovered after retries {ok:true, homeHits:3}`;
  a POST to a 503 endpoint produced `payHits=1` (no retry).
- Production: static export rebuilt (`npm run build:pages`, exit 0), pushed as
  `22405eb`, and Cloudflare Pages deployment
  `8455a5a8-39b4-4040-aaa2-226976150c12` finished `deploy success`
  (2026-12-08 13:0x UTC). Live Playwright on a phone viewport with the service
  worker blocked and the first **three** `/api/home` requests aborted:
  `aborted: 3 | error: False | catalogue: True | bodylen: 8006` — the page
  recovered in place, no hard reload. A normal fresh tab also renders the
  catalogue with no error.

**Status:** done.

---

## T-051 — Better AI banner prompt for Deep Learning Specialization (owner request, 2026-12-08)

**Request.** "give me best prompt ever so that I can generate banner for it
using ai with full text and image ... since I do not liked the banner you
created."

**Acceptance.** A copy-paste prompt that specifies the exact banner text,
composition, brand colours, typography, aspect ratio and negative terms, plus
a short variant for models that handle less text.

**Evidence.** Prompt delivered in the conversation (16:5 / 1920×600, dark
`#0B0B10`, gold `#F6C453`, exact words `SYNCOURSE`, `DEEP LEARNING
SPECIALIZATION`, `DEEPLEARNING.AI`, `PREMIUM · 5 COURSES · 194 LESSONS`,
instructor line, negative list). No image was generated because the owner
asked to generate it themselves.

**Status:** done (prompt). A replacement banner is not yet generated or
published; reopening this task means producing and uploading the image.

---

## T-052 — Catalogue still needs a hard refresh; every navigation takes 5+ s (owner report, 2026-12-08)

**Request (quoted).** "still the same the disctop work only on hard refresh and
it wont work whatever times you refreshed it untill you hard represh it and the
web on mobile it never shows it" … "i tried on other profile on my edge
browser teh same result" … "it is too slow for the user to wait … every
navigation cost at least 5sec with is unberable for the user and they may let
it go".

**Acceptance.**
- A first visit and every repeat navigation render the catalogue on desktop
  and mobile with **no** hard refresh; a fresh browser profile behaves the
  same.
- Repeat navigation must not wait seconds for the API: anonymous catalogue
  reads are served from the Cloudflare edge, not a serialised Render queue.
- A genuinely cold start shows a "waking" message and recovers by itself.
- Payments still never retried; locked readers still receive no file ids.

**Cause.** Two independent problems:
1. `apps/web` called the free Render origin directly from the browser. The
   free instance sleeps after 15 minutes and, worse, its own keep-warm timer
   honoured `KEEP_WARM_QUIET_HOURS=3-5` (03:00–05:00 EAT), which is exactly
   when the owner tested. A cold start can exceed the 25 s retry budget, so the
   page fell through to the error state until a hard reload (a phone has none).
2. Even warm, Render's single free CPU serialises the home page's ten API
   calls: measured `/api/home` 0.5–4.3 s TTFB, course detail 2.1–3.2 s, and
   Playwright showed first course card at 9.8 s / course content at 8.6 s.

**Changes.**
- `functions/api/[[path]].js` + `apps/web/public/_routes.json`: same-origin
  `/api/*` Pages Function that proxies Render and edge-caches anonymous JSON
  reads (60 s fresh, stale-while-revalidate, in-isolate coalescing, stale copy
  on upstream failure, no cache for `Authorization` or `/pdf`). This removes
  the cross-origin preflight and makes repeat navigation milliseconds.
- `apps/web/src/lib/api.ts`: use the same-origin `/api` on `*.pages.dev`; send
  `Content-Type` only when a body exists; retry reads up to 8 attempts (~1
  minute) with feature-detected `AbortSignal`; never retry writes; storage
  access is exception-safe.
- `apps/web/src/app/page.tsx` and the course page: a "waking" hint after a few
  seconds; a network failure offers an in-place retry instead of a hard reload.
- `apps/api/src/main.ts`: keep-warm runs 24/7 (quiet window removed); the
  external cron now runs every five minutes at every hour.

**Acceptance evidence.** pending.

**T-052 evidence (2026-12-08, after `16e3b9f`).**
- Cloudflare Pages deployment finished and the live same-origin proxy answers:
  `GET https://syncourse.pages.dev/api/features` → 200 with
  `x-syncourse-proxy: pages`, `x-syncourse-cache: miss` then `hit`;
  `GET /api/home` → 200, miss 1.56 s then hit 0.60 s; `GET /api/courses/
  deep-learning-specialization` → 200 through the proxy. Browser requests now
  go to `https://syncourse.pages.dev/api/...` only — Playwright counted 8–9
  API requests, all same-origin, none to Render.
- Edge cache revalidation works: polling `/api/home` showed
  `age 74 stale` then `age 16 hit`, i.e. the background refresh replaced the
  copy instead of serving it forever.
- Signed-in reads use a private per-token cache: with an `Authorization`
  header the response is `cache-control: private, max-age=10` and `miss` then
  `hit`, while a different token gets its own `miss`. A live invalid-token
  request demonstrated the path; the real owner session could not be minted
  because this machine could not reach Neon, so the viewer-data assertions were
  covered by the local Worker harness instead.
- Local Worker harness (`/tmp/opencode/dls/proxy-test.mjs`) proved: anon miss →
  hit; stale copy served while upstream is down; cold miss returns 503 with
  `retry-after`; a 404 stays a 404; cookie/non-JSON responses are never cached
  and keep `Set-Cookie`; `/api/me/...` and `/download` bypass the cache; viewer
  cache keys are SHA-256 hashes, never tokens.
- Playwright on the live site: course page content at 4.08 s, back to home
  4.2 s, `/browse` no error; a fresh mobile context with the service worker
  blocked and the first **three** `/api/home` requests aborted still rendered
  the catalogue with no error page. This machine's link to Cloudflare is very
  slow (static HTML alone measured 1.9–11.3 s), so first-load totals are
  dominated by static assets; the API portion of a warm navigation is
  edge-cached.
- The keep-warm workflow now runs every five minutes at every hour and the API
  self-pings 24/7; `KEEP_WARM_QUIET_HOURS` is no longer read, so the Render env
  value that caused the 03:00–05:00 sleep is inert.

**Status:** done for the reliability/cold-start defect and the API navigation
cost. Residual first-load cost is static-asset download on a slow link, not the
API; a separate bundle-size pass is needed if that remains a problem.

---

## T-053 — Harden the system before handing the API to a penetration tester (owner request, 2026-12-08)

**Request (quoted).** "my freind who is learning cyber wanted to test our app,
api test, penetration test, and he needs our api end points, first i want to
make our system in vernerable and unpenetrable then i want to give him so that
he could test and find our loop hole and vernerable points."

**Acceptance.**
- A written security review of the API and web app: authentication,
  authorization, input validation, rate limiting, CORS, headers, uploads,
  webhooks, payments, file delivery, secrets and error handling.
- Every finding is either fixed in the tree, or recorded as accepted risk with
  a reason. No claim that any system is "impenetrable".
- A handover document listing the endpoints, auth boundaries, test accounts and
  rules of engagement, containing **no secrets**.
- The tester works against a staging deployment or with explicit permission and
  a scope, never unrestricted production payment/data testing.

**Status:** in-progress (staging provisioned and verified 2026-12-10; waiting
for the tester to run and for findings to be triaged). Runbook:
`docs/PENTEST-SETUP.md`, now a numbered guide with direct links and a
"what to send back" form (T-056).

**Staging ready (2026-12-10 04:23 UTC).**
- API: <https://syncourse-api-staging.onrender.com>; Render service
  `syncourse-api-staging` (`srv-dcd2fsc9v7es738o6b90`), Frankfurt, Free,
  auto-deploy off, no keep-warm, no `GITHUB_DISPATCH_TOKEN`.
- Database: separate Neon project, seeded with 8 demo courses. The public
  `demo1234` credential was disabled (`passwordHash = NULL` for the two seeded
  users). The Neon password was rotated after it was shared in chat; the
  Render `DATABASE_URL` was updated and the API re-verified.
- Accounts: `pentest_reader@example.com`, `pentest_premium@example.com`,
  `pentest_staff@example.com` — all verified; premium has `planType=premium`
  until 2027-01-09; staff has `isStaff=true`.
- Logins: all three returned 200 on `/auth/login` and the expected
  `isStaff`/`planType` on `/auth/me`.
- Lockout: five wrong passwords for the reader returned 401×4 then 429 with
  “Try again in 15 minutes”; the row showed `lockedUntil`; clearing it restored
  a 200 login.
- Passwords are not in the repo. They are in an owner-only `0600` file at
  `/tmp/opencode/pentest-accounts.env`; move them to a password manager and
  delete the file.

**Next action.** Owner sends the three passwords to the tester through a
password manager, plus the self-contained handover pack
`docs/PENTEST-TESTER-BRIEF.md` (target, accounts, auth, scope, checklist,
reporting template and the full 264-route inventory; no secrets). The tester
runs; findings are fixed or recorded here. Delete the staging service and Neon
project after the test (Render free hours are shared with production).

**Hardening implemented (2026-12-08 19:59 UTC).**
- Added `trust proxy` = 1 hop and `AppThrottlerGuard`: signed-in requests are
  keyed by user id, anonymous by the resolved client address. Previously every
  reader behind the Render/Pages proxy shared one 300/min bucket.
- Added a database-backed per-account login lockout: five wrong passwords lock
  the account for 15 minutes; a correct password clears an expired lock. The
  counter survives a redeploy.
- Scoped body limits: 15 MB only for `POST /api/images/upload`, 2 MB for
  `/api/admin/*`, 1 MB everywhere else (was 15 MB globally).
- Replaced `!==` secret checks with `timingSafeEqual`
  (`src/common/secure-compare.ts`) in all scan/guard/channel cron routes, the
  premium-expiry cron and the Telegram bot webhook. A missing secret now fails
  closed; the bot webhook refuses to run in production without one.
- Added `StaffGuard` to all four `/admin` controllers as defence in depth.
- Removed hand-parsed first-entry `X-Forwarded-For` from the admin audit log and
  the assistant quota; both use `req.ip` after the trusted hop.
- Wrote `docs/SECURITY-AUDIT.md`: scope, fixes, accepted risks, auth
  boundaries, test-account plan, rules of engagement and a generated 264-route
  inventory, with no secrets. The inventory was later regenerated with the
  TypeScript AST (the first regex draft mislabelled 34 routes, e.g.
  `PATCH /users/me` as Public); live 401/200 spot checks are recorded in §7.
- Wrote `docs/PENTEST-SETUP.md`: the staging runbook (Neon project, Render
  service env vars, seed, three accounts, verification, teardown). Committed in
  `96fd23f`.
- `npm audit`: 10 advisories (0 critical, 3 high, 7 moderate). High items are in
  Expo/`expo-router` build tooling, not the API runtime; the Nest `file-type`
  advisory is unreachable because the API has no multipart upload route. Fixing
  them needs a major Expo/Nest upgrade, recorded as accepted/monitor.
- Tests: `test:auth` 7/7, `test:admin-audit` 4/4, `test:secure-compare` 3/3,
  `test:errors` 4/4, `test:pipeline-watchdog` 5/5, `test:guard` 11/11,
  `test:payments` 8/8, plus `test:bot-format`, `test:vault-plan`,
  `test:content-guard`, `test:payment-alert`; API typecheck and production build
  pass.
- Shipped in `1745809` (hardening) and `6409750` (body-parser errors return
  413/400 instead of 500). Render deploy `6409750` is live.

**Live verification (2026-12-08 20:09 UTC, production).**
- `GET /api/health` → 200, `database: ok`.
- `POST /api/auth/login` with 2 MB of JSON → **413** `Request body too large`
  (was a 500 before `6409750`), proving the 1 MB default limit.
- The same 2 MB body to `POST /api/images/upload` → **401** `Missing bearer
  token`, proving the 15 MB route-specific limit parses and then rejects on
  auth.
- Temporary self-test user `pentest-selftest-20261208@syncourse.invalid`
  (created directly in the DB, then deleted): wrong passwords 1–4 → 401,
  wrong password 5 → **429**, correct password while locked → **429**. The row
  showed `lockedUntil` 15 minutes ahead; it and any sessions were deleted
  afterwards (0 rows remain).
- `GET /api/admin/courses` without a token → 401 `Missing bearer token`.
- Watchdog logs after deploy: `pipeline watchdog every 10 min: large guard +
  search index`, `watchdog: 17 archive(s) waiting for the large guard`,
  `index dispatch (watchdog) accepted`.

**Still open for T-053.**
- Owner to provision a staging API/database and the three test accounts, or give
  written production scope. Passwords go through a password manager, never the
  repo. The concrete steps are in `docs/PENTEST-SETUP.md`.
- Rotate secrets pasted during setup (Cloudflare token, GitHub dispatch token,
  any gateway key); prefer a fine-grained GitHub PAT for
  `GITHUB_DISPATCH_TOKEN`.
- The tester runs; findings are triaged and either fixed or recorded here.

**Rules for this task.** No offensive tooling against production, no real
payment attempts, no access to other readers' data, no denial-of-service
against the free Render instance. Findings are reported privately to the owner.

---

## T-054 — Check the status of the newly uploaded "Modern Computer Vision" course (owner request, 2026-12-08)

**Request (quoted).** "and also check the status of new uploaded course" with a
screenshot of the Telegram post in the General group: "🧠 Modern Computer
Vision™ PyTorch, Tensorflow2 Keras & OpenCV4", "⭐ 4.2 - 1170 votes", "Original
Price: $74.99", "Taught By: Rajeev D. Ratan", posted December 8.

**Acceptance.**
- Say whether the course exists in the catalogue, and if so its slug, status,
  price/currency, modules/lessons, files, Premium flag and channel post.
- Say whether the Telegram post is live and whether the catalogue copy matches
  it (title, instructor, rating, price, file count/size).
- Report any mismatch as a concrete finding; do not invent data that the API or
  database does not return.

**Status:** done.

**Evidence (2026-12-08 19:10 UTC, read-only).**
- Live catalogue: `GET /api/courses/modern-computer-vision-pytorch-tensorflow2-keras-and-opencv4`
  returns 200. It is Premium, published `16:13:23Z`, with 65 ZIP parts across
  57 modules, 12,928.9 MB total, rating 4.2 / 1170, real price **189 ETB**
  (big tier, founding phase; member prices 170 / 161 / 151 ETB), early access
  until 2026-12-15.
- Telegram: the course appears in the channel's `letter:M` digest
  (`https://t.me/syncourse1/158`, "65 files · 12.6 GB"). There is **no
  dedicated per-course channel post**: `ChannelPost` contains only `letter:M`
  (message 158) for it. The screenshot is the source forwarded post in the
  General group, not our channel post.
- Database `TelegramCourseLink` for the course: 65 rows, **65 `indexStatus =
  pending`**, **65 `scanStatus = pending`**, **19 vaulted**, **0 manifests**,
  0 indexed. The last `TelegramActivity` row is `16:15:45Z`; at `19:10Z`
  nothing had moved for ~2 h 55 min. Cleaning, indexing / "What's inside" and
  46 of 65 vaults are **not finished; the pipeline is stalled**, not actively
  running.
- Cause: every part is 30–765 MB, above the Bot API's 19 MB ceiling, so the
  API content guard skips them. The MTProto worker
  (`content-guard-large.yml`) is the only path for them, and Render's
  `GITHUB_DISPATCH_TOKEN` is empty, so ingest cannot dispatch it. The last
  visible scheduled run of that workflow was `15:35Z`, before the `16:13`
  upload. `index-large.yml` has no schedule at all, so manifests need an
  explicit run.
- Consequence: the course is already published, Premium and purchasable at
  189 ETB, and the digest advertises 65 files / 12.6 GB, while 0/65 files have
  been scanned or indexed and 46/65 are not vaulted. All 65 have a source
  `fileId`, so bot delivery can still work from the source chat, but no
  cleaning has happened.

---

## T-055 — Finish cleaning, indexing and vaulting the Modern Computer Vision pack (follow-up to T-054)

**Request.** From the owner's status question: the new course is published but
the pipeline is incomplete. Finish it before advertising it as clean.

**Acceptance.**
- `scanStatus` reaches `clean`/`cleaned` for all 65 parts (or each exception is
  recorded with a reason), `reviewNeeded` is resolved.
- `indexStatus` reaches `indexed`/`skipped` and `manifestJson` is present for every part, so
  the course page can show a real "What's inside".
- `vaultedAt`/`vaultFileId` are set for all 65 parts.
- A dedicated channel post exists for the course (or the digest is confirmed as
  the intended representation) and its claims match the DB.
- Evidence: SQL counts before/after and a live page check.

**Status:** done (verified 2026-12-09 04:13 UTC). Evidence below.

**Completion (2026-12-09 04:13 UTC).**
- Guard run `48150149118` returned `success`; all **65/65** parts are
  `cleaned`, each with `vaultedAt` set and a non-empty `manifestJson`.
  0 parts are `processing` or failed.
- Indexing: **65/65** parts are `indexed` (0 pending, 0 failed). Course-scoped
  run `48220619068` returned `success` (42m25s) after the earlier run hit the
  350-minute timeout. The global backlog drain continues in the background.
- Search proof: `GET /api/search?q=visualizing%20CNN%20filters` returns the
  course (`total: 1`), and the course has **2,433 `ContentChunk` rows across
  65 links**.
- Locked-viewer proof: `GET /api/courses/<slug>` returns 65 parts, 65
  manifests, **0 file ids and 0 file names**. `GET
  /api/payments/course/<slug>/access` returns `priceEtb: 189`, member prices
  170/161/151 ETB, `access.reason: "locked"`.
- Channel representation: the `letter:M` digest at
  `https://t.me/syncourse1/158` is the intended post; no dedicated per-course
  post was created, and the digest's claims match the DB (Premium, 57 modules,
  65 ZIP parts, 189 ETB).

**Work started (2026-12-08 19:29 UTC).**
- Dispatched `content-guard-large.yml` for
  `modern-computer-vision-pytorch-tensorflow2-keras-and-opencv4`
  (run `48142559133`, `workflow_dispatch`, `limit=24`, `clean=true`,
  `shard=bot`). It was `in_progress` when this entry was written.
- Dispatched `index-large.yml` for the same course (run `48142616085`);
  it is queued behind the shared `telegram-mtproto` slot.
- Added `PipelineWatchdogService`: the API (kept awake 24/7) checks the
  database every ten minutes and dispatches the large guard for
  `pending`/`too-large`/`failed`/stale-`processing` archives, the user shard
  above 1900 MB, and `index-large` for cleaned archives whose search index is
  pending. This does not depend on GitHub's scheduler, which was running the
  half-hourly guard only a few times a day.
- Added `PipelineService.dispatchIndexLarge()` and a generic active-run check.
- Added a six-hourly `schedule` to `index-large.yml` as a backstop and made its
  inputs safe for `schedule` events (GitHub leaves `inputs.*` empty there).
- Removed the now-inert 02:00–04:00 EAT quiet-window skips from
  `content-guard`, `content-guard-large`, `qr-guard`, `channel-sync` and
  `telegram-scan`; the API no longer sleeps.
- Added retries to the `content-guard` API calls so a cold Render start does
  not drop a whole batch.
- `npm run test:pipeline-watchdog -w apps/api`: 5/5 pass; API typecheck and
  production build pass.
- Next: set `GITHUB_DISPATCH_TOKEN` on Render so the watchdog can dispatch,
  then verify the run settles all 65 parts.

**Progress (2026-12-09 03:25 UTC).**
- Course-scoped run `48154853596` was **cancelled at the 350-minute job
  timeout** after 6h10m. It indexed 63 of the 64 remaining parts. The course is
  now **64/65 `indexed`, 1 `pending`** (`16. Visualizing What CNN's Learn`,
  462.8 MB, `cleaned`, vaulted, manifest present).
- The generic run that followed (`48216211083`) failed on an unrelated file
  after 29m50s; `48220081879` is in progress. Because the indexer sorts
  smallest-first, the one remaining 462 MB course part is far back in the
  global queue.
- Queued course-scoped run `48220619068` with `limit=1`; it is pending behind
  the active generic run and will index that last part when the MTProto slot
  frees. No cancellation of the running job (avoids leaving a half-closed
  MTProto session).
- Committed and pushed the hardening changes in `5f01ae4` (indexer scan
  filter, corrected 264-route inventory, live 401/200 evidence) and removed
  the one-off DLS workflow/scripts in `533304c`. Deleted the three `DLS_*`
  GitHub secrets; `gh secret list` confirms none remain.
- `GET /api/health` → 200, `database: ok` after both pushes.

**Progress (2026-12-08 20:57 UTC).**
- Indexing started. Generic run `48150164025` finished `failure` after
  43m56s with `15 indexed, 4 skipped, 1 failed`. The one failure is unrelated
  to this course (`c-intermediate-classes-interfaces-and-oop · 03 Association
  between Classes.zip`, a transient `Error in batch request`); it is marked
  `failed` and the watchdog will retry it. The non-zero exit is the worker's
  deliberate "some files failed, re-run" signal.
- Course-scoped run `48154853596` (`limit=65`, course slug) started once the
  generic run released the shared `telegram-mtproto` slot. At 20:57 UTC the
  course is 5 `indexed`, 60 `pending`; the run is still in `Index a batch`.
- Remaining: let the course run finish (or re-dispatch if the 350-minute job
  timeout is hit), then verify `indexStatus` is `indexed`/`skipped` for all 65
  and re-check the live page.

**Progress (2026-12-08 20:31 UTC).**
- Cleaning and vaulting are **complete**: guard run `48150149118` finished
  `success` (23m16s). DB now shows 65/65 parts `cleaned`, 65/65 with
  `vaultedAt` set, 65/65 with a non-empty `manifestJson`, 0 `processing`,
  0 failed. The guard chain did not need another run.
- Anonymous course API: 65 parts, **65 manifests**, 0 file ids, 0 file names.
  Sample manifest has 8 entries. The locked viewer still receives no download
  ids or links.
- `/api/payments/course/…/access`: `priceEtb: 189`, member 170/161/151 ETB,
  `access.reason: "locked"`. Live page returns 200 with the correct title.
- Remaining T-055 item: `indexStatus`. Generic `index-large` run
  `48150164025` started after the guard released the MTProto slot (limit 20,
  smallest-first). The course's smallest part is 30.4 MB, so a generic run may
  index only a few of its parts; a course-scoped run will be queued once this
  one finishes to cover all 65.

**Progress (2026-12-08 20:17 UTC).**
- `apps/api/prisma/large-file-worker.ts`: `whereFor()` now requires
  `scanStatus IN ('clean','cleaned','skipped')` before a file is indexed. The
  indexer previously selected by size only, so it could read a `pending` /
  `processing` archive and keep text from the pre-clean copy that the guard
  replaces moments later. `npm run typecheck -w apps/api` passes. Not committed
  yet (needs owner confirmation to push).
- Guard run `48150149118` is still working: 52/65 parts `cleaned` (each with
  vault + manifest), 13 `processing`, 0 `indexed`. No failures so far.
- Anonymous course API re-check: 65 parts, 51 with `manifest` (grows as parts
  finish), 0 with `id`/`fileName` — the locked viewer still gets no file IDs.
  `/api/payments/course/…/access` returns `priceEtb: 189`, member prices
  170/161/151 ETB, `access.reason: "locked"`.
- Live page `https://syncourse.pages.dev/courses/modern-computer-vision-…`
  returns 200 with the correct title/description meta. The body is
  client-rendered, so the API payload above is the checkable evidence.

**Progress (2026-12-08 20:10 UTC).**
- First guard run `48142559133` processed 24 parts; the chained run
  `48144698259` processed 24 more (48/65 cleaned, each with vault + manifest)
  and completed. Run `48150149118` started at 20:07:48Z and is processing the
  remaining 17.
- `index-large` run `48146098512` was cancelled when the guard queued a newer
  run in the shared `telegram-mtproto` group; the watchdog dispatched
  `48150164025`, which is pending behind the current guard run. It will run
  when the guard stops chaining.
- The watchdog also reports ~1,413 cleaned archives across the whole catalogue
  with `indexStatus = pending`. That backlog is now being dispatched every ten
  minutes; it is a background drain, not a T-055 blocker.
- Still to verify: all 65 parts `cleaned`/`clean`, `indexStatus` advanced,
  `vaultedAt` set, and a live page check of "What's inside".

**Progress (2026-12-08 19:53 UTC).**
- `GITHUB_DISPATCH_TOKEN` is set on Render (40 chars) and the `2a508a7` deploy
  is live. Watchdog logs confirm it started and dispatched:
  `pipeline watchdog every 10 min: large guard + search index`, then
  `watchdog: 17 archive(s) waiting for the large guard` and
  `index dispatch (watchdog) accepted`.
- DB: 34/65 `cleaned` with vault + manifest, 14 `processing`, 17 `pending`
  (was 24/24/17). The guard chain is still running (run `48144698259`).
- The watchdog also found a wider backlog: ~1,399 cleaned archives across the
  catalogue still have `indexStatus = pending`. It now dispatches the indexer
  every ten minutes until that drains; this is expected to take hours.
- `index-large` run `48146098512` is queued behind the shared `telegram-mtproto`
  slot and will run when the guard chain stops chaining.
- Still to verify: all 65 parts `cleaned`/`clean`, `indexStatus` advanced,
  `vaultedAt` set, and a live page check of "What's inside".

---

## T-056 — Step-by-step staging guide with links (owner request, 2026-12-09)

**Request (quoted).** "give me step by step guide with links so that i can
provide you what you wanted What still needs you (T-053 is blocked, not done)
You chose staging + three accounts. The runbook is in docs/PENTEST-SETUP.md;
the short version: 1. Create a separate Neon project … 2. Create a second
Render service … 3. Register pentest-reader, pentest-premium, pentest-staff …
4. Share only those three passwords via a password manager. Also rotate
anything pasted during setup. In particular, GITHUB_DISPATCH_TOKEN currently
holds a gho_… OAuth token; a fine-grained PAT limited to this repo with
Actions: write is the safer value. The 59 untracked apps/api/tmp-*.ts debug
scripts are still untouched."

**Acceptance.**
- A numbered guide in `docs/PENTEST-SETUP.md` with direct links for Neon,
  Render, the Blueprint, the SQL editor, the password manager and the GitHub
  PAT screen.
- Exact copy-paste commands for the schema push, seed, three registrations,
  verification SQL and login checks.
- A "what to send back" form that asks for the staging URL and login
  confirmation but never passwords or secrets.
- Correct account identifiers for this codebase: usernames allow only
  `[a-zA-Z0-9_]`, so `pentest_reader`, not `pentest-reader`.
- The seed's public `demo1234` staff credential is closed on staging.
- No secrets, real reader data, production payment keys or
  `GITHUB_DISPATCH_TOKEN` in the staging service.

**Status:** done (shipped 2026-12-10, after the owner asked for commit/push in
T-057). The guide, the Blueprint and the updated task list are in the same
commit.

**Evidence.**
- `docs/PENTEST-SETUP.md` §1–§9 and the troubleshooting table.
- `render-staging.yaml` parses as YAML (`python3 -c 'import yaml; …'` →
  `yaml ok`); it has no payment/OAuth/Telegram/Cloudinary keys and sets
  `PIPELINE_WATCHDOG=off`, `ASSISTANT_ENABLED=false`,
  `TELEGRAM_WATCHER_ENABLED=false`.
- All 10 unique external links in the guide returned HTTP 200 during the check
  (Neon console/docs, Render dashboard/docs, Bitwarden Send, GitHub PAT). The
  relative `./SECURITY-AUDIT.md` link resolves.
- Code check that the switches work: `pipeline-watchdog.service.ts:44` returns
  on `PIPELINE_WATCHDOG=off`; `draft.service.ts:238` disables the watcher on
  `TELEGRAM_WATCHER_ENABLED=false`; `assistant.service.ts:257` treats
  `ASSISTANT_ENABLED=false` as off.
- Code check that the registration identifiers are valid:
  `src/auth/dto.ts:12` allows only `^[a-zA-Z0-9_]+$`; the guide uses
  underscores and notes why.
- Default credential closure: `prisma/seed.ts:362` hashes `demo1234` for the
  staff demo user; the guide sets `passwordHash = NULL` for the two seeded
  users after seeding.

**Still open.** Owner runs §1–§7 and sends the form; then T-053 verification
and handover continue.

---

## T-057 — Provision staging from the owner's Neon project, answer the Render-hours question, commit and push (owner request, 2026-12-10)

**Request (quoted, connection string deliberately omitted).** The owner supplied
a PostgreSQL connection string and said: "here is what you needed and i think
you can do the rest by your self and my ask is the render-staging does it eat
our hours from 750 monthly or it is just one time for test only , commit and
push the changes you made".

The connection string is not reproduced here and was not committed. It was
rotated immediately after being shared in chat.

**Acceptance.**
- Apply the Prisma schema and seed the supplied Neon database.
- Create the staging Render service with no production payment, OAuth,
  Telegram, Cloudinary or workflow-dispatch credentials.
- Register and verify the three test accounts, grant the premium/staff roles,
  and prove all three logins plus the lockout.
- Explain whether staging consumes the 750 monthly free hours, in the guide.
- Commit and push the guide, the staging Blueprint and `TASKS.md`.
- No secrets in git, TASKS, docs or the final reply.

**Status:** done (2026-12-10).

**Evidence.**
- `prisma generate` + `prisma db push` + `npx tsx prisma/seed.ts` ran against
  the separate Neon database; seed output: 8 courses, 8 categories, 5
  lecturers.
- Seed's public `demo1234` login disabled with
  `UPDATE "User" SET "passwordHash" = NULL` for `demo@syncourse.app` and
  `selam@syncourse.app`; `SELECT` showed 2 users, both without a password.
- Render service created in the owner's existing workspace via the Render API:
  `syncourse-api-staging` (`srv-dcd2fsc9v7es738o6b90`), Frankfurt, Free,
  Docker, root `apps/api`, health `/api/health`, `autoDeployTrigger: off`.
  Deploy `dep-dcd2i12vcj2c73ba3t9g` reached `live`; health returned 200 with
  `"database":"ok"`. `render-staging.yaml` is the rebuild template; do not
  create a duplicate Blueprint while the service exists.
- Three registrations returned 201 with `requiresVerification: true`; SQL
  marked all three verified and set premium/staff. `/auth/login` and
  `/auth/me` returned 200 with reader `free`, premium `premium` (expires
  2027-01-09), staff `isStaff=true`.
- Lockout proof: five wrong passwords returned 401, 401, 401, 401, 429;
  `lockedUntil` was 15 minutes ahead; clearing it restored a 200 login.
- The Neon password was rotated with `ALTER ROLE neondb_owner`, the Render
  `DATABASE_URL` was updated, the service redeployed and premium login
  re-verified.
- Render free-hours answer is in `docs/PENTEST-SETUP.md` §3: 750 hours per
  workspace per month, shared with production, consumed only while awake;
  delete the staging service after the test.
- Committed and pushed as
  `chore(staging): add the pentest Blueprint and record the live staging setup`
  (see `git log -1 --stat`). CI and production health checked after the push.

**Still open.** Owner moves the three passwords from
`/tmp/opencode/pentest-accounts.env` into a password manager, gives them to the
tester, and deletes the file. Rotate `GITHUB_DISPATCH_TOKEN` to a fine-grained
PAT (T-053). Delete staging + Neon after the test.

---

## T-058 — Rotate the production database credential exposed in the session (security follow-up, 2026-12-10)

**Incident.** While checking that no staging secret had been committed, a
`grep` also matched the ignored local `apps/api/.env` and `.vercel` files and
printed the **production** `DATABASE_URL` into this session's tool output. It
was never tracked by git and was not committed, but it should be treated as
exposed to the session log.

**Acceptance.**
- Rotate the production Neon role password.
- Update the Render production `DATABASE_URL` and the GitHub Actions
  `DATABASE_URL` secret, plus the ignored local env files.
- Redeploy production, verify `GET /api/health` and a read-only DB endpoint.
- Record no secret value in this file.

**Status:** blocked — needs explicit owner approval because it changes a live
production service.

**Next command / owner action.** Say “rotate production DB”; then the password
is changed with `ALTER ROLE`, Render and the GitHub secret are updated, the
service is redeployed, and health plus a read-only query are checked.

---

## T-059 — Explain the 59 untracked `apps/api/tmp-*.ts` scripts (owner question, 2026-12-10)

**Request (quoted).** "what are those [The 59 untracked apps/api/tmp-*.ts
scripts remain untouched.]"

**Acceptance.** Say what the files are, whether they are part of the app,
whether they are safe to delete, and do not delete any without confirmation.

**Status:** done.

**Evidence.**
- Exactly **59** untracked files, **244 KB** total, all under `apps/api/` and
  none imported by `src/`. They are one-off scratch tools from the
  course-image/Telegram cleanup work:
  - **43** OCR/QR/leaked-handle/banner experiments: `tmp-ocr-*`, `tmp-qr*`,
    `tmp-scan*`, `tmp-debug*`, `tmp-checkqr`, `tmp-crops`, `tmp-ring`,
    `tmp-spans`, `tmp-words*`, `tmp-bench`, `tmp-metrics`, `tmp-audit`.
  - **11** sanitised-image upload / DB backfill / Telegram media refresh:
    `tmp-allpaint`, `tmp-backfill*`, `tmp-finalize-covers`,
    `tmp-make-rebackfill`, `tmp-paint`, `tmp-rebackfill`,
    `tmp-repaint-nine`, `tmp-update-tg-media`, `tmp-upload-images`.
  - **5** verification/manifest: `tmp-build-manifest`, `tmp-verify2`,
    `tmp-verify-finals`, `tmp-verify-live`, `tmp-verify-tg-posts`.
- They import `sharp`, `tesseract.js`, `jsqr` and app services directly, and
  read `DATABASE_URL`, `TELEGRAM_BOT_TOKEN` or Cloudinary config from the
  environment. Running them can mutate production data, so they are not
  suitable for CI or a normal commit.
- They are untracked because they were scratch tools; there is no test or
  build reference. The safe options are delete them, move them outside the
  repo, or ignore `apps/api/tmp-*.ts`. Nothing was deleted in this task.

---

## T-060 — One self-contained Markdown brief for the tester (owner request, 2026-12-10)

**Request (quoted).** "give me md file to send the tester so that we wont ask
me for any thing more after that , so give me all he needs in one md file then
i can send him".

**Acceptance.**
- A single Markdown file the owner can forward to the tester.
- It contains the staging URL, the three account emails, sign-in commands,
  scope, rules of engagement, environment quirks, a test checklist, a
  reporting template, accepted risks and the full route inventory.
- Per the owner's follow-up (“attached it in the md file … it is me first
  sending him”), the three staging passwords are embedded in the file so the
  tester needs nothing else. Because the file then holds credentials, it is
  gitignored and never pushed.

**Status:** done (2026-12-10). Local only; the credential-bearing file is
ignored by git.

**Evidence.**
- `docs/PENTEST-TESTER-BRIEF.md` (663 lines), marked **CONFIDENTIAL** at the
  top.
- Section 2 lists each account's email, password, role and permitted use; the
  sign-in block tells the tester to take the password from that table.
- Target, roles, auth commands, rate limits, cold-start and
  no-email/no-payments/no-Telegram/no-Cloudinary expectations are documented.
- Scope and safe-harbour wording, allowed/not-allowed actions, stop conditions,
  severity guide, evidence-redaction rules and a retest path are included.
- Appendix A embeds all **264** routes from the generated inventory.
- Secret scan: no production host, no database connection string, no `npg_`,
  no `gho_`/`github_pat_`, no Render/Neon API key. The only credentials are the
  three disposable staging account passwords.
- `git check-ignore -v docs/PENTEST-TESTER-BRIEF.md` →
  `.gitignore:65:docs/PENTEST-TESTER-BRIEF.md`, so it cannot be committed by
  accident.

---

## T-061 — Ignore the temp scripts and the credential-bearing tester brief (owner request, 2026-12-10)

**Request (quoted).** "add apps/api/tmp-*.ts to .gitignore. … and git ignor
this [docs/PENTEST-TESTER-BRIEF.md] so tha it does not get pushed if it is
going to hurm us it it is pushed but if not going to harm us good to go push
it".

**Acceptance.**
- `apps/api/tmp-*.ts` is ignored so the 59 scratch scripts stop appearing as
  untracked.
- `docs/PENTEST-TESTER-BRIEF.md` is ignored because it now contains the three
  staging passwords; it is never pushed.
- The safe, secret-free changes (`.gitignore`, `TASKS.md`) are pushed; the
  brief stays local.

**Status:** done (2026-12-10).

**Evidence.**
- `.gitignore` now contains `apps/api/tmp-*.ts` and
  `docs/PENTEST-TESTER-BRIEF.md` with a one-line reason for each.
- `git check-ignore -v apps/api/tmp-audit.ts` → `.gitignore:62`.
- `git check-ignore -v docs/PENTEST-TESTER-BRIEF.md` → `.gitignore:65`.
- `git status --short apps/api/tmp-*.ts | wc -l` → `0`.
- `docs/SECURITY-AUDIT.md` was left unchanged so the pushed docs do not link to
  the local-only brief.
- Pushed as commit `32fdf04` (`.gitignore` + `TASKS.md` only);
  `git ls-tree -r 32fdf04 --name-only` contains no
  `PENTEST-TESTER-BRIEF` entry.
- `git status --ignored` lists the brief as ignored, and it remains on disk at
  `docs/PENTEST-TESTER-BRIEF.md` for the owner to send.

---

## T-062 — Audit the Heroku / GitHub Student Pack suggestion (owner request, 2026-12-10)

**Request (quoted).** "do you now about heroku? … check it ,i think it is an
alternative to deploy syncourse ,it includes on github student pack".

**Acceptance.** Say whether Heroku is a real option, what it costs, what the
Student Pack covers, and whether Syncourse should move. Record the decision and
the reasons.

**Status:** done (research). Decision: do **not** migrate now.

**Evidence.**
- Heroku has had **no free plan** since November 2022. Current list prices:
  **Eco $5/mo** (512 MB, sleeps after 30 minutes idle), **Basic $7/mo**
  (512 MB, always on), **Heroku Postgres Essential-0 $5/mo** (1 GB, 20
  connections). Source: `heroku.com/pricing`, read 2026-12-10.
- The **GitHub Student Developer Pack** gives Heroku platform credits of
  **$13/month for 24 months ($312 total)**, but it needs a card on file and
  student verification, and the credit **expires after 24 months**. It covers
  Basic + Essential-0 ($12/mo).
- Syncourse already runs on **Render free** (Docker, Frankfurt, 512 MB) plus
  **Neon free**. Production keep-warm consumes most of the 750 Render hours;
  the only reason to move would be cold starts or quota, not missing features.
- Migration is **not a drop-in**: the API host is wired into
  `apps/web/src/app/layout.tsx` (preconnect) and the web/mobile API base, and
  the API is Docker-based on Render while Heroku would need a buildpack or
  container config for the npm-workspaces monorepo.
- 512 MB is the **same** as Render free; the API's sharp/tesseract/pdf
  dependencies make a smaller dyno risky.
- **Decision:** keep Render + Neon. Revisit only if Render cold starts or the
  750-hour quota become a real blocker; then trial Heroku Basic + Neon on
  **staging first**, behind a stable API domain, before touching production.
  Render Starter ($7) is the lower-risk equivalent if the only goal is
  always-on.

---

## T-063 — API documentation / Swagger question from the tester (owner request, 2026-12-10)

**Request (quoted).** "api documentation aleh ende like swagger" and "not only
the routes he was need full documentation like input(parametrs) esu binor tolo
test mareg yichalel kalhone gize yiwesdbgnal ena kechal bitazegajew" (forwarded
from the tester).

**Acceptance.** Full interactive documentation with request bodies and
parameters, available to the tester on staging, with production unchanged.

**Status:** done (2026-12-10). Deployed to staging only; production serves no
docs.

**Evidence.**
- `@nestjs/swagger@7.4.2` added; `SWAGGER_ENABLED` gate in `main.ts` mounts
  `/api/docs` and `/api/docs-json` only when the flag is `"true"`.
- The Swagger CLI plugin is widened to `dto.ts`, `.entity.ts` and
  `.controller.ts`, so inline DTOs are scanned too; the build now uses
  `nest build` so the plugin runs.
- Local checks: flag on → docs, JSON and bundled assets `200`; spec has **226
  paths / 78 schemas**; `/api/auth/login` body refs `LoginDto`
  (`email`, `password`); `/api/search` shows `q,limit,offset,type`. Flag off →
  both docs URLs `404`, health `200`.
- Live staging (`https://syncourse-api-staging.onrender.com`): `/api/docs`
  `200`, `/api/docs-json` `200`, `/api/health` `200`; docs CSP is the narrow
  self-only policy, every other response keeps `default-src 'none'`.
- Live production (`https://syncourse-api-wqif.onrender.com`): `/api/docs`
  `404`, `/api/docs-json` `404`, `/api/health` `200`.
- Deployed commit `06472ca`; staging deploy `dep-dcd4cj142hec73939j6g` is
  `live`; production auto-deploy is also live at the same commit with docs
  disabled.
- `render-staging.yaml` and `.env.example` document `SWAGGER_ENABLED`; the
  tester brief now links the live docs and says production does not serve them.

## T-064 — Cost/limit audit of making the GitHub repo private (owner question, 2026-12-10)

**Request (quoted).** "is our repo is public and in which way it may hurt us if
we make it private just tell me" / "does it affect our liveness/cold start, or
eat hours, or face a limit for use, what we lose by making it private compared
to public one".

**Status:** done — analysis only; no visibility change, no code change.

**Evidence (checked 2026-12-10).**
- `gh repo view`: `Hayredin950/syncourse` is `PUBLIC`, 0 forks, 0 stars.
- Actions load: 847 runs between 2026-11-18 and 2026-12-10, **7,302
  run-wall-clock minutes** (≈10,000 min/month). Top consumers: `index-large-files`
  51 runs/2,066 min, `content-guard-bulk` 41/1,452, `CI` 313/1,437,
  `content-guard-large` 74/1,020. `keep-warm` alone projects to ~1,066 min/month.
- GitHub Free private allowance: **$12 included compute** (≈2,000 Linux
  minutes) + **500 MB** artifact storage. Public-repo runners are free.
- Artifacts now: 113 artifacts / **1.84 GB** (Android 672 MB, macOS 572 MB,
  Windows 313 MB, Linux 281 MB). Over the 500 MB private cap.
- Releases: main repo hosts `v0.5.6`, `v0.5.3`, `app-latest` with all five
  assets; `apps/mobile-expo/app/download.tsx:8` hardcodes
  `github.com/Hayredin950/syncourse/releases`. `syncourse-downloads` is public
  with identical assets and is what `apps/web` and `apps/mobile` already use.
- Integrations: Render prod + staging both record
  `repo=https://github.com/Hayredin950/syncourse`; Vercel projects
  `syncourse-web` and `syncourse-api` are linked to this repo.
- Features currently **off/unused**, so no immediate loss: secret scanning,
  push protection, Dependabot security updates, Pages (404), branch protection.
- Liveness: keep-warm has three layers (API self-ping every 4 min, Actions
  every 5 min, cron-job.org job 9032837 every 5 min). Repo visibility does not
  change Render's 15-minute sleep or the 750-hour free quota.

**Not done.** Repo was not changed to private; no workflow, dependency,
release or integration was modified.

**Correction (2026-12-10).** A self-hosted runner was described in chat as
already present; that was wrong. `~/actions-runner/` holds only a truncated
`runner.tar.gz` (gzip EOF, never extracted), there is no `.runner`, no systemd
unit and no `Runner.Listener` process, the GitHub API reports
`total_count: 0`, and `.github/workflows/build-android-selfhosted.yml` is
untracked (`??`), so GitHub has never seen that workflow. Self-hosted is a
plan, not a running capability.

## T-065 — index-large-files workflow failing 57 of 60 runs (owner report, 2026-12-10)

**Request (quoted).** "work flow is failing an i get a lot of message see the
images" / "just fix the current failing problem".

**Status:** done (2026-12-10) — live run on `main` is green and the database
shows the eight files indexed.

**Root cause (verified, not guessed).**
- Every failing job ends in `prisma.contentChunk.createMany()` with
  `Error in batch request 1: Error occurred during query execution`. The
  worker sliced the message to 400 chars from the front, which cut it at
  `...query exe` and hid the cause.
- Reproduced against the staging Neon DB: 2,000 rows with one `\u0000` byte
  fail with Postgres `22021 invalid byte sequence for encoding "UTF8": 0x00`;
  the same rows without NUL insert normally.
- Source: `buf.toString('utf8')` on UTF-16/binary entries in the 8 large ZIPs,
  and no NUL sanitisation before insert.

**Fix.**
- `stripNul()` and BOM-aware `decodeText()` (UTF-16LE/BE) in
  `apps/api/prisma/lib/text-extract.ts`, applied in `chunkText`, `nameChunk`
  and every text reader.
- `apps/api/prisma/lib/chunk-store.ts` strips NUL from `text`, `sourceName`,
  `moduleTitle` and `sourceKind` — the one choke point both indexing waves use.
- `apps/api/prisma/large-file-worker.ts` now stores/logs the Prisma *cause*
  (`describeError`) instead of the boilerplate preamble.
- New `apps/api/prisma/lib/text-extract.test.ts` (5 tests) plus
  `test:text-extract` script.

**Evidence.**
- `npm run test:text-extract -w apps/api` → 5 pass, 0 fail.
- `npm run typecheck -w apps/api` → exit 0.
- `npm run build -w apps/api` → exit 0.
- Staging probe: 2,000 rows containing `\u0000` through `stripNul()` inserted
  in 27.4 s, stored text had no NUL, probe rows deleted (`cleaned: true`).
- Same 2,000 rows with the NUL left in place failed with 22021, which matches
  the production job logs.
- Live run `48607970669` on `a303262` finished **success** in 41 min:
  `done: 8 indexed, 12 skipped, 0 failed`. The eight files that used to fail
  all indexed (9–47 rows each).
- Database after the run: `indexed 276`, `pending 1376`, `skipped 302`,
  **`failed 0`**; `ContentChunk` 12,985 → **13,229** (+244, matching the run).
- Production Render deploy `dep-dcdea37lk1…` is **live** on `a303262`;
  `/api/health` 200. One green run is all that was pending.

**Not done.** Repo visibility, runners and other workflows untouched.

## T-066 — "build failed for syncourse-api" email does not match the service (owner report, 2026-12-10)

**Request.** Owner forwarded Render emails "build failed for syncourse-api"
(9:27 am, 9:41 am, 8:45 pm; the last names commit `fix(indexer)…` and
"Exited with status 127") plus a GitHub "No jobs were run" email.

**Status:** todo — needs the service link/workspace from the email.

**Findings.**
- Render workspace `tea-dcbo4rgm7kps73ct1jp0` ("Hayredin's workspace") holds
  exactly two services: `syncourse-api` and `syncourse-api-staging`.
- `syncourse-api` has **no `build_failed`** in its last 20 deploys. `a303262`
  is `live` (build 17:44:45–17:45:56, deploy live 17:46:25); `/api/health` 200.
- Staging shows no build after 06:29, so it is not that service either.
- The GitHub "No jobs were run" email is run `48604627296` on `6d456a3`,
  cancelled before its job started; not a new failure.
- `Exited with status 127` means a build command was not found. Since this
  workspace is clean, the email most likely belongs to another Render
  workspace/service with the same name, outside this API key's view.

**Update (18:28 UTC email, commit `6c414ed`).**
- Both services in this workspace were checked again: `syncourse-api` has no
  build after 17:46, `syncourse-api-staging` none after 06:29. `6c414ed`
  changed only `TASKS.md`, and `a303262` (same tree otherwise) built and
  deployed successfully from this repo's Dockerfile at 17:44.
- So the failing build is **not** this workspace. `Exited with status 127` is
  typical of a native-runtime build whose `npm run build` cannot find `nest` —
  i.e. an older duplicate `syncourse-api` service in another Render
  workspace/account connected to the same repo, auto-deploying on every push.

**Next.** Owner opens Render → workspace switcher (top-left) and checks the
other workspace for `syncourse-api`; either delete/suspend that duplicate or
give it the Docker build (`rootDir: apps/api`, `dockerfilePath: ./Dockerfile`).
The email's purple `syncourse-api` link opens that exact service.

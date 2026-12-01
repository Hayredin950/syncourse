# Growth, rewards and verifiable certificates — plan

This is a product/marketing/engineering plan, not a promise list. It is written
against what Syncourse actually has today and the honesty rule the rest of the
product follows: no invented counts, no fake urgency, no "free" that is not
free.

## 1. What already exists

| Area | Today |
| --- | --- |
| Premium | 1 / 3 / 6-month plans, owner-editable prices (`PlanPricing`), server-side proration on upgrades, expiry jobs |
| Gifts | `RedeemCode` + `RedeemRedemption`, admin console at `/admin/redeem-codes` |
| Promos | `Promotion` rows with placement, schedule window, view/click counters, admin console |
| Certificates | `Certificate` row per user+course, serial, public verification page `/certificates/<serial>`, generated PDF at `/api/certificates/<serial>/pdf` |
| Learning signals | lesson/file completion, download events, early access, assistant quota, public profiles |
| Telegram | join gate, `/links`, one-way delivery of each upload |

Missing: referral engine, rewards ledger, coupon/discount engine, streaks,
premium recognition beyond the nav pill, certificate QR/signature/revocation,
and a lifecycle messaging system.

## 2. Principles

1. **Every number is real.** Counts appear only when they are true and large
   enough to be meaningful (e.g. hide "12 learners" but show "1,240").
2. **Urgency is a fact, not a trick.** A countdown is driven by a stored
   `endsAt` and shown in the reader's timezone; it never resets.
3. **Rewards are value, not lottery.** No spin wheels, no random drops, no
   "invite 50 friends" pyramids.
4. **Premium feels special without excluding.** Recognition is visible but
   tasteful; free readers never see a wall where a locked door would do.
5. **Every reward has a cost owner and an abuse limit.** Points and days expire;
   caps are written down before launch.

## 3. Funnel and the one metric

```
Telegram / search / referral
        ↓
Visit a course page  ──►  sign up
        ↓
First unit completed   ← activation metric
        ↓
Weekly learning habit  ← North Star: weekly active learners who complete ≥1 unit
        ↓
Premium (1m → 3m → 6m)
        ↓
Certificate, referral, renewal
```

North Star: **weekly active learners completing at least one unit**. Premium
revenue follows it; chasing installs alone would reward the wrong behaviour.

Supporting metrics: activation rate (signup → first unit), D7/D30 retention,
free→premium conversion, ARPU, churn/renewal, referral K-factor, promo uplift
vs. a holdout, certificate shares, refund rate, support tickets per 100 users.

## 4. Programs and exact mechanics

### 4.1 Premium recognition — make members feel it

Already present: gold nav pill, early access window, larger assistant quota,
members' room link, certificates.

Add, in order:

| Mechanic | Rule | Why |
| --- | --- | --- |
| Profile badge | Opt-in gold "Premium" pill next to the display name on the public profile | Status is social; opt-in avoids pressure |
| Member ring | Thin gold ring around the avatar for active members | Constant, quiet reminder of belonging |
| "Since" line | "Premium since 12 Nov 2026" on the profile | Endowment: a date feels like membership |
| Early access | Keep the existing window; label it "Members see it first" | Real, verifiable privilege |
| Certificate seal | Gold seal on the certificate; serial is verifiable | Pride + authority |
| Members' room | Telegram room, already linked; add a monthly AMA/office hour | Access to people is worth more than another PDF |
| Renewal thanks | On renewal, a short "thank you" card + 7 bonus days once per year | Reciprocity without discounting the product |

Guardrail: never sell the badge itself; it is a consequence of a pass, not a
separate SKU.

### 4.2 Streaks and goals — habit without guilt

- A streak counts a **day with a completed unit**, not an app open.
- Home shows "2 days · 12 min this week" with a small ring; no red shaming.
- One **streak freeze per month** is earned at 7 days (auto-applied once).
- Milestones: 7 days → 50 points + "Consistent" badge; 30 days → 7 Premium
  days; 100 days → 30 Premium days + "Relentless" badge.
- Weekly goal is chosen by the reader (3 / 5 / 7 units), editable, never
  auto-raised.
- Notification copy: "You're one lesson from keeping your 12-day streak" —
  true, specific, one per day maximum.

Why it works: loss aversion and consistency. Guardrail: a missed day must be
recoverable; never sell streak repairs for cash.

### 4.3 Referrals — both sides win, fraud pays nobody

- Every reader gets a permanent code and link
  `syncourse.pages.dev/r/<code>` (and the same code in the app).
- **Referee:** 7 days of Premium after verifying email, or 15% off their first
  paid plan if they prefer.
- **Referrer:** 14 Premium days, credited only when the referee **completes
  their first unit within 14 days** — not on signup.
- Caps: 3 rewarded referrals per rolling 30 days (max 42 days), lifetime cap 90
  reward days. Staff and the owner cannot earn.
- Anti-abuse: one reward per verified email and per device, no self-referral,
  no reward on refund/chargeback, manual review above 3 in a month, and a
  `ReferralReward` ledger that can be reversed with a reason.
- Copy: "Give a friend 7 days. When they finish their first lesson, you get 14."
  This is honest, reciprocal, and explains the condition.

Why it works: reciprocity + social proof, and it optimises for *activation*,
not raw signups.

### 4.4 Points — a small, legible currency

Name: **Sync Points**. One table, no hidden multipliers.

| Action | Points | Cap |
| --- | --- | --- |
| Complete a lesson/module | 5 | 50/day |
| First unit of the day | +5 bonus | 1/day |
| Write a course review | 20 | 3/week |
| Referral activates | 100 | 3/30 days |
| 7-day streak | 50 | per streak |
| Profile completed | 25 | once |

Redemption: 500 points = 7 Premium days; 1,500 = 30 days; 300 = a course
resource unlock. Points expire after 12 months of inactivity. Ledger rows are
append-only; balances are derived, never edited by hand.

Why: a visible progress economy makes small actions feel counted. Guardrail:
points must never be buyable with cash and never convert to cash.

### 4.5 Coupons, discounts and honest timers

A real `Coupon` model rather than ad-hoc strings:

```
code, kind (percent|fixed), value, currency, plans[], maxUses,
maxUsesPerUser, minSpend, startsAt, endsAt, active, stackable=false,
firstPurchaseOnly, newUserOnly, createdBy
```

Rules:
- Server validates and applies the discount at checkout; the client only shows
  the preview.
- A coupon is single-use per user unless `maxUsesPerUser` says otherwise.
- `endsAt` is stored in UTC; the UI shows the reader's local time and a live
  countdown only while `now < endsAt`. After expiry the UI says "Ended" and the
  server refuses it.
- No hidden auto-renew; the renewal date and amount are always shown.
- Launch offers: 20% off 6 months for 72 hours; 15% first month for new readers;
  win-back 30% off 1 month for 7 days after expiry. Each is a real window with a
  real end date.
- Student/teacher discount: 20%, manual verification once per year.

Why timers work: loss aversion and decision focus. Guardrail: one honest
deadline beats ten fake ones; never restart a timer for the same reader.

### 4.6 Lifecycle and win-back

| Trigger | Message | Offer |
| --- | --- | --- |
| Signed up, no unit in 48h | "Your first lesson takes 12 minutes" | none |
| 7-day streak | celebrate + badge | none |
| Premium expires in 3 days | "Your pass ends Friday" | none |
| Premium expired 7 days ago | "Your shelf is still here" | 30% off 1 month, 7 days |
| 14 days inactive | "Continue where you left off" | none |
| Certificate issued | "Your certificate is ready" | share prompt |
| Referral activated | "Your friend finished their first lesson" | days credited |

Channels: in-app bell + local notification (already exists), email, Telegram
(only users who linked). One marketing message per user per week outside
transactional mail. Unsubscribe is one tap.

### 4.7 Gifts

Keep redeem codes. Add a "Gift Premium" flow: buy a 1/3-month code, choose a
message, share a link. The recipient redeems into their account. This is a
high-intent seasonal channel (graduation, holidays) and has no discount cost.

## 5. Psychological levers, mapped honestly

| Lever | What the reader feels | Honest implementation | Do not |
| --- | --- | --- | --- |
| Loss aversion | "Don't lose my streak/shelf" | real streak, saved library, certificate | fake "expiring" warnings |
| Endowment | "This is mine" | library, notes, public profile, certificate | hostage data |
| Social proof | "People like me learn here" | real counts above a threshold, permissioned testimonials | invented numbers/reviews |
| Scarcity | "Decide now" | real cohort seats, real promo end | resetting timers |
| Reciprocity | "They gave me something" | free resources, 7-day trial, referral days | guilt-trip copy |
| Commitment | "I'm the kind of person who finishes" | weekly goal, progress, streaks | auto-raised goals |
| Authority | "This is credible" | verifiable certificates, named instructors | fake logos/credentials |
| Anchoring | "6 months is the smart buy" | 3 tiers, per-month math, best-value badge | fake "was" prices |
| Personalisation | "This is for me" | recommendations, continue-where-left-off | creepy tracking |
| Peak-end | "That felt good" | completion celebration, certificate, thank-you | confetti on every tap |

## 6. Marketing channels and calendar

1. **Telegram channel (primary).** Every upload already announces. Add a weekly
   "what's new" digest, a Friday mini-lesson, and a monthly member AMA. Pin the
   free starter course.
2. **SEO course pages.** Each course page targets "learn X in Amharic/English",
   with real syllabus, duration and outcomes. No word-count padding.
3. **Referral loop.** In-app card after the first completed unit, plus a share
   sheet with the reader's code.
4. **Partnerships.** Universities, Telegram study groups, bootcamps: a cohort
   code with a real expiry and a dashboard of redemptions.
5. **Certificates as distribution.** Every PDF carries a QR and verify URL; the
   share card says "Verify this certificate" — the certificate markets the
   product.
6. **Content.** Short lesson clips, instructor interviews, "how to study"
   guides. Repurpose into the channel and the app's resources.
7. **Launch calendar.** Certificate v2 launch → referral launch → streak/rewards
   → seasonal gift campaign → win-back automation.

## 7. Experiments and guardrails

Run one change at a time with a holdout:
- Pricing page: per-month framing vs. total price.
- Referral: 14/7 days vs. 7/7 days (reward cost vs. K-factor).
- Timer: visible countdown vs. "ends Friday" text only.
- Certificate: with QR vs. without (share rate).
- Win-back: 30% vs. free 7 days (revenue vs. reactivation).

Guardrails: refund rate, support tickets, unsubscribes, failed payments. Stop a
test if any guardrail degrades more than 10% relative. Minimum sample: 200
activated users per arm or two full weeks, whichever is later.

## 8. Data model and build plan

New tables:
- `Referral` (referrerId, refereeId, code, status, activatedAt, rewardDays,
  reversedAt, reason)
- `RewardLedger` (userId, kind, points/days, source, sourceId, createdAt,
  expiresAt) — append-only
- `Coupon`, `CouponRedemption`
- `Streak` (userId, current, longest, lastUnitDay, freezesLeft)
- `Certificate` additions: `status`, `revokedAt`, `revokedReason`,
  `learnerNameAtIssue`, `payloadHash`, `signature`, `keyId`, `templateVersion`,
  `pdfSha256`

API: `/referrals/me`, `/referrals/claim`, `/rewards/summary`,
`/coupons/validate`, `/admin/coupons`, `/admin/referrals`,
`/admin/rewards`, `/certificates/:serial` (exists), `/admin/certificates/:id/revoke`,
`/.well-known/syncourse-certificate-keys.json`.

Mobile: streak card on Home, rewards wallet in Me, referral sheet, coupon field
at checkout, premium badge on profile.

Admin: Coupons page, Referrals page with reversal, Rewards ledger, Certificate
revocation. Every write goes to `AdminAuditLog`.

Rollout order (each shippable alone):
1. Instrument events + streak (no rewards yet).
2. Coupons + honest timer + admin console.
3. Referral + ledger + abuse limits.
4. Points + redemption.
5. Lifecycle messages.
6. Certificate v2 (below).

## 9. Certificates — from "looks official" to "provably ours"

Today: serial + DB row + public page + PDF. Good, but a QR alone is not proof
and a decorative seal proves nothing.

Target: a certificate is a signed record whose PDF points at a public,
revocable verification page.

### 9.1 The record

Canonical payload, signed at issue:

```json
{
  "v": 1,
  "serial": "SC-7F3K9Q",
  "learner": "Name at issue",
  "course": "Course title",
  "issuedAt": "2026-12-01T10:00:00.000Z",
  "issuer": "Syncourse",
  "keyId": "cert-2026-01"
}
```

- Sign with **Ed25519** using a key held only by the API (`CERT_SIGNING_KEY`,
  base64, rotated by `keyId`). Publish the public key at
  `/.well-known/syncourse-certificate-keys.json`.
- Store `payloadHash = sha256(canonical JSON)` and `signature` on the row.
- Bind `learnerNameAtIssue`; later name changes never rewrite an issued
  certificate (the page can show both if needed).
- `status`: `valid | revoked`; revocation stores time, reason and staff id.

### 9.2 The PDF

Use the Premium template with **empty** name/course/date fields — the supplied
"Elegant Syncourse Completion Certificate" design, with its two placeholder
lines removed and the ruled lines kept, saved at
`apps/api/assets/certificate-template.png`. Generate server-side:

- Draw learner name, course title, issue date, serial.
- Draw a QR encoding `https://syncourse.pages.dev/certificates/<serial>`.
- Print the short fingerprint (`payloadHash` first 16 chars) and the key id.
- Keep a real signature line: either the signer's name/role or a scanned
  signature file that actually belongs to the signer. Never a decorative fake.
- Store the exact generated bytes (R2/DB) and `pdfSha256` so a downloaded file
  can be compared byte-for-byte.

### 9.3 The verification page

`/certificates/<serial>` (exists; extend it):

- Big **Valid** / **Revoked** state, with date and reason for revocation.
- Learner name at issue, course, issue date, serial, issuer, key id.
- "Authentic" means: record exists, status is valid, signature verifies against
  the published key, and the payload hash matches.
- A field to paste a fingerprint from a PDF: compare and say match/mismatch.
- Copy link, download PDF, "How to verify" explainer.
- The page never exposes email, user id or payment data.

### 9.4 What this stops

| Attack | Result |
| --- | --- |
| Edit the PDF name | Verify page still shows the issued name; fingerprint mismatch |
| Make a fake PDF with a new hash | No valid serial/signature in our DB |
| Copy a real serial onto another name | Page shows the real name |
| Screenshot a QR | QR only opens a public record, not a bearer token |
| Use a revoked certificate | Page says Revoked |
| Compromise the DB but not the key | Cannot mint a valid signature (until key access) |
| Compromise the key | Rotation + revocation; shortest practical key lifetime |

A hash alone is not enough (an attacker can hash a fake); the signature is what
links the record to Syncourse. The QR is convenience, not security.

### 9.5 Phases

1. **P1 (small):** QR on PDF, status field, revocation column + admin action,
   page shows Valid/Revoked, name-at-issue.
2. **P2:** Ed25519 signing + well-known key endpoint + signature check on the
   page + payload fingerprint; store PDF bytes and `pdfSha256`.
3. **P3:** Premium template integration (empty placeholders filled at render),
   template versioning, "verify a file" fingerprint tool, audit log.
4. **P4 (optional):** W3C Verifiable Credentials / Open Badges 3.0 export for
   interoperability with schools.

Acceptance: a real issued certificate verifies; a renamed PDF fails; a revoked
certificate shows revoked within one minute; the QR opens the page on a phone;
tests cover signature, tamper and revocation.

## 10. Risks

- **Discount addiction:** caps and one-off windows; never a permanent "sale".
- **Referral fraud:** activation-gated rewards, device/email limits, reversal
  ledger.
- **Points inflation:** expiry, caps, no cash conversion.
- **Certificate over-promise:** call it a "certificate of completion", not an
  accredited credential; say what was verified.
- **Notification fatigue:** one marketing message per week, quiet hours.
- **Price edits:** durations stay code-owned; only prices and best-value badge
  are admin-editable (already enforced).

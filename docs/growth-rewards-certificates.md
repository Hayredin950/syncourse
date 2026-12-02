# Growth, rewards and verifiable certificates — plan

This is a product/marketing/engineering plan, not a promise list. It is written
against what Syncourse actually has today and the honesty rule the rest of the
product follows: no invented counts, no fake urgency, no "free" that is not
free.

**Revision 2.1 (2026-12-01).** The owner accepted the direction but set
stricter rules: the admin must control every program and be able to stop or
reverse it; referral fraud must be assumed, including brand-new Google/GitHub
accounts; rewards must never hand out time-based Premium (one day can leak the
catalogue); referral rewards are single-course unlocks, not Premium days;
referee reward is 0% by default; per-course access is 6 months with download;
and prices must be market-based, with the previous and current price both
visible. Section 1.1 is now the controlling policy. Where a later section is
softer, Section 1.1 wins. A first market research pass is in D.2; the pricing
proposal it supported was superseded by revision 3.0 (D.3–D.4).

**Revision 3.0 (2026-12-02).** Payment fees were checked, the owner confirmed
zero content cost and free hosting, and the pricing hypothesis was replaced by
an approved launch ladder. The decisions now live in D.3 (founding and standard
prices, per-course bands, student/diaspora/bulk tiers, and the accepted
two-download monthly cap) and D.4 (TikurPay, Telebirr, CBE and gateway fees, the
real cost per sale, and the switch point between TikurPay modes). The earlier
499 / 1,349 / 2,499 proposal is withdrawn. The subscription books are now
implemented in `apps/api/src/payments/plans.ts`; per-course checkout and the
download cap are not wired yet.

## 1. What already exists

| Area | Today |
| --- | --- |
| Premium | 1 / 3 / 6-month plans, owner-editable prices (`PlanPricing`), server-side proration on upgrades, expiry jobs |
| Gifts | `RedeemCode` + `RedeemRedemption`, admin console at `/admin/redeem-codes` |
| Promos | `Promotion` rows with placement, schedule window, view/click counters, admin console |
| Certificates | `Certificate` row per user+course, serial, public verification page `/certificates/<serial>`, generated PDF at `/api/certificates/<serial>/pdf` |
| Learning signals | lesson/file completion, download events, early access, assistant quota, public profiles |
| Telegram | join gate, `/links`, one-way delivery of each upload |

Missing: an owner control plane, a fraud/abuse engine, a referral engine with
content-scoped rewards, a price-history/approval flow, per-course access, a
coupon/discount engine, streaks, premium recognition beyond the nav pill,
certificate QR/signature/revocation, and a lifecycle messaging system.

## 1.1 Owner policy (v2, 2026-12-01) — controlling rules

These rules override any softer mechanic later in this document. If a later
section conflicts with this one, this one wins.

### A. The owner controls every growth program

- **Born gated.** Each program (referrals, coupons, points, streaks, gifts,
  certificate issuance, per-course sales) gets its own server-side feature key
  at `admin` stage. Readers cannot see or call it until the owner releases it.
  Hiding UI is convenience, never the security boundary.
- **One Growth control page.** Master on/off per program, a global monthly
  reward budget, per-user caps, eligibility rules, the reward table, coupon
  limits, price history and the fraud queue in one place.
- **Emergency stop.** Pause all rewards, freeze referrals, stop coupon
  redemption, revoke unredeemed tokens, revoke a certificate and roll back a
  price, each with a reason. Every action writes to `AdminAuditLog` and to the
  domain ledger; nothing happens silently.
- **Override with a trail.** The admin can grant, deny, reverse or extend one
  specific reward or entitlement. The override carries an actor, a reason and a
  timestamp and is visible in the ledger.
- **No client-side authority.** Price, discount, eligibility, reward and
  access are recomputed by the API on every request. Web and mobile only render
  what the server returns.
- **Caps are written before launch.** When a global or per-user cap is reached
  the program stops; it never quietly overruns.

### B. Fraud is the default assumption

- A referral reward is earned only by a **paid** referral, after the payment is
  approved and the refund/chargeback window (14 days) has passed. Signups,
  trials and free accounts earn nothing.
- **Referrer eligibility:** Syncourse account age **at least 90 days** (3
  months) by default; the owner may set it between 60 and 365 days, with **60
  days as the absolute floor**. Plus a verified email, at least one successful
  paid subscription, no prior fraud flag, no reversed reward, and not a staff
  or owner account.
- **Real provider account age.** Check the identity provider where it can
  actually be checked, and store the result:
  - **GitHub:** `GET /user` returns `created_at`; require the GitHub account to
    be at least **90 days old** by default (60-day floor; owner may raise to
    365). Store `providerAccountCreatedAt` and re-check it when the reward is
    due, not only at signup.
  - **Google:** Google does **not** expose Google Account creation date through
    OAuth, the ID token or the People API. We cannot honestly claim to verify
    it. For Google-only referrers, the 90-day Syncourse tenure, paid
    subscription and the identity/device/payment checks below are the barrier;
    optionally require linking a GitHub account that passes the age check.
    Never show a "verified Google account age" badge.
  - A provider account created on the same day as the referral is a fraud
    signal. The provider account must pre-date the Syncourse account by at
    least the Syncourse tenure floor.
- **Referee eligibility:** the account was created after the referral visit,
  has a verified email, makes a first paid subscription, has no previous paid
  plan, and is not linked to the referrer by any identity signal.
- **One person, one reward.** Match on normalised email (including plus
  aliases), phone, Telegram id, Google/GitHub id, device id, payment instrument
  (bank account or Telebirr MSISDN), IP + user-agent cluster, and
  name/username similarity. Any shared signal freezes the reward for human
  review instead of paying it.
- **Self-referral is blocked** by those signals. A second account on the same
  phone, device, browser profile or payment method cannot reward the first.
- **Velocity:** at most 1 rewarded referral per 30 days, 3 per 12 months, and
  a lifetime cap of 3 course tokens. Anything above 1 in a month, any
  shared-device match, or a cluster of new accounts from one IP/device goes to
  manual review.
- **Clawback:** a refund, chargeback, failed payment or reversed subscription
  cancels the reward. If the course token was already used, the entitlement is
  revoked, the account is flagged and further rewards are blocked. Reversal is
  a first-class action, not a database edit.
- **Ring detection:** a nightly job clusters signups by device, payment
  instrument, IP and timing, and puts suspicious groups in the admin queue. The
  default is to pay nothing until a human clears it.
- **Terms of participation** state the account-age and paid-only conditions,
  the one-person/one-device/one-payment rule, and the right to reverse. There is
  no cash value and no transfer.

### C. Rewards are content-scoped, never time-scoped

The product is downloadable files. One day of Premium can become the whole
catalogue on a pirate channel. Therefore:

- **No referral, streak, point or coupon reward may grant Premium days.**
  Time-based access is the most expensive thing we can give away.
- **Referral reward = one course-unlock token per paid referral.** One friend
  buys Premium, the referrer receives one premium course (download access to
  that one course). Three paid referrals produce three tokens, not all-access.
  There is no bonus for the third.
- **Token rules:** bound to the referrer, non-transferable, exactly one course,
  expires 30 days after issue, cannot be stacked with a coupon, and cannot be
  exchanged for cash or subscription time. Unused tokens can be revoked in a
  fraud case.
- **Referee reward: 0% by default.** No discount, no free Premium days. The
  owner may explicitly enable a small first-purchase coupon later, but it must
  stay at or below 10% and is off unless switched on. The referral must be
  worth taking because the product is good, not because we gave away access.
- **Streaks and points:** recognition only in v1 (badges, profile status,
  optional leaderboard). Points may later buy a small coupon; they never buy
  course unlocks or Premium time.
- **Gifts:** full-price gift codes only. A gift is a sale, not a discount
  channel.
- **Every reward has a source, a cost, an expiry and a reversal path** in an
  append-only ledger.

### D. Pricing is owner-set, market-based and shown honestly

- **Market sheet first.** Before a price change, the owner records the local
  competitor set, a purchasing-power check, payment fees, content cost and the
  expected piracy loss. Prices come from that sheet, not from round numbers.
- **The shipped 149 / 349 / 549 ETB placeholders are gone; the launch ladder
  (D.3) is now the code default.** `plans.ts` ships two books — founding
  199 / 539 / 999 and standard 249 / 649 / 1,199 — and `PricingService` picks
  the active one from the founding window, then overlays `PlanPricing` so a
  dashboard save still wins. An owner override on a tier keeps that tier's
  price across the phase change until it is reset. A flat price for the whole
  catalogue is still rejected: a single download can leak a pack, so the
  subscription and the per-course prices are set separately and the
  subscription carries the download cap.
- **Admin controls:** each tier's ETB and USD price, the best-value badge,
  scheduled future prices, real-dated discounts and one-click rollback.
  Durations stay code-owned. Every change stores old price, new price,
  currency, effective date, actor and reason in `PriceChange`; the API charges
  only the current row.
- **Previous and current are both visible.** The plan page shows, for example,
  "Current 299 ETB · previous 249 ETB until 1 Dec 2026" only when a real
  `PriceChange` row exists. Never invent a "was" price and never show a
  countdown without a stored `endsAt`.
- **Increase or decrease:** the same history view applies in both directions.
  The reader sees what changed and when, and the old price is not hidden.
- **Per-course (future).** `Course.isPremium`, `price` and `originalPrice`
  already exist but are not wired to checkout. Planned model: each course is
  `free`, `included` (subscription) or `paid`; a paid course is bought once and
  grants `CourseAccess`; the all-access subscription includes every course and
  stays the better deal, capped at **2 course downloads per month** (D.3). A
  per-course price is set individually from the market
  sheet, never as one flat number. **Default access is 6 months (180 days) with
  download allowed.** There is no streaming player yet, so a download unlock is
  the only honest per-course delivery today. The owner can change the duration
  later, but a downloaded file cannot be recalled.
- **No dark patterns:** no fake strike-through, no resetting timer, no "last
  chance" that is not real, no hidden auto-renew.

#### D.1 Market sheet (the owner fills this before any price goes live)

| Input | What to record |
| --- | --- |
| Local competitors (5) | Name, offer, ETB price, duration, what is included, payment methods |
| Global references (3) | Udemy/Coursera/regional platform, localised price, what is included |
| Purchasing power | Typical monthly learning budget for a student and for a professional; employer-paid segment |
| Content cost | Acquisition/licensing, storage, Telegram delivery, support per learner |
| Piracy loss | Expected share of buyers who leak; replacement cost if a pack spreads |
| Payment fees | Telebirr/bank/card percentage + fixed fee per transaction |
| Conversion | Free-to-paid rate at each candidate price, from current data or a small real test |

Rules that follow from the sheet:

- **A single course sits below one month, and two courses sit above it.** This
  is the Udemy ladder the owner accepted: one course is 0.5–0.75× a monthly
  plan, so a one-course buyer is never punished, and two normal courses cost
  more than a month, so the subscription wins on breadth. A course must
  **never** reach the six-month plan. The earlier "course must be above one
  month" rule is withdrawn; it made the subscription look like the expensive
  option for exactly the buyer who should upgrade.
- **Long plans discount 10–20% against monthly, never more.** 3 months targets
  ~10–13%, 6 months ~16–20%. The old defaults broke this (3 months was ~22%
  off, 6 months ~39% off), which trained buyers to wait for the longest plan
  and made the catalogue look cheap. The launch ladder in D.3 fixes it.
- **No plan or course may be priced below its variable cost plus a stated
  margin.** With zero content cost and free hosting, the variable cost is the
  payment fee plus support time (D.4); the floor is low, so the real limit is
  demand, not cost.
- **Re-check the sheet quarterly and before every permanent change; record the
  date and the reason in `PriceChange`.**

#### D.2 Research pass — Ethiopian market, checked 1 Dec 2026

Public prices only, recorded for planning. Re-verify each one before it is used
in a live `PriceChange`; platforms change prices and some quotes are per month
while others are per module.

| Offer | Recorded price | What it is | Read-across |
| --- | --- | --- | --- |
| Gobez Academy | ~300 ETB/month | School grades 1–12, video + audio | Consumer learning sits at 200–400 ETB/month |
| Mella Path | ~199 ETB/month | Local online courses | Same band |
| MySeed | ~399 ETB/month | Local online courses | Top of the consumer band |
| Addis Chapter | 150 ETB per 90 days (as listed) | Exam/tutorial access | Very low; exam niche, not a catalogue |
| TeachEthiopia | 550 ETB per individual class; $15 international | Tutoring/classes | Per-class, not all-access |
| Ed Connect Ethiopia | 2,500 ETB per course (50% off yearly) | 50+ courses, one course at a time | Anchors a single course around 2,500 ETB |
| Udemy (global) | $19.99–$199.99 per course; personal plan from ~$13/month | Marketplace | Local resale listings ~2,000 ETB/course |
| Gebeya G-Subscription | 3,833 ETB/month for 6 months | Career-oriented tech program | Professional/career segment pays far more |
| SkillCloud Academy | 8,500 ETB for 2 months | Full-stack bootcamp | Bootcamp, not self-paced catalogue |
| DevVoltz | ~10,000–12,000 ETB | Coding bootcamp | Same |
| Yared Technology School | from ~9,500 ETB/month | Instructor-led tech school | Same |
| Nucamp (Ethiopia page) | from ~116,820 ETB | 12-week/28-week bootcamp | Ceiling reference only |

What the data says:

- The **consumer self-study band is 199–399 ETB/month**. The launch entry of
  199 ETB sits at the floor of that band and the standard 249 ETB at its lower
  middle; both are deliberately below MySeed's 399 ETB, and a 499 ETB entry
  would sit above the researched band with no evidence to support it for a new
  catalogue.
- **The 2,500 ETB per-course anchors are a different product.** Ed Connect and
  Udemy resale sell one premium course at a time with no all-access plan at our
  price point. Copying that absolute number would make one course cost more than
  six months of everything, which is the definition of a dominated offer. The
  per-course ladder here follows Udemy's **ratio** (course below monthly plan),
  not its absolute price.
- **At 149 ETB for a normal course**, two courses cost 298 ETB, more than the
  199 ETB month, and six months cost 999 ETB — about 6.7 normal courses. That is
  the Udemy shape: the course is an impulse buy, the subscription is the
  rational choice for anyone who wants more than one.
- **Career bootcamps (3,800–12,000 ETB/month or per program)** are a different
  product. They justify a later "career track" tier, not the base subscription.
- The shipped **549 ETB for 6 months** is 91.5 ETB/month, a ~39% discount. It is
  not a deal, it is a pricing error: it undercuts every reference, breaks the
  10–20% cap, and cannot fund support or takedowns. It must not survive the
  launch.

#### D.3 Approved launch pricing (2026-12-02)

The owner accepted this ladder, the two-download cap, and a founding period that
ends at **90 days or 300 paid customers, whichever comes first**. The
subscription books are implemented: `FOUNDING_PLANS` is the shipped default and
`STANDARD_PLANS` takes over when the window closes. The date rule reads
`PRICING_FOUNDING_ENDS_AT` (set it at launch, e.g.
`2027-03-02T00:00:00Z`); the customer rule reads `PRICING_FOUNDING_MAX_PAID`
(default 300) and counts distinct approved payers.

**Founding price (days 1–90 or first 300 paid, whichever first).** This is a
real, dated offer, not a fake Udemy strike-through.

| Item | Founding ETB | Per month | Discount vs monthly |
| --- | ---: | ---: | ---: |
| 1 month | **199** | 199 | — |
| 3 months | **539** | 180 | ~10% |
| 6 months | **999** | 167 | ~16% |
| Small course (1–3 modules) | **99** | — | — |
| Normal course (most) | **149** | — | — |
| Big course (8+ GB / 30+ modules) | **189** | — | — |
| Student, 1 month (verified) | **149** | 149 | 25% |
| Diaspora, 1 month | **$6.99** | — | card only |

**Standard price (after the founding period).**

| Item | Standard ETB | Per month | Discount vs monthly |
| --- | ---: | ---: | ---: |
| 1 month | **249** | 249 | — |
| 3 months | **649** | 216 | ~13% |
| 6 months | **1,199** | 200 | ~20% |
| Small course | **129** | — | — |
| Normal course | **179** | — | — |
| Big course | **219** | — | — |
| Student, 1 month (verified) | **179** | 179 | 28% |
| Diaspora, 1 month | **$6.99** | — | card only |

**Bulk seats (both periods).** 5–9 seats 15% off, 10–19 seats 20% off, 20+
seats 25% off. One invoice, named seats, one admin contact.

Why these numbers:

- A course is always **below one month** (149 < 199; 179 < 249), so a
  one-course buyer is not overpaying versus a subscription.
- **Two normal courses cost more than a month** (298 > 199; 358 > 249), so the
  second course pushes the buyer to subscribe.
- **Six months is ~6.7 normal courses** (999 ÷ 149; 1,199 ÷ 179). The
  subscription is the rational choice for a heavy learner without making the
  single-course buyer feel cheated.
- Long plans discount **10–20%**, not 39%. Per month: 199 / 180 / 167 founding
  and 249 / 216 / 200 standard.
- 199 is the psychological entry point in Ethiopia and the floor of the
  199–399 band; 249 standard leaves room for a verified student tier at 179.

**Download cap (accepted, non-negotiable).**

- A subscription includes **2 course downloads per month**. Extra course
  downloads cost **99 ETB** each.
- Subscription-granted access **ends with the subscription**. A separately
  purchased course keeps the 180-day download access rule.
- Each ZIP is watermarked with user id + order id, limited to 2 devices, and
  revoked on refund or chargeback.
- Without this cap, a 199 ETB month can download the whole catalogue and keep
  it. With it, a 1-month subscriber gets at most 2 courses (worth 298 ETB) for
  199, and a 6-month subscriber gets 12 courses (999 ETB, ~83 ETB/course) —
  bounded, still below the 149 ETB course price.

**Rules.**

- The founding offer ends on the earlier of the stored `endsAt` or the 300th
  paid customer. Both are real and visible; no resetting.
- Anyone who buys at a founding price keeps it until that term expires. A price
  change is announced 30 days ahead and stored in `PriceChange`.
- A course buyer who subscribes within 30 days gets the course price credited
  against the first subscription.
- Never price one course at or above the all-access monthly plan; never let the
  six-month plan cost less than ~5 normal courses.
- No A/B test below ~300 visitors/week — the result would be noise. Use
  sequential cohorts instead.
- The phase switch is automatic: `PricingService` counts distinct approved
  payers and compares the configured deadline on each 60-second refresh. The
  admin pricing page shows the active book, the deadline, and the customer
  count. A time-based test cannot be re-run by clearing a timer; the switch is
  one-way until the owner changes the configured deadline.
- After the move to standard prices, watch four weeks. If paid conversion falls
  more than 20% and MRR does not recover, revert or keep the student tier at the
  founding price.
- Per-course prices are still set individually from the sheet (D.1); the three
  bands above are defaults, not a flat price for every pack.

#### D.4 Payment fees and the real cost per sale

Checked 2026-12-02. This replaces the earlier assumption that every sale loses
about 2%.

| Route | What it charges | On 199 ETB | On 999 ETB |
| --- | --- | ---: | ---: |
| TikurPay 2% deposit mode | 2% per verified checkout, no monthly fee | 3.98 | 19.98 |
| TikurPay Starter | 200 ETB/month, 500 checkouts | 0.40 | 0.40 |
| TikurPay Growth | 500 ETB/month, 1,300 checkouts | 0.38 | 0.38 |
| TikurPay Pro | 1,000 ETB/month, 2,700 checkouts | 0.37 | 0.37 |
| TikurPay Annual Scale | 3,000 ETB/year, 9,000 checkouts | 0.33 | 0.33 |
| Telebirr merchant (online) | not published; agreement copy 0.5%, third-party report 0.8%, min 1 ETB, max 100 ETB, T+1 | 1.00–1.59 | 5.00–7.99 |
| CBE merchant | not published; CBE-to-CBE transfer ~0.58 ETB (sender pays), other bank ~8.82 ETB | — | — |
| Chapa | 2.5% | 4.98 | 24.98 |
| ArifPay | ~2.8% | 5.57 | 27.97 |
| LakiPay | 2.75% | 5.47 | 27.47 |
| FenanPay | 2.5% + 15% VAT = 2.875% | 5.72 | 28.72 |
| YagoutPay | 1% up to 1,000 ETB, 0.85% to 10,000, 0.75% above | ~2.00 | ~9.99 |

What follows:

- **TikurPay's 2% is only the pay-as-you-go mode.** Its plans are 0% per
  transaction: you buy a monthly quota of verified checkouts. The switch point
  is 10,000 ETB/month of sales (200 ÷ 2%), about 50 course sales at 199 or 25
  at 399. Below that, stay on 2%; above it, move to Starter.
- **Telebirr direct is cheap but manual.** At 0.5–0.8% it is 1–8 ETB per sale,
  but the rate is unpublished and reconciliation is on you. Keep it as a
  fallback, not the primary path, while TikurPay verifies CBE/Telebirr.
- **CBE merchant pricing is unpublished.** A direct CBE transfer costs the
  sender 0.58–8.82 ETB and the receiver nets the full amount, but it is manual.
  Do not build a manual CBE reconciliation queue; let TikurPay verify it.
- **Absorb the fee.** TikurPay's dashboard defaults the fee to the customer;
  switch it to the merchant and price it in. A surprise 4 ETB at checkout costs
  more trust than it saves.
- **Content cost is 0 and hosting is free.** The only variable cost is the
  payment fee plus support time. A 99 ETB course still nets ~97 ETB on the 2%
  mode and ~98.60 on a plan. Cost is not what limits the price; demand is.
- **Break-even is trivial.** The Starter plan (200 ETB/month) needs 2
  subscribers at 199 ETB. The real targets are 200–300 paying subscribers
  (~47,000–70,000 ETB MRR at standard prices) and a retention rate above 70%.
- **Tax.** Confirm with an accountant whether these prices must include VAT.
  If they do, a 15% VAT turns 199 into ~173 net; price accordingly.
- **FX.** ETB prices are reviewed quarterly against inflation. The USD tier is
  card-only and never mixed into ETB checkout.

### E. Certificates

- The admin can issue, revoke, un-revoke, reissue, rotate the signing key and
  change the template version; every action is audited.
- The public page shows status and name-at-issue immediately; a revoked record
  cannot be made valid by editing the PDF.
- A certificate is issued only for a completed course and is called a
  certificate of completion, never an accredited credential.

## 2. Principles

1. **Every number is real.** Counts appear only when they are true and large
   enough to be meaningful (e.g. hide "12 learners" but show "1,240").
2. **Urgency is a fact, not a trick.** A countdown is driven by a stored
   `endsAt` and shown in the reader's timezone; it never resets.
3. **Rewards are value, not lottery.** No spin wheels, no random drops, no
   "invite 50 friends" pyramids.
4. **Premium feels special without excluding.** Recognition is visible but
   tasteful; free readers never see a wall where a locked door would do.
5. **Every reward has a cost owner and an abuse limit.** Points expire, every
   content grant has an expiry, and caps are written down before launch.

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
| Renewal thanks | On renewal, a short "thank you" card + early access to the next drop once per year | Recognition without giving away time-based access |

Guardrail: never sell the badge itself; it is a consequence of a pass, not a
separate SKU.

### 4.2 Streaks and goals — habit without guilt

- A streak counts a **day with a completed unit**, not an app open.
- Home shows "2 days · 12 min this week" with a small ring; no red shaming.
- One **streak freeze per month** is earned at 7 days (auto-applied once).
- Milestones: 7 days → 50 points + "Consistent" badge; 30 days → 100 points +
  a profile ring; 100 days → 250 points + "Relentless" badge. **No Premium
  days** — see Section 1.1C.
- Weekly goal is chosen by the reader (3 / 5 / 7 units), editable, never
  auto-raised.
- Notification copy: "You're one lesson from keeping your 12-day streak" —
  true, specific, one per day maximum.

Why it works: loss aversion and consistency. Guardrail: a missed day must be
recoverable; never sell streak repairs for cash.

### 4.3 Referrals — paid, old accounts, content-only rewards

The earlier version of this section gave both sides Premium days. That is
withdrawn: it conflicts with Section 1.1C, and a single rewarded day can be
used to download the whole catalogue.

- Every eligible reader gets a permanent code and link
  `syncourse.pages.dev/r/<code>` (and the same code in the app). The code is
  useful for tracking before the reader is eligible, but it earns nothing until
  the conditions below are met.
- **Who can refer:** an account **at least 90 days old** by default (owner can
  set 60–365; 60 is the floor), with a verified email, at least one approved
  paid subscription, no fraud flag and no reversed reward. Staff and the owner
  cannot earn.
- **Provider age:** where the provider exposes it, the linked account must also
  be old enough — GitHub `created_at` at least 90 days by default (60 floor,
  owner may raise to 365), re-checked at reward time. Google does not expose
  account creation date; a
  Google-only referrer is covered by the Syncourse tenure, paid subscription
  and identity/device/payment checks, or may be asked to link a GitHub account
  that passes. A provider account created on the same day as the referral is a
  fraud signal.
- **Who counts:** a genuinely new reader who creates an account after the
  referral visit, verifies their email, buys their **first** paid plan, and
  keeps it past the 14-day refund/chargeback window. Free signups do not count.
- **Referrer reward:** **one course-unlock token** per paid referral. One paid
  friend = one premium course. Three paid friends = three courses, each a
  separate token. No all-access reward and no bonus for the third.
- **Referee reward: none by default.** No free Premium days and no discount
  unless the owner explicitly turns on a first-purchase coupon (hard ceiling
  10%, off by default).
- **Token rules:** one course, bound to the referrer, non-transferable, expires
  30 days after issue, no stacking with a coupon, no cash value. The admin can
  revoke an unused token.
- **Caps:** 1 rewarded referral per 30 days, 3 per 12 months, lifetime 3.
  Anything above 1 in a month, or any shared-device/payment/IP match, goes to
  manual review and is not paid automatically.
- **Attribution:** first valid referral link gets the credit for 30 days; once
  a paid subscription is approved and the refund window passes, the attribution
  is locked. A reader can never be claimed by two referrers.
- **Clawback:** refund, chargeback, failed payment or reversal cancels the
  token. If it was used, the course entitlement is revoked and the account is
  flagged.
- **Copy:** "When a friend you invite buys Premium and it clears the refund
  window, you get one premium course to download. It is one course per paid
  friend, capped at three a year." No countdown, no "unlimited Premium".

Why it works: it rewards real revenue, not signups, and the cost is a single
course rather than time-based access to everything. The 90-day floor also means
the program is deliberately dormant for brand-new accounts; see the note in
Section 8 before promising a launch date.

### 4.4 Points — a small, legible currency

Name: **Sync Points**. One table, no hidden multipliers.

| Action | Points | Cap |
| --- | --- | --- |
| Complete a lesson/module | 5 | 50/day |
| First unit of the day | +5 bonus | 1/day |
| Write a course review | 20 | 3/week |
| Paid referral clears the refund window | 50 | 3/year |
| 7-day streak | 50 | per streak |
| Profile completed | 25 | once |

Redemption in v1 is **recognition only**: profile badges, a ring, a
certificate-style "Consistent" mark. Points do not buy Premium days and do not
buy course unlocks. Later, if the owner enables it, points may buy a small
coupon (for example 500 points = 5% off one plan, capped once a year); that
still costs less than a course and cannot be combined with another discount.
Points expire after 12 months of inactivity. Ledger rows are append-only;
balances are derived, never edited by hand.

Why: a visible progress economy makes small actions feel counted without
turning the catalogue into a giveaway. Guardrail: points are never buyable with
cash, never convertible to cash and never redeemable for time-based access.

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
- Discount limits are owner-set and deliberately small: default 5%, hard
  ceiling 10% in normal operation, one coupon per reader, one use, no stacking.
  A launch offer is a real window with a stored start/end; it never restarts for
  the same reader.
- No automatic win-back discount. Win-back is a message first; a small one-time
  coupon (at most 5%) can be attached only if the owner turns it on.
- Student/teacher verification may exist, but at the same small ceiling and at
  most once per year. Verification is manual or document-based, not self-ticked.
- The admin can pause all redemption in one action and can void a coupon or a
  redemption with a reason; the ledger keeps the history.

Why timers work: loss aversion and decision focus. Guardrail: one honest
deadline beats ten fake ones; never restart a timer for the same reader.

### 4.6 Lifecycle and win-back

| Trigger | Message | Offer |
| --- | --- | --- |
| Signed up, no unit in 48h | "Your first lesson takes 12 minutes" | none |
| 7-day streak | celebrate + badge | none |
| Premium expires in 3 days | "Your pass ends Friday" | none |
| Premium expired 7 days ago | "Your shelf is still here" | no automatic discount; optional 5% one-time coupon if the owner enables it |
| 14 days inactive | "Continue where you left off" | none |
| Certificate issued | "Your certificate is ready" | share prompt |
| Referral clears | "Your friend's Premium is confirmed — choose your course" | one course token |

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
| Reciprocity | "They gave me something" | free resources, a starter course, a single course token | guilt-trip copy |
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
3. **Referral loop.** Show the share card only to eligible referrers (90-day
   Syncourse account, provider age where checkable, paid, no fraud flag), with
   a sheet that states the paid-only rule and the one-course reward.
4. **Partnerships.** Universities, Telegram study groups, bootcamps: a cohort
   code with a real expiry and a dashboard of redemptions.
5. **Certificates as distribution.** Every PDF carries a QR and verify URL; the
   share card says "Verify this certificate" — the certificate markets the
   product.
6. **Content.** Short lesson clips, instructor interviews, "how to study"
   guides. Repurpose into the channel and the app's resources.
7. **Launch calendar.** Owner control plane → certificate P1/v2 → price history
   and market sheet → per-course access → coupons (optional) → referrals (when
   eligible accounts exist) → streaks/points → seasonal gifts → win-back.

## 7. Experiments and guardrails

Run one change at a time with a holdout:
- Pricing page: per-month framing vs. total price.
- Referral: course token vs. no referral program (revenue per eligible
  referrer, fraud rate). Do not test Premium days; they are out of policy.
- Timer: visible countdown vs. "ends Friday" text only.
- Certificate: with QR vs. without (share rate).
- Win-back: message only vs. a 5% one-time coupon (revenue vs. reactivation,
  discount cost). No free days.

Guardrails: refund rate, support tickets, unsubscribes, failed payments. Stop a
test if any guardrail degrades more than 10% relative. Minimum sample: 200
activated users per arm or two full weeks, whichever is later.

## 8. Data model and build plan

New tables:
- `GrowthSetting` — one row per program (referrals, coupons, points, streaks,
  gifts, per-course sales, certificates): enabled, stage, monthly reward
  budget, per-user caps, eligibility JSON, updatedBy/updatedAt.
- `PriceChange` — scope (`plan | course`), target id, old/new amount,
  currency, effectiveAt, actor, reason, status (`scheduled | live | rolled
  back`). This is the only source for "previous price" in the UI.
- `CourseAccess` — userId, courseId, source (`purchase | referral_token |
  subscription | gift | admin`), startsAt, expiresAt (paid course default
  `+180 days`; subscription access follows the subscription), downloadAllowed,
  status. One row per grant; revocation is a status change, never a delete.
- `Referral` — referrerId, refereeId, code, attributedAt, firstPaidAt,
  clearsAt (paid + 14 days), status, tokenId, providerAgeCheckedAt, reversedAt,
  reason.
- Provider-identity fields on `User` (or a small `ProviderIdentity` table):
  `githubAccountCreatedAt` from GitHub's `created_at`, `googleLinkedAt` (when
  the account was linked, not its age), and `providerCheckedAt`. There is no
  Google account-age field because Google does not provide one.
- `ReferralRewardToken` — userId, courseId?, status (`issued | used |
  revoked | expired`), issuedAt, expiresAt, usedAt, revokedAt, reason.
- `RewardLedger` — append-only: userId, kind, points/token, source,
  sourceId, createdAt, expiresAt, actor, reason. Balances are derived.
- `FraudSignal` and `FraudCase` — subject, signal kind, hashed value, case id,
  status, evidence, reviewedBy/At. Signals are never shown to readers.
- `Coupon`, `CouponRedemption`.
- `Streak` — userId, current, longest, lastUnitDay, freezesLeft.
- `Certificate` additions: `status`, `revokedAt`, `revokedReason`,
  `learnerNameAtIssue`, `payloadHash`, `signature`, `keyId`,
  `templateVersion`, `pdfSha256`.

API:
- Owner: `/admin/growth` (settings + kill switches), `/admin/growth/pause`,
  `/admin/price-history`, `/admin/price-change`, `/admin/fraud-cases`,
  `/admin/referrals`, `/admin/reward-tokens`, `/admin/course-access`,
  `/admin/coupons`, `/admin/rewards`.
- Public: `/pricing/history`, `/referrals/me`, `/referrals/claim`,
  `/rewards/summary`, `/coupons/validate`, `/courses/:id/access`,
  `/certificates/:serial` (exists),
  `/.well-known/syncourse-certificate-keys.json`.
- Payment webhook: on approved payment, set `Referral.firstPaidAt` and
  `clearsAt = approvedAt + 14 days`; a scheduled job issues the token only
  after `clearsAt` and after all fraud checks pass.

Mobile and web UI: streak card on Home (recognition only), rewards wallet in
Me (points and token status), referral sheet that explains the 90-day tenure,
provider-age and paid-only rules, coupon field at checkout, per-course
"owned/included/free"
state, and the premium badge on the profile. The admin console gets **Growth
control**, **Price history**, **Fraud queue**, **Referral tokens** and
**Course access** pages. Every write goes to `AdminAuditLog`.

Rollout order (each shippable alone, each behind the `admin` feature gate):
0. **Owner control plane + audit + kill switches.** No public surface. This is
   the foundation every later step depends on.
1. **Certificate P1** (QR, valid/revoked status, name-at-issue, admin revoke,
   audit). Certificates are already public, so hardening them is the safest
   first visible change.
2. **Price history + scheduling + previous/current display + market sheet.**
   The launch ladder is implemented in `plans.ts` and `PricingService`; the
   research rows are approved for planning. Future changes still go through
   `PriceChange`.
3. **Per-course access** (free / included / paid, `CourseAccess`), behind the
   gate. The policy is decided in D.3 — 6-month (180-day) access, 2 course
   downloads per subscription month — implement it before enabling; a
   downloaded file cannot be recalled.
4. **Coupons** with real dates and the small ceiling, only if the owner wants
   them.
5. **Referrals** (paid-only, 90-day referrer plus provider-age check where
   available, course tokens). Build can happen before launch, but the program
   stays off until eligible accounts exist.
6. **Points and streaks** (recognition only).
7. **Lifecycle messages.**
8. **Certificate v2** (signature + key endpoint + PDF hash), then per-course
   bundles if the data supports them.

**The 90-day rule still has a launch consequence:** an account created today
becomes eligible around March 2027, and an eligible referrer also needs a paid
subscription and (where available) a provider account that is old enough. The
program is therefore dormant for brand-new accounts by design. Any lower floor
or bootstrap exception must be an explicit, audited policy change — not an
undocumented setting. The 60-day floor is the lowest setting in v1.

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

- **Time-based rewards leak the catalogue.** One Premium day can become every
  file on a pirate channel. Rewards are content-scoped (course tokens) by
  policy; there is no exception for streaks, points or referrals.
- **Referral fraud via multiple accounts/devices.** Paid-only triggers, the
  90-day referral tenure (60-day floor), provider-age checks where available,
  identity signals, velocity caps, manual review, clawback and an append-only
  ledger. The default is not to pay until cleared.
- **Provider age is not universal.** GitHub exposes `created_at`; Google does
  not expose account creation date, so a Google-only referrer cannot be judged
  by Google tenure. Compensate with Syncourse tenure, paid status and
  device/payment identity checks; never fake a "verified Google age" badge.
- **The 90-day rule still delays the program.** That is accepted for v1; any
  bootstrap exception must be explicit and audited.
- **Discount addiction.** Small ceiling, real dates, one use per reader, no
  automatic win-back sale, no permanent "sale".
- **Fake price anchoring.** "Previous price" comes only from a real
  `PriceChange` row; no invented strike-through and no countdown without a
  stored end.
- **Per-course piracy.** A downloaded file cannot be recalled. Per-course
  access duration and download policy are owner settings; the subscription
  remains the better value.
- **Admin power without a trail.** Every override, reversal, revocation and
  price change carries an actor, reason and timestamp in `AdminAuditLog` and
  the domain ledger.
- **Points inflation:** expiry, caps, no cash conversion, no content
  redemption in v1.
- **Certificate over-promise:** call it a "certificate of completion", not an
  accredited credential; say what was verified.
- **Notification fatigue:** one marketing message per week, quiet hours.
- **Price edits:** durations stay code-owned; only prices, currency,
  best-value badge and per-course price are admin-editable.

## 11. Decisions taken and remaining questions

**Taken in v2.1 (2026-12-01)**

- **Referrer tenure:** 90 days (3 months) by default; owner may set 60–365,
  with 60 as the absolute floor.
- **Provider age:** GitHub `created_at` at least 90 days by default (60 floor;
  owner may raise to 365). Google account age is **not exposed by Google**, so
  Google-only referrers rely on Syncourse tenure + paid + identity/device/
  payment checks, or on linking a GitHub account that passes.
- **Referee reward:** 0% by default. No free Premium days.
- **Per-course access:** 6 months (180 days), download allowed; no streaming
  player exists yet.
- **Price display:** previous and current prices are both visible from real
  `PriceChange` rows.
- **Reward:** one course-unlock token per paid referral, three paid referrals =
  three tokens, lifetime cap 3, 30-day expiry.

**Still need owner confirmation**

1. **Token redemption:** may a token be used on a course already included in an
   active subscription? Recommended: no, so a token is never wasted.
2. **Download expiry:** the 6-month per-course window can stop new download
   links, but it cannot remove a file already downloaded. Confirm that is
   acceptable without DRM.
3. **Market sheet:** the research pass is in **D.2**, the approved founding and
   standard ladder in **D.3**, and the fee analysis in **D.4**. Confirm the
   student-verification method (ID + Telegram account) before the 149 ETB tier
   goes live.
4. **Previous-price display:** permanent history line (recommended) or only for
   30 days after a change? Both are honest; the data source is the same.
5. **Provider-age strictness:** 90 days for both Syncourse and GitHub, with a
   60-day floor, is the current default. Confirm that is strict enough without
   blocking legitimate early users.

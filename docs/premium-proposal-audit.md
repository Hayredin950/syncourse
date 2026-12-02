# Audit of the forwarded premium / payments / support proposal

This is a decision record, not a plan to copy. Each forwarded suggestion is
checked against the code as it exists on 2026-12-02 and marked:

- **Already true** — the current implementation already does it.
- **Adopted** — implemented in this pass.
- **Worth doing** — accepted, but needs its own task/confirmation.
- **Rejected** — not true, not safe, or not worth the complexity.

The source files are listed so a reviewer can check each line.

---

## A. Premium page (`apps/web/src/app/premium/page.tsx`, `globals.css`)

| Proposal | Decision | Why |
| --- | --- | --- |
| Shorten the hero and put the price/CTA in it | **Worth doing** | The hero is already 300 px (250 px on mobile), not a full screen, and it already sits above the tabs. Adding a live "from X ETB" and a "Choose a plan" button is sensible, but it must use the server price, not a hard-coded one. |
| Replace the blurred background with real course covers | **Rejected** | It already uses real covers from `/home` (`heroImages`) in a three-up collage; only the blur/dim is applied so the text stays readable. The visuals are not fake. |
| Fix "The whole catalogue" headline | **Adopted** | Replaced with "Browse everything. Download 2 courses a month." and a sentence that says Premium is a fixed pass, not unlimited access. |
| Three plan cards side by side | **Worth doing** | The current selectable rows + sticky summary is a valid pattern and keeps the checkout CTA visible. Converting to cards is a visual preference, not a correctness fix; do it only with a mobile design (the summary can become a bottom bar). |
| Remove the right-hand summary box | **Rejected** | It holds the real checkout button and is `position: sticky`. Removing it would separate the price from the action. |
| Per-week price, downloads, "Best value", savings chip | **Already true** | `weeklyEtb`, `downloadsIncluded`, `isBestValue`, `savingsVsMonthly*` and `savingsVsBuying*` all come from the API. |
| 6-month saving says 208 ETB (17%) but 6 × 199 = 1,194 (195 ETB / 16%) | **Adopted (bug)** | Confirmed. The code used `durationDays / 30` (182/30 = 6.067). It now uses the advertised whole months, and a test asserts 195 ETB / 16%. See `T-004`. |
| "Access while signed in" is unclear | **Adopted** | Plan rows now read "30 days of Premium · no auto-renewal". |
| Remove "Limits enforced by the API" and tiny mono labels | **Adopted** | Replaced with plain sentences: "These limits are applied automatically by the server", and the no-auto-renew rule is now a normal line in the plan intro. |
| A one-option payment selector looks like a decision | **Adopted** | When only one rail is configured, the page renders a plain `.method-single` row with the rail names. Selectable cards remain for the multi-rail case. |
| Duplicate benefits (hero / table / What's included) | **Partly adopted** | The tabs already separate the long lists, so the duplication is not on one screen. Keeping the hero benefits is useful. Trimming them to three is optional. |
| Repeated ✓ on every "Included" row means nothing | **Rejected (already correct)** | The table already uses ✓ only when included, "—" otherwise, and plain text for limits (`payments.service.ts` comparison rows). |
| Orphan card in the 3-column "What's included" grid | **Adopted** | `activity-row--benefits` now wraps, so five cards share the row instead of leaving two empty slots. |
| Recommended Premium column is too weak | **Adopted** | The Premium column has a "Recommended" badge and keeps the tint. |
| Buttons under each comparison column | **Adopted** | Both tables now end with real actions: "Browse courses", "Choose a plan", and "Choose 1/3/6 Months". |
| Sticky table header | **Worth doing** | `position: sticky` on `thead th` inside `.compare-scroll` is a small CSS change but needs testing against the horizontal scroll on phones. |
| Cut the plans table to the rows that decide a choice | **Worth doing** | Price, per week, downloads, savings and member discount are the decision rows; the per-course cost and member price can move into a details row. This is a layout change, so it stays proposed. |
| Say what the savings assume | **Adopted** | A caption now states the monthly multiplication and the normal-course assumption (149 ETB in the founding book, live value). |
| Put the rules in a bordered "Good to know" box | **Adopted** | The grey footnote list is now a bordered box with a heading, using the server-provided notes. |
| "How it works" in 3 steps | **Adopted** | Added a three-step strip under the plan selector: choose a pass, pick courses, receive files in Telegram. |
| "How many courses do you need?" helper | **Worth doing** | Useful, but it needs real per-course and plan arithmetic and a test; not safe to fake. |
| Short FAQ | **Worth doing** | Content must match the published refund policy. Add with `<details>` after the policy wording is confirmed. |
| One-line refund/support promise near the pay button | **Adopted (support only)** | The link now says "we reply within 3 business days", matching the published Refund Policy. No new refund promise was invented. |
| Real course count ("Choose from 42 courses") | **Worth doing** | The total exists in `/courses` (`total`). Add it only from the live API so it cannot go stale on a static page. |
| Sticky section menu | **Worth doing** | The tabs can be made sticky with the existing `--sticky-top`; needs a scroll-offset check on mobile. |
| Body text 10–11 px is hard to read | **Partly adopted** | The paragraphs touched in this pass moved to 12–13 px. A full typography audit is still needed; do not blanket-change every label without checking the dense admin tables. |
| One accent colour for actions | **Already true** | Primary/gold is the action colour; plan selection and the recommended column use it. |
| Phone tables become stacked cards | **Worth doing** | The tables scroll horizontally today. Stacked cards are better but are a larger component change; propose separately. |

---

## B. Payments (`apps/api/src/payments/*`, `apps/api/src/admin/admin.service.ts`)

Current state, verified in code:

- Subscription and course orders both store the price at creation
  (`Subscription.amount`, `CourseOrder.amountEtb`), so a later price change
  does not silently turn a correct payment into an underpayment. **Price lock
  is already true for the order.**
- The gateway-reported `actualAmount`, rail, timestamp, reviewer, reason and
  metadata are stored on both order types.
- Underpayment keeps the real amount and leaves the row `pending` for manual
  review. There is no partial-payment ledger, no top-up window, no automatic
  activation on a second transfer.
- Overpayment is not split into "paid" + "excess"; it goes to review like any
  mismatch.
- Refunds have a policy and a status value, but there is no admin refund action
  that records who/when/why and returns the money.
- There is no unmatched-payments queue keyed by transaction ID/amount/time.

| Proposal | Decision | Why |
| --- | --- | --- |
| Append-only ledger against one order | **Worth doing** | Correct design, but it is a schema + admin + settlement change. Treat as its own project, not a hotfix. |
| Never unlock before server confirmation | **Already true** | Access is granted only by `AccessService.grantForOrder` after a verified/settled payment or an explicit staff approval. |
| Underpayment: hold, show "150 of 199", top-up window, auto-activate at total | **Worth doing** | Safe and honest. Requires a `Payment` ledger and a second-payment matcher. Until then the current manual review is the truthful fallback. |
| Tiny-shortfall tolerance set by the owner | **Worth doing (config, not code constant)** | Never hard-code a tolerance. Add an env/admin setting with a required reason and audit log. |
| "Paid the 3-month price on a 1-month order → offer the 3-month plan" | **Worth doing** | Good support guidance; implement as a suggestion in the review dialog, not an automatic switch. |
| Overpayment: activate and record excess | **Worth doing** | The user did nothing wrong; activate at the correct price and record the excess. Do not quietly keep it. |
| Refund or credit choice, 30-day default to credit | **Worth doing, with legal review** | The policy must say this; silently converting money to credit is not acceptable. |
| Refund only to the source account | **Worth doing** | This is the safe default and blocks refund fraud. |
| Fees on refunds | **Needs policy decision** | The current refund policy mentions crypto/USD fees; the live checkout is ETB/CBE/Telebirr/M-Pesa. This mismatch must be fixed before promising anything. |
| Unmatched payments queue | **Worth doing** | Needed for late/wrong-reference transfers. |
| Retry "payment received, verifying" instead of failing | **Already true for the hosted flow** | The status poll retries every 6 s and the webhook settles late callbacks. Keep the message honest when the gateway is still pending. |
| Admin queue with full ledger history and required reasons | **Already partly true** | The three-tab queue and review dialogs already record reason/reviewer/metadata. A ledger view is the missing part. |
| Monthly report of excess/credits/refunds | **Worth doing** | Only meaningful after the ledger exists. |
| Publish refund policy wording | **Do not publish yet** | The agent is not a lawyer and the current policy contradicts the ETB rails (crypto/USD). Have an Ethiopian lawyer/accountant review it. |

---

## C. Support (`apps/web/src/app/support/page.tsx`, bot)

Current state, verified in code:

- A ticket system already exists: `/support` lists the signed-in user's
  conversations, opens tickets, replies, and deep-links from a
  `support_reply` notification.
- The bot offers `/support` and the page links to it.
- There is no category selector on the web form, no email-to-ticket intake,
  and no published first-response SLA on the page beyond the admin-configured
  `hours`/`note`.

| Proposal | Decision | Why |
| --- | --- | --- |
| One ticket system behind app/bot/email | **Partly already true** | App + bot already share tickets. Email intake is missing and is a real gap. |
| Ticket number and status visible in app | **Already true** | Tickets render with status and message history. |
| Replies also sent to Telegram/email | **Already true for Telegram** | The reply notification deep-links back to the ticket. Email reply delivery needs checking before claiming it. |
| Group is not a ticket channel; delete posted receipts | **Worth doing (moderation policy)** | Add the published line and moderation rule; the bot already points people to `/support`. |
| Smart form pre-filled with account/plan/orders | **Worth doing** | The server already knows the user; pre-filling removes the worst support friction. Needs a small API addition. |
| Category selector | **Worth doing** | Payment / delivery / refund / account / content / other. Keep it optional so it never blocks a message. |
| "Contact support" button on Premium, locked downloads, pending payment, account | **Worth doing** | Some pages already link to `/support`; add the missing failure points. |
| Bot answers top issues automatically | **Partly true** | `/support` exists; canned answers for the top three need to be written and tested. |
| Role email + legal/copyright address | **Worth doing** | Operational, not code. Only publish an address that is actually monitored. |
| Published response times | **Partly true** | The refund policy promises 3 business days. Use that number everywhere; do not promise "fast". |
| Verify identity before disclosing | **Adopted (warning line)** | Added a line to the support form: support never asks for a password or sends a payment link in DM, and receipts must not be posted in the group. |
| Keep a record of every ticket/decision | **Already true** | Tickets and messages are stored; admin audit logs cover staff actions. |
| Close-the-loop "Did this fix it?" | **Worth doing** | Nice, but not before the category/prefill work. |

---

## D. What was actually changed in this pass

1. `apps/web/src/lib/static-params.ts` — paginates the catalogue so every
   course is statically exported (fixes the ML page falling back to the cached
   404).
2. `apps/web/public/_headers` — HTML revalidates; hashed assets keep their
   long cache.
3. `apps/web/src/app/globals.css` — readable tag pills; single-rail row;
   wrapped benefit cards; "Good to know" box; assumption caption; 3-step strip;
   table action spacing.
4. `apps/web/src/app/premium/page.tsx` — honest headline, plain-language
   labels, single-rail display, comparison actions, savings assumption,
   "Good to know" box, 3-step strip, 3-business-day support line.
5. `apps/api/src/payments/payments.service.ts` — savings use advertised whole
   months.
6. `apps/api/src/payments/payments.service.test.ts` — regression test for the
   6-month arithmetic.
7. `apps/web/src/app/support/page.tsx` — anti-phishing / receipt-safety line.

Everything else above is deliberately left as a task, not silently claimed.

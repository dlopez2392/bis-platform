# Billing: usage that reaches Stripe after the invoice is final (S8)

Tier: HIGH (billing). Status: PLAN, no production code written. Date: 2026-12-05.
Owner decision (2026-12-05): fix before the first paying client.
Today: `BILLING_ENFORCE` is OFF in production and no client pays yet
(`docs/runbooks/stripe-billing.md` section 0, step 11), so nothing here is a
live loss. It is a hole to close before one can be.

Labels: **OBSERVED** (my TEST-mode probe, 2026-12-05), **DOCUMENTED** (Stripe
docs, read 2026-12-05, URL given), **ASSUMPTION** (neither).

## 1. The problem, in code

- BIS reports usage on every 15-minute tick, oldest rows first, at most 200 and
  60 s per tick: `apps/web/src/lib/automations/passes/usage-report.ts:87` (hold),
  `apps/web/src/lib/automations/caps.ts:146-148` (`USAGE_REPORT_TICK_CAP`,
  `USAGE_REPORT_BUDGET_MS`).
- A row recorded 20 h ago or more is HELD from the tick and left to the nightly
  step (`USAGE_HOLD_AFTER_MS`, `packages/db/src/usage.ts:56`).
- A cycle invoice is created at period end and finalized 60 minutes later
  (runbook 9.13, S8; re-observed below).
- The nightly step compares BIS with the METER's summary, not the invoice
  (`meterTotal`, `apps/web/src/lib/billing/stripe-gateway.ts:478-490`), and treats a
  closed period as report-only (`nightly.ts:207-209`). It also returns at once with
  the switch off (`nightly.ts:61`).
- So a late event reads `match` while the final invoice lacks it
  (runbook lines 1067-1089, "Open item").

## 2. Probe results (Stripe TEST sandbox, test clocks, SDK stripe@22.6.2)

Setup mirrored BIS: one base price ($100) plus three metered prices on three
meters, graduated tiers with a free allowance (voice 10 free then 10 cents,
texts 20 then 5, chats 5 then 20), card `pm_card_visa`, period 30 days. P1 ran twice
(run 1 had no on-time baseline: its on-time events were refused, see O1, but its late
event ended in the same place; run 2 is the one tabled); P2 ran once. All test clocks, meters, prices and products were
removed (checked after: 0 clocks, 0 active meters, 0 active products, 0
customers). Scripts: `scratchpad/s8-probe/{lib,p1,p2}.mjs` (session-local, key
read from the key file inside the script, never printed; not committed).

**How "late" was sent.** A test clock holds Stripe's "now". I advanced the clock
past the period end and past the finalization, then called `meterEvents.create`
with a timestamp INSIDE the finished period. Ordering by the clock is exactly what
a late send is. Confidence: high that the clock-ordered behaviour is what Stripe
does; medium that live-mode processing lag matches the sandbox (see O5).

### P1. A late event

| Step | Observed |
|---|---|
| On-time usage (voice 30, texts 25, chats 8), draft at period end | Draft total $102.85 (voice 20 over = $2.00, texts 5 over = $0.25, chats 3 over = $0.60) |
| Invoice finalized | 3600 s after creation, paid at once |
| Late event: voice 10, timestamp in period 1, sent after finalization | Accepted (no error) |
| Meter summary for period 1 | **40** (the late 10 IS counted) |
| Period 1 invoice, re-read at once and +20 s | **Unchanged: $102.85** |
| Period 2 invoice (control event of 20 voice in period 2 was sent too) | Voice 20 = 10 free + 10 over = **$1.00**. The late 10 is NOT there (it would show 30 voice, $2.00) |

Answer: a late event lands **nowhere**. It is in the meter summary and on no
invoice. This is exactly the blind spot in runbook 9.13: `listEventSummaries`
counts it, so the nightly `match` is false comfort. DOCUMENTED the same way:
"Stripe might accept an event after finalization and include it in meter
summaries without updating the finalized invoice or adding the usage to the next
invoice" (https://docs.stripe.com/billing/subscriptions/usage-based/recording-usage-api,
read 2026-12-05) and "we don't add that usage to the finalized invoice or the next
invoice" (https://docs.stripe.com/billing/subscriptions/usage-based/configure-grace-period,
read 2026-12-05).

### P2. Holding the cycle invoice

| Step | Observed |
|---|---|
| Draft exists at period end + 2 min, `auto_advance: true`, `automatically_finalizes_at` = created + 3600 | yes |
| `invoices.update(auto_advance: false)` | draft stays draft; `automatically_finalizes_at` becomes null |
| Draft at +3 h and +26 h | still `draft`, subscription `active`; Stripe never releases it |
| Late voice 10 (timestamp in period 1) sent while held | meter summary 40; **draft lines unchanged** ($102.85), also +20 s later |
| `finalizeInvoice` | lines re-read: voice 30 over = **$3.00**, total **$103.85**. The late usage IS on the invoice |
| `invoices.pay` | paid; subscription stays `active` |
| Period 2 variant: `update(auto_advance: true, automatically_finalizes_at: end+6 h)`, late event at +3 h | stayed draft at +3 h; at +6 h Stripe finalized and charged by itself, total $103.00 = **the late usage included**, no BIS call needed |

Answers: (a) holding works, and usage that arrives while the invoice is a draft is
on it once finalized. (b) A draft's metered quantities are FIXED at creation and
are NOT refreshed while it is a draft; they are recomputed at finalization. So
never read a draft's lines as the bill. DOCUMENTED:
"By default, newly recorded usage appears on an invoice when it's finalized, and
not on the draft invoice" and "If the usage timestamp is for any time after the
creation time of the draft invoice, we append the usage to the next invoice"
(configure-grace-period page, read 2026-12-05). (c) `auto_advance:false` is an
unbounded hold: a broken BIS cron would stop a client's invoices forever.
(d) `automatically_finalizes_at` is a bounded hold that Stripe keeps by itself.

### Other things the probes showed

- O1. The sandbox validates a meter event's timestamp against the TEST CLOCK
  ("cannot be in future. Expected a timestamp less than or equal to <clock+300>"),
  not the wall clock. Live mode uses real time (DOCUMENTED: past 35 days, at most
  5 minutes ahead, recording-usage-api page). ASSUMPTION: live behaves like the clock does here.
- O2. Stripe's default finalization delay is 1 h and is also a SETTING:
  "You can set a delay of up to 72 hours", per rule ("Invoice is from a subscription
  cycle" and/or "Has a metered price"), dashboard only, account-wide
  (configure-grace-period page). The setting was NOT exercised (no API for it
  that I found; ASSUMPTION that none exists). What I saw is its output:
  `automatically_finalizes_at − created` = 3600 s at the default.
- O3. DOCUMENTED: if the live `invoice.created` webhook does not answer 2xx,
  Stripe delays ALL automatic finalization up to 72 h; setting your own
  `automatically_finalizes_at` switches that off
  (https://docs.stripe.com/billing/subscriptions/webhooks and
  https://docs.stripe.com/invoicing/scheduled-finalization, read 2026-12-05).
  Not probed. BIS must never rely on it, and must not subscribe to
  `invoice.created` and answer non-2xx on purpose.
- O4. Draft line quantities came out per tier ("10 × Tier 1", "20 × Tier 2"):
  billed quantity per price = the sum of its tier lines. Whether each line carries
  the price id (`pricing.price_details.price`) was NOT checked: ASSUMPTION, PR 1 verifies it first.
- O5. Meter summaries lagged: the first voice event took about 55-60 s to appear in
  `listEventSummaries` (18-20 polls of 3 s, both probes); texts and chats were
  immediate after. DOCUMENTED: "Stripe processes meter events asynchronously" (recording-usage-api page).
  Any hold must be much longer than a minute; 1 h leaves little room.
- The earlier probe script named in the brief is not in `scratchpad/stripe-probe/`
  (only `node_modules/stripe`, an unusable stub), so I wrote new ones.

## 3. Designs and their failure modes

**A. BIS holds each cycle invoice.** Add `invoice.created` to the live webhook
destination. On a cycle invoice, set `automatically_finalizes_at` = end + N h (the
bounded form; P2 shows it fires on time) and, once usage is flushed, finalize early.
- Needs the destination's event list changed (today exactly six,
  `HANDLED_WEBHOOK_EVENTS`, `stripe-gateway.ts:385-388`; runbook section 1 step 1).
- It fails in the exact case it exists for: the BIS endpoint down at period end
  means Stripe's 1 h default runs and the invoice finalizes unheld.
- Code in the money path (gateway write, webhook branch, a stamp column and a
  migration). `auto_advance:false` instead of the timer would hold forever (P2).
- Sets `automatically_finalizes_at` ourselves, which voids Stripe's own
  72-hour webhook-failure delay (O3).

**B. Check the invoice after it is final (detect, then fix by hand).** The nightly
step reads the closed period's cycle invoice, sums billed quantity per meter and
compares it with the meter total and BIS's own total. A shortfall is a new alerting
verdict and an owner item; the owner adds an invoice item by hand (the same posture
as runbook 9.10).
- Catches EVERY cause, including Stripe accepting an event and not billing it (A12).
- Does not prevent anything: the client's first invoice can be wrong, and the fix is
  a second charge or a credit.
- Must not judge a draft: its lines are frozen at creation (P2), so a draft read
  looks short when it is not.
- Runs only with `BILLING_ENFORCE` on (`nightly.ts:61`), unless that one check is exempted.

**C. Stripe's grace period (owner dashboard setting, zero code).** Set the
finalization delay for "subscription cycle + metered price" invoices to 48 h.
Stripe holds on its own timer; BIS's every-15-minute flush has two days instead of
one hour. P2's timer variant is the mechanism, observed.
- Not observable from BIS: nobody can see the setting is still set, or that it was
  ever set (the dashboard is the only place; ASSUMPTION).
- Does not cover an outage longer than the grace, nor rows already HELD at the period end
  (a row 20 h old is held, and closed periods never send held rows, `nightly.ts:207-209`).
- Charges land up to 2 days after the period end, and payment failures are noticed that
  much later.

## 4. Recommendation: C then B, with one optional follow-up

Do C (the cheap prevention) and B (the honest counter that makes C verifiable and
covers what C cannot). Not A: it needs a live destination change and is blind during a
BIS outage, the one time it matters; C holds on Stripe's clock with no BIS dependency.

1. **C (owner step, no code).** Grace period 48 h on subscription-cycle invoices with a
   metered price. (24 h is the alternative: still 24 times today's margin, one less day of
   delay; 72 h is Stripe's maximum.) Try it in the sandbox first (P3 below).
2. **B (code, PR 2).** The nightly step compares the final invoice, defers a draft, and
   records the grace actually applied (`finalized_at − created`), so a reverted setting shows
   up as a log line on the first period, not as a wrong bill.
3. **Optional PR 3.** While a closed period's invoice is still a draft, let the nightly
   step send that period's held rows the way it does for the current period. This is what
   covers an outage of 20 h or more across a period end. It touches the send path and
   assumption S7 (identifier uniqueness for 24 h), so it is separate and owner-gated.

Why this is enough for the first client: with C, usage reaches Stripe late only if BIS or
Stripe is down over about 20 h around the period end (then B reports it), and a wrong
invoice is a one-line owner fix, not a silent loss.

## 5. PRs (each under about 800 changed lines)

**PR 1. Runbook and probe record. LOW, about 150 lines.**
Docs only: record P1/P2/O1-O5 in `docs/runbooks/stripe-billing.md` 9.13 and replace its
"Open item" ("What Stripe then does ... was not observed") with the observed answer; 9.10
gains "a draft's lines are not the bill"; go-live checklist section B gains the grace
step (owner step 1 below). Also P3: with the dashboard setting applied in the SANDBOX,
re-run `p2.mjs`' first half and confirm a created cycle invoice shows
`automatically_finalizes_at − created` = the chosen hours. PR 1 also checks O4 (price id on
each line) and records it; PR 2 starts from that answer.

**PR 2. The invoice check. HIGH (billing, new verdict, migration), about 700 lines.**
- `packages/db/supabase/migrations/<new>_invoice_short_verdict.sql` via
  `pnpm --filter @bis/db migration:new`: widen `billing_reconciliations_verdict_check`
  (created in `0099_billing_pause.sql:101`) with `invoice_short`. Add it to
  `RECONCILIATION_VERDICTS` and `ALERTING_VERDICTS`
  (`packages/db/src/billing-reconciliations.ts:11-16`).
- Gateway: `closedPeriodInvoice({ subscriptionId, periodStartSec })` returning
  `{ id, status, createdSec, finalizedAtSec, lines: [{ priceId, quantity }] }`; real and
  `fake-gateway.ts` implementations, a bounded read like `meterTotal`.
- Pure `invoiceBilledQuantity(lines, priceIds, meter)` (sum of that meter's tier lines)
  and a pure `judgeInvoice({ invoiceQty, meterTotal, bisTotal })` in `reconcile.ts`.
- `nightly.ts`: in the closed-period branch (`nightly.ts:207`, window from
  `closedPeriodWindow`, `reconcile.ts:40`): if the invoice is not final, DEFER (save no
  row, so `closedPeriodWindow` returns the window again next night); if final, compare,
  save the verdict, log `finalized_at − created` and warn under the expected grace.
- Surface: `billing-view.ts:276` lists alerting rows with Stripe's meter total vs BIS, which
  would read as equal for `invoice_short`; add its own line under `billing.card.reconcile.*`
  in `apps/web/src/lib/messages.ts`, English and Spanish (usted), plain words.
- Open question for danlo: exempt this check from `BILLING_ENFORCE`? With the switch off the
  nightly returns at once, so a first period that closes before the switch is turned on is
  never checked. Recommendation: yes, read-only (it writes one row and one log line).

**PR 3 (optional). Flush a closed period's held rows while its invoice is a draft. HIGH, about 400 lines.**
Only if danlo wants outages of 20 h or more across a period end covered. Own plan first
(S7, double-bill risk); reuses PR 2's invoice read as the "still draft" test.

## 6. Owner steps (danlo)

1. Stripe LIVE dashboard, https://dashboard.stripe.com/settings/billing/invoice (page and menu
   names are from Stripe's docs read today, not re-read in the dashboard): Invoice finalization
   grace period, add a rule "Invoice is from a subscription cycle" AND "Has a metered price",
   delay 48 hours (or the hours chosen). Do the same in the sandbox first, for PR 1's P3.
2. Choose the grace: 24, 48 or 72 hours. **Decided 2026-12-05 (danlo): 48 hours.**
3. The live webhook destination is NOT changed: it stays at exactly six events. (Design A
   would have added `invoice.created`.)
4. Approve the `production-migrations` environment when PR 2's migration run asks (once per
   migration set; never through the API).
5. Decide the `BILLING_ENFORCE` exemption (PR 2) and whether PR 3 is wanted. **Decided 2026-12-05
   (danlo): the invoice check runs whether or not `BILLING_ENFORCE` is on** (it only reads and
   alerts). PR 3 not yet decided.
6. Before the first client's first period closes: confirm the nightly log shows the grace line
   (PR 2) and that it reads the hours chosen.

## 7. Tests that prove it, and mutation probes for the reviewer

PR 2 (`apps/web/src/lib/billing/reconcile.test.ts`, `nightly.test.ts`,
`stripe-gateway.test.ts`, `packages/db/src/__tests__/billing-reconciliations.test.ts`):
- `judgeInvoice`: equal quantities `match`; invoice below the meter total `invoice_short`
  (the P1 case: meter 40, invoice 30); invoice above is `ambiguous`, never `match`.
- `invoiceBilledQuantity`: ten free + twenty over on one price reads 30 (P2 numbers); the base
  price line and another meter's lines are ignored.
- Nightly: a DRAFT closed invoice saves no row and is read again next night; a FINAL one saves
  once and is not compared twice (the once-guard, `reconcile.ts:40`); a grace under the
  expected hours logs the warning; a missing invoice is `failed`, not `match`.
- DB: the check accepts `invoice_short` and still rejects an unknown word.
- Fake and real gateway take the same call shape (the pattern in `stripe-gateway.test.ts`).
- Honest counters (`nightly.test.ts`): `mismatched` counts it; a deferral counts nowhere.

Mutations that must each fail a test BY NAME:
1. `invoiceBilledQuantity` counts only the first tier line: the 30-quantity test fails.
2. Treat a draft as final: the "draft saves no row" test fails.
3. Drop the deferral but keep the save: the "read again next night" test fails.
4. Replace `invoice_short` with `match` when the invoice is lower: the P1-case test fails.
5. Remove the once-guard (always return the window): the "not compared twice" test fails.
6. Swap `finalized_at − created` for `finalized_at − period end`: the grace-warning test fails.
7. Add `invoice_short` to the db type but not the check constraint: the DB test fails.
8. Use `accounts.name` instead of the brand name in the new card line: the copy test fails.

A `-t` filter that matches no name skips the test silently; run each mutation with the test's
exact title and read vitest's summary.

## 8. What is not covered, said plainly

- The dashboard setting itself is not exercised by any probe; PR 1's P3 does it in the sandbox.
- Live-mode meter processing lag is ASSUMED to be near the sandbox's (about a minute).
- Credits for a short invoice stay manual (runbook 9.10); automatic correction on the next
  invoice needs tier math BIS does not have and would risk billing twice.
- Mid-month plan changes (B4) and held rows from closed periods (9.11) are separate holes.

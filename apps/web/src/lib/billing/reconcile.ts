import type { AccountBilling, Reconciliation, ReconciliationVerdict } from "@bis/db";
import type { InvoiceLine } from "./stripe-gateway";

/**
 * The nightly comparison's pure parts (M7a PR-4 plan G14, I9). The window a
 * night belongs to is NOT defined here: it is @bis/db's reconcileNightStart
 * (the most recent 08:00 UTC), the one function the agency's alert read keys
 * a night by too, so the two can never disagree (orchestrator ruling).
 */

/** Assumption S1 (unverified as a bound; PR-2 observed ~120 s in test
 *  mode): an event Stripe accepted this long ago is in its meter summary. */
export const RECONCILE_SETTLE_MS = 2 * 60 * 60 * 1000;

const MINUTE_MS = 60_000;
const ceilMinute = (ms: number) => Math.ceil(ms / MINUTE_MS) * MINUTE_MS;
const floorMinute = (ms: number) => Math.floor(ms / MINUTE_MS) * MINUTE_MS;

export type ReconcileWindow = { start: Date; end: Date };

/** The current billing period so far, on whole minutes (Stripe's summary
 *  times must be minute-aligned). Start CEILED, end FLOORED: an event in a
 *  partial minute at either edge is outside the window on BOTH sides, since
 *  BIS reads occurred_at in [start, end) and Stripe's event timestamp is
 *  floor(occurred_at in seconds). */
export function reconcileWindow(
  row: Pick<AccountBilling, "currentPeriodStart" | "billingStartedAt">, now: Date,
): ReconcileWindow | null {
  if (!row.currentPeriodStart) return null;
  const start = ceilMinute(Math.max(Date.parse(row.currentPeriodStart), Date.parse(row.billingStartedAt)));
  const end = floorMinute(now.getTime());
  return end > start ? { start: new Date(start), end: new Date(end) } : null;
}

/** I9: the just-closed period, compared once more, up to its end. `latest`
 *  is the newest stored row for this (account, meter). Null when there is
 *  none, when it already is the current period, or when it already reaches
 *  the current period's start (it was compared to its end before). A period
 *  that closed before its first ever row is never compared (plan G14,
 *  remaining gap 4). */
export function closedPeriodWindow(
  latest: Pick<Reconciliation, "windowStart" | "windowEnd"> | null,
  row: Pick<AccountBilling, "currentPeriodStart">,
): ReconcileWindow | null {
  if (!latest || !row.currentPeriodStart) return null;
  const currentStart = ceilMinute(Date.parse(row.currentPeriodStart));
  const start = Date.parse(latest.windowStart);
  if (start >= currentStart) return null;
  if (Date.parse(latest.windowEnd) >= currentStart) return null;
  return { start: new Date(start), end: new Date(currentStart) };
}

/**
 * Plan G14. BIS's settled usage MUST be in Stripe's total; its in-flight
 * usage MAY be; whether its held rows are is what this decides. Exact
 * integers only (assumption S5: a `sum` meter of whole numbers sums to a
 * whole number); a fraction is never rounded into an answer.
 *
 * The held rows are judged ALL or NONE, so every PARTIAL set at Stripe must
 * be ruled out first (review item 2): with held rows q1..qn (sum H, smallest
 * m), a total in [lo, hi] is "none at Stripe" only while it is below
 * lo + m (no single held row fits under it), and a total in [lo + H, hi + H]
 * is "all at Stripe" only while it is above hi + H − m (leaving out any one
 * held row cannot reach it). Anything else is ambiguous: stamping a partial
 * set loses usage, sending one bills it twice.
 */
export function reconcileMeter(
  bands: { settled: number; inFlight: number; heldQuantities: readonly number[] }, stripeTotal: number,
): ReconciliationVerdict {
  if (!Number.isInteger(stripeTotal)) return "ambiguous";
  const lo = bands.settled;
  const hi = bands.settled + bands.inFlight;
  const inRange = (x: number, a: number, b: number) => x >= a && x <= b;
  if (bands.heldQuantities.length === 0) {
    if (inRange(stripeTotal, lo, hi)) return "match";
    return stripeTotal < lo ? "stripe_under" : "stripe_over";
  }
  const held = bands.heldQuantities.reduce((sum, q) => sum + q, 0);
  // reduce, not Math.min(...spread): a long held list cannot overflow the
  // argument limit. heldQuantities is non-empty here.
  const smallest = bands.heldQuantities.reduce((min, q) => (q < min ? q : min), bands.heldQuantities[0]!);
  if (inRange(stripeTotal, lo, hi) && stripeTotal < lo + smallest) return "held_missing";
  if (inRange(stripeTotal, lo + held, hi + held) && stripeTotal > hi + held - smallest) return "held_at_stripe";
  if (stripeTotal < lo) return "stripe_under";
  if (stripeTotal > hi + held) return "stripe_over";
  return "ambiguous";
}

/**
 * S8 (docs/superpowers/plans/2026-12-05-billing-late-usage.md): a late meter
 * event lands in Stripe's meter summary and on NO invoice (probe P1), so the
 * meter total alone can read "match" while the bill is short. The final
 * invoice is the bill; these are the pure parts of comparing it.
 */

/** The grace the owner set in Stripe's dashboard on 2026-12-05 (finalization
 *  delay for subscription-cycle invoices with a metered price). No code sets
 *  it; the nightly step only checks that the invoices it reads got it. */
export const EXPECTED_INVOICE_GRACE_HOURS = 48;
/** An invoice finalized this much under the expected grace still counts as
 *  having had it (the timer is Stripe's, to the second at best). */
const GRACE_SLACK_SECONDS = 5 * 60;

/** One meter's billed quantity: the sum of its tier lines (a graduated price
 *  bills "10 x Tier 1" and "20 x Tier 2" as two lines of one price; plan O4).
 *  The base price and every other meter's lines carry another meterId. */
export function invoiceBilledQuantity(lines: readonly InvoiceLine[], meterId: string): number {
  return lines.filter((l) => l.meterId === meterId).reduce((sum, l) => sum + (l.quantity ?? 0), 0);
}

/** The exact usage period an invoice bills, in seconds: the earliest start and
 *  latest end of its METERED lines (the base price's line covers the NEXT period
 *  and is ignored). Stripe bills an event by its second, not by the minute the
 *  nightly window is rounded to, so BIS counts over THIS period, not the window.
 *  Null when no metered line carries a period: nothing to judge. */
export function invoiceUsagePeriod(lines: readonly InvoiceLine[]): { startSec: number; endSec: number } | null {
  let start: number | null = null;
  let end: number | null = null;
  for (const l of lines) {
    if (l.meterId === null || l.periodStartSec == null || l.periodEndSec == null) continue;
    start = start === null ? l.periodStartSec : Math.min(start, l.periodStartSec);
    end = end === null ? l.periodEndSec : Math.max(end, l.periodEndSec);
  }
  return start === null || end === null ? null : { startSec: start, endSec: end };
}

/**
 * The final invoice against BIS's own count of the SAME exact period. Below
 * what BIS settled (usage that MUST be at Stripe) is short: the client was billed
 * for less than was used. Above everything BIS recorded (settled, in flight and
 * held) is ambiguous. In between it matches, and the meter's own verdict stands.
 * The meter's total is deliberately NOT an input: a meter that counts MORE than
 * BIS with an invoice equal to BIS is Stripe over-counting (stripe_over), and
 * calling that short would send a person to bill the client twice. Exact
 * integers only, as reconcileMeter.
 */
export function judgeInvoice(
  q: { invoiceQty: number; bisSettled: number; bisCeiling: number },
): Extract<ReconciliationVerdict, "match" | "invoice_short" | "ambiguous"> {
  if (!Number.isInteger(q.invoiceQty)) return "ambiguous";
  if (q.invoiceQty < q.bisSettled) return "invoice_short";
  if (q.invoiceQty > q.bisCeiling) return "ambiguous";
  return "match";
}

/** The grace Stripe actually applied to an invoice: `finalized_at - created`
 *  (NOT the period end: the invoice is created at the period end, and the
 *  setting is a delay from creation). Null when Stripe gives no finalized_at. */
export function invoiceGrace(
  inv: { createdSec: number; finalizedAtSec: number | null },
): { hours: number; underExpected: boolean } | null {
  if (inv.finalizedAtSec === null) return null;
  const seconds = inv.finalizedAtSec - inv.createdSec;
  return { hours: seconds / 3600, underExpected: seconds < EXPECTED_INVOICE_GRACE_HOURS * 3600 - GRACE_SLACK_SECONDS };
}

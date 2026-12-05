import { describe, it, expect } from "vitest";
import { reconcileNightStart } from "@bis/db";
import {
  EXPECTED_INVOICE_GRACE_HOURS, RECONCILE_SETTLE_MS, closedPeriodWindow, invoiceBilledQuantity, invoiceGrace, invoiceUsagePeriod, judgeInvoice,
  reconcileMeter, reconcileWindow,
} from "./reconcile";

const iso = (d: Date | undefined) => d?.toISOString();

describe("the nightly window (plan G14, review I4; the ONE shared reconcileNightStart, orchestrator ruling)", () => {
  it("nightlyRunStart is the most recent 08:00 UTC: 07:59 → yesterday's, 08:00 → today's (mutation: local midnight → FAILS)", () => {
    expect(reconcileNightStart(new Date("2026-10-26T07:59:59.999Z")).toISOString()).toBe("2026-10-25T08:00:00.000Z");
    expect(reconcileNightStart(new Date("2026-10-26T08:00:00.000Z")).toISOString()).toBe("2026-10-26T08:00:00.000Z");
    expect(reconcileNightStart(new Date("2026-10-26T23:59:00.000Z")).toISOString()).toBe("2026-10-26T08:00:00.000Z");
    // Across a month edge.
    expect(reconcileNightStart(new Date("2026-11-01T03:00:00.000Z")).toISOString()).toBe("2026-10-31T08:00:00.000Z");
  });

  it("pins the settle margin at 2 hours (assumption S1; mutation: change it → FAILS)", () => {
    expect(RECONCILE_SETTLE_MS).toBe(2 * 60 * 60 * 1000);
  });
});

describe("reconcileWindow (the current period so far, on whole minutes)", () => {
  const NOW = new Date("2026-10-26T09:30:45.500Z");

  it("start is the later of period start and billing start, CEILED to the minute; end is now FLOORED (mutation: floor the start → FAILS)", () => {
    const w = reconcileWindow({ currentPeriodStart: "2026-10-20T10:00:30+00:00", billingStartedAt: "2026-10-01T00:00:00+00:00" }, NOW);
    expect(iso(w?.start)).toBe("2026-10-20T10:01:00.000Z");
    expect(iso(w?.end)).toBe("2026-10-26T09:30:00.000Z");
    // Billing started inside the period: its start wins, ceiled.
    const b = reconcileWindow({ currentPeriodStart: "2026-10-20T10:00:00+00:00", billingStartedAt: "2026-10-22T14:05:00.250123+00:00" }, NOW);
    expect(iso(b?.start)).toBe("2026-10-22T14:06:00.000Z");
    // Already on a minute: unchanged.
    const m = reconcileWindow({ currentPeriodStart: "2026-10-20T10:00:00+00:00", billingStartedAt: "2026-10-01T00:00:00+00:00" }, NOW);
    expect(iso(m?.start)).toBe("2026-10-20T10:00:00.000Z");
  });

  it("no current_period_start → null (mutation: fall back to billing start → FAILS)", () => {
    expect(reconcileWindow({ currentPeriodStart: null, billingStartedAt: "2026-10-01T00:00:00+00:00" }, NOW)).toBeNull();
  });

  it("end ≤ start → null (mutation: return an empty window → FAILS)", () => {
    // The period began inside this minute: ceil(start) = 09:31 > floor(now) = 09:30.
    expect(reconcileWindow({ currentPeriodStart: "2026-10-26T09:30:10+00:00", billingStartedAt: "2026-10-01T00:00:00+00:00" }, NOW)).toBeNull();
    // Exactly equal: 09:30 = 09:30.
    expect(reconcileWindow({ currentPeriodStart: "2026-10-26T09:30:00+00:00", billingStartedAt: "2026-10-01T00:00:00+00:00" }, NOW)).toBeNull();
  });
});

describe("closedPeriodWindow (I9: the just-closed period, once, to its end)", () => {
  const ROW = { currentPeriodStart: "2026-10-20T10:00:30+00:00" };   // ceiled: 10:01

  it("the newest stored row's window_start, up to the current period's start ceiled; null when the newest row IS the current period or already reaches its end (mutation: compare window_end with now → FAILS: a closed period is re-checked every night)", () => {
    // Last checked the night before rollover: compared once more, to the end.
    const w = closedPeriodWindow({ windowStart: "2026-09-20T10:01:00+00:00", windowEnd: "2026-10-20T08:00:00+00:00" }, ROW);
    expect(iso(w?.start)).toBe("2026-09-20T10:01:00.000Z");
    expect(iso(w?.end)).toBe("2026-10-20T10:01:00.000Z");
    // Already compared to its end (the row this function's own window wrote).
    expect(closedPeriodWindow({ windowStart: "2026-09-20T10:01:00+00:00", windowEnd: "2026-10-20T10:01:00+00:00" }, ROW)).toBeNull();
    // The newest row IS the current period.
    expect(closedPeriodWindow({ windowStart: "2026-10-20T10:01:00+00:00", windowEnd: "2026-10-26T08:00:00+00:00" }, ROW)).toBeNull();
  });

  it("no stored row, or no current period start → null (mutation: treat a missing row as a closed period → FAILS)", () => {
    expect(closedPeriodWindow(null, ROW)).toBeNull();
    expect(closedPeriodWindow({ windowStart: "2026-09-20T10:01:00+00:00", windowEnd: "2026-10-20T08:00:00+00:00" }, { currentPeriodStart: null })).toBeNull();
  });
});

describe("reconcileMeter (plan G14: settled MUST be at Stripe, in flight MAY be, held is what this decides)", () => {
  it("no held rows: Stripe between settled and settled + in flight → match; below → stripe_under; above → stripe_over (mutation: ignore in-flight → FAILS)", () => {
    const bands = { settled: 10, inFlight: 3, heldQuantities: [] };
    expect(reconcileMeter(bands, 10)).toBe("match");
    expect(reconcileMeter(bands, 12)).toBe("match");
    expect(reconcileMeter(bands, 13)).toBe("match");
    expect(reconcileMeter(bands, 9)).toBe("stripe_under");
    expect(reconcileMeter(bands, 14)).toBe("stripe_over");
  });

  it("held rows Stripe already counts → held_at_stripe (mutation: send them anyway → FAILS)", () => {
    // settled 10, in flight 0..2, held 5: present = [15, 17], missing = [10, 12].
    expect(reconcileMeter({ settled: 10, inFlight: 2, heldQuantities: [5] }, 15)).toBe("held_at_stripe");
    expect(reconcileMeter({ settled: 10, inFlight: 2, heldQuantities: [5] }, 17)).toBe("held_at_stripe");
  });

  it("held rows Stripe does not count → held_missing (mutation: stamp them → FAILS)", () => {
    expect(reconcileMeter({ settled: 10, inFlight: 2, heldQuantities: [5] }, 10)).toBe("held_missing");
    expect(reconcileMeter({ settled: 10, inFlight: 2, heldQuantities: [5] }, 12)).toBe("held_missing");
  });

  it("the two ranges overlap → ambiguous (mutation: prefer held_at_stripe on overlap → FAILS)", () => {
    // missing = [10, 14], present = [12, 16]: 12..14 is in both.
    expect(reconcileMeter({ settled: 10, inFlight: 4, heldQuantities: [2] }, 13)).toBe("ambiguous");
    expect(reconcileMeter({ settled: 10, inFlight: 4, heldQuantities: [2] }, 12)).toBe("ambiguous");
  });

  it("Stripe between the ranges → ambiguous (mutation: call it stripe_under → FAILS)", () => {
    // missing = [10, 11], present = [15, 16]: 13 is in neither.
    expect(reconcileMeter({ settled: 10, inFlight: 1, heldQuantities: [5] }, 13)).toBe("ambiguous");
    // Outside both: under and over still say so.
    expect(reconcileMeter({ settled: 10, inFlight: 1, heldQuantities: [5] }, 9)).toBe("stripe_under");
    expect(reconcileMeter({ settled: 10, inFlight: 1, heldQuantities: [5] }, 17)).toBe("stripe_over");
  });

  it("a non-integer Stripe total → ambiguous (mutation: Math.round → FAILS)", () => {
    expect(reconcileMeter({ settled: 10, inFlight: 0, heldQuantities: [] }, 10.4)).toBe("ambiguous");
    expect(reconcileMeter({ settled: 10, inFlight: 0, heldQuantities: [5] }, 14.6)).toBe("ambiguous");
  });
});

describe("reconcileMeter with SEVERAL held rows (review item 2: a partial set at Stripe is not a whole one)", () => {
  // settled 10, in flight 0..5, held rows of 3 and 5 (8 in all). Every
  // subset of the held rows at Stripe gives a total in [10, 23].
  const bands = { settled: 10, inFlight: 5, heldQuantities: [3, 5] };

  it("total 18 could be ALL held rows (10 + 8) or only the 5 with 3 in flight: ambiguous, never held_at_stripe (mutation: present = in [lo + held, hi + held] alone → held_at_stripe, FAILS: the 3 would be stamped and never billed)", () => {
    expect(reconcileMeter(bands, 18)).toBe("ambiguous");
  });

  it("total 13 could be NO held row (10 + 3 in flight) or only the 3: ambiguous, never held_missing (mutation: missing = in [lo, hi] alone → held_missing, FAILS: the 3 would be sent twice)", () => {
    expect(reconcileMeter(bands, 13)).toBe("ambiguous");
  });

  it("past every partial set the answers stand: 21 or more is held_at_stripe, under 13 is held_missing, and the edges are judged by the SMALLEST held row (mutation: the largest held row instead of the smallest → 20 and 14 decided, FAILS)", () => {
    // 20 = 10 + 5 in flight + only the 5; 14 = 10 + 1 in flight + only the 3.
    expect(reconcileMeter(bands, 20)).toBe("ambiguous");
    expect(reconcileMeter(bands, 14)).toBe("ambiguous");
    expect(reconcileMeter(bands, 21)).toBe("held_at_stripe");
    expect(reconcileMeter(bands, 23)).toBe("held_at_stripe");
    expect(reconcileMeter(bands, 12)).toBe("held_missing");
    expect(reconcileMeter(bands, 10)).toBe("held_missing");
    expect(reconcileMeter(bands, 24)).toBe("stripe_over");
    expect(reconcileMeter(bands, 9)).toBe("stripe_under");
  });
});

// S8 (docs/superpowers/plans/2026-12-05-billing-late-usage.md, PR 2): the final invoice, not the meter, is the bill.
describe("invoiceBilledQuantity (the sum of one meter's tier lines on the invoice)", () => {
  // The probe's voice price: 10 free then 20 over, two tier lines of one price (plan P2/O4), beside the base price
  // and another meter's lines.
  const lines = [
    { priceId: "price_base", meterId: null, quantity: 1 },
    { priceId: "price_voice", meterId: "mtr_voice", quantity: 10 },
    { priceId: "price_voice", meterId: "mtr_voice", quantity: 20 },
    { priceId: "price_sms", meterId: "mtr_sms", quantity: 25 },
  ];

  it("ten free and twenty over on one meter reads 30; the base price and another meter's lines are ignored (mutation: count only the first tier line → 10, FAILS)", () => {
    expect(invoiceBilledQuantity(lines, "mtr_voice")).toBe(30);
    expect(invoiceBilledQuantity(lines, "mtr_sms")).toBe(25);
  });

  it("a meter with no line on the invoice reads 0, and a null quantity counts as 0 (mutation: NaN from a null → FAILS)", () => {
    expect(invoiceBilledQuantity(lines, "mtr_chat")).toBe(0);
    expect(invoiceBilledQuantity([{ priceId: "p", meterId: "mtr_chat", quantity: null }, { priceId: "p", meterId: "mtr_chat", quantity: 3 }], "mtr_chat")).toBe(3);
  });
});

describe("judgeInvoice (the invoice against BIS's own count over the invoice's exact period)", () => {
  const bis = (settled: number, inFlight = 0, held = 0) => ({ bisSettled: settled, bisCeiling: settled + inFlight + held });

  it("an invoice that bills what BIS settled matches (mutation: flip the comparison so equal is short → FAILS)", () => {
    expect(judgeInvoice({ invoiceQty: 40, ...bis(40) })).toBe("match");
  });

  it("an invoice below what BIS settled is invoice_short: the P1 case, BIS 40, invoice 30 (mutation: answer match when the invoice is lower → FAILS)", () => {
    expect(judgeInvoice({ invoiceQty: 30, ...bis(40) })).toBe("invoice_short");
  });

  it("an invoice at BIS's own count is NEVER short, whatever the meter counts: a Stripe over-count (meter 40, BIS 30, invoice 30) is the meter's verdict, not a short bill (mutation: compare with a meter total, not BIS's → FAILS)", () => {
    // The meter total is not an input at all: the judge cannot call this short.
    expect(judgeInvoice({ invoiceQty: 30, ...bis(30) })).toBe("match");
  });

  it("an invoice above everything BIS recorded (settled, in flight and held) is ambiguous; inside that range it matches (mutation: drop the ceiling → FAILS; ceiling without held → FAILS)", () => {
    expect(judgeInvoice({ invoiceQty: 45, ...bis(40) })).toBe("ambiguous");
    expect(judgeInvoice({ invoiceQty: 41, ...bis(40, 1) })).toBe("match");
    expect(judgeInvoice({ invoiceQty: 41, ...bis(40, 2) })).toBe("match");   // above settled, below the ceiling: in flight may be there
    expect(judgeInvoice({ invoiceQty: 43, ...bis(40, 1, 2) })).toBe("match");
    expect(judgeInvoice({ invoiceQty: 44, ...bis(40, 1, 2) })).toBe("ambiguous");
  });

  it("a fraction is never rounded into an answer: ambiguous (mutation: Math.round the quantity → FAILS)", () => {
    expect(judgeInvoice({ invoiceQty: 39.6, ...bis(40) })).toBe("ambiguous");
  });
});

describe("invoiceUsagePeriod (the exact seconds the metered lines bill)", () => {
  const L = (meterId: string | null, s: number, e: number) => ({ priceId: "p", meterId, quantity: 1, periodStartSec: s, periodEndSec: e });

  it("is the earliest start and latest end of the METERED lines; the base price's next-period line is ignored (mutation: include the base line → FAILS)", () => {
    expect(invoiceUsagePeriod([L(null, 2000, 3000), L("mtr_a", 1000, 2000), L("mtr_b", 1000, 2000), L("mtr_a", 1500, 1999)]))
      .toEqual({ startSec: 1000, endSec: 2000 });
  });

  it("no metered line (or none with a period) is null: nothing to judge (mutation: return 0..0 → FAILS)", () => {
    expect(invoiceUsagePeriod([L(null, 1, 2)])).toBeNull();
    expect(invoiceUsagePeriod([])).toBeNull();
    expect(invoiceUsagePeriod([{ priceId: "p", meterId: "m", quantity: 1, periodStartSec: null, periodEndSec: null }])).toBeNull();
  });
});

describe("invoiceGrace (the hours Stripe actually held the invoice: finalized_at minus created)", () => {
  it("pins the expected grace at 48 hours, the owner's 2026-12-05 setting (mutation: change it → FAILS)", () => {
    expect(EXPECTED_INVOICE_GRACE_HOURS).toBe(48);
  });

  it("48 hours is as expected; Stripe's own 1 hour default is under it (mutation: finalized_at minus the period end → FAILS the next case)", () => {
    expect(invoiceGrace({ createdSec: 1_000_000, finalizedAtSec: 1_000_000 + 48 * 3600 })).toEqual({ hours: 48, underExpected: false });
    expect(invoiceGrace({ createdSec: 1_000_000, finalizedAtSec: 1_000_000 + 3600 })).toEqual({ hours: 1, underExpected: true });
  });

  it("a few seconds short of 48 hours is not a reverted setting (mutation: no slack → FAILS)", () => {
    expect(invoiceGrace({ createdSec: 1_000_000, finalizedAtSec: 1_000_000 + 48 * 3600 - 30 })?.underExpected).toBe(false);
  });

  it("no finalized_at reads as unknown, not as zero hours (mutation: null becomes 0 → FAILS)", () => {
    expect(invoiceGrace({ createdSec: 1_000_000, finalizedAtSec: null })).toBeNull();
  });
});

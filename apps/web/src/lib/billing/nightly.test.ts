import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const db = vi.hoisted(() => ({
  listPauseCandidates: vi.fn(), mirrorSubscription: vi.fn(), listReconcilableAccounts: vi.fn(),
  reconciledSince: vi.fn(), latestReconciliations: vi.fn(), readUsageBands: vi.fn(),
  saveReconciliation: vi.fn(), markUsageReported: vi.fn(), healPermissions: vi.fn(), reconciliationBefore: vi.fn(),
}));
// Spread-real: the constants (METER_KEYS, PAST_DUE_STATUSES, ALERTING_VERDICTS)
// and the shared reconcileNightStart stay the real ones.
vi.mock("@bis/db", async (importOriginal) => ({ ...(await importOriginal<object>()), ...db }));

import type { ClosedInvoice, InvoiceLine } from "./stripe-gateway";
import type { AccountBilling, Reconciliation, SubscriptionSnapshot, UsageBands, UsageRow } from "@bis/db";
import { USAGE_REPORT_BUDGET_MS, METER_EVENT_WORST_CASE_MS } from "@/lib/automations/caps";
import type { PassContext } from "@/lib/automations/context";
import { NO_CLOSURES } from "@/lib/automations/closures";
import { FakeGateway } from "./fake-gateway";
import { usageIdempotencyKey } from "./stripe-gateway";
import { runBillingNightly, type NightlyCounters } from "./nightly";

const NOW = new Date("2026-10-26T09:30:00.000Z");
const RUN_START = "2026-10-26T08:00:00.000Z";          // reconcileNightStart(NOW)
const PERIOD_START = "2026-10-20T00:00:00+00:00";
const CURRENT_START_MS = Date.parse("2026-10-20T00:00:00.000Z");
const ZERO: NightlyCounters = {
  remirrored: 0, reconciled: 0, mismatched: 0, heldStamped: 0, heldSent: 0, reconcileFailed: 0, reconcileSkippedBudget: 0,
};
const NO_BANDS: UsageBands = { settled: 0, inFlight: 0, held: 0, heldRows: [] };

function bill(over: Partial<AccountBilling> = {}): AccountBilling {
  return {
    accountId: "acct_a", planId: "plan_1", complimentary: false, stripeCustomerId: "cus_a", stripeSubscriptionId: "sub_a",
    subscriptionStatus: "active", currentPeriodStart: PERIOD_START, currentPeriodEnd: "2026-11-20T00:00:00+00:00",
    pastDueSince: null, billingPausedAt: null, pauseLiftedAt: null, stripeCheckedAt: null,
    billingStartedAt: "2026-09-20T00:00:00+00:00", createdAt: "2026-09-20T00:00:00+00:00", updatedAt: "2026-10-20T00:00:00+00:00",
    ...over,
  };
}
function held(id: string, quantity: number): UsageRow {
  return {
    id, accountId: "acct_a", meter: "sms", quantity, occurredAt: "2026-10-24T12:00:00.654321+00:00",
    sourceRef: `message:${id}`, reportedAt: null, createdAt: "2026-10-24T12:00:01+00:00",
  };
}
const ctx = (): PassContext => ({
  db: {} as never, now: NOW, origin: "https://app.example.com",
  email: { isFake: true, send: vi.fn() }, sms: vi.fn(), closures: NO_CLOSURES,
});
const CLOSED_END_S = CURRENT_START_MS / 1000;       // the closed period ends where the current one starts
const HOUR_S = 3600;
type Qty = { voice?: number; sms?: number; chats?: number };
/** A cycle invoice as the gateway reads it: the base line plus one line per meter that has any billed quantity. */
/** The usage period the metered lines bill: 2026-09-20 to 2026-10-20 (30 days), in seconds. */
const USAGE = { periodStartSec: CLOSED_END_S - 30 * 24 * HOUR_S, periodEndSec: CLOSED_END_S };
function invoice(over: Partial<ClosedInvoice> = {}, qty: Qty = {}, period: { periodStartSec: number; periodEndSec: number } = USAGE): ClosedInvoice {
  // The base price bills the NEXT period; each meter with usage has one line (the tests that need tiers add their own).
  const lines: InvoiceLine[] = [{ priceId: "price_base", meterId: null, quantity: 1, periodStartSec: CLOSED_END_S, periodEndSec: CLOSED_END_S + 30 * 24 * HOUR_S }];
  if (qty.voice !== undefined) lines.push({ priceId: "price_voice", meterId: "mtr_voice", quantity: qty.voice, ...period });
  if (qty.sms !== undefined) lines.push({ priceId: "price_sms", meterId: "mtr_sms", quantity: qty.sms, ...period });
  if (qty.chats !== undefined) lines.push({ priceId: "price_chat", meterId: "mtr_chat", quantity: qty.chats, ...period });
  // A final invoice with no metered line has no period to judge (the default seeded in beforeEach bills 0 on every meter).
  if (Object.keys(qty).length === 0 && over.lines === undefined) {
    for (const [m, p] of [["mtr_voice", "price_voice"], ["mtr_sms", "price_sms"], ["mtr_chat", "price_chat"]] as const) {
      lines.push({ priceId: p, meterId: m, quantity: 0, ...period });
    }
  }
  return { id: "in_1", status: "paid", createdSec: CLOSED_END_S, finalizedAtSec: CLOSED_END_S + 48 * HOUR_S, lines, ...over };
}
const seedInvoice = (inv: ClosedInvoice, endSec = CLOSED_END_S, sub = "sub_a") => fake.seedClosedInvoice(sub, endSec, inv);
/** The closed period's newest stored row, as before the rollover (compared up to 08:00 on the 19th). */
const closedRow = (meter = "sms"): Reconciliation => ({
  accountId: "acct_a", meter: meter as Reconciliation["meter"], windowStart: "2026-09-20T00:00:00+00:00", windowEnd: "2026-10-19T08:00:00+00:00",
  bisSettled: 0, bisInFlight: 0, bisHeld: 0, stripeTotal: 0, verdict: "match", checkedAt: "2026-10-19T08:15:00+00:00",
});
const clockAt = (elapsedMs: number) => ({ startedAt: 0, nowMs: () => elapsedMs });
/** Sets the sms meter's bands for the CURRENT window; the other meters read empty. */
const smsBands = (bands: UsageBands, closed?: UsageBands) =>
  db.readUsageBands.mockImplementation(async (_db: unknown, input: { meter: string; startIso: string }) => {
    if (input.meter !== "sms") return NO_BANDS;
    if (Date.parse(input.startIso) === CURRENT_START_MS) return bands;
    return closed ?? NO_BANDS;
  });
const savedFor = (meter: string) =>
  db.saveReconciliation.mock.calls.map((c) => c[1] as Reconciliation).filter((r) => r.meter === meter);

let fake: FakeGateway;
let errors: { mock: { calls: unknown[][] } };

beforeEach(() => {
  vi.stubEnv("BILLING_ENFORCE", "1");
  for (const fn of Object.values(db)) fn.mockReset();
  fake = new FakeGateway();
  fake.meters = [
    { id: "mtr_voice", eventName: "bis_voice_minutes" }, { id: "mtr_sms", eventName: "bis_sms_segments" },
    { id: "mtr_chat", eventName: "bis_ai_chats" },
  ];
  seedInvoice(invoice());   // a final, empty invoice for the closed period: every meter bills 0
  db.listPauseCandidates.mockResolvedValue([]);
  db.mirrorSubscription.mockImplementation(async (_db: unknown, read: () => Promise<SubscriptionSnapshot>) => {
    // The real mirror reads Stripe twice in the normal case.
    const snap = await read();
    await read();
    return { kind: "written", accountId: snap.accountId, planId: "plan_1", status: snap.status };
  });
  db.listReconcilableAccounts.mockResolvedValue([bill()]);
  db.reconciledSince.mockResolvedValue(new Set());
  db.latestReconciliations.mockResolvedValue(new Map());
  db.reconciliationBefore.mockResolvedValue(null);
  db.readUsageBands.mockResolvedValue(NO_BANDS);
  db.saveReconciliation.mockResolvedValue(undefined);
  db.markUsageReported.mockResolvedValue(true);
  db.healPermissions.mockResolvedValue(undefined);
  errors = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("runBillingNightly", () => {
  it("skip-before / due-after: a pair checked after this window's start is skipped; one checked before it is due (mutation: compare with the previous window → FAILS)", async () => {
    db.reconciledSince.mockResolvedValue(new Set([`acct_a:sms:${CURRENT_START_MS}`]));
    const c = await runBillingNightly(ctx(), fake, clockAt(0));
    expect(db.reconciledSince).toHaveBeenCalledWith(expect.anything(), RUN_START);
    expect(savedFor("sms")).toEqual([]);
    expect(savedFor("voice_minutes")).toHaveLength(1);
    expect(savedFor("ai_chats")).toHaveLength(1);
    expect(c.reconciled).toBe(2);
    // One minute before 08:00 the window is still yesterday's.
    db.reconciledSince.mockClear();
    await runBillingNightly({ ...ctx(), now: new Date("2026-10-26T07:59:00.000Z") }, fake, clockAt(0));
    expect(db.reconciledSince).toHaveBeenCalledWith(expect.anything(), "2026-10-25T08:00:00.000Z");
  });

  it("re-mirrors every past_due, unpaid and paused subscription not yet re-read this window, once, with bounded transport (mutation: re-mirror active rows too → FAILS by call count; mutation: unbounded read → FAILS: the stub sees no options)", async () => {
    db.listReconcilableAccounts.mockResolvedValue([]);
    db.listPauseCandidates.mockResolvedValue([
      bill({ accountId: "a_p", stripeSubscriptionId: "sub_p", subscriptionStatus: "past_due", stripeCheckedAt: "2026-10-26T07:59:59+00:00" }),
      bill({ accountId: "a_u", stripeSubscriptionId: "sub_u", subscriptionStatus: "unpaid" }),
      bill({ accountId: "a_x", stripeSubscriptionId: "sub_x", subscriptionStatus: "canceled", billingPausedAt: "2026-10-01T00:00:00+00:00" }),
      bill({ accountId: "a_c", stripeSubscriptionId: "sub_c", subscriptionStatus: "canceled" }),           // ended, not paused: no
      bill({ accountId: "a_d", stripeSubscriptionId: "sub_d", subscriptionStatus: "past_due", stripeCheckedAt: "2026-10-26T08:00:00+00:00" }), // read this window
    ]);
    for (const id of ["sub_p", "sub_u", "sub_x", "sub_c", "sub_d"]) {
      fake.subscriptions.set(id, { id, accountId: `a_${id.slice(4)}`, status: "past_due" } as unknown as SubscriptionSnapshot);
    }
    const c = await runBillingNightly(ctx(), fake, clockAt(0));
    expect(fake.calls.filter((x) => x.op === "retrieveSubscription").map((x) => (x.input as { subscriptionId: string }).subscriptionId))
      .toEqual(["sub_p", "sub_p", "sub_u", "sub_u", "sub_x", "sub_x"]);
    expect(fake.transport.filter((t) => t.op === "retrieveSubscription").every((t) => t.bounded)).toBe(true);
    expect(db.mirrorSubscription).toHaveBeenCalledTimes(3);
    // The mirror is stamped with the tick's ONE now.
    expect((db.mirrorSubscription.mock.calls[0]![2] as () => Date)()).toBe(NOW);
    expect(c.remirrored).toBe(3);
  });

  it("a refused re-mirror is logged and not counted; a failed one is counted and the next still runs (mutation: rethrow → FAILS)", async () => {
    db.listReconcilableAccounts.mockResolvedValue([]);
    db.listPauseCandidates.mockResolvedValue([
      bill({ accountId: "a_1", stripeSubscriptionId: "sub_1", subscriptionStatus: "unpaid" }),
      bill({ accountId: "a_2", stripeSubscriptionId: "sub_2", subscriptionStatus: "unpaid" }),
      bill({ accountId: "a_3", stripeSubscriptionId: "sub_3", subscriptionStatus: "unpaid" }),
    ]);
    db.mirrorSubscription
      .mockResolvedValueOnce({ kind: "refused", reason: "ended_other_subscription" })
      .mockRejectedValueOnce(new Error("Stripe 500"))
      .mockResolvedValueOnce({ kind: "written", accountId: "a_3", planId: "plan_1", status: "unpaid" });
    const c = await runBillingNightly(ctx(), fake, clockAt(0));
    expect(c).toMatchObject({ remirrored: 1, reconcileFailed: 1 });
    expect(errors.mock.calls.map((x) => String(x[0])).join("\n")).toMatch(/sub_1.*refused: ended_other_subscription/);
  });

  it("a re-mirror starts only while elapsed < budget − 2 × worst case; at budget − 1.5 × worst case it stops and counts reconcileSkippedBudget (mutation: one worst case → FAILS)", async () => {
    db.listPauseCandidates.mockResolvedValue([bill({ stripeSubscriptionId: "sub_u", subscriptionStatus: "unpaid" })]);
    fake.subscriptions.set("sub_u", { id: "sub_u", accountId: "acct_a", status: "unpaid" } as unknown as SubscriptionSnapshot);
    const late = await runBillingNightly(ctx(), fake, clockAt(USAGE_REPORT_BUDGET_MS - 1.5 * METER_EVENT_WORST_CASE_MS));
    expect(late).toEqual({ ...ZERO, reconcileSkippedBudget: 1 });
    expect(db.mirrorSubscription).not.toHaveBeenCalled();
    expect(db.listReconcilableAccounts).not.toHaveBeenCalled();
    const inTime = await runBillingNightly(ctx(), fake, clockAt(USAGE_REPORT_BUDGET_MS - 2 * METER_EVENT_WORST_CASE_MS - 1));
    expect(db.mirrorSubscription).toHaveBeenCalledTimes(1);
    expect(inTime.remirrored).toBe(1);
  });

  it("listActiveMeters is called bounded and only while canStart (mutation: call it unconditionally → FAILS when the budget is spent)", async () => {
    await runBillingNightly(ctx(), fake, clockAt(0));
    expect(fake.transport.filter((t) => t.op === "listActiveMeters")).toEqual([{ op: "listActiveMeters", bounded: true }]);
    fake.transport.length = 0;
    const spent = await runBillingNightly(ctx(), fake, clockAt(USAGE_REPORT_BUDGET_MS - METER_EVENT_WORST_CASE_MS));
    expect(fake.transport).toEqual([]);
    expect(spent).toEqual({ ...ZERO, reconcileSkippedBudget: 1 });
  });

  it("a failed meter list is counted, logged, and the re-mirror counts survive (mutation: let it throw → FAILS)", async () => {
    db.listPauseCandidates.mockResolvedValue([bill({ stripeSubscriptionId: "sub_u", subscriptionStatus: "unpaid" })]);
    fake.subscriptions.set("sub_u", { id: "sub_u", accountId: "acct_a", status: "unpaid" } as unknown as SubscriptionSnapshot);
    fake.failOn = { op: "listActiveMeters" };
    expect(await runBillingNightly(ctx(), fake, clockAt(0))).toEqual({ ...ZERO, remirrored: 1, reconcileFailed: 1 });
    expect(db.saveReconciliation).not.toHaveBeenCalled();
  });

  it("a Stripe call starts only while elapsed < budget − worst case, on the pass's own clock (mutation: a fresh clock → FAILS: it overruns USAGE_REPORT_BUDGET_MS)", async () => {
    // The report's sends already took 30 s of the pass's budget; the meter
    // list takes 10 s more, so only 20 s are left: under one worst case.
    let elapsed = 30_000;
    const list = fake.listActiveMeters.bind(fake);
    vi.spyOn(fake, "listActiveMeters").mockImplementation(async (o) => { const m = await list(o); elapsed = 40_000; return m; });
    const c = await runBillingNightly(ctx(), fake, { startedAt: 0, nowMs: () => elapsed });
    expect(fake.calls.filter((x) => x.op === "meterTotal")).toEqual([]);
    expect(db.saveReconciliation).not.toHaveBeenCalled();
    expect(c).toEqual({ ...ZERO, reconcileSkippedBudget: 1 });
  });

  it("held_at_stripe stamps exactly the held rows; held_missing sends each with the reporter's key, then stamps (mutation: send without stamping → FAILS)", async () => {
    // Stripe counts settled 4 + held 3 = 7: the held rows are there.
    smsBands({ settled: 4, inFlight: 0, held: 3, heldRows: [held("h1", 1), held("h2", 2)] });
    fake.seedMeterTotal("mtr_sms", "cus_a", 7);
    const at = await runBillingNightly(ctx(), fake, clockAt(0));
    expect(db.markUsageReported.mock.calls.map((c) => [c[1], c[2]])).toEqual([["h1", NOW], ["h2", NOW]]);
    expect(fake.calls.filter((x) => x.op === "reportMeterEvent")).toEqual([]);
    expect(at).toMatchObject({ heldStamped: 2, heldSent: 0, reconciled: 3, mismatched: 0 });
    expect(savedFor("sms")[0]).toMatchObject({ verdict: "held_at_stripe", bisSettled: 4, bisHeld: 3, stripeTotal: 7 });

    // Stripe counts only the settled 4: the held rows are missing, so send them.
    db.markUsageReported.mockClear();
    db.saveReconciliation.mockClear();
    fake = new FakeGateway();
    fake.meters = [{ id: "mtr_voice", eventName: "bis_voice_minutes" }, { id: "mtr_sms", eventName: "bis_sms_segments" }, { id: "mtr_chat", eventName: "bis_ai_chats" }];
    fake.seedMeterTotal("mtr_sms", "cus_a", 4);
    const missing = await runBillingNightly(ctx(), fake, clockAt(0));
    const SECS = Math.floor(Date.parse("2026-10-24T12:00:00.654Z") / 1000);
    expect(fake.calls.filter((x) => x.op === "reportMeterEvent")).toEqual([
      { op: "reportMeterEvent", key: usageIdempotencyKey("h1", "cus_a"), input: { eventName: "bis_sms_segments", customerId: "cus_a", value: 1, identifier: "h1", timestampSeconds: SECS } },
      { op: "reportMeterEvent", key: usageIdempotencyKey("h2", "cus_a"), input: { eventName: "bis_sms_segments", customerId: "cus_a", value: 2, identifier: "h2", timestampSeconds: SECS } },
    ]);
    expect(db.markUsageReported.mock.calls.map((c) => c[1])).toEqual(["h1", "h2"]);
    expect(missing).toMatchObject({ heldStamped: 0, heldSent: 2 });
    expect(savedFor("sms")[0]).toMatchObject({ verdict: "held_missing" });
  });

  it("held_missing: a duplicate refusal stamps the row as heldStamped, never heldSent (mutation: count it sent → FAILS)", async () => {
    smsBands({ settled: 0, inFlight: 0, held: 1, heldRows: [held("h1", 1)] });
    // Stripe holds h1's identifier (sent long ago, outside this window), so
    // the new key is refused as a duplicate.
    await fake.reportMeterEvent({ eventName: "bis_sms_segments", customerId: "cus_a", value: 1, identifier: "h1", timestampSeconds: 60 }, "an-old-key");
    const c = await runBillingNightly(ctx(), fake, clockAt(0));
    expect(db.markUsageReported.mock.calls.map((x) => x[1])).toEqual(["h1"]);
    expect(c).toMatchObject({ heldStamped: 1, heldSent: 0, reconcileFailed: 0 });
  });

  it("held_missing: a row refusal leaves the row unstamped and the next held row still runs (mutation: stamp on any failure → FAILS)", async () => {
    smsBands({ settled: 0, inFlight: 0, held: 3, heldRows: [held("h1", 1), held("h2", 2)] });
    const send = fake.reportMeterEvent.bind(fake);
    vi.spyOn(fake, "reportMeterEvent")
      .mockRejectedValueOnce(Object.assign(new Error("Invalid value"), { type: "StripeInvalidRequestError" }))
      .mockImplementation(send);
    const c = await runBillingNightly(ctx(), fake, clockAt(0));
    expect(db.markUsageReported.mock.calls.map((x) => x[1])).toEqual(["h2"]);
    expect(fake.meterEvents.map((e) => e.identifier)).toEqual(["h2"]);
    expect(c).toMatchObject({ heldSent: 1, heldStamped: 0, reconcileFailed: 1 });
  });

  it("I9: on the first window after rollover the closed period is compared once to its end, report-only, before the current one (mutation: send held rows of the closed period → FAILS)", async () => {
    db.latestReconciliations.mockResolvedValue(new Map([["acct_a:sms", {
      accountId: "acct_a", meter: "sms", windowStart: "2026-09-20T00:00:00+00:00", windowEnd: "2026-10-19T08:00:00+00:00",
      bisSettled: 0, bisInFlight: 0, bisHeld: 0, stripeTotal: 0, verdict: "match", checkedAt: "2026-10-19T08:15:00+00:00",
    } satisfies Reconciliation]]));
    // The closed period has held rows Stripe lacks; the current one is empty.
    smsBands(NO_BANDS, { settled: 0, inFlight: 0, held: 3, heldRows: [held("h1", 1), held("h2", 2)] });
    const c = await runBillingNightly(ctx(), fake, clockAt(0));
    expect(savedFor("sms").map((r) => [r.windowStart, r.windowEnd, r.verdict])).toEqual([
      ["2026-09-20T00:00:00.000Z", "2026-10-20T00:00:00.000Z", "held_missing"],
      ["2026-10-20T00:00:00.000Z", "2026-10-26T09:30:00.000Z", "match"],
    ]);
    expect(fake.calls.filter((x) => x.op === "reportMeterEvent")).toEqual([]);
    expect(db.markUsageReported).not.toHaveBeenCalled();
    expect(c).toMatchObject({ reconciled: 4, heldSent: 0, heldStamped: 0 });
  });

  it("an alerting verdict is saved and logged with console.error (mutation: save only matches → FAILS)", async () => {
    smsBands({ settled: 10, inFlight: 0, held: 0, heldRows: [] });
    fake.seedMeterTotal("mtr_sms", "cus_a", 4);
    const c = await runBillingNightly(ctx(), fake, clockAt(0));
    expect(savedFor("sms")).toEqual([{
      accountId: "acct_a", meter: "sms", windowStart: "2026-10-20T00:00:00.000Z", windowEnd: "2026-10-26T09:30:00.000Z",
      bisSettled: 10, bisInFlight: 0, bisHeld: 0, stripeTotal: 4, verdict: "stripe_under", checkedAt: NOW.toISOString(),
    }]);
    expect(c).toMatchObject({ reconciled: 3, mismatched: 1 });
    expect(errors.mock.calls.map((x) => String(x[0])).join("\n")).toMatch(/sms for account acct_a is stripe_under: Stripe 4, BIS settled 10/);
  });

  it("heals accounts.permissions for every account it reconciled (mutation: skip the heal → FAILS)", async () => {
    db.listReconcilableAccounts.mockResolvedValue([bill(), bill({ accountId: "acct_b", stripeCustomerId: "cus_b", stripeSubscriptionId: "sub_b" })]);
    await runBillingNightly(ctx(), fake, clockAt(0));
    expect(db.healPermissions.mock.calls.map((c) => c[1])).toEqual(["acct_a", "acct_b"]);
  });

  it("one account's Stripe failure is counted and the next account still runs (mutation: rethrow → FAILS)", async () => {
    db.listReconcilableAccounts.mockResolvedValue([bill(), bill({ accountId: "acct_b", stripeCustomerId: "cus_b", stripeSubscriptionId: "sub_b" })]);
    const total = fake.meterTotal.bind(fake);
    vi.spyOn(fake, "meterTotal").mockRejectedValueOnce(new Error("Stripe 500")).mockImplementation(total);
    const c = await runBillingNightly(ctx(), fake, clockAt(0));
    expect(c).toMatchObject({ reconciled: 5, reconcileFailed: 1 });
    expect(db.saveReconciliation.mock.calls.map((x) => (x[1] as Reconciliation).accountId).filter((a) => a === "acct_b")).toHaveLength(3);
  });
});

describe("runBillingNightly, review fixes (82634ba4 review items 1, 3, 4, 6, 7)", () => {
  it("I9 across ticks: a period checked at 08:05 on the day it rolls over at 15:00 is still compared to its end, once (mutation: consult done for the closing window → FAILS: the old row ends at 08:05)", async () => {
    const { store } = memoryStore();   // an in-memory billing_reconciliations, keyed as 0099's primary key
    seedInvoice(invoice(), Date.parse("2026-10-20T15:00:00Z") / 1000);
    const before = bill({ currentPeriodStart: "2026-09-20T15:00:00+00:00" });
    const after = bill({ currentPeriodStart: "2026-10-20T15:00:00+00:00" });
    const tick = async (iso: string, row: AccountBilling) => {
      db.listReconcilableAccounts.mockResolvedValue([row]);
      await runBillingNightly({ ...ctx(), now: new Date(iso) }, fake, clockAt(0));
    };
    await tick("2026-10-20T08:05:00.000Z", before);
    await tick("2026-10-20T15:05:00.000Z", after);
    await tick("2026-10-21T08:05:00.000Z", after);
    await tick("2026-10-22T08:05:00.000Z", after);
    const sms = [...store.values()].filter((r) => r.meter === "sms").map((r) => [r.windowStart, r.windowEnd]).sort();
    expect(sms).toEqual([
      ["2026-09-20T15:00:00.000Z", "2026-10-20T15:00:00.000Z"],
      ["2026-10-20T15:00:00.000Z", "2026-10-22T08:05:00.000Z"],
    ]);
    // Once: the 08:05 check of the then-current period, and the one closing comparison.
    expect(db.saveReconciliation.mock.calls.map((c) => c[1] as Reconciliation)
      .filter((r) => r.meter === "sms" && r.windowStart === "2026-09-20T15:00:00.000Z")).toHaveLength(2);
  });

  it("each held send needs its own worst case of budget: the second waits for the next tick (mutation: drop the need(1) before a held send → FAILS)", async () => {
    smsBands({ settled: 0, inFlight: 0, held: 3, heldRows: [held("h1", 1), held("h2", 2)] });
    let elapsed = 0;
    const send = fake.reportMeterEvent.bind(fake);
    vi.spyOn(fake, "reportMeterEvent").mockImplementation(async (input, key) => {
      await send(input, key);
      elapsed = USAGE_REPORT_BUDGET_MS - METER_EVENT_WORST_CASE_MS;
    });
    const c = await runBillingNightly(ctx(), fake, { startedAt: 0, nowMs: () => elapsed });
    expect(fake.meterEvents.map((e) => e.identifier)).toEqual(["h1"]);
    expect(db.markUsageReported.mock.calls.map((x) => x[1])).toEqual(["h1"]);
    expect(c).toMatchObject({ heldSent: 1, reconcileSkippedBudget: 1 });
  });

  it("a closed period whose held rows Stripe already counts is still report-only: nothing stamped (mutation: stamp held_at_stripe rows of a closed period → FAILS)", async () => {
    db.latestReconciliations.mockResolvedValue(new Map([["acct_a:sms", {
      accountId: "acct_a", meter: "sms", windowStart: "2026-09-20T00:00:00+00:00", windowEnd: "2026-10-19T08:00:00+00:00",
      bisSettled: 0, bisInFlight: 0, bisHeld: 0, stripeTotal: 0, verdict: "match", checkedAt: "2026-10-19T08:15:00+00:00",
    } satisfies Reconciliation]]));
    smsBands(NO_BANDS, { settled: 0, inFlight: 0, held: 3, heldRows: [held("h1", 1), held("h2", 2)] });
    fake.seedMeterTotal("mtr_sms", "cus_a", 3);
    seedInvoice(invoice({}, { sms: 3 }));   // the invoice bills what the meter counts: only the held rows' fate is in question
    await runBillingNightly(ctx(), fake, clockAt(0));
    expect(savedFor("sms")[0]).toMatchObject({ windowStart: "2026-09-20T00:00:00.000Z", verdict: "held_at_stripe" });
    expect(db.markUsageReported).not.toHaveBeenCalled();
  });

  it("a re-mirror reads Stripe at most twice in the nightly path: a lost race is retried next tick, not here (mutation: no cap → 3 reads, FAILS)", async () => {
    db.listReconcilableAccounts.mockResolvedValue([]);
    db.listPauseCandidates.mockResolvedValue([bill({ stripeSubscriptionId: "sub_u", subscriptionStatus: "unpaid" })]);
    fake.subscriptions.set("sub_u", { id: "sub_u", accountId: "acct_a", status: "unpaid" } as unknown as SubscriptionSnapshot);
    db.mirrorSubscription.mockImplementation(async (_db: unknown, read: () => Promise<SubscriptionSnapshot>) => {
      await read(); await read(); await read();   // a mirror that lost one race
      return { kind: "written", accountId: "acct_a", planId: "plan_1", status: "unpaid" };
    });
    const c = await runBillingNightly(ctx(), fake, clockAt(0));
    expect(fake.calls.filter((x) => x.op === "retrieveSubscription")).toHaveLength(2);
    expect(c).toMatchObject({ remirrored: 0, reconcileFailed: 1 });
  });

  it("a failed closed-period comparison is retried next tick and never holds the meter's current period back: the closed row is found BEHIND the current one (mutation: look only at the newest row → FAILS: tick 2 never compares the closed period)", async () => {
    const m = memoryStore([closedRow()]);
    const CLOSED_START_S = Date.parse("2026-09-20T00:00:00.000Z") / 1000;
    const total = fake.meterTotal.bind(fake);
    let failed = false;
    vi.spyOn(fake, "meterTotal").mockImplementation(async (input) => {
      if (!failed && input.meterId === "mtr_sms" && input.startSeconds === CLOSED_START_S) {
        failed = true;
        throw new Error("Stripe 500");
      }
      return total(input);
    });
    const { closedSms, currentSms } = m;

    const tick1 = await runBillingNightly(ctx(), fake, clockAt(0));
    expect(tick1).toMatchObject({ reconcileFailed: 1 });
    expect(new Date(closedSms()[0]!.windowEnd).toISOString()).toBe("2026-10-19T08:00:00.000Z");   // not compared yet
    expect(currentSms()).toHaveLength(1);                                                         // the current period was NOT held back
    expect(savedFor("voice_minutes")).toHaveLength(1);                                            // other meters unaffected

    await runBillingNightly({ ...ctx(), now: new Date("2026-10-26T10:30:00.000Z") }, fake, clockAt(0));
    expect(closedSms()[0]!.windowEnd).toBe("2026-10-20T00:00:00.000Z");   // compared to its end on tick 2, behind the current row
    expect(currentSms()).toHaveLength(1);
  });

  it("nothing due this window → Stripe is not asked even for its meters (mutation: list the meters before computing what is due → FAILS)", async () => {
    db.reconciledSince.mockResolvedValue(new Set(["voice_minutes", "sms", "ai_chats"].map((m) => `acct_a:${m}:${CURRENT_START_MS}`)));
    expect(await runBillingNightly(ctx(), fake, clockAt(0))).toEqual(ZERO);
    expect(fake.calls).toEqual([]);
    expect(db.healPermissions).not.toHaveBeenCalled();
  });
});

/** An in-memory billing_reconciliations, keyed as 0099's primary key, behind the three db reads/writes the step uses. */
function memoryStore(seed: Reconciliation[] = []) {
  const store = new Map<string, Reconciliation>(seed.map((r) => [`${r.accountId}:${r.meter}:${Date.parse(r.windowStart)}`, r]));
  db.saveReconciliation.mockImplementation(async (_d: unknown, w: Reconciliation) => {
    store.set(`${w.accountId}:${w.meter}:${Date.parse(w.windowStart)}`, { ...w });
  });
  db.reconciledSince.mockImplementation(async (_d: unknown, since: string) =>
    new Set([...store].filter(([, r]) => Date.parse(r.checkedAt) >= Date.parse(since)).map(([k]) => k)));
  db.latestReconciliations.mockImplementation(async () => {
    const out = new Map<string, Reconciliation>();
    for (const r of [...store.values()].sort((a, b) => Date.parse(b.windowStart) - Date.parse(a.windowStart))) {
      if (!out.has(`${r.accountId}:${r.meter}`)) out.set(`${r.accountId}:${r.meter}`, r);
    }
    return out;
  });
  db.reconciliationBefore.mockImplementation(async (_d: unknown, accountId: string, meter: string, beforeIso: string) =>
    [...store.values()].filter((r) => r.accountId === accountId && r.meter === meter && Date.parse(r.windowStart) < Date.parse(beforeIso))
      .sort((a, b) => Date.parse(b.windowStart) - Date.parse(a.windowStart))[0] ?? null);
  const sms = (start: string) => [...store.values()].filter((r) => r.meter === "sms" && Date.parse(r.windowStart) === Date.parse(start));
  return { store, closedSms: () => sms("2026-09-20T00:00:00Z"), currentSms: () => sms("2026-10-20T00:00:00Z") };
}
const NEXT_NIGHT = new Date("2026-10-27T09:30:00.000Z");
/** Just over a day after the closed period's end: a missing invoice is given up on, a draft is still waited for. */
const DAY_AFTER = new Date("2026-10-21T09:30:00.000Z");
const closedInvoiceCalls = () => fake.calls.filter((x) => x.op === "closedPeriodInvoice");
const logged = () => errors.mock.calls.map((x) => String(x[0])).join("\n");

describe("the final invoice is the bill (S8, plan section 5 PR 2)", () => {
  it("the P1 case: the meter counts 40, BIS settled 40, the final invoice bills 30 → invoice_short, saved with the INVOICE quantity, counted as mismatched and logged (mutation: answer match when the invoice is lower → FAILS)", async () => {
    db.latestReconciliations.mockResolvedValue(new Map([["acct_a:sms", closedRow()]]));
    const forty = { settled: 40, inFlight: 0, held: 0, heldRows: [] };
    smsBands(forty, forty);   // the meter's 40 is also the current period's: that pair matches
    fake.seedMeterTotal("mtr_sms", "cus_a", 40);
    seedInvoice(invoice({}, { sms: 30 }));
    const c = await runBillingNightly(ctx(), fake, clockAt(0));
    expect(savedFor("sms")[0]).toEqual({
      accountId: "acct_a", meter: "sms", windowStart: "2026-09-20T00:00:00.000Z", windowEnd: "2026-10-20T00:00:00.000Z",
      bisSettled: 40, bisInFlight: 0, bisHeld: 0, stripeTotal: 30, verdict: "invoice_short", checkedAt: NOW.toISOString(),
    });
    expect(c).toMatchObject({ mismatched: 1, reconcileFailed: 0 });
    expect(logged()).toMatch(/sms for account acct_a \(closed period\) is invoice_short: Stripe 30/);
  });

  it("an invoice that bills what the meter counts keeps the meter\'s own verdict (mutation: always save the invoice verdict → FAILS)", async () => {
    db.latestReconciliations.mockResolvedValue(new Map([["acct_a:sms", closedRow()]]));
    smsBands(NO_BANDS, { settled: 0, inFlight: 0, held: 3, heldRows: [held("h1", 1), held("h2", 2)] });
    const c = await runBillingNightly(ctx(), fake, clockAt(0));
    expect(savedFor("sms")[0]).toMatchObject({ windowStart: "2026-09-20T00:00:00.000Z", verdict: "held_missing", stripeTotal: 0 });
    expect(c.mismatched).toBe(0);
  });

  it("an invoice ABOVE the meter total is ambiguous and keeps the meter\'s total, never a match (mutation: skip the above-meter rule → FAILS)", async () => {
    db.latestReconciliations.mockResolvedValue(new Map([["acct_a:sms", closedRow()]]));
    const ten = { settled: 10, inFlight: 0, held: 0, heldRows: [] };
    smsBands(ten, ten);
    fake.seedMeterTotal("mtr_sms", "cus_a", 10);
    seedInvoice(invoice({}, { sms: 14 }));
    const c = await runBillingNightly(ctx(), fake, clockAt(0));
    expect(savedFor("sms")[0]).toMatchObject({ verdict: "ambiguous", stripeTotal: 10 });
    expect(c.mismatched).toBe(1);
  });

  it("a DRAFT closed invoice is not judged and holds NOTHING back: no closed row, no failure, the meter's current period is compared and saved the same tick, the draft is read again next tick, and the night it is final it is judged (mutation: treat a draft as final → FAILS; make the current pair wait on a draft → FAILS)", async () => {
    const m = memoryStore([closedRow()]);
    const forty = { settled: 40, inFlight: 0, held: 0, heldRows: [] };
    smsBands(forty, forty);
    fake.seedMeterTotal("mtr_sms", "cus_a", 40);
    seedInvoice(invoice({ status: "draft", finalizedAtSec: null, lines: [] }));
    const night1 = await runBillingNightly({ ...ctx(), now: DAY_AFTER }, fake, clockAt(0));
    expect(new Date(m.closedSms()[0]!.windowEnd).toISOString()).toBe("2026-10-19T08:00:00.000Z");   // not compared yet
    expect(m.currentSms()).toHaveLength(1);                                                         // the current period was compared
    expect(night1).toMatchObject({ reconcileFailed: 0, mismatched: 0 });
    expect(fake.calls.filter((x) => x.op === "meterTotal" && (x.input as { meterId: string; startSeconds: number }).startSeconds === CLOSED_END_S - 30 * 24 * HOUR_S)).toEqual([]);
    // The next tick (15 minutes later) reads it again: a draft is re-read every tick, one list call, no lines.
    await runBillingNightly({ ...ctx(), now: new Date(DAY_AFTER.getTime() + 15 * 60_000) }, fake, clockAt(0));
    expect(closedInvoiceCalls()).toHaveLength(2);
    // Stripe finalizes it (short by 10); the next night judges it.
    seedInvoice(invoice({}, { sms: 30 }));
    const night2 = await runBillingNightly({ ...ctx(), now: new Date(DAY_AFTER.getTime() + 24 * HOUR_S * 1000) }, fake, clockAt(0));
    expect(m.closedSms()[0]).toMatchObject({ windowEnd: "2026-10-20T00:00:00.000Z", verdict: "invoice_short", stripeTotal: 30 });
    expect(night2.mismatched).toBe(1);
  });

  it("a deferral counts nowhere: reconciled counts only the pairs actually saved (mutation: count the deferred pair → FAILS)", async () => {
    db.latestReconciliations.mockResolvedValue(new Map([["acct_a:sms", closedRow()]]));
    seedInvoice(invoice({ status: "draft", finalizedAtSec: null, lines: [] }));
    const c = await runBillingNightly({ ...ctx(), now: DAY_AFTER }, fake, clockAt(0));
    expect(c).toEqual({ ...ZERO, reconciled: 3 });   // the three current periods; the closed sms period is waiting
    expect(savedFor("sms").map((r) => r.windowStart)).toEqual(["2026-10-20T00:00:00.000Z"]);
  });

  it("no cycle invoice yet is waited for, not failed: no row, nothing counted, the current period still compared; a day past the period end it is given up on with the reason logged and the meter's own comparison saved, never an invoice_short (mutation: treat a missing invoice as zero billed → FAILS)", async () => {
    const m = memoryStore([closedRow()]);
    const forty = { settled: 40, inFlight: 0, held: 0, heldRows: [] };
    smsBands(forty, forty);
    fake.seedMeterTotal("mtr_sms", "cus_a", 40);
    fake.seedClosedInvoice("sub_a", CLOSED_END_S, undefined as never);
    const early = await runBillingNightly({ ...ctx(), now: new Date("2026-10-20T12:00:00.000Z") }, fake, clockAt(0));
    expect(early).toMatchObject({ reconcileFailed: 0 });
    expect(new Date(m.closedSms()[0]!.windowEnd).toISOString()).toBe("2026-10-19T08:00:00.000Z");
    expect(m.currentSms()).toHaveLength(1);
    await runBillingNightly({ ...ctx(), now: DAY_AFTER }, fake, clockAt(0));
    expect(m.closedSms()[0]).toMatchObject({ windowEnd: "2026-10-20T00:00:00.000Z", verdict: "match" });
    expect(logged()).toMatch(/is not judged: Stripe has no cycle invoice/);
  });

  it("a draft that is still a draft five days after the period end is given up on the same way: logged, compared with the meter alone, never judged (mutation: wait forever → FAILS)", async () => {
    const m = memoryStore([closedRow()]);
    const forty = { settled: 40, inFlight: 0, held: 0, heldRows: [] };
    smsBands(forty, forty);
    fake.seedMeterTotal("mtr_sms", "cus_a", 40);
    seedInvoice(invoice({ status: "draft", finalizedAtSec: null, lines: [] }));
    await runBillingNightly({ ...ctx(), now: new Date("2026-10-24T12:00:00.000Z") }, fake, clockAt(0));   // 4.5 days: still waited for
    expect(new Date(m.closedSms()[0]!.windowEnd).toISOString()).toBe("2026-10-19T08:00:00.000Z");
    await runBillingNightly({ ...ctx(), now: new Date("2026-10-25T12:30:00.000Z") }, fake, clockAt(0));
    expect(m.closedSms()[0]).toMatchObject({ windowEnd: "2026-10-20T00:00:00.000Z", verdict: "match" });
    expect(logged()).toMatch(/is still a draft after 5 days/);
  });

  it("a Stripe OVER-count is not a short bill: meter 40, BIS 30, invoice 30 keeps the meter's verdict, stripe_over, with the meter's total (mutation: judge the invoice against the meter → FAILS)", async () => {
    db.latestReconciliations.mockResolvedValue(new Map([["acct_a:sms", closedRow()]]));
    smsBands({ settled: 40, inFlight: 0, held: 0, heldRows: [] }, { settled: 30, inFlight: 0, held: 0, heldRows: [] });
    fake.seedMeterTotal("mtr_sms", "cus_a", 40);
    seedInvoice(invoice({}, { sms: 30 }));
    await runBillingNightly(ctx(), fake, clockAt(0));
    expect(savedFor("sms").find((r) => r.windowStart === "2026-09-20T00:00:00.000Z")).toMatchObject({ verdict: "stripe_over", stripeTotal: 40, bisSettled: 30 });
  });

  describe("the invoice is judged against BIS's count of ITS exact period, not the minute-rounded window (S8 review)", () => {
    // Period end 14:23:17; the nightly window is ceiled to 14:24:00 (and its start likewise).
    const END_EXACT = Date.parse("2026-10-20T14:23:17Z") / 1000;
    const START_EXACT = Date.parse("2026-09-20T14:23:17Z") / 1000;
    const END_WINDOW_S = Date.parse("2026-10-20T14:24:00Z") / 1000;
    const setup = (opts: { windowSettled: number; exactSettled: number; meter: number; invoiceSms: number }) => {
      db.listReconcilableAccounts.mockResolvedValue([bill({ currentPeriodStart: "2026-10-20T14:23:17+00:00" })]);
      db.latestReconciliations.mockResolvedValue(new Map([["acct_a:sms", { ...closedRow(), windowStart: "2026-09-20T14:24:00+00:00" }]]));
      db.readUsageBands.mockImplementation(async (_d: unknown, i: { meter: string; startIso: string; endIso: string }) => {
        if (i.meter !== "sms") return NO_BANDS;
        if (i.startIso === "2026-09-20T14:23:17.000Z" && i.endIso === "2026-10-20T14:23:17.000Z") return { ...NO_BANDS, settled: opts.exactSettled };
        if (i.endIso === "2026-10-20T14:24:00.000Z") return { ...NO_BANDS, settled: opts.windowSettled };
        return NO_BANDS;
      });
      fake.seedMeterTotal("mtr_sms", "cus_a", opts.meter);
      seedInvoice(invoice({}, { sms: opts.invoiceSms }, { periodStartSec: START_EXACT, periodEndSec: END_EXACT }), END_WINDOW_S);
    };
    const closedVerdict = () => savedFor("sms").find((r) => r.windowStart === "2026-09-20T14:24:00.000Z")?.verdict;

    it("END edge: an event at 14:23:40 is in BIS's rounded window and the meter, and on the NEXT invoice: invoice 40 is a match, not short (mutation: judge against the window's count → FAILS)", async () => {
      setup({ windowSettled: 41, exactSettled: 40, meter: 41, invoiceSms: 40 });
      await runBillingNightly(ctx(), fake, clockAt(0));
      expect(closedVerdict()).toBe("match");
      expect(db.readUsageBands.mock.calls.map((c) => [c[1].startIso, c[1].endIso])).toContainEqual(["2026-09-20T14:23:17.000Z", "2026-10-20T14:23:17.000Z"]);
    });

    it("START edge: events in the partial first minute are on the invoice but outside BIS's rounded window: invoice 40 is a match, not ambiguous (mutation: judge against the window's count → FAILS)", async () => {
      setup({ windowSettled: 38, exactSettled: 40, meter: 38, invoiceSms: 40 });
      await runBillingNightly(ctx(), fake, clockAt(0));
      expect(closedVerdict()).toBe("match");
    });

    it("and a real shortfall in the exact period is still found (mutation: skip the exact read → FAILS the edge cases above, not this)", async () => {
      setup({ windowSettled: 41, exactSettled: 40, meter: 41, invoiceSms: 35 });
      await runBillingNightly(ctx(), fake, clockAt(0));
      expect(closedVerdict()).toBe("invoice_short");
    });
  });

  it("a window that spans TWO billing periods is never read as short: the invoice is judged over its own period only (mutation: judge the window's count → FAILS)", async () => {
    // The newest stored row for the closed side starts 08-20: the nightly window is 08-20..10-20, two periods.
    const m = memoryStore([{ ...closedRow(), windowStart: "2026-08-20T00:00:00+00:00", windowEnd: "2026-09-19T08:00:00+00:00" }]);
    db.readUsageBands.mockImplementation(async (_d: unknown, i: { meter: string; startIso: string }) =>
      i.meter !== "sms" ? NO_BANDS
        : Date.parse(i.startIso) === Date.parse("2026-08-20T00:00:00Z") ? { ...NO_BANDS, settled: 80 }   // both periods
          : Date.parse(i.startIso) === Date.parse("2026-09-20T00:00:00Z") ? { ...NO_BANDS, settled: 40 } // the invoice's own
            : NO_BANDS);
    fake.seedMeterTotal("mtr_sms", "cus_a", 80);
    seedInvoice(invoice({}, { sms: 40 }));
    await runBillingNightly(ctx(), fake, clockAt(0));
    expect(m.store.get(`acct_a:sms:${Date.parse("2026-08-20T00:00:00Z")}`)).toMatchObject({ windowEnd: "2026-10-20T00:00:00.000Z", verdict: "match" });
  });

  it("a client who re-subscribed on a NEW subscription: the new one has no cycle invoice at the old period end, so it is never judged, and its current period is compared and its held rows SENT meanwhile (mutation: make the missing invoice a closing failure → FAILS)", async () => {
    const m = memoryStore([closedRow()]);
    db.listReconcilableAccounts.mockResolvedValue([bill({ stripeSubscriptionId: "sub_new" })]);
    // Stripe holds 4 for the current period; BIS settled 4 plus two held rows Stripe lacks.
    smsBands({ settled: 4, inFlight: 0, held: 3, heldRows: [held("h1", 1), held("h2", 2)] }, NO_BANDS);
    fake.seedMeterTotal("mtr_sms", "cus_a", 4);
    const c = await runBillingNightly({ ...ctx(), now: new Date("2026-10-20T12:00:00.000Z") }, fake, clockAt(0));
    expect(c).toMatchObject({ heldSent: 2, reconcileFailed: 0 });
    expect(m.currentSms()).toHaveLength(1);
    expect(new Date(m.closedSms()[0]!.windowEnd).toISOString()).toBe("2026-10-19T08:00:00.000Z");   // waiting, not judged
    await runBillingNightly({ ...ctx(), now: DAY_AFTER }, fake, clockAt(0));
    expect(m.closedSms()[0]!.verdict).not.toBe("invoice_short");
    expect(m.closedSms()[0]!.windowEnd).toBe("2026-10-20T00:00:00.000Z");
  });

  it("an invoice that cannot be READ is counted once and logged, and still keeps nothing back: with the switch on the current period's held rows are sent (mutation: let the read failure stop the meter → FAILS)", async () => {
    db.latestReconciliations.mockResolvedValue(new Map([["acct_a:sms", closedRow()]]));
    smsBands({ settled: 4, inFlight: 0, held: 3, heldRows: [held("h1", 1), held("h2", 2)] }, NO_BANDS);
    fake.seedMeterTotal("mtr_sms", "cus_a", 4);
    fake.failOn = { op: "closedPeriodInvoice" };
    const c = await runBillingNightly({ ...ctx(), now: DAY_AFTER }, fake, clockAt(0));
    expect(c).toMatchObject({ heldSent: 2, reconcileFailed: 1 });
    expect(logged()).toMatch(/invoice for account acct_a could not be read/);
    expect(savedFor("sms").map((r) => r.windowStart)).toEqual(["2026-10-20T00:00:00.000Z"]);
  });

  it("a FINAL invoice is compared once: the next night neither reads the invoice nor saves the closed period again (mutation: always return the window → FAILS)", async () => {
    const m = memoryStore([closedRow()]);
    const forty = { settled: 40, inFlight: 0, held: 0, heldRows: [] };
    smsBands(forty, forty);
    fake.seedMeterTotal("mtr_sms", "cus_a", 40);
    seedInvoice(invoice({}, { sms: 30 }));
    await runBillingNightly(ctx(), fake, clockAt(0));
    expect(closedInvoiceCalls()).toHaveLength(1);
    db.saveReconciliation.mockClear();
    await runBillingNightly({ ...ctx(), now: NEXT_NIGHT }, fake, clockAt(0));
    expect(closedInvoiceCalls()).toHaveLength(1);
    expect(db.saveReconciliation.mock.calls.map((x) => (x[1] as Reconciliation).windowStart))
      .not.toContain("2026-09-20T00:00:00.000Z");
    expect(m.closedSms()).toHaveLength(1);
  });

  it("the invoice is read ONCE per account however many meters closed (mutation: read it per meter → FAILS)", async () => {
    db.latestReconciliations.mockResolvedValue(new Map(["voice_minutes", "sms", "ai_chats"].map((m) => [`acct_a:${m}`, closedRow(m)])));
    const c = await runBillingNightly(ctx(), fake, clockAt(0));
    expect(closedInvoiceCalls()).toHaveLength(1);
    expect(closedInvoiceCalls()[0]!.input).toEqual({ subscriptionId: "sub_a", periodEndSec: CLOSED_END_S });
    expect(c.reconciled).toBe(6);
  });

  it("each meter reads its OWN lines of the one invoice (mutation: sum every metered line for each meter → FAILS)", async () => {
    db.latestReconciliations.mockResolvedValue(new Map(["voice_minutes", "sms", "ai_chats"].map((m) => [`acct_a:${m}`, closedRow(m)])));
    // The same usage in both periods, so only the closed period's invoice is in question.
    db.readUsageBands.mockImplementation(async (_d: unknown, i: { meter: string }) =>
      ({ voice_minutes: { ...NO_BANDS, settled: 30 }, sms: { ...NO_BANDS, settled: 25 }, ai_chats: { ...NO_BANDS, settled: 8 } } as Record<string, UsageBands>)[i.meter]!);
    fake.seedMeterTotal("mtr_voice", "cus_a", 30); fake.seedMeterTotal("mtr_sms", "cus_a", 25); fake.seedMeterTotal("mtr_chat", "cus_a", 8);
    // Voice bills a free tier and an over tier (10 + 20).
    seedInvoice({ ...invoice({}, { sms: 25, chats: 8 }), lines: [
      { priceId: "price_base", meterId: null, quantity: 1 },
      { priceId: "price_voice", meterId: "mtr_voice", quantity: 10 }, { priceId: "price_voice", meterId: "mtr_voice", quantity: 20 },
      { priceId: "price_sms", meterId: "mtr_sms", quantity: 25 }, { priceId: "price_chat", meterId: "mtr_chat", quantity: 8 },
    ] });
    const c = await runBillingNightly(ctx(), fake, clockAt(0));
    expect(c.mismatched).toBe(0);
    expect(db.saveReconciliation.mock.calls.map((x) => x[1] as Reconciliation)
      .filter((r) => r.windowStart === "2026-09-20T00:00:00.000Z").map((r) => r.verdict)).toEqual(["match", "match", "match"]);
  });

  it("the grace actually applied is logged (finalized_at minus created); under 48 hours it is an alert naming the hours (mutation: finalized_at minus the period end → FAILS: the invoice below was created 6 h after the period end)", async () => {
    db.latestReconciliations.mockResolvedValue(new Map([["acct_a:sms", closedRow()]]));
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    // Created 6 h after the period end and held 48 h: on target. finalized_at minus the PERIOD END would read 54 h; the
    // under case below is 47 h from creation and 53 h from the period end, which that swap would call on target.
    seedInvoice(invoice({ createdSec: CLOSED_END_S + 6 * HOUR_S, finalizedAtSec: CLOSED_END_S + 54 * HOUR_S }));
    await runBillingNightly(ctx(), fake, clockAt(0));
    expect(log.mock.calls.map((x) => String(x[0])).join("\n")).toMatch(/in_1.*finalized 48 hours after it was created/);
    expect(logged()).not.toMatch(/grace/);

    errors.mock.calls.length = 0;
    db.latestReconciliations.mockResolvedValue(new Map([["acct_a:sms", closedRow()]]));
    seedInvoice(invoice({ createdSec: CLOSED_END_S + 6 * HOUR_S, finalizedAtSec: CLOSED_END_S + 53 * HOUR_S }));
    await runBillingNightly(ctx(), fake, clockAt(0));
    expect(logged()).toMatch(/in_1.*finalized 47 hours after it was created.*expected 48/);
  });

  it("Stripe\'s one-hour default shows up as the alert on the first period (a reverted setting is a log line, not a wrong bill)", async () => {
    db.latestReconciliations.mockResolvedValue(new Map([["acct_a:sms", closedRow()]]));
    seedInvoice(invoice({ finalizedAtSec: CLOSED_END_S + HOUR_S }));
    await runBillingNightly(ctx(), fake, clockAt(0));
    expect(logged()).toMatch(/finalized 1 hours after it was created.*expected 48/);
  });

  it("the invoice read needs two worst cases of budget (list, then lines): with less left it stops, counted, and nothing is saved (mutation: need(1) → FAILS)", async () => {
    db.latestReconciliations.mockResolvedValue(new Map([["acct_a:sms", closedRow()]]));
    const c = await runBillingNightly(ctx(), fake, clockAt(USAGE_REPORT_BUDGET_MS - 2 * METER_EVENT_WORST_CASE_MS - 1 + 2));
    // Just under two worst cases left: the meter list (one) fits, the invoice read (two) does not.
    expect(closedInvoiceCalls()).toEqual([]);
    expect(c.reconcileSkippedBudget).toBeGreaterThan(0);
    expect(savedFor("sms")).toEqual([]);
  });
});

describe("the switch (S8 owner decision, 2026-12-05): the invoice check runs with BILLING_ENFORCE off; nothing else does", () => {
  beforeEach(() => {
    vi.stubEnv("BILLING_ENFORCE", "");   // off: anything but "1"
  });

  it("switch off: the closed period\'s invoice IS checked and the verdict saved, and NO pause, standing, re-mirror, held send or stamp, or permissions write happens (mutation: let the switch-off path write a pause → FAILS; gate the invoice check on the switch → FAILS)", async () => {
    db.listPauseCandidates.mockResolvedValue([bill({ subscriptionStatus: "past_due", stripeSubscriptionId: "sub_p" })]);
    db.latestReconciliations.mockResolvedValue(new Map([["acct_a:sms", closedRow()]]));
    // Both periods hold rows Stripe lacks: with the switch on these would be sent (current) or reported (closed).
    // The current period holds two rows Stripe lacks (settled 40, Stripe counts 40: held_missing, which the switch
    // on would SEND); the closed period settled 40 and its invoice bills 30.
    smsBands({ settled: 40, inFlight: 0, held: 3, heldRows: [held("c1", 1), held("c2", 2)] }, { settled: 40, inFlight: 0, held: 0, heldRows: [] });
    fake.seedMeterTotal("mtr_sms", "cus_a", 40);
    seedInvoice(invoice({}, { sms: 30 }));
    const c = await runBillingNightly(ctx(), fake, clockAt(0));
    // The check ran.
    expect(closedInvoiceCalls()).toHaveLength(1);
    expect(savedFor("sms").find((r) => r.windowStart === "2026-09-20T00:00:00.000Z")).toMatchObject({ verdict: "invoice_short", stripeTotal: 30 });
    expect(c.mismatched).toBe(1);
    // Nothing that acts on a client did.
    expect(db.listPauseCandidates).not.toHaveBeenCalled();
    expect(db.mirrorSubscription).not.toHaveBeenCalled();
    expect(db.healPermissions).not.toHaveBeenCalled();
    expect(db.markUsageReported).not.toHaveBeenCalled();
    expect(fake.calls.filter((x) => x.op === "reportMeterEvent" || x.op === "retrieveSubscription")).toEqual([]);
    expect(c).toMatchObject({ remirrored: 0, heldStamped: 0, heldSent: 0 });
  });

  it("switch off: the current period is still compared and saved (report-only), because that row is what lets the NEXT rollover find its closed period (mutation: skip the current pair when off → FAILS)", async () => {
    smsBands({ settled: 4, inFlight: 0, held: 0, heldRows: [] });
    fake.seedMeterTotal("mtr_sms", "cus_a", 4);
    const c = await runBillingNightly(ctx(), fake, clockAt(0));
    expect(savedFor("sms")).toEqual([expect.objectContaining({ windowStart: "2026-10-20T00:00:00.000Z", verdict: "match" })]);
    expect(c.reconciled).toBe(3);
    expect(db.healPermissions).not.toHaveBeenCalled();
  });

  it("switch off, then a full rollover: the period compared while the switch was off is judged against its final invoice (end to end through the stored rows)", async () => {
    const m = memoryStore();
    seedInvoice(invoice({}, { sms: 30 }), Date.parse("2026-10-20T00:00:00Z") / 1000);
    smsBands({ settled: 40, inFlight: 0, held: 0, heldRows: [] }, { settled: 40, inFlight: 0, held: 0, heldRows: [] });
    fake.seedMeterTotal("mtr_sms", "cus_a", 40);
    // Night 1, still the old period (it began 09-20): its row is saved, report-only.
    db.listReconcilableAccounts.mockResolvedValue([bill({ currentPeriodStart: "2026-09-20T00:00:00+00:00" })]);
    await runBillingNightly({ ...ctx(), now: new Date("2026-10-19T09:30:00.000Z") }, fake, clockAt(0));
    expect(m.closedSms()[0]!.windowEnd).toBe("2026-10-19T09:30:00.000Z");
    // Night 2, after the rollover: the closed period is compared to its end and judged against the invoice.
    db.listReconcilableAccounts.mockResolvedValue([bill()]);
    await runBillingNightly({ ...ctx(), now: new Date("2026-10-21T09:30:00.000Z") }, fake, clockAt(0));
    expect(m.closedSms()[0]).toMatchObject({ windowEnd: "2026-10-20T00:00:00.000Z", verdict: "invoice_short" });
  });

  it("switch ON still does everything it did: the same closed invoice is checked AND past-due rows are re-mirrored and permissions healed (the gate splits, it does not move)", async () => {
    vi.stubEnv("BILLING_ENFORCE", "1");
    db.listPauseCandidates.mockResolvedValue([bill({ stripeSubscriptionId: "sub_u", subscriptionStatus: "unpaid" })]);
    fake.subscriptions.set("sub_u", { id: "sub_u", accountId: "acct_a", status: "unpaid" } as unknown as SubscriptionSnapshot);
    db.latestReconciliations.mockResolvedValue(new Map([["acct_a:sms", closedRow()]]));
    const c = await runBillingNightly(ctx(), fake, clockAt(0));
    expect(c.remirrored).toBe(1);
    expect(closedInvoiceCalls()).toHaveLength(1);
    expect(db.healPermissions).toHaveBeenCalledWith(expect.anything(), "acct_a");
  });
});

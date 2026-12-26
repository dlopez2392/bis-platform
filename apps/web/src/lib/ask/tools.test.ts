import { describe, it, expect, vi, beforeEach } from "vitest";

const r = vi.hoisted(() => ({
  getContact: vi.fn(), search: vi.fn(), upcoming: vi.fn(), history: vi.fn(), work: vi.fn(),
  summary: vi.fn(), nextUp: vi.fn(), recent: vi.fn(),
}));
vi.mock("@bis/db", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getContact: r.getContact, searchContacts: r.search, listContactUpcomingBookings: r.upcoming,
  listContactBookings: r.history, listAccountWork: r.work,
}));
vi.mock("@/lib/record/loaders", () => ({ loadSummary: r.summary, loadNextUp: r.nextUp, loadRecent: r.recent }));

import { ASK_TOOL_SPECS, runAskTool, type AskToolDeps } from "./tools";
import { STAFF_TOOL_SPECS } from "@/lib/tools/staff/specs";
import { lookupCustomer, findCustomers, type StaffReadContext } from "@/lib/tools/staff/read";

const A = "11111111-1111-4111-8111-111111111111";
const K1 = "22222222-2222-4222-8222-222222222222";
const K2 = "33333333-3333-4333-8333-333333333333";
const NOW = new Date("2026-12-14T21:00:00.000Z");
const DB = { marker: "the-context-client" } as never;
const ctx = (locale: "en" | "es" = "en"): StaffReadContext => ({ db: DB, accountId: A, timezone: "America/Chicago", locale, now: NOW });
const deps = (opened = true): AskToolDeps & { noteOpened: ReturnType<typeof vi.fn> } => ({ noteOpened: vi.fn(async () => opened) });

const contact = (over: Record<string, unknown> = {}) => ({
  id: K1, first_name: "Ana", last_name: "Rivera", phone: "+19565550142", email: "ana@example.com",
  created_at: "2026-06-01T12:00:00Z", merged_into: null, ...over,
});
const facts = { bookingsMade: { ok: true, value: 2 }, lastTalked: { ok: true, value: null }, openDeals: { ok: true, value: { count: 0, amount: null } } };
const note = { kind: "note", id: "n1", at: "2026-12-10T16:00:00Z", contactId: K1,
  note: { id: "n1", body: "Wants a deck quote", author_id: null, created_at: "2026-12-10T16:00:00Z" } };

beforeEach(() => {
  vi.clearAllMocks();
  r.getContact.mockResolvedValue(contact());
  r.summary.mockResolvedValue({ status: "ready", facts });
  r.nextUp.mockResolvedValue({ status: "ready", data: { bookings: [], undatedCount: 1,
    datedTasks: [{ id: "t1", title: "Send the quote", due_at: "2026-12-15T15:00:00Z" }] } });
  r.recent.mockResolvedValue({ status: "ready", page: { items: [note], failed: [], sources: ["notes"] }, names: {}, personaName: null });
  r.work.mockResolvedValue([{ id: "task:t1", contactId: K1 }, { id: "task:t2", contactId: K1 }, { id: "task:t3", contactId: K2 }]);
  r.search.mockResolvedValue([{ id: K1, first_name: "Ana", last_name: "Rivera", phone: "+19565550142" }]);
  r.upcoming.mockResolvedValue([]);
  r.history.mockResolvedValue([]);
});

describe("the Ask catalogue", () => {
  it("shares the three staff reads BY REFERENCE and gives lookup_customer its own wording and customer_details its id", () => {
    expect(ASK_TOOL_SPECS.map((s) => s.name)).toEqual(
      ["calls_and_messages", "appointments", "needs_attention", "lookup_customer", "customer_details"]);
    for (const name of ["calls_and_messages", "appointments", "needs_attention"]) {
      expect(ASK_TOOL_SPECS.find((s) => s.name === name)).toBe(STAFF_TOOL_SPECS.find((s) => s.name === name));
    }
    const ask = ASK_TOOL_SPECS.find((s) => s.name === "lookup_customer")!;
    const staff = STAFF_TOOL_SPECS.find((s) => s.name === "lookup_customer")!;
    expect(ask).not.toBe(staff);
    expect(ask.description).toContain("id");
    expect(staff.description).not.toContain(" id");
    const details = ASK_TOOL_SPECS.find((s) => s.name === "customer_details")!;
    expect(details.parameters.required).toEqual(["id"]);
  });
});

describe("lookup_customer, staff and Ask", () => {
  it("the staff lookupCustomer answers no id key, byte for byte what it did", async () => {
    const out = await lookupCustomer(ctx(), { term: "Ana" });
    expect(out).toEqual({ ok: true, count: 1, matches: [
      { name: "Ana Rivera", phone: "+19565550142", lastVisit: null, nextVisit: null, openTodos: 2 }] });
    expect(JSON.stringify(out)).not.toContain('"id"');
  });

  it("the Ask lookup_customer's matches also carry the contact id", async () => {
    const out = await runAskTool(ctx(), deps(), "lookup_customer", { term: "Ana" });
    expect(out).toMatchObject({ ok: true, count: 1, matches: [{ id: K1, name: "Ana Rivera", openTodos: 2 }] });
    expect(await findCustomers(ctx(), { term: "A" })).toEqual({ ok: false, error: "bad_term" });
  });
});

describe("customer_details", () => {
  it("a malformed id is bad_id and nothing is read", async () => {
    const d = deps();
    expect(await runAskTool(ctx(), d, "customer_details", { id: "not-a-uuid" })).toEqual({ ok: false, error: "bad_id" });
    expect(await runAskTool(ctx(), d, "customer_details", {})).toEqual({ ok: false, error: "bad_id" });
    expect(r.getContact).not.toHaveBeenCalled();
    expect(d.noteOpened).not.toHaveBeenCalled();
  });

  it("a contact the client cannot read is not_found: no access note, no facts", async () => {
    r.getContact.mockResolvedValue(null);
    const d = deps();
    expect(await runAskTool(ctx(), d, "customer_details", { id: K1 })).toEqual({ ok: false, error: "not_found" });
    expect(d.noteOpened).not.toHaveBeenCalled();
    expect(r.summary).not.toHaveBeenCalled();
  });

  it("a refused access note is the SAME not_found bytes, and no facts are read", async () => {
    r.getContact.mockResolvedValueOnce(null);
    const missing = JSON.stringify(await runAskTool(ctx(), deps(), "customer_details", { id: K1 }));
    r.getContact.mockResolvedValue(contact());
    const d = deps(false);
    const refused = JSON.stringify(await runAskTool(ctx(), d, "customer_details", { id: K1 }));
    expect(refused).toBe(missing);
    expect(d.noteOpened).toHaveBeenCalledWith(K1);
    expect(r.summary).not.toHaveBeenCalled();
    expect(r.nextUp).not.toHaveBeenCalled();
    expect(r.recent).not.toHaveBeenCalled();
  });

  it("reads through the context's own client and answers the drawer's words", async () => {
    const out = await runAskTool(ctx(), deps(), "customer_details", { id: K1 });
    expect(r.getContact).toHaveBeenCalledWith(DB, A, K1);
    expect(r.summary).toHaveBeenCalledWith(DB, A, K1);
    expect(out).toMatchObject({ ok: true, id: K1, name: "Ana Rivera", phone: "+19565550142", email: "ana@example.com", openTodos: 2 });
    const o = out as { facts: string[]; next: string[]; recent: { when: string; what: string; by: string }[] };
    expect(o.facts.join(" ")).toContain("2");
    expect(o.next.join(" ")).toContain("Send the quote");
    expect(o.recent).toHaveLength(1);
    expect(o.recent[0]!.what).toContain("Wants a deck quote");
    expect(o.recent[0]!.by).not.toBe("");
  });

  it("a failed open-to-dos read costs only that number: openTodos null, the rest answered, only the class logged", async () => {
    r.work.mockRejectedValue(Object.assign(new TypeError("SECRET-WORK-FAILURE"), {}));
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const out = await runAskTool(ctx(), deps(), "customer_details", { id: K1 }) as { ok: boolean; name: string; openTodos: number | null; recent: unknown[] };
    expect(out).toMatchObject({ ok: true, name: "Ana Rivera", openTodos: null });
    expect(out.recent).toHaveLength(1);
    const printed = JSON.stringify(err.mock.calls);
    expect(printed).toContain("TypeError");
    expect(printed).not.toContain("SECRET-WORK-FAILURE");
    err.mockRestore();
  });

  it("each recent line is cut to 300 characters on a character boundary, ending with an ellipsis", async () => {
    const long = { ...note, note: { ...note.note, body: "\u{1F600}".repeat(1000) } };
    r.recent.mockResolvedValue({ status: "ready", page: { items: [long], failed: [], sources: ["notes"] }, names: {}, personaName: null });
    const out = await runAskTool(ctx(), deps(), "customer_details", { id: K1 }) as { recent: { what: string }[] };
    const what = out.recent[0]!.what;
    expect(Array.from(what).length).toBeLessThanOrEqual(300);
    expect(what.endsWith("\u2026")).toBe(true);
    expect(what).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/); // no half of a surrogate pair
  });

  it("follows merged_into ONE hop on the same client and reports the kept record", async () => {
    r.getContact.mockImplementation(async (_db: unknown, _a: string, id: string) =>
      id === K1 ? contact({ merged_into: K2 }) : contact({ id: K2, first_name: "Ana", last_name: "Kept" }));
    const d = deps();
    const out = await runAskTool(ctx(), d, "customer_details", { id: K1 });
    expect(r.getContact).toHaveBeenNthCalledWith(2, DB, A, K2);
    expect(d.noteOpened).toHaveBeenCalledWith(K2);
    expect(out).toMatchObject({ ok: true, id: K2, name: "Ana Kept" });
  });

  it("a kept record the client cannot read is the same not_found", async () => {
    r.getContact.mockImplementation(async (_db: unknown, _a: string, id: string) => (id === K1 ? contact({ merged_into: K2 }) : null));
    expect(await runAskTool(ctx(), deps(), "customer_details", { id: K1 })).toEqual({ ok: false, error: "not_found" });
  });

  it("a failed Recent read is an empty list, never a throw, and the other sections still answer", async () => {
    r.recent.mockResolvedValue({ status: "error" });
    const out = await runAskTool(ctx(), deps(), "customer_details", { id: K1 }) as { ok: true; recent: unknown[]; facts: string[] };
    expect(out.recent).toEqual([]);
    expect(out.facts.length).toBeGreaterThan(0);
  });

  it("a failed Summary or Next up read is an empty list too", async () => {
    r.summary.mockResolvedValue({ status: "error" });
    r.nextUp.mockResolvedValue({ status: "error" });
    const out = await runAskTool(ctx(), deps(), "customer_details", { id: K1 }) as { ok: true; facts: string[]; next: string[] };
    expect(out.facts).toEqual([]);
    expect(out.next).toEqual([]);
  });

  it("an unnamed customer has a null name, never the page's '(no name)'", async () => {
    r.getContact.mockResolvedValue(contact({ first_name: null, last_name: null, phone: null, email: null }));
    expect(await runAskTool(ctx(), deps(), "customer_details", { id: K1 })).toMatchObject({ ok: true, name: null, phone: null, email: null });
  });

  it("speaks the context's language", async () => {
    const en = await runAskTool(ctx("en"), deps(), "customer_details", { id: K1 }) as { next: string[] };
    const es = await runAskTool(ctx("es"), deps(), "customer_details", { id: K1 }) as { next: string[] };
    expect(es.next).not.toEqual(en.next);
  });
});

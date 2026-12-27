import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { m } from "@/lib/messages";

/**
 * POST /api/accounts/[accountId]/ask (Ask panel PR 1, Task 5). The order is the contract: the account and the
 * caller first (a bodiless 404, a Technician included, and no claim), then the body (a bodiless 400), then the two
 * free refusals (paused, AI off), then the claim on the service client, and only then the turn. Every record read is
 * on the person's own client; the service client reaches the claim and the turn's ledger and nothing else.
 */
const A = "11111111-1111-4111-8111-111111111111";
const K = "22222222-2222-4222-8222-222222222222";

type Access = { userId: string; isAgency: boolean; role: string | null };
const s = vi.hoisted(() => ({
  access: null as null | Access,
  paused: false,
  readiness: null as null | "global_off" | "no_key",
  claim: "ok" as string | Error,
  account: { data: { name: "Rio Roofing — trial", brand_name: "Rio Roofing", timezone: "America/Chicago", language: "en" } as unknown, error: null as null | { message: string } },
  prefsLanguage: null as null | "en" | "es",
  contact: null as null | Record<string, unknown> | Error,
}));

const USER_DB = vi.hoisted(() => ({ tag: "user-db" }) as Record<string, unknown>);
const SVC_DB = vi.hoisted(() => ({ tag: "service-db" }) as Record<string, unknown>);
const ANSWER = { state: "answer", text: "3 jobs today.", links: [], cards: [] };

const apiAccountAccessWithRole = vi.hoisted(() => vi.fn(async () => s.access));
vi.mock("@/lib/auth", () => ({ apiAccountAccessWithRole: (...a: unknown[]) => apiAccountAccessWithRole(...(a as [])) }));

const claimAskTurn = vi.hoisted(() => vi.fn(async () => {
  if (s.claim instanceof Error) throw s.claim;
  return s.claim;
}));
const getContact = vi.hoisted(() => vi.fn(async () => {
  if (s.contact instanceof Error) throw s.contact;
  return s.contact;
}));
const serviceDb = vi.hoisted(() => vi.fn(() => SVC_DB));
vi.mock("@bis/db", async (io) => ({
  ...(await io<typeof import("@bis/db")>()),
  claimAskTurn: (...a: unknown[]) => claimAskTurn(...(a as [])),
  getContact: (...a: unknown[]) => getContact(...(a as [])),
  serviceDb: () => serviceDb(),
}));

const accountReads = vi.hoisted(() => [] as { table: string; columns: string; id: unknown }[]);
const dbForRequest = vi.hoisted(() => vi.fn(async () => {
  USER_DB.from = (table: string) => ({
    select: (columns: string) => ({
      eq: (_col: string, id: unknown) => ({
        maybeSingle: async () => { accountReads.push({ table, columns, id }); return s.account; },
      }),
    }),
  });
  return USER_DB;
}));
vi.mock("@/lib/db", () => ({ dbForRequest: () => dbForRequest() }));

const billingVerdictFor = vi.hoisted(() => vi.fn(async () => ({ paused: s.paused })));
vi.mock("@/lib/billing/standing-read", () => ({ billingVerdictFor: (...a: unknown[]) => billingVerdictFor(...(a as [])) }));

vi.mock("@/lib/ai/gateway", () => ({ aiReadiness: () => s.readiness, GATE_TIMEOUT_MS: 3_000 }));

const noteOpenedApi = vi.hoisted(() => vi.fn(async () => true));
vi.mock("@/lib/access-log/note", () => ({ noteOpenedApi: (...a: unknown[]) => noteOpenedApi(...(a as [])) }));

vi.mock("@/lib/preferences/person-prefs", () => ({ getPersonPrefs: async () => ({ language: s.prefsLanguage }) }));
vi.mock("@/lib/zone", () => ({ renderZone: async (z: string | undefined) => ({ zone: z ?? "America/Chicago" }) }));

const runAskTurn = vi.hoisted(() => vi.fn<(o: Record<string, unknown>) => Promise<unknown>>(async () => ANSWER));
vi.mock("@/lib/ask/turn", () => ({ runAskTurn: (o: Record<string, unknown>) => runAskTurn(o) }));

const { POST, maxDuration, dynamic } = await import("./route");

const QUESTION = "SECRET-QUESTION what is on today";
const body = (extra: Record<string, unknown> = {}) => JSON.stringify({ messages: [{ role: "user", content: QUESTION }], ...extra });
const call = (raw: string | null = body(), accountId = A) => POST(
  new Request(`https://app.example/api/accounts/${accountId}/ask`, { method: "POST", body: raw, headers: { "content-type": "application/json" } }),
  { params: Promise.resolve({ accountId }) },
);
const turnArg = () => runAskTurn.mock.calls[0]![0] as {
  svc: unknown; ctx: { db: unknown; accountId: string; timezone: string; locale: string; now: Date };
  deps: { noteOpened: (id: string) => Promise<boolean> }; request: { messages: unknown[]; contactId: string | null };
  businessName: string; pageContact: { id: string; name: string | null } | null; startedAt: number; ref: string; onCalls?: unknown;
};

let errors: ReturnType<typeof vi.spyOn>;
let logs: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  Object.assign(s, {
    access: { userId: "user_owner", isAgency: false, role: "owner" }, paused: false, readiness: null, claim: "ok",
    account: { data: { name: "Rio Roofing — trial", brand_name: "Rio Roofing", timezone: "America/Chicago", language: "en" }, error: null },
    prefsLanguage: null, contact: null,
  });
  accountReads.length = 0;
  for (const f of [apiAccountAccessWithRole, claimAskTurn, getContact, serviceDb, dbForRequest, billingVerdictFor, noteOpenedApi, runAskTurn]) f.mockClear();
  errors = vi.spyOn(console, "error").mockImplementation(() => {});
  logs = vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  // Logs: ids, counts, outcomes and error classes only. Never the question, on any path.
  const printed = JSON.stringify([...errors.mock.calls, ...logs.mock.calls]);
  expect(printed).not.toContain("SECRET-QUESTION");
  errors.mockRestore();
  logs.mockRestore();
});

async function bodiless(res: Response, status: number) {
  expect(res.status).toBe(status);
  expect(await res.text()).toBe("");
  expect(res.headers.get("cache-control")).toBe("no-store");
}

describe("POST /api/accounts/[accountId]/ask: who", () => {
  it("is POST only, dynamic, and allowed 60 seconds", async () => {
    const mod = await import("./route");
    expect(Object.keys(mod).filter((k) => ["GET", "PUT", "PATCH", "DELETE"].includes(k))).toEqual([]);
    expect(maxDuration).toBe(60);
    expect(dynamic).toBe("force-dynamic");
  });

  it("signed out (or the agency with no live visit) is a bodiless 404, and nothing else runs (mutation: drop the access check -> FAILS)", async () => {
    s.access = null;
    await bodiless(await call(), 404);
    expect(apiAccountAccessWithRole).toHaveBeenCalledWith(A);
    expect(claimAskTurn).not.toHaveBeenCalled();
    expect(dbForRequest).not.toHaveBeenCalled();
    expect(runAskTurn).not.toHaveBeenCalled();
  });

  it("a malformed account id is the same 404 before any session read", async () => {
    await bodiless(await call(body(), "not-a-uuid"), 404);
    expect(apiAccountAccessWithRole).not.toHaveBeenCalled();
  });

  it("a Technician gets the same bodiless 404 as signed out, and no turn is claimed (mutation: skip the Technician check -> FAILS)", async () => {
    s.access = { userId: "user_tech", isAgency: false, role: "technician" };
    await bodiless(await call(), 404);
    expect(claimAskTurn).not.toHaveBeenCalled();
    expect(billingVerdictFor).not.toHaveBeenCalled();
    expect(runAskTurn).not.toHaveBeenCalled();
  });

  it("a client whose role could not be settled (null) gets the same 404, no claim and no turn: it fails closed like the database (mutation: refuse only role === \"technician\" -> FAILS)", async () => {
    s.access = { userId: "user_unsettled", isAgency: false, role: null };
    await bodiless(await call(), 404);
    expect(claimAskTurn).not.toHaveBeenCalled();
    expect(billingVerdictFor).not.toHaveBeenCalled();
    expect(runAskTurn).not.toHaveBeenCalled();
  });

  it.each([
    ["Staff", { userId: "user_staff", isAgency: false, role: "staff" }],
    ["the agency on a visit", { userId: "user_agency", isAgency: true, role: null }],
  ])("%s is answered", async (_label, access) => {
    s.access = access;
    const res = await call();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(ANSWER);
  });
});

describe("POST /api/accounts/[accountId]/ask: the body", () => {
  it.each([
    ["not JSON", "{nope"],
    ["no messages", JSON.stringify({ messages: [] })],
    ["the last message is not the person's", JSON.stringify({ messages: [{ role: "assistant", content: "hi" }] })],
    ["a contact id that is not an id", JSON.stringify({ messages: [{ role: "user", content: "hi" }], contactId: "abc" })],
  ])("%s is a bodiless 400 and claims nothing (mutation: skip parseAskBody -> FAILS)", async (_label, raw) => {
    await bodiless(await call(raw), 400);
    expect(claimAskTurn).not.toHaveBeenCalled();
    expect(runAskTurn).not.toHaveBeenCalled();
  });
});

describe("POST /api/accounts/[accountId]/ask: the free refusals, before any turn is spent", () => {
  it("a paused account is refused/paused in words, and no turn is claimed (mutation: claim before the pause check -> FAILS)", async () => {
    s.paused = true;
    const res = await call();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ state: "refused", reason: "paused", text: m["ask.refused.paused"] });
    expect(billingVerdictFor).toHaveBeenCalledWith(A);
    expect(claimAskTurn).not.toHaveBeenCalled();
    expect(runAskTurn).not.toHaveBeenCalled();
  });

  it.each(["global_off", "no_key"] as const)("AI not ready (%s) is refused/off, and no turn is claimed", async (readiness) => {
    s.readiness = readiness;
    expect(await (await call()).json()).toEqual({ state: "refused", reason: "off", text: m["ask.refused.off"] });
    expect(claimAskTurn).not.toHaveBeenCalled();
    expect(runAskTurn).not.toHaveBeenCalled();
  });

  it("a refusal is in the person's own language, read before the refusal (mutation: answer English always -> FAILS)", async () => {
    s.paused = true;
    s.prefsLanguage = "es";
    expect(await (await call()).json()).toEqual({ state: "refused", reason: "paused", text: m["ask.refused.paused.es"] });
  });
});

describe("POST /api/accounts/[accountId]/ask: the claim", () => {
  it("is made on the service client, for this account, this person and the account's month, with a timeout", async () => {
    await call();
    expect(claimAskTurn).toHaveBeenCalledTimes(1);
    const [db, a] = claimAskTurn.mock.calls[0] as unknown as [unknown, { accountId: string; userId: string; monthKey: string; signal: AbortSignal }];
    expect(db).toBe(SVC_DB);
    expect(a).toMatchObject({ accountId: A, userId: "user_owner" });
    expect(a.monthKey).toMatch(/^\d{4}-\d{2}$/);
    expect(a.signal).toBeInstanceOf(AbortSignal);
  });

  it.each([
    ["global_off", 200, "off", "ask.refused.off"],
    ["account_off", 200, "off", "ask.refused.off"],
    ["over_allowance", 200, "allowance", "ask.refused.allowance"],
    ["rate_short", 429, "slow_down", "ask.refused.slowDown"],
    ["rate_day", 429, "slow_down", "ask.refused.slowDown"],
  ] as const)("%s answers %i refused/%s and runs no turn (mutation: map the rate words to 200 -> FAILS)", async (word, status, reason, key) => {
    s.claim = word;
    const res = await call();
    expect(res.status).toBe(status);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ state: "refused", reason, text: m[key] });
    expect(runAskTurn).not.toHaveBeenCalled();
  });

  it("a claim that throws fails CLOSED: failed, no model call, logged by its class only (mutation: run the turn after a thrown claim -> FAILS)", async () => {
    s.claim = new TypeError("SECRET-RPC-DETAIL fetch failed");
    const res = await call();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ state: "failed", text: m["ask.failed"] });
    expect(runAskTurn).not.toHaveBeenCalled();
    const printed = JSON.stringify(errors.mock.calls);
    expect(printed).toContain("TypeError");
    expect(printed).not.toContain("SECRET-RPC-DETAIL");
  });
});

describe("POST /api/accounts/[accountId]/ask: the turn", () => {
  it("gets the person's own client as ctx.db and the service client only as svc (mutation: pass svc as ctx.db -> FAILS)", async () => {
    await call();
    const o = turnArg();
    expect(o.ctx.db).toBe(USER_DB);
    expect(o.ctx.db).not.toBe(SVC_DB);
    expect(o.svc).toBe(SVC_DB);
    expect(o.ctx).toMatchObject({ accountId: A, timezone: "America/Chicago", locale: "en" });
    expect(o.ctx.now).toBeInstanceOf(Date);
    expect(o.ref).toBe("ask");
    expect(o.onCalls).toBeUndefined();
    expect(o.request.messages).toEqual([{ role: "user", content: QUESTION }]);
  });

  it("reads the account on the person's own client, never the service client", async () => {
    await call();
    expect(accountReads).toEqual([{ table: "accounts", columns: expect.stringContaining("timezone"), id: A }]);
  });

  it("answers the turn's result as it is, never cached", async () => {
    const res = await call();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual(ANSWER);
  });

  it("the business is named by its brand name to a client, never the agency's internal label", async () => {
    await call();
    expect(turnArg().businessName).toBe("Rio Roofing");
  });

  it("the agency, with no brand name set, sees its own label for the account", async () => {
    s.access = { userId: "user_agency", isAgency: true, role: null };
    s.account = { data: { name: "Rio Roofing — trial", brand_name: null, timezone: "America/Chicago", language: "en" }, error: null };
    await call();
    expect(turnArg().businessName).toBe("Rio Roofing — trial");
  });

  it("a client with no brand name is never shown the agency's internal label", async () => {
    s.account = { data: { name: "Rio Roofing — trial", brand_name: null, timezone: "America/Chicago", language: "en" }, error: null };
    await call();
    expect(turnArg().businessName).not.toContain("trial");
  });

  it("an unreadable contactId is dropped silently: pageContact null (mutation: trust the browser's contactId -> FAILS)", async () => {
    s.contact = null;
    await call(body({ contactId: K }));
    expect(getContact).toHaveBeenCalledWith(USER_DB, A, K);
    expect(turnArg().pageContact).toBeNull();
  });

  it("a readable contactId becomes the page's customer, read on the person's own client", async () => {
    s.contact = { id: K, first_name: "Ana", last_name: "Rivera" };
    await call(body({ contactId: K }));
    expect(getContact).toHaveBeenCalledWith(USER_DB, A, K);
    expect(turnArg().pageContact).toEqual({ id: K, name: "Ana Rivera" });
  });

  it("a contact read that throws drops the page's customer, logs its class only, and still answers", async () => {
    s.contact = new RangeError("SECRET-CONTACT-DETAIL");
    const res = await call(body({ contactId: K }));
    expect(await res.json()).toEqual(ANSWER);
    expect(turnArg().pageContact).toBeNull();
    const printed = JSON.stringify(errors.mock.calls);
    expect(printed).toContain("RangeError");
    expect(printed).not.toContain("SECRET-CONTACT-DETAIL");
  });

  it("no contactId reads no contact", async () => {
    await call();
    expect(getContact).not.toHaveBeenCalled();
    expect(turnArg().pageContact).toBeNull();
  });

  it("deps.noteOpened logs the open through noteOpenedApi with this caller's access and answers its verdict (mutation: answer true without logging -> FAILS)", async () => {
    s.access = { userId: "user_agency", isAgency: true, role: null };
    await call();
    noteOpenedApi.mockResolvedValueOnce(false);
    expect(await turnArg().deps.noteOpened(K)).toBe(false);
    expect(noteOpenedApi).toHaveBeenCalledWith(s.access, A, { kind: "contact", recordId: K });
  });

  it("the turn runs in the person's language", async () => {
    s.prefsLanguage = "es";
    await call();
    expect(turnArg().ctx.locale).toBe("es");
  });

  it("an account read that fails still answers, in the account's fallback zone, and logs no detail", async () => {
    s.account = { data: null, error: { message: "SECRET-PG-DETAIL" } };
    const res = await call();
    expect(await res.json()).toEqual(ANSWER);
    expect(JSON.stringify(errors.mock.calls)).not.toContain("SECRET-PG-DETAIL");
  });

  it("no person's client (no Clerk token) fails before any turn is claimed", async () => {
    dbForRequest.mockRejectedValueOnce(new Error("dbForRequest: no Clerk token on this request"));
    const res = await call();
    expect(await res.json()).toEqual({ state: "failed", text: m["ask.failed"] });
    expect(claimAskTurn).not.toHaveBeenCalled();
    expect(runAskTurn).not.toHaveBeenCalled();
  });
});

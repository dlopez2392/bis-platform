import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// --- @bis/db: the real package (so `brandDisplayName` is the real resolver,
// not a copy of it), with the four data reads replaced. `serviceDb` returns a
// projection-filtered `accounts` stub: the row below only yields the columns
// the route's own `.select(...)` string asks for, so an assertion on a column
// can only pass if the code requested it — the same trick
// `api/voice/incoming/route.test.ts` and `b/[publicId]/actions.test.ts` use.
const getPhoneNumberByE164Mock = vi.hoisted(() => vi.fn());
const getVoiceProfileMock = vi.hoisted(() => vi.fn());
const getOrCreateCalendarMock = vi.hoisted(() => vi.fn());
const recordWebSessionMock = vi.hoisted(() => vi.fn());
const countWebSessionsByIpMock = vi.hoisted(() => vi.fn());
const countWebSessionsForAccountMock = vi.hoisted(() => vi.fn());
// S-47c: the live price list. Replaced, never the real one: the real read would hit the projection stub below,
// fail, and every test here would silently run on the failed-read prompt. The RPC is a spy only, to prove the demo
// records nothing.
const listVoiceServicesMock = vi.hoisted(() => vi.fn());
const ensureKnowledgeSnapshotMock = vi.hoisted(() => vi.fn());
// S-47d: the switch and the planned closed days, live reads for the demo (no stamp).
const getBusinessStatusRowMock = vi.hoisted(() => vi.fn());
const listClosedDaysFromMock = vi.hoisted(() => vi.fn());
const dbQuerySpy = vi.hoisted(() => ({ fromCalls: [] as string[], eqCalls: [] as [string, unknown][] }));

/** The agency's INTERNAL label deliberately differs from `brand_name` and
 *  carries the "— trial" suffix such labels carry. The route no longer
 *  selects `name` at all, so the projection filter drops it; the scan at the
 *  bottom only passes if it stays dropped. */
const accountRow = {
  name: "Rio Roofing — trial", timezone: "America/Chicago",
  brand_name: "Rio Roofing Co", brand_logo_path: "logos/rio.png", brand_color: "#1a2b3c",
  brand_neutral: "warm" as const, brand_corners: "soft" as const, brand_type: "inter" as const,
  brand_mode: "light" as const, reply_to_email: "owner-reply@rio.example",
};

vi.mock("@bis/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@bis/db")>();
  return {
    ...actual,
    serviceDb: () => ({
      from: (table: string) => {
        dbQuerySpy.fromCalls.push(table);
        return {
          select: (cols: string) => ({
            eq: (col: string, val: unknown) => {
              dbQuerySpy.eqCalls.push([col, val]);
              return {
                single: async () => {
                  const wanted = cols.split(",").map((c) => c.trim());
                  return {
                    data: Object.fromEntries(Object.entries(accountRow).filter(([key]) => wanted.includes(key))),
                    error: null,
                  };
                },
              };
            },
          }),
        };
      },
    }),
    getPhoneNumberByE164: (...a: unknown[]) => getPhoneNumberByE164Mock(...a),
    getVoiceProfile: (...a: unknown[]) => getVoiceProfileMock(...a),
    getOrCreateCalendar: (...a: unknown[]) => getOrCreateCalendarMock(...a),
    recordWebSession: (...a: unknown[]) => recordWebSessionMock(...a),
    countWebSessionsByIp: (...a: unknown[]) => countWebSessionsByIpMock(...a),
    countWebSessionsForAccount: (...a: unknown[]) => countWebSessionsForAccountMock(...a),
    listVoiceServices: (...a: unknown[]) => listVoiceServicesMock(...a),
    ensureKnowledgeSnapshot: (...a: unknown[]) => ensureKnowledgeSnapshotMock(...a),
    getBusinessStatusRow: (...a: unknown[]) => getBusinessStatusRowMock(...a),
    listClosedDaysFrom: (...a: unknown[]) => listClosedDaysFromMock(...a),
  };
});

// --- web-demo: the ticket check is the website's signed token; everything
// else (origin allowlist, the appended notice, the caps) stays real. -------
vi.mock("@/lib/voice/web-demo", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/voice/web-demo")>();
  return { ...actual, verifyTicket: () => ({ ok: true as const, nonce: "test-nonce" }) };
});

// minors-1b item 6: a passthrough spy (dashboard/layout.test.ts's own precedent on requestLocale) — the
// real effectiveStatusOrUnknown still runs, so every other test's prompt text is unchanged; this one
// alone asks whether it was called at ALL on a failed status read.
vi.mock("@/lib/business-status/status", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/business-status/status")>();
  return { ...actual, effectiveStatusOrUnknown: vi.fn(actual.effectiveStatusOrUnknown) };
});

import { POST } from "./route";
import { WEB_SESSION_MAX_PER_IP, WEB_SESSION_MAX_PER_ACCOUNT_PER_DAY } from "@/lib/voice/web-demo";
import { effectiveStatusOrUnknown } from "@/lib/business-status/status";
import { fileURLToPath } from "node:url";
import { checkSamples, digestPrompts, WEBSITE_DEMO_MESSAGE_WORDS } from "@/lib/voice/prompt-snapshots.fixture";
import { CUSTOMER_TOOL_NAMES } from "@/lib/tools/customer/specs";
import { bodyDigest, FAKE_REALTIME, FAKE_TRANSCRIBE, stubVoiceModels, withModels } from "@/lib/voice/testing/voice-models";

const ORIGIN = "https://bis-rgv.com";
const PHONE_ROW = { id: "pn1", account_id: "acct1", e164: "+19565550999", telnyx_id: null, status: "live" as const };
/** `greeting_en` blank on purpose: the route then builds its own
 *  "Thanks for calling …" line, the second place the name is spoken. */
const PROFILE_ROW = {
  id: "vp1", account_id: "acct1", persona_name: "Sofía",
  greeting_en: "", greeting_es: "",
  facts: "-", services: "-", languages: "en" as const, booking_enabled: true,
  after_hours: "hours_then_message" as const, enabled: true,
  textback_enabled: false, textback_body: null,
  trade_module: null,
  business_hours: null,
};
const CALENDAR_ROW = {
  id: "cal1", account_id: "acct1", public_id: "cal_pub1", enabled: true,
  slot_duration_minutes: 30, buffer_minutes: 0, min_notice_hours: 1, max_advance_days: 14,
  open_hours: {}, notify_emails: [], meeting_type: "phone" as const,
};

const fetchMock = vi.fn();

function req(): Request {
  return new Request("https://app.bis-rgv.com/api/voice/web/session", {
    method: "POST",
    headers: { origin: ORIGIN, "content-type": "application/json" },
    body: JSON.stringify({ ticket: "signed-by-the-website" }),
  });
}

/** Same request `req()` builds — the ticket is meaningless here since
 *  `verifyTicket` is mocked above, but the name is what the cap tests read. */
const requestWithValidTicket = req;

function okClientSecretResponse() {
  return { ok: true, status: 200, json: async () => ({ value: "ek_test", expires_at: 1 }) };
}

beforeEach(() => {
  vi.stubEnv("SOFIA_WEB_ORIGINS", ORIGIN);
  vi.stubEnv("SOFIA_WEB_SECRET", "s3cret");
  vi.stubEnv("SOFIA_WEB_NUMBER", "+19565550999");
  vi.stubEnv("OPENAI_API_KEY", "sk-test");
  // `clientIp`+`hashIp` (forms/guards.ts) need a signing key for the IP hash
  // the caps are keyed on — same var `f/[publicId]/actions.test.ts` stubs.
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "test-service-key");
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  fetchMock.mockResolvedValue(okClientSecretResponse());
  getPhoneNumberByE164Mock.mockReset().mockResolvedValue(PHONE_ROW);
  getVoiceProfileMock.mockReset().mockResolvedValue(PROFILE_ROW);
  getOrCreateCalendarMock.mockReset().mockResolvedValue(CALENDAR_ROW);
  // Under both caps and a fresh nonce by default, so the pre-existing tests
  // below (written before Task 2) still mint without change.
  recordWebSessionMock.mockReset().mockResolvedValue(true);
  countWebSessionsByIpMock.mockReset().mockResolvedValue(0);
  countWebSessionsForAccountMock.mockReset().mockResolvedValue(0);
  listVoiceServicesMock.mockReset().mockResolvedValue([]);
  ensureKnowledgeSnapshotMock.mockReset().mockResolvedValue(5);
  // S-47d: a successful read with no row (open) and no closed days by default.
  getBusinessStatusRowMock.mockReset().mockResolvedValue(null);
  listClosedDaysFromMock.mockReset().mockResolvedValue([]);
  dbQuerySpy.fromCalls.length = 0;
  dbQuerySpy.eqCalls.length = 0;
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("POST /api/voice/web/session — the name a website visitor hears", () => {
  /**
   * The web demo resolves the same tenant as the phone path and must call the
   * company the same thing: the BRAND name, never the agency's internal
   * `accounts.name` label. Until the brand-name resolver landed this route read
   * `acct.name` for both `businessName` and its default greeting, on a public
   * surface with no test at all.
   *
   * Mutation: re-add `name` to the route's `.select(...)` and its cast, and set
   * `businessName = acct.name` — the scan below finds "trial".
   */
  it("mints a session whose prompt carries the brand name and never the internal label", async () => {
    const res = await POST(req());
    expect(res.status).toBe(200);

    // The read really went to `accounts`, filtered by the resolved account id.
    expect(dbQuerySpy.fromCalls).toContain("accounts");
    expect(dbQuerySpy.eqCalls).toContainEqual(["id", "acct1"]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]! as [string, { body: string }];
    expect(url).toBe("https://api.openai.com/v1/realtime/client_secrets");
    const sent = String(init.body);
    const { session } = JSON.parse(sent) as { session: { instructions: string; tools: unknown[] } };

    expect(session.instructions).toContain(accountRow.brand_name);
    // The whole minted body, lower-cased: the prompt upper-cases the name in
    // one line, and the label must not have reached ANY field. (The route's
    // own "Thanks for calling …" default greeting is built from the same
    // resolver but `buildSystemPrompt` does not embed `greeting`, so it never
    // appears in this body — the scan is the guard for both uses.)
    expect(sent.toLowerCase()).not.toContain("trial");
    // A stranger's browser gets no tools, regardless of the tenant's setting.
    expect(session.tools).toEqual([]);
  });

  // Owner decision B (2026-10-09): "Always take a message" changed the PHONE
  // line only. The browser demo keeps the conditional line it always had.
  it("on a message_only profile, keeps the old conditional after-hours line, never the phone's MESSAGES ONLY", async () => {
    getVoiceProfileMock.mockResolvedValue({ ...PROFILE_ROW, after_hours: "message_only" });
    const res = await POST(req());
    expect(res.status).toBe(200);
    const [, init] = fetchMock.mock.calls[0]! as [string, { body: string }];
    const { session } = JSON.parse(String(init.body)) as { session: { instructions: string } };
    expect(session.instructions).toContain(
      "AFTER HOURS — If the business is closed right now, say so briefly and point them to the next step the notice below gives; do not attempt anything else.",
    );
    expect(session.instructions).not.toContain("MESSAGES ONLY");
  });

  it("refuses with 503, and mints nothing, when the accounts read fails", async () => {
    // Mutation: drop the `if (error || !account)` guard in the route — a
    // session would be minted on a row that never came back.
    const failing = {
      from: () => ({ select: () => ({ eq: () => ({ single: async () => ({ data: null, error: { message: "boom" } }) }) }) }),
    };
    const db = await import("@bis/db");
    const spy = vi.spyOn(db, "serviceDb").mockReturnValue(failing as unknown as ReturnType<typeof db.serviceDb>);
    try {
      const res = await POST(req());
      expect(res.status).toBe(503);
      expect(await res.json()).toEqual({ error: "unavailable" });
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });
});

describe("POST /api/voice/web/session — how many sessions this route will mint", () => {
  it("refuses a replayed ticket without calling OpenAI", async () => {
    // recordWebSession returns false when the nonce is already spent.
    recordWebSessionMock.mockResolvedValue(false);
    const res = await POST(requestWithValidTicket());
    expect(res.status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses once this IP is over its window cap, without calling OpenAI", async () => {
    countWebSessionsByIpMock.mockResolvedValue(WEB_SESSION_MAX_PER_IP);
    const res = await POST(requestWithValidTicket());
    expect(res.status).toBe(429);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(recordWebSessionMock).not.toHaveBeenCalled();
  });

  it("refuses once this ACCOUNT is over its daily cap, without calling OpenAI", async () => {
    countWebSessionsForAccountMock.mockResolvedValue(WEB_SESSION_MAX_PER_ACCOUNT_PER_DAY);
    const res = await POST(requestWithValidTicket());
    expect(res.status).toBe(429);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(recordWebSessionMock).not.toHaveBeenCalled();
  });

  it("records the session BEFORE minting — a mint that is never recorded cannot be counted", async () => {
    const order: string[] = [];
    recordWebSessionMock.mockImplementation(async () => { order.push("record"); return true; });
    fetchMock.mockImplementation(async () => { order.push("mint"); return okClientSecretResponse(); });
    await POST(requestWithValidTicket());
    expect(order).toEqual(["record", "mint"]);
  });

  it("a counter that throws refuses the session rather than minting an uncounted one", async () => {
    // Fail CLOSED. This route spends money; a broken counter must not become
    // an open tap. Contrast the silence guard, which fails open because the
    // cost of its failure is one extra call, not an unbounded one.
    countWebSessionsByIpMock.mockRejectedValue(new Error("db down"));
    const res = await POST(requestWithValidTicket());
    expect(res.status).toBe(503);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("POST /api/voice/web/session — trade rules (S-47b)", () => {
  const sentInstructions = () => {
    const [, init] = fetchMock.mock.calls[0]! as [string, { body: string }];
    return (JSON.parse(String(init.body)) as { session: { instructions: string } }).session.instructions;
  };
  it("passes the profile's module into the demo's prompt, in the demo's tool-less variant (mutation: drop tradeModule from the demo's input -> FAILS)", async () => {
    getVoiceProfileMock.mockResolvedValue({ ...PROFILE_ROW, trade_module: "insurance_pc" });
    expect((await POST(req())).status).toBe(200);
    const s = sentInstructions();
    expect(s).toContain("TRADE RULES — INSURANCE (PROPERTY AND CASUALTY):");
    expect(s).toContain(" Then tell them you cannot pass a message on from here: they can call the agency directly, or use the number to report a claim on their insurance card.");
  });
  it("no module: no trade rules", async () => {
    getVoiceProfileMock.mockResolvedValue({ ...PROFILE_ROW, trade_module: null });
    await POST(req());
    expect(sentInstructions()).not.toContain("TRADE RULES —");
  });
});

describe("POST /api/voice/web/session — what Sofía knows (S-47c)", () => {
  const instructions = () => {
    const [, init] = fetchMock.mock.calls[0]! as [string, { body: string }];
    return (JSON.parse(String(init.body)) as { session: { instructions: string } }).session.instructions;
  };
  const CLOSED = "- Do not give, confirm or estimate any price, rate or amount right now, not even one written above. If asked, say the business will confirm pricing and point them to the next step the notice below gives. This overrides any rule below that allows a price from the facts.";

  it("the demo's prompt carries the live list and hours, records nothing and stamps nothing (mutations: drop priceList or businessHours from promptInput -> FAILS)", async () => {
    getVoiceProfileMock.mockResolvedValue({ ...PROFILE_ROW, business_hours: { tue: [["08:00", "18:00"]] } });
    listVoiceServicesMock.mockResolvedValue([{ id: "s1", account_id: "acct1", position: 1, created_at: "x", name_en: "Roof check", name_es: null,
      description_en: null, description_es: null, price_kind: "free", amount_cents: null, amount_max_cents: null, unit_en: null, unit_es: null }]);
    const res = await POST(req());
    expect(res.status).toBe(200);
    expect(listVoiceServicesMock).toHaveBeenCalledWith(expect.anything(), "acct1");
    expect(instructions()).toContain(`- Roof check — English: "There is no charge for Roof check." Spanish: "Roof check no tiene costo."`);
    expect(instructions()).toContain("BUSINESS HOURS (");
    expect(instructions()).not.toContain(CLOSED);
    expect(ensureKnowledgeSnapshotMock).not.toHaveBeenCalled();
  });

  it("a failed services read still mints the session, without the list and with the C20 closed price line (SD9; mutation: drop priceListUnavailable from promptInput -> FAILS)", async () => {
    listVoiceServicesMock.mockRejectedValue(new Error("listVoiceServices failed: boom"));
    const res = await POST(req());
    expect(res.status).toBe(200);
    expect(instructions()).not.toContain("SERVICES AND PRICES");
    expect(instructions()).toContain(CLOSED);
    expect(ensureKnowledgeSnapshotMock).not.toHaveBeenCalled();
  });
});

describe("POST /api/voice/web/session — today's status and the closed days (S-47d, spec 5.4.3)", () => {
  const instructions = () => {
    const [, init] = fetchMock.mock.calls[0]! as [string, { body: string }];
    return (JSON.parse(String(init.body)) as { session: { instructions: string } }).session.instructions;
  };

  it("a Closed today row reaches the demo's TODAY line — live reads, nothing stamped", async () => {
    getBusinessStatusRowMock.mockResolvedValue({
      account_id: "acct1", state: "closed_today" as const, late_minutes: null,
      until: "2099-01-01T00:00:00.000000Z", set_by: "owner_1", set_at: "2026-10-01T00:00:00.000000Z",
    });
    const res = await POST(req());
    expect(res.status).toBe(200);
    expect(getBusinessStatusRowMock).toHaveBeenCalledWith(expect.anything(), "acct1");
    expect(instructions()).toContain("TODAY: The business is closed today. It opens again");
    // The demo records and stamps nothing (unlike the phone and the chat).
    expect(ensureKnowledgeSnapshotMock).not.toHaveBeenCalled();
  });

  it("the closed days reach the demo's CLOSED DAYS block, read live", async () => {
    // The fixture is a closure on FIXED dates, and a closed day already over is dropped from what
    // she is told (`payload.ts`), so the clock is pinned before it. On the real clock this went red
    // on 2026-12-26, for every branch.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-24T18:00:00.000Z"));
    try {
      listClosedDaysFromMock.mockResolvedValue([
        { id: "cd1", account_id: "acct1", starts_on: "2026-12-24", ends_on: "2026-12-25", reason: "holiday", created_by: "owner_1", created_at: "2026-10-01T00:00:00Z" },
      ]);
      const res = await POST(req());
      expect(res.status).toBe(200);
      expect(listClosedDaysFromMock).toHaveBeenCalledWith(expect.anything(), "acct1", expect.any(String));
      expect(instructions()).toContain("- Thursday, December 24 to Friday, December 25, 2026 (holiday)");
    } finally {
      vi.useRealTimers();
    }
  });

  it("a status read that throws still mints the session, with no TODAY line", async () => {
    getBusinessStatusRowMock.mockRejectedValue(new Error("getBusinessStatusRow failed: boom"));
    const res = await POST(req());
    expect(res.status).toBe(200);
    expect(instructions()).not.toContain("TODAY:");
  });

  // minors-1b item 6: today's prompt text is unaffected either way (effectiveStatusOrUnknown({row: null,
  // ...}) already reads "open", and todayLine("open") is already null) — but a failed read must never be
  // folded into "no row" and handed to effectiveStatusOrUnknown as if it were one; it must short-circuit
  // to effective=null directly, the same FAILED-marker shape api/voice/incoming/route.ts already uses.
  it("a status read that throws skips effectiveStatusOrUnknown entirely — never folded into row: null (mutation: .catch(() => null) -> FAILS)", async () => {
    getBusinessStatusRowMock.mockRejectedValue(new Error("getBusinessStatusRow failed: boom"));
    vi.mocked(effectiveStatusOrUnknown).mockClear();
    const res = await POST(req());
    expect(res.status).toBe(200);
    expect(effectiveStatusOrUnknown).not.toHaveBeenCalled();
  });

  // Task 10 review (orchestrator ruling, S17 extended): the status row read can succeed (open) while the
  // closed-days read fails — [] is not "none planned", it is "unknown", and a day actually inside an unseen
  // closed range must never read as open.
  describe("a closed-days read that fails while the status reads open (S17 extended)", () => {
    it("is unknown, never a guessed open: no TODAY line, the session still mints", async () => {
      // getBusinessStatusRowMock's default (beforeEach) is a successful `null` row — open.
      listClosedDaysFromMock.mockRejectedValue(new Error("listClosedDaysFrom failed: boom"));
      const res = await POST(req());
      expect(res.status).toBe(200);
      expect(instructions()).not.toContain("TODAY:");
    });

    // "open" has no TODAY line either way (guessed or unknown), so a running_late row is what actually
    // proves this in the prompt text: its own TODAY line is a real string, and it does not depend on
    // closedDays at all for its STATE — exactly why it must still become unknown (a closed day this demo
    // could not see would have outranked it, S11), unlike closed_today/storm below.
    it("the same is true of a running_late row: no TODAY line (mutation: drop the unknown branch -> FAILS)", async () => {
      getBusinessStatusRowMock.mockResolvedValue({
        account_id: "acct1", state: "running_late" as const, late_minutes: 15,
        until: "2099-01-01T00:00:00.000000Z", set_by: "owner_1", set_at: "2026-10-23T12:00:00.000000Z",
      });
      listClosedDaysFromMock.mockRejectedValue(new Error("listClosedDaysFrom failed: boom"));
      const res = await POST(req());
      expect(res.status).toBe(200);
      expect(instructions()).not.toContain("TODAY:");
    });

    it("a storm status stands on its own: the TODAY line survives a failed closed-days read", async () => {
      getBusinessStatusRowMock.mockResolvedValue({
        account_id: "acct1", state: "storm" as const, late_minutes: null, until: null,
        set_by: "owner_1", set_at: "2026-10-23T12:00:00.000000Z",
      });
      listClosedDaysFromMock.mockRejectedValue(new Error("listClosedDaysFrom failed: boom"));
      const res = await POST(req());
      expect(res.status).toBe(200);
      expect(instructions()).toContain("TODAY: The business is closed because of a storm, until further notice.");
    });
  });
});

// F-023 PR 4: the demo's whole instructions (prompt + webDemoNotice) as this route mints them, byte for byte:
// trade module (none + both) × languages × after-hours setting × hours (none, open now, closed now) = 54, plus an
// open-ended storm row × module × after-hours = 6. Three are kept as full text (one per trade module, open and
// closed); the other 57 are one digest. See lib/voice/prompt-snapshots.fixture.ts for how to rewrite the samples and
// see a digest's changed text.
describe("POST /api/voice/web/session — the whole prompt it mints (F-023 PR 4 snapshot)", () => {
  const FIXTURE = fileURLToPath(new URL("./route.prompt-samples.json", import.meta.url));
  const SAMPLES = ["no-module|hours_then_message|en|open", "insurance_pc|message_only|es|closed", "events|hours_then_message|both|closed"];
  /** sha256 (digestPrompts) over the 57 prompts that are not SAMPLES, in enumeration order: re-baselined 2026-11-19, when the website demo's wording pointed to its notice and lost the callback line. */
  const REST_DIGEST = "2aed22e5853307c555d577a75fa8cfbd845513c89887ebaaefb3515f63a3ea1d";
  /** A Tuesday, 10:00 AM in Chicago. */
  const NOW = new Date("2027-06-01T15:00:00Z");
  const HOURS = { none: null, open: { tue: [["08:00", "18:00"]] }, closed: { tue: [["13:00", "18:00"]], wed: [["08:00", "12:00"]] } };
  const STORM_ROW = {
    account_id: "acct1", state: "storm" as const, late_minutes: null, until: null,
    set_by: "owner_1", set_at: "2026-10-23T12:00:00.000000Z",
  };

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    vi.stubEnv("APP_ORIGIN", "https://app.bis-rgv.com");
    vi.stubEnv("SOFIA_WEB_DISPLAY_NUMBER", "(956) 555-0999");
  });
  afterEach(() => { vi.useRealTimers(); });

  async function minted(profile: Record<string, unknown>, statusRow: unknown = null): Promise<string> {
    fetchMock.mockClear();
    getVoiceProfileMock.mockResolvedValue({ ...PROFILE_ROW, ...profile });
    getBusinessStatusRowMock.mockResolvedValue(statusRow);
    expect((await POST(req())).status).toBe(200);
    const [, init] = fetchMock.mock.calls[0]! as [string, { body: string }];
    return (JSON.parse(String(init.body)) as { session: { instructions: string } }).session.instructions;
  }

  async function allMinted(): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    for (const trade_module of [null, "insurance_pc", "events"] as const)
      for (const after_hours of ["hours_then_message", "message_only"] as const) {
        for (const languages of ["en", "es", "both"] as const)
          for (const [hours, business_hours] of Object.entries(HOURS))
            out[`${trade_module ?? "no-module"}|${after_hours}|${languages}|${hours}`] =
              await minted({ trade_module, after_hours, languages, business_hours });
        out[`${trade_module ?? "no-module"}|${after_hours}|en|storm`] =
          await minted({ trade_module, after_hours, languages: "en", business_hours: null }, STORM_ROW);
      }
    return out;
  }

  it("every combination is exactly the captured one (60 of them: 3 samples in full, 57 as a digest)", async () => {
    const actual = await allMinted();
    expect(Object.keys(actual).length).toBe(60);
    const r = checkSamples(FIXTURE, Object.fromEntries(SAMPLES.map((k) => [k, actual[k]!])));
    expect(r.written, "WRITE_PROMPT_SNAPSHOTS=1 rewrote the samples; run again without it").toBe(false);
    expect(r.keys).toEqual(SAMPLES);
    for (const m of r.mismatched) expect.soft(m.actual, m.key).toBe(m.expected);
    const rest = Object.entries(actual).filter(([k]) => !SAMPLES.includes(k)).map(([, p]) => p);
    expect(rest.length).toBe(57);
    expect.soft(digestPrompts(rest), "the 57 prompts that are not samples").toBe(REST_DIGEST);
  });

  // Owner decision 2026-11-19: nothing reaches anyone from the website demo, so above its notice the prompt never tells
  // her to take a message, ask for a callback number or have someone call back; it points to the notice, which is
  // there, after a blank line.
  it("never tells her to take a message, in any combination, and always carries the notice after a blank line", async () => {
    const HEADING = "## This conversation is happening on the website, not the phone";
    const wrong = Object.entries(await allMinted()).flatMap(([key, text]) => {
      const at = text.indexOf(`\n\n${HEADING}`);
      if (at < 0) return [`${key}: no notice after a blank line`];
      const above = text.slice(0, at);
      return WEBSITE_DEMO_MESSAGE_WORDS.test(above) ? [`${key}: ${above.split("\n").find((l) => WEBSITE_DEMO_MESSAGE_WORDS.test(l))}`] : [];
    });
    expect(wrong).toEqual([]);
  });

  // The F-023 §2 defect's regression test: this route mints `tools: []`, so the prompt may name no tool.
  it("names no customer tool, in any combination: the session has none", async () => {
    const named = Object.entries(await allMinted())
      .flatMap(([key, text]) => CUSTOMER_TOOL_NAMES.filter((n) => text.includes(n)).map((n) => `${key}: ${n}`));
    expect(named).toEqual([]);
  });
});

// Model switch PR 4: the website demo's two models come from env (incoming/route.test.ts has the phone's). They are
// read when session-config loads, so each body comes from a FRESH copy of the route; the pin is the bytes today's
// code minted (captured before the change).
describe("POST /api/voice/web/session — the voice models come from env; with none set, the minted body is today's", () => {
  const MINTED_DIGEST = "7257ca3c11dad312f805b5bfa3ebc3130aad744fa0f74788b831f33a559a0795";
  /** The exact client_secrets body a fresh copy of the route sends with these models in env. */
  async function minted(models: { realtime?: string; transcribe?: string }): Promise<string> {
    stubVoiceModels(models);
    vi.stubEnv("SOFIA_WEB_DISPLAY_NUMBER", "");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-16T15:00:00Z"));
    vi.resetModules();
    try {
      const { POST: freshPost } = await import("./route");
      fetchMock.mockClear();
      expect((await freshPost(req())).status).toBe(200);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock.mock.calls[0]![0]).toBe("https://api.openai.com/v1/realtime/client_secrets");
      return String((fetchMock.mock.calls[0]![1] as { body: string }).body);
    } finally {
      vi.useRealTimers();
      vi.resetModules();
    }
  }
  const session = (sent: string) => (JSON.parse(sent) as { session: Parameters<typeof withModels>[0] }).session;

  it("with no model env set, the minted body is byte for byte today's", async () => {
    const sent = await minted({});
    expect(session(sent).model).toBe("gpt-realtime");
    expect(session(sent).audio.input.transcription).toEqual({ model: "gpt-4o-mini-transcribe" });
    expect(bodyDigest(sent)).toBe(MINTED_DIGEST);
  });
  it("TRANSCRIBE_MODEL reaches the minted session, and moves nothing else", async () => {
    const today = session(await minted({}));
    expect(session(await minted({ transcribe: FAKE_TRANSCRIBE }))).toEqual(withModels(today, { transcribe: FAKE_TRANSCRIBE }));
  });
  it("REALTIME_MODEL reaches the minted session, and moves nothing else", async () => {
    const today = session(await minted({}));
    expect(session(await minted({ realtime: FAKE_REALTIME }))).toEqual(withModels(today, { realtime: FAKE_REALTIME }));
  });
});

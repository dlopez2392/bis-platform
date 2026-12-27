import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { SupabaseClient } from "@bis/db";
import type { AiInput, AiResult, AiToolCall } from "@/lib/ai/gateway";
import type { StaffReadContext } from "@/lib/tools/staff/read";
import { t } from "@/lib/i18n/t";
import { m } from "@/lib/messages";

// The provider is faked; AI_GATEWAY_OFF=1 is honoured the way the real gateway does (no provider, a global_off refusal).
const aiComplete = vi.fn<(db: unknown, input: AiInput) => Promise<AiResult>>();
vi.mock("@/lib/ai/gateway", () => ({
  aiOverheadMs: () => 1_000,
  aiComplete: async (db: unknown, input: AiInput): Promise<AiResult> =>
    process.env.AI_GATEWAY_OFF === "1" ? { ok: false, reason: "global_off" } : aiComplete(db, input),
}));
const runAskTool = vi.fn<(c: unknown, d: unknown, name: string, args: Record<string, unknown>) => Promise<unknown>>();
vi.mock("./tools", async (orig) => ({ ...(await orig<typeof import("./tools")>()), runAskTool: (...a: Parameters<typeof runAskTool>) => runAskTool(...a) }));

const linksFor = vi.hoisted(() => vi.fn());
vi.mock("./links", async (orig) => {
  const real = await orig<typeof import("./links")>();
  linksFor.mockImplementation(real.linksFor);
  return { ...real, linksFor: (...a: Parameters<typeof real.linksFor>) => linksFor(...a) };
});

import { runAskTurn, cleanAnswer, ASK_MAX_TOOL_CALLS, ASK_TOTAL_MS, ASK_PER_CALL_MS } from "./turn";

const A = "22222222-2222-4222-8222-222222222222";
const C1 = "33333333-3333-4333-8333-333333333333";
const svc = { marker: "svc" } as unknown as SupabaseClient;
const ctx = (locale: "en" | "es" = "en"): StaffReadContext => ({ db: {} as SupabaseClient, accountId: A, timezone: "America/Chicago", locale, now: new Date("2026-12-14T21:00:00Z") });
const deps = { noteOpened: async () => true };
const ok = (text: string, toolCalls?: AiToolCall[]): AiResult =>
  ({ ok: true, text, model: "m", usage: { inputTokens: 1, outputTokens: 1, costMicroUsd: 0 }, ...(toolCalls ? { toolCalls } : {}) } as AiResult);
const QUESTION = "SECRET-QUESTION where is the Garza job?";
const run = (over: Partial<Parameters<typeof runAskTurn>[0]> = {}, locale: "en" | "es" = "en") => runAskTurn({
  svc, ctx: ctx(locale), deps, request: { messages: [{ role: "user", content: QUESTION }], pathname: null, contactId: null },
  businessName: "Casa Verde", pageContact: null, startedAt: Date.now(), ref: "ask 1", ...over,
});

let logs: ReturnType<typeof vi.spyOn>[];
beforeEach(() => {
  aiComplete.mockReset(); runAskTool.mockReset(); linksFor.mockClear(); delete process.env.AI_GATEWAY_OFF;
  logs = [vi.spyOn(console, "log").mockImplementation(() => {}), vi.spyOn(console, "error").mockImplementation(() => {}), vi.spyOn(console, "warn").mockImplementation(() => {})];
});
afterEach(() => { vi.restoreAllMocks(); delete process.env.AI_GATEWAY_OFF; });

describe("cleanAnswer", () => {
  it("removes a URL and a uuid the model wrote, keeping the words around them", () => {
    const out = cleanAnswer(`See https://x.test/a for it, id ${C1}. Ana is booked [here](https://x.test/b) at 9.`);
    expect(out).not.toContain("x.test");
    expect(out).not.toContain(C1);
    expect(out).toContain("Ana is booked here at 9.");
    expect(out).toContain("See for it");
  });
  it("**x** and __x__ become x", () => {
    expect(cleanAnswer("**Wednesday, December 23** and __4 llamadas__ today")).toBe("Wednesday, December 23 and 4 llamadas today");
  });
  it("a leading '- ', '* ' or '# ' on a line is dropped, and a list keeps its line breaks", () => {
    expect(cleanAnswer("# Today\n- 10:30 AM \u2014 Ana\n* 2:00 PM \u2014 Luis\n**4:15 PM** \u2014 Rosa")).toBe("Today\n10:30 AM \u2014 Ana\n2:00 PM \u2014 Luis\n4:15 PM \u2014 Rosa");
  });
  it("single asterisks and underscores inside words are left alone", () => {
    expect(cleanAnswer("snake_case_name, 2*3, my__init__ and a_b")).toBe("snake_case_name, 2*3, my__init__ and a_b");
  });
  it("leaves plain text alone and a text that was only a link empty", () => {
    expect(cleanAnswer("Two jobs today.")).toBe("Two jobs today.");
    expect(cleanAnswer("https://x.test/a")).toBe("");
  });
});

describe("runAskTurn", () => {
  it("runs the tool the model calls on ctx, and its link is in the answer", async () => {
    aiComplete
      .mockResolvedValueOnce(ok("", [{ id: "c1", name: "lookup_customer", arguments: '{"term":"SECRET-ARG"}' }]))
      .mockResolvedValueOnce(ok(`Ana Ruiz is next Monday. https://x.test/a ${C1}`));
    runAskTool.mockResolvedValueOnce({ ok: true, count: 1, matches: [{ id: C1, name: "Ana Ruiz" }], note: "SECRET-RESULT" });
    const calls: unknown[] = [];
    const c = ctx();
    const r = await runAskTurn({ svc, ctx: c, deps, request: { messages: [{ role: "user", content: QUESTION }], pathname: null, contactId: null },
      businessName: "Casa Verde", pageContact: null, startedAt: Date.now(), ref: "ask 1", onCalls: (x) => calls.push(x) });
    expect(runAskTool).toHaveBeenCalledWith(c, deps, "lookup_customer", { term: "SECRET-ARG" });
    expect(r).toEqual({ state: "answer", text: "Ana Ruiz is next Monday.", cards: [],
      links: [{ kind: "contact", href: `/dashboard/accounts/${A}/contacts/${C1}`, label: "Open Ana Ruiz" }] });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject([{ name: "lookup_customer", ran: true }]);
    // the request: system prompt first, then the person's messages; the caps and task are the brief's
    const first = aiComplete.mock.calls[0]![1];
    expect(first).toMatchObject({ task: "ask_panel", accountId: A, language: "en", timezone: "America/Chicago" });
    expect(first.messages[0]).toMatchObject({ role: "system" });
    expect(first.messages[1]).toEqual({ role: "user", content: QUESTION });
    expect(first.tools?.map((x) => x.function.name)).toEqual(["calls_and_messages", "appointments", "needs_attention", "lookup_customer", "customer_details"]);
    expect(first.timeoutMs).toBeLessThanOrEqual(ASK_PER_CALL_MS);
    expect([ASK_MAX_TOOL_CALLS, ASK_TOTAL_MS, ASK_PER_CALL_MS]).toEqual([4, 45_000, 15_000]);
  });

  it("a tool that throws is answered failed, a name never offered is answered not_offered", async () => {
    aiComplete
      .mockResolvedValueOnce(ok("", [{ id: "c1", name: "lookup_customer", arguments: "{}" }, { id: "c2", name: "delete_everything", arguments: "{}" }]))
      .mockResolvedValueOnce(ok("I could not look that up."));
    runAskTool.mockRejectedValueOnce(new Error("SECRET-THROW"));
    const calls: { result: unknown }[][] = [];
    const r = await run({ onCalls: (x) => calls.push([...x]) });
    expect(r).toMatchObject({ state: "answer" });
    expect(calls[0]!.map((c) => c.result)).toEqual([{ ok: false, error: "failed" }, { ok: false, error: "not_offered" }]);
  });

  it("an empty final text is failed, with the person's language", async () => {
    aiComplete.mockResolvedValueOnce(ok("  "));
    expect(await run()).toEqual({ state: "failed", text: t(m, "ask.failed", "en") });
    aiComplete.mockResolvedValueOnce(ok("https://x.test/only"));
    expect(await run({}, "es")).toEqual({ state: "failed", text: t(m, "ask.failed", "es") });
  });

  it("AI_GATEWAY_OFF=1 is refused/off, with copy from t() in both languages", async () => {
    process.env.AI_GATEWAY_OFF = "1";
    expect(await run()).toEqual({ state: "refused", reason: "off", text: t(m, "ask.refused.off", "en") });
    expect(await run({}, "es")).toEqual({ state: "refused", reason: "off", text: t(m, "ask.refused.off", "es") });
    expect(aiComplete).not.toHaveBeenCalled();
  });

  it("any other refusal is failed, and onCalls is still called once", async () => {
    aiComplete.mockResolvedValueOnce({ ok: false, reason: "provider_error" });
    const onCalls = vi.fn();
    expect(await run({ onCalls })).toMatchObject({ state: "failed" });
    expect(onCalls).toHaveBeenCalledTimes(1);
  });

  it("an observer that throws changes nothing, and onCalls is called once", async () => {
    aiComplete.mockResolvedValueOnce(ok("", [{ id: "c1", name: "appointments", arguments: "{}" }]));
    const onCalls = vi.fn(() => { throw new Error("SECRET-OBSERVER"); });
    runAskTool.mockResolvedValue({ ok: true });
    aiComplete.mockResolvedValueOnce(ok("fine"));
    expect(await run({ onCalls })).toMatchObject({ state: "answer", text: "fine" });
    expect(onCalls).toHaveBeenCalledTimes(1);
  });

  it("logs nothing the person, the model or a tool said", async () => {
    aiComplete
      .mockResolvedValueOnce(ok("", [{ id: "c1", name: "lookup_customer", arguments: '{"term":"SECRET-ARG"}' }]))
      .mockResolvedValueOnce(ok(""));
    runAskTool.mockResolvedValueOnce({ ok: true, matches: [], note: "SECRET-RESULT" });
    await run();
    runAskTool.mockRejectedValueOnce(new Error("SECRET-THROW"));
    aiComplete
      .mockResolvedValueOnce(ok("", [{ id: "c2", name: "lookup_customer", arguments: '{"term":"SECRET-ARG"}' }]))
      .mockResolvedValueOnce({ ok: false, reason: "timeout" });
    await run();
    process.env.AI_GATEWAY_OFF = "1";
    await run();
    const printed = JSON.stringify(logs.flatMap((s) => s.mock.calls));
    expect(logs.flatMap((s) => s.mock.calls).length).toBeGreaterThan(0); // the spies see the failures, so silence is not vacuous
    for (const secret of ["SECRET-QUESTION", "SECRET-ARG", "SECRET-RESULT", "SECRET-THROW"]) expect(printed).not.toContain(secret);
  });

  it("the outer catch holds: a throw after the loop is failed, onCalls fires once, only the error class is logged", async () => {
    aiComplete.mockResolvedValueOnce(ok("Ana is booked."));
    class LinkBoom extends Error { constructor() { super("SECRET-LINK-MESSAGE"); this.name = "LinkBoom"; } }
    linksFor.mockImplementationOnce(() => { throw new LinkBoom(); });
    const onCalls = vi.fn();
    const r = await run({ onCalls });
    expect(r).toEqual({ state: "failed", text: t(m, "ask.failed", "en") });
    expect(onCalls).toHaveBeenCalledTimes(1);
    const printed = JSON.stringify(logs.flatMap((s) => s.mock.calls));
    expect(printed).toContain("LinkBoom");
    expect(printed).not.toContain("SECRET-LINK-MESSAGE");
    expect(printed).not.toContain("Ana is booked");
  });
});

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { SupabaseClient } from "@bis/db";
import type { AiMessage, AiResult, AiInput, AiToolCall } from "./gateway";

// The gateway is faked: no provider is reached. aiOverheadMs is a fixed 1 s here (Ask is ungated: the ledger write only).
const aiComplete = vi.fn<(db: unknown, input: AiInput) => Promise<AiResult>>();
vi.mock("./gateway", () => ({ aiComplete: (db: unknown, input: AiInput) => aiComplete(db, input), aiOverheadMs: () => 1_000 }));

import { completeWithTools, TOOL_RESULT_MAX_CHARS } from "./tool-loop";
import { chatShape } from "@/lib/tools/belt";

const db = {} as SupabaseClient;
const TOOL = chatShape({ audience: "customer", name: "find_contact", description: "d",
  parameters: { type: "object", properties: {}, required: [] } } as const);
const base = { accountId: "a1", task: "ask_panel" as const, messages: [{ role: "user", content: "who?" }] as AiMessage[], timezone: "UTC" };
const ok = (text: string, toolCalls?: AiToolCall[]): AiResult =>
  ({ ok: true, text, model: "m", usage: { inputTokens: 1, outputTokens: 1, costMicroUsd: 0 }, ...(toolCalls ? { toolCalls } : {}) } as AiResult);
const call = (id = "c1", args: string | null = "{}", name = "find_contact"): AiToolCall => ({ id, name, arguments: args });
const budget = { startedAt: 1_000_000, totalMs: 30_000, minMs: 2_000 };

const loop = (over: Partial<Parameters<typeof completeWithTools>[0]> = {}) => completeWithTools({
  db, input: base, tools: [TOOL], maxToolCalls: 4, perCallTimeoutMs: 8_000, budget,
  run: async (_n, a) => ({ got: a }), refused: (n) => ({ refused: n }), failed: (c) => ({ failed: c }), overLimit: { over: true },
  ...over,
});
const sent = (i: number) => aiComplete.mock.calls[i]![1];

beforeEach(() => { aiComplete.mockReset(); vi.useFakeTimers(); vi.setSystemTime(budget.startedAt + 1_000); });
afterEach(() => { vi.useRealTimers(); });

describe("completeWithTools", () => {
  it("no tool call: one completion offering the tools, its text returned, no calls", async () => {
    aiComplete.mockResolvedValueOnce(ok("Hello"));
    const r = await loop();
    expect(aiComplete).toHaveBeenCalledTimes(1);
    expect(sent(0)).toMatchObject({ tools: [TOOL], timeoutMs: 8_000 });
    expect(sent(0).toolChoice).toBeUndefined();
    expect(r).toEqual({ ok: true, text: "Hello", calls: [] });
  });

  it("two rounds of one call each, then words: 3 completions, the tool messages carry the results in order", async () => {
    aiComplete
      .mockResolvedValueOnce(ok("", [call("c1", '{"n":1}')]))
      .mockResolvedValueOnce(ok("", [call("c2", '{"n":2}')]))
      .mockResolvedValueOnce(ok("Done"));
    const r = await loop();
    expect(aiComplete).toHaveBeenCalledTimes(3);
    expect(sent(2).messages).toEqual([
      ...base.messages,
      { role: "assistant", content: null, toolCalls: [call("c1", '{"n":1}')] },
      { role: "tool", toolCallId: "c1", content: JSON.stringify({ got: { n: 1 } }) },
      { role: "assistant", content: null, toolCalls: [call("c2", '{"n":2}')] },
      { role: "tool", toolCallId: "c2", content: JSON.stringify({ got: { n: 2 } }) },
    ]);
    expect(sent(2).toolChoice).toBeUndefined();
    expect(r).toEqual({ ok: true, text: "Done", calls: [
      { name: "find_contact", args: { n: 1 }, result: { got: { n: 1 } }, ran: true },
      { name: "find_contact", args: { n: 2 }, result: { got: { n: 2 } }, ran: true },
    ] });
  });

  it("six calls in one message with a limit of four: four run, two get the over-limit answer, six tool messages, then a toolChoice none completion", async () => {
    const six = [1, 2, 3, 4, 5, 6].map((n) => call(`c${n}`, `{"n":${n}}`));
    aiComplete.mockResolvedValueOnce(ok("", six)).mockResolvedValueOnce(ok("Final"));
    const run = vi.fn(async (_n: string, a: Record<string, unknown>) => ({ got: a }));
    const r = await loop({ run });
    expect(run).toHaveBeenCalledTimes(4);
    expect(aiComplete).toHaveBeenCalledTimes(2);
    const tools = sent(1).messages.filter((m) => m.role === "tool");
    expect(tools.map((m) => m.role === "tool" && m.toolCallId)).toEqual(["c1", "c2", "c3", "c4", "c5", "c6"]);
    expect(tools.slice(4).map((m) => m.content)).toEqual([JSON.stringify({ over: true }), JSON.stringify({ over: true })]);
    expect(sent(1).toolChoice).toBe("none");
    expect(r.ok && r.calls.map((c) => c.ran)).toEqual([true, true, true, true, false, false]);
    expect(r).toMatchObject({ ok: true, text: "Final" });
  });

  it("a model that keeps calling forever costs exactly maxToolCalls + 1 completions, the last with toolChoice none", async () => {
    aiComplete.mockImplementation(async (_d, i) => (i.toolChoice === "none" ? ok("Enough") : ok("", [call(`c${aiComplete.mock.calls.length}`)])));
    const r = await loop();
    expect(aiComplete).toHaveBeenCalledTimes(5);
    expect(sent(4).toolChoice).toBe("none");
    expect(sent(3).toolChoice).toBeUndefined();
    expect(r).toMatchObject({ ok: true, text: "Enough" });
    expect(r.ok && r.calls).toHaveLength(4);
  });

  it("words written beside a tool call never reach the text, nor the next request", async () => {
    aiComplete.mockResolvedValueOnce(ok("I found them already!", [call()])).mockResolvedValueOnce(ok("Here is what I found."));
    const r = await loop();
    expect(r).toMatchObject({ ok: true, text: "Here is what I found." });
    expect(JSON.stringify(sent(1).messages)).not.toContain("I found them already");
  });

  it("a name this turn does not offer: refused(name) is the result and run never runs", async () => {
    aiComplete.mockResolvedValueOnce(ok("", [call("c1", "{}", "delete_everything")])).mockResolvedValueOnce(ok("No."));
    const run = vi.fn(async () => "ran");
    const r = await loop({ run });
    expect(run).not.toHaveBeenCalled();
    expect(sent(1).messages.at(-1)).toEqual({ role: "tool", toolCallId: "c1", content: JSON.stringify({ refused: "delete_everything" }) });
    expect(r.calls).toEqual([{ name: "delete_everything", args: {}, result: { refused: "delete_everything" }, ran: false }]);
  });

  it("run throws a TypeError: failed(\"TypeError\") is the result, the message never travels", async () => {
    aiComplete.mockResolvedValueOnce(ok("", [call()])).mockResolvedValueOnce(ok("Sorry."));
    const r = await loop({ run: async () => { throw new TypeError("secret words"); } });
    expect(r.calls[0]).toMatchObject({ result: { failed: "TypeError" }, ran: true });
    expect(JSON.stringify(sent(1).messages)).not.toContain("secret words");
  });

  it("null and unparseable arguments run as {}, an array or a number too", async () => {
    aiComplete
      .mockResolvedValueOnce(ok("", [call("c1", null), call("c2", "{not json"), call("c3", "[1]"), call("c4", "7")]))
      .mockResolvedValueOnce(ok("ok"));
    const run = vi.fn(async (_n: string, a: Record<string, unknown>) => a);
    await loop({ run });
    expect(run.mock.calls.map((c) => c[1])).toEqual([{}, {}, {}, {}]);
  });

  it("a 50,000-character result is sent as at most TOOL_RESULT_MAX_CHARS characters, ending in a truncated marker", async () => {
    aiComplete.mockResolvedValueOnce(ok("", [call()])).mockResolvedValueOnce(ok("ok"));
    const r = await loop({ run: async () => ({ blob: "x".repeat(50_000) }) });
    const m = sent(1).messages.at(-1)!;
    expect(m.role).toBe("tool");
    const content = m.content as string;
    expect(content.length).toBeLessThanOrEqual(TOOL_RESULT_MAX_CHARS);
    expect(content.length).toBeGreaterThan(TOOL_RESULT_MAX_CHARS - 100);
    expect(content.endsWith("truncated]")).toBe(true);
    expect(r.calls[0]!.result).toEqual({ blob: "x".repeat(50_000) }); // the caller keeps the whole result
  });

  it("a result that cannot be written as JSON is answered by failed(), never a throw", async () => {
    aiComplete.mockResolvedValueOnce(ok("", [call()])).mockResolvedValueOnce(ok("ok"));
    const circular: Record<string, unknown> = {}; circular.self = circular;
    const r = await loop({ run: async () => circular });
    expect(sent(1).messages.at(-1)).toMatchObject({ role: "tool", content: JSON.stringify({ failed: "TypeError" }) });
    expect(r.ok).toBe(true);
  });

  it("a refusal on round 2 ends the loop with that reason and keeps round 1's call", async () => {
    aiComplete.mockResolvedValueOnce(ok("", [call()])).mockResolvedValueOnce({ ok: false, reason: "timeout" });
    const r = await loop();
    expect(r).toEqual({ ok: false, reason: "timeout", calls: [{ name: "find_contact", args: {}, result: { got: {} }, ran: true }] });
  });

  it("a completion that throws is a provider_error, not a throw", async () => {
    aiComplete.mockRejectedValueOnce(new Error("boom"));
    expect(await loop()).toEqual({ ok: false, reason: "provider_error", calls: [] });
  });

  it("too little time left: out_of_time and no request at all", async () => {
    vi.setSystemTime(budget.startedAt + 28_000); // 30 - 28 - 1 = 1 s < 2 s
    expect(await loop()).toEqual({ ok: false, reason: "out_of_time", calls: [] });
    expect(aiComplete).not.toHaveBeenCalled();
  });

  it("time runs out between rounds: out_of_time, with the calls so far", async () => {
    aiComplete.mockImplementationOnce(async () => { vi.setSystemTime(budget.startedAt + 28_000); return ok("", [call()]); });
    const r = await loop();
    expect(aiComplete).toHaveBeenCalledTimes(1);
    expect(r).toMatchObject({ ok: false, reason: "out_of_time" });
    expect(r.calls).toHaveLength(1);
  });

  it("each completion's limit is the smaller of the per-call cap and what is left minus the gateway overhead", async () => {
    aiComplete.mockResolvedValueOnce(ok("ok"));
    await loop();
    expect(sent(0).timeoutMs).toBe(8_000);
    aiComplete.mockReset();
    vi.setSystemTime(budget.startedAt + 24_000); // 30 - 24 - 1 = 5 s left
    aiComplete.mockResolvedValueOnce(ok("ok"));
    await loop();
    expect(sent(0).timeoutMs).toBe(5_000);
  });
});

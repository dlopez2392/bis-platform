import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { AI_TASKS, AI_TASK_NAMES, type AiTask, type ModelRoute } from "./tasks";
import { MODEL_RULES } from "./prices";
import type { AiTool } from "./gateway";
import { openAiProvider, refusedBy } from "./providers/openai";
import { PHONE_FALLBACK, realtimeToolAsChat } from "../voice/modules/corpus-lib";
import { CAPTURE_LEAD_TOOL } from "../concierge/prompt";
import { toolSchemas } from "../voice/tools/schemas";

/**
 * The model switch's D1 (docs/superpowers/plans/2026-11-26-openai-model-switch.md, section 4; spike run
 * 45887051394, 2026-11-26): what each model refuses goes in ONE table per model, and no task row may send a
 * field its model refuses. Judged on the body the provider really sends, never on the row's own spelling.
 */
const MESSAGES = [{ role: "system" as const, content: "rules" }, { role: "user" as const, content: "hi" }];

/** One request shape a route really sends: the tools it offers, and tool_choice when it may not call one. */
type Shape = { name: string; tools?: AiTool[]; toolChoice?: "none" };

async function sentBody(route: ModelRoute, shape: Shape): Promise<Record<string, unknown>> {
  let body: Record<string, unknown> = {};
  const fetchImpl = vi.fn(async (_u: string, init: RequestInit) => {
    body = JSON.parse(String(init.body)) as Record<string, unknown>;
    return new Response(JSON.stringify({ choices: [{ message: { content: "x" } }] }), { status: 200 });
  }) as unknown as typeof fetch;
  await openAiProvider.complete({
    model: route.model, params: route.params, messages: MESSAGES, tools: shape.tools, toolChoice: shape.toolChoice, timeoutMs: 1_000, fetchImpl,
  });
  return body;
}

/** The internal tasks send no tools. The web chat sends the turn route's one tool in both of tool-turn.ts's shapes:
 *  the first turn (tools, no tool_choice) and the follow-up (tools, tool_choice "none"). A luna row's effort is
 *  judged with tools on the wire, where luna accepts only "none" (spike run 45887051394). */
const PLAIN: Shape[] = [{ name: "no tools" }];
const WEB_CHAT_SHAPES: Shape[] = [
  { name: "first turn", tools: [CAPTURE_LEAD_TOOL] },
  { name: "follow-up", tools: [CAPTURE_LEAD_TOOL], toolChoice: "none" },
];
const shapesFor = (task: AiTask): Shape[] => (task === "web_chat" ? WEB_CHAT_SHAPES : PLAIN);
/** The corpus phone fallback carries the phone tools on the real path (scripts/sofia-corpus.ts, realtimeToolAsChat). */
const PHONE_SHAPES: Shape[] = [
  { name: "phone tools", tools: toolSchemas("full", "in_person", true).map((t) => realtimeToolAsChat(t) as AiTool) },
];

/** Every task row, plus the one model route that is not a task row: the corpus's phone fallback (model switch PR 3),
 *  each in every shape it is sent in. */
const ROUTES = [
  ...AI_TASK_NAMES.flatMap((task) => {
    const r = AI_TASKS[task];
    const slots = [["primary", r.primary] as const, ...(r.fallback ? [["fallback", r.fallback] as const] : [])];
    return slots.flatMap(([slot, route]) => shapesFor(task).map((shape) => [task, slot, shape.name, route, shape] as const));
  }),
  ...PHONE_SHAPES.map((shape) => ["corpus phone fallback", "route", shape.name, PHONE_FALLBACK, shape] as const),
];

beforeEach(() => { vi.stubEnv("OPENAI_API_KEY", "sk-test"); });
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe("every task row, and the corpus phone fallback, sends only what its model accepts, in every shape it is sent (mutation: give a luna row max_tokens, a 4o-mini row reasoning_effort, or the luna web_chat row or the phone fallback effort low -> FAILS by task name)", () => {
  it.each(ROUTES)("%s's %s, %s", async (_task, _slot, _shape, route, shape) => {
    expect(MODEL_RULES[route.model].api).toBe("chat");
    const body = await sentBody(route, shape);
    // The shape really reached the wire: a body that lost its tools would be judged by the looser no-tools list.
    expect([Boolean(body.tools), body.tool_choice]).toEqual([Boolean(shape.tools), shape.toolChoice]);
    expect(refusedBy(route.model, body)).toEqual([]);
  });
  it("covers the web chat's two shapes on each of its routes, and the phone fallback's tools (mutation: send the web chat no tools -> FAILS)", () => {
    expect(ROUTES.filter(([t]) => t === "web_chat").map(([, slot, shape]) => [slot, shape])).toEqual(
      ["primary", ...(AI_TASKS.web_chat.fallback ? ["fallback"] : [])].flatMap((slot) => [[slot, "first turn"], [slot, "follow-up"]]),
    );
    expect(WEB_CHAT_SHAPES.map((x) => x.tools?.map((t) => t.function.name))).toEqual([["capture_lead"], ["capture_lead"]]);
    expect(PHONE_SHAPES[0]!.tools!.length).toBeGreaterThan(0);
  });
});

describe("the rules are D1's measurements", () => {
  it("gpt-6-luna takes max_completion_tokens, efforts none and low only (none alone with tools), always one, and JSON mode, on Chat Completions", () => {
    expect(MODEL_RULES["gpt-6-luna"]).toEqual({
      api: "chat", capField: "max_completion_tokens", reasoningEfforts: ["none", "low"], reasoningEffortsWithTools: ["none"], reasoningEffortRequired: true, jsonMode: true,
    });
  });
  it("gpt-4o-mini takes max_tokens, no reasoning effort at all (with or without tools), and JSON mode", () => {
    expect(MODEL_RULES["gpt-4o-mini"]).toEqual({
      api: "chat", capField: "max_tokens", reasoningEfforts: [], reasoningEffortsWithTools: [], reasoningEffortRequired: false, jsonMode: true,
    });
  });
});

describe("refusedBy names each refused field (so a failure says what to fix)", () => {
  it("luna: max_tokens, an effort it refuses, and a missing effort", () => {
    expect(refusedBy("gpt-6-luna", { max_tokens: 300, reasoning_effort: "none" })).toEqual(["max_tokens"]);
    expect(refusedBy("gpt-6-luna", { max_completion_tokens: 300, reasoning_effort: "minimal" })).toEqual(["reasoning_effort minimal"]);
    expect(refusedBy("gpt-6-luna", { max_completion_tokens: 300 })).toEqual(["reasoning_effort (missing)"]);
    expect(refusedBy("gpt-6-luna", { max_completion_tokens: 300, reasoning_effort: "low", response_format: { type: "json_object" } })).toEqual([]);
  });
  it("luna with tools: any effort but none, named as refused with tools; none passes, and a missing effort is still missing", () => {
    const tools = [{ type: "function", function: { name: "capture_lead", description: "d", parameters: { type: "object" } } }];
    expect(refusedBy("gpt-6-luna", { max_completion_tokens: 300, tools, reasoning_effort: "low" })).toEqual(["reasoning_effort low (with tools)"]);
    expect(refusedBy("gpt-6-luna", { max_completion_tokens: 300, tools, reasoning_effort: "low", tool_choice: "none" })).toEqual(["reasoning_effort low (with tools)"]);
    expect(refusedBy("gpt-6-luna", { max_completion_tokens: 300, tools, reasoning_effort: "minimal" })).toEqual(["reasoning_effort minimal"]);
    expect(refusedBy("gpt-6-luna", { max_completion_tokens: 300, tools })).toEqual(["reasoning_effort (missing)"]);
    expect(refusedBy("gpt-6-luna", { max_completion_tokens: 300, tools, reasoning_effort: "none", tool_choice: "none" })).toEqual([]);
  });
  it("gpt-4o-mini: max_completion_tokens and any reasoning effort", () => {
    expect(refusedBy("gpt-4o-mini", { max_completion_tokens: 300, reasoning_effort: "none" })).toEqual(["max_completion_tokens", "reasoning_effort none"]);
    expect(refusedBy("gpt-4o-mini", { max_tokens: 300, response_format: { type: "json_object" } })).toEqual([]);
    const tools = [{ type: "function", function: { name: "capture_lead", description: "d", parameters: { type: "object" } } }];
    expect(refusedBy("gpt-4o-mini", { max_tokens: 300, tools, tool_choice: "none" })).toEqual([]);
    expect(refusedBy("gpt-4o-mini", { max_tokens: 300, tools, reasoning_effort: "none" })).toEqual(["reasoning_effort none"]);
  });
});

describe("every text task runs on luna, with its old 4o-mini row behind it (PR 2; the web chat in PR 2b)", () => {
  it("call_summary, call_card, call_proposals and record_summary: luna, effort none, each row's own cap under max_completion_tokens", () => {
    expect(AI_TASKS.call_summary.primary).toEqual({ model: "gpt-6-luna", params: { reasoningEffort: "none" } });
    expect(AI_TASKS.call_card.primary).toEqual({ model: "gpt-6-luna", params: { maxOutput: { field: "max_completion_tokens", tokens: 300 }, reasoningEffort: "none", responseFormat: { type: "json_object" } } });
    expect(AI_TASKS.call_proposals.primary).toEqual({ model: "gpt-6-luna", params: { maxOutput: { field: "max_completion_tokens", tokens: 2000 }, reasoningEffort: "none", responseFormat: { type: "json_object" } } });
    expect(AI_TASKS.record_summary.primary).toEqual({ model: "gpt-6-luna", params: { maxOutput: { field: "max_completion_tokens", tokens: 400 }, reasoningEffort: "none" } });
  });
  it("each moved row's fallback is its old gpt-4o-mini row, byte for byte", () => {
    expect(AI_TASKS.call_summary.fallback).toEqual({ model: "gpt-4o-mini", params: {} });
    expect(AI_TASKS.call_card.fallback).toEqual({ model: "gpt-4o-mini", params: { maxOutput: { field: "max_tokens", tokens: 300 }, responseFormat: { type: "json_object" } } });
    expect(AI_TASKS.call_proposals.fallback).toEqual({ model: "gpt-4o-mini", params: { maxOutput: { field: "max_tokens", tokens: 2000 }, responseFormat: { type: "json_object" } } });
    expect(AI_TASKS.record_summary.fallback).toEqual({ model: "gpt-4o-mini", params: { maxOutput: { field: "max_tokens", tokens: 400 } } });
  });
  it("web_chat: luna, the 500 cap under max_completion_tokens, effort none; its old gpt-4o-mini row behind it, byte for byte; still ungated", () => {
    expect(AI_TASKS.web_chat).toEqual({
      feature: "web_chat",
      gated: false,
      primary: { model: "gpt-6-luna", params: { maxOutput: { field: "max_completion_tokens", tokens: 500 }, reasoningEffort: "none" } },
      fallback: { model: "gpt-4o-mini", params: { maxOutput: { field: "max_tokens", tokens: 500 } } },
    });
  });
});

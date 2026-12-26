// apps/web/src/lib/ai/tool-loop.ts
// The Ask panel's bounded tool loop: tool-turn.ts's rule, repeated. Each round is one completion with the offered
// tools; if the model calls some, run them, DISCARD every word written beside the calls (written before anything
// happened, so it can claim what did not), answer EVERY call id with exactly one tool message, and go round again.
// It stops when the model calls nothing, or once `maxToolCalls` calls have been answered; a stop on the limit is
// followed by one last completion that may not call a tool (`toolChoice: "none"`) and writes the answer. A call past
// the limit still gets its tool message (the provider refuses an assistant message whose call ids are not all
// answered), carrying the caller's `overLimit` answer, and does not run.
//
// Logs nothing and never throws: it returns what happened, ids and classes only, and the caller decides what to say.
// A refused call (a name this turn does not offer) counts toward the limit, so a model that insists on a name it was
// never offered cannot keep the loop going.
import type { SupabaseClient } from "@bis/db";
import { aiComplete, aiOverheadMs, type AiInput, type AiMessage, type AiRefusal, type AiTool, type AiToolCall } from "./gateway";
import { errorClass, runOffered } from "@/lib/tools/belt";

/** The most characters of one tool result the model is sent. The caller keeps the whole result. */
export const TOOL_RESULT_MAX_CHARS = 12_000;
const TRUNCATED = "\u2026[truncated]";

export type ToolLoopCall = { name: string; args: Record<string, unknown>; result: unknown; ran: boolean };
export type ToolLoopResult =
  | { ok: true; text: string; calls: ToolLoopCall[] }
  | { ok: false; reason: AiRefusal | "out_of_time"; calls: ToolLoopCall[] };

/** The model's argument text as an object; null, unparseable, an array or a scalar is `{}`. */
function parseArgs(raw: string | null): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
  } catch { /* unusable arguments are an empty call */ }
  return {};
}

export async function completeWithTools(o: {
  db: SupabaseClient;
  input: Omit<AiInput, "tools" | "toolChoice" | "timeoutMs">;
  /** The chat shapes (belt.ts chatShape) this turn offers; their names are the catalogue AND the offered list. */
  tools: readonly AiTool[];
  maxToolCalls: number;
  perCallTimeoutMs: number;
  budget: { startedAt: number; totalMs: number; minMs: number };
  run: (name: string, args: Record<string, unknown>) => Promise<unknown>;
  /** A name this turn does not offer: nothing runs, this is the tool's answer. */
  refused: (name: string) => unknown;
  /** `run` threw: only its class reaches here, never its message. */
  failed: (errorClass: string) => unknown;
  /** The answer for a call past `maxToolCalls`. */
  overLimit: unknown;
}): Promise<ToolLoopResult> {
  const names = o.tools.map((t) => t.function.name);
  const calls: ToolLoopCall[] = [];
  const messages: AiMessage[] = [...o.input.messages];
  let answered = 0;

  /** One completion, bounded by what is left of the invocation less the gateway's own overhead. */
  const complete = async (toolChoice?: "none"): Promise<{ ok: true; text: string; toolCalls: AiToolCall[] } | { ok: false; reason: AiRefusal | "out_of_time" }> => {
    const left = o.budget.totalMs - (Date.now() - o.budget.startedAt) - aiOverheadMs(o.input.task);
    if (left < o.budget.minMs) return { ok: false, reason: "out_of_time" };
    try {
      const answer = await aiComplete(o.db, {
        ...o.input, messages, tools: [...o.tools], ...(toolChoice ? { toolChoice } : {}),
        timeoutMs: Math.min(o.perCallTimeoutMs, left),
      });
      return answer.ok ? { ok: true, text: answer.text, toolCalls: answer.toolCalls ?? [] } : { ok: false, reason: answer.reason };
    } catch {
      return { ok: false, reason: "provider_error" };
    }
  };

  /** What the model is sent for one result: JSON, cut to the cap with a marker at the end. */
  const wire = (result: unknown): string => {
    let text: string;
    try { text = JSON.stringify(result) ?? "null"; } catch (e) { text = JSON.stringify(o.failed(errorClass(e))) ?? "null"; }
    return text.length <= TOOL_RESULT_MAX_CHARS ? text : text.slice(0, TOOL_RESULT_MAX_CHARS - TRUNCATED.length) + TRUNCATED;
  };

  for (;;) {
    const round = await complete();
    if (!round.ok) return { ok: false, reason: round.reason, calls };
    if (round.toolCalls.length === 0) return { ok: true, text: round.text, calls };

    // The assistant's words beside the calls are dropped: content null.
    messages.push({ role: "assistant", content: null, toolCalls: round.toolCalls });
    for (const c of round.toolCalls) {
      const args = parseArgs(c.arguments);
      let result: unknown;
      let ran = false;
      if (answered >= o.maxToolCalls) {
        result = o.overLimit;
      } else {
        answered += 1;
        result = await runOffered<string, unknown>({
          catalogue: names, offered: names, name: c.name, args,
          run: (name, a) => { ran = true; return o.run(name, a); },
          notOffered: o.refused, unknown: () => o.refused(c.name), onError: o.failed,
        });
      }
      calls.push({ name: c.name, args, result, ran });
      messages.push({ role: "tool", toolCallId: c.id, content: wire(result) });
    }
    if (answered >= o.maxToolCalls) break;
  }

  const last = await complete("none");
  return last.ok ? { ok: true, text: last.text, calls } : { ok: false, reason: last.reason, calls };
}

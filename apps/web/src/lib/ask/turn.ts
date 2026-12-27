// apps/web/src/lib/ask/turn.ts
// One Ask turn: a checked request in, an answer (or a plain refusal) out. It composes the bounded tool loop, the
// five read tools and the server-built link buttons. It never throws, and it logs ids, counts, outcomes and error
// CLASSES only: never the question, an answer, a tool argument or a tool result. The service client arrives as `svc`.
import type { SupabaseClient } from "@bis/db";
import { completeWithTools, type ToolLoopCall } from "@/lib/ai/tool-loop";
import type { AiMessage } from "@/lib/ai/gateway";
import { chatShape, errorClass } from "@/lib/tools/belt";
import type { StaffReadContext } from "@/lib/tools/staff/read";
import { t } from "@/lib/i18n/t";
import { m } from "@/lib/messages";
import { ASK_TOOL_SPECS, runAskTool, type AskToolDeps, type AskToolName } from "./tools";
import { linksFor, type AskLink } from "./links";
import { askSystemPrompt } from "./prompt";
import type { AskRequest } from "./request";

export const ASK_MAX_TOOL_CALLS = 4;
export const ASK_TOTAL_MS = 45_000;
export const ASK_PER_CALL_MS = 15_000;
const MIN_MS = 2_000;

export type AskResponse =
  | { state: "answer"; text: string; links: AskLink[]; cards: [] }
  | { state: "refused"; reason: "off" | "allowance" | "slow_down" | "paused"; text: string }
  | { state: "failed"; text: string };

/** The answer with every address the model wrote taken out: web links, dashboard paths and ids. Buttons are the server's. */
export function cleanAnswer(text: string): string {
  return text
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/(?:https?:\/\/|www\.)\S+/gi, "")
    .replace(/\/dashboard\/\S*/g, "")
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "")
    .replace(/\(\s*\)/g, "")
    // The panel shows plain text: emphasis markers and list/heading leaders that slip through go; line breaks stay.
    .replace(/\*\*([^*\n]+?)\*\*/g, "$1")
    .replace(/(?<![\w_])__([^_\n]+?)__(?![\w_])/g, "$1")
    .replace(/^[ \t]*(?:[-*]|#{1,6})[ \t]+/gm, "")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/ +([.,;:!?])/g, "$1")
    .replace(/[ \t]+\n/g, "\n")
    .trim();
}

export async function runAskTurn(o: {
  svc: SupabaseClient; ctx: StaffReadContext; deps: AskToolDeps; request: AskRequest;
  businessName: string; pageContact: { id: string; name: string | null } | null; startedAt: number; ref: string;
  /** A test script's window on the loop's calls; called exactly once, on success and on failure. The route passes none. */
  onCalls?: (calls: readonly ToolLoopCall[]) => void;
}): Promise<AskResponse> {
  const { ctx } = o;
  const failed = (): AskResponse => ({ state: "failed", text: t(m, "ask.failed", ctx.locale) });
  let reported = false;
  const report = (calls: readonly ToolLoopCall[]) => {
    if (reported) return;
    reported = true;
    try { o.onCalls?.(calls); } catch { /* an observer never changes the answer */ }
  };

  try {
    const system: AiMessage = {
      role: "system",
      content: askSystemPrompt({ locale: ctx.locale, businessName: o.businessName, timezone: ctx.timezone, now: ctx.now, pageContact: o.pageContact }),
    };
    const result = await completeWithTools({
      db: o.svc,
      input: {
        accountId: ctx.accountId, task: "ask_panel", timezone: ctx.timezone, language: ctx.locale, ref: o.ref,
        messages: [system, ...o.request.messages],
      },
      tools: ASK_TOOL_SPECS.map((s) => chatShape(s)),
      maxToolCalls: ASK_MAX_TOOL_CALLS,
      perCallTimeoutMs: ASK_PER_CALL_MS,
      budget: { startedAt: o.startedAt, totalMs: ASK_TOTAL_MS, minMs: MIN_MS },
      run: (name, args) => runAskTool(ctx, o.deps, name as AskToolName, args),
      refused: () => ({ ok: false, error: "not_offered" }),
      failed: () => ({ ok: false, error: "failed" }),
      overLimit: { ok: false, error: "over_limit" },
    });
    report(result.calls);

    if (!result.ok) {
      console.error(`ask turn ${o.ref}: ${result.reason}, ${result.calls.length} tool calls`);
      if (result.reason === "global_off") return { state: "refused", reason: "off", text: t(m, "ask.refused.off", ctx.locale) };
      return failed();
    }
    const text = cleanAnswer(result.text);
    if (text === "") {
      console.error(`ask turn ${o.ref}: empty answer, ${result.calls.length} tool calls`);
      return failed();
    }
    return { state: "answer", text, links: linksFor(ctx.accountId, ctx.locale, result.calls), cards: [] };
  } catch (e) {
    report([]);
    console.error(`ask turn ${o.ref}: threw ${errorClass(e)}`);
    return failed();
  }
}

import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * The Ask panel's per-person limit and its own monthly allowance (migration ask_panel). ask_turn_claim is a
 * security definer function executable by service_role only, so the caller passes a service client. Nothing here
 * takes or returns the question: ask_turns holds who asked and when, never what.
 *
 * These three numbers are the SQL's, written out for the app and the tests; ask-panel.test.ts drives the SQL with
 * them, so a change on one side alone fails there.
 */
export const ASK_TURNS_PER_10_MIN = 30;
/** A rolling 24 hours, not a calendar day. */
export const ASK_TURNS_PER_DAY = 100;
/** account_ai_settings.ask_budget_cents' default, and what no settings row means. */
export const DEFAULT_ASK_BUDGET_CENTS = 500;

export type AskClaim = "ok" | "global_off" | "account_off" | "over_allowance" | "rate_short" | "rate_day";
const CLAIMS: ReadonlySet<string> = new Set<AskClaim>(["ok", "global_off", "account_off", "over_allowance", "rate_short", "rate_day"]);

/**
 * One turn for one person on one account: checks both switches, the account's Ask allowance for `monthKey`, and the
 * person's limits (30 in 10 minutes, 100 in 24 hours), in that order, and records the turn only when it answers ok.
 * Service client only. THROWS on an error, an abort, or an answer that is not one of the six words. An abort does NOT
 * mean no turn was recorded: the database may still commit it after the client gave up.
 */
export async function claimAskTurn(
  db: SupabaseClient, a: { accountId: string; userId: string; monthKey: string; signal?: AbortSignal },
): Promise<AskClaim> {
  let q = db.rpc("ask_turn_claim", { p_account: a.accountId, p_user: a.userId, p_month: a.monthKey });
  if (a.signal) q = q.abortSignal(a.signal);
  const { data, error } = await q;
  if (error) throw new Error(`claimAskTurn failed: ${error.message}`);
  if (typeof data !== "string" || !CLAIMS.has(data)) throw new Error("claimAskTurn: unexpected answer");
  return data as AskClaim;
}

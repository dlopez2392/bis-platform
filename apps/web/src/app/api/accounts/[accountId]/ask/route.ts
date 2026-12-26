import { NextResponse } from "next/server";
import { claimAskTurn, getContact, serviceDb, type SupabaseClient } from "@bis/db";
import { apiAccountAccessWithRole } from "@/lib/auth";
import { seesWholeAccount } from "@/lib/auth-role";
import { noteOpenedApi } from "@/lib/access-log/note";
import { dbForRequest } from "@/lib/db";
import { renderZone } from "@/lib/zone";
import { isUuid } from "@/lib/assign/action-guards";
import { getPersonPrefs } from "@/lib/preferences/person-prefs";
import { requestLocale } from "@/lib/i18n/request-locale";
import type { Locale } from "@/lib/i18n/locale";
import { t } from "@/lib/i18n/t";
import { m, type MessageKey } from "@/lib/messages";
import { aiReadiness, GATE_TIMEOUT_MS } from "@/lib/ai/gateway";
import { periodKeys } from "@/lib/ai/period";
import { safeZone } from "@/lib/billing/billing-view";
import { billingVerdictFor } from "@/lib/billing/standing-read";
import { errorClass } from "@/lib/tools/belt";
import { parseAskBody } from "@/lib/ask/request";
import { runAskTurn, type AskResponse } from "@/lib/ask/turn";

export const dynamic = "force-dynamic";
/** The turn's own budget is 45 s (lib/ask/turn.ts ASK_TOTAL_MS); this leaves room for the reads around it. */
export const maxDuration = 60;

type Params = { params: Promise<{ accountId: string }> };
type AccountRow = { name: string | null; brand_name: string | null; timezone: string | null; language: Locale | null };

const NO_STORE = { "Cache-Control": "no-store" };
const bare = (status: number) => new NextResponse(null, { status, headers: NO_STORE });
const answer = (body: AskResponse, status = 200) => NextResponse.json(body, { status, headers: NO_STORE });

/**
 * One Ask turn (Ask panel PR 1; spec "One turn"). In THIS order, and nothing spends a turn before the claim:
 *   1. a real account id and apiAccountAccessWithRole (the agency needs a live visit), else a bodiless 404;
 *   2. anyone who does not see the whole business (a Technician, or a client whose role is unsettled) gets the
 *      same 404 (their RLS-scoped counts are not the business's), and no claim;
 *   3. the body, checked by parseAskBody, else a bodiless 400;
 *   then the person's own client, the account row and the person's language (reads only: a refusal below is
 *   worded in that language), and only then
 *   4. the free refusals: a paused account, the AI not ready;
 *   5. the claim, on the service client: one turn for this person on this account this month, or a refusal; a
 *      thrown claim fails CLOSED (failed, no model call);
 *   6-8. the page's customer on the person's own client (dropped if they cannot read it), then the turn.
 * The service client reaches exactly two things: the claim and the turn's `svc` (the ledger). Every record read is
 * on dbForRequest()'s client, so row-level security decides. Logs carry ids, outcomes and error classes only: never
 * the question, an answer, a tool argument or a tool result.
 */
export async function POST(req: Request, { params }: Params): Promise<NextResponse> {
  const startedAt = Date.now();
  const { accountId } = await params;
  if (!isUuid(accountId)) return bare(404);
  const access = await apiAccountAccessWithRole(accountId);
  if (!access) return bare(404);
  // Only who sees the whole business may ask: a Technician, and a client whose role could not be settled (null, a
  // transient read failure in ensureAccountRole), get the same 404. RLS would scope their counts to assigned customers.
  if (!seesWholeAccount(access)) return bare(404);

  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return bare(400);
  }
  const request = parseAskBody(raw);
  if (!request) return bare(400);

  const who = `ask: account ${accountId} user ${access.userId}`;
  const now = new Date();
  const prefs = await getPersonPrefs();
  let db: SupabaseClient;
  let row: AccountRow | null = null;
  try {
    db = await dbForRequest();
    const read = await db.from("accounts").select("name, brand_name, timezone, language").eq("id", accountId).maybeSingle();
    if (read.error) console.error(`${who}: account read failed`);
    else row = read.data as AccountRow | null;
  } catch (e) {
    const locale = requestLocale({ account: null, isOperator: access.isAgency, userLanguage: prefs.language });
    console.error(`${who}: request client failed: ${errorClass(e)}`);
    return answer({ state: "failed", text: t(m, "ask.failed", locale) });
  }
  // A named variable, not an inline literal: request-locale-callers.test.ts scans each call's braces.
  const accountLanguage = { language: row?.language ?? null };
  const locale = requestLocale({ account: accountLanguage, isOperator: access.isAgency, userLanguage: prefs.language });
  const refused = (reason: "off" | "allowance" | "slow_down" | "paused", key: MessageKey, status = 200) =>
    answer({ state: "refused", reason, text: t(m, key, locale) }, status);

  if ((await billingVerdictFor(accountId)).paused) return refused("paused", "ask.refused.paused");
  if (aiReadiness() !== null) return refused("off", "ask.refused.off");

  const zone = (await renderZone(row?.timezone ?? undefined)).zone;
  let claim: Awaited<ReturnType<typeof claimAskTurn>>;
  try {
    claim = await claimAskTurn(serviceDb(), {
      accountId, userId: access.userId, monthKey: periodKeys(now, safeZone(zone)).monthKey, signal: AbortSignal.timeout(GATE_TIMEOUT_MS),
    });
  } catch (e) {
    console.error(`${who}: claim threw ${errorClass(e)}; no turn run`);
    return answer({ state: "failed", text: t(m, "ask.failed", locale) });
  }
  if (claim === "global_off" || claim === "account_off") return refused("off", "ask.refused.off");
  if (claim === "over_allowance") return refused("allowance", "ask.refused.allowance");
  if (claim === "rate_short" || claim === "rate_day") return refused("slow_down", "ask.refused.slowDown", 429);

  // The page's customer, only when the person can read it on their own client; anything else is dropped, never trusted.
  let pageContact: { id: string; name: string | null } | null = null;
  if (request.contactId) {
    // No open is logged here: only the customer's NAME reaches the prompt, which is list-level (what the search route
    // returns); the record's details are read only through customer_details, which asks the log first.
    try {
      const k = await getContact(db, accountId, request.contactId);
      if (k) {
        const name = [k.first_name, k.last_name].filter((x): x is string => typeof x === "string" && x.trim() !== "").join(" ");
        pageContact = { id: k.id as string, name: name || null };
      }
    } catch (e) {
      console.error(`${who}: page customer read failed: ${errorClass(e)}`);
    }
  }

  // The brand name is what the business calls itself; accounts.name is the agency's own label ("Rio Roofing —
  // trial") and is never put in front of a client's people. The agency sees its label when no brand name is set.
  const businessName = row?.brand_name?.trim() || (access.isAgency ? row?.name?.trim() ?? "" : "");

  const result = await runAskTurn({
    svc: serviceDb(),
    ctx: { db, accountId, timezone: zone, locale, now },
    deps: {
      // Logs the open of a customer's record. The fail-closed check is the consumer's: customer_details in
      // lib/ask/tools.ts asks this before any read of the record: a false (no live visit) answers not_found and a
      // throw fails that tool call, either way with nothing read; lib/ask/tools.test.ts pins the refused open.
      // access-log-routes.test.ts accepts exactly this shape (the one turn-callback shape) and nothing near it.
      noteOpened: (id: string) => noteOpenedApi(access, accountId, { kind: "contact", recordId: id }),
    },
    request, businessName, pageContact, startedAt, ref: "ask",
  });
  console.log(`${who}: ${result.state}`);
  return answer(result);
}

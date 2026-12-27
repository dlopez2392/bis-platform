// apps/web/src/lib/ask/tools.ts
// The Ask panel's tools: the owner line's three reads, BY REFERENCE (one wording, never a copy), the customer lookup
// with each match's id (so the server can build the link), and customer_details, which says what the contact drawer
// says, from the drawer's own loaders and view builders. Every read goes through the StaffReadContext's client, so
// who can be found is that client's scope. This file builds no client of its own.
import { getContact, listAccountWork } from "@bis/db";
import { callsAndMessages, appointments, needsAttention, findCustomers, type StaffReadContext } from "@/lib/tools/staff/read";
import { STAFF_TOOL_SPECS } from "@/lib/tools/staff/specs";
import { errorClass, type ToolSpec } from "@/lib/tools/belt";
import { loadSummary, loadNextUp, loadRecent } from "@/lib/record/loaders";
import { makeTr } from "@/lib/record/copy";
import { factsView } from "@/lib/record/record-facts";
import { nextUpView } from "@/lib/record/next-up";
import { timelineRows } from "@/lib/record/timeline-rows";
import { recentRowsView } from "@/lib/record/recent-rows";
import { isUuid } from "@/lib/assign/action-guards";
import { loggableError } from "@/lib/loggable-error";

const byName = (name: string) => {
  const spec = STAFF_TOOL_SPECS.find((s) => s.name === name);
  if (!spec) throw new Error(`staff tool ${name} is missing`);
  return spec;
};

export const ASK_TOOL_SPECS = [
  byName("calls_and_messages"), byName("appointments"), byName("needs_attention"),
  { audience: "staff", name: "lookup_customer",
    description: "Find up to 3 customers by name or phone: each has id, name, phone, lastVisit, nextVisit (or null) and openTodos. Pass a match's id to customer_details for more. If count is 0, say you don't see that customer on the list. Never say whether a customer exists beyond what this returns.",
    parameters: { type: "object", properties: { term: { type: "string", description: "A name or a phone number, as the person said it." } }, required: ["term"] } },
  { audience: "staff", name: "customer_details",
    description: "What the customer's quick look shows: name, phone, email, a few facts, what is next, how many open To-dos, and their latest activity. Takes the id from lookup_customer, never a name. If it says not_found, say you can't find that customer.",
    parameters: { type: "object", properties: { id: { type: "string", description: "A customer's id, exactly as lookup_customer returned it." } }, required: ["id"] } },
] as const satisfies readonly ToolSpec<"staff">[];

export type AskToolName = "calls_and_messages" | "appointments" | "needs_attention" | "lookup_customer" | "customer_details";

/** What the caller owns: the open of a customer's record is logged by whoever built the context (a BIS staff open is
 *  noted; a client's is not). False means the open was refused, which reads as not_found. */
export type AskToolDeps = { noteOpened: (contactId: string) => Promise<boolean> };

export type CustomerDetails =
  | { ok: false; error: "bad_id" | "not_found" }
  | { ok: true; id: string; name: string | null; phone: string | null; email: string | null;
      facts: string[]; next: string[]; openTodos: number | null; recent: { when: string; what: string; by: string }[] };

const NOT_FOUND = { ok: false, error: "not_found" } as const;
const WHAT_MAX = 300;
/** At most `max` characters, cut on a character boundary (never inside a surrogate pair), ending with an ellipsis. */
function cut(v: string, max: number): string {
  const chars = Array.from(v);
  return chars.length <= max ? v : chars.slice(0, max - 1).join("").trimEnd() + "\u2026";
}
const text = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v : null);

/** A view builder that throws costs its section (the drawer route's own rule), never the answer. */
function soft<T>(section: string, accountId: string, build: () => T): T | null {
  try {
    return build();
  } catch (e) {
    console.error(`ask customer_details: ${section} view failed for account ${accountId}: ${loggableError(e)}`);
    return null;
  }
}

async function customerDetails(c: StaffReadContext, deps: AskToolDeps, args: Record<string, unknown>): Promise<CustomerDetails> {
  if (!isUuid(args.id)) return { ok: false, error: "bad_id" };
  let contact = await getContact(c.db, c.accountId, args.id);
  if (!contact) return NOT_FOUND;
  // A merged-away record is the kept record, one hop (0106 flattens a chain), on the same client, as the drawer does.
  if (contact.merged_into) {
    const kept = await getContact(c.db, c.accountId, contact.merged_into as string);
    if (!kept) return NOT_FOUND;
    contact = kept;
  }
  const id = contact.id as string;
  if (!(await deps.noteOpened(id))) return NOT_FOUND;

  const tr = makeTr(c.locale);
  const [summary, nextUp, recent, work] = await Promise.all([
    loadSummary(c.db, c.accountId, id), loadNextUp(c.db, c.accountId, id, c.now), loadRecent(c.db, c.accountId, id),
    // The count of open To-dos is one read among several: if it fails the answer says null, it does not vanish.
    listAccountWork(c.db, c.accountId).catch((e: unknown) => {
      console.error(`ask customer_details: open to-dos read failed for account ${c.accountId}: ${errorClass(e)}`);
      return null;
    }),
  ]);
  const view = summary.status === "ready"
    ? soft("summary", c.accountId, () => factsView({ createdAt: contact.created_at, facts: summary.facts }, { zone: c.timezone, now: c.now, tr }))
    : null;
  const up = nextUp.status === "ready" ? soft("next up", c.accountId, () => nextUpView(nextUp.data, { zone: c.timezone, now: c.now, tr })) : null;
  const rows = recent.status === "ready"
    ? soft("recent", c.accountId, () => recentRowsView(timelineRows(recent.page.items, {
      // viewerId null: Ask has no signed-in viewer on this read, so no row is marked as "you"; authors read by name.
      zone: c.timezone, tr, author: { viewerId: null, names: recent.names, personaName: recent.personaName, tr },
    }), (contact.language as "en" | "es" | null) ?? ""))
    : null;

  const name = [contact.first_name, contact.last_name].filter((x): x is string => !!x && x.trim() !== "").join(" ") || null;
  return {
    ok: true, id, name, phone: text(contact.phone), email: text(contact.email),
    facts: view ? [...view.line, ...(view.missing ? [view.missing] : [])] : [],
    next: up ? [...up.rows.map((r) => (r.kind === "booking" ? r.label : `${r.title} · ${r.detail}`)), ...(up.undated ? [up.undated] : [])] : [],
    openTodos: work ? work.filter((w) => w.contactId === id).length : null,
    recent: (rows ?? []).map((r) => ({
      when: r.time,
      what: cut([r.verb, r.detail, r.excerpt?.text].filter((x): x is string => !!x).join(" · "), WHAT_MAX),
      by: r.mark.label,
    })),
  };
}

export function runAskTool(c: StaffReadContext, deps: AskToolDeps, name: AskToolName, args: Record<string, unknown>): Promise<unknown> {
  switch (name) {
    case "calls_and_messages": return callsAndMessages(c, args);
    case "appointments": return appointments(c, args);
    case "needs_attention": return needsAttention(c);
    case "lookup_customer": return findCustomers(c, args);
    case "customer_details": return customerDetails(c, deps, args);
  }
}

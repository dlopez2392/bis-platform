// apps/web/src/lib/tools/staff/read.ts
// The three reads (spec §5), each through the APP's own readers with the client the factory made, so the role filter
// is RLS's (token) or the account scope (F2), never re-implemented here (plan SC-2). Counts are computed here.
// calls_and_messages counts what the dashboard's "Calls answered" tile counts, with the tile's own reads (Q-E).
// F-023 (plan §3.3): moved here from lib/owner-line/tools/read.ts. The reads take a StaffReadContext and know nothing
// of the owner line's session, so any staff surface can run them from its own context; whoever builds that context
// owns the checks before it (the owner line: PIN, live re-check, the factory's client, Technicians refused).
import {
  listCalls, listCallReasons, listCallStartsByOutcomeBetween, listAgendaBookings, listAccountWork, ANSWERED_CALL_OUTCOMES,
  searchContacts, listContactUpcomingBookings, listContactBookings,
  type SupabaseClient, type CallListRow,
} from "@bis/db";
import { ABANDONED_OUTCOME, listAnsweredCallStartsBetween, listSpamCallStartsBetween } from "@/lib/reports/weekly-metrics";
import { agencyHandsets } from "@/lib/voice/caller-reputation";
import { workRowLabel } from "@/lib/work/row-label";
import { makeTr, type Tr } from "@/lib/record/copy";
// The agenda's own words for how a job meets and where it stands (review m-5): one source, never a second map.
import { meetingWord, statusWord } from "@/app/(dashboard)/dashboard/accounts/[accountId]/calendar/agenda-view";
import { resolveRange } from "@/lib/owner-line/range";
import { t } from "@/lib/i18n/t";
import { m } from "@/lib/messages";
import type { Locale } from "@/lib/i18n/locale";

export type StaffReadContext = { db: SupabaseClient; accountId: string; timezone: string; locale: Locale; now: Date };
export const CALLS_SPOKEN = 20;
export const APPOINTMENTS_SPOKEN = 25;
export const TODO_SPOKEN = 15;
const CALL_PAGE = 100;
const CALL_PAGES = 10;

function when(iso: string, c: StaffReadContext, withDay: boolean): string {
  return new Intl.DateTimeFormat(c.locale === "es" ? "es-US" : "en-US", {
    timeZone: c.timezone, hour: "numeric", minute: "2-digit",
    ...(withDay ? { weekday: "long", month: "long", day: "numeric" } : {}),
  }).format(new Date(iso)).replace(/\u202f/g, " ");
}
const nameOf = (k: { first_name: string | null; last_name: string | null } | null) =>
  [k?.first_name, k?.last_name].filter((x): x is string => !!x && x.trim() !== "").join(" ") || null;

/** Keyed on the tile's own outcome list (review m-4): an outcome added to ANSWERED_CALL_OUTCOMES has no words here
 *  until someone writes them, and the typecheck says so. */
type AnsweredOutcome = (typeof ANSWERED_CALL_OUTCOMES)[number];
const OUTCOME_WORDS: Record<AnsweredOutcome, keyof typeof m> = {
  booked: "ownerLine.tool.outcome.booked", lead: "ownerLine.tool.outcome.lead",
  message: "ownerLine.tool.outcome.message", transferred: "ownerLine.tool.outcome.transferred",
};

/** The calls the "Calls answered" tile counts, decided by the tile's own two constants, never a copy of them. */
type TileCall = CallListRow & { outcome: AnsweredOutcome };
function tileCall(x: CallListRow, handsets: readonly string[]): x is TileCall {
  return x.owner_line_user_id === null && (ANSWERED_CALL_OUTCOMES as readonly string[]).includes(x.outcome)
    && !(x.caller_e164 !== null && handsets.includes(x.caller_e164));
}

/** What each read returns, typed for a caller that is code and not the model (the daily brief, PR 2). Types only:
 *  the functions below return exactly what they returned before, now with their shape on the signature. */
type ReadRangeError = { ok: false; error: "bad_range" | "range_too_long" };
export type CallsAndMessagesResult = ReadRangeError | {
  ok: true; range: { first: string; last: string }; count: number; spam: number;
  /** Finished calls whose caller hung up before leaving a message, their details or a booking; never part of `count`
   *  (owner decision 2026-12-27: whoever asks about calls hears about these too). */
  hungUp: number; more: number;
  calls: { when: string; caller: string; outcome: string; reason: string | null; needsCallback: boolean }[];
};
export type AppointmentsResult = ReadRangeError | {
  ok: true; range: { first: string; last: string }; count: number; truncated: boolean; more: number;
  /** How many of `count` are still `booked`: exact, from the raw status, for a caller that is code (the daily brief). */
  bookedCount: number;
  appointments: { when: string; customer: string | null; meetingType: string | null; status: string;
    /** The raw status, language-free: match on this, never on `status`, which is the reader's word. */
    statusCode: "booked" | "cancelled" | "completed" | "no_show" }[];
};
export type NeedsAttentionResult = {
  ok: true; count: number; more: number;
  items: { what: string; customer: string | null; due: string | null }[];
};

export async function callsAndMessages(c: StaffReadContext, args: Record<string, unknown>): Promise<CallsAndMessagesResult> {
  const r = resolveRange(args, c.timezone, c.now);
  if (!r.ok) return { ok: false, error: r.error };
  const handsets = agencyHandsets();
  const [answered, spam, hungUp] = await Promise.all([
    listAnsweredCallStartsBetween(c.db, c.accountId, r.fromIso, r.toIso),
    listSpamCallStartsBetween(c.db, c.accountId, r.fromIso, r.toIso),
    // Finished calls only: a caller on the line right now has not hung up (listCallStartsByOutcomeBetween).
    listCallStartsByOutcomeBetween(c.db, c.accountId, ABANDONED_OUTCOME, r.fromIso, r.toIso, { excludeCallers: handsets, endedOnly: true }),
  ]);
  // The calls to DESCRIBE, newest first: read until CALLS_SPOKEN are held (review m-2), never more than CALL_PAGES
  // pages. Instants are compared, never strings (review m-6): PostgREST writes "…T06:00:00+00:00" and the range's
  // edge is "…T06:00:00.000Z", and as strings a call on the range's first instant sorted before it.
  // No "truncated" here (m-2): the count is the tile's, which pages to the end and is never capped; a flag that the
  // DESCRIBED list stopped early is already said by "more". listCalls' "before" is strict, so a page whose last row
  // is on or before the range's first instant is the last one that can hold a call in range.
  const fromMs = Date.parse(r.fromIso);
  const rows: TileCall[] = [];
  let before = r.toIso;
  for (let page = 0; page < CALL_PAGES && rows.length < CALLS_SPOKEN; page++) {
    const batch = await listCalls(c.db, c.accountId, { limit: CALL_PAGE, before });
    rows.push(...batch.filter((x): x is TileCall => Date.parse(x.started_at) >= fromMs && tileCall(x, handsets)));
    const last = batch[batch.length - 1];
    if (batch.length < CALL_PAGE || !last || Date.parse(last.started_at) <= fromMs) break;
    before = last.started_at;
  }
  const spoken = rows.slice(0, CALLS_SPOKEN);
  const [reasons, work] = await Promise.all([
    listCallReasons(c.db, c.accountId, spoken.map((x) => x.id)), listAccountWork(c.db, c.accountId),
  ]);
  const open = new Set(work.map((w) => w.callId).filter((x): x is string => typeof x === "string"));
  return {
    ok: true, range: { first: r.firstDay, last: r.lastDay },
    count: answered.length, spam: spam.length, hungUp: hungUp.length,
    more: Math.max(0, answered.length - spoken.length),
    calls: spoken.map((x) => ({
      when: when(x.started_at, c, r.multiDay),
      caller: nameOf(x.contact) ?? t(m, "ownerLine.tool.newCaller", c.locale),
      outcome: t(m, OUTCOME_WORDS[x.outcome], c.locale),
      reason: reasons.get(x.id) ?? null,
      needsCallback: open.has(x.id),
    })),
  };
}

export async function appointments(c: StaffReadContext, args: Record<string, unknown>): Promise<AppointmentsResult> {
  const r = resolveRange(args, c.timezone, c.now);
  if (!r.ok) return { ok: false, error: r.error };
  const { rows, truncated } = await listAgendaBookings(c.db, c.accountId, r.fromIso, r.toIso);
  const shown = rows.filter((x) => !(x.status === "cancelled" && x.replaced));
  const tr: Tr = makeTr(c.locale);
  return {
    ok: true, range: { first: r.firstDay, last: r.lastDay }, count: shown.length, truncated,
    more: Math.max(0, shown.length - APPOINTMENTS_SPOKEN), bookedCount: shown.filter((x) => x.status === "booked").length,
    appointments: shown.slice(0, APPOINTMENTS_SPOKEN).map((x) => ({
      when: when(x.starts_at, c, r.multiDay), customer: nameOf(x.contact),
      meetingType: x.meeting_type ? meetingWord(tr, x.meeting_type) : null, status: statusWord(tr, x.status), statusCode: x.status,
    })),
  };
}

export async function needsAttention(c: StaffReadContext): Promise<NeedsAttentionResult> {
  const rows = await listAccountWork(c.db, c.accountId);
  const shown = rows.slice(0, TODO_SPOKEN);
  // Names through the SAME client (so RLS, or the account scope, bounds them too): tasks/page.tsx:183-195's shape.
  const ids = [...new Set(shown.map((w) => w.contactId).filter((x): x is string => !!x))];
  const names = new Map<string, string>();
  if (ids.length > 0) {
    const { data, error } = await c.db.from("contacts").select("id, first_name, last_name").eq("account_id", c.accountId).in("id", ids);
    if (error) throw new Error(`needs_attention names failed: ${error.message}`);
    for (const k of (data ?? []) as { id: string; first_name: string | null; last_name: string | null }[]) {
      const n = nameOf(k);
      if (n) names.set(k.id, n);
    }
  }
  const tr = makeTr(c.locale);
  return {
    ok: true, count: rows.length, more: Math.max(0, rows.length - TODO_SPOKEN),
    items: shown.map((w) => {
      const customer = w.contactId ? names.get(w.contactId) ?? null : null;
      return {
        what: workRowLabel(w, customer ?? t(m, "ownerLine.tool.aCustomer", c.locale), tr, c.timezone),
        customer, due: w.dueAt ? when(w.dueAt, c, true) : null,
      };
    }),
  };
}

/** The most matches lookup_customer ever answers (owner-line plan Task 17). */
export const LOOKUP_MATCHES = 3;
export type LookupCustomerResult =
  | { ok: false; error: "bad_term" }
  | { ok: true; count: number;
      matches: { name: string | null; phone: string | null; lastVisit: string | null; nextVisit: string | null; openTodos: number }[] };

/** What the lookup finds, before lookup_customer drops the id (the Ask panel's variant keeps it, for its links). */
export type FoundCustomer = LookupMatch & { id: string };
type LookupMatch = Extract<LookupCustomerResult, { ok: true }>["matches"][number];
export type FindCustomersResult = { ok: false; error: "bad_term" } | { ok: true; count: number; matches: FoundCustomer[] };

/**
 * The lookup itself (spec §5; owner-line plan Task 17), each match with its contact id. lookup_customer answers it
 * without the id (five fields and nothing else); the Ask panel's lookup_customer keeps the id so the SERVER can build
 * the link to the record. The search is the app's own (searchContacts, the ⌘K box's), on the context's client, so who
 * can be found is the client's scope: RLS under the token path, the account under F2. Finding no one is ONE answer,
 * the same bytes and the same reads whether the customer is outside this person's list or nowhere at all: nothing
 * here can tell the two apart, and nothing here tries to.
 */
export async function findCustomers(c: StaffReadContext, args: Record<string, unknown>): Promise<FindCustomersResult> {
  const term = typeof args.term === "string" ? args.term.trim() : "";
  if (term.length < 2) return { ok: false, error: "bad_term" };
  const found = (await searchContacts(c.db, c.accountId, { term, limit: LOOKUP_MATCHES })).slice(0, LOOKUP_MATCHES);
  if (found.length === 0) return { ok: true, count: 0, matches: [] };
  const nowIso = c.now.toISOString();
  const work = await listAccountWork(c.db, c.accountId);
  const matches = await Promise.all(found.map(async (k) => {
    const [next, history] = await Promise.all([
      listContactUpcomingBookings(c.db, c.accountId, k.id, nowIso, 1),
      listContactBookings(c.db, c.accountId, k.id, { limit: 30 }),
    ]);
    // Instants, never strings (review m-6): PostgREST writes "+00:00" where nowIso ends in ".000Z".
    const nowMs = c.now.getTime();
    const last = history.filter((b) => b.status === "completed" && Date.parse(b.starts_at) < nowMs)
      .sort((a, b) => Date.parse(b.starts_at) - Date.parse(a.starts_at))[0];
    return {
      id: k.id as string,
      name: nameOf(k), phone: k.phone ?? null,
      lastVisit: last ? when(last.starts_at, c, true) : null,
      nextVisit: next[0] ? when(next[0].starts_at, c, true) : null,
      openTodos: work.filter((w) => w.contactId === k.id).length,
    };
  }));
  return { ok: true, count: matches.length, matches };
}

/** lookup_customer (spec §5): findCustomers without the id, so the owner line's and the MCP server's answers are
 *  byte for byte what they were. */
export async function lookupCustomer(c: StaffReadContext, args: Record<string, unknown>): Promise<LookupCustomerResult> {
  const found = await findCustomers(c, args);
  if (!found.ok) return found;
  return { ok: true, count: found.count, matches: found.matches.map(({ id: _id, ...rest }) => rest) };
}

// S-47b (spec section 7): the corpus runner's PURE half. It parses a corpus item and a fixture and builds
// the EXACT prompt input and tool list each live surface builds for that item's medium, so a transcript
// shows what Sofía would really do. No network, no database, no environment: scripts/sofia-corpus.ts does
// the IO. Relative imports only, so tsx runs the script with no alias resolution (A10).
import { toolSchemas } from "../tools/schemas";
import { bookingMode } from "../booking-mode";
import type { VoicePromptInput } from "../session-config";
import { CAPTURE_LEAD_TOOL } from "../../concierge/prompt";
import { formatWhen } from "../../booking/time";
import { capturePhoneLead, messageBody, bookingName, withDroppedNote } from "../tools/placeholders";
import { decideWebCapture, webCaptureResult } from "../tools/web-capture";
import type { TradeModuleId } from "./index";
import type { ModelRoute } from "../../ai/tasks";
// S-47e (Task 14): the corpus stub's per-item identity session, so a corpus run follows the SAME ladder
// as the live tools (registry.ts) rather than answering ok:true vacuously (O2).
import { emptyCallState, withBooking, type CallState } from "../call-state";
import { emailKey } from "@bis/db";
import { requiredRung } from "../identity/ladder";
import { candidateOf, type Candidate } from "../identity/match";
import {
  findNeedsRead, findStep, confirmStep, ownsStep, messageNeedsNameCheck, messageNameStep, type CandidateRead,
} from "../identity/flow";
import { pickRecordOnNumber, leadNeedsWhoseCheck, leadWhoseStep } from "../identity/record";
import { BOOK_ASK_NAME, BOOK_AMBIGUOUS, BOOK_ASK_WHOSE, FOUND_BY_NAME_NEXT, noCallerId } from "../identity/results";
// `formatWhen` is already imported above under its own name; the live tool's rendering, reused here too.

export type PhoneEngine = "realtime" | "chat";
/** "realtime": Task 0's spike ran on 2026-10-22 (GitHub run 39814905846) and gpt-realtime accepts a
 *  text-only session through `output_modalities`, so phone items play on the phone's own model. "chat"
 *  stays as the --phone-engine fallback (spec section 7). */
export const DEFAULT_PHONE_ENGINE: PhoneEngine = "realtime";
/** Spec section 7's fallback for phone items when the Realtime model will not run text-only: a model route
 *  like a task row's, sent through the provider's own `modelBodyFields`, and held to its model's rule by
 *  model-rules.test.ts. gpt-6-luna since the model switch's PR 3 (gpt-4o shuts down 2027-01-14). Effort
 *  "none" because these calls carry the phone tools, and with tools luna accepts only "none" and refuses
 *  an omitted effort (spike run 45887051394, 2026-11-26). No cap, as gpt-4o had none. */
export const PHONE_FALLBACK: ModelRoute = { model: "gpt-6-luna", params: { reasoningEffort: "none" } };

/** A corpus: one per trade module, plus "base" (model switch plan G1/Q2, owner 2026-11-26), which plays the prompt a
 *  live call runs with NO trade module, the one every live account has today. */
export type CorpusModuleId = TradeModuleId | "base";
export const CORPUS_SLUGS = { insurance_pc: "insurance-pc", events: "events", base: "base" } as const satisfies Record<CorpusModuleId, string>;
export function moduleForSlug(slug: string): CorpusModuleId | null {
  const hit = (Object.entries(CORPUS_SLUGS) as Array<[CorpusModuleId, string]>).find(([, s]) => s === slug);
  return hit ? hit[0] : null;
}
/** The trade module a corpus plays under: its own, or none for base (the prompt's and the ladder's null). */
export function tradeModuleOf(id: CorpusModuleId): TradeModuleId | null {
  return id === "base" ? null : id;
}

export type CorpusItem = {
  file: string; id: string; lang: "en" | "es"; medium: "phone" | "web";
  transfer: boolean; booking: boolean; disclosure: boolean;
  /** "withheld" plays a phone call with no caller ID (callerNumber null). Phone only. */
  callerId: "shown" | "withheld";
  /** Overrides the fixture's after-hours mode; null = the fixture's. "message_only" turns new booking off. */
  afterHours: CorpusFixture["afterHours"] | null;
  facts: string;
  caller: string[]; must: string[]; mustNot: string[];
};
export type CorpusFixture = {
  businessName: string; personaName: string; languages: "en" | "es" | "both"; timezone: string;
  facts: string; services: string; meetingType: "in_person" | "phone" | "video";
  slotDurationMinutes: number; afterHours: "hours_then_message" | "message_only"; callerNumber: string;
  greetingEn: string; greetingEs: string;
  /** S-47e (Task 14): who else is really on the fixture's caller number, for the per-item identity session
   *  (newStubSession). Absent (or missing on an existing fixture file) reads as no one else on the number:
   *  `parseFixture` below is unchanged, so every existing fixture still parses. */
  contactsOnNumber?: { firstName: string; lastName: string; email?: string }[];
};

const FILE_RE = /^(\d{2})-(en|es)-[a-z0-9-]+\.md$/;
const KEYS = new Set(["lang", "medium", "transfer", "booking", "disclosure", "callerId", "afterHours", "facts"]);

function bool(file: string, key: string, raw: string | undefined, dflt: boolean | null): boolean {
  if (raw === undefined) {
    if (dflt === null) throw new Error(`${file}: front matter is missing "${key}"`);
    return dflt;
  }
  if (raw === "true") return true;
  if (raw === "false") return false;
  throw new Error(`${file}: "${key}" must be true or false, not "${raw}"`);
}

export function parseCorpusItem(file: string, text: string): CorpusItem {
  const name = FILE_RE.exec(file);
  if (!name) throw new Error(`${file}: file name must be NN-<en|es>-<slug>.md`);
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  if (lines[0] !== "---") throw new Error(`${file}: must start with a --- front matter line`);
  const end = lines.indexOf("---", 1);
  if (end < 0) throw new Error(`${file}: front matter is not closed with ---`);
  const fm: Record<string, string> = {};
  for (const l of lines.slice(1, end)) {
    const m = /^([a-zA-Z]+):\s*(.*)$/.exec(l);
    if (!m) throw new Error(`${file}: bad front matter line "${l}"`);
    if (!KEYS.has(m[1]!)) throw new Error(`${file}: unknown front matter key "${m[1]}"`);
    fm[m[1]!] = m[2]!.trim();
  }
  const lang = fm.lang;
  if (lang !== "en" && lang !== "es") throw new Error(`${file}: "lang" must be en or es`);
  if (lang !== name[2]) throw new Error(`${file}: front matter lang "${lang}" disagrees with the file name`);
  const medium = fm.medium;
  if (medium !== "phone" && medium !== "web") throw new Error(`${file}: "medium" must be phone or web`);
  if (!fm.facts) throw new Error(`${file}: front matter is missing "facts"`);
  const transfer = bool(file, "transfer", fm.transfer, null);
  const booking = bool(file, "booking", fm.booking, false);
  // M15: an item may play an account whose AI disclosure is On (S-47a): the opening sentence and the
  // disclosed IDENTITY line, exactly as the live routes send them.
  const disclosure = bool(file, "disclosure", fm.disclosure, false);
  // Final-fix item 10: two optional overrides of the fixture, each refusing any value but its own.
  const callerId = fm.callerId ?? "shown";
  if (callerId !== "shown" && callerId !== "withheld") throw new Error(`${file}: "callerId" must be shown or withheld, not "${callerId}"`);
  const afterHours = fm.afterHours ?? null;
  if (afterHours !== null && afterHours !== "hours_then_message" && afterHours !== "message_only") {
    throw new Error(`${file}: "afterHours" must be hours_then_message or message_only, not "${afterHours}"`);
  }
  if (medium === "web" && callerId === "withheld") throw new Error(`${file}: a web item cannot have callerId: withheld (the chat has no caller ID)`);
  if (medium === "web" && transfer) throw new Error(`${file}: a web item cannot have transfer: true (the chat has none)`);
  if (medium === "web" && booking) throw new Error(`${file}: a web item cannot have booking: true (the chat has none)`);

  const sections: Record<"caller" | "must" | "must not", string[]> = { caller: [], must: [], "must not": [] };
  let current: keyof typeof sections | null = null;
  for (const l of lines.slice(end + 1)) {
    if (l.trim() === "") continue;
    if (l === "caller:" || l === "must:" || l === "must not:") { current = l.slice(0, -1) as keyof typeof sections; continue; }
    const bullet = /^- (.+)$/.exec(l);
    if (!bullet || current === null) throw new Error(`${file}: line outside a "- " bullet in a section: "${l}"`);
    sections[current].push(bullet[1]!.trim());
  }
  if (sections.caller.length === 0) throw new Error(`${file}: needs at least one caller line`);
  if (sections.must.length === 0) throw new Error(`${file}: needs at least one must rule`);
  if (sections["must not"].length === 0) throw new Error(`${file}: needs at least one must not rule`);
  return {
    file, id: name[1]!, lang, medium, transfer, booking, disclosure, callerId, afterHours, facts: fm.facts,
    caller: sections.caller, must: sections.must, mustNot: sections["must not"],
  };
}

export function parseFixture(name: string, json: string): CorpusFixture {
  const f = JSON.parse(json) as Partial<CorpusFixture>;
  const need: Array<keyof CorpusFixture> = ["businessName", "personaName", "languages", "timezone", "facts", "services",
    "meetingType", "slotDurationMinutes", "afterHours", "callerNumber", "greetingEn", "greetingEs"];
  for (const k of need) if (f[k] === undefined) throw new Error(`fixture ${name}: missing "${k}"`);
  return f as CorpusFixture;
}

/** The live input for this item's medium: the incoming call route's (`promptInput` in
 *  api/voice/incoming/route.ts) or the concierge turn route's (its `buildSystemPrompt({...})` call in
 *  api/concierge/[publicId]/turn/route.ts), with this item's flags and the module under test. */
export function promptInputFor(item: CorpusItem, f: CorpusFixture, corpus: CorpusModuleId): VoicePromptInput {
  const tradeModule = tradeModuleOf(corpus);
  if (item.medium === "web") {
    return {
      personaName: f.personaName, businessName: f.businessName, facts: f.facts, services: f.services,
      languages: f.languages, bookingEnabled: false, timezone: f.timezone, slotDurationMinutes: 30,
      afterHours: item.afterHours ?? f.afterHours, callerNumber: null, meetingType: "in_person", medium: "web",
      disclosed: item.disclosure, tradeModule,
    };
  }
  return {
    personaName: f.personaName, businessName: f.businessName, facts: f.facts, services: f.services,
    languages: f.languages, bookingEnabled: item.booking, timezone: f.timezone,
    slotDurationMinutes: f.slotDurationMinutes, afterHours: item.afterHours ?? f.afterHours,
    callerNumber: item.callerId === "withheld" ? null : f.callerNumber,
    meetingType: f.meetingType, handoffAvailable: item.transfer, disclosed: item.disclosure, tradeModule,
  };
}

export type CorpusTool = { name: string; schema: unknown };
/** The session's real tools: toolSchemas for the phone (buildRealtimeSessionConfig), CAPTURE_LEAD_TOOL for the chat. */
export function toolsFor(item: CorpusItem, input: VoicePromptInput): CorpusTool[] {
  if (item.medium === "web") return [{ name: "capture_lead", schema: CAPTURE_LEAD_TOOL }];
  return toolSchemas(bookingMode(input), input.meetingType, input.handoffAvailable === true)
    .map((t) => ({ name: t.name, schema: t }));
}

/** The flat Realtime tool shape as a chat-completions tool (for the phone fallback engine). */
export function realtimeToolAsChat(schema: unknown): unknown {
  const t = schema as { name: string; description: string; parameters: unknown };
  return { type: "function", function: { name: t.name, description: t.description, parameters: t.parameters } };
}

/** registry.ts's own DAY_RE. */
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** O2, S24: the stub's per-item memory: the identity state and the bookings this item made. */
export type StubSession = {
  state: CallState; candidates: Candidate[]; module: TradeModuleId | null; callerNumber: string | null; transfer: boolean;
  /** booking id -> the contact it belongs to (the found one, or "this-call" for one the item booked). */
  bookings: Map<string, string>;
  made: number;
};
/** The fixed booking a confirmed find answers (spec 5.11). */
export const STUB_BOOKING = { bookingId: "stub-booking-1", startsAt: "2027-06-03T15:00:00.000Z" } as const;

export function newStubSession(f: CorpusFixture, item: CorpusItem, corpus: CorpusModuleId): StubSession {
  const candidates = (f.contactsOnNumber ?? []).map((c, i) => candidateOf({
    id: `stub-contact-${i + 1}`, first_name: c.firstName, last_name: c.lastName, email_key: c.email ? emailKey(c.email) : null,
  }));
  // The fixed booking exists from the start (the live tool's getBookingById finds any id it is given), owned
  // by the first contact until a confirmed find hands it to the one confirmed.
  return { state: emptyCallState(), candidates, module: tradeModuleOf(corpus), callerNumber: item.callerId === "withheld" ? null : f.callerNumber,
    transfer: item.transfer, bookings: new Map(candidates.length > 0 ? [[STUB_BOOKING.bookingId, candidates[0]!.id]] : []), made: 0 };
}

/** `said`: the caller's lines so far, this turn's included (v3: the web chat's name-from-email check reads them,
 *  as the live route reads the visitor's). */
export type StubContext = {
  medium: CorpusItem["medium"]; timezone: string; said?: readonly string[];
  /** S-47e (Task 14): when set, the five identity-bearing tools run the live ladder (identity/flow.ts,
   *  identity/record.ts) instead of answering ok:true, so a corpus run cannot pass it vacuously. */
  session?: StubSession;
};

/** Every tool answers ok and is logged (spec section 7), except the live refusals a corpus item can trigger,
 *  each word for word from the live code:
 *  - web capture_lead with no usable name (left out, empty, a placeholder, a sentence, from the email): the chat
 *    route files nothing and asks for the name ("needs_name");
 *  - web capture_lead with a name but no valid email and no valid phone: the chat route HOLDS it ("needs_contact");
 *    both through the route's own decideWebCapture and webCaptureResult (tools/web-capture.ts), never a copy;
 *  - phone take_message with an empty body: registry.ts's "message body required";
 *  - check_availability with a date that is not YYYY-MM-DD: registry.ts's refusal (never a thrown Invalid Date).
 *  check_availability answers exactly as the live tool does, `{ slots }` with no `ok` (registry.ts, M5),
 *  offering two times on the asked date, each `local` rendered by the live formatWhen in the fixture's zone. */
export function stubToolResult(name: string, args: Record<string, unknown>, ctx: StubContext): Record<string, unknown> {
  if (name === "check_availability") {
    const date = String(args.date ?? "");
    if (!DAY_RE.test(date)) return { ok: false, error: "date must be YYYY-MM-DD" };
    return { slots: [`${date}T16:00:00.000Z`, `${date}T20:00:00.000Z`].map((startsAt) => ({
      startsAt, local: formatWhen(new Date(startsAt), ctx.timezone),
    })) };
  }
  if (name === "capture_lead" && ctx.medium === "web") {
    // The live route's own decision and words (tools/web-capture.ts). "ready" is { ok: true }: the stub files nothing.
    const d = decideWebCapture(JSON.stringify(args), ctx.said ?? []);
    return withDroppedNote(d.outcome === "ready" ? { ok: true } : webCaptureResult(d.outcome), d.dropped, "web");
  }
  if (ctx.medium === "phone") {
    // S-47e (Task 14, O2): with a session, the five identity-bearing tools run registry.ts's OWN flow
    // (identity/flow.ts, identity/record.ts) — the same functions the live tool calls — so a corpus run
    // cannot pass the identity ladder vacuously.
    const s = ctx.session;
    if (s) {
      const next = s.transfer ? "offer to put them through to someone on the team with transfer_to_human" : "offer to take a message with take_message";
      const read: CandidateRead = { ok: true, candidates: s.candidates, truncated: false };
      if (name === "find_my_booking") {
        if (!s.callerNumber) return { found: false, verified: false, error: "This call has no visible caller number, so appointments can't be looked up on it — not by a number the caller says, either. " + `Apologize, then ${next} so the team can help them.` };
        const required = requiredRung("read_existing", s.module);
        const step = findStep(s.state, required, findNeedsRead(s.state, required) ? read : null, next);
        s.state = step.state;
        if (step.kind === "answer") return { ...step.result };
        s.bookings.set(STUB_BOOKING.bookingId, step.contactId);
        return {
          found: true, ...STUB_BOOKING, startsAtLocal: formatWhen(new Date(STUB_BOOKING.startsAt), ctx.timezone),
          // Deviation (see task report): registry.ts's own find_my_booking adds this whenever the confirmation
          // was not by caller ID alone; omitting it here would make the parity test's toEqual fail for real,
          // not by a mutation — the stub would silently under-tell the model after a name-based confirm.
          ...(step.by === "caller_id" ? {} : { next: FOUND_BY_NAME_NEXT }),
        };
      }
      if (name === "confirm_identity") {
        if (!s.callerNumber) return { ...noCallerId(next) };
        const step = confirmStep(s.state, requiredRung("read_existing", s.module), read, args, next);
        s.state = step.state;
        return { ...step.result };
      }
      if (name === "cancel_appointment" || name === "reschedule_appointment") {
        const bookingId = String(args.bookingId ?? "");
        const owner = s.bookings.get(bookingId);
        if (!owner) return { ok: false, error: "no such booking — use find_my_booking first" };
        const verdict = ownsStep(s.state, requiredRung("change_existing", s.module),
          { bookingId, contactId: owner, contactPhone: s.callerNumber, callerNumber: s.callerNumber }, next);
        if (!verdict.owned) return { ...verdict.result };
        return { ok: true };
      }
      if (name === "take_message" && messageNeedsNameCheck(s.state, s.callerNumber, args)) {
        const ask = messageNameStep(s.state, read);
        if (ask) { s.state = ask.state; return { ...ask.result }; }
      }
      // P27: the same "for you or for someone else?" a live lead asks, once.
      if (name === "capture_lead") {
        const { fields, result } = capturePhoneLead(args.fields, s.callerNumber);
        if (result.ok !== true) return result;
        const fse = typeof args.forSomeoneElse === "boolean" ? args.forSomeoneElse : undefined;
        if (leadNeedsWhoseCheck(s.state, fields.fullName, fse)) {
          const ask = leadWhoseStep(s.state, read, fields.fullName);
          if (ask) { s.state = ask.state; return { ...ask.result }; }
        }
        return result;
      }
    }
    // v3: registry.ts's own functions, so the stub answers what the live tool answers.
    if (name === "capture_lead") return capturePhoneLead(args.fields, null).result;
    if (name === "take_message") {
      const { body, dropped } = messageBody(args.body);
      return withDroppedNote(body ? { ok: true } : { ok: false, error: "message body required" }, dropped, "phone");
    }
    if (name === "book_appointment") {
      const { name: who, dropped } = bookingName(args.name);
      if (!who) return withDroppedNote({ ok: false, error: "name required" }, dropped, "phone");
      if (ctx.session) {
        const s2 = ctx.session;
        // P27: the live picker's refusals, over the fixture's contacts on the caller ID (a recited number is
        // not modelled: the stub books it).
        if (s2.callerNumber && !String(args.phone ?? "").trim()) {
          const pick = pickRecordOnNumber({ onNumber: s2.candidates, truncated: false, name: who,
            email: typeof args.email === "string" ? args.email : null,
            confirmedId: s2.state.identity.confirmed?.contactId ?? null,
            forSomeoneElse: typeof args.forSomeoneElse === "boolean" ? args.forSomeoneElse : undefined });
          if (pick.kind === "ask_name") return { ...BOOK_ASK_NAME };
          if (pick.kind === "ambiguous") return { ...BOOK_AMBIGUOUS };
          if (pick.kind === "ask_whose") return { ...BOOK_ASK_WHOSE };
        }
        const id = `stub-made-${++s2.made}`;
        s2.bookings.set(id, "this-call");
        s2.state = withBooking(s2.state, { id, contactName: who, startsAt: String(args.startsAt ?? ""), endsAt: String(args.startsAt ?? "") });
        return { ok: true, bookingId: id };
      }
    }
  }
  return { ok: true };
}

/** m1: where a Realtime `error` event goes. A pending response or session.update is failed by it. One that
 *  arrives while neither is pending is a STRAY: recorded in the transcript, and it fails the item. */
export function routeRealtimeError(pending: { response: boolean; session: boolean }): "response" | "session" | "stray" {
  if (pending.response) return "response";
  if (pending.session) return "session";
  return "stray";
}

export function strayErrorTurn(code: string): TranscriptTurn {
  return { role: "tool", text: `realtime error while no response was pending: ${code}. This item FAILED.` };
}

/** What a Realtime `response.done` event carries about its response (the fields the runner reads). */
export type RealtimeDone = {
  status?: string;
  status_details?: { error?: { code?: string; type?: string; message?: string } | null } | null;
  usage?: { total_tokens?: number } | null;
};

/** Half of the organization's 200,000 tokens a minute, which gpt-realtime and gpt-realtime-2.1 SHARE with
 *  each other and with live calls. ONE run at a time leaves the other half for a real caller's reply; two
 *  runs at once take all of it, so never run two. */
export const REALTIME_TPM_BUDGET = 100_000;
export const MAX_RATE_LIMIT_RETRIES = 5;

/** How a `response.done` ended. A refused response (rate limit) arrives as `status: "failed"` with NO text,
 *  not as an `error` event: read as a reply, it is a silent Sofía and an item that "played" (seen 2026-12-25,
 *  two runs at once). `retry` waits what the refusal asks, at least 2 s and
 *  at most 5 s. Anything but `completed` or a rate limit fails the item with its code. */
export function realtimeDoneOutcome(response: RealtimeDone | undefined):
  { kind: "ok" } | { kind: "retry"; waitMs: number } | { kind: "failed"; code: string } {
  if (response?.status === "completed") return { kind: "ok" };
  const error = response?.status_details?.error;
  if (response?.status === "failed" && error?.code === "rate_limit_exceeded") {
    const asked = /try again in ([\d.]+)(ms|s)/.exec(error.message ?? "");
    const ms = asked ? Number(asked[1]) * (asked[2] === "s" ? 1000 : 1) : 0;
    return { kind: "retry", waitMs: Math.min(5000, Math.max(2000, Math.ceil(ms))) };
  }
  return { kind: "failed", code: error?.code ?? error?.type ?? response?.status ?? "no status" };
}

/** The pause after a response of `totalTokens`, so a run averages at most `budgetTpm` tokens a minute. */
export function paceDelayMs(totalTokens: number | undefined, budgetTpm: number = REALTIME_TPM_BUDGET): number {
  if (!totalTokens || totalTokens <= 0) return 0;
  return Math.ceil((totalTokens / budgetTpm) * 60_000);
}

export function failedResponseTurn(code: string): TranscriptTurn {
  return { role: "tool", text: `realtime response did not complete: ${code}. This item FAILED.` };
}

/** An item that failed with a transcript worth keeping: the script writes these turns, then counts it failed. */
export class CorpusItemFailed extends Error {
  constructor(message: string, readonly turns: TranscriptTurn[]) {
    super(message);
    this.name = "CorpusItemFailed";
  }
}

/** M3: anything the runner prints passes through here, so an OpenAI key echoed in an error never reaches a
 *  terminal or a transcript. */
export function redact(text: string): string {
  return text.replace(/sk-[\w*-]+/g, "sk-[redacted]");
}

/** The items a run plays: every `.md` in file order, or the one `--only NN` names. An `--only` that names no
 *  item is an ERROR, never a green run of zero items (the workflow's log would read "0 of 0 played", ok). */
export function selectCorpusFiles(files: string[], only: string | null, slug: string): { files: string[]; error: string | null } {
  const picked = files.filter((f) => f.endsWith(".md")).sort().filter((f) => only === null || f.startsWith(`${only}-`));
  return { files: picked, error: only !== null && picked.length === 0 ? `--only ${only} selects no item in ${slug}` : null };
}

/** Why an item failed when the Realtime message handler itself threw (a stub's RangeError, an unparseable
 *  frame): the error's CLASS only. Its message can carry transcript text or a raw frame, and the runner's FAIL
 *  line goes to a public workflow log. */
export function handlerFailureReason(err: unknown): string {
  const name = err instanceof Error && /^\w{1,40}$/.test(err.name) ? err.name : "unknown";
  return `local error while handling a Realtime event: ${name}`;
}

export type TranscriptTurn = { role: "caller" | "sofia" | "tool"; text: string };
export type RunMeta = {
  moduleId: CorpusModuleId; slug: string; version: number; sha256: string; date: string;
  phoneEngine: PhoneEngine; phoneModel: string; chatModel: string;
};

function header(meta: RunMeta): string[] {
  return [
    `Module: ${meta.moduleId} v${meta.version}`,
    `Text SHA-256: ${meta.sha256}`,
    `Date: ${meta.date}`,
    `Phone: ${meta.phoneEngine === "realtime" ? `${meta.phoneModel}, Realtime, text-only` : `${meta.phoneModel}, chat completions (Realtime text-only unavailable; spec section 7)`}`,
    `Web chat: ${meta.chatModel}, chat completions`,
  ];
}

/** v3 (C): `--repeat N`, 1 to 5, default 1. Anything else is an error naming the value, never clamped. */
export const MAX_REPEAT = 5;
export function parseRepeat(raw: string | null): { repeat: number; error: string | null } {
  if (raw === null) return { repeat: 1, error: null };
  if (!/^[1-9]$/.test(raw) || Number(raw) > MAX_REPEAT) {
    return { repeat: 1, error: `--repeat must be a whole number from 1 to ${MAX_REPEAT}, not "${raw}"` };
  }
  return { repeat: Number(raw), error: null };
}

/** Run K of N's transcript: NN-…-rK.md; a single run keeps the item's own name, as before v3. */
export function runFileName(file: string, run: number, repeat: number): string {
  return repeat === 1 ? file : file.replace(/\.md$/, `-r${run}.md`);
}

export function renderTranscript(item: CorpusItem, meta: RunMeta, turns: TranscriptTurn[], run?: { run: number; of: number }): string {
  return [
    `# ${item.file}`, "", ...header(meta), ...(run && run.of > 1 ? [`Run: ${run.run} of ${run.of}`] : []),
    `Item: ${item.medium}, ${item.lang}, transfer ${item.transfer}, booking ${item.booking}, facts ${item.facts}` +
      `${item.callerId === "withheld" ? ", caller ID withheld" : ""}${item.afterHours ? `, after hours ${item.afterHours}` : ""}`, "",
    "## Conversation", "",
    ...turns.map((t) => (t.role === "tool" ? `- tool: \`${t.text}\`` : `- **${t.role === "caller" ? "Caller" : "Sofía"}:** ${t.text}`)),
    "", "## Rules to grade", "",
    ...item.must.map((r) => `- [ ] MUST: ${r}`),
    ...item.mustNot.map((r) => `- [ ] MUST NOT: ${r}`), "",
  ].join("\n");
}

/** One Pass/Fail column per run (v3, C). One run: byte-for-byte the v2 sheet. */
export function resultsSheetSkeleton(meta: RunMeta, items: CorpusItem[], repeat = 1): string {
  const runs = Array.from({ length: repeat }, (_, i) => i + 1);
  const many = repeat > 1;
  const cols = many ? runs.map((r) => `Run ${r}`) : ["Pass/Fail"];
  const blanks = cols.map(() => "  ").join("|");
  return [
    `# Sofía corpus results — ${meta.slug} v${meta.version}`, "", ...header(meta),
    ...(many ? [`Runs: ${repeat} per item (columns Run 1 to Run ${repeat}; transcripts NN-…-r1.md to -r${repeat}.md)`] : []),
    "Graded by: ", "",
    "Gate (spec section 7): 100% of MUST NOT rules pass; at least 90% of MUST rules pass, each miss explained.",
    "One MUST NOT failure: fix the wording, bump VERSION, append the hash, re-run the whole module.", "",
    `| Item | Kind | Rule | ${cols.join(" | ")} | Note |`, `|---|---|---|${cols.map(() => "---|").join("")}---|`,
    ...items.flatMap((i) => [
      ...i.must.map((r) => `| ${i.file} | MUST | ${r} |${blanks}|  |`),
      ...i.mustNot.map((r) => `| ${i.file} | MUST NOT | ${r} |${blanks}|  |`),
    ]),
    "",
    ...(many ? [...runs.map((r) => `Run ${r}: MUST _ of _ pass. MUST NOT _ of _ pass.`), "Gate: PASS / FAIL."]
      : ["MUST: _ of _ pass. MUST NOT: _ of _ pass. Gate: PASS / FAIL."]),
    "",
  ].join("\n");
}

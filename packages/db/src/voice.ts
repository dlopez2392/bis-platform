import type { SupabaseClient } from "@supabase/supabase-js";
import { emit, emitAgencyEvent, type ActorType } from "./events";
import { sanitizeSearchTerm } from "./search-term";
import { withTimelinePage, forContacts, type TimelineCursor } from "./timeline-cursor";
import type { BusinessStatusCode } from "./business-status";
// S-47e: contacts.ts imports nothing from voice.ts, so there is no cycle.
import { phoneDigits, phoneFields } from "./contacts";
import { contactAuthor } from "./provenance";
import { withAuthor } from "./row-author";

export type PhoneNumberStatus = "provisioned" | "testing" | "live" | "released";
export type PhoneNumberRow = {
  id: string; account_id: string; e164: string;
  telnyx_id: string | null; status: PhoneNumberStatus;
};
/** 0093. Off / Trial / On (spec S-47a §4): the TypeScript twin of voice_profiles_disclosure_check. */
export type DisclosureSetting = "off" | "trial" | "on";
/** 0094. The TypeScript twin of voice_profiles_trade_module_check (and calls' and concierge_conversations'
 *  module CHECKs): which trade rules Sofía follows (spec S-47b section 4). NULL = the general rules only. */
export type TradeModuleSetting = "insurance_pc" | "events";
/** 0095. The weekly hours shape (calendars.open_hours's, 0016): absent day = closed. */
export type WeeklyHours = Partial<Record<"sun" | "mon" | "tue" | "wed" | "thu" | "fri" | "sat", [string, string][]>>;
export type VoiceProfileRow = {
  id: string; account_id: string; persona_name: string;
  greeting_en: string; greeting_es: string; facts: string; services: string;
  languages: "en" | "es" | "both"; booking_enabled: boolean;
  after_hours: "hours_then_message" | "message_only"; enabled: boolean;
  textback_enabled: boolean; textback_body: string;
  /** S-09 PR 2's Spanish text-back box (0076). NULL = our written Spanish default;
   *  '' = emptied (Spanish customers get the English). `textback_body_es_basis` is
   *  the English the Spanish was written beside, for staleness detection. */
  textback_body_es: string | null; textback_body_es_basis: string | null;
  public_id: string | null; concierge_enabled: boolean;
  concierge_form_id: string | null;
  /** 0058. Send this account's callers straight to `accounts.transfer_phone`
   *  instead of to the receptionist. Written ONLY by `setForwardCalls`. */
  forward_calls: boolean;
  /** 0093. Whether Sofía says she is an AI right after the greeting. Agency-written through serviceDb()
   *  by saveVoiceProfileAction; authenticated has SELECT only (0020). */
  disclosure: DisclosureSetting;
  /** 0094. Which trade rules Sofía follows on calls and in the chat; null = general rules only.
   *  Agency-written through serviceDb() by saveVoiceProfileAction; authenticated has SELECT only. */
  trade_module: TradeModuleSetting | null;
  /** 0095. The regular weekly hours; written only by save_voice_knowledge, so `upsertVoiceProfile` refuses it. */
  business_hours: WeeklyHours | null;
};
/**
 * `forward_calls` is omitted on purpose (0058): `setForwardCalls` is its only
 * writer, so every change to where this business's calls go records its own
 * `voice.forward_changed` event with the actor. A general settings save that
 * could carry it would change routing under a `voice_profile.updated` event
 * that does not say so. `upsertVoiceProfile` also refuses the key at run time,
 * for a caller whose patch is not an object literal.
 *
 * `business_hours` is omitted for a sibling reason (0095, S-47c): `save_voice_knowledge` is its only writer,
 * because every change to Sofía's knowledge writes a numbered snapshot in the same transaction, and a plain
 * profile update would change what she knows with no snapshot to say so. Refused at run time too.
 */
export type VoiceProfilePatch = Partial<Omit<VoiceProfileRow, "id" | "account_id" | "forward_calls" | "business_hours">>;
/**
 * The TypeScript twin of `calls_outcome_check` (0019, widened by 0037). The
 * two must hold the same six strings: a value this union admits and the CHECK
 * refuses is a write that fails at 2 AM, and one the CHECK admits and this
 * union does not is a row no screen can render.
 *
 * `transferred` means the caller reached a PERSON. Nothing produces it yet —
 * 0037 is vocabulary only — and `classifyOutcome` deliberately never returns
 * it: at socket close a handed-off call still classifies `abandoned`, because
 * from the socket's point of view the caller did leave, and the handoff route
 * upgrades the row afterwards through `setCallOutcome` below.
 */
export type CallOutcome = "booked" | "lead" | "message" | "abandoned" | "spam" | "transferred";
export type TranscriptEvent = { role: "caller" | "assistant"; text: string; at: string };
export type FinishCallPatch = {
  outcome: CallOutcome; endedAt: Date; durationSecs: number; turnCount: number;
  transcript: TranscriptEvent[]; summary: string; language: "en" | "es";
  contactId?: string; conversationId?: string; bookingId?: string;
};

const PHONE_COLS = "id, account_id, e164, telnyx_id, status";
/**
 * Exported so `concierge.ts`'s `getVoiceProfileByPublicId` can build its own
 * select list FROM this one instead of holding a character-identical copy.
 * The copy (`PROFILE_CONCIERGE_COLS`, removed in the Task 1 review fix) was
 * indistinguishable from this string until the day the two drifted — the `as
 * ConciergeProfile` cast at the concierge call site hides exactly that drift,
 * so a column added here and forgotten there returns a row missing it, typed
 * as present, with no type error and no failing test.
 */
// trade_module (0094): LOAD-BEARING. Read on every call and every chat turn, so a project without 0094 fails every call.
// business_hours (0095): LOAD-BEARING the same way, and wider (spec 4.3 and the plan's SD3): every reader of this
// list fails on a project without 0095 -- getVoiceProfile (every call, the Voice page), getVoiceProfileByPublicId
// and getVoiceProfileAnyStatusByPublicId (the website chat page and every chat turn), and upsertVoiceProfile's own
// two selects (every profile save, the demo seed, every e2e spec that seeds a profile).
export const PROFILE_COLS =
  "id, account_id, persona_name, greeting_en, greeting_es, facts, services, " +
  "languages, booking_enabled, after_hours, enabled, textback_enabled, textback_body, " +
  "textback_body_es, textback_body_es_basis, " +
  "public_id, concierge_enabled, concierge_form_id, forward_calls, disclosure, trade_module, business_hours";

export async function getPhoneNumberByE164(
  db: SupabaseClient, e164: string,
): Promise<PhoneNumberRow | null> {
  const { data, error } = await db.from("phone_numbers")
    .select(PHONE_COLS).eq("e164", e164).maybeSingle();
  if (error) throw new Error(`getPhoneNumberByE164 failed: ${error.message}`);
  return (data as PhoneNumberRow | null) ?? null;
}

/**
 * One number by its primary key, for a surface that has an id and needs the
 * account it currently sits on — the agency numbers inventory
 * (/dashboard/numbers), whose release write must scope
 * `setPhoneNumberStatus` to the CURRENT holder rather than to an account id
 * supplied by the browser.
 *
 * Deliberately not account-scoped: the whole point is that the caller does
 * not yet know which account holds the row. Every caller is agency-gated
 * before it gets here.
 */
export async function getPhoneNumberById(
  db: SupabaseClient, phoneNumberId: string,
): Promise<PhoneNumberRow | null> {
  const { data, error } = await db.from("phone_numbers")
    .select(PHONE_COLS).eq("id", phoneNumberId).maybeSingle();
  if (error) throw new Error(`getPhoneNumberById failed: ${error.message}`);
  return (data as PhoneNumberRow | null) ?? null;
}

export async function assignPhoneNumber(
  db: SupabaseClient, accountId: string,
  input: { e164: string; telnyxId?: string; status?: PhoneNumberStatus },
  actorId: string, actorType: ActorType = "user",
): Promise<PhoneNumberRow> {
  const { data, error } = await db.from("phone_numbers")
    .insert({
      account_id: accountId, e164: input.e164,
      telnyx_id: input.telnyxId ?? null, status: input.status ?? "provisioned",
    })
    .select(PHONE_COLS).single();
  if (error || !data) throw new Error(`assignPhoneNumber failed: ${error?.message}`);
  await emit(db, accountId, "phone_number.assigned", actorId,
    { phoneNumberId: (data as PhoneNumberRow).id, e164: input.e164 }, actorType);
  return data as PhoneNumberRow;
}

export async function setPhoneNumberStatus(
  db: SupabaseClient, accountId: string, phoneNumberId: string,
  status: PhoneNumberStatus, actorId: string, actorType: ActorType = "user",
): Promise<void> {
  const { data, error } = await db.from("phone_numbers")
    .update({ status, updated_at: new Date().toISOString() })
    .eq("id", phoneNumberId).eq("account_id", accountId).select("id");
  if (error) throw new Error(`setPhoneNumberStatus failed: ${error.message}`);
  // PostgREST returns no error AND no rows for an update matching nothing —
  // the setBranding lesson. A wrong id/account must be loud.
  if (!data || data.length === 0) throw new Error("setPhoneNumberStatus matched no row");
  await emit(db, accountId, "phone_number.status_changed", actorId, { phoneNumberId, status }, actorType);
}

/**
 * Records Telnyx's own id for a number.
 *
 * The handle the platform never had. `telnyx_id` has been an optional field
 * an operator could type on the Voice page and, in practice, never did — it
 * was null for every number in production on 2026-09-16 — so nothing here
 * could address a number at the carrier even to ask where its calls go.
 * The routing repair learns the id from Telnyx's own listing and writes it
 * back here, so the next read already has it.
 *
 * Account-scoped like `setPhoneNumberStatus`, and loud on no match for the
 * same reason (the setBranding lesson): PostgREST reports an UPDATE that
 * matched nothing as a success, and a silently-skipped write here would leave
 * the platform claiming a handle it does not hold.
 */
export async function setPhoneNumberTelnyxId(
  db: SupabaseClient, accountId: string, phoneNumberId: string,
  telnyxId: string, actorId: string, actorType: ActorType = "user",
): Promise<void> {
  const { data, error } = await db.from("phone_numbers")
    .update({ telnyx_id: telnyxId, updated_at: new Date().toISOString() })
    .eq("id", phoneNumberId).eq("account_id", accountId).select("id");
  if (error) throw new Error(`setPhoneNumberTelnyxId failed: ${error.message}`);
  if (!data || data.length === 0) throw new Error("setPhoneNumberTelnyxId matched no row");
  await emit(db, accountId, "phone_number.carrier_linked", actorId, { phoneNumberId, telnyxId }, actorType);
}

export async function getVoiceProfile(
  db: SupabaseClient, accountId: string,
): Promise<VoiceProfileRow | null> {
  const { data, error } = await db.from("voice_profiles")
    .select(PROFILE_COLS).eq("account_id", accountId).maybeSingle();
  if (error) throw new Error(`getVoiceProfile failed: ${error.message}`);
  return (data as VoiceProfileRow | null) ?? null;
}

export async function upsertVoiceProfile(
  db: SupabaseClient, accountId: string, patch: VoiceProfilePatch, actorId: string, actorType: ActorType = "user",
): Promise<VoiceProfileRow> {
  // The type already omits it; this catches a patch built from a wider
  // object (a spread row, a parsed form) that the type cannot see. Refused,
  // not stripped: silently dropping it would hide the caller's bug.
  if (Object.prototype.hasOwnProperty.call(patch, "forward_calls")) {
    throw new Error("upsertVoiceProfile cannot write forward_calls; use setForwardCalls");
  }
  if (Object.prototype.hasOwnProperty.call(patch, "business_hours")) {
    throw new Error("upsertVoiceProfile cannot write business_hours; use saveVoiceKnowledge");
  }
  const existing = await getVoiceProfile(db, accountId);
  if (!existing) {
    const { data, error } = await db.from("voice_profiles")
      .insert({ account_id: accountId, ...patch })
      .select(PROFILE_COLS).single();
    if (error || !data) throw new Error(`upsertVoiceProfile insert failed: ${error?.message}`);
    await emit(db, accountId, "voice_profile.updated", actorId, { fields: Object.keys(patch) }, actorType);
    return data as unknown as VoiceProfileRow;
  }
  const { data, error } = await db.from("voice_profiles")
    .update({ ...patch, updated_at: new Date().toISOString() })
    .eq("account_id", accountId).select(PROFILE_COLS).single();
  if (error || !data) throw new Error(`upsertVoiceProfile update failed: ${error?.message}`);
  await emit(db, accountId, "voice_profile.updated", actorId, { fields: Object.keys(patch) }, actorType);
  return data as unknown as VoiceProfileRow;
}

/**
 * Takes an account live: enables its voice profile and sets `phoneNumberId`
 * live, in ONE transaction (0063, D-043). It records the same two events, in
 * the same order, that `upsertVoiceProfile(..., { enabled: true })` and
 * `setPhoneNumberStatus(..., "live")` did when goLiveAction called them one
 * after the other, as actor type `user`.
 *
 * Why one call: as two writes, a failure after the first left the profile on
 * and the number still `testing`. The incoming route answers a `testing`
 * number once the profile is enabled, so callers reached the receptionist
 * while text-back had no live number and Setup still read "To do". Now
 * either everything lands or nothing does.
 *
 * The database refuses, writing nothing, and this throws its message: no
 * actor, another active number on the account, no voice profile, or a number
 * that is not on this account or was released. Call it with `serviceDb()`
 * behind the app's agency check: only `service_role` may execute `go_live`.
 */
export async function goLive(
  db: SupabaseClient, accountId: string, phoneNumberId: string, actorId: string,
): Promise<void> {
  const { error } = await db.rpc("go_live", {
    p_account_id: accountId, p_phone_number_id: phoneNumberId, p_actor_id: actorId,
  });
  if (error) throw new Error(`goLive failed: ${error.message}`);
}

/**
 * The per-account call forward (0058; spec 2026-10-01-operational-floor,
 * section 3). `on` sends this account's callers straight to
 * `accounts.transfer_phone` instead of to the receptionist; there is no second
 * number. The TeXML route decides what happens with no transfer number set
 * (the receptionist answers), and the deployment-wide `VOICE_FORWARD_TO` still
 * wins over both.
 *
 * The ONLY writer of `voice_profiles.forward_calls` (`VoiceProfilePatch`
 * omits it). Call it with `serviceDb()` behind the app's agency check:
 * `authenticated` has no UPDATE on voice_profiles (0019/0020), so a user
 * client is refused by the database, and that absence is the control.
 *
 * Every change records `voice.forward_changed` with `{ forwardCalls }` and the
 * actor, so the account's history shows who took the phones back and when.
 * The write comes first and the event only after it succeeded; an account with
 * no `voice_profiles` row throws, naming the account, and records nothing
 * (PostgREST reports an UPDATE matching no row as success with no rows, the
 * setBranding lesson).
 */
export async function setForwardCalls(
  db: SupabaseClient, accountId: string, on: boolean, actorId: string,
  actorType: "user" | "system" = "user",
): Promise<void> {
  // `undefined` would serialise away, update only updated_at, and still record
  // an event claiming a change.
  if (typeof on !== "boolean") throw new Error("setForwardCalls: on must be true or false");
  const { data, error } = await db.from("voice_profiles")
    .update({ forward_calls: on, updated_at: new Date().toISOString() })
    .eq("account_id", accountId).select("id");
  if (error) throw new Error(`setForwardCalls failed: ${error.message}`);
  if (!data || data.length === 0) throw new Error(`setForwardCalls: no voice profile for account ${accountId}`);
  await emit(db, accountId, "voice.forward_changed", actorId, { forwardCalls: on }, actorType);
}

/**
 * `handoffToken` is OPTIONAL and every caller in the tree today omits it —
 * a call that never asks for a person carries none, which is every call this
 * product has recorded so far. When present it is the credential a LATER,
 * separate request uses to find this row again (see `getCallByHandoffToken`),
 * and `calls_handoff_token_unique` (0037) refuses a second row claiming the
 * same one: two calls sharing a token means transferring the wrong caller,
 * to a real human, with no error and no symptom.
 *
 * Minting it here rather than at the moment the caller asks is deliberate.
 * The ask happens mid-call, inside a socket handler where an extra round trip
 * costs the caller silence; the token has no meaning until it is used, so
 * writing it with the row that already has to be written is free.
 * `handoff_requested_at` stays null until `markHandoffRequested` — the token
 * says WHICH call, the timestamp says the caller actually asked.
 *
 * THE COLUMN IS NAMED ONLY WHEN THERE IS A TOKEN, rather than written as an
 * explicit `handoff_token: null` the way `finishCallRow` writes its optional
 * ids. That is a deployment-ordering decision, not a style one, and it is the
 * only place in this package that needs it: a push to `main` deploys
 * production, migrations are applied out of band, and this is the ONE function
 * on the live call path. PostgREST rejects an insert naming a column it does
 * not know about, outright — so naming `handoff_token` unconditionally would
 * fail EVERY insert here in the window between the deploy and the migration.
 *
 * The damage is not a dropped call. `api/voice/incoming/route.ts` (step 10)
 * fail-opens this call on purpose — a DB blip must not turn away a caller —
 * so every one of those calls would be answered normally while recording no
 * row at all: no transcript, no outcome, no duration, no summary, no CRM
 * trail, and nothing for the daily caps to count. A silent hole in the
 * record for the length of the window, which is precisely the failure this
 * product is least able to see. Omitting the column confines that window to
 * handoff calls, of which there are none until the route that mints tokens
 * ships. Post-migration the two forms are identical: the column's default is
 * NULL.
 *
 * This comment is the only guard on that decision — no test can express
 * "before the migration" — so it has to be accurate.
 *
 * `disclosure` (0093, S-47a, D5) writes `disclosed` and `disclosure_setting`
 * together, and only when the profile was Trial or On: one object, so the two
 * can never be written apart (0093's `calls_disclosure_pair_check` refuses a
 * row that tries). Named only when given, the same deployment-ordering reason
 * as the token: an Off account's insert is byte-identical to before, and 0093
 * goes to both projects before the build that sends it.
 *
 * `tradeModule` (0094, S-47b) writes `trade_module` and `trade_module_version` together, as one object, from
 * the same profile read that built the call's prompt; 0094's pair CHECK refuses a row that splits them. Named
 * only when given, for the same deployment-ordering reason as the token and the disclosure stamp.
 *
 * `knowledgeVersion` (0095, S-47c) is the snapshot this call's prompt was built from (`ensure_knowledge_snapshot`
 * at call start). Named only when given, for the same deployment-ordering reason as the token, the disclosure and
 * the trade-module stamps; 0095's composite key refuses a version this account does not hold.
 *
 * `businessStatus` (0097, S-47d) is the switch's code this call started under (what the receptionist was told:
 * open, closed today, running late by how much, storm, or a closed day). Named only when given, for the same
 * deployment-ordering reason as the token and the other stamps; 0097's `calls_business_status_check` refuses any
 * other code.
 *
 * `ownerLineUserId` (0115, F-032) marks an owner-line call: the person on the business's team it was for. Named only
 * when given. Every customer counter below excludes such a row (caps, answered, starts); the Calls list keeps it.
 */
export async function startCallRow(
  db: SupabaseClient, accountId: string,
  input: {
    phoneNumberId: string; callerE164: string | null; handoffToken?: string;
    disclosure?: { disclosed: boolean; setting: "trial" | "on" };
    tradeModule?: { module: TradeModuleSetting; version: number };
    knowledgeVersion?: number;
    businessStatus?: BusinessStatusCode;
    ownerLineUserId?: string;
  },
): Promise<{ id: string }> {
  const { data, error } = await db.from("calls")
    .insert({
      account_id: accountId, phone_number_id: input.phoneNumberId, caller_e164: input.callerE164,
      ...(input.handoffToken === undefined ? {} : { handoff_token: input.handoffToken }),
      ...(input.disclosure === undefined
        ? {}
        : { disclosed: input.disclosure.disclosed, disclosure_setting: input.disclosure.setting }),
      ...(input.tradeModule === undefined
        ? {}
        : { trade_module: input.tradeModule.module, trade_module_version: input.tradeModule.version }),
      ...(input.knowledgeVersion === undefined ? {} : { knowledge_version: input.knowledgeVersion }),
      ...(input.businessStatus === undefined ? {} : { business_status: input.businessStatus }),
      ...(input.ownerLineUserId === undefined ? {} : { owner_line_user_id: input.ownerLineUserId }),
    })
    .select("id").single();
  if (error || !data) throw new Error(`startCallRow failed: ${error?.message}`);
  return { id: (data as { id: string }).id };
}

/** S-47a's results card: one half of the TRIAL calls (D5). `counted` = finished, stamped 'trial', not spam.
 *  `abandoned` ("Hung up early") excludes calls that asked for a person; `askedPerson` counts them (D6). */
export type DisclosureHalf = { counted: number; booked: number; abandoned: number; askedPerson: number };
export type DisclosureResults = { said: DisclosureHalf; didnt: DisclosureHalf; notCounted: number };

/**
 * The agency's results card on the Voice page (spec §5.3). Head counts, never a row fetch: PostgREST caps
 * a select at its max-rows, which would silently cut a long trial short. A finished call is one with
 * `ended_at` set (finishCallRow): `outcome` defaults to 'abandoned' at insert (0019), so an unfinished
 * call would otherwise read as hung up. Only `disclosure_setting = 'trial'` calls are compared (D5); an
 * On call is outside the trial and goes to `notCounted`. A handed-off call classifies 'abandoned' at
 * socket close, so "hung up early" requires `handoff_requested_at is null` (D6). A null count is a
 * failure, never zero (memory "Head-count null").
 */
export async function getDisclosureResults(db: SupabaseClient, accountId: string): Promise<DisclosureResults> {
  const finished = () => db.from("calls").select("id", { count: "exact", head: true })
    .eq("account_id", accountId).not("ended_at", "is", null);
  async function n(label: string, q: PromiseLike<{ count: number | null; error: { message: string } | null }>): Promise<number> {
    const { count, error } = await q;
    if (error) throw new Error(`getDisclosureResults ${label} failed: ${error.message}`);
    if (count === null) throw new Error(`getDisclosureResults ${label}: no count returned`);
    return count;
  }
  async function half(disclosed: boolean, label: string): Promise<DisclosureHalf> {
    const trialHalf = () => finished().eq("disclosure_setting", "trial").eq("disclosed", disclosed).neq("outcome", "spam");
    const [counted, booked, abandoned, askedPerson] = await Promise.all([
      n(`${label}.counted`, trialHalf()),
      n(`${label}.booked`, trialHalf().eq("outcome", "booked")),
      n(`${label}.abandoned`, trialHalf().eq("outcome", "abandoned").is("handoff_requested_at", null)),
      n(`${label}.askedPerson`, trialHalf().not("handoff_requested_at", "is", null)),
    ]);
    return { counted, booked, abandoned, askedPerson };
  }
  const [said, didnt, notCounted] = await Promise.all([
    half(true, "said"), half(false, "didnt"),
    n("notCounted", finished().or("disclosure_setting.is.null,disclosure_setting.eq.on,outcome.eq.spam")),
  ]);
  return { said, didnt, notCounted };
}

/**
 * Stamps the moment a caller asked to speak to a person (0037's
 * `calls.handoff_requested_at`).
 *
 * Separate from the token on purpose: the token is minted at the start of
 * every call that might need one, so its presence proves nothing about what
 * the caller wanted. This timestamp is the only durable trace that a handoff
 * was ATTEMPTED — without it, a handoff whose dial then failed is
 * indistinguishable from one that never happened.
 *
 * Account-scoped and loud on a zero-row match, the `setPhoneNumberStatus`
 * shape: PostgREST returns no error AND no rows for an update matching
 * nothing, so a wrong id would otherwise read as a successful stamp.
 *
 * `language` (F-010) is the language the caller had been speaking when they
 * asked — the one the handoff sentence is said in — written to the existing
 * `calls.language` in this SAME update, so it costs the live call no extra
 * round trip. The result route reads it back (`getCallByHandoffToken`) to
 * say "nobody could answer" in that language after the socket and its
 * transcript are gone. `finishCallRow` writes the column again at hangup
 * from the whole transcript, by the same rule, so the two only differ if the
 * few words said after the ask tip the balance.
 */
export async function markHandoffRequested(
  db: SupabaseClient, accountId: string, callRowId: string, language: "en" | "es",
): Promise<void> {
  const { data, error } = await db.from("calls")
    .update({ handoff_requested_at: new Date().toISOString(), language })
    .eq("id", callRowId).eq("account_id", accountId).select("id");
  if (error) throw new Error(`markHandoffRequested failed: ${error.message}`);
  if (!data || data.length === 0) throw new Error("markHandoffRequested matched no row");
}

/**
 * Finds a call by its handoff token — and is DELIBERATELY NOT ACCOUNT-SCOPED,
 * which is the one thing about it worth reading twice.
 *
 * Every other reader in this file takes an `accountId` and pins it with
 * `.eq("account_id", …)`. This one cannot: its caller is the handoff route,
 * arriving as a separate request with no session, no signed-in user and no
 * account id in hand. The TOKEN IS THE CREDENTIAL — it is unguessable, it is
 * unique across the project (`calls_handoff_token_unique`, 0037), and holding
 * it is the entire proof of authorisation.
 *
 * That is exactly why it RETURNS `account_id`: the caller has no tenancy until
 * this function gives it one, and every read it makes afterwards must be
 * scoped by the account this token resolved to. A caller that discards it and
 * queries unscoped has thrown away the only tenancy this path has.
 *
 * An unknown token returns null rather than throwing — a route must be able to
 * tell "no such handoff" (a stale link, a token from a call already cleaned
 * up) from a database that is broken, and they need different answers.
 *
 * `phone_number_id` comes back for the handoff route's caller id: the business
 * must see THE NUMBER THIS CALLER DIALLED on its handset, and an account that
 * owns two live numbers cannot get that from its number list — only the call
 * row knows which one rang. `not null` since 0019, so it is always a string.
 *
 * `outcome` comes back so the RESULT route can decide precedence — whether
 * stamping `transferred` is an upgrade of what the row already says or a
 * downgrade of it — without a second read. It used to call `getCall` for
 * exactly that one enum, and `getCall` selects `CALL_DETAIL_COLS`: a whole
 * JSONB transcript and the summary, dragged across the wire to compare one
 * short string, on a call whose far end has already hung up.
 *
 * `caller_e164` and `contact_id` come back for the FAILED branch, which has
 * to text a caller the transfer never reached. Two scalars, deliberately not
 * a second `getCall`: the whole point of the paragraph above is that this
 * route must not drag a JSONB transcript across the wire, and adding one
 * would undo it. `contact_id` is almost always null on a handed-off call —
 * `finishCall` resolves a contact inside the text-back branch it skipped —
 * but when it is set, reusing it is what stops a second "Caller" record
 * appearing beside the first.
 *
 * `language` comes back for the same branch (F-010): the "nobody could
 * answer" line and the text-back after it answer in the language the
 * handoff sentence was said in, which `markHandoffRequested` stamped. One
 * more scalar in the same select, for the same reason as the two above.
 *
 * ONE TRADE, stated rather than hidden: the old shape re-read the outcome
 * AFTER that route's recency gate, so its value was a few milliseconds
 * fresher than this one, which is read at the top. Both are equally racy
 * against a `finishCall` landing in between — neither takes a lock, and there
 * is no read that a concurrent write cannot invalidate a moment later — and
 * the precedence rule makes a lost race a no-op either way: the set of
 * outcomes that outrank `transferred` is exactly the set a late `finishCall`
 * could write, so the worst case is a row that keeps the value `finishCall`
 * gave it, which is what losing the race is supposed to mean. `outcome` is
 * `not null default 'abandoned'` (0019), so it is always a string; typed as
 * `string` rather than `CallOutcome` on purpose, because a value outside the
 * six must be readable here in order to be treated as upgradable.
 */
export async function getCallByHandoffToken(
  db: SupabaseClient, token: string,
): Promise<{
  id: string; account_id: string; phone_number_id: string;
  handoff_requested_at: string | null; outcome: string;
  caller_e164: string | null; contact_id: string | null;
  language: "en" | "es";
} | null> {
  const { data, error } = await db.from("calls")
    .select("id, account_id, phone_number_id, handoff_requested_at, outcome, caller_e164, contact_id, language")
    .eq("handoff_token", token).maybeSingle();
  if (error) throw new Error(`getCallByHandoffToken failed: ${error.message}`);
  return (data as {
    id: string; account_id: string; phone_number_id: string;
    handoff_requested_at: string | null; outcome: string;
    caller_e164: string | null; contact_id: string | null;
    language: "en" | "es";
  } | null) ?? null;
}

/**
 * Sets a call's outcome on its own, without the rest of `FinishCallPatch`.
 *
 * `finishCallRow` writes the outcome ALONGSIDE the transcript, duration, turn
 * count and summary, because at socket close all of those are known together.
 * A handoff is the case where they are not: the row is already finished (the
 * socket closed, classified `abandoned` — the caller did leave, as far as the
 * socket can tell) and only the outcome turns out to have been wrong. Reusing
 * `finishCallRow` for that would mean re-supplying a transcript and a duration
 * this caller does not have, and overwriting the real ones with invented ones.
 *
 * Account-scoped and loud on a zero-row match, for the same reason as every
 * other writer here.
 */
export async function setCallOutcome(
  db: SupabaseClient, accountId: string, callRowId: string, outcome: CallOutcome,
): Promise<void> {
  const { data, error } = await db.from("calls")
    .update({ outcome })
    .eq("id", callRowId).eq("account_id", accountId).select("id");
  if (error) throw new Error(`setCallOutcome failed: ${error.message}`);
  if (!data || data.length === 0) throw new Error("setCallOutcome matched no row");
}

/**
 * The TypeScript twin of 0114's `calls_transfer_failed_reason_check`: `no_answer` is the second dial
 * ringing and nobody picking up (the handoff-result route's "reached nobody" branch), `refused` is
 * the caller asking but never being dialled at all (the handoff route's own refusal branches -- too
 * old to act on, or no usable transfer number).
 */
export type TransferFailedReason = "no_answer" | "refused";

/**
 * Records that a caller who asked for a person reached nobody (F-077 part 1, round 2; spec section
 * 10; migration 0114's `calls.transfer_failed_at`/`transfer_failed_reason`). Called by the handoff
 * routes, not by the queue, which only ever READS this stamp -- it is the thing the queue's own
 * predicate (`failedTransfers`, work-queue.ts) is keyed on, so a call still being handled or whose
 * transfer SUCCEEDED never gets one.
 *
 * Compare-and-swap on `transfer_failed_at is null`, so a call already marked failed is never
 * re-stamped with a different reason by a retry or a race between the two routes. Returns false, not
 * a throw, on no match -- unlike `setTransferFollowedUp` below, whose caller (a person on the queue)
 * can only ever be looking at a row the queue already showed, "already recorded" here is the ordinary
 * outcome of two routes that may legitimately race or retry themselves, not a bug to raise loudly
 * about. Account-scoped. No emit(): no write on `calls` emits an event anywhere in this codebase
 * today.
 *
 * R4 (fix round, voice r2): `.neq("outcome", "transferred")` -- belt-and-braces against a race
 * between the two handoff routes (one route's `refused`/`no_answer` stamp landing just after the
 * OTHER leg's own `transferred` write): a call the queue would show as a real transfer must never
 * also pick up a failed-transfer stamp, however that race resolves. `failedTransfers` (work-queue.ts)
 * carries the same exclusion on its own read, as a second, independent layer.
 */
export async function markTransferFailed(
  db: SupabaseClient, accountId: string, callId: string, reason: TransferFailedReason, at: Date,
): Promise<boolean> {
  const { data, error } = await db.from("calls")
    .update({ transfer_failed_at: at.toISOString(), transfer_failed_reason: reason })
    .eq("id", callId).eq("account_id", accountId).is("transfer_failed_at", null)
    .neq("outcome", "transferred")
    .select("id");
  if (error) throw new Error(`markTransferFailed failed: ${error.message}`);
  return (data ?? []).length > 0;
}

/**
 * Marks a failed transfer handled (F-077 part 1: a caller who asked for a person and never reached
 * one, To do queue). Round 2 (review M1): requires `transfer_failed_at is not null` -- the EXACT
 * column the queue's own predicate reads, so this can never stamp a call the queue never showed.
 * Compare-and-swap on `transfer_followup_at is null`, recording `by` in the paired
 * `transfer_followup_by` column (0114's `calls_transfer_followup_pair`). Returns false, not a throw,
 * on no match (review M3: made consistent with `stampAiActAccepted`'s own shape below) -- throws only
 * on a database error.
 */
export async function setTransferFollowedUp(
  db: SupabaseClient, accountId: string, callId: string, by: string, at: Date,
): Promise<boolean> {
  const { data, error } = await db.from("calls")
    .update({ transfer_followup_at: at.toISOString(), transfer_followup_by: by })
    .eq("id", callId).eq("account_id", accountId)
    .not("transfer_failed_at", "is", null).is("transfer_followup_at", null)
    .select("id");
  if (error) throw new Error(`setTransferFollowedUp failed: ${error.message}`);
  return (data ?? []).length > 0;
}

/**
 * Undo of setTransferFollowedUp. Round 2 (review M3): takes `by` and requires BOTH the same person
 * AND the exact instant written -- the same shape as `unstampAiActAccepted` (ai-acts.ts) -- so a
 * second "Called back" by someone else, or a stale Undo racing a later one, is never silently
 * clobbered. Returns false, not a throw, when stale: an Undo toast's own failure path already
 * handles a false result.
 */
export async function clearTransferFollowup(
  db: SupabaseClient, accountId: string, callId: string, by: string, at: Date,
): Promise<boolean> {
  const { data, error } = await db.from("calls")
    .update({ transfer_followup_at: null, transfer_followup_by: null })
    .eq("id", callId).eq("account_id", accountId)
    .eq("transfer_followup_by", by).eq("transfer_followup_at", at.toISOString())
    .select("id");
  if (error) throw new Error(`clearTransferFollowup failed: ${error.message}`);
  return (data ?? []).length > 0;
}

/**
 * Records what the carrier's answering-machine detection thought picked up
 * the transferred leg (Telnyx's `AnsweredBy`).
 *
 * OBSERVATION ONLY as of 0038. Nothing reads this column: not the outcome
 * stamp, not the text-back gate, not the summary. It exists so that a week of
 * real calls can say whether the detection is trustworthy BEFORE anything is
 * allowed to act on it — because the failure that matters is a false
 * `machine`, which would record a real conversation as a failed transfer and
 * text a caller "Sorry we missed you just now" minutes after they spoke to a
 * person. That is the sharpest failure this product has, and it is not one to
 * take on trust.
 *
 * STORED RAW, never normalised or mapped. The values are the carrier's to
 * choose, the column has no CHECK for that reason (0038), and a value we did
 * not anticipate is exactly the observation worth having.
 *
 * Account-scoped and LOUD on no match, the `setBranding` lesson: PostgREST
 * reports an UPDATE that matched nothing as a success, and this write's only
 * reader is a human comparing it against what really happened — a silently
 * skipped row would quietly shrink the sample the decision gets made on.
 */
export async function setTransferAnsweredBy(
  db: SupabaseClient, accountId: string, callRowId: string, answeredBy: string,
): Promise<void> {
  const { data, error } = await db.from("calls")
    .update({ transfer_answered_by: answeredBy })
    .eq("id", callRowId).eq("account_id", accountId).select("id");
  if (error) throw new Error(`setTransferAnsweredBy failed: ${error.message}`);
  if (!data || data.length === 0) throw new Error("setTransferAnsweredBy matched no row");
}

/**
 * Deletes an unfinished call row — the accept-failure cleanup path in
 * `/api/voice/incoming`: `startCallRow` fail-opens the call through even
 * when the row write fails, but the reverse (a row exists, then the OpenAI
 * accept call fails) must not leave that row behind. An unaccepted call was
 * never actually answered, so its row must not litter the dashboard or
 * count against the tenant's daily caps (`countCallsSince`/
 * `countCallsByCallerSince` count every row regardless of outcome).
 *
 * Deliberately does NOT throw on a zero-row match, unlike `finishCallRow`/
 * `setPhoneNumberStatus` above — those guard against a wrong id silently
 * no-op'ing on a real bug, but this cleanup path must be idempotent: a
 * retry, a race with another cleanup attempt, or a call row that never got
 * written in the first place (`startCallRow` itself failed, fail-open) all
 * mean "nothing to delete", which is success here, not an error.
 */
export async function deleteCallRow(
  db: SupabaseClient, accountId: string, callId: string,
): Promise<void> {
  const { error } = await db.from("calls").delete().eq("id", callId).eq("account_id", accountId);
  if (error) throw new Error(`deleteCallRow failed: ${error.message}`);
}

export async function finishCallRow(
  db: SupabaseClient, accountId: string, callId: string, patch: FinishCallPatch,
): Promise<void> {
  const { data, error } = await db.from("calls")
    .update({
      outcome: patch.outcome, ended_at: patch.endedAt.toISOString(),
      duration_secs: patch.durationSecs, turn_count: patch.turnCount,
      transcript: patch.transcript, summary: patch.summary, language: patch.language,
      contact_id: patch.contactId ?? null, conversation_id: patch.conversationId ?? null,
      booking_id: patch.bookingId ?? null,
    })
    .eq("id", callId).eq("account_id", accountId).select("id");
  if (error) throw new Error(`finishCallRow failed: ${error.message}`);
  if (!data || data.length === 0) throw new Error("finishCallRow matched no row");
}

/**
 * The call card (0064): why they called, the number to call back, and the
 * caller's own words. Each field is null when the call did not yield it.
 *
 * Written by its OWN update, never as part of `finishCallRow`'s: the call row
 * is the record every screen and the bill read, and nothing about a card may
 * be able to cost the call that row (a missing column on a database the
 * migration has not reached yet, a bad value, anything). `finishCall` calls
 * this in its tail, inside its own try/catch.
 */
export type CallCard = {
  reason: string | null;
  /** As the caller said it, or the caller ID — never re-parsed (0064). */
  callbackNumber: string | null;
  /** One caller turn, verbatim from the transcript. */
  callerWords: string | null;
};

export async function setCallCard(
  db: SupabaseClient, accountId: string, callId: string, card: CallCard,
): Promise<void> {
  const { data, error } = await db.from("calls")
    .update({ reason: card.reason, callback_number: card.callbackNumber, caller_words: card.callerWords })
    .eq("id", callId).eq("account_id", accountId).select("id");
  if (error) throw new Error(`setCallCard failed: ${error.message}`);
  if (!data || data.length === 0) throw new Error("setCallCard matched no row");
}

/**
 * The card of ONE call of this account; null when the call is not this
 * account's (or does not exist). A call with no card written reads as a card
 * of three nulls, so a page can tell "no such call" from "nothing to show".
 *
 * A read of its own rather than three more columns on `getCall`'s select:
 * the call detail page must render the call even if this read fails.
 */
export async function getCallCard(
  db: SupabaseClient, accountId: string, callId: string,
): Promise<CallCard | null> {
  const { data, error } = await db.from("calls")
    .select("reason, callback_number, caller_words")
    .eq("account_id", accountId).eq("id", callId).maybeSingle();
  if (error) throw new Error(`getCallCard failed: ${error.message}`);
  if (!data) return null;
  const row = data as { reason: string | null; callback_number: string | null; caller_words: string | null };
  return { reason: row.reason, callbackNumber: row.callback_number, callerWords: row.caller_words };
}

/**
 * Why each of these calls happened, for the calls list: ONE read for the
 * page, keyed by call id, holding only calls of this account that have a
 * reason. No ids, no read.
 */
export async function listCallReasons(
  db: SupabaseClient, accountId: string, callIds: readonly string[],
): Promise<Map<string, string>> {
  if (callIds.length === 0) return new Map();
  const { data, error } = await db.from("calls")
    .select("id, reason")
    .eq("account_id", accountId).in("id", [...callIds]).not("reason", "is", null);
  if (error) throw new Error(`listCallReasons failed: ${error.message}`);
  return new Map(((data ?? []) as { id: string; reason: string }[]).map((r) => [r.id, r.reason]));
}

/**
 * The callback To do a call leaves when the caller wants a person to call
 * them back (0064): one per call, enforced by `tasks_call_once`, linked to
 * the call by `tasks.call_id` (which is also what shows it as Sofía's).
 *
 * `finishCall` runs once per call, so a second attempt is not a path the
 * product takes; if one ever arrives it finds the first To do and returns it
 * (`created: false`), writing and emitting nothing. Any other error throws —
 * the caller (`finishCall`'s own leg) catches and logs it.
 *
 * Mirrors `ensureConsentTask` (activities.ts), the other To do the system
 * writes for a person.
 */
export async function ensureCallbackTask(
  db: SupabaseClient, accountId: string,
  input: { callId: string; contactId: string | null; title: string; dueAt: string },
  actorId: string, actorType: ActorType = "ai",
): Promise<{ id: string; created: boolean }> {
  const { data, error } = await db.from("tasks")
    .insert({
      account_id: accountId, contact_id: input.contactId, title: input.title,
      call_id: input.callId, due_at: input.dueAt,
    })
    .select("id").single();
  if (!error && data) {
    const id = (data as { id: string }).id;
    // The To do is written; its activity event is a convenience. A failed
    // emit must not read as a failed To do in finishCall's log (it would
    // send someone looking for a row that exists), so it is logged as what
    // it is and the To do is returned.
    try {
      await emit(db, accountId, "task.created", actorId,
        { taskId: id, contactId: input.contactId, callId: input.callId }, actorType);
    } catch (e) {
      console.error(`ensureCallbackTask: To do ${id} written, but its task.created emit failed: ${String(e)}`);
    }
    return { id, created: true };
  }
  if (error?.code !== "23505") throw new Error(`ensureCallbackTask failed: ${error?.message ?? "no row"}`);
  const { data: found, error: readErr } = await db.from("tasks")
    .select("id").eq("account_id", accountId).eq("call_id", input.callId).maybeSingle();
  if (readErr || !found) {
    throw new Error(`ensureCallbackTask: already there but unreadable: ${readErr?.message ?? "no row"}`);
  }
  return { id: (found as { id: string }).id, created: false };
}

/** S-47e (spec 4, 5.2): one contact on a number, as the identity check and the record picker read it. The raw
 *  stored email is never selected (spec E2, S3): only its key. */
export type NumberContactRow = {
  id: string; first_name: string | null; last_name: string | null; phone: string | null;
  email_key: string | null; holds_shared_number: boolean;
};

/** More than this many contacts on one number cannot be narrowed by name on a call (spec S6). */
export const CONTACTS_ON_NUMBER_LIMIT = 20;

/**
 * The phone_key values a stored phone that reads as this E.164 can carry (spec 4; plan P4): its own digits key
 * (phoneDigits folds a leading NANP 1), and for a Mexican number its ten national digits plus both the 52 and
 * 521 forms of them, because "+52 1 899 922 1234" reads as +528999221234 but keys 5218999221234. A superset on
 * purpose: isCallerIdNumber decides who is really on the number.
 */
export function phoneKeysOf(e164: string): string[] {
  const key = phoneDigits(e164);
  const ten = /^521(\d{10})$/.exec(key)?.[1] ?? /^52(\d{10})$/.exec(key)?.[1] ?? null;
  return ten === null ? [key] : [...new Set([key, ten, `52${ten}`, `521${ten}`])];
}

type RawNumberContactRow = NumberContactRow & { merged_into: string | null; archived_at?: string | null };

/** The six columns `NumberContactRow` promises; strips `merged_into` and anything else off a raw row so a
 *  kept-person substitution and a live row come back through exactly one shape (`voice.test.ts:1138` pins it). */
function toNumberContactRow(r: { id: string; first_name: string | null; last_name: string | null; phone: string | null; email_key: string | null; holds_shared_number: boolean }): NumberContactRow {
  return { id: r.id, first_name: r.first_name, last_name: r.last_name, phone: r.phone, email_key: r.email_key, holds_shared_number: r.holds_shared_number };
}

/**
 * Every contact of THIS account whose phone_key could be this number, oldest first, at most
 * CONTACTS_ON_NUMBER_LIMIT; `truncated` when more came back. Holding records come back flagged; the callers
 * treat them as nobody (spec 5.12.3). The rows are NOT yet filtered by isCallerIdNumber (the app does that,
 * spec S1). Throws on a read error: every caller fails closed or has a net (spec S5).
 *
 * 0106 (F-006, owner ruling D8): a merged-away record keeps its number, and a call or text from it reaches
 * the kept customer; a kept record and its own tombstone on one number are ONE person (isShared must not
 * read two). Every tombstone row the first read turns up is replaced by its kept person (one extra query,
 * batched for every tombstone at once), carrying the TOMBSTONE's own phone (the number that actually
 * matched, not the kept record's own number). `truncated` is decided from the raw read, before any
 * substitution: a merge never changes how many rows share a number. The live rows come first (in their own
 * oldest-first order), then the resolved tombstone rows, oldest tombstone first; a kept id already seen —
 * whether from its own live row or from an earlier tombstone pointing at it — is never repeated.
 *
 * `live: true` (F-046 follow-up, the Add job sheet's "Use Ana?" offer) also leaves out an archived person —
 * their own row, or the kept person a tombstone resolves to — because that offer can only book someone live.
 * Every other caller still hears an archived person on their number (a call or a text from them is theirs).
 */
export async function listContactsOnNumber(
  db: SupabaseClient, accountId: string, e164: string, opts: { live?: boolean } = {},
): Promise<{ rows: NumberContactRow[]; truncated: boolean }> {
  const archivedOut = (r: { archived_at?: string | null }) => opts.live === true && r.archived_at != null;
  const { data, error } = await db.from("contacts")
    .select("id, first_name, last_name, phone, email_key, holds_shared_number, merged_into, archived_at")
    .eq("account_id", accountId).in("phone_key", phoneKeysOf(e164))
    .order("created_at", { ascending: true }).order("id", { ascending: true })
    .limit(CONTACTS_ON_NUMBER_LIMIT + 1);
  if (error) throw new Error(`listContactsOnNumber failed: ${error.message}`);
  const all = (data ?? []) as RawNumberContactRow[];
  const truncated = all.length > CONTACTS_ON_NUMBER_LIMIT;
  const limited = all.slice(0, CONTACTS_ON_NUMBER_LIMIT);

  const keptIds = [...new Set(limited.filter((r) => r.merged_into !== null).map((r) => r.merged_into as string))];
  const keptById = new Map<string, NumberContactRow>();
  if (keptIds.length > 0) {
    const { data: keptData, error: keptError } = await db.from("contacts")
      .select("id, first_name, last_name, phone, email_key, holds_shared_number, archived_at")
      .eq("account_id", accountId).in("id", keptIds).is("merged_into", null);
    if (keptError) throw new Error(`listContactsOnNumber failed: ${keptError.message}`);
    for (const row of (keptData ?? []) as (NumberContactRow & { archived_at?: string | null })[]) {
      if (!archivedOut(row)) keptById.set(row.id, toNumberContactRow(row));
    }
  }

  const seen = new Set<string>();
  const rows: NumberContactRow[] = [];
  for (const r of limited) {
    if (r.merged_into === null) {
      if (seen.has(r.id) || archivedOut(r)) continue;
      seen.add(r.id);
      rows.push(toNumberContactRow(r));
    }
  }
  for (const r of limited) {
    if (r.merged_into !== null) {
      const kept = keptById.get(r.merged_into);
      if (!kept || seen.has(kept.id)) continue;
      seen.add(kept.id);
      rows.push({ ...kept, phone: r.phone });
    }
  }
  return { rows, truncated };
}

/** The soonest booked, future booking of ONE contact on this account (spec S17), or null. Throws on error. */
export async function findUpcomingBookingForContact(
  db: SupabaseClient, accountId: string, contactId: string, nowIso: string,
): Promise<{ bookingId: string; startsAt: string } | null> {
  const { data, error } = await db.from("bookings")
    .select("id, starts_at").eq("account_id", accountId).eq("contact_id", contactId)
    .eq("status", "booked").gt("starts_at", nowIso)
    .order("starts_at", { ascending: true }).limit(1);
  if (error) throw new Error(`findUpcomingBookingForContact failed: ${error.message}`);
  const row = (data ?? [])[0] as { id: string; starts_at: string } | undefined;
  return row ? { bookingId: row.id, startsAt: row.starts_at } : null;
}

/**
 * Thrown when the number's holding record can be neither found nor made: a 23505 on
 * contacts_one_holding_per_number followed by a read that finds no row (it was deleted in between). A retry
 * recovers, so the inbound route treats it as FilingFailed (503, Telnyx retries; plan P23); the text-back sends
 * nothing. Its message names no number.
 */
export class HoldingContactUnavailable extends Error {
  constructor(accountId: string) {
    super(`the shared number's holding record could not be read or made (account ${accountId})`);
    this.name = "HoldingContactUnavailable";
  }
}

/** Who made a shared number's holding record: a call Sofía took, or a text the customer sent. */
export type HoldingWriter = "voice" | "sms";
const HOLDING_WRITERS: Record<HoldingWriter, { source: string; actorId: string; actorType: ActorType }> = {
  voice: { source: "voice", actorId: "voice", actorType: "ai" },
  sms: { source: "sms", actorId: "sms-inbound", actorType: "system" },
};

/**
 * The ONE holding record of this account and number (0098, spec 5.12.2), made when there is none. Never through
 * createContact, whose phone match would return a household member. service_role only (0098's trigger stores
 * false for a signed-in insert). Keyed by the exact E.164 (0098's index and CHECK, plan P23). Two calls at once:
 * the loser's insert is 23505, and it reads again, once. No contact_created act is recorded (spec 5.12.1).
 * Throws on any other error; every caller has a net.
 *
 * The read is by the phone AS STORED (phoneFields), never the raw argument: a caller ID in the old Mexican
 * mobile form ("+5218999221234") is stored as "+528999221234", so a read by the raw text would miss the row it
 * made, and every later call would hit 23505, miss again and throw (a 503 Telnyx retries forever).
 *
 * `writer` is who made the record, so its provenance is true (DESIGN.md's closed author set): a call Sofía took
 * ("voice": source voice, author ai, the event by voice/ai), or a text the customer sent ("sms": source sms,
 * author customer, the event by the inbound SMS route's own system actor, as createContact records it there).
 * A record found again is never re-stamped by a later writer.
 */
export async function ensureHoldingContact(
  db: SupabaseClient, accountId: string, e164: string, writer: HoldingWriter,
): Promise<{ id: string; created: boolean }> {
  const by = HOLDING_WRITERS[writer];
  const author = contactAuthor(by.actorType, by.actorId);
  const fields = phoneFields(e164);
  const phone = fields.phone;
  if (phone === null) throw new Error("ensureHoldingContact: no phone");
  const find = async (): Promise<string | null> => {
    const { data, error } = await db.from("contacts").select("id")
      .eq("account_id", accountId).eq("phone", phone).eq("holds_shared_number", true).maybeSingle();
    if (error) throw new Error(`ensureHoldingContact read failed: ${error.message}`);
    return (data as { id: string } | null)?.id ?? null;
  };
  const existing = await find();
  if (existing) return { id: existing, created: false };
  // F-115: an INSERT always snapshots the audited columns (first_name, phone, source) under 0111,
  // so this service-client write needs the header too — reusing the SAME `author` already computed
  // above for this row's own creation-provenance columns.
  const { data, error } = await withAuthor(db.from("contacts").insert({
    account_id: accountId, first_name: "Caller", ...fields, source: by.source,
    holds_shared_number: true, author_kind: author.authorKind, author_id: author.authorId,
  }), author).select("id, holds_shared_number").single();
  if (error?.code === "23505") {
    const again = await find();
    if (again) return { id: again, created: false };
    throw new HoldingContactUnavailable(accountId);
  }
  if (error || !data) throw new Error(`ensureHoldingContact failed: ${error?.message ?? "no row"}`);
  const made = data as { id: string; holds_shared_number: boolean };
  // 0098's trigger stores false for a signed-in insert: the row is then an ordinary "Caller" contact, never the
  // number's holding record, and must not be handed back as one (service_role only, see above).
  if (made.holds_shared_number !== true) {
    throw new Error(`ensureHoldingContact: contact ${made.id} was stored without the holding mark (not the service client)`);
  }
  const id = made.id;
  try {
    await emit(db, accountId, "contact.created", by.actorId, { contactId: id, holding: true }, by.actorType);
  } catch (e) {
    console.error(`ensureHoldingContact: holding record ${id} written, but its contact.created emit failed: ${String(e)}`);
  }
  return { id, created: true };
}

/**
 * 0098's move_holding_thread answers, exactly: ok (with the move's event id and the ids it moved; a second
 * Undo of one move is ok with both lists empty), invalid, not_found, or empty (a forward move that found
 * nothing left to move: no event, so nothing can claim or undo it; plan P32).
 */
export type HoldingMove =
  | { status: "ok"; moveId: number; messageIds: string[]; callIds: string[] }
  | { status: "invalid" | "not_found" | "empty" };

/**
 * 0098's move_holding_thread through PostgREST, on the SERVICE client (the caller has checked the role, spec
 * 5.12.5). A move names no event; its Undo names the move's own `moveId` and nothing else (plan P1): the
 * function moves back only the ids that move recorded. Throws on a transport error or an answer the function
 * never gives. A move that finds nothing left to move is `empty` (plan P32), never an `ok` with no ids.
 */
export async function moveHoldingThread(
  db: SupabaseClient, accountId: string,
  input: { from: string; to: string; actor: string; undoOf?: number },
): Promise<HoldingMove> {
  const { data, error } = await db.rpc("move_holding_thread", {
    p_account_id: accountId, p_from_conversation: input.from, p_to_conversation: input.to, p_actor: input.actor,
    p_undo_of: input.undoOf ?? null,
  });
  if (error) throw new Error(`moveHoldingThread failed: ${error.message}`);
  const r = (data ?? null) as { status?: unknown; moveId?: unknown; messageIds?: unknown; callIds?: unknown } | null;
  if (r?.status === "ok" && typeof r.moveId === "number") {
    return {
      status: "ok", moveId: r.moveId,
      messageIds: Array.isArray(r.messageIds) ? r.messageIds.map(String) : [],
      callIds: Array.isArray(r.callIds) ? r.callIds.map(String) : [],
    };
  }
  if (r?.status === "invalid" || r?.status === "not_found" || r?.status === "empty") return { status: r.status };
  throw new Error("moveHoldingThread: unexpected answer");
}

/**
 * The account's CUSTOMER calls since `sinceIso`: the per-account cap and the Calls page's meter. An owner-line call
 * (0115) is not counted (owner ruling Q-C): it is bounded by its own per-person limit instead.
 *
 * owner_line_user_id (0115): LOAD-BEARING, and SILENTLY so. Here and in countCallsByCallerSince, a project without
 * 0115 makes the read fail, and both voice routes FAIL OPEN on a cap-read error (texml/route.ts and incoming/route.ts
 * log and carry on), so a build deployed before 0115 turns BOTH call caps off without a visible error. 0115 must be
 * on a project before this build reaches it (0115's APPLY ORDER).
 */
export async function countCallsSince(
  db: SupabaseClient, accountId: string, sinceIso: string,
): Promise<number> {
  const { count, error } = await db.from("calls")
    .select("id", { count: "exact", head: true })
    .eq("account_id", accountId).gte("started_at", sinceIso).is("owner_line_user_id", null);
  if (error) throw new Error(`countCallsSince failed: ${error.message}`);
  if (count === null) throw new Error("countCallsSince failed: no count returned");
  return count;
}

/**
 * How many of the account's calls since `sinceIso` were ANSWERED — outcome in
 * `ANSWERED_CALL_OUTCOMES` (booked/lead/message/transferred). The setup
 * wizard's "Test call" step reads this (D-091): `countCallsSince` above counts
 * every row, so a robocall (`spam`), a hang-up (`abandoned`) or a call still
 * in flight (the column default `abandoned`) turned the step green. Never use
 * it for the call caps, which must count every customer call that cost money.
 * An owner-line call (0115) is not a customer's answered call and is not counted.
 */
export async function countAnsweredCallsSince(
  db: SupabaseClient, accountId: string, sinceIso: string,
): Promise<number> {
  const { count, error } = await db.from("calls")
    .select("id", { count: "exact", head: true })
    .eq("account_id", accountId).gte("started_at", sinceIso)
    .in("outcome", [...ANSWERED_CALL_OUTCOMES]).is("owner_line_user_id", null);
  if (error) throw new Error(`countAnsweredCallsSince failed: ${error.message}`);
  if (count === null) throw new Error("countAnsweredCallsSince failed: no count returned");
  return count;
}

/**
 * Whether the account has any call still IN PROGRESS as of `sinceIso` — a
 * `calls` row with no `ended_at` (finishCallRow never ran) whose
 * `started_at` is after `sinceIso`. The topbar Sofía presence indicator
 * (Task 5, apps/web/src/lib/voice/presence.ts) is the caller, and always
 * passes "one hour ago" as the floor: an unfinished row can outlive the
 * actual call (a crashed process, an `/api/voice/incoming` accept failure
 * that skipped the deleteCallRow cleanup above), so without a floor a stuck
 * row would pin the indicator "on a call" forever instead of just briefly
 * showing a stale state that ages out on its own.
 */
export async function hasActiveCallSince(
  db: SupabaseClient, accountId: string, sinceIso: string,
): Promise<boolean> {
  const { count, error } = await db.from("calls")
    .select("id", { count: "exact", head: true })
    .eq("account_id", accountId).is("ended_at", null).gt("started_at", sinceIso);
  if (error) throw new Error(`hasActiveCallSince failed: ${error.message}`);
  if (count === null) throw new Error("hasActiveCallSince failed: no count returned");
  return count > 0;
}

/**
 * The per-number cap's count: this caller's CUSTOMER calls since `sinceIso`. Owner-line calls (0115) are not counted (Q-C).
 * LOAD-BEARING on 0115, failing open: see countCallsSince.
 */
export async function countCallsByCallerSince(
  db: SupabaseClient, accountId: string, callerE164: string, sinceIso: string,
): Promise<number> {
  const { count, error } = await db.from("calls")
    .select("id", { count: "exact", head: true })
    .eq("account_id", accountId).eq("caller_e164", callerE164).gte("started_at", sinceIso)
    .is("owner_line_user_id", null);
  if (error) throw new Error(`countCallsByCallerSince failed: ${error.message}`);
  if (count === null) throw new Error("countCallsByCallerSince failed: no count returned");
  return count;
}

/**
 * One caller's history on one account since `sinceIso`, split two ways: how
 * many calls classified `spam`, and how many classified anything else.
 *
 * Feeds the voice gates' repeat-offender refusal (`decideReputation` in
 * `apps/web/src/lib/voice/caller-reputation.ts`), which blocks only when
 * `otherCalls` is zero — so the split, not the total, is the whole point.
 *
 * TWO COUNTS RATHER THAN A LIST OF ROWS, deliberately. `count: "exact", head:
 * true` transfers no rows, so neither query needs a `.limit()`; a limited list
 * could truncate away an older good outcome and produce a false block, which
 * is the one failure mode this guard must not have. Both queries ride
 * `calls_caller_idx (account_id, caller_e164, started_at desc)`, already
 * present since 0019 — no new index is needed.
 *
 * `turn_count >= 1` on the spam side is an EXCLUSION, not a filter for
 * tidiness: a connect-timeout also records `spam`, with `turn_count` 0,
 * because the socket never opened and nothing was mirrored into the call
 * state (see the honesty note in `api/voice/incoming/route.ts`). That is our
 * infrastructure failing, not a robot calling, and refusing a caller because
 * of our own outage is the worst false positive available here. A genuine
 * silent call still carries the greeting, so it always has at least one turn.
 *
 * An UNFINISHED row (still in flight, or one whose process died before
 * `finishCallRow`) carries the column default `abandoned` and so counts as
 * `otherCalls`. That errs toward letting the caller through, which is the
 * direction every gate in this path errs.
 *
 * `answeredCalls` is a THIRD count, for a different reader: the TeXML route's
 * press-1 screen asks whether this caller has EVER been answered here, and
 * `otherCalls` cannot answer that — a talking robocall is stamped `abandoned`,
 * which `otherCalls` counts, so a robot's second call from the same number
 * would read as a returning customer. It rides the same `Promise.all`, so it
 * costs no wall-clock, and `spamCalls`/`otherCalls` are unchanged, so the
 * repeat-offender guard reads exactly what it read before. An unfinished row
 * (`abandoned` by default) is NOT answered: it never vouches for a caller.
 */
export async function countCallerHistorySince(
  db: SupabaseClient, accountId: string, callerE164: string, sinceIso: string,
): Promise<{ spamCalls: number; otherCalls: number; answeredCalls: number }> {
  const [spam, other, answered] = await Promise.all([
    db.from("calls").select("id", { count: "exact", head: true })
      .eq("account_id", accountId).eq("caller_e164", callerE164)
      .gte("started_at", sinceIso).eq("outcome", "spam").gte("turn_count", 1),
    db.from("calls").select("id", { count: "exact", head: true })
      .eq("account_id", accountId).eq("caller_e164", callerE164)
      .gte("started_at", sinceIso).neq("outcome", "spam"),
    db.from("calls").select("id", { count: "exact", head: true })
      .eq("account_id", accountId).eq("caller_e164", callerE164)
      .gte("started_at", sinceIso).in("outcome", [...ANSWERED_CALL_OUTCOMES]),
  ]);
  if (spam.error) throw new Error(`countCallerHistorySince failed: ${spam.error.message}`);
  if (other.error) throw new Error(`countCallerHistorySince failed: ${other.error.message}`);
  if (answered.error) throw new Error(`countCallerHistorySince failed: ${answered.error.message}`);
  if (spam.count === null || other.count === null || answered.count === null) {
    throw new Error("countCallerHistorySince failed: no count returned");
  }
  return { spamCalls: spam.count, otherCalls: other.count, answeredCalls: answered.count };
}

/**
 * The outcomes that mean a caller was ANSWERED: they reached Sofía or a person
 * and something came of it. The same four as the weekly report's
 * `ANSWERED_OUTCOMES` (`apps/web/src/lib/reports/weekly-metrics.ts`), declared
 * here because this package must not import from the app; a test in
 * `apps/web/src/app/api/voice/texml/route.test.ts` pins the two equal.
 */
export const ANSWERED_CALL_OUTCOMES = ["booked", "lead", "message", "transferred"] as const satisfies readonly CallOutcome[];

const CALL_OUTCOME_STARTS_PAGE_SIZE = 1000;

/**
 * The PostgREST `or` filter that drops calls FROM the given numbers, or null
 * when there is nothing to drop.
 *
 * `caller_e164 IS NULL OR caller_e164 NOT IN (...)`, never the bare `NOT IN`:
 * SQL's `NULL NOT IN (...)` is NULL, not true, so the bare form would silently
 * drop every call with a withheld number along with the ones it meant to.
 *
 * Each value must be strict +E.164 and is quoted besides; anything else
 * throws. The list comes from the environment, not a visitor, but it is
 * spliced into a filter string, and a comma or a parenthesis in it would
 * rewrite the filter rather than fail.
 */
function excludeCallersFilter(callers: readonly string[]): string | null {
  if (callers.length === 0) return null;
  for (const c of callers) {
    if (!/^\+[1-9]\d{1,14}$/.test(c)) throw new Error("excludeCallers: every number must be +E.164");
  }
  return `caller_e164.is.null,caller_e164.not.in.(${callers.map((c) => `"${c}"`).join(",")})`;
}

/**
 * Raw `started_at` instants for calls whose `outcome` is one of `outcomes`,
 * in `[fromIso, toIso)` — e.g. the call half of "leads captured"
 * (weekly-metrics.ts's `LEAD_OUTCOME`). `outcomes` is a PARAMETER, not a
 * literal filtered in here, so this can never define "lead" (or any other
 * outcome set) differently than the caller that owns that definition —
 * weekly-metrics.ts passes its own `LEAD_OUTCOME` constant, never a second
 * `"lead"` string that could drift from it. Filtered server-side and paged
 * by id for the same reason
 * `sumOpenOpportunities`/`listSubmissionCreationsBetween` are: an unpaged
 * row-returning read silently truncates at PostgREST's row cap once an
 * account crosses it in one window, even a narrower one than "every call".
 *
 * `excludeCallers` drops calls from those numbers — the agency's own test
 * handsets, which the app reads as `agencyHandsets()`
 * (apps/web/src/lib/voice/caller-reputation.ts). A parameter for the same
 * reason `outcomes` is: this layer reads no environment and decides no
 * policy. It belongs on METRICS only — never on the call caps
 * (`countCallsSince`/`countCallsByCallerSince`), which must count every customer
 * call that cost money, and never on the Calls log, which is a record.
 *
 * An owner-line call (0115, F-032) is never returned: it is bounded by its own
 * per-person limit (owner_line_answer_lookup, owner_line_session_check), never
 * by these, and it is not a customer's call. This is the ONE choke point for
 * "calls answered", leads, spam and hang-ups: the dashboard tiles and
 * conversion, the weekly report and the agency roll-up, and the AI-presence
 * count all read through it (owner ruling Q-E).
 */
export async function listCallStartsByOutcomeBetween(
  db: SupabaseClient, accountId: string, outcomes: readonly string[],
  fromIso: string, toIso: string,
  opts: { pageSize?: number; excludeCallers?: readonly string[] } = {},
): Promise<string[]> {
  const pageSize = opts.pageSize ?? CALL_OUTCOME_STARTS_PAGE_SIZE;
  const exclude = excludeCallersFilter(opts.excludeCallers ?? []);
  const result: string[] = [];
  let lastId: string | undefined;
  for (;;) {
    let query = db.from("calls")
      .select("id, started_at")
      .eq("account_id", accountId).in("outcome", outcomes as string[])
      .gte("started_at", fromIso).lt("started_at", toIso)
      .is("owner_line_user_id", null)
      .order("id", { ascending: true });
    if (exclude) query = query.or(exclude);
    if (lastId !== undefined) query = query.gt("id", lastId);
    const { data, error } = await query.limit(pageSize);
    if (error) throw new Error(`listCallStartsByOutcomeBetween failed: ${error.message}`);
    const rows = (data ?? []) as { id: string; started_at: string }[];
    if (rows.length === 0) return result;
    for (const row of rows) result.push(row.started_at);
    lastId = rows[rows.length - 1]!.id;
  }
}

/**
 * How many calls in `[fromIso, toIso)` ended with the caller hanging up before anyone helped them.
 *
 * `outcome = 'abandoned'` alone does not say that: it is the column's default while a call is still going, it is what
 * a call handed to a person keeps until that conversation ends, and it is what a caller who only cancelled or asked
 * about an appointment gets. finishCall decides the real thing once, when the call closes, and records it on the
 * call's automation_log row (`call:<id>`, skipped, with `reason`); a failed transfer has its own reason. So this
 * counts those rows for the abandoned calls of the range. A call whose log row was never written is not counted.
 *
 * `reason` is the caller's (the web app's REASONS.callerHungUp), like `outcomes` above: this layer owns no wording.
 * Owner-line calls and `excludeCallers` are left out as in listCallStartsByOutcomeBetween.
 */
export async function countHungUpCalls(
  db: SupabaseClient, accountId: string, fromIso: string, toIso: string, reason: string,
  opts: { pageSize?: number; excludeCallers?: readonly string[] } = {},
): Promise<number> {
  // One page's ids travel in the next request's URL, so a page is small on purpose.
  const pageSize = opts.pageSize ?? 100;
  const exclude = excludeCallersFilter(opts.excludeCallers ?? []);
  let total = 0;
  let lastId: string | undefined;
  for (;;) {
    let query = db.from("calls").select("id")
      .eq("account_id", accountId).eq("outcome", "abandoned")
      .gte("started_at", fromIso).lt("started_at", toIso)
      .is("owner_line_user_id", null)
      .order("id", { ascending: true });
    if (exclude) query = query.or(exclude);
    if (lastId !== undefined) query = query.gt("id", lastId);
    const { data, error } = await query.limit(pageSize);
    if (error) throw new Error(`countHungUpCalls calls failed: ${error.message}`);
    const ids = ((data ?? []) as { id: string }[]).map((x) => x.id);
    if (ids.length === 0) return total;
    const log = await db.from("automation_log").select("subject_key")
      .eq("account_id", accountId).eq("source", "voice").eq("status", "skipped").eq("reason", reason)
      .in("subject_key", ids.map((id) => `call:${id}`));
    if (log.error) throw new Error(`countHungUpCalls log failed: ${log.error.message}`);
    total += (log.data ?? []).length;
    lastId = ids[ids.length - 1]!;
  }
}

export async function listPhoneNumbersForAccount(
  db: SupabaseClient, accountId: string,
): Promise<PhoneNumberRow[]> {
  const { data, error } = await db.from("phone_numbers")
    .select(PHONE_COLS).eq("account_id", accountId).order("created_at");
  if (error) throw new Error(`listPhoneNumbersForAccount failed: ${error.message}`);
  return (data ?? []) as PhoneNumberRow[];
}

/** Agency surface only (the wizard's number step). RLS's app.is_agency()
 *  branch is what makes this visible cross-account under dbForRequest. */
export async function listAllPhoneNumbers(
  db: SupabaseClient,
): Promise<(PhoneNumberRow & { account: { name: string } | null })[]> {
  const { data, error } = await db.from("phone_numbers")
    .select(`${PHONE_COLS}, account:accounts(name)`).order("created_at");
  if (error) throw new Error(`listAllPhoneNumbers failed: ${error.message}`);
  return (data ?? []) as unknown as (PhoneNumberRow & { account: { name: string } | null })[];
}

/**
 * Moves a number to another account. NOT release-then-assign: e164 is
 * globally unique (0019), so a second insert can never express a move.
 * Status resets to 'provisioned' — a moved number must walk the wizard's
 * test-call + go-live steps again before it is live for the new tenant.
 * Emits on BOTH accounts so each timeline records its side of the move.
 */
export async function reassignPhoneNumber(
  db: SupabaseClient, phoneNumberId: string, toAccountId: string,
  actorId: string, actorType: ActorType = "user",
): Promise<PhoneNumberRow> {
  const { data: current, error: readErr } = await db.from("phone_numbers")
    .select(PHONE_COLS).eq("id", phoneNumberId).maybeSingle();
  if (readErr) throw new Error(`reassignPhoneNumber read failed: ${readErr.message}`);
  if (!current) throw new Error("reassignPhoneNumber matched no row");
  const from = current as PhoneNumberRow;

  const { data, error } = await db.from("phone_numbers")
    .update({ account_id: toAccountId, status: "provisioned", updated_at: new Date().toISOString() })
    .eq("id", phoneNumberId).select(PHONE_COLS).single();
  if (error || !data) throw new Error(`reassignPhoneNumber failed: ${error?.message}`);

  await emit(db, from.account_id, "phone_number.released", actorId,
    { phoneNumberId, e164: from.e164, movedTo: toAccountId }, actorType);
  await emit(db, toAccountId, "phone_number.assigned", actorId,
    { phoneNumberId, e164: from.e164, movedFrom: from.account_id }, actorType);
  return data as PhoneNumberRow;
}

export type CallListRow = {
  id: string; started_at: string; duration_secs: number | null;
  outcome: CallOutcome; language: "en" | "es"; caller_e164: string | null;
  contact_id: string | null;
  // On the LIST as well as the detail row since the missed-call text-back:
  // an abandoned call that was texted back now records the conversation the
  // text lives in, and the calls list needs it to ask — in ONE read for the
  // whole page rather than one per row — whether that text failed to send.
  // There is no retry anywhere in that path, so visibility on the row the
  // operator is already looking at is the only mitigation there is.
  conversation_id: string | null;
  // Likewise on the LIST since that badge. `conversation_id` alone says WHICH
  // THREAD the text lives in, and a thread is one-per-contact — it spans every
  // call that person ever made. `started_at`/`ended_at` are what say WHICH CALL
  // wrote it, and both are needed to bound one call's text-back window (see
  // `calls/textback-window.ts`). Written by the same single `finishCallRow`
  // UPDATE that stamps `conversation_id`, so the two are set or unset together.
  ended_at: string | null;
  /** F-032 (0115): the person an owner-line call was for; null on every customer call. */
  owner_line_user_id: string | null;
  contact: { first_name: string | null; last_name: string | null } | null;
};
export type CallDetailRow = CallListRow & {
  turn_count: number; transcript: TranscriptEvent[];
  summary: string; booking_id: string | null;
  trade_module: TradeModuleSetting | null; trade_module_version: number | null;
  /** 0095. The knowledge snapshot this call started under; null before 0095 or when it could not be recorded. */
  knowledge_version: number | null;
  /** 0097. The switch's code this call started under; null before 0097 or when the call was not stamped. */
  business_status: BusinessStatusCode | null;
};

// owner_line_user_id (0115): LOAD-BEARING like 0094's columns, so 0115 must be on a project before this build reads it.
const CALL_LIST_COLS =
  "id, started_at, ended_at, duration_secs, outcome, language, caller_e164, contact_id, " +
  "conversation_id, owner_line_user_id, contact:contacts(first_name, last_name)";
// trade_module, trade_module_version (0094): LOAD-BEARING, so 0094 must be on a project before this build reads it.
// knowledge_version (0095): LOAD-BEARING the same way; the call page reads it for the "What Sofía knew" link.
// business_status (0097): LOAD-BEARING the same way; the call page reads it for the status the call started under.
const CALL_DETAIL_COLS =
  CALL_LIST_COLS + ", turn_count, transcript, summary, booking_id, trade_module, trade_module_version, knowledge_version, business_status";

/**
 * The account's calls, newest first. The Calls list is a record and keeps owner-line calls (labelled by the page);
 * `excludeOwnerLine` drops them for a surface that shows customer calls only (the dashboard's recent calls).
 */
export async function listCalls(
  db: SupabaseClient, accountId: string, opts: { limit?: number; before?: string; excludeOwnerLine?: boolean } = {},
): Promise<CallListRow[]> {
  let q = db.from("calls").select(CALL_LIST_COLS)
    .eq("account_id", accountId)
    .order("started_at", { ascending: false })
    .limit(opts.limit ?? 50);
  if (opts.before) q = q.lt("started_at", opts.before);
  if (opts.excludeOwnerLine) q = q.is("owner_line_user_id", null);
  const { data, error } = await q;
  if (error) throw new Error(`listCalls failed: ${error.message}`);
  return (data ?? []) as unknown as CallListRow[];
}

export async function getCall(
  db: SupabaseClient, accountId: string, callId: string,
): Promise<CallDetailRow | null> {
  const { data, error } = await db.from("calls").select(CALL_DETAIL_COLS)
    .eq("account_id", accountId).eq("id", callId).maybeSingle();
  if (error) throw new Error(`getCall failed: ${error.message}`);
  return (data as unknown as CallDetailRow | null) ?? null;
}

export type ContactCallRow = {
  id: string; contact_id: string; started_at: string; outcome: string; duration_secs: number | null;
  reason: string | null; summary: string; language: "en" | "es";
};

/** The contact drawer's recent-calls source: newest few for ONE contact, or (S-03 part 2b, spec C6,
 *  C8, C13) a household's set via `forContacts`, each row naming its own `contact_id`. `excludeSpam`
 *  is the record page's "Last talked" read (S-03 part 1, spec §7): a call the receptionist marked
 *  spam is not talking with the customer. `before` pages the record timeline (1b, spec C3); the
 *  row's own columns are there for its timeline row (outcome, minutes, reason, the caller's
 *  language). The single-id, no-cursor path (the drawer, `contactFacts`, the summary route) is
 *  unchanged. */
export async function listContactCalls(
  db: SupabaseClient, accountId: string, contactId: string | readonly string[], limit = 3,
  opts: { excludeSpam?: boolean; before?: TimelineCursor } = {},
): Promise<ContactCallRow[]> {
  let query = forContacts(
    db.from("calls").select("id, contact_id, started_at, outcome, duration_secs, reason, summary, language")
      .eq("account_id", accountId),
    "contact_id", contactId,
  );
  if (opts.excludeSpam) query = query.neq("outcome", "spam");
  const { data, error } = await withTimelinePage(query, "started_at", { before: opts.before, limit });
  if (error) throw new Error(`listContactCalls failed: ${error.message}`);
  return (data ?? []) as ContactCallRow[];
}

/** `meeting_type` (0107, F-046): this booking's own in_person | phone | video; NULL (every earlier row)
 *  means the calendar's, so a reader coalesces with `calendars.meeting_type`. */
export async function getBookingById(
  db: SupabaseClient, accountId: string, bookingId: string,
): Promise<{ id: string; contact_id: string; calendar_id: string; starts_at: string; ends_at: string; status: string;
  meeting_type: string | null } | null> {
  const { data, error } = await db.from("bookings")
    .select("id, contact_id, calendar_id, starts_at, ends_at, status, meeting_type")
    .eq("id", bookingId).eq("account_id", accountId).maybeSingle();
  if (error) throw new Error(`getBookingById failed: ${error.message}`);
  return (data as any) ?? null;
}

/**
 * The ⌘K palette's calls half. Own-table columns ONLY — `caller_e164` and the
 * receptionist's `summary` — so the filter never has to reach through the
 * embedded `contact:contacts(...)` join, which would need an `!inner` rewrite
 * and change what `listCalls` returns for everyone else.
 *
 * A caller whose contact is known is still findable: the palette's CONTACTS
 * group returns that person, and their calls hang off the contact page.
 *
 * An empty sanitized term returns [] rather than the newest N calls — a
 * palette showing the whole log for a query of "%%%" would read as a match.
 */
export async function searchCalls(
  db: SupabaseClient, accountId: string, opts: { search: string; limit?: number },
): Promise<CallListRow[]> {
  const s = sanitizeSearchTerm(opts.search);
  if (!s) return [];
  const { data, error } = await db.from("calls").select(CALL_LIST_COLS)
    .eq("account_id", accountId)
    .or(`caller_e164.ilike.%${s}%,summary.ilike.%${s}%`)
    .order("started_at", { ascending: false })
    .limit(opts.limit ?? 5);
  if (error) throw new Error(`searchCalls failed: ${error.message}`);
  return (data ?? []) as unknown as CallListRow[];
}

/**
 * Consent chain PR-1 (danlo, 2026-09-26): a text-back held overnight is not
 * sent at 08:00 if the caller has been back in touch since the missed call:
 * a call from the same number that STARTED after `sinceIso`, or an inbound
 * TEXT in the conversation after it. The missed call itself started before
 * `sinceIso` (its end), and its own voice message is not a text, so neither
 * counts. THROWS on a read error; the release turns that into a re-hold.
 */
export async function callerInTouchSince(
  db: SupabaseClient, accountId: string, callerE164: string, conversationId: string, sinceIso: string,
): Promise<boolean> {
  const { count: calls, error } = await db.from("calls")
    .select("id", { count: "exact", head: true })
    .eq("account_id", accountId).eq("caller_e164", callerE164).gt("started_at", sinceIso);
  if (error) throw new Error(`callerInTouchSince calls read failed: ${error.message}`);
  if (calls === null) throw new Error("callerInTouchSince calls read failed: no count returned");
  if (calls > 0) return true;
  const { count: texts, error: mErr } = await db.from("messages")
    .select("id", { count: "exact", head: true })
    .eq("account_id", accountId).eq("conversation_id", conversationId)
    .eq("channel", "sms").eq("direction", "inbound").gt("created_at", sinceIso);
  if (mErr) throw new Error(`callerInTouchSince messages read failed: ${mErr.message}`);
  if (texts === null) throw new Error("callerInTouchSince messages read failed: no count returned");
  return texts > 0;
}

/** F-140 slice 1: one prospect demo the agency started (/dashboard/demo). An agency-only `events` row
 *  (account_id null, `emitAgencyEvent`): there is no account for a prospect, and no new table. */
export const PROSPECT_DEMO_EVENT_TYPE = "voice.prospect_demo";

/** Records one demo for this agency person, BEFORE its secret is minted, so the next request can count it.
 *  The payload is empty on purpose: nothing about the prospect is stored. Service client only; throws. */
export async function recordProspectDemo(db: SupabaseClient, actorClerkUserId: string): Promise<void> {
  await emitAgencyEvent(db, PROSPECT_DEMO_EVENT_TYPE, actorClerkUserId, {});
}

/** Demos this agency person started since `sinceIso`. THROWS on a read error and on a null count (a head
 *  count can come back {count: null, error: null}); the caller fails closed. */
export async function countProspectDemosSince(
  db: SupabaseClient, actorClerkUserId: string, sinceIso: string,
): Promise<number> {
  const { count, error } = await db.from("events")
    .select("id", { count: "exact", head: true })
    .is("account_id", null).eq("type", PROSPECT_DEMO_EVENT_TYPE)
    .eq("actor_id", actorClerkUserId).gte("created_at", sinceIso);
  if (error) throw new Error(`countProspectDemosSince failed: ${error.message}`);
  if (count === null) throw new Error("countProspectDemosSince failed: no count returned");
  return count;
}

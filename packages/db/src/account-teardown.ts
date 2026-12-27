import type { SupabaseClient } from "@supabase/supabase-js";
import { DOCUMENT_BUCKET } from "./document-rules";
import { withAuthor } from "./row-author";

/** F-115: teardown is always an automated cleanup, never a person's own edit — and the account row
 *  still exists for every table in the loop below (it is deleted LAST), so 0111's cascade-from-a-
 *  vanishing-account early return never covers this delete: a service DELETE through this loop
 *  would otherwise be unattributed (observe) or refused (enforce). Sent on every table in the loop,
 *  not only `contacts`, because that is mechanically simplest and harmless on every other table. */
const TEARDOWN_AUTHOR = { authorKind: "automation", authorId: null } as const;

/**
 * Every table owned by one account, in the order they must be deleted.
 *
 * The order is LOAD-BEARING, not cosmetic. Migration 0017 made
 * `bookings.account_id/calendar_id/contact_id` and `calendars.account_id`
 * `on delete restrict`, so deleting contacts or the account before bookings
 * fails with a foreign-key violation. `sites` likewise precedes nothing by
 * accident: its two traffic tables reference it.
 *
 * Extracted from `test/fixtures.ts`, which held the only copy until the demo
 * tenant needed to re-seed itself. A second hand-maintained copy of a
 * 26-entry FK-ordered list is a bug with a delivery date: the table that gets
 * added to one and not the other leaves rows behind, and the failure surfaces
 * somewhere else entirely, on a unique constraint, far from the cause. One
 * list, two callers.
 */
export const ACCOUNT_OWNED_TABLES = [
  // Item 8a-1 (0086): the AI ledger and the account's AI settings (both cascade too; spec 3.3 lists them).
  "ai_ledger", "account_ai_settings",
  // F-196 (0102): background jobs (cascade too; spec 7 lists it).
  "jobs",
  // F-048 part 2 (0104): calendar links (cascade with their membership too).
  "calendar_feeds",
  // S-22 slice 1 (google_calendar_connections): the Google Calendar link (cascades with its account too; before
  // tasks, whose delete would otherwise set its reconnect_task_id null first).
  "google_calendar_connections",
  // F-032 (0115): owner-line enrollments (cascade with their membership too).
  "owner_line_enrollments",
  // The daily owner brief (owner_brief_subscriptions): a person's opt-in, not derived state, so listed like the
  // enrollments above (cascades with its account, user and membership too).
  "owner_brief_subscriptions",
  "site_traffic_breakdown", "site_traffic_daily", "sites",
  // Item 8b-1 (0088): AI suggestions, before calls (call_id and contact_id cascade too; spec 4.1 lists it).
  "proposals",
  // Item 8c (0091): Sofia's live acts, before calls, concierge_conversations and contacts (all three cascade too).
  "ai_acts",
  // F-072 (job_checkins): a customer's answer after the job, before bookings. Customer-given, not derived, so listed
  // like the opt-ins above although it cascades with its booking and account too; deleting it also takes its "not
  // great" To-do (tasks.review_checkin_id cascades), which the tasks line below would have taken anyway.
  "job_checkins",
  "calls", "bookings", "calendars", "events",
  "concierge_conversations", "form_submissions", "forms",
  "messages", "conversations",
  "checklist_items", "contact_tags", "notes", "tasks",
  // Item 8a-2 (0087): the record's AI paragraph (cascades with its contact too; spec 4.5 lists it).
  "record_summaries",
  // S-07 3b (0085): a share's downloads, then its share, before documents (both cascade too; spec 4.4 lists them).
  "document_share_downloads", "document_shares", "documents", "opportunities", "pipeline_stages", "pipelines", "custom_fields",
  "custom_values", "tags", "equipment", "places", "contact_relationships", "client_group_members", "client_groups",
  // 0103: the archive history (cascades with its contact; listed so the list stays the whole account's tables).
  // 0106: the merge log, before contacts (it cascades with its contacts too; flags.merge_id is set null).
  "contact_merges", "contact_archive_log", "contacts",
  "voice_profiles", "phone_numbers", "automations",
] as const;

/**
 * ⚠️ `alert_phone_verifications` (0036) is DELIBERATELY not on that list,
 * neither is `contact_duplicate_flags` (0033), neither is `screened_calls`
 * (0039), neither is `consent_events` (0054) — four tables now, not three,
 * each for its own reason (m4 correction). `forwarded_calls` (0059) joins
 * `screened_calls` for the same reason: `account_id … on delete cascade`,
 * derived cap-counting state that the account's own deletion carries away
 * (`forwarded-calls.test.ts` proves the cascade).
 *
 * The FIRST THREE carry `account_id … on delete cascade` rather than
 * `restrict`, so the account's own deletion below carries their rows away —
 * they are derived or scratch state, not the lead-bearing rows 0017 made
 * restrict to protect. 0036 argues the case in its own comments;
 * `alert-phone-verification-grants.test.ts` proves the cascade instead of
 * assuming it, by inserting a row, letting `withTestAccount` tear the account
 * down, and then asserting nothing is left.
 *
 * `account_billing`, `usage_events` (0051) and `billing_links` (0052) are
 * deliberately not on it either, for the same reason: all three carry
 * `account_id … on delete cascade` (derived billing state), so the account's
 * own deletion carries their rows away. `billing-schema.test.ts` and
 * `billing-checkout-schema.test.ts` prove those cascades live. (`plans` is
 * agency-scoped, not account-owned, so it never belonged on the list;
 * `account_billing.plan_id` and `billing_links.plan_id` are both `restrict`
 * toward it, not toward the account.)
 *
 * `call_proposals` (0040) was never on that list, and was dropped by 0090
 * (item 8b-2) with its mirror, its guard and the copy function. While it
 * existed its rows rode `calls`' cascade (`call_id` was `not null … on
 * delete cascade`, and `calls` is on the list above), so no caller deleted
 * it by name. Its successor `proposals` (0088) is ON the list, directly
 * before `calls`: it cascades with its call and its contact too, but
 * listed, every caller of this list deletes it explicitly and reports its
 * error by name (spec 4.1 names it).
 *
 * `consent_events` (0054) is off this list for a DIFFERENT, load-bearing
 * reason: it is NOT derived or scratch state — it is the append-only
 * consent ledger, and a row in it is legal evidence — but `service_role`
 * holds no DELETE on it at all (0054's grants are SELECT and INSERT only,
 * by design: the whole table is append-only). Listing it in the loop above
 * would make `.delete().eq("account_id", accountId)` throw 42501 on EVERY
 * account's teardown, aborting before `contacts` or `accounts` itself ever
 * ran. Its rows still leave, just not through this loop: deleting
 * `contacts` above only nulls `contact_id` (the composite FK's `on delete
 * set null (contact_id)`), and it is the `accounts` delete at the very end
 * of this function that actually carries each ledger row away
 * (`account_id … on delete cascade`); `consent-ledger-schema.test.ts`
 * proves both halves.
 *
 * `client_group_members` and `client_groups` (0069) are ON the list, just
 * before `contacts`, so the demo re-seed's leftovers check covers them; both
 * ALSO carry `account_id … on delete cascade`, so an older build's teardown
 * that does not list them still succeeds while 0069 rolls out.
 *
 * A table added with the usual `restrict` and left off the list is a different
 * story and still a bug: it surfaces as "cleanup failed on accounts" here, or
 * much later as a unique-constraint failure in an unrelated suite.
 *
 * `documents` (0077) sits before `opportunities`, `places`, `client_groups` and `contacts`: its record
 * FKs are NO ACTION toward all four (a file's record cannot vanish under it; `opportunity_id` is unused
 * in part 1 but already a plain FK), and deleting it cascades its `document_versions`. Postgres deletes
 * the ROWS only; the stored objects are removed by `deleteAccountCascade` itself, before any row, below.
 *
 * `voice_services` and `voice_knowledge_snapshots` (0095, S-47c) are off this list for `consent_events`'
 * reason, not the derived-state one: `service_role` holds no DELETE on either (0095 grants it SELECT only;
 * the two `save_voice_knowledge` / `ensure_knowledge_snapshot` functions are their only writers, and a
 * snapshot is never edited or deleted, so the version a call or chat was stamped with always means what it
 * meant). Listing either in the loop above would make `.delete().eq("account_id", accountId)` throw 42501 on
 * EVERY account's teardown and every demo re-seed. Their rows still leave: both carry `account_id … on
 * delete cascade`, so the `accounts` delete at the end of this function carries them away. The stamps that
 * point at a snapshot (`calls.knowledge_version`, `concierge_conversations.knowledge_version`, a NO ACTION
 * composite key) are gone by then, because `calls` and `concierge_conversations` are on the list.
 * `voice-knowledge.test.ts` proves the teardown after a save, with a stamped call and chat, leaves nothing.
 *
 * `business_status` and `closed_days` (0097, S-47d) are off this list: service_role holds no DELETE on
 * `business_status`, and both carry `account_id … on delete cascade`, so the account row delete carries them
 * away (`one-switch-schema.test.ts` proves it).
 *
 * `booking_cancel_notices` (0100, F-048 follow-up) is off this list: a row is scratch state about one
 * customer notice waiting for its Undo window, not a lead-bearing row, and every FK it has cascades
 * (booking, account, message). `bookings` is on the list, so each row leaves with its booking
 * (`booking-cancel-notices-schema.test.ts` proves the cascades).
 *
 * `agency_visits` and `agency_visit_items` (0105) are deliberately not on that list either, for
 * consent_events' reason: they are the append-only log of when BIS looked, and 0105 grants `service_role`
 * SELECT and column-level INSERT only, with no UPDATE or DELETE for any role, so a listed
 * `.delete().eq("account_id", accountId)` would throw 42501 on EVERY account's teardown. Their rows still
 * leave: `agency_visits.account_id … on delete cascade`, and the items cascade through their composite key
 * to the visit, so the `accounts` delete at the end of this function carries both away.
 * `access-log-schema.test.ts` pins their absence from the list (a pure case) and proves the cascade;
 * `access-log-live.test.ts` proves a real teardown leaves nothing.
 *
 * `call_usage` (0116) is off this list for booking_cancel_notices' reason: a row is derived cost state about
 * one call, and both its FKs cascade (call_id and account_id). `calls` is on the list, so each row leaves with
 * its call; `call-usage-schema.test.ts` proves both cascades. Listing it would also make every teardown and
 * demo re-seed throw on a database where 0116 is not applied yet.
 *
 * `ask_turns` (migration ask_panel) is off this list for call_usage's reason and consent_events' one: a row is
 * derived rate-limit state (who asked when; a person's turns older than 24 hours are deleted only on that
 * person's next claim, so they can stand longer), and `service_role` holds SELECT only on it
 * (ask_turn_claim is its only writer), so a listed delete would throw 42501 on every teardown. Its
 * `account_id … on delete cascade` carries it away with the account row; `ask-panel.test.ts` proves the cascade.
 */

/**
 * Deletes everything one account owns, then the account row itself.
 *
 * Every delete checks `.error` and throws (the M1c lesson: a swallowed delete
 * error leaves rows behind, and the next caller's unique constraints then fail
 * somewhere else entirely, far from the real cause). `caller` rides the
 * message so a failure says which of the two callers hit it.
 *
 * `keepBlueprints` (D-092): blueprints are AGENCY work, and one captured from
 * this account is not this account's to delete. The demo re-seed drops and
 * rebuilds its account and passes it, so a blueprint the agency captured from
 * the demo survives; 0007's `source_account_id … on delete set null` detaches
 * it when the account row goes. Test fixtures leave it off: a test's own
 * stamped blueprints are scratch rows its teardown must sweep.
 */
export async function deleteAccountCascade(
  db: SupabaseClient, accountId: string, caller: string,
  opts: { keepBlueprints?: boolean } = {},
): Promise<void> {
  // 0077: the document vault's objects BEFORE any row, because the rows are the only map to them. Read from
  // document_versions (every status), paged; no storage call at all for an account that has none. A failed
  // removal throws like every other leg here, before a single row is gone, so a retry finds them again.
  const paths: string[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db.from("document_versions").select("storage_path")
      .eq("account_id", accountId).order("id").range(from, from + 999);
    if (error) throw new Error(`${caller} cleanup failed reading document paths: ${error.message}`);
    const page = (data ?? []) as { storage_path: string }[];
    paths.push(...page.map((r) => r.storage_path));
    if (page.length < 1000) break;
  }
  for (let i = 0; i < paths.length; i += 100) {
    const { error } = await db.storage.from(DOCUMENT_BUCKET).remove(paths.slice(i, i + 100));
    if (error) throw new Error(`${caller} cleanup failed removing document objects: ${error.message}`);
  }
  for (const table of ACCOUNT_OWNED_TABLES) {
    const { error } = await withAuthor(db.from(table).delete(), TEARDOWN_AUTHOR).eq("account_id", accountId);
    if (error) throw new Error(`${caller} cleanup failed on ${table}: ${error.message}`);
  }
  // `blueprints` has no account_id — it is agency-scoped — so it cannot ride
  // the account-scoped loop above.
  if (!opts.keepBlueprints) {
    const { error: blueprintsErr } = await withAuthor(db.from("blueprints").delete(), TEARDOWN_AUTHOR)
      .eq("source_account_id", accountId);
    if (blueprintsErr) {
      throw new Error(`${caller} cleanup failed on blueprints: ${blueprintsErr.message}`);
    }
  }
  const { error: acctErr } = await withAuthor(db.from("accounts").delete(), TEARDOWN_AUTHOR).eq("id", accountId);
  if (acctErr) throw new Error(`${caller} cleanup failed on accounts: ${acctErr.message}`);
}

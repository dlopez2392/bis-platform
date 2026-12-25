import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// `route.ts` reuses `safeZone`/`formatWhen` from the shared
// `@/lib/booking/time` module (moved out of the sibling public-booking
// actions file — a "use server" file can only export async functions, and
// these two are sync). `next/headers` is mocked here the same way
// `cancel/[token]/actions.test.ts` mocks it, even though this route itself
// never calls `headers()`.
vi.mock("next/headers", () => ({ headers: vi.fn() }));

const listDueRemindersMock = vi.fn();
const stampReminderSentMock = vi.fn();
const listDueFollowupsMock = vi.fn();
const stampFollowupSentMock = vi.fn();
vi.mock("@bis/db", async () => {
  // `chooseBody` (S-09 PR 2, C11) is a PURE function with no DB access —
  // sourced from the real module rather than hand-copied, so this fixture
  // can't drift from `messaging.ts`'s own behaviour (same reasoning as the
  // `reactivationCutoff` THROW below: a copy would carry no coverage while
  // drifting silently). Every other export stays an explicit bare mock, so
  // an unlisted one still throws.
  const actual = await vi.importActual<typeof import("@bis/db")>("@bis/db");
  return {
  chooseBody: actual.chooseBody,
  serviceDb: () => ({}),
  listDueReminders: (...a: unknown[]) => listDueRemindersMock(...a),
  stampReminderSent: (...a: unknown[]) => stampReminderSentMock(...a),
  listDueFollowups: (...a: unknown[]) => listDueFollowupsMock(...a),
  // The site-traffic pass reads sites; none are linked in this suite, so it
  // reports its empty counters under its own key beside the others.
  listSitesToSync: async () => [],
  // The documents sweep (S-07) runs every tick: nothing is due here, so it reports its empty counters.
  // Registering a pass and NOT mocking its reads makes it `errored: 1` in every exact body below.
  listAbandonedUploads: async () => [],
  listPurgeableDocuments: async () => [],
  // The scan pass's lost-To-do reconcile (S-07 2b, Task 6b), every tick: nothing missing here.
  listRequestsMissingReceivedTask: async () => [],
  // The expiry To-dos (S-07 3a), every tick: no candidate here. shiftDay and the window constant come from the
  // UNMOCKED subpath @bis/db/document-rules, so this one read is all the pass needs from this factory.
  listExpiringDocuments: async () => [],
  // ...and its self-heal (owner rulings R1 and R4), every tick after the inserts: nothing to remove here.
  deleteExpiryTasksOfHiddenDocuments: async () => 0,
  DOCUMENT_TRASH_DAYS: 30,
  DOCUMENT_BUCKET: "documents",
  // The two weekly-report passes read accounts and the agency row. Nothing is
  // due in this suite, so they report their empty counters beside the others.
  // Registering a pass and NOT mocking its read here makes it `errored: 1` in
  // this route's exact-equality body — which is how Tasks 7 and 8 broke this
  // file: both scoped their gate to src/lib/automations/ and never ran it.
  listAccountsDueWeeklyReport: async () => [],
  // The owner brief (F-082), every tick: nothing is subscribed here; the writes are loud if a row ever is.
  listDueBriefSubscriptions: async () => [],
  claimBriefDay: async () => { throw new Error("route.test: no brief is due"); },
  releaseBriefDay: async () => { throw new Error("route.test: no brief is due"); },
  stampBriefOutcome: async () => { throw new Error("route.test: no brief is due"); },
  listAccountsForWeeklyRollup: async () => [],
  getAgencyReportTarget: async () => null,
  stampWeeklyReportSent: async () => { throw new Error("route.test: no account is due"); },
  stampAgencyReportSent: async () => { throw new Error("route.test: no agency send is due"); },
  getVoiceProfile: async () => null,
  // No site is due here; these exist so a future change that makes one due
  // fails loudly instead of tripping vitest's missing-export throw.
  writeTrafficDay: async () => { throw new Error("route.test: no site is due"); },
  stampSiteSynced: async () => { throw new Error("route.test: no site is due"); },
  stampFollowupSent: (...a: unknown[]) => stampFollowupSentMock(...a),
  // D-061: the email/SMS gates' own account-level send switch, read for
  // every real send this route makes through `ctx.email`/`ctx.sms`. Allowed
  // by default — this is a bare factory mock, so an unlisted export throws.
  isAccountOutboundSuppressed: async () => false,
  // The review-request pass runs on the same harness; with nothing due it
  // makes exactly one query. Enumerated because a factory mock THROWS on any
  // export it does not define — including the constant the gate module reads
  // at import time.
  listDueReviewRequests: async () => [],
  stampReviewRequested: async () => undefined,
  countReviewRequestsSince: async () => 0,
  stampReviewRequestSmsFailed: async () => undefined,
  // F-072: the check-in's To-do sweep runs under the same key, every tick: no not-great answer is waiting here.
  // Registering a read and NOT mocking it makes the key `errored: 1` in every exact body below.
  listCheckinsMissingTask: async () => [],
  // The no-show nudge pass (Milestone B): same shape, one idle read.
  listDueNoShowNudges: async () => [],
  stampNoShowNudged: async () => undefined,
  stampNoShowNudgeSmsFailed: async () => undefined,
  countNoShowNudgesSince: async () => 0,
  NO_SHOW_NUDGE_MAX_AGE_MS: 37 * 60 * 60 * 1000,
  // The SMS reminder pass (Milestone B).
  listDueSmsReminders: async () => [],
  stampSmsReminderSent: async () => undefined,
  stampSmsReminderFailed: async () => undefined,
  // The referral-ask pass (part B). `REFERRAL_ASK_MAX_AGE_MS` is read at
  // IMPORT TIME by the gate module, and this is a BARE factory mock (no
  // importOriginal), which throws on any export it does not define at the
  // moment that export is read — before any test body runs.
  listDueReferralAsks: async () => [],
  countReferralAsksSince: async () => 0,
  REFERRAL_ASK_MAX_AGE_MS: 85 * 60 * 60 * 1000,
  getDueReferralAskById: async () => { throw new Error("route.test: nothing is due"); },
  stampReferralAsked: async () => { throw new Error("route.test: nothing is due"); },
  stampReferralAskSmsFailed: async () => { throw new Error("route.test: nothing is due"); },
  // The reactivation pass (part B). EMAIL ONLY, so no sender gate and no
  // message row. `listDueReactivations` is the only one of these six this
  // suite REQUIRES — MEASURED, not assumed: delete it and the mock's proxy
  // throws `No "listDueReactivations" export is defined`, the pass reports
  // `errored: 1` and all seven whole-body equalities red. Delete any of the
  // other five and all 30 stay green, because vitest's proxy throws when an
  // export is DEREFERENCED, not when the importing module is loaded, and
  // nothing is ever due here so the loop that reads them never runs. (That
  // is what separates them from `REFERRAL_ASK_MAX_AGE_MS` above, which a
  // gate module really does read at import time.)
  //
  // They stay anyway, as the loud failure a future edit deserves the moment
  // it makes a row due here. For the same reason `reactivationCutoff` is a
  // THROW and not a hand-copy of the real arithmetic: a copy would carry no
  // coverage at all while drifting silently from `automations.ts`. The
  // cutoff's real behaviour is pinned in `passes/reactivation.test.ts`
  // (importOriginal, the real function) and in the db suite.
  listDueReactivations: async () => [],
  countReactivationsSince: async () => 0,
  conversationQuietSince: async () => true,
  reactivationCutoff: () => { throw new Error("route.test: nothing is due"); },
  stampReactivationSent: async () => { throw new Error("route.test: nothing is due"); },
  getDueReactivationById: async () => { throw new Error("route.test: nothing is held"); },
  // Its home moved to @bis/db (review fix, 2026-09-22), and it was renamed
  // from `missingForReactivation` when the referral ask's email started
  // asking it too (B21). The reactivation pass reaches it through
  // reactivation-gate.ts's re-export, the referral pass straight from
  // @bis/db, and each only once an email row is due.
  missingForMarketingEmail: () => { throw new Error("route.test: nothing is due"); },
  // The quote follow-up pass (part B). QUOTE_FOLLOWUP_MAX_AGE_MS is the one
  // entry this suite REQUIRES beyond the due-list: quote-followup-gate.ts
  // reads that constant at IMPORT time, and a bare factory mock throws the
  // moment an undefined export is dereferenced, before any test body runs.
  // The two stamps and the by-id lookup are THROWS, the convention this file
  // already uses for a thing that must not happen here, so an edit that makes
  // a row due fails loudly instead of passing quietly.
  listDueQuoteFollowups: async () => [],
  latestInboundByContact: async () => new Map(),
  countQuoteFollowupsSince: async () => 0,
  QUOTE_FOLLOWUP_MAX_AGE_MS: 30 * 24 * 60 * 60 * 1000,
  stampQuoteFollowupSent: async () => { throw new Error("route.test: nothing is due"); },
  stampQuoteFollowupSmsFailed: async () => { throw new Error("route.test: nothing is due"); },
  getDueQuoteFollowupById: async () => { throw new Error("route.test: nothing is held"); },
  // The appointment-confirm pass (part B): registering a pass and NOT mocking
  // its read here makes it `errored: 1` in this route's exact-equality body.
  listDueAppointmentConfirms: async () => [],
  getDueAppointmentConfirmById: async () => { throw new Error("route.test: nothing is held"); },
  stampAppointmentConfirmAsked: async () => undefined,
  stampAppointmentConfirmSmsFailed: async () => undefined,
  ensureConversation: async () => ({ id: "convo", created: false }),
  createMessage: async () => ({ id: "msg" }),
  updateMessageStatus: async () => undefined,
  REVIEW_REQUEST_MAX_AGE_MS: 61 * 60 * 60 * 1000,
  // Task 3 (part C): the reminder and follow-up passes write the automation
  // log on every send; a no-op here. Their hours are FIXED since consent
  // PR-1 (08:00-21:00, lib/consent/hours.ts) and every tick in this suite
  // falls inside them, so the 30 route tests keep their exact bodies.
  recordAutomationLog: async () => undefined,
  // The release pass (Part C, Task 6): every tick, right after the billing pause.
  // Nothing is ever held in this suite's fixtures, so its queue is empty.
  listReleasableHolds: async () => [],
  // Consent chain PR-1: the send gate's reads and the text-back release's
  // (Global Constraint "vi.mock factories"). No text is due and nothing is
  // held in this suite, so none is ever asked; one that were would fail
  // closed and change the exact counts below.
  // Consent PR-3: the reminder and follow-up EMAILS read the ledger through
  // the email gate now, so this answers — allowed — rather than throwing
  // (a throw would fail closed into a re-hold and change every count below).
  // Still no text is due in this suite.
  readConsentState: async () => ({ state: "allowed" as const }),
  // Decision P1: the email gate reads the postal address for the review
  // request, quote follow-up and no-show nudge. None is due here (their lists
  // answer []), but the gate imports it, so the bare factory carries it.
  getMailingAddress: async () => null,
  readPhoneCountryFlag: async () => { throw new Error("route.test: no text is due"); },
  readAccountTimezone: async () => { throw new Error("route.test: no text is due"); },
  recordCarrierBlock: async () => { throw new Error("route.test: no text is due"); },
  callerInTouchSince: async () => { throw new Error("route.test: nothing is held"); },
  // The usage report (client billing), LAST in the registry. No account is
  // billed in this suite, so it reads account_billing once and returns its
  // idle counters. The rest THROW, this file's convention for a thing that
  // must not happen here, so an edit that bills an account fails loudly.
  listBilledUsageAccounts: async () => [],
  listReportableUsage: async () => { throw new Error("route.test: no account is billed"); },
  markUsageReported: async () => { throw new Error("route.test: no account is billed"); },
  staleUsageAccountIds: async () => { throw new Error("route.test: no account is billed"); },
  countExpiredUsage: async () => { throw new Error("route.test: no account is billed"); },
  // markAutomationSmsSent records each billable text's segments.
  recordUsage: async () => "recorded" as const,
  // M7a PR-3: `stripe-gateway.ts` (reached from `usage-report.ts`) spreads
  // this into a module-level const at IMPORT time (`PRICE_KEYS`), so a bare
  // factory mock has to carry it even though nothing in this suite ever
  // dereferences it through a call. The real value, from `packages/db/src/billing.ts`.
  METER_KEYS: ["voice_minutes", "sms", "ai_chats"] as const,
  // The operational floor (spec §1–2). The harness writes a heartbeat per
  // pass and one per tick; the alert pass, now LAST, reads them. Nothing is
  // failing in this suite, so it reads no rows and sends nothing; markAlerted
  // THROWS, this file's convention, so an edit that alerts here fails loudly.
  recordHeartbeat: async () => undefined,
  listHeartbeats: async () => [],
  markAlerted: async () => { throw new Error("route.test: nothing is failing"); },
  // The document scan retry pass (S-07 2a): the suite's vitest.config.ts
  // pins SCANNER_URL/SCANNER_SECRET blank, so `scannerConfig()` is null and
  // the pass never reads or writes the vault — these three THROW, this
  // file's convention for a thing that must not happen here.
  listPendingScans: async () => { throw new Error("route.test: scanner not configured"); },
  oldestPendingScanAt: async () => { throw new Error("route.test: scanner not configured"); },
  recordDocumentScan: async () => { throw new Error("route.test: scanner not configured"); },
  // S-47d (spec 5.5.2): every booking send asks the per-tick closures loader for its account. No account is
  // closed in this suite: no status row, no closed days, so every exact body below is unchanged.
  loadClosureSnapshot: async () => ({ timezone: "UTC", row: null, closedDays: [], hours: { businessHours: null, calendarHours: null } }),
  // S-47d D13b: the closure history (the switch's change log), read beside the snapshot. No change logged here.
  listBusinessStatusChanges: async () => [],
  // M7a PR-4: the billing pause, FIRST in the registry, one candidate read every tick. No account is
  // billed here, so it reads nothing; the two writers THROW, this file's convention, so an edit that
  // makes an account pausable here fails loudly instead of changing the exact bodies quietly.
  listPauseCandidates: vi.fn(async () => []),
  // F-048: the cancel-notice sweep reads its pending rows every tick. Registering a pass and NOT mocking its
  // read makes it `errored: 1` in every exact body below.
  listDueCancelNotices: async () => [],
  // F-046 part 1: the job-hold backstop reads its due holds every tick. None is waiting in this suite.
  listDueJobHolds: async () => [],
  pauseBilling: async () => { throw new Error("route.test: no account is billed"); },
  clearBillingPause: async () => { throw new Error("route.test: no account is billed"); },
  // M7a PR-4 Task 8 and S8: the usage report's hold and nightly step. The step runs with BILLING_ENFORCE on OR off
  // (S8: its comparison and invoice check do not wait for the switch), but only past a billed account, and this
  // suite has none, so the reads and writers THROW (this file's convention) and the constants are the real ones.
  USAGE_HOLD_AFTER_MS: actual.USAGE_HOLD_AFTER_MS,
  PAST_DUE_STATUSES: actual.PAST_DUE_STATUSES,
  ALERTING_VERDICTS: actual.ALERTING_VERDICTS,
  reconcileNightStart: actual.reconcileNightStart,
  listReconcilableAccounts: async () => { throw new Error("route.test: no account is billed"); },
  reconciledSince: async () => { throw new Error("route.test: no account is billed"); },
  latestReconciliations: async () => { throw new Error("route.test: no account is billed"); },
  reconciliationBefore: async () => { throw new Error("route.test: no account is billed"); },
  readUsageBands: async () => { throw new Error("route.test: no account is billed"); },
  saveReconciliation: async () => { throw new Error("route.test: no account is billed"); },
  healPermissions: async () => { throw new Error("route.test: no account is billed"); },
  mirrorSubscription: async () => { throw new Error("route.test: no account is billed"); },
  };
});

const sendMock = vi.fn();
vi.mock("@/lib/email", () => ({
  getEmailProvider: () => ({ send: (...a: unknown[]) => sendMock(...a) }),
}));

import { GET } from "./route";
import { STAMP_RETRY_DELAYS_MS } from "@/lib/booking/stamp-retry";

/** Attempts, not retries: the first try is not a retry. */
const STAMP_ATTEMPTS = STAMP_RETRY_DELAYS_MS.length + 1;

const SECRET = "test_cron_secret";
const ORIGIN = "https://app.example.com";

/**
 * Distinctive, complete fixture — same reasoning as the sibling actions
 * tests: every field the route reads gets a value a passing test could not
 * fake by coincidence (e.g. booker/account zones that render differently for
 * the same instant, in `bookerZoneWhen` below).
 */
function reminder(overrides: Record<string, unknown> = {}) {
  return {
    bookingId: "bk_1",
    accountId: "acct_1",
    contactId: "ct_1",
    startsAt: "2026-08-20T20:00:00.000Z",
    bookerTimezone: "America/Los_Angeles",
    cancelToken: "tok_abc123",
    calendarPublicId: "cal_pub_1",
    contactEmail: "booker@example.com",
    contactName: "Jamie Booker",
    accountTimezone: "America/New_York",
    branding: {
      brandName: "Acme Brand", brandLogoPath: null, brandColor: null,
      brandNeutral: null, brandCorners: null, brandType: null, brandMode: null,
      replyToEmail: "owner@acme.com",
    },
    fromEmail: null,
    meetingUrl: null,
    ...overrides,
  };
}

function req(bearer?: string) {
  return new Request(`${ORIGIN}/api/cron/reminders`, {
    headers: bearer ? { authorization: bearer } : {},
  });
}

/**
 * Same distinctive-fixture discipline as `reminder()` above, sized to
 * `DueFollowup`'s shape (Task 1, `packages/db/src/booking.ts`): `replyToEmail`
 * lives top-level here, NOT nested in `branding` the way the reminder fixture
 * carries it — that's the whole point of the top-level field (see
 * `listDueFollowups`'s doc comment), and a fixture that only set
 * `branding.replyToEmail` could not catch a route that read the wrong one.
 *
 * `endsAt` and `accountTimezone` together decide whether the send-time gate
 * lets this follow-up through at all. The default pair is "ended yesterday
 * evening, and it is now mid-morning in the account's zone" — see TICK_AT
 * below — so every pre-existing test in this file still exercises the send
 * path rather than the gate.
 */
function followup(overrides: Record<string, unknown> = {}) {
  return {
    bookingId: "bk_f1",
    accountId: "acct_1",
    contactId: "ct_1",
    startsAt: "2026-09-08T21:00:00.000Z",
    endsAt: "2026-09-08T22:00:00.000Z",     // America/New_York: Tue 18:00, the previous local day
    contactEmail: "booker@example.com",
    contactName: "Jamie Booker",
    accountTimezone: "America/New_York",
    branding: {
      brandName: "Acme Brand", brandLogoPath: null, brandColor: null,
      brandNeutral: null, brandCorners: null, brandType: null, brandMode: null,
      replyToEmail: "wrong-should-not-be-used@acme.com",
    },
    fromEmail: "hello@acme.com",
    replyToEmail: "owner@acme.com",
    followupBody: "Great seeing you!",
    language: "en",
    followupBodyEs: null,
    ...overrides,
  };
}

function bookerZoneWhen(startsAt: string, timeZone: string): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone, weekday: "short", month: "short", day: "numeric",
    hour: "numeric", minute: "2-digit", timeZoneName: "short",
  }).format(new Date(startsAt));
}

const EMPTY_RELEASE = { examined: 0, sent: 0, held: 0, skipped: 0, failed: 0, errored: 0, deferred: 0 };
// F-048: the cancel-notice sweep, right after the release pass: nothing is waiting in this suite.
const EMPTY_CANCEL_NOTICES = { sent: 0, failed: 0, expired: 0, undone: 0, elsewhere: 0, unsettled: 0, abandoned: 0, deferred: 0 };
// F-046 part 1: the job-hold backstop, right after the cancel-notice sweep: no hold is waiting in this suite.
const EMPTY_JOB_HOLDS = { sent: 0, failed: 0, quiet: 0, tooLate: 0, lost: 0, deferred: 0 };
const EMPTY_FOLLOWUPS = {
  sent: 0, failed: 0, unstamped: 0, held: 0, blocked: 0,
  skippedNoEmail: 0, waitingForMorning: 0, unresolvableTimezone: 0,
};
const EMPTY_REVIEW_REQUESTS = {
  sent: 0, failed: 0, unstamped: 0, held: 0, blocked: 0, skippedInvalidConfig: 0, skippedNoAddress: 0,
  skippedSmsGate: 0, skippedCap: 0, waitingForMorning: 0, unresolvableTimezone: 0,
  skippedRecentFailure: 0,
};
const EMPTY_REFERRAL_ASKS = {
  sent: 0, failed: 0, unstamped: 0, held: 0, blocked: 0, skippedInvalidConfig: 0, skippedNoAddress: 0,
  skippedSmsGate: 0, skippedRecentFailure: 0, skippedCap: 0,
  waitingForMorning: 0, waitingForReviewRequest: 0, unresolvableTimezone: 0,
  // B21: the email channel's two marketing-email skips (the email stop
  // itself is the email gate's, consent PR-3, counted `blocked`).
  skippedNoMailingAddress: 0, skippedNoReplyTo: 0,
};
const EMPTY_NO_SHOW_NUDGES = {
  sent: 0, failed: 0, unstamped: 0, held: 0, blocked: 0, skippedInvalidConfig: 0, skippedNoAddress: 0,
  skippedSmsGate: 0, skippedRecentFailure: 0, skippedCap: 0, skippedCalendarOff: 0,
  waitingForMorning: 0, unresolvableTimezone: 0,
};
// F-082: nothing is subscribed here (no subscription can exist before the opt-in ships), so the pass reports idle counters.
const EMPTY_DAILY_BRIEF = { sent: 0, failed: 0, skippedQuiet: 0, skippedAlreadyHandled: 0, skippedNotInBand: 0, skippedNotYet: 0, skippedCap: 0, skippedBudget: 0, skippedNoOrigin: 0, skippedNoWayOut: 0, unresolvableTimezone: 0, released: 0, unstamped: 0, skippedRole: 0 };
const EMPTY_WEEKLY_CLIENT = { sent: 0, failed: 0, skippedNotMonday: 0, skippedAlreadySent: 0, skippedCap: 0, skippedBudget: 0, unresolvableTimezone: 0, unstamped: 0 };
// `skippedNoRecipient: 1`, not 0: `getAgencyReportTarget` is mocked to return
// no row here, and refusing to send with nowhere to send TO — visibly, under
// its own counter — is exactly the designed behaviour. An unset agency address
// must never look like a successful quiet tick.
const EMPTY_WEEKLY_AGENCY = { sent: 0, failed: 0, skippedNoRecipient: 1, skippedNotMonday: 0, skippedAlreadySent: 0, unresolvableTimezone: 0, unstamped: 0 };
const EMPTY_SITE_TRAFFIC = { synced: 0, daysSynced: 0, failed: 0, skippedNotYet: 0, skippedUpToDate: 0, skippedCap: 0, unresolvableTimezone: 0 };
const EMPTY_DOCUMENTS_SWEEP = { abandoned: 0, purged: 0, objectDeleteFailed: 0, rowDeleteFailed: 0 };
const EMPTY_DOCUMENTS_SCAN = { scanned: 0, clean: 0, infected: 0, unscannable: 0, stillPending: 0, unreached: 0, failed: 0, deferred: 0, breaker: 0, notConfigured: 1, requestTasks: 0 };
const EMPTY_DOCUMENTS_EXPIRY = { opened: 0, alreadyOpen: 0, failed: 0, unresolvableTimezone: 0, capped: 0, deferred: 0, healed: 0 };
const EMPTY_SMS_REMINDERS = {
  sent: 0, failed: 0, unstamped: 0, held: 0, blocked: 0, skippedNoAddress: 0, skippedSmsGate: 0,
};
const EMPTY_APPOINTMENT_CONFIRMS = {
  sent: 0, failed: 0, unstamped: 0, held: 0, blocked: 0, skippedNoAddress: 0, skippedSmsGate: 0,
  unresolvableTimezone: 0,
};
const EMPTY_REACTIVATIONS = {
  sent: 0, failed: 0, unstamped: 0, held: 0, blocked: 0,
  skippedCap: 0, skippedHeardBack: 0, waitingForMorning: 0, unresolvableTimezone: 0,
  skippedNoMailingAddress: 0, skippedNoReplyTo: 0,
};
const EMPTY_QUOTE_FOLLOWUPS = {
  sent: 0, failed: 0, unstamped: 0, held: 0, blocked: 0, skippedInvalidConfig: 0, skippedNoAddress: 0,
  skippedSmsGate: 0, skippedRecentFailure: 0, skippedCap: 0,
  waitingForMorning: 0, unresolvableTimezone: 0,
};
const EMPTY_USAGE_REPORT = {
  reported: 0, alreadyAtStripe: 0, unstamped: 0, alreadyStamped: 0, failed: 0, expired: 0, staleAccounts: 0,
  skippedNoStripe: 0, stoppedOnCap: 0, stoppedOnError: 0, stoppedOnBudget: 0,
  remirrored: 0, reconciled: 0, mismatched: 0, heldStamped: 0, heldSent: 0, reconcileFailed: 0, reconcileSkippedBudget: 0,
};
const EMPTY_OPS_WATCH = { alerted: 0, recovered: 0, sent: 0, failed: 0, unmarked: 0 };
// F-115: the record-changes audit (recordChangesAuditPass) calls `ctx.db.from(...)` directly; this
// suite's `serviceDb` mock returns `{}`, so that call throws `TypeError: ctx.db.from is not a
// function` on every tick, caught by the harness's own try/catch (harness.ts's `runPass`), which
// reports a pass that rejected outright as `{ errored: 1 }` under its own key — never a clean pass.
const EMPTY_RECORD_CHANGES_AUDIT = { errored: 1 };
/** M7a PR-4: the billing pause, FIRST in the registry; no account is billed here. */
const EMPTY_BILLING_PAUSE = { paused: 0, unpaused: 0, raced: 0, unconfirmed: 0, failed: 0, wouldPause: 0, wouldUnpause: 0 };

/**
 * The route reads `new Date()` to decide whether a follow-up's morning has
 * arrived, so the clock has to be pinned or every follow-up test below would
 * pass or fail depending on the hour the suite happened to run at.
 *
 * 2026-09-09T14:00:00Z is 10:00 in America/New_York (EDT) — mid-morning, and
 * the `followup()` fixture's meeting ended the previous local evening, so the
 * gate opens. Only `Date` is faked: the route awaits real promises and faking
 * timers wholesale would stall them.
 */
const TICK_AT = new Date("2026-09-09T14:00:00Z");

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(TICK_AT);
  listDueRemindersMock.mockReset().mockResolvedValue([]);
  stampReminderSentMock.mockReset().mockResolvedValue(undefined);
  listDueFollowupsMock.mockReset().mockResolvedValue([]);
  stampFollowupSentMock.mockReset().mockResolvedValue(undefined);
  sendMock.mockReset().mockResolvedValue({ providerMessageId: "prov_1" });
  process.env.CRON_SECRET = SECRET;
  delete process.env.APP_ORIGIN;
});

afterEach(() => {
  vi.useRealTimers();
});

describe("GET /api/cron/reminders", () => {
  it("503s with no detail and makes zero queries when CRON_SECRET is unset", async () => {
    delete process.env.CRON_SECRET;
    const res = await GET(req(`Bearer ${SECRET}`));
    expect(res.status).toBe(503);
    expect(await res.text()).toBe("");
    expect(listDueRemindersMock).not.toHaveBeenCalled();
  });

  it("401s and makes zero queries on a wrong bearer", async () => {
    const res = await GET(req("Bearer wrong-secret"));
    expect(res.status).toBe(401);
    expect(listDueRemindersMock).not.toHaveBeenCalled();
  });

  it("401s and makes zero queries when the authorization header is missing", async () => {
    const res = await GET(req());
    expect(res.status).toBe(401);
    expect(listDueRemindersMock).not.toHaveBeenCalled();
  });

  it("sends both, stamps only the success, and reports {sent:1,failed:1} when the first send throws", async () => {
    // The send-then-stamp pin: a mutant that stamps before sending would
    // make `stampReminderSentMock` see BOTH booking ids, since the stamp for
    // "bk_fail" would fire before its send ever threw.
    const failing = reminder({ bookingId: "bk_fail", contactEmail: "fail@example.com" });
    const succeeding = reminder({ bookingId: "bk_ok", contactEmail: "ok@example.com" });
    listDueRemindersMock.mockResolvedValue([failing, succeeding]);
    sendMock
      .mockRejectedValueOnce(new Error("provider down"))
      .mockResolvedValueOnce({ providerMessageId: "p1" });

    const res = await GET(req(`Bearer ${SECRET}`));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body).toEqual({ sent: 1, failed: 1, unstamped: 0, held: 0, blocked: 0, billingPause: EMPTY_BILLING_PAUSE, releaseHeld: EMPTY_RELEASE, cancelNotices: EMPTY_CANCEL_NOTICES, jobHolds: EMPTY_JOB_HOLDS, followups: EMPTY_FOLLOWUPS, reviewRequests: EMPTY_REVIEW_REQUESTS, referralAsks: EMPTY_REFERRAL_ASKS, noShowNudges: EMPTY_NO_SHOW_NUDGES, smsReminders: EMPTY_SMS_REMINDERS, appointmentConfirms: EMPTY_APPOINTMENT_CONFIRMS, reactivations: EMPTY_REACTIVATIONS, quoteFollowups: EMPTY_QUOTE_FOLLOWUPS, siteTraffic: EMPTY_SITE_TRAFFIC, documentsSweep: EMPTY_DOCUMENTS_SWEEP, documentsScan: EMPTY_DOCUMENTS_SCAN, documentsExpiry: EMPTY_DOCUMENTS_EXPIRY, dailyOwnerBrief: EMPTY_DAILY_BRIEF, weeklyClientReport: EMPTY_WEEKLY_CLIENT, weeklyAgencyReport: EMPTY_WEEKLY_AGENCY, recordChangesAudit: EMPTY_RECORD_CHANGES_AUDIT, usageReport: EMPTY_USAGE_REPORT, opsWatch: EMPTY_OPS_WATCH });
    expect(stampReminderSentMock).toHaveBeenCalledTimes(1);
    expect(stampReminderSentMock).toHaveBeenCalledWith(expect.anything(), "bk_ok");
    expect(stampReminderSentMock).not.toHaveBeenCalledWith(expect.anything(), "bk_fail");
  });

  it("retries a transient reminder stamp failure instead of leaving the row to re-mail the booker", async () => {
    // THE COST OF ONE FAILED STAMP AT THIS CADENCE. `listDueReminders`' window
    // is 75 minutes wide, so an unstamped row comes back on 5-6 consecutive
    // ticks and this booker gets 5-6 identical reminders 15 minutes apart. A
    // stamp failure is transient (a connection blip on a write that a
    // just-succeeded send proves the connection can carry), so it is retried.
    //
    // The send must NOT be repeated by the retry — only the stamp.
    const one = reminder({ bookingId: "bk_flaky_stamp" });
    listDueRemindersMock.mockResolvedValue([one]);
    stampReminderSentMock
      .mockRejectedValueOnce(new Error("connection reset"))
      .mockResolvedValueOnce(undefined);

    const res = await GET(req(`Bearer ${SECRET}`));
    const body = await res.json();

    expect(body).toEqual({ sent: 1, failed: 0, unstamped: 0, held: 0, blocked: 0, billingPause: EMPTY_BILLING_PAUSE, releaseHeld: EMPTY_RELEASE, cancelNotices: EMPTY_CANCEL_NOTICES, jobHolds: EMPTY_JOB_HOLDS, followups: EMPTY_FOLLOWUPS, reviewRequests: EMPTY_REVIEW_REQUESTS, referralAsks: EMPTY_REFERRAL_ASKS, noShowNudges: EMPTY_NO_SHOW_NUDGES, smsReminders: EMPTY_SMS_REMINDERS, appointmentConfirms: EMPTY_APPOINTMENT_CONFIRMS, reactivations: EMPTY_REACTIVATIONS, quoteFollowups: EMPTY_QUOTE_FOLLOWUPS, siteTraffic: EMPTY_SITE_TRAFFIC, documentsSweep: EMPTY_DOCUMENTS_SWEEP, documentsScan: EMPTY_DOCUMENTS_SCAN, documentsExpiry: EMPTY_DOCUMENTS_EXPIRY, dailyOwnerBrief: EMPTY_DAILY_BRIEF, weeklyClientReport: EMPTY_WEEKLY_CLIENT, weeklyAgencyReport: EMPTY_WEEKLY_AGENCY, recordChangesAudit: EMPTY_RECORD_CHANGES_AUDIT, usageReport: EMPTY_USAGE_REPORT, opsWatch: EMPTY_OPS_WATCH });
    expect(stampReminderSentMock).toHaveBeenCalledTimes(2);
    expect(sendMock).toHaveBeenCalledTimes(1);
  });

  it("gives up on a reminder stamp after a bounded number of attempts, still counting the send as sent", async () => {
    // The residual exposure, stated as a test: the retry SHRINKS the duplicate
    // window, it does not close it. When every attempt fails the row is left
    // unstamped on purpose (send-then-stamp is the deliberate trade — see
    // `stampReminderSent`'s doc comment) and reported so triage can see it.
    //
    // Bounded is the load-bearing word: an unbounded retry inside a cron tick
    // would strand every row queued behind this one.
    const one = reminder({ bookingId: "bk_unstamped" });
    listDueRemindersMock.mockResolvedValue([one]);
    sendMock.mockResolvedValueOnce({ providerMessageId: "p1" });
    stampReminderSentMock.mockRejectedValue(new Error("db unavailable"));

    const res = await GET(req(`Bearer ${SECRET}`));
    const body = await res.json();

    // Counted as sent, never as failed: folding the stamp into the outer catch
    // would misreport a stamp failure as a send failure in triage.
    expect(body).toEqual({ sent: 1, failed: 0, unstamped: 1, held: 0, blocked: 0, billingPause: EMPTY_BILLING_PAUSE, releaseHeld: EMPTY_RELEASE, cancelNotices: EMPTY_CANCEL_NOTICES, jobHolds: EMPTY_JOB_HOLDS, followups: EMPTY_FOLLOWUPS, reviewRequests: EMPTY_REVIEW_REQUESTS, referralAsks: EMPTY_REFERRAL_ASKS, noShowNudges: EMPTY_NO_SHOW_NUDGES, smsReminders: EMPTY_SMS_REMINDERS, appointmentConfirms: EMPTY_APPOINTMENT_CONFIRMS, reactivations: EMPTY_REACTIVATIONS, quoteFollowups: EMPTY_QUOTE_FOLLOWUPS, siteTraffic: EMPTY_SITE_TRAFFIC, documentsSweep: EMPTY_DOCUMENTS_SWEEP, documentsScan: EMPTY_DOCUMENTS_SCAN, documentsExpiry: EMPTY_DOCUMENTS_EXPIRY, dailyOwnerBrief: EMPTY_DAILY_BRIEF, weeklyClientReport: EMPTY_WEEKLY_CLIENT, weeklyAgencyReport: EMPTY_WEEKLY_AGENCY, recordChangesAudit: EMPTY_RECORD_CHANGES_AUDIT, usageReport: EMPTY_USAGE_REPORT, opsWatch: EMPTY_OPS_WATCH });
    expect(stampReminderSentMock).toHaveBeenCalledTimes(STAMP_ATTEMPTS);
    expect(sendMock).toHaveBeenCalledTimes(1);
  });

  it("retries only the survivor on the next invocation, once the mock reflects the earlier stamp", async () => {
    // Simulates the second cron tick: `listDueReminders` now returns only the
    // reminder that was never stamped, exactly what a real dedupe-by-column
    // query would do once the successful one carries `reminder_sent_at`.
    const survivor = reminder({ bookingId: "bk_fail", contactEmail: "fail@example.com" });
    listDueRemindersMock.mockResolvedValue([survivor]);
    sendMock.mockResolvedValue({ providerMessageId: "p2" });

    const res = await GET(req(`Bearer ${SECRET}`));
    const body = await res.json();

    expect(body).toEqual({ sent: 1, failed: 0, unstamped: 0, held: 0, blocked: 0, billingPause: EMPTY_BILLING_PAUSE, releaseHeld: EMPTY_RELEASE, cancelNotices: EMPTY_CANCEL_NOTICES, jobHolds: EMPTY_JOB_HOLDS, followups: EMPTY_FOLLOWUPS, reviewRequests: EMPTY_REVIEW_REQUESTS, referralAsks: EMPTY_REFERRAL_ASKS, noShowNudges: EMPTY_NO_SHOW_NUDGES, smsReminders: EMPTY_SMS_REMINDERS, appointmentConfirms: EMPTY_APPOINTMENT_CONFIRMS, reactivations: EMPTY_REACTIVATIONS, quoteFollowups: EMPTY_QUOTE_FOLLOWUPS, siteTraffic: EMPTY_SITE_TRAFFIC, documentsSweep: EMPTY_DOCUMENTS_SWEEP, documentsScan: EMPTY_DOCUMENTS_SCAN, documentsExpiry: EMPTY_DOCUMENTS_EXPIRY, dailyOwnerBrief: EMPTY_DAILY_BRIEF, weeklyClientReport: EMPTY_WEEKLY_CLIENT, weeklyAgencyReport: EMPTY_WEEKLY_AGENCY, recordChangesAudit: EMPTY_RECORD_CHANGES_AUDIT, usageReport: EMPTY_USAGE_REPORT, opsWatch: EMPTY_OPS_WATCH });
    expect(sendMock).toHaveBeenCalledTimes(1);
    expect(stampReminderSentMock).toHaveBeenCalledWith(expect.anything(), "bk_fail");
  });

  it("builds the cancel url from the request's own origin, the calendar public id, and the cancel token", async () => {
    const one = reminder({ calendarPublicId: "cal_pub_xyz", cancelToken: "tok_zzz999" });
    listDueRemindersMock.mockResolvedValue([one]);

    await GET(req(`Bearer ${SECRET}`));

    const sendArgs = sendMock.mock.calls[0]![0] as { body: string };
    expect(sendArgs.body).toContain(`${ORIGIN}/b/cal_pub_xyz/cancel/tok_zzz999`);
  });

  // The deliverability-saga fix (2026-08-27): a cron tick has no browser
  // behind it, so req.url's origin is the deployment's own vercel.app URL —
  // exactly the link/sender mismatch Gmail silently discarded mail over. When
  // APP_ORIGIN is set it must win over that request-derived origin, same as
  // the prior test proves the request-derived fallback still works when unset.
  it("builds the cancel url from APP_ORIGIN instead of the request's origin when it's set", async () => {
    process.env.APP_ORIGIN = "https://app.bis-rgv.com";
    const one = reminder({ calendarPublicId: "cal_pub_xyz", cancelToken: "tok_zzz999" });
    listDueRemindersMock.mockResolvedValue([one]);

    await GET(req(`Bearer ${SECRET}`));

    const sendArgs = sendMock.mock.calls[0]![0] as { body: string };
    expect(sendArgs.body).toContain("https://app.bis-rgv.com/b/cal_pub_xyz/cancel/tok_zzz999");
    expect(sendArgs.body).not.toContain(ORIGIN);
  });

  it("formats the when-string in the BOOKER's stored zone, distinct from the account's zone", async () => {
    const startsAt = "2026-08-20T20:00:00.000Z";
    const one = reminder({
      startsAt, bookerTimezone: "America/Los_Angeles", accountTimezone: "America/New_York",
    });
    listDueRemindersMock.mockResolvedValue([one]);

    await GET(req(`Bearer ${SECRET}`));

    const bookerWhen = bookerZoneWhen(startsAt, "America/Los_Angeles");
    const accountWhen = bookerZoneWhen(startsAt, "America/New_York");
    expect(bookerWhen).not.toBe(accountWhen); // guards the fixture itself

    const sendArgs = sendMock.mock.calls[0]![0] as { body: string };
    expect(sendArgs.body).toContain(bookerWhen);
    expect(sendArgs.body).not.toContain(accountWhen);
  });

  it("carries the account's from_email as fromAddress on the send (M4d: reminders are customer-facing outbound)", async () => {
    const withFrom = reminder({ fromEmail: "hello@acme.com" });
    listDueRemindersMock.mockResolvedValue([withFrom]);

    await GET(req(`Bearer ${SECRET}`));

    expect(sendMock).toHaveBeenCalledWith(
      expect.objectContaining({ fromAddress: "hello@acme.com" }),
    );
  });

  it("sends with fromAddress undefined when the account has no from_email set", async () => {
    const noFrom = reminder({ fromEmail: null });
    listDueRemindersMock.mockResolvedValue([noFrom]);

    await GET(req(`Bearer ${SECRET}`));

    // objectContaining alone can't distinguish "key absent" from "key present
    // with value undefined" — a mutant that stops passing fromAddress at all
    // would still satisfy it. Assert directly on the captured arg.
    const call = sendMock.mock.calls[0]![0] as { fromAddress?: string };
    expect(call.fromAddress).toBeUndefined();
  });

  it("carries meetingUrl into the sent reminder's join link when present, omits it when null", async () => {
    const withUrl = reminder({ bookingId: "bk_video", meetingUrl: "https://meet.example.com/room-1" });
    const withoutUrl = reminder({ bookingId: "bk_plain", contactEmail: "plain@example.com" });
    listDueRemindersMock.mockResolvedValue([withUrl, withoutUrl]);

    await GET(req(`Bearer ${SECRET}`));

    const [firstCall, secondCall] = sendMock.mock.calls as { body: string }[][];
    expect(firstCall![0]!.body).toContain("https://meet.example.com/room-1");
    expect(secondCall![0]!.body).not.toContain("Join your video meeting");
  });

  it("counts a reminder with no contact email as a failure, without stamping it", async () => {
    const noEmail = reminder({ bookingId: "bk_noemail", contactEmail: null });
    listDueRemindersMock.mockResolvedValue([noEmail]);

    const res = await GET(req(`Bearer ${SECRET}`));
    const body = await res.json();

    expect(body).toEqual({ sent: 0, failed: 1, unstamped: 0, held: 0, blocked: 0, billingPause: EMPTY_BILLING_PAUSE, releaseHeld: EMPTY_RELEASE, cancelNotices: EMPTY_CANCEL_NOTICES, jobHolds: EMPTY_JOB_HOLDS, followups: EMPTY_FOLLOWUPS, reviewRequests: EMPTY_REVIEW_REQUESTS, referralAsks: EMPTY_REFERRAL_ASKS, noShowNudges: EMPTY_NO_SHOW_NUDGES, smsReminders: EMPTY_SMS_REMINDERS, appointmentConfirms: EMPTY_APPOINTMENT_CONFIRMS, reactivations: EMPTY_REACTIVATIONS, quoteFollowups: EMPTY_QUOTE_FOLLOWUPS, siteTraffic: EMPTY_SITE_TRAFFIC, documentsSweep: EMPTY_DOCUMENTS_SWEEP, documentsScan: EMPTY_DOCUMENTS_SCAN, documentsExpiry: EMPTY_DOCUMENTS_EXPIRY, dailyOwnerBrief: EMPTY_DAILY_BRIEF, weeklyClientReport: EMPTY_WEEKLY_CLIENT, weeklyAgencyReport: EMPTY_WEEKLY_AGENCY, recordChangesAudit: EMPTY_RECORD_CHANGES_AUDIT, usageReport: EMPTY_USAGE_REPORT, opsWatch: EMPTY_OPS_WATCH });
    expect(sendMock).not.toHaveBeenCalled();
    expect(stampReminderSentMock).not.toHaveBeenCalled();
  });
});

describe("GET /api/cron/reminders — follow-up pass", () => {
  it("sends the follow-up with the company's from/reply-to, then stamps it", async () => {
    const one = followup();
    listDueFollowupsMock.mockResolvedValue([one]);

    const res = await GET(req(`Bearer ${SECRET}`));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body).toEqual({
      sent: 0, failed: 0, unstamped: 0, held: 0, blocked: 0,
      billingPause: EMPTY_BILLING_PAUSE, releaseHeld: EMPTY_RELEASE, cancelNotices: EMPTY_CANCEL_NOTICES, jobHolds: EMPTY_JOB_HOLDS,
      followups: {
        sent: 1, failed: 0, unstamped: 0, held: 0, blocked: 0,
        skippedNoEmail: 0, waitingForMorning: 0, unresolvableTimezone: 0,
      },
      reviewRequests: EMPTY_REVIEW_REQUESTS,
      referralAsks: EMPTY_REFERRAL_ASKS,
      noShowNudges: EMPTY_NO_SHOW_NUDGES,
      smsReminders: EMPTY_SMS_REMINDERS,
      appointmentConfirms: EMPTY_APPOINTMENT_CONFIRMS,
      reactivations: EMPTY_REACTIVATIONS,
      quoteFollowups: EMPTY_QUOTE_FOLLOWUPS,
      siteTraffic: EMPTY_SITE_TRAFFIC, documentsSweep: EMPTY_DOCUMENTS_SWEEP,
      documentsScan: EMPTY_DOCUMENTS_SCAN,
      documentsExpiry: EMPTY_DOCUMENTS_EXPIRY,
      dailyOwnerBrief: EMPTY_DAILY_BRIEF, weeklyClientReport: EMPTY_WEEKLY_CLIENT,
      weeklyAgencyReport: EMPTY_WEEKLY_AGENCY,
      recordChangesAudit: EMPTY_RECORD_CHANGES_AUDIT,
      usageReport: EMPTY_USAGE_REPORT,
      opsWatch: EMPTY_OPS_WATCH,
    });
    expect(sendMock).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "booker@example.com",
        fromAddress: "hello@acme.com",
        // The top-level `replyToEmail` DueFollowup carries, NOT the one
        // nested in `branding` — see the `followup()` fixture's comment.
        replyTo: "owner@acme.com",
      }),
    );
    expect(stampFollowupSentMock).toHaveBeenCalledTimes(1);
    expect(stampFollowupSentMock).toHaveBeenCalledWith(expect.anything(), "bk_f1");
  });

  it("never runs the follow-up pass ahead of the reminder pass's own result (reminders pass stays unchanged)", async () => {
    const dueReminder = reminder({ bookingId: "bk_r1" });
    const dueFollowup = followup({ bookingId: "bk_f1" });
    listDueRemindersMock.mockResolvedValue([dueReminder]);
    listDueFollowupsMock.mockResolvedValue([dueFollowup]);

    const res = await GET(req(`Bearer ${SECRET}`));
    const body = await res.json();

    expect(body).toEqual({
      sent: 1, failed: 0, unstamped: 0, held: 0, blocked: 0,
      billingPause: EMPTY_BILLING_PAUSE, releaseHeld: EMPTY_RELEASE, cancelNotices: EMPTY_CANCEL_NOTICES, jobHolds: EMPTY_JOB_HOLDS,
      followups: {
        sent: 1, failed: 0, unstamped: 0, held: 0, blocked: 0,
        skippedNoEmail: 0, waitingForMorning: 0, unresolvableTimezone: 0,
      },
      reviewRequests: EMPTY_REVIEW_REQUESTS,
      referralAsks: EMPTY_REFERRAL_ASKS,
      noShowNudges: EMPTY_NO_SHOW_NUDGES,
      smsReminders: EMPTY_SMS_REMINDERS,
      appointmentConfirms: EMPTY_APPOINTMENT_CONFIRMS,
      reactivations: EMPTY_REACTIVATIONS,
      quoteFollowups: EMPTY_QUOTE_FOLLOWUPS,
      siteTraffic: EMPTY_SITE_TRAFFIC, documentsSweep: EMPTY_DOCUMENTS_SWEEP,
      documentsScan: EMPTY_DOCUMENTS_SCAN,
      documentsExpiry: EMPTY_DOCUMENTS_EXPIRY,
      dailyOwnerBrief: EMPTY_DAILY_BRIEF, weeklyClientReport: EMPTY_WEEKLY_CLIENT,
      weeklyAgencyReport: EMPTY_WEEKLY_AGENCY,
      recordChangesAudit: EMPTY_RECORD_CHANGES_AUDIT,
      usageReport: EMPTY_USAGE_REPORT,
      opsWatch: EMPTY_OPS_WATCH,
    });
    expect(stampReminderSentMock).toHaveBeenCalledWith(expect.anything(), "bk_r1");
    expect(stampFollowupSentMock).toHaveBeenCalledWith(expect.anything(), "bk_f1");
  });

  // Send-then-stamp pin, mirroring the reminder pass's own pinned test: a
  // mutant that stamps before sending would make stampFollowupSentMock see
  // the failing booking id too, since its stamp would fire before the send
  // that's supposed to guard it ever threw.
  it("counts a failing follow-up send as failed and does NOT stamp it (send-then-stamp pin)", async () => {
    const failing = followup({ bookingId: "bk_f_fail" });
    listDueFollowupsMock.mockResolvedValue([failing]);
    sendMock.mockRejectedValueOnce(new Error("provider down"));

    const res = await GET(req(`Bearer ${SECRET}`));
    const body = await res.json();

    expect(body.followups).toEqual({
      sent: 0, failed: 1, unstamped: 0, held: 0, blocked: 0,
      skippedNoEmail: 0, waitingForMorning: 0, unresolvableTimezone: 0,
    });
    expect(stampFollowupSentMock).not.toHaveBeenCalled();
  });

  it("counts a follow-up with no contact email as skippedNoEmail, sends nothing, stamps nothing", async () => {
    const noEmail = followup({ bookingId: "bk_f_noemail", contactEmail: null });
    listDueFollowupsMock.mockResolvedValue([noEmail]);

    const res = await GET(req(`Bearer ${SECRET}`));
    const body = await res.json();

    // Distinct from the reminder pass's null-email handling: that counts
    // toward `failed`, this counts toward its own `skippedNoEmail` bucket —
    // a follow-up with no email retries harmlessly until `listDueFollowups`'
    // 37h backward window ages it out, so it is never a "failure" to report.
    // (It was 25h under the daily cron; the Pro cadence re-derived it.)
    expect(body.followups).toEqual({
      sent: 0, failed: 0, unstamped: 0, held: 0, blocked: 0,
      skippedNoEmail: 1, waitingForMorning: 0, unresolvableTimezone: 0,
    });
    expect(sendMock).not.toHaveBeenCalled();
    expect(stampFollowupSentMock).not.toHaveBeenCalled();
  });

  it("retries a transient follow-up stamp failure — the worse of the two paths by more than double", async () => {
    // The morning band is THREE HOURS wide, so an unstamped follow-up comes
    // back on ~12 consecutive ticks: up to twelve identical "great seeing
    // you" emails, 15 minutes apart, before the band closes. The reminder
    // window is 75 minutes and costs 5-6. Same fix, bigger stake.
    const one = followup({ bookingId: "bk_f_flaky_stamp" });
    listDueFollowupsMock.mockResolvedValue([one]);
    stampFollowupSentMock
      .mockRejectedValueOnce(new Error("connection reset"))
      .mockResolvedValueOnce(undefined);

    const res = await GET(req(`Bearer ${SECRET}`));
    const body = await res.json();

    expect(body.followups).toEqual({
      sent: 1, failed: 0, unstamped: 0, held: 0, blocked: 0,
      skippedNoEmail: 0, waitingForMorning: 0, unresolvableTimezone: 0,
    });
    expect(stampFollowupSentMock).toHaveBeenCalledTimes(2);
    expect(sendMock).toHaveBeenCalledTimes(1);
  });

  it("gives up on a follow-up stamp after a bounded number of attempts and counts it unstamped, not failed", async () => {
    const one = followup({ bookingId: "bk_f_unstamped" });
    listDueFollowupsMock.mockResolvedValue([one]);
    stampFollowupSentMock.mockRejectedValue(new Error("db unavailable"));

    const res = await GET(req(`Bearer ${SECRET}`));
    const body = await res.json();

    expect(body.followups).toEqual({
      sent: 1, failed: 0, unstamped: 1, held: 0, blocked: 0,
      skippedNoEmail: 0, waitingForMorning: 0, unresolvableTimezone: 0,
    });
    expect(stampFollowupSentMock).toHaveBeenCalledTimes(STAMP_ATTEMPTS);
    expect(sendMock).toHaveBeenCalledTimes(1);
  });

  it("keeps the two passes' retry budgets separate — one path exhausting its own does not spend the other's", async () => {
    // Separate loops, separate counters, separate retries. A shared or
    // short-circuiting budget would let a bad follow-up stamp suppress the
    // reminder pass's retry (or vice versa) and quietly reintroduce the
    // duplicate this whole change exists to bound.
    listDueRemindersMock.mockResolvedValue([reminder({ bookingId: "bk_r_stampfail" })]);
    listDueFollowupsMock.mockResolvedValue([followup({ bookingId: "bk_f_stampfail" })]);
    stampReminderSentMock.mockRejectedValue(new Error("db unavailable"));
    stampFollowupSentMock.mockRejectedValue(new Error("db unavailable"));

    const res = await GET(req(`Bearer ${SECRET}`));
    const body = await res.json();

    expect(body.unstamped).toBe(1);
    expect(body.followups.unstamped).toBe(1);
    expect(stampReminderSentMock).toHaveBeenCalledTimes(STAMP_ATTEMPTS);
    expect(stampFollowupSentMock).toHaveBeenCalledTimes(STAMP_ATTEMPTS);
  });

  it("falls back to the default follow-up copy when followupBody is empty", async () => {
    const one = followup({ followupBody: "" });
    listDueFollowupsMock.mockResolvedValue([one]);

    await GET(req(`Bearer ${SECRET}`));

    const sendArgs = sendMock.mock.calls[0]![0] as { body: string };
    expect(sendArgs.body).toContain(
      "Thanks for coming in! If you have any questions or want to book again, "
      + "just reply to this email.",
    );
  });
});

/**
 * The send-time gate, at the route level. `shouldSendFollowupNow` is unit
 * tested exhaustively in `lib/booking/followup-timing.test.ts`; what is worth
 * proving HERE is that the route actually consults it, feeds it the meeting's
 * END (not its start) and the ACCOUNT's zone (not the server's), and runs it
 * ahead of the no-email check.
 *
 * Every test below runs at the one pinned instant TICK_AT
 * (2026-09-09T14:00:00Z) and varies only what the gate reads.
 */
describe("GET /api/cron/reminders — follow-ups wait for the next morning", () => {
  it("holds a meeting that ended earlier the SAME morning instead of chasing it an hour later", async () => {
    // 09:00 in America/New_York, one hour before the pinned tick. The
    // candidate query returns it — it ended well inside 37h — and the gate is
    // the only thing standing between this customer and an email sent while
    // they are still in the parking lot.
    const sameMorning = followup({ bookingId: "bk_f_parking_lot", endsAt: "2026-09-09T13:00:00.000Z" });
    listDueFollowupsMock.mockResolvedValue([sameMorning]);

    const res = await GET(req(`Bearer ${SECRET}`));
    const body = await res.json();

    expect(body.followups).toEqual({
      sent: 0, failed: 0, unstamped: 0, held: 0, blocked: 0,
      skippedNoEmail: 0, waitingForMorning: 1, unresolvableTimezone: 0,
    });
    expect(sendMock).not.toHaveBeenCalled();
    expect(stampFollowupSentMock).not.toHaveBeenCalled();
  });

  it("reads the morning in each ACCOUNT's own zone, not one zone for the whole tick", async () => {
    // ONE tick, ONE meeting-end instant, two accounts. 14:00Z is 10:00 in
    // New_York (mid-morning, send) and 07:00 in Los_Angeles (still dawn,
    // wait). A route that used the server's zone, or UTC, or the first
    // account's zone for everyone would have to treat these two identically —
    // which is exactly the bug this asserts against.
    const ended = "2026-09-08T22:00:00.000Z";   // the previous local day in BOTH zones
    const eastern = followup({
      bookingId: "bk_f_east", endsAt: ended, accountTimezone: "America/New_York",
    });
    const pacific = followup({
      bookingId: "bk_f_west", endsAt: ended, accountTimezone: "America/Los_Angeles",
      contactEmail: "west@example.com",
    });
    listDueFollowupsMock.mockResolvedValue([eastern, pacific]);

    const res = await GET(req(`Bearer ${SECRET}`));
    const body = await res.json();

    expect(body.followups).toEqual({
      sent: 1, failed: 0, unstamped: 0, held: 0, blocked: 0,
      skippedNoEmail: 0, waitingForMorning: 1, unresolvableTimezone: 0,
    });
    expect(sendMock).toHaveBeenCalledTimes(1);
    expect(sendMock).toHaveBeenCalledWith(expect.objectContaining({ to: "booker@example.com" }));
    expect(stampFollowupSentMock).toHaveBeenCalledTimes(1);
    expect(stampFollowupSentMock).toHaveBeenCalledWith(expect.anything(), "bk_f_east");
  });

  it("gates on the meeting's END, not its start", async () => {
    // A long meeting: it STARTED the previous local evening — which is what
    // the default fixture uses to qualify — but did not END until 09:00 this
    // morning. A route that passed `startsAt` to the gate would send.
    const ranLate = followup({
      bookingId: "bk_f_long",
      startsAt: "2026-09-08T22:00:00.000Z",
      endsAt: "2026-09-09T13:00:00.000Z",
    });
    listDueFollowupsMock.mockResolvedValue([ranLate]);

    const res = await GET(req(`Bearer ${SECRET}`));
    const body = await res.json();

    expect(body.followups.waitingForMorning).toBe(1);
    expect(body.followups.sent).toBe(0);
    expect(sendMock).not.toHaveBeenCalled();
  });

  it("never resurrects a stale booking, even though the query still hands it over", async () => {
    // Mid-morning, previous local day, every other rule satisfied — but the
    // meeting was a week ago. This is the multi-day-outage case: the cron
    // comes back up and must not mail people about meetings they have
    // forgotten. (The 37h query window makes this unreachable in production;
    // the gate refuses independently so a future widening cannot reintroduce
    // it silently.)
    const ancient = followup({ bookingId: "bk_f_ancient", endsAt: "2026-09-02T22:00:00.000Z" });
    listDueFollowupsMock.mockResolvedValue([ancient]);

    const res = await GET(req(`Bearer ${SECRET}`));
    const body = await res.json();

    expect(body.followups.sent).toBe(0);
    expect(body.followups.waitingForMorning).toBe(1);
    expect(sendMock).not.toHaveBeenCalled();
  });

  it("counts a not-yet-morning follow-up with no email as waiting, not as skippedNoEmail", async () => {
    // Ordering pin: the gate runs BEFORE the no-email check. Otherwise every
    // emailless contact would log a skip 96 times a day for a tick that was
    // never going to send anyway.
    const noEmailNotYet = followup({
      bookingId: "bk_f_noemail_early", contactEmail: null, endsAt: "2026-09-09T13:00:00.000Z",
    });
    listDueFollowupsMock.mockResolvedValue([noEmailNotYet]);

    const res = await GET(req(`Bearer ${SECRET}`));
    const body = await res.json();

    expect(body.followups).toEqual({
      sent: 0, failed: 0, unstamped: 0, held: 0, blocked: 0,
      skippedNoEmail: 0, waitingForMorning: 1, unresolvableTimezone: 0,
    });
  });

  it("a garbage account timezone is never thrown, and the reminder pass still completes", async () => {
    // `accounts.timezone` is free text at creation. A RangeError out of the
    // gate would abort the whole tick — including the reminder pass that has
    // already mailed people by the time the follow-up loop runs.
    const junkZone = followup({ bookingId: "bk_f_junk", accountTimezone: "Mars/Olympus" });
    listDueRemindersMock.mockResolvedValue([reminder({ bookingId: "bk_r_ok" })]);
    listDueFollowupsMock.mockResolvedValue([junkZone]);

    const res = await GET(req(`Bearer ${SECRET}`));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.sent).toBe(1);
    expect(sendMock).toHaveBeenCalledTimes(1);   // the reminder only
    expect(stampReminderSentMock).toHaveBeenCalledWith(expect.anything(), "bk_r_ok");
  });

  it("refuses to send at an unknown hour: an unresolvable zone is held and counted separately", async () => {
    // ONE tick, TWO accounts, OPPOSITE verdicts — and the two are chosen so
    // the OLD behaviour had to treat them differently in exactly the wrong
    // direction. `safeZone(tz, "UTC")` silently substituted UTC for the junk,
    // and the follow-up then went out inside the 08:00-11:00 UTC band, which
    // in the Rio Grande Valley is 03:00-06:00 — a customer's phone at 3 a.m.
    //
    // At the pinned tick (14:00Z) Chicago reads 09:00, so the good account
    // sends. The broken one must be HELD, and held under its own name rather
    // than folded into `waitingForMorning`: an operator can fix a timezone,
    // but only if the difference between "not yet" and "we cannot tell you
    // when" is visible.
    const broken = followup({
      bookingId: "bk_f_badzone", accountTimezone: "Mars/Olympus",
    });
    const good = followup({
      bookingId: "bk_f_goodzone", accountTimezone: "America/Chicago",
      contactEmail: "chicago@example.com",
    });
    listDueFollowupsMock.mockResolvedValue([broken, good]);

    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await GET(req(`Bearer ${SECRET}`));
    const body = await res.json();

    expect(body.followups).toEqual({
      sent: 1, failed: 0, unstamped: 0, held: 0, blocked: 0, skippedNoEmail: 0,
      waitingForMorning: 0, unresolvableTimezone: 1,
    });
    expect(sendMock).toHaveBeenCalledTimes(1);
    expect(sendMock).toHaveBeenCalledWith(expect.objectContaining({ to: "chicago@example.com" }));
    expect(stampFollowupSentMock).toHaveBeenCalledTimes(1);
    expect(stampFollowupSentMock).toHaveBeenCalledWith(expect.anything(), "bk_f_goodzone");

    // Logged the way the route logs its other swallowed failures, and it must
    // name the booking AND the offending value — a log that only says "bad
    // timezone" cannot be acted on.
    const logged = errSpy.mock.calls.map((c) => String(c[0])).join("\n");
    expect(logged).toContain("bk_f_badzone");
    expect(logged).toContain("Mars/Olympus");
    errSpy.mockRestore();
  });

  it("still sends for an account whose timezone genuinely IS UTC — fail-closed, not fail-on-everything", async () => {
    // The guard against detecting brokenness by the FALLBACK'S VALUE. "UTC" is
    // a real zone and a legitimate setting; at 09:30Z it is inside the band.
    // A check written as `zone === "UTC" means broken` would hold this, and
    // this account would simply never get a follow-up again.
    vi.setSystemTime(new Date("2026-09-09T09:30:00Z"));
    const utcAccount = followup({ bookingId: "bk_f_utc", accountTimezone: "UTC" });
    listDueFollowupsMock.mockResolvedValue([utcAccount]);

    const res = await GET(req(`Bearer ${SECRET}`));
    const body = await res.json();

    expect(body.followups.sent).toBe(1);
    expect(body.followups.unresolvableTimezone).toBe(0);
    expect(stampFollowupSentMock).toHaveBeenCalledWith(expect.anything(), "bk_f_utc");
  });
});

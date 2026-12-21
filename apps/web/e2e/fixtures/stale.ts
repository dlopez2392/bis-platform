/**
 * What counts as an abandoned e2e fixture — and, far more importantly, what
 * does not.
 *
 * `auth.teardown.ts` only runs when a suite COMPLETES. Every killed run — a
 * Ctrl-C, a crashed dev server, a timeout that takes the process with it —
 * therefore strands a real Clerk user, a real Clerk org, real Postgres rows
 * and a real public object in Storage in the SHARED dev environment. That has
 * already cost this project a stranded Clerk identity and a public file that
 * `delete from storage.objects` cannot remove, and both had to go on a human's
 * to-do list. Cleaning up before a run is what makes cleanup unconditional;
 * cleaning up after is what makes it optional.
 *
 * This module is pure and I/O-free so the decision can be tested directly,
 * because the decision is the whole risk: everything downstream of it deletes
 * things in a database that also holds real accounts. `sweep.ts` performs no
 * matching of its own — it asks these functions and nothing else.
 */

/**
 * `E2E Client Co 1786412389258`. Anchored at both ends and the stamp is
 * exactly 13 digits, so a real company that merely STARTS with those words
 * ("E2E Client Co-op", "E2E Client Corporation") does not match, and neither
 * does a name with trailing whitespace or a second stamp appended.
 */
export const FIXTURE_ACCOUNT_RE = /^E2E Client Co (\d{13})$/;

/**
 * `E2E Co 1786412389258` — the company `blueprints.spec.ts` creates through
 * the real "Add company" dialog. `createClientAccount` names the Clerk org
 * after the name customers see, which the dialog pre-fills from the business
 * name and the spec leaves as typed, so this one string is BOTH an account
 * row and a real Clerk org, and the spec's own `finally` is the only thing that removed
 * either: a killed run stranded both where this sweep could not see them,
 * because `FIXTURE_ACCOUNT_RE` knows only the per-run fixture's name.
 * Anchored exactly as tightly: "E2E Co-op", "E2E Corp", "E2E Company" and
 * "E2E Client Co" itself are all refused by THIS pattern.
 */
export const FIXTURE_CO_ACCOUNT_RE = /^E2E Co (\d{13})$/;

/**
 * `E2E Agency Org 1786412389258` — the per-run agency user's OWN Clerk org
 * (auth.setup.ts, 2026-10-08). A Clerk org with NO account row: it exists
 * only so the agency session has an active organization without taking one
 * of the 5 seats in Test Client One's org, which every concurrent run would
 * otherwise share. Teardown deletes it; a killed run's is found here, by the
 * Clerk orgs leg. Anchored exactly as tightly as the two above.
 */
export const FIXTURE_AGENCY_ORG_RE = /^E2E Agency Org (\d{13})$/;

/**
 * `E2E Client Co ES 1786412389258` — S-10 T9's own Spanish-language e2e
 * fixture (auth.setup.ts's "authenticate as Spanish client user"), a
 * SEPARATE account and Clerk org from the shared `E2E Client Co <stamp>`
 * fixture above rather than a fourth membership added to it.
 *
 * Why separate: `staff-roles.spec.ts` hard-codes `[data-team-row]` to
 * exactly 3 (Owner, Staff, Technician) on THAT account, and
 * `listAccountTeam`/`TeamSection` (team-section.tsx) read the stored
 * `memberships` table directly, with no filter for "real person" vs
 * "e2e fixture" — a fourth real membership on that same account, Spanish or
 * not, would read as a fourth team row and red that count by name, a spec
 * this task does not own and was told not to change. A brand-new account,
 * minted and swept exactly like the shared one (own Clerk user, own org, own
 * `accounts` row, own cascade), keeps this fixture invisible to every spec
 * that already depends on the shared one's exact membership shape. Anchored
 * exactly as tightly as `FIXTURE_ACCOUNT_RE`.
 */
export const FIXTURE_CLIENT_ES_ACCOUNT_RE = /^E2E Client Co ES (\d{13})$/;

/**
 * Every account or Clerk org name a spec mints. The accounts leg and the
 * Clerk orgs leg of the sweep both ask `isStaleFixtureAccount`, which reads
 * this list, so a shape added here is swept in both systems at once (the
 * agency's org has no account row, so only the Clerk leg ever finds one).
 * `fixture-names.test.ts` walks the specs and fails on any stamped `E2E …`
 * name that no pattern here (or in the form/blueprint patterns) admits.
 */
export const FIXTURE_ACCOUNT_PATTERNS: readonly RegExp[] = [
  FIXTURE_ACCOUNT_RE, FIXTURE_CO_ACCOUNT_RE, FIXTURE_AGENCY_ORG_RE, FIXTURE_CLIENT_ES_ACCOUNT_RE,
];

/**
 * `E2E Blueprint 1786412389258`, the blueprint `blueprints.spec.ts` captures
 * from the seeded account. `blueprints` is AGENCY-scoped (migration 0007) and
 * its `source_account_id` is `on delete set null`, so no account delete ever
 * takes one of these with it — it needs its own leg.
 */
export const FIXTURE_BLUEPRINT_RE = /^E2E Blueprint (\d{13})$/;

/**
 * `e2e-client-1786412389258@example.com`, `e2e-agency-1786412389258@example.com`,
 * `e2e-staff-1786412389258@example.com`,
 * `e2e-technician-1786412389258@example.com` or
 * `e2e-spanish-1786412389258@example.com` — the five Clerk users
 * auth.setup.ts mints per run (staff and roles: the per-run client's own
 * Staff login, added alongside its Owner; F-085 part 1: its Technician
 * login, added the same way; S-10 T9: the Spanish-language fixture's own
 * Owner, on its own SEPARATE account — see FIXTURE_CLIENT_ES_ACCOUNT_RE's
 * doc comment for why it is not a fourth login on the shared fixture). The
 * alternation is non-capturing so the stamp stays capture group 1, the shape
 * `fixtureStamp`/`isStaleFixture` read for every fixture pattern.
 */
export const FIXTURE_EMAIL_RE = /^e2e-(?:client|agency|staff|technician|spanish)-(\d{13})@example\.com$/;

/**
 * `E2E Form 1789613520660` or `E2E Spam 1789613520660` — the two names
 * `forms.spec.ts` mints, always on the SEEDED account (`Test Client One`),
 * never on a per-run fixture account. That account also carries real forms
 * ("Quote request" among them), so this is anchored just as tightly as
 * `FIXTURE_ACCOUNT_RE`: exact word, exact 13 digits, exact case, nothing
 * before or after. The `Form|Spam` alternation is non-capturing so the stamp
 * stays capture group 1 — the same shape `fixtureStamp`/`isStaleFixture`
 * already read for every other fixture pattern, which is what lets
 * `isStaleFixtureForm` below be built on those instead of re-deriving the
 * staleness math a second time.
 */
export const FIXTURE_FORM_RE = /^E2E (?:Form|Spam) (\d{13})$/;

/**
 * The SQL `LIKE` prefilter sweep.ts's accounts leg, forms leg AND plans leg
 * all send to the database, before any row is handed to
 * `isStaleFixtureAccount`, `isStaleFixtureForm` or `isStaleFixturePlan` at
 * all — one string because every shape (`FIXTURE_ACCOUNT_RE`,
 * `FIXTURE_CO_ACCOUNT_RE`, `FIXTURE_FORM_RE`, `FIXTURE_PLAN_RE`) starts
 * "E2E ". A row this refuses is never fetched, so a prefilter narrower than
 * every pattern above silently starves the decision function of rows it
 * would otherwise admit: narrowing this to "E2E Client Co %" (its shape
 * before this constant existed) still left `vitest run e2e/fixtures` green,
 * because nothing exercised the network leg — it only ever stopped fetching
 * "E2E Co <stamp>" rows, which `isStaleFixtureAccount` would still have
 * admitted had they arrived. `fixture-names.test.ts` now pins this string
 * against every admitted sample name directly, so that regression reds by
 * name instead of passing silently again.
 *
 * The plans leg reuses this one rather than getting its own narrower
 * prefilter the way blueprints did: `FIXTURE_PLAN_RE` admits TWO words
 * ("Plan" and "Canary"), and SQL `LIKE` has no alternation, so nothing
 * narrower than "E2E %" can cover both without a second query. Blueprints
 * could narrow to "E2E Blueprint %" only because that leg has a single word
 * to match.
 */
export const FIXTURE_NAME_PREFILTER = "E2E %";

/**
 * The blueprints leg's own prefilter — narrower than `FIXTURE_NAME_PREFILTER`
 * because `blueprints` rows are agency-scoped and never share a table with
 * an account or a form, so nothing else needs this one widened.
 */
export const FIXTURE_BLUEPRINT_PREFILTER = "E2E Blueprint %";

/**
 * How long a fixture is left alone before it is considered abandoned.
 *
 * This is a concurrency guard, not a tidiness preference: a suite that is
 * running right now owns a fixture created seconds ago, and deleting it
 * mid-run would fail that run in a way that looks like a product bug. Full
 * runs measure 2.5–4.5 minutes cold, so 30 minutes is roughly seven times the
 * longest observed run — generous on purpose, since the cost of waiting is one
 * more sweep and the cost of being wrong is a red suite nobody can explain.
 */
export const STALE_AFTER_MS = 30 * 60 * 1000;

/**
 * The creation time embedded in a fixture's own name, or null if the name is
 * not a fixture's at all.
 *
 * Deliberately read from the NAME rather than from `created_at`: the Clerk
 * user, the Clerk org, the Postgres row and the Storage object are four
 * systems with four clocks and four notions of "created", and the stamp is the
 * one value all four were minted from in the same millisecond.
 */
export function fixtureStamp(value: string, pattern: RegExp): number | null {
  const match = pattern.exec(value);
  if (!match) return null;
  const stamp = Number(match[1]);
  // A 13-digit run of characters is not necessarily a plausible timestamp.
  // Anything before 2020 or in the future is a name that merely looks like a
  // fixture, and the safe answer to "is this ours?" is no.
  if (!Number.isFinite(stamp) || stamp < 1577836800000) return null;
  return stamp;
}

/**
 * True only for a name this suite minted, at least `maxAgeMs` ago.
 *
 * A future stamp returns FALSE — clock skew between this machine and whatever
 * created the row must never read as "very old", which is the direction that
 * deletes something in use.
 */
export function isStaleFixture(
  value: string, pattern: RegExp, now: number, maxAgeMs: number = STALE_AFTER_MS,
): boolean {
  const stamp = fixtureStamp(value, pattern);
  if (stamp === null) return false;
  const age = now - stamp;
  return age >= maxAgeMs;
}

/**
 * True only for a form name `forms.spec.ts` minted, at least `STALE_AFTER_MS`
 * ago — the same 30-minute window every other fixture uses, so a suite
 * running right now never has its own in-progress form read as abandoned.
 */
export function isStaleFixtureForm(name: string, now: number): boolean {
  return isStaleFixture(name, FIXTURE_FORM_RE, now);
}

/**
 * True only for an account (or Clerk org) name matching one of
 * `FIXTURE_ACCOUNT_PATTERNS`, at least `maxAgeMs` old. Each pattern is asked
 * on its own through `isStaleFixture`, so every one of them inherits the same
 * anchoring, plausible-stamp floor and future-stamp refusal.
 */
export function isStaleFixtureAccount(
  name: string, now: number, maxAgeMs: number = STALE_AFTER_MS,
): boolean {
  return FIXTURE_ACCOUNT_PATTERNS.some((pattern) => isStaleFixture(name, pattern, now, maxAgeMs));
}

/** True only for a blueprint name `blueprints.spec.ts` minted, at least `maxAgeMs` old. */
export function isStaleFixtureBlueprint(
  name: string, now: number, maxAgeMs: number = STALE_AFTER_MS,
): boolean {
  return isStaleFixture(name, FIXTURE_BLUEPRINT_RE, now, maxAgeMs);
}

/**
 * `E2E Plan 1786412389258` (the plan Save creates through the UI) or
 * `E2E Canary 1786412389258` (the row `plans.spec.ts`'s boundary test writes
 * straight to the table to prove a plan's name never reaches a client's
 * browser). `plans` is AGENCY-scoped exactly like `blueprints` — nothing
 * cascades it — so a killed run strands it forever without its own leg. Both
 * words share one pattern (a non-capturing alternation, same shape as
 * `FIXTURE_FORM_RE`'s `Form|Spam`) so the stamp stays capture group 1.
 */
export const FIXTURE_PLAN_RE = /^E2E (?:Plan|Canary) (\d{13})$/;

/** True only for a plan name `plans.spec.ts` minted, at least `maxAgeMs` old. */
export function isStaleFixturePlan(
  name: string, now: number, maxAgeMs: number = STALE_AFTER_MS,
): boolean {
  return isStaleFixture(name, FIXTURE_PLAN_RE, now, maxAgeMs);
}

/**
 * Storage paths are `<accountId>/logo-<digest>[-<width>x<height>].<ext>`, so the first segment is
 * the only thing tying an object to an account. An object whose account row is
 * gone is unreachable by every path in the product — nothing renders it,
 * nothing can delete it through the app — and it is public.
 */
export function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

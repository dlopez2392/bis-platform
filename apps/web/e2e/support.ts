import { type Locator, type Page, type Request, type Response, expect, test } from "@playwright/test";
import { existsSync, readFileSync } from "node:fs";
import { withAuthor, type RowAuthor } from "@bis/db";
import { contrastRatio } from "../src/lib/branding/color";
import { seededAccountMissingMessage } from "./fixtures/seeded";

/**
 * F-115: who a spec's own RAW service-client write to `contacts` says it was. No person is at the
 * keyboard for a spec's setup or cleanup, so `automation` (an e2e run, named by `via`) is the only
 * honest answer — the same reasoning sweep.ts's `SWEEP_AUTHOR` already uses for its account-cascade
 * deletes. CI's enforce-mode `record_changes` trigger (migration 0111) refuses a service-role
 * INSERT, DELETE, or an UPDATE of an audited column, on `contacts` with no `x-bis-author` header;
 * app writers such as `createContact`/`deleteContacts` already send their own and need no change
 * here. Not a client-level default: `withAuthor` sets the header on ONE query, never on a client, so
 * a spec that passes its service client into an app writer (which sends its OWN explicit header)
 * is unaffected, and nothing here ever reaches the app server under test, which builds its own
 * unheadered service client.
 */
export const E2E_AUTHOR: RowAuthor = { authorKind: "automation", authorId: null };

/** `withAuthor(builder, E2E_AUTHOR, "seed")`, spelled once for every raw contacts write a spec makes
 *  for its own setup or cleanup — "seed", not "e2e", so this stays on the plan's own `via` list
 *  (`SEED_VIA`, `packages/db/src/test/db.ts`). */
export function e2eAuthor<B extends { setHeader(name: string, value: string): B }>(builder: B): B {
  return withAuthor(builder, E2E_AUTHOR, "seed");
}

/**
 * `rgb(30, 58, 138)` — what getComputedStyle reports — back to `#1e3a8a`, so
 * a painted colour can be measured rather than only compared to a literal.
 *
 * This exists because M4b made the exact value a tenant's Submit button wears
 * a DERIVED one: it is lifted for the tenant's own surfaces, so pinning a hex
 * in a spec would either duplicate the derivation or freeze whichever answer
 * it happened to give. The property worth asserting is that it stays legible.
 */
export function hexOf(cssColor: string): string {
  const [r, g, b] = cssColor.match(/\d+/g)!.map(Number) as [number, number, number];
  return `#${[r, g, b].map((c) => c.toString(16).padStart(2, "0")).join("")}`;
}

/** The contrast ratio between two colours as getComputedStyle reports them. */
export function paintedContrast(a: string, b: string): number {
  return contrastRatio(hexOf(a), hexOf(b));
}

/**
 * The one account seeded in this environment with real data: one contact
 * (Maria Garcia) and one opportunity (Deck build). Specs that need actual
 * rows to assert against should target this account by name rather than
 * grabbing whichever company card renders first on /dashboard/accounts —
 * when stray empty accounts existed alongside it, "first card" landed on
 * an empty company and both the contacts and pipeline specs failed with
 * no table / no opportunity cards to find.
 */
export const SEEDED_ACCOUNT_NAME = "Test Client One";

/**
 * The seeded contact on that account, and the only one guaranteed to carry an
 * EMAIL ADDRESS — which the composer's email mode requires (with none on file
 * it renders "no email on this contact" and never shows a Subject field).
 *
 * Named rather than taken positionally. `listContacts` orders by `created_at`
 * descending, so `.first()` means "whoever rang most recently" — and real
 * voice calls have since created contacts on this shared account from nothing
 * but a phone number, with `email` null. That is exactly the positional-
 * locator trap `openAccountByName` above was written for, one level down:
 * `.first()` was only ever the seeded contact by accident of it being the
 * only one.
 */
export const SEEDED_CONTACT_NAME = "Maria Garcia";

/**
 * Navigates to /dashboard/accounts and opens the card for `accountName`,
 * found by its accessible name rather than position — never falling back to
 * some other account and passing (or failing) against the wrong data.
 *
 * If no such card appears, the test FAILS, naming `ci:seed`. It used to skip,
 * and a skip is a green: on a fresh or reset project — including the separate
 * CI Supabase project before its seed step has run — contacts, pipeline and
 * most of palette.spec would all have "passed" by never running. A missing
 * seed is an operator error with one fix (fixtures/seeded.ts), so the run says
 * which. `not.toHaveCount(0)` retries until the list has rendered, so a slow
 * page is not mistaken for a missing account.
 *
 * Returns only once the browser is INSIDE the account. `click()` resolves when
 * the click is dispatched, not when the client-side navigation it starts has
 * landed, and every caller acts on the account next. palette.spec.ts paid for
 * that (CI run 35776929496): its trace shows ⌘K pressed and "cal" typed while
 * the URL was still `/dashboard/accounts`, so the palette answered for the
 * agency top level — one option, "Screened calls" — and then re-answered for
 * the account when the navigation landed mid-assertion.
 */
export async function openAccountByName(page: Page, accountName: string) {
  await page.goto("/dashboard/accounts");
  const card = page.getByRole("link", { name: accountName });
  await expect(card, seededAccountMissingMessage(accountName, "on /dashboard/accounts"))
    .not.toHaveCount(0);
  await card.click();
  await expect(page).toHaveURL(/\/dashboard\/accounts\/[0-9a-f-]{36}(?:[/?#]|$)/);
}

/**
 * The per-run client fixture auth.setup.ts creates and auth.teardown.ts
 * deletes — the account for specs that MUTATE account state (calendar
 * settings, bookings). Written on 2026-08-30, the day the booking journeys'
 * "reset the calendar to disabled when done" convention wiped a LIVE video
 * exit-gate configuration on `Test Client One` twice in one afternoon: at the
 * time there was exactly ONE Supabase project, so an e2e write to the seeded
 * account WAS a production write.
 *
 * The rule outlives that reason. CI now runs on its own Supabase project
 * (#133), where `Test Client One` is created by `pnpm --filter @bis/db
 * ci:seed` rather than by hand, and a local run refuses production outright
 * (playwright.config.ts, fixtures/production-guard.ts); but the seeded
 * account is still ONE account shared by every run against that project (a
 * local run and a CI run can land on it at the same time). Specs that only need to READ
 * seeded rows (messaging's and palette's seeded contact, the "another
 * company" in client-access and client-branding) use `Test Client One`;
 * anything that changes account-level state belongs
 * here, where the whole account evaporates after the run.
 */
const CLIENT_FIXTURE_FILE = "e2e/.auth/client-fixture.json";

export function readClientFixture(): { accountId: string; companyName: string } | null {
  if (!existsSync(CLIENT_FIXTURE_FILE)) return null;
  const parsed = JSON.parse(readFileSync(CLIENT_FIXTURE_FILE, "utf-8")) as {
    accountId?: string; companyName?: string;
  };
  if (!parsed.accountId || !parsed.companyName) return null;
  return { accountId: parsed.accountId, companyName: parsed.companyName };
}

/**
 * THE rendered contact record page. Every record-page locator goes through it, never through
 * `page` alone. The route streams (its loading.tsx makes the page a Suspense boundary), and React
 * 19.2's streaming runtime parks the server's complete copy of the page in a `<div hidden id="S:n">`
 * at the end of <body> until its deferred, throttled reveal runs (`$RC` queues it on
 * requestAnimationFrame/setTimeout), which can be after `load`. On some loads React has already
 * committed its own copy into <main> by then, so for that window the document holds TWO record
 * headers: one visible, one display:none. A bare `page.locator('[data-record-action="call"]')`
 * matched both on CI (36d917f3, strict mode). Users never see the parked copy, so the page is right
 * and the query was too wide: <main> excludes the parked copies, and `:has([data-record-header])`
 * excludes loading.tsx's skeleton layout, whose header is `data-record-skeleton-header`.
 * (work-queue.spec.ts scopes to <main> for the same streamed duplicate.)
 *
 * CONVENTION: any route with a loading.tsx must scope its spec locators to <main> (through
 * `renderedPage(page)` below, or, on the contact record page, to this `recordPage(page)`), because
 * the streamed reveal can leave a hidden copy of the page outside <main>. Three instances so far:
 * website.spec.ts, work-queue.spec.ts and record-page.spec.ts. Leave portals page-wide: dialogs,
 * popover options, menus and toasts render outside <main> by design, and an absence check ("Page
 * not found") is stricter page-wide.
 */
export const RECORD_PAGE = "main [data-record-layout]:has([data-record-header])";
export function recordPage(page: Page) {
  return page.locator(RECORD_PAGE);
}

/**
 * The rendered copy of a streamed dashboard route: what the person sees, never the copy React has
 * parked (the CONVENTION above). Use it for every presence check and every action on a route with a
 * loading.tsx, in place of `page`.
 *
 * Which locators the parked copy catches, measured on a page holding both copies: a CSS
 * `page.locator(...)`, `getByText`, `getByLabel`, `getByPlaceholder` and `getByTestId` match hidden
 * elements, so each resolves to 2 and a strict action or `toContainText` throws at once, with no
 * retry. `getByRole` skips hidden elements and was never exposed. A count (`toHaveCount`) retries
 * until the parked copy is gone, so it passes late, not wrongly.
 *
 * The parked copy exists only on a full load (`goto`, `reload`): a soft navigation delivers the page
 * as data, with no parked markup. PR 425 met it on /dashboard/preferences (owner-line-setup.spec.ts,
 * e2e-shard 2, commit 3aaeac5): `[data-owner-line-status]` resolved to 2, one in <main>, one outside.
 */
export function renderedPage(page: Page) {
  return page.getByRole("main");
}

/**
 * Waits until React has attached to this element, so a click on it reaches its handler.
 *
 * A server-rendered button is visible, enabled and clickable the moment the HTML paints, long before
 * hydration gives it an onClick; Playwright's own actionability checks cannot tell the difference, so a
 * click in that gap does NOTHING, silently, and the spec then waits out its timeout for an effect (a toast,
 * a row) that was never started. documents.spec.ts names the same gap on a fresh hard navigation. React
 * stamps every DOM node it has hydrated with a `__reactProps$<random>` property (the object holding its
 * onClick), so its presence on THIS element is the signal, with no sleep and no knowledge of the component.
 * Use it before the first click on a client-component control after a `page.goto`/`page.reload`.
 */
export async function untilHydrated(target: Locator): Promise<void> {
  await expect.poll(
    () => target.evaluate((el) => Object.keys(el).some((k) => k.startsWith("__reactProps$"))),
    { message: "React has not attached to the control yet (a click now would do nothing)" },
  ).toBe(true);
}

/**
 * Why a card's own client read was refused, said in the failure itself. The record page's read routes
 * (documents, ai-summary) answer 404 with the same empty body for several different reasons (no signed-in
 * person, a session that is not an agency visit's, a contact that is not there, no live visit), so the status
 * alone cannot say which; two CI flakes (documents.spec "Take photo" and record-summary.spec "on again") each
 * failed with a bare refusal and nothing to tell the reasons apart. This reads what does: Clerk's own auth
 * verdict headers on that response (`x-clerk-auth-status`/`-reason`, never a token), the NAMES of the
 * browser's cookies (never their values), and the same read repeated at once from the page, which says whether
 * the refusal was momentary or stays.
 */
export async function explainRefusedRead(page: Page, refused: Response, what: string): Promise<string> {
  const clerk = Object.entries(refused.headers()).filter(([k]) => k.startsWith("x-clerk")).map(([k, v]) => `${k}=${v}`);
  const cookieNames = (await page.context().cookies()).map((c) => c.name).sort();
  const again = await page.evaluate(async (u) => (await fetch(u, { cache: "no-store" })).status, refused.url()).catch((e: unknown) => `threw ${String(e)}`);
  return [
    `${what} answered ${refused.status()}, not 200`,
    `body: ${(await refused.text().catch(() => "(unreadable)")).slice(0, 200)}`,
    `clerk headers: ${clerk.join(" ") || "(none)"}`,
    `cookies held: ${cookieNames.join(", ") || "(none)"}`,
    `the same read repeated from the page: ${again}`,
  ].join("\n");
}

/**
 * Opens the fixture account's Calendar page directly by id (the agency
 * session sees every account, and the id is authoritative from the fixture
 * file — no card-by-name lookup to race). Skips with a clear reason when the
 * fixture file is missing, e.g. a spec run that bypassed the setup project.
 */
export async function openFixtureCalendar(page: Page): Promise<string> {
  const fixture = readClientFixture();
  if (!fixture) {
    test.skip(true, `No client fixture at ${CLIENT_FIXTURE_FILE} — the setup project creates it; run the full suite.`);
    return "";
  }
  await page.goto(`/dashboard/accounts/${fixture.accountId}/calendar`);
  return fixture.accountId;
}

/**
 * A real Clerk session token for a fixture's CLIENT user, minted the same
 * two-call way packages/db's user-client integration test does.
 *
 * Not stubbed. The boundary under test is Clerk's claims meeting Supabase's
 * policies, so a hand-made JWT would prove nothing about either — it would
 * only prove that a token the test invented is accepted or rejected. Shared
 * by client-branding.spec.ts and automations.spec.ts.
 */
export async function mintClientToken(userId: string): Promise<string> {
  const sk = process.env.CLERK_SECRET_KEY;
  if (!sk) throw new Error("CLERK_SECRET_KEY missing — this spec cannot run hermetically");
  const headers = { Authorization: `Bearer ${sk}`, "Content-Type": "application/json" };

  const session = (await (await fetch("https://api.clerk.com/v1/sessions", {
    method: "POST", headers, body: JSON.stringify({ user_id: userId }),
  })).json()) as { id?: string };
  if (!session.id) throw new Error(`could not create a Clerk session for ${userId}`);

  const token = (await (await fetch(
    `https://api.clerk.com/v1/sessions/${session.id}/tokens`, { method: "POST", headers },
  )).json()) as { jwt?: string };
  if (!token.jwt) throw new Error("Clerk returned no jwt");
  return token.jwt;
}

/**
 * Proves a shallow-pushed URL param SURVIVES the Next router's own work after
 * a server action or `router.refresh()` — the property `?step=` and `?peek=`
 * lost when their push sites handed `window.history.state` (carrying `__NA`)
 * back to Next's patched pushState, which then never told the router the new
 * URL (next@16.2.11 `app-router.js:252-279`). The router's next refresh
 * navigated to its stale canonical URL and wrote it back to the address bar.
 *
 * Why not `waitForLoadState("networkidle")`: a pushState is not a new
 * document, and Playwright resolves a load state this document has already
 * reached at once — before anything has had a chance to strip the param — and
 * pipeline.spec.ts has already paid for networkidle on an App Router page (CI
 * run 35128151154). Why not a fixed sleep: the strip lands only after the
 * action's response and any RSC fetch the router spawns from it, and that
 * round trip has no fixed length on CI.
 *
 * So the watch starts BEFORE the triggering click, counting every router
 * request — a server action (`next-action` header) or an RSC navigation or
 * refresh (`rsc: 1`), not prefetches, which never commit a URL. The hold then
 * reads `location.search` straight from the page every 100ms and fails the
 * moment it stops matching. It passes only once ALL of these are true:
 *   - at least one router request has been seen to finish (the action itself,
 *     so a watch attached too late or a wrong header name fails loudly
 *     instead of degrading to a plain timer);
 *   - none is still in flight;
 *   - `quietMs` has passed since the last one finished — Next writes its URL
 *     in the same React commit that renders the navigation (HistoryUpdater's
 *     `useInsertionEffect`, `app-router.js:38-67`), which follows the data by
 *     a render, so a full second of quiet is an order of magnitude of margin;
 *   - `minMs` has passed since the hold began.
 */
export function watchRouterTraffic(page: Page) {
  const inFlight = new Set<Request>();
  let finished = 0;
  let lastFinishedAt = 0;
  const isRouterRequest = (req: Request) => {
    const h = req.headers();
    if ("next-router-prefetch" in h || "next-router-segment-prefetch" in h) return false;
    return "next-action" in h || h["rsc"] === "1";
  };
  const onStart = (req: Request) => { if (isRouterRequest(req)) inFlight.add(req); };
  const onEnd = (req: Request) => {
    if (inFlight.delete(req)) { finished += 1; lastFinishedAt = Date.now(); }
  };
  page.on("request", onStart);
  page.on("requestfinished", onEnd);
  page.on("requestfailed", onEnd);

  return {
    async expectSearchHeld(
      pattern: RegExp,
      { minMs = 2_000, quietMs = 1_000, timeoutMs = 30_000 } = {},
    ): Promise<void> {
      const started = Date.now();
      try {
        for (;;) {
          const search = await page.evaluate(() => window.location.search);
          expect(search, `the URL lost ${pattern} while the router settled`).toMatch(pattern);
          const now = Date.now();
          if (
            finished > 0 && inFlight.size === 0
            && now - lastFinishedAt >= quietMs && now - started >= minMs
          ) return;
          if (now - started > timeoutMs) {
            throw new Error(
              `router traffic never settled in ${timeoutMs}ms: ${finished} finished, ${inFlight.size} in flight`,
            );
          }
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
      } finally {
        page.off("request", onStart);
        page.off("requestfinished", onEnd);
        page.off("requestfailed", onEnd);
      }
    },
    /**
     * The same settle condition as `expectSearchHeld`, for a caller with no
     * URL to hold: every router request seen since this watch started (a
     * server action, or the RSC refresh it kicks off) has finished, none is
     * in flight, and a further quiet period has passed. For a caller that
     * needs a save's OWN `router.refresh()` to have actually landed before
     * trusting what happens next — a toast fires on the server action's bare
     * response, before the `router.refresh()` that response triggers has
     * delivered anything, so the toast alone is not proof the refresh is
     * done (preferences.spec.ts: ThemeCookieSync's props update only once
     * that refresh lands, asynchronously and on no fixed schedule).
     */
    async waitUntilQuiet({ minMs = 2_000, quietMs = 1_000, timeoutMs = 30_000 } = {}): Promise<void> {
      const started = Date.now();
      try {
        for (;;) {
          const now = Date.now();
          if (
            finished > 0 && inFlight.size === 0
            && now - lastFinishedAt >= quietMs && now - started >= minMs
          ) return;
          if (now - started > timeoutMs) {
            throw new Error(
              `router traffic never settled in ${timeoutMs}ms: ${finished} finished, ${inFlight.size} in flight`,
            );
          }
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
      } finally {
        page.off("request", onStart);
        page.off("requestfinished", onEnd);
        page.off("requestfailed", onEnd);
      }
    },
  };
}

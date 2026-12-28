import { existsSync, readFileSync } from "node:fs";
import { test, expect, type Page } from "./fixtures/test";
import { buildNavGroups } from "../src/lib/nav-groups";
import { readClientFixture, e2eAuthor } from "./support";
import {
  serviceDb, setClientAccess, listContacts, listForms, upsertVoiceProfile, getVoiceProfile, addTask,
  insertClosedDay, deleteClosedDay, readAccountTimezone, listClosedDaysFrom,
  createContact, ensureConversation, createMessage,
} from "@bis/db";
import { dayKey } from "../src/lib/business-status/status";
import { m } from "../src/lib/messages";
import { t } from "../src/lib/i18n/t";
import { assertNoRedirect, waitForHeaderSettled, assertHeaderChildrenInBounds } from "./shell-geometry";

/**
 * F-107 (rider part): "at phone width the sidebar opens collapsed, its
 * footer pinned, and content reflows to fit" (docs/crm-features.md §4.3,
 * the row `| 5 | F-107 (part) |`). This is the "measure, don't guess"
 * evidence the brief asked for: a sweep of every signed-in dashboard route
 * at phone width, asserting none of them scrolls the PAGE sideways. A wide
 * table, chart or code block may still scroll inside its OWN container —
 * DESIGN.md's own rule, and shadcn's <Table> (ui/table.tsx) already wraps
 * itself in `overflow-x-auto`, so this file does not re-check that; it only
 * checks the outer page.
 *
 * Runs on the "phone" Playwright project (playwright.config.ts): Chromium,
 * with `devices["iPhone 13"]`'s VIEWPORT only — never the rest of that
 * descriptor, which belongs to a real device running Safari. Each check
 * below also sets its own viewport explicitly (320 and 375, the two widths
 * DESIGN.md's rider names) rather than relying solely on the project
 * default, so the width under test is visible at the call site.
 *
 * Why the per-run CLIENT fixture, never Test Client One (the brief's own
 * instruction for this spec): Test Client One is shared with every
 * concurrent run and every other spec in this suite, so its seeded content
 * — contact count, call rows, table width — can change mid-run. A
 * content-WIDTH assertion is exactly the kind of check a shared, mutating
 * row would make flaky. The fixture account is this run's alone and this
 * file only reads it. Its in-account route list is built from
 * `buildNavGroups` (nav-groups.ts) — the same pure, tested module the real
 * sidebar renders from — rather than a second, hand-kept list that could
 * drift from the real nav.
 *
 * Two identities view the SAME fixture account: the fixture's own client
 * session (CLIENT_AUTH_FILE) for the routes a client sees, and the agency
 * session every other project in this config already defaults to
 * (AUTH_FILE — this project's own `use.storageState`, read implicitly by
 * not overriding it) for the agency-only routes a client never sees (Setup,
 * Voice, Automations, Checklist, Settings). `requireAccountAccess`
 * (lib/auth.ts) lets an agency_admin into ANY account by id, so reaching
 * the fixture account from the agency session never touches Test Client
 * One either.
 *
 * Layout width does not depend on theme — color tokens do (DESIGN.md's own
 * contrast sweep, `branding/theme.test.ts`, covers those) — so one theme is
 * enough here.
 *
 * F-107 r1 review, item 2: `client-access.spec.ts` deliberately switches
 * this SAME fixture account's `client_access_enabled` to false and leaves
 * it there (its own comment: "Deliberately not restored to true here...
 * auth.teardown.ts restores the flag... whether or not this assertion (or
 * any above it) fails") — so the client-session describe below passed only
 * because this file happened to run before that one. `automations-b.spec.ts`
 * (:35-48), `automations.spec.ts` (:40-51) and `activity.spec.ts` (:23-27)
 * all carry the identical file-level `beforeAll` for the identical reason;
 * this is the fourth.
 */

const CLIENT_AUTH_FILE = "e2e/.auth/client-state.json";
const CLIENT_FIXTURE_FILE = "e2e/.auth/client-fixture.json";

type ClientFixture = { accountId: string; clerkUserId: string };
/** Read at RUN TIME, matching automations-b.spec.ts's own `fixture()` —
 *  `readClientFixture` (support.ts) is read by many specs and deliberately
 *  narrows to `{ accountId, companyName }`; `clerkUserId` is needed here
 *  only for `setClientAccess`'s actor id, so this file reads the same JSON
 *  itself rather than widening that shared helper for one caller. */
function clientFixture(): ClientFixture | null {
  if (!existsSync(CLIENT_FIXTURE_FILE)) return null;
  const parsed = JSON.parse(readFileSync(CLIENT_FIXTURE_FILE, "utf-8")) as Partial<ClientFixture>;
  if (!parsed.accountId || !parsed.clerkUserId) return null;
  return { accountId: parsed.accountId, clerkUserId: parsed.clerkUserId };
}

/**
 * The fixture account's voice profile EXACTLY as this file found it,
 * restored in `afterAll` — the same `priorProfileCaptured` shape
 * concierge.spec.ts and forward-calls.spec.ts both use, for the identical
 * reason (F-107 r3 review, item 2): this "phone" project depends only on
 * "setup", never on "chromium", so nothing orders it against
 * forward-calls.spec.ts, setup.spec.ts or concierge.spec.ts (which all run
 * on "chromium" and rely on this SAME fixture account having no, or a
 * specific, voice profile). `priorProfileCaptured` is TRUE the moment the
 * read below succeeds, whether or not a row existed — `priorProfile`
 * staying null IS a captured state ("there was none before").
 */
let priorProfile: Awaited<ReturnType<typeof getVoiceProfile>> = null;
let priorProfileCaptured = false;
let fixtureRef: ClientFixture | null = null;

test.beforeAll(async () => {
  const fx = clientFixture();
  if (!fx) return;
  fixtureRef = fx;
  const db = serviceDb();
  await setClientAccess(db, fx.accountId, true, fx.clerkUserId);
  // F-107 r2 review, item 4: turns the topbar presence pill (DESIGN.md "AI
  // presence") on for this run's own fixture account, so the agency-only
  // describe below can check it live instead of stating it is out of
  // scope. Every other `voice_profiles` column defaults (0019_voice_
  // core.sql); the table is in `ACCOUNT_OWNED_TABLES`
  // (packages/db/src/account-teardown.ts), so auth.teardown.ts's cascade
  // removes it with the rest of the account — belt-and-braces with the
  // afterAll restore below, which runs first in the ordinary (non-killed)
  // case.
  priorProfile = await getVoiceProfile(db, fx.accountId);
  priorProfileCaptured = true;
  await upsertVoiceProfile(db, fx.accountId, { enabled: true }, fx.clerkUserId);
});

test.afterAll(async () => {
  if (!fixtureRef || !priorProfileCaptured) return;
  const db = serviceDb();
  if (priorProfile) {
    // Every column named rather than spread (concierge.spec.ts's own
    // precedent): `VoiceProfilePatch` is `Partial<Omit<VoiceProfileRow, ...>>`
    // (voice.ts:46), so omitting a column here is not a type error — naming
    // every column is what makes an omission visible to a READER of this
    // file, not to the typechecker. `forward_calls` is excluded on purpose —
    // upsertVoiceProfile refuses it; it is written only by setForwardCalls,
    // which this file never calls.
    const p = priorProfile;
    await upsertVoiceProfile(db, fixtureRef.accountId, {
      persona_name: p.persona_name, greeting_en: p.greeting_en, greeting_es: p.greeting_es,
      facts: p.facts, services: p.services, languages: p.languages,
      booking_enabled: p.booking_enabled, after_hours: p.after_hours, enabled: p.enabled,
      textback_enabled: p.textback_enabled, textback_body: p.textback_body,
      public_id: p.public_id, concierge_enabled: p.concierge_enabled,
      concierge_form_id: p.concierge_form_id, trade_module: p.trade_module,
    }, fixtureRef.clerkUserId);
  } else {
    // There was no profile before this file ran, so the only faithful
    // restore is for there to be none after. F-107 r4 review, item 3:
    // the delete's own error was ignored — destructured and thrown
    // instead, forward-calls.spec.ts's own precedent (:157-163), so a
    // failed restore surfaces as a failed `afterAll` rather than a
    // silently stranded row.
    const { error } = await db.from("voice_profiles").delete().eq("account_id", fixtureRef.accountId);
    if (error) throw new Error(`phone-width spec: voice_profiles restore-delete failed: ${error.message}`);
  }
});

const WIDTH = 375;
const NARROW_WIDTH = 320;
const HEIGHT = 844;

/**
 * F-107 r2 review, item 1: CI found a real overflow this rider's own local
 * fixture never reproduced (bis-ci's /dashboard/accounts lists every
 * account every earlier spec in that run created, with real long names and
 * zones this run's one-account fixture never has) — and the failure
 * carried no trace artifact, just a width number. Kept permanently, not
 * removed after this round: cheap (one extra `evaluate`, only when the
 * page is ALREADY failing) and names the exact element in the assertion
 * message itself, so the NEXT CI-only overflow does not need a diagnostic
 * bolted on after the fact to find out what it was.
 *
 * "Contained" mirrors assertHeaderChildrenInBounds's own reasoning:
 * an element inside an ancestor that already clips/scrolls (and is itself
 * within bounds) is not the page's own overflow cause — ui/table.tsx's
 * `overflow-x-auto` wrapper is exactly this, and flagging ITS contents
 * would blame the wrong element for a wide table that is already scrolling
 * correctly inside itself.
 */
async function findWidestOffender(page: Page, clientWidth: number): Promise<string | null> {
  return page.evaluate((vw: number) => {
    const isContained = (el: Element): boolean => {
      let node: Element | null = el.parentElement;
      while (node && node !== document.documentElement) {
        const style = getComputedStyle(node);
        const r = node.getBoundingClientRect();
        if (style.overflowX !== "visible" && r.right <= vw + 1) return true;
        node = node.parentElement;
      }
      return false;
    };
    const widest = Array.from(document.querySelectorAll("*"))
      .map((el) => ({ el, r: el.getBoundingClientRect() }))
      .filter(({ r }) => r.right > vw + 1)
      .filter(({ el }) => !isContained(el))
      .sort((a, b) => b.r.right - a.r.right)[0];
    if (!widest) return null;
    const el = widest.el as HTMLElement;
    // F-107 r3 review, item 3: `getAttribute("class")`, not `.className` —
    // on an SVG element `.className` is an SVGAnimatedString, not a
    // string; `.toString()` would print "[object SVGAnimatedString]"
    // instead of the actual class list (exactly what an earlier CI
    // offender's own text showed this diagnostic doing).
    const cls = el.getAttribute("class");
    const selector = `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ""}` +
      (cls ? `.${cls.trim().split(/\s+/)[0]}` : "");
    return `${selector} right=${Math.round(widest.r.right)} width=${Math.round(widest.r.width)} ` +
      `text="${(el.textContent || "").slice(0, 40)}"`;
  }, clientWidth);
}

// waitForHeaderSettled and assertHeaderChildrenInBounds moved to
// ./shell-geometry.ts (review round I-1, S-10 T9) and imported above,
// unchanged in behaviour, so spanish-dashboard.spec.ts's own shell G9 check
// can call the SAME header-overflow logic rather than a weaker one.

async function assertNoPageScroll(
  page: Page, route: string, width: number,
  opts: { isAgency: boolean; inAccount: boolean },
) {
  await test.step(`${route} at ${width}px`, async () => {
    await page.setViewportSize({ width, height: HEIGHT });
    await page.goto(route);
    await assertNoRedirect(page, route);
    await waitForHeaderSettled(page, opts.isAgency, opts.inAccount);
    const measured = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    if (measured.scrollWidth > measured.clientWidth) {
      const offender = await findWidestOffender(page, measured.clientWidth);
      expect(
        measured.scrollWidth,
        `${route} at ${width}px: the page is ${measured.scrollWidth}px wide, ` +
          `${measured.scrollWidth - measured.clientWidth}px past its own ` +
          `${measured.clientWidth}px viewport. Widest offender: ${offender ?? "(none found — check for sibling overlap, not overflow)"}`,
      ).toBeLessThanOrEqual(measured.clientWidth);
    }
    await assertHeaderChildrenInBounds(page, route, width);
  });
}

/**
 * The flat, top-level agency group (base === null) plus the two real agency
 * routes nav-groups.ts never lists at all: the agency's own top-level
 * dashboard (requireAgency, src/app/(dashboard)/dashboard/page.tsx) and
 * /styleguide (DESIGN.md's DoD line — not nav-reachable, but a real route
 * this rider's own DoD item points at).
 */
function topLevelAgencyRoutes(): string[] {
  // isOwner is meaningless for the agency top level (never a client
  // membership) — `false` is arbitrary here, same as every other
  // agency-session call below.
  const fromNav = buildNavGroups(null, true, false).flatMap((g) => g.items.map((i) => i.href));
  return [...fromNav, "/dashboard", "/dashboard/styleguide"];
}

test.describe("top-level agency routes (agency session, no account) — phone width", () => {
  test("every top-level route has no horizontal page scroll", async ({ page }) => {
    for (const route of topLevelAgencyRoutes()) {
      await assertNoPageScroll(page, route, WIDTH, { isAgency: true, inAccount: false });
    }
  });
});

test.describe("in-account routes, client session — phone width", () => {
  test.use({ storageState: CLIENT_AUTH_FILE });

  test("every client-visible route in this account has no horizontal page scroll", async ({ page }) => {
    const fixture = readClientFixture();
    if (!fixture) {
      test.skip(true, "No client fixture at e2e/.auth/client-fixture.json — the setup project creates it; run the full suite.");
      return;
    }
    const base = `/dashboard/accounts/${fixture.accountId}`;
    // Staff and roles (Task 8): `true` preserves this spec's existing full
    // coverage (every client-visible route, Billing included) — the e2e
    // client fixture carries no Owner/Staff role yet, so this is not
    // asserting anything about that split; a Staff-specific phone-width
    // sweep is for whichever task adds the fixture's role.
    const routes = buildNavGroups(base, false, true).flatMap((g) => g.items.map((i) => i.href));
    for (const route of routes) {
      await assertNoPageScroll(page, route, WIDTH, { isAgency: false, inAccount: true });
    }

    // F-107 r1 review, item 5: detail routes, read-only, on the fixture
    // (never Test Client One). The fixture seeds exactly one contact
    // (auth.setup.ts) — its internal id is never written to the fixture
    // file (only the name is), so it is looked up here, read-only, the same
    // way automations-b.spec.ts reads the same account directly.
    const db = serviceDb();
    const contacts = await listContacts(db, fixture.accountId, { limit: 1 });
    // F-107 r2 review, item 4: auth.setup.ts always seeds exactly one
    // contact — a silent `if (length > 0)` would quietly skip this route
    // forever if that fixture ever stopped seeding one, rather than
    // failing loudly the way a real regression should.
    expect(contacts.length, "the fixture always seeds one contact (auth.setup.ts)").toBeGreaterThan(0);
    await assertNoPageScroll(page, `${base}/contacts/${contacts[0]!.id}`, WIDTH, { isAgency: false, inAccount: true });
    // contacts/import needs no fixture data — it is the CSV wizard's own
    // first step (DESIGN.md's "CSV import" pattern: "choose a file").
    await assertNoPageScroll(page, `${base}/contacts/import`, WIDTH, { isAgency: false, inAccount: true });

    // F-107 r1 review, item 1: below `sm`, the sidebar's label spans are
    // CSS-`hidden` even when the cookie-free default (`collapsed=false`)
    // applies — the regression this round found was an EMPTY accessible
    // name on every nav link but Conversations. `getByRole` resolves by
    // accessible name, so this fails exactly the way a screen reader user
    // would experience it failing. `exact: true` (F-107 r2 review, item 5):
    // without it this would also match "Contacts" as a SUBSTRING of a
    // longer accessible name, which is not what this is proving.
    await expect(page.getByRole("link", { name: "Contacts", exact: true })).toBeVisible();
  });
});

test.describe("in-account agency-only routes, agency session on the SAME fixture account — phone width", () => {
  test("every agency-only route in this account has no horizontal page scroll", async ({ page }) => {
    const fixture = readClientFixture();
    if (!fixture) {
      test.skip(true, "No client fixture at e2e/.auth/client-fixture.json — the setup project creates it; run the full suite.");
      return;
    }
    const base = `/dashboard/accounts/${fixture.accountId}`;
    // nav-groups.ts never lists Settings or Setup: Settings is the sidebar
    // FOOTER link (app-sidebar.tsx), and Setup leaves the nav once it
    // starts (nav-groups.ts's own doc comment) — both are still real,
    // agency-only routes this rider's shell touches.
    const routes = [
      // isOwner is meaningless here too (agency session) — `false` is
      // arbitrary, same as topLevelAgencyRoutes above.
      ...buildNavGroups(base, true, false).flatMap((g) => g.items.map((i) => i.href)),
      `${base}/settings`,
      `${base}/setup`,
    ];
    for (const route of routes) {
      await assertNoPageScroll(page, route, WIDTH, { isAgency: true, inAccount: true });
    }

    // F-107 r1 review, item 5: forms/[formId], read-only, if the fixture has
    // one — auth.setup.ts publishes exactly one ("E2E Brand Form …"), so it
    // does. No call row exists anywhere in this fixture (auth.setup.ts never
    // creates one), so calls/[callId] is not exercised here — stated, not
    // silently skipped.
    const db = serviceDb();
    const forms = await listForms(db, fixture.accountId);
    // F-107 r2 review, item 4: auth.setup.ts always publishes exactly one
    // form ("E2E Brand Form …") — same reasoning as the contact above.
    expect(forms.length, "the fixture always publishes one form (auth.setup.ts)").toBeGreaterThan(0);
    await assertNoPageScroll(page, `${base}/forms/${forms[0]!.id}`, WIDTH, { isAgency: true, inAccount: true });

    // F-107 r1 review, item 1: the Settings footer link is the same
    // SidebarLink component as every nav item — same fix, same proof.
    // `exact: true` (F-107 r2 review, item 5): see the client session's
    // identical note on the Contacts check above.
    await expect(page.getByRole("link", { name: "Settings", exact: true })).toBeVisible();

    // F-107 r2 review, item 4: the topbar presence pill (DESIGN.md "AI
    // presence") does render here — `upsertVoiceProfile(..., { enabled:
    // true })` in this file's own beforeAll turns it on for the fixture
    // account. Checked here rather than "stated as out of scope": every
    // other column on `voice_profiles` defaults (0019_voice_core.sql), the
    // table is in `ACCOUNT_OWNED_TABLES` (packages/db/src/
    // account-teardown.ts), so auth.teardown.ts's cascade removes it with
    // the rest of the account — a real write, but a safe and cheap one,
    // not a read. F-107 r4 review (item 1) collapsed this page's own
    // presence text to "0 this week" below `sm` (this test runs at
    // `WIDTH` = 375px — DESIGN.md's rider's primary width, below `sm`) —
    // the full "✓ 0 calls handled this week" phrase this assertion used
    // to check for is now `hidden` there on purpose, so the check is
    // against the SAME `data-testid` wrapper `waitForHeaderSettled` (this
    // file) already proved visible above, not against either phrase's
    // own text.
    await expect(page.getByTestId("topbar-presence")).toBeVisible();
  });

  // The owner's phone screenshot (2026-10-20): every To do row at ~390px drew
  // no title at all and stacked the status chip, the assignee and the date on
  // top of each other. No page scroll resulted, so the sweep above passed. This
  // measures the row itself: the title has a real box, and the chip, date,
  // assignee and Done boxes do not intersect each other or the title. Agency
  // session (it may assign, so the picker renders), the per-run fixture
  // account, one seeded task, deleted in `finally`.
  test("a To do row stacks at 375px: the title is visible and nothing overlaps", async ({ page }) => {
    const fixture = readClientFixture();
    const fx = clientFixture();
    if (!fixture || !fx) {
      test.skip(true, "No client fixture at e2e/.auth/client-fixture.json — the setup project creates it; run the full suite.");
      return;
    }
    const db = serviceDb();
    const contacts = await listContacts(db, fixture.accountId, { limit: 1 });
    expect(contacts.length, "the fixture always seeds one contact (auth.setup.ts)").toBeGreaterThan(0);
    const title = `Phone row check ${Date.now()}: call back about the roof leak over the garage`;
    // Due yesterday: an Overdue row, the screenshot's own first bucket.
    const dueAt = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const { id: taskId } = await addTask(db, fixture.accountId, { contactId: contacts[0]!.id, title, dueAt }, fx.clerkUserId);
    try {
      await page.setViewportSize({ width: WIDTH, height: HEIGHT });
      await page.goto(`/dashboard/accounts/${fixture.accountId}/tasks`);
      // The route streams (loading.tsx): scoped to <main>, never `page` alone.
      const row = page.getByRole("main").locator("[data-work-row]").filter({ hasText: title }).first();
      await expect(row).toBeVisible({ timeout: 15_000 });
      await expect(row.locator("[data-work-row-done]")).toBeVisible();
      const boxes = await row.evaluate((li) => {
        const box = (sel: string) => {
          const el = li.querySelector(sel);
          if (!el) return null;
          const r = el.getBoundingClientRect();
          return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height };
        };
        return {
          title: box("[data-work-row-title]"),
          chip: box("[data-work-row-chip]"),
          date: box("[data-work-row-date]"),
          assignee: box('[data-work-row-actions] [data-slot="select-trigger"]'),
          done: box("[data-work-row-done]"),
        };
      });
      expect(boxes.title, "the row has no title element").not.toBeNull();
      expect(boxes.title!.width, "the title shrank to nothing").toBeGreaterThan(40);
      expect(boxes.title!.height, "the title has no height").toBeGreaterThan(0);
      const named = Object.entries(boxes) as [string, NonNullable<(typeof boxes)["title"]>][];
      for (const [name, b] of named) expect(b, `the row has no ${name} element`).not.toBeNull();
      const overlap = (a: (typeof named)[number][1], b: (typeof named)[number][1]) =>
        a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
      for (let i = 0; i < named.length; i++) {
        for (let j = i + 1; j < named.length; j++) {
          const [an, a] = named[i]!;
          const [bn, b] = named[j]!;
          expect(overlap(a, b), `${an} ${JSON.stringify(a)} overlaps ${bn} ${JSON.stringify(b)} at ${WIDTH}px`).toBe(false);
        }
      }
      // Every box stays inside the viewport too: a box pushed off-screen does
      // not overlap anything, and is no more readable for it.
      for (const [name, b] of named) {
        expect(b.left, `${name} starts left of the screen`).toBeGreaterThanOrEqual(0);
        expect(b.right, `${name} ends past the ${WIDTH}px screen`).toBeLessThanOrEqual(WIDTH);
      }
    } finally {
      const { error } = await db.from("tasks").delete().eq("id", taskId);
      if (error) throw new Error(`phone-width spec: seeded task cleanup failed: ${error.message}`);
    }
  });

  // Found on the live app (2026-12-28): the inbox's one phone column grew to its longest message preview, and the
  // sweep above missed it because the fixture's inbox is empty. Its own contact and thread, deleted in `finally`;
  // createMessage only writes the row, nothing is sent.
  test("a long message preview is cut to the screen at 320 and 375px, never the page's width", async ({ page }) => {
    const fixture = readClientFixture();
    if (!fixture) {
      test.skip(true, "No client fixture at e2e/.auth/client-fixture.json — the setup project creates it; run the full suite.");
      return;
    }
    const db = serviceDb();
    const contact = await createContact(db, fixture.accountId, { firstName: "Phone", lastName: `Preview ${Date.now()}` }, "e2e", "system");
    expect(contact.existing, "a contact of its own").toBeFalsy();
    let conversationId: string | null = null;
    try {
      conversationId = (await ensureConversation(db, fixture.accountId, contact.id, "e2e", "system")).id;
      await createMessage(db, fixture.accountId, {
        conversationId, channel: "email", direction: "outbound", status: "sent",
        body: "We can come look at the roof leak over the garage tomorrow morning. ".repeat(8),
      }, "e2e", "system");
      const route = `/dashboard/accounts/${fixture.accountId}/conversations`;
      for (const width of [NARROW_WIDTH, WIDTH]) {
        await page.setViewportSize({ width, height: HEIGHT });
        await page.goto(route);
        const row = page.getByRole("main").locator(`[data-conversation-row="${conversationId}"]`);
        await expect(row).toBeVisible({ timeout: 15_000 });
        const box = (await row.boundingBox())!;
        expect(box.x + box.width, `the row ends on screen at ${width}px`).toBeLessThanOrEqual(width);
        const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        expect(over, `${route} scrolls sideways at ${width}px`).toBeLessThanOrEqual(0);
      }
    } finally {
      if (conversationId) {
        const msgs = await db.from("messages").delete().eq("conversation_id", conversationId);
        const convo = await db.from("conversations").delete().eq("id", conversationId);
        if (msgs.error || convo.error) console.error(`phone-width spec: thread cleanup failed: ${(msgs.error ?? convo.error)!.message}`);
      }
      const { error } = await e2eAuthor(db.from("contacts").delete()).eq("id", contact.id);
      if (error) console.error(`phone-width spec: contact cleanup failed: ${error.message}`);
    }
  });

  // The Goal's stricter, parenthetical width — checked on a representative
  // subset (the shell itself, a data table, and the agency's multi-card
  // Settings page, DESIGN.md rule 8's own example) rather than every route
  // a second time, to keep this project's cost to roughly 1.3x instead of 2x.
  //
  // F-107 r1 review, item 4: /dashboard/accounts is back in this subset.
  // Every agency e2e session mints a Clerk org with no `accounts` row
  // behind it, which `lib/accounts/orphans.ts`'s orphanedOrgs() always
  // counts as an orphan, so this route's "half-created company" banner
  // renders on every run of this suite, never only on a lucky draw — and
  // its icon now stacks above the text below `sm` (accounts/page.tsx),
  // freeing the 48px the "Add as a company" button needed.
  test("a representative subset holds at the narrower 320px too", async ({ page }) => {
    const fixture = readClientFixture();
    if (!fixture) {
      test.skip(true, "No client fixture at e2e/.auth/client-fixture.json — the setup project creates it; run the full suite.");
      return;
    }
    const base = `/dashboard/accounts/${fixture.accountId}`;
    // F-107 r4 review, item 2: `inAccount` per-route, not one blanket
    // value for the whole loop — /dashboard/accounts is the top-level
    // agency list (no account, no presence pill); the rest are in this
    // SAME fixture account, which this spec's own beforeAll keeps an
    // enabled voice profile on, so their presence pill genuinely renders
    // and is worth waiting for.
    const routes: { path: string; inAccount: boolean }[] = [
      { path: "/dashboard/accounts", inAccount: false },
      { path: `${base}/dashboard`, inAccount: true },
      { path: `${base}/contacts`, inAccount: true },
      { path: `${base}/settings`, inAccount: true },
      { path: `${base}/voice`, inAccount: true },
    ];
    for (const { path, inAccount } of routes) {
      await assertNoPageScroll(page, path, NARROW_WIDTH, { isAgency: true, inAccount });
    }
  });
});

/**
 * The Ask button on a phone (owner decision, 2026-12-28): one tap from any page of the business, never resting on the
 * page's last row, and exactly one Ask button at every width. Read-only: the panel is opened and closed, nothing asked.
 */
test.describe("the floating Ask button, client session", () => {
  test.use({ storageState: CLIENT_AUTH_FILE });

  test("one tap opens the panel at 320 and 375px, it clears the end of the page, and the topbar's takes over at lg", async ({ page }) => {
    const fixture = readClientFixture();
    if (!fixture) {
      test.skip(true, "No client fixture at e2e/.auth/client-fixture.json — the setup project creates it; run the full suite.");
      return;
    }
    const base = `/dashboard/accounts/${fixture.accountId}`;
    const ask = page.getByRole("button", { name: "Ask", exact: true });
    for (const width of [NARROW_WIDTH, WIDTH]) {
      await assertNoPageScroll(page, `${base}/dashboard`, width, { isAgency: false, inAccount: true });
      await expect(ask, `exactly one Ask button at ${width}px`).toHaveCount(1);
      // Retried: the page streams in behind its skeleton, so one measurement can catch it still growing. The last
      // element that is DRAWN, since React parks zero-size streaming nodes at the end; and the shell's own room at
      // the end of the page (80px), which is what this check is about and which a skeleton already carries.
      await expect(async () => {
        const gap = await page.evaluate(() => {
          window.scrollTo(0, document.documentElement.scrollHeight);
          const main = document.querySelector("main")!;
          const fab = document.querySelector("[data-ask-fab]")!.getBoundingClientRect();
          const last = Array.from(main.children).map((el) => el.getBoundingClientRect()).filter((r) => r.height > 0).at(-1)!;
          return {
            inView: fab.left >= 0 && fab.right <= innerWidth && fab.bottom <= innerHeight,
            clear: fab.top - last.bottom, height: fab.height, room: parseFloat(getComputedStyle(main).paddingBottom),
          };
        });
        expect(gap.inView, `the button is on screen at ${width}px`).toBe(true);
        expect(gap.height, "a thumb-sized target").toBeGreaterThanOrEqual(44);
        expect(gap.room, "the page leaves room for the button").toBeGreaterThanOrEqual(80);
        expect(gap.clear, `the end of the page is above the button at ${width}px`).toBeGreaterThanOrEqual(0);
      }).toPass({ timeout: 10_000 });
      await ask.click();
      const panel = page.getByRole("dialog", { name: "Ask a question" });
      await expect(panel).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(panel).toBeHidden();
      await expect(ask, "focus comes back to the button that was tapped").toBeFocused();
    }
    await page.setViewportSize({ width: 1024, height: HEIGHT });
    await expect(ask, "exactly one Ask button at 1024px").toHaveCount(1);
    await expect(page.locator("[data-ask-fab]")).toBeHidden();
  });
});

/**
 * F-107 r5 review (item 1, CRITICAL): the r4 fix passed a CLASS STRING to
 * a Clerk `appearance.elements` key — this app's own sign-in page already
 * proved that does nothing against Clerk's unlayered structural CSS-in-JS.
 * The r5 fix (topbar.tsx) replaces it with a STYLE OBJECT carrying a
 * nested `@media` key. "It typechecks" is not proof (TypeScript does not
 * excess-property-check keys inside `elements` — the sign-in page's own
 * comment says so, and this repo has a compiling, misspelled key to show
 * it); only a computed-style read on a live node is, the same way
 * signed-out.spec.ts proves every OTHER style object on the sign-in page.
 *
 * `organizationSwitcherTrigger` is itself a styleable Clerk element (and
 * the id this fix's key is SCOPED to), so `.cl-organizationSwitcherTrigger`
 * is the unambiguous ancestor for the text container this fix targets —
 * Clerk's org list (inside the popover opened below) renders its own,
 * separate `organizationPreviewTextContainer` instances that carry no such
 * scoping and must stay unaffected.
 */
/**
 * S-47d fix round C1 (design review I1): the topbar in a CLOSED state, in Spanish, at 320 (the client),
 * 360 and 375px (both),
 * for the agency and for the client — the shapes the review measured overflowing. The indicator is the
 * switch's own menu button for both identities (an agency session and the fixture's Owner both may change
 * it), so its padding is part of what is measured.
 *
 * The closed state is a planned closed day covering the account's own today, inserted by service_role
 * (0097 grants it INSERT and DELETE on `closed_days`; it holds no UPDATE on `business_status`, so the
 * switch itself is never touched) and deleted in `finally`. Spanish is the identity's own `users.language`
 * (contact-language.spec.ts's precedent), restored in `finally` to what it was. Both write only this run's
 * fixture account and this run's own two identities, never Test Client One. Read-only otherwise.
 */
const CLOSED_WIDTHS = [NARROW_WIDTH, 360, WIDTH] as const;

async function withClosedTodayInSpanish(
  identity: { clerkUserId: string; email?: string }, run: (base: string) => Promise<void>,
) {
  const { clerkUserId } = identity;
  const fixture = readClientFixture();
  if (!fixture) {
    test.skip(true, "No client fixture at e2e/.auth/client-fixture.json — the setup project creates it; run the full suite.");
    return;
  }
  const db = serviceDb();
  const tz = (await readAccountTimezone(db, fixture.accountId)) ?? "America/Chicago";
  const today = dayKey(new Date(), tz);
  const already = (await listClosedDaysFrom(db, fixture.accountId, today)).some((r) => r.starts_on <= today);
  expect(already, "the fixture already has a closed day covering today; refusing to run on a dirty fixture").toBe(false);

  // The per-run agency user has no `users` row until it saves a preference (savePersonPreference creates
  // one), so a missing row is created here with the fixture's own email and deleted again afterwards —
  // "no row" is the state restored, exactly as preferences.spec.ts's cleanup restores NULLs.
  const prior = await db.from("users").select("language").eq("clerk_user_id", clerkUserId).maybeSingle();
  expect(prior.error, `reading the identity's language: ${prior.error?.message}`).toBeNull();
  const hadRow = prior.data !== null;
  const priorLanguage = hadRow ? (prior.data as { language: string | null }).language : null;
  let closedDayId: string | null = null;
  try {
    if (hadRow) {
      const set = await db.from("users").update({ language: "es" }).eq("clerk_user_id", clerkUserId).select("id");
      expect(set.error, `switching the identity to Spanish: ${set.error?.message}`).toBeNull();
      expect(set.data, "switching the identity to Spanish: one users row").toHaveLength(1);
    } else {
      expect(identity.email, "an identity with no users row needs its email to create one").toBeTruthy();
      const made = await db.from("users").insert({ clerk_user_id: clerkUserId, email: identity.email, language: "es" }).select("id");
      expect(made.error, `creating the identity's users row in Spanish: ${made.error?.message}`).toBeNull();
    }
    closedDayId = (await insertClosedDay(db, fixture.accountId, { starts_on: today, ends_on: today, reason: "holiday" })).id;
    await run(`/dashboard/accounts/${fixture.accountId}`);
  } finally {
    if (closedDayId) {
      const removed = await deleteClosedDay(db, fixture.accountId, closedDayId);
      expect(removed, "the closed day this test added was deleted").not.toBeNull();
    }
    if (hadRow) {
      const reset = await db.from("users").update({ language: priorLanguage }).eq("clerk_user_id", clerkUserId).select("id");
      expect(reset.error, `restoring the identity's language: ${reset.error?.message}`).toBeNull();
      expect(reset.data, "restoring the identity's language: one users row").toHaveLength(1);
    } else {
      const gone = await db.from("users").delete().eq("clerk_user_id", clerkUserId).select("id");
      expect(gone.error, `removing the users row this test created: ${gone.error?.message}`).toBeNull();
    }
  }
}

test.describe("the one switch, closed, in Spanish — phone width (S-47d fix round C1)", () => {
  // minors-1b item 1, ruling (a) then (b): (a) is already done (F-107 r5: avatar-only below sm); (b) —
  // business-status-menu.tsx's status trigger now wraps its short form to two lines (`shrink
  // whitespace-normal` overriding the base Button's `shrink-0 whitespace-nowrap`) instead of overflowing.
  // Measured on the built app: this cuts the 320px overflow from 33px ("Cerrado hoy" at 93px, 60px
  // available) to 6px — the two-line box floors at ~66px (the longest word, "Cerrado", plus the dot;
  // DESIGN.md's "dot + word" rule means that word cannot itself be split onto a third line) against the
  // ~60px still available once the search icon, theme toggle, the org switcher's avatar-only chrome and
  // the user button are laid out. Closing the remaining 6px needs a THIRD change this ruling did not
  // cover (the header's own gap/padding below `sm`, or a further Clerk element to hide) — stopped here;
  // 320px for the agency stays out of this assertion, same as before, with the smaller number on record.
  test("agency session: the closed topbar fits at 360 and 375px", async ({ page }) => {
    if (!existsSync("e2e/.auth/agency-fixture.json")) {
      test.skip(true, "No agency fixture at e2e/.auth/agency-fixture.json — the setup project creates it; run the full suite.");
      return;
    }
    const agency = JSON.parse(readFileSync("e2e/.auth/agency-fixture.json", "utf-8")) as { clerkUserId: string; email: string };
    await withClosedTodayInSpanish(agency, async (base) => {
      for (const width of [360, WIDTH] as const) {
        await assertNoPageScroll(page, `${base}/dashboard`, width, { isAgency: true, inAccount: true });
        const presence = page.locator("header").getByTestId("topbar-presence");
        await expect(presence, `the topbar says the business is closed, in Spanish, at ${width}px`).toContainText("Cerrado hoy");
        await expect(page.locator("header").getByRole("button", { name: /^Cerrado hoy\s*, Cambiar el estado de hoy$/ })).toBeVisible();
      }
    });
  });

  test.describe("client session", () => {
    test.use({ storageState: CLIENT_AUTH_FILE });

    test("the fixture's Owner: the closed topbar fits at 320, 360 and 375px", async ({ page }) => {
      const fx = clientFixture();
      if (!fx) {
        test.skip(true, "No client fixture at e2e/.auth/client-fixture.json — the setup project creates it; run the full suite.");
        return;
      }
      await withClosedTodayInSpanish({ clerkUserId: fx.clerkUserId }, async (base) => {
        for (const width of CLOSED_WIDTHS) {
          await assertNoPageScroll(page, `${base}/dashboard`, width, { isAgency: false, inAccount: true });
          await expect(page.locator("header").getByTestId("topbar-presence"), `closed, in Spanish, at ${width}px`)
            .toContainText("Cerrado hoy");
        }
      });
    });
  });
});

/**
 * minors-1b item 2: the agency's search button painted over the status indicator at 640-900px — a
 * pre-existing bug (not introduced by S-47d), measured on the built app with the search wrapper
 * collapsing to 0-5px around its own 128px button while the org name alone took 269px. Both fixes
 * (topbar.tsx's `min-w-[128px]` on the search wrapper, and a width cap on the org name's own text
 * container) are source-level; this is the browser measurement DESIGN.md's own rule asks for — box
 * overlap cannot be read from markup.
 */
test.describe("the agency's search button and the status indicator never overlap, 640-900px (minors-1b item 2)", () => {
  test("640, 768 and 900px, agency, closed, in Spanish", async ({ page }) => {
    if (!existsSync("e2e/.auth/agency-fixture.json")) {
      test.skip(true, "No agency fixture at e2e/.auth/agency-fixture.json — the setup project creates it; run the full suite.");
      return;
    }
    const agency = JSON.parse(readFileSync("e2e/.auth/agency-fixture.json", "utf-8")) as { clerkUserId: string; email: string };
    await withClosedTodayInSpanish(agency, async (base) => {
      for (const width of [640, 768, 900] as const) {
        await page.setViewportSize({ width, height: HEIGHT });
        await page.goto(`${base}/dashboard`);
        await waitForHeaderSettled(page, true, true);
        // The shell is in Spanish here (S-10 T1): the search button is named from the catalogue, never a
        // hard-coded string, so a rewording cannot leave this locator matching nothing.
        const search = page.locator("header").getByRole("button", { name: t(m, "shell.search", "es"), exact: true });
        const indicator = page.locator("header").getByRole("button", { name: /^Cerrado hoy\s*, Cambiar el estado de hoy$/ });
        await expect(search, `the search button at ${width}px`).toBeVisible();
        await expect(indicator, `the status indicator at ${width}px`).toBeVisible();
        const searchBox = await search.boundingBox();
        const indicatorBox = await indicator.boundingBox();
        expect(searchBox, `the search button has no box at ${width}px`).not.toBeNull();
        expect(indicatorBox, `the status indicator has no box at ${width}px`).not.toBeNull();
        const overlaps = searchBox!.x < indicatorBox!.x + indicatorBox!.width
          && indicatorBox!.x < searchBox!.x + searchBox!.width
          && searchBox!.y < indicatorBox!.y + indicatorBox!.height
          && indicatorBox!.y < searchBox!.y + searchBox!.height;
        expect(
          overlaps,
          `at ${width}px the search button ${JSON.stringify(searchBox)} overlaps the status indicator ${JSON.stringify(indicatorBox)}`,
        ).toBe(false);
      }
    });
  });
});

test.describe("org-switcher trigger text — F-107 r5 computed-style probe", () => {
  test("the org name is display:none at phone width, NOT none at desktop width, and the popover opens within the phone viewport", async ({ page }) => {
    await page.setViewportSize({ width: WIDTH, height: HEIGHT });
    await page.goto("/dashboard/accounts");
    await waitForHeaderSettled(page, true, false);

    const triggerText = page
      .locator(".cl-organizationSwitcherTrigger .cl-organizationPreviewTextContainer")
      .first();
    const phoneDisplay = await triggerText.evaluate((el) => getComputedStyle(el).display);
    expect(
      phoneDisplay,
      "the org name must be display:none at phone width — the style-object fix did nothing if this is not 'none'",
    ).toBe("none");

    // SAME node, desktop width, NO navigation — a CSS media query
    // re-evaluates on resize alone. This is what proves the hide is
    // `sm:`-conditional rather than an unconditional `display: none` that
    // would ALSO have satisfied the assertion above, for the wrong reason.
    await page.setViewportSize({ width: 1280, height: 900 });
    const desktopDisplay = await triggerText.evaluate((el) => getComputedStyle(el).display);
    expect(desktopDisplay, "the org name must NOT be display:none at desktop width").not.toBe("none");

    // F-107 r5 review: "does opening the org switcher show its dropdown...
    // or is it clipped by the wrapper?" The r4 wrapper (`overflow-hidden`)
    // is gone, but back at PHONE width — the width this round's fix
    // targets — prove the popover itself opens and stays on-screen.
    await page.setViewportSize({ width: WIDTH, height: HEIGHT });
    await page.locator(".cl-organizationSwitcherTrigger").first().click();
    const popover = page.locator(".cl-organizationSwitcherPopoverCard").first();
    await expect(popover).toBeVisible({ timeout: 10_000 });
    // `boundingBox()` returns `{x, y, width, height}`, not `left`/`right`
    // (TypeScript caught the wrong property names here before any browser
    // ran this file) — `x` is the left edge, so the right edge is `x + width`.
    const box = await popover.boundingBox();
    expect(box, "the org switcher's popover has no box at all").not.toBeNull();
    expect(box!.x, `the popover's left edge (${box!.x}) is off-screen`).toBeGreaterThanOrEqual(0);
    const right = box!.x + box!.width;
    expect(right, `the popover's right edge (${right}) exceeds the ${WIDTH}px viewport`).toBeLessThanOrEqual(WIDTH);
  });
});

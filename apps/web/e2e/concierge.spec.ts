import { test, expect } from "./fixtures/test";
import type { Route } from "@playwright/test";
import { existsSync, readFileSync } from "node:fs";
import { config as loadEnv } from "dotenv";
import {
  serviceDb, createForm, updateForm, getVoiceProfile, upsertVoiceProfile,
  enableConcierge, getBranding, setBranding, type VoiceProfileRow, type Branding,
  createContact, createConciergeConversation, appendConciergeTurns, setConciergeSubmission,
  createSubmission, linkSubmissionContact, ensureConversation,
} from "@bis/db";
import { conciergeStrings } from "../src/lib/concierge/strings";
import { signRenderToken, RENDER_TOKEN_FIELD } from "../src/lib/forms/guards";
import { e2eAuthor, hexOf } from "./support";
import { m } from "../src/lib/messages";

// Same two paths, same reason, as every other spec that talks to Supabase from
// the Playwright runner process directly: this file calls serviceDb() itself,
// not through a Next request, so nothing auto-loads the env for it.
loadEnv({ path: "apps/web/.env.local" });
loadEnv({ path: ".env.local" });

/**
 * The website concierge, end to end: switch it on for an account, open the
 * address the snippet would point at, and hold one exchange.
 *
 * FIXTURE DISCIPLINE. Enabling the concierge WRITES to `voice_profiles` and
 * creates a form, so this runs on the per-run client fixture
 * (auth.setup.ts / auth.teardown.ts) and never on `Test Client One` or any
 * other live account — there is one Supabase project, so an e2e write to a
 * seeded account IS a production write.
 *
 * NO REAL MODEL CALL. The turn route answers through the AI gateway
 * (lib/ai/gateway.ts), and this suite's app runs with AI_PROVIDER=fake
 * (playwright.config.ts; ci.yml's e2e job), so every turn is answered by the
 * fake provider with no key and no network. The reply test asserts the fake's
 * own marker, which pins that the chat goes through the gateway: a route that
 * called OpenAI itself would answer something else (or 503 with no key). The
 * first test is the only end-to-end proof that `enableConcierge`'s public id
 * resolves to a page that renders this client's own greeting.
 */
const CLIENT_FIXTURE_FILE = "e2e/.auth/client-fixture.json";

type ClientFixture = { accountId: string; clerkUserId: string; brandName: string };

function readFixture(): ClientFixture | null {
  if (!existsSync(CLIENT_FIXTURE_FILE)) return null;
  const parsed = JSON.parse(readFileSync(CLIENT_FIXTURE_FILE, "utf-8")) as Partial<ClientFixture>;
  if (!parsed.accountId || !parsed.clerkUserId) return null;
  return parsed as ClientFixture;
}

/** The tenant's OWN words, so "the greeting rendered" cannot be satisfied by
 *  anything the platform supplies. */
const GREETING = "Hi — ask me anything about the workshop.";

// A real build, a real database round trip per step, and one model call.
test.describe.configure({ timeout: 120_000 });

let widget: {
  publicId: string; accountId: string; formId: string; actorId: string;
} | null = null;
let skipReason = "";

/**
 * State captured incrementally through `beforeAll`, so `afterAll` can restore
 * exactly what was actually mutated even if a LATER step throws.
 *
 * IMPORTANT (review of commit 129b43f): `afterAll` used to guard its whole
 * body on `if (!widget) return`, and `widget` is assigned only after
 * `enableConcierge` — the LAST call in `beforeAll`. If `enableConcierge`
 * threw, `upsertVoiceProfile` had already overwritten the fixture account's
 * real voice profile, `widget` stayed null, and `afterAll` returned without
 * restoring it — the exact state that turned `setup.spec.ts:537` red once
 * before, on a string diff that pointed nowhere near this file (see the note
 * on `priorProfile` below). The restore must be guarded on what was actually
 * READ and WRITTEN, not on whether the LAST step succeeded.
 * `public-form-theme.spec.ts` (capture, then restore in a real `finally`) is
 * the precedent.
 */
let fixtureRef: ClientFixture | null = null;
let createdFormId: string | null = null;

/**
 * The fixture account's voice profile EXACTLY as this file found it, restored
 * in afterAll.
 *
 * Not hygiene — a correctness requirement, learned the hard way on the first
 * full run of this spec. `enableConcierge` needs a `voice_profiles` row to
 * attach to, and a row carrying a greeting and facts is what makes the setup
 * wizard's `voice_profile` step DONE (lib/setup/setup-status.ts). setup.spec.ts
 * runs on this same per-run fixture account and asserts the exact blocker list
 * a locked step names — ["Voice profile", "Phone number"] — so writing a
 * profile here and leaving it turned that spec red with a string diff that
 * pointed nowhere near this file. Playwright runs files alphabetically, so
 * `concierge` lands before `setup` and the leak was guaranteed, not likely.
 * public-form-theme.spec.ts restores the fixture's branding in a `finally`
 * for exactly this reason.
 *
 * `priorProfileCaptured` is the actual restore guard — TRUE the moment the
 * read above succeeds, whether or not a row existed (`priorProfile` staying
 * null IS a captured state: "there was none before").
 */
let priorProfile: VoiceProfileRow | null = null;
let priorProfileCaptured = false;

/**
 * The fixture account's branding EXACTLY as this file found it, restored in
 * `afterAll` — same discipline and the same reason as `priorProfile` above.
 * IMPORTANT 2's assertion 6 needs a brand colour neither half of which the
 * loader's own default (background `#6D28D9`, label `#fff`) can produce, so
 * `beforeAll` overwrites `brandColor` for the fixture account;
 * `priorBrandingCaptured` is the actual restore guard (TRUE
 * the moment the read succeeds), the same shape `priorProfileCaptured` is —
 * a `setBranding` that never ran must not be "restored".
 * `client-branding.spec.ts` and `public-form-theme.spec.ts` are the
 * precedents for the import, the signature, and the restore-in-`finally`
 * shape (mirrored here as an `afterAll` guard instead, matching this file's
 * own convention).
 */
let priorBranding: Branding | null = null;
let priorBrandingCaptured = false;

test.beforeAll(async () => {
  const fixture = readFixture();
  if (!fixture) {
    skipReason = "No client fixture — the setup project creates it; run the full suite.";
    return;
  }
  fixtureRef = fixture;
  const db = serviceDb();
  const stamp = Date.now();
  const { id: formId } = await createForm(db, fixture.accountId, {
    name: `E2E Concierge ${stamp}`,
    fields: [
      { key: "name", kind: "core.first_name", label: "Name", required: true },
      { key: "email", kind: "core.email", label: "Email", required: false },
      { key: "message", kind: "message", label: "What do you need?", required: false },
    ],
  }, fixture.clerkUserId);
  createdFormId = formId;
  // Published, not draft: the lead the widget files lands through the same
  // pipeline the public form uses, and that refuses anything else.
  await updateForm(db, fixture.accountId, formId, { status: "published" }, fixture.clerkUserId);
  priorProfile = await getVoiceProfile(db, fixture.accountId);
  priorProfileCaptured = true;
  await upsertVoiceProfile(db, fixture.accountId, {
    persona_name: "Sofía", greeting_en: GREETING, greeting_es: GREETING,
    facts: "The workshop builds custom tables and benches. Open weekdays 8am-5pm.",
    services: "Custom tables, benches, repairs.",
    languages: "en",
    // The PHONE line stays off. Switching the widget on must never imply a
    // receptionist is answering a number.
    enabled: false,
  }, fixture.clerkUserId);
  const { publicId } = await enableConcierge(db, fixture.accountId, formId);
  widget = {
    publicId, accountId: fixture.accountId, formId, actorId: fixture.clerkUserId,
  };

  // A brand colour whose BOTH halves the loader could never produce on its
  // own: #facc15 resolves through `publicFormTheme`, on this fixture's real
  // (warm / round / serif / dark) branding, to
  // `{ accent: "#facc15", accentForeground: "#111111" }` — verified with a
  // throwaway script against the resolver directly — and neither value is
  // the loader's shipped default (background #6D28D9, label #fff). See the
  // "embedded on a client's page" describe block below, assertion 6.
  priorBranding = await getBranding(db, fixture.accountId);
  priorBrandingCaptured = true;
  await setBranding(db, fixture.accountId, { brandColor: "#facc15" }, fixture.clerkUserId);
});

test.afterAll(async () => {
  // Guarded on what `beforeAll` actually READ, not on `widget` — see the note
  // above. `fixtureRef` is set before anything else runs; if `readFixture()`
  // itself found nothing, there is truly nothing to restore.
  if (!fixtureRef) return;
  const fixture = fixtureRef;
  const db = serviceDb();

  // Best effort, in the order the foreign keys allow. The fixture account is
  // deleted wholesale by auth.teardown, but a run killed before that leaves
  // these behind, and a stray enabled concierge on a stray account is exactly
  // the kind of leftover the sweep exists to stop accumulating. Guarded on
  // `createdFormId` rather than `widget`: `createForm` can succeed even when
  // a LATER step (`enableConcierge`) throws.
  if (createdFormId) {
    await db.from("concierge_conversations").delete().eq("account_id", fixture.accountId);
    await db.from("form_submissions").delete().eq("form_id", createdFormId);
    await db.from("forms").delete().eq("id", createdFormId);
  }

  // Branding restore FIRST, on its OWN flag rather than an early return —
  // fix-round-3 review (Minor 1): the profile restore below can throw, and
  // this restore must not sit behind that other state's guard just because
  // ordering happened to make it safe today.
  if (priorBrandingCaptured) {
    await setBranding(db, fixture.accountId, { brandColor: priorBranding!.brandColor }, fixture.clerkUserId);
  }

  if (!priorProfileCaptured) return;
  if (priorProfile) {
    // Every column of the row, named rather than spread, so a column added to
    // `VoiceProfileRow` later shows up here as a typecheck-visible omission
    // instead of silently not being restored. The concierge flags are part of
    // it, which is why `disableConcierge` is not also called.
    const p = priorProfile;
    await upsertVoiceProfile(db, fixture.accountId, {
      persona_name: p.persona_name, greeting_en: p.greeting_en, greeting_es: p.greeting_es,
      facts: p.facts, services: p.services, languages: p.languages,
      booking_enabled: p.booking_enabled, after_hours: p.after_hours, enabled: p.enabled,
      textback_enabled: p.textback_enabled, textback_body: p.textback_body,
      public_id: p.public_id, concierge_enabled: p.concierge_enabled,
      concierge_form_id: p.concierge_form_id,
    }, fixture.clerkUserId);
  } else {
    // There was no profile before this file ran, so the only faithful restore
    // is for there to be none after. `disableConcierge` is deliberately NOT
    // called first: it throws when it matches no row, and there is about to
    // be no row.
    await db.from("voice_profiles").delete().eq("account_id", fixture.accountId);
  }
});

test("the address the snippet points at renders this client's own greeting", async ({ page }) => {
  test.skip(!widget, skipReason);
  await page.goto(`/c/${widget!.publicId}`);

  await expect(page.getByText(GREETING)).toBeVisible();
  // The composer is open for business: `ended` has not been set by anything.
  await expect(page.locator("#bis-concierge-input")).toBeEnabled();
  await expect(page.getByRole("button", { name: conciergeStrings("en").send })).toBeVisible();
});

// Item 5 (Branch 2 hardening) — the one render assertion the repo lacked.
// Two JSX mutations in concierge-chat.tsx pass every unit and route test in
// the repo today and would render the wrong sentence quietly: nothing short
// of reading the actual painted DOM catches them. Needs no OPENAI_API_KEY —
// the expired-token path refuses before any model call — so this runs
// wherever the first test above does.
test("an expired render token renders the route's OWN closing sentence, not a hand-typed fixture", async ({ page }) => {
  test.skip(!widget, skipReason);
  const strings = conciergeStrings("en");

  await page.goto(`/c/${widget!.publicId}`);
  await expect(page.getByText(GREETING)).toBeVisible();
  const assistantBefore = await page.locator(".bis-msg-assistant").count();

  // A render token older than MAX_TOKEN_AGE_MS (30 minutes) cannot be minted
  // by the page itself — it always embeds a fresh one at render time
  // (page.tsx's issueRenderToken). Instead, intercept the browser's OWN
  // turn-1 request and swap its token for one signed 31 minutes ago
  // (signRenderToken(nowMs, publicId) — nowMs FIRST), then send the request
  // for REAL through page.request rather than the browser's own fetch, and
  // hand the actual server response back to the intercepted call. That
  // exercises the real route's refusal AND the actual JSX render path
  // together — not a hand-typed fixture that could drift from either.
  await page.route(`**/api/concierge/${widget!.publicId}/turn`, async (route) => {
    const original = route.request().postDataJSON() as Record<string, unknown>;
    const response = await page.request.post(route.request().url(), {
      data: {
        ...original,
        [RENDER_TOKEN_FIELD]: signRenderToken(Date.now() - 31 * 60_000, widget!.publicId),
      },
    });
    await route.fulfill({ response });
  });

  await page.locator("#bis-concierge-input").fill("hello");
  await page.getByRole("button", { name: strings.send }).click();

  // This is the assertion that would have caught the two JSX mutations the
  // round-3 review named: one that always rendered `strings.ended` regardless
  // of the server's own `closing` sentence, and one that dropped the
  // paragraph's text entirely.
  await expect(page.locator(".bis-concierge-ended")).toHaveText(strings.expired);
  expect(await page.locator(".bis-msg-assistant").count()).toBe(assistantBefore);
});

// The 5a/5b seam (Step 2b) — the ONE test that catches a future JSX
// regression here. `pickTurnUpdate`'s unit tests prove the pure decision;
// nothing short of reading the actual painted DOM proves `send()` actually
// wires `update.notice` into `.bis-concierge-error`. Same interception
// pattern as the expired-token test above, but the swapped-in token is
// signed NOW rather than 31 minutes ago, so `verifyRenderToken` reports
// `elapsedMs` under `MIN_FILL_MS` (2s) — the first-message-too-fast branch,
// not the expired one — and the route answers 200 with
// `{ reply: "", ended: false, closing: strings.tooFast }`. Needs no
// OPENAI_API_KEY: this branch refuses before any model call.
test("a first message that arrives before the page could truly have been read gets the tooFast notice, not silence", async ({ page }) => {
  test.skip(!widget, skipReason);
  const strings = conciergeStrings("en");

  await page.goto(`/c/${widget!.publicId}`);
  await expect(page.getByText(GREETING)).toBeVisible();
  const assistantBefore = await page.locator(".bis-msg-assistant").count();

  await page.route(`**/api/concierge/${widget!.publicId}/turn`, async (route) => {
    const original = route.request().postDataJSON() as Record<string, unknown>;
    const response = await page.request.post(route.request().url(), {
      data: {
        ...original,
        [RENDER_TOKEN_FIELD]: signRenderToken(Date.now(), widget!.publicId),
      },
    });
    await route.fulfill({ response });
  });

  await page.locator("#bis-concierge-input").fill("hello");
  await page.getByRole("button", { name: strings.send }).click();

  // Rendered as a transient notice, NOT the fixed closing paragraph — this
  // is the exact element the 429 path also renders through.
  await expect(page.locator(".bis-concierge-error")).toHaveText(strings.tooFast);
  // Not ended: the composer stays open and the visitor can just send again.
  await expect(page.locator("#bis-concierge-input")).toBeEnabled();
  await expect(page.locator(".bis-concierge-ended")).toHaveCount(0);
  expect(await page.locator(".bis-msg-assistant").count()).toBe(assistantBefore);
});

test("a visitor's message comes back with the gateway's (fake provider's) reply", async ({ page }) => {
  test.skip(!widget, skipReason);
  const strings = conciergeStrings("en");
  await page.goto(`/c/${widget!.publicId}`);
  await expect(page.getByText(GREETING)).toBeVisible();

  await page.locator("#bis-concierge-input").fill("Do you build dining tables?");
  // The fill-time floor (MIN_FILL_MS, 2s from the render token's mint) is a
  // real guard on the first turn, and a browser driven by a robot trips it
  // every time. forms.spec.ts waits it out for the same reason.
  await page.waitForTimeout(2_500);
  await page.getByRole("button", { name: strings.send }).click();

  // Two assistant messages: the greeting, and an answer. The skeleton carries
  // the same class while the turn is in flight, so it is excluded — counting
  // it would let "still thinking" pass as "answered".
  const replies = page.locator(".bis-concierge-log li.bis-msg-assistant:not(.bis-msg-skeleton)");
  await expect(replies).toHaveCount(2, { timeout: 60_000 });

  // The fake provider's marker (lib/ai/providers/fake.ts): "[fake <language>]"
  // and a short hash of the request. Not one of the route's own refusals,
  // which is what a 503 or a spent cap would have put on screen instead, and
  // not a real model's words: the chat went through the gateway.
  const answer = (await replies.last().textContent())?.trim() ?? "";
  expect(answer).toMatch(/^\[fake en\] [0-9a-f]{8}$/);
  await expect(page.locator(".bis-concierge-error")).toHaveCount(0);
});

// D-049: the conversation id survived a page change but the visible turns did
// not, so every page of the client's site redrew the greeting alone over a
// conversation the server was still carrying on. The restore is client-side
// only (sessionStorage, read after hydration), so the unit suite cannot see
// it: mutating `local ?? restored ?? [greeting]` to `local ?? [greeting]`
// passed every unit test. This is the test that fails then.
//
// The turn is STUBBED (route.fulfill), not sent: what is under test is the
// page's own store and restore, not the model, so this needs no
// OPENAI_API_KEY and cannot flake on wording. The stubbed body is the
// route's real 200 shape (`quiet()` in route.ts).
test("the conversation is still on screen after the visitor opens another page (D-049)", async ({ page }) => {
  test.skip(!widget, skipReason);
  const strings = conciergeStrings("en");
  const QUESTION = "Do you build benches too?";
  const REPLY = `Yes, benches as well. (e2e ${Date.now()})`;

  await page.goto(`/c/${widget!.publicId}`);
  await expect(page.getByText(GREETING)).toBeVisible();

  await page.route(`**/api/concierge/${widget!.publicId}/turn`, (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({
      conversationId: `e2e-d049-${Date.now()}`, reply: REPLY, ended: false, closing: "",
    }),
  }));

  await page.locator("#bis-concierge-input").fill(QUESTION);
  await page.getByRole("button", { name: strings.send }).click();
  await expect(page.locator(".bis-msg-assistant", { hasText: REPLY })).toBeVisible();

  // The same tab opening the chat again, as the bubble does on every page of
  // the client's site: same origin, same sessionStorage.
  await page.goto(`/c/${widget!.publicId}`);
  await expect(page.locator(".bis-msg-visitor", { hasText: QUESTION })).toBeVisible();
  await expect(page.locator(".bis-msg-assistant", { hasText: REPLY })).toBeVisible();
  // The greeting is still the first line, not drawn a second time.
  await expect(page.getByText(GREETING)).toHaveCount(1);
});

/**
 * 2026-09-21: the operator's click on the Voice page's checkbox did nothing —
 * no toast, no snippet, no server call, no database change — and every test
 * in this file that "enables the concierge" does it through `enableConcierge`
 * called directly against `serviceDb()` in `beforeAll` above, never through
 * the checkbox in a real browser. A `ConciergeCard` that lost its
 * `onCheckedChange` wiring, or a `turnOn`/`turnOff` that returned before
 * calling its action, would ship green under every test above this one. This
 * is the one test that clicks the real checkbox and reads the real database
 * afterwards.
 *
 * Placed LAST among the flat tests, immediately before the "embedded"
 * describe: if this test's own turn-on step fails for real, it leaves the
 * assistant OFF, and `getVoiceProfileByPublicId` 404s the "embedded" block's
 * every `/c/` visit. Putting it last means that failure cannot cascade into
 * tests that pass today; the "embedded" block still needs the assistant ON,
 * which is exactly the state step 4 below restores.
 */
test("the Voice page's checkbox turns the assistant off and back on, through the real server action", async ({ page }) => {
  test.skip(!widget, skipReason);
  const db = serviceDb();

  await page.goto(`/dashboard/accounts/${widget!.accountId}/voice`);
  // `CardTitle` renders a plain `<div>` (no heading role in this component),
  // so the card is identified by its own text, not `getByRole("heading")`.
  // `exact: true`: a substring match on "Website assistant" also resolves to
  // the checkbox's own label, "Turn on the website assistant" — a strict-mode
  // violation caught by this test's own first mutation run.
  await expect(page.getByText(m["voice.assistant.title"], { exact: true })).toBeVisible();
  const checkbox = page.getByRole("checkbox", { name: m["voice.assistant.toggleLabel"] });

  // Precondition: the fixture's `beforeAll` already enabled the assistant
  // through `enableConcierge` directly, so the page must show it ON before
  // this test touches anything.
  await expect(checkbox).toBeChecked();
  await expect(page.getByText(`data-concierge="${widget!.publicId}"`)).toBeVisible();

  // Off, through the UI.
  await checkbox.click();
  await expect(page.getByText(m["voice.assistant.disabledToast"])).toBeVisible();
  await expect(checkbox).not.toBeChecked();
  // The snippet card disappears entirely (`conciergeSnippetPublicId` returns
  // null once `enabled` reads false and the optimistic id has been cleared) —
  // not just the one public id, so this locator is deliberately broader than
  // the precondition's.
  await expect(page.getByText("data-concierge=")).toHaveCount(0);
  // `revalidatePath` and the write itself race this read, so `expect.poll`
  // rather than a single `getVoiceProfile` call.
  await expect.poll(
    async () => (await getVoiceProfile(db, widget!.accountId))?.concierge_enabled,
    { message: "concierge_enabled never reached false in the database" },
  ).toBe(false);

  // On, through the UI.
  await checkbox.click();
  await expect(page.getByText(m["voice.assistant.enabledToast"])).toBeVisible();
  await expect(checkbox).toBeChecked();
  // Same public id, not a new one — `enableConcierge`'s own contract
  // (`concierge_enable`'s `coalesce(public_id, p_new_public_id)`): a snippet
  // already pasted on a client's website must not silently break.
  await expect(page.getByText(`data-concierge="${widget!.publicId}"`)).toBeVisible();
  await expect.poll(
    async () => (await getVoiceProfile(db, widget!.accountId))?.concierge_enabled,
    { message: "concierge_enabled never reached true in the database" },
  ).toBe(true);
  await expect.poll(
    async () => (await getVoiceProfile(db, widget!.accountId))?.concierge_form_id,
    { message: "concierge_form_id never matched the fixture's form" },
  ).toBe(widget!.formId);
  // The UI check above reads the action's own return value echoed back —
  // it would still pass if `enableConcierge` returned one id but persisted
  // another. This reads the ROW itself, so that divergence cannot hide.
  await expect.poll(
    async () => (await getVoiceProfile(db, widget!.accountId))?.public_id,
    { message: "public_id in the database never matched the fixture's public id" },
  ).toBe(widget!.publicId);

  // Leave it ON: `afterAll` restores the profile regardless, but the
  // "embedded" describe below runs after this test in the same file and
  // needs the assistant ON to resolve `/c/${widget.publicId}`.
});

// S-06 part 3 (spec "Tests", G15): a lead's chat on the customer's inbox thread, through the REAL turn
// route. The lead itself is seeded (no test can make the model call capture_lead); ONE real turn is posted
// and its after() sync copies the whole chat. ON THE PER-RUN FIXTURE ACCOUNT ONLY. Every row it makes is
// deleted in `finally`, each error checked, then every table re-read.
test("a lead's chat files on the customer's inbox thread as Web chat, every turn marked", async ({ page }) => {
  test.skip(!widget, skipReason);
  const db = serviceDb();
  const accountId = widget!.accountId;
  const stamp = `wc${Date.now()}`;
  const made: { contactId?: string; chatId?: string; submissionId?: string; conversationId?: string } = {};
  try {
    // The customer exists BEFORE the lead, so the chat reads as matched (spec §5a): one line.
    made.contactId = (await createContact(db, accountId, { firstName: `Chat ${stamp}` }, "e2e")).id;
    const chat = await createConciergeConversation(db, { accountId, formId: widget!.formId, ipHash: `e2e-${stamp}`, locale: "en", attribution: {}, origin: null });
    made.chatId = chat.id;
    const at = (s: number) => new Date(Date.now() - 600_000 + s * 1000).toISOString();
    await appendConciergeTurns(db, chat.id, [
      { role: "visitor", text: `Do you build benches? ${stamp}`, at: at(0) },
      { role: "assistant", text: "We do. What size do you need?", at: at(1) },
      { role: "visitor", text: "About six feet. I'm Ana.", at: at(2) },
      { role: "assistant", text: "Thanks, Ana. The team will follow up.", at: at(3) },
    ]);
    made.submissionId = (await createSubmission(db, accountId, widget!.formId, { answers: [], authorKind: "ai" })).id;
    await linkSubmissionContact(db, accountId, made.submissionId, made.contactId);
    expect(await setConciergeSubmission(db, chat.id, made.submissionId)).toBe(true);
    made.conversationId = (await ensureConversation(db, accountId, made.contactId, "e2e", "system")).id;

    const res = await page.request.post(`/api/concierge/${widget!.publicId}/turn`, {
      data: { conversationId: chat.id, text: "Do you work on Saturdays?", locale: "en" },
    });
    expect(res.status()).toBe(200);
    // The copy runs in after(), once the reply is sent.
    await expect.poll(async () => {
      const { count, error } = await db.from("messages").select("id", { count: "exact", head: true })
        .eq("conversation_id", made.conversationId!).eq("channel", "webchat");
      expect(error).toBeNull();
      return count;
    }, { timeout: 30_000 }).toBe(6);

    await page.goto(`/dashboard/accounts/${accountId}/conversations?c=${made.conversationId}`);
    const rows = page.locator("[data-webchat-row]");
    await expect(rows).toHaveCount(6);
    await expect(rows.first()).toContainText(m["conversations.channel.webchat"]);
    await expect(rows.first()).toContainText(m["provenance.customer"]);
    await expect(rows.nth(1)).toContainText("· AI");
    await expect(page.locator("[data-webchat-unconfirmed]")).toHaveCount(1);
  } finally {
    const del = async (table: string, column: string, value: string | undefined) => {
      if (!value) return;
      // F-115: a spec's own raw service-client delete needs a `via` author, same as every other
      // suite's cleanup (e2eAuthor, e2e/support.ts) — `contacts` is enforced; the rest take a
      // harmless, unread header.
      const { error } = await e2eAuthor(db.from(table).delete()).eq(column, value);
      expect(error, table).toBeNull();
      const { count, error: e2 } = await db.from(table).select("id", { count: "exact", head: true }).eq(column, value);
      expect(e2, table).toBeNull();
      expect(count, table).toBe(0);
    };
    await del("messages", "conversation_id", made.conversationId);
    await del("conversations", "id", made.conversationId);
    await del("concierge_conversations", "id", made.chatId);
    await del("form_submissions", "id", made.submissionId);
    await del("contacts", "id", made.contactId);
  }
});

/**
 * IMPORTANT 2 of the fix-round-2 review: `no_brand_post`, `close_btn_noop`,
 * `no_keydown_effect` and `esc_wrong_key` all ship green today at the unit
 * level — the pure helpers (`shouldCloseOnKey`, `brandMessage`, the loader's
 * own hand-built-fake tests) are tested, but nobody proves the PRODUCER side
 * actually calls them from a real browser against the real `/embed.js`. This
 * block is that proof: a fixture host page serves the real script via
 * `data-concierge`, and every control a visitor would actually touch —
 * launcher, ×, Esc, a stray keystroke, the brand colour — is driven for real.
 *
 * Same fixture, same `beforeAll`/`afterAll` above (including the branding
 * capture/restore) and the same `test.skip(!widget, skipReason)` on every
 * test, rather than a second file that duplicates that 80-line setup/restore
 * discipline. None of these steps sends a turn, so none needs
 * OPENAI_API_KEY.
 */
test.describe("embedded on a client's page", () => {
  const BASE = process.env.E2E_BASE_URL ?? "http://localhost:3000";

  test("a direct link to the chat page renders no close button (IMPORTANT 1)", async ({ page }) => {
    test.skip(!widget, skipReason);
    const strings = conciergeStrings("en");

    await page.goto(`/c/${widget!.publicId}`);
    await expect(page.getByText(GREETING)).toBeVisible();
    // MUTATION (a): remove the `framed` gate around the header row — this
    // FAILS, and a visitor who followed the direct link the snippet card
    // hands out sees a × that posts to a `window.parent` that is itself.
    await expect(page.getByRole("button", { name: strings.close })).toHaveCount(0);
  });

  test(
    "opens from the launcher, resists a stray key, closes on Esc and on its own ×, "
      + "and paints the tenant's own brand colour",
    async ({ page }) => {
      test.skip(!widget, skipReason);
      const strings = conciergeStrings("en");

      // The loader's `event.origin !== origin` check and the chat page's
      // `window.parent !== window` gate both key off the IFRAME's origin
      // (`http://localhost:3000`, from `script.src`), which is real and
      // cross-origin from this host document either way — so what matters is
      // that this page is never itself that origin, not which exact address
      // it sits at.
      //
      // DEVIATION from the brief's first choice: `page.route("http://host.
      // test/**", …)` + `page.goto` puts the host document at a real
      // (unresolvable) address, but this Playwright's Chromium then refuses
      // the embed.js fetch — Private Network Access blocks a "public"
      // address space (host.test, unresolvable) from fetching a script off
      // a "loopback" one (localhost:3000): "the request client is not a
      // secure context and the resource is in more-private address space
      // `loopback`". That is a byproduct of this dev/build server living on
      // localhost, not a real client's, so `page.setContent` is the
      // documented fallback — same fixture markup, no navigation, and the
      // real script tag still runs a real fetch against the real server.
      const body = `<!doctype html><html><head><title>Host</title></head><body>
        <h1>A client's own website</h1>
        <script src="${BASE}/embed.js" data-concierge="${widget!.publicId}"></script>
      </body></html>`;
      await page.setContent(body);

      const launcher = page.getByRole("button", { name: "Chat" });
      const iframeEl = page.locator('iframe[title="Chat"]');
      const frame = page.frameLocator('iframe[title="Chat"]');

      // Step 2: framed, × present.
      await expect(launcher).toBeVisible();
      // Preloaded, hidden — Step 3b of the loader, must stay true before the
      // first click.
      await expect(iframeEl).toBeHidden();
      await launcher.click();
      await expect(iframeEl).toBeVisible();
      await expect(launcher).toHaveAttribute("aria-expanded", "true");
      const closeBtn = frame.getByRole("button", { name: strings.close });
      await expect(closeBtn).toBeVisible();
      // The × sits on the SAME row as the business name, not wrapped onto a
      // line of its own under it (seen live on bis-rgv.com, 2026-09-30, when
      // the brand header was a sibling row above the chat). Centres within a
      // few pixels; the fixture account has a brand name, so this is never
      // vacuous.
      const brandName = frame.locator(".bis-brand-name");
      await expect(brandName).toBeVisible();
      const [nameBox, closeBox] = [await brandName.boundingBox(), await closeBtn.boundingBox()];
      const centre = (b: { y: number; height: number }) => b.y + b.height / 2;
      expect(Math.abs(centre(nameBox!) - centre(closeBox!))).toBeLessThanOrEqual(4);
      expect(closeBox!.x).toBeGreaterThan(nameBox!.x + nameBox!.width - 1);

      // Step 3: a character does not close it. Opening moved focus into the
      // iframe (the loader's own `iframe.focus()`), so this keydown lands in
      // the chat page's own document, where its window listener runs.
      await page.keyboard.type("a");
      // Sink the race before asserting: a fresh `toBeVisible()` retries and
      // can pass on its FIRST poll, before the frame's keydown handler and
      // the host's message handler have necessarily run at all.
      await frame.locator("body").evaluate(() => 0);
      await page.evaluate(() => 0);
      // MUTATION (e): `shouldCloseOnKey` → `!== "Escape"` — this FAILS, and
      // any keystroke while the visitor is typing closes the conversation
      // on them.
      await expect(iframeEl).toBeVisible();
      await expect(launcher).toHaveAttribute("aria-expanded", "true");

      // Step 4: Esc closes. Precondition made explicit: the loader has its
      // OWN host-window Esc listener (embed-script.ts:174-176), so Esc alone
      // would prove that producer rather than the chat page's — asserting
      // focus is inside the iframe first pins which listener is on trial.
      expect(await page.evaluate(() => document.activeElement?.tagName)).toBe("IFRAME");
      await page.keyboard.press("Escape");
      // MUTATION (d): remove the keydown effect in concierge-chat.tsx — this
      // FAILS, and Esc does nothing once focus has moved into the iframe
      // (the host page's OWN Esc listener is dead the moment that happens —
      // see embed-script.ts's own comment on this).
      await expect(iframeEl).toBeHidden();
      await expect(launcher).toHaveAttribute("aria-expanded", "false");

      // Step 5: × closes.
      await launcher.click();
      await expect(iframeEl).toBeVisible();
      await frame.getByRole("button", { name: strings.close }).click();
      // MUTATION (c): make `closeChat` a no-op — this FAILS, and the header
      // close button IMPORTANT 1 just made conditional does nothing once it
      // is actually visible.
      await expect(iframeEl).toBeHidden();

      // Step 6: launcher = tenant accent. The composer's own send button
      // paints from the same `--form-accent` the chat page posts
      // (`bis-concierge-brand`), so it is the ground truth to poll against
      // rather than a literal this fixture's derived colour would have to
      // duplicate (a fixture-equal assertion is this repo's catalogued
      // vacuous shape). Reopen first — the panel was just closed by step 5.
      await launcher.click();
      await expect(iframeEl).toBeVisible();
      const sendBtn = frame.locator(".bis-concierge-composer button[type='submit']");
      const sendBg = hexOf(await sendBtn.evaluate((el) => getComputedStyle(el).backgroundColor));
      const sendColor = hexOf(await sendBtn.evaluate((el) => getComputedStyle(el).color));
      // The fixture's own brand colour (#facc15, set in beforeAll) resolves
      // to a background AND a foreground that both differ from the loader's
      // shipped default (#6D28D9 / #fff) — every "painted value equals
      // measured ground truth" assertion needs a not-the-default guard on
      // EVERY property it compares, not just the first, or the mutation this
      // block exists for can stay invisible on that one property.
      expect(sendBg, "the fixture's brand colour must not be the loader's own default")
        .not.toBe("#6d28d9");
      expect(sendColor, "the fixture's brand label colour must not be the loader's own default label colour")
        .not.toBe("#ffffff");

      // MUTATION (b): remove the `bis-concierge-brand` postMessage effect in
      // concierge-chat.tsx — this FAILS (times out), and the launcher never
      // moves off #6D28D9/#fff no matter how long the poll waits.
      await expect.poll(
        async () => hexOf(await launcher.evaluate((el) => getComputedStyle(el).backgroundColor)),
        { message: "launcher background never picked up the tenant's brand colour" },
      ).toBe(sendBg);
      await expect.poll(
        async () => hexOf(await launcher.evaluate((el) => getComputedStyle(el).color)),
        { message: "launcher label colour never picked up the tenant's brand colour" },
      ).toBe(sendColor);
    },
  );

  /**
   * The BIS website frames this page itself (its own "Ask BIS" panel), asks
   * for `?chrome=bare` because it draws its own header and close, and posts
   * suggested questions in with `bis-concierge-ask`. The host here is served
   * by `page.route` on the app's own origin — the same Private Network
   * Access reason as above rules out a foreign host address — which is
   * enough: what is on trial is the frame's two gates, not cross-origin
   * delivery, and a second frame whose declared `page` is elsewhere proves
   * the origin gate is wired, not just unit-tested.
   */
  test("chrome=bare drops the header when framed, and a host question is sent as the visitor's own", async ({ page }) => {
    test.skip(!widget, skipReason);
    const strings = conciergeStrings("en");
    const hostUrl = `${BASE}/__ask-host-e2e`;
    const src = (declared: string) =>
      `${BASE}/c/${widget!.publicId}?chrome=bare&page=${encodeURIComponent(declared)}`;
    await page.route(hostUrl, (route) => route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html><body>
        <iframe id="ours" title="ours" src="${src(hostUrl)}"></iframe>
        <iframe id="elsewhere" title="elsewhere" src="${src("https://elsewhere.example/")}"></iframe>
      </body></html>`,
    }));
    await page.goto(hostUrl);

    const ours = page.frameLocator("#ours");
    const elsewhere = page.frameLocator("#elsewhere");
    await expect(ours.getByText(GREETING)).toBeVisible();
    await expect(elsewhere.getByText(GREETING)).toBeVisible();
    // MUTATION: drop `!(bare && framed)` from the header gate — this FAILS,
    // and the website's panel shows a second brand row and a second ×.
    await expect(ours.getByRole("button", { name: strings.close })).toHaveCount(0);
    await expect(ours.locator(".bis-brand-name")).toHaveCount(0);

    const ask = (id: string) => page.evaluate(([frameId, origin]) => {
      const el = document.getElementById(frameId) as HTMLIFrameElement;
      el.contentWindow!.postMessage({ type: "bis-concierge-ask", text: "What are your hours?" }, origin);
    }, [id, BASE] as const);

    await ask("elsewhere");
    await ask("ours");
    // MUTATION: remove the message listener in concierge-chat.tsx — this
    // FAILS (no visitor bubble ever appears in our frame).
    await expect(ours.locator(".bis-msg-visitor")).toHaveText("What are your hours?");
    // The frame whose declared page is another origin heard the same message
    // from this page and refused it. MUTATION: drop the `askAllowedFrom`
    // check — this FAILS. Sink the frame first so a refusal is not just a
    // message still in flight.
    await elsewhere.locator("body").evaluate(() => 0);
    await expect(elsewhere.locator(".bis-msg-visitor")).toHaveCount(0);
  });

  /**
   * The chat's whole layout lived in a linked stylesheet (`concierge.css`).
   * Until it landed the frame held a numbered list, an inline composer and a
   * VISIBLE honeypot input; when it landed everything moved. Chrome holds its
   * first paint for a linked sheet, but a frame's first LAYOUT is not held in
   * every build: behind a host page that is already producing frames, the
   * headless shell lays the frame out unstyled first, and the layout-shift
   * metric counts the change. Measured on this page before the sheet moved
   * into the document (`c/[publicId]/concierge-css.ts`): 0.907 inside the
   * frame. forms.spec.ts tells the same story for the lead form, which sits
   * on the same marketing page, and this is hosted the way that test hosts
   * it: a page that was NAVIGATED to (a `setContent` host does not reproduce
   * it), answered here on the app's own origin, that keeps producing frames.
   *
   * Both ways the chat is framed, because they draw different rows:
   * - `bare`, the BIS website's own panel (`?chrome=bare`). It has no header
   *   row, and must not have had one in the first HTML either: the server
   *   used to draw the brand row and React took it away at hydration, which
   *   moved the label and the log 40px (0.05 in the frame) with every sheet
   *   already in place.
   * - `framed`, a client's site through embed.js. It keeps the header, where
   *   the chat's own rule has to beat the brand header's (`.bis-brand` brings
   *   16px of padding and a measure for pages it heads; inside this row both
   *   are zeroed, by a two-class selector against the brand sheet's one).
   *
   * Reads only: the fixture's widget from `beforeAll`, nothing written.
   */
  for (const mode of ["bare", "framed"] as const) {
    test(`the ${mode} chat lays out from its own document, and nothing in it shifts while stylesheets load`, async ({ page }) => {
      test.skip(!widget, skipReason);
      const strings = conciergeStrings("en");
      const FRAME_WIDTH = 360, FRAME_HEIGHT = 560;
      const hostUrl = `${BASE}/__e2e-chat-embed-host-${mode}`;
      const src = `${BASE}/c/${widget!.publicId}?${mode === "bare" ? "chrome=bare&" : ""}page=${encodeURIComponent(hostUrl)}`;
      await page.route(hostUrl, (route) => route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><body style="margin:0">
          <div id="tick" style="height:20px"></div>
          <iframe id="f" src="${src}" style="width:${FRAME_WIDTH}px;height:${FRAME_HEIGHT}px;border:0"></iframe>
          <script>let n = 0; (function loop() {
            document.getElementById("tick").style.width = (n++ % 50) + "px"; requestAnimationFrame(loop);
          })();</script>
        </body>`,
      }));
      // The fixture account has a LOGO, and the header row grows from 32px to
      // the logo's 40px when the image lands, whenever that is. That is a
      // different shift from the one this pins, on the network's timing, so
      // the logo is refused in both steps (forms.spec.ts does the same).
      await page.route((url) => url.pathname.includes("/storage/v1/object/"), (route) => route.abort());
      // Runs in the frame too: every layout shift the chat's own document reports.
      await page.addInitScript(() => {
        const shifts: number[] = [];
        (window as unknown as { __shifts: number[] }).__shifts = shifts;
        new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) shifts.push((entry as unknown as { value: number }).value);
        }).observe({ type: "layout-shift", buffered: true });
      });

      const frame = page.frameLocator("#f");
      // Nothing here depends on which font arrived: every number is padding,
      // a fixed line height or a min-height from the chat's own sheet.
      const layout = () => frame.locator("html").evaluate(() => {
        const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
        const panel = box(".bis-concierge-panel"), input = box("#bis-concierge-input");
        const send = box(".bis-concierge-composer button");
        const header = document.querySelector(".bis-concierge-header");
        const brand = document.querySelector(".bis-concierge-header .bis-brand");
        return {
          honeypotRight: Math.round(box(".bis-hp").right),
          panelLeft: Math.round(panel.left), panelTop: Math.round(panel.top), panelWidth: Math.round(panel.width),
          logTop: Math.round(box(".bis-concierge-log").top),
          logDisplay: getComputedStyle(document.querySelector(".bis-concierge-log")!).display,
          sendBesideInput: send.left >= input.right && send.top < input.bottom,
          footerBottom: Math.round(box(".bis-concierge-footer").bottom),
          headerHeight: header ? Math.round(header.getBoundingClientRect().height) : null,
          brandPadding: brand ? getComputedStyle(brand).padding : null,
          shifts: (window as unknown as { __shifts: number[] }).__shifts,
        };
      });
      // Stylesheets by PATH, not by a `**/*.css` glob: a glob is matched against
      // the whole address, so a sheet served with a query string would slip past
      // it, nothing would be held or refused, and both steps would pass on a
      // page that links its layout again. Each step also counts what it caught
      // against the sheets the frame links (none linked is fine; one linked
      // and none caught is not).
      const isSheet = (url: URL) => url.pathname.endsWith(".css");
      let held = 0, refused = 0;
      const holdSheet = async (route: Route) => {
        held += 1;
        await new Promise((resolve) => setTimeout(resolve, 1_500));
        await route.continue();
      };
      const refuseSheet = (route: Route) => { refused += 1; return route.abort(); };
      const linkedSheets = () => frame.locator('link[rel="stylesheet"]').count();
      // Hydrated, in the shape this mode ends in: a framed page has grown its
      // ×, a bare one has no header row.
      const settled = async () => {
        await expect(frame.getByRole("button", { name: strings.send })).toBeVisible({ timeout: 30_000 });
        if (mode === "framed") {
          await expect(frame.getByRole("button", { name: strings.close })).toBeVisible();
          await expect(frame.locator(".bis-concierge-header .bis-brand")).toBeVisible();
        } else {
          await expect(frame.locator(".bis-concierge-header")).toHaveCount(0);
        }
      };

      try {
        // 1. Every stylesheet SLOW, behind a host that keeps drawing: the
        // window in which the frame used to be laid out unstyled. Whatever is
        // still linked (the font sheet) may arrive late; nothing may move by
        // more than a hundredth when it does. FIRST, and on a fresh page, on
        // purpose: a second visit to the same host address does not reproduce
        // it. MUTATION: for the bare page, hand `useSyncExternalStore` the
        // plain `getServerFramed` again (concierge-chat.tsx) and the header
        // row is drawn, then removed: 0.05 — the bare case FAILS.
        await page.route(isSheet, holdSheet);
        await page.goto(hostUrl);
        await settled();
        // Every sheet the document still links has landed (true at once for a
        // page that links none) ...
        await expect.poll(() => frame.locator("html").evaluate(() =>
          [...document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')].every((link) => link.sheet !== null),
        ), { message: "the delayed stylesheets never finished loading", timeout: 15_000 }).toBe(true);
        // ... and the frame has had the frames it needs to react: the restyle,
        // and the web font the sheet names (the fixture's is the serif) swapping in.
        await page.waitForTimeout(1_000);
        const styled = await layout();
        expect(held, "every sheet the frame links was held back, so step 1 measured the slow case").toBeGreaterThanOrEqual(await linkedSheets());
        expect(Math.max(0, ...styled.shifts), `layout shifts inside the frame: ${styled.shifts.join(", ") || "none"}`)
          .toBeLessThanOrEqual(0.01);

        // 2. Every stylesheet request REFUSED: whatever lays the chat out has
        // to be in the document already, in any browser. MUTATION: link the
        // chat's sheet again (import a .css file from page.tsx instead of
        // passing `css` to PublicHtml) and the honeypot input is on screen at
        // x=0 under a numbered list — this FAILS, and so does step 1 (0.907).
        await page.unroute(isSheet, holdSheet);
        await page.route(isSheet, refuseSheet);
        await page.goto(hostUrl);
        await settled();
        const unstyled = await layout();
        expect(refused, "every sheet the frame links was refused, so step 2 measured the bare document").toBeGreaterThanOrEqual(await linkedSheets());
        expect(unstyled.honeypotRight, "the honeypot input is off-screen with no stylesheet at all").toBeLessThan(0);
        expect(unstyled.logDisplay).toBe("flex");
        expect([unstyled.panelLeft, unstyled.panelTop], "the page's own 16px padding").toEqual([16, 16]);
        expect(unstyled.panelWidth).toBe(FRAME_WIDTH - 32);
        expect(unstyled.sendBesideInput, "the composer is one row: the field, then Send").toBe(true);
        expect(unstyled.footerBottom, "the page fills the frame, with the footer at its foot").toBe(FRAME_HEIGHT - 16);
        if (mode === "framed") {
          // The chat's rule beat the brand header's own: no padding stacked
          // inside the row, and the row is its 32px, not the brand's 42px.
          expect(unstyled.brandPadding).toBe("0px");
          expect(unstyled.headerHeight).toBe(32);
        } else {
          expect(unstyled.headerHeight, "a bare frame has no header row").toBeNull();
        }
        // And the sheets that did arrive in step 1 changed nothing about where the chat sits.
        expect({ ...unstyled, shifts: [] }).toEqual({ ...styled, shifts: [] });
      } finally {
        await page.unrouteAll({ behavior: "ignoreErrors" });
      }
    });
  }

  // Whole-branch review, I1: on a 360x640 phone the sheet's composer puts
  // Send roughly under the launcher's own fixed position, and the
  // launcher's click handler reads the panel's own `display` to decide
  // whether to open — so a tap meant for Send instead closes the chat. The
  // Playwright project here is Desktop Chrome; a viewport resize is enough
  // to trip the loader's own `matchMedia("(max-width: 480px)")` query.
  test(
    "on a phone-sized viewport, the launcher hides itself while the chat is open so it cannot cover Send, and comes back when the sheet closes (I1)",
    async ({ page }) => {
      test.skip(!widget, skipReason);
      const strings = conciergeStrings("en");

      await page.setViewportSize({ width: 360, height: 640 });
      const body = `<!doctype html><html><head><title>Host</title></head><body>
        <h1>A client's own website</h1>
        <script src="${BASE}/embed.js" data-concierge="${widget!.publicId}"></script>
      </body></html>`;
      await page.setContent(body);

      const launcher = page.getByRole("button", { name: "Chat" });
      const iframeEl = page.locator('iframe[title="Chat"]');
      const frame = page.frameLocator('iframe[title="Chat"]');

      await expect(launcher).toBeVisible();
      await launcher.click();
      await expect(iframeEl).toBeVisible();
      // The launcher only hides once the frame has posted its
      // bis-concierge-brand message (NEW-1 of the re-review — proof the
      // frame is the real chat page, not a 404/500 with nothing to dismiss
      // it) — a real, if small, race against this click. Chosen over a
      // manual `expect.poll`: `toBeHidden()` is itself a Playwright
      // web-first assertion that retries on its own (up to this project's
      // 10s `expect.timeout`) until the condition holds, so it cannot flake
      // on the brand message arriving a beat after the click — no separate
      // wait is needed for that race specifically.
      // MUTATION: drop the launcher line from setOpen (embed-script.ts) —
      // this FAILS, and the launcher stays on top of the full-viewport
      // sheet, covering the composer's own Send button.
      await expect(launcher).toBeHidden();

      const closeBtn = frame.getByRole("button", { name: strings.close });
      await expect(closeBtn).toBeVisible();
      await closeBtn.click();
      await expect(iframeEl).toBeHidden();
      await expect(launcher).toBeVisible();
    },
  );
});

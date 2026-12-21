import { test, expect, type Page } from "./fixtures/test";
import { config as loadEnv } from "dotenv";
import { serviceDb } from "@bis/db";
import { readClientFixture, recordPage, e2eAuthor } from "./support";
import { expectALateLogoMovesNothing, holdTheLogo, LATE_LOGO_GOTO } from "./late-logo";

// Playwright's config passes env to the webServer, not to this process, so the
// service-role credentials have to be loaded explicitly for setup and cleanup.
loadEnv({ path: "apps/web/.env.local" });
loadEnv({ path: ".env.local" });

// Both specs drive the whole loop — build a form, publish it, submit it as a
// stranger, read the lead back on three screens — against a dev server that
// compiles each route on first hit, and they deliberately wait out the 2s
// fill-time guard. That lands at ~30s, so the default 30s budget makes a pass
// or a failure depend on compile luck rather than on the product: this file
// timed out on one run and passed the next with no code change between them.
test.describe.configure({ timeout: 120_000 });

// Runs in a `finally`, not at the end of the test body. A failure partway
// through leaves a stray contact behind, and a later spec that reads the same
// account's contacts then fails for reasons that have nothing to do with it.
// That is not hypothetical: it is what happened the first time this spec
// failed, back when it ran on Test Client One. Every test here now writes to
// the per-run fixture account instead (CLAUDE.md: mutating specs never point
// at Test Client One), which auth.teardown.ts deletes whole, so a purge that
// never ran strands rows for one run, not for ever.
async function purge(formName: string, leadEmail: string): Promise<void> {
  const db = serviceDb();
  const { data: forms } = await db.from("forms").select("id").eq("name", formName);
  for (const form of forms ?? []) {
    await db.from("form_submissions").delete().eq("form_id", form.id);
    await db.from("forms").delete().eq("id", form.id);
  }
  const { data: contacts } = await db.from("contacts").select("id").eq("email", leadEmail);
  for (const contact of contacts ?? []) {
    const { data: convos } = await db.from("conversations").select("id")
      .eq("contact_id", contact.id);
    for (const convo of convos ?? []) {
      await db.from("messages").delete().eq("conversation_id", convo.id);
      await db.from("conversations").delete().eq("id", convo.id);
    }
    await e2eAuthor(db.from("contacts").delete()).eq("id", contact.id);
  }
}

// The status control is a Radix Select (a combobox), not the radio group the
// plan assumed — Task 7's review replaced the radios.
async function publish(page: Page): Promise<string> {
  const editorUrl = page.url();

  await page.getByRole("combobox", { name: "Status" }).click();
  await page.getByRole("option", { name: "Published" }).click();
  await page.getByRole("button", { name: "Save" }).click();

  // Wait for the editor's OWN success toast, which is what "the save landed"
  // actually means, and give it the describe block's budget rather than the
  // 10s default. This file already documents why: it runs against a dev
  // server that compiles each route on first hit, and the timeout at the top
  // was raised to 120s for exactly that. But a describe timeout does not
  // cover an `expect` — so the assertions inside kept the 10s default, and
  // this one sat right on the boundary. A trace from a failed run shows the
  // sibling test passing the same helper in 17.9s.
  await expect(page.getByText("Saved", { exact: true }))
    .toBeVisible({ timeout: 30_000 });

  // Then read the link off a FRESH load of the editor.
  //
  // Not paranoia: on the run that produced that trace, the page at failure
  // was the forms LIST, with the form correctly marked Published. The save
  // had landed; the direct link simply only renders on the editor, and
  // `saveForm` revalidates BOTH paths. Re-loading removes the question of
  // where the router settled.
  //
  // This is a STRONGER assertion than the in-place one it replaces — a fresh
  // load proves the published status came back from the server, not from
  // optimistic state still sitting in the client.
  await page.goto(editorUrl);

  const link = page.getByRole("link", { name: /\/f\// });
  await expect(link).toBeVisible({ timeout: 30_000 });
  const href = await link.getAttribute("href");
  expect(href, "a published form must expose a direct link").toBeTruthy();
  return new URL(href!).pathname;
}

// Adds a consent checkbox and renames it to something unique per run. The label
// is what gets stored as the consent TEXT on every submission, so a unique one
// is what lets the assertion prove the STORED copy came back, rather than
// matching some other element that happens to say "consent".
async function addConsentField(page: Page, label: string): Promise<void> {
  await page.getByRole("button", { name: "Consent checkbox" }).click();
  await page.getByLabel("Label — consent").fill(label);
}

async function newPublishedForm(
  page: Page, formName: string, consentLabel?: string,
): Promise<string> {
  // On the per-run fixture account, never Test Client One: building a form
  // and submitting it writes a form, a contact, a conversation and a
  // submission. Opened by id, which the fixture file makes authoritative (the
  // agency session sees every account), so there is no card-by-name lookup.
  const fixture = readClientFixture();
  test.skip(!fixture, "client fixture file missing — run through the setup project");
  await page.goto(`/dashboard/accounts/${fixture!.accountId}/contacts`);
  await expect(page).toHaveURL(/\/contacts$/);

  // The sidebar's Forms link, on purpose: it is the path a real user takes,
  // and it is the path that exposed a Next router race. The shell reads its
  // badges with a server action on every route change (shell-data.tsx), so
  // this click can land while the Contacts page's read is still in flight.
  // Next 16.2.11 then started createFormAction early and put a stale forms
  // list back over the new editor (CI run 36021404608). 16.3.0 fixed it
  // upstream (#95391): runRemainingActions advances the queue only when the
  // settled action is still at its head. If this spec flakes here again,
  // suspect that race before the form builder.
  await page.getByRole("link", { name: "Forms" }).click();
  await expect(page).toHaveURL(/\/forms$/);

  await page.getByRole("button", { name: "New form" }).click();
  await page.getByLabel("Form name").fill(formName);
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page).toHaveURL(/\/forms\/[0-9a-f-]{36}$/);

  if (consentLabel) await addConsentField(page, consentLabel);

  return publish(page);
}

test("a published form captures a lead into the CRM", async ({ page }) => {
  // Unique per run: this writes real rows to the shared dev database, and the
  // marker both scopes cleanup and stops assertions matching a row that a
  // crashed earlier run left behind.
  const stamp = Date.now();
  const formName = `E2E Form ${stamp}`;
  const leadName = `E2E Lead ${stamp}`;
  const leadEmail = `e2e-${stamp}@example.com`;
  const messageBody = `Deck quote please (${stamp}).`;

  const consentLabel = `I agree to be contacted (${stamp})`;

  try {
    const publicPath = await newPublishedForm(page, formName, consentLabel);
    const editorUrl = page.url();
    const accountId = new URL(editorUrl).pathname.split("/")[3]!;

    // --- The public side, as a stranger -------------------------------
    await page.goto(publicPath);
    // The default seed now carries First name AND Last name fields (F-047
    // phase 1 defect fix — a lone field labeled "Name" let a full name land
    // entirely in first_name) — fill the first-name field specifically,
    // since "Name" alone would now match both labels' substrings.
    await page.getByLabel("First name").fill(leadName);
    await page.getByLabel("Email").fill(leadEmail);
    await page.getByLabel(/How can we help/).fill(messageBody);
    await page.getByLabel(consentLabel).check();

    // The fill-time guard rejects anything faster than MIN_FILL_MS (2s), and a
    // rejected submission is indistinguishable from success — so a spec that
    // submitted immediately would pass while creating nothing.
    await page.waitForTimeout(2500);
    await page.getByRole("button", { name: "Submit" }).click();
    await expect(page.getByRole("status")).toContainText(/thank you/i);

    // --- Back inside, the lead must be visible -------------------------
    await page.goto(`/dashboard/accounts/${accountId}/conversations`);
    const thread = page.getByRole("link").filter({ hasText: leadName });
    await expect(thread).toBeVisible();
    await expect(thread.getByLabel(/unread/)).toBeVisible();

    // The submission's contact and conversation, looked up once and reused
    // below — for the DB-level wait on the read state further down, and for
    // the contact's own timeline at the end of this test.
    const { data: contact } = await serviceDb()
      .from("contacts").select("id").eq("email", leadEmail).single();
    expect(contact, "the submission must have created a contact").toBeTruthy();
    const { data: convoRow } = await serviceDb()
      .from("conversations").select("id")
      .eq("account_id", accountId).eq("contact_id", contact!.id).single();
    expect(convoRow, "the submission must have opened a conversation").toBeTruthy();

    // Task 8's whole reason for marking read in an effect instead of during the
    // render: Next prefetches <Link> targets, so a render-time write would
    // clear the badge on hover alone. Hover, let the prefetch land, reload —
    // the badge must survive.
    await thread.hover();
    await page.waitForTimeout(1000);
    await page.reload();
    await expect(
      page.getByRole("link").filter({ hasText: leadName }).getByLabel(/unread/),
      "hovering a thread must not mark it read",
    ).toBeVisible();

    await page.getByRole("link").filter({ hasText: leadName }).click();
    await expect(page.getByText(messageBody).first()).toBeVisible();

    // Scoped to this message's own bubble, not the page: the thread list
    // renders every conversation's preview, so a page-wide search for "Sent"
    // matches an unrelated thread whose last message was an outbound email.
    // `.last()` is the innermost matching div — ancestors come first in
    // document order — which is the bubble itself.
    const bubble = page.locator("div").filter({ hasText: messageBody }).last();
    // The contact's own words must never be labelled "Note", and an inbound
    // message has no delivery status to report.
    await expect(bubble).toContainText("Form submission");
    await expect(bubble).not.toContainText("Sent");

    // Opening it for real does clear the count — but mark-read.tsx's effect
    // fires the clearing write fire-and-forget (`void markReadThenRefresh(
    // action, conversationId, () => router.refresh())`, deliberately
    // unawaited: it exists specifically so a hover's Link prefetch can never
    // trigger a read). markReadThenRefresh itself awaits the write before
    // calling router.refresh() (M7a PR-4 review I2: the action no longer
    // revalidates on its own, so MarkRead refreshes the page once the write
    // has landed), but that ordering is internal to a promise this test never
    // holds a handle to. Nothing on this page tells the test when that
    // request's own server round trip lands, and leaving via
    // `page.goto` is a REAL navigation — proven, not assumed, to abort a
    // still-in-flight fetch from the page being left (see
    // forms-flake-report.md: with every POST on this page delayed 4s,
    // navigating away and then re-navigating in a retry loop never saw the
    // count clear, because the FIRST departure killed the write in flight;
    // staying put for the same 4s and navigating once afterward passed every
    // time). So wait on the row itself — the same table the UI reads from —
    // before leaving this page at all, rather than trusting one snapshot,
    // padding a guessed delay, or "retrying" a navigation that would only
    // repeat the kill.
    await expect
      .poll(async () => {
        const { data } = await serviceDb()
          .from("conversations").select("unread_count").eq("id", convoRow!.id).single();
        return data?.unread_count ?? null;
      }, "the mark-read write must actually land before this page is left")
      .toBe(0);

    await page.goto(`/dashboard/accounts/${accountId}/conversations`);
    await expect(
      page.getByRole("link").filter({ hasText: leadName }).getByLabel(/unread/),
    ).toHaveCount(0);

    // --- And on the contact's own timeline -----------------------------
    await page.goto(`/dashboard/accounts/${accountId}/contacts/${contact!.id}`);
    await expect(recordPage(page).getByText(formName).first()).toBeVisible();
    await expect(recordPage(page).getByText(messageBody).first()).toBeVisible();

    // --- And the consent copy is readable back -------------------------
    // The pipeline stores the exact wording the person agreed to so it can be
    // produced on request. That is only true if it renders: it lives on the
    // form's submissions list. getByText does not match an input's VALUE, so
    // the editor's own label field above it cannot satisfy this.
    await page.goto(editorUrl);
    await expect(page.getByText(consentLabel)).toBeVisible();
  } finally {
    // Only this run's rows, in FK order. The fixture's own contact and form,
    // which other specs read, must survive.
    await purge(formName, leadEmail);
  }
});

test("an embedded form asks for enough height to show its Submit button", async ({ page, baseURL }) => {
  // The form reported its own element height, and the brand header sits
  // ABOVE that element — so every embed came out one header short and the
  // Submit button was clipped at the frame's bottom edge (bis-rgv.com/contact,
  // 34px, in production). This hosts the form the way a client's site does
  // and checks the number the host is told against where the button ends.
  //
  // On the per-run fixture account, never Test Client One: this writes a form
  // row. It is inserted directly — the builder is the other specs' subject,
  // and this one is about the public page alone.
  const fixture = readClientFixture();
  test.skip(!fixture, "client fixture file missing — run through the setup project");
  const db = serviceDb();
  const publicId = `e2eh${Date.now()}`;
  const { error } = await db.from("forms").insert({
    account_id: fixture!.accountId, public_id: publicId, name: `E2E Embed Height ${publicId}`,
    status: "published",
    fields: [
      { key: "first_name", kind: "core.first_name", label: "First name", required: true },
      { key: "email", kind: "core.email", label: "Email", required: true },
      { key: "message", kind: "message", label: "Message", required: false },
    ],
  });
  expect(error, error?.message).toBeNull();

  try {
    await page.setContent(`<!doctype html><body style="margin:0">
      <script>window.__heights = []; addEventListener("message", (e) => {
        if (e.data && e.data.type === "bis-form-height") window.__heights.push(e.data.height);
      });</script>
      <iframe id="f" src="${new URL(`/f/${publicId}`, baseURL).href}" style="width:420px;height:300px;border:0"></iframe>
    </body>`);

    const frame = page.frameLocator("#f");
    const submit = frame.getByRole("button", { name: "Submit" });
    await expect(submit).toBeVisible({ timeout: 30_000 });
    // The header this bug was about has to be there, or the check proves nothing.
    await expect(frame.locator(".bis-brand")).toBeVisible();

    const needed = await submit.evaluate((b) => b.getBoundingClientRect().bottom + window.scrollY);
    // The observer posts again as layout settles; the host keeps the last one.
    await expect.poll(async () => {
      const heights = await page.evaluate(() => (window as unknown as { __heights: number[] }).__heights);
      return heights.at(-1) ?? 0;
    }, { message: "the last height posted must reach the Submit button's bottom edge" })
      .toBeGreaterThanOrEqual(needed);
  } finally {
    await db.from("forms").delete().eq("public_id", publicId);
  }
});

test("an embedded form lays out from its own document, and nothing in it shifts while stylesheets load", async ({ page, baseURL }) => {
  // The form's layout lived in two linked stylesheets. Until they landed the
  // document was a brand name on an 18px line, six inline labels and a VISIBLE
  // honeypot row; when they landed the whole form moved. Chrome holds its
  // first paint for a linked sheet, but a frame's first LAYOUT is not held in
  // every build: behind a host page that is already producing frames (a real
  // site pulses a skeleton while the form loads) the headless shell lays the
  // frame out unstyled first, and the layout-shift metric counts the change:
  // 0.968 inside the frame, CLS 0.106 on bis-rgv.com/contact, from a page whose
  // own content never moved. The sheets now travel in the document
  // (`f/[publicId]/form-css.ts`, `components/public-brand-css.ts`).
  //
  // Hosted the way a client's site hosts it: a page that was NAVIGATED to (a
  // `setContent` host does not reproduce it) and keeps producing frames. The
  // host is answered here, on the app's own origin, and never reaches the app.
  //
  // On the per-run fixture account, never Test Client One: this writes a form
  // row, inserted directly as the test above does.
  const fixture = readClientFixture();
  test.skip(!fixture, "client fixture file missing — run through the setup project");
  const db = serviceDb();
  const publicId = `e2es${Date.now()}`;
  const { error } = await db.from("forms").insert({
    account_id: fixture!.accountId, public_id: publicId, name: `E2E Embed Shift ${publicId}`,
    status: "published",
    fields: [
      { key: "first_name", kind: "core.first_name", label: "First name", required: true },
      { key: "email", kind: "core.email", label: "Email", required: true },
      { key: "message", kind: "message", label: "Message", required: false },
    ],
  });
  expect(error, error?.message).toBeNull();

  const FRAME_WIDTH = 349;
  const hostUrl = new URL("/__e2e-embed-host", baseURL).href;
  await page.route(hostUrl, (route) => route.fulfill({
    contentType: "text/html",
    body: `<!doctype html><body style="margin:0">
      <div id="tick" style="height:20px"></div>
      <iframe id="f" src="${new URL(`/f/${publicId}`, baseURL).href}" style="width:${FRAME_WIDTH}px;height:560px;border:0"></iframe>
      <script>let n = 0; (function loop() {
        document.getElementById("tick").style.width = (n++ % 50) + "px"; requestAnimationFrame(loop);
      })();</script>
    </body>`,
  }));
  // The fixture account has a LOGO. What a logo does when it lands is a
  // different shift from the one this test pins, with a test of its own (the
  // next one), so it is refused in both steps here: this one is about
  // stylesheets alone, and the two layouts it compares must not depend on
  // when, or whether, a picture arrived.
  await page.route((url) => url.pathname.includes("/storage/v1/object/"), (route) => route.abort());
  // Runs in the frame too: every layout shift the form's own document reports.
  await page.addInitScript(() => {
    const shifts: number[] = [];
    (window as unknown as { __shifts: number[] }).__shifts = shifts;
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) shifts.push((entry as unknown as { value: number }).value);
    }).observe({ type: "layout-shift", buffered: true });
  });

  const frame = page.frameLocator("#f");
  const layout = () => frame.locator("html").evaluate(() => {
    const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
    const hp = box(".bis-form-hp"), row = box(".bis-form-row"), brand = box(".bis-brand"), form = box(".bis-form");
    return {
      honeypotRight: Math.round(hp.right), rowLeft: Math.round(row.left), rowWidth: Math.round(row.width),
      formTop: Math.round(form.top - brand.top),
      rowDisplay: getComputedStyle(document.querySelector(".bis-form-row")!).display,
      shifts: (window as unknown as { __shifts: number[] }).__shifts,
    };
  });

  try {
    // 1. Every stylesheet SLOW, behind a host that keeps drawing: the window in
    // which the frame used to be laid out unstyled. Whatever is still linked
    // (the font sheet) may arrive late; nothing may move by more than a
    // hundredth when it does. The old page scored 0.89 to 0.97 here. FIRST, and
    // on a fresh page, on purpose: a second visit to the same host address does
    // not reproduce it.
    await page.route("**/*.css", async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 1_500));
      await route.continue();
    });
    await page.goto(hostUrl);
    await expect(frame.getByRole("button", { name: "Submit" })).toBeVisible({ timeout: 30_000 });
    // The header has to be there, or half of what used to move is not on the page.
    await expect(frame.locator(".bis-brand")).toBeVisible();
    // Every sheet the document still links has landed (today that is the font
    // sheet alone; true at once for a page that links none) ...
    await expect.poll(() => frame.locator("html").evaluate(() =>
      [...document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')].every((link) => link.sheet !== null),
    ), { message: "the delayed stylesheets never finished loading", timeout: 15_000 }).toBe(true);
    // ... and the frame has had the frames it needs to react: the restyle, and
    // the web font the sheet names (the fixture's is the serif) swapping in.
    await page.waitForTimeout(1_000);
    const styled = await layout();
    expect(Math.max(0, ...styled.shifts), `layout shifts inside the frame: ${styled.shifts.join(", ") || "none"}`)
      .toBeLessThanOrEqual(0.01);

    // 2. Every stylesheet request REFUSED: whatever lays the form out has to be
    // in the document already, in any browser. MUTATION: link the form's sheet
    // again (import a .css file from page.tsx instead of passing `css` to
    // PublicHtml) and the honeypot row is on screen at x=0 — this FAILS.
    await page.unroute("**/*.css");
    await page.route("**/*.css", (route) => route.abort());
    await page.goto(hostUrl);
    await expect(frame.getByRole("button", { name: "Submit" })).toBeVisible({ timeout: 30_000 });
    const bare = await layout();
    expect(bare.honeypotRight, "the honeypot row is off-screen with no stylesheet at all").toBeLessThan(0);
    expect(bare.rowDisplay).toBe("flex");
    expect(bare.rowLeft, "the form's own 16px padding").toBe(16);
    expect(bare.rowWidth).toBe(FRAME_WIDTH - 32);
    expect(bare.formTop, "the brand row is its padded height, not a bare line of text").toBeGreaterThan(30);
    // And the sheets that did arrive in step 1 changed nothing about where the form sits.
    expect({ ...bare, shifts: [] }).toEqual({ ...styled, shifts: [] });
  } finally {
    await page.unrouteAll({ behavior: "ignoreErrors" });
    await db.from("forms").delete().eq("public_id", publicId);
  }
});

test("a logo that arrives late moves nothing in an embedded form", async ({ page, baseURL }) => {
  // The other shift a client's site saw from this form (2026-12-20: 0.23 in
  // the frame, the form pushed down 25px), and unlike the stylesheet one it
  // was a real paint-level move in every browser. The helper says how it is
  // reproduced and what mutations it catches (`late-logo.ts`).
  //
  // Hosted as the test above hosts it, at a width a client's column really is:
  // narrow enough that the brand name has to share the row with the logo.
  //
  // On the per-run fixture account, never Test Client One: this writes a form
  // row, inserted directly as the tests above do.
  const fixture = readClientFixture();
  test.skip(!fixture, "client fixture file missing — run through the setup project");
  const db = serviceDb();
  const publicId = `e2el${Date.now()}`;
  const { error } = await db.from("forms").insert({
    account_id: fixture!.accountId, public_id: publicId, name: `E2E Late Logo ${publicId}`,
    status: "published",
    fields: [
      { key: "first_name", kind: "core.first_name", label: "First name", required: true },
      { key: "email", kind: "core.email", label: "Email", required: true },
    ],
  });
  expect(error, error?.message).toBeNull();

  const hostUrl = new URL("/__e2e-late-logo-host", baseURL).href;
  await page.route(hostUrl, (route) => route.fulfill({
    contentType: "text/html",
    body: `<!doctype html><body style="margin:0">
      <iframe id="f" src="${new URL(`/f/${publicId}`, baseURL).href}" style="width:349px;height:560px;border:0"></iframe>
    </body>`,
  }));
  const held = await holdTheLogo(page);

  try {
    await page.goto(hostUrl, LATE_LOGO_GOTO);
    const frame = page.frameLocator("#f");
    await expect(frame.getByRole("button", { name: "Submit" })).toBeVisible({ timeout: 30_000 });
    // "ever": nothing in this document may move by more than a hundredth, from
    // its first frame to the one after the logo lands.
    await expectALateLogoMovesNothing(page, frame, held, { below: ".bis-form", shifts: "ever" });
  } finally {
    held.release();
    await page.unrouteAll({ behavior: "ignoreErrors" });
    await db.from("forms").delete().eq("public_id", publicId);
  }
});

test("a honeypot submission looks like success and creates nothing", async ({ page }) => {
  const stamp = Date.now();
  const formName = `E2E Spam ${stamp}`;
  const leadEmail = `e2e-spam-${stamp}@example.com`;

  try {
    const publicPath = await newPublishedForm(page, formName);

    await page.goto(publicPath);
    await page.getByLabel("First name").fill("Bot");
    await page.getByLabel("Email").fill(leadEmail);
    // The trap. A human never sees this field — it is positioned off-screen
    // rather than display:none precisely so a bot will find and fill it.
    await page.locator("#bis_hp").fill("http://spam.example");
    await page.waitForTimeout(2500);
    await page.getByRole("button", { name: "Submit" }).click();

    // Identical to the honest path on purpose: telling a bot which guard fired
    // is free tuning information.
    await expect(page.getByRole("status")).toContainText(/thank you/i);

    const db = serviceDb();
    const { data: form } = await db.from("forms").select("id").eq("name", formName).single();
    const { data: rows } = await db.from("form_submissions")
      .select("spam_reason, contact_id").eq("form_id", form!.id);
    expect(rows).toHaveLength(1);
    expect(rows![0]!.spam_reason).toBe("honeypot");
    expect(rows![0]!.contact_id).toBeNull();

    const { data: contact } = await db.from("contacts").select("id").eq("email", leadEmail);
    expect(contact, "a blocked submission must not create a contact").toHaveLength(0);
  } finally {
    await purge(formName, leadEmail);
  }
});

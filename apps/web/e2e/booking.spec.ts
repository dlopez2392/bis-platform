import { test, expect, type Page, type BrowserContext } from "./fixtures/test";
import { config as loadEnv } from "dotenv";
import { serviceDb, updateCalendarSettings, getOrCreateCalendar } from "@bis/db";
import { openFixtureCalendar, paintedContrast, e2eAuthor, readClientFixture } from "./support";

// Same two paths, same reason, as every other spec that talks to Supabase
// from the Playwright runner process directly (cleanup below), not through a
// Next request.
loadEnv({ path: "apps/web/.env.local" });
loadEnv({ path: ".env.local" });

// One long journey, not several short tests: every later step depends on
// state the earlier ones created (the calendar's public URL, the booking's
// cancel link), so splitting it would mean re-deriving that state per test
// or sharing it through module state — both worse than one linear story.
// The whole suite already runs `workers: 1` against a shared build+database
// (see playwright.config.ts), so this buys nothing by being several tests.
test.describe.configure({ timeout: 180_000 });

const HOURS_DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;

/** The public booking page's loading state is the skeleton block
 *  (`booking-page.tsx`: `.bis-booking-skeletons`, rendered while
 *  `loadingSlots || !bookerTimezone`). Waiting for it to leave the DOM,
 *  rather than a fixed delay, is what makes the slot-finder below correct
 *  against a real server-action round trip whose cost this spec has no way
 *  to predict. This used to wait on a literal "…" placeholder; when the
 *  redesign replaced it with skeletons the wait resolved instantly, the
 *  finder counted slots before they had loaded, and walked six weeks of
 *  "empty" days — a false negative, not a calendar problem. */
async function waitForSlotsSettled(page: Page): Promise<void> {
  await expect(page.locator(".bis-booking-skeletons")).toHaveCount(0, { timeout: 15_000 });
}

/**
 * Walks the public booking widget's week strip forward — up to 6 weeks,
 * comfortably inside the calendar's default 30-day `maxAdvanceDays` — and
 * returns the first day that offers at least one slot, plus that slot's own
 * rendered label. The label is what step 4 later asserts is GONE and step 5
 * asserts is back: capturing it here, rather than re-deriving it from the
 * booked ISO instant, is what keeps that assertion locked to what a visitor
 * actually SAW (booker-local formatting — the recorded lesson: this route
 * renders slot times in the BROWSER's zone, not the account's).
 *
 * Deliberately does not assume "today" has an offered slot: the calendar's
 * default `min_notice_hours` (12) can easily push the first bookable instant
 * past today's close, and this spec sets no explicit override for it.
 */
async function findFirstOfferedSlot(
  page: Page,
): Promise<{ weeksForward: number; dayIndex: number; slotLabel: string }> {
  await waitForSlotsSettled(page);
  for (let week = 0; week < 6; week++) {
    const dayButtons = page.locator("button.bis-booking-day:not([disabled])");
    const dayCount = await dayButtons.count();
    for (let dayIndex = 0; dayIndex < dayCount; dayIndex++) {
      await dayButtons.nth(dayIndex).click();
      await waitForSlotsSettled(page);
      const slotButtons = page.locator("button.bis-booking-slot");
      if ((await slotButtons.count()) > 0) {
        const slotLabel = (await slotButtons.first().innerText()).trim();
        return { weeksForward: week, dayIndex, slotLabel };
      }
    }
    const nextWeek = page.getByRole("button", { name: "Next week" });
    if (!(await nextWeek.isEnabled())) break;
    await nextWeek.click();
  }
  throw new Error(
    "booking e2e: no offered slot within 6 weeks — Mon-Fri 09:00-17:00 should have offered one; " +
    "check the calendar's min_notice_hours/max_advance_days defaults haven't changed",
  );
}

/** Replays the exact navigation `findFirstOfferedSlot` used to reach a day,
 *  against a FRESH page load (weekStart always resets to today on load) —
 *  what lets steps 4 and 5 check the same calendar day again without
 *  depending on any client-side state surviving a reload. */
async function goToDay(page: Page, weeksForward: number, dayIndex: number): Promise<void> {
  for (let w = 0; w < weeksForward; w++) {
    await page.getByRole("button", { name: "Next week" }).click();
  }
  await page.locator("button.bis-booking-day:not([disabled])").nth(dayIndex).click();
  await waitForSlotsSettled(page);
}

/**
 * Deletes only what this run created, in FK-child-first order — the same
 * shape `forms.spec.ts`'s `purge()` uses, extended to also check every
 * delete's own error (that spec's doesn't). Since 2026-08-30 this journey
 * runs on the per-run FIXTURE account (see step 1), so these rows would be
 * swept by `auth.teardown.ts`'s cascade anyway — kept because teardown only
 * runs when a suite COMPLETES, and a same-run retry of this spec should not
 * find the previous attempt's booking already holding the slot.
 *
 * Errors are logged, not thrown: throwing from a `finally` block REPLACES
 * whatever exception the `try` above it was already raising, which would
 * turn a real test failure into a confusing cleanup-only one. Reported
 * loudly in the test log is enough for a human to notice and re-run the
 * sweep by hand.
 */
async function purgeBooking(bookerEmail: string): Promise<void> {
  const db = serviceDb();
  const { data: contacts, error: contactsErr } = await db
    .from("contacts").select("id").eq("email", bookerEmail);
  if (contactsErr) {
    console.error(`booking e2e cleanup: contacts select failed: ${contactsErr.message}`);
    return;
  }
  for (const contact of contacts ?? []) {
    const { error: bookingsErr } = await db.from("bookings").delete().eq("contact_id", contact.id);
    if (bookingsErr) {
      console.error(`booking e2e cleanup: bookings delete for ${contact.id} failed: ${bookingsErr.message}`);
    }

    const { data: convos, error: convoSelectErr } = await db
      .from("conversations").select("id").eq("contact_id", contact.id);
    if (convoSelectErr) {
      console.error(`booking e2e cleanup: conversations select for ${contact.id} failed: ${convoSelectErr.message}`);
    }
    for (const convo of convos ?? []) {
      const { error: msgErr } = await db.from("messages").delete().eq("conversation_id", convo.id);
      if (msgErr) {
        console.error(`booking e2e cleanup: messages delete for ${convo.id} failed: ${msgErr.message}`);
      }
      const { error: convoErr } = await db.from("conversations").delete().eq("id", convo.id);
      if (convoErr) {
        console.error(`booking e2e cleanup: conversations delete for ${convo.id} failed: ${convoErr.message}`);
      }
    }

    const { error: contactErr } = await e2eAuthor(db.from("contacts").delete()).eq("id", contact.id);
    if (contactErr) {
      console.error(`booking e2e cleanup: contacts delete for ${contact.id} failed: ${contactErr.message}`);
    }
  }
}

/** Disabled, empty hours — the calendar's inert resting state, so the next
 *  spec (or a human) never finds `Test Client One` silently bookable. Uses
 *  the same `@bis/db` helper the settings action itself calls, by explicit
 *  account id, rather than driving the UI a second time. */
async function resetCalendar(accountId: string): Promise<void> {
  try {
    await updateCalendarSettings(serviceDb(), accountId, { enabled: false, openHours: {} }, "e2e-cleanup");
  } catch (e) {
    console.error(`booking e2e cleanup: calendar reset for ${accountId} failed: ${String(e)}`);
  }
}

test("a stranger books, the operator sees it, the slot dies and revives", async ({ page, browser }) => {
  const stamp = Date.now();
  const bookerFirstName = "E2E";
  const bookerLastName = `Booker ${stamp}`;
  const bookerFullName = `${bookerFirstName} ${bookerLastName}`;
  // `+bkg<stamp>`: a plus-addressed, timestamp-unique mailbox on the same
  // IANA-reserved documentation domain the rest of this suite uses — never a
  // real inbox, and unique enough that this run's row can never be confused
  // with another concurrent or leftover one.
  const bookerEmail = `e2e+bkg${stamp}@example.com`;
  const noteText = `E2E booking note ${stamp}`;

  let accountId = "";
  let anonContext: BrowserContext | undefined;

  try {
    // --- Step 1: the agency configures the calendar (Task 9's own surface) ---
    // The per-run FIXTURE account, not `Test Client One` (2026-08-30): this
    // journey flips calendar settings and leaves the calendar disabled when
    // done, and there is exactly one Supabase project — on the shared seeded
    // account those writes are PRODUCTION writes, and they wiped a live
    // video exit-gate configuration twice in one afternoon.
    accountId = await openFixtureCalendar(page);
    await expect(page).toHaveURL(/\/calendar$/);

    // Clear every day first — defensive against a prior killed run's hours
    // surviving past its own `finally` (a hard-killed process, unlike a
    // clean Ctrl-C, can skip it) — then set the Mon-Fri window this journey
    // needs. IDs, not `getByLabel("From")`: the day labels are `sr-only` and
    // identical across all seven rows, so a label query is ambiguous under
    // strict mode (the `client-branding.spec.ts` lesson).
    for (const day of HOURS_DAYS) {
      await page.locator(`#hours-${day}-from`).fill("");
      await page.locator(`#hours-${day}-to`).fill("");
    }

    // --- The 08:00/18:00 seed fires on a deliberate pointer-open ONLY ------
    // Pinned here because the first version of that seed (`2cf6f25`) fired on
    // plain FOCUS, and this journey is what found it: `fill("")` focuses
    // before it writes, so the loop above could not clear a field that
    // re-seeded itself ("Malformed value"). The product half is worse than
    // the test half — a day whose two sides are both non-blank is an OPEN day
    // to `rowsToOpenHours`, so tabbing across a closed row and pressing Save
    // put the business on the schedule for it. Saturday stays closed for the
    // rest of this journey, so it is the honest row to prove it on.
    const satFrom = page.locator("#hours-sat-from");
    const satTo = page.locator("#hours-sat-to");
    await satFrom.focus();
    await satTo.focus();                    // ...which blurs sat-from
    await page.locator("#notifyEmails").focus(); // ...which blurs sat-to
    await expect(satFrom, "tabbing through a closed day must not open it").toHaveValue("");
    await expect(satTo, "tabbing through a closed day must not open it").toHaveValue("");

    // A bare pointerdown, with no accompanying click, is what actually
    // discriminates `onPointerDown` from a regression to `onClick`:
    // Playwright's `.click()` below dispatches a full
    // pointerdown+mousedown+mouseup+click sequence, so it would still fire
    // an `onClick` handler too and prove nothing about which one is really
    // wired. `#hours-sat-to` is still blank and untouched here — seeding it
    // is only observable if `onPointerDown` is the real handler. `button: 0`
    // matches the primary-button guard in `calendar-settings.tsx`, the same
    // as a real left-click would report.
    await page.dispatchEvent("#hours-sat-to", "pointerdown", { bubbles: true, cancelable: true, button: 0 });
    await expect(satTo, "a bare pointerdown must seed the field — onClick would not fire here").toHaveValue("18:00");

    // A pointer going down on the field still seeds it — the operator's own
    // fix, the reason any of this exists. (Center-click lands on a time
    // segment, not the clock affordance, so no native picker is left open.)
    await satFrom.click();
    await expect(satFrom).toHaveValue("08:00");
    await satTo.click();
    await expect(satTo).toHaveValue("18:00");
    // And a seeded field is still clearable, which is the whole test-half
    // regression: Saturday goes back to closed for the rest of the journey.
    await satFrom.fill("");
    await satTo.fill("");
    await expect(satFrom).toHaveValue("");
    await expect(satTo).toHaveValue("");

    for (const day of ["mon", "tue", "wed", "thu", "fri"] as const) {
      await page.locator(`#hours-${day}-from`).fill("09:00");
      await page.locator(`#hours-${day}-to`).fill("17:00");
    }

    await page.getByRole("combobox", { name: "Appointment length" }).click();
    await page.getByRole("option", { name: "60 min" }).click();
    // No buffer, set here rather than assumed from the column's default: the
    // F-048 move step below moves the booking to the very next slot (the
    // move page offers a booking's neighbours), and then asserts the OLD
    // slot is offered again — a buffer around the new booking would hide it.
    await page.getByRole("combobox", { name: "Buffer between appointments" }).click();
    await page.getByRole("option", { name: "0 min", exact: true }).click();

    await page.getByLabel("Accept bookings").check();

    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.getByText("Booking settings saved")).toBeVisible();

    // Re-fetches the Server Component with the just-saved `enabled: true` —
    // the embed card's "Direct link" only renders once that prop is true,
    // and this is more certain than trusting the Server Action's own
    // automatic revalidation timing.
    await page.reload();

    const publicLink = page.getByRole("link", { name: /\/b\// });
    await expect(publicLink).toBeVisible();
    const publicHref = await publicLink.getAttribute("href");
    expect(publicHref, "an enabled calendar must expose a direct booking link").toBeTruthy();
    const publicPath = new URL(publicHref!).pathname;

    // --- Step 2: a stranger books, in a fresh anonymous context ------------
    anonContext = await browser.newContext();
    const anonPage = await anonContext.newPage();

    const navigatedAt = Date.now();
    await anonPage.goto(publicPath);

    // --- P7: the brand header tracks the column it heads --------------------
    // The same property public-form-theme.spec.ts:118-129 already pins for /f.
    // The brand header is a SIBLING of the booking column, not a child, so it
    // needs the column's own measure or the client's logo hangs at the far
    // left while the page it belongs to sits centred. No viewport change: the
    // project's Desktop Chrome default is already 1280 wide, which is all this
    // needs to expose the difference.
    const boxOf = async (selector: string) => {
      const b = await anonPage.locator(selector).boundingBox();
      if (!b) throw new Error(`${selector} has no box — it did not render`);
      return b;
    };
    const bookingColumn = await boxOf(".bis-booking");
    const bookingBrand = await boxOf(".bis-brand");
    expect(Math.abs(bookingBrand.x - bookingColumn.x), "the brand header tracks the column")
      .toBeLessThanOrEqual(1);

    await expect(anonPage.getByText("Powered by BIS")).toBeVisible();

    const { weeksForward, dayIndex, slotLabel } = await findFirstOfferedSlot(anonPage);
    await anonPage.locator("button.bis-booking-slot").first().click();

    // --- P7: the error a customer reads must clear AA -----------------------
    // The fixture is a THEMED tenant. A raw #b91c1c measures 2.93:1 on all
    // three dark ramps — under AA, on the sentence telling someone their email
    // address is wrong. /f tokenised this exact value for this exact reason
    // (form-css.ts); this page had not.
    //
    // Submitting empty is the cheapest way to render it, and it is SAFE here:
    // actions.ts checks required fields BEFORE any spam guard ("Real errors,
    // for real people, before any spam guard"), so this never trips the
    // MIN_FILL_MS fake-success path and never writes a booking.
    await anonPage.getByRole("button", { name: /confirm booking/i }).click();
    const bookingError = anonPage.locator(".bis-booking-error").first();
    await expect(bookingError).toBeVisible();
    const errorColour = await bookingError.evaluate((el) => getComputedStyle(el).color);
    const pageBackground = await anonPage.locator(".bis-booking-page").evaluate(
      (el) => getComputedStyle(el).backgroundColor,
    );
    // Guard against a vacuous pass: .bis-booking-page paints
    // `var(--background, transparent)`, and a transparent background would
    // make any ratio meaningless rather than wrong.
    expect(pageBackground, "the page must paint an opaque background to measure against")
      .not.toBe("rgba(0, 0, 0, 0)");
    expect(paintedContrast(errorColour, pageBackground),
      "the error a customer reads must clear AA against the page it sits on")
      .toBeGreaterThanOrEqual(4.5);

    await anonPage.getByLabel("First name").fill(bookerFirstName);
    await anonPage.getByLabel(/Last name/).fill(bookerLastName);
    await anonPage.getByLabel("Email").fill(bookerEmail);
    await anonPage.getByLabel(/^Note/).fill(noteText);

    // The fill-time guard rejects anything faster than MIN_FILL_MS (2s) from
    // the page's own render token — a rejected submission FAKE-SUCCEEDS with
    // `cancelUrl: ""`, indistinguishable from a real booking by the success
    // panel alone. Waiting out the full window from page load, not just from
    // here, is what makes the non-empty cancelUrl assertion below actually
    // mean something.
    const elapsedMs = Date.now() - navigatedAt;
    if (elapsedMs < 2_500) await anonPage.waitForTimeout(2_500 - elapsedMs);

    await anonPage.getByRole("button", { name: "Confirm booking" }).click();
    await expect(anonPage.getByRole("status")).toContainText(/booked in/i);

    // THE positive proof, before any absence assertion follows: a real
    // booking got a real cancel link. The too-fast/honeypot/malformed-token
    // paths all return the identical success panel with `cancelUrl: ""` —
    // this is the one thing that tells the two apart from the outside.
    const cancelLink = anonPage.getByRole("link", { name: /cancel or reschedule/i });
    await expect(cancelLink).toBeVisible();
    const cancelHref = await cancelLink.getAttribute("href");
    expect(
      cancelHref,
      "a genuine booking must expose a non-empty cancel link — an empty one means the " +
      "too-fast/honeypot/token guard fired and nothing was actually booked",
    ).toBeTruthy();

    // --- F-048: the add-to-calendar file, offered on the success screen ----
    // A plain GET (no mutation): the file must come back as text/calendar,
    // carrying one event with a UID, for the booking just made.
    const calendarLink = anonPage.getByRole("link", { name: "Add to my calendar" });
    await expect(calendarLink).toBeVisible();
    const calendarHref = await calendarLink.getAttribute("href");
    expect(calendarHref, "a genuine booking must offer its calendar file").toBeTruthy();
    const ics = await anonPage.request.get(calendarHref!);
    expect(ics.status()).toBe(200);
    expect(ics.headers()["content-type"]).toBe("text/calendar; charset=utf-8");
    const icsBody = await ics.text();
    expect(icsBody.startsWith("BEGIN:VCALENDAR\r\n")).toBe(true);
    expect(icsBody).toMatch(/\r\nUID:[^\r\n]+@bookings\.bis-rgv\.com\r\n/);

    // --- Step 3: the operator sees it, positive assertions first -----------
    await page.goto(`/dashboard/accounts/${accountId}/conversations`);
    const thread = page.getByRole("link").filter({ hasText: bookerFullName });
    await expect(thread).toBeVisible();
    await expect(thread.getByLabel(/unread/)).toBeVisible();
    // The thread names the SLOT, not just the booker — the preview is the
    // booking message's own body (`Booking: <when>`), not a generic "New
    // message" label.
    await expect(thread).toContainText("Booking");

    // F-046 part 1 (plan Task 14, correction 15): `BookingsList` is gone — the agenda's job drawer, opened
    // by `?job=<id>`, is where a booking's details and its Cancel now live. The id is read by its own
    // cancel token (cancelHref's last path segment), not guessed from a row: there is no row left to guess
    // from, and `cancelHref` is already held above from step 2.
    const cancelToken = new URL(cancelHref!, "http://placeholder").pathname.split("/").pop()!;
    const { data: bookingRow, error: bookingLookupErr } = await serviceDb()
      .from("bookings").select("id").eq("cancel_token", cancelToken).maybeSingle();
    if (bookingLookupErr || !bookingRow) {
      throw new Error(
        `booking e2e: could not read the booking id for cancel_token ${cancelToken}: ` +
        `${bookingLookupErr?.message ?? "no row"}`,
      );
    }
    const bookingId = bookingRow.id as string;

    await page.goto(`/dashboard/accounts/${accountId}/calendar?job=${bookingId}`);
    const drawer = page.getByRole("dialog");
    await expect(drawer).toContainText(bookerFullName);
    await expect(drawer).toContainText(noteText);

    // --- F-048: Cancel composes the customer's email, then Undo -------------
    // This booker has an email, so Cancel opens the dialog that composes the
    // notice; cancelling says the email will go once the toast closes. Undo,
    // inside that window, puts the booking back before anything is sent, so
    // the steps below still find it live (and the notice is never sent: its
    // queued thread row is removed, which purgeBooking would sweep anyway).
    await drawer.getByRole("button", { name: "Cancel", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: `Cancel ${bookerFullName}'s appointment` });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByLabel(`Email ${bookerFullName} that it's cancelled`)).toBeChecked();
    await dialog.getByRole("button", { name: "Cancel appointment" }).click();
    const noticeToast = page.locator("[data-sonner-toast]")
      .filter({ hasText: "We'll email the customer when this closes" });
    await expect(noticeToast).toBeVisible();
    await noticeToast.getByRole("button", { name: "Undo" }).click();
    await expect(page.getByText("Appointment is back on.")).toBeVisible();

    // --- Step 4: the SAME slot is gone from the public page ----------------
    // Negative half, locked to the exact label step 2 captured — a fresh
    // page load resets the week strip back to today, so this replays the
    // same forward-paging to land on the same calendar day again.
    await anonPage.goto(publicPath);
    await goToDay(anonPage, weeksForward, dayIndex);
    await expect(anonPage.getByRole("button", { name: slotLabel, exact: true })).toHaveCount(0);

    // --- P7: an operator's fixed mode outranks the host's hint --------------
    // NOT a proof of the ?theme= fix — that one is asserted structurally in
    // cancel/[token]/actions.test.ts, because this fixture fixes
    // `brandMode: "dark"` and a fixed mode correctly outranks any hint
    // ("a hint stands in for a mode nobody fixed", public-form-theme.ts:231),
    // so a behavioural assertion here passes with or without the fix.
    //
    // What this DOES pin is that precedence rule: a host page must never
    // override a mode the operator deliberately set. Nothing else covers it.
    //
    // A read-only GET — the page only cancels on CancelForm's submit, which
    // this never clicks, so Step 5's booking is still live below.
    await anonPage.goto(`${cancelHref!}${cancelHref!.includes("?") ? "&" : "?"}theme=light`);
    await expect(anonPage.getByText(/Powered by|Con tecnología/)).toBeVisible();
    const cancelHinted = await anonPage.locator(".bis-cancel-page").evaluate(
      (el) => getComputedStyle(el).backgroundColor,
    );
    await anonPage.goto(cancelHref!);
    const cancelUnhinted = await anonPage.locator(".bis-cancel-page").evaluate(
      (el) => getComputedStyle(el).backgroundColor,
    );
    expect(cancelHinted, "a host's light hint must not override the operator's fixed dark mode")
      .toBe(cancelUnhinted);

    // --- F-048: the customer moves their own booking ------------------------
    // From the link every email carries: the cancel page offers the move.
    // The move page's picker is the booking page's own, offering the day as
    // it will be once the move commits, so the booking's own slot is not on
    // it (it overlaps itself) and the first offered slot is a NEW time.
    await anonPage.goto(cancelHref!);
    await anonPage.getByRole("link", { name: "Change the time instead" }).click();
    await expect(anonPage).toHaveURL(/\/move\//);
    await expect(anonPage.getByText("Your booking now")).toBeVisible();
    const moved = await findFirstOfferedSlot(anonPage);
    await anonPage.locator("button.bis-booking-slot").first().click();
    await anonPage.getByRole("button", { name: "Move my booking" }).click();
    await expect(anonPage.getByRole("status")).toContainText(/has been moved/i);
    // The NEW booking's own link (a new token): an empty one would mean no
    // move happened.
    const newCancelLink = anonPage.getByRole("link", { name: /change or cancel/i });
    await expect(newCancelLink).toBeVisible();
    const newCancelHref = await newCancelLink.getAttribute("href");
    expect(newCancelHref, "a real move hands back the new booking's own link").toBeTruthy();
    expect(newCancelHref).not.toBe(cancelHref);

    // The old link now says the booking moved, not that it was cancelled.
    await anonPage.goto(cancelHref!);
    await expect(anonPage.getByRole("status")).toContainText(/was moved/i);

    // The old slot frees, and the new one is taken.
    await anonPage.goto(publicPath);
    await goToDay(anonPage, weeksForward, dayIndex);
    await expect(anonPage.getByRole("button", { name: slotLabel, exact: true })).toBeVisible();
    await anonPage.goto(publicPath);
    await goToDay(anonPage, moved.weeksForward, moved.dayIndex);
    await expect(anonPage.getByRole("button", { name: moved.slotLabel, exact: true })).toHaveCount(0);

    // --- Step 5: cancel via the NEW booking's link, then idempotent replay --
    await anonPage.goto(newCancelHref!);
    await expect(anonPage.getByText("Cancel this booking?")).toBeVisible();
    await anonPage.getByRole("button", { name: "Cancel booking" }).click();
    await expect(anonPage.getByRole("status")).toContainText(/already been cancelled/i);

    // Opening the SAME link again must be a no-op that reads the same way,
    // not an error and not a second cancellation event.
    await anonPage.goto(newCancelHref!);
    await expect(anonPage.getByRole("status")).toContainText(/already been cancelled/i);

    // A cancelled booking frees its range — the moved-to slot must be
    // offered again.
    await anonPage.goto(publicPath);
    await goToDay(anonPage, moved.weeksForward, moved.dayIndex);
    await expect(anonPage.getByRole("button", { name: moved.slotLabel, exact: true })).toBeVisible();

    // --- Step 6: disabling the calendar takes the public URL down ----------
    await page.goto(`/dashboard/accounts/${accountId}/calendar`);
    await page.getByLabel("Accept bookings").uncheck();
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.getByText("Booking settings saved")).toBeVisible();

    const response = await anonPage.goto(publicPath);
    expect(response?.status(), "a disabled calendar's public URL must 404").toBe(404);
    // D-109: a REAL calendar's dead end renders inside the booking page's own
    // segment layout, which wraps it in the business's brand. The wrapper is
    // the proof the not-found was caught BESIDE that layout (#185's attempt
    // rendered the neutral one above it); the fixture account may have no
    // logo or name, so the attribute, not the brand, is what is asserted.
    await expect(anonPage.getByText("We can't find this page.")).toBeVisible();
    await expect(anonPage.locator("[data-booking-dead-end]")).toHaveCount(1);
    // An id that never existed stays neutral: same 404, same words, no brand.
    const unknown = await anonPage.goto("/b/zzzzzzzzzzzz");
    expect(unknown?.status(), "an unknown calendar id must 404").toBe(404);
    await expect(anonPage.getByText("We can't find this page.")).toBeVisible();
    await expect(anonPage.locator("[data-booking-dead-end]")).toHaveCount(0);
  } finally {
    if (anonContext) await anonContext.close().catch(() => {});
    await purgeBooking(bookerEmail);
    if (accountId) await resetCalendar(accountId);
  }
});

test("an embedded booking page holds its layout while the zone and the times arrive", async ({ page, baseURL }) => {
  // Two things land after the page is on screen, and both used to move it:
  //
  // - The visitor's time zone. The line that names it was an EMPTY paragraph
  //   on the server (an ordinary space where a non-breaking one was meant), so
  //   when the zone arrived the times moved down 30px: 0.017 to 0.031 on the
  //   layout-shift metric, inside the frame, a second after first paint.
  // - The day's times. The skeleton cannot know how many there are, so the
  //   footer under it jumped: up 48px for an empty day (0.005), out of the
  //   frame for a full one (0.027). It now stays hidden until the times are in.
  //
  // Hosted the way a client's site hosts it, on a page answered here, for both
  // days: one open around the clock with no notice (as many times as a day
  // can offer), one closed.
  //
  // On the per-run fixture account, never Test Client One: this writes the
  // calendar's settings, and puts back exactly what it found.
  const fixture = readClientFixture();
  test.skip(!fixture, "client fixture file missing — run through the setup project");
  const ACTOR = "e2e-booking-shift";
  const db = serviceDb();
  const calendar = await getOrCreateCalendar(db, fixture!.accountId, ACTOR);
  const prior = {
    enabled: calendar.enabled, openHours: calendar.open_hours,
    slotDurationMinutes: calendar.slot_duration_minutes, bufferMinutes: calendar.buffer_minutes,
    minNoticeHours: calendar.min_notice_hours,
  };

  const hostUrl = new URL("/__e2e-booking-host", baseURL).href;
  await page.route(hostUrl, (route) => route.fulfill({
    contentType: "text/html",
    body: `<!doctype html><body style="margin:0">
      <iframe id="b" src="${new URL(`/b/${calendar.public_id}`, baseURL).href}" style="width:364px;height:560px;border:0"></iframe>
    </body>`,
  }));
  // The fixture account has a logo, and when it lands is the network's
  // business: a late one can rewrap the name beside it. That is the logo's
  // own gap (`components/public-brand-css.ts`), not what this test pins, so
  // the image is refused and the brand row is the same on every run.
  await page.route((url) => url.pathname.includes("/storage/v1/object/"), (route) => route.abort());
  // Runs in the frame too: every layout shift the booking page's own document reports.
  await page.addInitScript(() => {
    const shifts: number[] = [];
    (window as unknown as { __shifts: number[] }).__shifts = shifts;
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) shifts.push((entry as unknown as { value: number }).value);
    }).observe({ type: "layout-shift", buffered: true });
  });
  // The times are asked for by a POST to the page's own address. Held back a
  // second, so the loading state is on screen long enough to look at.
  await page.route((url) => url.pathname.startsWith("/b/"), async (route) => {
    if (route.request().method() === "POST") await new Promise((resolve) => setTimeout(resolve, 1_000));
    await route.continue();
  });
  const frame = page.frameLocator("#b");

  /** Loads the host fresh, waits for the zone and the times, and returns what moved. */
  const settle = async () => {
    await page.goto("about:blank");
    await page.goto(hostUrl);
    // While the skeleton is up the footer keeps its place and is not shown.
    // This is what pins the rule on the CLOSED day, whose jump (0.005) is
    // under the limit below on its own. MUTATION: delete the rule in
    // booking-css.ts and the footer is visible here — this FAILS.
    await expect(frame.locator(".bis-booking-skeletons")).toBeVisible({ timeout: 30_000 });
    await expect(frame.getByText("Powered by BIS")).toBeHidden();
    await expect(frame.locator(".bis-booking-tzlabel")).toContainText("Times shown in", { timeout: 30_000 });
    await expect(frame.locator(".bis-booking-skeletons")).toHaveCount(0, { timeout: 15_000 });
    // Hidden only while the times load: it has to come back.
    await expect(frame.getByText("Powered by BIS")).toBeVisible();
    // The web font the fixture's theme names may still be swapping in.
    await page.waitForTimeout(1_000);
    const shifts = await frame.locator("html").evaluate(() => (window as unknown as { __shifts: number[] }).__shifts);
    return { max: Math.max(0, ...shifts), seen: shifts.join(", ") || "none" };
  };

  try {
    const allDay: [string, string][] = [["00:00", "23:59"]];
    await updateCalendarSettings(db, fixture!.accountId, {
      enabled: true, slotDurationMinutes: 30, bufferMinutes: 0, minNoticeHours: 0,
      openHours: { mon: allDay, tue: allDay, wed: allDay, thu: allDay, fri: allDay, sat: allDay, sun: allDay },
    }, ACTOR);
    const full = await settle();
    // Not asserted: HOW MANY times today still has (minutes before midnight
    // there are none, and the empty state is as good a subject).
    expect(full.max, `an open day; layout shifts inside the frame: ${full.seen}`).toBeLessThanOrEqual(0.01);

    await updateCalendarSettings(db, fixture!.accountId, { openHours: {} }, ACTOR);
    const closed = await settle();
    await expect(frame.locator(".bis-booking-empty")).toBeVisible();
    expect(closed.max, `a closed day; layout shifts inside the frame: ${closed.seen}`).toBeLessThanOrEqual(0.01);
  } finally {
    // The restore FIRST: `unrouteAll` throws on a page a timeout has already
    // closed, and the calendar must go back whatever happened to the page.
    await updateCalendarSettings(db, fixture!.accountId, prior, ACTOR)
      .catch((e) => console.error(`booking shift e2e: calendar restore failed: ${String(e)}`));
    await page.unrouteAll({ behavior: "ignoreErrors" }).catch(() => {});
  }
});

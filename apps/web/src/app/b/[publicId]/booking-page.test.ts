import { describe, it, expect } from "vitest";
import { successCopy, calendarLink } from "./booking-page";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { partOfDay, groupSlots, emptyDayTitle, SlotPicker, TZ_PLACEHOLDER } from "./slot-picker";
import { bookingStrings } from "@/lib/booking/public-strings";

/**
 * The grouping is read in the BOOKER's zone, which is the same zone the time
 * beside it is printed in. Getting that wrong would put a 9am slot under
 * "Evening" for anyone east of the account — the sort of thing that looks like
 * a bug in the calendar rather than in a label.
 */
const CHICAGO = "America/Chicago";

describe("partOfDay", () => {
  it("splits the day where a person would", () => {
    expect(partOfDay("2026-09-08T14:00:00Z", CHICAGO)).toBe("morning"); // 09:00 local
    expect(partOfDay("2026-09-08T17:00:00Z", CHICAGO)).toBe("afternoon"); // 12:00 local
    // 17:00 is the boundary and belongs to the evening: a 5pm slot is the
    // after-work one, which is how someone booking around a job reads it.
    expect(partOfDay("2026-09-08T21:59:00Z", CHICAGO)).toBe("afternoon"); // 16:59 local
    expect(partOfDay("2026-09-08T22:00:00Z", CHICAGO)).toBe("evening"); // 17:00 local
  });

  it("reads the booker's zone, not the server's", () => {
    const iso = "2026-09-08T14:00:00Z";
    expect(partOfDay(iso, "America/Chicago")).toBe("morning"); // 09:00
    expect(partOfDay(iso, "Asia/Tokyo")).toBe("evening"); // 23:00
  });

  it("puts midnight and noon on the right side of their boundaries", () => {
    expect(partOfDay("2026-09-08T05:00:00Z", CHICAGO)).toBe("morning"); // 00:00 local
    expect(partOfDay("2026-09-08T16:59:00Z", CHICAGO)).toBe("morning"); // 11:59 local
  });
});

/**
 * S-47d (task 13, spec section 5.3): the picker's empty state says the day
 * is a closed one -- not merely slot-free -- when it is in the account's
 * planned closed days, within both languages.
 */
describe("emptyDayTitle", () => {
  for (const locale of ["en", "es"] as const) {
    const s = bookingStrings(locale);

    it(`${locale}: the literal closedDay line for a day in closedDayKeys`, () => {
      expect(emptyDayTitle(s, "2026-06-02", ["2026-06-01", "2026-06-02"])).toBe(s.closedDay);
    });

    // MUTATION: `return strings.closedDay;` unconditionally -- this FAILS,
    // since every ordinary slot-free day would read "Closed this day."
    it(`${locale}: the ordinary noSlots line for a day NOT in closedDayKeys`, () => {
      expect(emptyDayTitle(s, "2026-06-03", ["2026-06-01", "2026-06-02"])).toBe(s.noSlots);
      expect(emptyDayTitle(s, "2026-06-03", ["2026-06-01", "2026-06-02"])).not.toBe(s.closedDay);
    });

    it(`${locale}: an absent closedDayKeys list never crashes and reads as ordinary`, () => {
      expect(emptyDayTitle(s, "2026-06-03", undefined)).toBe(s.noSlots);
    });
  }

  it("the two lines are typed-out literals, distinct in both languages", () => {
    expect(bookingStrings("en").closedDay).toBe("Closed this day.");
    expect(bookingStrings("es").closedDay).toBe("Cerrado este día.");
  });
});

describe("groupSlots", () => {
  it("keeps reading order and drops empty groups", () => {
    const groups = groupSlots(
      ["2026-09-08T14:00:00Z", "2026-09-08T17:30:00Z", "2026-09-08T15:00:00Z"],
      CHICAGO,
    );
    expect(groups.map((g) => g.part)).toEqual(["morning", "afternoon"]);
    // A heading with nothing under it is worse than no heading.
    expect(groups.every((g) => g.slots.length > 0)).toBe(true);
  });

  it("preserves the order slots arrived in within a group", () => {
    const [morning] = groupSlots(["2026-09-08T14:00:00Z", "2026-09-08T15:00:00Z"], CHICAGO);
    expect(morning?.slots).toEqual(["2026-09-08T14:00:00Z", "2026-09-08T15:00:00Z"]);
  });

  it("returns nothing at all for a day with no slots", () => {
    expect(groupSlots([], CHICAGO)).toEqual([]);
  });
});

/**
 * Every class the booking page renders has a rule somewhere.
 *
 * The step dots and the "Powered by BIS" footer shipped as markup with no CSS
 * at all, so every booking page — the one framed on bis-rgv.com included —
 * showed a browser-default numbered list of all three step names and a blue
 * underlined link, for weeks, with every test green. Read from source rather
 * than rendered: a class with no rule is invisible to any assertion about the
 * DOM, which is exactly how it survived.
 *
 * F-048: the picker lives in `slot-picker.tsx` (the booking page and the
 * move page both render it) and the sheet in `booking-css.ts`; the move
 * page's own markup is scanned too, against the same sheet.
 */
// What the SERVER sends, before the visitor's zone is known. The zone and the
// times arrive after hydration, so anything the server leaves out has to push
// the page around when it lands.
describe("the slot picker's first render holds its final layout", () => {
  const firstRender = () => renderToStaticMarkup(createElement(SlotPicker, {
    locale: "en", strings: bookingStrings("en"), todayKey: "2026-09-08", maxAdvanceDays: 30,
    bookerTimezone: null, getSlots: async () => ({ slots: [] }),
    selectedSlot: null, onPick: () => {}, refreshKey: 0,
  }));

  // The timezone line was an EMPTY paragraph on the server: an ordinary space
  // collapses, so there was no line and its margin folded into the week
  // strip's. When the zone arrived, everything under it moved down 30px.
  // MUTATION: make TZ_PLACEHOLDER an ordinary space — this FAILS.
  it("the timezone line already holds a line: a non-breaking space, never a collapsible one", () => {
    expect(TZ_PLACEHOLDER).toBe("\u00a0");
    expect(firstRender()).toContain(`<p class="bis-booking-tzlabel">\u00a0</p>`);
  });
});

describe("booking page styles", () => {
  // DESIGN.md "Shape & motion": radii are 8 (controls), 12 (cards) and 999
  // (pills), nothing else, and tokens only. These pages render outside the
  // dashboard's token layer, so each token carries its value as the fallback
  // (`var(--token, <fallback>)`, the file's own convention). Fix round 1 (m1):
  // four cards sat at 11px.
  it("uses only the radius tokens (card 12, control 8) and the pill, never a bare length (mutation: put one card back at 11px → FAILS)", async () => {
    const { BOOKING_CSS } = await import("./booking-css");
    const radii = [...BOOKING_CSS.matchAll(/border-radius:\s*([^;]+);/g)].map((x) => x[1]!.trim());
    expect(radii.length).toBeGreaterThan(10);
    expect(radii.filter((r) => !["var(--radius-card, 12px)", "var(--radius-ctl, 8px)", "999px"].includes(r))).toEqual([]);
    for (const card of [".bis-booking-empty", ".bis-booking-chosen", ".bis-booking-current", ".bis-booking-success"]) {
      const at = BOOKING_CSS.indexOf(`${card} {`);
      expect(at, card).toBeGreaterThan(-1);
      expect(BOOKING_CSS.slice(at, BOOKING_CSS.indexOf("}", at)), card).toContain("border-radius: var(--radius-card, 12px)");
    }
  });

  it("styles every bis-booking-* class the markup uses", async () => {
    const fs = await import("node:fs");
    const path = await import("node:path");
    const here = path.join(process.cwd(), "src/app/b/[publicId]");
    const read = (rel: string) => fs.readFileSync(path.join(here, rel), "utf8");
    // The strings the pages send, not their source files: a class named only
    // in a comment must not count as styled.
    const { BOOKING_CSS } = await import("./booking-css");
    const { PUBLIC_BRAND_CSS } = await import("@/components/public-brand-css");
    const sheets = [BOOKING_CSS, PUBLIC_BRAND_CSS].join("\n");
    const markup = ["booking-page.tsx", "slot-picker.tsx", "move/[token]/move-form.tsx", "move/[token]/page.tsx"]
      .map(read).join("\n");
    // Every page that renders this markup ships the sheet it is checked against.
    for (const rel of ["booking-page.tsx", "move/[token]/page.tsx"]) {
      expect(read(rel), rel).toMatch(/<style>\{BOOKING_CSS\}<\/style>/);
    }

    const used = new Set<string>();
    for (const m of markup.matchAll(/className=(?:"([^"]+)"|\{`([^`]+)`\})/g)) {
      for (const token of (m[1] ?? m[2] ?? "").split(/\s+/)) {
        const name = token.replace(/\$\{.*$/, "");
        if (name.startsWith("bis-booking")) used.add(name);
      }
    }
    expect(used.size).toBeGreaterThan(10); // the scan found the markup at all
    // Named on purpose, not skipped by pattern: a wrapper whose children carry
    // all the styling (`.bis-booking-row`, `.bis-booking-submit`). Adding a
    // class here is a decision someone has to write down.
    const deliberatelyBare = new Set(["bis-booking-form"]);
    const unstyled = [...used]
      .filter((c) => !deliberatelyBare.has(c))
      .filter((c) => !new RegExp(`\\.${c}(?![\\w-])`).test(sheets));
    expect(unstyled, "classes rendered with no rule in BOOKING_CSS or PUBLIC_BRAND_CSS").toEqual([]);
  });
});

/**
 * D-033. The success screen said "We've sent a confirmation to your email"
 * even when the send failed — and then told the booker to cancel "with the
 * link in your confirmation email", an email that did not exist. The screen
 * now says only what is true, from the action's `confirmationSent`.
 */
describe("successCopy — the success screen says only what is true (D-033)", () => {
  for (const locale of ["en", "es"] as const) {
    const s = bookingStrings(locale);

    it(`${locale}: a sent confirmation keeps the email copy and links the cancel hint`, () => {
      expect(successCopy(s, { cancelUrl: "https://x/b/p/cancel/t", confirmationSent: true })).toEqual({
        body: s.successBody, cancelHint: s.cancelHint, cancelHref: "https://x/b/p/cancel/t",
      });
    });

    it(`${locale}: a failed send never claims an email (mutation: ignore confirmationSent → FAILS)`, () => {
      const copy = successCopy(s, { cancelUrl: "https://x/b/p/cancel/t", confirmationSent: false });
      expect(copy.body).toBe(s.successBodyNoEmail);
      expect(copy.body).not.toBe(s.successBody);
      // The link on this screen is now the ONLY way to cancel: the hint says
      // to keep it, and is not the one that points at an email.
      expect(copy.cancelHint).toBe(s.cancelHintNoEmail);
      expect(copy.cancelHint).not.toBe(s.cancelHint);
      expect(copy.cancelHref).toBe("https://x/b/p/cancel/t");
    });

    it(`${locale}: no email and no link says to contact the business, with nothing to click`, () => {
      expect(successCopy(s, { cancelUrl: "", confirmationSent: false })).toEqual({
        body: s.successBodyNoEmail, cancelHint: s.cancelHintNoEmailNoLink, cancelHref: null,
      });
    });

    it(`${locale}: a sent confirmation with no link still points at the email, unlinked (the existing shape)`, () => {
      expect(successCopy(s, { cancelUrl: "", confirmationSent: true })).toEqual({
        body: s.successBody, cancelHint: s.cancelHint, cancelHref: null,
      });
    });
  }

  it("the no-email copy mentions no sent email in either language", () => {
    expect(bookingStrings("en").successBodyNoEmail).not.toMatch(/we've sent|we sent/i);
    expect(bookingStrings("es").successBodyNoEmail).not.toMatch(/te enviamos/i);
  });
});

describe("calendarLink — the success screen offers the add-to-calendar file (F-048)", () => {
  for (const locale of ["en", "es"] as const) {
    const s = bookingStrings(locale);
    it(`${locale}: a link to the file, in the booker's language, whenever there is one (mutation: always null → FAILS)`, () => {
      expect(calendarLink(s, { calendarUrl: "https://x/b/p/ics/t" })).toEqual({ href: "https://x/b/p/ics/t", label: s.addToCalendar });
    });
    it(`${locale}: nothing at all without a url — never a link to nowhere`, () => {
      expect(calendarLink(s, { calendarUrl: "" })).toBeNull();
    });
  }
});

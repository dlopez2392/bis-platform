import { type FrameLocator, type Page, expect } from "@playwright/test";

/**
 * "A logo that arrives late moves nothing", for any public page that draws the
 * brand header (`components/public-brand.tsx`). Used by forms.spec.ts,
 * booking.spec.ts and concierge.spec.ts.
 *
 * What it guards: the <img> used to carry no size, so the header row took the
 * logo's height, and the brand name beside it rewrapped, at the moment the
 * image landed. Measured 2026-12-20 on an embedded form: one layout shift of
 * 0.23, the form pushed down 25px. An upload's stored name now carries the
 * picture's size and the header reserves the box from the address alone
 * (`lib/branding/logo-box.ts`).
 *
 * How: the logo request is HELD, not merely slowed, so "before" is read while
 * it is certainly still pending and no timing decides the result. It is then
 * answered with a picture far larger than the fixture's own 24px mark, on
 * purpose, for two reasons:
 *
 * - the property is that the row takes its size from the address and never
 *   from what arrives, and a picture of the size the address already states
 *   cannot tell those apart;
 * - with the fixture's own mark the old page scored 0.002, under the 0.01
 *   line, and this would pass with the fix removed. With a 300x90 wordmark
 *   the old page scores about 0.2.
 *
 * The fixture account's own logo is never touched (other specs read it).
 */

/** A real 300x90 solid PNG, built chunk by chunk with valid CRCs. */
const WIDE_LOGO_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAASwAAABaCAIAAACNE/xKAAAA1ElEQVR42u3TAQkAAAgEsU9iECOa2hiCDJbg4FI9wKFIACYEEwImBBMCJgQTAiYEEwImBBMCJgQTAiYEEwImBBMCJgQTAiYEEwImBBMCJgQTAiYEEwImBBMCJgQTAiYEEwImBBMCJgQTAiYEEwImBBMCJgQTAiYEEwImBBMCJgQTAiYEEwImBBMCJgQTAiYEEwImBBMCJgQTAiYEEwImBBOCCVUAE4IJAROCCQETggkBE4IJAROCCQETggkBE4IJAROCCQETggkBE4IJAROCCQETwjcLsfghZKJobvwAAAAASUVORK5CYII=",
  "base64",
);
const WIDE_LOGO_WIDTH = 300;

export type HeldLogo = { release: () => void; asked: () => number };

/**
 * Call BEFORE the page navigates. Holds every Storage image request until
 * `release()`, and starts recording layout shifts in the page and in every
 * frame under it.
 *
 * Then navigate with `LATE_LOGO_GOTO`, never a bare `goto`: a page's `load`
 * event waits for its images, and for its frames' images, so the default
 * waits for the very request this is holding and the test times out (it did,
 * on this helper's first CI run).
 */
export const LATE_LOGO_GOTO = { waitUntil: "domcontentloaded" } as const;

export async function holdTheLogo(page: Page): Promise<HeldLogo> {
  let release!: () => void;
  const released = new Promise<void>((resolve) => { release = resolve; });
  let asked = 0;
  await page.route((url) => url.pathname.includes("/storage/v1/object/"), async (route) => {
    asked += 1;
    await released;
    // The page may already be gone (a failed assertion closes it first).
    await route.fulfill({ contentType: "image/png", body: WIDE_LOGO_PNG }).catch(() => {});
  });
  await page.addInitScript(() => {
    const shifts: { value: number; at: number }[] = [];
    (window as unknown as { __shifts: typeof shifts }).__shifts = shifts;
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        shifts.push({ value: (entry as unknown as { value: number }).value, at: entry.startTime });
      }
    }).observe({ type: "layout-shift", buffered: true });
  });
  return { release, asked: () => asked };
}

/**
 * Call once the page has rendered. `scope` is the page, or the frame the
 * header is in. `below` is something a growing header would push: only its
 * POSITION is compared, because its own size is free to change for reasons
 * that are none of the header's.
 *
 * `shifts`: "ever" counts every layout shift since the document began (the
 * embedded form, which must not move at all); "after-release" counts only
 * those from the moment the logo was let through, for pages that are entitled
 * to settle in their own way first.
 */
export async function expectALateLogoMovesNothing(
  page: Page, scope: Page | FrameLocator, held: HeldLogo,
  { below, shifts }: { below: string; shifts: "ever" | "after-release" },
): Promise<void> {
  const html = scope.locator("html");
  const read = () => html.evaluate((root, belowSelector) => {
    const doc = root.ownerDocument;
    const box = (selector: string) => {
      const el = doc.querySelector(selector);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return [r.left, r.top, r.width, r.height].map((n) => Math.round(n * 100) / 100);
    };
    const logo = doc.querySelector<HTMLImageElement>(".bis-brand-logo");
    return {
      boxes: {
        row: box(".bis-brand"), logo: box(".bis-brand-logo"), name: box(".bis-brand-name"),
        below: box(belowSelector)?.slice(0, 2) ?? null,
      },
      naturalWidth: logo?.naturalWidth ?? 0,
      now: performance.now(),
      shifts: (doc.defaultView as unknown as { __shifts: { value: number; at: number }[] }).__shifts,
    };
  }, below);

  await expect(scope.locator(".bis-brand-logo")).toBeAttached({ timeout: 30_000 });
  await expect(scope.locator(below).first()).toBeVisible({ timeout: 30_000 });
  // The web font the fixture's theme names has swapped in, and the frames
  // that follow it have been drawn: "before" is the page at rest.
  await html.evaluate((root) => root.ownerDocument.fonts.ready.then(() => undefined));
  await page.waitForTimeout(500);

  const before = await read();
  expect(held.asked(), "the logo was never requested through Storage: nothing was held").toBeGreaterThan(0);
  expect(before.naturalWidth, "the logo arrived before it was released").toBe(0);
  expect(before.boxes.row, "the brand row is on the page").not.toBeNull();
  expect(before.boxes.below, `${below} is on the page`).not.toBeNull();
  // MUTATION: drop `width`/`height` from the <img> in public-brand.tsx, or put
  // `width: auto; height: auto` back on `.bis-brand-logo`. The box is 0 by 0
  // until the picture lands, and every assertion from here on FAILS.
  expect(before.boxes.logo![2], "the logo's box is reserved before the picture arrives").toBeGreaterThan(0);
  expect(before.boxes.logo![3]).toBeGreaterThan(0);

  held.release();
  await expect.poll(async () => (await read()).naturalWidth, {
    message: "the held logo never loaded", timeout: 15_000,
  }).toBe(WIDE_LOGO_WIDTH);
  // The frames in which the page would react to it.
  await page.waitForTimeout(500);

  const after = await read();
  expect(after.boxes, "the brand row, the name beside the logo and what sits under them did not move")
    .toEqual(before.boxes);
  const counted = after.shifts.filter((shift) => shifts === "ever" || shift.at >= before.now);
  expect(
    Math.max(0, ...counted.map((shift) => shift.value)),
    `layout shifts (${shifts}): ${counted.map((shift) => shift.value.toFixed(4)).join(", ") || "none"}`,
  ).toBeLessThanOrEqual(0.01);
}

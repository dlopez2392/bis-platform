import { describe, expect, it } from "vitest";
import { uploadBrandLogo } from "@bis/db";
import { LOGO_MAX_HEIGHT, LOGO_MAX_WIDTH, logoBox } from "./logo-box";

const BASE = "https://x.supabase.co/storage/v1/object/public/brand-logos/acct_1";
const sized = (width: number, height: number, ext = "png") =>
  `${BASE}/logo-0123456789abcdef-${width}x${height}.${ext}`;

describe("logoBox", () => {
  // The numbers Chromium draws for the same pictures under the header's two
  // caps, measured 2026-12-21 (to the pixel: the browser's own are 133.33 by
  // 39.98 for the first). MUTATION: scale by the height cap alone and the
  // 1000x100 wordmark reserves 400px, more than twice what it is drawn at.
  it("is the picture scaled down to fit both caps", () => {
    expect(logoBox(sized(300, 90))).toEqual({ width: 133, height: 40 });
    expect(logoBox(sized(1000, 100))).toEqual({ width: 180, height: 18 });
    expect(logoBox(sized(90, 300))).toEqual({ width: 12, height: 40 });
    expect(logoBox(sized(517, 233))).toEqual({ width: 89, height: 40 });
    expect(logoBox(sized(LOGO_MAX_WIDTH, LOGO_MAX_HEIGHT))).toEqual({ width: 180, height: 40 });
  });

  // `max-width` and `max-height` never enlarge. MUTATION: drop the `1` from
  // the scale's `Math.min` and a 24px mark reserves a 40px box it will not fill.
  it("never scales a small logo up", () => {
    expect(logoBox(sized(24, 24))).toEqual({ width: 24, height: 24 });
  });

  it("never rounds a side away to nothing", () => {
    expect(logoBox(sized(2000, 10))).toEqual({ width: 180, height: 1 });
  });

  it("reads every extension an upload can have, and past a query string", () => {
    expect(logoBox(sized(300, 90, "jpg"))).toEqual({ width: 133, height: 40 });
    expect(logoBox(sized(300, 90, "webp"))).toEqual({ width: 133, height: 40 });
    expect(logoBox(`${sized(300, 90)}?v=2`)).toEqual({ width: 133, height: 40 });
  });

  // A logo stored before 2026-12-21, and anything that only looks like one.
  it("is null when the address does not say, so the header reserves nothing", () => {
    expect(logoBox(`${BASE}/logo-0123456789abcdef.png`)).toBeNull();
    expect(logoBox(`${BASE}/logo-0123456789abcdef-0x90.png`)).toBeNull();
    expect(logoBox(`${BASE}/logo-0123456789abcdef-300x.png`)).toBeNull();
    expect(logoBox(`${BASE}/logo-0123456789abcdef-300x90.svg`)).toBeNull();
    expect(logoBox(`${BASE}/photo-300x90.png`)).toBeNull();
    expect(logoBox("")).toBeNull();
  });

  // The name is written in packages/db and read here, and neither can import
  // the other's rule (see brand-name-parity.test.ts for why). This is the one
  // place that says they still agree. MUTATION: change the separator in
  // either file, or the order of the two sides, and this fails.
  it("reads what uploadBrandLogo actually writes", async () => {
    const png7x3 = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAcAAAADCAYAAABfwxXFAAAAI0lEQVR4AXyJQREAAAjCPIIYxIiWVgIAu+019OypioBZ43wAAAD//4wbDbEAAAAGSURBVAMAQOYLTWuAe6cAAAAASUVORK5CYII=",
      "base64",
    );
    const db = { storage: { from: () => ({ upload: async () => ({ error: null }) }) } } as unknown as
      Parameters<typeof uploadBrandLogo>[0];
    const path = await uploadBrandLogo(db, "acct_1", png7x3, "image/png");
    expect(logoBox(`https://x.supabase.co/storage/v1/object/public/brand-logos/${path}`))
      .toEqual({ width: 7, height: 3 });
  });
});

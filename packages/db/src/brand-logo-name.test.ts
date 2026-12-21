import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { uploadBrandLogo } from "./branding";

/**
 * The name a logo is stored under, with Storage replaced by a recorder: no
 * network, so this runs in the unit suite. The upload against real Storage is
 * `test/branding.integration.test.ts`.
 */
const PNG_7X3 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAcAAAADCAYAAABfwxXFAAAAI0lEQVR4AXyJQREAAAjCPIIYxIiWVgIAu+019OypioBZ43wAAAD//4wbDbEAAAAGSURBVAMAQOYLTWuAe6cAAAAASUVORK5CYII=",
  "base64",
);

function recorder() {
  const uploads: { path: string; contentType: string; upsert: boolean }[] = [];
  const db = {
    storage: {
      from: () => ({
        upload: async (path: string, _bytes: Uint8Array, options: { contentType: string; upsert: boolean }) => {
          uploads.push({ path, ...options });
          return { error: null };
        },
      }),
    },
  } as unknown as SupabaseClient;
  return { db, uploads };
}

describe("uploadBrandLogo — the stored name", () => {
  // The public brand header reads this size back out of the logo's address
  // and reserves the box before the image arrives. MUTATION: name the object
  // `logo-<digest>.<ext>` again and the header reserves nothing; a slow logo
  // moves the page as it did before 2026-12-21.
  it("carries the digest AND the size the picture is drawn at", async () => {
    const { db, uploads } = recorder();
    const path = await uploadBrandLogo(db, "acct_1", PNG_7X3, "image/png");
    expect(path).toMatch(/^acct_1\/logo-[0-9a-f]{16}-7x3\.png$/);
    expect(uploads).toEqual([{ path, contentType: "image/png", upsert: true }]);
  });

  it("is the same name for the same bytes: the size is a fact about them, as the digest is", async () => {
    const { db } = recorder();
    expect(await uploadBrandLogo(db, "acct_1", PNG_7X3, "image/png"))
      .toBe(await uploadBrandLogo(db, "acct_1", PNG_7X3, "image/png"));
  });

  // An upload is never refused over its size. These bytes pass web's format
  // check (it reads the signature alone) and stop before the header's sides.
  it("stores a logo whose size cannot be read, under the name without one", async () => {
    const { db, uploads } = recorder();
    const path = await uploadBrandLogo(db, "acct_1", PNG_7X3.subarray(0, 12), "image/png");
    expect(path).toMatch(/^acct_1\/logo-[0-9a-f]{16}\.png$/);
    expect(uploads).toHaveLength(1);
  });
});

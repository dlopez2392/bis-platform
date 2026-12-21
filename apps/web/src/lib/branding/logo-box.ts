/**
 * The box a client's logo occupies in the public brand header, known BEFORE
 * the image arrives.
 *
 * `uploadBrandLogo` (packages/db/src/branding.ts) writes the picture's size
 * into its stored name, `logo-<digest>-<width>x<height>.<ext>`. This reads it
 * back out of the logo's URL and applies the header's two caps, so
 * `PublicBrand` can put the result on the `<img>` as `width` and `height` and
 * the browser reserves exactly the space the loaded image will take. Without
 * it the row grew and the brand name rewrapped when a slow logo landed.
 *
 * Read from the URL, not passed in beside it, so the dozen pages that draw the
 * header change nothing: whoever has the logo's address has its size.
 *
 * `null` for a logo stored before 2026-12-21 (its name carries no size) and
 * for anything else that is not shaped like an upload's own name. The header
 * then reserves nothing and behaves as it always did.
 */

/** The header's caps. `public-brand-css.ts` builds its rule from these two, so
 *  the box computed here and the box the stylesheet allows cannot drift. */
export const LOGO_MAX_WIDTH = 180;
export const LOGO_MAX_HEIGHT = 40;

/** Mirrors `uploadBrandLogo`'s name; pinned against the real function in
 *  logo-box.test.ts. A query or fragment after the name is tolerated. */
const SIZED_NAME = /\/logo-[0-9a-f]{16}-([1-9]\d{0,4})x([1-9]\d{0,4})\.(?:png|jpg|webp)(?:[?#].*)?$/;

export function logoBox(logoUrl: string): { width: number; height: number } | null {
  const match = SIZED_NAME.exec(logoUrl);
  if (!match) return null;
  const naturalWidth = Number(match[1]), naturalHeight = Number(match[2]);
  // Scaled DOWN to fit both caps, never up: `max-width` and `max-height` do
  // not enlarge a small logo, so neither does this.
  const scale = Math.min(1, LOGO_MAX_WIDTH / naturalWidth, LOGO_MAX_HEIGHT / naturalHeight);
  return {
    // Whole pixels: `width` and `height` take integers. The loaded image is at
    // most half a pixel off its own shape, which `object-fit: contain` absorbs.
    width: Math.max(1, Math.round(naturalWidth * scale)),
    height: Math.max(1, Math.round(naturalHeight * scale)),
  };
}

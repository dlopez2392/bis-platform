/**
 * The brand header's stylesheet, rendered by `PublicBrand` itself as a
 * `<style>` React hoists into `<head>` — shared by /f, /b, /c and the
 * token pages (/s, /u, /r, /d).
 *
 * It was `styles/public-brand.css`, a linked stylesheet every page that drew
 * the header had to remember to import, until 2026-12-20. Two reasons it is a
 * string the component carries instead:
 *
 * - A linked sheet arrives after the markup. Until it does the header is a
 *   bare 18px line, and when it lands the row becomes 42px and pushes the
 *   whole page down 24px. Chrome holds its first paint for a linked sheet,
 *   but a frame's first LAYOUT is not held everywhere, and the layout-shift
 *   metric counts it (the full account is in `f/[publicId]/form-css.ts`). A
 *   header that carries its own rules has no such window.
 * - Ten callers each needed the import, and forgetting it fails silently.
 *
 * Values are the FORM's, unchanged: of the three copies this replaced in P7,
 * it is the one that was reviewed, measured and shipped, so it is the one the
 * others converged on. The booking and cancel copies used a fixed 28px logo
 * and a 15px name; they match the form.
 *
 * The prose lives in TypeScript comments between the rules, so none of it is
 * sent to a client's customer.
 */
import { LOGO_MAX_HEIGHT, LOGO_MAX_WIDTH } from "@/lib/branding/logo-box";

export const PUBLIC_BRAND_CSS = [
  // THE MEASURE. The brand header is a SIBLING of the column it heads, not a
  // child, so it needs that column's own width or the logo hangs to the left
  // of the content it belongs to. Each route sets --public-measure; 34rem is
  // the form's, and is the default only because the form is the surface this
  // was lifted from.
  `.bis-brand {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 16px 16px 0;
  font: 400 15px/1.5 var(--font-sans, system-ui, -apple-system, "Segoe UI", sans-serif);
  color: var(--foreground, #18181b);
  max-width: var(--public-measure, 34rem);
  margin-inline: auto;
}`,
  // A logo that has not arrived yet must not move the page when it does.
  //
  // SINCE 2026-12-21 THE LOGO RESERVES ITS OWN BOX. An upload's stored name
  // carries the picture's size, and `PublicBrand` puts the box that size takes
  // under the two caps below on the <img> as `width` and `height`
  // (`lib/branding/logo-box.ts`). The row is its final height and the brand
  // name is in its final place from the first layout, on every surface. That
  // fixed what a reserved HEIGHT alone could not: with the width unknown the
  // name still rewrapped onto a second line when a wide logo landed (measured
  // 2026-12-20 on /f in a 349px frame: one layout shift of 0.23, the form
  // pushed down 25px).
  //
  // The rule below is older and stays exactly as it was. It is the whole of
  // the protection for a logo WITHOUT a size (one stored before that date and
  // not uploaded again since, or one whose size could not be read), and it
  // covers only the booking flow, where the week strip would otherwise move
  // under a finger already reaching for a day. It also sets how tall the
  // booking flow's brand row IS for a logo under 40px, which is why it is not
  // narrowed to unsized logos: doing that would shorten a live page's header
  // by up to 14px for no gain. And it is still not widened to /f, which never
  // reserved anything: that would GROW /f's row for every logo that renders
  // under 40px tall. Costs nothing when there is no logo: `:has()` only
  // matches when one is rendered.
  //
  // 40px of CONTENT height: these routes load no globals.css and so no
  // border-box reset, which is what makes this the logo's full cap rather
  // than the cap minus the padding above.
  `.bis-booking-page .bis-brand:has(.bis-brand-logo),
.bis-cancel-page .bis-brand:has(.bis-brand-logo) { min-height: ${LOGO_MAX_HEIGHT}px; }`,
  // Capped in both directions so a large upload cannot dominate the page a
  // customer came to in order to book, or to fill in a form.
  //
  // No `width` or `height` here on purpose. They used to be `auto`, which an
  // author rule wins over the <img>'s own attributes with, and the attributes
  // are now what reserves the box. `flex: none` because a box with a stated
  // width is one a flex row may squeeze, and the brand name beside it is the
  // thing that should give way: it wraps, a logo does not.
  `.bis-brand-logo {
  max-height: ${LOGO_MAX_HEIGHT}px;
  max-width: ${LOGO_MAX_WIDTH}px;
  flex: none;
  object-fit: contain;
}`,
  // A logo without a size keeps the rule it has always had, word for word.
  `.bis-brand-logo:not([width]) {
  width: auto;
  height: auto;
}`,
  `.bis-brand-name {
  font-size: 17px;
  font-weight: 600;
}`,
].join("\n");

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
  // Reserve the logo's height before it loads. The <img> carries no
  // width/height (the upload's dimensions are unknown), so without this the
  // row grows the moment the image arrives and shoves everything below it
  // down: on the booking page that is the week strip, moving under a finger
  // already reaching for a day. Costs nothing when there is no logo: `:has()`
  // only matches when one is rendered.
  //
  // 40px of CONTENT height: these routes load no globals.css and so no
  // border-box reset, which is what makes this the logo's full cap rather
  // than the cap minus the padding above.
  //
  // SCOPED TO THE BOOKING FLOW, and it must stay that way. /b had a fixed
  // 28x28 box and lost it converging on the form's rules, so this restores
  // what it had. /f never reserved anything: adding it there would GROW its
  // brand row for every logo that renders under 40px tall, a visible change
  // to a live surface. /f has the same latent shift and deserves the same
  // fix, in a change that owns that consequence rather than smuggling it in.
  // Do not widen this selector to `.bis-brand` without doing that.
  `.bis-booking-page .bis-brand:has(.bis-brand-logo),
.bis-cancel-page .bis-brand:has(.bis-brand-logo) { min-height: 40px; }`,
  // Capped in both directions so a large upload cannot dominate the page a
  // customer came to in order to book, or to fill in a form.
  `.bis-brand-logo {
  max-height: 40px;
  max-width: 180px;
  width: auto;
  height: auto;
  object-fit: contain;
}`,
  `.bis-brand-name {
  font-size: 17px;
  font-weight: 600;
}`,
].join("\n");

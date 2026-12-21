import { logoBox } from "@/lib/branding/logo-box";
import { PUBLIC_BRAND_CSS } from "./public-brand-css";

/**
 * The brand header above every public, customer-facing page — the lead form,
 * the booking page and the cancel page.
 *
 * One component and one stylesheet replace three near-identical copies that
 * had drifted apart: the form's capped its logo at 40px and gave the row the
 * form's own measure, while the booking and cancel copies used a fixed 28px
 * logo and NO measure at all, so on a wide viewport the client's logo hung at
 * the far left while the column it heads sat centred.
 *
 * Returns null rather than an empty wrapper when there is nothing to show:
 * an unbranded form must still render exactly what it rendered before M4b,
 * byte for byte.
 *
 * The measure is deliberately NOT baked in here — each route sets
 * `--public-measure` to its own column width, because they differ (34rem for
 * the form, 480px for the booking flow). Hard-coding one would misalign two
 * of the three surfaces, which is the bug this component exists to fix.
 *
 * The header's rules travel WITH it: the `<style>` below has `href` and
 * `precedence`, so React lifts it into `<head>`, emits it once however many
 * headers a page draws, and leaves nothing in the row's own DOM. See
 * `public-brand-css.ts` for why it is not a linked stylesheet.
 *
 * The logo's box is on the <img> itself, as `width` and `height`, whenever the
 * logo's address says how big the picture is (`lib/branding/logo-box.ts`): a
 * logo that arrives late then lands in space that was already there, and
 * nothing below or beside it moves.
 */
export function PublicBrand({
  name,
  logoUrl,
}: {
  name: string | null;
  logoUrl: string | null;
}) {
  if (!name && !logoUrl) return null;
  const box = logoUrl ? logoBox(logoUrl) : null;

  return (
    <>
      <style href="bis-public-brand" precedence="bis-public">{PUBLIC_BRAND_CSS}</style>
      <div className="bis-brand">
        {logoUrl ? (
          // Decorative: when the brand name is beside it the text already carries
          // the meaning, and when it is not, there is no text to honestly borrow
          // — inventing alt copy for a logo we know nothing about would be worse
          // than leaving it silent.
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={logoUrl} alt="" className="bis-brand-logo"
            width={box?.width} height={box?.height}
          />
        ) : null}
        {name ? <span className="bis-brand-name">{name}</span> : null}
      </div>
    </>
  );
}

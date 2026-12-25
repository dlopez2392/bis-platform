/**
 * The public form's one stylesheet, carried INSIDE the document: the segment
 * layout hands this string to `PublicHtml`, which renders it as a `<style>`
 * in `<head>` for the live page, `not-found.tsx` and `error.tsx` alike.
 *
 * It was `form.css`, a linked stylesheet, until 2026-12-20. A linked sheet
 * arrives after the markup, and the form's whole layout lived in it: with the
 * sheet still in flight the document is a brand name on an 18px line, six
 * inline labels and a VISIBLE honeypot row. Chrome holds its first paint for a
 * linked sheet, but a frame's first LAYOUT is not held everywhere: when the
 * host page is already producing frames (bis-rgv.com/contact pulses a skeleton
 * while the form loads), the headless-shell build Lighthouse commonly runs on
 * lays the frame out unstyled, then again styled. Nobody sees the first
 * layout; the layout-shift metric counts it. Measured on that page: one shift
 * of 0.968 inside the frame, the honeypot row "moving" 9999px, CLS 0.106 for
 * the host — over the 0.1 line, from a page whose own content never moved.
 *
 * A document that carries its own layout has no such window, in any browser.
 * It also costs a visitor less: one request fewer, and about 2 KB in a
 * response that is `no-store` already. forms.spec.ts pins it both ways: with
 * every stylesheet request refused the form still lays out, and with every
 * stylesheet delayed behind an animating host nothing in the frame shifts.
 *
 * The prose lives in TypeScript comments BETWEEN the rules, not in CSS
 * comments inside them, so none of it is sent to a client's customer.
 *
 * Every value a tenant can theme is `var(--token, <what this sheet used to
 * hardcode>)`. An account with no theme controls set emits no token set at
 * all, so the fallbacks are what renders, byte for byte what this page looked
 * like before M4b. public-form-theme.test.ts reads this string and pins each
 * fallback against FORM_CSS_FALLBACKS; they are two copies of one value in two
 * languages, and nothing crossing between them is how brand_type managed to be
 * inert for the whole of M4a.
 */
export const FORM_CSS = [
  // The only element that paints a surface. `.bis-form` deliberately paints
  // none of its own: a themed form should be today's form in the tenant's
  // colours, not a card floating on a page, and a non-transparent embed must
  // not show a two-tone rectangle inside its iframe.
  //
  // The theme's tokens ride on this element's style attribute, so
  // `--background` is only ever set here when there is a token set to paint; a
  // transparent embed and an unthemed form both fall through to `transparent`,
  // which leaves the browser canvas (white, standalone) or the host page
  // (embedded) showing, exactly as before.
  //
  // min-height so a dark tenant's standalone page is one colour to the bottom
  // of the viewport rather than a painted block above white. The embed sizes
  // its iframe from .bis-form's own height, so this costs an embed nothing.
  `.bis-form-page {
  background: var(--background, transparent);
  min-height: 100vh;
}`,
  `.bis-form {
  font: 400 15px/1.5 var(--font-sans, system-ui, -apple-system, "Segoe UI", sans-serif);
  color: var(--foreground, #18181b);
  padding: 16px;
}`,
  `.bis-form-row { display: flex; flex-direction: column; gap: 4px; margin-bottom: 12px; }`,
  `.bis-form-row label { font-size: 13px; font-weight: 500; }`,
  `.bis-form-optional { font-weight: 400; color: var(--muted-foreground, #71717a); }`,
  `.bis-form input[type="text"], .bis-form input[type="email"], .bis-form input[type="tel"], .bis-form textarea {
  width: 100%; box-sizing: border-box; padding: 8px 10px; font: inherit;
  border: 1px solid var(--border, #d4d4d8); border-radius: var(--radius, 0.5rem);
  background: var(--card, #ffffff); color: inherit;
}`,
  // --form-accent, not --accent. Since the Northern Lights refresh --accent IS
  // the tenant's brand primary, emitted by themeStyle; before it, the name
  // meant the ramp's subtle HOVER surface, which is why this stylesheet never
  // adopted it. Either way this stylesheet does not read --accent at all: the
  // public form renders outside the dashboard's token scope, so it paints its
  // CTA and focus ring from --form-accent, its own name, with its own literal
  // fallback.
  `.bis-form input:focus, .bis-form textarea:focus {
  outline: 2px solid var(--form-accent, #6d28d9); outline-offset: 1px;
  border-color: var(--form-accent, #6d28d9);
}`,
  `.bis-form-consent { flex-direction: row; align-items: flex-start; gap: 8px; }`,
  `.bis-form-consent label { font-weight: 400; }`,
  // A consent disclosure's policy link. Underlined rather than colour-only:
  // this form paints on whatever ground the client's site gives it and
  // --form-accent is the client's own brand colour, so contrast against the
  // label text is not something this stylesheet can know. The underline
  // carries the affordance in every theme; the colour is a bonus where it
  // reads.
  `.bis-form-consent a.bis-form-link {
  color: var(--form-accent, #6d28d9); text-decoration: underline;
}`,
  `.bis-form-consent a.bis-form-link:focus-visible {
  outline: 2px solid var(--form-accent, #6d28d9); outline-offset: 2px;
}`,
  `.bis-form-submit {
  padding: 9px 18px; font: inherit; font-weight: 500; cursor: pointer;
  color: var(--form-accent-foreground, #ffffff);
  background: var(--form-accent, #6d28d9); border: 0; border-radius: var(--radius, 0.5rem);
}`,
  `.bis-form-submit[disabled] { opacity: 0.6; cursor: default; }`,
  // Lifted per mode by the module: this red is 6.1:1 on a light page and only
  // 2.93:1 on all three dark ramps, under AA, on the sentence that tells a
  // customer their email address is wrong.
  `.bis-form-error { margin: 0; font-size: 12px; color: var(--form-error, #b91c1c); }`,
  `.bis-form-success { margin: 0; padding: 16px 0; font-size: 15px; }`,
  // Off-screen, not display:none: some bots skip hidden inputs but fill
  // anything else they find.
  `.bis-form-hp { position: absolute; left: -9999px; width: 1px; height: 1px; overflow: hidden; }`,
  // The brand header's own rules moved out in P7 (now
  // `components/public-brand-css.ts`): the booking and cancel pages carried
  // near-identical copies of them, and one of the two was missing the measure
  // below entirely. The header reads this page's measure through
  // `--public-measure`, set on `.bis-form-page` here.
  //
  // THE MEASURE, and the reason it is not a card.
  //
  // Standalone, `.bis-form-page` is the whole viewport, and until this rule
  // the form stretched with it: on a 1280px desktop a single email field
  // painted 1232px wide, which reads as an unfinished page to the stranger a
  // client sent the link to. It was never wrong, only unbounded: every gate
  // was green, and it took looking at the page to see it.
  //
  // A max-width, deliberately, and NOT a surface: `.bis-form` above paints
  // none of its own on purpose, so a non-transparent embed never shows a
  // two-tone rectangle inside its iframe. This rule paints nothing either.
  //
  // It also costs a typical embed nothing: an iframe is narrower than the
  // measure, so the rule simply does not bind. Both directions are pinned in
  // public-form-theme.spec.ts, at 1280px (bounded and centred) and at 420px
  // (still fills), because a measure set too small passes the first and fails
  // the second.
  //
  // The brand header is a SIBLING of the form, not a child, so it needs the
  // same two properties or the logo hangs to the left of the fields it belongs
  // to. It gets them through `--public-measure` below: the same number,
  // declared once, so the two cannot drift apart.
  `.bis-form-page { --public-measure: 34rem; }`,
  `.bis-form {
  max-width: 34rem;
  margin-inline: auto;
}`,
  // There is no `.dark` block. The dark token set carries the mode itself (one
  // table of values, validated once), so there is no class to toggle and no
  // second set of literals to keep in step with it.
].join("\n");

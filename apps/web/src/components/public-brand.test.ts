import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PublicBrand } from "./public-brand";
import { PUBLIC_BRAND_CSS } from "./public-brand-css";

describe("PublicBrand", () => {
  // The header's rules travel with it. Until they apply the row is a bare
  // 18px line; a linked sheet landing later makes it 42px and pushes the page
  // down 24px, which a frame laid out in that window reports as a layout
  // shift (`public-brand-css.ts`). MUTATION: remove the <style> from
  // public-brand.tsx — this FAILS.
  it("carries its own rules as text, ahead of the row they style", () => {
    const markup = renderToStaticMarkup(
      createElement(PublicBrand, { name: "Rio Roofing", logoUrl: null }),
    );
    const rule = markup.indexOf(".bis-brand {");
    expect(rule).toBeGreaterThan(-1);
    expect(rule).toBeLessThan(markup.indexOf('class="bis-brand"'));
  });

  it("sends the rules once, however many headers a page draws", () => {
    const one = createElement(PublicBrand, { name: "Rio Roofing", logoUrl: null });
    const markup = renderToStaticMarkup(createElement("div", null, one, one));
    expect(markup.split(".bis-brand-name {").length - 1).toBe(1);
    expect(markup.split('class="bis-brand"').length - 1).toBe(2);
  });

  // A logo that arrives late must land in space that is already there. The
  // row used to grow and the name beside it rewrap (a layout shift of 0.23 in
  // an embedded form, 2026-12-20). MUTATION: drop `width`/`height` from the
  // <img> in public-brand.tsx and this FAILS; so does forms.spec.ts's "a logo
  // that arrives late moves nothing".
  it("puts the logo's box on the image when its address says how big the picture is", () => {
    const markup = renderToStaticMarkup(createElement(PublicBrand, {
      name: "Rio Roofing",
      logoUrl: "https://x.supabase.co/storage/v1/object/public/brand-logos/a/logo-0123456789abcdef-300x90.png",
    }));
    expect(markup).toMatch(/<img[^>]*\bwidth="133"/);
    expect(markup).toMatch(/<img[^>]*\bheight="40"/);
  });

  // The rule that sized a logo used to say `width: auto; height: auto`, and an
  // author rule beats the <img>'s own attributes. MUTATION: put those two
  // declarations back on `.bis-brand-logo` and the attributes above reserve
  // nothing; forms.spec.ts catches it in a browser, this catches it here.
  it("leaves the image's own width and height in charge of a logo that has them", () => {
    const rule = /\.bis-brand-logo \{[^}]*\}/.exec(PUBLIC_BRAND_CSS)![0];
    expect(rule).not.toMatch(/\b(?:width|height)\s*:\s*auto/);
    expect(rule).toContain("max-width: 180px");
    expect(rule).toContain("max-height: 40px");
  });

  // One stored before 2026-12-21: no size in the name, nothing reserved, and
  // the same rule it always had.
  it("renders a logo without a size exactly as before: no attributes, auto in both directions", () => {
    const markup = renderToStaticMarkup(createElement(PublicBrand, {
      name: "Rio Roofing",
      logoUrl: "https://x.supabase.co/storage/v1/object/public/brand-logos/a/logo-0123456789abcdef.png",
    }));
    const img = /<img[^>]*>/.exec(markup)![0];
    expect(img).not.toMatch(/\b(?:width|height)=/);
    expect(PUBLIC_BRAND_CSS).toMatch(/\.bis-brand-logo:not\(\[width\]\) \{\s*width: auto;\s*height: auto;\s*\}/);
  });

  it("renders nothing, the style included, when there is no name and no logo", () => {
    expect(renderToStaticMarkup(createElement(PublicBrand, { name: null, logoUrl: null }))).toBe("");
  });
});

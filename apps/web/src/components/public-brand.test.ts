import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PublicBrand } from "./public-brand";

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

  it("renders nothing, the style included, when there is no name and no logo", () => {
    expect(renderToStaticMarkup(createElement(PublicBrand, { name: null, logoUrl: null }))).toBe("");
  });
});

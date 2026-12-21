import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

// `next/font/google` is a webpack/Turbopack loader in disguise — the real
// export throws outside a Next build. Same hand-mocking `b/layout.test.ts`
// already does, and the same PROJECTING shape: the mock folds its own call
// args into the returned class name, so renaming `--font-geist-sans` in
// `public-html.tsx` to anything else is what makes this go red, not a fixed
// string that would pass no matter what was passed.
const mk = (tag: string) => (o: { variable: string; preload?: boolean }) => (
  { variable: `__variable_${tag}_${o.variable}_preload-${o.preload}` }
);
vi.mock("next/font/google", () => ({
  Geist: mk("geist"), Inter: mk("inter"), Source_Serif_4: mk("serif"),
}));

const { PublicHtml } = await import("./public-html");

describe("PublicHtml — the shell app/f, app/b and app/c share", () => {
  it("renders the lang prop it is given, not a fixed value", () => {
    const es = renderToStaticMarkup(
      createElement(PublicHtml, { lang: "es" }, createElement("p", null, "content")),
    );
    expect(es).toContain('lang="es"');

    const en = renderToStaticMarkup(
      createElement(PublicHtml, { lang: "en" }, createElement("p", null, "content")),
    );
    expect(en).toContain('lang="en"');
  });

  it("carries all three real font variable names at preload:false, and a zero-margin transparent body", () => {
    const markup = renderToStaticMarkup(
      createElement(PublicHtml, { lang: "en" }, createElement("p", null, "content")),
    );
    expect(markup).toContain("__variable_geist_--font-geist-sans_preload-false");
    expect(markup).toContain("__variable_inter_--font-inter_preload-false");
    expect(markup).toContain("__variable_serif_--font-source-serif_preload-false");
    expect(markup).toContain("margin:0");
    expect(markup).toContain("content");
  });

  // The public form's layout must not wait on a stylesheet REQUEST: until a
  // linked sheet lands the page is unstyled markup, and a frame laid out in
  // that window is counted as a layout shift when the sheet arrives
  // (`f/[publicId]/form-css.ts`). So a tree's sheet is text in <head>, ahead
  // of everything it styles. MUTATION: drop `href`/`precedence` from the
  // <style> in public-html.tsx and it stays in <body> — this FAILS.
  it("puts a tree's own css in <head> as text, ahead of the content, and links nothing", () => {
    const markup = renderToStaticMarkup(
      createElement(PublicHtml, { lang: "en", css: ".bis-probe { padding: 16px; }" },
        createElement("p", null, "content")),
    );
    const head = markup.slice(markup.indexOf("<head>"), markup.indexOf("</head>"));
    expect(head).toContain(".bis-probe { padding: 16px; }");
    expect(markup.indexOf(".bis-probe")).toBeLessThan(markup.indexOf("content"));
    expect(markup).not.toContain('rel="stylesheet"');
  });

  it("renders no style tag at all for a tree that passes no css", () => {
    const markup = renderToStaticMarkup(
      createElement(PublicHtml, { lang: "en" }, createElement("p", null, "content")),
    );
    expect(markup).not.toContain("<style");
  });
});

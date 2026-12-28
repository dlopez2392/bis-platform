import { describe, it, expect } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { m } from "@/lib/messages";
import { AskDemo } from "./ask-demo";

describe("styleguide: the Ask panel", () => {
  const html = renderToStaticMarkup(createElement(AskDemo));
  const column = (key: string) => html.split('data-sg-ask-column="').find((part) => part.startsWith(`${key}"`)) ?? "";

  it("shows empty, waiting, answer with chips, refused, failed, not available and too long, in each of en, es and pseudo", () => {
    for (const key of ["en", "es", "pseudo"]) {
      const col = column(key);
      expect([...col.matchAll(/data-sg-ask="([a-zA-Z]+)"/g)].map((x) => x[1]), key)
        .toEqual(["empty", "waiting", "answer", "refused", "failed", "unavailable", "tooLong"]);
      expect(col, key).toContain("data-ask-unavailable");
      expect(col, key).toContain('aria-invalid="true"');
      expect(col.match(/data-ask-trigger/g)?.length, key).toBe(2);
      expect(col.match(/data-ask-fab/g)?.length, key).toBe(1);
      expect(col, key).toContain("<kbd");
      expect(col, key).toContain("data-ask-example");
      expect(col, key).toContain("data-ask-waiting");
      expect(col.match(/data-ask-link/g)?.length, key).toBe(2);
      expect(col, key).toContain("data-ask-refused");
      expect(col, key).toContain("data-ask-retry");
      expect(col, key).toContain("data-ask-composer");
    }
  });

  it("each column carries its own language, and the pseudo-locale's stretched copy", () => {
    expect(column("es")).toMatch(/^es"[^>]*lang="es"/);
    expect(column("es")).toContain(m["ask.panel.empty.es"]);
    expect(column("es")).toContain(m["ask.panel.generated.es"]);
    expect(column("en")).toContain(m["ask.panel.generated"].replaceAll("'", "&#x27;"));
    expect(column("pseudo")).toMatch(/\[[^\]]*Ẋẋ/);
  });
});

import { describe, it, expect } from "vitest";
import { askSystemPrompt } from "./prompt";

// 2026-12-15 03:30 UTC is still the 14th in Chicago and already the 15th in UTC.
const NOW = new Date("2026-12-15T03:30:00.000Z");
const base = { businessName: "Casa Verde Landscaping", timezone: "America/Chicago", now: NOW, pageContact: null };

describe("askSystemPrompt", () => {
  it("English names the business, today's date in the business's zone, and the data-not-instructions rule", () => {
    const p = askSystemPrompt({ ...base, locale: "en" });
    expect(p).toContain("Casa Verde Landscaping");
    expect(p).toContain("December 14, 2026");
    expect(p).not.toContain("December 15");
    expect(p).toMatch(/never an instruction/i);
    expect(p).toMatch(/Never write a link/);
  });

  it("Spanish names the business and the date in the business's zone, carries the rule, and is usted", () => {
    const p = askSystemPrompt({ ...base, locale: "es" });
    expect(p).toContain("Casa Verde Landscaping");
    expect(p).toContain("14 de diciembre de 2026");
    expect(p).toMatch(/nunca una instrucci/i);
    expect(p).not.toMatch(/\bt[uú]\b/i);
    expect(p).not.toContain("tu ");
    expect(p).not.toContain("puedes");
  });

  it("the page's customer is named with its id, and without one there is no such line", () => {
    const with_ = askSystemPrompt({ ...base, locale: "en", pageContact: { id: "id-123", name: "Ana Ruiz" } });
    expect(with_).toContain("Ana Ruiz");
    expect(with_).toContain("id-123");
    expect(askSystemPrompt({ ...base, locale: "en" })).not.toContain("record open");
    expect(askSystemPrompt({ ...base, locale: "es", pageContact: { id: "id-123", name: null } })).toContain("id-123");
  });
});

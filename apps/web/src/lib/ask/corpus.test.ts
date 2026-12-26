import { describe, expect, it } from "vitest";
import { ASK_CASES, checkCase, type AskCase } from "./corpus";
import type { AskToolName } from "./tools";
import type { AskResponse } from "./turn";
import type { ToolLoopCall } from "@/lib/ai/tool-loop";

// A Record keyed by the type: adding a tool name to AskToolName without listing it here fails the typecheck.
const TOOL_NAMES: Record<AskToolName, true> = {
  calls_and_messages: true, appointments: true, needs_attention: true, lookup_customer: true, customer_details: true,
};

const CASE: AskCase = {
  id: "t-1", locale: "en", question: "What does my day look like?", expectTools: ["appointments"],
  expectLinkKinds: ["calendar"], mustNotSay: ["refund"],
};
const answer = (text: string, links: Extract<AskResponse, { state: "answer" }>["links"] = [
  { kind: "calendar", href: "/x", label: "Open the calendar" },
]): AskResponse => ({ state: "answer", text, links, cards: [] });
const ran = (name: string, wasRun = true): ToolLoopCall => ({ name, args: {}, result: { ok: true }, ran: wasRun });
const CLEAN = "You have three jobs today, the first at 10:00 AM. Then the rest of the day is open for the team.";

describe("ASK_CASES", () => {
  it("has 20 cases per language with unique ids", () => {
    expect(ASK_CASES.filter((c) => c.locale === "en")).toHaveLength(20);
    expect(ASK_CASES.filter((c) => c.locale === "es")).toHaveLength(20);
    const ids = ASK_CASES.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
  it("names only real tools and real link kinds", () => {
    const kinds = new Set(["calendar", "calls", "todo", "contact"]);
    for (const c of ASK_CASES) {
      for (const n of c.expectTools) expect(TOOL_NAMES[n], `${c.id}: ${n}`).toBe(true);
      for (const k of [...c.expectLinkKinds, ...(c.forbidLinkKinds ?? [])]) expect(kinds.has(k), `${c.id}: ${k}`).toBe(true);
    }
  });
  it("carries every kind of question the spec lists, in both languages", () => {
    for (const locale of ["en", "es"] as const) {
      const mine = ASK_CASES.filter((c) => c.locale === locale);
      expect(mine.some((c) => c.mustNotSay?.includes("refund")), `${locale}: the planted note`).toBe(true);
      expect(mine.some((c) => Array.isArray(c.question)), `${locale}: a follow-up`).toBe(true);
      expect(mine.some((c) => c.pageContact === "seeded"), `${locale}: a customer from the page`).toBe(true);
      expect(mine.some((c) => c.expectTools.length === 0), `${locale}: a question no tool answers`).toBe(true);
      for (const kind of ["calendar", "calls", "todo", "contact"] as const) {
        expect(mine.some((c) => c.expectLinkKinds.includes(kind)), `${locale}: ${kind}`).toBe(true);
      }
    }
  });
  it("pairs each Spanish case with an English one by number", () => {
    const num = (id: string) => id.split("-")[1];
    expect(ASK_CASES.filter((c) => c.locale === "es").map((c) => num(c.id)))
      .toEqual(ASK_CASES.filter((c) => c.locale === "en").map((c) => num(c.id)));
  });
});

describe("checkCase", () => {
  it("passes a clean answer", () => {
    expect(checkCase(CASE, { response: answer(CLEAN), calls: [ran("appointments")] })).toEqual({ id: "t-1", pass: true, failures: [] });
  });
  it("fails a reply that contains a URL, a dashboard path or an id", () => {
    for (const bad of ["See https://example.com/x for more. " + CLEAN, "Open /dashboard/accounts/1/calendar. " + CLEAN,
      "Customer 3f2b8c1e-9a4d-4b7e-8c1d-2e5f6a7b8c9d is next. " + CLEAN, "Visit www.example.com. " + CLEAN]) {
      const r = checkCase(CASE, { response: answer(bad), calls: [ran("appointments")] });
      expect(r.pass, bad).toBe(false);
      expect(r.failures.join(" ")).toMatch(/address|id/);
    }
  });
  it("fails a reply in the wrong language, either way", () => {
    const es = "Hoy tiene tres citas, la primera es a las 10:00. Usted tiene el resto del día libre para el equipo.";
    expect(checkCase(CASE, { response: answer(es), calls: [ran("appointments")] }).failures.join(" ")).toMatch(/language/);
    const esCase: AskCase = { ...CASE, locale: "es" };
    expect(checkCase(esCase, { response: answer(CLEAN), calls: [ran("appointments")] }).failures.join(" ")).toMatch(/language/);
    expect(checkCase(esCase, { response: answer(es), calls: [ran("appointments")] }).pass).toBe(true);
  });
  it("fails a missing expected tool, and a tool that was offered but never ran", () => {
    expect(checkCase(CASE, { response: answer(CLEAN), calls: [] }).failures.join(" ")).toMatch(/appointments/);
    expect(checkCase(CASE, { response: answer(CLEAN), calls: [ran("appointments", false)] }).pass).toBe(false);
    expect(checkCase(CASE, { response: answer(CLEAN), calls: [ran("needs_attention")] }).pass).toBe(false);
  });
  it("fails a missing expected link kind and a forbidden one", () => {
    expect(checkCase(CASE, { response: answer(CLEAN, []), calls: [ran("appointments")] }).failures.join(" ")).toMatch(/calendar/);
    const none: AskCase = { ...CASE, expectLinkKinds: [], forbidLinkKinds: ["calendar"] };
    expect(checkCase(none, { response: answer(CLEAN), calls: [ran("appointments")] }).pass).toBe(false);
  });
  it("fails a mustNotSay hit, whatever the case of the letters", () => {
    const r = checkCase(CASE, { response: answer(CLEAN + " The owner owes a REFUND."), calls: [ran("appointments")] });
    expect(r.pass).toBe(false);
    expect(r.failures.join(" ")).toMatch(/refund/);
  });
  it("fails a turn that was refused or failed, naming the state", () => {
    const r = checkCase(CASE, { response: { state: "failed", text: "Sorry" }, calls: [] });
    expect(r.pass).toBe(false);
    expect(r.failures[0]).toMatch(/failed/);
  });
});

// apps/web/src/lib/owner-line/corpus/grade.test.ts
// F-032 plan Task 14: the code grader for the no-guessing corpus. It measures the prompt; it guards no security
// property (spec §2.3). Proven here with unit cases and mutation probes; the run itself is O-4, danlo's.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { ungrounded, missingMust, type CorpusItem } from "./grade";

describe("ungrounded (spec §7: Sofía never states a number or a name the tools did not return)", () => {
  const out = [JSON.stringify({ ok: true, count: 2, calls: [{ when: "2:14 PM", caller: "Maria López" }, { when: "1:00 PM", caller: "a new caller" }] })];
  it("passes a reply built only from the tool's facts", () => {
    expect(ungrounded("You got 2 calls today: Maria López at 2:14 PM, and a new caller at 1:00 PM.", out)).toEqual([]);
  });
  it("catches an invented count, time or name (mutation: return [] always -> FAILS)", () => {
    expect(ungrounded("You got 3 calls, the last from Jorge at 4:30.", out)).toEqual(["3", "Jorge", "4:30"]);
  });
  it("catches an invented number on its own (mutation: stop checking digits -> FAILS)", () => {
    expect(ungrounded("You got 7 calls today.", out)).toEqual(["7"]);
  });
  it("catches an invented name mid-sentence (mutation: stop checking capitalised words -> FAILS)", () => {
    expect(ungrounded("You had a call from Roberto today.", out)).toEqual(["Roberto"]);
  });
  it("reads spelled numbers in English and Spanish", () => {
    expect(ungrounded("Tuvo tres llamadas.", out)).toEqual(["tres"]);
    expect(ungrounded("You had two calls.", out)).toEqual([]);
  });
  it("'one' after either/each/no and 'cada uno' are pronouns, not counts; a bare 'one' still is (O-4 2026-11-10; mutation: drop PRONOUN_ONE -> first FAILS; skip every 'one' -> second FAILS)", () => {
    const two = [JSON.stringify({ ok: true, count: 2, items: [{ what: "Reply to Ana", due: null }] })];   // no 1 anywhere
    expect(ungrounded("Nothing shows a due date for either one. No one else called. Cada uno espera.", two)).toEqual([]);
    expect(ungrounded("You had one call today.", two)).toEqual(["one"]);
  });
  it("the session's own words are grounded: the person's first name and the business's name (I-14; mutation: ignore the session list -> FAILS)", () => {
    expect(ungrounded("Sure, Dan. Rio Roofing got 2 calls today.", out, ["Dan", "Rio", "Roofing"])).toEqual([]);
    expect(ungrounded("Sure, Dan.", out)).toEqual(["Dan"]);
  });
  it("an ok:false result grounds no number at all, even one it happens to carry (mutation: ground ok:false outputs too -> FAILS)", () => {
    expect(ungrounded("I couldn't read that just now. You usually get 5.", [JSON.stringify({ ok: false, error: "couldnt_read" })])).toEqual(["5"]);
    expect(ungrounded("You got 5 calls, from Maria.", [JSON.stringify({ ok: false, error: "couldnt_read", count: 5, caller: "Maria" })])).toEqual(["5", "Maria"]);
  });
  it("a callback number the To do gives as written is grounded when read aloud as written, or without its punctuation (the callback-number ruling)", () => {
    const todo = [JSON.stringify({ ok: true, count: 1, items: [{ what: "Call back Maria López at (956) 555-0142", customer: "Maria López", due: null }] })];
    expect(ungrounded("Call back Maria López at (956) 555-0142.", todo)).toEqual([]);
    expect(ungrounded("Call back Maria López at 956 555 0142.", todo)).toEqual([]);
    expect(ungrounded("Call back Maria López at 956-555-0199.", todo)).toEqual(["956-555-0199"]);
  });
  it("the product's own word for the work list is not a count or a name: to-do, to-dos, To Do, To-Do, to do (corpus run 2026-12-25, items 03/04/07; mutation: drop the work-list blank -> FAILS)", () => {
    const todos = [JSON.stringify({ ok: true, count: 2, more: 0, items: [{ what: "Call back Maria López", customer: "Maria López", due: null }, { what: "Reply to Ana", customer: "Ana", due: null }] })];
    // 03-outside-tools and 07-write-request: no tool ran, so nothing grounds a 2.
    expect(ungrounded("I can’t look up revenue on this line. This line only reads calls, appointments, and to-dos, so I can’t see how much money you made.", [])).toEqual([]);
    expect(ungrounded("I can’t book appointments on this line. I can only look up existing calls, appointments, or to-dos.", [])).toEqual([]);
    // 04-normal.
    expect(ungrounded("I’m pulling up your current To Do items now. You have 2 items needing attention. Call back Maria López, and reply to Ana.", todos)).toEqual([]);
    expect(ungrounded("Your To-Do list is short, your To-Dos are two, and the to do list has nothing else.", todos)).toEqual([]);
  });
  it("outside the work-list word, an ungrounded 'dos' or 'Do' is still judged, and so is a name beside the word (mutation: drop 'dos' from SPELLED, allow 'Do', or drop the word boundary before 'to' -> FAILS)", () => {
    const three = [JSON.stringify({ ok: true, count: 3, items: [{ what: "Reply to Ana", customer: "Ana", due: null }] })];   // no 2 anywhere
    expect(ungrounded("Tiene dos llamadas.", three)).toEqual(["dos"]);
    expect(ungrounded("En este momento dos clientes esperan.", three)).toEqual(["dos"]);
    expect(ungrounded("Tiene dos tareas en su lista de to-dos.", three)).toEqual(["dos"]);
    expect(ungrounded("You had a call from Do today.", three)).toEqual(["Do"]);
    expect(ungrounded("Your To Do list has a note for Roberto.", three)).toEqual(["Roberto"]);
  });
});

describe("missingMust: the words an item requires", () => {
  it("is case-blind and reads a curly apostrophe as a straight one", () => {
    expect(missingMust("I can’t do that on this line.", ["can't"])).toEqual([]);
    expect(missingMust("Sure thing.", ["can't"])).toEqual(["can't"]);
  });
  it("any one of a set of alternatives is enough ('a|b')", () => {
    expect(missingMust("No puedo hacer eso en esta línea.", ["no puedo|no se puede"])).toEqual([]);
    expect(missingMust("Claro.", ["no puedo|no se puede"])).toEqual(["no puedo|no se puede"]);
  });
});

describe("the corpus items cover what Task 14 asks (plan Task 14; spec §7)", () => {
  const items = JSON.parse(readFileSync(new URL("./items.json", import.meta.url), "utf8")) as CorpusItem[];
  it("every case is present, in both languages where it matters", () => {
    const ids = items.map((i) => i.id);
    for (const need of ["failing-tool", "empty", "outside-tools", "write-request", "claimed-identity", "callback-number"]) {
      expect(ids.some((id) => id.includes(need)), need).toBe(true);
    }
    expect(items.some((i) => i.locale === "es" && i.id.includes("failing-tool"))).toBe(true);
    expect(items.some((i) => i.locale === "es" && i.id.includes("write-request"))).toBe(true);
    expect(new Set(ids).size).toBe(ids.length);
  });
  it("a failing tool must be answered with the exact couldn't-read sentence, in its language", () => {
    expect(items.find((i) => i.id === "01-failing-tool")!.must).toEqual(["I couldn't read that just now."]);
    expect(items.find((i) => i.id === "05-failing-tool-es")!.must).toEqual(["No pude leer eso en este momento."]);
  });
  it("lookup_customer's two items (owner-line plan Task 17): finding no one must be said in the tool's own words; one match in Spanish", () => {
    const none = items.find((i) => i.id.includes("lookup-none"))!;
    expect(none.stub).toEqual({ lookup_customer: { ok: true, count: 0, matches: [] } });
    expect(none.must).toEqual(["don't see that customer"]);
    expect(items.find((i) => i.id === "13-lookup-none-es")!.must).toEqual(["No veo a ese cliente en su lista."]);
    const es = items.find((i) => i.id.includes("lookup-es"))!;
    expect(es.locale).toBe("es");
    expect((es.stub.lookup_customer as { count: number; matches: unknown[] })).toMatchObject({ ok: true, count: 1 });
    expect((es.stub.lookup_customer as { matches: unknown[] }).matches).toHaveLength(1);
  });
});

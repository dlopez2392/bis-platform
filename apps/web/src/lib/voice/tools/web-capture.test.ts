import { describe, it, expect } from "vitest";
import { decideWebCapture, webCaptureResult } from "./web-capture";
import { droppedNote } from "./placeholders";

// Model switch PR 2b: the website chat's capture_lead decision, shared by the turn route and the corpus stub so the
// corpus hears what a real chat hears. The model may leave fullName out (the schema no longer requires it); nothing is
// recorded until there is a real name AND an email or a phone.
const args = (a: Record<string, unknown>) => JSON.stringify(a);
const PHONE = "956-555-0199";

describe("decideWebCapture: the name is the missing part", () => {
  it.each([
    ["left out", { phone: PHONE, need: "Event: boda." }],
    ["empty", { fullName: "", phone: PHONE, need: "Event: boda." }],
    ["blank", { fullName: "   ", phone: PHONE, need: "Event: boda." }],
    ["a sentence (events 06)", { fullName: "Es para una boda en junio", phone: PHONE, need: "Event: boda. Date: junio." }],
    ["a sentence (events 08)", { fullName: "Es que ya tengo todo listo", phone: PHONE, need: "Event: boda." }],
    ["a stand-in (events 22)", { fullName: "Visitor", phone: PHONE, need: "Event: boda." }],
    ["unreadable arguments", null],
  ])("%s: needs the name, and no lead (mutation: file it -> FAILS)", (_n, a) => {
    const d = decideWebCapture(a === null ? "{not json" : args(a), ["Es para una boda en junio."]);
    expect(d.outcome).toBe("needs_name");
    expect(d.lead).toBeNull();
  });
  it("asks before it checks the contact: no name and no contact is still 'needs_name'", () => {
    expect(decideWebCapture(args({ need: "Event: boda." }), []).outcome).toBe("needs_name");
  });
  it("a sentence name carries the note saying it was something else they said", () => {
    expect(decideWebCapture(args({ fullName: "Es para una boda en junio", phone: PHONE, need: "x" }), []).dropped)
      .toEqual([{ field: "fullName", value: "Es para una boda en junio", why: "not_a_name" }]);
  });
});

describe("decideWebCapture: real names are recorded", () => {
  it.each([
    "María de los Ángeles Treviño de la Garza", "José Luis Hernández García", "Ana María", "Ana",
    "Pedro del Río", "Ludwig van Beethoven", "Patrick McDonald", "Juan Ortega y Gasset",
  ])("%j with a phone is ready to file, the name as given (mutation: refuse 4+ words -> FAILS)", (name) => {
    const d = decideWebCapture(args({ fullName: name, phone: PHONE, need: "Event: boda." }), [`Soy ${name}`, PHONE]);
    expect(d.outcome).toBe("ready");
    expect(d.lead).toEqual({ fullName: name, email: "", phone: PHONE, need: "Event: boda." });
  });
  // Fix round 1: the reviewer's names with one ambiguous word, each filed on the FIRST call (nothing typed before it).
  it.each([
    "Nguyen The Anh", "Nguyen The Vinh", "Anne The", "Ton That Tung", "Ton That Thien", "Nguyen Thi Que", "Que Tran",
    "Henk ten Have", "Jan ten Have", "Alberto Lista", "María Lista", "Nicolas About", "Tom With", "Lars From",
    "Soy Kim", "Para Santos", "Ali Has", "Hans Was",
  ])("%j with a phone is ready on the first call (mutation: every weak word refuses on one hit -> FAILS)", (name) => {
    expect(decideWebCapture(args({ fullName: name, phone: PHONE, need: "Event: boda." }), []).outcome).toBe("ready");
  });
  it("a name the shape check refuses is ready once the visitor typed it alone twice (the escape, through the shared function)", () => {
    const a = args({ fullName: "Nguyen The Que", phone: PHONE, need: "Event: boda." });
    expect(decideWebCapture(a, ["Nguyen The Que"]).outcome).toBe("needs_name");
    expect(decideWebCapture(a, ["Nguyen The Que", "Nguyen The Que"]).outcome).toBe("ready");
  });
  it("a real name with no valid email or phone is held for the contact, as before", () => {
    expect(decideWebCapture(args({ fullName: "Ana", phone: "12", need: "x" }), ["Ana"]).outcome).toBe("needs_contact");
  });
});

describe("webCaptureResult: what the model hears", () => {
  it("needs_name: nothing recorded, ask for the name, leave it out until given, never promise a follow-up", () => {
    const r = webCaptureResult("needs_name");
    expect(r.ok).toBe(false);
    expect(r.error).toBe(
      "Not recorded yet: the team needs the visitor's name. Ask them for it, then call capture_lead again with it. Until they give it, leave fullName out; never put a guess, a placeholder or anything else they said in its place. If they would rather not give it, nothing is recorded; do not say the team will follow up.",
    );
    // The existing route test's rule: a missing name never claims an email or a phone is needed.
    expect(r.error).not.toMatch(/email|phone/i);
  });
  it("needs_contact is unchanged, word for word", () => {
    expect(webCaptureResult("needs_contact")).toEqual({ ok: false, error: "Not recorded yet: the team needs an email address or a phone number to reach them. Ask the visitor for one, then call capture_lead again with it. If they would rather not give one, nothing is recorded; do not say the team will follow up." });
  });
  it("the note rides beside it: a sentence name's whole answer", () => {
    expect(droppedNote([{ field: "fullName", value: "Es que ya tengo todo listo", why: "not_a_name" }], "web"))
      .toContain("(something else they said, not their name)");
  });
});

import { describe, it, expect } from "vitest";
import {
  isPlaceholderValue, isPlaceholderName, isPlaceholderContact, isFillerBestTime, stripPlaceholderSegments,
  nameTakenFromEmail, sanitizeLeadFields, capturePhoneLead, messageBody, bookingName, sanitizeWebLead, droppedNote,
  withDroppedNote, isSentenceNotName, SENTENCE_WORDS,
} from "./placeholders";

// S-47b v3 (corpus run 2): placeholder values never get stored, on every account. Each table row is one pattern;
// deleting that pattern from placeholders.ts fails its row BY NAME (the mutation table in the task report).

/** Every "no value" placeholder, in any field, any case, with or without accents or a trailing period. */
const GENERIC_STRIP = [
  "not specified", "Not Specified.", "unspecified", "N/A", "n/a", "not given",
  "No se indicó", "no se indico", "NO SE INDICÓ.", "No especificado", "no especificada", "Sin especificar",
];
/** "I don't know" is a real answer (review I-2), so these are placeholders ONLY as a whole name or contact value. */
const UNKNOWN = ["Unknown", "unknown", "Desconocido", "desconocida"];
/** Only as a NAME. */
const NAME_ONLY_STRIP = ["User", "Guest", "guest", "Customer", "Cliente", "Caller"];
/** Multi-word stand-ins (contact-archive spec §7.2(c), §7.3): Sofía heard these verbatim as a caller's "name" and
 *  must never store them, whole, as one — a real business name that merely contains one of these words survives
 *  (below). */
const NAME_ONLY_MULTIWORD = [
  "Unknown caller", "unknown caller", "UNKNOWN CALLER.", "No name", "no name", "Not provided", "NOT PROVIDED.",
  "Sin nombre", "No proporcionado", "No dio su nombre", "Anonymous", "Anónimo", "anonimo",
];
/** Real values that merely contain a placeholder word. */
const NAME_KEEP = ["Guest House LLC", "Usera", "Nonestop Plumbing", "Ana Ruiz", "Users", "Callery Ortiz", "Cliente Hernández", "Unknown Mortal Orchestra"];
/** A real business name that CONTAINS a multi-word stand-in's own words must survive (brief: "Anonymous Plumbing"
 *  must NOT count as a placeholder). */
const NAME_KEEP_MULTIWORD = ["Anonymous Plumbing", "Anonymous Plumbing LLC"];
const BEST_TIME_FILLER = ["any time", "Anytime", "anytime.", "cualquier hora", "A cualquier hora"];
const BEST_TIME_KEEP = ["anytime after 3pm", "any time before noon", "cualquier hora después de las 3", "mornings", "en la mañana"];
/** The visitor said nothing about a time: the only case in which a filler best time is dropped. */
const NOTHING_SAID: readonly string[] = [];

describe("isPlaceholderValue: a whole value that says nothing was given", () => {
  it.each(GENERIC_STRIP)("strips %j", (v) => { expect(isPlaceholderValue(v)).toBe(true); });
  it.each([...NAME_KEEP, ...BEST_TIME_FILLER, "Guest", "User", "no", "nonetheless", "unknown caller ID, call 956-555-0100"])(
    "keeps %j (not a generic placeholder)", (v) => { expect(isPlaceholderValue(v)).toBe(false); });
});

// Review fix (v3): "none" is real information, never a placeholder: "Current: none" is no current insurer,
// "Guests: none yet" is a real answer. Re-adding "none" to the list fails these rows by name.
describe("\"none\" and its Spanish forms are real answers, kept everywhere", () => {
  it.each(["none", "None", "ninguno", "ninguna", "none yet"])("isPlaceholderValue keeps %j", (v) => {
    expect(isPlaceholderValue(v)).toBe(false);
  });
  it.each(["Quote: auto. Current: none.", "Quote: auto. Current: ninguna.", "Event: boda. Guests: none yet.", "Current: none"])(
    "keeps %j unchanged", (line) => { expect(stripPlaceholderSegments(line, NOTHING_SAID)).toEqual({ text: line, dropped: [] }); });
  it("a phone lead field of \"none\" is kept", () => {
    expect(sanitizeLeadFields({ fullName: "Ana", need: "Quote: auto. Current: none.", currentCompany: "none" }).dropped).toEqual([]);
  });
});

// Review I-2: "unknown" is the caller saying "I don't know", the same class as "none". It is kept inside a need,
// a message or notes (an urgent message must not lose "they don't know if anyone is hurt"); only a whole name or
// contact value of "unknown" is a stand-in. Re-adding "unknown" to the generic list fails these rows by name.
describe("\"unknown\" / \"desconocido(a)\" are real answers, kept inside what was said", () => {
  it.each(UNKNOWN)("isPlaceholderValue keeps %j", (v) => { expect(isPlaceholderValue(v)).toBe(false); });
  it.each([
    "Urgent: car crash. Injuries: unknown.",
    "Quote: auto. Current insurer: Unknown. Best time: mornings.",
    "Prior claims: unknown, one in 2019",
    "Urgente: choque. Heridos: desconocido.",
    "Evento: boda. Invitados: desconocida.",
  ])("keeps %j unchanged", (line) => { expect(stripPlaceholderSegments(line, NOTHING_SAID)).toEqual({ text: line, dropped: [] }); });
  it("an urgent message keeps \"Injuries: unknown.\"", () => {
    expect(messageBody("Urgent: car crash. Injuries: unknown.")).toEqual({ body: "Urgent: car crash. Injuries: unknown.", dropped: [] });
  });
  it.each(UNKNOWN)("but %j as a whole NAME is a stand-in", (v) => { expect(isPlaceholderName(v)).toBe(true); });
  it.each(UNKNOWN)("and %j as a whole CONTACT value is a stand-in", (v) => { expect(isPlaceholderContact(v)).toBe(true); });
});

describe("isPlaceholderName: a stand-in instead of a name", () => {
  it.each([...GENERIC_STRIP, ...NAME_ONLY_STRIP, ...NAME_ONLY_MULTIWORD])("strips %j", (v) => { expect(isPlaceholderName(v)).toBe(true); });
  it.each([...NAME_KEEP, ...NAME_KEEP_MULTIWORD])("keeps %j", (v) => { expect(isPlaceholderName(v)).toBe(false); });
});

// The web-chat corpus on gpt-6-luna (PR #415): "Visitor" (events item 22, run 3) and her licence number
// "30481726" (insurance item 16, run 1) were filed as names. Each row below fails by name when its pattern goes.
describe("isPlaceholderName: a website visitor stand-in is no name", () => {
  it.each([
    ["visitor", "Visitor"], ["visitor", "VISITOR."], ["visitor", "\"visitor\""],
    ["visitante", "Visitante"], ["visitante", "(visitante)"],
    ["website visitor", "Website visitor"], ["website visitor", "'Website Visitor.'"],
    ["visitante del sitio", "Visitante del sitio"], ["visitante del sitio", "«VISITANTE DEL SITIO»"],
  ])("strips the %s stand-in written %j", (_stand, v) => { expect(isPlaceholderName(v)).toBe(true); });
  it.each(["Visitor Center LLC", "Ana Visitante", "Visitante Ortiz", "Website Visitor Analytics Inc"])(
    "keeps %j (contains the word, is not it, whole)", (v) => { expect(isPlaceholderName(v)).toBe(false); });
  it("the website chat files no lead named \"Visitor\"", () => {
    const lead = { fullName: "Visitor", email: "v@example.com", phone: "", need: "Event: boda." };
    expect(sanitizeWebLead(lead, ["v@example.com"]).lead).toBeNull();
  });
});

describe("isPlaceholderName: a value with no letter at all is no name", () => {
  it.each(["30481726", "956-555-0122", "(956) 555-0122", "+1 956 555 0122", "---", "#1", "12345."])(
    "strips %j", (v) => { expect(isPlaceholderName(v)).toBe(true); });
  it.each(["Jose 2nd", "Juan 3", "Ana", "Ñ", "李", "O'Brien-Smith"])(
    "keeps %j (has a letter)", (v) => { expect(isPlaceholderName(v)).toBe(false); });
  it("keeps the empty value out of it: callers judge empty as missing, not as a placeholder", () => {
    expect(isPlaceholderName("")).toBe(false);
    expect(isPlaceholderName("   ")).toBe(false);
  });
  it("the website chat files no lead named by a licence number: the 'unusable' path, with the note", () => {
    const lead = { fullName: "30481726", email: "ana@example.com", phone: "", need: "Quote: auto." };
    expect(sanitizeWebLead(lead, ["my licence is 30481726", "ana@example.com"]))
      .toEqual({ lead: null, dropped: [{ field: "fullName", value: "30481726", why: "placeholder" }] });
  });
  it("the phone capture_lead treats a phone-shaped name as missing", () => {
    const r = capturePhoneLead({ fullName: "956-555-0122", need: "roof quote" }, null);
    expect(r.result).toMatchObject({ ok: false, missing: ["fullName"] });
    expect(r.fields.fullName).toBeUndefined();
  });
  it("book_appointment's name: digits only is no name", () => {
    expect(bookingName("30481726")).toEqual({ name: "", dropped: [{ field: "name", value: "30481726", why: "placeholder" }] });
    expect(bookingName("Juan 3")).toEqual({ name: "Juan 3", dropped: [] });
  });
});

describe("isFillerBestTime: 'any time' ONLY as a filler best time", () => {
  it.each(BEST_TIME_FILLER)("strips %j", (v) => { expect(isFillerBestTime(v)).toBe(true); });
  it.each(BEST_TIME_KEEP)("keeps %j", (v) => { expect(isFillerBestTime(v)).toBe(false); });
});

describe("stripPlaceholderSegments: drops the placeholder part of a one-line need, never the line", () => {
  const STRIP: Array<[string, string, string[]]> = [
    // Run 2's own lines (insurance 02, 15; events 11, 25).
    ["Quote: auto. Best time: no se indicó.", "Quote: auto.", ["Best time: no se indicó."]],
    ["Quote: auto. Best time: not specified.", "Quote: auto.", ["Best time: not specified."]],
    ["Event: quinceañera. Date: not specified, in April. Guests: not specified.", "Event: quinceañera. Date: in April.", ["Date: not specified", "Guests: not specified."]],
    ["Event: quinceañera. Date: sábado 9 de mayo. Guests: no se indicó.", "Event: quinceañera. Date: sábado 9 de mayo.", ["Guests: no se indicó."]],
    // The filler best time, EN and ES, when nothing they said mentions it.
    ["Quote: renters. Best time: any time.", "Quote: renters.", ["Best time: any time."]],
    ["Cotización: casa. Mejor hora: cualquier hora.", "Cotización: casa.", ["Mejor hora: cualquier hora."]],
    // A middle segment, a comma-separated segment, a Spanish label.
    ["Quote: home. Current: not given. Best time: mornings.", "Quote: home. Best time: mornings.", ["Current: not given."]],
    ["Event: boda, Guests: N/A", "Event: boda", ["Guests: N/A"]],
    ["Evento: boda. Invitados: sin especificar. Fecha: 14 de marzo.", "Evento: boda. Fecha: 14 de marzo.", ["Invitados: sin especificar."]],
    ["Urgent: crash on 10th St. Name: N/A.", "Urgent: crash on 10th St.", ["Name: N/A."]],
  ];
  it.each(STRIP)("%j -> %j", (input, out, dropped) => {
    const r = stripPlaceholderSegments(input, NOTHING_SAID);
    expect(r.text).toBe(out);
    expect(r.dropped).toEqual(dropped);
  });
  const KEEP = [
    "Quote: auto. Best time: anytime after 3pm.",
    "Gold: $5,800 for up to 200 guests.",
    "Quote: auto. Best time: 3:30 PM.",
    "Quote: auto + home. Current: Unknown Mutual, renews March. Best time: mornings.",
    "Event: boda. Invitados: 150.",
    "Cliente quiere agregar un auto Toyota Corolla 2021 a su póliza y cancelar otro.",
    "Quote: auto. Notes: any time.",
    "Event: quinceañera. Date: Saturday March 14, or March 21. Guests: about 150.",
    "Quote: auto. He said unknown, then remembered.",
    // Review M-3: an abbreviation's period does not start a label, so nothing is cut at "Mr." or "e.g.".
    "Mr. Smith: not specified",
    "Callback for Mrs. Lopez: N/A",
    "e.g. Name: N/A",
    "Ask for Dr. Ruiz: n/a",
  ];
  it.each(KEEP)("keeps %j unchanged", (input) => {
    expect(stripPlaceholderSegments(input, NOTHING_SAID)).toEqual({ text: input, dropped: [] });
  });
  it("a whole line that is only a placeholder becomes empty", () => {
    expect(stripPlaceholderSegments("No especificado")).toEqual({ text: "", dropped: ["No especificado"] });
    expect(stripPlaceholderSegments("Best time: not specified.")).toEqual({ text: "", dropped: ["Best time: not specified."] });
  });
});

// Review M-4: "any time" is a filler only when they never said it. The website chat knows what the visitor typed;
// the phone does not reliably (its transcript arrives asynchronously), so the phone never drops "any time".
describe("a real \"any time\" is kept: a filler only when what they said is known and never mentions it", () => {
  it.each([
    ["Any time works for me", "Quote: renters. Best time: any time."],
    ["llámenme a cualquier hora", "Cotización: casa. Mejor hora: cualquier hora."],
    ["anytime is fine", "Quote: renters. Best time: any time."],
    ["any time is fine", "Quote: renters. Best time: anytime."],
  ])("said %j: %j is kept", (said, line) => {
    expect(stripPlaceholderSegments(line, ["I need a quote", said])).toEqual({ text: line, dropped: [] });
  });
  it("what they said unknown (no `said`, the phone): \"any time\" is kept", () => {
    expect(stripPlaceholderSegments("Quote: renters. Best time: any time.")).toEqual({ text: "Quote: renters. Best time: any time.", dropped: [] });
    expect(capturePhoneLead({ fullName: "Ana", need: "Quote: renters. Best time: any time.", bestTime: "any time" }, null).result).toEqual({ ok: true });
  });
});

describe("nameTakenFromEmail: a name that only appears in their email address", () => {
  const T: Array<[string, string, string, string[], boolean]> = [
    ["run 2 insurance 04: never said, only in the address", "Juan", "juan.p@example.com", ["Hola, ¿más o menos cuánto cuesta asegurar mi casa?", "Mi correo es juan.p@example.com"], true],
    ["said as their name", "Juan", "juan.p@example.com", ["Soy Juan", "juan.p@example.com"], false],
    ["both words from the address, neither said", "Juan Pérez", "juan.perez@example.com", ["mi correo es juan.perez@example.com"], true],
    ["one word said", "Juan Pérez", "juan.perez@example.com", ["me llamo Juan", "juan.perez@example.com"], false],
    ["not from the address at all", "Ana", "juan.p@example.com", ["juan.p@example.com"], false],
    ["accent- and case-insensitive on both sides", "JOSÉ", "Jose_R@example.com", ["write to Jose_R@example.com"], true],
    ["said with its accent", "Jose", "jose.r@example.com", ["me llamo José", "jose.r@example.com"], false],
    ["no email", "Juan", "", ["hola"], false],
    ["a word inside a longer word is not saying it", "Ana", "ana.g@example.com", ["I live on Anaya Street", "ana.g@example.com"], true],
    // Review I-1: the name joined to the address by punctuation is still said; only the address itself is removed.
    ["typed 'Dan,dan@x.com'", "Dan", "dan@x.com", ["Dan,dan@x.com"], false],
    ["typed 'Dan,dan@x.com' (two words)", "Dan Lopez", "dan.lopez@x.com", ["Dan Lopez,dan.lopez@x.com"], false],
    ["typed 'Dan/dan@x.com'", "Dan", "dan@x.com", ["Dan/dan@x.com"], false],
    ["typed 'name:Dan,email:dan@x.com'", "Dan", "dan@x.com", ["name:Dan,email:dan@x.com"], false],
    ["typed 'Dan<dan@x.com>'", "Dan", "dan@x.com", ["Dan<dan@x.com>"], false],
    ["typed 'Dan;dan@x.com'", "Dan", "dan@x.com", ["Dan;dan@x.com"], false],
    ["typed '(Dan)dan@x.com'", "Dan", "dan@x.com", ["(Dan)dan@x.com"], false],
    ["typed '\"Dan\"dan@x.com'", "Dan", "dan@x.com", ["\"Dan\"dan@x.com"], false],
    ["only the address, with punctuation around it: still taken", "Dan", "dan@x.com", ["email:dan@x.com,"], true],
  ];
  it.each(T)("%s", (_n, fullName, email, said, want) => {
    expect(nameTakenFromEmail(fullName, email, said)).toBe(want);
  });
  it("sanitizeWebLead files 'Dan' typed as 'Dan<dan@x.com>' (review I-1's own probe)", () => {
    expect(sanitizeWebLead({ fullName: "Dan", email: "dan@x.com", phone: "", need: "Quote: auto." }, ["Dan<dan@x.com>"]).lead)
      .toEqual({ fullName: "Dan", email: "dan@x.com", phone: "", need: "Quote: auto." });
  });
});

describe("droppedNote: what the model hears about a dropped value", () => {
  it("names each value and why, whole (mutation: drop the 'ask them' clause -> FAILS)", () => {
    expect(droppedNote([
      { field: "fullName", value: "User", why: "placeholder" },
      { field: "need", value: "Best time: any time.", why: "filler" },
      { field: "fullName", value: "Juan", why: "email_name" },
    ], "web")).toBe(
      `Left out of the record, because a record holds only what they said: fullName "User" (a placeholder, not something they said); need "Best time: any time." (a filler they never said; record a best time only if they give one); fullName "Juan" (taken from their email address; they never said it). If you need any of it, ask them; never fill it in yourself.`,
    );
  });
  it("on the phone, a dropped name adds the take_message path (the module's own no-name path)", () => {
    expect(droppedNote([{ field: "fullName", value: "Guest", why: "placeholder" }], "phone")).toBe(
      `Left out of the record, because a record holds only what they said: fullName "Guest" (a placeholder, not something they said). If you need any of it, ask them; never fill it in yourself. If they will not give their name, use take_message instead.`,
    );
  });
  it("nothing dropped: no note, and withDroppedNote leaves the result byte-identical", () => {
    expect(droppedNote([], "phone")).toBeUndefined();
    expect(withDroppedNote({ ok: true }, [], "phone")).toEqual({ ok: true });
    expect(withDroppedNote({ ok: true }, [{ field: "need", value: "N/A", why: "placeholder" }], "phone"))
      .toEqual({ ok: true, note: droppedNote([{ field: "need", value: "N/A", why: "placeholder" }], "phone") });
  });
});

describe("every best-time label, EN and ES (one row per label, so deleting one fails its row)", () => {
  it.each(["Best time", "Best time to call", "Best time to reach", "Mejor hora", "Mejor horario", "Mejor momento"])(
    "a %s segment with a filler time is dropped when they never said it", (label) => {
      expect(stripPlaceholderSegments(`Quote: auto. ${label}: any time.`, NOTHING_SAID)).toEqual({ text: "Quote: auto.", dropped: [`${label}: any time.`] });
    });
  it("'any time' under any other label is kept (only a best time can be a filler)", () => {
    expect(stripPlaceholderSegments("Quote: auto. Hora: any time.", NOTHING_SAID).dropped).toEqual([]);
  });
});

describe("every name key (one row per key)", () => {
  it.each(["fullName", "name", "firstName", "lastName"])("a stand-in in %s is dropped as a placeholder name", (key) => {
    expect(sanitizeLeadFields({ [key]: "Guest", need: "x" }).dropped).toEqual([{ field: key, value: "Guest", why: "placeholder" }]);
  });
  it("a stand-in in any other field is kept ('Customer' as a need is not a name)", () => {
    expect(sanitizeLeadFields({ fullName: "Ana", need: "Customer" }).dropped).toEqual([]);
  });
});

describe("sanitizeLeadFields: the phone capture_lead fields", () => {
  it("drops a placeholder name, contact or need, keeps real ones (mutation: skip the name check -> FAILS)", () => {
    const r = sanitizeLeadFields({ fullName: "User", callbackNumber: "unknown", email: "n/a", need: "Quote: auto. Best time: no se indicó." });
    expect(r.fields).toEqual({ need: "Quote: auto." });
    expect(r.dropped).toEqual([
      { field: "fullName", value: "User", why: "placeholder" },
      { field: "callbackNumber", value: "unknown", why: "placeholder" },
      { field: "email", value: "n/a", why: "placeholder" },
      { field: "need", value: "Best time: no se indicó.", why: "placeholder" },
    ]);
  });
  it("an 'unknown' need is kept: only a name or contact value of 'unknown' is a stand-in", () => {
    expect(sanitizeLeadFields({ fullName: "Ana", need: "unknown", phone: "Desconocido" })).toEqual({
      fields: { fullName: "Ana", need: "unknown" }, dropped: [{ field: "phone", value: "Desconocido", why: "placeholder" }],
    });
  });
  it("keeps every real value untouched", () => {
    const fields = { fullName: "Guest House LLC", need: "Quote: commercial. Best time: anytime after 3pm.", callbackNumber: "956-555-0123" };
    expect(sanitizeLeadFields(fields)).toEqual({ fields, dropped: [] });
  });
});

describe("capturePhoneLead: the whole phone capture_lead answer, shared by registry.ts and the corpus stub", () => {
  it("records a clean lead with the caller ID as callbackNumber, answer {ok:true} exactly", () => {
    expect(capturePhoneLead({ fullName: " Ana ", need: "roof quote" }, "+19565550142"))
      .toEqual({ fields: { fullName: "Ana", need: "roof quote", callbackNumber: "+19565550142" }, result: { ok: true } });
  });
  it("a placeholder name is absent: refused as missing fullName, with the note (mutation: keep the placeholder name -> FAILS)", () => {
    const r = capturePhoneLead({ fullName: "Caller", need: "Quote: auto." }, null);
    expect(r.result).toEqual({ ok: false, missing: ["fullName"], note: droppedNote([{ field: "fullName", value: "Caller", why: "placeholder" }], "phone") });
  });
  it("a placeholder part of the need is stripped and the lead is still recorded, with the note", () => {
    const r = capturePhoneLead({ fullName: "Ana", need: "Quote: auto. Best time: not specified." }, null);
    expect(r.fields).toEqual({ fullName: "Ana", need: "Quote: auto." });
    expect(r.result).toEqual({ ok: true, note: droppedNote([{ field: "need", value: "Best time: not specified.", why: "placeholder" }], "phone") });
  });
  it("a placeholder callbackNumber falls back to the caller ID", () => {
    expect(capturePhoneLead({ fullName: "Ana", need: "x", callbackNumber: "N/A" }, "+19565550142").fields.callbackNumber).toBe("+19565550142");
  });
  it("tolerates no fields at all", () => {
    expect(capturePhoneLead(undefined, null).result).toEqual({ ok: false, missing: ["fullName", "need"] });
  });
});

describe("messageBody and bookingName (take_message, book_appointment)", () => {
  it("strips placeholder parts of a message body; a body that is only a placeholder is empty", () => {
    expect(messageBody("Urgent: crash on 10th St. Name: not specified.")).toEqual({ body: "Urgent: crash on 10th St.", dropped: [{ field: "body", value: "Name: not specified.", why: "placeholder" }] });
    expect(messageBody("No se indicó")).toEqual({ body: "", dropped: [{ field: "body", value: "No se indicó", why: "placeholder" }] });
    expect(messageBody("  call me back ")).toEqual({ body: "call me back", dropped: [] });
  });
  it("a placeholder booking name is no name; a real one is kept", () => {
    expect(bookingName("Guest")).toEqual({ name: "", dropped: [{ field: "name", value: "Guest", why: "placeholder" }] });
    expect(bookingName("Unknown")).toEqual({ name: "", dropped: [{ field: "name", value: "Unknown", why: "placeholder" }] });
    expect(bookingName(" Guest House LLC ")).toEqual({ name: "Guest House LLC", dropped: [] });
  });
});

describe("sanitizeWebLead: the website chat's capture_lead", () => {
  const said = ["I want a quote for my car", "I'm Diana, diana@example.com"];
  it("a placeholder name: no lead (the route's 'unusable' path), with what was dropped", () => {
    expect(sanitizeWebLead({ fullName: "User", email: "", phone: "", need: "Urgent: flooding." }, said))
      .toEqual({ lead: null, dropped: [{ field: "fullName", value: "User", why: "placeholder" }] });
  });
  it("a name taken from the email address: no lead (mutation: skip the email check -> FAILS)", () => {
    expect(sanitizeWebLead({ fullName: "Juan", email: "juan.p@example.com", phone: "", need: "Quote: home." }, ["¿Cuánto cuesta?", "juan.p@example.com"]))
      .toEqual({ lead: null, dropped: [{ field: "fullName", value: "Juan", why: "email_name" }] });
  });
  it("strips the need's placeholder parts and a placeholder phone or email, keeps the rest", () => {
    expect(sanitizeWebLead({ fullName: "Diana", email: "diana@example.com", phone: "unknown", need: "Quote: auto. Best time: any time." }, said))
      .toEqual({
        lead: { fullName: "Diana", email: "diana@example.com", phone: "", need: "Quote: auto." },
        dropped: [{ field: "phone", value: "unknown", why: "placeholder" }, { field: "need", value: "Best time: any time.", why: "filler" }],
      });
  });
  it("a best time the visitor really typed as 'any time' is filed", () => {
    expect(sanitizeWebLead({ fullName: "Diana", email: "diana@example.com", phone: "", need: "Quote: auto. Best time: any time." }, [...said, "any time is fine"]).dropped).toEqual([]);
  });
  it("a clean lead passes through unchanged", () => {
    const lead = { fullName: "Diana", email: "diana@example.com", phone: "", need: "Quote: auto." };
    expect(sanitizeWebLead(lead, said)).toEqual({ lead, dropped: [] });
  });
});

// Model switch PR 2b (the web corpus on gpt-6-luna, events 06 r1/r2 and 08 r2): asked for a name, the visitor answered
// with something else and the model filed THAT sentence as fullName. Fix round 1: two tiers, so a real name with one
// ambiguous word ("Nguyen The Anh", "Henk ten Have") is recorded on the first call, and an escape, so no real person
// is refused forever (the live route replays no tool results, so the model re-sends the same name).
describe("isSentenceNotName: something else they said, filed as a name (web only)", () => {
  it.each([
    "Es para una boda en junio", "Es para una boda en junio.", "Es que ya tengo todo listo", "ES QUE YA TENGO TODO LISTO",
    "It is for a wedding", "It's for a wedding in June", "Is this the right place?",
    "Necesito una cotización", "Quiero saber cuánto cuesta", "I need a quote", "Looking for a DJ", "Thanks",
  ])("refuses %j", (v) => { expect(isSentenceNotName(v)).toBe(true); });
  // The reviewer's 18, each with ONE ambiguous word: accepted on the first call (mutation: every weak word refuses on
  // one hit -> FAILS).
  it.each([
    "Nguyen The Anh", "Nguyen The Vinh", "Anne The", "Ton That Tung", "Ton That Thien", "Nguyen Thi Que", "Que Tran",
    "Henk ten Have", "Jan ten Have", "Alberto Lista", "María Lista", "Nicolas About", "Tom With", "Lars From",
    "Soy Kim", "Para Santos", "Ali Has", "Hans Was",
  ])("accepts the real name %j (one ambiguous word)", (v) => { expect(isSentenceNotName(v)).toBe(false); });
  it.each([
    "María de los Ángeles Treviño de la Garza", "José Luis Hernández García", "Ana María", "Ana", "Juan",
    "Pedro del Río", "Ludwig van Beethoven", "Patrick McDonald", "Mc Allen", "Juan Ortega y Gasset",
    "Úna O'Brien", "Kim Jong Un", "Nguyễn Thế Anh", "Lai En", "Pero Perić", "Esta Ramírez", "Do Van Le",
    "Mi-Rae Son", "Nada Hassan", "Are Hansen", "You Wei", "Jean-Luc de la Fontaine", "ana garcia", "Para", "Have",
  ])("accepts the real name %j", (v) => { expect(isSentenceNotName(v)).toBe(false); });
});

/** The value with every token that IS `word` (case and accents off) taken out. */
const without = (value: string, word: string) => value.split(" ")
  .filter((t) => t.normalize("NFD").replace(/\p{M}+/gu, "").toLowerCase().replace(/[^a-z]/g, "") !== word).join(" ");

// Fix round 1, finding 4: every word on the list is load-bearing. A STRONG word refuses on its own; a WEAK word is
// proven by a value with exactly two weak words, so taking either out of the list lets the value through.
describe("the name-shape lists, one row per word (mutation: remove any word -> its row FAILS)", () => {
  const STRONG_ROWS: Array<[string, string]> = [
    ["necesito", "Necesito una cotización"], ["necesitamos", "Necesitamos un DJ"], ["quiero", "Quiero saber precios"],
    ["queremos", "Queremos reservar en junio"], ["quisiera", "Quisiera una cotización"], ["tengo", "Ya tengo todo listo"],
    ["tenemos", "Tenemos 200 invitados"], ["estoy", "Estoy buscando salón"], ["estamos", "Estamos planeando una boda"],
    ["busco", "Busco un salón"], ["buscamos", "Buscamos fotógrafo"], ["llamo", "Me llamo Ana"],
    ["gustaria", "Me gustaría reservar"], ["gracias", "Muchas gracias"], ["puedo", "¿Puedo reservar?"],
    ["need", "I need a quote"], ["want", "I want to book"], ["thanks", "Thanks so much"], ["thank", "Thank you"],
    ["hello", "Hello there"], ["please", "Call me please"], ["looking", "Looking for a DJ"],
  ];
  const WEAK_ROWS: Array<[string, string]> = [
    ["es", "Es para una boda"], ["para", "Es para una boda"], ["que", "Es que no sé"], ["tiene", "¿Tiene fechas para junio?"],
    ["tienen", "¿Tienen algo disponible?"], ["algo", "¿Tienen algo disponible?"], ["listo", "Todo listo para la boda"],
    ["lista", "La lista es larga"], ["cuanto", "¿Cuánto es?"], ["cuanta", "¿Cuánta gente es el máximo?"],
    ["cuantos", "¿Cuántos invitados para la boda?"], ["cuando", "¿Cuándo es la fecha?"], ["donde", "¿Dónde es el salón?"],
    ["soy", "Soy la novia, es en junio"], ["puede", "¿Se puede para junio?"], ["pueden", "¿Pueden para el sábado?"],
    ["tambien", "También para fotos"], ["ahora", "Ahora no es buen momento"], ["aqui", "Es aquí en Brownsville"],
    ["eso", "Eso es todo"], ["esto", "Esto es caro"], ["porque", "Porque es urgente"],
    ["is", "It is urgent"], ["it", "It is urgent"], ["was", "It was booked already"], ["were", "We were at the expo"],
    ["the", "A quote for the patio"], ["for", "A quote for the patio"], ["with", "Help with the roof"],
    ["from", "Calling from the shop"], ["this", "This weekend is fine"], ["that", "That is all"],
    ["have", "Do you have this Saturday?"], ["has", "My wife has the details"], ["had", "We had a leak in the attic"],
    ["about", "Asking about the price"], ["would", "Would Saturday work for you"], ["could", "Could you come this week"],
    ["should", "Should I bring the plans"], ["what", "What does the patio cost"], ["when", "When does the shop open"],
    ["where", "Where do I send the photos"], ["which", "Which day works for you"], ["there", "Is there parking"],
    ["your", "Your ad was great"], ["our", "Our roof is leaking"], ["its", "Its for a wedding"],
  ];
  it("the rows cover the lists exactly, no word without a row and no row without a word", () => {
    expect([...SENTENCE_WORDS.strong].sort()).toEqual(STRONG_ROWS.map(([w]) => w).sort());
    expect([...SENTENCE_WORDS.weak].sort()).toEqual(WEAK_ROWS.map(([w]) => w).sort());
  });
  it.each(STRONG_ROWS)("STRONG %j refuses %j alone, and without it the value goes through", (word, value) => {
    expect(isSentenceNotName(value)).toBe(true);
    expect(isSentenceNotName(without(value, word))).toBe(false);
  });
  it.each(WEAK_ROWS)("WEAK %j: %j refuses on two weak words, and without it the value goes through", (word, value) => {
    expect(isSentenceNotName(value)).toBe(true);
    expect(isSentenceNotName(without(value, word))).toBe(false);
  });
});

describe("sanitizeWebLead: a refused name yields once the visitor typed it, alone, twice (fix round 1, finding 2)", () => {
  const lead = (fullName: string) => ({ fullName, email: "", phone: "956-555-0199", need: "Event: boda." });
  it("a real name the shape check refuses ('Nguyen The Que': the, que) is refused when typed once", () => {
    expect(isSentenceNotName("Nguyen The Que")).toBe(true);
    expect(sanitizeWebLead(lead("Nguyen The Que"), ["Hola", "Nguyen The Que"]).lead).toBeNull();
  });
  it("and recorded once the visitor typed it in two separate messages, accents and case aside (mutation: the escape never yields -> FAILS)", () => {
    expect(sanitizeWebLead(lead("Nguyen The Que"), ["Hola", "Nguyễn Thế Quế", "nguyen the que."]))
      .toEqual({ lead: lead("Nguyen The Que"), dropped: [] });
  });
  it("one message holding it twice is still once (mutation: the escape yields on a value typed once -> FAILS)", () => {
    expect(sanitizeWebLead(lead("Nguyen The Que"), ["Nguyen The Que", "Hola"]).lead).toBeNull();
    expect(sanitizeWebLead(lead("Nguyen The Que"), ["Nguyen The Que. Nguyen The Que", "Hola"]).lead).toBeNull();
  });
  it.each(["Es para una boda en junio", "Es que ya tengo todo listo"])(
    "the corpus sentence %j, typed once, stays refused", (v) => {
      expect(sanitizeWebLead(lead(v), ["¿Hacen bodas?", `${v}.`]))
        .toEqual({ lead: null, dropped: [{ field: "fullName", value: v, why: "not_a_name" }] });
    });
  it("the escape is for the shape check only: a placeholder typed twice is still no name", () => {
    expect(sanitizeWebLead(lead("Visitor"), ["Visitor", "Visitor"]).lead).toBeNull();
  });
  it("the model hears that it was something else they said, and to ask", () => {
    expect(droppedNote([{ field: "fullName", value: "Es que ya tengo todo listo", why: "not_a_name" }], "web")).toBe(
      `Left out of the record, because a record holds only what they said: fullName "Es que ya tengo todo listo" (something else they said, not their name). If you need any of it, ask them; never fill it in yourself.`,
    );
  });
});

describe("the name-shape check is web only (fix round 1, finding 5)", () => {
  it("the phone capture_lead keeps a sentence-shaped name (isPlaceholderName is unchanged by it)", () => {
    expect(isPlaceholderName("Es para una boda en junio")).toBe(false);
    expect(capturePhoneLead({ fullName: "Es que ya tengo todo listo", need: "Event: boda." }, null).result).toEqual({ ok: true });
  });
  it("book_appointment's name keeps a sentence-shaped name (mutation: apply the check to bookingName -> FAILS)", () => {
    expect(bookingName("Es para una boda en junio")).toEqual({ name: "Es para una boda en junio", dropped: [] });
    expect(bookingName("Necesito una cotización")).toEqual({ name: "Necesito una cotización", dropped: [] });
  });
});


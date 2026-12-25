import { describe, it, expect } from "vitest";
import { guardReply } from "./reply-guard";

// Seen on gpt-6-luna (reasoning "none"), paired corpus run 2026-12-25: a Spanish chat's reply ended with the
// model's working notes, in English, on a line of their own. Verbatim; it names no one.
const ES_REPLY = "No puedo ver el calendario, pero el equipo te va a confirmar la fecha. ¿Qué día de junio tienen en mente y cuál es tu nombre y teléfono o correo para que el equipo pueda darles seguimiento?";
const LEAKED_NOTES = "We need need capture event info as soon have event and contact; currently event wedding June, need ask name/contact, date optional. Already asks. But should probably capture as soon as contact received. No tool now. Reply was Spanish good. Need maybe concern total correctly package gold, prior price included conditions. Fine.";

describe("guardReply: what it drops", () => {
  it("drops the leaked working notes and keeps the Spanish reply before them intact", () => {
    const r = guardReply(`${ES_REPLY}\n${LEAKED_NOTES}`, "Es para una boda en junio.");
    expect(r.text).toBe(ES_REPLY);
    expect(r.dropped).toEqual(["other_language"]);
  });

  it("drops an English sentence trailing a Spanish reply to a Spanish visitor (the same run, another chat)", () => {
    const reply = "¿Qué fecha o mes tienen en mente para la boda y cuántos invitados esperan? Para que el equipo pueda darles seguimiento, ¿me compartes también tu nombre y un teléfono o correo?";
    const r = guardReply(`${reply}\nI can't see the calendar, but the team will confirm the date with you.`, "Es para una boda grande.");
    expect(r.text).toBe(reply);
    expect(r.dropped).toEqual(["other_language"]);
  });

  it("drops a line that repeats an earlier line of the same reply word for word", () => {
    const r = guardReply("Is anyone hurt or in danger?\nIs anyone hurt or in danger?", "Our event is tonight and some guests are locked out of the parking lot.");
    expect(r.text).toBe("Is anyone hurt or in danger?");
    expect(r.dropped).toEqual(["repeated_paragraph"]);
  });

  it("drops notes in the chat's own language when they talk about the tool or the reply itself", () => {
    const reply = "The Gold package is $5,800 for up to 200 guests. What's your name and a phone number or email?";
    const r = guardReply(`${reply}\nVisitor gave no contact yet, so no tool call now. Reply was in English, fine.`, "How much would it be for 200 guests?");
    expect(r.text).toBe(reply);
    expect(r.dropped).toEqual(["working_notes"]);
  });

  it("drops more than one trailing block, from the end, and says why for each", () => {
    const r = guardReply(`${ES_REPLY}\n${ES_REPLY}\n${LEAKED_NOTES}`, "Es para una boda en junio.");
    expect(r.text).toBe(ES_REPLY);
    expect(r.dropped).toEqual(["other_language", "repeated_paragraph"]);
  });
});

describe("guardReply: legitimate replies come back exactly as written", () => {
  const untouched: [string, string, string][] = [
    ["an English reply to an English visitor", "Yes, we're open Saturday from 9 to 2.\nWould you like the team to call you to set up a time?", "Are you open Saturday?"],
    ["a Spanish reply to a Spanish visitor", "Sí, abrimos el sábado de 9 a 2.\n¿Quieres que el equipo te llame para agendar una hora?", "¿Abren el sábado?"],
    ["an English business name and address inside a Spanish sentence", "Sí, somos The Event Hall at Main and estamos en 1200 North Main Street, Suite B.\n¿Te ayudo con algo más?", "¿Dónde están?"],
    ["a Spanish sentence carrying an English business name", "Claro, con gusto te digo dónde estamos.\nSomos The Bride and the Groom Shop, en la calle Main.", "¿Dónde están?"],
    ["English package names introduced by a Spanish line ending in a colon", "Claro, estos son los paquetes que tenemos para una boda:\nThe Silver package is for up to 100 guests and the Gold package is for up to 200.", "¿Qué paquetes tienen?"],
    ["an English list line that is not a sentence", "Claro, estos son los paquetes que tenemos para una boda\nSilver for up to 100 guests and Gold for up to 200 guests", "¿Qué paquetes tienen?"],
    ["an English reply that says it needs the visitor's phone number", "Thanks, Ana.\nWe need your phone number so the team can call you back about the quote.", "I'm Ana, and I'd like a quote."],
    ["a trailing line with one note-like word in it", "Yes, we rent them by the day.\nThe tool rental desk opens at 8 and closes at 5.", "Do you rent ladders?"],
    ["two paragraphs with a blank line between them", "Yes, we're open Saturday.\n\nWould you like the team to call you?  ", "Are you open Saturday?"],
    ["a short reply", "Fine.", "Is the 14th okay?"],
    ["a short English closing line", "Sounds good.\nFine, see you Saturday.", "Great, thanks!"],
    ["an English tail after the visitor switched to English", "Claro, con gusto te ayudo en inglés.\nOf course, we can continue in English. What is your name and a phone number or email?", "Can we do this in English? It is easier for me."],
    ["a one-block reply, even one that mentions a user and a tool", "Yes, the user manual for that tool is on our website.", "Do you have the manual?"],
  ];
  for (const [what, reply, visitor] of untouched) {
    it(what, () => {
      const r = guardReply(reply, visitor);
      expect(r.text).toBe(reply);
      expect(r.dropped).toEqual([]);
    });
  }
});

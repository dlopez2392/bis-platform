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

  it("drops the real leaked notes as notes when the chat is in English, so the language check is not what catches them", () => {
    const reply = "The Gold package is $5,800 for up to 200 guests. What's your name and a phone number or email?";
    const r = guardReply(`${reply}\n${LEAKED_NOTES}`, "It's for a wedding in June.");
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
    ["a one-block reply, even one that reads like notes", "Already asked for the name, no tool call yet, reply was short.", "ok"],
    // Fix round 1, Important 1: a short line, or a value under a label, may legitimately repeat.
    ["two sizes with the same price, each under its label", "Small:\n$100\nMedium:\n$150\nLarge:\n$150", "How much are the trays?"],
    ["two days with the same open time, each under its label", "Martes 14:\n9:00 AM\nMiércoles 15:\n9:00 AM", "¿Qué horarios tienen?"],
    ["three questions each answered with a short yes", "Sí.\nSí.\nSí.", "¿Tienen estacionamiento? ¿Música? ¿Comida?"],
    ["the same full sentence under two labels", "Martes 14:\nAbrimos a las 9 de la mañana.\nMiércoles 15:\nAbrimos a las 9 de la mañana.", "¿A qué hora abren?"],
    ["the same hours for two locations, as list lines", "1200 North Main Street\nMonday to Friday 8 AM to 5 PM\n300 South 10th Street\nMonday to Friday 8 AM to 5 PM", "What are your hours?"],
    // Fix round 2: a repeat counts only against the line directly above, so a value under an uncoloned label stays.
    ["the same hours under two branch names", "Sucursal McAllen\nLunes a viernes de 8 a 5.\nSucursal Edinburg\nLunes a viernes de 8 a 5.", "¿Qué horario tienen?"],
    ["the same address under two office names", "North office\nWe are at 1200 North Main Street, Suite B.\nSouth office\nWe are at 1200 North Main Street, Suite B.", "Where are your offices?"],
    ["the same inclusion under two package names", "Paquete Silver\nIncluye mesas y sillas.\nPaquete Gold\nIncluye mesas y sillas.", "¿Qué incluyen los paquetes?"],
    ["a note-like line that asks the visitor to text us", "Yes, you can reach the team by text.\nIf the caller has no signal, no tool call is needed; just text us.", "What if I have no signal?"],
    ["a short English sentence after Spanish, under the line's marker minimum", "Claro, el salón tiene capacidad para 250 personas.\nParking is free.", "¿Tienen estacionamiento?"],
    ["a warranty line with one note phrase and the word tool", "Yes, the warranty covers that.\nThe original user has to bring the tool and the receipt.", "Is a broken drill covered?"],
    ["a policy line that matches two note phrases but speaks to the visitor", "Yes, we can reset it.\nThe caller has to be on the account, and if you already asked for a reset, we will call you.", "Can you reset my password?"],
    // Fix round 1, Important 2: trade sentences that only look like notes.
    ["a sentence about a user manual and a tool", "Yes, we carry that model.\nThe user manual for this tool is on our website.", "Do you carry the X200 drill?"],
    ["a sentence about response time for tool repairs", "Yes, we fix those.\nThe response time for tool repairs is two days.", "Do you repair drills?"],
    ["a sentence about caller ID and the tool shop", "Yes, we will call you back today.\nThe caller ID will show our main number, and the tool shop is open till 5.", "Can someone call me?"],
    // Fix round 1, Important 3: each live condition of the language check, pinned.
    ["an English-only account's two-line reply to a Spanish visitor", "Thanks for reaching out to us.\nThe team will call you back today with the quote.", "Hola, ¿me pueden mandar la cotización?"],
    ["an English price note after a short Spanish line", "Paquete Oro: $5,800 por evento.\nPrices do not include tax and can change.", "¿Cuánto cuesta el paquete Oro?"],
    ["an English price note after a line that is not clearly Spanish", "Claro, el paquete para bodas se llama The Hall and Garden.\nPrices do not include tax and can change.", "¿Cuánto cuesta?"],
    ["a Spanish line after an English one, to a visitor who wrote only an opening question mark", "Sure, we can help with that.\nSi prefiere, también le podemos escribir en español.", "¿Ok?"],
    ["an English business name alone on the last line after Spanish", "Claro, con gusto te digo cómo se llama la tienda.\nThe Bride and the Groom Shop.", "¿Cómo se llama la tienda?"],
  ];
  for (const [what, reply, visitor] of untouched) {
    it(what, () => {
      const r = guardReply(reply, visitor);
      expect(r.text).toBe(reply);
      expect(r.dropped).toEqual([]);
    });
  }
});

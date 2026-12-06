// The website chat's capture_lead: what to do with one call, and the words the model hears back (D-047). ONE copy,
// called by the turn route (api/concierge/[publicId]/turn/route.ts) and by the corpus stub (modules/corpus-lib.ts), so
// a corpus run hears exactly what a real chat hears. Model-facing, not customer copy: the visitor reads whatever the
// model writes from it.
//
// Model switch PR 2b: the web schema no longer requires fullName (lib/tools/customer/specs.ts), so a model that calls
// before it has a name can leave it out instead of filling it with something else the visitor typed. Nothing is
// recorded until there is a real name AND a valid email or phone; when the name is the missing part, the answer tells
// the model to ask for it.
//
// Relative imports, as corpus-lib.ts's own (scripts/sofia-corpus.ts runs it under tsx).
import { parseCaptureLead } from "../../concierge/prompt";
import { leadHasContact, type Lead } from "../../concierge/lead";
import { sanitizeWebLead, type Dropped } from "./placeholders";

/** What happened to one capture_lead call. `already_on_file` covers both a conversation that filed its one lead on an
 *  earlier turn and a turn that lost the race to another tab: either way a lead is on file and THESE details were not
 *  added. */
export type WebCaptureOutcome = "filed" | "needs_name" | "needs_contact" | "already_on_file" | "failed";

/**
 * The tool result the model hears, worded to match exactly what the code did.
 *
 * `needs_name`: no name, an empty one, a placeholder, a sentence, or one taken from their email address. Nothing is
 * recorded, even with a valid contact; the model is told to ask, and to leave fullName out until it has one.
 *
 * `needs_contact` (danlo, 2026-10-09): a name with no valid email and no valid phone is HELD, not filed
 * (`leadHasContact`, lib/concierge/lead.ts), so the conversation's one lead slot stays free. The next capture that
 * carries one files normally, name included. A visitor who never gives one leaves no lead.
 */
export function webCaptureResult(outcome: WebCaptureOutcome): { ok: boolean; result?: string; error?: string } {
  switch (outcome) {
    case "filed":
      return { ok: true, result: "Recorded. The team will follow up with them." };
    case "needs_name":
      return { ok: false, error: "Not recorded yet: the team needs the visitor's name. Ask them for it, then call capture_lead again with it. Until they give it, leave fullName out; never put a guess, a placeholder or anything else they said in its place. If they would rather not give it, nothing is recorded; do not say the team will follow up." };
    case "needs_contact":
      return { ok: false, error: "Not recorded yet: the team needs an email address or a phone number to reach them. Ask the visitor for one, then call capture_lead again with it. If they would rather not give one, nothing is recorded; do not say the team will follow up." };
    case "already_on_file":
      return { ok: true, result: "A lead from this chat was already recorded earlier; these new details were not added." };
    case "failed":
      return { ok: false, error: "Not recorded: their details could not be saved just now. Do not say they were passed on or that anyone will follow up." };
  }
}

/**
 * One capture_lead call's arguments, judged before anything is filed. `said` is every line the visitor typed, this
 * turn's included. "ready" means file `lead` (the route's fileLead still backstops the contact rule); anything else is
 * the outcome to answer with. The name is judged first: no name and no contact asks for the name.
 */
export function decideWebCapture(toolArgs: string, said: readonly string[]):
  | { outcome: "ready" | "needs_contact"; lead: Lead; dropped: Dropped[] }
  | { outcome: "needs_name"; lead: null; dropped: Dropped[] } {
  const parsed = parseCaptureLead(toolArgs);
  const clean = parsed ? sanitizeWebLead(parsed, said) : null;
  const dropped = clean?.dropped ?? [];
  const lead = clean?.lead ?? null;
  if (!lead) return { outcome: "needs_name", lead: null, dropped };
  return { outcome: leadHasContact(lead) ? "ready" : "needs_contact", lead, dropped };
}

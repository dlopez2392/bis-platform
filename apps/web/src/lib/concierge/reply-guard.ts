/**
 * The belt on the website chat's reply, beside plainText: drops what the model wrote AFTER its answer that is
 * not for the visitor. Seen on gpt-6-luna with reasoning "none" (paired corpus run, 2026-12-25): the reply,
 * then a line break, then a second block in the same `content` (the reply again, word for word; an English
 * sentence after a Spanish reply; once, the model's own working notes). A prompt is a request and the page is
 * public, so this is a code check (house rule: wording-only guardrails did not converge).
 *
 * Deliberately narrow, so it cannot delete a legitimate reply:
 * - it reads only the reply's TRAILING lines, from the end, and never the first one, so it never empties a reply;
 * - a trailing line goes only for one of three reasons, and the first that holds is its reason code:
 *   `repeated_paragraph`  the line is, word for word, an earlier line of this reply;
 *   `other_language`      a full sentence (ends in . ? or !) clearly in English or Spanish, where everything
 *                          before it is clearly in the OTHER language and the visitor's latest message is not in
 *                          the line's language, and the line before it does not end in ":" (which introduces it);
 *   `working_notes`       two or more distinct signs it talks about the conversation, not to the visitor: a tool's
 *                          name or the word "tool", the user/visitor/caller in the third person, the reply itself.
 * Anything not clearly one language counts as neither, so a name, an address, a price or a list line stays.
 * When nothing goes, the reply comes back as the same string, byte for byte.
 */
export type ReplyGuardReason = "repeated_paragraph" | "other_language" | "working_notes";
export type GuardedReply = { text: string; dropped: ReplyGuardReason[] };

type Lang = "en" | "es";
// Words that mark one language and are not words of the other. Shared spellings ("no", "a", "me", "has", "son")
// are left out of both.
const EN = new Set(["the", "and", "you", "your", "to", "of", "is", "are", "was", "we", "i", "it", "that", "this", "with", "for", "can", "can't", "will", "be", "have", "need", "not", "but", "should", "now", "as", "if", "my", "our", "what", "how", "please", "would", "could", "do", "don't", "i'm", "they"]);
const ES = new Set(["el", "la", "los", "las", "que", "de", "del", "para", "por", "con", "una", "un", "es", "y", "pero", "te", "tu", "su", "se", "lo", "al", "como", "en", "mi", "nos", "usted", "eso", "esta", "este", "puedo", "puede", "hay"]);

/** The language a text is clearly in: at least `minHits` marker words, and twice as many of one as the other. */
function langOf(text: string, minHits: number): Lang | null {
  let en = 0;
  let es = /[¿¡]/.test(text) ? 1 : 0;
  for (const w of text.toLowerCase().replace(/’/g, "'").match(/[\p{L}']+/gu) ?? []) {
    if (EN.has(w)) en += 1;
    else if (ES.has(w) || /[ñáéíóú]/.test(w)) es += 1;
  }
  if (en + es < minHits) return null;
  return en >= 2 * es ? "en" : es >= 2 * en ? "es" : null;
}

const same = (s: string) => s.toLowerCase().replace(/’/g, "'").replace(/\s+/g, " ").trim();

const NOTE_SIGNS = [
  /\b(?:capture_lead|check_availability|book_appointment|take_message|log_transcript)\b|\btools?\b/i,
  /\b(?:the|this) (?:user|visitor|caller)\b/i,
  /\b(?:my|the|this) (?:reply|response)\b|\breply (?:was|is)\b/i,
];

function whyDrop(line: string, before: string[], visitorText: string): ReplyGuardReason | null {
  if (before.some((b) => same(b) === same(line))) return "repeated_paragraph";
  const lang = /[.?!]["”)]?$/.test(line.trim()) ? langOf(line, 3) : null;
  const prior = langOf(before.join("\n"), 3);
  if (lang && prior && lang !== prior && !/:\s*$/.test(before.at(-1)!) && langOf(visitorText, 1) !== lang) return "other_language";
  if (NOTE_SIGNS.filter((re) => re.test(line)).length >= 2) return "working_notes";
  return null;
}

/** `visitorText`: the visitor's latest message, the language the reply should be in. */
export function guardReply(reply: string, visitorText: string): GuardedReply {
  const lines = [...reply.matchAll(/[^\n]*\S[^\n]*/g)];
  const dropped: ReplyGuardReason[] = [];
  while (lines.length > 1) {
    const last = lines.at(-1)![0];
    const why = whyDrop(last, lines.slice(0, -1).map((m) => m[0]), visitorText);
    if (!why) break;
    dropped.push(why);
    lines.pop();
  }
  if (dropped.length === 0) return { text: reply, dropped };
  const end = lines.at(-1)!;
  return { text: reply.slice(0, end.index! + end[0].length).trimEnd(), dropped };
}

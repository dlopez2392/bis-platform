// apps/web/src/components/ask/ask-model.ts
// The Ask panel's browser-side rules, pure and without React: which account and customer are in view, the
// conversation as a reducer, the history trimmed to what the server accepts, and every reply the route can give
// read into one of five outcomes. The panel (ask-panel.tsx) is thin glue over these.
import { ACCOUNT_ROUTE_RE } from "@/lib/account-route";
import { isUuid } from "@/lib/assign/action-guards";
import { ASK_MAX_MESSAGES, ASK_MAX_MESSAGE_CHARS, ASK_MAX_TOTAL_CHARS, type AskRequest } from "@/lib/ask/request";
import type { MessageKey } from "@/lib/messages";

/** Link buttons shown under one answer. The server already sends at most four (lib/ask/links.ts); this holds even if it ever sends more. */
export const ASK_LINKS_SHOWN = 4;

export type AskMessage = AskRequest["messages"][number];
export type AskLinkView = { href: string; label: string };

/**
 * What one question came to. `failed.text` is the server's own words when it sent some, else null (the panel's words);
 * `failed.network` says the request never got an answer at all (only then does the panel mention the connection).
 */
export type AskOutcome =
  | { status: "answer"; text: string; links: AskLinkView[] }
  | { status: "refused"; text: string }
  | { status: "failed"; text: string | null; network: boolean }
  | { status: "unavailable" };

export type AskTurn = { id: string; question: string } & ({ status: "waiting" } | AskOutcome);

export type AskAction =
  | { type: "ask"; id: string; question: string }
  | { type: "settle"; id: string; outcome: AskOutcome }
  | { type: "retry"; id: string }
  | { type: "reset" };

/** The account in the pathname, the same way the palette and ShellDataProvider read it; null off an account. */
export function askAccountId(pathname: string): string | null {
  return pathname.match(ACCOUNT_ROUTE_RE)?.[1] ?? null;
}

const RECORD_RE = /^\/dashboard\/accounts\/[^/]+\/contacts\/([^/]+)(?:\/|$)/;
const LIST_RE = /^\/dashboard\/accounts\/[^/]+\/contacts\/?$/;

/** The customer in view: a record page (`…/contacts/<uuid>`, and its sub-pages), or the list's drawer (`…/contacts?peek=<uuid>`). */
export function askContactId(pathname: string, search: string): string | null {
  const record = pathname.match(RECORD_RE)?.[1];
  if (record !== undefined) return isUuid(record) ? record : null;
  if (!LIST_RE.test(pathname)) return null;
  const peek = new URLSearchParams(search).get("peek");
  return isUuid(peek) ? peek : null;
}

/** True when a question is longer than the server takes, measured as the server measures it (trimmed). */
export function isQuestionTooLong(question: string): boolean {
  return question.trim().length > ASK_MAX_MESSAGE_CHARS;
}

/**
 * The newest messages that fit what the server accepts (lib/ask/request.ts): at most 12, each at most 2000
 * characters, 8000 in all, measured and sent trimmed. It walks back from the newest and stops at the first message
 * that does not fit, so what is sent is always an unbroken run ending in the question; a leading answer with its
 * question cut off is dropped too, so the run starts with a question.
 */
export function trimHistory(messages: readonly AskMessage[]): AskMessage[] {
  const kept: AskMessage[] = [];
  let total = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const content = messages[i]!.content.trim();
    if (content.length < 1 || content.length > ASK_MAX_MESSAGE_CHARS) break;
    if (kept.length + 1 > ASK_MAX_MESSAGES || total + content.length > ASK_MAX_TOTAL_CHARS) break;
    total += content.length;
    kept.unshift({ role: messages[i]!.role, content });
  }
  while (kept.length > 0 && kept[0]!.role !== "user") kept.shift();
  return kept;
}

/** The history for one turn: every earlier ANSWERED turn as a question and its answer, then this turn's question. */
export function historyFor(turns: readonly AskTurn[], turnId: string): AskMessage[] {
  const at = turns.findIndex((x) => x.id === turnId);
  if (at < 0) return [];
  const messages: AskMessage[] = [];
  for (const earlier of turns.slice(0, at)) {
    if (earlier.status !== "answer") continue;
    messages.push({ role: "user", content: earlier.question }, { role: "assistant", content: earlier.text });
  }
  messages.push({ role: "user", content: turns[at]!.question });
  return trimHistory(messages);
}

/** The request body for one turn: its history, the page it was asked on, and the customer in view (or null). */
export function askBody(turns: readonly AskTurn[], turnId: string, pathname: string, search: string): AskRequest {
  return { messages: historyFor(turns, turnId), pathname, contactId: askContactId(pathname, search) };
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const UUID_SRC = "[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}";

/**
 * A link button only in one of the exact shapes the server builds (lib/ask/links.ts) for THIS account: the calendar,
 * the calls, the To do list, or one customer's record by uuid. Anything else (another account, another page, `..`,
 * a backslash, `//`, a query or a fragment) is something the server never sends, and is dropped.
 */
function linkOf(accountId: string, v: unknown): AskLinkView | null {
  if (!isObject(v) || typeof v.href !== "string" || typeof v.label !== "string" || v.label.trim() === "") return null;
  const shape = new RegExp(`^/dashboard/accounts/${escapeRe(accountId)}/(?:calendar|calls|tasks|contacts/${UUID_SRC})$`, "i");
  return shape.test(v.href) ? { href: v.href, label: v.label } : null;
}

/** One HTTP reply, read into an outcome. A 404 is "not available"; a body that is not one of the route's three shapes is a failure. */
export function readAskReply(accountId: string, status: number, bodyText: string): AskOutcome {
  const failed: AskOutcome = { status: "failed", text: null, network: false };
  if (status === 404) return { status: "unavailable" };
  if (status !== 200 && status !== 429) return failed;
  let body: unknown;
  try {
    body = JSON.parse(bodyText);
  } catch {
    return failed;
  }
  if (!isObject(body) || typeof body.text !== "string") return failed;
  if (body.state === "refused") return { status: "refused", text: body.text };
  if (status !== 200) return failed;
  if (body.state === "failed") return { status: "failed", text: body.text, network: false };
  if (body.state !== "answer") return failed;
  const links = (Array.isArray(body.links) ? body.links : [])
    .map((l) => linkOf(accountId, l))
    .filter((l): l is AskLinkView => l !== null)
    .slice(0, ASK_LINKS_SHOWN);
  return { status: "answer", text: body.text, links };
}

/** One turn's POST. Never throws: a network error or an unreadable body is a failure the panel offers to try again. */
export async function sendAsk(accountId: string, body: AskRequest, signal: AbortSignal): Promise<AskOutcome> {
  try {
    const res = await fetch(`/api/accounts/${accountId}/ask`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal,
    });
    return readAskReply(accountId, res.status, await res.text());
  } catch {
    return { status: "failed", text: null, network: true };
  }
}

/** The conversation. A settle for a turn that is gone (Start over) or already settled changes nothing. */
export function askReducer(turns: AskTurn[], action: AskAction): AskTurn[] {
  switch (action.type) {
    case "ask":
      return [...turns, { id: action.id, question: action.question.trim(), status: "waiting" }];
    case "settle": {
      const at = turns.findIndex((x) => x.id === action.id);
      if (at < 0 || turns[at]!.status !== "waiting") return turns;
      const next = turns.slice();
      next[at] = { id: action.id, question: turns[at]!.question, ...action.outcome };
      return next;
    }
    case "retry": {
      const at = turns.findIndex((x) => x.id === action.id);
      if (at < 0 || turns[at]!.status !== "failed") return turns;
      const next = turns.slice();
      next[at] = { id: action.id, question: turns[at]!.question, status: "waiting" };
      return next;
    }
    case "reset":
      return [];
  }
}

/** The empty state's three example questions: my day, yesterday's calls, and the customer in view when there is one. */
export function askExampleKeys(customerInView: boolean): MessageKey[] {
  return ["ask.panel.example.day", "ask.panel.example.calls", customerInView ? "ask.panel.example.customer" : "ask.panel.example.attention"];
}

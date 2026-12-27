import { describe, it, expect, vi, afterEach } from "vitest";
import {
  askAccountId, askContactId, trimHistory, historyFor, askBody, isQuestionTooLong, readAskReply, sendAsk, askReducer,
  askExampleKeys, ASK_LINKS_SHOWN, type AskTurn,
} from "./ask-model";
import { ASK_MAX_MESSAGES, ASK_MAX_MESSAGE_CHARS, ASK_MAX_TOTAL_CHARS, parseAskBody } from "@/lib/ask/request";

const ACCT = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const CONTACT = "33333333-3333-4333-8333-333333333333";
const BASE = `/dashboard/accounts/${ACCT}`;

describe("askAccountId: the account in the pathname, the way the palette and ShellDataProvider read it", () => {
  it("is the id on any page under an account, and null anywhere else", () => {
    expect(askAccountId(`${BASE}/calendar`)).toBe(ACCT);
    expect(askAccountId(BASE)).toBe(ACCT);
    expect(askAccountId("/dashboard")).toBeNull();
    expect(askAccountId("/dashboard/preferences")).toBeNull();
    expect(askAccountId("/dashboard/accounts")).toBeNull();
  });
});

describe("askContactId: the customer in view", () => {
  it("is the id on a customer's record page, and on its history page", () => {
    expect(askContactId(`${BASE}/contacts/${CONTACT}`, "")).toBe(CONTACT);
    expect(askContactId(`${BASE}/contacts/${CONTACT}/history`, "")).toBe(CONTACT);
  });

  it("is the drawer's ?peek= id on the contact list (mutation: ignore the search string -> FAILS)", () => {
    expect(askContactId(`${BASE}/contacts`, `?peek=${CONTACT}`)).toBe(CONTACT);
    expect(askContactId(`${BASE}/contacts`, `?q=ana&peek=${CONTACT}`)).toBe(CONTACT);
  });

  it("is null for anything that is not a customer id in one of those two places", () => {
    expect(askContactId(`${BASE}/contacts`, "")).toBeNull();
    expect(askContactId(`${BASE}/contacts/import`, "")).toBeNull();
    expect(askContactId(`${BASE}/contacts`, "?peek=not-a-uuid")).toBeNull();
    // A peek on another list (the pipeline's drawer) is not a customer.
    expect(askContactId(`${BASE}/pipeline`, `?peek=${CONTACT}`)).toBeNull();
    expect(askContactId(`${BASE}/calendar`, "")).toBeNull();
  });
});

const user = (content: string) => ({ role: "user" as const, content });
const assistant = (content: string) => ({ role: "assistant" as const, content });

describe("trimHistory: what the server accepts, newest first", () => {
  it("keeps the newest 12 messages of a longer conversation (mutation: keep the oldest -> FAILS)", () => {
    const long = Array.from({ length: 15 }, (_, i) => (i % 2 === 0 ? user(`q${i}`) : assistant(`a${i}`)));
    const out = trimHistory(long);
    // The newest 12 are q3's answer through q14; the leading answer (a3) is dropped, so 11 starting at q4.
    expect(ASK_MAX_MESSAGES).toBe(12);
    expect(out).toHaveLength(11);
    expect(out[0]).toEqual(user("q4"));
    expect(out[out.length - 1]).toEqual(user("q14"));
    expect(parseAskBody({ messages: out })).not.toBeNull();
  });

  it("drops the oldest turns until the total fits 8000 characters", () => {
    const big = "x".repeat(1900);
    const msgs = [user(big), assistant(big), user(big), assistant(big), user(big)];
    const out = trimHistory(msgs);
    expect(out.reduce((n, msg) => n + msg.content.length, 0)).toBeLessThanOrEqual(ASK_MAX_TOTAL_CHARS);
    expect(out[out.length - 1]).toEqual(user(big));
    expect(out).toHaveLength(3);
    expect(parseAskBody({ messages: out })).not.toBeNull();
  });

  it("stops at an answer longer than one message may be, rather than sending a body the server refuses", () => {
    const msgs = [user("q1"), assistant("y".repeat(ASK_MAX_MESSAGE_CHARS + 1)), user("q2")];
    const out = trimHistory(msgs);
    expect(out).toEqual([user("q2")]);
    expect(parseAskBody({ messages: out })).not.toBeNull();
  });

  it("measures trimmed text, as the server does, and sends it trimmed", () => {
    expect(trimHistory([user("  hello  ")])).toEqual([user("hello")]);
  });
});

const turn = (over: Partial<AskTurn> & Pick<AskTurn, "id" | "status">): AskTurn => ({ question: `question ${over.id}`, ...over }) as AskTurn;

describe("historyFor: earlier answered turns, then this turn's question", () => {
  it("sends answered turns as question-and-answer pairs and leaves out refused, failed and waiting ones", () => {
    const turns: AskTurn[] = [
      turn({ id: "1", status: "answer", text: "answer 1", links: [] }),
      turn({ id: "2", status: "refused", text: "slow down" }),
      turn({ id: "3", status: "failed", text: null, network: true }),
      turn({ id: "4", status: "waiting" }),
    ];
    expect(historyFor(turns, "4")).toEqual([user("question 1"), assistant("answer 1"), user("question 4")]);
  });

  it("re-sends a failed turn's own question, with only what came before it", () => {
    const turns: AskTurn[] = [
      turn({ id: "1", status: "answer", text: "answer 1", links: [] }),
      turn({ id: "2", status: "waiting" }),
    ];
    expect(historyFor(turns, "2")).toEqual([user("question 1"), assistant("answer 1"), user("question 2")]);
  });
});

describe("askBody: the request, with the page", () => {
  const turns: AskTurn[] = [turn({ id: "1", status: "waiting", question: "Who called?" })];

  it("always sends the pathname, and the contact id when a customer is in view", () => {
    expect(askBody(turns, "1", `${BASE}/contacts/${CONTACT}`, "")).toEqual({
      messages: [user("Who called?")], pathname: `${BASE}/contacts/${CONTACT}`, contactId: CONTACT,
    });
    expect(askBody(turns, "1", `${BASE}/contacts`, `?peek=${CONTACT}`).contactId).toBe(CONTACT);
    expect(askBody(turns, "1", `${BASE}/calendar`, "")).toEqual({ messages: [user("Who called?")], pathname: `${BASE}/calendar`, contactId: null });
  });

  it("is a body the server's own parser accepts", () => {
    expect(parseAskBody(askBody(turns, "1", `${BASE}/contacts/${CONTACT}`, ""))).not.toBeNull();
  });
});

describe("isQuestionTooLong: refused in words before sending", () => {
  it("is true only past 2000 characters of trimmed text", () => {
    expect(isQuestionTooLong("x".repeat(ASK_MAX_MESSAGE_CHARS))).toBe(false);
    expect(isQuestionTooLong(`  ${"x".repeat(ASK_MAX_MESSAGE_CHARS)}  `)).toBe(false);
    expect(isQuestionTooLong("x".repeat(ASK_MAX_MESSAGE_CHARS + 1))).toBe(true);
  });
});

describe("readAskReply: every response the route can give", () => {
  const link = (kind: string, path: string, label: string) => ({ kind, href: `${BASE}${path}`, label });

  it("an answer keeps its text and its links in order, at most four", () => {
    const body = JSON.stringify({
      state: "answer", text: "3 jobs today.\nFirst at 9:00.", cards: [],
      links: [link("calendar", "/calendar", "Open the calendar"), link("calls", "/calls", "Open your calls"),
        link("todo", "/tasks", "Open your To do list"), link("contact", `/contacts/${CONTACT}`, "Open Ana"),
        link("contact", `/contacts/${OTHER}`, "Open Bea")],
    });
    const out = readAskReply(ACCT, 200, body);
    expect(out.status).toBe("answer");
    if (out.status !== "answer") return;
    expect(out.text).toBe("3 jobs today.\nFirst at 9:00.");
    expect(out.links.map((l) => l.label)).toEqual(["Open the calendar", "Open your calls", "Open your To do list", "Open Ana"]);
    expect(out.links).toHaveLength(ASK_LINKS_SHOWN);
  });

  it("drops a link that leaves this account or the app (mutation: keep every link -> FAILS)", () => {
    const body = JSON.stringify({
      state: "answer", text: "ok", cards: [],
      links: [
        { kind: "calendar", href: "https://x.test/calendar", label: "Away" },
        { kind: "calendar", href: "//x.test/calendar", label: "Away too" },
        { kind: "calendar", href: `/dashboard/accounts/${OTHER}/calendar`, label: "Other business" },
        { kind: "calendar", href: "javascript:alert(1)", label: "Script" },
        { kind: "calendar", href: `${BASE}/calendar`, label: "Open the calendar" },
      ],
    });
    const out = readAskReply(ACCT, 200, body);
    expect(out.status === "answer" && out.links.map((l) => l.label)).toEqual(["Open the calendar"]);
  });

  // Fix round 1 (M-7): only the exact shapes lib/ask/links.ts builds, for this account.
  it.each([
    ["a parent step", `${BASE}/../${OTHER}/calendar`],
    ["a dot-dot inside", `${BASE}/contacts/../calendar`],
    ["a backslash", `${BASE}\\calendar`],
    ["a double slash after the first character", `/dashboard//accounts/${ACCT}/calendar`],
    ["a protocol-relative address", `//x.test${BASE}/calendar`],
    ["a query", `${BASE}/calendar?x=1`],
    ["a fragment", `${BASE}/calendar#top`],
    ["a trailing slash", `${BASE}/calendar/`],
    ["a page the server never links", `${BASE}/settings`],
    ["the account root", BASE],
    ["a customer that is not a uuid", `${BASE}/contacts/import`],
    ["a customer's sub-page", `${BASE}/contacts/${CONTACT}/history`],
    ["another account's customer", `/dashboard/accounts/${OTHER}/contacts/${CONTACT}`],
  ])("drops %s (mutation: accept any same-account prefix -> FAILS)", (_name, href) => {
    const body = JSON.stringify({ state: "answer", text: "ok", cards: [], links: [{ kind: "calendar", href, label: "X" }] });
    const out = readAskReply(ACCT, 200, body);
    expect(out.status === "answer" && out.links).toEqual([]);
  });

  it("keeps each shape the server does build", () => {
    const hrefs = [`${BASE}/calendar`, `${BASE}/calls`, `${BASE}/tasks`, `${BASE}/contacts/${CONTACT}`];
    const body = JSON.stringify({ state: "answer", text: "ok", cards: [], links: hrefs.map((href) => ({ kind: "calendar", href, label: "X" })) });
    const out = readAskReply(ACCT, 200, body);
    expect(out.status === "answer" && out.links.map((l) => l.href)).toEqual(hrefs);
  });

  it("a refusal is the server's own words, including the 429 slow-down", () => {
    expect(readAskReply(ACCT, 200, JSON.stringify({ state: "refused", reason: "allowance", text: "Used up." })))
      .toEqual({ status: "refused", text: "Used up." });
    expect(readAskReply(ACCT, 429, JSON.stringify({ state: "refused", reason: "slow_down", text: "Wait a few minutes." })))
      .toEqual({ status: "refused", text: "Wait a few minutes." });
  });

  it("a failed turn keeps the server's words; a 404 is 'not available' whatever the body", () => {
    expect(readAskReply(ACCT, 200, JSON.stringify({ state: "failed", text: "Try again soon." }))).toEqual({ status: "failed", text: "Try again soon.", network: false });
    expect(readAskReply(ACCT, 404, "")).toEqual({ status: "unavailable" });
  });

  it("anything else is a failure with no server words: a non-JSON body, a 400, a 500, an unknown state", () => {
    expect(readAskReply(ACCT, 200, "<html>oops</html>")).toEqual({ status: "failed", text: null, network: false });
    expect(readAskReply(ACCT, 400, "")).toEqual({ status: "failed", text: null, network: false });
    expect(readAskReply(ACCT, 500, JSON.stringify({ state: "answer", text: "x", links: [] }))).toEqual({ status: "failed", text: null, network: false });
    expect(readAskReply(ACCT, 200, JSON.stringify({ state: "mystery" }))).toEqual({ status: "failed", text: null, network: false });
    expect(readAskReply(ACCT, 200, JSON.stringify({ state: "answer" }))).toEqual({ status: "failed", text: null, network: false });
  });
});

describe("sendAsk: one POST to the account's route", () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it("posts the body as JSON to /api/accounts/<id>/ask and reads the reply", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ state: "answer", text: "Hi", links: [], cards: [] }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const body = { messages: [user("Hi?")], pathname: `${BASE}/calendar`, contactId: null };
    const out = await sendAsk(ACCT, body, new AbortController().signal);
    expect(out).toEqual({ status: "answer", text: "Hi", links: [] });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`/api/accounts/${ACCT}/ask`);
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual(body);
  });

  it("a network error is a failure, never a throw", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch"); }));
    expect(await sendAsk(ACCT, { messages: [user("Hi?")], pathname: BASE, contactId: null }, new AbortController().signal))
      .toEqual({ status: "failed", text: null, network: true });
  });
});

describe("askReducer: the conversation, in component state only", () => {
  it("asks, then settles the waiting turn with what came back", () => {
    let s = askReducer([], { type: "ask", id: "1", question: "  What's my day?  " });
    expect(s).toEqual([{ id: "1", question: "What's my day?", status: "waiting" }]);
    s = askReducer(s, { type: "settle", id: "1", outcome: { status: "answer", text: "Busy.", links: [] } });
    expect(s).toEqual([{ id: "1", question: "What's my day?", status: "answer", text: "Busy.", links: [] }]);
  });

  it("Try again puts a failed turn back to waiting with the SAME question, and the body re-sends it (mutation: retry starts a new turn or drops the question -> FAILS)", () => {
    let s = askReducer([], { type: "ask", id: "1", question: "Who called yesterday?" });
    s = askReducer(s, { type: "settle", id: "1", outcome: { status: "failed", text: null, network: true } });
    s = askReducer(s, { type: "retry", id: "1" });
    expect(s).toEqual([{ id: "1", question: "Who called yesterday?", status: "waiting" }]);
    expect(askBody(s, "1", `${BASE}/calls`, "").messages).toEqual([user("Who called yesterday?")]);
  });

  it("Try again does nothing to a turn that did not fail", () => {
    const s = askReducer(askReducer([], { type: "ask", id: "1", question: "q" }), { type: "settle", id: "1", outcome: { status: "refused", text: "No." } });
    expect(askReducer(s, { type: "retry", id: "1" })).toBe(s);
  });

  it("Start over clears everything, and an answer that arrives afterwards is dropped (mutation: settle an unknown id -> FAILS)", () => {
    let s = askReducer([], { type: "ask", id: "1", question: "q" });
    s = askReducer(s, { type: "reset" });
    expect(s).toEqual([]);
    expect(askReducer(s, { type: "settle", id: "1", outcome: { status: "answer", text: "late", links: [] } })).toEqual([]);
  });

  it("a turn that already settled is not settled twice", () => {
    const s = askReducer(askReducer([], { type: "ask", id: "1", question: "q" }), { type: "settle", id: "1", outcome: { status: "answer", text: "first", links: [] } });
    expect(askReducer(s, { type: "settle", id: "1", outcome: { status: "answer", text: "second", links: [] } })).toBe(s);
  });
});

describe("askExampleKeys: three questions, one about the customer in view when there is one", () => {
  it("names my day and yesterday's calls, then the customer or what needs attention", () => {
    expect(askExampleKeys(false)).toEqual(["ask.panel.example.day", "ask.panel.example.calls", "ask.panel.example.attention"]);
    expect(askExampleKeys(true)).toEqual(["ask.panel.example.day", "ask.panel.example.calls", "ask.panel.example.customer"]);
  });
});

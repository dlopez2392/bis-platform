import { describe, it, expect, vi } from "vitest";
import { askReducer, type AskAction, type AskOutcome, type AskTurn } from "./ask-model";
import { askCloseFocusTarget, askSessionView, createAskRunner, type AskRunnerDeps } from "./ask-session";
import type { AskRequest } from "@/lib/ask/request";

const ACCT = "11111111-1111-4111-8111-111111111111";
const CONTACT = "33333333-3333-4333-8333-333333333333";
const BASE = `/dashboard/accounts/${ACCT}`;

/** A runner over a real reducer, a send that answers only when the test says so, and a URL the test can move. */
function harness() {
  let turns: AskTurn[] = [];
  const actions: AskAction[] = [];
  const sends: { body: AskRequest; signal: AbortSignal; answer: (o: AskOutcome) => void }[] = [];
  const url = { pathname: `${BASE}/contacts`, search: "" };
  const deps: AskRunnerDeps = {
    accountId: ACCT,
    send: (_id, body, signal) => new Promise((resolve) => { sends.push({ body, signal, answer: resolve }); }),
    location: () => ({ ...url }),
    dispatch: (a) => { actions.push(a); turns = askReducer(turns, a); },
    onSent: vi.fn(),
    onUnavailable: vi.fn(),
  };
  const runner = createAskRunner(deps);
  return { runner, deps, sends, url, actions, turns: () => turns };
}
const flush = () => new Promise((r) => setTimeout(r, 0));

describe("createAskRunner: Start over", () => {
  it("aborts the question on its way, and its answer is dropped when it still arrives (mutation: settle without checking the abort -> FAILS)", async () => {
    const h = harness();
    expect(h.runner.ask(h.turns(), "What's my day?")).toBe(true);
    expect(h.turns().map((t) => t.status)).toEqual(["waiting"]);
    h.runner.startOver();
    expect(h.sends[0]!.signal.aborted).toBe(true);
    expect(h.turns()).toEqual([]);
    h.sends[0]!.answer({ status: "answer", text: "late", links: [] });
    await flush();
    expect(h.turns()).toEqual([]);
    expect(h.actions.map((a) => a.type)).toEqual(["ask", "reset"]);
  });

  it("an answer that arrives without a Start over settles its turn", async () => {
    const h = harness();
    h.runner.ask(h.turns(), "What's my day?");
    h.sends[0]!.answer({ status: "answer", text: "Busy.", links: [] });
    await flush();
    expect(h.turns()).toMatchObject([{ status: "answer", text: "Busy." }]);
  });

  it("dispose (the session going) aborts too", () => {
    const h = harness();
    h.runner.ask(h.turns(), "q");
    h.runner.dispose();
    expect(h.sends[0]!.signal.aborted).toBe(true);
  });
});

describe("createAskRunner: the URL is read at send time", () => {
  it("a drawer opened after the panel mounted (?peek=) is the question's contactId (mutation: read the URL once at creation -> FAILS)", () => {
    const h = harness();
    h.url.search = `?peek=${CONTACT}`;
    h.runner.ask(h.turns(), "What's the latest with this customer?");
    expect(h.sends[0]!.body).toEqual({
      messages: [{ role: "user", content: "What's the latest with this customer?" }],
      pathname: `${BASE}/contacts`, contactId: CONTACT,
    });
  });
});

describe("createAskRunner: sending", () => {
  it("does not send an empty question, a question over the limit, or while another answer is on its way", () => {
    const h = harness();
    expect(h.runner.ask(h.turns(), "   ")).toBe(false);
    expect(h.runner.ask(h.turns(), "x".repeat(2001))).toBe(false);
    expect(h.runner.ask(h.turns(), "first")).toBe(true);
    expect(h.runner.ask(h.turns(), "second")).toBe(false);
    expect(h.sends).toHaveLength(1);
  });

  it("tells the live region which turn was sent, and which was re-sent", async () => {
    const h = harness();
    h.runner.ask(h.turns(), "q");
    const id = h.turns()[0]!.id;
    expect(h.deps.onSent).toHaveBeenLastCalledWith(id);
    h.sends[0]!.answer({ status: "failed", text: null, network: true });
    await flush();
    expect(h.runner.retry(h.turns(), id)).toBe(true);
    expect(h.sends[1]!.body.messages).toEqual([{ role: "user", content: "q" }]);
    expect(h.deps.onSent).toHaveBeenCalledTimes(2);
  });

  it("a 404 reports the page it was asked on, so the session hides the trigger there", async () => {
    const h = harness();
    h.runner.ask(h.turns(), "q");
    h.url.pathname = `${BASE}/calendar`;
    h.sends[0]!.answer({ status: "unavailable" });
    await flush();
    expect(h.deps.onUnavailable).toHaveBeenCalledWith(`${BASE}/contacts`);
  });
});

describe("askSessionView: after a 404", () => {
  it("hides the trigger and turns the shortcut off on that page, until the next page (mutation: ignore unavailableOn -> FAILS)", () => {
    expect(askSessionView({ unavailableOn: null, pathname: "/a", open: false })).toEqual({ blocked: false, showTrigger: true, shortcutOn: true });
    expect(askSessionView({ unavailableOn: "/a", pathname: "/a", open: false })).toEqual({ blocked: true, showTrigger: false, shortcutOn: false });
    expect(askSessionView({ unavailableOn: "/a", pathname: "/b", open: false })).toEqual({ blocked: false, showTrigger: true, shortcutOn: true });
  });

  it("keeps the trigger mounted while the sheet is open, so it is not pulled out from under the dialog", () => {
    expect(askSessionView({ unavailableOn: "/a", pathname: "/a", open: true }).showTrigger).toBe(true);
  });
});

describe("askCloseFocusTarget: where focus goes when the sheet closes", () => {
  const el = (shown: boolean) => ({ focus: vi.fn(), getClientRects: () => ({ length: shown ? 1 : 0 }) });

  it("goes to the Ask button this width shows, whichever of the two mounted last (mutation: return the first mounted one -> FAILS)", () => {
    const topbar = el(true);
    const floating = el(true);
    expect(askCloseFocusTarget([topbar, el(false), el(true)])).toBe(topbar);
    expect(askCloseFocusTarget([el(false), floating, el(true)])).toBe(floating);
  });

  it("goes to the palette's displayed trigger when neither Ask button is mounted (after a 404)", () => {
    const phoneIcon = el(true);
    expect(askCloseFocusTarget([null, null, el(false), phoneIcon])).toBe(phoneIcon);
    expect(askCloseFocusTarget([null, null, el(false)])).toBeNull();
  });
});

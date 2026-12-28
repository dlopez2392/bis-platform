import { describe, it, expect, vi } from "vitest";
import { createElement, isValidElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { makeTr } from "@/lib/record/copy";
import { m } from "@/lib/messages";
import {
  AskConversation, AskEmpty, AskTurnView, AskComposer, AskFloatingTrigger, AskTrigger, askComposerKeyDown, askAnnouncement,
} from "./ask-conversation";
import type { AskTurn } from "./ask-model";

const en = makeTr("en");
const es = makeTr("es");
const noop = () => {};
const BASE = "/dashboard/accounts/11111111-1111-4111-8111-111111111111";

/** Every element in a returned tree whose props match, without rendering child components (no hooks run). */
function findAll(node: ReactNode, match: (props: Record<string, unknown>) => boolean): { props: Record<string, unknown> }[] {
  if (Array.isArray(node)) return node.flatMap((n) => findAll(n, match));
  if (!isValidElement(node)) return [];
  const props = node.props as Record<string, unknown>;
  return [...(match(props) ? [{ props }] : []), ...findAll(props.children as ReactNode, match)];
}

/** The `disabled` ATTRIBUTE, not the `disabled:` variants every button's class string carries. */
const hasDisabled = (tag: string) => /\sdisabled=""/.test(tag);
const turnHtml = (turn: AskTurn, busy = false) => renderToStaticMarkup(createElement(AskTurnView, { turn, tr: en, busy, onRetry: noop }));

describe("an answer is plain text, whatever it contains", () => {
  const turn: AskTurn = {
    id: "1", question: "Anything odd?", status: "answer", links: [],
    text: "Ana wrote <b>x</b> in a note.\nSee https://x.test for more.",
  };

  it("markup arrives as escaped text and a web address is never made a link (mutation: dangerouslySetInnerHTML or an auto-linker -> FAILS)", () => {
    const html = turnHtml(turn);
    expect(html).toContain("&lt;b&gt;x&lt;/b&gt;");
    expect(html).not.toContain("<b>");
    expect(html).toContain("https://x.test");
    expect(html).not.toMatch(/<a[\s>]/);
  });

  it("keeps its line breaks (white-space: pre-line)", () => {
    expect(turnHtml(turn)).toMatch(/<p[^>]*data-ask-answer[^>]*class="[^"]*whitespace-pre-line/);
  });
});

describe("each response state renders", () => {
  it("waiting: a skeleton shaped like an answer, never a spinner, and no answer yet", () => {
    const html = turnHtml({ id: "1", question: "What's my day?", status: "waiting" });
    expect(html).toContain("data-ask-waiting");
    expect(html.match(/data-slot="skeleton"/g)?.length).toBeGreaterThanOrEqual(2);
    expect(html).toContain(m["ask.panel.waiting"]);
    expect(html).not.toContain("data-ask-answer");
    expect(html).not.toMatch(/spin/);
  });

  it("answer: the server's link buttons under the text, in order, each to its own page", () => {
    const html = turnHtml({
      id: "1", question: "What's my day?", status: "answer", text: "3 jobs today.",
      links: [{ href: `${BASE}/calendar`, label: "Open the calendar" }, { href: `${BASE}/contacts/c1`, label: "Open Ana" }],
    });
    const anchors = [...html.matchAll(/<a[^>]*href="([^"]+)"[^>]*>([^<]+)<\/a>/g)].map((x) => [x[1], x[2]]);
    expect(anchors).toEqual([[`${BASE}/calendar`, "Open the calendar"], [`${BASE}/contacts/c1`, "Open Ana"]]);
  });

  it("refused: the server's words as a quiet notice, with no Try again", () => {
    const html = turnHtml({ id: "1", question: "q", status: "refused", text: "This month's questions are used up." });
    expect(html).toContain("This month&#x27;s questions are used up.");
    expect(html).toContain("data-ask-refused");
    expect(html).not.toContain("data-ask-retry");
    expect(html).not.toContain('role="alert"');
  });

  it("failed: the server's words when it sent some, the panel's own otherwise, and Try again", () => {
    const withServer = turnHtml({ id: "1", question: "q", status: "failed", text: "We couldn't answer that this time.", network: false });
    expect(withServer).toContain("We couldn&#x27;t answer that this time.");
    expect(withServer).toContain("data-ask-retry");
    const network = turnHtml({ id: "1", question: "q", status: "failed", text: null, network: true });
    expect(network).toContain(m["ask.panel.failedNetwork"].replace("'", "&#x27;"));
    expect(network).toContain(m["ask.panel.tryAgain"]);
  });

  it("a failure that DID get a reply (a 500, a 400, a body that is not JSON) never blames the connection (mutation: one line for both -> FAILS)", () => {
    const server = turnHtml({ id: "1", question: "q", status: "failed", text: null, network: false });
    expect(server).toContain(m["ask.panel.failedServer"]);
    expect(server).not.toMatch(/connection/i);
  });

  it("unavailable (404): says Ask is not available here, and offers nothing to retry", () => {
    const html = turnHtml({ id: "1", question: "q", status: "unavailable" });
    expect(html).toContain(m["ask.panel.unavailable"].replace("'", "&#x27;"));
    expect(html).toContain("Reload the page");
    expect(html).not.toContain("data-ask-retry");
  });

  it("the question is shown as typed, as text", () => {
    expect(turnHtml({ id: "1", question: "<i>hi</i>", status: "waiting" })).toContain("&lt;i&gt;hi&lt;/i&gt;");
  });
});

describe("Try again re-sends the same question", () => {
  it("pressing it hands the turn's id back (mutation: drop onRetry from the button -> FAILS)", () => {
    const onRetry = vi.fn();
    const tree = AskTurnView({ turn: { id: "t7", question: "Who called?", status: "failed", text: null, network: true }, tr: en, busy: false, onRetry });
    const buttons = findAll(tree, (p) => p["data-ask-retry"] !== undefined);
    expect(buttons).toHaveLength(1);
    (buttons[0]!.props.onClick as () => void)();
    expect(onRetry).toHaveBeenCalledWith("t7");
  });

  it("is disabled while another question is being answered", () => {
    const retry = (busy: boolean) => turnHtml({ id: "1", question: "q", status: "failed", text: null, network: true }, busy).match(/<button[^>]*data-ask-retry[^>]*>/)?.[0] ?? "";
    expect(hasDisabled(retry(true))).toBe(true);
    expect(hasDisabled(retry(false))).toBe(false);
  });
});

describe("the empty state", () => {
  it("is one sentence and three example questions that send at once", () => {
    const onSend = vi.fn();
    const tree = AskEmpty({ tr: en, customerInView: false, onSend });
    const chips = findAll(tree, (p) => p["data-ask-example"] !== undefined);
    expect(chips.map((c) => c.props["data-ask-example"])).toEqual([
      m["ask.panel.example.day"], m["ask.panel.example.calls"], m["ask.panel.example.attention"],
    ]);
    (chips[1]!.props.onClick as () => void)();
    expect(onSend).toHaveBeenCalledWith(m["ask.panel.example.calls"]);
    expect(renderToStaticMarkup(createElement(AskEmpty, { tr: en, customerInView: false, onSend }))).toContain(m["ask.panel.empty"].replaceAll("'", "&#x27;"));
  });

  it("asks about the customer in view when there is one, in Spanish for a Spanish reader", () => {
    const html = renderToStaticMarkup(createElement(AskEmpty, { tr: es, customerInView: true, onSend: noop }));
    expect(html).toContain(m["ask.panel.example.customer.es"]);
    expect(html).toContain(m["ask.panel.empty.es"]);
  });

  it("AskConversation shows it only while there are no turns", () => {
    const empty = renderToStaticMarkup(createElement(AskConversation, { turns: [], tr: en, customerInView: false, busy: false, onSend: noop, onRetry: noop }));
    expect(empty).toContain("data-ask-example");
    const one = renderToStaticMarkup(createElement(AskConversation, {
      turns: [{ id: "1", question: "q", status: "waiting" }], tr: en, customerInView: false, busy: true, onSend: noop, onRetry: noop,
    }));
    expect(one).not.toContain("data-ask-example");
    expect(one).toContain("data-ask-waiting");
  });
});

describe("the composer: Enter sends, Shift+Enter adds a line", () => {
  const press = (over: Partial<{ key: string; shiftKey: boolean; isComposing: boolean }>) => {
    const preventDefault = vi.fn();
    const submit = vi.fn();
    askComposerKeyDown({ key: "Enter", shiftKey: false, nativeEvent: { isComposing: false }, preventDefault, ...over, ...(over.isComposing ? { nativeEvent: { isComposing: true } } : {}) }, submit);
    return { submit, preventDefault };
  };

  it("Enter submits and keeps the newline out of the box", () => {
    const { submit, preventDefault } = press({});
    expect(submit).toHaveBeenCalledTimes(1);
    expect(preventDefault).toHaveBeenCalled();
  });

  it("Shift+Enter, Enter while an input method is composing, and other keys do not (mutation: ignore shiftKey -> FAILS)", () => {
    expect(press({ shiftKey: true }).submit).not.toHaveBeenCalled();
    expect(press({ isComposing: true }).submit).not.toHaveBeenCalled();
    expect(press({ key: "a" }).submit).not.toHaveBeenCalled();
  });

  const composer = (over: Partial<Parameters<typeof AskComposer>[0]>) => renderToStaticMarkup(createElement(AskComposer, {
    tr: en, value: "", onChange: noop, onSubmit: noop, busy: false, blocked: false, canStartOver: false, onStartOver: noop, ...over,
  }));
  const sendButton = (html: string) => html.match(/<button[^>]*type="submit"[^>]*>/)?.[0] ?? "";

  it("Send is the panel's one primary, disabled while the box is empty or an answer is on its way", () => {
    expect(hasDisabled(sendButton(composer({ value: "" })))).toBe(true);
    expect(hasDisabled(sendButton(composer({ value: "   " })))).toBe(true);
    expect(hasDisabled(sendButton(composer({ value: "Who called?", busy: true })))).toBe(true);
    expect(hasDisabled(sendButton(composer({ value: "Who called?", blocked: true })))).toBe(true);
    const ready = sendButton(composer({ value: "Who called?" }));
    expect(ready).not.toBe("");
    expect(hasDisabled(ready)).toBe(false);
    expect(ready).toContain('data-variant="default"');
    // Every other button in the composer is ghost.
    const others = [...composer({ value: "Who called?", canStartOver: true }).matchAll(/<button[^>]*>/g)].map((x) => x[0]).filter((b) => !b.includes('type="submit"'));
    expect(others.length).toBeGreaterThan(0);
    for (const b of others) expect(b).toContain('data-variant="ghost"');
  });

  it("a question over 2000 characters is refused in words and cannot be sent (mutation: drop the length check -> FAILS)", () => {
    const html = composer({ value: "x".repeat(2001) });
    expect(html).toContain("That question is too long. Keep it to 2,000 characters or fewer.");
    expect(hasDisabled(sendButton(html))).toBe(true);
    expect(html).toContain('aria-invalid="true"');
  });

  it("Start over shows only when there is something to clear", () => {
    expect(composer({ canStartOver: false })).not.toContain(m["ask.panel.startOver"]);
    expect(composer({ canStartOver: true })).toContain(m["ask.panel.startOver"]);
  });
});

describe("askAnnouncement: what the polite live region reads, for the turn last sent", () => {
  it("is 'Looking that up.' while that turn is on its way, then its outcome in words", () => {
    expect(askAnnouncement([], null, en)).toBe("");
    expect(askAnnouncement([{ id: "1", question: "q", status: "waiting" }], "1", en)).toBe(m["ask.panel.waiting"]);
    expect(askAnnouncement([{ id: "1", question: "q", status: "answer", text: "Busy day.", links: [] }], "1", en)).toBe("Busy day.");
    expect(askAnnouncement([{ id: "1", question: "q", status: "refused", text: "Slow down." }], "1", en)).toBe("Slow down.");
    expect(askAnnouncement([{ id: "1", question: "q", status: "failed", text: null, network: false }], "1", es)).toBe(m["ask.panel.failedServer.es"]);
  });

  it("re-sending an OLDER failed turn announces that turn, not the newest one (mutation: read the last turn -> FAILS)", () => {
    const turns: AskTurn[] = [
      { id: "1", question: "q", status: "waiting" },
      { id: "2", question: "q", status: "answer", text: "Second answer.", links: [] },
    ];
    expect(askAnnouncement(turns, "1", en)).toBe(m["ask.panel.waiting"]);
    const settled: AskTurn[] = [{ id: "1", question: "q", status: "answer", text: "First answer.", links: [] }, turns[1]!];
    expect(askAnnouncement(settled, "1", en)).toBe("First answer.");
  });
});

describe("AskTrigger: the topbar button", () => {
  const html = (over: Partial<Parameters<typeof AskTrigger>[0]> = {}) =>
    renderToStaticMarkup(createElement(AskTrigger, { tr: en, isMac: false, ...over }));

  it("is not displayed below lg; icon only at lg, its word and its hint from xl (fix round 1, I-1)", () => {
    const tag = html().match(/<button[^>]*>/)![0];
    expect(tag).toMatch(/class="[^"]*\bhidden\b[^"]*\blg:inline-flex\b/);
    expect(html()).toMatch(/<span class="hidden xl:inline">Ask<\/span>/);
    expect(html()).toMatch(/<kbd class="[^"]*\bhidden\b[^"]*xl:inline/);
  });

  it("the hint is the whole Label role (Geist Mono 500, 10px, +0.14em, uppercase), in this machine's form", () => {
    const kbd = html().match(/<kbd class="([^"]*)">([^<]*)<\/kbd>/)!;
    for (const c of ["font-mono", "text-[10px]", "font-medium", "uppercase", "tracking-[0.14em]"]) expect(kbd[1]).toContain(c);
    expect(kbd[2]).toBe(m["ask.panel.shortcut.other"]);
    expect(html({ isMac: true })).toContain(m["ask.panel.shortcut.mac"]);
  });

  it("responsive={false} (the styleguide) shows every part", () => {
    const tokens = [...html({ responsive: false }).matchAll(/class="([^"]*)"/g)].flatMap((x) => x[1]!.split(/\s+/));
    expect(tokens.length).toBeGreaterThan(0);
    expect(tokens).not.toContain("hidden");
    expect(html().match(/class="([^"]*)"/g)!.join(" ")).toMatch(/(^|[\s"])hidden(\s|")/);
  });

  it("is labelled in the reader's language and carries it", () => {
    expect(html({ tr: es })).toMatch(/aria-label="Preguntar"[^>]*lang="es"|lang="es"[^>]*aria-label="Preguntar"/);
  });
});

describe("AskFloatingTrigger: the phone and tablet button", () => {
  const html = (over: Partial<Parameters<typeof AskFloatingTrigger>[0]> = {}) =>
    renderToStaticMarkup(createElement(AskFloatingTrigger, { tr: en, ...over }));

  it("shows its word at every width it is displayed at, in the reader's language", () => {
    expect(html()).toMatch(/<\/svg>Ask<\/button>/);
    expect(html({ tr: es })).toMatch(/lang="es"[^>]*>.*Preguntar<\/button>/);
  });

  it("gives way at lg, exactly where the topbar's button appears", () => {
    expect(html()).toMatch(/class="[^"]*\bfixed\b[^"]*\blg:hidden\b/);
    expect(renderToStaticMarkup(createElement(AskTrigger, { tr: en, isMac: false }))).toMatch(/\blg:inline-flex\b/);
  });

  it("floating={false} (the styleguide) is drawn in place", () => {
    expect(html({ floating: false })).not.toMatch(/\bfixed\b|\blg:hidden\b/);
  });
});

describe("AskConversation after a 404 with nothing to show", () => {
  it("says Ask is not available here instead of offering examples (fix round 1, M-6c)", () => {
    const h = renderToStaticMarkup(createElement(AskConversation, { turns: [], tr: en, customerInView: false, busy: false, blocked: true, onSend: noop, onRetry: noop }));
    expect(h).toContain("data-ask-unavailable");
    expect(h).not.toContain("data-ask-example");
  });
});

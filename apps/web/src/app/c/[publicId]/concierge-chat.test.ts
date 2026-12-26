import { describe, it, expect } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  pickTurnUpdate, pickErrorUpdate, errorConversationId, conversationStore, recordTurn, type TurnResult,
  CLOSE_MESSAGE, brandMessage, shouldCloseOnKey,
  ASK_MESSAGE_TYPE, parseAskMessage, askAllowedFrom, ConciergeChat,
} from "./concierge-chat";
import { CONCIERGE_CSS } from "./concierge-css";
import { CONCIERGE_MAX_MESSAGE_CHARS } from "@/lib/concierge/guards";
import { conciergeStrings } from "@/lib/concierge/strings";

/**
 * IMPORTANT B (second-round review of 108b822): the turn route used to send
 * the closing sentence back as `reply` on two of its three ended paths, and
 * the page ALSO rendered a fixed `.bis-concierge-ended` paragraph carrying
 * its own copy of `strings.ended` — so a visitor read the close twice (or,
 * on the expired-token path, read two DIFFERENT and contradictory
 * sentences: a bubble promising a chat that ran, a paragraph promising a
 * follow-up nothing had captured).
 *
 * `pickTurnUpdate` is the decision `send()` in concierge-chat.tsx applies to
 * every turn response — extracted so "exactly one closing sentence, never a
 * bubble on top of it" is a property this file can check directly, without
 * a DOM. It mirrors the route's own contract: `reply` is a chat bubble,
 * `closing` (present only when `ended`) is the ONE sentence the page shows
 * for the close.
 */
describe("pickTurnUpdate", () => {
  const strings = conciergeStrings(undefined);

  it("shows the closing sentence and no bubble on the route's real ended shape", () => {
    // This is exactly what route.ts now sends on all three ended paths:
    // `reply: ""`, `closing` carrying the sentence.
    const data: TurnResult = { conversationId: "c1", reply: "", ended: true, closing: "This chat is closed." };
    // MUTATION: return `{ bubble: data.reply || null, closing: data.ended ?
    // (data.reply || data.closing || null) : null }` (reading the old
    // `reply`-carries-the-close shape) — this FAILS, because it would still
    // treat a non-empty `reply` on an ended turn as the closing text AND
    // leave the door open for a bubble to render it too.
    expect(pickTurnUpdate(data)).toEqual({ bubble: null, closing: "This chat is closed.", notice: null });
  });

  it("pushes a bubble and sets no closing on an ordinary, unended reply", () => {
    const data: TurnResult = { conversationId: "c1", reply: "Yes, we do.", ended: false, closing: "" };
    expect(pickTurnUpdate(data)).toEqual({ bubble: "Yes, we do.", closing: null, notice: null });
  });

  it("never renders a bubble on an ended turn, even if `reply` were non-empty", () => {
    // Defensive: the route's contract guarantees `reply === ""` whenever
    // `ended` is true, but the render decision does not lean on the SERVER
    // keeping that promise — it suppresses the bubble on `ended` itself, so
    // a malformed response can never print two sentences.
    // MUTATION: push `data.reply` as the bubble regardless of `ended` — this
    // FAILS, and a visitor would read the closing paragraph AND a bubble
    // carrying whatever `reply` held.
    const data: TurnResult = { conversationId: "c1", reply: "stray", ended: true, closing: "Bye." };
    expect(pickTurnUpdate(data)).toEqual({ bubble: null, closing: "Bye.", notice: null });
  });

  /**
   * The 5a/5b seam (Step 2b, reviewer-specified fix): the too-fast turn
   * answers `{ reply: "", ended: false, closing: strings.tooFast }` at 200 —
   * `ended` is false, so `closing` stays null (it is gated on `ended`, on
   * purpose: a non-ended `closing` is a transient notice, not the one fixed
   * paragraph an ended conversation gets), and `reply` is empty so no bubble
   * renders either. Without a third field, that sentence had nowhere to go —
   * the visitor's message sat there unexplained. `notice` is that third
   * field: the un-ended-gated carrier for exactly this shape.
   */
  it("carries the too-fast sentence as a notice, not a bubble or the closing paragraph", () => {
    const data: TurnResult = { conversationId: "", reply: "", ended: false, closing: strings.tooFast };
    // MUTATION: restore the `ended` gate on `notice`
    // (`notice: data.ended && data.closing ? data.closing : null`) — this
    // FAILS, because `ended` is false on this exact route shape and the gate
    // would suppress the one sentence this test exists to surface.
    expect(pickTurnUpdate(data)).toEqual({ bubble: null, closing: null, notice: strings.tooFast });
  });

  it("carries no notice on an ordinary, in-progress reply", () => {
    const data: TurnResult = { conversationId: "c1", reply: "Yes, we do.", ended: false, closing: "" };
    expect(pickTurnUpdate(data).notice).toBeNull();
  });

  it("renders each of the three real ended-path shapes as exactly one, NON-EMPTY closing sentence", () => {
    // Item 5, Branch 2 hardening: the page dropped `?? strings.ended` from
    // its JSX (`{ended && endedMessage && <p>…</p>}`), so a wiring
    // regression that leaves `closing` empty now renders NOTHING rather
    // than a fallback sentence that might contradict what the visitor
    // already read. That only stays safe if every ended shape the route can
    // really produce carries a non-empty `closing` — asserted here directly,
    // not just implied by `toBe(data.closing)` against fixtures that happen
    // to be non-empty.
    const turnCap: TurnResult = { conversationId: "c1", reply: "", ended: true, closing: "This chat is closed. If you shared your name and a way to reach you, someone from the team will follow up." };
    const startGuard: TurnResult = { conversationId: "", reply: "", ended: true, closing: "This chat is closed. If you shared your name and a way to reach you, someone from the team will follow up." };
    const expired: TurnResult = { conversationId: "", reply: "", ended: true, closing: "This page has been open a while — refresh to start a conversation." };
    for (const data of [turnCap, startGuard, expired]) {
      const update = pickTurnUpdate(data);
      expect(update.bubble).toBeNull();
      expect(update.closing).toBe(data.closing);
      expect(update.closing).toBeTruthy();
    }
  });
});

/**
 * The pure decision behind `send()`'s `!res.ok` branch (Item 1, Branch 2
 * hardening). A 429 from `POST /turn` is a real cap, not a permanent
 * refusal — `CONCIERGE_MAX_CONVERSATIONS_PER_IP`/`_ACCOUNT_PER_DAY` — so it
 * gets `strings.rateLimited` rather than the generic `strings.unavailable`,
 * and `ended` stays false: the composer stays open and the conversation id
 * already in `sessionStorage` is untouched, so the visitor can try again on
 * the same conversation. Every other non-OK status keeps the existing
 * `unavailable` sentence — this is the ONE place that decides which sentence
 * a non-OK response gets, so "429 is not a dead end" is a property this file
 * can check without a DOM.
 */
describe("pickErrorUpdate", () => {
  const strings = conciergeStrings(undefined);

  it("shows the rate-limited sentence, not `unavailable`, on 429", () => {
    // MUTATION: treat 429 the same as every other status (always return
    // `{ closing: strings.unavailable, ended: false }`) — this FAILS, and
    // the spec's own stated reason for choosing 429 over the anti-oracle
    // body ("a real visitor who hits one needs to know to come back later")
    // is never actually delivered.
    expect(pickErrorUpdate({ status: 429 }, strings)).toEqual({ closing: strings.rateLimited, ended: false });
  });

  it("falls back to the existing `unavailable` sentence for every other non-OK status", () => {
    expect(pickErrorUpdate({ status: 503 }, strings)).toEqual({ closing: strings.unavailable, ended: false });
    expect(pickErrorUpdate({ status: 403 }, strings)).toEqual({ closing: strings.unavailable, ended: false });
  });

  it("never ends the conversation on 429 — the visitor may try later on the same one", () => {
    expect(pickErrorUpdate({ status: 429 }, strings).ended).toBe(false);
  });
});

/**
 * D-050: a first turn whose reply failed AFTER its conversation row existed
 * now answers `{ error, conversationId }`. The page keeps that id, so the
 * visitor's retry continues the same conversation instead of opening a
 * second one (and spending a second of their three starts).
 */
describe("errorConversationId", () => {
  it("reads the id a failed first reply hands back", () => {
    expect(errorConversationId({ error: "unavailable", conversationId: "c1" })).toBe("c1");
  });

  it("is null when the refusal carries none, or the body is not JSON-shaped", () => {
    expect(errorConversationId({ error: "rate_limited" })).toBeNull();
    expect(errorConversationId({ error: "unavailable", conversationId: "" })).toBeNull();
    expect(errorConversationId({ conversationId: 42 })).toBeNull();
    expect(errorConversationId(null)).toBeNull();
    expect(errorConversationId("oops")).toBeNull();
  });
});

/**
 * `conversationStore` is the persistence Item 1 (page half) adds:
 * `conversationId` moves out of a bare `useRef` into `sessionStorage` keyed
 * by `publicId`, so a page reload mid-conversation continues it instead of
 * starting a fresh one and burning another slot of
 * `CONCIERGE_MAX_CONVERSATIONS_PER_IP`. `getStorage` is a THUNK, never
 * `window.sessionStorage` read eagerly — Safari private mode throws on the
 * PROPERTY ACCESS itself, not only on a method call — which is also what
 * makes this testable under plain node (this repo has no jsdom/`.tsx`
 * infra): a throwing thunk stands in for a blocked or private-mode
 * `sessionStorage` with no DOM involved at all.
 */
describe("conversationStore", () => {
  function fakeStorage() {
    const backing = new Map<string, string>();
    return {
      getItem: (k: string) => backing.get(k) ?? null,
      setItem: (k: string, v: string) => { backing.set(k, v); },
      removeItem: (k: string) => { backing.delete(k); },
    };
  }

  it("returns null when storage throws on access, rather than throwing itself", () => {
    // MUTATION: drop the `try/catch` around the storage access — this
    // FAILS, because `getStorage()` throwing (the private-window case)
    // propagates out of `read()` instead of the page just starting fresh.
    const store = conversationStore("pub1", () => { throw new Error("SecurityError"); });
    expect(store.read()).toBeNull();
  });

  it("round-trips an id", () => {
    const storage = fakeStorage();
    const store = conversationStore("pub1", () => storage);
    expect(store.read()).toBeNull();
    store.write("conv-123");
    expect(store.read()).toBe("conv-123");
  });

  it("clears on ended", () => {
    const storage = fakeStorage();
    const store = conversationStore("pub1", () => storage);
    store.write("conv-123");
    store.clear();
    expect(store.read()).toBeNull();
  });

  it("keys by publicId, so two widgets on one host page never collide", () => {
    const storage = fakeStorage();
    conversationStore("pub1", () => storage).write("conv-A");
    conversationStore("pub2", () => storage).write("conv-B");
    expect(conversationStore("pub1", () => storage).read()).toBe("conv-A");
    expect(conversationStore("pub2", () => storage).read()).toBe("conv-B");
  });

  // D-049: the id survived a page change but the visible conversation did
  // not, so every page of the client's site showed the greeting alone over a
  // conversation the server was still carrying on.
  const TURNS = [
    { role: "assistant" as const, text: "Hi! How can I help?" },
    { role: "visitor" as const, text: "Do you build benches?" },
    { role: "assistant" as const, text: "Yes, we do." },
  ];

  it("round-trips the rendered turns for the stored conversation", () => {
    const storage = fakeStorage();
    const store = conversationStore("pub1", () => storage);
    store.write("conv-123");
    store.writeTurns("conv-123", TURNS);
    expect(store.readTurns()).toEqual(TURNS);
  });

  it("never restores turns that belong to a different conversation than the stored id", () => {
    const storage = fakeStorage();
    const store = conversationStore("pub1", () => storage);
    store.writeTurns("conv-OLD", TURNS);
    store.write("conv-NEW");
    expect(store.readTurns()).toBeNull();
  });

  it("clear() drops the turns with the id", () => {
    const storage = fakeStorage();
    const store = conversationStore("pub1", () => storage);
    store.write("conv-123");
    store.writeTurns("conv-123", TURNS);
    store.clear();
    expect(store.readTurns()).toBeNull();
  });

  it("reads anything malformed as no turns, and never throws on blocked storage", () => {
    const storage = fakeStorage();
    const store = conversationStore("pub1", () => storage);
    store.write("conv-123");
    for (const raw of [
      "not json", "null", "[]", JSON.stringify({ id: "conv-123", messages: "x" }),
      JSON.stringify({ id: "conv-123", messages: [{ role: "system", text: "x" }] }),
      JSON.stringify({ id: "conv-123", messages: [{ role: "visitor", text: 4 }] }),
      JSON.stringify({ id: "conv-123", messages: [] }),
    ]) {
      storage.setItem("bis-concierge:pub1:turns", raw);
      expect(store.readTurns()).toBeNull();
    }
    const blocked = conversationStore("pub1", () => { throw new Error("SecurityError"); });
    expect(blocked.readTurns()).toBeNull();
    expect(() => blocked.writeTurns("conv-123", TURNS)).not.toThrow();
  });
});

/**
 * D-049: what a turn response does to the visitor's session store, pulled
 * out of `sendText` so the wiring itself is under test, not only the store.
 */
describe("recordTurn", () => {
  function memoryStore() {
    const calls: string[] = [];
    let id: string | null = null;
    let turns: unknown = null;
    return {
      calls,
      get id() { return id; }, get turns() { return turns; },
      read: () => id,
      write: (v: string) => { calls.push("write"); id = v; },
      clear: () => { calls.push("clear"); id = null; turns = null; },
      readTurns: () => null,
      writeTurns: (v: string, m: unknown) => { calls.push("writeTurns"); turns = { id: v, m }; },
    };
  }
  const shown = [
    { role: "assistant" as const, text: "Hi!" },
    { role: "visitor" as const, text: "Benches?" },
    { role: "assistant" as const, text: "Yes." },
  ];

  it("an answered turn stores the id AND the turns now on screen", () => {
    const store = memoryStore();
    recordTurn(store, { conversationId: "c1", reply: "Yes.", ended: false, closing: "" }, shown);
    expect(store.id).toBe("c1");
    expect(store.turns).toEqual({ id: "c1", m: shown });
  });

  it("an ended conversation clears both, so a new page starts fresh", () => {
    const store = memoryStore();
    store.write("c1");
    recordTurn(store, { conversationId: "c1", reply: "", ended: true, closing: "Bye." }, shown);
    expect(store.id).toBeNull();
    expect(store.calls).not.toContain("writeTurns");
  });

  it("a response with no conversation (the too-fast notice) stores nothing", () => {
    const store = memoryStore();
    recordTurn(store, { conversationId: "", reply: "", ended: false, closing: "slow down" }, shown);
    expect(store.calls).toEqual([]);
  });
});

/**
 * The close producer (review corrections): the loader's own
 * `bis-concierge-close` handling was already tested and correct — what was
 * missing was anyone inside the iframe ever SENDING it. Esc, once focus is
 * inside the iframe, never reaches the host window's own keydown listener
 * (a cross-origin iframe's keydown does not bubble out), so the chat page
 * posts this message itself, from Esc and from a header close button.
 * `CLOSE_MESSAGE` is the wire contract both sides share — embed-script.ts
 * hardcodes the same string independently, so a typo on either side is
 * exactly the kind of defect a shared literal test catches.
 */
describe("CLOSE_MESSAGE", () => {
  it("matches the loader's message-listener contract for bis-concierge-close", () => {
    // MUTATION: typo the type string (e.g. "bis-concierge-closed") — this
    // FAILS, and the loader's `data.type === "bis-concierge-close"` check in
    // embed-script.ts would never match a real close from this page again.
    expect(CLOSE_MESSAGE).toEqual({ type: "bis-concierge-close" });
  });
});

describe("shouldCloseOnKey", () => {
  it("is true only for Escape", () => {
    // MUTATION: invert the comparison (`!== "Escape"`) — this FAILS on both
    // assertions at once.
    expect(shouldCloseOnKey({ key: "Escape" })).toBe(true);
    expect(shouldCloseOnKey({ key: "Enter" })).toBe(false);
  });
});

/**
 * Brand colour by message (Adopted Minor): the chat page posts this once at
 * load, built from the SAME `--form-accent`/`--form-accent-foreground`
 * values `publicFormTheme` already paints the page with (`page.tsx`'s
 * `formAccent`) — never a second, independent colour decision. The loader
 * paints the launcher from it, `data-color` still winning as an operator
 * override. Not baked into the cached snippet at copy time, so it does not
 * rot on a rebrand.
 */
describe("brandMessage", () => {
  it("carries the accent pair in the exact shape the loader's postMessage listener expects", () => {
    // MUTATION: drop `accentForeground` from the returned object — this
    // FAILS, and the loader's `typeof data.accentForeground === "string"`
    // guard in embed-script.ts would then always refuse to repaint.
    expect(brandMessage("#112233", "#ffffff")).toEqual({
      type: "bis-concierge-brand", accent: "#112233", accentForeground: "#ffffff",
    });
  });
});

/**
 * A question posted by the host page (the BIS website's Ask BIS panel). It is
 * sent exactly as if typed, so these pin the two gates in front of that:
 * the payload's shape, and the one origin allowed to post it.
 */
describe("host questions (bis-concierge-ask)", () => {
  it("pins the wire type the website posts", () => {
    // MUTATION: rename the type — the website's chips post into the void.
    expect(ASK_MESSAGE_TYPE).toBe("bis-concierge-ask");
  });

  it("accepts a well-formed question, trimmed", () => {
    expect(parseAskMessage({ type: "bis-concierge-ask", text: "  Can Sofía book appointments?  " }))
      .toBe("Can Sofía book appointments?");
  });

  it.each([
    ["another message type", { type: "bis-concierge-close", text: "hi" }],
    ["a non-string text", { type: "bis-concierge-ask", text: 42 }],
    ["an empty question", { type: "bis-concierge-ask", text: "   " }],
    ["a bare string", "bis-concierge-ask"],
    ["null", null],
  ])("refuses %s", (_label, data) => {
    expect(parseAskMessage(data)).toBeNull();
  });

  it("refuses a question longer than the composer allows, rather than cutting it", () => {
    // MUTATION: slice to the cap instead — the visitor would be sent words
    // the host never showed them.
    const long = "a".repeat(CONCIERGE_MAX_MESSAGE_CHARS + 1);
    expect(parseAskMessage({ type: "bis-concierge-ask", text: long })).toBeNull();
    const max = "a".repeat(CONCIERGE_MAX_MESSAGE_CHARS);
    expect(parseAskMessage({ type: "bis-concierge-ask", text: max })).toBe(max);
  });

  it("takes questions only from the origin of the page the chat was opened on", () => {
    const page = "https://bis-rgv.com/es?utm_source=fb";
    expect(askAllowedFrom("https://bis-rgv.com", page)).toBe(true);
    // MUTATION: drop the origin comparison — any origin holding the parent's
    // window handle could make the chat speak.
    expect(askAllowedFrom("https://evil.example", page)).toBe(false);
    expect(askAllowedFrom("https://www.bis-rgv.com", page)).toBe(false);
    expect(askAllowedFrom("http://bis-rgv.com", page)).toBe(false);
  });

  it("refuses when there is no page to compare against (closed by default)", () => {
    expect(askAllowedFrom("https://bis-rgv.com", undefined)).toBe(false);
    expect(askAllowedFrom("https://bis-rgv.com", "")).toBe(false);
    expect(askAllowedFrom("https://bis-rgv.com", "not a url")).toBe(false);
  });

  it("never treats an opaque origin as an identity, even against an opaque page", () => {
    // MUTATION: drop the "null" guard — `new URL("about:blank").origin` is
    // "null", so a sandboxed sender would match a host that declared it.
    expect(askAllowedFrom("null", "about:blank")).toBe(false);
    expect(askAllowedFrom("null", "data:text/html,hi")).toBe(false);
  });
});

/**
 * S-47a: the AI label is its own line at the top of the panel in EVERY mode.
 * A bare panel with no brand draws no header row at all (the Ask BIS panel on
 * the BIS website), and the label must not disappear with it.
 */
describe("ConciergeChat AI label (S-47a)", () => {
  const base = {
    publicId: "pub1", greeting: "Hi!", locale: "en" as const,
    strings: conciergeStrings("en"), renderToken: "t", attribution: {},
    brandAccent: "#112233", brandAccentForeground: "#ffffff",
  };

  it("renders the label on a bare panel with no brand (no header row)", () => {
    // MUTATION: render the label only inside the header row — this FAILS.
    const html = renderToStaticMarkup(createElement(ConciergeChat, {
      ...base, bare: true, aiLabel: "Sofía · AI assistant",
    }));
    expect(html).not.toContain("bis-concierge-header");
    expect(html).toContain('<p class="bis-concierge-ai-label" data-ai-label="">Sofía · AI assistant</p>');
  });

  // The page ALWAYS passes a brand element, so "no brand" above is not what a
  // real bare page is. The server cannot see a frame, but a bare request comes
  // from a host that draws its own header, so the first HTML has no header row:
  // drawn and then removed at hydration, it moved the label and the log 40px
  // (a 0.05 layout shift in the frame). MUTATION: give `useSyncExternalStore`
  // the plain `getServerFramed` for a bare page too — this FAILS.
  it("server-renders no header row for a bare page, brand or not", () => {
    const html = renderToStaticMarkup(createElement(ConciergeChat, {
      ...base, bare: true, brand: createElement("span", null, "Acme"), aiLabel: "Sofía · AI assistant",
    }));
    expect(html).not.toContain("bis-concierge-header");
    expect(html).not.toContain("Acme");
    expect(html).toContain('data-ai-label="">Sofía · AI assistant</p>');
  });

  it("renders the label under a branded header too", () => {
    const html = renderToStaticMarkup(createElement(ConciergeChat, {
      ...base, brand: createElement("span", null, "Acme"), aiLabel: "Sofía · AI assistant",
    }));
    expect(html).toContain("bis-concierge-header");
    expect(html).toContain('data-ai-label="">Sofía · AI assistant</p>');
  });

  it("renders no label when aiLabel is absent", () => {
    const html = renderToStaticMarkup(createElement(ConciergeChat, { ...base, bare: true }));
    expect(html).not.toContain("data-ai-label");
  });
});

/**
 * S-47a fix round (design review): the AI label is the one line on this panel that tells a stranger they
 * are talking to software, so it reads in the panel's primary text at weight 500, never the muted grey
 * that measured 4.1:1. And no rule in this file falls back to a pure grey (DESIGN.md: violet-biased
 * neutrals only) — each fallback is tokens.css's own light value: --text-1 #1D1930, --text-2 #5D5876.
 */
describe("the chat sheet's colours (S-47a fix round)", () => {
  // The string the page actually sends (`concierge-css.ts`), not a file read as text.
  const css = CONCIERGE_CSS;
  const rule = (selector: string) => {
    const at = css.indexOf(`${selector} {`);
    if (at < 0) throw new Error(`no rule for ${selector}`);
    return css.slice(at, css.indexOf("}", at));
  };

  it("the AI label paints in --foreground (fallback tokens.css light --text-1) at 500 (mutation: back to --muted-foreground -> FAILS)", () => {
    const r = rule(".bis-concierge-ai-label");
    expect(r).toContain("color: var(--foreground, #1D1930);");
    expect(r).toContain("font-weight: 500;");
  });

  it("no pure-grey fallback anywhere; the footer and close fall back to light --text-2 (mutation: restore #71717a -> FAILS)", () => {
    expect(css).not.toMatch(/#71717a/i);
    expect(rule(".bis-concierge-footer")).toContain("color: var(--muted-foreground, #5D5876);");
    expect(rule(".bis-concierge-close")).toContain("color: var(--muted-foreground, #5D5876);");
  });
});

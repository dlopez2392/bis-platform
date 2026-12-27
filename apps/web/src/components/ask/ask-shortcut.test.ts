import { describe, it, expect, vi, afterEach } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { makeTr } from "@/lib/record/copy";
import { isAskShortcut, openAskPanel, askShortcutAllowed, ASK_OPEN_EVENT, ASK_PANEL_ATTR, CONTACT_DRAWER_ATTR } from "./ask-shortcut";
import { AskTrigger } from "./ask-conversation";

const key = (over: Partial<{ key: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean }>) => ({
  key: "/", ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...over,
});

describe("isAskShortcut: Control and slash, on every platform", () => {
  it("is Control+/ (and Control+Shift+7 on a Spanish keyboard, which also reports '/')", () => {
    expect(isAskShortcut(key({ ctrlKey: true }))).toBe(true);
    expect(isAskShortcut(key({ ctrlKey: true, shiftKey: true }))).toBe(true);
  });

  it("is not ⌘/ (Safari's status bar), not a bare / (Firefox's quick find, and typing), not AltGr+/ (ctrl+alt, a typed character)", () => {
    expect(isAskShortcut(key({ metaKey: true }))).toBe(false);
    expect(isAskShortcut(key({ ctrlKey: true, metaKey: true }))).toBe(false);
    expect(isAskShortcut(key({}))).toBe(false);
    expect(isAskShortcut(key({ ctrlKey: true, altKey: true }))).toBe(false);
  });

  it("is not the palette's ⌘K / Ctrl+K", () => {
    expect(isAskShortcut(key({ key: "k", ctrlKey: true }))).toBe(false);
    expect(isAskShortcut(key({ key: "k", metaKey: true }))).toBe(false);
  });

  // Fix round 1 (M-9): the button's aria-keyshortcuts and the handler must name the SAME keys. The value is read off
  // the rendered trigger, turned into the keydown it describes, and handed to the handler.
  it("the trigger announces a shortcut the handler actually honours (mutation: drop aria-keyshortcuts, or match another key -> FAILS)", () => {
    const html = renderToStaticMarkup(createElement(AskTrigger, { tr: makeTr("en"), isMac: false }));
    const value = html.match(/aria-keyshortcuts="([^"]+)"/)?.[1];
    expect(value, "the trigger has aria-keyshortcuts").toBeDefined();
    const parts = value!.split("+");
    const pressed = key({
      key: parts[parts.length - 1]!, ctrlKey: parts.includes("Control"), metaKey: parts.includes("Meta"),
      altKey: parts.includes("Alt"), shiftKey: parts.includes("Shift"),
    });
    expect(isAskShortcut(pressed)).toBe(true);
    expect(pressed.ctrlKey && pressed.key === "/").toBe(true);
  });
});

describe("askShortcutAllowed: when the shortcut stands aside (fix round 1, M-1)", () => {
  const ev = (over: Partial<{ defaultPrevented: boolean; repeat: boolean; isComposing: boolean }> = {}) => ({
    ...key({ ctrlKey: true }), defaultPrevented: false, repeat: false, isComposing: false, ...over,
  });
  const dialog = (attrs: Record<string, string>) => ({
    hasAttribute: (n: string) => n in attrs, getAttribute: (n: string) => attrs[n] ?? null,
  });

  it("opens with nothing else open", () => {
    expect(askShortcutAllowed(ev(), [])).toBe(true);
  });

  it("stands aside for a handled key, a held-down key and an input method composing (mutation: drop any one check -> FAILS)", () => {
    expect(askShortcutAllowed(ev({ defaultPrevented: true }), [])).toBe(false);
    expect(askShortcutAllowed(ev({ repeat: true }), [])).toBe(false);
    expect(askShortcutAllowed(ev({ isComposing: true }), [])).toBe(false);
  });

  it("stands aside while another dialog is open (the palette, a confirmation, a form in a sheet)", () => {
    expect(askShortcutAllowed(ev(), [dialog({ "data-state": "open" })])).toBe(false);
    expect(askShortcutAllowed(ev(), [dialog({})])).toBe(false);
  });

  it("does not count the Ask panel itself, the contact drawer (asking about the customer in view), or a dialog on its way out", () => {
    expect(askShortcutAllowed(ev(), [dialog({ [ASK_PANEL_ATTR]: "", "data-state": "open" })])).toBe(true);
    expect(askShortcutAllowed(ev(), [dialog({ [CONTACT_DRAWER_ATTR]: "", "data-state": "open" })])).toBe(true);
    expect(askShortcutAllowed(ev(), [dialog({ "data-state": "closed" })])).toBe(true);
    expect(askShortcutAllowed(ev(), [dialog({ [CONTACT_DRAWER_ATTR]: "" }), dialog({ "data-state": "open" })])).toBe(false);
  });

  it("is never true for a key that is not the shortcut", () => {
    expect(askShortcutAllowed({ ...ev(), key: "k" }, [])).toBe(false);
  });
});

describe("openAskPanel: how the palette's Ask entry reaches the panel", () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it("dispatches the panel's open event on window", () => {
    const dispatchEvent = vi.fn();
    vi.stubGlobal("window", { dispatchEvent });
    openAskPanel();
    expect(dispatchEvent).toHaveBeenCalledTimes(1);
    expect((dispatchEvent.mock.calls[0]![0] as Event).type).toBe(ASK_OPEN_EVENT);
  });
});

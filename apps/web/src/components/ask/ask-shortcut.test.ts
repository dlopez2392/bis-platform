import { describe, it, expect, vi, afterEach } from "vitest";
import { isAskShortcut, openAskPanel, ASK_OPEN_EVENT, ASK_SHORTCUT_ARIA } from "./ask-shortcut";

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

  it("names the same keys for assistive technology", () => {
    expect(ASK_SHORTCUT_ARIA).toBe("Control+/");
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

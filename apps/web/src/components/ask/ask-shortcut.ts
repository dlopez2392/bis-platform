// apps/web/src/components/ask/ask-shortcut.ts
// How the Ask panel is opened from elsewhere: its keyboard shortcut, and the event the palette's "Ask" entry sends.
//
// The shortcut is Control+/ on every platform, the Mac included (⌃/, not ⌘/):
// - Chrome and Firefox on Windows and macOS, and Safari, bind nothing to Control+/. The obvious neighbours are all
//   taken: ⌘/ shows Safari's status bar; a bare / is Firefox's quick find (and typing); Ctrl+J, Ctrl+I, Ctrl+Shift+
//   letters belong to downloads, page info, developer tools and private windows; Option/Alt+letter types a character
//   on a Mac and opens a menu in Windows Firefox (Spanish Firefox's "Archivo" is Alt+A).
// - It types nothing, so it works from inside a text box without eating a character, and on a Mac Control+/ is not
//   one of the text system's Control bindings.
// - It is not the palette's ⌘K / Ctrl+K, and it has a modifier, so it is not a single-character shortcut (WCAG 2.1.4).
// - On a Spanish keyboard "/" is Shift+7; the browser still reports the key as "/", so Shift is allowed. Control+Alt
//   is AltGr on Windows (a typed character), so Alt is not.

export const ASK_OPEN_EVENT = "bis:ask-open";
/** `aria-keyshortcuts` for the Ask button. */
export const ASK_SHORTCUT_ARIA = "Control+/";

export function isAskShortcut(e: { key: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean }): boolean {
  return e.key === "/" && e.ctrlKey && !e.metaKey && !e.altKey;
}

/** Opens the panel from anywhere in the dashboard (the palette's "Ask" entry). Nothing happens where no panel is mounted. */
export function openAskPanel(): void {
  window.dispatchEvent(new Event(ASK_OPEN_EVENT));
}

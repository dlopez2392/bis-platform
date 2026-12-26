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

/** The attribute that marks the Ask panel's own sheet. */
export const ASK_PANEL_ATTR = "data-ask-panel";
/** The contact drawer's own attribute (contacts/contact-drawer.tsx). */
export const CONTACT_DRAWER_ATTR = "data-contact-drawer";

type DialogLike = { hasAttribute: (name: string) => boolean; getAttribute: (name: string) => string | null };

/**
 * Whether a keydown may open the panel. Not when someone else already handled it, when the key is held down (auto-
 * repeat), or while an input method is composing; and not over another open dialog (a confirmation, the palette, a
 * form in a sheet), which owns the keyboard. Two dialogs do not count: the Ask panel itself, and the contact drawer —
 * deliberately, because asking over the drawer is the "customer in view" case the panel exists for (the drawer's
 * `?peek=` becomes the question's contactId). A dialog on its way out (`data-state="closed"`) is not open.
 */
export function askShortcutAllowed(
  e: { key: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean; defaultPrevented: boolean; repeat: boolean; isComposing: boolean },
  openDialogs: readonly DialogLike[],
): boolean {
  if (!isAskShortcut(e) || e.defaultPrevented || e.repeat || e.isComposing) return false;
  return !openDialogs.some((d) =>
    d.getAttribute("data-state") !== "closed" && !d.hasAttribute(ASK_PANEL_ATTR) && !d.hasAttribute(CONTACT_DRAWER_ATTR));
}

/** The open dialogs on the page, for `askShortcutAllowed`. */
export const OPEN_DIALOGS_SELECTOR = '[role="dialog"], [role="alertdialog"]';

/** Opens the panel from anywhere in the dashboard (the palette's "Ask" entry). Nothing happens where no panel is mounted. */
export function openAskPanel(): void {
  window.dispatchEvent(new Event(ASK_OPEN_EVENT));
}

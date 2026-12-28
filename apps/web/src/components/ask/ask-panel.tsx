"use client";

// apps/web/src/components/ask/ask-panel.tsx
// The Ask panel (design "The surface"): a ghost "Ask" button in the topbar (a floating one on a phone or tablet) that
// opens a right-side Sheet holding the conversation, a text box and Send. Mounted ONCE by dashboard/layout.tsx, which offers it only to people who see
// the whole business (seesWholeAccount: the agency, Owners, Staff); the server refuses anyone else anyway.
//
// The conversation lives in this component's state and nowhere else: nothing goes to localStorage, sessionStorage,
// a cookie or the URL, so a reload forgets it. AskPanel keys the session by the account id in the pathname, so React
// keeps it while the person moves between one account's pages and throws it away when the account changes.
import { useEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore } from "react";
import { usePathname } from "next/navigation";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { useLocale } from "@/components/locale-provider";
import { makeTr } from "@/lib/record/copy";
import { ASK_LABEL, AskComposer, AskConversation, AskFloatingTrigger, AskTrigger, askAnnouncement } from "./ask-conversation";
import { askAccountId, askContactId, askReducer, sendAsk } from "./ask-model";
import { askCloseFocusTarget, askSessionView, createAskRunner } from "./ask-session";
import { ASK_OPEN_EVENT, OPEN_DIALOGS_SELECTOR, askShortcutAllowed } from "./ask-shortcut";

const NEVER_CHANGES = () => () => {};
const detectMac = () => /Mac|iPhone|iPad|iPod/.test(navigator.userAgent);
/** The page's query string. Read again on every render (useSyncExternalStore does), so opening the panel sees the drawer's `?peek=`. */
const readSearch = () => window.location.search;

/** The panel, or nothing off an account. The session's key is the account id: a new account is a new conversation. */
export function AskPanel() {
  const pathname = usePathname();
  const accountId = askAccountId(pathname);
  if (!accountId) return null;
  return <AskSession key={accountId} accountId={accountId} />;
}

/** The palette's triggers (command-palette.tsx), where focus goes when the Ask trigger cannot take it back. */
const PALETTE_TRIGGER_SELECTOR = "[data-palette-trigger]";

export function AskSession({ accountId }: { accountId: string }) {
  const pathname = usePathname();
  const locale = useLocale();
  const tr = useMemo(() => makeTr(locale), [locale]);
  const isMac = useSyncExternalStore(NEVER_CHANGES, detectMac, () => false);
  const search = useSyncExternalStore(NEVER_CHANGES, readSearch, () => "");
  const [open, setOpen] = useState(false);
  const [turns, dispatch] = useReducer(askReducer, []);
  const [draft, setDraft] = useState("");
  /** The page a 404 came back on: Ask is not offered there again until the person moves to another page. */
  const [unavailableOn, setUnavailableOn] = useState<string | null>(null);
  /** The turn the live region speaks for: the one last sent or re-sent. */
  const [announceId, setAnnounceId] = useState<string | null>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const floatingRef = useRef<HTMLButtonElement>(null);
  const logRef = useRef<HTMLDivElement>(null);
  // ask-session.ts: sends, aborts on Start over, drops a late answer. Reads the URL at send time (the drawer's ?peek=).
  const [runner] = useState(() => createAskRunner({
    accountId,
    send: sendAsk,
    location: () => ({ pathname: window.location.pathname, search: window.location.search }),
    dispatch,
    onSent: setAnnounceId,
    onUnavailable: setUnavailableOn,
  }));

  const { blocked, showTrigger, shortcutOn } = askSessionView({ unavailableOn, pathname, open });
  const busy = turns.some((x) => x.status === "waiting");

  // The shortcut (ask-shortcut.ts says why Control+/ and when it stands aside): off after a 404 on this page.
  useEffect(() => {
    if (!shortcutOn) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (!askShortcutAllowed(e, Array.from(document.querySelectorAll(OPEN_DIALOGS_SELECTOR)))) return;
      e.preventDefault();
      setOpen(true);
      inputRef.current?.focus();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [shortcutOn]);

  // The palette's "Ask" entry. Always opens the panel; after a 404 the panel says Ask is not available here.
  useEffect(() => {
    const show = () => { setOpen(true); inputRef.current?.focus(); };
    window.addEventListener(ASK_OPEN_EVENT, show);
    return () => window.removeEventListener(ASK_OPEN_EVENT, show);
  }, []);

  // The newest turn in view. Not an animation: the list jumps to its end when a turn is added or settles.
  useEffect(() => {
    const el = logRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [turns]);

  // A question still on its way when the session goes (another account, leaving the dashboard) is cancelled.
  useEffect(() => () => runner.dispose(), [runner]);

  function ask(question: string) {
    if (blocked || !runner.ask(turns, question)) return;
    setDraft("");
    // A pressed example chip is gone once the conversation starts; the text box keeps the focus.
    inputRef.current?.focus();
  }

  function retry(id: string) {
    if (blocked || !runner.retry(turns, id)) return;
    inputRef.current?.focus();
  }

  function startOver() {
    runner.startOver();
    setAnnounceId(null);
    setDraft("");
    inputRef.current?.focus();
  }

  return (
    <Sheet open={open} onOpenChange={setOpen}>
      {showTrigger ? (
        <>
          <SheetTrigger asChild>
            <AskTrigger ref={triggerRef} tr={tr} isMac={isMac} />
          </SheetTrigger>
          <SheetTrigger asChild>
            <AskFloatingTrigger ref={floatingRef} tr={tr} />
          </SheetTrigger>
        </>
      ) : null}
      <SheetContent
        side="right"
        lang={locale}
        data-ask-panel=""
        closeLabel={tr.text("ask.panel.close")}
        // Full width on a phone, the contact drawer's width from `sm`.
        className="w-full gap-0 sm:max-w-md"
        // The text box, not the first chip or the close button, takes the focus when the panel opens.
        onOpenAutoFocus={(e) => { e.preventDefault(); inputRef.current?.focus(); }}
        // Radix returns focus to one trigger, displayed or not. Ours goes to the Ask button this width shows or, when
        // neither is mounted (after a 404), to the palette's displayed trigger instead of the document.
        onCloseAutoFocus={(e) => {
          const target = askCloseFocusTarget([
            triggerRef.current, floatingRef.current, ...document.querySelectorAll<HTMLElement>(PALETTE_TRIGGER_SELECTOR),
          ]);
          if (!target) return;
          e.preventDefault();
          target.focus();
        }}
      >
        <SheetHeader className="border-b border-[var(--line)] pr-12">
          <SheetTitle>{tr.text("ask.panel.title")}</SheetTitle>
          <SheetDescription className="sr-only">{tr.text("ask.panel.description")}</SheetDescription>
          {/* Anything generated says so (the record page's rule): every answer here is written by AI. */}
          <p data-ask-generated className={ASK_LABEL}>{tr.text("ask.panel.generated")}</p>
        </SheetHeader>
        <div ref={logRef} data-ask-log className="min-h-0 flex-1 overflow-y-auto p-4">
          <AskConversation
            turns={turns}
            tr={tr}
            customerInView={askContactId(pathname, search) !== null}
            busy={busy}
            blocked={blocked}
            onSend={ask}
            onRetry={retry}
          />
        </div>
        {/* "Looking that up." when a question is sent, then that turn's outcome; the list itself is not live, so a question is not read back. */}
        <p aria-live="polite" className="sr-only">{askAnnouncement(turns, announceId, tr)}</p>
        <AskComposer
          tr={tr}
          value={draft}
          onChange={setDraft}
          onSubmit={() => ask(draft)}
          busy={busy}
          blocked={blocked}
          canStartOver={turns.length > 0}
          onStartOver={startOver}
          inputRef={inputRef}
        />
      </SheetContent>
    </Sheet>
  );
}

"use client";

// apps/web/src/components/ask/ask-panel.tsx
// The Ask panel (design "The surface"): a ghost "Ask" button in the topbar that opens a right-side Sheet holding the
// conversation, a text box and Send. Mounted ONCE by dashboard/layout.tsx, which offers it only to people who see
// the whole business (seesWholeAccount: the agency, Owners, Staff); the server refuses anyone else anyway.
//
// The conversation lives in this component's state and nowhere else: nothing goes to localStorage, sessionStorage,
// a cookie or the URL, so a reload forgets it. AskPanel keys the session by the account id in the pathname, so React
// keeps it while the person moves between one account's pages and throws it away when the account changes.
import { useEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore } from "react";
import { usePathname } from "next/navigation";
import { MessageCircleQuestion } from "lucide-react";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { useLocale } from "@/components/locale-provider";
import { makeTr } from "@/lib/record/copy";
import { AskComposer, AskConversation, askAnnouncement } from "./ask-conversation";
import type { AskRequest } from "@/lib/ask/request";
import { askAccountId, askBody, askContactId, askReducer, isQuestionTooLong, sendAsk } from "./ask-model";
import { ASK_OPEN_EVENT, ASK_SHORTCUT_ARIA, isAskShortcut } from "./ask-shortcut";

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
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const logRef = useRef<HTMLDivElement>(null);
  const inflight = useRef<AbortController | null>(null);
  const nextId = useRef(0);

  const blocked = unavailableOn === pathname;
  const busy = turns.some((x) => x.status === "waiting");

  // The shortcut (ask-shortcut.ts says why Control+/) and the palette's "Ask" entry. Neither works where the button is hidden.
  useEffect(() => {
    if (blocked) return;
    const show = () => { setOpen(true); inputRef.current?.focus(); };
    const onKeyDown = (e: KeyboardEvent) => {
      if (!isAskShortcut(e)) return;
      e.preventDefault();
      show();
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener(ASK_OPEN_EVENT, show);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener(ASK_OPEN_EVENT, show);
    };
  }, [blocked]);

  // The newest turn in view. Not an animation: the list jumps to its end when a turn is added or settles.
  useEffect(() => {
    const el = logRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [turns]);

  // A question still on its way when the session goes (another account, leaving the dashboard) is cancelled.
  useEffect(() => {
    const pending = inflight;
    return () => pending.current?.abort();
  }, []);

  async function run(id: string, body: AskRequest) {
    inflight.current?.abort();
    const controller = new AbortController();
    inflight.current = controller;
    const askedOn = pathname;
    const outcome = await sendAsk(accountId, body, controller.signal);
    if (controller.signal.aborted) return;
    inflight.current = null;
    dispatch({ type: "settle", id, outcome });
    if (outcome.status === "unavailable") setUnavailableOn(askedOn);
  }

  function ask(question: string) {
    const q = question.trim();
    if (q === "" || busy || blocked || isQuestionTooLong(q)) return;
    nextId.current += 1;
    const action = { type: "ask", id: `turn-${nextId.current}`, question: q } as const;
    dispatch(action);
    setDraft("");
    void run(action.id, askBody(askReducer(turns, action), action.id, pathname, window.location.search));
    // A pressed example chip is gone once the conversation starts; the text box keeps the focus.
    inputRef.current?.focus();
  }

  function retry(id: string) {
    if (busy || blocked) return;
    const action = { type: "retry", id } as const;
    const next = askReducer(turns, action);
    if (next === turns) return;
    dispatch(action);
    void run(id, askBody(next, id, pathname, window.location.search));
    inputRef.current?.focus();
  }

  function startOver() {
    inflight.current?.abort();
    inflight.current = null;
    dispatch({ type: "reset" });
    setDraft("");
    inputRef.current?.focus();
  }

  // Hidden after a 404 until the next page; kept while the sheet is open so the close returns focus to it.
  const showTrigger = !blocked || open;

  return (
    <Sheet open={open} onOpenChange={setOpen}>
      {showTrigger ? (
        <SheetTrigger asChild>
          <Button
            variant="ghost"
            size="sm"
            data-ask-trigger
            aria-label={tr.text("ask.panel.button")}
            aria-keyshortcuts={ASK_SHORTCUT_ARIA}
            lang={locale}
            className="text-muted-foreground"
          >
            <MessageCircleQuestion className="size-4" aria-hidden />
            <span className="hidden sm:inline">{tr.text("ask.panel.button")}</span>
            {/* The shortcut, on wide screens only, in the form this machine shows it. */}
            <kbd className="hidden rounded-[var(--radius-ctl)] border border-border px-1.5 py-0.5 font-mono text-[10px] lg:inline">
              {isMac ? tr.text("ask.panel.shortcut.mac") : tr.text("ask.panel.shortcut.other")}
            </kbd>
          </Button>
        </SheetTrigger>
      ) : null}
      <SheetContent
        side="right"
        lang={locale}
        data-ask-panel
        closeLabel={tr.text("ask.panel.close")}
        // Full width on a phone, the contact drawer's width from `sm`.
        className="w-full gap-0 sm:max-w-md"
        // The text box, not the first chip or the close button, takes the focus when the panel opens.
        onOpenAutoFocus={(e) => { e.preventDefault(); inputRef.current?.focus(); }}
      >
        <SheetHeader className="border-b border-[var(--line)] pr-12">
          <SheetTitle>{tr.text("ask.panel.title")}</SheetTitle>
          <SheetDescription className="sr-only">{tr.text("ask.panel.description")}</SheetDescription>
        </SheetHeader>
        <div ref={logRef} data-ask-log className="min-h-0 flex-1 overflow-y-auto p-4">
          <AskConversation
            turns={turns}
            tr={tr}
            customerInView={askContactId(pathname, search) !== null}
            busy={busy}
            onSend={ask}
            onRetry={retry}
          />
        </div>
        {/* Announces each answer (or refusal) once it arrives; the turn list itself is not live, so a question is not read back. */}
        <p aria-live="polite" className="sr-only">{askAnnouncement(turns, tr)}</p>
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

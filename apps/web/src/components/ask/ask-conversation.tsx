"use client";

// apps/web/src/components/ask/ask-conversation.tsx
// What the Ask panel draws, with no state of its own: the empty state, each turn in each of its states, and the
// composer. The panel (ask-panel.tsx) feeds it; the styleguide feeds it specimens. Every word is the reader's
// language through `tr`; every answer is TEXT (React escapes it, nothing auto-links it), and the only links are the
// server's own buttons.
import { useId, type ComponentProps, type Ref } from "react";
import Link from "next/link";
import { MessageCircleQuestion } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { ASK_MAX_MESSAGE_CHARS } from "@/lib/ask/request";
import type { Tr } from "@/lib/record/copy";
import { askExampleKeys, isQuestionTooLong, type AskTurn } from "./ask-model";
import { ASK_SHORTCUT_ARIA } from "./ask-shortcut";

/** DESIGN.md's Label role, whole: Geist Mono 500, 10px, +0.14em, uppercase. */
export const ASK_LABEL = "font-mono text-[10px] font-medium uppercase tracking-[0.14em] text-[var(--text-3)]";
const MONO_LABEL = ASK_LABEL;
/** A pill-shaped ghost button: no fill, a hairline edge, wraps when a label is long (Spanish, the pseudo-locale). */
const CHIP = "h-auto min-h-8 whitespace-normal rounded-full border border-[var(--line-strong)] py-1.5 text-left";
/** The quiet notice a refusal or a failure sits in: the ladder's nested step, secondary ink, never an alert. */
const QUIET = "rounded-[var(--radius-ctl)] bg-[var(--surface-2)] px-3 py-2 text-sm text-[var(--text-2)]";

export function AskEmpty({ tr, customerInView, onSend }: {
  tr: Tr;
  customerInView: boolean;
  onSend: (question: string) => void;
}) {
  return (
    <div data-ask-empty className="flex flex-col gap-4">
      <p className="text-sm text-[var(--text-2)]">{tr.text("ask.panel.empty")}</p>
      <div className="flex flex-col gap-2">
        <p className={MONO_LABEL}>{tr.text("ask.panel.examples")}</p>
        <ul className="flex flex-col items-start gap-2">
          {askExampleKeys(customerInView).map((key) => {
            const question = tr.text(key);
            return (
              <li key={key} className="max-w-full">
                <Button type="button" variant="ghost" size="sm" data-ask-example={question} className={CHIP} onClick={() => onSend(question)}>
                  {question}
                </Button>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}

function AnswerSkeleton({ tr }: { tr: Tr }) {
  return (
    <div data-ask-waiting aria-busy="true" className="flex flex-col gap-2 py-1">
      <span className="sr-only">{tr.text("ask.panel.waiting")}</span>
      <Skeleton aria-hidden className="h-3.5 w-11/12" />
      <Skeleton aria-hidden className="h-3.5 w-4/5" />
      <Skeleton aria-hidden className="h-3.5 w-2/5" />
    </div>
  );
}

export function AskTurnView({ turn, tr, busy, onRetry }: {
  turn: AskTurn;
  tr: Tr;
  /** Another question is on its way: Try again waits for it. */
  busy: boolean;
  onRetry: (id: string) => void;
}) {
  return (
    <li data-ask-turn={turn.status} className="flex flex-col gap-2">
      <span className="sr-only">{tr.text("ask.panel.youAsked")}</span>
      <p data-ask-question className="ml-auto w-fit max-w-[85%] whitespace-pre-line break-words rounded-[var(--radius-card)] bg-[var(--surface-2)] px-3 py-2 text-sm text-[var(--text-1)]">
        {turn.question}
      </p>
      {turn.status === "waiting" ? <AnswerSkeleton tr={tr} /> : null}
      {turn.status === "answer" ? (
        <div className="flex flex-col gap-3">
          <span className="sr-only">{tr.text("ask.panel.answer")}</span>
          <p data-ask-answer className="whitespace-pre-line break-words text-sm text-[var(--text-1)]">{turn.text}</p>
          {turn.links.length > 0 ? (
            <ul aria-label={tr.text("ask.panel.links")} className="flex flex-wrap gap-2">
              {turn.links.map((link) => (
                <li key={link.href} className="max-w-full">
                  <Link href={link.href} data-ask-link className={cn(buttonVariants({ variant: "ghost", size: "sm" }), CHIP)}>{link.label}</Link>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
      {turn.status === "refused" ? <p data-ask-refused className={QUIET}>{turn.text}</p> : null}
      {turn.status === "failed" ? (
        <div data-ask-failed className={cn(QUIET, "flex flex-col items-start gap-2")}>
          <p>{turn.text ?? tr.text(turn.network ? "ask.panel.failedNetwork" : "ask.panel.failedServer")}</p>
          <Button type="button" variant="ghost" size="sm" data-ask-retry="" disabled={busy} onClick={() => onRetry(turn.id)}>
            {tr.text("ask.panel.tryAgain")}
          </Button>
        </div>
      ) : null}
      {turn.status === "unavailable" ? <p data-ask-unavailable className={QUIET}>{tr.text("ask.panel.unavailable")}</p> : null}
    </li>
  );
}

export function AskConversation({ turns, tr, customerInView, busy, blocked = false, onSend, onRetry }: {
  turns: readonly AskTurn[];
  tr: Tr;
  customerInView: boolean;
  busy: boolean;
  /** Ask is not available on this page (a 404): with nothing to show, say so instead of offering examples. */
  blocked?: boolean;
  onSend: (question: string) => void;
  onRetry: (id: string) => void;
}) {
  if (turns.length === 0 && blocked) return <p data-ask-unavailable className={QUIET}>{tr.text("ask.panel.unavailable")}</p>;
  if (turns.length === 0) return <AskEmpty tr={tr} customerInView={customerInView} onSend={onSend} />;
  return (
    <ol className="flex flex-col gap-5">
      {turns.map((turn) => <AskTurnView key={turn.id} turn={turn} tr={tr} busy={busy} onRetry={onRetry} />)}
    </ol>
  );
}

/**
 * What the polite live region reads for the turn last sent (by id, so re-sending an older failed turn announces that
 * turn): "Looking that up." while it is on its way, then its outcome in words.
 */
export function askAnnouncement(turns: readonly AskTurn[], announceId: string | null, tr: Tr): string {
  const turn = announceId === null ? undefined : turns.find((x) => x.id === announceId);
  if (!turn) return "";
  if (turn.status === "waiting") return tr.text("ask.panel.waiting");
  if (turn.status === "unavailable") return tr.text("ask.panel.unavailable");
  if (turn.status === "failed") return turn.text ?? tr.text(turn.network ? "ask.panel.failedNetwork" : "ask.panel.failedServer");
  return turn.text;
}

/** The 2,000-character limit as the reader writes numbers. */
function maxChars(tr: Tr): string {
  return new Intl.NumberFormat(tr.locale === "es" ? "es-US" : "en-US").format(ASK_MAX_MESSAGE_CHARS);
}

/** Enter sends; Shift+Enter is a new line; Enter that ends an input method's composition is not a send. */
export function askComposerKeyDown(
  e: { key: string; shiftKey: boolean; nativeEvent: { isComposing: boolean }; preventDefault: () => void },
  submit: () => void,
): void {
  if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
  e.preventDefault();
  submit();
}

export function AskComposer({ tr, value, onChange, onSubmit, busy, blocked, canStartOver, onStartOver, inputRef }: {
  tr: Tr;
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  /** An answer is on its way. The box stays usable (focus never leaves it); only Send waits. */
  busy: boolean;
  /** Ask is not available here (a 404): nothing can be sent until the next page. */
  blocked: boolean;
  canStartOver: boolean;
  onStartOver: () => void;
  inputRef?: Ref<HTMLTextAreaElement>;
}) {
  const hintId = useId();
  const tooLong = isQuestionTooLong(value);
  const canSend = value.trim() !== "" && !tooLong && !busy && !blocked;
  return (
    <form
      data-ask-composer
      className="flex flex-col gap-2 border-t border-[var(--line)] p-4"
      onSubmit={(e) => { e.preventDefault(); if (canSend) onSubmit(); }}
    >
      <Textarea
        ref={inputRef}
        rows={2}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => askComposerKeyDown(e, () => { if (canSend) onSubmit(); })}
        aria-label={tr.text("ask.panel.inputLabel")}
        placeholder={tr.text("ask.panel.placeholder")}
        aria-invalid={tooLong || undefined}
        aria-describedby={tooLong ? hintId : undefined}
        className="max-h-40 resize-none"
      />
      {tooLong ? (
        <p id={hintId} role="alert" className="text-xs text-[var(--crit)]">
          {tr.text("ask.panel.tooLong", { max: maxChars(tr) })}
        </p>
      ) : null}
      <div className="flex items-center justify-end gap-2">
        {canStartOver ? (
          <Button type="button" variant="ghost" size="sm" className="mr-auto" onClick={onStartOver}>
            {tr.text("ask.panel.startOver")}
          </Button>
        ) : null}
        <Button type="submit" size="sm" disabled={!canSend}>{tr.text("ask.panel.send")}</Button>
      </div>
    </form>
  );
}

/**
 * The topbar's ghost "Ask" button. Shown from `lg` only, icon first; its word and its shortcut hint from `xl`. Below
 * `lg` the topbar has no room for it (fix round 1, I-1: the agency's closed status in Spanish already fills the header
 * there), and AskFloatingTrigger, below, takes its place. `responsive={false}` (the styleguide)
 * shows every part at every width. Takes the props SheetTrigger's Slot passes (onClick, ref, aria-expanded…).
 */
export function AskTrigger({ tr, isMac, responsive = true, className, ...props }: ComponentProps<typeof Button> & {
  tr: Tr;
  isMac: boolean;
  responsive?: boolean;
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      data-ask-trigger=""
      aria-label={tr.text("ask.panel.button")}
      aria-keyshortcuts={ASK_SHORTCUT_ARIA}
      lang={tr.locale}
      className={cn("text-muted-foreground", responsive && "hidden lg:inline-flex", className)}
      {...props}
    >
      <MessageCircleQuestion className="size-4" aria-hidden />
      <span className={responsive ? "hidden xl:inline" : undefined}>{tr.text("ask.panel.button")}</span>
      <kbd className={cn(ASK_LABEL, "rounded-[var(--radius-ctl)] border border-border px-1.5 py-0.5", responsive && "hidden xl:inline")}>
        {isMac ? tr.text("ask.panel.shortcut.mac") : tr.text("ask.panel.shortcut.other")}
      </kbd>
    </Button>
  );
}

/**
 * The same button on a phone or tablet (owner decision, 2026-12-28): a labelled pill floating at the bottom right, in
 * reach of a thumb, below `lg` only, so exactly one of the two is ever displayed. `z-40` keeps it over the page and
 * under every overlay (menus, dialogs and sheets are `z-50`, toasts higher still); dashboard/layout.tsx leaves room at the end
 * of the page so it never rests on the last row. An overlay surface, not a primary: it writes nothing (rule 8).
 * `floating={false}` (the styleguide) draws it in place at every width.
 */
export function AskFloatingTrigger({ tr, floating = true, className, ...props }: ComponentProps<typeof Button> & {
  tr: Tr;
  floating?: boolean;
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      data-ask-fab=""
      aria-keyshortcuts={ASK_SHORTCUT_ARIA}
      lang={tr.locale}
      className={cn(
        // `hover:bg-popover`: the ghost hover surface is translucent, and the page would read through the word.
        "h-12 rounded-full border border-[var(--line-strong)] glass-overlay px-5 hover:border-primary hover:bg-popover has-[>svg]:px-5",
        floating && "fixed right-4 bottom-[calc(1rem+var(--safe-bottom))] z-40 lg:hidden",
        className,
      )}
      {...props}
    >
      <MessageCircleQuestion className="size-5 text-primary" aria-hidden />
      {tr.text("ask.panel.button")}
    </Button>
  );
}

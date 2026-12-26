"use client";

// apps/web/src/components/ask/ask-conversation.tsx
// What the Ask panel draws, with no state of its own: the empty state, each turn in each of its states, and the
// composer. The panel (ask-panel.tsx) feeds it; the styleguide feeds it specimens. Every word is the reader's
// language through `tr`; every answer is TEXT (React escapes it, nothing auto-links it), and the only links are the
// server's own buttons.
import { useId, type Ref } from "react";
import Link from "next/link";
import { Button, buttonVariants } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { ASK_MAX_MESSAGE_CHARS } from "@/lib/ask/request";
import type { Tr } from "@/lib/record/copy";
import { askExampleKeys, isQuestionTooLong, type AskTurn } from "./ask-model";

const MONO_LABEL = "font-mono text-[10px] font-medium uppercase tracking-[0.14em] text-[var(--text-3)]";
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
          <p>{turn.text ?? tr.text("ask.panel.failed")}</p>
          <Button type="button" variant="ghost" size="sm" data-ask-retry="" disabled={busy} onClick={() => onRetry(turn.id)}>
            {tr.text("ask.panel.tryAgain")}
          </Button>
        </div>
      ) : null}
      {turn.status === "unavailable" ? <p data-ask-unavailable className={QUIET}>{tr.text("ask.panel.unavailable")}</p> : null}
    </li>
  );
}

export function AskConversation({ turns, tr, customerInView, busy, onSend, onRetry }: {
  turns: readonly AskTurn[];
  tr: Tr;
  customerInView: boolean;
  busy: boolean;
  onSend: (question: string) => void;
  onRetry: (id: string) => void;
}) {
  if (turns.length === 0) return <AskEmpty tr={tr} customerInView={customerInView} onSend={onSend} />;
  return (
    <ol className="flex flex-col gap-5">
      {turns.map((turn) => <AskTurnView key={turn.id} turn={turn} tr={tr} busy={busy} onRetry={onRetry} />)}
    </ol>
  );
}

/** What the polite live region reads: the newest turn's outcome in words, and nothing while it is still on its way. */
export function askAnnouncement(turns: readonly AskTurn[], tr: Tr): string {
  const last = turns[turns.length - 1];
  if (!last || last.status === "waiting") return "";
  if (last.status === "unavailable") return tr.text("ask.panel.unavailable");
  if (last.status === "failed") return last.text ?? tr.text("ask.panel.failed");
  return last.text;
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
          {tr.text("ask.panel.tooLong", { max: ASK_MAX_MESSAGE_CHARS })}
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

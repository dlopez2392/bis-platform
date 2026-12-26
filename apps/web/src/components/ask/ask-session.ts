// apps/web/src/components/ask/ask-session.ts
// The Ask panel's glue, without React so it can be tested without a DOM: the runner that sends a turn, aborts it on
// Start over and drops an answer that arrives after; what the session shows after a 404; and where focus goes when
// the sheet closes and its own trigger cannot take it.
import type { AskRequest } from "@/lib/ask/request";
import { askBody, askReducer, isQuestionTooLong, type AskAction, type AskOutcome, type AskTurn } from "./ask-model";

export type AskRunnerDeps = {
  accountId: string;
  send: (accountId: string, body: AskRequest, signal: AbortSignal) => Promise<AskOutcome>;
  /** Read at SEND time, never cached: the drawer's `?peek=` changes without a navigation. */
  location: () => { pathname: string; search: string };
  dispatch: (action: AskAction) => void;
  /** A turn was sent (or re-sent): the live region announces that turn from here on. */
  onSent: (id: string) => void;
  /** A 404 came back for a question asked on this pathname. */
  onUnavailable: (pathname: string) => void;
};

export type AskRunner = {
  /** Sends a new question. False when nothing was sent (empty, too long, or another answer on its way). */
  ask: (turns: readonly AskTurn[], question: string) => boolean;
  /** Re-sends a failed turn's own question. False when that turn did not fail or another answer is on its way. */
  retry: (turns: readonly AskTurn[], id: string) => boolean;
  /** Clears the conversation and cancels the question on its way; its answer, if it still arrives, is dropped. */
  startOver: () => void;
  /** The session is going (another account, leaving the dashboard): cancels the question on its way. */
  dispose: () => void;
};

export function createAskRunner(deps: AskRunnerDeps): AskRunner {
  let inflight: AbortController | null = null;
  let next = 0;
  const waiting = (turns: readonly AskTurn[]) => turns.some((x) => x.status === "waiting");

  async function run(turns: AskTurn[], id: string) {
    inflight?.abort();
    const controller = new AbortController();
    inflight = controller;
    const { pathname, search } = deps.location();
    deps.onSent(id);
    const outcome = await deps.send(deps.accountId, askBody(turns, id, pathname, search), controller.signal);
    if (controller.signal.aborted) return;
    inflight = null;
    deps.dispatch({ type: "settle", id, outcome });
    if (outcome.status === "unavailable") deps.onUnavailable(pathname);
  }

  return {
    ask(turns, question) {
      const q = question.trim();
      if (q === "" || isQuestionTooLong(q) || waiting(turns)) return false;
      next += 1;
      const action: AskAction = { type: "ask", id: `turn-${next}`, question: q };
      deps.dispatch(action);
      void run(askReducer(turns.slice(), action), action.id);
      return true;
    },
    retry(turns, id) {
      if (waiting(turns)) return false;
      const action: AskAction = { type: "retry", id };
      const after = askReducer(turns.slice(), action);
      if (after.every((x, i) => x === turns[i])) return false;
      deps.dispatch(action);
      void run(after, id);
      return true;
    },
    startOver() {
      inflight?.abort();
      inflight = null;
      deps.dispatch({ type: "reset" });
    },
    dispose() {
      inflight?.abort();
      inflight = null;
    },
  };
}

/**
 * After a 404 on this page: the trigger is hidden (kept while the sheet is open, so it is not pulled out from under
 * an open dialog) and the shortcut is off, until the person moves to another page. The palette's entry still opens
 * the panel, which then says it is not available here.
 */
export function askSessionView(o: { unavailableOn: string | null; pathname: string; open: boolean }) {
  const blocked = o.unavailableOn === o.pathname;
  return { blocked, showTrigger: !blocked || o.open, shortcutOn: !blocked };
}

type Focusable = { focus: () => void; getClientRects: () => { length: number } };

/**
 * Where focus goes when the sheet closes. Radix returns it to the trigger; but below `lg` the trigger is not
 * displayed (the panel was opened from the palette or the shortcut), and after a 404 it is not mounted, and focus
 * would drop to the document. Then: the palette's displayed trigger. Null means "let Radix return it to the trigger".
 */
export function askCloseFocusTarget(trigger: Focusable | null, paletteTriggers: readonly Focusable[]): Focusable | null {
  if (trigger && trigger.getClientRects().length > 0) return null;
  return paletteTriggers.find((el) => el.getClientRects().length > 0) ?? null;
}

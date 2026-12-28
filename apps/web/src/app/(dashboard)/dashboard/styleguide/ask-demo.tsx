"use client";

import { ASK_LABEL, AskComposer, AskConversation, AskFloatingTrigger, AskTrigger } from "@/components/ask/ask-conversation";
import type { AskTurn } from "@/components/ask/ask-model";
import { makeTr, type Tr } from "@/lib/record/copy";
import { pseudoLocale } from "@/lib/i18n/pseudo-locale";

/**
 * The Ask panel (Ask panel PR 2) in its states (plus, fix round 1, "not available", the too-long composer and the
 * topbar trigger with its hint), in English, Spanish and the QA pseudo-locale (+35% length).
 * Each state sits in a Sheet-styled frame, not an open Sheet (an open one would cover this page; record-demo.tsx's
 * drawer does the same). The real AskConversation and AskComposer draw them; the handlers do nothing. The answer
 * text is a specimen of what the server sends (plain text, line breaks kept), never something the panel writes.
 */
const DEMO = "/dashboard/accounts/demo";
const ANSWER = {
  en: "You have 3 jobs today.\nFirst at 9:00 with Ana García in Pharr, then 1:30 and 4:00.",
  es: "Hoy tiene 3 trabajos.\nEl primero a las 9:00 con Ana García en Pharr, luego a la 1:30 y a las 4:00.",
} as const;
const COLUMNS = [
  { key: "en", locale: "en" as const, pseudo: false },
  { key: "es", locale: "es" as const, pseudo: false },
  { key: "pseudo", locale: "en" as const, pseudo: true },
];
const STATES = ["empty", "waiting", "answer", "refused", "failed", "unavailable", "tooLong"] as const;
/** A question over the 2,000-character limit, for the composer's refusal in words. */
const TOO_LONG = "x".repeat(2001);
const noop = () => {};

function turnsFor(state: (typeof STATES)[number], tr: Tr, answer: string): AskTurn[] {
  const question = tr.text("ask.panel.example.day");
  switch (state) {
    case "empty": return [];
    case "waiting": return [{ id: "1", question, status: "waiting" }];
    case "answer": return [{
      id: "1", question, status: "answer", text: answer,
      links: [
        { href: `${DEMO}/calendar`, label: tr.text("ask.link.calendar") },
        { href: `${DEMO}/contacts/demo`, label: tr.text("ask.link.contact", { name: "Ana García" }) },
      ],
    }];
    case "refused": return [{ id: "1", question, status: "refused", text: tr.text("ask.refused.allowance") }];
    case "failed": return [{ id: "1", question, status: "failed", text: null, network: false }];
    case "unavailable": return [{ id: "1", question, status: "unavailable" }];
    case "tooLong": return [];
  }
}

export function AskDemo() {
  return (
    <div className="grid w-full gap-6 lg:grid-cols-3">
      {COLUMNS.map(({ key, locale, pseudo }) => {
        const tr = makeTr(locale, pseudo);
        const answer = pseudo ? pseudoLocale(ANSWER.en) : ANSWER[locale];
        return (
          <div key={key} data-sg-ask-column={key} lang={locale} className="flex min-w-0 flex-col gap-4">
            <p className={ASK_LABEL}>{key}</p>
            {/* The topbar's trigger with its word and its shortcut hint (in the topbar: from xl; icon only at lg).
                Wraps: two pseudo-locale triggers side by side are wider than a phone (phone-width.spec.ts). */}
            <div data-sg-ask-trigger className="flex flex-wrap items-center gap-2">
              <AskTrigger tr={tr} isMac={false} responsive={false} />
              <AskTrigger tr={tr} isMac responsive={false} />
              {/* The phone and tablet button, drawn in place (in the app it floats at the bottom right below lg). */}
              <AskFloatingTrigger tr={tr} floating={false} />
            </div>
            {STATES.map((state) => {
              const turns = turnsFor(state, tr, answer);
              return (
                <div key={state} data-sg-ask={state} className="flex w-full max-w-md flex-col overflow-hidden rounded-[var(--radius-card)] border border-[var(--line-strong)] glass-overlay">
                  <div className="flex flex-col gap-1.5 border-b border-[var(--line)] p-4">
                    <p className="font-semibold text-foreground">{tr.text("ask.panel.title")}</p>
                    <p className={ASK_LABEL}>{tr.text("ask.panel.generated")}</p>
                  </div>
                  {state === "tooLong" ? null : (
                    <div className="p-4">
                      <AskConversation turns={turns} tr={tr} customerInView={false} busy={state === "waiting"} onSend={noop} onRetry={noop} />
                    </div>
                  )}
                  {state === "empty" || state === "answer" || state === "tooLong" ? (
                    <AskComposer
                      tr={tr} value={state === "tooLong" ? TOO_LONG : ""} onChange={noop} onSubmit={noop} busy={false} blocked={false}
                      canStartOver={turns.length > 0} onStartOver={noop}
                    />
                  ) : null}
                </div>
              );
            })}
          </div>
        );
      })}
    </div>
  );
}

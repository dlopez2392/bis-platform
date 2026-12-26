"use client";

import { AskComposer, AskConversation } from "@/components/ask/ask-conversation";
import type { AskTurn } from "@/components/ask/ask-model";
import { makeTr, type Tr } from "@/lib/record/copy";
import { pseudoLocale } from "@/lib/i18n/pseudo-locale";

/**
 * The Ask panel (Ask panel PR 2) in its five states, in English, Spanish and the QA pseudo-locale (+35% length).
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
const STATES = ["empty", "waiting", "answer", "refused", "failed"] as const;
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
    case "failed": return [{ id: "1", question, status: "failed", text: null }];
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
            <p className="font-mono text-[10px] font-medium uppercase tracking-[0.14em] text-[var(--text-3)]">{key}</p>
            {STATES.map((state) => {
              const turns = turnsFor(state, tr, answer);
              return (
                <div key={state} data-sg-ask={state} className="flex w-full max-w-md flex-col overflow-hidden rounded-[var(--radius-card)] border border-[var(--line-strong)] glass-overlay">
                  <p className="border-b border-[var(--line)] p-4 font-semibold text-foreground">{tr.text("ask.panel.title")}</p>
                  <div className="p-4">
                    <AskConversation turns={turns} tr={tr} customerInView={false} busy={state === "waiting"} onSend={noop} onRetry={noop} />
                  </div>
                  {state === "empty" || state === "answer" ? (
                    <AskComposer
                      tr={tr} value="" onChange={noop} onSubmit={noop} busy={false} blocked={false}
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

// apps/web/src/lib/ask/links.ts
// The Ask panel's link buttons. The SERVER builds them from what the tools returned after a turn; the model never
// writes a URL, so it cannot send a person anywhere a tool did not just read. Only a call that ran and answered
// ok counts. The same page twice is one button, first seen first, at most ASK_LINKS_MAX.
import type { ToolLoopCall } from "@/lib/ai/tool-loop";
import { t } from "@/lib/i18n/t";
import { m } from "@/lib/messages";
import type { Locale } from "@/lib/i18n/locale";

export type AskLink = { kind: "calendar" | "calls" | "todo" | "contact"; href: string; label: string };
export const ASK_LINKS_MAX = 4;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** One customer a tool named: an id and, when it has one, a name. Anything else is not a customer. */
function customerOf(v: unknown): { id: string; name: string | null } | null {
  if (!isObject(v) || typeof v.id !== "string" || v.id === "") return null;
  return { id: v.id, name: typeof v.name === "string" && v.name.trim() !== "" ? v.name : null };
}

export function linksFor(accountId: string, locale: Locale, calls: readonly ToolLoopCall[]): AskLink[] {
  const base = `/dashboard/accounts/${accountId}`;
  const out: AskLink[] = [];
  const seen = new Set<string>();
  const add = (link: AskLink) => {
    if (out.length >= ASK_LINKS_MAX || seen.has(link.href)) return;
    seen.add(link.href);
    out.push(link);
  };
  const contact = (c: { id: string; name: string | null }) => add({
    kind: "contact", href: `${base}/contacts/${c.id}`,
    label: c.name ? t(m, "ask.link.contact", locale, { name: c.name }) : t(m, "ask.link.contactUnnamed", locale),
  });
  for (const call of calls) {
    if (!call.ran || !isObject(call.result) || call.result.ok !== true) continue;
    switch (call.name) {
      case "appointments": add({ kind: "calendar", href: `${base}/calendar`, label: t(m, "ask.link.calendar", locale) }); break;
      case "calls_and_messages": add({ kind: "calls", href: `${base}/calls`, label: t(m, "ask.link.calls", locale) }); break;
      case "needs_attention": add({ kind: "todo", href: `${base}/tasks`, label: t(m, "ask.link.todo", locale) }); break;
      case "lookup_customer": {
        if (!Array.isArray(call.result.matches)) break;
        for (const match of call.result.matches) { const c = customerOf(match); if (c) contact(c); }
        break;
      }
      case "customer_details": { const c = customerOf(call.result); if (c) contact(c); break; }
    }
  }
  return out;
}

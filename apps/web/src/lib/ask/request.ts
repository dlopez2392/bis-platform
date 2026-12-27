// apps/web/src/lib/ask/request.ts
// The Ask panel's request body, checked before anything else happens. The browser is not trusted: the roles, the
// sizes and the order are all re-checked here, and anything that does not fit is null (the route answers 400).
import { isUuid } from "@/lib/assign/action-guards";

export const ASK_MAX_MESSAGES = 12;
export const ASK_MAX_MESSAGE_CHARS = 2000;
export const ASK_MAX_TOTAL_CHARS = 8000;
const PATHNAME_MAX = 300;

export type AskRequest = {
  messages: { role: "user" | "assistant"; content: string }[];
  pathname: string | null;
  contactId: string | null;
};

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** The checked request, or null for a body that does not fit (a 400). Contents are trimmed; nothing else is rewritten. */
export function parseAskBody(raw: unknown): AskRequest | null {
  if (!isObject(raw)) return null;
  const { messages, pathname, contactId } = raw;
  if (!Array.isArray(messages) || messages.length < 1 || messages.length > ASK_MAX_MESSAGES) return null;

  const out: AskRequest["messages"] = [];
  let total = 0;
  for (const item of messages) {
    if (!isObject(item) || (item.role !== "user" && item.role !== "assistant") || typeof item.content !== "string") return null;
    const content = item.content.trim();
    if (content.length < 1 || content.length > ASK_MAX_MESSAGE_CHARS) return null;
    total += content.length;
    out.push({ role: item.role, content });
  }
  if (total > ASK_MAX_TOTAL_CHARS) return null;
  if (out[out.length - 1]!.role !== "user") return null;

  if (pathname !== undefined && pathname !== null && (typeof pathname !== "string" || pathname.length > PATHNAME_MAX)) return null;
  if (contactId !== undefined && contactId !== null && !isUuid(contactId)) return null;

  return { messages: out, pathname: typeof pathname === "string" ? pathname : null, contactId: typeof contactId === "string" ? contactId : null };
}

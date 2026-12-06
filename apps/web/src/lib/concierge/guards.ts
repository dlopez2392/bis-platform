/**
 * The concierge's own limits, deliberately NOT lib/forms/guards.ts's.
 *
 * Every existing limiter in this repo assumes one POST is one interaction:
 * RATE_LIMIT_MAX 5 per RATE_LIMIT_WINDOW_MS 600s. A real conversation is ten
 * turns in four minutes and would be cut off at turn five; raising that
 * constant to fit a conversation would stop it working as a flood guard for
 * the public form and the booking page, which share it. So these are two
 * limits doing two different jobs, in two files.
 */

/** Turns per conversation, full stop. Generous enough for a real back and
 *  forth, small enough that one visitor cannot bill without bound. */
export const CONCIERGE_MAX_TURNS = 24;

/** How many conversations one visitor may START in the window. Counted on
 *  turn 1 only — turns inside a conversation are governed by the cap above. */
export const CONCIERGE_MAX_CONVERSATIONS_PER_IP = 3;
export const CONCIERGE_IP_WINDOW_MS = 600_000;

/** The per-tenant ceiling, so one client's public page cannot spend alone.
 *  Named rather than inlined, because both windows are tuning knobs and a
 *  bare 86_400_000 hides one of them. */
export const CONCIERGE_MAX_CONVERSATIONS_PER_ACCOUNT_PER_DAY = 300;
export const CONCIERGE_ACCOUNT_WINDOW_MS = 86_400_000;

/** One visitor message. Longer is truncated by the route, never rejected —
 *  a visitor who pasted a long question should get an answer, not an error. */
export const CONCIERGE_MAX_MESSAGE_CHARS = 2_000;

/**
 * Caps the model's OWN completion (I2, whole-branch review). Nothing bounded
 * this before, and every reply is replayed back into the transcript on every
 * later turn, so an uncapped reply's length is paid again as input on each of
 * up to CONCIERGE_MAX_TURNS (24) later calls (on gpt-4o-mini's 16,384-token
 * output limit, the model when this was written, roughly 4.4M input tokens
 * across one conversation instead of ~140k). `proposals/generate.ts` already
 * answered this question for its own OpenAI call (a 2000 cap, and its own
 * comment on why); 500 suits a
 * receptionist's reply — a few sentences plus a possible tool call — where
 * 2000 suits a JSON proposal list.
 *
 * Calls per conversation (D-047): a turn whose completion calls capture_lead
 * makes a SECOND call, which hears the capture's result and writes the
 * reply. Normally that is one turn per conversation (the lead is filed once),
 * but a model that calls the tool on every turn makes up to
 * 2 * CONCIERGE_MAX_TURNS = 48 calls. Still bounded: each follow-up carries
 * the same transcript plus one tool exchange, is capped by this same
 * cap, and is skipped when the invocation is near `maxDuration`.
 *
 * The web_chat task's row (lib/ai/tasks.ts) sends this cap, under the field its model takes (gpt-6-luna:
 * max_completion_tokens; its gpt-4o-mini fallback: max_tokens). The model itself
 * (SD6) is that row's too: the turn route and the corpus runner both read it, so the corpus always plays the
 * model the chat really uses.
 */
export const CONCIERGE_MAX_REPLY_TOKENS = 500;

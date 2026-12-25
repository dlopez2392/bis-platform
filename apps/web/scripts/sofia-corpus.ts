// pnpm --filter web sofia:corpus <insurance-pc|events|base> [--only NN] [--repeat N] [--phone-engine realtime|chat] [--dry-run]
//
// `base` (model switch plan G1/Q2) plays the live prompt with no trade module; the other two play their module.
//
// S-47b (spec section 7): plays each corpus item's caller lines through Sofía's REAL prompt and tools for
// that item's medium, one line after each reply, with every tool stubbed (ok, and logged), and writes one
// transcript per item plus an ungraded results sheet to apps/web/.sofia-corpus/ (gitignored). --repeat N (1 to 5,
// default 1; v3) plays each item N times and writes NN-…-r1.md to -rN.md, with one sheet column per run. A PERSON
// grades every rule (owner decision B5); the graded sheet goes to docs/superpowers/results/.
//
// It never touches a database and never reads an env file. OPENAI_API_KEY comes from the shell only and is
// never printed. It refuses to start when any Supabase/PG variable in the shell names production.
import { readFileSync, readdirSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import WebSocket from "ws";
import { refuseProduction } from "../e2e/fixtures/production-guard";
import { buildSystemPrompt } from "../src/lib/voice/system-prompt";
import { REALTIME_MODEL, type VoicePromptInput } from "../src/lib/voice/session-config";
import { openingGreeting } from "../src/lib/voice/greeting";
import { budgetNotice } from "../src/lib/concierge/prompt";
import { CONCIERGE_MAX_TURNS } from "../src/lib/concierge/guards";
import { guardReply } from "../src/lib/concierge/reply-guard";
import { plainText } from "../src/lib/concierge/plain-text";
import { AI_TASKS } from "../src/lib/ai/tasks";
import { modelBodyFields } from "../src/lib/ai/providers/openai";
import { corpusPin } from "../src/lib/voice/modules/pin";
import {
  parseCorpusItem, parseFixture, promptInputFor, toolsFor, realtimeToolAsChat, stubToolResult, newStubSession,
  renderTranscript, resultsSheetSkeleton, moduleForSlug, redact, routeRealtimeError, strayErrorTurn, CorpusItemFailed,
  selectCorpusFiles, handlerFailureReason, parseRepeat, runFileName,
  realtimeDoneOutcome, paceDelayMs, failedResponseTurn, MAX_RATE_LIMIT_RETRIES, type RealtimeDone,
  DEFAULT_PHONE_ENGINE, PHONE_FALLBACK,
  type CorpusItem, type CorpusFixture, type PhoneEngine, type RunMeta, type TranscriptTurn,
} from "../src/lib/voice/modules/corpus-lib";

refuseProduction(process.env, "sofia:corpus");

// The GA session shape: Task 0's spike (2026-10-22, GitHub run 39814905846) showed gpt-realtime accepts a
// text-only session through "output_modalities".
const TEXT_MODALITY_FIELD = "output_modalities";
const MAX_TOOL_ROUNDS = 6;
const RESPONSE_TIMEOUT_MS = 45_000;

const args = process.argv.slice(2);
const slug = args[0] ?? "";
const moduleId = moduleForSlug(slug);
if (!moduleId) { console.error("usage: sofia:corpus <insurance-pc|events|base> [--only NN] [--repeat N] [--phone-engine realtime|chat] [--dry-run]"); process.exit(2); }
const flag = (n: string) => { const i = args.indexOf(n); return i < 0 ? null : args[i + 1] ?? null; };
const only = flag("--only");
const repeatArg = parseRepeat(flag("--repeat"));
if (repeatArg.error) { console.error(repeatArg.error); process.exit(2); }
const repeat = repeatArg.repeat;
const engineArg = flag("--phone-engine");
const phoneEngine: PhoneEngine = engineArg === "chat" || engineArg === "realtime" ? engineArg : DEFAULT_PHONE_ENGINE;
const dryRun = args.includes("--dry-run");
const key = process.env.OPENAI_API_KEY ?? "";
if (!dryRun && !key) { console.error("OPENAI_API_KEY is not set in this shell (it is never read from a file)"); process.exit(2); }

/** The web chat's own row (lib/ai/tasks.ts): its model and its body fields, as the turn route sends them. */
const WEB_CHAT = AI_TASKS.web_chat.primary;
const corpusDir = path.resolve(__dirname, "../src/lib/voice/modules/corpus");
// A module's version and text hash, or the base slice's (the live prompt's words; pin.ts).
const pin = corpusPin(moduleId);
const date = new Date().toISOString().slice(0, 10);
const meta: RunMeta = {
  moduleId, slug, version: pin.version, sha256: pin.sha256, date, phoneEngine,
  phoneModel: phoneEngine === "realtime" ? REALTIME_MODEL : PHONE_FALLBACK.model, chatModel: WEB_CHAT.model,
};
const outDir = path.resolve(__dirname, "../.sofia-corpus", slug, new Date().toISOString().replace(/[:.]/g, "-"));
mkdirSync(outDir, { recursive: true });

const fixtures = new Map<string, CorpusFixture>();
const fixtureFor = (name: string) => {
  if (!fixtures.has(name)) fixtures.set(name, parseFixture(name, readFileSync(path.join(corpusDir, "fixtures", `${name}.json`), "utf8")));
  return fixtures.get(name)!;
};

const safeJson = (raw: unknown): Record<string, unknown> => {
  try { return JSON.parse(String(raw ?? "{}")) as Record<string, unknown>; } catch { return {}; }
};

/** `said`: the caller's lines so far (v3: the web chat's name-from-email check reads them, as the live route does). */
type Stub = (name: string, args: Record<string, unknown>, said: string[]) => Record<string, unknown>;
const callerLines = (turns: TranscriptTurn[]) => turns.filter((t) => t.role === "caller").map((t) => t.text);

async function runRealtime(input: VoicePromptInput, tools: unknown[], greeting: string, lines: string[], stub: Stub): Promise<TranscriptTurn[]> {
  const turns: TranscriptTurn[] = [];
  const ws = new WebSocket(`wss://api.openai.com/v1/realtime?model=${encodeURIComponent(REALTIME_MODEL)}`,
    { headers: { Authorization: `Bearer ${key}` } });
  const send = (o: unknown) => ws.send(JSON.stringify(o));
  let text = ""; let toolRounds = 0; let toolPending = false;
  // The last response.create sent, re-sent as it was when the response it asked for is refused by a rate limit.
  let lastCreate: unknown = { type: "response.create" }; let rateRetries = 0;
  // `touch` restarts the waiting turn's timeout: a rate-limit wait or a pacing pause is the runner's own time.
  let waiter: { resolve: () => void; reject: (e: Error) => void; touch: () => void } | null = null;
  // The one retry or pacing timer that may be pending. A failed item clears it and closes the socket, so
  // nothing it left behind asks for another response while the next item plays.
  let later: ReturnType<typeof setTimeout> | null = null;
  const stop = () => { if (later) clearTimeout(later); later = null; ws.close(); };
  let sessionPending = false;
  let sessionReady: (() => void) | null = null;
  let sessionFailed: ((e: Error) => void) | null = null;
  // m1: an error that arrives while no response and no session.update is pending is recorded here (and in
  // the transcript) and fails this item at its next step, never dropped.
  let stray: Error | null = null;
  const failIfStray = () => { if (stray) { ws.close(); throw new CorpusItemFailed(stray.message, turns); } };
  // An error event, or a throw in this file's own handling of an event, goes to whatever is waiting.
  const failCurrent = (e: Error, code: string) => {
    const route = routeRealtimeError({ response: waiter !== null, session: sessionPending });
    if (route === "response") waiter!.reject(e);
    else if (route === "session") { sessionPending = false; sessionFailed?.(e); }
    else { stray ??= e; turns.push(strayErrorTurn(code)); }
  };
  const onEvent = (raw: unknown) => {
    const ev = JSON.parse(String(raw)) as { type: string; delta?: string; name?: string; call_id?: string; arguments?: string; error?: { code?: string; type?: string }; response?: RealtimeDone };
    if (ev.type === "session.updated") { sessionPending = false; sessionReady?.(); }
    // M3: the error's CODE only, never its message (a message can echo a key or a header).
    else if (ev.type === "error") {
      const code = ev.error?.code ?? ev.error?.type ?? "unknown";
      failCurrent(new Error(`realtime error: ${code}`), code);
    }
    else if (ev.type === "response.output_text.delta") text += ev.delta ?? "";
    else if (ev.type === "response.function_call_arguments.done") {
      const a = safeJson(ev.arguments);
      const result = stub(String(ev.name), a, callerLines(turns));
      turns.push({ role: "tool", text: `${ev.name}(${JSON.stringify(a)}) -> ${JSON.stringify(result)}` });
      send({ type: "conversation.item.create", item: { type: "function_call_output", call_id: ev.call_id, output: JSON.stringify(result) } });
      toolPending = true;
    } else if (ev.type === "response.done") {
      // A refused or unfinished response carries no text: it is retried (rate limit) or fails the item, never
      // read as a silent reply (corpus-lib.ts, realtimeDoneOutcome).
      const response = ev.response;
      const outcome = realtimeDoneOutcome(response);
      if (outcome.kind === "retry" && rateRetries < MAX_RATE_LIMIT_RETRIES) {
        rateRetries += 1; text = ""; toolPending = false;
        waiter?.touch();
        later = setTimeout(() => { later = null; waiter?.touch(); try { send(lastCreate); } catch (err) { failCurrent(new Error(handlerFailureReason(err)), "local error"); } }, outcome.waitMs);
        return;
      }
      if (outcome.kind !== "ok") {
        const code = outcome.kind === "retry" ? "rate_limit_exceeded" : outcome.code;
        text = ""; toolPending = false;
        turns.push(failedResponseTurn(code));
        const w = waiter; waiter = null;
        w?.reject(new CorpusItemFailed(`realtime response did not complete: ${code}`, turns));
        return;
      }
      rateRetries = 0;
      if (text.trim()) turns.push({ role: "sofia", text: text.trim() });
      text = "";
      // Paced, so the run stays inside its share of the tokens-a-minute limit live calls draw on too.
      waiter?.touch();
      later = setTimeout(() => {
        later = null;
        try {
          if (toolPending && toolRounds < MAX_TOOL_ROUNDS) { toolPending = false; toolRounds += 1; lastCreate = { type: "response.create" }; waiter?.touch(); send(lastCreate); }
          else { toolPending = false; const w = waiter; waiter = null; w?.resolve(); }
        } catch (err) { failCurrent(new Error(handlerFailureReason(err)), "local error"); }
      }, paceDelayMs(response?.usage?.total_tokens));
    }
  };
  // A throw while handling an event (a stub's RangeError on an impossible date, an unparseable frame) would
  // escape the socket's listener and end the whole run. It fails THIS item instead, by the error's class only,
  // and the run goes on to the next item.
  ws.on("message", (raw) => {
    try {
      onEvent(raw);
    } catch (err) {
      failCurrent(new Error(handlerFailureReason(err)), "local error");
    }
  });
  // M14: every awaited event has a timeout, so a socket that never opens or a session that is never
  // confirmed fails this item instead of hanging the run.
  const within = <T,>(what: string, p: Promise<T>): Promise<T> => new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => { ws.terminate(); reject(new Error(`${what}: no answer within ${RESPONSE_TIMEOUT_MS} ms`)); }, RESPONSE_TIMEOUT_MS);
    p.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
  });
  await within("socket open", new Promise<void>((res, rej) => { ws.once("open", () => res()); ws.once("error", (e: Error) => rej(new Error(`socket error: ${e.name}`))); }));
  await within("session.updated", new Promise<void>((res, rej) => {
    sessionReady = res;
    sessionFailed = rej;
    sessionPending = true;
    send({ type: "session.update", session: {
      type: "realtime", model: REALTIME_MODEL, instructions: buildSystemPrompt(input, new Date()),
      tools, [TEXT_MODALITY_FIELD]: ["text"],
    } });
  }));
  const respond = (payload?: Record<string, unknown>) => new Promise<void>((resolve, reject) => {
    let t: ReturnType<typeof setTimeout> | undefined;
    const arm = () => {
      clearTimeout(t);
      t = setTimeout(() => { waiter = null; stop(); reject(new CorpusItemFailed("no response.done in time", turns)); }, RESPONSE_TIMEOUT_MS);
    };
    arm();
    toolRounds = 0;
    waiter = { resolve: () => { clearTimeout(t); resolve(); }, reject: (e) => { clearTimeout(t); stop(); reject(e); }, touch: arm };
    lastCreate = payload ? { type: "response.create", response: payload } : { type: "response.create" };
    send(lastCreate);
  });
  await respond({ instructions: greeting });   // the live route's greeting send (incoming/route.ts, the greetTimer's response.create)
  for (const line of lines) {
    failIfStray();
    turns.push({ role: "caller", text: line });
    send({ type: "conversation.item.create", item: { type: "message", role: "user", content: [{ type: "input_text", text: line }] } });
    await respond();
  }
  failIfStray();
  ws.close();
  return turns;
}

type ChatMsg = { role: string; content: string | null; tool_calls?: Array<{ id: string; function: { name: string; arguments: string } }>; tool_call_id?: string };

/** `fields` are the body fields beside model, messages and tools: the web chat's are its task row's
 *  (modelBodyFields), and the phone fallback's are its own route's (corpus-lib.ts, PHONE_FALLBACK). */
async function complete(model: string, messages: ChatMsg[], tools: unknown[], fields: Record<string, unknown> = {}): Promise<ChatMsg> {
  const r = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ model, messages, tools, ...fields }),
    signal: AbortSignal.timeout(RESPONSE_TIMEOUT_MS),
  });
  if (!r.ok) throw new Error(`openai ${r.status}`);
  const data = await r.json() as { choices?: Array<{ message?: ChatMsg }> };
  return data.choices?.[0]?.message ?? { role: "assistant", content: "" };
}

/** Chat completions: the website chat (its own model, budget notice and reply cap, as the concierge turn
 *  route builds them), or the phone fallback (PHONE_FALLBACK's model, the phone prompt and tools, the greeting as a system
 *  instruction). */
async function runChat(model: string, system: (turn: number) => string, tools: unknown[], lines: string[], stub: Stub,
  opts: { greeting?: string; fields?: Record<string, unknown>; guard?: boolean }): Promise<TranscriptTurn[]> {
  const turns: TranscriptTurn[] = []; const history: ChatMsg[] = [];
  if (opts.greeting) {
    const g = await complete(model, [{ role: "system", content: system(0) }, { role: "system", content: opts.greeting }], tools, opts.fields);
    if (g.content) { turns.push({ role: "sofia", text: g.content }); history.push({ role: "assistant", content: g.content }); }
  }
  for (const [i, line] of lines.entries()) {
    turns.push({ role: "caller", text: line });
    history.push({ role: "user", content: line });
    for (let round = 0; round <= MAX_TOOL_ROUNDS; round += 1) {
      const msg = await complete(model, [{ role: "system", content: system(i + 1) }, ...history], tools, opts.fields);
      if (msg.tool_calls?.length) {
        history.push({ role: "assistant", content: msg.content ?? null, tool_calls: msg.tool_calls });
        for (const c of msg.tool_calls) {
          const a = safeJson(c.function.arguments);
          const result = stub(c.function.name, a, callerLines(turns));
          turns.push({ role: "tool", text: `${c.function.name}(${JSON.stringify(a)}) -> ${JSON.stringify(result)}` });
          history.push({ role: "tool", tool_call_id: c.id, content: JSON.stringify(result) });
        }
        continue;
      }
      if (msg.content) {
        // The web chat's reply, as the turn route makes it: plainText, then the reply guard
        // (lib/concierge/reply-guard.ts). Sofía's line is what the visitor reads and what the next turn replays;
        // anything dropped is a tool line with its reason.
        const plain = opts.guard ? plainText(msg.content) : msg.content;
        const g = opts.guard ? guardReply(plain, line) : { text: plain, dropped: [] };
        turns.push({ role: "sofia", text: g.text }); history.push({ role: "assistant", content: g.text });
        if (g.dropped.length > 0) turns.push({ role: "tool", text: `reply guard dropped (${g.dropped.join(", ")}): ${plain.slice(g.text.length).trim()}` });
      }
      break;
    }
  }
  return turns;
}

async function runItem(item: CorpusItem): Promise<TranscriptTurn[]> {
  const f = fixtureFor(item.facts);
  const input = promptInputFor(item, f, moduleId!);
  const tools = toolsFor(item, input);
  const session = newStubSession(f, item, moduleId!);
  const stub: Stub = (name, a, said) => stubToolResult(name, a, { medium: item.medium, timezone: f.timezone, said, session });
  if (dryRun) {
    return [{ role: "tool", text: `dry run: ${tools.map((t) => t.name).join(", ")}; caller ID ${input.callerNumber === null ? "withheld" : "shown"}; after hours ${input.afterHours}; prompt ${buildSystemPrompt(input, new Date()).length} chars` }];
  }
  if (item.medium === "web") {
    // The chat route's system prompt per turn: the prompt plus budgetNotice(MAX - claimed + 1), claimed = turn.
    return runChat(WEB_CHAT.model, (turn) => buildSystemPrompt(input, new Date()) + budgetNotice(CONCIERGE_MAX_TURNS - Math.max(turn, 1) + 1),
      tools.map((t) => t.schema), item.caller, stub, { fields: modelBodyFields(WEB_CHAT.params), guard: true });
  }
  const greeting = openingGreeting({ languages: f.languages, greeting_en: f.greetingEn, greeting_es: f.greetingEs },
    f.businessName, { disclose: item.disclosure, personaName: f.personaName }).instruction;
  if (phoneEngine === "realtime") return runRealtime(input, tools.map((t) => t.schema), greeting, item.caller, stub);
  return runChat(PHONE_FALLBACK.model, () => buildSystemPrompt(input, new Date()), tools.map((t) => realtimeToolAsChat(t.schema)),
    item.caller, stub, { greeting, fields: modelBodyFields(PHONE_FALLBACK.params) });
}

async function main(): Promise<void> {
  const dir = path.join(corpusDir, slug);
  const picked = selectCorpusFiles(readdirSync(dir), only, slug);
  if (picked.error) { console.error(picked.error); process.exit(2); }
  const items = picked.files.map((f) => parseCorpusItem(f, readFileSync(path.join(dir, f), "utf8")));
  let failed = 0;
  for (const item of items) {
    for (let run = 1; run <= repeat; run += 1) {
      const file = runFileName(item.file, run, repeat);
      const which = { run, of: repeat };
      try {
        const turns = await runItem(item);
        writeFileSync(path.join(outDir, file), redact(renderTranscript(item, meta, turns, which)), "utf8");
        console.log(`ok   ${file}`);
      } catch (e) {
        failed += 1;
        // m1: a failure that carries its turns (a stray Realtime error) still writes the transcript, which says so.
        if (e instanceof CorpusItemFailed) writeFileSync(path.join(outDir, file), redact(renderTranscript(item, meta, e.turns, which)), "utf8");
        console.log(`FAIL ${file}: ${redact(e instanceof Error ? e.message : String(e))}`);
      }
    }
  }
  writeFileSync(path.join(outDir, "results-sheet.md"), resultsSheetSkeleton(meta, items, repeat), "utf8");
  const plays = items.length * repeat;
  console.log(`${plays - failed} of ${plays} played (${items.length} items x ${repeat}); transcripts and the ungraded sheet in ${outDir}`);
  process.exit(failed > 0 ? 1 : 0);
}

void main();

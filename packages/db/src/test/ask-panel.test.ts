import { describe, it, expect } from "vitest";
import { Client } from "pg";
import type { SupabaseClient } from "@supabase/supabase-js";
import "dotenv/config";
import { withRollback, actAs, actAsMember } from "./db";
import { withTestAccount } from "./fixtures";
import { AI_FEATURES } from "../ai-gateway";
import { claimAskTurn, ASK_TURNS_PER_10_MIN, ASK_TURNS_PER_DAY, DEFAULT_ASK_BUDGET_CENTS, type AskClaim } from "../ask-panel";

/**
 * The Ask panel's ledger feature, allowance and per-person limit (migration ask_panel).
 *
 * RED BEFORE APPLY: every case that touches the database (no 'ask_panel' in ai_ledger_feature_check, no ask_ columns,
 * no ask_turns, no ask_turn_claim), and the file as a whole until ../ask-panel exists.
 * GREEN AFTER APPLY: all of them. The withTestAccount case needs PostgREST (CI verify-db's own stack); the
 * concurrency case runs only against a database on this machine (the replica, CI's stack), because it commits.
 */
const RUN = Math.random().toString(36).slice(2, 10);
const ORG = `org_ask_${RUN}`;
const AGENCY = { app_role: "agency_admin", sub: `u_ask_agency_${RUN}` };
const MONTH = "2026-12";
const DAY = "2026-12-26";
const SIX: AskClaim[] = ["ok", "global_off", "account_off", "over_allowance", "rate_short", "rate_day"];

async function attempt(c: Client, sql: string, args: unknown[] = []) {
  await c.query("savepoint s");
  try {
    const r = await c.query(sql, args);
    await c.query("release savepoint s");
    return r;
  } catch (e) {
    await c.query("rollback to savepoint s");
    throw e;
  }
}

async function seed(c: Client, org = ORG): Promise<string> {
  const { rows: [agency] } = await c.query<{ id: string }>("select id from agencies limit 1");
  const { rows: [a] } = await c.query<{ id: string }>(
    "insert into accounts (agency_id, clerk_org_id, name, client_access_enabled) values ($1,$2,'Ask Co',true) returning id", [agency!.id, org]);
  return a!.id;
}

type Rec = { feature: string; cost: number; month: string; day: string; outcome: string };
const record = (c: Client, acct: string, o: Partial<Rec> = {}) => {
  const v: Rec = { feature: "call_summary", cost: 27, month: MONTH, day: DAY, outcome: "ok", ...o };
  return c.query("select public.ai_ledger_record($1, $2, 'gpt-4o-mini', 100, 20, $3, $4, 5, $5, $6)",
    [acct, v.feature, v.cost, v.outcome, v.month, v.day]);
};
const counters = async (c: Client, acct: string) =>
  (await c.query<{ m: string | null; s: string; am: string | null; as: string; d: string | null; t: number }>(
    `select month_key as m, month_spend_microusd::text as s, ask_month_key as am, ask_month_spend_microusd::text as as,
            day_key as d, record_summaries_today as t
       from account_ai_settings where account_id = $1`, [acct])).rows[0];
const gate = async (c: Client, acct: string) =>
  (await c.query<{ r: Record<string, unknown> }>("select public.ai_gate_check($1, $2, $3) as r", [acct, MONTH, DAY])).rows[0]!.r;

const claim = async (c: Client, acct: string, user: string, month = MONTH) =>
  (await c.query<{ r: string }>("select public.ask_turn_claim($1, $2, $3) as r", [acct, user, month])).rows[0]!.r;
const turns = async (c: Client, acct: string, user: string) =>
  (await c.query<{ n: number }>("select count(*)::int as n from ask_turns where account_id = $1 and user_id = $2", [acct, user])).rows[0]!.n;
/** `n` rows for one person, the newest `fromMin` minutes old, one every `stepMin` minutes after that. */
const aged = (c: Client, acct: string, user: string, n: number, fromMin: number, stepMin: number) =>
  c.query(`insert into ask_turns (account_id, user_id, created_at)
           select $1, $2, now() - make_interval(mins => $3 + g * $4) from generate_series(0, $5 - 1) g`,
    [acct, user, fromMin, stepMin, n]);

describe("ask_panel on the ledger", () => {
  it("the ledger admits ask_panel and every AI_FEATURES value, ask_panel last, and still refuses a made-up feature with 23514 (mutations: leave ask_panel out of the check -> FAILS; drop the check -> the made-up insert lands -> FAILS)", () =>
    withRollback(async (c) => {
      expect(AI_FEATURES.at(-1)).toBe("ask_panel");
      const acct = await seed(c);
      for (const f of AI_FEATURES)
        await attempt(c, "insert into ai_ledger (account_id, feature, model, outcome) values ($1, $2, 'gpt-4o-mini', 'ok')", [acct, f]);
      await expect(attempt(c, "insert into ai_ledger (account_id, feature, model, outcome) values ($1, 'ask_chat', 'gpt-4o-mini', 'ok')", [acct]))
        .rejects.toMatchObject({ code: "23514", constraint: "ai_ledger_feature_check" });
    }));

  it("Ask spend moves only the Ask counters, and every other feature's spend only the shared ones (mutations: drop the ask_panel branch -> 7000 lands in month_spend -> FAILS; add Ask cost to month_spend too -> FAILS; set month_key on an Ask insert -> FAILS)", () =>
    withRollback(async (c) => {
      const acct = await seed(c);
      await record(c, acct, { feature: "ask_panel", cost: 7000 });
      expect(await counters(c, acct)).toMatchObject({ m: null, s: "0", am: MONTH, as: "7000" });
      await record(c, acct, { feature: "call_summary", cost: 100 });
      expect(await counters(c, acct)).toMatchObject({ m: MONTH, s: "100", am: MONTH, as: "7000" });
      await record(c, acct, { feature: "ask_panel", cost: 3000 });
      await record(c, acct, { feature: "web_chat", cost: 5 });
      expect(await counters(c, acct)).toMatchObject({ m: MONTH, s: "105", am: MONTH, as: "10000" });
      const { rows } = await c.query<{ f: string; cost: string }>(
        "select feature as f, cost_microusd::text as cost from ai_ledger where account_id = $1 order by cost_microusd", [acct]);
      expect(rows).toEqual([{ f: "web_chat", cost: "5" }, { f: "call_summary", cost: "100" }, { f: "ask_panel", cost: "3000" }, { f: "ask_panel", cost: "7000" }]);
    }));

  it("the Ask month rolls over like the shared one: an older month changes nothing, a newer one resets to its cost (mutations: drop the older-key branch -> 2026-11 rewinds the key -> FAILS; add on a newer month instead of resetting -> 7040 -> FAILS)", () =>
    withRollback(async (c) => {
      const acct = await seed(c);
      await record(c, acct, { feature: "ask_panel", cost: 7000 });
      expect(await counters(c, acct)).toMatchObject({ am: "2026-12", as: "7000" });
      await record(c, acct, { feature: "ask_panel", cost: 9, month: "2026-11", day: "2026-11-30" });
      expect(await counters(c, acct)).toMatchObject({ am: "2026-12", as: "7000" });
      await record(c, acct, { feature: "ask_panel", cost: 40, month: "2027-01", day: "2027-01-02" });
      expect(await counters(c, acct)).toMatchObject({ m: null, s: "0", am: "2027-01", as: "40" });
    }));

  it("an Ask row moves the day and today's record summaries exactly as any other non-summary row does (byte for byte; mutation: count ask_panel toward today, or leave day_key behind on an Ask row -> the two accounts differ -> FAILS)", () =>
    withRollback(async (c) => {
      const viaAsk = await seed(c);
      const viaCall = await seed(c, `${ORG}_b`);
      for (const [acct, f] of [[viaAsk, "ask_panel"], [viaCall, "call_summary"]] as const) {
        await record(c, acct, { feature: "record_summary" });
        await record(c, acct, { feature: f });
        await record(c, acct, { feature: f, day: "2026-12-27" });
        await record(c, acct, { feature: f, day: "2026-12-20" });
      }
      const a = await counters(c, viaAsk);
      const b = await counters(c, viaCall);
      expect({ d: a!.d, t: a!.t }).toEqual({ d: "2026-12-27", t: 0 });
      expect({ d: a!.d, t: a!.t }).toEqual({ d: b!.d, t: b!.t });
    }));

  it("ai_gate_check reads the same shared spend before and after five dollars of Ask spend: Ask can never trip the shared budget (mutation: drop the ask_panel branch -> month_spend jumps by 5000000 -> FAILS)", () =>
    withRollback(async (c) => {
      const acct = await seed(c);
      await record(c, acct, { cost: 27 });
      const before = await gate(c, acct);
      expect(before).toMatchObject({ month_spend_microusd: 27 });
      await record(c, acct, { feature: "ask_panel", cost: 5_000_000 });
      expect(await gate(c, acct)).toEqual(before);
    }));

  it("the Ask columns: budget defaults to DEFAULT_ASK_BUDGET_CENTS and runs 0..100000, a real month only, spend never negative (mutations: default 1000; drop any of the three checks -> FAILS)", () =>
    withRollback(async (c) => {
      const acct = await seed(c);
      await c.query("insert into account_ai_settings (account_id) values ($1)", [acct]);
      const { rows: [d] } = await c.query<{ b: number; am: string | null; as: string }>(
        "select ask_budget_cents as b, ask_month_key as am, ask_month_spend_microusd::text as as from account_ai_settings where account_id = $1", [acct]);
      expect(d).toEqual({ b: DEFAULT_ASK_BUDGET_CENTS, am: null, as: "0" });
      await attempt(c, "update account_ai_settings set ask_budget_cents = 0 where account_id = $1", [acct]);
      await attempt(c, "update account_ai_settings set ask_budget_cents = 100000 where account_id = $1", [acct]);
      for (const [sql, constraint] of [
        ["update account_ai_settings set ask_budget_cents = 100001 where account_id = $1", "account_ai_settings_ask_budget_check"],
        ["update account_ai_settings set ask_budget_cents = -1 where account_id = $1", "account_ai_settings_ask_budget_check"],
        ["update account_ai_settings set ask_month_key = '2026-13' where account_id = $1", "account_ai_settings_ask_month_key_check"],
        ["update account_ai_settings set ask_month_key = '2026-1' where account_id = $1", "account_ai_settings_ask_month_key_check"],
        ["update account_ai_settings set ask_month_spend_microusd = -1 where account_id = $1", "account_ai_settings_ask_spend_check"],
      ] as const) await expect(attempt(c, sql, [acct])).rejects.toMatchObject({ code: "23514", constraint });
    }));
});

describe("ask_turns", () => {
  it("holds who and when, never the question: exactly these four columns (mutation: add `question text` -> FAILS)", () =>
    withRollback(async (c) => {
      const { rows } = await c.query<{ n: string }>(
        "select column_name as n from information_schema.columns where table_schema = 'public' and table_name = 'ask_turns' order by ordinal_position");
      expect(rows.map((r) => r.n)).toEqual(["id", "account_id", "user_id", "created_at"]);
    }));

  it("a person id is 1 to 128 characters (mutation: drop ask_turns_user_id_check -> FAILS)", () =>
    withRollback(async (c) => {
      const acct = await seed(c);
      await attempt(c, "insert into ask_turns (account_id, user_id) values ($1, $2)", [acct, "u".repeat(128)]);
      for (const u of ["", "u".repeat(129)])
        await expect(attempt(c, "insert into ask_turns (account_id, user_id) values ($1, $2)", [acct, u]))
          .rejects.toMatchObject({ code: "23514", constraint: "ask_turns_user_id_check" });
    }));

  it("deleting the account deletes its turns (mutation: drop on delete cascade -> the delete FAILS 23503)", () =>
    withRollback(async (c) => {
      const acct = await seed(c);
      await claim(c, acct, "user_a");
      await c.query("delete from accounts where id = $1", [acct]);
      const { rows: [n] } = await c.query<{ n: number }>("select count(*)::int as n from ask_turns where account_id = $1", [acct]);
      expect(n!.n).toBe(0);
    }));
});

describe("ask_turn_claim: the per-person limit", () => {
  it(`claims 1..${ASK_TURNS_PER_10_MIN} are ok, the next is rate_short and adds no row (mutations: > instead of >= -> the 31st passes; ASK_TURNS_PER_10_MIN out of step with the SQL -> FAILS)`, () =>
    withRollback(async (c) => {
      const acct = await seed(c);
      for (let i = 1; i <= ASK_TURNS_PER_10_MIN; i++) expect([i, await claim(c, acct, "user_a")]).toEqual([i, "ok"]);
      expect(await turns(c, acct, "user_a")).toBe(ASK_TURNS_PER_10_MIN);
      expect(await claim(c, acct, "user_a")).toBe("rate_short");
      expect(await turns(c, acct, "user_a")).toBe(ASK_TURNS_PER_10_MIN);
    }));

  it(`${ASK_TURNS_PER_DAY} turns spread over 23 hours (none in the last 10 minutes): the next is rate_day and adds no row (mutation: drop the day count -> ok -> FAILS)`, () =>
    withRollback(async (c) => {
      const acct = await seed(c);
      await aged(c, acct, "user_a", ASK_TURNS_PER_DAY, 11, 13);   // 11 min .. 1298 min (21.6 h) old
      expect(await claim(c, acct, "user_a")).toBe("rate_day");
      expect(await turns(c, acct, "user_a")).toBe(ASK_TURNS_PER_DAY);
      // One fewer is still a turn: the line is 100, not 99.
      await c.query("delete from ask_turns where id = (select min(id) from ask_turns where account_id = $1)", [acct]);
      expect(await claim(c, acct, "user_a")).toBe("ok");
    }));

  it("a turn 25 hours old is deleted and not counted, and only this person's old turns are deleted (mutations: count every row with no 24-hour window -> rate_day; skip the delete -> the old row stays; delete without the person filter -> user_b's old row goes -> FAILS)", () =>
    withRollback(async (c) => {
      const acct = await seed(c);
      await aged(c, acct, "user_a", ASK_TURNS_PER_DAY - 1, 11, 13);
      await aged(c, acct, "user_a", 1, 25 * 60, 0);
      await aged(c, acct, "user_b", 1, 25 * 60, 0);
      expect(await claim(c, acct, "user_a")).toBe("ok");
      const old = async (u: string) => (await c.query<{ n: number }>(
        "select count(*)::int as n from ask_turns where account_id = $1 and user_id = $2 and created_at < now() - interval '24 hours'", [acct, u])).rows[0]!.n;
      expect([await old("user_a"), await turns(c, acct, "user_a")]).toEqual([0, ASK_TURNS_PER_DAY]);
      expect(await old("user_b")).toBe(1);
    }));

  it("one person's turns never limit another person, nor the same person on another account (mutations: drop the person filter from the count; drop the account filter -> FAILS)", () =>
    withRollback(async (c) => {
      const x = await seed(c);
      const y = await seed(c, `${ORG}_y`);
      await aged(c, x, "user_a", ASK_TURNS_PER_10_MIN, 0, 0);
      expect(await claim(c, x, "user_a")).toBe("rate_short");
      expect(await claim(c, x, "user_b")).toBe("ok");
      expect(await claim(c, y, "user_a")).toBe("ok");
    }));
});

describe("ask_turn_claim: switches and the allowance", () => {
  it("over_allowance at exactly the budget, not one micro-dollar before (mutations: > instead of >= -> FAILS; budget * 100 -> refused at 9999 -> FAILS)", () =>
    withRollback(async (c) => {
      const acct = await seed(c);
      await c.query("insert into account_ai_settings (account_id, ask_budget_cents, ask_month_key, ask_month_spend_microusd) values ($1, 1, $2, 9999)", [acct, MONTH]);
      expect(await claim(c, acct, "user_a")).toBe("ok");
      await c.query("update account_ai_settings set ask_month_spend_microusd = 10000 where account_id = $1", [acct]);
      expect(await claim(c, acct, "user_a")).toBe("over_allowance");
      expect(await turns(c, acct, "user_a")).toBe(1);
    }));

  it("the allowance reads only the Ask spend, by the month rule: an older stored month is a fresh allowance, a newer one (a lagging instance) still counts (mutations: read month_spend_microusd -> FAILS; drop the month compare -> FAILS; back to ask_month_key = p_month -> the lagging read passes -> FAILS)", () =>
    withRollback(async (c) => {
      const acct = await seed(c);
      await c.query(
        "insert into account_ai_settings (account_id, ask_budget_cents, ask_month_key, ask_month_spend_microusd, month_key, month_spend_microusd) values ($1, 1, '2026-12', 10000, '2026-12', 99999999)", [acct]);
      expect(await claim(c, acct, "user_a", "2027-01")).toBe("ok");
      expect(await claim(c, acct, "user_a", "2026-12")).toBe("over_allowance");
      expect(await claim(c, acct, "user_a", "2026-11")).toBe("over_allowance");
      await c.query("update account_ai_settings set ask_month_spend_microusd = 0 where account_id = $1", [acct]);
      expect(await claim(c, acct, "user_a", "2026-12")).toBe("ok");
    }));

  it(`no settings row means ${DEFAULT_ASK_BUDGET_CENTS} cents and nothing spent; the ledger's own row starts at the same budget (mutations: coalesce the budget to 0 -> the first claim is refused; a column default other than ${DEFAULT_ASK_BUDGET_CENTS} -> FAILS)`, () =>
    withRollback(async (c) => {
      const acct = await seed(c);
      expect(await claim(c, acct, "user_a")).toBe("ok");
      await record(c, acct, { feature: "ask_panel", cost: DEFAULT_ASK_BUDGET_CENTS * 10000 - 1 });
      expect(await claim(c, acct, "user_a")).toBe("ok");
      await record(c, acct, { feature: "ask_panel", cost: 1 });
      expect(await claim(c, acct, "user_a")).toBe("over_allowance");
    }));

  it("the answers come in this order: global_off, account_off, over_allowance, rate_short, rate_day; no refusal adds a row (mutation: swap any two checks -> FAILS)", () =>
    withRollback(async (c) => {
      const acct = await seed(c);
      await aged(c, acct, "user_a", ASK_TURNS_PER_10_MIN, 0, 0);                      // rate_short ...
      await aged(c, acct, "user_a", ASK_TURNS_PER_DAY - ASK_TURNS_PER_10_MIN, 60, 1); // ... and rate_day
      await c.query("insert into account_ai_settings (account_id, enabled, ask_budget_cents, ask_month_key, ask_month_spend_microusd) values ($1, false, 0, $2, 0)", [acct, MONTH]);
      await c.query("update ai_gateway_settings set enabled = false");
      expect(await claim(c, acct, "user_a")).toBe("global_off");
      await c.query("update ai_gateway_settings set enabled = true");
      expect(await claim(c, acct, "user_a")).toBe("account_off");
      await c.query("update account_ai_settings set enabled = true where account_id = $1", [acct]);
      expect(await claim(c, acct, "user_a")).toBe("over_allowance");
      await c.query("update account_ai_settings set ask_budget_cents = 1 where account_id = $1", [acct]);
      expect(await claim(c, acct, "user_a")).toBe("rate_short");
      await c.query("update ask_turns set created_at = now() - interval '11 minutes' where account_id = $1 and created_at > now() - interval '10 minutes'", [acct]);
      expect(await claim(c, acct, "user_a")).toBe("rate_day");
      expect(await turns(c, acct, "user_a")).toBe(ASK_TURNS_PER_DAY);
    }));

  it("the global switch's row missing reads as off: fail closed (mutation: coalesce(v_global, true) -> ok -> FAILS)", () =>
    withRollback(async (c) => {
      const acct = await seed(c);
      await c.query("delete from ai_gateway_settings");
      expect(await claim(c, acct, "user_a")).toBe("global_off");
      expect(await turns(c, acct, "user_a")).toBe(0);
    }));

  it("refuses a null argument with 22004 and a month that is not real with 22023, adding no row (mutations: drop the null guard; drop the month check -> FAILS)", () =>
    withRollback(async (c) => {
      const acct = await seed(c);
      for (const args of [[null, "user_a", MONTH], [acct, null, MONTH], [acct, "user_a", null]])
        await expect(attempt(c, "select public.ask_turn_claim($1, $2, $3)", args)).rejects.toMatchObject({ code: "22004" });
      for (const m of ["2026-13", "2026-00", "2026-1", "2026-12 ", "9999-99", "2026-12-26"])
        expect([m, await attempt(c, "select public.ask_turn_claim($1, 'user_a', $2)", [acct, m]).then(() => "accepted", (e) => e.code)])
          .toEqual([m, "22023"]);
      expect(await turns(c, acct, "user_a")).toBe(0);
    }));

  it("refuses a person id that is empty or over 128 characters with 22023 on every path: with the switch off and where the answer would be ok (fix round 1; mutation: drop the p_user check -> global_off / 23514 instead -> FAILS)", () =>
    withRollback(async (c) => {
      const acct = await seed(c);
      const code = (u: string) => attempt(c, "select public.ask_turn_claim($1, $2, $3)", [acct, u, MONTH]).then(() => "accepted", (e) => e.code);
      for (const u of ["", "u".repeat(129)]) expect([u.length, "would be ok", await code(u)]).toEqual([u.length, "would be ok", "22023"]);
      expect(await claim(c, acct, "u".repeat(128))).toBe("ok");
      await c.query("update ai_gateway_settings set enabled = false");
      for (const u of ["", "u".repeat(129)]) expect([u.length, "switch off", await code(u)]).toEqual([u.length, "switch off", "22023"]);
      const { rows: [n] } = await c.query<{ n: number }>("select count(*)::int as n from ask_turns where account_id = $1", [acct]);
      expect(n!.n).toBe(1);
    }));
});

describe("ask_turns and ask_turn_claim: who may touch them", () => {
  it("anon and authenticated hold nothing on ask_turns; service_role reads only; RLS is on with no policy (mutations: grant select to authenticated; grant insert to service_role; add a policy -> FAILS)", () =>
    withRollback(async (c) => {
      const { rows } = await c.query<{ x: string }>(`
        select r || ' ' || p || ' ' || has_table_privilege(r, 'public.ask_turns', p)::text as x
          from (values ('anon'), ('authenticated'), ('service_role')) a(r)
         cross join (values ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE')) d(p) order by 1`);
      expect(rows.map((r) => r.x).filter((x) => x.endsWith(" true"))).toEqual(["service_role SELECT true"]);
      const { rows: [t] } = await c.query<{ rls: boolean; policies: number }>(
        "select c.relrowsecurity as rls, (select count(*)::int from pg_policies p where p.schemaname = 'public' and p.tablename = 'ask_turns') as policies from pg_class c where c.oid = 'public.ask_turns'::regclass");
      expect(t).toEqual({ rls: true, policies: 0 });
    }));

  it("anon and authenticated hold neither USAGE nor UPDATE on ask_turns_id_seq (fix round 1, 0111's sequence revoke; mutation: drop the sequence revoke -> the default privileges' grant stands -> FAILS)", () =>
    withRollback(async (c) => {
      const { rows } = await c.query<{ x: string }>(`
        select r || ' ' || p || ' ' || has_sequence_privilege(r, 'public.ask_turns_id_seq', p)::text as x
          from (values ('anon'), ('authenticated')) a(r)
         cross join (values ('USAGE'), ('UPDATE'), ('SELECT')) d(p) order by 1`);
      expect(rows.map((r) => r.x)).toEqual([
        "anon SELECT false", "anon UPDATE false", "anon USAGE false",
        "authenticated SELECT false", "authenticated UPDATE false", "authenticated USAGE false",
      ]);
    }));

  it("ask_turn_claim is service_role only, security definer, search_path pg_catalog, pg_temp (0096's rule; mutations: grant execute to authenticated; set search_path = '' -> FAILS)", () =>
    withRollback(async (c) => {
      const sig = "public.ask_turn_claim(uuid, text, text)";
      const { rows: [p] } = await c.query<{ a: boolean; n: boolean; s: boolean }>(
        "select has_function_privilege('authenticated', $1, 'execute') as a, has_function_privilege('anon', $1, 'execute') as n, has_function_privilege('service_role', $1, 'execute') as s", [sig]);
      expect(p).toEqual({ a: false, n: false, s: true });
      const { rows: [f] } = await c.query<{ prosecdef: boolean; proconfig: string[] | null }>(
        "select prosecdef, proconfig from pg_proc where oid = $1::regprocedure", [sig]);
      expect(f).toEqual({ prosecdef: true, proconfig: ["search_path=pg_catalog, pg_temp"] });
    }));

  it("an Owner signed in cannot read ask_turns (refused by the grant, not merely filtered)", () =>
    withRollback(async (c) => {
      const acct = await seed(c);
      await claim(c, acct, "user_a");
      await actAsMember(c, acct, ORG, "owner");
      await expect(attempt(c, "select count(*) from ask_turns where account_id = $1", [acct]))
        .rejects.toMatchObject({ code: "42501", message: "permission denied for table ask_turns" });
    }));

  it("an Owner signed in cannot insert a turn (refused by the grant, before RLS)", () =>
    withRollback(async (c) => {
      const acct = await seed(c);
      await actAsMember(c, acct, ORG, "owner");
      await expect(attempt(c, "insert into ask_turns (account_id, user_id) values ($1, 'user_a')", [acct]))
        .rejects.toMatchObject({ code: "42501", message: "permission denied for table ask_turns" });
    }));

  it("the agency signed in cannot call ask_turn_claim (mutation: grant execute to authenticated -> it runs -> FAILS)", () =>
    withRollback(async (c) => {
      const acct = await seed(c);
      await actAs(c, AGENCY);
      await expect(attempt(c, "select public.ask_turn_claim($1, 'user_a', $2)", [acct, MONTH]))
        .rejects.toMatchObject({ code: "42501", message: "permission denied for function ask_turn_claim" });
    }));
});

describe("claimAskTurn", () => {
  const answering = (answer: { data: unknown; error: unknown }) => {
    const seen: unknown[][] = [];
    const builder = {
      abortSignal(s: AbortSignal) { seen.push(["abortSignal", s]); return builder; },
      then: (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => Promise.resolve(answer).then(ok, bad),
    };
    const db = { rpc: (fn: string, args: unknown) => { seen.push(["rpc", fn, args]); return builder; } } as unknown as SupabaseClient;
    return { seen, db };
  };
  const A = { accountId: "acct-1", userId: "user_a", monthKey: MONTH };

  it.each(SIX)("answers %s as it is, calling ask_turn_claim with the three named arguments (mutation: drop that word from the accepted set -> FAILS)", async (word) => {
    const s = answering({ data: word, error: null });
    expect(await claimAskTurn(s.db, A)).toBe(word);
    expect(s.seen).toEqual([["rpc", "ask_turn_claim", { p_account: "acct-1", p_user: "user_a", p_month: MONTH }]]);
  });

  it("passes the abort signal through (mutation: drop the .abortSignal line -> FAILS)", async () => {
    const s = answering({ data: "ok", error: null });
    const signal = new AbortController().signal;
    await claimAskTurn(s.db, { ...A, signal });
    expect(s.seen[1]).toEqual(["abortSignal", signal]);
  });

  it.each([["yes"], ["OK"], [""], [null], [1], [{ r: "ok" }], [["ok"]]])("throws on an answer outside the six words: %j (mutation: return data unchecked -> FAILS)", async (bad) => {
    await expect(claimAskTurn(answering({ data: bad, error: null }).db, A)).rejects.toThrow("claimAskTurn: unexpected answer");
  });

  it("throws on an error, naming it, never reads it as a refusal or as ok (mutation: skip the error check -> FAILS)", async () => {
    await expect(claimAskTurn(answering({ data: null, error: { message: "boom" } }).db, A)).rejects.toThrow("claimAskTurn failed: boom");
  });

  it("through PostgREST: a real claim answers ok and writes one turn; an aborted signal rejects (needs a stack: CI verify-db; mutation: misname an rpc argument -> PGRST202 -> FAILS)", () =>
    withTestAccount(async (db, accountId) => {
      expect(await claimAskTurn(db, { accountId, userId: "user_test_ask", monthKey: MONTH })).toBe("ok");
      const { count, error } = await db.from("ask_turns").select("id", { count: "exact", head: true }).eq("account_id", accountId);
      expect([error, count]).toEqual([null, 1]);
      await expect(claimAskTurn(db, { accountId, userId: "user_test_ask", monthKey: MONTH, signal: AbortSignal.abort() })).rejects.toThrow();
    }));
});

/**
 * The advisory lock makes the count and the insert one step per person, so two claims racing for the 30th place
 * cannot both pass. Two real connections: the first holds its transaction open with the lock and its uncommitted
 * 30th turn, so the second must WAIT, then count 30 once the first commits, and be refused. Without the lock the
 * second counts 29 (it cannot see the uncommitted row) and a 31st turn lands. Copied from
 * ai-apps-concurrency.test.ts: it COMMITS, so it runs only against a database on this machine (the replica, CI
 * verify's stack), under the existing agency, with the org_test_ prefix the fixture sweep removes, deleting what
 * it made in finally.
 */
function onThisMachine(raw: string | undefined): boolean {
  if (!raw || raw.includes("?")) return false;
  try {
    const host = new URL(raw).hostname;
    return host === "localhost" || host === "127.0.0.1";
  } catch {
    return false;
  }
}

describe("ask_turn_claim: concurrent claims at the limit", () => {
  it.skipIf(!onThisMachine(process.env.SUPABASE_DB_URL))(`two claims racing for place ${ASK_TURNS_PER_10_MIN}: the second waits for the first, then is refused, and ${ASK_TURNS_PER_10_MIN} turns stand (mutation: drop the pg_advisory_xact_lock -> the second does not wait and a 31st lands, FAILS)`, async () => {
    const connect = async () => { const c = new Client({ connectionString: process.env.SUPABASE_DB_URL!, connectionTimeoutMillis: 10_000 }); await c.connect(); return c; };
    const admin = await connect();
    const c1 = await connect();
    const c2 = await connect();
    const tag = Math.random().toString(36).slice(2, 10);
    const CLAIM = "select public.ask_turn_claim($1, 'user_test_ask_race', $2) as r";
    let accountId: string | null = null;
    try {
      const agencyId = (await admin.query<{ id: string }>("select id from public.agencies limit 1")).rows[0]!.id;
      accountId = (await admin.query<{ id: string }>(
        "insert into public.accounts (agency_id, clerk_org_id, name, client_access_enabled) values ($1, $2, 'Ask race', true) returning id",
        [agencyId, `org_test_ask_race_${tag}`])).rows[0]!.id;
      await aged(admin, accountId, "user_test_ask_race", ASK_TURNS_PER_10_MIN - 1, 0, 0);

      await c1.query("begin"); await c1.query("set local role service_role");
      expect((await c1.query<{ r: string }>(CLAIM, [accountId, MONTH])).rows[0]!.r).toBe("ok");   // holds the lock, its row uncommitted
      await c2.query("begin"); await c2.query("set local role service_role");
      const second = c2.query<{ r: string }>(CLAIM, [accountId, MONTH]);
      second.catch(() => undefined);
      const raced = await Promise.race([second.then(() => "finished", () => "finished"),
        new Promise((r) => setTimeout(() => r("waiting"), 750))]);
      expect(raced).toBe("waiting");
      await c1.query("commit");
      expect((await second).rows[0]!.r).toBe("rate_short");
      await c2.query("commit");
      expect(await turns(admin, accountId, "user_test_ask_race")).toBe(ASK_TURNS_PER_10_MIN);
    } finally {
      await c1.query("rollback").catch(() => undefined);
      await c2.query("rollback").catch(() => undefined);
      if (accountId) await admin.query("delete from public.accounts where id = $1", [accountId]);
      await Promise.all([c1.end(), c2.end(), admin.end()]);
    }
  });
});

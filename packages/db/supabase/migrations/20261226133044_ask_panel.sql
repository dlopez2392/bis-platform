-- Append-only: once this migration has reached bis-ci it is never edited. A fix is a new migration
-- (pnpm --filter @bis/db migration:new <slug>). docs/runbooks/ci-supabase-project.md, section 6.
--
-- ask_panel: the Ask panel's own ledger feature, its own monthly allowance, and a per-person turn limit.
--
-- WHAT.
--   1. ai_ledger_feature_check admits 'ask_panel' (the web_chat_ledger migration's shape: drop, re-add with the
--      new set). The new set is a superset of the old, so every existing row passes the re-added check.
--   2. account_ai_settings gains the Ask allowance: ask_budget_cents (default 500, 0..100000), ask_month_key (a
--      real month, the month_key rule) and ask_month_spend_microusd (never negative). Counted apart from the
--      shared budget, so Ask spend can never switch off call summaries.
--   3. ai_ledger_record (0086), same signature: an 'ask_panel' row moves ask_month_key and
--      ask_month_spend_microusd (equal key adds, newer key resets, older key leaves them) and leaves month_key and
--      month_spend_microusd untouched. Every other feature runs 0086's statement unchanged (the else branch is
--      0086's text). The day counter is moved the same way for every feature, ask_panel included (it counts only
--      record_summary). The SET clause is 0096's pg_catalog, pg_temp, never 0086's '' (0096's rule for a create or
--      replace: copying '' would undo 0096 for this function).
--   4. ask_turns: one row per Ask turn a person was allowed, who and when only. It holds NO question text and no
--      answer. RLS on with no policy; anon and authenticated hold nothing (on its id sequence either, 0111's
--      revoke); service_role reads; ask_turn_claim is the only writer. account_id cascades: a turn is derived
--      scratch state, so it is off the teardown list (account-teardown.ts) for call_usage's reason, and the
--      account's own delete carries it away. Old turns are pruned only by their own person's next claim.
--   5. ask_turn_claim(account, person, month): refuses a null (22004), a month that is not real or a person id
--      that is not 1 to 128 characters (22023), takes an advisory lock on the person (count and insert are one step
--      per person, so two racing claims cannot both take the last place), deletes this person's turns older than
--      24 hours, then answers the FIRST that applies: global_off, account_off, over_allowance, rate_short (30 or
--      more in the last 10 minutes), rate_day (100 or more in the last 24 hours, rolling), else inserts one turn and
--      answers ok. A refusal inserts nothing. Executable by service_role only.
--
-- APPLY ORDER: bis-ci (CI, after the PR is ready), then production, then the app that calls ask_turn_claim or
-- writes 'ask_panel'. Additive for the app on main: it never sends 'ask_panel', reads account_ai_settings by named
-- columns, and calls ai_ledger_record with the same arguments, which behaves exactly as before for its features.
--
-- Rollback (by hand, app reverted first, in this order):
--   drop function public.ask_turn_claim(uuid, text, text);
--   drop table public.ask_turns;
--   then re-run 0086's section 6 (create or replace public.ai_ledger_record ...) with
--     set search_path = pg_catalog, pg_temp, and its revoke and grant;
--   alter table public.account_ai_settings drop column ask_month_spend_microusd, drop column ask_month_key,
--     drop column ask_budget_cents;
--   delete from public.ai_ledger where feature = 'ask_panel';
--   alter table public.ai_ledger drop constraint ai_ledger_feature_check;
--   alter table public.ai_ledger add constraint ai_ledger_feature_check
--     check (feature in ('call_summary', 'call_proposals', 'call_card', 'record_summary', 'web_chat'));
--
-- ASCII only, no backslash anywhere.

-- 0. Fail fast instead of queueing behind a long lock on ai_ledger, account_ai_settings or accounts.
set local lock_timeout = '5s';

-- 1. The ledger admits ask_panel.
alter table public.ai_ledger drop constraint ai_ledger_feature_check;
alter table public.ai_ledger add constraint ai_ledger_feature_check
  check (feature in ('call_summary', 'call_proposals', 'call_card', 'record_summary', 'web_chat', 'ask_panel'));

-- 2. The Ask allowance, beside the shared budget. SIMILAR TO matches the WHOLE string (0086's month rule).
alter table public.account_ai_settings
  add column ask_budget_cents integer not null default 500
    constraint account_ai_settings_ask_budget_check check (ask_budget_cents between 0 and 100000),
  add column ask_month_key text constraint account_ai_settings_ask_month_key_check
    check (ask_month_key is null or ask_month_key similar to '[0-9]{4}-(0[1-9]|1[0-2])'),
  add column ask_month_spend_microusd bigint not null default 0
    constraint account_ai_settings_ask_spend_check check (ask_month_spend_microusd >= 0);
comment on column public.account_ai_settings.ask_budget_cents is
  'The Ask panel''s own monthly allowance in cents (ask_panel migration), apart from monthly_budget_cents. No row means 500.';

-- 3. The record: 0086's body, with an ask_panel branch.
create or replace function public.ai_ledger_record(
  p_account uuid, p_feature text, p_model text, p_in integer, p_out integer, p_cost bigint,
  p_outcome text, p_latency integer, p_month text, p_day text)
returns void language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare v_inc integer;
begin
  if p_account is null or p_feature is null or p_model is null or p_cost is null or p_outcome is null
     or p_latency is null or p_month is null or p_day is null then
    raise exception 'ai_ledger_record: a required argument is null' using errcode = '22004';
  end if;
  if not (p_month similar to '[0-9]{4}-(0[1-9]|1[0-2])') then
    raise exception 'ai_ledger_record: p_month is not a month (YYYY-MM)' using errcode = '22023';
  end if;
  if char_length(p_day) <> 10 or left(p_day, 8) <> p_month || '-'
     or not (right(p_day, 2) similar to '(0[1-9]|[12][0-9]|3[01])') then
    raise exception 'ai_ledger_record: p_day is not a day of p_month (YYYY-MM-DD)' using errcode = '22023';
  end if;
  if right(p_day, 2)::integer > extract(day from (p_month || '-01')::date + interval '1 month' - interval '1 day') then
    raise exception 'ai_ledger_record: p_day is past the end of its month' using errcode = '22023';
  end if;
  v_inc := case when p_feature = 'record_summary' and p_outcome = 'ok' then 1 else 0 end;
  insert into public.ai_ledger (account_id, feature, model, input_tokens, output_tokens, cost_microusd, outcome, latency_ms)
  values (p_account, p_feature, p_model, p_in, p_out, p_cost, p_outcome, p_latency);
  if p_feature = 'ask_panel' then
    insert into public.account_ai_settings as s (account_id, ask_month_key, ask_month_spend_microusd, day_key, record_summaries_today)
    values (p_account, p_month, p_cost, p_day, v_inc)
    on conflict (account_id) do update set
      ask_month_spend_microusd = case
        when s.ask_month_key = p_month then s.ask_month_spend_microusd + p_cost
        when s.ask_month_key is null or s.ask_month_key < p_month then p_cost
        else s.ask_month_spend_microusd end,
      ask_month_key = case when s.ask_month_key is null or s.ask_month_key < p_month then p_month else s.ask_month_key end,
      record_summaries_today = case
        when s.day_key = p_day then s.record_summaries_today + v_inc
        when s.day_key is null or s.day_key < p_day then v_inc
        else s.record_summaries_today end,
      day_key = case when s.day_key is null or s.day_key < p_day then p_day else s.day_key end;
  else
    insert into public.account_ai_settings as s (account_id, month_key, month_spend_microusd, day_key, record_summaries_today)
    values (p_account, p_month, p_cost, p_day, v_inc)
    on conflict (account_id) do update set
      month_spend_microusd = case
        when s.month_key = p_month then s.month_spend_microusd + p_cost
        when s.month_key is null or s.month_key < p_month then p_cost
        else s.month_spend_microusd end,
      month_key = case when s.month_key is null or s.month_key < p_month then p_month else s.month_key end,
      record_summaries_today = case
        when s.day_key = p_day then s.record_summaries_today + v_inc
        when s.day_key is null or s.day_key < p_day then v_inc
        else s.record_summaries_today end,
      day_key = case when s.day_key is null or s.day_key < p_day then p_day else s.day_key end;
  end if;
end $$;
revoke all on function public.ai_ledger_record(uuid, text, text, integer, integer, bigint, text, integer, text, text) from public, anon, authenticated, service_role;
grant execute on function public.ai_ledger_record(uuid, text, text, integer, integer, bigint, text, integer, text, text) to service_role;

-- 4. The turns: who and when, never what.
create table public.ask_turns (
  id bigint generated always as identity primary key,
  account_id uuid not null references public.accounts(id) on delete cascade,
  user_id text not null constraint ask_turns_user_id_check check (char_length(user_id) between 1 and 128),
  created_at timestamptz not null default now()
);
create index ask_turns_by_person on public.ask_turns (account_id, user_id, created_at desc);
comment on table public.ask_turns is
  'One row per Ask panel turn a person was allowed (ask_panel migration): who and when only. It holds no question text and no answer. Written by ask_turn_claim only, which deletes a person''s turns older than 24 hours on that same person''s next claim; nothing else prunes them.';
alter table public.ask_turns enable row level security;
revoke all on public.ask_turns from anon, authenticated, service_role;
revoke all on sequence public.ask_turns_id_seq from public, anon, authenticated, service_role;
grant select on public.ask_turns to service_role;

-- 5. The claim. Validates like ai_gate_check: a null is 22004, a month that is not real is 22023.
create function public.ask_turn_claim(p_account uuid, p_user text, p_month text)
returns text language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare v_global boolean; v_s public.account_ai_settings%rowtype; v_spend bigint; v_short integer; v_day integer;
begin
  if p_account is null or p_user is null or p_month is null then
    raise exception 'ask_turn_claim: a required argument is null' using errcode = '22004';
  end if;
  if not (p_month similar to '[0-9]{4}-(0[1-9]|1[0-2])') then
    raise exception 'ask_turn_claim: p_month is not a month (YYYY-MM)' using errcode = '22023';
  end if;
  if char_length(p_user) not between 1 and 128 then
    raise exception 'ask_turn_claim: p_user is not 1 to 128 characters' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_account::text || ':' || p_user, 0));
  delete from public.ask_turns t
   where t.account_id = p_account and t.user_id = p_user and t.created_at < now() - interval '24 hours';
  -- A missing switch row reads OFF (fail closed); every boolean is coalesced, so a NULL never lets a turn through.
  select g.enabled into v_global from public.ai_gateway_settings g where g.id;
  if not coalesce(v_global, false) then
    return 'global_off';
  end if;
  select * into v_s from public.account_ai_settings s where s.account_id = p_account;
  if not coalesce(v_s.enabled, true) then
    return 'account_off';
  end if;
  -- This month's Ask spend: zero when the stored key is an OLDER month, the stored spend when it is this month or
  -- a NEWER one (a lagging instance at a boundary must not read a fresh allowance). No row: 500 cents, nothing spent.
  v_spend := case when v_s.ask_month_key >= p_month then coalesce(v_s.ask_month_spend_microusd, 0) else 0 end;
  if coalesce(v_spend >= coalesce(v_s.ask_budget_cents, 500)::bigint * 10000, true) then
    return 'over_allowance';
  end if;
  select count(*) filter (where t.created_at > now() - interval '10 minutes'), count(*)
    into v_short, v_day
    from public.ask_turns t
   where t.account_id = p_account and t.user_id = p_user and t.created_at >= now() - interval '24 hours';
  if v_short >= 30 then
    return 'rate_short';
  end if;
  if v_day >= 100 then
    return 'rate_day';
  end if;
  insert into public.ask_turns (account_id, user_id) values (p_account, p_user);
  return 'ok';
end $$;
revoke all on function public.ask_turn_claim(uuid, text, text) from public, anon, authenticated, service_role;
grant execute on function public.ask_turn_claim(uuid, text, text) to service_role;

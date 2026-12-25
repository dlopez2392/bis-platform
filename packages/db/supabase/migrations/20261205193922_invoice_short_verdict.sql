-- Append-only: once this migration has reached bis-ci it is never edited. A fix is a new migration
-- (pnpm --filter @bis/db migration:new <slug>). docs/runbooks/ci-supabase-project.md, section 6.
--
-- billing_reconciliations learns one more verdict, 'invoice_short' (S8, docs/superpowers/plans/2026-12-05-billing-late-usage.md,
-- PR 2): the nightly step compares a closed period's FINAL cycle invoice with Stripe's meter total, and an invoice that
-- bills less than the meter counted is what a late meter event looks like (the event lands in the meter summary and on
-- no invoice; plan section 2, P1). It is an alerting verdict, like stripe_under.
--
-- WHAT. billing_reconciliations_verdict_check (0099, created inline in the table definition) is replaced by the same
-- list plus 'invoice_short'. Nothing else changes: no column, no grant, no policy. The old constraint is dropped by
-- the name 0099 gave it and the new one is added NOT VALID, then validated, the way 0099 widened forwarded_calls_kind_check
-- (the validate is a full scan of a table that holds one row per account, meter and period, which is small).
alter table public.billing_reconciliations drop constraint billing_reconciliations_verdict_check;
alter table public.billing_reconciliations add constraint billing_reconciliations_verdict_check
  check (verdict in ('match', 'held_at_stripe', 'held_missing', 'stripe_over', 'stripe_under', 'ambiguous', 'invoice_short')) not valid;
alter table public.billing_reconciliations validate constraint billing_reconciliations_verdict_check;

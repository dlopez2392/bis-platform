# The CI Supabase project (`bis-ci`)

CI does not run on production's database. Both CI jobs (`verify` and `e2e` in
`.github/workflows/ci.yml`) create and delete rows, and e2e creates Clerk
users, so since 2026-09-24 they ran on a separate project that exists only
for tests. **Since 2026-10-08 neither does:** each starts a throwaway
Supabase stack inside its own runner (section 11), so neither shares a
database with any other run or waits in a repo-wide queue, and e2e starts
beside verify instead of after it. What CI still does with this project is
WRITE a branch's new migrations to it, and check it holds every migration of
the branch, in ONE step of the `migrations-bis-ci` part of the `e2e` check,
only for a ready PR that adds a migration (since 2026-11-13; section 6). Vercel Preview and the demo screenshot capture
(`screenshots.yml`) still run on it, and so do local runs on danlo's machine
(section 9). This runbook covers creating the CI project, bringing its schema
up to date, seeding it, checking it matches production, restoring it after a
pause, rebuilding it from nothing, and the jobs' local stacks.

Audience: danlo (dashboard steps) and the orchestrator (workflow dispatches,
MCP reads of production).

## Facts

| | CI project | Production |
|---|---|---|
| Name / org | `bis-ci`, moved into the paid organization (owner, 2026-10-08; it began in the Free organization `bis-ci`, and the move kept its ref and URL) | the paid organization |
| Ref | `odnobiodsftffphuuosz` | `tlbkbmlrfafquucsmsmm` |
| Region | us-east-1 (same as production, so runner latency matches) | us-east-1 |
| Schema from | `supabase db push` of the migration files (`db:push:ci`) | the Supabase MCP `apply_migration`, one file at a time |
| Clerk it trusts | the **development** instance, `topical-redfish-40.clerk.accounts.dev` | production's instance only. **DONE 2026-10-07:** the development entry was removed (`production-isolation.md` Part D) |
| Vercel Preview | the target: Preview's three runtime Supabase values name this project, with a secret key of its own named `preview`, and `SUPABASE_DB_URL` is not on Preview at all (`production-isolation.md` Part C) | never. **DONE 2026-10-07:** Preview's URL and publishable key are this project's, its secret key is this project's `preview` key, and its `SUPABASE_DB_URL` was deleted (`production-isolation.md` Part C) |
| URL, ref | literals in `screenshots.yml` and `ci-project-setup.yml`; the ref alone in `ci.yml`, in the e2e migration check step's own env | Vercel Production |
| Publishable key | a literal in `screenshots.yml` (`ci.yml` and `ci-project-setup.yml` do not use it) | Vercel Production |
| Secret key, DB URL | repository secrets `CI_SUPABASE_SECRET_KEY` (read by `screenshots.yml` and `ci-project-setup.yml`'s `seed` step; never by `ci.yml` since 2026-10-08), `CI_SUPABASE_DB_URL` (also by `ci.yml`, in the e2e migration check step only, as `BIS_CI_SUPABASE_DB_URL`) | Vercel Production (the secret key only; its `SUPABASE_DB_URL` was deleted on 2026-10-07, since the app never reads it); repository secrets `NEXT_PUBLIC_SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_DB_URL` (read only by `seed-demo.yml`, which refreshes the demo tenant production keeps for live demos; `screenshots.yml` has captured on THIS project since 2026-10-08, #197); any local env file not yet switched (section 9). The `*.prod-backup` copies section 9 kept on danlo's machine hold the values revoked on 2026-10-07 (`production-isolation.md` Part E1) |

Never edit the three non-`CI_` secrets to point at the CI project. The demo
seeder (`seed-demo.yml`) would then "succeed" against the wrong database.

`CI_SUPABASE_DB_URL` is always the **Session pooler** URI (Supabase dashboard >
Connect > Session pooler; host `aws-0-us-east-1.pooler.supabase.com:5432`,
user `postgres.odnobiodsftffphuuosz`). The direct `db.<ref>.supabase.co` host
is IPv6-only, and GitHub's runners have no IPv6.

### What protects production

In CI, and in the CI-only tools, a check names the CI project by
`BIS_CI_SUPABASE_REF` and refuses anything else before anything connects:

- `.github/scripts/ci-target-guard.sh`. With no argument (what
  `screenshots.yml` runs on this project) it refuses production's ref
  anywhere, an API URL that is not exactly `https://<ref>.supabase.co`, a DB
  URL whose user is not `postgres.<ref>`, a `pk_live_`/`sk_live_` Clerk key,
  and a secret key that does not open the project's REST API. In BOTH CI
  jobs it runs twice instead (section 11): `--before-local-stack` refuses
  any Supabase value at all before the job's stack exists, and
  `--local-stack` refuses an API or DB URL that is not on the runner's
  loopback; both refuse the migration check's `BIS_CI_SUPABASE_REF` and
  `BIS_CI_SUPABASE_DB_URL` anywhere in job scope. Tested by
  `apps/web/ci/ci-target-guard.test.ts`.
- `.github/scripts/migrations-apply.sh --target bis-ci` (CI's one write to
  this project, `migrations-bis-ci`; `ci-db-target.sh`): refuses production's
  ref anywhere, and any DB URL that is not `postgres.<ref>` on a
  `*.pooler.supabase.com` host, port 5432, before psql sees it. Its
  `--require-empty` read guards `ci-project-setup.yml`'s `rebuild-push`.
  (`ci-migrations-applied.sh`, the read-only check it replaced, retired in
  PR 4.)
- `packages/db/src/ci/target.ts` (`assertCiTarget`), inside `db:push:ci`,
  `db:migrations:ci`, `ci:sql` and `ci:seed`: a narrower check of the ref, the
  API URL and the DB URL only (refuses production's ref, a URL or DB user for
  any other project). No Clerk check and no REST probe. Its sibling
  `assertLocalStackTarget` is the whole check for `ci:seed:local` (e2e's
  seed of its own stack): the runner's loopback, and nothing else.
- `apps/web/ci/ci-workflow.test.ts`: fails `pnpm check` if `ci.yml` ever reads a
  production secret, drops or weakens a guard step, gives either job a cloud
  Supabase value, reads `CI_SUPABASE_DB_URL` anywhere but the migration check
  step, or names a different project from `ci-project-setup.yml`.

**Local runs refuse production too (since #135).** Every live local entry
point checks the same env before connecting and throws, naming the variable
(never its value), when any Supabase/PG* value names production's ref:

- `packages/db`: the db suite's global setup (`src/test/global-setup.ts`,
  before any sweep, fixture or connection) and the integration suite's own
  guard-only global setup (`vitest.integration.config.ts`).
- `apps/web` e2e: `playwright.config.ts` (the one place `--no-deps` and
  `--project=teardown` cannot skip it), `e2e/auth.setup.ts` and
  `e2e/sweep.setup.ts`.
- `apps/web` unit: the two tests that load `.env.local` and write through
  the real `serviceDb` (call proposals, returning lead), plus a scan that
  fails `pnpm check` if a live test ever skips the guard.

A local `pnpm check` or e2e run on a machine whose `apps/web/.env.local` or
`packages/db/.env` still points at production is refused, not run; switching
both files to the CI project (section 9) is what lets it run.

### How the steps are run

Every step below that touches the CI project is a dispatch of the setup
workflow, one step at a time, reading each result before starting the next:

```
gh workflow run ci-project-setup.yml --ref main -f step=<step>
```

Steps: `bootstrap`, `rebuild-push-dry-run`, `rebuild-push`, `apply-dry-run`,
`apply`, `migrations`, `fingerprint`, `fingerprint-detail`,
`migration-history`, `seed`. Only `bootstrap`, `rebuild-push`, `apply` and
`seed` write. `rebuild-push` is for a rebuilt, EMPTY project only (section 3);
`apply` is the by-hand fallback for section 6. The three SQL reads upload their rows as an artifact
(`ci-project-<step>`), so a fingerprint can be diffed as a plain file.

The same commands run from a machine whose `packages/db/.env` holds the CI
project's values and `BIS_CI_SUPABASE_REF=odnobiodsftffphuuosz`, e.g.
`pnpm --filter @bis/db db:push:ci --dry-run`. The workflow exists so this never
depends on the laptop that holds the credentials.

## 1. Create (danlo, dashboard)

1. Supabase: a **Free** organization (a paid organization cannot hold free
   projects), and in it a project in **us-east-1** with a database password of
   **letters and digits only** (the password travels inside a URI).
2. The new project > Authentication > Third-Party Auth > add **Clerk** with
   the **development** instance domain `topical-redfish-40.clerk.accounts.dev`.
   Not the production domain. Without it, every in-account page is empty or
   500s, because `userDb()` hands Supabase a Clerk token it does not trust.
3. API keys: create a secret key named `ci`. Connect > Session pooler: copy the
   URI.
4. GitHub > Settings > Secrets and variables > Actions: put the key in
   `CI_SUPABASE_SECRET_KEY` and the URI in `CI_SUPABASE_DB_URL` (Remove, then
   add, if they already exist). Paste them straight into GitHub, never into a
   chat.
5. Hand the orchestrator the project ref and the project's **publishable** key
   (API keys page; `sb_publishable_…`, not a secret).
6. Optional: if production has Supabase Auth sign-ups disabled, disable them
   here too. Parity, not invention.

## 2. Bootstrap (before the first push, never after)

`-f step=bootstrap` runs `packages/db/supabase/bootstrap/ci-project.sql`. It
does two things production got by hand or by age:

- **Default privileges equal to production's.** Migrations 0001–0017 (and
  0033) create tables without a single GRANT. Production works only because it
  was created under Supabase's older defaults, which granted every new table to
  `anon`, `authenticated` and `service_role`. A project created today does not,
  and grants attach when a table is CREATED, so this must run before the push.
  Skipping it shows up later as "permission denied" everywhere, or as the
  guard's 403.
- **The `brand-logos` bucket**, public, 512 KiB, png/jpeg/webp: production's
  settings. No migration creates it; the db suite uploads to it live.

Then `-f step=fingerprint-detail` and compare its `default_acl` and `bucket`
rows with production's (section 5). If Supabase refused the bucket insert,
create it in the dashboard with the settings above and re-run the bootstrap
without that statement.

## 3. Push the migrations (a rebuilt, empty project only)

1. `-f step=rebuild-push-dry-run`. It must list exactly the migration files
   on the ref you dispatched, and nothing else. Stop if it lists fewer or
   skips a file.
2. `-f step=rebuild-push`. Applies them in one run and records each in
   `supabase_migrations.schema_migrations`. Never on a live project: the
   runner (section 6) is the one applier of new migrations since 2026-11-13,
   and it applies only timestamped files a branch adds, never the legacy
   numbered ones, which is why a rebuild still needs the CLI.
3. `-f step=migrations`. Every file shows as applied on both sides.

The CLI sends each file's bytes as written, so the migrations with backslash
escapes (0019, 0033–0037, 0048) arrive exactly as the repo holds them. This is
the class of error the MCP path got wrong on production's 0048.

## 4. Seed

`-f step=seed` runs `pnpm --filter @bis/db ci:seed`: the account every e2e run
shares, **Test Client One** (the development Clerk instance's org
`org_3H2aweJ6b2GRZghk3DCrNDmrMXU`), its contact Maria Garcia, the "Sales"
pipeline with the "Deck build" card, the `referral_source` field and one inert
number (`+12105550100`). It adds only what is missing, never updates or
deletes, then verifies every row the suites assume and fails naming what is
absent.

Since 2026-10-08 the `e2e` job no longer seeds this project: it seeds the
stack in its own runner with `ci:seed:local` (the same baseline, the same
verification, refused anywhere but the runner's loopback), so this project's
seed is for Vercel Preview and local runs on danlo's machine, and is
re-made only by this step. Run it after a rebuild (section 8), or when a
local run fails naming `ci:seed`.

Test Client One is still read-only for specs: on this project it is shared
by every local run and by Preview, and mutating specs belong on the per-run
fixture account.

## 5. Parity with production

**Since the migration pipeline's PR 5, CI checks parity after every
production apply** (`migrations-apply.sh --target production --parity`, in
`migrations-production`'s one step): `fingerprint-detail.sql` on production
and on bis-ci, each in one read-only transaction, compared by kind and key
(each definition hashed, never printed), minus
`packages/db/supabase/parity/allowed-differences.txt`. Any other difference
FAILS the job, so the `e2e` check stays red and the PR cannot merge (owner
answer Q3); the schema stays applied and recorded, and the fix is forward (a
new migration, or a reasoned line in that file in a reviewed PR). The
histories are compared first, NORMALISED (each row becomes the file it covers
by the runner's D1 rule, so production's slug-only and stem rows equal
bis-ci's pairs). Then:
- **A row on PRODUCTION that bis-ci lacks FAILS** ("production holds <stem>
  that bis-ci does not: drift"): bis-ci always comes first, so this is a
  hand change on production. Investigate with `fingerprint-detail.sql` on both;
  a known, reasoned row goes in `allowed-differences.txt` as
  `history | <stem> | reason`.
- **A row on bis-ci alone** is told apart by the open pull requests (PR 6b,
  2026-11-15). Before the secret step, `migrations-production` lists the
  migrations every OPEN PR into main from this repository ADDS
  (`.github/scripts/migrations-open-pr-stems.mjs`, the job's read-only
  token; drafts count, forks never do); parity refuses to run without that
  list, and a list it cannot read fails the job (Re-run failed jobs).
  - **In flight** (an open PR adds that exact file, by its whole stem): the
    schema is NOT judged; a notice names each migration with its PR number,
    and the next apply whose histories match judges it. The list is read
    just before the apply, so a PR closed between that read and parity
    still counts as in flight for that one run ("not judged"); the next
    production apply sees it as an orphan.
  - **Orphan** (no open PR adds it: a PR closed unmerged after its bis-ci
    apply): parity FAILS, "bis-ci holds <stem> that no open pull request
    adds (closed unmerged?)". Until 2026-11-15 this passed with the notice
    and silently stopped parity on every later apply, and while it stands
    EVERY migration PR's production run fails. A reverting migration does
    not remove the orphan's history row, and `parity/` is the pipeline's (a
    PR may not change it beside a migration), so the order is: (1) a PR of
    its own listing the stem in `allowed-differences.txt` (`history | <stem>
    | reason`); (2) if the orphan left schema on bis-ci, a reverting
    migration in another PR (`if exists` throughout, so it is a no-op where
    the original never landed), whose own parity then judges the two
    schemas; until it lands, other migration PRs' parity is judged and
    fails on the orphan's objects. Then Re-run failed jobs on any PR it
    blocked. A PR reopened, or one adding the file opened during the run,
    makes the row in flight again: Re-run failed jobs. A `history` line
    names ONE row by the EXACT stem parity prints (version_slug, e.g.
    `20261115000000_other_branch`), never by slug or prefix: a slug-only
    line would hide a production drift row with that slug at any version.
  - GitHub may report a new migration as `renamed` (not `added`) when the
    same PR deletes a similar `.sql` file elsewhere; its bis-ci row then
    reads as an orphan (red, never a silent pass), and Re-run will not fix
    it: do not pair such a deletion with a new migration in one PR.
- **A file applied to production by hand** (the MCP fallback, section 6: a
  whole-stem row with no runner digest) is accepted only when bis-ci's
  recorded copy equals the file AND parity is judged and passes; a notice
  says it was applied by hand. If parity cannot be judged, it is refused. The by-hand read below stays for
an investigation or for when CI cannot run.

By hand: run the same read on both projects and diff. Expected differences in the
`migration-history` diff (not drift): production's 61 slug-only rows (0032,
0042-0045, 0060-0115) print as the bare slug (`owner_line`) against CI's
`0115_owner_line`, and production carries one extra row,
`0048_accounts_mailing_address_check_escapes`. Anything else is a finding.

- CI: `-f step=fingerprint` (and `migration-history`), from the artifact.
- Production: the orchestrator pastes `packages/db/supabase/parity/fingerprint.sql`
  (and `migration-history.sql`) into the Supabase MCP `execute_sql` on
  `tlbkbmlrfafquucsmsmm`. Read only.

A kind whose digest differs is drilled into with `fingerprint-detail.sql` on
both sides.

**Allowed differences** (first parity run, 2026-09-24; since PR 5 the list CI
subtracts is `packages/db/supabase/parity/allowed-differences.txt`, each line
`kind | key | reason`, plus a `history` line for production's extra 0048 row):
`extension_version(info)`,
and three cosmetic differences on production's side in the `column` and
`function` kinds, each an artefact of how the MCP applied a file rather than a
difference in what the database does: `public.contacts.email_key`'s generation
expression stores a raw non-breaking space where the file has the regex escape;
`app.current_account_id()`'s body is re-indented; `public.concierge_enable(...)`
lacks 0045's three-line comment. They stay allowed until production is
re-aligned from the files (optional). **Anything else is a finding:**
either production drifted from the files (a new migration records the truth) or
an apply went wrong. The CI project, pushed byte for byte from the files, is the
reference for what the files say.

## 6. Every new migration, from now on

CI first, then production.

1. bis-db-schema creates the file with
   `pnpm --filter @bis/db migration:new <slug>` and writes it and its tests,
   then regenerates the database types in the same commit:
   `pnpm --filter @bis/db types:gen` (below). **Since 2026-11-13 a new file is
   `YYYYMMDDHHMMSS_slug.sql`** (the UTC second it was created), never
   `NNNN_*.sql`: two branches kept taking the same next number. `0001`..`0116`
   keep their names; `packages/db/src/migrations/directory.test.ts` (in
   `verify`) refuses a new numbered file, a reused version, a missing
   numbered one, a timestamp before `20261113000000` or more than a day
   ahead, and a new file whose slug another file already has (production
   records 61 legacy migrations by slug alone, step 5). Legacy names sort before every timestamped one, so the
   order of every build is unchanged.
2. **CI applies it (since 2026-11-13, migration pipeline PR 4).** Push the
   branch, open its PR and mark it READY (owner decision Q1: a draft never
   reaches bis-ci). Once `verify-db`, `verify-app` and every `e2e-shard` pass
   on the head SHA, `migrations-bis-ci` checks the PR is ready, applies ONLY
   the files the branch adds (`.github/scripts/migrations-apply.sh --target
   bis-ci`: one transaction per file under the history lock, refusing an edit
   of an applied file and a version older than bis-ci's newest), then
   `--check`s that bis-ci holds every file of the branch. A draft or no PR
   fails that job with "mark it ready, then Re-run failed jobs". A branch that
   also changes the pipeline is refused by `migrations-plan` (owner decision
   Q6), and a branch with no migration skips the job and never reaches bis-ci.
   Two branches no longer serialise: the runner compares only the files it is
   given, so another branch's row is not a refusal.
   - **The CI project holds a LATER version than your file**: the runner
     refuses it ("rename it with `migration:new`, it has been applied
     nowhere"). Make a new file with `migration:new`, move the SQL into it,
     delete the old one; that is not an edit.
   - **NEVER run `supabase migration repair` against the CI project**: it
     would delete another branch's history row.
   - By hand, only if CI cannot: `ci-project-setup.yml` `-f step=apply-dry-run`
     then `-f step=apply`, dispatched with `--ref <branch>` (the same runner,
     on the files the branch adds).
3. Post-apply checks of the new objects on the CI project (`ci:sql` with a
   read-only file); for a constraint or function with a backslash escape, the
   md5 of its stored definition against the file's.
4. The branch's CI green on its head SHA (both jobs, read from the check runs).
5. **Production: CI applies it behind danlo's click (since the pipeline's
   PR 5).** Once `migrations-bis-ci` succeeds in the run, `migrations-production`
   waits for the `production-migrations` environment's approval (danlo only,
   in the run's page: Review deployments; never through the API). After the
   click, ONE step: `migrations-apply.sh --target production` (only the files
   the branch adds, each refused unless bis-ci holds it byte for byte; one
   transaction per file; nothing retried; errors as SQLSTATE only), then
   `--parity` (step 6), then `--check` (production holds every file of the
   branch). The `e2e` check is red until that job succeeds. A push with no
   migration never runs it. Failures:
   - `PROD_MIGRATIONS_DB_URL is not set`: the environment or its secret is
     missing (owner's checklist). Nothing was read or applied.
   - the open pull requests' migrations could not be listed (the step
     before the secret step, PR 6b): nothing was read or applied. Re-run
     failed jobs (a new click).
   - an apply fails: production keeps the files before it; this file left
     neither schema nor row. A SQL error here, after bis-ci took the same
     file, means DRIFT: run `fingerprint-detail.sql` on both, fix by a new
     migration. A `lock_timeout` (55P03) is transient: Re-run failed jobs (a
     new click) when traffic is quiet.
   - parity fails: step 6.
   - a later push to the same branch does NOT ask again (since 2026-11-15,
     the pipeline's PR 6a) when the branch's NEWEST run of this job succeeded,
     on an ancestor commit whose migrations and pipeline files (`.github`,
     `packages/db/supabase/parity`, `bootstrap`, `config.toml`,
     `packages/db/src/migrations` and `src/ci`;
     `.github/scripts/migrations-pipeline.mjs`) are byte-identical to this
     one's: `migrations-plan`'s notice names that run, and
     `migrations-production` is skipped. It asks again when any of those
     changed (a merge of main that touches parity/ included), the branch was
     rebased or force-pushed past that commit, the newest attempt failed or
     was cancelled, or the API could not be read; that notice says which.
     **Residual gap, on the record:** the skip carries the earlier run's
     parity verdict forward and never re-judges it. If parity was "not
     judged" there (bis-ci held other PRs' rows), it stays unjudged for this
     branch's later pushes. Recorded, not fixed (review of #372).
   **Fallback, only when CI cannot run:** the MCP procedure (for an OPEN PR:
   afterwards Re-run failed jobs; the runner skips the file as applied, and
   parity accepts the hand-applied row only when bis-ci holds the same bytes
   and parity is judged and passes) (pre-flight read
   by `name`, `apply_migration`, post-apply verification, md5 compare for
   anything with a backslash escape). For a timestamped file pass `name` =
   the file's WHOLE stem (`20261114093000_work_queue`, never `work_queue`):
   the MCP records its apply time as the version, so the stem in `name` is
   the only link from the row to the file. Do NOT copy the habit of 0032,
   0042-0045 and 0060-0115, which were applied with the slug alone (0115 is
   `(20261111035059, owner_line)`). Those 61 rows are matched to their files
   by slug, which is unique among them. The other legacy rows are the stem
   form (0012-0031, 0033-0041, 0046-0059, 0116, plus an extra
   `0048_accounts_mailing_address_check_escapes`), and 0001-0011 are the
   CLI's form (`0001`, `tenancy`).
6. Parity (section 5): CI's `--parity` in the same step. A failure names
   each differing kind and key; the merge is blocked until a new migration
   fixes it or `allowed-differences.txt` gains a reasoned line. An orphan on
   bis-ci (a migration no open PR adds) fails it too, naming the stem.
7. Ledger: `<stem> APPLIED — CI odnobiodsftffphuuosz (db push) <date> — PROD tlbkbmlrfafquucsmsmm (MCP) <date> — NEVER RE-APPLY`.
8. Merge.

**The migration runner (since 2026-11-13; CI's `migrations-bis-ci` and `migrations-production` call it).**
`.github/scripts/migrations-apply.sh --target <bis-ci|production> [--dry-run|--check] FILE...`
applies the timestamped files a branch adds. The pipeline's PR 4 will run it
against this project, and PR 5 against production behind the owner's approval (both built).
- **It refuses before writing anything** when:
  - a file on main is missing from the target's history (behind main);
  - an applied file's content changed;
  - a pending file's version is taken by another name;
  - on bis-ci, a pending file is older than a version already there;
  - on production, a pending file is not on bis-ci with the same content.
- **How it applies.** Each pending file runs in ONE transaction: the history
  table locked, `lock_timeout` 5 s, `statement_timeout` 10 min. Holding the
  lock, it checks again that the version is still unrecorded and, on bis-ci,
  that nothing newer arrived meanwhile: two runs at once serialise, and the
  later one writes nothing ("another run applied … first"). The row it records
  is (version, slug, [the file's exact text, a runner marker]).
- **Nothing of the data reaches the log.** An error prints only its SQLSTATE
  (`ERROR:  22P02`; the runner names the file and the code), NOTICE and
  WARNING are not sent, and the migration's own query output is discarded.
  To see the message, re-run the failing statement by hand where its data is
  not public.
- **Connection.** The password travels in `PGPASSWORD`, never on psql's
  command line. It must be valid percent-encoding, and `%00` is refused,
  because psql echoes back a password it cannot decode. TLS is required for
  the hosted targets.
- **When a file fails.** It leaves neither its changes nor its row; files
  before it stay applied. Nothing is retried. A file starting with a UTF-8
  byte-order mark is refused before anything runs.
- **A file with its own COMMIT, END or ROLLBACK.** `migrations-plan` refuses
  one at PR time. If one reaches the runner anyway (a manual dispatch), it
  says "<file> ran its own transaction control: part of it may be COMMITTED
  and it is NOT recorded" and exits 1. Whatever the file committed before
  that point stays; nothing after it is committed (psql runs with AUTOCOMMIT
  off). Find what it committed and repair it by hand before running again.
- **Which rows count** (the production rows are the three forms in step 5
  above):
  - on production, a numbered file is found by its pair, its whole stem, or
    its slug alone (only if exactly one such row has it), and a timestamped
    file by its pair or its whole stem;
  - on bis-ci, only by the pair.
- **Content check.** Only the runner's own rows (the marker) have content to
  compare.
- **Targets.** `--target production` runs only inside GitHub Actions; by
  hand, production is still step 5's MCP procedure.

**What every push refuses before anything is applied (since 2026-11-13).**
The `migrations-plan` part of the `e2e` check
(`.github/scripts/migrations-plan.mjs`) holds no credential and reads only git.
It compares the branch with its merge base with main and refuses:
- a change to a migration already on main (an edit, a deletion or a rename);
- an added numbered migration;
- in an added file, outside comments, strings and dollar-quoted bodies:
  - top-level `BEGIN` / `COMMIT` / `ROLLBACK` / `END` (or `SAVEPOINT` and
    the like);
  - `CONCURRENTLY` or `VACUUM` (neither runs inside a transaction);
  - a backslash (a psql meta-command);
  - the runner's variable prefix `:bis_mig_`;
- `standard_conforming_strings` anywhere in the file, even in a string or a
  comment. It changes how strings are read, so it could hide statements from
  the check; a migration never mentions or sets it;
- a contract change with no `-- contract: <why>` line. The contract changes
  are:
  - `DROP TABLE`;
  - `DROP COLUMN`, including `ALTER [FOREIGN] TABLE x DROP y` and
    `DROP IF EXISTS y`. Dropping a CONSTRAINT, DEFAULT, NOT NULL, IDENTITY or
    EXPRESSION is fine;
  - `DROP VIEW`, `DROP FUNCTION`, `DROP PROCEDURE`, `DROP TYPE`,
    `DROP SCHEMA`;
  - any `DROP … CASCADE` (CASCADE removes what depends on the object; a
    foreign key's `ON DELETE CASCADE` is not one; `DROP SEQUENCE` alone is
    not one);
  - `RENAME`;
  - a `TRUNCATE` statement (the word inside a GRANT or REVOKE is a privilege,
    not a statement).

  These are looked for inside `DO [LANGUAGE x] $$ … $$` blocks too, because
  those statements run. That includes their dynamic SQL: the string given to
  `execute '…'`, `execute format('…')` or `execute $q$…$q$` counts, and so
  does a string in `raise notice`, which then needs a contract line. A
  function body does not count, since it runs only when called. **Known
  gaps:** SQL put together by concatenation (`'drop ' || 'table'`), and a
  plpgsql label before TRUNCATE (`<<l>> truncate t`). The check guards
  against slips, not intent; review and the owner's production click are the
  backstops.
  - Production gets the schema before the app that needs it deploys, so say
    why the app on main keeps working.
  - The reason must be a real `--` comment line, not text in a string or a
    function body.
  - **One contract line covers the whole file**;
- a branch that adds a migration AND changes the migration pipeline (owner
  decision, 2026-11-13: split it into two PRs). The pipeline is
  `.github/workflows/`, `.github/scripts/ci-*` and `migrations-*`,
  `supabase/parity/`, `supabase/bootstrap/`, `supabase/config.toml`,
  `src/migrations/` and `src/ci/` in packages/db. A dependency bump in
  `package.json` is not the pipeline.

Each refusal names the file and line. Over the 116 legacy files (applied
long ago, so never checked again), the contract rules flag six real changes
in five files: 0034 and 0080 (`DROP COLUMN`), 0072 (`DROP FUNCTION`), 0090
(`DROP TABLE` and `DROP FUNCTION` inside its DO block) and 0110 (an index
`RENAME`). Nothing else fires.

Append-only applies here too: a migration changed after its CI push is a new
migration, not a re-push. Push to CI only when the branch is otherwise ready:
Vercel Preview and local runs on danlo's machine run on this project, so a
pushed migration is live for them at once. (No CI gate runs on it since
2026-10-08, so a push here no longer changes another branch's CI result.)

What changed on 2026-10-08: `verify` (the db suite, including every
grant-pinning test) builds its own database from the branch's migration
files on every run (section 11), so it tests a new migration before step 2,
and a migration pushed to the CI project no longer turns other branches'
`verify` red.

**What enforces step 2 now.** Until that date, skipping step 2 turned
`verify` red, because its db suite ran here. Neither job runs here any more,
so the `e2e` check carries the gate, through its `migrations-bis-ci` part
(since 2026-11-13; until then a read-only `e2e-migrations` part ran
`ci-migrations-applied.sh`, retired, on every push). For a branch that
adds a migration it must SUCCEED: its one step applies the branch's files and
then runs `migrations-apply.sh --target bis-ci --check`, which fails naming
each file of the branch this project does not hold, by the pair (version,
name), and each runner-applied file whose recorded content differs. For any
other branch it must be SKIPPED (`ci-gate.sh`'s `NAME@DUE`), so such a push
neither waits for it nor reads this project. On `main` it checks only. It is
the ONLY place `ci.yml` reaches this project: `BIS_CI_SUPABASE_REF` and
`BIS_MIGRATIONS_DB_URL` (from `CI_SUPABASE_DB_URL`) are set on that step
alone, and the runner checks the URL is this project's Session pooler user
(port 5432) and never production's before psql sees it. It does not touch
production (e2e holds no production credential, and must not): steps 5 and 6
are still the orchestrator's.

**What that gate does NOT prove.** It checks that each migration's version and
name are in this project's history, nothing more. No CI test runs against this
project's schema any more, so "the app works on bis-ci" is checked only by
what still runs here: Vercel Preview (a deployment for every pushed branch,
exercised only when someone signs in to it), a `screenshots.yml` capture
(dispatched by hand) and local runs on danlo's machine. A migration that recorded its version but left this project in a
state the app cannot use (a failed post-apply step, a hand edit, drift) is
caught by step 3's post-apply checks and by Preview, never by CI.

**CI and Preview do not run on the same thing.** CI's databases are the
Supabase CLI's Docker images (2.109.1: Postgres, PostgREST v14.14, a Kong
gateway with keep-alive off, Storage), started per run (section 11), not
Supabase's hosted services. This project and production are hosted. When CI
and Preview disagree about the same commit, read it as an ENVIRONMENT finding
first (versions, gateway behaviour, a grant or bootstrap difference, a
migration applied here by hand) before suspecting the code.

### The generated database types (since 2026-11-13)

`packages/db/src/database.types.ts` is Supabase's `gen types typescript`
shape (`Database`, `Tables<"x">`, `TablesInsert<"x">`, `TablesUpdate<"x">`)
for the `public` and `app` schemas, generated from the migrations and
checked in. Regenerate it with EVERY migration, and whenever a migration on
main lands in your branch:

    pnpm --filter @bis/db types:gen

It needs Docker and nothing else: it starts a throwaway database from CI's
own Postgres image (`supabase/postgres:17.6.1.143`, the CLI's), applies the
bootstrap and every migration in order, runs Supabase's generator
(`postgres-meta` v0.96.6, the one `supabase gen types` runs in CLI 2.109.1;
both images pinned by digest in `packages/db/src/types-gen/plan.ts`), writes
the file and removes the database. About two minutes. It reads no `.env` and
no Supabase project. `--db-url-env NAME` generates from an existing database
whose URL is in the variable NAME instead; production's is refused.

verify-db runs `pnpm --filter @bis/db types:check --db-url-env SUPABASE_DB_URL`
on its own stack (section 11), the same generator, and fails if the file is
not byte for byte what the branch's migrations produce, quoting the first
differing line and naming the command above. A red here is fixed by running
it and committing the result, never by editing the file by hand.
`types:check` (no flag) runs the same check locally. On drift it saves what it
generated to a `bis-types-*` folder in the OS temp directory and names it, so
you can diff it; a passing check writes nothing there. Delete the folder when
you are done. Anything docker or postgres-meta prints back is shown with URL
credentials and `password=` values redacted.

Bumping the Supabase CLI (`.github/scripts/ci-supabase-cli.sh`) also moves
`POSTGRES_IMAGE` and the postgres-meta digest in `plan.ts` to that release's
images, then `types:gen`.

Both images are pulled from `public.ecr.aws`, and from `ghcr.io` when that
refuses (`plan.ts`, `IMAGE_REGISTRIES`; added 2026-12-27 after the first
registry answered CI's pulls with "Data limit exceeded" and `types:check`
turned `verify` red on main). The fallback asks for the SAME digest, so it is
the same image or none. A run that fell back says so in its log
(`types: pulled the same image (same digest) from ghcr.io, after …`). After a
bump, check the second registry has the new digests too, or the fallback will
have nothing to pull:

```bash
TOKEN=$(curl -s "https://ghcr.io/token?scope=repository:supabase/postgres-meta:pull" | jq -r .token)
curl -s -o /dev/null -w '%{http_code}\n' -I \
  -H "Authorization: Bearer $TOKEN" \
  -H "Accept: application/vnd.oci.image.index.v1+json" \
  "https://ghcr.io/v2/supabase/postgres-meta/manifests/<the sha256:… digest>"
```

`200` means it is there, `404` that it is not; repeat with `supabase/postgres`
(in the token's scope and in the path) for the other image. The `Accept`
header is not optional: these images are OCI indexes, and without it ghcr.io
answers `404` for one that exists. The status is printed with `-w`, not read
off the first header line, because behind a proxy that line is the proxy's own
`200`.

## 7. Restore from a pause

**Applies only while the project sits in a Free organization.** Since
2026-10-08 it is in the paid one, where projects do not pause. Kept for the
day it moves back. Free projects pause after about a week without traffic
[assumption: Supabase's published Free-plan behaviour]. Every CI push is traffic, so this bites only
after a quiet week. Since 2026-10-08 the symptom in CI is the migrations-bis-ci job's apply step (a ready migration PR only)
"Check that the CI project has every migration in this branch" failing with
"Could not read the CI project's migration history" (psql's own message
above it); `screenshots.yml`'s guard says "the project is paused". Nothing
else in CI touches the CI project, so the rest of e2e and all of verify
would pass through a pause.

1. Supabase dashboard > project `bis-ci` > **Restore project**. Wait until it
   reports healthy.
2. Re-run the failed CI run from the Actions tab.
3. If the guard now answers **404** (no `agencies` table) the schema did not
   survive: rebuild (section 8). If it answers **403**, the grants are missing:
   re-run the bootstrap, then compare `default_acl` (section 2).

A project paused for too long cannot be restored [assumption: about 90 days].
Then rebuild.

## 8. Rebuild from scratch

The project is disposable: nothing in it is kept, and every row is made by the
steps above. A lost project is about half an hour.

1. Section 1, a new project. It gets a new ref.
2. If the ref changed, one PR changes it everywhere it is a literal:
   - `.github/workflows/ci.yml`, `migrations-bis-ci`'s apply step env:
     `BIS_CI_SUPABASE_REF`;
   - `.github/workflows/ci-project-setup.yml` env: `BIS_CI_SUPABASE_REF`,
     `NEXT_PUBLIC_SUPABASE_URL`;
   - `.github/workflows/screenshots.yml`'s capture job env:
     `BIS_CI_SUPABASE_REF`, `NEXT_PUBLIC_SUPABASE_URL` and
     `NEXT_PUBLIC_SUPABASE_ANON_KEY` (the new project's publishable key);
   - `.env.example`, this runbook, `CLAUDE.md`, and the comments that name the
     old ref (`git grep odnobiodsftffphuuosz`);
   - once Preview is on this project (`production-isolation.md` Part C):
     Vercel Preview's `NEXT_PUBLIC_SUPABASE_URL`,
     `NEXT_PUBLIC_SUPABASE_ANON_KEY` and a new `preview` secret key in
     `SUPABASE_SERVICE_ROLE_KEY`, then a new preview build. Vercel is not in
     the repository, so the PR cannot do this part.
   `apps/web/ci/ci-workflow.test.ts` fails if the three workflows disagree.
   Merge it before step 3, since the setup workflow runs from the ref you
   dispatch.
3. Sections 2, 3, 5 and 4, in that order: bootstrap, push, parity, seed.
4. Push any branch; e2e's migration check green on its head SHA proves the
   history (nothing else in CI uses this project). A capture
   (`screenshots.yml`) or a Preview sign-in proves the seed and the Clerk
   trust.

## 9. Local development

**Status, 2026-10-04: DONE on danlo's machine** (plan step D7). Both env
files hold the CI project's four Supabase values, and `packages/db/.env`
holds `BIS_CI_SUPABASE_REF`. It was proven live that day: the db suite's
`voice-schema.test.ts` (5/5, through the session-pooler DB URL) and
`opportunities.test.ts` (8/8, through the secret key). The production values
were kept beside each file as `*.prod-backup`, which the `.env*` ignore rule
covers. Any other machine is still refused until it is switched the same way;
see "Local runs refuse production too" above.

Local runs of `pnpm check` and `pnpm --filter web test:e2e` create and delete
rows exactly as CI does, so they belong on the CI project too (CI's own
`pnpm check` and e2e run on local stacks since 2026-10-08, section 11, but this
machine has no Docker to start one): the four
Supabase values in BOTH `apps/web/.env.local` and `packages/db/.env` (one
switched and the other not puts the db suite and the web suite on different
databases), plus `BIS_CI_SUPABASE_REF` in `packages/db/.env` for the CI-only
tools. A local e2e run no longer shares its seeded account with CI (CI's e2e
seeds its own stack), but it still shares this project with other local
runs, Vercel Preview and a screenshot capture: before a local e2e run, check
`gh run list --workflow screenshots.yml --status in_progress`.

**Leftovers on this project are cleared only from this machine.** A local
e2e run that is killed before its teardown (Ctrl-C, a crashed server, an
out-of-memory kill) strands its fixture account rows here, and its logo in
the PUBLIC `brand-logos` bucket. Since 2026-10-08 nothing in CI sweeps them:
CI's e2e runs its fixture sweep (`apps/web/e2e/fixtures/sweep.ts`) against
its own throwaway stack, so in CI only the sweep's Clerk legs (users and
orgs in the shared development instance) do anything. The database and
Storage legs reach this project only from a run whose env names it, which
is a local one. Two ways to clear them, neither needing a new workflow:

- the next local `pnpm --filter web test:e2e` sweeps at the top of its setup
  (anything this suite named, 30 minutes old or more);
- or on its own, report first: `pnpm --filter web e2e:sweep` lists what it
  would delete; set `E2E_SWEEP_DELETE=1` for that one command to delete
  (PowerShell: `$env:E2E_SWEEP_DELETE='1'; pnpm --filter web e2e:sweep;
  Remove-Item Env:E2E_SWEEP_DELETE`).

Leftovers do not break CI any more (CI never reads these rows). They show
up in Vercel Preview's account list, and an orphaned logo stays publicly
readable until it is swept, so sweep after any killed local run.

## 10. Reading a red e2e run

CI publishes **no Playwright traces** (since 2026-10-07). This repository is
public, so its Actions artifacts can be downloaded by any signed-in GitHub
user, and a trace can contain session cookies. The `playwright-traces` and
`screenshot-traces` artifacts no longer exist, and
`apps/web/ci/ci-workflow.test.ts` fails `pnpm check` if a workflow uploads
`test-results/`, a trace, a Playwright report or a `.auth` state again.

1. Read the failing shard's **Playwright** step log (the `e2e` gate names
   the part that failed; each shard's check run is `e2e-shard (N)`, and
   `pnpm --filter web test:e2e --shard=N/4` replays that shard locally). The
   list reporter prints each
   failing test, its assertion and the spec line.
2. To step through it, reproduce locally (section 9's env, and the
   in-progress check above): `pnpm --filter web test:e2e`, or one spec with
   `pnpm --filter web exec playwright test e2e/<name>.spec.ts`. A failed
   spec's trace stays on your machine in `apps/web/test-results/` (gitignored);
   open it with `pnpm --filter web exec playwright show-trace <path>/trace.zip`.
3. Never attach a trace to an issue, a PR or a chat. It is a session.

## 11. The jobs' local stacks (verify since #200, e2e since the change after it; both 2026-10-08)

Neither CI job uses this project for its run. Every verify run and every e2e
run starts its own Supabase stack inside its runner, runs against it, and the
stack is gone with the runner. No database is shared between runs, so neither
job has a repo-wide concurrency group, branches' runs go in parallel, and e2e
starts beside verify rather than after it. Concurrent e2e runs still share
the Clerk development instance (each mints its own users and orgs there, and
none joins Test Client One's org, which holds at most 5 members), the Stripe
TEST account and the CI OpenAI key; the e2e job's comment in `ci.yml` says
why each is safe. (Until this date every verify
waited in one line, `verify-ci-supabase`, for this project: with three or
four runs queued, the last waited about 45 minutes before starting; and
every e2e waited in another, `e2e-ci-supabase`, because all of them shared
Test Client One here.) A red verify still blocks a merge without `needs`:
the ruleset requires both checks green on the head commit.

Since 2026-11-12 `verify` and `e2e` are gate jobs (`.github/scripts/ci-gate.sh`)
over parts that run in parallel; the parts that start a stack are
`verify-db` and each of the four `e2e-shard` runners (`verify-app` and
`migrations-bis-ci` have none). What runs in verify-db, in order (each script's
header has the reasons):

1. `ci-target-guard.sh --before-local-stack`: no Supabase value may be in
   scope yet, so verify never holds this project's secret key.
2. `.github/scripts/ci-supabase-cli.sh`: the Supabase CLI at the version
   `pnpm-lock.yaml` pins for `packages/db` (2.109.1), from its release
   tarball, refused unless its sha256 matches the one pinned in the script.
   Bumping it means changing both; `ci-local-supabase.test.ts` fails if they
   disagree.
3. `.github/scripts/ci-local-supabase.sh`: `supabase start` from a temporary
   workdir holding `packages/db/supabase/config.toml` and **no migrations**,
   excluding the services no suite reaches (realtime, studio, edge
   functions, analytics and the rest; the database, gateway, PostgREST,
   Storage and auth stay — auth only because the CLI prints no API keys
   without it). Then section 2's bootstrap, in one transaction, then the
   branch's migrations by `supabase db push --local`: the same order this
   project was built in, because grants attach when a table is created and
   the CLI starts a stack whose default privileges grant the API roles
   nothing. It refuses a Postgres major other than `config.toml`'s
   `major_version` (17, production's), and only then writes the stack's
   URL, keys and DB URL to `GITHUB_ENV`.
4. `ci-target-guard.sh --local-stack`: the API and DB URL must be on the
   runner's loopback, and the stack's REST API must answer.

Each e2e-shard runs the same steps, with these differences:

- The apply-and-check on this project (section 6), the one place
  `ci.yml` reaches it, is not among them: it is `migrations-bis-ci`'s, for a
  ready PR that adds a migration only.
- Its stack is started with `--trust-clerk-dev-instance`. e2e signs in
  through the Clerk development instance, and every in-account page reads
  through `userDb()`, which hands PostgREST the Clerk session token. The
  script takes the instance's Frontend API domain from
  `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` (base64 of `<domain>$`; it must be a
  `*.clerk.accounts.dev` development domain, today
  `topical-redfish-40.clerk.accounts.dev`, the same one this project trusts
  through section 1 step 2) and enables `[auth.third_party.clerk]` for it in
  the workdir's COPY of `config.toml`. CLI 2.109.1 then fetches the
  instance's JWKS at `supabase start` and hands it to PostgREST alongside the
  stack's own secret [read from the CLI's source at that tag]. The script
  reads PostgREST's running JWKS back with `docker inspect` and refuses the
  stack unless it holds an RSA key whose kid is a Clerk instance id
  (`ins_…`) in the same key object (the stack's own secret is an `oct` key;
  the kid ties the RSA key to Clerk rather than to whatever issuer answered).
- It seeds that stack with `ci:seed:local` (section 4's baseline, refused
  anywhere but the runner's loopback), before Playwright, which builds the
  app with the stack's URL baked in.

Reading a red one:

- **Install the Supabase CLI** red on the checksum: re-run once (a truncated
  download). Red again means the release asset changed after it was pinned;
  that is a finding, not something to re-pin without looking.
- **Start a local Supabase stack** red: its log shows which part failed.
  `supabase start` failing is Docker or an image pull on the runner; the
  bootstrap or a migration failing names the SQL error, and since the stack
  is built from the branch's own files, that error is the branch's.
- **Check that verify-db (or e2e-shard) targets its local Supabase stack** red with
  404: the migrations did not reach PostgREST; with 403, the bootstrap's
  default privileges did not take effect before the migrations.
- e2e's **Start a local Supabase stack that trusts the Clerk development
  instance** red on "PostgREST … holds no RSA key with a Clerk instance kid":
  the trust did not reach
  PostgREST, and every signed-in page would have come back empty. Red inside
  `supabase start` on an OIDC or JWKS URL: Clerk's discovery endpoint did not
  answer; re-run once.
- e2e's **Playwright** red with in-account pages empty or 500 while
  `/dashboard/accounts` renders: the classic "Clerk token not trusted"
  shape (`clerk-setup.md`). Check the stack step's notice names the domain
  and an RSA key with a Clerk kid. If the same commit works on Preview, that
  difference is the finding (section 6, "CI and Preview do not run on the
  same thing").
- **Check the generated database types against the migrations** red
  (verify-db): the branch changed the schema without regenerating
  `database.types.ts`, or main's did and the branch has not caught up.
  Run `pnpm --filter @bis/db types:gen` and commit (section 6).
- **packages/db tests** or **apps/web tests that need a database** red
  (verify-db; `verify-app` runs the rest of `pnpm check` with no stack): as
  before, except that a db test can no longer fail
  from another branch's run, so a failure that moves between re-runs is not
  contention any more. Read it as a real one.

What stays on this project: Vercel Preview, `screenshots.yml`, local runs on
danlo's machine, `ci:seed`, the parity checks, and section 6's rule that
every new migration comes here before production, which e2e's migration
check enforces (section 6).

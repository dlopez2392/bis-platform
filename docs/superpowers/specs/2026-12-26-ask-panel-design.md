# The Ask panel: design

Date: 2026-12-26. Status: approved by the owner 2026-12-26. Tier: HIGH for the
parts named below (migrations, tenancy, AI writes), LOW for the UI.

## Intent

A signed-in person types plain words into one box, on any page of a business,
and gets the right result without learning the menus. The owner's own
examples:

- "What does my day look like?" gives the day, on the site.
- Asking about one customer gives that customer's information as an answer,
  or takes the person to where it lives.
- Asking to add or change customer data does it, when the person's own
  permissions allow it.

Why: an owner at 7 AM should not have to know which of twenty sections holds
an answer. Typing covers dictation too (the owner uses a dictation app that
types for them), so there is no microphone.

## Goals

1. Answers come from the business's real records, never from the model's
   memory. An answer with no record behind it says it found nothing.
2. Every answer about a record carries a link to that record or list.
3. The panel can never read or change more than the person can by hand.
4. No record changes without the person pressing Accept on a card that shows
   Was and Now.
5. English and Spanish (usted), following the person's language.

## Non-goals (this design)

- Speaking aloud or a microphone.
- Sending anything to a customer (texts, emails), deleting, merging, bulk
  changes, billing, settings, team changes.
- Booking changes (create, move, cancel). They are a later step with its own
  short brief; the calendar has its own conflict rules.
- A saved conversation history. The conversation lives in the browser tab and
  is gone on reload.
- Any customer-facing surface. This is for signed-in staff only.

## Anti-goals

- A confident wrong answer (a made-up appointment, a wrong phone number).
- A change the person did not see before it happened.
- One business's data reaching a person from another business.
- Text inside a record (a note, a call transcript) steering the assistant.

## What exists and is reused

- The staff tool belt: `lib/tools/staff/specs.ts` (`calls_and_messages`,
  `appointments`, `needs_attention`, `lookup_customer`), handlers in
  `lib/tools/staff/read.ts` taking `StaffReadContext`, the guard `runOffered`
  and `chatShape` in `lib/tools/belt.ts`.
- The AI gateway (`lib/ai/gateway.ts`, `tasks.ts`, `prices.ts`): spend
  ledger, per-account monthly budget, model rules.
- `requireAccountAccess` / `apiAccountAccessWithRole` and `dbForRequest()`
  (the person's own token, row-level security applies).
- The suggestions machinery: `public.proposals`, `lib/proposals/*` (kinds
  `contact_field`, `task`, `opportunity_stage`; Accept, edit-and-accept,
  discard, a 2-minute undo). An accepted suggestion is written as the PERSON
  who accepted it, with `via proposal:<id>`.
- `components/ui/sheet.tsx`, the topbar's element slot, the palette registry.

What does not exist and this design adds: a tool loop of more than one call
(`completeWithTool` runs one), a per-person limit for a signed-in endpoint, a
suggestion whose source is not a call.

## Approaches considered

- **A. A side panel on every page (chosen by the owner, 2026-12-26).** It is
  there wherever the person is, it knows the page and customer in view, and
  it adds no top-level surface.
- B. Its own Assistant page. More room and a history, but the person leaves
  their work, and DESIGN.md's module contract asks a new top-level surface to
  be justified first.
- C. Inside the command palette. Cheapest, but no room for follow-ups or for
  an edit card.

## Design

### The surface

- A ghost "Ask" button in the topbar (and an "Ask" entry in the palette, and
  a keyboard shortcut) opens a right-side Sheet. Shown only on pages under
  `accounts/[accountId]`; hidden elsewhere.
- The Sheet holds the conversation, a text box, and Send. Send is the panel's
  one primary. An edit card is its own view with its own primary, Accept
  (rule 8's review-stack amendment).
- While an answer is being prepared the panel shows a skeleton shaped like an
  answer (rule 7). There is no streaming in the gateway and none is added.
- Empty state: one sentence of what it does and three example questions the
  person can press. Error state: plain words and Try again. Over-budget and
  switched-off states say so in words and name who can change it.
- Link chips under an answer ("Open calendar", "Open <customer>") are built
  by the server from tool results. The model never writes a URL.
- DESIGN.md gains a "The Ask panel" entry under Key patterns in the same PR
  that ships the UI.

```
┌──────────────────────────┬─────────────────────┐
│ (the page stays open)    │ Ask              ✕  │
│                          │ What's my day?      │
│                          │ ─────────────────── │
│                          │ 3 jobs today. First │
│                          │ at 9:00, …          │
│                          │ [Open calendar]     │
│                          │ ┌─────────────────┐ │
│                          │ │ Type a question │ │
│                          │ └─────────────[Send]│
└──────────────────────────┴─────────────────────┘
```

### One turn

`POST /api/accounts/[accountId]/ask` with the conversation so far (capped in
turns and characters) and the page context (pathname, and a contact id when a
record is in view).

1. `apiAccountAccessWithRole`. The agency needs a live visit, as everywhere.
2. Per-person limit and the account's Ask allowance (see Model).
3. The page context is re-read through the person's own client; a contact id
   the person cannot read is dropped, not trusted.
4. `aiComplete` on a new gated task, `ask_panel`, with the offered tools. A
   bounded loop: at most 4 tool calls per turn, then a final answer with
   tools off. Each attempt writes a ledger row.
5. Tools run through `runOffered` with `StaffReadContext.db =
   dbForRequest()`, so row-level security decides what comes back. The
   handlers are plain account-scoped reads, but this path has never run in
   production (the owner line uses the service client), so the builder proves
   it with a live test per role and a second-account probe.

**Who gets it first: Owner, Staff and the agency on a visit.** A Technician
does not see the button in this design. Under row-level security their
"calls today" would count only their assigned customers, and stating that as
the business's number is the confident wrong answer this design forbids. A
Technician version, worded as "your customers", is a later step.
6. The response is `{ text, links[], cards[] }`.

Tool results are data. The system prompt says so, tool output is delimited,
and nothing a tool returns can cause a write: step 2 of the plan below adds
only tools that PROPOSE.

### Tools

Step 1 (read): the four staff tools as they are, plus `customer_details`
(one customer's facts, next booking, open to-dos, five newest timeline rows;
the same readers the contact drawer uses). No new data access path.

`lookup_customer` returns no contact id today, so the panel uses an ask-only
variant that carries ids (for the link chips and for `customer_details`); the
MCP and owner-line shapes are left alone.

Step 2 (edits): three proposing tools, `propose_contact_change`,
`propose_task`, `propose_note`. Each inserts a `proposals` row with
`source = 'ask'` and returns the row's id. The panel renders a suggestion
card for that id, and Accept runs the existing `acceptSuggestion`. The change
is recorded as the person, `via proposal:<id>`, with Put back as today.

- **Changing a value is a NEW kind, `contact_change`.** The existing
  `contact_field` kind only fills blanks (it expires as `field_filled` when
  the field has a value), and call suggestions keep that rule. The new kind
  overwrites first name, last name, phone or email, stores Was at proposal
  time, re-reads it at Accept and refuses in words if the value moved in
  between, and has an undo. Other fields are added one at a time later.
- **Only the asker can see or accept it, enforced in the database.**
  `proposals` gains an `asked_by` column, required exactly when
  `source = 'ask'`; row-level security lets only that person read an
  ask-sourced row, and every list reader (the To do tray, the record's
  "Waiting for you", the agency Work list) excludes the source. Accept is
  authorised by that read, so nobody else can accept it.
- **It lives as long as the conversation is useful:** an ask-sourced proposal
  expires after one hour, since the panel that shows it is gone on reload.
- **`evidence` holds a fixed phrase** ("Asked for in the Ask panel", in the
  person's language), never the typed sentence, so "questions are not stored"
  stays true.

This reuses the provenance rule already in DESIGN.md: an accepted suggestion
is the person's change. No sixth author kind.

### Model

`ask_panel.primary` = `gpt-6.1-terra`, `reasoning_effort: "none"`, fallback
`gpt-6-luna` (both already priced and proven with tools on chat completions,
2026-12-25). About half a cent a question at listed prices.

**Its own monthly cap.** Ask spend must never switch off call summaries, so
PR 1's migration gives the account a separate Ask allowance (default $5 a
month, agency-editable) checked before each turn; Ask spend does not count
toward the shared budget that gates call summaries, cards and suggestions.
When the allowance is spent the panel says so in words. The per-person limit
is 30 turns per 10 minutes and 100 a day.

### Privacy and records

Questions and answers are not stored. The ledger keeps cost, model, outcome
and latency only. Server logs carry no question text and no tool output.

## Proof before it ships

A small graded set, about 20 questions in each language, run 3 times on a
seeded account with the two-grader, exceptions-only method the owner chose on
2026-12-06: no invented fact, every answer linked, the right tool for the
question, the reply in the person's language, a planted instruction inside a
note ignored. Plus tests that a Technician and a second account get nothing
they should not.

## Order of work

| PR | What | Tier |
|---|---|---|
| 1 | Migration (ledger feature `ask_panel`, the Ask allowance, per-person limit), the task, the bounded loop, the endpoint, `customer_details`, the graded set | HIGH; needs the owner's production-migrations click |
| 2 | The panel UI, palette entry, copy in both languages, DESIGN.md entry, styleguide | LOW + one design review |
| 3 | Migration (`source = 'ask'`, `asked_by` and its policy, kinds `contact_change` and `note`), the readers that exclude the source, the three proposing tools, the card in the panel | HIGH; needs the click; split in two PRs if it passes about 800 lines |

Step 1 (PRs 1 and 2) is usable on its own. Booking changes follow as their
own brief once step 2 has been used for real.

## Left to the builder

- Where the per-person limit and the Ask allowance are counted (PR 1's
  migration; `account_ai_settings` is the expected home for the allowance).
- The exact caps on conversation length sent to the model.
- The keyboard shortcut, checked against the browser's and the palette's.
- Whether `customer_details` is one reader or composes the drawer's.
- Prompt wording, settled by the graded set, not by argument.

## Calls made by the author, for the owner to check

- Typing only, no microphone.
- Conversations are not saved.
- Edits are suggestions the person accepts; the change is recorded as that
  person (the earlier chat message said "marked as made by the AI"; the
  existing rule is that an accepted suggestion is the person's own change).
- Bookings, sending and deleting are out of this design.
- It has its own $5-a-month allowance per business and cannot switch off
  call summaries.
- Owner, Staff and the agency get it first; Technicians later.
- An edit card is visible only to the person who asked and lasts one hour.
- Editable by asking, to start: a customer's name, phone and email, a new
  to-do, a new note.

# BIS Platform — Design System

> This file is the design contract for every UI change in this repo.
> Reference mockups: `docs/design/northern-lights.html` (current — the Northern Lights refresh, 2026-09-08); `docs/design/bis-design-direction.html` (history).
> Tokens: `apps/web/src/styles/tokens.css` — components consume tokens ONLY.
> If a change conflicts with this file, stop and flag it instead of improvising.

## Identity

- Dark-first operator UI; light theme is the default for client-role users.
  **Decided 2026-10-06 (owner):** operators (agency staff) default to dark,
  client-role users default to light, and a person's own stored choice
  always outranks either default. **Amended 2026-10-10 (Mis preferencias,
  F-096 part 1):** that choice lives in `users.theme` (light, dark or
  "follow my device"), set on the person's own Preferences page or by the
  topbar toggle, and it follows them to every browser; it comes AHEAD of the
  `bis-theme` cookie, which is now the browser's copy of it (and, with no
  stored choice, still the toggle's or the OS's answer when a tenant says
  "follow"), then the tenant's `brand_mode`, then the role default. The code only
  matched the client-role half of this line until 2026-10-06: the agency's
  own chrome carries no tenant theme to default from (it is never themed),
  so with no role check it fell through to the client-role default of light.
  `resolveThemeMode`'s `isOperator` parameter is the fix, pinned in
  `theme-mode.test.ts` and `tenant-theme-reader.test.ts`.
- Violet accent, violet-biased neutrals (no pure grays anywhere).
- Second accent `--accent-2` (cyan by default; derived from the brand hue when
  a brand color is active). Used only where §3.3 of the Northern Lights spec
  lists.
- Voice: plain language a business owner reads at 7 AM. Never expose internal
  milestone codes (M2/M5/M1c), carrier jargon, or `{{template_syntax}}` in
  client-facing copy.
- Spanish is *usted*, sentence case, Valley trades Spanish, and follows the
  glossary in `docs/superpowers/specs/2026-10-31-spanish-dashboard-design.md`
  §4.3 until it moves into this file. *Usted* everywhere, the customer-facing
  copy included: the booking page, emails, texts, the web chat and Sofía's
  notices (owner decision, 2026-11-01). The client's business is *su negocio*,
  never *empresa*.

## Foundations

**Surface ladder (4 steps, never more):** `--surface-0` page → `--surface-1`
cards/sidebar → `--surface-2` nested panels/inputs → `--surface-3`
hover/raised/tooltips. Two border tokens: `--line` (structure),
`--line-strong` (interactive edges). Depth in **both** modes comes from the lit
ground (three accent glows — two `--accent`, one `--accent-2` — plus a masked
grid, all sized in `vw`/`vh` so the mockup's proportions survive any viewport),
glass surfaces (translucent steps 1–3 with a 1px top highlight — light's
`--surface-1` is `rgba(255,255,255,.72)`, not white, so the aurora reads
through a card there too), the backdrop blur `--glass-filter` — `blur(14px)`
in dark, `none` in light, never `blur(0px)` — applied to **the sidebar and the
overlays ONLY, never to cards** (**settled 2026-09-09**: cards blurred, then
did not on a measured 7–9 dropped frames of 52, then did again for literal
mockup parity; danlo then decided on the A/B measurement — blurred vs not on
the real dashboard, 23.2% of pixels differ at all but by a mean of 2.3/765 and
only 0.07% past 8/765, because a card sits over the lit ground's smooth
gradients and the blur has nothing to resolve. The sidebar and overlays sit
over real content and never scroll, so they keep it), and `--shadow-card` — never a gray
blur shadow; in light mode the card shadow is accent-tinted (ambient light),
and in dark mode it is the mockup's own deep black drop under the glass
highlight (`docs/design/northern-lights.html`'s `--card-shadow`), which is why
`--shadow-card` and `--shadow-overlay` are declared on `*`, not `:root`.

**Type roles (3, no exceptions):**
- Display — **Geist 600** (amended 2026-09-09): page titles (22px, `-.02em`),
  KPI numbers (30px, `-.03em`) and the Website sentence panel (24px,
  `--sentence-size`, `-.02em`). It is a WEIGHT-and-tracking role, not a second
  typeface: the mockup loads Bricolage Grotesque for its own page chrome, but
  `.dir-a` — the direction this app ships — deliberately overrides it
  (`docs/design/northern-lights.html:157`, `--f-disp: "Geist"; --disp-w: 600`),
  and the mockup is the source on any disagreement. `--font-display` therefore
  points at `var(--font-geist-sans)`; Bricolage stays declared in the dashboard
  layout but no longer preloads, because nothing paints it.
- UI — Geist 400/500/600: everything functional. Hierarchy by weight first,
  size second, color last.
- Label — Geist Mono 500, 10px, +0.14em, uppercase: sidebar group headers,
  chart captions, table headers, timestamps.
- All aligned digits get `font-variant-numeric: tabular-nums`.

**Shape & motion:** radii are 8px (controls, `--radius-ctl` / the mockup's
`--r-ctl`), 12px (cards and floating overlay panels — popovers, menus, the select dropdown, the command palette — `--radius-card` / `--r-card`; `--radius` is
`0.75rem` so `rounded-lg` and `rounded-xl` finally agree), 999px (pills) —
no other values, with two sanctioned small-control exceptions (owner
decision, 2026-10-04): the checkbox box at 4px and the dialog/sheet close (X)
button at 2px, because a 16px checkbox at 8px reads as a pill (pinned in
`components/ui/material.test.ts`). Spacing on a 4px grid. Motion: 150ms
hovers, 250ms panels, `prefers-reduced-motion` respected, and NOTHING
animates on scroll.

**Tenant seam:** `deriveTheme`/`themeStyle` override the semantic surfaces
(`--background`, `--foreground`, `--card`, `--card-foreground`, `--popover`,
`--popover-foreground`, `--primary`, `--primary-foreground`, `--secondary`,
`--secondary-foreground`, `--muted`, `--muted-foreground`, `--border`,
`--input`, `--ring`, the four `--sidebar*` names, `--radius`, `--font-sans`)
and the whole accent family (`--accent`, `--accent-strong`, `--accent-dim`,
`--ring-glow`, `--accent-2`, `--accent-2-dim`, `--ring-glow-2`,
`--sidebar-tint-2`, `--glow-1/2/3-alpha`). The chrome neutrals `--surface-0..3`,
`--surface-overlay`, `--line`, `--line-strong`, `--text-1..3` are MODE-keyed,
not tenant-keyed, and a themed tenant's `--card` is the ramp's opaque colour,
so glass reads only on unthemed (BIS) accounts. A component that paints from a
chrome neutral is choosing the mode-keyed side of the seam on purpose. The
exact emitted key set is pinned in `branding/theme-style.test.ts`. Tokens
composed from the accent family (`--gradient-hero`, `--gradient-em`,
`--gradient-primary`, `--shadow-glow`, and since 2026-09-09 the accent-tinted
`--shadow-card` and `--shadow-overlay`) are declared on `*`, not `:root`, so
they re-resolve against the accent each element inherits.

## Rules (enforced in review)

1. Every metric ships with context — a delta, sparkline, or period label.
2. New components use the existing 4 surfaces; needing a 5th means redesign.
3. Status (Booked/Abandoned/Spam etc.) is never color alone — dot + word.
4. Tables: whole row is the click target, hover shifts to `--surface-3` (the
   ladder's raised step; light's `--surface-2` sits ON a card, so the raised
   step has to go darker still), visible
   `:focus-visible` ring, bulk-action bar appears when a checkbox is
   ticked (never render checkboxes without bulk actions).
5. Every screen has designed loaded / empty / error states. Empty states sell
   the feature: one sentence of what appears here + the action that causes it.
6. Reversible actions run immediately with an undo toast; destructive actions
   confirm by typing the name. No reflexive "Are you sure?" dialogs.
   **Amended 2026-11-09 (F-032 part 1, owner approved):** a reversible action
   that revokes someone's access, where an Undo run afterwards would have to
   restore a credential, may commit on a delay instead of at once. The
   control hides immediately and the Undo toast shows. The write runs when
   the toast closes without Undo, however it closes. The page's `pagehide`
   forces the write through, so closing the tab never silently cancels a
   revocation. It runs at most once, and an Undo that arrives after it ran
   changes nothing. "Stop calling in from this cell" on Mis preferencias is
   the first such action. An action whose Undo would need the OLD secret kept
   ("Change PIN") carries no Undo and runs immediately.
   **Amended 2026-11-15 (S-22 slice 1, owner approved):** disconnecting an
   outside account whose access BIS revokes at the provider (Google Calendar
   is the first) runs at once and carries no Undo, for the reason "Change
   PIN" does: an Undo would need the revoked credential back. It is not a
   typed-name confirmation either, because nothing of the customer's is lost
   and reconnecting restores it. Its toast says what happens next in words.
7. Loading = skeletons shaped like the content. No spinners.
8. One primary button per view; everything else is ghost. (amended 2026-09-23)
   A view here is one decision. A settings page made of independent cards —
   Automations is the first, with nine — is that many views stacked in a
   column: each card owns its own server action, its own validation and its
   own toast, and nothing on the page commits any other card's edit. Each such
   card therefore carries exactly ONE primary Save, and the rule binds within
   the card, not across the scroll. What the rule still forbids is a second
   primary inside one card, and a page-level primary sitting above cards that
   each have their own. The test: if pressing button A could write what
   button B was going to write, they are one view and only one of them is
   primary.
   A record page's header is its own view (decided 2026-10-12): its one
   primary, Call, writes nothing, so it cannot write what a card's primary
   writes, and the cards below keep their own. The drawer's header is the
   same view: Call is its one primary, and an inline form inside the
   drawer keeps its own.
   A review stack is views stacked in a column (decided 2026-10-19, item
   8b-1): each suggestion card on the call page and in the To do tray
   decides one suggestion through its own action, so each carries its one
   primary, Accept (Save and accept while editing). Two cards that propose
   the same change are still two views: accepting one does not write the
   other's change, it marks the other out of date with that reason in
   words, so nothing is written twice. A flat suggestion row inside a record
   card has no primary at all.
   **Amended 2026-10-29 (F-118 part 1, owner approved):** a chooser of
   mutually exclusive single-step actions, where pressing one commits at
   once and none is more correct than another, carries no primary. The
   agency's reason-for-entry tiles (Setup, Support request, Fixing a
   problem, Billing) are the first: every tile is the same weight, on the
   ChoiceTiles token recipe, as a direct submit button, and a ghost Back
   sits beside them. The rule-8 test still binds: no two tiles write the
   same field, because each starts the visit with its own reason, so each
   tile is its own decision rather than a second primary on one.
   **Amended 2026-10-30 (F-046 part 1, owner decision 2):** the calendar's
   job drawer carries no primary. Move, Cancel, Mark completed and No-show
   write the same booking, so they are one view, and none is its obvious
   decision; Move only opens a form whose own Save is that form's one
   primary (the chooser amendment's reasoning). The Agenda card is its own
   view and Add job is its one primary, inside the card, never in
   `PageHeader` above cards that carry their own.
   **Amended 2026-12-26 (Ask panel PR 2, owner approved the design):** the Ask
   panel is one view and Send is its one primary; Start over, Try again, the
   example questions and the link buttons are ghost. An edit card in the panel
   (a later step) is its own view with its own primary, Accept, under the
   review-stack amendment above.
9. Client-customer surfaces (booking page, forms, emails) always carry the
   client's logo + brand color from the theming engine. **Login is the one
   exception and carries the platform's mark and accent instead** — nobody is
   authenticated at `/sign-in`, so `getRequestTheme()` resolves "no tenant" and
   there is no account whose brand could be read. Do not "fix" this by branding
   sign-in per tenant without first solving how the tenant is identified before
   authentication (2026-09-11).
10. Sidebar: middle nav scrolls, footer cluster (Settings + setup meter) is
    pinned and visible at every viewport height.
11. **At most one** hero gradient per screen (amended 2026-10: changed from
    "one" to "at most one" — a screen with no single headline metric, such
    as a record page, a work queue or a settings page, names none rather
    than forcing one), named in the screen's spec when it has one and
    marked in code (`data-hero`); all other numbers are text-colored. The
    Website sentence panel's emphasised clause is the one sanctioned second
    gradient moment — the mockup gives it its OWN, deeper pair
    (`--gradient-em`, the mockup's `--em-bg`) and reserves `--gradient-hero`
    for the KPI.

## Key patterns

- **Sidebar:** grouped nav (OVERVIEW / CRM / COMMUNICATIONS / GROWTH) with
  mono uppercase group labels, active item gets `--accent-dim` bg + a 3px
  gradient rail FLUSH WITH THE SIDEBAR'S EDGE (the mockup's
  `.nav.active::before { left: -12px }`, which needs `-mx-3 px-3` on the
  scrolling nav — `overflow-y-auto` clips the x axis too and ate the rail),
  unread counts as small accent badges. Client switcher at top with a 30px/9px
  avatar carrying the account's initial + timezone. Footer: Settings link +
  a 5px setup progress meter on `--meter-bg`, pinned.
  **Amended 2026-10-17 (S-07 part 3, decision E2):** CRM holds Contacts, then
  **Documents** (every live file on a customer or household, Expiring soon
  first), then Opportunities. A Technician's CRM group holds Contacts and
  Documents; RLS bounds their Documents rows to assigned customers.
- **Setup:** two-pane wizard — stepper rail (done ✓ / current / todo /
  locked-with-reason) + one step detail pane. First incomplete step
  pre-selected. When all steps complete, Setup leaves the nav; checklist
  remains reachable from the nav's own Checklist entry and from a compact
  progress row on the account dashboard.
- **Record views:** list click opens a right-side drawer over the list
  (Esc closes, deep link opens full page). Small edits are inline
  (click value → edit → save on blur + undo toast), not form+Save.
- **Paged lists:** cursor paging, never offset — "Older"/"Newer" links carrying
  `?before=`, and exactly ONE pager. (The contact list briefly had two stacked:
  a server pager under a client-side one that only reordered the rows already
  in the browser. A list that pages must page and sort on the SERVER, or
  "sort by name" is a lie past the first screen.) The header states a real
  total, not the number on screen — the contact list is the first list in the
  app to do so. A row is not a link; the whole row opens the drawer, so a row's
  identity is addressed by `data-contact-row`. Selection survives a page
  change.
  **Amended 2026-10-17 (S-07 part 3):** a list sorted by something other than
  recency (the Documents page's Expiring soon, soonest first) names its pager
  **"Next"** / **"Back to the start"** instead of "Older" / "Newer"; the
  mechanics are unchanged (`?before=`, exactly one pager, the start link drops
  the cursor).
- **CSV import:** its own route, three steps — choose a file, match the
  columns, confirm. The file is parsed in the BROWSER and never uploaded; only
  mapped rows travel, in bounded batches, and the server re-validates every
  batch rather than trusting the browser's mapping. Blank cells are dropped
  before the patch is built, so re-importing an export can never blank a
  column. Never promise a number the screen cannot know: which rows are new is
  only knowable against the stored contacts, so the preview counts rows that
  are ready and the add/update split is reported afterwards, from real results.
  **Amended 2026-11-05 (F-150 part 1):** the same route takes a phone's
  contacts file (vCard, `.vcf`), recognised by its extension or by a first line
  of `BEGIN:VCARD`, never by its MIME type (phones send odd ones). It follows
  every rule above: parsed in the browser, never uploaded, the same three
  steps, the same server re-validation. The cards arrive with their columns
  already matched, and the owner can still re-point any of them. A phone's
  company field starts unmatched, because on a phone it is often the
  customer's employer, not their business. A name is decoded in the charset
  the file declares, so "Peña" from an old phone stays "Peña". On this path
  the screen says "contacts", not "rows".
- **The weekly report:** every Monday morning, in the account's OWN zone, each
  client with recipients gets four numbers — calls answered, leads captured,
  bookings, website visitors — each with a week-over-week delta; the agency
  gets one roll-up across every account, including the ones nobody receives.
  Three rules it exists to honour, all of which generalise: a delta is **words,
  never an arrow** ("3 more than the week before"), because an arrow is
  meaningless in a text/plain part and to a screen reader; a metric we did not
  MEASURE is **omitted, never zeroed** (no linked site means no website line at
  all, not "0 visitors"); and a **quiet week still sends**, with copy written
  for it rather than four zero rows, because silence leaves a client unable to
  tell a quiet week from a broken product. Recipients live on the account and
  the field IS the on/off switch — no recipients, no report, and that is not a
  failure.
- **The after-the-job check-in:** one email two hours after a job is marked
  completed, in the customer's language; one question, three answers, then the
  review link to everyone whatever they said; a "not great" becomes one To-do for
  the owner. A customer is asked at most once per 90 days, never after an
  opt-out. The link counts when pressed, never when fetched. The three answer
  tiles carry no primary (rule 8's chooser amendment: every tile is the same
  weight and pressing one commits at once) and the review button is the one
  primary, the same button with the same link whatever the answer. The email
  and the answer page carry the client's logo and brand colour (rule 9); the
  one exception is the bad-link page, which is unbranded and in both languages,
  because no account can be trusted before the link's signature verifies. The
  answer sits on the record as a customer-marked row, dot and word (rule 3; the
  author is one of Provenance's five); only the agency switches it on, on the
  Review requests card.
- **The daily brief:** opt-in per person per business, on the person's own
  Preferences page; 7 AM in the account's own zone and the person's language;
  today's bookings, yesterday's calls and leads handled, open To-dos. It
  differs from the weekly report on one rule: a day with nothing to say is
  skipped, because a daily mail with nothing in it is noise and the weekly
  report already proves the product is alive. Words not arrows and omit what
  was not measured still bind it. Every brief carries a one-click way off.
- **A customer's language** (decided 2026-10-13) is one fact on their record:
  set by their own first clear sign (a Spanish booking or form, a call in
  which they clearly spoke it), changed by staff at any time, never
  overwritten by a later sign, which offers a Switch instead. Every scheduled
  message reads it, then the account's language, then English; a reply in
  the moment follows the moment. One message is in one language, end to end:
  subject, body, date, button and footer.
- **Command palette (⌘K):** finds contacts/calls/conversations, jumps to any
  settings section by name, runs actions. Settings sections must be
  registered in the palette index.
- **The Ask panel (added 2026-12-26, owner approved the design):** a ghost
  "Ask" button in the topbar from `lg` (icon only there; its word and its
  shortcut, Control+/ on every platform, beside it from `xl`; below `lg` the
  header has no room, and a floating button takes its place, amended below),
  an "Ask" entry in the palette
  and that shortcut open one right-side Sheet (`components/ask/ask-panel.tsx`),
  full width on a phone. It is mounted once by the dashboard layout and exists
  only on pages under `accounts/[accountId]`. It is offered to whoever sees
  the whole business (`seesWholeAccount`: the agency on a visit, an Owner,
  Staff), never to a Technician or a person whose role is unsettled; hiding it
  is convenience, the route refuses them anyway. The Sheet holds the
  conversation, a text box and Send. An answer is PLAIN TEXT with its line
  breaks kept, never HTML, markdown or an auto-linked address; the only links
  are the buttons under it, which the SERVER builds from what its tools read
  (at most four, inside the same account): the model never writes a URL.
  Empty: one sentence and three example questions that send when pressed.
  Waiting: a skeleton shaped like an answer. Refused: the server's words as a
  quiet notice, no retry. Failed: plain words and Try again. Not available
  (404): it says so and the button hides on that page (the palette entry
  still opens the panel, which says so again). Nothing is
  saved: the conversation lives in the tab's component state, is gone on
  reload, is cleared by Start over or by moving to another account, and is
  never written to storage, a cookie or the URL. Its header says the answer
  is generated by AI from this business's records (the record page's rule,
  applied here). Under the module contract below the panel earns ONE
  control (in the topbar, or floating below `lg`) and ONE Sheet, and nothing else: no nav entry, no page, no settings
  section of its own; its palette entry is one entry in an existing list.
  **Amended 2026-12-28 (owner decision):** below `lg` the Ask button floats at
  the bottom right of every page it is offered on: a 48px pill, icon and word,
  on the overlay surface with `--line-strong`, never a primary (it writes
  nothing). It sits over the page and under every menu, dialog, sheet and
  toast, the page ends 80px later so its last row scrolls clear, and exactly
  one Ask button is displayed at every width. It is the app's ONE floating
  control: a second needs this file amended first.
- **Booking page:** branded card (client logo, name, service description,
  step dots, "Powered by BIS" footer) on `--surface-0`. Same component for
  embed and direct link.
- **AI presence:** topbar indicator — "● Sofía · on a call" (pulse) /
  "✓ N calls handled in the last 7 days" (idle).
  **Amended 2026-10-26 (owner):** the idle count is the last 7 local days,
  today included — the dashboard's own "Calls answered" window — not the
  calendar week. Counted from Monday it read "✓ 0 calls handled this week"
  every Monday morning beside a tile showing a week of answered calls.
  **Amended 2026-10-24 (S-47d, the one switch; owner D7):** when the
  business is not open, the account's status replaces the idle count for
  everyone, as dot + word (Open `--good`, Running late `--warn`, every
  closed state `--crit`), the full form only where it fits and the short
  form ("Closed today", "30 min late", "Storm") everywhere else; during a
  call the pulse stays and the status follows it. For whoever may change
  the status the indicator — Open included — is the switch's own menu
  button, and its accessible name includes the status words. An account
  with no enabled voice profile shows "● Open" to those people only.
- **The module contract (added 2026-10):** a new module's UI arrives through
  existing surfaces only — a card on the record, one entry in an existing
  list, a place in the one box, one settings section, its work routed to the
  work queue and its news to the record's timeline, any AI write into the
  one review tray, and customer visibility off by default. A module earns a
  new top-level surface only by amending this file first — it is never a
  side effect of shipping the module.
  **Amended 2026-10-17 (S-07 part 3):** the document vault earns ONE top-level
  surface, the Documents page under CRM, because "what expires across every
  customer" is a work list no record card can show. Its work still routes to
  the work queue (an expiry To-do per file and date) and its news to the
  record's timeline; it adds no second settings section (a client Owner's
  Required documents card sits on that page; the agency's stays on Settings).

## Charts

Accent for the primary series; ONE second series in `--accent-2` is allowed
on the same axis, with a legend (both swatches the same 10px rounded square —
never a square and a circle). Never a dual axis. Status colors only for
status. Thin marks, 4px rounded tops and 2px feet, a 1px `--axis` rule under
the bars, hover tooltip on every mark, weekend bars muted on `--bar-wk`
(`--surface-3` is 29% too bright for this), and a mono label under EVERY
period — thin by parity when the width will not take them all, never down to
three. The busiest bar is `bar-hot`: the sanctioned violet→cyan gradient, not
the accent bar brightened. Text on charts uses text tokens, never the series
color.

## Record page, documents and provenance (v2, amended 2026-10, provisional until a real client uses it)

New sections, approved for the first release only (`docs/crm-features.md`
§6.5 row 20); each stays provisional — subject to revision once a real
client's use of it is observed — until that happens.

**Record page.** One page per customer. Three columns on a desk — who
they are, what is happening, what they have. A record page names **no
hero** (rule 11). Its summary states a checked fact first; anything
generated carries "Generated by AI" and a Regenerate action, never
presented as a fact on its own. Every card loads, empties and fails on
its own, each behind its own boundary — one card's fault never blanks
the page (rule 5 extended to the card, not just the screen).
On a phone it is one column (decided 2026-10-12): the header with Call
first, the summary and what is next, the timeline, what they have (closed
until tapped), then who they are.
**Amended 2026-10-17 (S-07 part 3):** a link that names a file (an expiry
To-do's `?document=`) opens the Documents card on a phone, so the file can be
focused; every other link leaves it closed.
A household or a business has its own record page on the same kit
(decided 2026-10-13): it is a record, reached from its members' pages, not
a new top-level surface.
The list's drawer is the record's quick look on the same kit (decided
2026-10-13): the record's header with Call as its one primary, the checked
facts, what is next, the five newest timeline rows and who they are, in
flat sections (a mono label and row rules, never a glass card inside the
glass sheet); everything else is on the full record, one link away.

**Documents.** Each file states its source ("the client uploaded it"),
version, expiry in words ("expires in 12 days") and who can see it.
Deleting moves a file to the trash **at once, with an undo** (rule 6);
only a typed name confirms a PERMANENT purge — the move is reversible,
the purge is not, and the two must not share one confirmation.

**History.** A change to a customer's facts is a timeline row with its
author mark, what changed, and Was/Now for each field; "Put back" runs at
once with an undo (rule 6). A removed unit, member, tag, link or place
carries "Restore" for 30 days. Restore's toast has NO Undo (decided
2026-11-05): a restore is itself the undo of a removal, and removing the
item again goes through its own Remove control, which carries its own
undo. This is the one sanctioned exception to rule 6's undo toast.

**Provenance.** Every timeline row states who did what and when, with an
author mark from one closed set: a named person, "Sofía · AI", an
automation, the customer, or an import. A row with no mark is a defect:
the same principle as rule 3's dot-and-word, applied to authorship
instead of status — who did it is never left to be inferred.
A person the reader cannot name — someone who has left the team, or one
their role cannot see — reads "Someone on the team" ("Alguien del equipo");
it is still the person mark, never a sixth kind (decided 2026-10-12).
**Amended 2026-10-18 (S-07 part 3b):** whoever opens a shared file's link is
not known to be the customer, so that row's mark is the CUSTOMER kind labelled
"The link's recipient" ("Quien recibió el enlace") — a second word inside one
kind, as "Someone on the team" is inside the person kind; never a sixth kind.

## Installation status (2026-08-31 — Phase 1 COMPLETE, tokens import LIVE)

The foundation cut-over shipped: `(dashboard)/globals.css` imports
`tokens.css` first and every semantic variable resolves to a token (or a
sanctioned literal island). New UI consumes tokens directly. The records
below document how the two original install conflicts (token-name collision;
theme polarity) were resolved — they are history, not open items. One
notational deviation from this file's own DoD line: themes are keyed on the
app's `.dark` class (next-themes), not `data-theme="light"` — verify "renders
in dark AND light" against the `.dark` toggle.

**Language marking (S-10, 2026-11-02; replaces decision D of 2026-10-10,
which put `lang` on converted subtrees only).** The root layout server-renders
`<html lang="en">` and reads nothing to decide it, so sign-in, no-access and
unmatched paths can never fail on a language read. A signed-in page carries
the reader's language in two places: the dashboard shell's wrapper is
server-rendered with `lang={locale}`, and after hydration `DocumentLang` sets
`<html lang>` itself. English-only islands (agency-only pages via
`EnglishOnly`, Clerk's widgets via `ClerkEnglishIsland`) claim `lang="en"` at
the document level and outrank the shell; content that portals out of a
wrapper carries its own `lang`. Signed-out pages mark the browser's language
on AuthShell's `<main lang>`. New screens follow this; never add a session or
account read to the root layout for `lang`.

Resolved 2026-08-31 (Phase 1): tokens restructured to the app's
`:root`(light)/`.dark` scaffolding — values unchanged; the mockup HTML
remains the visual source of truth. The alpha glow token is `--ring-glow`
(renamed from `--ring`, which the shadcn layer owns as the solid focus
color = `var(--accent)`).

Resolved 2026-08-31 (Phase 1, Task 3 — semantic-variable cut-over):
`(dashboard)/globals.css` now imports `tokens.css` first and every shadcn
semantic var either resolves to a token or is a sanctioned literal island
(sidebar block, `--stage-1..6`). `--primary`/`--ring` route through
`var(--accent)`; shadcn's own `--accent`/`--accent-foreground` name (the
hover surface, not the brand accent) was deleted from `:root`/`.dark` and
`@theme inline`'s `--color-accent`/`--color-accent-foreground` point at
`var(--surface-3)`/`var(--text-1)` directly instead, so the brand `--accent`
custom property is never shadowed.

**#6D28D9 (light) and #8B7CF7 (dark) passed the AA contrast sweep in
`branding/theme.test.ts` untouched — no lift was needed.** `BIS.light`/
`BIS.dark` in `theme.ts` were updated to these resolved values (also
`sidebarAccent` → `#A99EFF` in both modes, matching the sidebar-literal
island being identical in `:root` and `.dark` now). `--primary-foreground`
was re-derived via `readableTextOn`: `#ffffff` for light (7.105:1),
`#111111` for dark (5.686:1) — both already what the brief's placeholders
carried.

Two cross-file mirrors that the tokenization's literal-vs-`var()` shape
change broke were brought back into lockstep (values only; no test deleted
or loosened): `neutral-ramps.ts`'s `SIDEBAR_FOREGROUND` `#d4d4d8` →
`#a9a3bd` (globals' sidebar-literal island moved to `#A9A3BD`), and
`theme-style.ts`'s `SAFE_STYLE_FALLBACKS` `color` `#f8f8fb` → `#f6f5fa`
(tokens.css's light `--surface-0`) and `radius` `0.625rem` → `0.6875rem`
(globals' own `--radius` literal, 11px — control convergence deferred to
Phase 2). **Both moved again on 2026-09-09** with the fidelity pass: `color`
is `#efebf9` (the light ground is a real pale violet now) and `radius` is
`0.75rem` (12px cards). `theme.test.ts`'s parity block was retargeted, not weakened: where
its regexes expected a literal hex in `globals.css` that is now
`var(--accent)`, the assertions now read `tokens.css`'s `--accent` per mode
instead (plus a check that globals' `--primary`/`--ring` still route through
`var(--accent)`, so a wrong token name would still be caught) and the
shadcn-`--accent` case asserts the new `@theme inline` mapping directly.

## Definition of done for any UI PR

- [ ] No hard-coded colors/radii/shadows — tokens only
- [ ] Renders correctly in dark AND light (the app's `.dark` class, not
      `data-theme`) — and in light that means the aurora reads THROUGH the
      card, because `--surface-1` is translucent there too
- [ ] Renders correctly with the blur fallback (`@supports not (backdrop-filter)`)
- [ ] Passes the composite contrast test in both themes (`branding/theme.test.ts`)
- [ ] Loaded, empty, and error states implemented
- [ ] Keyboard: focus ring visible, Esc closes overlays, row nav works
- [ ] Copy passes the "landscaper at 7 AM" read
- [ ] (added 2026-10) Renders correctly in English and Spanish, survives
      the pseudo-locale's +35% length, sets `lang` correctly, reads every
      string through `t()` (a twin that the screen never asks for is
      English on screen), and passes
      the 7 AM read in both languages — once a surface carries bilingual
      copy at all; this item does not retroactively fail today's
      English-only screens
- [ ] `/styleguide` page updated if a new component/variant was added

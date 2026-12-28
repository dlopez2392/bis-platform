import { Suspense } from "react";
import Link from "next/link";
import { MessagesSquare } from "lucide-react";
import {
  listConversations, getConversationSummary, listMessages, getContact,
  listHeldInboundEmails, countHeldInboundEmails, getInboundSettings, listPeopleNames, getVoiceProfile,
  listContactsOnNumber,
  type SupabaseClient,
} from "@bis/db";
import { isCallerIdNumber } from "@/lib/voice/phone-number";
import { seesWholeAccount } from "@/lib/auth-role";
import { holdingLabel } from "@/lib/contacts/holding-label";
import { PageHeader } from "@/components/page-header";
import { EmptyState } from "@/components/empty-state";
import { WhoFilter } from "@/components/assign/who-filter";
import { contactDisplayName } from "@/lib/format";
import { dbForRequest } from "@/lib/db";
import { renderZone } from "@/lib/zone";
import { cn } from "@/lib/utils";
import { parseCursor, encodeCursor } from "@/lib/cursor";
import { requireAccountAccess } from "@/lib/auth";
import { noteOpened } from "@/lib/access-log/note";
import { withWho } from "@/lib/assign/who";
import { loadAssignView } from "@/lib/assign/view";
import { getPersonPrefs } from "@/lib/preferences/person-prefs";
import { requestLocale, requestPseudoMode } from "@/lib/i18n/request-locale";
import { t } from "@/lib/i18n/t";
import type { Locale } from "@/lib/i18n/locale";
import { ledgerDb } from "@/lib/consent/ledger-db";
import { readEmailView, type EmailView } from "@/lib/consent/email-view";
import { loggableError } from "@/lib/loggable-error";
import { m } from "@/lib/messages";
import { LocaleProvider } from "@/components/locale-provider";
import { makeTr } from "@/lib/record/copy";
import { softSmsGate } from "@/lib/record/loaders";
import { smsRecipientState, emailRecipientState } from "@/lib/consent/recipient-state";
import { readInboundMeta } from "./inbound-meta";
import { ConversationList } from "./conversation-list";
import { MessageThread } from "./message-thread";
import { MarkRead } from "./mark-read";
import { ConversationBack } from "./conversation-back";
import { sendEmailAction, sendSmsAction, markConversationReadAction } from "./actions";
import { MessageComposer } from "../contacts/[contactId]/message-composer";
import { loadInboxComposer } from "./composer-facts";
import { billingVerdictFor } from "@/lib/billing/standing-read";
import { HeldEmailList, type HeldItemView } from "./held-email-list";
import { HeldEmailSkeleton } from "./held-email-skeleton";

/** Task 12 (S-06 part 1): the "Needs a look" list — Task 3's held rows,
 *  mapped to `HeldItemView`. Its own async component (rather than inlined
 *  in `ConversationsPage`) so it can sit behind its OWN `<Suspense>`
 *  boundary (`HeldEmailSkeleton` as fallback) without the whole page
 *  waiting on it, and so a failed read degrades to the `loadFailed` line
 *  (rule 5) rather than taking the inbox down. Not paged — 50 newest held
 *  items; a pager is a follow-up if an account ever holds more than that. */
async function HeldEmailPane({
  db, accountId, timezone, locale,
}: {
  db: SupabaseClient;
  accountId: string;
  timezone: string;
  locale: Locale;
}) {
  let items: HeldItemView[];
  try {
    const rows = await listHeldInboundEmails(db, accountId, { limit: 50 });
    items = rows.map((r) => ({
      id: r.id,
      fromName: r.fromName,
      fromEmail: r.fromEmail,
      subject: r.subject,
      excerpt: r.text.slice(0, 280),
      receivedAt: r.receivedAt,
      // `holdReason` is non-null for every row this query returns
      // (`status = "held"` only ever gets there via a hold reason); the
      // fallback is only to satisfy the nullable column type.
      reason: r.holdReason ?? "not_on_record",
      suggestion: {
        contactId: r.contactId,
        name: contactDisplayName({ first_name: r.contactFirstName, last_name: r.contactLastName }, locale),
      },
    }));
  } catch (e) {
    console.error(`conversations: account ${accountId} held list read failed: ${loggableError(e)}`);
    return <p lang={locale} className="p-4 text-sm text-muted-foreground">{t(m, "conversations.held.loadFailed", locale)}</p>;
  }
  return <HeldEmailList accountId={accountId} items={items} locale={locale} timezone={timezone} />;
}

export const dynamic = "force-dynamic";

/** One page of the inbox. A full page back is the only signal there may be
 *  more — `listConversations` returns rows, not a total — so it also
 *  decides whether the "Older" link renders (same idiom as calls/activity). */
const PAGE_SIZE = 50;

/** S-06 part 3 (spec §6, G9): the inbox replies by text or email; no Note here. */
const INBOX_MODES = ["sms", "email"] as const;

export default async function ConversationsPage({
  params,
  searchParams,
}: {
  params: Promise<{ accountId: string }>;
  searchParams: Promise<{ c?: string; before?: string; who?: string; view?: string; locale?: string }>;
}) {
  const { accountId } = await params;
  const { c, before, who: rawWho, view, locale: localeParam } = await searchParams;
  const heldView = view === "held";
  const access = await requireAccountAccess(accountId);
  const db = await dbForRequest();
  // F-085 part 1 (spec §8-§9): Mine / Unassigned, by the CUSTOMER's holder,
  // applied by listConversations on the server. Never for a Technician
  // (their inbox is already theirs). No team read: nothing here assigns.
  const assign = await loadAssignView(db, accountId, access, rawWho, { members: false });
  // Validated once: an unparseable `?before=` reads as "no cursor" (page
  // one) rather than throwing on a hand-editable URL — `parseCursor`'s own
  // contract (lib/cursor.ts).
  const cursor = parseCursor(before);
  // `?view=held` never needs the normal thread list at all (Task 12) — the
  // cold-start empty state below is about THAT list, not this one.
  const [conversations, account, prefs] = await Promise.all([
    heldView ? Promise.resolve([]) : listConversations(db, accountId, { limit: PAGE_SIZE, before: cursor, assignee: assign.assignee }),
    // The zone every row's own timestamp renders in below, and the account's
    // own default language (Task 11's locale resolution) — not a throw: one
    // cosmetic date column must not take the whole inbox down, same reasoning
    // as the contacts list's own read (D-010).
    db.from("accounts").select("timezone, language").eq("id", accountId).maybeSingle(),
    getPersonPrefs(),
  ]);
  if (account.error) {
    console.error(`conversations: account ${accountId} timezone and language read failed: ${account.error.message}`);
  }
  const accountRow = account.data as { timezone: string; language?: Locale | null } | null;
  const zone = await renderZone(accountRow?.timezone);
  // A named variable, not an inline literal: request-locale-callers.test.ts scans each call's braces.
  const accountLanguage = { language: accountRow?.language ?? null };
  // T17 design review M-6: ?locale= (the QA override, off on every Vercel deployment) as the call page reads it.
  const locale = requestLocale({ account: accountLanguage, isOperator: access.isAgency, userLanguage: prefs.language }, { locale: localeParam });
  const pseudo = requestPseudoMode({ locale: localeParam });
  // F-085 follow-up (Task B): `tr` carries this page's own server-rendered words (the title, the empty
  // states, the pick-a-thread prompt), and only those take the QA pseudo-locale (DESIGN.md DoD). The
  // rest of the screen reads `t(m, key, locale)`, which has no pseudo path: the held-queue filter pill
  // and the composer's consent line here, and every component below that is handed a bare `locale`
  // (the conversation list's rows, WhoFilter, the thread pane apart from its holding notice and Move,
  // which take `pseudo` themselves) or reads one from the LocaleProvider.
  // Under `?locale=pseudo` those render in the reader's own language, untransformed, so the +35%
  // sweep does not cover them yet (a pseudo path for client t() is deferred).
  const tr = makeTr(locale, pseudo);
  const base = `/dashboard/accounts/${accountId}/conversations`;

  // Task 12: the "Needs a look" filter pill, beside Mine/Unassigned — read
  // on EVERY render of this page (not only `?view=held`), because the pill
  // itself is how a held email is ever discovered. Best-effort: one cosmetic
  // count, or one off/on setting, must never take the inbox down (rule 5).
  let heldCount: number | null = null;
  try {
    heldCount = await countHeldInboundEmails(db, accountId);
  } catch (e) {
    console.error(`conversations: account ${accountId} held count read failed: ${loggableError(e)}`);
  }
  let inboundOn = false;
  try {
    inboundOn = (await getInboundSettings(db, accountId)).mode !== "off";
  } catch (e) {
    console.error(`conversations: account ${accountId} inbound settings read failed: ${loggableError(e)}`);
  }
  const showHeldFilter = (heldCount !== null && heldCount > 0) || inboundOn || heldView;
  const heldFilterHref = heldView ? base : `${base}?view=held`;
  const heldFilterLabel = heldCount !== null && heldCount > 0
    ? t(m, "conversations.held.filterCount", locale, { count: heldCount })
    : t(m, "conversations.held.filter", locale);
  // Copies `WhoFilter`'s own pill look (components/assign/who-filter.tsx) —
  // read there in Task 12's own Step 1, never refactored into a shared
  // export, so a change to one does not silently move the other.
  const heldFilterPill = (
    <Link
      data-held-filter
      href={heldFilterHref}
      lang={locale}
      aria-current={heldView ? "page" : undefined}
      className={cn(
        "rounded-full px-3 py-1 text-sm whitespace-nowrap transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
        heldView ? "bg-[var(--accent-dim)] font-medium text-foreground" : "text-muted-foreground hover:bg-[var(--surface-3)] hover:text-foreground",
      )}
    >
      {heldFilterLabel}
    </Link>
  );

  // F-085 part 1 (spec §9): All · Mine · Unassigned, for those who see the
  // whole account, on BOTH renders below: an emptied filter must still offer
  // the way back to All. Carries nothing else: a filter change returns to
  // page one, and the open thread (`c`) belonged to the old list.
  const header = (
    <PageHeader
      title={tr.text("nav.conversations")}
      filters={assign.canAssign || showHeldFilter ? (
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {assign.canAssign ? <WhoFilter base={base} current={heldView ? null : assign.who} showMine={assign.showMine} params={{}} locale={locale} /> : null}
          {showHeldFilter ? heldFilterPill : null}
        </div>
      ) : undefined}
    />
  );

  if (heldView) {
    return (
      // F-085 follow-up (Task B): every read-only word on this list reads in
      // the reader's own language, with `lang` on the wrapper (same pattern
      // the contact and group record pages already use); the thread pane
      // beside it keeps its own explicit `locale` prop, unchanged.
      <LocaleProvider locale={locale}>
        <div lang={locale}>
        {header}
        <div className="grid grid-cols-1 gap-4 p-6 lg:grid-cols-[320px_minmax(0,1fr)]">
          <div className="block">
            <Suspense fallback={<HeldEmailSkeleton />}>
              <HeldEmailPane db={db} accountId={accountId} timezone={zone.zone} locale={locale} />
            </Suspense>
          </div>
          <EmptyState
            icon={MessagesSquare}
            title={tr.text("conversations.pickThread")}
            lang={locale}
            className="hidden lg:flex"
          />
        </div>
        </div>
      </LocaleProvider>
    );
  }

  // The COLD-START reading of zero rows: no `?before=` cursor, so this is
  // page one and there is nothing behind it either — an account that has
  // genuinely never had a conversation. A cursored zero (below, inside the
  // normal render) means real history, just none older than the cursor.
  if (conversations.length === 0 && !cursor) {
    // An emptied filter is not an empty inbox (F-085), so it says which.
    const empty = assign.who === "mine"
      ? { title: tr.text("assign.empty.mine") }
      : assign.who === "unassigned"
        ? { title: tr.text("assign.empty.unassigned") }
        : { title: tr.text("conversations.empty.title"), body: tr.text("conversations.empty.body") };
    return (
      <LocaleProvider locale={locale}>
        <div lang={locale}>
        {header}
        <div className="p-6">
          <EmptyState icon={MessagesSquare} title={empty.title} body={empty.body} lang={locale} />
        </div>
        </div>
      </LocaleProvider>
    );
  }

  // The CURRENT page's cursor, re-usable on this render's own links (review
  // fix: DESIGN.md's "Selection survives a page change"). Not the raw
  // `before` unconditionally — an unparseable one already fell back to
  // page one above, and carrying the garbage forward into every row's own
  // link would propagate it rather than let it drop.
  const currentBefore = cursor ? before : undefined;
  const last = conversations[conversations.length - 1];
  const olderHref = conversations.length === PAGE_SIZE && last
    ? `${base}?${new URLSearchParams(withWho({ before: encodeCursor({ v: last.lastMessageAt, id: last.id }) }, assign.who))}`
    : undefined;
  // Back to page one of the SAME filter (F-085): Mine's head, not the whole inbox's.
  const headQs = new URLSearchParams(withWho({}, assign.who)).toString();
  const newerHref = cursor ? (headQs ? `${base}?${headQs}` : base) : undefined;

  // No auto-selection. Falling back to conversations[0] meant that simply
  // landing on this screen opened the newest thread, which — now that opening a
  // thread clears its unread count — marked the newest inbound lead as read
  // before anyone had chosen to look at it. The badge is only worth anything if
  // it survives until a real open.
  //
  // `getConversationSummary` is the fallback, not the first read: a link
  // naming a conversation (an unread badge, a search hit) has no idea which
  // PAGE of this now-paged list it would fall on, and the common case — the
  // thread IS on the page already in hand — costs nothing extra by checking
  // there first.
  const active = c
    ? (conversations.find((conversation) => conversation.id === c)
      ?? (await getConversationSummary(db, accountId, c)) ?? undefined)
    : undefined;
  // F-118 part 1 (spec 4.1): opening a thread is a record open; the thread's own read and the log run side by side,
  // and nothing renders until both have settled (owner ruling 4).
  const [messages] = active
    ? await Promise.all([listMessages(db, accountId, active.id), noteOpened(access, accountId, { kind: "conversation", recordId: active.id })])
    : [[] as Awaited<ReturnType<typeof listMessages>>];
  // S-06 part 2 (spec §1, G4): who on the team forwarded a filed forward. One read, on the REQUEST
  // client, so RLS decides who this reader may name; an id it does not answer for — and a failed
  // read, which costs only the names, never the thread — reads "someone on the team".
  const forwarderIds = [...new Set(messages.flatMap((msg) => {
    const f = msg.direction === "inbound" && msg.channel === "email" ? readInboundMeta(msg.meta)?.forwarded : null;
    return f?.byId ? [f.byId] : [];
  }))];
  const forwardedNames = new Map(Object.entries(forwarderIds.length
    ? await listPeopleNames(db, forwarderIds).catch((e: unknown): Record<string, string> => {
      console.error(`conversations: account ${accountId} forwarder names read failed: ${loggableError(e)}`);
      return {};
    })
    : {}));
  // Fix round 1 (UI review, important #2), consolidated in fix round 2 (one visibility path,
  // review item 3): the notice must reflect the stop's CURRENT state, not the filing-time
  // snapshot `meta.consent` carries — a staff Undo, a later event, or the 7-day staff-Undo
  // window (lib/consent/email-view.ts's REPLY_STOP_WINDOW_MS) may have moved past it since.
  // Bounded to only the contacts a filed reply actually names something about (never "none"):
  // the thread's own contact when a message with no sender carries one, or a household
  // member's when a message's own `meta.sender` does.
  //
  // Orchestrator ruling (Task 11, visibility): a Technician may not act for a household member
  // they cannot see. `getContact` on the REQUEST client (0068's own RLS scope) is both that
  // proof AND the read the ledger history needs the contact's email for — one call answers
  // both questions, so `visibleContactIds` is a BY-PRODUCT of the SAME call `emailViews` needs,
  // never a second, separate "is this id visible" query (fix round 1 had one; nothing else used
  // it, so it is gone). A contact `getContact` cannot see (hidden, or any read error — fail
  // closed) answers `null`: `readEmailView` is never even attempted for it, and
  // `visibleContactIds`/`emailViews` both end up without an entry — which is why a hidden
  // sender's STOPPED notice disappears ENTIRELY below (there is no current view to match
  // against, same as any other "no longer current" case), not merely its button. Stricter
  // than the original ruling's "status still shows, button withheld" — decided and accepted.
  const now = new Date();
  const consentContactIds = Array.from(new Set(
    messages.flatMap((message) => {
      if (message.direction !== "inbound" || message.channel !== "email") return [];
      const parsed = readInboundMeta(message.meta);
      if (!parsed || parsed.consent.kind === "none") return [];
      const senderId = (message.meta as { sender?: { contact_id?: string } } | null)?.sender?.contact_id;
      return senderId ? [senderId] : active ? [active.contactId] : [];
    }),
  ));
  const visibleContactIds = new Set<string>();
  const emailViews = new Map<string, EmailView>();
  if (consentContactIds.length > 0) {
    const ledger = ledgerDb();
    await Promise.all(consentContactIds.map(async (id) => {
      try {
        const contact = await getContact(db, accountId, id);
        if (!contact) return;
        visibleContactIds.add(id);
        if (!contact.email) return;
        emailViews.set(id, await readEmailView(ledger, accountId, contact, now));
      } catch (e) {
        console.error(`conversations: account ${accountId} contact ${id} email-view read failed: ${loggableError(e)}`);
      }
    }));
  }

  // S-06 part 3 (spec §5): the receptionist's name on Sofía's bubbles, read only when the thread holds a
  // chat, on the request client; a failed read costs only the name ("Sofía").
  const personaName = messages.some((x) => x.channel === "webchat")
    ? await getVoiceProfile(db, accountId).then((p) => p?.persona_name ?? null).catch((e: unknown) => {
      console.error(`conversations: account ${accountId} persona read failed: ${loggableError(e)}`);
      return null;
    })
    : null;
  // S-06 part 3 (spec §6): the composer's facts and its first channel, decided HERE. getContact on the
  // REQUEST client proves the customer is the viewer's (0068); only then are the two recipient states read
  // on the ledger client — the record page's order (contacts/[contactId]/page.tsx:84-121).
  // S-47e (E8, spec 5.12.4-5): a shared number's holding thread names its number, says why, and offers
  // Move to the people on the number (the request client's own RLS) for those who may reply in the inbox.
  let holding: { number: string; canMove: boolean; holdingContactId: string; people: { id: string; name: string }[] } | null = null;
  if (active?.holdsSharedNumber && active.sharedNumber) {
    const number = active.sharedNumber;
    let people: { id: string; name: string }[] = [];
    try {
      const { rows } = await listContactsOnNumber(db, accountId, number);
      people = rows.filter((r) => !r.holds_shared_number && isCallerIdNumber(r.phone, number))
        // T17 design review M-3: an unnamed person reads "no name" in the reader's language.
        .map((r) => ({ id: r.id, name: [r.first_name, r.last_name].filter(Boolean).join(" ") || t(m, "contact.noName", locale) }));
    } catch (e) {
      console.error(`conversations: account ${accountId} holding people read failed: ${loggableError(e)}`);
    }
    holding = { number, canMove: seesWholeAccount(access), holdingContactId: active.contactId, people };
  }

  const composerFacts = active
    ? await loadInboxComposer({
      contact: () => getContact(db, accountId, active.contactId),
      gate: () => softSmsGate(db, accountId),
      smsState: (c) => smsRecipientState(ledgerDb(), accountId, c),
      emailState: (c) => emailRecipientState(ledgerDb(), accountId, c),
      log: (line) => console.error(`conversations: account ${accountId} composer: ${line}`),
    }, { messages, zone: zone.zone, locale })
    : null;
  // M7a PR-4 (design review I5): the layout's cached verdict; the Text tab says a paused account's texts are stopped.
  const accountPaused = composerFacts ? (await billingVerdictFor(accountId)).paused : false;

  return (
    <LocaleProvider locale={locale}>
      <div lang={locale}>
      {header}
      <div className="grid grid-cols-1 gap-4 p-6 lg:grid-cols-[320px_minmax(0,1fr)]">
        {/* D-021: below `lg` the two columns above stack into one scroll, so
            showing BOTH panes at once there meant a selected thread rendered
            below the whole list, with no way back to just the list. Below
            `lg`, show exactly one pane: the list when nothing is open, the
            thread (with its own Back link) once something is — `lg:block`
            brings the list back for the real two-column layout.
            `grid-cols-1` (minmax(0,1fr)) on the grid: with no column named, the one column grew to its
            longest message preview, thousands of pixels past a phone's screen. */}
        <div className={cn(active ? "hidden lg:block" : "block")}>
          <ConversationList
            conversations={conversations}
            base={base}
            activeId={active?.id}
            olderHref={olderHref}
            newerHref={newerHref}
            before={currentBefore}
            timezone={zone.zone}
            who={assign.who}
            locale={locale}
          />
        </div>
        {active ? (
          <div className="min-w-0 space-y-3">
            <ConversationBack base={base} before={currentBefore} who={assign.who} />
            <MarkRead
              conversationId={active.id}
              unreadCount={active.unreadCount}
              action={markConversationReadAction.bind(null, accountId)}
            />
            <MessageThread
              messages={messages}
              timezone={zone.zone}
              contactLanguage={active.contactLanguage}
              accountId={accountId}
              conversationId={active.id}
              contactId={active.contactId}
              locale={locale}
              visibleSenderIds={visibleContactIds}
              emailViews={emailViews}
              forwardedNames={forwardedNames}
              personaName={personaName}
              holding={holding}
              pseudo={pseudo}
              contactName={active.holdsSharedNumber
                ? holdingLabel(active.sharedNumber, locale)
                : contactDisplayName({
                  first_name: active.contactFirstName,
                  last_name: active.contactLastName,
                }, locale)}
              composer={composerFacts ? (
                // key: a different thread is a different composer; its tab is that thread's server
                // answer, never the last thread's (useState keeps its first value across re-renders).
                <MessageComposer
                  key={active.id}
                  contactId={active.contactId}
                  modes={INBOX_MODES}
                  initialMode={composerFacts.initialMode}
                  contactHasEmail={composerFacts.contactHasEmail}
                  contactHasPhone={composerFacts.contactHasPhone}
                  smsGate={composerFacts.smsGate}
                  accountPaused={accountPaused}
                  smsBlockedLine={composerFacts.smsBlockedLine}
                  emailNoticeLine={composerFacts.emailNoticeLine}
                  emailAction={sendEmailAction.bind(null, accountId)}
                  smsAction={sendSmsAction.bind(null, accountId)}
                />
              ) : null}
            />
          </div>
        ) : (
          /* A bare dashed box was the one empty state on this route that did
             not carry the sanctioned treatment (the accent radial + icon).
             `EmptyState` is already imported for the no-conversations case
             eight lines up; this pane now reads as the same design.
             `hidden lg:flex`: below `lg` the list above is this screen's
             whole content — a second "pick a thread" pane under it would be
             the stacking D-021 exists to end, just for the empty case. */
          <EmptyState
            icon={MessagesSquare}
            title={tr.text("conversations.pickThread")}
            lang={locale}
            className="hidden lg:flex"
          />
        )}
      </div>
      </div>
    </LocaleProvider>
  );
}

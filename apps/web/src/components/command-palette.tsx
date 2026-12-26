"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { usePathname, useRouter } from "next/navigation";
import { useTheme } from "next-themes";
import { Search } from "lucide-react";
import { toast } from "sonner";
import {
  CommandDialog, CommandGroup, CommandInput, CommandItem, CommandList,
} from "@/components/ui/command";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { toggleTheme } from "@/components/theme-toggle";
import { openAskPanel } from "@/components/ask/ask-shortcut";
import { useLocale } from "@/components/locale-provider";
import { setMyThemeAction } from "@/app/(dashboard)/dashboard/preferences/actions";
import { t } from "@/lib/i18n/t";
// The SUBPATH, not "@bis/db": that barrel pulls in @supabase/supabase-js, and
// this is a client component. search-term.ts is a standalone pure module.
import { searchTermLength } from "@bis/db/search-term";
import { ACCOUNT_ROUTE_RE } from "@/lib/account-route";
import {
  buildPaletteEntries, filterEntries, type PaletteEntry,
} from "@/lib/palette/registry";
import type { SearchResults, SearchHit } from "@/app/api/accounts/[accountId]/search/route";
import { formatDate } from "@/lib/format";
import { m } from "@/lib/messages";
import { HighlightedText } from "@/components/highlighted-text";
import { nameRanges, phoneRanges } from "@/lib/contacts/search-highlight";

const DEBOUNCE_MS = 200;
/** Must match the route's own floor, or the palette spins for a query the
 *  server answers with empty groups. */
const MIN_QUERY = 2;

type Settled = { status: "ready"; results: SearchResults } | { status: "error" };
/** The response PAIRED WITH THE QUERY IT ANSWERS — the P4 drawer's guard. A
 *  reply whose query no longer matches the box is not stale-checked, it is
 *  simply never selected. */
type Live = { query: string; state: Settled } | null;

const EMPTY_RESULTS: SearchResults = { contacts: [], calls: [], conversations: [] };

function isEditable(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target.isContentEditable
    || target instanceof HTMLInputElement
    || target instanceof HTMLTextAreaElement
  );
}

function detectMac(): boolean {
  return /Mac|iPhone|iPad|iPod/.test(navigator.userAgent);
}

/**
 * The platform, read the one way that is safe here.
 *
 * `navigator` does not exist on the server, so this value legitimately differs
 * between the server render and the client. useSyncExternalStore is built for
 * exactly that: its third argument is the server snapshot, so React renders
 * `false` on both sides and then re-renders with the real answer — no
 * hydration mismatch, and no setState inside an effect (which this repo's
 * lint rejects outright, and shell-data.tsx documents the reasoning for).
 * The store never changes, so `subscribe` returns a no-op unsubscribe.
 */
const NEVER_CHANGES = () => () => {};

function useIsMac(): boolean {
  return useSyncExternalStore(NEVER_CHANGES, detectMac, () => false);
}

/** The live search's URL: the trimmed RAW query, as typed (F-092 final review M-5). Exported so the test can see
 *  exactly what reaches the route; the route sanitizes it for each search itself. */
export function paletteSearchUrl(accountId: string, query: string): string {
  return `/api/accounts/${accountId}/search?q=${encodeURIComponent(query.trim())}`;
}

/**
 * One live-search hit's label and sublabel, as the dialog actually shows them. F-092 part 1: the
 * CONTACTS group only sets the matched letters in weight 600 (DESIGN.md: weight first, colour last) —
 * the label through `nameRanges`, the sublabel's own text through `phoneRanges`, with the " · date"
 * join staying outside the mark since a date was never part of what was typed. Calls and conversations
 * hits are unchanged: their sublabel is a call's or a conversation's own summary, not a contact's name
 * or number, so the search's name/phone fold has nothing to map back onto.
 *
 * Exported so command-palette.test.ts can render this one row directly — the dialog around it needs
 * `usePathname`, `useRouter`, `useTheme` and cmdk's own filtering, none of which this row depends on.
 */
export function PaletteHitContent({
  groupKey, hit, query,
}: {
  groupKey: string;
  hit: SearchHit;
  query: string;
}) {
  const locale = useLocale();
  const isContacts = groupKey === "contacts";
  const sublabelText = hit.sublabel
    ? (isContacts ? <HighlightedText text={hit.sublabel} ranges={phoneRanges(hit.sublabel, query)} /> : hit.sublabel)
    : null;
  return (
    <span className="flex min-w-0 flex-col">
      <span className="truncate">
        {/* A stand-in label (the catalogue's contact.noName, in the reader's own language — S-10 T9b: used to be
            the literal English "Unnamed contact") is not the customer's name: nothing in it is marked (final review M-4a). */}
        {isContacts ? <HighlightedText text={hit.label} ranges={hit.unnamed ? [] : nameRanges(hit.label, query)} /> : hit.label}
      </span>
      {hit.sublabel || hit.at ? (
        <span className="truncate text-xs text-muted-foreground">
          {sublabelText}
          {hit.sublabel && hit.at ? " · " : ""}
          {hit.at ? formatDate(hit.at, locale) : ""}
        </span>
      ) : null}
    </span>
  );
}

/**
 * DESIGN.md's ⌘K key pattern: finds contacts/calls/conversations, jumps to any
 * settings section by name, runs safe actions.
 *
 * Mounted ONCE in dashboard/layout.tsx, which sits ABOVE the [accountId]
 * segment and therefore cannot pass an account id down. The current account is
 * derived from the pathname with the same ACCOUNT_ROUTE_RE every other
 * pathname-keyed client component in this tree already shares. Off-account
 * (the agency top level) the static half still works and the live half is
 * simply not offered — there is no account to scope a search to.
 */
export function CommandPalette({
  isAgency,
  isOwner,
  isTechnician,
}: {
  isAgency: boolean;
  /** Staff and roles: a client's Owner/Staff role, threaded from
   *  dashboard/layout.tsx the same way AppSidebar's own isOwner prop is —
   *  meaningless for the agency (never a client membership, plan deviation
   *  6), ignored because buildPaletteEntries checks isAgency first. */
  isOwner: boolean;
  /** F-085 part 1 (spec §9): a client Technician, threaded the same way;
   *  buildPaletteEntries leaves out every route they cannot enter. */
  isTechnician: boolean;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const { resolvedTheme, setTheme } = useTheme();
  const locale = useLocale();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [live, setLive] = useState<Live>(null);
  const [retryNonce, setRetryNonce] = useState(0);
  const isMac = useIsMac();

  const accountId = pathname.match(ACCOUNT_ROUTE_RE)?.[1] ?? null;
  const base = accountId ? `/dashboard/accounts/${accountId}` : null;
  const entries = filterEntries(buildPaletteEntries(base, isAgency, isOwner, isTechnician, locale), query);

  // The floor is measured on the SANITIZED length (searchTermLength), the
  // SAME floor the route applies to the SAME transform. Gating on the raw
  // string's length instead let
  // "(a)" — three characters, one of them real — clear the floor here, fetch,
  // come back empty, and print "Nothing matches “(a)”" when the honest answer
  // was "keep typing". The two sides must agree or the palette lies about
  // which of them rejected the query.
  //
  // REVIEW CORRECTION: `searchTermLength(query)`, not `q.length` — an
  // escaped underscore ("\_", two characters) once cleared this floor on a
  // single real character. The route measures the same way, off the same raw
  // query.
  //
  // F-092 final review M-5: what is SENT is the trimmed raw query, never the
  // sanitized one. Sanitizing here escaped "john_doe@x.com" to
  // "john\_doe@x.com", so the search's exact-email tier never fired from ⌘K;
  // the route sanitizes for itself, once (its own F-092 comment).
  const q = query.trim();
  const wantsLive = accountId !== null && searchTermLength(query) >= MIN_QUERY;
  /** Only a settled response FOR THIS EXACT QUERY counts. Anything else —
   *  never fetched, still debouncing, in flight, or answering an older
   *  query — leaves this null, which is precisely the pending state. No
   *  synchronous setState in an effect is needed to model "loading". */
  const settled = live && live.query === q ? live.state : null;
  const pending = wantsLive && settled === null;
  const results = settled?.status === "ready" ? settled.results : EMPTY_RESULTS;

  // ⌘K / Ctrl+K, global.
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key.toLowerCase() !== "k") return;
      if (!event.metaKey && !event.ctrlKey) return;
      // ⌘K is ours everywhere. Ctrl+K inside a text field is the OS's own
      // "delete to end of line" — but ONLY on macOS, so the bail is gated on
      // the platform. Ungated it broke Windows and Linux outright, where
      // Ctrl+K is the only shortcut there is: it did nothing in any text
      // field, and (since cmdk focuses the palette's own input) it could
      // never toggle the palette closed either.
      if (isMac && event.ctrlKey && !event.metaKey && isEditable(event.target)) return;
      event.preventDefault();
      setOpen((wasOpen) => !wasOpen);
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isMac]);

  // The live half: debounced, aborted on every keystroke, and never allowed to
  // report an older query's answer.
  useEffect(() => {
    if (!open || !wantsLive || !accountId) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      fetch(paletteSearchUrl(accountId, q), {
        signal: controller.signal,
      })
        .then(async (res) => {
          if (!res.ok) { setLive({ query: q, state: { status: "error" } }); return; }
          const payload = (await res.json()) as SearchResults;
          setLive({ query: q, state: { status: "ready", results: payload } });
        })
        .catch((error: unknown) => {
          // An abort is this component cancelling itself, not a failure —
          // reporting it would flash an error row on every keystroke.
          if (error instanceof DOMException && error.name === "AbortError") return;
          setLive({ query: q, state: { status: "error" } });
        });
    }, DEBOUNCE_MS);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [open, wantsLive, accountId, q, retryNonce]);

  function close() {
    setOpen(false);
    setQuery("");
  }

  function runEntry(entry: PaletteEntry) {
    close();
    if (entry.kind === "href") { router.push(entry.href); return; }
    // Ask panel PR 2: opens the panel (mounted beside this palette in dashboard/layout.tsx) and writes nothing.
    if (entry.actionId === "open-ask") { openAskPanel(); return; }
    // The other action, and deliberately a safe one: no tenant data is written
    // from a fuzzy match one keystroke from Enter. D-074: shares
    // theme-toggle.tsx's own `toggleTheme`, not a second, incomplete copy —
    // the topbar's button writes the `bis-theme` cookie and refreshes, and
    // this action skipped both. Mis preferencias (D5): also shares its
    // persist/onPersistFailed pair, so ⌘K's toggle saves the choice too.
    toggleTheme(
      resolvedTheme,
      setTheme,
      () => router.refresh(),
      setMyThemeAction,
      () => toast.error(t(m, "theme.saveFailed", locale)),
    );
  }

  function openHit(hit: SearchHit) {
    close();
    router.push(hit.href);
  }

  const groups: { key: string; heading: string; items: PaletteEntry[] }[] = [
    { key: "navigation", heading: t(m, "palette.group.navigation", locale), items: entries.filter((e) => e.group === "navigation") },
    { key: "settings", heading: t(m, "palette.group.settings", locale), items: entries.filter((e) => e.group === "settings") },
    { key: "actions", heading: t(m, "palette.group.actions", locale), items: entries.filter((e) => e.group === "actions") },
  ];

  const liveGroups: { key: string; heading: string; hits: SearchHit[] }[] = [
    { key: "contacts", heading: t(m, "palette.group.contacts", locale), hits: results.contacts },
    { key: "calls", heading: t(m, "palette.group.calls", locale), hits: results.calls },
    { key: "conversations", heading: t(m, "palette.group.conversations", locale), hits: results.conversations },
  ];

  const liveHitCount = liveGroups.reduce((total, group) => total + group.hits.length, 0);
  const nothingAtAll =
    entries.length === 0 && !pending && settled?.status !== "error" && liveHitCount === 0;

  return (
    <>
      {/* F-107 r1 review (item 8): icon-only, below `sm` only — the
          desktop trigger's 300px box (topbar.tsx) has no room there, but
          §6.3 "Surface 2. The phone shell" keeps "a search icon" in the
          phone topbar, so hiding the trigger entirely (the rider's first
          pass) was wrong. Same accessible name, same `aria-keyshortcuts`
          (F-107 r2 review, item 5) and same open handler as the desktop
          trigger below — one palette, two entry points. */}
      <Button
        // The Ask panel sends focus here when it closes and its own trigger is not displayed (ask-panel.tsx).
        data-palette-trigger=""
        variant="ghost"
        size="icon-sm"
        onClick={() => setOpen(true)}
        aria-label={t(m, "shell.search", locale)}
        lang={locale}
        aria-keyshortcuts={isMac ? "Meta+K" : "Control+K"}
        className="sm:hidden"
      >
        <Search className="size-4" aria-hidden />
      </Button>
      <Button
        data-palette-trigger=""
        variant="ghost"
        size="sm"
        onClick={() => setOpen(true)}
        aria-label={t(m, "shell.search", locale)}
        lang={locale}
        // Names the shortcut this machine actually honours, for the same
        // reason the visible chip below does.
        aria-keyshortcuts={isMac ? "Meta+K" : "Control+K"}
        className="hidden gap-2 text-muted-foreground sm:inline-flex"
      >
        <span>{t(m, "palette.searchHint", locale)}</span>
        {/* `[var(--radius-ctl)]`, not the bare `[--radius-ctl]` shorthand:
            that form was Tailwind v3 and this repo is on v4, where it emits an
            invalid declaration and silently drops the radius. --radius-ctl is
            DESIGN.md's 8px control radius. */}
        {/* The shortcut this machine actually has. "⌘K" on a Windows box is
            just wrong — Ctrl is the only modifier that opens this there. */}
        <kbd className="rounded-[var(--radius-ctl)] border border-border px-1.5 py-0.5 font-mono text-[10px]">
          {isMac ? t(m, "palette.shortcut.mac", locale) : t(m, "palette.shortcut.other", locale)}
        </kbd>
      </Button>

      <CommandDialog
        lang={locale}
        open={open}
        onOpenChange={(next) => (next ? setOpen(true) : close())}
        title={t(m, "shell.search", locale)}
        description={t(m, "palette.placeholder", locale)}
        // Matching lives in filterEntries (a pure, unit-tested function) and,
        // for the live half, in Postgres. cmdk must not re-filter server rows
        // whose matched columns it never saw.
        shouldFilter={false}
      >
        <CommandInput
          placeholder={t(m, "palette.placeholder", locale)}
          value={query}
          onValueChange={setQuery}
        />
        <CommandList>
          {groups.map((group) =>
            group.items.length === 0 ? null : (
              <CommandGroup key={group.key} heading={group.heading}>
                {group.items.map((entry) => (
                  <CommandItem
                    key={entry.id}
                    value={entry.id}
                    onSelect={() => runEntry(entry)}
                  >
                    {entry.label}
                  </CommandItem>
                ))}
              </CommandGroup>
            ),
          )}

          {/* Skeletons shaped like a result row, never a spinner (rule 7).
              Plain divs, not CommandItems — an arrow key must never land on
              a placeholder. */}
          {pending ? (
            <div className="space-y-2 p-2" data-testid="palette-loading">
              {[0, 1, 2].map((row) => (
                <div key={row} className="flex flex-col gap-1.5 px-2 py-1.5">
                  <Skeleton className="h-4 w-40" />
                  <Skeleton className="h-3 w-24" />
                </div>
              ))}
            </div>
          ) : null}

          {/* An honest failure, with a way out. NEVER silence: an empty list
              would tell the user the record does not exist. */}
          {settled?.status === "error" ? (
            <div
              role="alert"
              data-testid="palette-error"
              className="flex items-center justify-between gap-3 px-4 py-3 text-sm"
            >
              <span className="text-muted-foreground">{t(m, "palette.error", locale)}</span>
              <Button variant="outline" size="sm" onClick={() => setRetryNonce((n) => n + 1)}>
                {t(m, "palette.retry", locale)}
              </Button>
            </div>
          ) : null}

          {settled?.status === "ready"
            ? liveGroups.map((group) =>
                group.hits.length === 0 ? null : (
                  <CommandGroup key={group.key} heading={group.heading}>
                    {group.hits.map((hit) => (
                      <CommandItem
                        key={`${group.key}:${hit.id}`}
                        value={`${group.key}:${hit.id}`}
                        onSelect={() => openHit(hit)}
                      >
                        <PaletteHitContent groupKey={group.key} hit={hit} query={query} />
                      </CommandItem>
                    ))}
                  </CommandGroup>
                ),
              )
            : null}

          {/* Below the search floor, inside an account: say what would help. */}
          {accountId && q.length > 0 && q.length < MIN_QUERY ? (
            <p className="px-4 py-3 text-sm text-muted-foreground">{t(m, "palette.hint", locale)}</p>
          ) : null}

          {nothingAtAll ? (
            <p className="px-4 py-6 text-center text-sm text-muted-foreground">
              {t(m, "palette.empty", locale, { query })}
            </p>
          ) : null}
        </CommandList>
      </CommandDialog>
    </>
  );
}

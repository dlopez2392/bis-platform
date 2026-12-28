import { OrganizationSwitcher } from "@clerk/nextjs";
import { ThemeToggle } from "@/components/theme-toggle";
import { TopbarPresence } from "@/components/topbar-presence";
import { UserMenu } from "@/components/user-menu";
import { ClerkEnglishIsland } from "@/components/clerk-english-island";

// Design spec section 6: "No 'Back to agency', no Blueprints, no account
// switcher in the topbar." OrganizationSwitcher is Clerk's own org chrome —
// "Manage organization" lets a member rename the org (permanently diverging
// Clerk from accounts.name, since section 7 deliberately ships no
// Clerk->Postgres sync), invite/remove members, change roles, and a
// non-admin member can "Leave organization" and strand themselves with no
// in-app way back. None of that is for a client to touch, so it only
// renders for the agency.
export function Topbar({
  isAgency,
  palette,
  ask,
}: {
  isAgency: boolean;
  /** P6's ⌘K trigger. Taken as an already-RENDERED node rather than imported
   *  here, so this header keeps its server-component status while the palette
   *  itself stays a client component. An ELEMENT is serializable across the
   *  RSC boundary; a function prop would not be — that is the exact React
   *  Flight violation that 500'd the whole setup page in P5. */
  palette?: React.ReactNode;
  /** The Ask panel's trigger and sheet (components/ask/ask-panel.tsx), an already-rendered element for the same
   *  reason as `palette`. Null for whoever is not offered it; it renders nothing itself off an account. */
  ask?: React.ReactNode;
}) {
  return (
    // F-107 r1 review (item 3): tighter gap/padding below `sm` only — the
    // mockup's 22px/14px values (restored at sm+) left the icon-only search
    // trigger (item 8) + ThemeToggle + OrganizationSwitcher + UserButton
    // about 20px over the 311px available at 375px wide (measured: all
    // three pushed ~20px past the header's own LEFT edge, since `justify-
    // end` sends overflow leftward, which `document.documentElement.
    // scrollWidth` cannot see — the bounds check above this file's own
    // topbar.test.ts pin exists for is what caught it).
    //
    // F-107 r4 review (item 1): the 320px budget is tighter still — on an
    // in-account AGENCY route the search trigger (32px) + the presence
    // pill + ThemeToggle (~36px) + OrganizationSwitcher + UserButton
    // (~32px) + 3 gaps (24px below `sm`) + the sidebar's own 64px left
    // 265px for OrganizationSwitcher ALONE to fit (it was sizing to the
    // full org name, never shrinking) before anything else even started —
    // fixed below by hiding its name text (avatar-only) and collapsing
    // the presence pill to dot + short word (topbar-presence.tsx).
    <header className="flex h-[54px] shrink-0 items-center justify-end gap-2 border-b border-[var(--top-line)] bg-transparent px-3 sm:gap-[14px] sm:px-[22px]">
      {/* The mockup puts the search control on the LEFT of the bar at 300px
          wide, with everything else pushed right (northern-lights.html:60-62).
          F-107 r1 review (item 8): command-palette.tsx now renders its own
          icon-only trigger below `sm` and hides its 300px-wide one there
          instead of this wrapper hiding the whole thing — so this div just
          follows suit: unconstrained width (the icon trigger's own size)
          below `sm`, the mockup's 300px only at sm+. */}
      {/* F-107 r2 review (item 3): `sm:min-w-0`, not unconditional —
          below `sm` the icon trigger (32px) is the only content, and
          letting the WRAPPER shrink below that would overlap it with
          whatever sits to its right; `assertHeaderChildrenInBounds`
          (phone-width.spec.ts) checks each child's own left/right edges,
          not overlap BETWEEN siblings, so this would not have failed that
          check even though it was wrong. `min-w-0` is still needed at
          sm+, where the 300px desktop trigger's own `shrink-0` content
          needs the wrapper free to shrink toward it.
          minors-1b item 2 (measured on the built app, agency, 640-900px):
          `min-w-0` let the wrapper shrink PAST its own button's 128px
          content width, down to 0-5px — the button itself (`shrink-0` from
          ui/button.tsx) never shrank with it, so it painted outside its
          now-tiny wrapper and over the status indicator beside it.
          `min-w-[128px]` is the fix: the wrapper still shrinks from 300px
          toward the button's own size, same as before, but never below
          it — the org name's own cap just below gives that 128px room to
          exist in. */}
      {palette ? (
        <div className="mr-auto flex items-center sm:min-w-[128px] sm:w-[300px]">{palette}</div>
      ) : null}
      {/* Ask panel PR 2: the ghost "Ask" button, first in the right-hand cluster. NOT displayed below `lg`: a ghost
          `size="sm"` button with an icon is 36px (10 + 16 + 10, button.tsx) plus a gap, and below `lg` the agency's
          closed status in Spanish already fills this header (fix round 1, I-1; the arithmetic is in the PR report).
          The same element's floating button (AskFloatingTrigger) stands in for it there. Icon only at `lg`, its word and shortcut hint
          from `xl` (AskTrigger, components/ask/ask-conversation.tsx). There is no wrapper element (the Sheet's
          root renders no DOM and its content portals out), so a hidden trigger costs no gap either. */}
      {ask}
      {/* Task 5: DESIGN.md's "AI presence" pattern — in-account only, both
          audiences, renders nothing outside an account or with no enabled
          voice profile. A "use client" child so the pathname-keyed read it
          needs doesn't cost this header its server-component status; see
          topbar-presence.tsx's own doc comment. Leading position, ahead of
          the right-aligned cluster below — this header stays `justify-end`
          unchanged, so a null render here costs nothing structurally. */}
      <TopbarPresence />
      <ThemeToggle />
      {/* F-107 r5 review (item 1, CRITICAL — supersedes r4's own fix,
          which did nothing): Clerk's own trigger sizes to the full org
          name and never shrinks on its own. The r4 fix passed a CLASS
          STRING ("hidden sm:block") for `organizationPreviewTextContainer
          __organizationSwitcherTrigger` — but this app's own sign-in page
          (app/(dashboard)/sign-in/[[...sign-in]]/page.tsx) already proved,
          by measuring computed style on a live node, that a class string
          here does nothing: Clerk's runtime CSS-in-JS emits its
          structural rules UNLAYERED, and unlayered author CSS beats
          Tailwind's layered utilities (`@layer utilities`) at any
          specificity, REGARDLESS of layer ordering. The dashboard's own
          `ClerkProvider` ((dashboard)/layout.tsx) sets no `cssLayerName`
          either, so nothing here is even in a layer to begin with — the
          same failure mode, not a different one. The fix is the SAME one
          sign-in already uses: a STYLE OBJECT, which Clerk merges into
          its OWN generated rule rather than fighting it on specificity. A
          nested at-rule inside that object is Emotion's own supported
          syntax (Clerk's styling engine) — verified empirically by the
          computed-style probe in phone-width.spec.ts, the same way
          signed-out.spec.ts verifies every OTHER style object on the
          sign-in page, not assumed from this comment alone.

          The r4 wrapper (`max-w-10 overflow-hidden`) is gone: it was
          doing the ONLY real clipping while the class-string brace above
          silently failed, but `overflow-hidden` on a direct ancestor of
          a FOCUSABLE trigger clips that trigger's own focus ring
          (DESIGN.md's keyboard DoD item) — and now that the real fix
          hides the text, Clerk's own trigger is avatar-width on its own
          (same as UserButton beside it, which has never needed a
          wrapper); nothing needs to clip it, and no wrapper div remains
          to need `min-w-0` on.

          minors-1b item 2 (measured on the built app, 640-900px, pre-existing
          S-47d bug): visible from `sm` (the media query above hides it only
          below 640px), the org name's OWN text container had no width cap at
          all and took up to 269px, leaving the search wrapper's `min-w` above
          nowhere to shrink into. `maxWidth`/`overflow`/`textOverflow` on the
          SAME style-object key truncate it with an ellipsis instead — an
          Emotion-supported sibling of the existing `@media` key, on the
          chrome's own internal org label (never a tenant's brand name), the
          same mechanism this whole element already proved works (the `@media`
          key above, verified at runtime by phone-width.spec.ts's own
          computed-style probe). The X button (UserButton beside it) needs no
          matching cap: Clerk sizes it to its avatar alone, never to a name. */}
      {/* S-10 T9b (owner decision Q6): Clerk's widgets stay English until
          F-117, inside a shell that reads the person's own language — one
          English island around both (clerk-english-island.tsx). */}
      <ClerkEnglishIsland>
      {isAgency ? (
        <OrganizationSwitcher
          hidePersonal
          appearance={{
            elements: {
              organizationPreviewTextContainer__organizationSwitcherTrigger: {
                maxWidth: 140,
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
                "@media (max-width: 639.98px)": { display: "none" },
              },
            },
          }}
        />
      ) : null}
      <UserMenu />
      </ClerkEnglishIsland>
    </header>
  );
}

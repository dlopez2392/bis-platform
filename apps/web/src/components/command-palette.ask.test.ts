import { describe, it, expect, vi, beforeEach } from "vitest";
import { isValidElement, type ReactNode } from "react";

/**
 * Ask panel PR 2: the palette's "Ask" entry opens the panel, and does nothing else (no theme toggle, no navigation).
 * No DOM renderer in apps/web, so CommandPalette is called as a function with its hooks stubbed (the contact drawer's
 * wiring-test idiom), and the entry's own CommandItem is found in the returned tree and selected.
 */
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    useEffect: () => {},
    useState: (init: unknown) => [typeof init === "function" ? (init as () => unknown)() : init, vi.fn()],
    useSyncExternalStore: (_s: unknown, _c: unknown, server: () => unknown) => server(),
  };
});
const nav = vi.hoisted(() => ({ pathname: "/dashboard/accounts/acc_1/calendar", push: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ usePathname: () => nav.pathname, useRouter: () => ({ push: nav.push, refresh: nav.refresh }) }));
const theme = vi.hoisted(() => ({ setTheme: vi.fn() }));
vi.mock("next-themes", () => ({ useTheme: () => ({ resolvedTheme: "dark", setTheme: theme.setTheme }) }));
vi.mock("sonner", () => ({ toast: { error: vi.fn() } }));
vi.mock("@/app/(dashboard)/dashboard/preferences/actions", () => ({ setMyThemeAction: vi.fn() }));
vi.mock("@/components/locale-provider", () => ({ useLocale: () => "en" }));
const ask = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock("@/components/ask/ask-shortcut", () => ({ openAskPanel: ask.open }));
const toggle = vi.hoisted(() => ({ fn: vi.fn() }));
vi.mock("@/components/theme-toggle", () => ({ toggleTheme: toggle.fn }));

const { CommandPalette } = await import("./command-palette");

function findAll(node: ReactNode, match: (props: Record<string, unknown>) => boolean): Record<string, unknown>[] {
  if (Array.isArray(node)) return node.flatMap((n) => findAll(n, match));
  if (!isValidElement(node)) return [];
  const props = node.props as Record<string, unknown>;
  return [...(match(props) ? [props] : []), ...findAll(props.children as ReactNode, match)];
}

const itemsOf = (props: { isAgency: boolean; isOwner: boolean; isTechnician: boolean }) =>
  findAll(CommandPalette(props), (p) => typeof p.value === "string" && typeof p.onSelect === "function");

describe("CommandPalette — the Ask entry opens the panel", () => {
  beforeEach(() => { ask.open.mockClear(); toggle.fn.mockClear(); nav.push.mockClear(); });

  it("selecting it calls openAskPanel and nothing else (mutation: fall through to toggleTheme -> FAILS)", () => {
    const item = itemsOf({ isAgency: false, isOwner: true, isTechnician: false }).find((p) => p.value === "action:open-ask");
    expect(item).toBeDefined();
    (item!.onSelect as () => void)();
    expect(ask.open).toHaveBeenCalledTimes(1);
    expect(toggle.fn).not.toHaveBeenCalled();
    expect(nav.push).not.toHaveBeenCalled();
  });

  it("the theme entry still toggles the theme and does not open the panel", () => {
    const item = itemsOf({ isAgency: false, isOwner: true, isTechnician: false }).find((p) => p.value === "action:toggle-theme");
    (item!.onSelect as () => void)();
    expect(toggle.fn).toHaveBeenCalledTimes(1);
    expect(ask.open).not.toHaveBeenCalled();
  });

  it("is not in a Technician's palette", () => {
    expect(itemsOf({ isAgency: false, isOwner: false, isTechnician: true }).some((p) => p.value === "action:open-ask")).toBe(false);
  });
});

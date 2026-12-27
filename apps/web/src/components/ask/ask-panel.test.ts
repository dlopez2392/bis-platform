import { describe, it, expect, vi } from "vitest";
import { isValidElement, type ReactElement } from "react";

/**
 * AskPanel is the outer half of the panel: it reads the pathname and decides whether there is a panel at all, and
 * WHICH conversation it is. The conversation lives in AskSession's own state, keyed by the account id, so React
 * throws it away when the account changes and keeps it while the person moves between one account's pages. Called
 * as a plain function (its only hook is usePathname, mocked here), so what it returns is inspected directly.
 */
const nav = vi.hoisted(() => ({ pathname: "/dashboard" }));
vi.mock("next/navigation", () => ({ usePathname: () => nav.pathname, useRouter: () => ({ push: vi.fn() }) }));

const { AskPanel, AskSession } = await import("./ask-panel");

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";

const render = (pathname: string) => {
  nav.pathname = pathname;
  return AskPanel();
};

describe("AskPanel: only under an account", () => {
  it("renders nothing outside /dashboard/accounts/<id>/… (mutation: render AskSession with a null id -> FAILS)", () => {
    for (const path of ["/dashboard", "/dashboard/preferences", "/dashboard/accounts", "/dashboard/numbers"]) {
      expect(render(path), path).toBeNull();
    }
  });

  it("renders the session for the account in the pathname", () => {
    const el = render(`/dashboard/accounts/${A}/calendar`) as ReactElement<{ accountId: string }>;
    expect(isValidElement(el)).toBe(true);
    expect(el.type).toBe(AskSession);
    expect(el.props.accountId).toBe(A);
  });
});

describe("AskPanel: the conversation survives moving between pages and is cleared when the account changes", () => {
  it("keys the session by the account id: same key on every page of one account, a new key on another (mutation: drop the key -> FAILS)", () => {
    const calendar = render(`/dashboard/accounts/${A}/calendar`) as ReactElement;
    const contact = render(`/dashboard/accounts/${A}/contacts/33333333-3333-4333-8333-333333333333`) as ReactElement;
    const other = render(`/dashboard/accounts/${B}/calendar`) as ReactElement;
    expect(calendar.key).toBe(A);
    expect(contact.key).toBe(calendar.key);
    expect(other.key).toBe(B);
    expect(other.key).not.toBe(calendar.key);
  });
});

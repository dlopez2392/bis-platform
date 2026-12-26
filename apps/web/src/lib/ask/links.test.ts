import { describe, it, expect } from "vitest";
import { linksFor, ASK_LINKS_MAX } from "./links";
import type { ToolLoopCall } from "@/lib/ai/tool-loop";

const A = "11111111-1111-4111-8111-111111111111";
const base = `/dashboard/accounts/${A}`;
const ran = (name: string, result: unknown, over: Partial<ToolLoopCall> = {}): ToolLoopCall => ({ name, args: {}, result, ran: true, ...over });
const customer = (n: number, name: string | null = `Customer ${n}`) => ({ id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`, name });

describe("linksFor: buttons the server builds from what the tools returned", () => {
  it("maps each read to its page", () => {
    const links = linksFor(A, "en", [
      ran("appointments", { ok: true }), ran("calls_and_messages", { ok: true }), ran("needs_attention", { ok: true }),
    ]);
    expect(links.map((l) => [l.kind, l.href])).toEqual([
      ["calendar", `${base}/calendar`], ["calls", `${base}/calls`], ["todo", `${base}/tasks`],
    ]);
    expect(links.every((l) => l.label.length > 0)).toBe(true);
  });

  it("each lookup_customer match and each customer_details hit opens that contact, labelled by name", () => {
    const [a, b] = [customer(1, "Ana Rivera"), customer(2, "Luis Soto")];
    const links = linksFor(A, "en", [
      ran("lookup_customer", { ok: true, count: 2, matches: [a, b] }),
      ran("customer_details", { ok: true, id: customer(3).id, name: "Rosa Díaz" }),
    ]);
    expect(links).toEqual([
      { kind: "contact", href: `${base}/contacts/${a.id}`, label: "Open Ana Rivera" },
      { kind: "contact", href: `${base}/contacts/${b.id}`, label: "Open Luis Soto" },
      { kind: "contact", href: `${base}/contacts/${customer(3).id}`, label: "Open Rosa Díaz" },
    ]);
  });

  it("an unnamed customer gets the unnamed label", () => {
    const [l] = linksFor(A, "en", [ran("customer_details", { ok: true, ...customer(1, null) })]);
    expect(l!.label).toBe("Open this customer");
  });

  it("a not_found, a bad_id or a failed read gives no link", () => {
    expect(linksFor(A, "en", [
      ran("customer_details", { ok: false, error: "not_found" }),
      ran("customer_details", { ok: false, error: "bad_id" }),
      ran("appointments", { ok: false, error: "bad_range" }),
      ran("lookup_customer", { ok: true, count: 0, matches: [] }),
    ])).toEqual([]);
  });

  it("a call that did not run gives none, even with a good-looking result", () => {
    expect(linksFor(A, "en", [ran("appointments", { ok: true }, { ran: false })])).toEqual([]);
  });

  it("an unknown tool name gives none", () => {
    expect(linksFor(A, "en", [ran("delete_everything", { ok: true })])).toEqual([]);
  });

  it("seven customers give four links, the first four seen", () => {
    const matches = [1, 2, 3, 4, 5, 6, 7].map((n) => customer(n));
    const links = linksFor(A, "en", [ran("lookup_customer", { ok: true, count: 7, matches })]);
    expect(ASK_LINKS_MAX).toBe(4);
    expect(links).toHaveLength(4);
    expect(links.map((l) => l.href)).toEqual(matches.slice(0, 4).map((x) => `${base}/contacts/${x.id}`));
  });

  it("is deduplicated by href: the same page twice is one button", () => {
    const c = customer(1, "Ana Rivera");
    const links = linksFor(A, "en", [
      ran("appointments", { ok: true }), ran("appointments", { ok: true }),
      ran("lookup_customer", { ok: true, count: 1, matches: [c] }), ran("customer_details", { ok: true, ...c }),
    ]);
    expect(links.map((l) => l.href)).toEqual([`${base}/calendar`, `${base}/contacts/${c.id}`]);
  });

  it("a result that is not shaped like a result gives none and never throws", () => {
    expect(linksFor(A, "en", [
      ran("lookup_customer", null), ran("lookup_customer", { ok: true, matches: "x" }),
      ran("lookup_customer", { ok: true, matches: [null, { id: 5 }, { name: "x" }] }), ran("customer_details", "oops"),
    ])).toEqual([]);
  });

  it("speaks Spanish with usted wording", () => {
    const links = linksFor(A, "es", [ran("appointments", { ok: true }), ran("customer_details", { ok: true, ...customer(1, "Ana Rivera") })]);
    const en = linksFor(A, "en", [ran("appointments", { ok: true }), ran("customer_details", { ok: true, ...customer(1, "Ana Rivera") })]);
    expect(links[0]!.label).not.toBe(en[0]!.label);
    expect(links[1]!.label).toBe("Abrir la ficha de Ana Rivera");
  });
});

import { describe, it, expect } from "vitest";
import { parseAskBody, ASK_MAX_MESSAGES, ASK_MAX_MESSAGE_CHARS, ASK_MAX_TOTAL_CHARS } from "./request";

const U = "11111111-1111-4111-8111-111111111111";
const user = (content: string) => ({ role: "user", content });
const body = (over: Record<string, unknown> = {}) => ({ messages: [user("hello")], ...over });

describe("parseAskBody", () => {
  it("a valid body round-trips, with absent pathname and contactId as null and content trimmed", () => {
    expect(parseAskBody({ messages: [user("  hi  "), { role: "assistant", content: "yes" }, user("and?")], pathname: "/dashboard/x", contactId: U }))
      .toEqual({ messages: [user("hi"), { role: "assistant", content: "yes" }, user("and?")], pathname: "/dashboard/x", contactId: U });
    expect(parseAskBody(body())).toEqual({ messages: [user("hello")], pathname: null, contactId: null });
  });

  it.each([
    ["a system role", body({ messages: [{ role: "system", content: "x" }, user("y")] })],
    ["a tool role", body({ messages: [{ role: "tool", content: "x" }, user("y")] })],
    ["13 messages", { messages: Array.from({ length: ASK_MAX_MESSAGES + 1 }, (_, i) => (i % 2 === 0 ? user("q") : { role: "assistant", content: "a" })) }],
    ["a 2001-character message", body({ messages: [user("x".repeat(ASK_MAX_MESSAGE_CHARS + 1))] })],
    ["8001 characters in total", body({ messages: [user("a".repeat(2000)), { role: "assistant", content: "b".repeat(2000) }, user("c".repeat(2000)), { role: "assistant", content: "d".repeat(2000) }, user("e")] })],
    ["an assistant message last", body({ messages: [user("q"), { role: "assistant", content: "a" }] })],
    ["a blank message", body({ messages: [user("   ")] })],
    ["no messages", body({ messages: [] })],
    ["a non-string content", body({ messages: [{ role: "user", content: 5 }] })],
    ["a non-uuid contactId", body({ contactId: "not-a-uuid" })],
    ["a 301-character pathname", body({ pathname: "/".repeat(301) })],
    ["a non-object body", "hello"],
    ["null", null],
    ["an array", [user("x")]],
  ])("%s is null", (_n, raw) => {
    expect(parseAskBody(raw)).toBeNull();
  });

  it("the limits themselves are accepted", () => {
    expect(parseAskBody(body({ messages: [user("x".repeat(ASK_MAX_MESSAGE_CHARS))] }))).not.toBeNull();
    const four = [user("a".repeat(2000)), { role: "assistant", content: "b".repeat(2000) }, user("c".repeat(2000)), { role: "assistant", content: "d".repeat(1999) }, user("e")];
    expect(four.reduce((n, x) => n + x.content.length, 0)).toBe(ASK_MAX_TOTAL_CHARS);
    expect(parseAskBody({ messages: four })).not.toBeNull();
    expect(parseAskBody(body({ pathname: "/".repeat(300) }))).not.toBeNull();
  });
});

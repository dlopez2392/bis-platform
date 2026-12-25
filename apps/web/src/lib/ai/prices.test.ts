import { describe, it, expect } from "vitest";
import { PRICES, isPricedModel, costMicroUsd, estimatedTokens } from "./prices";

describe("the price table (spec 3.5)", () => {
  it("gpt-4o-mini at $0.15 and $0.60 per million tokens, in micro-dollars (mutation: 150 instead of 150_000 -> FAILS)", () => {
    expect(PRICES["gpt-4o-mini"]).toEqual({ inputMicroUsdPerMTok: 150_000, outputMicroUsdPerMTok: 600_000 });
  });
  it("gpt-6-luna at $0.10 and $0.50 per million tokens (OpenAI's pricing page, 2026-11-26; mutation: 0.15 -> 150_000 -> FAILS)", () => {
    expect(PRICES["gpt-6-luna"]).toEqual({ inputMicroUsdPerMTok: 100_000, outputMicroUsdPerMTok: 500_000 });
    // The same post-call completion on luna: ceil((4000 * 100000 + 200 * 500000) / 1e6) = 500, against 4o-mini's 720.
    expect(costMicroUsd("gpt-6-luna", 4000, 200)).toBe(500);
    expect(isPricedModel("gpt-6-luna")).toBe(true);
  });
  it("gpt-6.1-terra at $1.00 and $5.00 per million tokens (OpenAI's pricing page, Standard, short context, 2026-12-25; mutation: 0.10 -> 100_000 -> FAILS)", () => {
    expect(PRICES["gpt-6.1-terra"]).toEqual({ inputMicroUsdPerMTok: 1_000_000, outputMicroUsdPerMTok: 5_000_000 });
    // A web chat turn of 4,000 in and 200 out: ceil((4000 * 1000000 + 200 * 5000000) / 1e6) = 5000, ten times luna's 500.
    expect(costMicroUsd("gpt-6.1-terra", 4000, 200)).toBe(5000);
    expect(isPricedModel("gpt-6.1-terra")).toBe(true);
  });
  it("a post-call completion of 4,000 in and 200 out costs 720 micro-dollars (spec 3.4's $0.0007)", () => {
    expect(costMicroUsd("gpt-4o-mini", 4000, 200)).toBe(720);
  });
  it("rounds UP, so a tiny call is never free (mutation: Math.round -> 0 -> FAILS)", () => {
    expect(costMicroUsd("gpt-4o-mini", 1, 0)).toBe(1);
  });
  it("only a model in the table is priced, and never a prototype name (mutation: `model in PRICES` -> 'toString' passes -> FAILS)", () => {
    expect([isPricedModel("gpt-4o-mini"), isPricedModel("gpt-9"), isPricedModel("toString"), isPricedModel("")]).toEqual([true, false, false, false]);
  });
  it("estimates a token per four characters, rounding up (mutation: Math.floor -> FAILS)", () => {
    expect([estimatedTokens(0), estimatedTokens(1), estimatedTokens(8), estimatedTokens(9)]).toEqual([0, 1, 2, 3]);
  });
});

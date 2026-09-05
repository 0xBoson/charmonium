import { describe, it, expect } from "vitest";
import {
  normalizeMarket,
  normalizePosition,
  normalizeFill,
  normalizeBook,
  feeToBps,
} from "../src/ondo/normalize.ts";

describe("feeToBps", () => {
  it("converts a fraction to bps (0.0001 -> 1)", () => {
    expect(feeToBps("0.0001", 99)).toBeCloseTo(1);
  });
  it("passes through a value already in bps", () => {
    expect(feeToBps("2.5", 99)).toBeCloseTo(2.5);
  });
  it("falls back when empty or NaN", () => {
    expect(feeToBps("", 1)).toBe(1);
    expect(feeToBps(undefined, 2.5)).toBe(2.5);
    expect(feeToBps("abc", 7)).toBe(7);
  });
});

describe("normalizeMarket", () => {
  it("maps increments, uses live maxLeverage + fee fallbacks", () => {
    const m = normalizeMarket(
      { market: "AAPL-USD.P", baseIncrement: "0.01", quoteIncrement: "0.01" },
      undefined,
    );
    expect(m.symbol).toBe("AAPL-USD.P");
    expect(m.baseIncrement).toBe("0.01");
    expect(m.maxLeverage).toBe(20); // hardcoded fallback (no live marginInfo here)
    expect(m.makerFeeBps).toBe(1.5); // live fallback
    expect(m.takerFeeBps).toBe(3.5);
  });

  it("prefers live /v1/markets fees + maxLeverage when present", () => {
    const m = normalizeMarket(
      {
        market: "XAU-USD.P",
        baseIncrement: "0.001",
        quoteIncrement: "0.01",
        longName: "Gold",
        tags: ["Commodity"],
        makerFee: "0.00015",
        takerFee: "0.00035",
        marginInfo: [{ maxLeverage: "25" }],
      },
      undefined,
    );
    expect(m.makerFeeBps).toBeCloseTo(1.5);
    expect(m.takerFeeBps).toBeCloseTo(3.5);
    expect(m.maxLeverage).toBe(25); // from live marginInfo, beats docs table
    expect(m.displayName).toBe("Gold");
    expect(m.category).toBe("Commodity");
  });
});

describe("normalizePosition", () => {
  it("keeps long size positive", () => {
    const p = normalizePosition({
      market: "AAPL-USD.P",
      direction: "long",
      netQuantity: "5",
      averageEntryPrice: "100",
      markPrice: "101",
      unrealizedPnl: "5",
      leverage: "2",
    });
    expect(p.size).toBe("5");
    expect(p.leverage).toBe(2);
  });

  it("flips short size negative", () => {
    const p = normalizePosition({
      market: "AAPL-USD.P",
      direction: "short",
      netQuantity: "3",
      averageEntryPrice: "100",
      markPrice: "99",
      unrealizedPnl: "3",
      leverage: "2",
    });
    expect(p.size).toBe("-3");
  });
});

describe("normalizeFill", () => {
  it("maps id/fields and coerces timestamp", () => {
    const f = normalizeFill({
      id: "f1",
      orderId: "o1",
      market: "AAPL-USD.P",
      side: "buy",
      price: "100",
      size: "1",
      fee: "0.01",
      isMaker: true,
      time: "1700000000000",
    });
    expect(f.fillId).toBe("f1");
    expect(f.isMaker).toBe(true);
    expect(f.timestamp).toBe(1_700_000_000_000);
  });
});

describe("normalizeBook", () => {
  it("passes through bids/asks and defaults empty arrays", () => {
    const b = normalizeBook({
      market: "AAPL-USD.P",
      bids: [["100", "5"]],
      asks: [["101", "3"]],
      time: "123",
    });
    expect(b.bids).toEqual([["100", "5"]]);
    expect(b.timestamp).toBe(123);
  });
});

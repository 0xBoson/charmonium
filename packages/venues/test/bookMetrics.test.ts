import { describe, it, expect } from "vitest";
import {
  measureBookHealth,
  adverseJumpFromTrades,
  atrFractionFromCandles,
} from "../src/scout/bookMetrics.ts";

describe("measureBookHealth", () => {
  it("computes spread, depth, imbalance", () => {
    const h = measureBookHealth({
      bids: [
        ["100", "10"],
        ["99.5", "20"],
      ],
      asks: [
        ["100.1", "8"],
        ["100.5", "15"],
      ],
    }, 50);
    expect(h).not.toBeNull();
    expect(h!.spreadBps).toBeCloseTo(10, 0); // 0.1/100.05 * 1e4 ≈ 10
    expect(h!.depthNearMidUsd).toBeGreaterThan(0);
    expect(Math.abs(h!.imbalance)).toBeLessThan(1);
  });

  it("returns null on crossed/empty book", () => {
    expect(measureBookHealth({ bids: [], asks: [["1", "1"]] })).toBeNull();
  });
});

describe("adverseJumpFromTrades", () => {
  it("finds max jump", () => {
    expect(adverseJumpFromTrades([100, 100.1, 101])).toBeCloseTo(0.00899, 3);
  });
});

describe("atrFractionFromCandles", () => {
  it("returns positive atr/mid", () => {
    const atr = atrFractionFromCandles([
      { high: 101, low: 99, close: 100 },
      { high: 102, low: 100, close: 101 },
      { high: 103, low: 100.5, close: 102 },
    ]);
    expect(atr).not.toBeNull();
    expect(atr!).toBeGreaterThan(0);
  });
});

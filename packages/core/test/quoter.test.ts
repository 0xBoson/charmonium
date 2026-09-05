import { describe, it, expect } from "vitest";
import { computeQuotes, referencePrice } from "../src/quoter.ts";
import { inventoryState } from "../src/inventory.ts";
import { MODE_PARAMS, BIAS_PARAMS, INVENTORY_CAP_FRACTION } from "../src/params.ts";
import type { Market, BookUpdate } from "@charmonium/shared";

const market: Market = {
  symbol: "BTC-USD.P",
  baseIncrement: "0.0001",
  quoteIncrement: "0.01",
  maxLeverage: 20,
  makerFeeBps: 1.5,
  takerFeeBps: 3.5,
};

const reference = 100;
const deployed = 100_000;

function flatInv() {
  return inventoryState(0, reference, deployed, BIAS_PARAMS.neutral);
}

describe("computeQuotes", () => {
  it("lays a symmetric two-sided ladder for neutral bias / flat inventory", () => {
    const q = computeQuotes({
      reference,
      market,
      mode: MODE_PARAMS.normal,
      bias: BIAS_PARAMS.neutral,
      deployedNotional: deployed,
      inventory: flatInv(),
      referenceMode: "mid",
    });
    const buys = q.filter((x) => x.side === "buy");
    const sells = q.filter((x) => x.side === "sell");
    expect(buys).toHaveLength(MODE_PARAMS.normal.levels);
    expect(sells).toHaveLength(MODE_PARAMS.normal.levels);
    // Mirror image around the reference.
    expect(buys.every((b) => b.price < reference)).toBe(true);
    expect(sells.every((s) => s.price > reference)).toBe(true);
  });

  it("prices bids below and asks above the reference (postOnly-safe)", () => {
    const q = computeQuotes({
      reference,
      market,
      mode: MODE_PARAMS.aggressive,
      bias: BIAS_PARAMS.neutral,
      deployedNotional: deployed,
      inventory: flatInv(),
      referenceMode: "mid",
    });
    for (const quote of q) {
      if (quote.side === "buy") expect(quote.price).toBeLessThan(reference);
      else expect(quote.price).toBeGreaterThan(reference);
    }
  });

  it("ladders each level further from reference by levelStepBps", () => {
    const q = computeQuotes({
      reference,
      market,
      mode: MODE_PARAMS.passive,
      bias: BIAS_PARAMS.neutral,
      deployedNotional: deployed,
      inventory: flatInv(),
      referenceMode: "mid",
    });
    const buys = q.filter((x) => x.side === "buy").map((x) => x.price);
    // Deeper levels are lower-priced bids.
    for (let i = 1; i < buys.length; i++) {
      expect(buys[i]!).toBeLessThan(buys[i - 1]!);
    }
  });

  it("rounds bids down and asks up to the quote increment", () => {
    const q = computeQuotes({
      reference: 100.007,
      market,
      mode: MODE_PARAMS.normal,
      bias: BIAS_PARAMS.neutral,
      deployedNotional: deployed,
      inventory: flatInv(),
      referenceMode: "mid",
    });
    for (const quote of q) {
      const ticks = quote.price / 0.01;
      expect(Math.abs(ticks - Math.round(ticks))).toBeLessThan(1e-6);
    }
  });

  it("floors sizes to the base increment and drops sub-min levels", () => {
    const q = computeQuotes({
      reference,
      market,
      mode: MODE_PARAMS.normal,
      bias: BIAS_PARAMS.neutral,
      deployedNotional: deployed,
      inventory: flatInv(),
      referenceMode: "mid",
    });
    for (const quote of q) {
      expect(quote.size).toBeGreaterThanOrEqual(0.0001);
      const steps = quote.size / 0.0001;
      expect(Math.abs(steps - Math.round(steps))).toBeLessThan(1e-6);
    }
  });

  it("long bias quotes larger bids than asks", () => {
    const q = computeQuotes({
      reference,
      market,
      mode: MODE_PARAMS.normal,
      bias: BIAS_PARAMS.long,
      deployedNotional: deployed,
      inventory: inventoryState(0, reference, deployed, BIAS_PARAMS.long),
      referenceMode: "mid",
    });
    const topBuy = q.find((x) => x.side === "buy")!;
    const topSell = q.find((x) => x.side === "sell")!;
    expect(topBuy.size).toBeGreaterThan(topSell.size);
  });

  it("drops the buy side entirely when inventory suppresses buys", () => {
    const capSize = (deployed * INVENTORY_CAP_FRACTION) / reference;
    const inv = inventoryState(capSize, reference, deployed, BIAS_PARAMS.neutral);
    expect(inv.suppress).toBe("buy");
    const q = computeQuotes({
      reference,
      market,
      mode: MODE_PARAMS.normal,
      bias: BIAS_PARAMS.neutral,
      deployedNotional: deployed,
      inventory: inv,
      referenceMode: "mid",
    });
    expect(q.some((x) => x.side === "buy")).toBe(false);
    expect(q.some((x) => x.side === "sell")).toBe(true);
  });

  it("returns nothing for a non-positive reference or notional", () => {
    const inv = flatInv();
    expect(
      computeQuotes({ reference: 0, market, mode: MODE_PARAMS.normal, bias: BIAS_PARAMS.neutral, deployedNotional: deployed, inventory: inv, referenceMode: "mid" }),
    ).toHaveLength(0);
    expect(
      computeQuotes({ reference, market, mode: MODE_PARAMS.normal, bias: BIAS_PARAMS.neutral, deployedNotional: 0, inventory: inv, referenceMode: "mid" }),
    ).toHaveLength(0);
  });
});

describe("referencePrice", () => {
  const book: BookUpdate = {
    market: "BTC-USD.P",
    bids: [["99.98", "1"]],
    asks: [["100.02", "1"]],
    timestamp: 0,
  };

  it("returns the mid of the top of book", () => {
    expect(referencePrice(book, "mid")).toBeCloseTo(100.0, 6);
  });

  it("grid and blend fall back to mid in V1", () => {
    expect(referencePrice(book, "grid")).toBeCloseTo(100.0, 6);
    expect(referencePrice(book, "blend")).toBeCloseTo(100.0, 6);
  });

  it("falls back to a single side when the book is one-sided", () => {
    expect(referencePrice({ ...book, asks: [] }, "mid")).toBeCloseTo(99.98, 6);
    expect(referencePrice({ ...book, bids: [] }, "mid")).toBeCloseTo(100.02, 6);
  });
});

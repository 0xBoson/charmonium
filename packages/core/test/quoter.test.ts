import { describe, it, expect } from "vitest";
import { computeQuotes, referencePrice, resolveLevelTickOffsets, reservationPrice } from "../src/quoter.ts";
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

  it("ladders each level further from reference", () => {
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

  it("long bias quotes larger bids than asks when near target (mild)", () => {
    // Long target = 40% of cap; sit on target so |dev|~0 (both sides quote).
    // Sit on long target so |dev|~0 (both sides quote). At flat, |dev|=0.4 is
    // still join under v1.1.2 (improve at 0.50) — do not use flat inventory here.
    const targetSize = (0.4 * deployed * INVENTORY_CAP_FRACTION) / reference;
    const q = computeQuotes({
      reference,
      market,
      mode: MODE_PARAMS.normal,
      bias: BIAS_PARAMS.long,
      deployedNotional: deployed,
      inventory: inventoryState(targetSize, reference, deployed, BIAS_PARAMS.long),
      referenceMode: "mid",
    });
    const topBuy = q.find((x) => x.side === "buy")!;
    const topSell = q.find((x) => x.side === "sell")!;
    expect(topBuy).toBeDefined();
    expect(topSell).toBeDefined();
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

  it("Arcus-like fee=0: normal mode bids within ~1–3 ticks of mid (not tens of $)", () => {
    const arcusBtc: Market = {
      symbol: "BTC-USD",
      baseIncrement: "0.0001",
      quoteIncrement: "0.1",
      maxLeverage: 40,
      makerFeeBps: 0,
      takerFeeBps: 2.25,
    };
    const mid = 80_000;
    const inv = inventoryState(0, mid, deployed, BIAS_PARAMS.neutral);
    const q = computeQuotes({
      reference: mid,
      market: arcusBtc,
      mode: MODE_PARAMS.normal,
      bias: BIAS_PARAMS.neutral,
      deployedNotional: deployed,
      inventory: inv,
      referenceMode: "mid",
      bestBid: mid - 0.1,
      bestAsk: mid + 0.1,
    });
    const bids = q.filter((x) => x.side === "buy").map((x) => x.price);
    const asks = q.filter((x) => x.side === "sell").map((x) => x.price);
    expect(bids.length).toBe(3);
    expect(asks.length).toBe(3);

    const tick = 0.1;
    const topBid = Math.max(...bids);
    const topAsk = Math.min(...asks);
    // Before (bps): 4/7/10 bps → $32 / $56 / $80 off mid.
    // After normal: 1/3/5 ticks → $0.10 / $0.30 / $0.50.
    expect(bids.sort((a, b) => b - a)).toEqual([79999.9, 79999.7, 79999.5]);
    expect(asks.sort((a, b) => a - b)).toEqual([80000.1, 80000.3, 80000.5]);
    expect(mid - topBid).toBeCloseTo(tick, 10);
    expect(topAsk - mid).toBeCloseTo(tick, 10);

    const offsets = resolveLevelTickOffsets(MODE_PARAMS.normal, arcusBtc, mid);
    expect(offsets).toEqual([1, 3, 5]);
  });

  it("never crosses the live BBO when book is available", () => {
    const mid = 100;
    const inv = flatInv();
    const q = computeQuotes({
      reference: mid,
      market,
      mode: MODE_PARAMS.aggressive,
      bias: BIAS_PARAMS.neutral,
      deployedNotional: deployed,
      inventory: inv,
      referenceMode: "mid",
      bestBid: 99.9,
      bestAsk: 100.1,
    });
    for (const quote of q) {
      if (quote.side === "buy") expect(quote.price).toBeLessThan(100.1);
      else expect(quote.price).toBeGreaterThan(99.9);
    }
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

  it("grid and blend use microprice when sizes available (equal → mid)", () => {
    expect(referencePrice(book, "grid")).toBeCloseTo(100.0, 6);
    expect(referencePrice(book, "blend")).toBeCloseTo(100.0, 6);
  });

  it("microprice leans into size imbalance", () => {
    const imbalanced: BookUpdate = {
      market: "BTC-USD.P",
      bids: [["99.98", "10"]],
      asks: [["100.02", "1"]],
      timestamp: 0,
    };
    // Heavy bid size → microprice closer to ask
    const mp = referencePrice(imbalanced, "microprice")!;
    expect(mp).toBeGreaterThan(100.0);
    expect(referencePrice(imbalanced, "mid")).toBeCloseTo(100.0, 6);
  });

  it("falls back to a single side when the book is one-sided", () => {
    expect(referencePrice({ ...book, asks: [] }, "mid")).toBeCloseTo(99.98, 6);
    expect(referencePrice({ ...book, bids: [] }, "mid")).toBeCloseTo(100.02, 6);
  });
});


describe("reservationPrice", () => {
  it("shifts below mid when long (dev > 0)", () => {
    expect(reservationPrice(100, 1, 0.1, 3)).toBeCloseTo(99.7, 10);
  });
  it("shifts above mid when short (dev < 0)", () => {
    expect(reservationPrice(100, -1, 0.1, 3)).toBeCloseTo(100.3, 10);
  });
  it("equals mid when flat", () => {
    expect(reservationPrice(100, 0, 0.1, 3)).toBe(100);
  });
});

describe("inventory-smart quoting", () => {
  const arcusBtc: Market = {
    symbol: "BTC-USD",
    baseIncrement: "0.0001",
    quoteIncrement: "0.1",
    maxLeverage: 40,
    makerFeeBps: 0,
    takerFeeBps: 2.25,
  };
  const mid = 80_000;
  const tick = 0.1;
  const deployedLocal = 100_000;

  it("when long, asks hug/join touch and bids retreat", () => {
    // |dev| ~ 0.30 → join (cap = 0.5 * 100k = 50k; join∈[0.25,0.50))
    const size = (0.30 * deployedLocal * 0.5) / mid;
    const inv = inventoryState(size, mid, deployedLocal, BIAS_PARAMS.neutral, 0.5);
    expect(inv.dev).toBeGreaterThanOrEqual(0.25);
    expect(inv.dev).toBeLessThan(0.50);
    expect(inv.urgency).toBe("join");
    expect(inv.exitSide).toBe("sell");
    expect(inv.suppress).not.toBe("sell");

    const q = computeQuotes({
      reference: mid,
      market: arcusBtc,
      mode: MODE_PARAMS.normal,
      bias: BIAS_PARAMS.neutral,
      deployedNotional: deployedLocal,
      inventory: inv,
      referenceMode: "mid",
      bestBid: mid - tick,
      bestAsk: mid + tick,
    });
    const bids = q.filter((x) => x.side === "buy").map((x) => x.price);
    const asks = q.filter((x) => x.side === "sell").map((x) => x.price);
    expect(asks.length).toBeGreaterThan(0);
    expect(bids.length).toBeGreaterThan(0);

    const topAsk = Math.min(...asks);
    const topBid = Math.max(...bids);
    // Exit joins best ask
    expect(topAsk).toBeCloseTo(mid + tick, 10);
    // Entry (bid) is wider than flat 1-tick (reservation + urgency widen)
    expect(mid - topBid).toBeGreaterThan(tick + 1e-9);
  });

  it("at high |dev|, exit may improve touch by 1 tick (still postOnly)", () => {
    // cap = 0.5 * 100_000 = 50_000; size for |dev|=0.6 → 0.6*50000/80000
    const size = (0.6 * deployedLocal * 0.5) / mid;
    const inv2 = inventoryState(size, mid, deployedLocal, BIAS_PARAMS.neutral, 0.5);
    expect(inv2.urgency).toBe("improve");
    expect(inv2.reduceOnlyExit).toBe(true);

    const q = computeQuotes({
      reference: mid,
      market: arcusBtc,
      mode: MODE_PARAMS.normal,
      bias: BIAS_PARAMS.neutral,
      deployedNotional: deployedLocal,
      inventory: inv2,
      referenceMode: "mid",
      bestBid: mid - tick,
      bestAsk: mid + tick,
    });
    const asks = q.filter((x) => x.side === "sell");
    expect(asks.length).toBeGreaterThan(0);
    const topAsk = Math.min(...asks.map((x) => x.price));
    // improve: bestAsk - tick = mid
    expect(topAsk).toBeCloseTo(mid, 10);
    expect(topAsk).toBeGreaterThan(mid - tick); // still above bestBid
    expect(asks.every((a) => a.reduceOnly === true)).toBe(true);
    // entry suppressed at improve
    expect(q.some((x) => x.side === "buy")).toBe(false);
  });

  it("suppress never kills the exit side at hard cap", () => {
    const capSize = (deployedLocal * 0.5) / mid;
    const inv = inventoryState(capSize, mid, deployedLocal, BIAS_PARAMS.neutral, 0.5);
    expect(inv.suppress).toBe("buy");
    const q = computeQuotes({
      reference: mid,
      market: arcusBtc,
      mode: MODE_PARAMS.normal,
      bias: BIAS_PARAMS.neutral,
      deployedNotional: deployedLocal,
      inventory: inv,
      referenceMode: "mid",
      bestBid: mid - tick,
      bestAsk: mid + tick,
    });
    expect(q.some((x) => x.side === "buy")).toBe(false);
    expect(q.some((x) => x.side === "sell")).toBe(true);
  });

  it("adding side stays behind mid even when long (mild)", () => {
    const size = (0.1 * deployedLocal * 0.5) / mid; // |dev|=0.1 mild
    const inv = inventoryState(size, mid, deployedLocal, BIAS_PARAMS.neutral, 0.5);
    expect(inv.urgency).toBe("mild");
    const q = computeQuotes({
      reference: mid,
      market: arcusBtc,
      mode: MODE_PARAMS.normal,
      bias: BIAS_PARAMS.neutral,
      deployedNotional: deployedLocal,
      inventory: inv,
      referenceMode: "mid",
      bestBid: mid - tick,
      bestAsk: mid + tick,
    });
    for (const quote of q) {
      if (quote.side === "buy") expect(quote.price).toBeLessThan(mid);
      else expect(quote.price).toBeGreaterThan(mid);
    }
  });

  it("full-ladder Avellaneda: when long, ask ladder shifts toward mid and bids retreat", () => {
    // |dev|~0.3 → join (v1.1.2); innermost exit may join touch — compare deeper levels
    // for reservation skew (≥1 tick via INVENTORY_SKEW_TICKS=5).
    const size = (0.3 * deployedLocal * 0.5) / mid;
    const inv = inventoryState(size, mid, deployedLocal, BIAS_PARAMS.neutral, 0.5);
    expect(inv.urgency).toBe("join");
    expect(inv.dev).toBeGreaterThan(0);

    const flat = computeQuotes({
      reference: mid,
      market: arcusBtc,
      mode: MODE_PARAMS.normal,
      bias: BIAS_PARAMS.neutral,
      deployedNotional: deployedLocal,
      inventory: inventoryState(0, mid, deployedLocal, BIAS_PARAMS.neutral, 0.5),
      referenceMode: "mid",
      bestBid: mid - tick,
      bestAsk: mid + tick,
    });
    const skewed = computeQuotes({
      reference: mid,
      market: arcusBtc,
      mode: MODE_PARAMS.normal,
      bias: BIAS_PARAMS.neutral,
      deployedNotional: deployedLocal,
      inventory: inv,
      referenceMode: "mid",
      bestBid: mid - tick,
      bestAsk: mid + tick,
    });

    const flatAsks = flat.filter((x) => x.side === "sell").map((x) => x.price).sort((a, b) => a - b);
    const skewAsks = skewed.filter((x) => x.side === "sell").map((x) => x.price).sort((a, b) => a - b);
    const flatBids = flat.filter((x) => x.side === "buy").map((x) => x.price).sort((a, b) => b - a);
    const skewBids = skewed.filter((x) => x.side === "buy").map((x) => x.price).sort((a, b) => b - a);

    expect(skewAsks.length).toBe(flatAsks.length);
    expect(skewBids.length).toBeGreaterThan(0);
    // Deeper asks (skip innermost exit-touch) closer to mid vs flat
    for (let i = 1; i < skewAsks.length; i++) {
      expect(skewAsks[i]!).toBeLessThan(flatAsks[i]!);
    }
    // Entry bids farther from mid (lower); may be fewer if exposure-clamped
    for (let i = 0; i < Math.min(skewBids.length, flatBids.length); i++) {
      expect(skewBids[i]!).toBeLessThan(flatBids[i]!);
    }
  });
});

describe("exposure-aware entry (v1.1.1)", () => {
  it("computeQuotes will not emit entry that breaches Guéant Q", () => {
    const arcusBtc: Market = {
      symbol: "BTC-USD",
      baseIncrement: "0.0001",
      quoteIncrement: "0.1",
      maxLeverage: 40,
      makerFeeBps: 0,
      takerFeeBps: 2.25,
    };
    const mid = 100;
    const deployedLocal = 10_000;
    const capFrac = 0.20;
    // Sit at 70% of Q so remaining room is small vs a full 3-level ladder.
    // |dev|=0.25 → join (not improve), so entry not fully suppressed — clamp must bite.
    const netSize = (0.25 * deployedLocal * capFrac) / mid;
    const inv = inventoryState(netSize, mid, deployedLocal, BIAS_PARAMS.neutral, capFrac);
    expect(inv.urgency).toBe("join");
    expect(inv.suppress).toBeUndefined();
    expect(inv.entrySide).toBe("buy");

    const q = computeQuotes({
      reference: mid,
      market: arcusBtc,
      mode: MODE_PARAMS.normal,
      bias: BIAS_PARAMS.neutral,
      deployedNotional: deployedLocal,
      inventory: inv,
      referenceMode: "mid",
      bestBid: mid - 0.1,
      bestAsk: mid + 0.1,
    });
    const buys = q.filter((x) => x.side === "buy");
    const sells = q.filter((x) => x.side === "sell");
    expect(sells.length).toBeGreaterThan(0); // exit never suppressed
    const entryNotional = buys.reduce((s, x) => s + x.price * x.size, 0);
    expect(inv.netNotional + entryNotional).toBeLessThanOrEqual(inv.capNotional + 1e-6);
  });
});


describe("soft unstick exit pricing (v1.2.0)", () => {
  const arcusBtc: Market = {
    symbol: "BTC-USD",
    baseIncrement: "0.0001",
    quoteIncrement: "0.1",
    maxLeverage: 40,
    makerFeeBps: 0,
    takerFeeBps: 2.25,
  };
  const tick = 0.1;
  const deployedLocal = 100_000;

  it("adverse mid → soft-unstick exit joins mid (postOnly), entry stays behind-touch", () => {
    // Mild |dev| (~0.12) would NOT join via |dev| alone; adverse mid triggers soft-unstick.
    const mid = 80_000;
    const avgEntry = mid / (1 - 12 / 10_000); // ~12 bps above mid → long is underwater
    const capFrac = 0.5;
    const size = (0.12 * deployedLocal * capFrac) / mid;
    const inv = inventoryState(size, mid, deployedLocal, BIAS_PARAMS.neutral, capFrac, {
      avgEntry,
    });
    expect(inv.softUnstick).toBe(true);
    expect(inv.urgency).toBe("join");
    expect(inv.exitSide).toBe("sell");

    const q = computeQuotes({
      reference: mid,
      market: arcusBtc,
      mode: MODE_PARAMS.normal,
      bias: BIAS_PARAMS.neutral,
      deployedNotional: deployedLocal,
      inventory: inv,
      referenceMode: "mid",
      bestBid: mid - tick,
      bestAsk: mid + tick,
    });
    const asks = q.filter((x) => x.side === "sell").map((x) => x.price);
    const bids = q.filter((x) => x.side === "buy").map((x) => x.price);
    expect(asks.length).toBeGreaterThan(0);
    expect(bids.length).toBeGreaterThan(0); // entry still present at mild |dev|
    const topAsk = Math.min(...asks);
    // Soft unstick join → price at mid (not bestAsk)
    expect(topAsk).toBeCloseTo(mid, 10);
    expect(topAsk).toBeGreaterThan(mid - tick); // postOnly vs bestBid
    // Entry (bid) stays behind-touch
    expect(Math.max(...bids)).toBeLessThan(mid);
  });

  it("deeper adverse soft-unstick improve may post exit at mid−1tick still postOnly", () => {
    const mid = 80_000;
    const avgEntry = mid / (1 - 22 / 10_000);
    const capFrac = 0.5;
    const size = (0.12 * deployedLocal * capFrac) / mid;
    const inv = inventoryState(size, mid, deployedLocal, BIAS_PARAMS.neutral, capFrac, {
      avgEntry,
    });
    expect(inv.softUnstick).toBe(true);
    expect(inv.urgency).toBe("improve");

    const q = computeQuotes({
      reference: mid,
      market: arcusBtc,
      mode: MODE_PARAMS.normal,
      bias: BIAS_PARAMS.neutral,
      deployedNotional: deployedLocal,
      inventory: inv,
      referenceMode: "mid",
      bestBid: mid - 2 * tick,
      bestAsk: mid + 2 * tick,
    });
    const asks = q.filter((x) => x.side === "sell");
    expect(asks.length).toBeGreaterThan(0);
    const topAsk = Math.min(...asks.map((x) => x.price));
    // improve: mid − 1 tick, still above bestBid
    expect(topAsk).toBeCloseTo(mid - tick, 10);
    expect(topAsk).toBeGreaterThan(mid - 2 * tick);
    expect(q.some((x) => x.side === "buy")).toBe(false); // entry suppressed at improve
  });
});

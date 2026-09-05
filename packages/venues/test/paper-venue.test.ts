import { describe, it, expect } from "vitest";
import { PaperVenue } from "../src/paper/paper-venue.ts";
import { FillSim } from "../src/paper/fill-sim.ts";
import { PaperAccount } from "../src/paper/paper-account.ts";
import { BookSim, mulberry32 } from "../src/paper/book-sim.ts";
import type { Market, BookUpdate, Fill, OpenOrder } from "@charmonium/shared";

const BTC: Market = {
  symbol: "BTC-USD.P",
  displayName: "Bitcoin",
  category: "Crypto",
  baseIncrement: "0.0001",
  quoteIncrement: "0.1",
  maxLeverage: 20,
  makerFeeBps: 1.5,
  takerFeeBps: 3.5,
};

function paper(overrides = {}) {
  return new PaperVenue({
    markets: [BTC],
    seed: 42,
    tickMs: 0, // manual clock
    volBps: 20, // lively enough that levels get touched within a few ticks
    seedPrice: () => 100,
    capital: 100_000,
    now: () => 1_000,
    ...overrides,
  });
}

describe("FillSim.crosses", () => {
  it("flags a buy at/above the ask and a sell at/below the bid", () => {
    expect(FillSim.crosses("buy", 101, 99, 101)).toBe(true);
    expect(FillSim.crosses("buy", 100, 99, 101)).toBe(false);
    expect(FillSim.crosses("sell", 99, 99, 101)).toBe(true);
    expect(FillSim.crosses("sell", 100, 99, 101)).toBe(false);
  });
});

describe("PaperVenue order placement", () => {
  it("rejects a post-only order that would cross the book", async () => {
    const v = paper();
    await v.connect();
    v.subscribeBook("BTC-USD.P", () => {});
    // best ask is ~100 + a tick; a buy well above it must reject.
    const [ack] = await v.placeOrders([
      { side: "buy", market: "BTC-USD.P", type: "limit", price: "200", size: "1", postOnly: true },
    ]);
    expect(ack!.status).toBe("rejected");
    expect(ack!.error).toBe("post_only_has_match");
  });

  it("rests a passive order and lists it as open", async () => {
    const v = paper();
    await v.connect();
    v.subscribeBook("BTC-USD.P", () => {});
    const [ack] = await v.placeOrders([
      { side: "buy", market: "BTC-USD.P", type: "limit", price: "99", size: "1", postOnly: true },
    ]);
    expect(ack!.status).toBe("open");
    const open = await v.getOpenOrders();
    expect(open).toHaveLength(1);
    expect(open[0]!.side).toBe("buy");
  });

  it("cancel removes the resting order", async () => {
    const v = paper();
    await v.connect();
    v.subscribeBook("BTC-USD.P", () => {});
    const [ack] = await v.placeOrders([
      { side: "buy", market: "BTC-USD.P", type: "limit", price: "99", size: "1", postOnly: true },
    ]);
    await v.cancelOrders([ack!.orderId]);
    expect(await v.getOpenOrders()).toHaveLength(0);
  });
});

describe("PaperVenue touch-through fills", () => {
  it("fills a resting buy only after the ask trades down to it, with partials", async () => {
    const v = paper();
    await v.connect();
    v.subscribeBook("BTC-USD.P", () => {});
    const fills: Fill[] = [];
    v.subscribeFills((f) => fills.push(f));

    // Rest a buy just below mid; walk the book until it fills.
    await v.placeOrders([
      { side: "buy", market: "BTC-USD.P", type: "limit", price: "99", size: "5", postOnly: true },
    ]);

    let ticks = 0;
    while ((await v.getOpenOrders()).length > 0 && ticks < 2000) {
      v.tick();
      ticks++;
    }

    expect(fills.length).toBeGreaterThan(0);
    // Every fill is a maker fill at the resting price.
    for (const f of fills) {
      expect(f.isMaker).toBe(true);
      expect(Number(f.price)).toBe(99);
    }
    // Partial fills: the 5-lot order should not clear in a single event.
    const totalFilled = fills.reduce((s, f) => s + Number(f.size), 0);
    expect(totalFilled).toBeCloseTo(5, 4);
    expect(fills.length).toBeGreaterThan(1);
  });

  it("charges maker fee = notional * makerBps / 1e4", async () => {
    const v = paper();
    await v.connect();
    v.subscribeBook("BTC-USD.P", () => {});
    const fills: Fill[] = [];
    v.subscribeFills((f) => fills.push(f));
    await v.placeOrders([
      { side: "buy", market: "BTC-USD.P", type: "limit", price: "99", size: "2", postOnly: true },
    ]);
    let ticks = 0;
    while ((await v.getOpenOrders()).length > 0 && ticks < 2000) {
      v.tick();
      ticks++;
    }
    for (const f of fills) {
      const expected = (99 * Number(f.size) * 1.5) / 10_000;
      // fee is serialized to 6 dp on the wire, so compare at that precision.
      expect(Number(f.fee)).toBeCloseTo(expected, 6);
    }
  });

  it("emits order updates ending in fullyFilled", async () => {
    const v = paper();
    await v.connect();
    v.subscribeBook("BTC-USD.P", () => {});
    const orders: OpenOrder[] = [];
    v.subscribeOrders((o) => orders.push(o));
    await v.placeOrders([
      { side: "buy", market: "BTC-USD.P", type: "limit", price: "99", size: "3", postOnly: true },
    ]);
    let ticks = 0;
    while ((await v.getOpenOrders()).length > 0 && ticks < 2000) {
      v.tick();
      ticks++;
    }
    expect(orders[0]!.status).toBe("open");
    expect(orders.at(-1)!.status).toBe("fullyFilled");
  });
});

describe("PaperAccount", () => {
  const feeBps = 1.5;

  it("accrues fees and books realized PnL on a round trip", () => {
    const acct = new PaperAccount(100_000);
    // Buy 1 @ 100, sell 1 @ 110 => realized +10, fees on both legs.
    acct.applyFill({ fillId: "1", orderId: "a", market: "BTC-USD.P", side: "buy", price: 100, size: 1, makerFeeBps: feeBps, timestamp: 0 });
    expect(acct.netSize("BTC-USD.P")).toBeCloseTo(1, 6);
    const sell = acct.applyFill({ fillId: "2", orderId: "b", market: "BTC-USD.P", side: "sell", price: 110, size: 1, makerFeeBps: feeBps, timestamp: 0 });
    expect(acct.netSize("BTC-USD.P")).toBeCloseTo(0, 6);
    expect(Number(sell.pnl)).toBeCloseTo(10, 6);
    expect(acct.realizedPnl("BTC-USD.P")).toBeCloseTo(10, 6);
    // fees = (100 + 110) * 1.5 / 1e4
    expect(acct.fees).toBeCloseTo(((100 + 110) * feeBps) / 10_000, 8);
  });

  it("blends average entry when adding to a position", () => {
    const acct = new PaperAccount(100_000);
    acct.applyFill({ fillId: "1", orderId: "a", market: "BTC-USD.P", side: "buy", price: 100, size: 1, makerFeeBps: feeBps, timestamp: 0 });
    acct.applyFill({ fillId: "2", orderId: "b", market: "BTC-USD.P", side: "buy", price: 120, size: 1, makerFeeBps: feeBps, timestamp: 0 });
    const pos = acct.position("BTC-USD.P", 120)!;
    expect(Number(pos.entryPrice)).toBeCloseTo(110, 6);
    expect(Number(pos.size)).toBeCloseTo(2, 6);
  });

  it("realizes PnL and reopens on a flip through flat", () => {
    const acct = new PaperAccount(100_000);
    acct.applyFill({ fillId: "1", orderId: "a", market: "BTC-USD.P", side: "buy", price: 100, size: 1, makerFeeBps: feeBps, timestamp: 0 });
    // Sell 3 @ 110: closes 1 (realize +10), opens 2 short @ 110.
    const flip = acct.applyFill({ fillId: "2", orderId: "b", market: "BTC-USD.P", side: "sell", price: 110, size: 3, makerFeeBps: feeBps, timestamp: 0 });
    expect(Number(flip.pnl)).toBeCloseTo(10, 6);
    expect(acct.netSize("BTC-USD.P")).toBeCloseTo(-2, 6);
    const pos = acct.position("BTC-USD.P", 110)!;
    expect(Number(pos.entryPrice)).toBeCloseTo(110, 6);
  });

  it("reports a balance that reflects fees and realized PnL", () => {
    const acct = new PaperAccount(100_000);
    acct.applyFill({ fillId: "1", orderId: "a", market: "BTC-USD.P", side: "buy", price: 100, size: 1, makerFeeBps: feeBps, timestamp: 0 });
    acct.applyFill({ fillId: "2", orderId: "b", market: "BTC-USD.P", side: "sell", price: 110, size: 1, makerFeeBps: feeBps, timestamp: 0 });
    const bal = acct.balance(new Map());
    const fee = ((100 + 110) * feeBps) / 10_000;
    expect(Number(bal.walletBalance)).toBeCloseTo(100_000 + 10 - fee, 6);
    expect(Number(bal.totalTradingFees)).toBeCloseTo(fee, 8);
    expect(Number(bal.realizedPnl)).toBeCloseTo(10, 6);
  });
});

describe("BookSim", () => {
  it("is deterministic for a given seed and keeps bid < ask", () => {
    const a = new BookSim({ market: BTC, mid: 100, volBps: 10, rng: mulberry32(7) });
    const b = new BookSim({ market: BTC, mid: 100, volBps: 10, rng: mulberry32(7) });
    for (let i = 0; i < 50; i++) {
      a.step();
      b.step();
    }
    expect(a.midPrice).toBeCloseTo(b.midPrice, 10);
    const snap: BookUpdate = a.snapshot();
    expect(Number(snap.bids[0]![0])).toBeLessThan(Number(snap.asks[0]![0]));
  });
});

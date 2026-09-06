import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { BotEngine, formatByIncrement, type QuoteExecutor } from "../src/engine.ts";
import type {
  Market,
  BotConfig,
  BotEvent,
  OrderReq,
  OrderAck,
  BookUpdate,
  Fill,
  Position,
  OpenOrder,
  Unsubscribe,
} from "@charmonium/shared";
import type { Venue, AccountBalance } from "@charmonium/venues";

const MARKET: Market = {
  symbol: "BTC-USD.P",
  displayName: "Bitcoin",
  category: "Crypto",
  baseIncrement: "0.0001",
  quoteIncrement: "0.1",
  maxLeverage: 20,
  makerFeeBps: 1.5,
  takerFeeBps: 3.5,
};

const CONFIG: BotConfig = {
  venue: "paper",
  market: "BTC-USD.P",
  mode: "normal", // refreshMs 5000, 3 levels/side
  bias: "neutral",
  referenceMode: "mid",
  capital: 10_000,
  leverage: 1,
};

function book(mid: number): BookUpdate {
  return {
    market: "BTC-USD.P",
    bids: [[String(mid - 0.1), "10"]],
    asks: [[String(mid + 0.1), "10"]],
    timestamp: 0,
  };
}

/** Minimal Venue that lets the test push book + fill events into the engine. */
class FakeVenue implements Venue {
  readonly id = "fake";
  private bookCb?: (b: BookUpdate) => void;
  private fillCb?: (f: Fill) => void;

  pushBook(b: BookUpdate): void {
    this.bookCb?.(b);
  }
  pushFill(f: Fill): void {
    this.fillCb?.(f);
  }

  subscribeBook(_m: string, cb: (b: BookUpdate) => void): Unsubscribe {
    this.bookCb = cb;
    return () => (this.bookCb = undefined);
  }
  subscribeFills(cb: (f: Fill) => void): Unsubscribe {
    this.fillCb = cb;
    return () => (this.fillCb = undefined);
  }
  subscribePositions(_cb: (p: Position) => void): Unsubscribe {
    return () => {};
  }
  subscribeOrders(_cb: (o: OpenOrder) => void): Unsubscribe {
    return () => {};
  }
  async connect(): Promise<void> {}
  async close(): Promise<void> {}
  async getMarkets(): Promise<Market[]> {
    return [MARKET];
  }
  async getPositions(): Promise<Position[]> {
    return [];
  }
  async getBalance(): Promise<AccountBalance> {
    return {
      walletBalance: "10000", marginBalance: "10000", availableMargin: "10000",
      usedMargin: "0", unrealizedPnl: "0", realizedPnl: "0", totalTradingFees: "0",
      underLiquidation: false,
    };
  }
  async getOpenOrders(): Promise<OpenOrder[]> {
    return [];
  }
  async placeOrders(): Promise<OrderAck[]> {
    return [];
  }
  async cancelOrders(): Promise<void> {}
  async cancelAll(): Promise<void> {}
  armDeadMansSwitch(): void {}
  disarmDeadMansSwitch(): void {}
}

/** Records place/cancel calls and hands back sequential orderIds. */
class FakeExecutor implements QuoteExecutor {
  placed: OrderReq[][] = [];
  canceled: string[][] = [];
  lastAcks: OrderAck[] = [];
  private n = 0;

  async placeOrders(reqs: OrderReq[]): Promise<OrderAck[]> {
    this.placed.push(reqs);
    this.lastAcks = reqs.map((r) => ({
      orderId: `o${++this.n}`,
      clientOrderId: r.clientOrderId,
      status: "open",
    }));
    return this.lastAcks;
  }
  async cancelOrders(ids: string[]): Promise<void> {
    this.canceled.push(ids);
  }
  reset(): void {
    this.placed = [];
    this.canceled = [];
  }
}

function setup(config: BotConfig = CONFIG) {
  const venue = new FakeVenue();
  const executor = new FakeExecutor();
  const events: BotEvent[] = [];
  const engine = new BotEngine({
    venue,
    executor,
    market: MARKET,
    emit: (e) => events.push(e),
    now: () => 1000,
  });
  return { venue, executor, events, engine, config };
}

const REFRESH = 5000;

describe("BotEngine", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("emits started and lays a full two-sided ladder on the first tick", async () => {
    const { venue, executor, events, engine } = setup();
    await engine.start(CONFIG);
    expect(events[0]).toMatchObject({ type: "started" });

    venue.pushBook(book(100));
    await vi.advanceTimersByTimeAsync(REFRESH);

    expect(executor.placed).toHaveLength(1);
    const reqs = executor.placed[0]!;
    // 3 levels each side.
    expect(reqs.filter((r) => r.side === "buy")).toHaveLength(3);
    expect(reqs.filter((r) => r.side === "sell")).toHaveLength(3);
    // All postOnly limit GTC.
    for (const r of reqs) {
      expect(r.postOnly).toBe(true);
      expect(r.type).toBe("limit");
    }
    await engine.stop("test");
  });

  it("keeps all orders (zero churn) when the book is unchanged", async () => {
    const { venue, executor, engine } = setup();
    await engine.start(CONFIG);
    venue.pushBook(book(100));
    await vi.advanceTimersByTimeAsync(REFRESH);
    executor.reset();

    // Same book => identical desired quotes => everything matches and is kept.
    await vi.advanceTimersByTimeAsync(REFRESH);
    expect(executor.placed).toHaveLength(0);
    expect(executor.canceled).toHaveLength(0);
    await engine.stop("test");
  });

  it("cancels and replaces when the reference moves", async () => {
    const { venue, executor, engine } = setup();
    await engine.start(CONFIG);
    venue.pushBook(book(100));
    await vi.advanceTimersByTimeAsync(REFRESH);
    executor.reset();

    // Move the mid well beyond a tick so every level reprices.
    venue.pushBook(book(101));
    await vi.advanceTimersByTimeAsync(REFRESH);
    expect(executor.canceled.flat().length).toBeGreaterThan(0);
    expect(executor.placed.flat().length).toBeGreaterThan(0);
    await engine.stop("test");
  });

  it("emits stats with realized CPM derived from fills", async () => {
    const { venue, engine, events } = setup();
    await engine.start(CONFIG);
    venue.pushBook(book(100));
    await vi.advanceTimersByTimeAsync(REFRESH);

    // Simulate a maker fill: volume 1000, fee 0.15 => CPM = 0.15/1000*1e6 = 150.
    venue.pushFill(fill("o1", "buy", 100, 10, 0.15));
    await vi.advanceTimersByTimeAsync(REFRESH);

    const stats = [...events].reverse().find((e) => e.type === "stats");
    expect(stats).toBeDefined();
    if (stats?.type === "stats") {
      expect(stats.volumeGenerated).toBeCloseTo(1000, 4);
      expect(stats.feeCPM).toBeCloseTo(150, 2);
      expect(stats.allInCPM).toBeCloseTo(150, 2);
      expect(stats.realizedCPM).toBeCloseTo(150, 2);
      expect(stats.netCPM).toBeCloseTo(150, 2);
    }
    await engine.stop("test");
  });

  it("suppresses the buy side and cancels resting buys past the long cap", async () => {
    const { venue, executor, engine } = setup();
    await engine.start(CONFIG);
    venue.pushBook(book(100));
    await vi.advanceTimersByTimeAsync(REFRESH);
    // Capture the buy order ids the engine is now resting.
    const buyIds = executor.placed[0]!
      .map((r, i) => ({ side: r.side, id: `o${i + 1}` }))
      .filter((x) => x.side === "buy")
      .map((x) => x.id);
    executor.reset();

    // Fill a huge buy: deployed 10_000, cap 5_000 notional => 50 base @100.
    venue.pushFill(fill("o1", "buy", 100, 60, 0.9));
    await vi.advanceTimersByTimeAsync(REFRESH);

    // Buy side is suppressed => resting buys become unmatched and are canceled.
    const canceled = new Set(executor.canceled.flat());
    for (const id of buyIds) {
      if (id !== "o1") expect(canceled.has(id)).toBe(true); // o1 already fully filled
    }
    // No new buy orders are placed while suppressed.
    expect(executor.placed.flat().some((r) => r.side === "buy")).toBe(false);
    await engine.stop("test");
  });

  it("halts and cancels when the budget cap is breached", async () => {
    const cfg: BotConfig = { ...CONFIG, budgetCap: 0.01 };
    const { venue, executor, engine, events } = setup(cfg);
    await engine.start(cfg);
    venue.pushBook(book(100));
    await vi.advanceTimersByTimeAsync(REFRESH);
    executor.reset();

    // A fill whose fee alone blows the tiny budget.
    venue.pushFill(fill("o1", "buy", 100, 10, 5));
    await vi.advanceTimersByTimeAsync(REFRESH);

    const err = events.find((e) => e.type === "error");
    expect(err).toMatchObject({ type: "error", recoverable: false });
    expect(events.some((e) => e.type === "stopped")).toBe(true);
    expect(executor.canceled.flat().length).toBeGreaterThan(0); // flattened on halt
    expect(engine.running).toBe(false);
  });

  it("honors Advanced spread/levels overrides in the live ladder", async () => {
    const cfg: BotConfig = {
      ...CONFIG,
      spreadBps: 20, // wide — easy to spot vs normal 4bps
      levels: 2,
      refreshMs: 5_000,
    };
    const { venue, executor, engine } = setup(cfg);
    await engine.start(cfg);
    venue.pushBook(book(100));
    await vi.advanceTimersByTimeAsync(REFRESH);

    const reqs = executor.placed[0]!;
    expect(reqs.filter((r) => r.side === "buy")).toHaveLength(2);
    expect(reqs.filter((r) => r.side === "sell")).toHaveLength(2);
    // Innermost bid should be ~20bps below mid (100 * 0.998 = 99.8)
    const bids = reqs.filter((r) => r.side === "buy").map((r) => Number(r.price));
    const bestBid = Math.max(...bids);
    expect(bestBid).toBeLessThanOrEqual(99.8 + 0.15);
    expect(bestBid).toBeGreaterThanOrEqual(99.8 - 0.15);
    await engine.stop("test");
  });

  it("emits allInCPM that includes unrealized inventory PnL", async () => {
    const { venue, engine, events } = setup();
    await engine.start(CONFIG);
    venue.pushBook(book(100));
    await vi.advanceTimersByTimeAsync(REFRESH);

    // Buy 10 @ 100, fee 0.15 — then mark moves to 101 => unrealized +10
    venue.pushFill(fill("o1", "buy", 100, 10, 0.15));
    venue.pushBook(book(101));
    await vi.advanceTimersByTimeAsync(REFRESH);

    const stats = [...events].reverse().find((e) => e.type === "stats");
    expect(stats?.type).toBe("stats");
    if (stats?.type === "stats") {
      expect(stats.feeCPM).toBeCloseTo(150, 2);
      // cost = 0.15 - 0 - 10 = -9.85 => allInCPM negative (PnL dominates)
      expect(stats.allInCPM).toBeLessThan(0);
      expect(stats.netCPM).toBe(stats.allInCPM);
    }
    await engine.stop("test");
  });


  it("schedules a post-fill retick so skew updates before the next refresh", async () => {
    const { venue, executor, engine } = setup();
    await engine.start(CONFIG);
    venue.pushBook(book(100));
    await vi.advanceTimersByTimeAsync(REFRESH);
    executor.reset();

    // Small adding fill — not enough to hit hard cap, but enough to skew.
    venue.pushFill(fill("o1", "buy", 100, 5, 0.01));
    // Debounced retick at ~75ms — should place/cancel before full refresh.
    await vi.advanceTimersByTimeAsync(100);
    expect(executor.canceled.flat().length + executor.placed.flat().length).toBeGreaterThan(0);
    await engine.stop("test");
  });

  it("uses a tighter inventory cap by default when maker fee ≈ 0", async () => {
    const feeFreeMarket: Market = { ...MARKET, makerFeeBps: 0, takerFeeBps: 2.25 };
    const venue = new FakeVenue();
    const executor = new FakeExecutor();
    const events: BotEvent[] = [];
    const engine = new BotEngine({
      venue,
      executor,
      market: feeFreeMarket,
      emit: (e) => events.push(e),
      now: () => 1000,
    });
    await engine.start(CONFIG);
    venue.pushBook(book(100));
    await vi.advanceTimersByTimeAsync(REFRESH);
    executor.reset();

    // deployed 10_000, fee-free cap 0.12 → 1_200 notional → 12 base @ 100.
    // Fill 15 base → over cap → suppress buys, keep sells.
    venue.pushFill(fill("o1", "buy", 100, 15, 0));
    await vi.advanceTimersByTimeAsync(REFRESH);
    expect(executor.placed.flat().some((r) => r.side === "buy")).toBe(false);
    expect(
      executor.canceled.flat().length > 0 ||
        executor.placed.flat().some((r) => r.side === "sell"),
    ).toBe(true);
    await engine.stop("test");
  });

  it("stop-loss is measured against margin capital not deployed notional", async () => {
    // capital 100, leverage 10 => deployed 1000. Stop 10% of margin = $10.
    // If wrongly measured vs deployed, threshold would be $100.
    const cfg: BotConfig = {
      ...CONFIG,
      capital: 100,
      leverage: 10,
      stopLossPercent: 10,
    };
    const { venue, executor, engine, events } = setup(cfg);
    await engine.start(cfg);
    venue.pushBook(book(100));
    await vi.advanceTimersByTimeAsync(REFRESH);
    executor.reset();

    // Fee of $10.5 breaches 10% of $100 margin, but not 10% of $1000 deployed.
    venue.pushFill(fill("o1", "buy", 100, 1, 10.5));
    await vi.advanceTimersByTimeAsync(REFRESH);

    expect(events.some((e) => e.type === "stopped")).toBe(true);
    expect(
      events.some(
        (e) => e.type === "error" && /stop-loss/i.test((e as { message: string }).message),
      ),
    ).toBe(true);
    expect(engine.running).toBe(false);
  });
});

describe("formatByIncrement", () => {
  it("emits non-zero strings for ~0.0015 BTC at baseIncrement 1e-8", () => {
    expect(formatByIncrement(0.0015, "0.00000001")).toBe("0.00150000");
    expect(Number(formatByIncrement(0.0015, "0.00000001"))).toBeGreaterThan(0);
  });
});

function fill(orderId: string, side: "buy" | "sell", price: number, size: number, fee: number): Fill {
  return {
    fillId: `f-${orderId}`,
    orderId,
    market: "BTC-USD.P",
    side,
    price: String(price),
    size: String(size),
    fee: String(fee),
    isMaker: true,
    timestamp: 0,
  };
}

describe("BotEngine stop feed detach", () => {
  it("keeps fill subscription alive until dispose", async () => {
    const venue = new FakeVenue();
    const executor: QuoteExecutor = {
      placeOrders: async () => [],
      cancelOrders: async () => {},
    };
    const events: BotEvent[] = [];
    const engine = new BotEngine({
      venue,
      executor,
      market: MARKET,
      emit: (e) => events.push(e),
    });
    await engine.start({ ...CONFIG, dryRunCycles: 100 });
    await engine.stop("test"); // feeds stay
    // Flatten-style fill after stop should still update metrics
    venue.pushFill({
      fillId: "f1",
      orderId: "o1",
      market: "BTC-USD.P",
      side: "buy",
      price: "100",
      size: "1",
      fee: "0.01",
      isMaker: false,
      timestamp: Date.now(),
    });
    const snap = engine.getMetricsSnapshot();
    expect(snap.volume).toBeCloseTo(100, 4);
    engine.dispose();
    venue.pushFill({
      fillId: "f2",
      orderId: "o2",
      market: "BTC-USD.P",
      side: "sell",
      price: "100",
      size: "1",
      fee: "0.01",
      isMaker: false,
      timestamp: Date.now(),
    });
    expect(engine.getMetricsSnapshot().volume).toBeCloseTo(100, 4);
  });
});

describe("BotEngine pre-session fill guard", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("ignores fills with timestamp before startedAt - 2000ms", async () => {
    const venue = new FakeVenue();
    const executor: QuoteExecutor = {
      placeOrders: async () => [],
      cancelOrders: async () => {},
    };
    const events: BotEvent[] = [];
    let now = 10_000;
    const engine = new BotEngine({
      venue,
      executor,
      market: MARKET,
      emit: (e) => events.push(e),
      now: () => now,
    });
    await engine.start({ ...CONFIG, dryRunCycles: 100 });
    // Historical fill well before session start.
    venue.pushFill({
      fillId: "old",
      orderId: "o-old",
      market: "BTC-USD.P",
      side: "buy",
      price: "100",
      size: "10",
      fee: "0",
      isMaker: true,
      timestamp: 1000, // << startedAt(10000) - 2000
    });
    expect(engine.getMetricsSnapshot().volume).toBe(0);

    venue.pushFill({
      fillId: "new",
      orderId: "o-new",
      market: "BTC-USD.P",
      side: "buy",
      price: "100",
      size: "2",
      fee: "0",
      isMaker: true,
      timestamp: 10_000,
    });
    expect(engine.getMetricsSnapshot().volume).toBeCloseTo(200, 4);
    await engine.stop("test");
    engine.dispose();
  });
});

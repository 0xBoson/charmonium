import type {
  Market,
  OrderReq,
  OrderAck,
  OpenOrder,
  BookUpdate,
  Fill,
  Position,
  Unsubscribe,
} from "@charmonium/shared";
import type { Venue, AccountBalance } from "../venue.ts";
import { BookSim, mulberry32 } from "./book-sim.ts";
import { FillSim, type RestingOrder } from "./fill-sim.ts";
import { PaperAccount } from "./paper-account.ts";

/**
 * PaperVenue — a fully local simulator implementing the exact `Venue` surface.
 *
 * Market metadata (increments, fees) comes from the real public Ondo REST so
 * sizing and fee math match production; everything private (book, orders, fills,
 * positions, balance) is simulated. Genuine two-sided quoting is preserved and
 * self-trading is structurally impossible — fills come only from synthetic book
 * flow touching through a resting level, never from crossing our own orders.
 *
 * The real Ondo venue drops in behind this same interface unchanged once sandbox
 * access is granted.
 */

export interface PaperVenueOptions {
  markets?: Market[];
  marketProvider?: () => Promise<Market[]>;
  rng?: () => number;
  seed?: number;
  /** Book advance cadence in ms. 0 => manual (drive with `tick()` in tests). */
  tickMs?: number;
  /** Per-tick volatility in bps for the synthetic walk. */
  volBps?: number;
  fillFraction?: number;
  /** Seed wallet balance, USDC. */
  capital?: number;
  /** Initial mid per market; defaults to a nominal price (cosmetic only). */
  seedPrice?: (m: Market) => number;
  /**
   * Where the book's mid comes from. "synthetic" (default) is the seeded random
   * walk — reliable and deterministic. "real" pegs the mid to a live public
   * price feed so a run tracks real price action; fills still settle locally
   * against the same book, so they stay controllable and self-consistent. Falls
   * back to synthetic movement whenever the feed has no fresh price.
   */
  bookSource?: "synthetic" | "real";
  /** Live mid provider, used when bookSource === "real". */
  priceSource?: PaperPriceSource;
  now?: () => number;
}

/**
 * A live mid-price feed for the "real" book source. Maintains its own cache in
 * the background (polling or streaming) and exposes a synchronous getter so the
 * sim clock stays deterministic — each tick reads the latest known mid.
 */
export interface PaperPriceSource {
  /** Begin streaming/polling. Called once on connect with the known markets. */
  start?(markets: string[]): void | Promise<void>;
  /** Latest mid for a market, or undefined if none has arrived yet. */
  mid(market: string): number | undefined;
  /** Stop streaming/polling. Called on close. */
  stop?(): void;
}

/** A handful of real Ondo markets so paper mode works fully offline. */
export const PAPER_FALLBACK_MARKETS: Market[] = [
  mk("BTC-USD.P", "Bitcoin", "Crypto", "0.0001", "0.1", 20),
  mk("ETH-USD.P", "Ethereum", "Crypto", "0.001", "0.01", 20),
  mk("SOL-USD.P", "Solana", "Crypto", "0.01", "0.001", 20),
  mk("AAPL-USD.P", "Apple", "Stock", "0.01", "0.01", 5),
  mk("NVDA-USD.P", "NVIDIA", "Stock", "0.01", "0.01", 5),
];

const SEED_PRICES: Record<string, number> = {
  "BTC-USD.P": 68_000,
  "ETH-USD.P": 3_400,
  "SOL-USD.P": 165,
  "AAPL-USD.P": 220,
  "NVDA-USD.P": 120,
};

export class PaperVenue implements Venue {
  readonly id = "paper";

  private markets: Market[];
  private readonly marketMeta = new Map<string, Market>();
  private readonly marketProvider?: () => Promise<Market[]>;

  private readonly books = new Map<string, BookSim>();
  private readonly marks = new Map<string, number>();
  private readonly fillSim: FillSim;
  private readonly account: PaperAccount;

  private readonly rng: () => number;
  private readonly tickMs: number;
  private readonly volBps: number;
  private readonly seedPrice: (m: Market) => number;
  private readonly bookSource: "synthetic" | "real";
  private readonly priceSource?: PaperPriceSource;
  private readonly now: () => number;

  private readonly bookCbs = new Map<string, Set<(u: BookUpdate) => void>>();
  private readonly fillCbs = new Set<(f: Fill) => void>();
  private readonly positionCbs = new Set<(p: Position) => void>();
  private readonly orderCbs = new Set<(o: OpenOrder) => void>();

  private timer: ReturnType<typeof setInterval> | undefined;
  private orderSeq = 0;
  private fillSeq = 0;

  constructor(opts: PaperVenueOptions = {}) {
    this.rng = opts.rng ?? mulberry32(opts.seed ?? 0x9e3779b9);
    this.tickMs = opts.tickMs ?? 300;
    this.volBps = opts.volBps ?? 2.5;
    this.now = opts.now ?? Date.now;
    this.seedPrice =
      opts.seedPrice ?? ((m) => SEED_PRICES[m.symbol] ?? 100);
    this.bookSource = opts.bookSource ?? "synthetic";
    this.priceSource = opts.priceSource;
    this.markets = opts.markets ?? [];
    this.marketProvider = opts.marketProvider;
    for (const m of this.markets) this.marketMeta.set(m.symbol, m);
    this.fillSim = new FillSim({ rng: this.rng, fillFraction: opts.fillFraction });
    this.account = new PaperAccount(opts.capital ?? 100_000);
  }

  async connect(): Promise<void> {
    await this.getMarkets(); // warm the metadata cache
    if (this.bookSource === "real" && this.priceSource) {
      // Best-effort: if the feed can't start, tick() silently falls back to the
      // synthetic walk, so a run never stalls on a flaky public endpoint.
      await Promise.resolve(
        this.priceSource.start?.([...this.marketMeta.keys()]),
      ).catch(() => {});
    }
    if (this.tickMs > 0 && !this.timer) {
      this.timer = setInterval(() => this.tick(), this.tickMs);
      // Don't keep the process alive purely for the sim clock.
      this.timer.unref?.();
    }
  }

  async close(): Promise<void> {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
    this.priceSource?.stop?.();
  }

  // ---- Market data ----

  async getMarkets(): Promise<Market[]> {
    if (this.markets.length > 0) return this.markets;
    if (this.marketProvider) {
      try {
        const fetched = await this.marketProvider();
        if (fetched.length > 0) this.markets = fetched;
      } catch {
        /* fall through to the built-in fallback */
      }
    }
    if (this.markets.length === 0) this.markets = PAPER_FALLBACK_MARKETS;
    for (const m of this.markets) this.marketMeta.set(m.symbol, m);
    return this.markets;
  }

  // ---- Account state ----

  async getPositions(): Promise<Position[]> {
    const out: Position[] = [];
    for (const symbol of this.marketMeta.keys()) {
      const mark = this.marks.get(symbol) ?? this.seedFor(symbol);
      const p = this.account.position(symbol, mark);
      if (p) out.push(p);
    }
    return out;
  }

  async getBalance(): Promise<AccountBalance> {
    return this.account.balance(this.marks);
  }

  setLeverage(lev: number): void {
    this.account.setLeverage(lev);
  }

  // ---- Streams ----

  subscribeBook(market: string, cb: (u: BookUpdate) => void): Unsubscribe {
    this.ensureBook(market);
    let set = this.bookCbs.get(market);
    if (!set) {
      set = new Set();
      this.bookCbs.set(market, set);
    }
    set.add(cb);
    // Emit an immediate snapshot so subscribers have a book before the first tick.
    const sim = this.books.get(market);
    if (sim) cb(sim.snapshot());
    return () => {
      set!.delete(cb);
      if (set!.size === 0) this.bookCbs.delete(market);
    };
  }

  subscribeFills(cb: (f: Fill) => void): Unsubscribe {
    this.fillCbs.add(cb);
    return () => this.fillCbs.delete(cb);
  }

  subscribePositions(cb: (p: Position) => void): Unsubscribe {
    this.positionCbs.add(cb);
    return () => this.positionCbs.delete(cb);
  }

  subscribeOrders(cb: (o: OpenOrder) => void): Unsubscribe {
    this.orderCbs.add(cb);
    return () => this.orderCbs.delete(cb);
  }

  // ---- Order management ----

  async getOpenOrders(): Promise<OpenOrder[]> {
    return this.fillSim.all().map((o) => toOpenOrder(o, "open"));
  }

  async placeOrders(reqs: OrderReq[]): Promise<OrderAck[]> {
    const acks: OrderAck[] = [];
    for (const req of reqs) {
      acks.push(this.placeOne(req));
    }
    return acks;
  }

  private placeOne(req: OrderReq): OrderAck {
    const sim = this.ensureBook(req.market);
    const price = Number(req.price ?? "0");
    const size = Number(req.size ?? "0");
    const orderId = `paper-${++this.orderSeq}`;

    if (!(size > 0)) {
      return { orderId, clientOrderId: req.clientOrderId, status: "rejected", error: "invalid_price_or_size" };
    }

    const tif = (req.timeInForce ?? "GTC").toUpperCase();
    const wantsTaker =
      req.postOnly === false &&
      (tif === "IOC" || tif === "FOK" || req.type === "market");

    // Soft/hard flatten path: reduce-only IOC takes liquidity immediately.
    if (wantsTaker) {
      return this.fillTakerIoc(req, orderId, sim, price, size);
    }

    if (!(price > 0)) {
      return { orderId, clientOrderId: req.clientOrderId, status: "rejected", error: "invalid_price_or_size" };
    }
    // Maker-only: reject anything that would cross (mirrors post_only_has_match).
    if (FillSim.crosses(req.side, price, sim.bestBid, sim.bestAsk)) {
      return { orderId, clientOrderId: req.clientOrderId, status: "rejected", error: "post_only_has_match" };
    }

    const order: RestingOrder = {
      orderId,
      clientOrderId: req.clientOrderId,
      market: req.market,
      side: req.side,
      price,
      size,
      remaining: size,
      createdAt: this.now(),
    };
    this.fillSim.add(order);
    this.emitOrder(toOpenOrder(order, "open", true));
    return { orderId, clientOrderId: req.clientOrderId, status: "open" };
  }

  /**
   * Immediate IOC fill against the touch (taker). Used only for reduce-only
   * flatten — never for normal quoting. Protective limit price is honored:
   * buy fills at min(ask, limit), sell at max(bid, limit) when limit is set.
   */
  private fillTakerIoc(
    req: OrderReq,
    orderId: string,
    sim: BookSim,
    limitPx: number,
    size: number,
  ): OrderAck {
    const touch = req.side === "buy" ? sim.bestAsk : sim.bestBid;
    if (!(touch > 0)) {
      return {
        orderId,
        clientOrderId: req.clientOrderId,
        status: "rejected",
        error: "no_liquidity",
      };
    }
    let fillPx = touch;
    if (limitPx > 0) {
      if (req.side === "buy" && limitPx < touch) {
        return {
          orderId,
          clientOrderId: req.clientOrderId,
          status: "canceled",
          error: "ioc_not_filled",
        };
      }
      if (req.side === "sell" && limitPx > touch) {
        return {
          orderId,
          clientOrderId: req.clientOrderId,
          status: "canceled",
          error: "ioc_not_filled",
        };
      }
      // Through-touch aggressive limit: fill at touch (better than limit).
      fillPx = touch;
    }

    // reduceOnly: clamp to open inventory
    let fillSize = size;
    if (req.reduceOnly) {
      const net = this.account.netSize(req.market);
      if (net === 0) {
        return {
          orderId,
          clientOrderId: req.clientOrderId,
          status: "canceled",
          error: "already_flat",
        };
      }
      // sell reduces long; buy reduces short
      if (req.side === "sell" && net <= 0) {
        return {
          orderId,
          clientOrderId: req.clientOrderId,
          status: "rejected",
          error: "reduce_only_wrong_side",
        };
      }
      if (req.side === "buy" && net >= 0) {
        return {
          orderId,
          clientOrderId: req.clientOrderId,
          status: "rejected",
          error: "reduce_only_wrong_side",
        };
      }
      fillSize = Math.min(size, Math.abs(net));
    }

    const meta = this.marketMeta.get(req.market);
    const makerFeeBps = meta?.makerFeeBps ?? 1.5;
    const takerFeeBps = meta?.takerFeeBps ?? 3.5;
    const fill = this.account.applyFill({
      fillId: `pf-${++this.fillSeq}`,
      orderId,
      clientOrderId: req.clientOrderId,
      market: req.market,
      side: req.side,
      price: fillPx,
      size: fillSize,
      makerFeeBps,
      takerFeeBps,
      isMaker: false,
      timestamp: this.now(),
    });
    this.emitFill(fill);
    this.emitOrder({
      orderId,
      clientOrderId: req.clientOrderId,
      market: req.market,
      side: req.side,
      price: String(fillPx),
      size: String(fillSize),
      filledSize: String(fillSize),
      status: "fullyFilled",
      postOnly: false,
      reduceOnly: req.reduceOnly,
      createdAt: this.now(),
    });
    this.emitPosition(req.market, sim.midPrice);
    return {
      orderId,
      clientOrderId: req.clientOrderId,
      status: "fullyFilled",
    };
  }

  /**
   * Test helper: seed residual inventory so flatten-on-stop can be asserted.
   */
  forcePosition(market: string, size: number, entryPrice?: number): void {
    const sim = this.ensureBook(market);
    const entry = entryPrice ?? sim.midPrice;
    this.account.forcePosition(market, size, entry);
    this.emitPosition(market, sim.midPrice);
  }

  async cancelOrders(orderIds: string[]): Promise<void> {
    for (const id of orderIds) {
      const o = this.fillSim.remove(id);
      if (o) this.emitOrder(toOpenOrder(o, "canceled"));
    }
  }

  async cancelAll(): Promise<void> {
    for (const o of this.fillSim.clear()) {
      this.emitOrder(toOpenOrder(o, "canceled"));
    }
  }

  armDeadMansSwitch(): void {
    /* no venue-side DMS in paper; the server's kill switch still governs. */
  }

  disarmDeadMansSwitch(): void {
    /* no-op */
  }

  // ---- Simulation clock ----

  /** Advance every subscribed book one tick, then settle fills. Public for tests. */
  tick(): void {
    for (const [market, sim] of this.books) {
      // Real source pegs the mid to the live feed; synthetic (and any missing
      // real price) walks the seeded RNG.
      const ref =
        this.bookSource === "real" ? this.priceSource?.mid(market) : undefined;
      if (ref !== undefined && ref > 0) sim.driveTo(ref);
      else sim.step();
      const book = sim.snapshot();
      this.marks.set(market, sim.midPrice);
      this.emitBook(market, book);

      const fills = this.fillSim.process(book);
      if (fills.length === 0) continue;

      const meta = this.marketMeta.get(market);
      const makerFeeBps = meta?.makerFeeBps ?? 1.5;
      for (const f of fills) {
        const fill = this.account.applyFill({
          fillId: `pf-${++this.fillSeq}`,
          orderId: f.order.orderId,
          clientOrderId: f.order.clientOrderId,
          market,
          side: f.order.side,
          price: f.price,
          size: f.size,
          makerFeeBps,
          timestamp: this.now(),
        });
        this.emitFill(fill);
        this.emitOrder(
          toOpenOrder(f.order, f.fullyFilled ? "fullyFilled" : "partiallyFilled"),
        );
      }
      this.emitPosition(market, sim.midPrice);
    }
  }

  // ---- internals ----

  private ensureBook(market: string): BookSim {
    let sim = this.books.get(market);
    if (sim) return sim;
    const meta =
      this.marketMeta.get(market) ??
      mk(market, market.replace("-USD.P", ""), "Crypto", "0.0001", "0.01", 20);
    this.marketMeta.set(market, meta);
    const mid = this.seedFor(market);
    sim = new BookSim({ market: meta, mid, volBps: this.volBps, rng: this.rng });
    this.books.set(market, sim);
    this.marks.set(market, mid);
    return sim;
  }

  private seedFor(market: string): number {
    const meta = this.marketMeta.get(market);
    return meta ? this.seedPrice(meta) : (SEED_PRICES[market] ?? 100);
  }

  private emitBook(market: string, book: BookUpdate): void {
    const set = this.bookCbs.get(market);
    if (set) for (const cb of set) cb(book);
  }
  private emitFill(f: Fill): void {
    for (const cb of this.fillCbs) cb(f);
  }
  private emitOrder(o: OpenOrder): void {
    for (const cb of this.orderCbs) cb(o);
  }
  private emitPosition(market: string, mark: number): void {
    const p =
      this.account.position(market, mark) ??
      flatPosition(market, mark, this.account.netSize(market) === 0);
    if (p) for (const cb of this.positionCbs) cb(p);
  }
}

function toOpenOrder(o: RestingOrder, status: string, postOnly = true): OpenOrder {
  return {
    orderId: o.orderId,
    clientOrderId: o.clientOrderId,
    market: o.market,
    side: o.side,
    price: String(o.price),
    size: String(o.size),
    filledSize: String(o.size - o.remaining),
    status,
    postOnly,
    createdAt: o.createdAt,
  };
}

function flatPosition(market: string, mark: number, isFlat: boolean): Position | undefined {
  if (!isFlat) return undefined;
  return {
    market,
    size: "0",
    entryPrice: "0",
    markPrice: String(mark),
    unrealizedPnl: "0",
    leverage: 1,
  };
}

function mk(
  symbol: string,
  displayName: string,
  category: string,
  baseIncrement: string,
  quoteIncrement: string,
  maxLeverage: number,
): Market {
  return {
    symbol,
    displayName,
    category,
    baseIncrement,
    quoteIncrement,
    maxLeverage,
    makerFeeBps: 1.5,
    takerFeeBps: 3.5,
  };
}

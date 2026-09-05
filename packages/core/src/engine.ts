import type {
  Market,
  BotConfig,
  BotEvent,
  OrderReq,
  OrderAck,
  BookUpdate,
  Fill,
  Unsubscribe,
} from "@charmonium/shared";
import type { Venue } from "@charmonium/venues";
import { BIAS_PARAMS, INVENTORY_CAP_FRACTION, resolveModeParams } from "./params.ts";
import { computeQuotes, referencePrice, topOfBook } from "./quoter.ts";
import { inventoryState } from "./inventory.ts";
import { reconcile, type RestingQuote } from "./reconcile.ts";
import { evaluateRisk } from "./risk.ts";
import { computeCpmMetrics, roundCpm } from "./cpm.ts";

/**
 * The narrow write port the engine needs. In production this is the server's
 * VenueSession, which forces postOnly + records every order in the authoritative
 * OrderRegistry — so the engine never touches the venue's write path directly and
 * there is exactly one order ledger.
 */
export interface QuoteExecutor {
  placeOrders(reqs: OrderReq[]): Promise<OrderAck[]>;
  cancelOrders(orderIds: string[]): Promise<void>;
}

export interface BotEngineDeps {
  venue: Venue;
  executor: QuoteExecutor;
  market: Market;
  emit: (e: BotEvent) => void;
  now?: () => number;
}

interface EngineOrder extends RestingQuote {
  remaining: number;
}

/**
 * BotEngine — the venue-agnostic market-making loop.
 *
 * Every refresh it reads the book, sizes a genuine two-sided ladder (quoter),
 * steers inventory toward the bias target (inventory skew), checks the risk gate,
 * and reconciles desired vs resting quotes into the minimal set of cancels +
 * places (preserving queue position). It emits lifecycle + stats events; fills
 * and positions stream to the GUI through the session's own subscriptions, so the
 * engine never double-forwards them.
 */
export class BotEngine {
  private readonly now: () => number;
  private config?: BotConfig;
  private timer: ReturnType<typeof setInterval> | undefined;
  private ticking = false;
  private stopping = false;

  private lastBook: BookUpdate | undefined;
  private readonly orders = new Map<string, EngineOrder>();
  private unsubBook?: Unsubscribe;
  private unsubFills?: Unsubscribe;

  // Accumulators (from the fill stream).
  private volume = 0;
  private feesTotal = 0;
  private makerVolume = 0;
  private takerVolume = 0;
  private placeCount = 0;
  private cancelCount = 0;
  private dryLeft = 0;
  private posSize = 0;
  private posEntry = 0;
  private realizedPnl = 0;
  private lastWarning: string | undefined;
  private seq = 0;
  private startedAt = 0;

  constructor(private readonly deps: BotEngineDeps) {
    this.now = deps.now ?? Date.now;
  }

  get running(): boolean {
    return this.timer !== undefined;
  }

  async start(config: BotConfig): Promise<void> {
    if (this.running) throw new Error("BotEngine already running");
    this.config = config;
    this.startedAt = this.now();
    this.resetState();

    const { venue, market } = this.deps;
    this.unsubBook = venue.subscribeBook(market.symbol, (b) => {
      this.lastBook = b;
    });
    this.unsubFills = venue.subscribeFills((f) => this.onFill(f));

    this.dryLeft = config.dryRunCycles ?? 0;
    this.deps.emit({ type: "started", config });

    const refreshMs = resolveModeParams(config).refreshMs;
    this.timer = setInterval(() => void this.tick(), refreshMs);
    this.timer.unref?.();
  }

  async stop(reason: string): Promise<void> {
    if (this.stopping) return;
    this.stopping = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
    this.unsubBook?.();
    this.unsubFills?.();
    this.unsubBook = undefined;
    this.unsubFills = undefined;

    const ids = [...this.orders.keys()];
    if (ids.length > 0) {
      try {
        await this.deps.executor.cancelOrders(ids);
      } catch {
        /* the session's kill switch is the authoritative flatten. */
      }
    }
    this.orders.clear();
    this.deps.emit({ type: "stopped", reason });
    this.stopping = false;
  }

  /** One quoting cycle. Guarded against overlap while awaiting venue writes. */
  private async tick(): Promise<void> {
    if (this.ticking || !this.config || !this.running) return;
    this.ticking = true;
    try {
      const book = this.lastBook;
      const cfg = this.config;
      if (!book) return;

      const reference = referencePrice(book, cfg.referenceMode);
      if (reference === undefined || !(reference > 0)) return;

      const deployedNotional = cfg.capital * cfg.leverage;
      const bias = BIAS_PARAMS[cfg.bias];
      const mode = resolveModeParams(cfg);
      const inv = inventoryState(
        this.posSize,
        reference,
        deployedNotional,
        bias,
        cfg.inventoryCapFraction ?? INVENTORY_CAP_FRACTION,
      );
      const unrealizedPnl =
        this.posSize !== 0 ? (reference - this.posEntry) * this.posSize : 0;

      const risk = evaluateRisk(
        {
          feesTotal: this.feesTotal,
          realizedPnl: this.realizedPnl,
          unrealizedPnl,
          imbalancePct: inv.imbalancePct,
          // Stop-loss is % of margin (cfg.capital), NOT deployed notional.
          capital: cfg.capital,
        },
        cfg,
      );
      if (risk.halt) {
        this.deps.emit({ type: "error", message: risk.reason ?? "Risk halt", recoverable: false });
        this.ticking = false; // let stop() proceed without the overlap guard
        await this.stop(risk.reason ?? "risk-halt");
        return;
      }
      if (risk.warning && risk.warning !== this.lastWarning) {
        this.lastWarning = risk.warning;
        this.deps.emit({ type: "error", message: risk.warning, recoverable: true });
      } else if (!risk.warning) {
        this.lastWarning = undefined;
      }

      const { bestBid, bestAsk } = topOfBook(book);
      const desired = computeQuotes({
        reference,
        market: this.deps.market,
        mode,
        bias,
        deployedNotional,
        inventory: inv,
        referenceMode: cfg.referenceMode,
        bestBid,
        bestAsk,
      });

      const resting: RestingQuote[] = [...this.orders.values()].map((o) => ({
        orderId: o.orderId,
        side: o.side,
        price: o.price,
        size: o.remaining,
      }));

      const tickSize = Number(this.deps.market.quoteIncrement) || 0.01;
      const plan = reconcile(desired, resting, {
        tickSize,
        priceTolTicks: cfg.requoteTolTicks,
      });

      if (this.dryLeft > 0) {
        this.dryLeft -= 1;
        this.emitStats(inv.imbalancePct, unrealizedPnl);
        return;
      }

      if (plan.cancel.length > 0) {
        this.cancelCount += plan.cancel.length;
        await this.deps.executor.cancelOrders(plan.cancel);
        for (const id of plan.cancel) this.orders.delete(id);
      }

      if (plan.place.length > 0) {
        this.placeCount += plan.place.length;
        const reqs: OrderReq[] = plan.place.map((q) => ({
          side: q.side,
          market: this.deps.market.symbol,
          type: "limit",
          price: fmt(q.price, this.deps.market.quoteIncrement),
          size: fmt(q.size, this.deps.market.baseIncrement),
          postOnly: true,
          timeInForce: "GTC",
          clientOrderId: `cm-${this.startedAt}-${++this.seq}`,
        }));
        const acks = await this.deps.executor.placeOrders(reqs);
        acks.forEach((ack, i) => {
          const q = plan.place[i]!;
          if (ack.orderId && !ack.error && ack.status !== "rejected") {
            this.orders.set(ack.orderId, {
              orderId: ack.orderId,
              side: q.side,
              price: q.price,
              size: q.size,
              remaining: q.size,
            });
          }
        });
      }

      this.emitStats(inv.imbalancePct, unrealizedPnl);
    } finally {
      this.ticking = false;
    }
  }

  private onFill(f: Fill): void {
    const price = Number(f.price);
    const size = Number(f.size);
    if (!(price > 0) || !(size > 0)) return;

    this.volume += price * size;
    this.feesTotal += Number(f.fee) || 0;
    if (f.isMaker) this.makerVolume += price * size;
    else this.takerVolume += price * size;

    // Signed position + average-entry accounting for inventory & unrealized PnL.
    const signed = f.side === "buy" ? size : -size;
    const sameDir = this.posSize === 0 || Math.sign(signed) === Math.sign(this.posSize);
    if (sameDir) {
      const newSize = this.posSize + signed;
      this.posEntry =
        newSize === 0 ? 0 : (this.posEntry * this.posSize + price * signed) / newSize;
      this.posSize = newSize;
    } else {
      const closing = Math.min(Math.abs(signed), Math.abs(this.posSize));
      const dir = Math.sign(this.posSize);
      this.realizedPnl += (price - this.posEntry) * dir * closing;
      if (Math.abs(signed) > Math.abs(this.posSize)) {
        this.posSize = Math.sign(signed) * (Math.abs(signed) - Math.abs(this.posSize));
        this.posEntry = price;
      } else {
        this.posSize = dir * (Math.abs(this.posSize) - closing);
        if (this.posSize === 0) this.posEntry = 0;
      }
    }

    // Decrement the resting order's remaining; drop it when fully filled.
    const o = this.orders.get(f.orderId);
    if (o) {
      o.remaining -= size;
      if (o.remaining <= 1e-9) this.orders.delete(f.orderId);
    }
  }

  private emitStats(imbalancePct: number, unrealizedPnl = 0): void {
    const cpm = computeCpmMetrics({
      volume: this.volume,
      feesTotal: this.feesTotal,
      realizedPnl: this.realizedPnl,
      unrealizedPnl,
    });
    const makerFraction = this.volume > 0 ? this.makerVolume / this.volume : 1;
    const churnRate = this.placeCount > 0 ? this.cancelCount / this.placeCount : 0;
    this.deps.emit({
      type: "stats",
      volumeGenerated: round2(this.volume),
      feeCPM: roundCpm(cpm.feeCPM),
      allInCPM: roundCpm(cpm.allInCPM),
      // Legacy aliases — same values as feeCPM / allInCPM.
      realizedCPM: roundCpm(cpm.feeCPM),
      netCPM: roundCpm(cpm.allInCPM),
      feesTotal: this.feesTotal.toFixed(6),
      realizedPnl: this.realizedPnl.toFixed(6),
      unrealizedPnl: unrealizedPnl.toFixed(6),
      makerFraction: round2(makerFraction),
      churnRate: round2(churnRate),
      openOrders: this.orders.size,
      inventoryImbalancePct: round2(imbalancePct),
    });
  }

  private resetState(): void {
    this.lastBook = undefined;
    this.orders.clear();
    this.volume = 0;
    this.feesTotal = 0;
    this.makerVolume = 0;
    this.takerVolume = 0;
    this.placeCount = 0;
    this.cancelCount = 0;
    this.dryLeft = 0;
    this.posSize = 0;
    this.posEntry = 0;
    this.realizedPnl = 0;
    this.lastWarning = undefined;
    this.seq = 0;
    this.ticking = false;
    this.stopping = false;
  }
}

/** Format a numeric size/price to the venue increment's decimal places. */
export function formatByIncrement(value: number, increment: string): string {
  const decimals = (increment.split(".")[1] ?? "").length;
  return value.toFixed(decimals);
}

function fmt(value: number, increment: string): string {
  return formatByIncrement(value, increment);
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

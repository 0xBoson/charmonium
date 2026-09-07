import type {
  Market,
  BotConfig,
  BotEvent,
  OrderReq,
  OrderAck,
  BookUpdate,
  Fill,
  Unsubscribe,
  OrderSide,
} from "@charmonium/shared";
import type { Venue } from "@charmonium/venues";
import {
  BIAS_PARAMS,
  ADVERSE_ENTRY_PAUSE_CYCLES,
  ADVERSE_ENTRY_WIDEN_TICKS,
  POST_FILL_RETICK_MS,
  MARKOUT_WINDOW_MS,
  MARKOUT_TOXIC_TICKS,
  MARKOUT_ENTRY_WIDEN_TICKS,
  MARKOUT_ENTRY_PAUSE_CYCLES,
  DRIFT_REQUOTE_TICKS,
  EXPOSURE_CAP_BUFFER,
  resolveInventoryCapFraction,
  resolveModeParams,
} from "./params.ts";
import { computeQuotes, referencePrice, topOfBook } from "./quoter.ts";
import { inventoryState } from "./inventory.ts";
import { reconcile, type RestingQuote } from "./reconcile.ts";
import { evaluateRisk, drawdown } from "./risk.ts";
import { computeCpmMetrics, roundCpm } from "./cpm.ts";
import { MidVolEstimator, FillIntensityBuffer } from "./asGueant.ts";

/**
 * The narrow write port the engine needs. In production this is the server's
 * VenueSession, which forces postOnly + records every order in the authoritative
 * OrderRegistry — so the engine never touches the venue's write path directly and
 * there is exactly one order ledger.
 *
 * Flatten / force_flatten may send reduce-only IOC (postOnly false) through the
 * same placeOrders port — the session allows that path explicitly.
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

interface PendingMarkout {
  side: OrderSide;
  midAtFill: number;
  dueAt: number;
}

/**
 * BotEngine — the venue-agnostic market-making loop.
 *
 * Every refresh it reads the book, sizes a genuine two-sided ladder (quoter),
 * steers inventory toward the bias target (reservation skew + urgency), checks
 * the risk gate, and reconciles desired vs resting quotes into the minimal set
 * of cancels + places (preserving queue position). Soft unstick (v1.2.0) uses
 * avg entry vs mid to reprice the exit at mid before hard stop. Fills trigger a
 * debounced retick so skew updates immediately instead of waiting for refresh.
 *
 * Stop-loss / budget halt fires on every fill and every book mark update — not
 * only on the refresh timer — then cancels quotes immediately (session flattens).
 */
export class BotEngine {
  private readonly now: () => number;
  private config?: BotConfig;
  private timer: ReturnType<typeof setInterval> | undefined;
  private fillRetickTimer: ReturnType<typeof setTimeout> | undefined;
  private ticking = false;
  private stopping = false;
  /** Latched true the instant stop-loss/budget trips — blocks further quotes. */
  private riskHalting = false;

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
  private maxInventoryPct = 0;

  /** Remaining refresh cycles to widen the entry side after an adding fill. */
  private adverseCyclesLeft = 0;
  /** Extra widen from toxic markout. */
  private markoutWidenTicks = 0;
  /** Entry pause cycles after toxic markout. */
  private markoutPauseLeft = 0;
  private readonly pendingMarkouts: PendingMarkout[] = [];
  /** Previous reference for drift detection. */
  private lastReference: number | undefined;

  /** Rolling mid vol for AS reservation (price / √second). */
  private readonly midVol = new MidVolEstimator();
  /** Fill distances from mid for online A,κ intensity fit. */
  private readonly fillIntensity = new FillIntensityBuffer();

  constructor(private readonly deps: BotEngineDeps) {
    this.now = deps.now ?? Date.now;
  }

  get running(): boolean {
    return this.timer !== undefined;
  }

  /** Snapshot for session run history. */
  getMetricsSnapshot(): {
    volume: number;
    feesTotal: number;
    realizedPnl: number;
    unrealizedPnl: number;
    feeCPM: number;
    allInCPM: number;
    makerFraction: number;
    maxInventoryPct: number;
    inventoryImbalancePct: number;
  } {
    const reference =
      this.lastBook !== undefined
        ? referencePrice(this.lastBook, this.config?.referenceMode ?? "microprice")
        : undefined;
    const unrealizedPnl =
      this.posSize !== 0 && reference !== undefined && reference > 0
        ? (reference - this.posEntry) * this.posSize
        : 0;
    const cpm = computeCpmMetrics({
      volume: this.volume,
      feesTotal: this.feesTotal,
      realizedPnl: this.realizedPnl,
      unrealizedPnl,
    });
    const deployed = (this.config?.capital ?? 0) * (this.config?.leverage ?? 1);
    const imbalancePct =
      deployed > 0 && reference !== undefined
        ? (Math.abs(this.posSize * reference) / deployed) * 100
        : 0;
    return {
      volume: this.volume,
      feesTotal: this.feesTotal,
      realizedPnl: this.realizedPnl,
      unrealizedPnl,
      feeCPM: cpm.feeCPM,
      allInCPM: cpm.allInCPM,
      makerFraction: this.volume > 0 ? this.makerVolume / this.volume : 1,
      maxInventoryPct: this.maxInventoryPct,
      inventoryImbalancePct: imbalancePct,
    };
  }

  async start(config: BotConfig): Promise<void> {
    if (this.running) throw new Error("BotEngine already running");
    this.config = config;
    this.startedAt = this.now();
    this.resetState();

    const { venue, market } = this.deps;
    this.detachFeeds(); // drop any leftover subs from a prior stop-without-dispose
    this.unsubBook = venue.subscribeBook(market.symbol, (b) => {
      this.lastBook = b;
      // Mark-to-market stop-loss: do not wait for the next refresh cycle.
      void this.haltIfRiskBreached();
    });
    this.unsubFills = venue.subscribeFills((f) => this.onFill(f));

    this.dryLeft = config.dryRunCycles ?? 0;
    this.deps.emit({ type: "started", config });

    const refreshMs = resolveModeParams(config).refreshMs;
    this.timer = setInterval(() => void this.tick(), refreshMs);
    this.timer.unref?.();
  }

  /**
   * Stop quoting: clear timers and cancel resting quotes.
   * By default fill/book subscriptions stay alive so session kill+flatten IOC
   * fills still update realized PnL / volume before dispose/detachFeeds.
   */
  async stop(
    reason: string,
    opts?: { detachFeeds?: boolean },
  ): Promise<void> {
    if (this.stopping) return;
    this.stopping = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
    if (this.fillRetickTimer) {
      clearTimeout(this.fillRetickTimer);
      this.fillRetickTimer = undefined;
    }

    if (opts?.detachFeeds) {
      this.detachFeeds();
    }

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

  /** Unsubscribe book + fill feeds (call after flatten fills have landed). */
  detachFeeds(): void {
    this.unsubBook?.();
    this.unsubFills?.();
    this.unsubBook = undefined;
    this.unsubFills = undefined;
  }

  /** Alias for detachFeeds — tear down subscriptions after session finalize. */
  dispose(): void {
    this.detachFeeds();
  }

  /** One quoting cycle. Guarded against overlap while awaiting venue writes. */
  private async tick(): Promise<void> {
    if (this.ticking || !this.config || !this.running) return;
    this.ticking = true;
    try {
      const book = this.lastBook;
      const cfg = this.config;
      if (!book) return;

      // Default fair value = microprice when sizes available; config can force mid.
      const refMode = cfg.referenceMode ?? "microprice";
      const reference = referencePrice(book, refMode);
      if (reference === undefined || !(reference > 0)) return;

      const tickSize = Number(this.deps.market.quoteIncrement) || 0.01;

      // Drift guard: mid jumped > N ticks since last refresh → cancel+requote now.
      let forceFullRequote = false;
      if (this.lastReference !== undefined && tickSize > 0) {
        const jumpTicks = Math.abs(reference - this.lastReference) / tickSize;
        if (jumpTicks >= DRIFT_REQUOTE_TICKS) {
          forceFullRequote = true;
        }
      }
      this.lastReference = reference;

      // Feed mid into rolling vol estimator (AS σ).
      this.midVol.push(reference, this.now());

      this.processMarkouts(reference, tickSize);

      const deployedNotional = cfg.capital * cfg.leverage;
      const bias = BIAS_PARAMS[cfg.bias];
      const mode = resolveModeParams(cfg);
      const capFraction = resolveInventoryCapFraction(
        this.deps.market.makerFeeBps ?? 0,
        cfg.inventoryCapFraction,
      );
      const unrealizedPnl =
        this.posSize !== 0 ? (reference - this.posEntry) * this.posSize : 0;
      // Soft-stop pacing input: same drawdown definition as risk gate.
      const dd = drawdown({
        feesTotal: this.feesTotal,
        realizedPnl: this.realizedPnl,
        unrealizedPnl,
        imbalancePct: 0,
        capital: cfg.capital,
      });
      const stopLossDollars =
        cfg.stopLossPercent !== undefined && cfg.stopLossPercent > 0
          ? (cfg.capital * cfg.stopLossPercent) / 100
          : undefined;
      const inv = inventoryState(
        this.posSize,
        reference,
        deployedNotional,
        bias,
        capFraction,
        {
          unrealizedPnl,
          capital: cfg.capital,
          drawdown: dd,
          stopLossDollars,
          // Exposure reference for TreadFi-style soft unstick (avg entry).
          avgEntry: this.posSize !== 0 ? this.posEntry : undefined,
        },
      );
      if (inv.imbalancePct > this.maxInventoryPct) {
        this.maxInventoryPct = inv.imbalancePct;
      }

      // Guéant Q: cancel resting entry immediately when suppressed or |net| ≥ cap
      // (or near-cap with excess entry notional). Suppress alone only stops *new*
      // desired quotes; in-flight resting fills were blowing through Q (v1.1.1).
      await this.cancelExcessEntryResting(inv);

      // Stop-loss / budget: same gate as fill + book paths (immediate).
      if (await this.haltIfRiskBreached()) return;
      if (this.stopping || this.riskHalting || !this.running) return;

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
      // Soft imbalance warning is shown live on the desk imbalance bar — do NOT
      // emit as botNotice/error (that banner stuck forever after the first trip).
      if (risk.warning) {
        this.lastWarning = risk.warning;
      } else {
        this.lastWarning = undefined;
      }

      const entryWidenTicks =
        (this.adverseCyclesLeft > 0 ? ADVERSE_ENTRY_WIDEN_TICKS : 0) +
        this.markoutWidenTicks;

      // Optional short entry pause after toxic markout.
      let inventoryForQuotes = inv;
      if (this.markoutPauseLeft > 0 && inv.entrySide) {
        inventoryForQuotes = {
          ...inv,
          suppress: inv.suppress ?? inv.entrySide,
        };
      }

      const { bestBid, bestAsk } = topOfBook(book);
      const useAsGueant = cfg.useAsGueant !== false;
      const sigma = useAsGueant && this.midVol.ready ? this.midVol.sigma() : undefined;
      const fitted =
        useAsGueant && sigma !== undefined ? this.fillIntensity.fit() : undefined;
      const desired = computeQuotes({
        reference,
        market: this.deps.market,
        mode,
        bias,
        deployedNotional,
        inventory: inventoryForQuotes,
        referenceMode: refMode,
        bestBid,
        bestAsk,
        entryWidenTicks,
        sigma,
        asGamma: cfg.asGamma,
        asHorizonSec: cfg.asHorizonSec,
        intensityA: fitted?.A,
        intensityKappa: fitted?.kappa,
        useAsGueant,
      });

      // Consume adverse / markout cycles per successful tick.
      if (this.adverseCyclesLeft > 0) this.adverseCyclesLeft -= 1;
      if (this.markoutPauseLeft > 0) this.markoutPauseLeft -= 1;
      if (this.markoutWidenTicks > 0 && this.markoutPauseLeft <= 0) {
        this.markoutWidenTicks = Math.max(0, this.markoutWidenTicks - 1);
      }

      const resting: RestingQuote[] = [...this.orders.values()].map((o) => ({
        orderId: o.orderId,
        side: o.side,
        price: o.price,
        size: o.remaining,
      }));

      const plan = reconcile(desired, resting, {
        tickSize,
        priceTolTicks: forceFullRequote ? 0 : cfg.requoteTolTicks,
      });

      if (this.dryLeft > 0) {
        this.dryLeft -= 1;
        this.emitStats(inv.imbalancePct, unrealizedPnl);
        return;
      }

      if (forceFullRequote && resting.length > 0) {
        const ids = resting.map((r) => r.orderId);
        this.cancelCount += ids.length;
        await this.deps.executor.cancelOrders(ids);
        for (const id of ids) this.orders.delete(id);
        // Recompute plan against empty resting so we place the full desired set.
        const fresh = reconcile(desired, [], {
          tickSize,
          priceTolTicks: cfg.requoteTolTicks,
        });
        plan.cancel = [];
        plan.place = fresh.place;
      } else if (plan.cancel.length > 0) {
        this.cancelCount += plan.cancel.length;
        await this.deps.executor.cancelOrders(plan.cancel);
        for (const id of plan.cancel) this.orders.delete(id);
      }

      // If stop-loss tripped mid-tick (fill/book), do not place anything new.
      if (this.stopping || this.riskHalting || !this.running) return;

      if (plan.place.length > 0) {
        this.placeCount += plan.place.length;
        const reqs: OrderReq[] = plan.place.map((q) => ({
          side: q.side,
          market: this.deps.market.symbol,
          type: "limit",
          price: fmt(q.price, this.deps.market.quoteIncrement),
          size: fmt(q.size, this.deps.market.baseIncrement),
          postOnly: true,
          reduceOnly: q.reduceOnly === true ? true : undefined,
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

      // Soft taker flatten ONLY on force_flatten urgency (not normal quoting).
      if (inv.urgency === "force_flatten" && Math.abs(this.posSize) > 1e-12) {
        await this.softTakerFlatten(reference, bestBid, bestAsk, tickSize);
      }

      this.emitStats(inv.imbalancePct, unrealizedPnl);
    } finally {
      this.ticking = false;
    }
  }


  /**
   * Cancel resting orders on the risk-increasing (entry) side when over/near
   * Guéant Q or when entry is suppressed (improve / force_flatten).
   * Never cancels the exit/flatten side.
   */
  private async cancelExcessEntryResting(inv: {
    netNotional: number;
    capNotional: number;
    suppress?: OrderSide;
    entrySide?: OrderSide;
  }): Promise<void> {
    if (!(inv.capNotional > 0)) return;
    const effectiveCap = inv.capNotional * (1 - EXPOSURE_CAP_BUFFER);
    const overOrAtCap = Math.abs(inv.netNotional) >= inv.capNotional - 1e-9;
    const nearCap = Math.abs(inv.netNotional) >= effectiveCap - 1e-9;

    let entrySide = inv.suppress ?? inv.entrySide;
    if (!entrySide && overOrAtCap) {
      entrySide = inv.netNotional > 0 ? "buy" : inv.netNotional < 0 ? "sell" : undefined;
    }
    if (!entrySide) return;

    const restingEntry = [...this.orders.values()].filter((o) => o.side === entrySide);
    if (restingEntry.length === 0) return;

    const usedToward =
      entrySide === "buy" ? inv.netNotional : -inv.netNotional;
    const remaining = Math.max(0, effectiveCap - usedToward);
    const restingNotional = restingEntry.reduce(
      (s, o) => s + o.price * o.remaining,
      0,
    );

    const mustCancel =
      inv.suppress !== undefined ||
      overOrAtCap ||
      nearCap ||
      restingNotional > remaining + 1e-9;

    if (!mustCancel) return;

    const ids = restingEntry.map((o) => o.orderId);
    this.cancelCount += ids.length;
    try {
      await this.deps.executor.cancelOrders(ids);
    } catch {
      /* session kill remains authoritative */
    }
    for (const id of ids) this.orders.delete(id);
  }

  /**
   * Aggressive reduce-only IOC through the touch — only for force_flatten.
   * Protective price stays within a ~9% band of mark (Arcus 10% band).
   */
  private async softTakerFlatten(
    mark: number,
    bestBid: number | undefined,
    bestAsk: number | undefined,
    tickSize: number,
  ): Promise<void> {
    const size = Math.abs(this.posSize);
    if (!(size > 0) || !(mark > 0)) return;
    const side: OrderSide = this.posSize > 0 ? "sell" : "buy";
    let px: number;
    if (side === "sell") {
      const touch = bestBid ?? mark;
      px = Math.min(touch, mark * 0.91);
    } else {
      const touch = bestAsk ?? mark;
      px = Math.max(touch, mark * 1.09);
    }
    // Snap to tick
    px =
      side === "sell"
        ? Math.floor(px / tickSize) * tickSize
        : Math.ceil(px / tickSize) * tickSize;
    if (!(px > 0)) return;

    const req: OrderReq = {
      side,
      market: this.deps.market.symbol,
      type: "limit",
      price: fmt(px, this.deps.market.quoteIncrement),
      size: fmt(size, this.deps.market.baseIncrement),
      postOnly: false,
      reduceOnly: true,
      timeInForce: "IOC",
      clientOrderId: `cm-flat-${this.startedAt}-${++this.seq}`,
      tag: "force_flatten",
    };
    try {
      await this.deps.executor.placeOrders([req]);
    } catch {
      /* session kill path is the hard guarantee */
    }
  }


  private currentReference(): number | undefined {
    if (!this.lastBook) return undefined;
    return referencePrice(
      this.lastBook,
      this.config?.referenceMode ?? "microprice",
    );
  }

  private currentUnrealized(reference?: number): number {
    const ref = reference ?? this.currentReference();
    if (this.posSize === 0 || ref === undefined || !(ref > 0)) return 0;
    return (ref - this.posEntry) * this.posSize;
  }

  /**
   * Evaluate risk NOW (fill or mark move). On breach: latch, cancel quotes,
   * emit stopped — session kill+flatten follows. Returns true if halted.
   */
  private async haltIfRiskBreached(): Promise<boolean> {
    if (this.riskHalting || this.stopping) return true;
    if (!this.config || !this.running) return false;

    const reference = this.currentReference();
    const unrealizedPnl = this.currentUnrealized(reference);
    const deployed = this.config.capital * this.config.leverage;
    const imbalancePct =
      deployed > 0 && reference !== undefined && reference > 0
        ? (Math.abs(this.posSize * reference) / deployed) * 100
        : 0;

    const risk = evaluateRisk(
      {
        feesTotal: this.feesTotal,
        realizedPnl: this.realizedPnl,
        unrealizedPnl,
        imbalancePct,
        capital: this.config.capital,
      },
      this.config,
    );
    if (!risk.halt) return false;

    // Latch synchronously so concurrent fill/book/tick cannot place more quotes.
    this.riskHalting = true;
    if (this.fillRetickTimer) {
      clearTimeout(this.fillRetickTimer);
      this.fillRetickTimer = undefined;
    }
    this.deps.emit({
      type: "error",
      message: risk.reason ?? "Risk halt",
      recoverable: false,
    });
    try {
      await this.stop(risk.reason ?? "risk-halt");
    } finally {
      this.riskHalting = false;
    }
    return true;
  }

  private processMarkouts(currentMid: number, tickSize: number): void {
    const now = this.now();
    const still: PendingMarkout[] = [];
    for (const m of this.pendingMarkouts) {
      if (now < m.dueAt) {
        still.push(m);
        continue;
      }
      const move = currentMid - m.midAtFill;
      // Against a buy fill if mid dropped; against a sell fill if mid rose.
      const adverse =
        m.side === "buy" ? -move : move;
      const adverseTicks = tickSize > 0 ? adverse / tickSize : 0;
      if (adverseTicks >= MARKOUT_TOXIC_TICKS) {
        this.markoutWidenTicks = Math.max(
          this.markoutWidenTicks,
          MARKOUT_ENTRY_WIDEN_TICKS,
        );
        this.markoutPauseLeft = Math.max(
          this.markoutPauseLeft,
          MARKOUT_ENTRY_PAUSE_CYCLES,
        );
      }
    }
    this.pendingMarkouts.length = 0;
    this.pendingMarkouts.push(...still);
  }

  private onFill(f: Fill): void {
    const price = Number(f.price);
    const size = Number(f.size);
    if (!(price > 0) || !(size > 0)) return;
    // Belt-and-suspenders: ignore pre-session fills if a venue regresses and
    // re-emits a subscribe snapshot (2s slack for clock skew).
    if (f.timestamp < this.startedAt - 2000) return;

    // Volume = Σ price×size from the venue fill stream (no double-count).
    this.volume += price * size;
    this.feesTotal += Number(f.fee) || 0;
    if (f.isMaker) this.makerVolume += price * size;
    else this.takerVolume += price * size;

    const signed = f.side === "buy" ? size : -size;
    const prevSize = this.posSize;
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

    // Adverse-selection pause on the filled side only when it *added* inventory.
    const added =
      Math.abs(this.posSize) > Math.abs(prevSize) + 1e-12 ||
      (prevSize === 0 && this.posSize !== 0);
    const midAtFill =
      this.lastBook !== undefined
        ? referencePrice(
            this.lastBook,
            this.config?.referenceMode ?? "microprice",
          ) ?? price
        : price;
    // Intensity sample for every fill: δ = |fill − mid| → online A,κ (λ = A e^{-kδ}).
    if (midAtFill > 0) {
      this.fillIntensity.push(Math.abs(price - midAtFill), this.now());
    }

    if (added) {
      this.adverseCyclesLeft = ADVERSE_ENTRY_PAUSE_CYCLES;
      // Schedule markout check ~1–3s later.
      this.pendingMarkouts.push({
        side: f.side,
        midAtFill,
        dueAt: this.now() + MARKOUT_WINDOW_MS,
      });
    }

    const o = this.orders.get(f.orderId);
    if (o) {
      o.remaining -= size;
      if (o.remaining <= 1e-9) this.orders.delete(f.orderId);
    }

    // Stop-loss on the fill that breached — before any retick/requote.
    void (async () => {
      if (await this.haltIfRiskBreached()) return;
      // Immediate skew update — don't wait for the next refresh.
      this.scheduleFillRetick();
    })();
  }

  private scheduleFillRetick(): void {
    if (!this.running || this.stopping || this.riskHalting) return;
    if (this.fillRetickTimer) clearTimeout(this.fillRetickTimer);
    this.fillRetickTimer = setTimeout(() => {
      this.fillRetickTimer = undefined;
      void this.tick();
    }, POST_FILL_RETICK_MS);
    this.fillRetickTimer.unref?.();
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
    this.riskHalting = false;
    this.adverseCyclesLeft = 0;
    this.markoutWidenTicks = 0;
    this.markoutPauseLeft = 0;
    this.pendingMarkouts.length = 0;
    this.lastReference = undefined;
    this.maxInventoryPct = 0;
    this.midVol.reset();
    this.fillIntensity.reset();
    if (this.fillRetickTimer) {
      clearTimeout(this.fillRetickTimer);
      this.fillRetickTimer = undefined;
    }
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

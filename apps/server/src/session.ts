import {
  createVenue,
  type Venue,
  type VenueEnv,
  type VenueKind,
  type PaperVenueOptions,
  type PaperVenue,
} from "@charmonium/venues";
import { BotEngine, computeCpmMetrics } from "@charmonium/core";
import type {
  Market,
  Position,
  Fill,
  BookUpdate,
  OpenOrder,
  OrderReq,
  OrderAck,
  BotConfig,
  OrderSide,
} from "@charmonium/shared";
import type { EventHub } from "./hub.ts";
import { OrderRegistry, type TrackedOrder } from "./orders.ts";
import {
  loadCredentials,
  saveCredentials,
  toVenueCredentials,
  type StoredCredentials,
} from "./config.ts";
import {
  appendRunStart,
  classifyEndReason,
  finalizeRun,
  newRunId,
} from "./runs.ts";

/** Dead Man's Switch timeout — the venue auto-cancels if no heartbeat in this window. */
const DMS_TIMEOUT_SEC = 30;
/** Sustained venue WS down while bot running → halt+flatten (covers reconnect window). */
const STREAM_DOWN_HALT_MS = 20_000;

/**
 * Owns the live venue connection for the local operator. Independent of any GUI
 * client so that closing the browser never drops the connection or orphans
 * orders — the server keeps the Dead Man's Switch alive.
 */
export class VenueSession {
  private venue?: Venue;
  private creds?: StoredCredentials;
  private paper = false;
  private engine?: BotEngine;
  private botConfig?: BotConfig;
  private marketsCache?: { at: number; markets: Market[] };
  private readonly bookUnsubs = new Map<string, () => void>();
  private fillUnsub?: () => void;
  private positionUnsub?: () => void;
  private orderUnsub?: () => void;
  private dmsArmed = false;
  private activeRunId?: string;
  private runStartedAt = 0;
  private endingRun = false;
  /** True while stopBot drives kill+flatten (skip emit-callback duplicate). */
  private sessionStopping = false;
  private streamStateUnsub?: () => void;
  private streamDownTimer?: ReturnType<typeof setTimeout>;
  /** True while halt-on-stream-loss teardown is in flight. */
  private streamLossHalting = false;
  readonly registry = new OrderRegistry();

  constructor(private readonly hub: EventHub) {}

  get connected(): boolean {
    return this.venue !== undefined;
  }

  get env(): VenueEnv | "mainnet" | "testnet" | undefined {
    if (!this.creds) return undefined;
    if (this.creds.venue === "arcus-mainnet") return "mainnet";
    if (this.creds.venue === "arcus-testnet") return "testnet";
    return this.creds.env;
  }

  /** Connected venue id for the GUI pill (paper | ondo | polymarket | ...). */
  get kind(): string | null {
    if (!this.venue) return null;
    return this.venue.id;
  }

  get botRunning(): boolean {
    return this.engine?.running ?? false;
  }

  get runningConfig(): BotConfig | undefined {
    return this.botRunning ? this.botConfig : undefined;
  }

  /** Load persisted creds (if any) and connect. Safe to call on boot. */
  async init(): Promise<void> {
    const stored = await loadCredentials().catch(() => null);
    if (stored) {
      this.creds = stored;
      await this.connectVenue();
    }
  }

  /** Accept pasted venue credentials from the GUI, persist, (re)connect. */
  async setCredentials(input: {
    kind?: VenueKind | string;
    apiKeyId?: string;
    apiSecret?: string;
    env?: VenueEnv;
    signingKey?: string;
    address?: string;
    accountIndex?: number;
    apiKey?: string;
  }): Promise<void> {
    const kind = input.kind ?? (
      input.signingKey ? "arcus-mainnet" : "ondo-sandbox"
    );
    const isArcus = String(kind).startsWith("arcus");
    const stored: StoredCredentials = isArcus
      ? {
          venue: String(kind),
          signingKey: input.signingKey,
          address: input.address,
          accountIndex: input.accountIndex ?? 0,
          apiKey: input.apiKey || input.apiKeyId || undefined,
        }
      : {
          venue: kind === "ondo-production" || input.env === "production"
            ? "ondo"
            : "ondo",
          env: input.env ?? (kind === "ondo-production" ? "production" : "sandbox"),
          apiKeyId: input.apiKeyId ?? "",
          apiSecret: input.apiSecret ?? "",
        };
    await saveCredentials(stored);
    this.creds = stored;
    await this.disconnect();
    await this.connectVenue();
  }

  private async connectVenue(): Promise<void> {
    if (!this.creds) throw new Error("no credentials");
    const kind = this.resolveKind(this.creds);
    const venue = createVenue({
      kind,
      credentials: toVenueCredentials(this.creds),
    });
    await venue.connect();
    this.venue = venue;
    this.paper = false;

    this.wireStreams(venue);

    // Reconcile: adopt whatever the venue already thinks is resting.
    try {
      for (const o of await venue.getOpenOrders()) this.registry.applyUpdate(o);
    } catch (e) {
      this.hub.emit({
        type: "error",
        message: `open-order reconcile failed: ${(e as Error).message}`,
        recoverable: true,
      });
    }

    // Arm the venue-side Dead Man's Switch: if the server dies or the socket
    // drops for >30s, the venue cancels every resting order on its own.
    venue.armDeadMansSwitch(DMS_TIMEOUT_SEC);
    this.dmsArmed = true;
  }

  private resolveKind(creds: StoredCredentials): VenueKind {
    if (creds.venue === "arcus-mainnet" || creds.venue === "arcus-testnet") {
      return creds.venue;
    }
    if (creds.venue.startsWith("arcus")) {
      return creds.venue.includes("test") ? "arcus-testnet" : "arcus-mainnet";
    }
    if (creds.env === "production") return "ondo-production";
    return "ondo-sandbox";
  }

  /**
   * Connect the local paper simulator — no API key, no persistence. Implements
   * the exact Venue surface, so ordering/kill-switch/bot lifecycle are identical
   * to live; only the fills are synthetic. Used while sandbox access is pending.
   */
  async connectPaper(paperOpts?: PaperVenueOptions): Promise<void> {
    await this.disconnect();
    const venue = createVenue({ kind: "paper", paper: paperOpts });
    await venue.connect();
    this.venue = venue;
    this.paper = true;
    this.creds = undefined;
    this.dmsArmed = false; // paper has no venue-side DMS; the kill switch still governs
    this.wireStreams(venue);
  }

  /** Forward the venue's private streams to the GUI hub + safety ledger. */
  private wireStreams(venue: Venue): void {
    this.fillUnsub = venue.subscribeFills((f: Fill) =>
      this.hub.emitStream("fills", f),
    );
    this.positionUnsub = venue.subscribePositions((p: Position) =>
      this.hub.emitStream("positions", p),
    );
    // Order updates feed the safety ledger AND the GUI.
    this.orderUnsub = venue.subscribeOrders((o: OpenOrder) => {
      this.registry.applyUpdate(o);
      this.hub.emitStream("orders", o);
    });
    this.wireStreamState(venue);
  }

  /**
   * If the venue WS dies while the bot is running, wait a grace window (covers
   * brief reconnects) then halt+flatten via stopBot so inventory is not left
   * bleeding with a half-alive engine and a blind UI.
   */
  private wireStreamState(venue: Venue): void {
    this.clearStreamDownTimer();
    this.streamStateUnsub?.();
    this.streamStateUnsub = undefined;
    if (typeof venue.onStreamState !== "function") return;
    this.streamStateUnsub = venue.onStreamState((connected) => {
      if (connected) {
        this.clearStreamDownTimer();
        return;
      }
      if (!this.botRunning || this.sessionStopping || this.streamLossHalting) {
        return;
      }
      if (this.streamDownTimer) return; // already counting
      this.hub.emit({
        type: "error",
        message:
          "Venue WebSocket down — will halt & flatten if not restored shortly.",
        recoverable: true,
      });
      this.streamDownTimer = setTimeout(() => {
        this.streamDownTimer = undefined;
        void this.haltOnVenueStreamLoss();
      }, STREAM_DOWN_HALT_MS);
    });
  }

  private clearStreamDownTimer(): void {
    if (this.streamDownTimer) {
      clearTimeout(this.streamDownTimer);
      this.streamDownTimer = undefined;
    }
  }

  private async haltOnVenueStreamLoss(): Promise<void> {
    if (!this.botRunning || this.sessionStopping || this.streamLossHalting) {
      return;
    }
    this.streamLossHalting = true;
    const reason = "venue stream lost";
    try {
      this.hub.emit({
        type: "error",
        message:
          "Venue WebSocket lost — halting bot and flattening open inventory.",
        recoverable: true,
      });
      await this.stopBot(reason);
    } catch (e) {
      this.hub.emit({
        type: "error",
        message: `halt after venue stream loss failed: ${(e as Error).message}`,
        recoverable: false,
      });
    } finally {
      this.streamLossHalting = false;
    }
  }

  async disconnect(): Promise<void> {
    this.clearStreamDownTimer();
    this.streamStateUnsub?.();
    this.streamStateUnsub = undefined;
    if (this.engine) {
      await this.engine.stop("disconnect", { detachFeeds: true }).catch(() => {});
      await this.endActiveRun("disconnect").catch(() => {});
      this.engine = undefined;
      this.botConfig = undefined;
    }
    for (const u of this.bookUnsubs.values()) u();
    this.bookUnsubs.clear();
    this.fillUnsub?.();
    this.positionUnsub?.();
    this.orderUnsub?.();
    if (this.dmsArmed) {
      this.venue?.disarmDeadMansSwitch();
      this.dmsArmed = false;
    }
    await this.venue?.close();
    this.venue = undefined;
    this.paper = false;
  }

  private requireVenue(): Venue {
    if (!this.venue) throw new Error("venue not connected — set API key first");
    return this.venue;
  }

  async getMarkets(): Promise<Market[]> {
    // Markets are public; cache 60s to keep the selector snappy.
    const now = Date.now();
    if (this.marketsCache && now - this.marketsCache.at < 60_000) {
      return this.marketsCache.markets;
    }
    let venue = this.venue;
    if (!venue) {
      // Public markets via paper's Ondo provider fallback, or connected kind.
      if (this.creds && String(this.creds.venue).startsWith("arcus")) {
        venue = createVenue({
          kind: this.resolveKind(this.creds),
          credentials: {
            apiKeyId: "",
            apiSecret: "",
            signingKey: this.creds.signingKey ?? "00".repeat(32),
            address: this.creds.address ?? "0x0000000000000000000000000000000000000001",
            accountIndex: this.creds.accountIndex ?? 0,
          },
        });
        // Only need REST; connect WS optionally skipped — getMarkets is REST.
      } else {
        venue = createVenue({
          kind: "ondo-sandbox",
          credentials: { apiKeyId: "", apiSecret: "" },
        });
      }
    }
    const markets = await venue.getMarkets();
    this.marketsCache = { at: now, markets };
    return markets;
  }

  async getPositions(): Promise<Position[]> {
    return this.requireVenue().getPositions();
  }

  async getBalance() {
    return this.requireVenue().getBalance();
  }

  /** Subscribe a market's book, forwarding updates to the hub. Ref-counted. */
  watchBook(market: string): void {
    if (this.bookUnsubs.has(market)) return;
    const venue = this.requireVenue();
    const unsub = venue.subscribeBook(market, (u: BookUpdate) =>
      this.hub.emitStream("book", u),
    );
    this.bookUnsubs.set(market, unsub);
  }

  unwatchBook(market: string): void {
    this.bookUnsubs.get(market)?.();
    this.bookUnsubs.delete(market);
  }

  // ---- Execution (M2) ----

  /** Snapshot of resting orders, straight from the venue. */
  async getOpenOrders(): Promise<OpenOrder[]> {
    return this.requireVenue().getOpenOrders();
  }

  /** What the safety ledger believes is live (may lead the venue snapshot). */
  trackedOrders(): TrackedOrder[] {
    return this.registry.all();
  }

  /**
   * Place orders with hard safety rails.
   * Normal path: postOnly forced on (we never take liquidity while quoting).
   * Flatten path: reduceOnly + IOC/FOK with postOnly=false is allowed so
   * stop/kill/force_flatten can guarantee exit.
   */
  async placeOrders(reqs: OrderReq[]): Promise<OrderAck[]> {
    const venue = this.requireVenue();
    const markets = await this.getMarkets();
    const known = new Set(markets.map((m) => m.symbol));

    const safe: OrderReq[] = reqs.map((r) => {
      if (!known.has(r.market)) {
        throw new Error(`unknown market: ${r.market}`);
      }
      const tif = (r.timeInForce ?? "GTC").toUpperCase();
      const isFlatten =
        r.reduceOnly === true &&
        r.postOnly === false &&
        (tif === "IOC" || tif === "FOK" || r.type === "market");

      if (isFlatten) {
        if (!(Number(r.size) > 0)) {
          throw new Error("flatten order requires size");
        }
        return {
          ...r,
          type: r.type === "market" ? "market" : "limit",
          postOnly: false,
          reduceOnly: true,
          timeInForce: tif === "FOK" ? "FOK" : "IOC",
        };
      }

      if ((r.type ?? "limit") !== "limit" || !r.price) {
        throw new Error("only postOnly limit orders are allowed");
      }
      return { ...r, type: "limit", postOnly: true };
    });

    for (const r of safe) this.registry.track(r);
    const acks = await venue.placeOrders(safe);
    for (const a of acks) {
      this.registry.applyAck(a);
      this.hub.emitStream("orders", a);
    }
    return acks;
  }

  async cancelOrders(orderIds: string[]): Promise<void> {
    await this.requireVenue().cancelOrders(orderIds);
    for (const id of orderIds) this.registry.markCanceled(id);
  }

  /**
   * Close residual perp inventory with reduce-only IOC through the touch.
   * Protective price stays within ~9% of mark (Arcus 10% band).
   * Retries once if still open after the first attempt.
   */
  async flattenPosition(market?: string): Promise<{
    flat: boolean;
    closed: string[];
    remaining: Array<{ market: string; size: string }>;
  }> {
    const venue = this.requireVenue();
    const closed: string[] = [];

    const attemptClose = async (): Promise<Position[]> => {
      const positions = await venue.getPositions();
      const targets = positions.filter((p) => {
        const sz = Number(p.size);
        if (!(Math.abs(sz) > 1e-12)) return false;
        if (market && p.market !== market) return false;
        return true;
      });

      for (const p of targets) {
        const size = Math.abs(Number(p.size));
        const mark = Number(p.markPrice) || 0;
        if (!(size > 0) || !(mark > 0)) continue;

        const side: OrderSide = Number(p.size) > 0 ? "sell" : "buy";
        // Aggressive through-touch within 10% mark band.
        const protective =
          side === "sell" ? mark * 0.91 : mark * 1.09;

        // Prefer limit IOC with protective price; venue may fill at better touch.
        const markets = await this.getMarkets();
        const meta = markets.find((m) => m.symbol === p.market);
        const quoteInc = meta?.quoteIncrement ?? "0.01";
        const baseInc = meta?.baseIncrement ?? "0.0001";
        const px = formatInc(protective, quoteInc);
        const sz = formatInc(size, baseInc);

        try {
          await this.placeOrders([
            {
              side,
              market: p.market,
              type: "limit",
              price: px,
              size: sz,
              postOnly: false,
              reduceOnly: true,
              timeInForce: "IOC",
              clientOrderId: `flat-${Date.now()}-${p.market}`.slice(0, 64),
              tag: "flatten",
            },
          ]);
          closed.push(p.market);
        } catch (e) {
          this.hub.emit({
            type: "error",
            message: `flatten ${p.market} failed: ${(e as Error).message}`,
            recoverable: true,
          });
        }
      }

      return venue.getPositions();
    };

    let after = await attemptClose();
    let remaining = after.filter((p) => {
      const sz = Number(p.size);
      if (!(Math.abs(sz) > 1e-12)) return false;
      if (market && p.market !== market) return false;
      return true;
    });

    if (remaining.length > 0) {
      // Retry once
      after = await attemptClose();
      remaining = after.filter((p) => {
        const sz = Number(p.size);
        if (!(Math.abs(sz) > 1e-12)) return false;
        if (market && p.market !== market) return false;
        return true;
      });
    }

    const flat = remaining.length === 0;
    if (flat) {
      this.hub.emit({
        type: "stopped",
        reason: market
          ? `position flat (${market})`
          : "all positions flat",
      });
    } else {
      this.hub.emit({
        type: "error",
        message: `flatten incomplete — residual: ${remaining
          .map((p) => `${p.market}=${p.size}`)
          .join(", ")}`,
        recoverable: true,
      });
    }

    return {
      flat,
      closed: [...new Set(closed)],
      remaining: remaining.map((p) => ({ market: p.market, size: p.size })),
    };
  }

  /**
   * KILL SWITCH: cancel every resting order, then flatten residual inventory.
   * Verifies both orders and positions. Risk-halt / stopBot share this path.
   */
  async killAll(opts?: {
    market?: string;
    reason?: string;
  }): Promise<{
    verified: boolean;
    remaining: number;
    flat: boolean;
  }> {
    const venue = this.requireVenue();
    const market = opts?.market ?? this.botConfig?.market;

    await venue.cancelAll();
    this.registry.markAllCanceled();

    // Verify orders cleared
    let remaining = -1;
    try {
      remaining = (await venue.getOpenOrders()).length;
    } catch {
      // If we can't read back, leave remaining unknown (-1) but DMS still guards.
    }

    // Critical: also close residual perp inventory (stop-loss bug fix).
    let flat = true;
    try {
      const result = await this.flattenPosition(market);
      flat = result.flat;
    } catch (e) {
      flat = false;
      this.hub.emit({
        type: "error",
        message: `flatten after kill failed: ${(e as Error).message}`,
        recoverable: true,
      });
    }

    const verified = remaining === 0 && flat;
    const reason = opts?.reason ?? "kill switch";
    if (verified) {
      this.hub.emit({
        type: "stopped",
        reason: `${reason} — orders canceled, positions flat`,
      });
    } else {
      this.hub.emit({
        type: "error",
        message:
          remaining < 0
            ? `${reason}: could not verify orders (DMS still armed); flat=${flat}`
            : `${reason}: ${remaining} order(s) resting, flat=${flat}`,
        recoverable: true,
      });
    }
    return { verified, remaining, flat };
  }

  // ---- Bot lifecycle (M3) ----

  /**
   * Start the market-making engine on the given config. The engine writes
   * THROUGH this session (which is its QuoteExecutor), so postOnly-forcing, the
   * OrderRegistry, and the kill switch all stay authoritative — there is exactly
   * one order ledger. One bot per process.
   */
  async startBot(config: BotConfig): Promise<void> {
    const venue = this.requireVenue();
    if (this.engine?.running) throw new Error("a bot is already running");

    const markets = await this.getMarkets();
    const market = markets.find((m) => m.symbol === config.market);
    if (!market) throw new Error(`unknown market: ${config.market}`);

    // Stream this market's book to the GUI while the bot runs.
    this.watchBook(config.market);

    // Paper venue can mirror the requested leverage in its margin math.
    if ("setLeverage" in venue && typeof venue.setLeverage === "function") {
      (venue as { setLeverage(l: number): void }).setLeverage(config.leverage);
    }

    const runId = newRunId();
    const startedAt = Date.now();
    this.activeRunId = runId;
    this.runStartedAt = startedAt;
    await appendRunStart({
      id: runId,
      startedAt,
      config,
      venue: this.kind ?? config.venue,
    }).catch((e) => {
      this.hub.emit({
        type: "error",
        message: `run history start failed: ${(e as Error).message}`,
        recoverable: true,
      });
    });

    const engine = new BotEngine({
      venue,
      executor: this, // VenueSession IS the QuoteExecutor
      market,
      emit: (e) => {
        this.hub.emit(e);
        // Risk-halt / engine self-stop: flatten while feeds still live, then record.
        // skip when stopBot() owns the teardown (sessionStopping).
        if (
          e.type === "stopped" &&
          this.engine &&
          !this.engine.running &&
          !this.sessionStopping
        ) {
          const reason = e.reason;
          const eng = this.engine;
          const market = this.botConfig?.market ?? config.market;
          this.engine = undefined;
          this.botConfig = undefined;
          void (async () => {
            let flat = false;
            try {
              // Feeds stay subscribed (stop default) so flatten IOCs hit onFill.
              const kill = await this.killAll({ market, reason });
              flat = kill.flat;
            } catch {
              /* best-effort */
            }
            await this.waitForFlattenFills(market, flat).catch(() => {});
            await this.endActiveRun(reason, eng, { flatAtEnd: flat }).catch(
              () => {},
            );
            eng.dispose();
          })();
        }
      },
    });
    this.engine = engine;
    this.botConfig = config;
    await engine.start(config);
  }

  /** Stop the bot, then kill+flatten so the account is verified flat. */
  async stopBot(reason = "operator stop"): Promise<{
    verified: boolean;
    remaining: number;
    flat: boolean;
  }> {
    this.sessionStopping = true;
    try {
      const eng = this.engine;
      const market = this.botConfig?.market;
      if (this.engine) {
        // Keep fill/book feeds until after flatten so IOC closes update realized.
        await this.engine.stop(reason);
        this.engine = undefined;
      }
      this.botConfig = undefined;
      const result = await this.killAll({ market, reason });
      await this.waitForFlattenFills(market, result.flat).catch(() => {});
      await this.endActiveRun(reason, eng, { flatAtEnd: result.flat }).catch(
        () => {},
      );
      eng?.dispose();
      return result;
    } finally {
      this.sessionStopping = false;
    }
  }

  /**
   * After kill+flatten, give the WS fill stream a short window to land so
   * engine onFill updates realized/volume before we snapshot History metrics.
   * Polls positions until flat or ~500ms timeout.
   */
  private async waitForFlattenFills(
    market: string | undefined,
    alreadyFlat: boolean,
  ): Promise<void> {
    const timeoutMs = 500;
    const pollMs = 50;
    if (alreadyFlat) {
      // Still brief settle for fill WS even when REST already reports flat.
      await sleep(Math.min(300, timeoutMs));
      return;
    }
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      try {
        const positions = await this.getPositions();
        const remaining = positions.filter((p) => {
          const sz = Number(p.size);
          if (!(Math.abs(sz) > 1e-12)) return false;
          if (market && p.market !== market) return false;
          return true;
        });
        if (remaining.length === 0) {
          await sleep(100); // tiny settle for last fill event
          return;
        }
      } catch {
        /* ignore transient read errors */
      }
      await sleep(pollMs);
    }
  }

  private async endActiveRun(
    reason: string,
    eng?: BotEngine,
    opts?: { flatAtEnd?: boolean },
  ): Promise<void> {
    if (this.endingRun) return;
    const id = this.activeRunId;
    if (!id) return;
    this.endingRun = true;
    try {
      const snap = eng?.getMetricsSnapshot();
      const endedAt = Date.now();
      const flatAtEnd = opts?.flatAtEnd;

      let realizedPnl = snap?.realizedPnl;
      let unrealizedPnlAtEnd = snap?.unrealizedPnl;
      let feeCPM = snap?.feeCPM;
      let allInCPM = snap?.allInCPM;
      let totalPnl: number | undefined;

      if (snap) {
        // Always capture economic total = realized + residual mark.
        totalPnl = snap.realizedPnl + snap.unrealizedPnl;
        if (flatAtEnd === true) {
          // Flatten fills should have moved PnL into realized; residual mark
          // is noise — store total as closed PnL and recompute all-in CPM
          // with unrealized=0 so History CPM matches the closed session.
          unrealizedPnlAtEnd = snap.unrealizedPnl; // residual (ideally ~0)
          const closed = computeCpmMetrics({
            volume: snap.volume,
            feesTotal: snap.feesTotal,
            realizedPnl: totalPnl,
            unrealizedPnl: 0,
          });
          feeCPM = closed.feeCPM;
          allInCPM = closed.allInCPM;
        } else if (flatAtEnd === false) {
          // Not flat: total includes open mark; allInCPM keeps both components.
          const open = computeCpmMetrics({
            volume: snap.volume,
            feesTotal: snap.feesTotal,
            realizedPnl: snap.realizedPnl,
            unrealizedPnl: snap.unrealizedPnl,
          });
          feeCPM = open.feeCPM;
          allInCPM = open.allInCPM;
        }
      }

      await finalizeRun(id, {
        endedAt,
        reason: classifyEndReason(reason),
        volume: snap?.volume,
        fees: snap?.feesTotal,
        realizedPnl,
        unrealizedPnlAtEnd,
        totalPnl,
        flatAtEnd,
        feeCPM,
        allInCPM,
        makerFraction: snap?.makerFraction,
        durationSec: Math.max(0, (endedAt - this.runStartedAt) / 1000),
        maxInventoryPct: snap?.maxInventoryPct,
      });
    } finally {
      this.activeRunId = undefined;
      this.runStartedAt = 0;
      this.endingRun = false;
    }
  }

  /** Paper test helper — seed inventory on the connected paper venue. */
  forcePaperPosition(market: string, size: number, entryPrice?: number): void {
    const venue = this.requireVenue();
    if (venue.id !== "paper" || !("forcePosition" in venue)) {
      throw new Error("forcePaperPosition only works on paper venue");
    }
    (venue as PaperVenue).forcePosition(market, size, entryPrice);
  }
}

function formatInc(value: number, increment: string): string {
  const decimals = (increment.split(".")[1] ?? "").length;
  return value.toFixed(decimals);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

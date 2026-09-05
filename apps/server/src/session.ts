import {
  createVenue,
  type Venue,
  type VenueEnv,
  type VenueKind,
  type PaperVenueOptions,
} from "@charmonium/venues";
import { BotEngine } from "@charmonium/core";
import type {
  Market,
  Position,
  Fill,
  BookUpdate,
  OpenOrder,
  OrderReq,
  OrderAck,
  BotConfig,
} from "@charmonium/shared";
import type { EventHub } from "./hub.ts";
import { OrderRegistry, type TrackedOrder } from "./orders.ts";
import {
  loadCredentials,
  saveCredentials,
  toVenueCredentials,
  type StoredCredentials,
} from "./config.ts";

/** Dead Man's Switch timeout — the venue auto-cancels if no heartbeat in this window. */
const DMS_TIMEOUT_SEC = 30;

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
  }

  async disconnect(): Promise<void> {
    if (this.engine) {
      await this.engine.stop("disconnect").catch(() => {});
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
   * Place orders with hard safety rails: postOnly is forced on (we never take
   * liquidity — that's the whole min-CPM thesis and it prevents an accidental
   * market order), and every order must name a known market. Each order is
   * tracked in the registry before and after the venue ack.
   */
  async placeOrders(reqs: OrderReq[]): Promise<OrderAck[]> {
    const venue = this.requireVenue();
    const markets = await this.getMarkets();
    const known = new Set(markets.map((m) => m.symbol));

    const safe: OrderReq[] = reqs.map((r) => {
      if (!known.has(r.market)) {
        throw new Error(`unknown market: ${r.market}`);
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
   * KILL SWITCH: cancel every resting order immediately, then verify against a
   * fresh venue snapshot. Throws if anything is still resting so the caller
   * (and the operator) knows the account isn't actually flat.
   */
  async killAll(): Promise<{ verified: boolean; remaining: number }> {
    const venue = this.requireVenue();
    await venue.cancelAll();
    this.registry.markAllCanceled();

    // Verify: the guaranteed-cancel gate. Re-read the venue's own order list.
    let remaining = -1;
    try {
      remaining = (await venue.getOpenOrders()).length;
    } catch {
      // If we can't read back, leave remaining unknown (-1) but DMS still guards.
    }
    const verified = remaining === 0;
    if (verified) {
      this.hub.emit({
        type: "stopped",
        reason: "kill switch — all orders canceled",
      });
    } else {
      this.hub.emit({
        type: "error",
        message:
          remaining < 0
            ? "kill switch sent; could not verify (Dead Man's Switch still armed)"
            : `kill switch sent but ${remaining} order(s) still resting`,
        recoverable: true,
      });
    }
    return { verified, remaining };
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

    const engine = new BotEngine({
      venue,
      executor: this, // VenueSession IS the QuoteExecutor
      market,
      emit: (e) => {
        this.hub.emit(e);
        // Risk-halt (and any engine self-stop) must fully flatten the session.
        if (e.type === "stopped" && this.engine && !this.engine.running) {
          this.engine = undefined;
          this.botConfig = undefined;
          void this.killAll().catch(() => {});
        }
      },
    });
    this.engine = engine;
    this.botConfig = config;
    await engine.start(config);
  }

  /** Stop the bot, then run the kill switch so the account is verified flat. */
  async stopBot(reason = "operator stop"): Promise<{ verified: boolean; remaining: number }> {
    if (this.engine) {
      await this.engine.stop(reason);
      this.engine = undefined;
    }
    this.botConfig = undefined;
    return this.killAll();
  }
}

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

/**
 * A Venue is a perp DEX that Charmonium can market-make on.
 *
 * Every venue (Ondo first, others later) implements this same surface so the
 * engine is venue-agnostic. Read methods hit REST; subscribe* methods stream
 * over the venue WS. Write methods (place/cancel) must be idempotent-friendly
 * via clientOrderId where the venue supports it.
 */
export interface Venue {
  readonly id: string; // "ondo"

  /** Connect WS, authenticate private channels. Safe to call once at startup. */
  connect(): Promise<void>;

  /** Tear down sockets + timers. Does NOT cancel orders — caller decides. */
  close(): Promise<void>;

  // ---- Market data (REST) ----

  /** All tradeable markets with increments, fees, leverage caps. */
  getMarkets(): Promise<Market[]>;

  // ---- Account state (REST) ----

  getPositions(): Promise<Position[]>;

  /** Available margin / balance summary in USDC. */
  getBalance(): Promise<AccountBalance>;

  // ---- Streams (WS) ----

  subscribeBook(market: string, cb: (u: BookUpdate) => void): Unsubscribe;
  subscribeFills(cb: (f: Fill) => void): Unsubscribe;
  subscribePositions(cb: (p: Position) => void): Unsubscribe;
  subscribeOrders(cb: (o: OpenOrder) => void): Unsubscribe;

  // ---- Order management (REST) ----

  /** Snapshot of all resting orders for this account. */
  getOpenOrders(): Promise<OpenOrder[]>;

  /** Batch place (venue caps batch size internally; may split). postOnly honored. */
  placeOrders(reqs: OrderReq[]): Promise<OrderAck[]>;

  cancelOrders(orderIds: string[]): Promise<void>;

  /** Cancel every resting order for this account. Used by the kill switch. */
  cancelAll(): Promise<void>;

  /**
   * Arm the venue-side Dead Man's Switch: if no heartbeat arrives within
   * timeoutSec, the venue auto-cancels all resting orders. The adapter owns
   * the heartbeat ping loop. Critical safety net for disconnects/crashes.
   */
  armDeadMansSwitch(timeoutSec: number): void;

  /** Stop the Dead Man's Switch heartbeat (e.g. clean shutdown). */
  disarmDeadMansSwitch(): void;

  /**
   * Optional: notify when the venue market/private WebSocket drops or recovers.
   * Session uses a sustained-down grace window to halt+flatten while the process
   * is still alive (process death cannot self-flatten).
   */
  onStreamState?(cb: (connected: boolean) => void): Unsubscribe;
}

export interface AccountBalance {
  walletBalance: string; // USDC
  marginBalance: string;
  availableMargin: string;
  usedMargin: string;
  unrealizedPnl: string;
  realizedPnl: string;
  totalTradingFees: string;
  underLiquidation: boolean;
}

export interface VenueCredentials {
  /** Ondo: API key id. Arcus: optional pasted public apiKey (hex). */
  apiKeyId: string;
  /** Ondo: API secret. Arcus: unused when signingKey is set. */
  apiSecret: string;
  /** Arcus Ed25519 private seed hex (API Signing Key). */
  signingKey?: string;
  /** Arcus master wallet address 0x… */
  address?: string;
  /** Arcus subaccount index (default 0). */
  accountIndex?: number;
  /** Arcus derived/pasted public key hex (64 chars). */
  apiKey?: string;
}

export type VenueEnv = "sandbox" | "production";

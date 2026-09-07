import { z } from "zod";

// ===== Bot config & UI state =====

export const ExecutionMode = z.enum(["aggressive", "normal", "passive"]);
export type ExecutionMode = z.infer<typeof ExecutionMode>;

export const DirectionalBias = z.enum(["long", "neutral", "short"]);
export type DirectionalBias = z.infer<typeof DirectionalBias>;

export const ReferencePriceMode = z.enum(["mid", "microprice", "grid", "blend"]);
export type ReferencePriceMode = z.infer<typeof ReferencePriceMode>;

export const BotConfigSchema = z.object({
  venue: z.string(), // "ondo"
  market: z.string(), // "AAPL-USD.P"
  mode: ExecutionMode,
  bias: DirectionalBias,
  referenceMode: ReferencePriceMode,
  capital: z.number().positive(), // USDC
  leverage: z.number().int().positive().default(1),
  budgetCap: z.number().positive().optional(),
  stopLossPercent: z.number().min(0).max(100).optional(),
  spreadBps: z.number().positive().optional(),
  levels: z.number().int().positive().optional(),
  refreshMs: z.number().int().positive().optional(),
  requoteTolTicks: z.number().positive().optional(),
  inventoryCapFraction: z.number().min(0.05).max(1).optional(),
  fundingBiasCoeff: z.number().optional(),
  fundingCircuitBreaker: z.boolean().optional(),
  dryRunCycles: z.number().int().min(0).optional(),
  durationHours: z.number().positive().optional(),
  /**
   * AS/Guéant absolute risk aversion γ. Default ~0.01 (Guéant 2013 example scale).
   * See docs/as-gueant.md — not fitted; A,κ come from fill intensity when available.
   */
  asGamma: z.number().positive().optional(),
  /**
   * AS reservation horizon in seconds (capped by core DEFAULT_AS_HORIZON_SEC).
   */
  asHorizonSec: z.number().positive().optional(),
  /**
   * Use AS reservation + Guéant offsets when σ / (A,k) available. Default true.
   * Cold start without σ still uses INVENTORY_SKEW_TICKS fallback.
   */
  useAsGueant: z.boolean().optional(),
});
export type BotConfig = z.infer<typeof BotConfigSchema>;

// ===== Market data (from Venue.getMarkets) =====

export const MarketSchema = z.object({
  symbol: z.string(), // "AAPL-USD.P"
  displayName: z.string().optional(), // "Apple" / "Bitcoin"
  category: z.string().optional(), // "Stock" | "Crypto" | "Commodity" | "ETF" | "Index"
  baseIncrement: z.string(), // "0.01" — min size step
  quoteIncrement: z.string(), // "0.01" — min price step
  maxLeverage: z.number().positive(),
  makerFeeBps: z.number(), // 1 = 0.01%
  takerFeeBps: z.number(),
  isClosed: z.boolean().optional(),
  fundingRate: z.number().optional(),
});
export type Market = z.infer<typeof MarketSchema>;

// ===== Order request (to Venue.placeOrders) =====

export const OrderSideSchema = z.enum(["buy", "sell"]);
export type OrderSide = z.infer<typeof OrderSideSchema>;

export const OrderTypeSchema = z.enum(["limit", "market"]);
export type OrderType = z.infer<typeof OrderTypeSchema>;

export const TimeInForceSchema = z.enum(["GTC", "IOC", "FOK"]);
export type TimeInForce = z.infer<typeof TimeInForceSchema>;

export const OrderReqSchema = z.object({
  side: OrderSideSchema,
  market: z.string(),
  type: OrderTypeSchema.default("limit"),
  price: z.string().optional(), // required for limit, omit for market
  size: z.string().optional(), // base qty
  quoteSize: z.string().optional(), // only for market buy
  timeInForce: TimeInForceSchema.optional(),
  postOnly: z.boolean().optional(),
  reduceOnly: z.boolean().optional(),
  clientOrderId: z.string().max(64).optional(),
  tag: z.string().optional(),
});
export type OrderReq = z.infer<typeof OrderReqSchema>;

// ===== Order ack (from Venue.placeOrders) =====

export const OrderAckSchema = z.object({
  orderId: z.string(),
  clientOrderId: z.string().optional(),
  status: z.string(), // "open" | "pending" | "fullyFilled" | "canceled" | "untriggered"
  error: z.string().optional(),
});
export type OrderAck = z.infer<typeof OrderAckSchema>;

// ===== Open order (from Venue.getOpenOrders / subscribeOrders) =====

export const OpenOrderSchema = z.object({
  orderId: z.string(),
  clientOrderId: z.string().optional(),
  market: z.string(),
  side: OrderSideSchema,
  price: z.string(),
  size: z.string(), // original size
  filledSize: z.string().optional(),
  status: z.string(), // "open" | "pending" | "partiallyFilled" | "canceled" | "fullyFilled"
  postOnly: z.boolean().optional(),
  reduceOnly: z.boolean().optional(),
  createdAt: z.number().optional(), // ms
});
export type OpenOrder = z.infer<typeof OpenOrderSchema>;

// ===== Fill (from Venue.subscribeFills) =====

export const FillSchema = z.object({
  fillId: z.string(),
  orderId: z.string(),
  market: z.string(),
  side: OrderSideSchema,
  price: z.string(),
  size: z.string(),
  fee: z.string(), // USDC, negative = rebate (won't happen on Ondo)
  isMaker: z.boolean(),
  timestamp: z.number(), // ms
  pnl: z.string().optional(),
});
export type Fill = z.infer<typeof FillSchema>;

// ===== Position (from Venue.subscribePositions) =====

export const PositionSchema = z.object({
  market: z.string(),
  size: z.string(), // signed: + long, - short
  entryPrice: z.string(),
  markPrice: z.string(),
  unrealizedPnl: z.string(),
  leverage: z.number(),
  liquidationPrice: z.string().optional(),
});
export type Position = z.infer<typeof PositionSchema>;

// ===== Book (from Venue.subscribeBook) =====

export const BookLevelSchema = z.tuple([z.string(), z.string()]); // [price, size]
export type BookLevel = z.infer<typeof BookLevelSchema>;

export const BookUpdateSchema = z.object({
  market: z.string(),
  bids: z.array(BookLevelSchema), // sorted desc
  asks: z.array(BookLevelSchema), // sorted asc
  timestamp: z.number(),
});
export type BookUpdate = z.infer<typeof BookUpdateSchema>;

// ===== Engine events (server -> web WS) =====

export const BotEventSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("started"),
    config: BotConfigSchema,
  }),
  z.object({
    type: z.literal("stopped"),
    reason: z.string(),
  }),
  z.object({
    type: z.literal("fill"),
    fill: FillSchema,
  }),
  z.object({
    type: z.literal("position"),
    position: PositionSchema,
  }),
  z.object({
    type: z.literal("stats"),
    volumeGenerated: z.number(),
    /** Fees-only CPM ($ / $1M volume). */
    feeCPM: z.number(),
    /** All-in CPM: (fees − realized − unrealized) / volume × 1e6. */
    allInCPM: z.number(),
    /** @deprecated Alias of feeCPM — kept for older clients. */
    realizedCPM: z.number(),
    /** @deprecated Alias of allInCPM — kept for older clients. */
    netCPM: z.number(),
    feesTotal: z.string(),
    realizedPnl: z.string(),
    unrealizedPnl: z.string(),
    makerFraction: z.number(),
    churnRate: z.number(),
    openOrders: z.number(),
    inventoryImbalancePct: z.number(),
  }),
  z.object({
    type: z.literal("error"),
    message: z.string(),
    recoverable: z.boolean(),
  }),
]);
export type BotEvent = z.infer<typeof BotEventSchema>;

// ===== Volume/CPM estimation (pure fn input/output) =====

export const EstimateInputSchema = z.object({
  capital: z.number().positive(),
  leverage: z.number().int().positive(),
  mode: ExecutionMode,
  makerFeeBps: z.number(),
  takerFeeBps: z.number(),
  durationHours: z.number().positive().default(24),
});
export type EstimateInput = z.infer<typeof EstimateInputSchema>;

export const EstimateOutputSchema = z.object({
  expectedVolume: z.number(), // USDC — mid of the projected band
  expectedVolumeLow: z.number(), // USDC — low end of the confidence band
  expectedVolumeHigh: z.number(), // USDC — high end of the confidence band
  /** Pre-trade fee CPM floor ($ / $1M). Compare to live feeCPM, not allInCPM. */
  estimatedCPM: z.number(),
  /** Explicit alias of estimatedCPM — fee-only estimate. */
  estimatedFeeCPM: z.number(),
  turnoverPerHour: z.number(), // x capital
});
export type EstimateOutput = z.infer<typeof EstimateOutputSchema>;

export const MetricsSchema = z.object({
  volume: z.number(),
  feesTotal: z.number(),
  feeCPM: z.number(),
  allInCPM: z.number(),
  realizedCPM: z.number(), // alias of feeCPM
  netCPM: z.number(), // alias of allInCPM
  unrealizedPnl: z.number(),
  realizedPnl: z.number(),
  makerFraction: z.number(),
  churnRate: z.number(),
  openOrders: z.number(),
  inventoryImbalancePct: z.number(),
});
export type Metrics = z.infer<typeof MetricsSchema>;

export const VenueDescriptorSchema = z.object({
  kind: z.string(),
  label: z.string(),
  auth: z.enum(["none", "apiKey", "wallet"]),
  supported: z.boolean(),
  live: z.boolean(),
  note: z.string().optional(),
});
export type VenueDescriptor = z.infer<typeof VenueDescriptorSchema>;

// ===== Session run history =====

export const RunEndReasonSchema = z.enum([
  "user_stop",
  "kill",
  "risk-halt",
  "disconnect",
  "error",
  "other",
]);
export type RunEndReason = z.infer<typeof RunEndReasonSchema>;

export const RunRecordSchema = z.object({
  id: z.string(),
  startedAt: z.number(),
  endedAt: z.number().optional(),
  venue: z.string(),
  market: z.string(),
  mode: ExecutionMode,
  bias: DirectionalBias,
  capital: z.number(),
  leverage: z.number(),
  config: BotConfigSchema,
  reason: RunEndReasonSchema.optional(),
  volume: z.number().optional(),
  fees: z.number().optional(),
  realizedPnl: z.number().optional(),
  unrealizedPnlAtEnd: z.number().optional(),
  /** Closed-session total PnL (realized + residual unrealized after flatten). */
  totalPnl: z.number().optional(),
  /** True when kill+flatten verified flat before recording the run. */
  flatAtEnd: z.boolean().optional(),
  feeCPM: z.number().optional(),
  allInCPM: z.number().optional(),
  makerFraction: z.number().optional(),
  durationSec: z.number().optional(),
  maxInventoryPct: z.number().optional(),
});
export type RunRecord = z.infer<typeof RunRecordSchema>;

// ===== Pair Scout (selection / analytics; not MM quoting) =====

export const ScoutComponentIdSchema = z.enum([
  "volume",
  "spread",
  "depth",
  "imbalance",
  "volatility",
  "tradeIntensity",
  "funding",
  "tradability",
  "thinBookRisk",
  "adverseJump",
]);
export type ScoutComponentId = z.infer<typeof ScoutComponentIdSchema>;

export const ScoutScoreComponentSchema = z.object({
  id: ScoutComponentIdSchema,
  label: z.string(),
  weight: z.number(),
  /** 0–100 contribution before weight; null if unavailable. */
  raw: z.number().nullable(),
  /** Weighted points toward the 0–100 total (0 if unavailable / skipped). */
  points: z.number(),
  available: z.boolean(),
  detail: z.string().optional(),
});
export type ScoutScoreComponent = z.infer<typeof ScoutScoreComponentSchema>;

export const ScoutCandidateSchema = z.object({
  market: z.string(),
  displayName: z.string().optional(),
  category: z.string().optional(),
  rank: z.number().int().positive(),
  score: z.number().min(0).max(100),
  components: z.array(ScoutScoreComponentSchema),
  /** Raw observed metrics for UI tooltips / debug. */
  metrics: z.record(z.union([z.number(), z.string(), z.boolean(), z.null()])),
  warnings: z.array(z.string()).default([]),
});
export type ScoutCandidate = z.infer<typeof ScoutCandidateSchema>;

export const ScoutRunStatusSchema = z.enum([
  "idle",
  "running",
  "done",
  "error",
]);
export type ScoutRunStatus = z.infer<typeof ScoutRunStatusSchema>;

export const ScoutProgressSchema = z.object({
  status: ScoutRunStatusSchema,
  runId: z.string().optional(),
  phase: z.string().optional(),
  scanned: z.number().int().nonnegative().optional(),
  total: z.number().int().nonnegative().optional(),
  message: z.string().optional(),
  startedAt: z.number().optional(),
  finishedAt: z.number().optional(),
  error: z.string().optional(),
});
export type ScoutProgress = z.infer<typeof ScoutProgressSchema>;

export const ScoutResultSchema = z.object({
  runId: z.string(),
  venue: z.string(),
  startedAt: z.number(),
  finishedAt: z.number(),
  topN: z.number().int(),
  candidates: z.array(ScoutCandidateSchema),
  weightsNote: z.string(),
  degraded: z.array(z.string()).default([]),
});
export type ScoutResult = z.infer<typeof ScoutResultSchema>;

export const ScoutRunBodySchema = z.object({
  topN: z.number().int().min(3).max(25).optional(),
  /** Force refresh past TTL cache. */
  force: z.boolean().optional(),
});
export type ScoutRunBody = z.infer<typeof ScoutRunBodySchema>;

export const ScoutFeaturesSchema = z.object({
  market: z.string(),
  displayName: z.string().optional(),
  category: z.string().optional(),
  volume24hNotional: z.number().nullable(),
  spreadBps: z.number().nullable(),
  depthNearMidUsd: z.number().nullable(),
  imbalance: z.number().nullable(),
  volFraction: z.number().nullable(),
  tradesPerMin: z.number().nullable(),
  absFunding: z.number().nullable(),
  minOrderNotional: z.number().nullable(),
  tickFraction: z.number().nullable(),
  adverseJumpFraction: z.number().nullable(),
});
export type ScoutFeatures = z.infer<typeof ScoutFeaturesSchema>;



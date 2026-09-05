import type {
  Market,
  Position,
  Fill,
  BookUpdate,
  OpenOrder,
  OrderSide,
} from "@charmonium/shared";

/** Conservative defaults when GET /v1/feetiers is unavailable (Base tier was 0/2.25 bps live). */
export const DEFAULT_MAKER_FEE_BPS = 0;
export const DEFAULT_TAKER_FEE_BPS = 2.25;

export interface RawMarketInfo {
  marketDisplayName: string;
  fullAssetName?: string;
  marketId: number;
  status: string;
  baseAsset?: string;
  quoteAsset?: string;
  tickSize: string;
  stepSize: string;
  category?: string;
  type?: string;
  initialMarginFraction?: string;
  fundingRate?: string;
  markPrice?: string;
  oraclePrice?: string;
  isOutsideRth?: boolean | null;
}

export interface RawFeeTier {
  tiers?: Array<{
    level: number;
    name: string;
    maker_fee_ppm: number;
    taker_fee_ppm: number;
  }>;
}

export interface RawPosition {
  address?: string;
  accountIndex?: number;
  marketId?: number;
  marketDisplayName: string;
  side?: string;
  size: string;
  averageEntryPrice: string;
  leverage?: string | number;
  unrealizedPnl?: string;
  markPx?: string;
  liquidationPrice?: string;
}

export interface RawFill {
  fillId?: string;
  id?: string;
  orderId: string;
  marketDisplayName?: string;
  market?: string;
  marketId?: number;
  side: string;
  price: string;
  size?: string;
  quantity?: string;
  fee?: string;
  feeAmount?: string;
  isMaker?: boolean;
  liquidity?: string;
  createdAt?: number | string;
  timestamp?: number | string;
  pnl?: string;
}

export interface RawOpenOrder {
  orderId?: string;
  id?: string;
  clientId?: string;
  clientOrderId?: string;
  marketDisplayName?: string;
  market?: string;
  marketId?: number;
  side?: string;
  orderSide?: string;
  price?: string;
  size?: string;
  quantity?: string;
  remainingSize?: string;
  filledSize?: string;
  status?: string;
  timeInForce?: string;
  reduceOnly?: boolean;
  createdAt?: number | string;
}

export interface RawBookContents {
  bids?: [string, string][];
  asks?: [string, string][];
  timestamp?: number;
  lastSequenceId?: number;
}

/** ppm → bps: 200 ppm = 2 bps. */
export function ppmToBps(ppm: number): number {
  return Math.round((ppm / 100) * 1e4) / 1e4;
}

export function feeBpsFromTiers(tiers: RawFeeTier | undefined): {
  makerFeeBps: number;
  takerFeeBps: number;
} {
  const base = tiers?.tiers?.find((t) => t.level === 0) ?? tiers?.tiers?.[0];
  if (!base) {
    return {
      makerFeeBps: DEFAULT_MAKER_FEE_BPS,
      takerFeeBps: DEFAULT_TAKER_FEE_BPS,
    };
  }
  return {
    makerFeeBps: ppmToBps(base.maker_fee_ppm),
    takerFeeBps: ppmToBps(base.taker_fee_ppm),
  };
}

export function maxLeverageFromImf(imf: string | undefined): number {
  const f = Number(imf);
  if (!Number.isFinite(f) || f <= 0) return 20;
  return Math.max(1, Math.floor(1 / f + 1e-9));
}

export function normalizeMarket(
  m: RawMarketInfo,
  fees: { makerFeeBps: number; takerFeeBps: number },
): Market {
  return {
    symbol: m.marketDisplayName,
    displayName: m.fullAssetName ?? m.marketDisplayName,
    category: m.category,
    baseIncrement: m.stepSize,
    quoteIncrement: m.tickSize,
    maxLeverage: maxLeverageFromImf(m.initialMarginFraction),
    makerFeeBps: fees.makerFeeBps,
    takerFeeBps: fees.takerFeeBps,
    isClosed: m.status !== "ONLINE",
    fundingRate: m.fundingRate ? Number(m.fundingRate) : undefined,
  };
}

export function normalizePosition(p: RawPosition): Position {
  let size = p.size;
  // Docs: size is already signed; if unsigned + side SHORT, flip.
  if (p.side === "SHORT" && Number(size) > 0) size = String(-Number(size));
  if (p.side === "LONG" && Number(size) < 0) size = String(Math.abs(Number(size)));
  return {
    market: p.marketDisplayName,
    size,
    entryPrice: p.averageEntryPrice,
    markPrice: p.markPx ?? "0",
    unrealizedPnl: p.unrealizedPnl ?? "0",
    leverage: Number(p.leverage) || 1,
    liquidationPrice: p.liquidationPrice,
  };
}

function mapSide(side: string | undefined): OrderSide {
  const s = (side ?? "buy").toLowerCase();
  if (s === "sell" || s === "short") return "sell";
  return "buy";
}

export function normalizeFill(f: RawFill): Fill {
  const ts = f.createdAt ?? f.timestamp;
  const isMaker =
    f.isMaker ??
    (typeof f.liquidity === "string"
      ? f.liquidity.toUpperCase() === "MAKER"
      : true);
  return {
    fillId: String(f.fillId ?? f.id ?? ""),
    orderId: f.orderId,
    market: f.marketDisplayName ?? f.market ?? "",
    side: mapSide(f.side),
    price: f.price,
    size: f.size ?? f.quantity ?? "0",
    fee: f.fee ?? f.feeAmount ?? "0",
    isMaker: Boolean(isMaker),
    timestamp: ts !== undefined ? Number(ts) / (Number(ts) > 1e15 ? 1000 : 1) : Date.now(),
    // createdAt is µs on Arcus — convert to ms when clearly µs/ns
    pnl: f.pnl,
  };
}

function toMs(ts: number | string | undefined): number | undefined {
  if (ts === undefined) return undefined;
  const n = Number(ts);
  if (!Number.isFinite(n)) return undefined;
  if (n > 1e16) return Math.floor(n / 1e6); // ns → ms
  if (n > 1e14) return Math.floor(n / 1e3); // µs → ms
  return n;
}

/** Prefer remaining/live size fields Arcus actually sends on open orders. */
function openOrderSize(o: RawOpenOrder): string {
  for (const v of [o.remainingSize, o.quantity, o.size]) {
    if (v !== undefined && v !== null && String(v) !== "") return String(v);
  }
  return "0";
}

export function normalizeOpenOrder(o: RawOpenOrder): OpenOrder {
  const status = (o.status ?? "OPEN").toLowerCase();
  return {
    orderId: o.orderId ?? o.id ?? "",
    clientOrderId: o.clientId ?? o.clientOrderId,
    market: o.marketDisplayName ?? o.market ?? "",
    side: mapSide(o.side ?? o.orderSide),
    price: o.price ?? "0",
    size: openOrderSize(o),
    filledSize: o.filledSize,
    status:
      status === "open" || status === "partially_filled" || status === "pending"
        ? status === "partially_filled"
          ? "partiallyFilled"
          : status
        : status,
    postOnly: (o.timeInForce ?? "").toUpperCase() === "ALO",
    reduceOnly: o.reduceOnly,
    createdAt: toMs(o.createdAt),
  };
}

export function normalizeBook(
  market: string,
  contents: RawBookContents,
): BookUpdate {
  return {
    market,
    bids: contents.bids ?? [],
    asks: contents.asks ?? [],
    timestamp: contents.timestamp
      ? toMs(contents.timestamp) ?? Date.now()
      : Date.now(),
  };
}

export function normalizeFillTimestamp(ts: number): number {
  return toMs(ts) ?? ts;
}

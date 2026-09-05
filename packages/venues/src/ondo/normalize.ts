import type {
  Market,
  Position,
  Fill,
  BookUpdate,
  OrderSide,
  OpenOrder,
} from "@charmonium/shared";
import { leverageCapFor } from "./markets.ts";

/** Raw shapes from the Ondo REST/WS specs (only fields we consume). */

export interface RawContract {
  market: string;
  bid?: string;
  ask?: string;
  makerFee?: string; // fraction, e.g. "0.0001" for 1bp — VERIFY unit on sandbox
  takerFee?: string;
  isClosed?: boolean;
  disabled?: boolean;
}

export interface RawTradingPair {
  market: string;
  baseIncrement: string;
  quoteIncrement: string;
  longName?: string;
  displayName?: string;
  tags?: string[];
  makerFee?: string; // fraction, e.g. "0.00015" = 1.5bp
  takerFee?: string;
  defaultLeverage?: string;
  marginInfo?: { maxLeverage?: string; positionBracketUsd?: string }[];
}

export interface RawPosition {
  market: string;
  direction?: string; // "long" | "short"
  netQuantity: string;
  averageEntryPrice: string;
  markPrice: string;
  unrealizedPnl: string;
  leverage: string;
  liquidationPrice?: string;
}

export interface RawFill {
  id: string;
  orderId: string;
  market: string;
  side: string;
  price: string;
  size: string;
  fee: string;
  isMaker: boolean;
  time: string; // ms as string
  pnl?: string;
}

export interface RawBookSnapshot {
  market: string;
  bids: [string, string][];
  asks: [string, string][];
  time?: string;
}

export interface RawOpenOrder {
  orderId?: string;
  id?: string;
  clientOrderId?: string;
  market: string;
  side: string; // "buy" | "sell"
  price?: string;
  limitPrice?: string;
  size?: string;
  quantity?: string;
  filledSize?: string;
  filledQuantity?: string;
  status?: string;
  postOnly?: boolean;
  reduceOnly?: boolean;
  createdAt?: string | number;
  time?: string;
}

/**
 * Convert a fee expressed as a fraction ("0.0001") to basis points (1).
 * If the value already looks like bps (>= 1), passes through. This tolerance
 * exists because the fee unit is UNVERIFIED against the live API.
 */
export function feeToBps(raw: string | undefined, fallbackBps: number): number {
  if (raw === undefined || raw === "") return fallbackBps;
  const n = Number(raw);
  if (Number.isNaN(n)) return fallbackBps;
  // fraction (0.0001 = 1bp) vs already-bps heuristic. Round to 4 decimals to
  // shed float noise (0.00015 * 10000 = 1.4999999999999998 → 1.5).
  const bps = n < 0.1 ? n * 10_000 : n;
  return Math.round(bps * 1e4) / 1e4;
}

/**
 * Build a Market from /v1/markets (authoritative for increments, fees, leverage)
 * merged with /v1/perps/contracts (live bid/ask, isClosed).
 *
 * Live /v1/markets carries makerFee/takerFee (fractions) and marginInfo[].maxLeverage
 * per pair, so we prefer those over the hardcoded docs table (which is now only a
 * last-resort fallback). Live fees observed 2026-08-03: 1.5bp maker / 3.5bp taker.
 */
export function normalizeMarket(
  pair: RawTradingPair,
  contract: RawContract | undefined,
): Market {
  const liveMaxLev = Number(pair.marginInfo?.[0]?.maxLeverage);
  return {
    symbol: pair.market,
    displayName: pair.longName ?? pair.displayName ?? pair.market,
    category: pair.tags?.[0],
    baseIncrement: pair.baseIncrement,
    quoteIncrement: pair.quoteIncrement,
    maxLeverage:
      Number.isFinite(liveMaxLev) && liveMaxLev > 0
        ? liveMaxLev
        : leverageCapFor(pair.market),
    makerFeeBps: feeToBps(pair.makerFee ?? contract?.makerFee, 1.5),
    takerFeeBps: feeToBps(pair.takerFee ?? contract?.takerFee, 3.5),
    isClosed: contract?.isClosed ?? contract?.disabled ?? false,
  };
}

function signedQty(direction: string | undefined, netQuantity: string): string {
  const n = Number(netQuantity);
  if (direction === "short" && n > 0) return String(-n);
  return netQuantity;
}

export function normalizePosition(p: RawPosition): Position {
  return {
    market: p.market,
    size: signedQty(p.direction, p.netQuantity),
    entryPrice: p.averageEntryPrice,
    markPrice: p.markPrice,
    unrealizedPnl: p.unrealizedPnl,
    leverage: Number(p.leverage) || 1,
    liquidationPrice: p.liquidationPrice,
  };
}

export function normalizeFill(f: RawFill): Fill {
  return {
    fillId: f.id,
    orderId: f.orderId,
    market: f.market,
    side: (f.side as OrderSide) ?? "buy",
    price: f.price,
    size: f.size,
    fee: f.fee,
    isMaker: Boolean(f.isMaker),
    timestamp: Number(f.time) || Date.now(),
    pnl: f.pnl,
  };
}

export function normalizeOpenOrder(o: RawOpenOrder): OpenOrder {
  const created = o.createdAt ?? o.time;
  return {
    orderId: o.orderId ?? o.id ?? "",
    clientOrderId: o.clientOrderId,
    market: o.market,
    side: (o.side as OrderSide) ?? "buy",
    price: o.price ?? o.limitPrice ?? "0",
    size: o.size ?? o.quantity ?? "0",
    filledSize: o.filledSize ?? o.filledQuantity,
    status: o.status ?? "open",
    postOnly: o.postOnly,
    reduceOnly: o.reduceOnly,
    createdAt: created !== undefined ? Number(created) || undefined : undefined,
  };
}

export function normalizeBook(b: RawBookSnapshot): BookUpdate {
  return {
    market: b.market,
    bids: b.bids ?? [],
    asks: b.asks ?? [],
    timestamp: b.time ? Number(b.time) : Date.now(),
  };
}

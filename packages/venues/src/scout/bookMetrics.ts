export interface BookLevels {
  bids: [string, string][]; // [price, size] desc
  asks: [string, string][]; // asc
}

export interface BookHealth {
  mid: number;
  spreadBps: number;
  depthNearMidUsd: number;
  imbalance: number;
}

/** Pure book health from an L2 snapshot. */
/** Default ±10 bps band — keep in sync with SCOUT_TARGETS.depthBandBps in core. */
export const DEFAULT_DEPTH_BAND_BPS = 10;

export function measureBookHealth(book: BookLevels, bandBps = DEFAULT_DEPTH_BAND_BPS): BookHealth | null {
  const bid = Number(book.bids[0]?.[0]);
  const ask = Number(book.asks[0]?.[0]);
  if (!(bid > 0) || !(ask > 0) || ask < bid) return null;
  const mid = (bid + ask) / 2;
  const spreadBps = ((ask - bid) / mid) * 1e4;
  const band = mid * (bandBps / 1e4);
  let bidDepth = 0;
  let askDepth = 0;
  for (const [p, s] of book.bids) {
    const price = Number(p);
    const size = Number(s);
    if (!(price > 0) || !(size > 0)) continue;
    if (mid - price > band) break;
    bidDepth += price * size;
  }
  for (const [p, s] of book.asks) {
    const price = Number(p);
    const size = Number(s);
    if (!(price > 0) || !(size > 0)) continue;
    if (price - mid > band) break;
    askDepth += price * size;
  }
  const sum = bidDepth + askDepth;
  const imbalance = sum > 0 ? (bidDepth - askDepth) / sum : 0;
  return {
    mid,
    spreadBps: Math.round(spreadBps * 100) / 100,
    depthNearMidUsd: Math.round((bidDepth + askDepth) * 100) / 100,
    imbalance: Math.round(imbalance * 1000) / 1000,
  };
}

/** Max |Δmid|/mid across consecutive trade prices. */
export function adverseJumpFromTrades(
  prices: number[],
): number | null {
  if (prices.length < 2) return null;
  let maxJ = 0;
  for (let i = 1; i < prices.length; i++) {
    const a = prices[i - 1]!;
    const b = prices[i]!;
    if (!(a > 0) || !(b > 0)) continue;
    const j = Math.abs(b - a) / a;
    if (j > maxJ) maxJ = j;
  }
  return maxJ;
}

/** ATR-like / mid from candle highs/lows (simple mean true range). */
export function atrFractionFromCandles(
  candles: Array<{ high: number; low: number; close: number }>,
): number | null {
  if (candles.length < 2) return null;
  let sum = 0;
  let n = 0;
  for (let i = 1; i < candles.length; i++) {
    const c = candles[i]!;
    const prev = candles[i - 1]!;
    const tr = Math.max(
      c.high - c.low,
      Math.abs(c.high - prev.close),
      Math.abs(c.low - prev.close),
    );
    sum += tr;
    n++;
  }
  const lastClose = candles[candles.length - 1]!.close;
  if (!(lastClose > 0) || n === 0) return null;
  return (sum / n) / lastClose;
}

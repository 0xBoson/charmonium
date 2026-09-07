/**
 * Pair Scout heuristic weights (Charmonium 1.3.0).
 *
 * Selection / analytics only — does NOT change AS–Guéant / MM quoting knobs.
 * Sum of weights = 100. When a component is unavailable, its weight is
 * redistributed proportionally across available components so totals stay 0–100.
 *
 * Rationale (desk heuristics, not fitted):
 * - Volume dominates opportunity set (flow to make against).
 * - Spread + near-mid depth gate whether passive quotes can rest profitably.
 * - Moderate realized vol / ATR is preferred over dead or chaotic books.
 * - Trade intensity proxies fill opportunity; extreme funding / thin books /
 *   adverse mid jumps are soft penalties for MM risk.
 */

export const SCOUT_WEIGHTS = {
  volume: 22,
  spread: 14,
  depth: 14,
  imbalance: 6,
  volatility: 12,
  tradeIntensity: 10,
  funding: 6,
  tradability: 6,
  thinBookRisk: 5,
  adverseJump: 5,
} as const;

export type ScoutWeightKey = keyof typeof SCOUT_WEIGHTS;

export const SCOUT_WEIGHT_SUM = (
  Object.values(SCOUT_WEIGHTS) as number[]
).reduce((a, b) => a + b, 0);

/** Soft targets used by the scorer (documented for operators). */
export const SCOUT_TARGETS = {
  /** Ideal half-spread for fee≈0 maker MM (bps). Tighter → higher score. */
  idealSpreadBps: 1.5,
  /** Spreads wider than this collapse to ~0 spread score. */
  badSpreadBps: 25,
  /** Depth (USD notional) within ±DEPTH_BAND_BPS of mid for full depth score. */
  goodDepthUsd: 50_000,
  /** Band around mid used when measuring depth (bps). */
  depthBandBps: 10,
  /** |bidDepth-askDepth|/(sum) above this → imbalance penalty starts. */
  imbalanceSoft: 0.25,
  imbalanceHard: 0.75,
  /** 24h range / mid (fraction) sweet spot for MM. */
  volSweetLow: 0.015,
  volSweetHigh: 0.06,
  volDead: 0.005,
  volChaos: 0.18,
  /** Trades per minute for full intensity score. */
  goodTradesPerMin: 8,
  /** Min order notional (USD) considered freely tradable at desk size. */
  easyMinNotional: 25,
  /** |funding| (fraction per period) before funding score decays. */
  fundingSoft: 0.00005,
  fundingHard: 0.0005,
  /** Jump: max |Δmid|/mid across recent trades (fraction). */
  jumpSoft: 0.0003,
  jumpHard: 0.002,
  /** Near-mid depth below this USD → thin-book risk. */
  thinDepthUsd: 5_000,
} as const;

export const SCOUT_WEIGHTS_NOTE =
  "Weights (sum 100): volume 22, spread 14, depth 14, imbalance 6, " +
  "volatility 12, tradeIntensity 10, funding 6, tradability 6, " +
  "thinBookRisk 5, adverseJump 5. Missing components redistribute. " +
  "See packages/core/src/scoutWeights.ts + updates/1.3.0.md.";

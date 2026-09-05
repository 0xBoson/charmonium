import type {
  Market,
  ReferencePriceMode,
  BookUpdate,
} from "@charmonium/shared";
import { PER_LEVEL_FRACTION } from "./estimator.ts";
import type { ModeParams, BiasParams } from "./params.ts";
import type { InventoryState } from "./inventory.ts";
import { inventorySkew } from "./inventory.ts";
import type { DesiredQuote } from "./reconcile.ts";

/**
 * The quoter: given a reference price and the run's config, produce the ladder
 * of passive two-sided quotes we want resting. This is the heart of the market
 * maker — genuinely two-sided (equal levels each side), skewed by bias and by
 * live inventory, and always priced strictly inside a passive band so postOnly
 * never crosses.
 *
 * Spacing is fee/tick-aware:
 *  - makerFeeBps ≈ 0 (e.g. Arcus): innermost = mode.innerTicks from mid,
 *    ladder steps = mode.stepTicks — NOT multi-bps Ondo-era floors.
 *  - material maker fees: half-spread ≥ max(1 tick, makerFee + small edge).
 *  - Advanced spreadBps override: convert bps → ticks, still fee-floored.
 */

export interface QuoteInput {
  reference: number;
  market: Market;
  mode: ModeParams;
  bias: BiasParams;
  deployedNotional: number;
  inventory: InventoryState;
  referenceMode: ReferencePriceMode;
  /** Top-of-book bid when available (from BookUpdate) — postOnly clamp. */
  bestBid?: number;
  /** Top-of-book ask when available (from BookUpdate) — postOnly clamp. */
  bestAsk?: number;
}

/** Maker fee near zero → tick-competitive quoting (Arcus maker = 0). */
const FEE_NEAR_ZERO_BPS = 0.05;
/** Extra ticks of edge on top of maker fee when fees are material. */
const FEE_EDGE_TICKS = 1;

/**
 * Resolve per-level tick offsets from mid for the current mode + venue fees.
 * Exported for unit tests / diagnostics.
 */
export function resolveLevelTickOffsets(
  mode: ModeParams,
  market: Market,
  reference: number,
): number[] {
  const tick = Number(market.quoteIncrement) || 0.01;
  const makerFeeBps = market.makerFeeBps ?? 0;
  const feeFloorTicks = Math.max(
    1,
    Math.ceil(((Math.max(0, makerFeeBps) / 10_000) * reference) / tick) +
      (makerFeeBps > FEE_NEAR_ZERO_BPS ? FEE_EDGE_TICKS : 0),
  );

  let inner: number;
  let step: number;

  if (mode.spreadBps !== undefined && mode.spreadBps > 0) {
    // Advanced bps override → ticks, still never tighter than the fee floor.
    inner = Math.max(
      feeFloorTicks,
      Math.max(1, Math.round(((mode.spreadBps / 10_000) * reference) / tick)),
    );
    if (mode.levelStepBps !== undefined && mode.levelStepBps > 0) {
      step = Math.max(1, Math.round(((mode.levelStepBps / 10_000) * reference) / tick));
    } else {
      step = Math.max(1, mode.stepTicks);
    }
  } else if (makerFeeBps <= FEE_NEAR_ZERO_BPS) {
    // Fee-free / near-free venues: pure tick ladder from mode presets.
    inner = Math.max(1, mode.innerTicks);
    step = Math.max(1, mode.stepTicks);
  } else {
    // Material fees: stay maker-profitable, scale mode aggressiveness on top.
    inner = Math.max(feeFloorTicks, mode.innerTicks);
    step = Math.max(1, mode.stepTicks);
  }

  const offsets: number[] = [];
  for (let i = 0; i < mode.levels; i++) {
    offsets.push(inner + i * step);
  }
  return offsets;
}

export function computeQuotes(input: QuoteInput): DesiredQuote[] {
  const {
    reference,
    market,
    mode,
    bias,
    deployedNotional,
    inventory,
    bestBid,
    bestAsk,
  } = input;
  if (!(reference > 0) || !(deployedNotional > 0)) return [];

  const tick = Number(market.quoteIncrement) || 0.01;
  const baseInc = Number(market.baseIncrement) || 0.0001;
  const perLevelNotional = deployedNotional * PER_LEVEL_FRACTION;

  // Bias skew on quoted size, then inventory lean toward target.
  const leaned = inventorySkew(
    { bid: bias.buySkew, ask: bias.sellSkew },
    inventory,
  );

  const tickOffsets = resolveLevelTickOffsets(mode, market, reference);
  const quotes: DesiredQuote[] = [];

  for (let i = 0; i < tickOffsets.length; i++) {
    const ticksFromMid = tickOffsets[i]!;

    if (inventory.suppress !== "buy") {
      let price = roundDown(reference - ticksFromMid * tick, tick);
      price = clampBid(price, reference, tick, bestBid, bestAsk);
      const size = floorTo((perLevelNotional * leaned.bid) / price, baseInc);
      if (price > 0 && size >= baseInc) quotes.push({ side: "buy", price, size });
    }
    if (inventory.suppress !== "sell") {
      let price = roundUp(reference + ticksFromMid * tick, tick);
      price = clampAsk(price, reference, tick, bestBid, bestAsk);
      const size = floorTo((perLevelNotional * leaned.ask) / price, baseInc);
      if (price > 0 && size >= baseInc) quotes.push({ side: "sell", price, size });
    }
  }
  return quotes;
}

/**
 * postOnly-safe bid: never at/through mid, never crosses the ask.
 * Prefers joining/improving touch without crossing (bid < bestAsk).
 */
function clampBid(
  desired: number,
  reference: number,
  tick: number,
  bestBid: number | undefined,
  bestAsk: number | undefined,
): number {
  let price = desired;
  // Always at least 1 tick below mid.
  price = Math.min(price, roundDown(reference - tick, tick));
  // Never cross the ask (improve touch is OK if still below bestAsk).
  if (bestAsk !== undefined && Number.isFinite(bestAsk)) {
    price = Math.min(price, roundDown(bestAsk - tick, tick));
  }
  // Prefer not to cross above bestBid into an empty gap that still risks
  // rejection on some venues — joining bestBid is always safe.
  // Allow improve only when desired ≤ bestBid or bestBid unknown.
  // (Improving: desired > bestBid is OK if we already clamped vs bestAsk.)
  void bestBid; // reserved for future join-only mode; improve-without-cross is preferred
  return price;
}

/**
 * postOnly-safe ask: never at/through mid, never crosses the bid.
 */
function clampAsk(
  desired: number,
  reference: number,
  tick: number,
  bestBid: number | undefined,
  bestAsk: number | undefined,
): number {
  let price = desired;
  price = Math.max(price, roundUp(reference + tick, tick));
  if (bestBid !== undefined && Number.isFinite(bestBid)) {
    price = Math.max(price, roundUp(bestBid + tick, tick));
  }
  void bestAsk;
  return price;
}

/**
 * Reference price from the live book. `mid` is the neutral default. `grid` and
 * `blend` are post-V1 (the UI exposes no selector yet) and fall back to mid.
 */
export function referencePrice(
  book: BookUpdate,
  mode: ReferencePriceMode,
): number | undefined {
  const bid = book.bids[0] ? Number(book.bids[0][0]) : undefined;
  const ask = book.asks[0] ? Number(book.asks[0][0]) : undefined;
  const bidSz = book.bids[0] ? Number(book.bids[0][1]) : 0;
  const askSz = book.asks[0] ? Number(book.asks[0][1]) : 0;
  if (bid === undefined && ask === undefined) return undefined;
  if (bid === undefined || ask === undefined) return bid ?? ask;
  if (mode === "microprice" && bidSz + askSz > 0) {
    // Size-weighted microprice: pulls toward the heavier side.
    return (ask * bidSz + bid * askSz) / (bidSz + askSz);
  }
  // grid/blend fall back to mid for MVP
  return (bid + ask) / 2;
}

/** Top of book helpers for the engine. */
export function topOfBook(book: BookUpdate): {
  bestBid?: number;
  bestAsk?: number;
} {
  const bestBid = book.bids[0] ? Number(book.bids[0][0]) : undefined;
  const bestAsk = book.asks[0] ? Number(book.asks[0][0]) : undefined;
  return {
    bestBid: bestBid !== undefined && Number.isFinite(bestBid) ? bestBid : undefined,
    bestAsk: bestAsk !== undefined && Number.isFinite(bestAsk) ? bestAsk : undefined,
  };
}

/** Decimal places implied by a tick/step stringifiable number (e.g. 0.1 → 1). */
function stepDecimals(step: number): number {
  if (!(step > 0)) return 0;
  const s = step.toFixed(12).replace(/0+$/, "").replace(/\.$/, "");
  const dot = s.indexOf(".");
  return dot < 0 ? 0 : s.length - dot - 1;
}

function roundDown(value: number, step: number): number {
  if (step <= 0) return value;
  const d = stepDecimals(step);
  const factor = 10 ** d;
  const stepI = Math.round(step * factor);
  const valueI = Math.floor(value * factor + 1e-8);
  return (Math.floor(valueI / stepI) * stepI) / factor;
}

function roundUp(value: number, step: number): number {
  if (step <= 0) return value;
  const d = stepDecimals(step);
  const factor = 10 ** d;
  const stepI = Math.round(step * factor);
  const valueI = Math.ceil(value * factor - 1e-8);
  return (Math.ceil(valueI / stepI) * stepI) / factor;
}

function floorTo(value: number, step: number): number {
  return roundDown(value, step);
}

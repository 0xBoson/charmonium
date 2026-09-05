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
 */

export interface QuoteInput {
  reference: number;
  market: Market;
  mode: ModeParams;
  bias: BiasParams;
  deployedNotional: number;
  inventory: InventoryState;
  referenceMode: ReferencePriceMode;
}

export function computeQuotes(input: QuoteInput): DesiredQuote[] {
  const { reference, market, mode, bias, deployedNotional, inventory } = input;
  if (!(reference > 0) || !(deployedNotional > 0)) return [];

  const tick = Number(market.quoteIncrement) || 0.01;
  const baseInc = Number(market.baseIncrement) || 0.0001;
  const perLevelNotional = deployedNotional * PER_LEVEL_FRACTION;

  // Bias skew on quoted size, then inventory lean toward target.
  const leaned = inventorySkew(
    { bid: bias.buySkew, ask: bias.sellSkew },
    inventory,
  );

  const quotes: DesiredQuote[] = [];
  for (let i = 0; i < mode.levels; i++) {
    const offsetBps = mode.spreadBps + i * mode.levelStepBps;
    const frac = offsetBps / 10_000;

    if (inventory.suppress !== "buy") {
      const rawBid = reference * (1 - frac);
      const price = roundDown(rawBid, tick); // stay passive on the bid
      const size = floorTo((perLevelNotional * leaned.bid) / price, baseInc);
      if (price > 0 && size >= baseInc) quotes.push({ side: "buy", price, size });
    }
    if (inventory.suppress !== "sell") {
      const rawAsk = reference * (1 + frac);
      const price = roundUp(rawAsk, tick); // stay passive on the ask
      const size = floorTo((perLevelNotional * leaned.ask) / price, baseInc);
      if (price > 0 && size >= baseInc) quotes.push({ side: "sell", price, size });
    }
  }
  return quotes;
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

function roundDown(value: number, step: number): number {
  if (step <= 0) return value;
  return Math.floor(value / step) * step;
}

function roundUp(value: number, step: number): number {
  if (step <= 0) return value;
  return Math.ceil(value / step) * step;
}

function floorTo(value: number, step: number): number {
  if (step <= 0) return value;
  return Math.floor(value / step) * step;
}

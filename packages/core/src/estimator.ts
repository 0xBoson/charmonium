import type { EstimateInput, EstimateOutput } from "@charmonium/shared";
import { MODE_PARAMS } from "./params.ts";

/**
 * Estimate expected volume and CPM from capital + config. Pure function; drives
 * the live readout in the setup card as the user edits capital / mode / leverage.
 *
 * Model
 * -----
 * Deployed notional = capital * leverage.
 * Each refresh cycle we have `levels` resting orders per side; a fraction
 * (targetFillProb) fills, each fill turning over ~one level of size. We express
 * per-cycle turnover as a fraction of deployed notional, then scale by cycles/hour.
 *
 *   cyclesPerHour   = 3_600_000 / refreshMs
 *   turnoverPerCycle= targetFillProb * levels * perLevelFraction   (both sides)
 *   turnoverPerHour = cyclesPerHour * turnoverPerCycle
 *   expectedVolume  = deployedNotional * turnoverPerHour * durationHours   (the mid)
 *
 * Confidence band (Arbital shows a range, not a point). Two sources of spread:
 * fixed model/market uncertainty (BASE_BAND) plus fill-count sampling error that
 * shrinks as more fills accumulate over the horizon — real MM statistics, where a
 * longer run estimates its own throughput more tightly.
 *
 *   totalFills = cyclesPerHour * durationHours * levels * 2 * targetFillProb
 *   band       = sqrt(BASE_BAND^2 + 1 / max(1, totalFills))
 *   low/high   = expected * (1 -/+ band)   (low floored at 0)
 *
 * CPM (cost per $1M): assume mostly-maker execution with a small taker leakage.
 *   perSideCostBps  = makerFeeBps*(1-takerLeak) + takerFeeBps*takerLeak
 *   both sides trade, so cost per unit volume = perSideCostBps (already per fill)
 *   estimatedCPM    = perSideCostBps * 1e6 / 1e4  = perSideCostBps * 100   ($/1M)
 *
 * NOTE: this is a heuristic for UX guidance, not a PnL guarantee. Real volume
 * depends on live book depth, volatility, and queue position. We deliberately
 * keep the constants conservative and observable so realized numbers can be
 * compared against the estimate during soak testing.
 */

// Fraction of deployed notional represented by one price level's order size.
// With `levels` per side, total resting notional per side ~= levels * this.
// Exported so the live quoter sizes each level identically to the estimate.
export const PER_LEVEL_FRACTION = 0.15;

// Assumed share of volume that ends up crossing as taker (postOnly should keep
// this near zero; we budget a little for reprice races / marketable repricing).
const DEFAULT_TAKER_LEAK = 0.05;

// Irreducible half-width of the projected volume band (fraction of the mid),
// before fill-count sampling error is added in. ~22% gives an Arbital-like range.
const BASE_BAND = 0.22;

export function estimate(
  input: EstimateInput,
  takerLeak: number = DEFAULT_TAKER_LEAK,
): EstimateOutput {
  const mode = MODE_PARAMS[input.mode];
  const deployedNotional = input.capital * input.leverage;

  const cyclesPerHour = 3_600_000 / mode.refreshMs;
  const turnoverPerCycle = mode.targetFillProb * mode.levels * PER_LEVEL_FRACTION;
  const turnoverPerHour = cyclesPerHour * turnoverPerCycle;

  const hours = input.durationHours ?? 24;
  const expectedVolume = deployedNotional * turnoverPerHour * hours;

  // Confidence band — wider for short/sparse runs, tighter as fills accumulate.
  const totalFills =
    cyclesPerHour * hours * mode.levels * 2 * mode.targetFillProb;
  const band = Math.sqrt(BASE_BAND * BASE_BAND + 1 / Math.max(1, totalFills));
  const expectedVolumeLow = expectedVolume * Math.max(0, 1 - band);
  const expectedVolumeHigh = expectedVolume * (1 + band);

  const perSideCostBps =
    input.makerFeeBps * (1 - takerLeak) + input.takerFeeBps * takerLeak;
  const estimatedCPM = perSideCostBps * 100; // $ per $1,000,000

  const feeCpm = round2(estimatedCPM);
  return {
    expectedVolume: round2(expectedVolume),
    expectedVolumeLow: round2(expectedVolumeLow),
    expectedVolumeHigh: round2(expectedVolumeHigh),
    estimatedCPM: feeCpm,
    estimatedFeeCPM: feeCpm,
    turnoverPerHour: round2(turnoverPerHour),
  };
}

/** Estimated fee spend in USDC for a given expected volume at a given CPM. */
export function estimatedFeeSpend(expectedVolume: number, estimatedCPM: number): number {
  return round2((expectedVolume / 1_000_000) * estimatedCPM);
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

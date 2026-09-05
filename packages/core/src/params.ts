import type { BotConfig, ExecutionMode, DirectionalBias } from "@charmonium/shared";

/**
 * Execution mode -> quoting parameters.
 *
 * Modes are execution AGGRESSIVENESS (mirrors Arbital's Aggressive/Normal/Passive
 * and Tread's fill-rate configs). They set how fast we refresh, how tight we quote,
 * how many price levels we ladder, and the target fill probability per cycle.
 *
 * Primary spacing is **tick-based** (fee/tick-aware quoter):
 *  - innerTicks: offset from mid for the innermost level when maker fee ≈ 0
 *  - stepTicks: spacing between ladder levels when maker fee ≈ 0
 *
 * When maker fees are material, the quoter floors offsets at
 * max(1 tick, makerFeeBps + small edge) so we stay maker-profitable.
 * Advanced `spreadBps` on BotConfig forces a bps-based half-spread instead.
 *
 *  - refreshMs: how often the quoter re-evaluates and reprices resting orders.
 *  - levels: number of price levels laddered on each side.
 *  - targetFillProb: heuristic fill likelihood per cycle, drives volume estimate.
 *
 * Tighter + faster refresh => more fills => more volume, but more inventory churn.
 * Passive => fewer fills, lowest CPM, least churn.
 */
export interface ModeParams {
  /** Innermost offset in ticks (fee≈0 path). Aggressive=1, Normal=1, Passive=2. */
  innerTicks: number;
  /** Ladder step in ticks (fee≈0 path). Aggressive=1, Normal=2, Passive=4. */
  stepTicks: number;
  /**
   * Optional Advanced half-spread override in bps. When set (via BotConfig.spreadBps),
   * the quoter converts to ticks (still fee-floored) instead of using innerTicks.
   */
  spreadBps?: number;
  /** Optional step in bps when Advanced spreadBps is set; else stepTicks is used. */
  levelStepBps?: number;
  refreshMs: number;
  levels: number;
  targetFillProb: number; // 0..1 per refresh cycle (heuristic)
}

// `targetFillProb` is read ONLY by the volume estimator (never by the live
// quoter — that sizes off PER_LEVEL_FRACTION), so it's the free knob for
// calibrating the expected-volume readout. Anchored to Arbital: $5 · 5× · 24h on
// Normal projects ~$6.8k–10.7k, and Aggressive lands in the same believable band
// rather than diverging multiples above it.
export const MODE_PARAMS: Record<ExecutionMode, ModeParams> = {
  aggressive: {
    innerTicks: 1,
    stepTicks: 1,
    refreshMs: 2_000,
    levels: 3,
    targetFillProb: 0.02,
  },
  normal: {
    innerTicks: 1,
    stepTicks: 2,
    refreshMs: 5_000,
    levels: 3,
    targetFillProb: 0.045,
  },
  passive: {
    innerTicks: 2,
    stepTicks: 4,
    refreshMs: 12_000,
    levels: 4,
    targetFillProb: 0.05,
  },
};

/**
 * Directional bias -> inventory targeting.
 *
 * Bias changes WHEN each side fills (skewing quote sizes / offsets), building a
 * temporary directional position that mean-reverts to flat over the run. It does
 * NOT change total two-sided volume — buy and sell notional still converge.
 *
 *  - inventoryTargetPct: desired net inventory as % of max inventory cap
 *    (+long, -short, 0 neutral).
 *  - buySkew / sellSkew: multipliers on each side's quoted size to lean the book.
 *  - marginMultiplier: bias raises margin usage (docs: up to ~20% at higher bias).
 */
export interface BiasParams {
  inventoryTargetPct: number; // -100..100
  buySkew: number;
  sellSkew: number;
  marginMultiplier: number;
}

export const BIAS_PARAMS: Record<DirectionalBias, BiasParams> = {
  long: {
    inventoryTargetPct: 40,
    buySkew: 1.25,
    sellSkew: 0.8,
    marginMultiplier: 1.2,
  },
  neutral: {
    inventoryTargetPct: 0,
    buySkew: 1,
    sellSkew: 1,
    marginMultiplier: 1,
  },
  short: {
    inventoryTargetPct: -40,
    buySkew: 0.8,
    sellSkew: 1.25,
    marginMultiplier: 1.2,
  },
};

/** Inventory cap as a fraction of deployed notional before the quoter one-sides. */
export const INVENTORY_CAP_FRACTION = 0.5;

/** Net-exposure imbalance (% of deployed) beyond which we flag "unbalanced". */
export const IMBALANCE_WARN_PCT = 15;

/**
 * Merge mode defaults with optional per-run Advanced overrides from BotConfig.
 * Only defined overrides replace the mode preset — Basic mode leaves them unset.
 * `spreadBps` is optional on the result: unset means tick-competitive quoting.
 */
export function resolveModeParams(config: BotConfig): ModeParams {
  const base = MODE_PARAMS[config.mode];
  return {
    innerTicks: base.innerTicks,
    stepTicks: base.stepTicks,
    spreadBps: config.spreadBps,
    levelStepBps: base.levelStepBps,
    refreshMs: config.refreshMs ?? base.refreshMs,
    levels: config.levels ?? base.levels,
    targetFillProb: base.targetFillProb,
  };
}

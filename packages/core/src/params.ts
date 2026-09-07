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

/** Inventory cap as a fraction of deployed notional (material maker fees). */
export const INVENTORY_CAP_FRACTION = 0.5;

/**
 * Default cap when maker fee ≈ 0 (e.g. Arcus). Guéant-style Q on zero-fee
 * venues; Advanced `inventoryCapFraction` still overrides.
 * (v1.1.2: restore 0.12 → 0.20 — undoes 1.1.1 volume strangling)
 */
export const INVENTORY_CAP_FRACTION_FEE_FREE = 0.20;

/** Maker fee at/below this (bps) uses the fee-free inventory defaults. */
export const FEE_NEAR_ZERO_BPS = 0.05;

/** Net-exposure imbalance (% of deployed) beyond which we flag "unbalanced". */
export const IMBALANCE_WARN_PCT = 15;

/**
 * Cold-start reservation-price skew (ticks at |dev|=1) when σ is not yet
 * estimated. Long → reservation below mid. Once MidVolEstimator is ready,
 * AS reservation (asGueant.ts) replaces this heuristic.
 */
export const INVENTORY_SKEW_TICKS = 5;

/**
 * Default AS absolute risk aversion γ — Guéant (2013) arXiv:1105.3115 example
 * scale (γ ≈ 0.01). Override via BotConfig.asGamma. Not fitted from data.
 */
export const DEFAULT_AS_GAMMA = 0.01;

/**
 * Default / cap for AS finite horizon τ in seconds. Continuous MM prefers
 * Guéant asymptotic for spreads; AS reservation uses τ = min(configured, cap)
 * so finite-T does not blow up.
 */
export const DEFAULT_AS_HORIZON_SEC = 120;

/** |dev| thresholds for exit-side urgency tiers. (v1.1.2: restore 0.25 / 0.50) */
export const URGENCY_JOIN_DEV = 0.25;
export const URGENCY_IMPROVE_DEV = 0.50;

/**
 * Soft circuit: if unrealized inventory loss exceeds this fraction of margin
 * capital while |dev| ≥ URGENCY_JOIN_DEV, force max-urgency flatten.
 * (v1.1.2: restore 0.008 → 0.015)
 */
export const INVENTORY_BLEED_FRACTION = 0.015;

/**
 * Soft-stop pacing fraction of stop-loss dollars → improve-path.
 * 1.1.2: soft-stop one-side removed — starved volume / raised CPM in 1.1.1.
 * Set inert (Infinity) so the branch never fires; keep clampEntryExposure /
 * cancelExcessEntryResting for Guéant Q with the restored looser cap.
 */
export const SOFT_STOP_DRAWDOWN_FRACTION = Number.POSITIVE_INFINITY;

/**
 * Soft unstick / TreadFi Grid Reset analogue
 * (docs.tread.fi …/grid-mode Soft Reset / Grid Reset Threshold).
 *
 * When |inventory| is material and mid has drifted *against* avg entry by this
 * many bps, escalate the exit leg to join mid (postOnly) even if |dev| alone
 * is still "mild". Lower = more conservative (unstick sooner). Researched
 * default in the 8–15 bps band; TreadFi Grid Reset options include 5 / 12.5 /
 * 25 bps (0.05% / 0.125% / 0.25%). Prefer bps over ticks: on BTC $0.1 tick
 * at ~$80k, 10 bps ≫ a few ticks.
 */
export const SOFT_UNSTICK_ADVERSE_BPS = 10;

/**
 * Min |dev| (fraction of Q) before soft-unstick may fire — ignore dust.
 */
export const SOFT_UNSTICK_MIN_DEV = 0.08;

/**
 * Deeper adverse mid move (bps) → escalate soft-unstick from join → improve
 * (−1 tick concession on exit only, still postOnly). Mirrors TreadFi −1 bp /
 * Aggressive exit idea for stuck inventory without crossing into taker
 * (force_flatten remains the only IOC path).
 */
export const SOFT_UNSTICK_IMPROVE_BPS = 20;

/**
 * When soft-unstick is active and |dev| ≥ this, briefly pause entry (suppress
 * add side) while exit works — TreadFi pause-on-exposure. Resume two-sided
 * when |dev| drops. NOT permanent soft-stop pacing (SOFT_STOP_DRAWDOWN_FRACTION
 * stays Infinity).
 */
export const SOFT_UNSTICK_PAUSE_ENTRY_DEV = 0.35;

/**
 * Headroom under Guéant Q when clamping entry exposure
 * (position + entry notionals ≤ cap × (1 − buffer)).
 */
export const EXPOSURE_CAP_BUFFER = 0.02;

/**
 * Entry clip shrinks hard as |dev| rises (inventory-scaled); exit clips grow.
 * Quadratic entry curve is applied in inventorySkew.
 */
export const ENTRY_SIZE_MIN_FACTOR = 0.02;
export const EXIT_SIZE_MAX_FACTOR = 2.5;

/** Extra ticks to widen the entry side after being lifted (adverse selection). */
export const ADVERSE_ENTRY_WIDEN_TICKS = 2;
/** How long (in refresh cycles) to keep the post-fill entry widen. */
export const ADVERSE_ENTRY_PAUSE_CYCLES = 2;
/** Debounce before post-fill retick (ms). */
export const POST_FILL_RETICK_MS = 75;

/** Markout window (ms) after a fill to detect adverse mid move. */
export const MARKOUT_WINDOW_MS = 2_000;
/** Mid move against fill (ticks) that counts as toxic. */
export const MARKOUT_TOXIC_TICKS = 2;
/** Extra entry widen ticks when markout fires. */
export const MARKOUT_ENTRY_WIDEN_TICKS = 3;
/** Extra entry-side pause cycles after toxic markout. */
export const MARKOUT_ENTRY_PAUSE_CYCLES = 3;

/** If mid jumps more than this many ticks between refreshes, cancel+requote. */
export const DRIFT_REQUOTE_TICKS = 4;

/**
 * Default inventory cap: tighter on fee≈0 venues unless Advanced overrides.
 */
export function resolveInventoryCapFraction(
  makerFeeBps: number,
  override?: number,
): number {
  if (override !== undefined && Number.isFinite(override) && override > 0) {
    return override;
  }
  return makerFeeBps <= FEE_NEAR_ZERO_BPS
    ? INVENTORY_CAP_FRACTION_FEE_FREE
    : INVENTORY_CAP_FRACTION;
}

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

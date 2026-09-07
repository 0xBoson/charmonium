export { estimate, estimatedFeeSpend, PER_LEVEL_FRACTION } from "./estimator.ts";
export {
  MODE_PARAMS,
  BIAS_PARAMS,
  INVENTORY_CAP_FRACTION,
  INVENTORY_CAP_FRACTION_FEE_FREE,
  FEE_NEAR_ZERO_BPS,
  IMBALANCE_WARN_PCT,
  INVENTORY_SKEW_TICKS,
  DEFAULT_AS_GAMMA,
  DEFAULT_AS_HORIZON_SEC,
  URGENCY_JOIN_DEV,
  URGENCY_IMPROVE_DEV,
  INVENTORY_BLEED_FRACTION,
  SOFT_STOP_DRAWDOWN_FRACTION,
  SOFT_UNSTICK_ADVERSE_BPS,
  SOFT_UNSTICK_MIN_DEV,
  SOFT_UNSTICK_IMPROVE_BPS,
  SOFT_UNSTICK_PAUSE_ENTRY_DEV,
  EXPOSURE_CAP_BUFFER,
  ENTRY_SIZE_MIN_FACTOR,
  EXIT_SIZE_MAX_FACTOR,
  ADVERSE_ENTRY_WIDEN_TICKS,
  ADVERSE_ENTRY_PAUSE_CYCLES,
  POST_FILL_RETICK_MS,
  MARKOUT_WINDOW_MS,
  MARKOUT_TOXIC_TICKS,
  MARKOUT_ENTRY_WIDEN_TICKS,
  MARKOUT_ENTRY_PAUSE_CYCLES,
  DRIFT_REQUOTE_TICKS,
  resolveInventoryCapFraction,
  resolveModeParams,
  type ModeParams,
  type BiasParams,
} from "./params.ts";
export { computeCpmMetrics, roundCpm, resolveRunTotalPnl, type CpmInput, type CpmMetrics } from "./cpm.ts";
export {
  reconcile,
  type DesiredQuote,
  type RestingQuote,
  type ReconcileOpts,
  type ReconcilePlan,
} from "./reconcile.ts";
export {
  inventoryState,
  inventorySkew,
  clampEntryExposure,
  adverseInventoryBps,
  type InventoryState,
  type InventoryUrgency,
  type InventoryOpts,
} from "./inventory.ts";
export {
  computeQuotes,
  referencePrice,
  topOfBook,
  resolveLevelTickOffsets,
  reservationPrice,
  type QuoteInput,
} from "./quoter.ts";
export { evaluateRisk, drawdown, type RiskState, type RiskVerdict } from "./risk.ts";
export {
  asReservation,
  asOptimalHalfSpread,
  gueantAsymptoticOffsets,
  resolveAsTauSec,
  MidVolEstimator,
  FillIntensityBuffer,
  fitIntensityParams,
  INTENSITY_MIN_SAMPLES,
  MID_VOL_MIN_SAMPLES,
  type AsReservationInput,
  type GueantOffsets,
  type FillIntensitySample,
  type FittedIntensity,
} from "./asGueant.ts";
export {
  BotEngine,
  formatByIncrement,
  type QuoteExecutor,
  type BotEngineDeps,
} from "./engine.ts";

export {
  scorePair,
  rankCandidates,
  SCOUT_WEIGHTS,
  SCOUT_TARGETS,
  SCOUT_WEIGHTS_NOTE,
  SCOUT_WEIGHT_SUM,
  type ScoutFeatures,
  type ScoutScoreResult,
} from "./scoutScore.ts";

export {
  suggestMmSettings,
  suggestMmSettingsFromCandidate,
  featuresFromScoutMetrics,
  SCOUT_SUGGESTIONS_NOTE,
  type ScoutSuggestedSettings,
  type ScoutMetricsBag,
} from "./scoutSuggestions.ts";


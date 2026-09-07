/**
 * Pair Scout → MM start-form suggestions (Charmonium 1.3.1).
 *
 * Heuristic only — selection UX, not fitted MM research math and not part of
 * the AS–Guéant quoter. Thresholds reuse SCOUT_TARGETS from scoutWeights.ts.
 *
 * Rules (desk heuristics):
 * - Mode: tight spread + good depth + vol in sweet band → Normal (or Aggressive
 *   when book is especially healthy and vol not elevated); wide / thin / chaotic
 *   / jumpy → Passive or Normal (never Aggressive under stress).
 * - Bias: mild tilt from book imbalance only (bid-heavy → long, ask-heavy → short);
 *   elevated |funding| without a signed rate stays Neutral with a caution reason.
 * - Reference: healthy books → microprice; stressed / thin / wide → mid.
 * - Leverage / stop: scale down vs store defaults when vol high or book thin;
 *   leave near defaults when healthy. Does not invent capital or duration.
 */

import type {
  DirectionalBias,
  ExecutionMode,
  ReferencePriceMode,
  ScoutFeatures,
} from "@charmonium/shared";
import { SCOUT_TARGETS as T } from "./scoutWeights.ts";

export interface ScoutSuggestedSettings {
  mode: ExecutionMode;
  bias: DirectionalBias;
  referenceMode: ReferencePriceMode;
  leverage: number;
  stopLossPercent: number;
  /** Optional inventory soft-cap override (fraction of capital). */
  inventoryCapFraction?: number;
  /** Short human reason per knobs shown as chips / tooltips. */
  reasons: {
    mode: string;
    bias: string;
    referenceMode: string;
    leverage: string;
    stopLossPercent: string;
    inventoryCapFraction?: string;
  };
}

export const SCOUT_SUGGESTIONS_NOTE =
  "Suggested MM settings (1.3.1 heuristics): tight+deep+sweet-vol → Normal/Aggressive; " +
  "wide/thin/chaotic/jumpy → Normal or Passive (never Aggressive under stress); " +
  "imbalance soft/hard → mild long/short bias; abs funding alone → neutral+caution; " +
  "healthy → microprice + lev≈5 / SL≈5%; stressed → mid + lower lev / tighter SL. " +
  "See packages/core/src/scoutSuggestions.ts + updates/1.3.1.md.";

/** Numeric metric bag as stored on ScoutCandidate.metrics (nullable fields). */
export type ScoutMetricsBag = Partial<{
  volume24hNotional: number | null;
  spreadBps: number | null;
  depthNearMidUsd: number | null;
  imbalance: number | null;
  volFraction: number | null;
  tradesPerMin: number | null;
  absFunding: number | null;
  minOrderNotional: number | null;
  tickFraction: number | null;
  adverseJumpFraction: number | null;
}>;

function num(x: unknown): number | null {
  if (typeof x === "number" && Number.isFinite(x)) return x;
  return null;
}

/** Build a features-like object from scout candidate metrics for suggestions. */
export function featuresFromScoutMetrics(
  market: string,
  metrics: Record<string, unknown> | ScoutMetricsBag,
): ScoutFeatures {
  const m = metrics as ScoutMetricsBag;
  return {
    market,
    volume24hNotional: num(m.volume24hNotional),
    spreadBps: num(m.spreadBps),
    depthNearMidUsd: num(m.depthNearMidUsd),
    imbalance: num(m.imbalance),
    volFraction: num(m.volFraction),
    tradesPerMin: num(m.tradesPerMin),
    absFunding: num(m.absFunding),
    minOrderNotional: num(m.minOrderNotional),
    tickFraction: num(m.tickFraction),
    adverseJumpFraction: num(m.adverseJumpFraction),
  };
}

/**
 * Suggest start-form defaults from scout features / candidate metrics.
 * Pure; safe to call in the web from cached scout results (no API change).
 */
export function suggestMmSettings(f: ScoutFeatures | ScoutMetricsBag): ScoutSuggestedSettings {
  const spread = num("spreadBps" in f ? f.spreadBps : null);
  const depth = num("depthNearMidUsd" in f ? f.depthNearMidUsd : null);
  const imb = num("imbalance" in f ? f.imbalance : null);
  const vol = num("volFraction" in f ? f.volFraction : null);
  const jump = num("adverseJumpFraction" in f ? f.adverseJumpFraction : null);
  const absF = num("absFunding" in f ? f.absFunding : null);
  const tpm = num("tradesPerMin" in f ? f.tradesPerMin : null);

  const thin =
    depth != null && depth < T.thinDepthUsd;
  const wide =
    spread != null && spread >= T.badSpreadBps * 0.6; // ~15 bps
  const veryTight =
    spread != null && spread <= T.idealSpreadBps * 2; // ~3 bps
  const deep =
    depth != null && depth >= T.goodDepthUsd;
  const volElevated =
    vol != null && vol >= T.volSweetHigh;
  const volChaos =
    vol != null && vol >= T.volChaos;
  const volSweet =
    vol != null && vol >= T.volSweetLow && vol <= T.volSweetHigh;
  const jumpy =
    jump != null && jump >= T.jumpHard * 0.5;
  const intense =
    tpm != null && tpm >= T.goodTradesPerMin;

  // --- Mode ---
  let mode: ExecutionMode = "normal";
  let modeReason = "Default Normal — balanced fills vs inventory risk";

  if (volChaos || (thin && wide) || (jumpy && thin)) {
    mode = "passive";
    const bits: string[] = [];
    if (volChaos) bits.push(`chaotic vol ${(vol! * 100).toFixed(1)}%`);
    if (thin) bits.push(`thin depth $${Math.round(depth!).toLocaleString()}`);
    if (wide) bits.push(`wide spread ${spread!.toFixed(1)} bps`);
    if (jumpy) bits.push("adverse mid jumps");
    modeReason = `Passive — ${bits.join(" · ")}`;
  } else if (wide || thin || volElevated || jumpy) {
    mode = "normal";
    const bits: string[] = [];
    if (wide) bits.push(`spread ${spread!.toFixed(1)} bps`);
    if (thin) bits.push("thin near-mid");
    if (volElevated) bits.push(`elevated vol ${(vol! * 100).toFixed(1)}%`);
    if (jumpy) bits.push("jumpy mids");
    modeReason = `Normal (not Aggressive) — ${bits.join(" · ")}`;
  } else if (veryTight && deep && (volSweet || vol == null) && !jumpy) {
    // Aggressive only when microstructure looks friendly and vol not hot.
    if (intense || (volSweet && deep)) {
      mode = "aggressive";
      modeReason = `Aggressive — tight ${spread!.toFixed(1)} bps · deep $${Math.round(depth!).toLocaleString()}${
        volSweet ? ` · sweet vol` : ""
      }`;
    } else {
      mode = "normal";
      modeReason = "Normal — tight/deep book but intensity modest";
    }
  }

  // --- Bias (imbalance only; abs funding has no sign in scout payload) ---
  let bias: DirectionalBias = "neutral";
  let biasReason = "Neutral — book balanced / no clear tilt";

  if (imb != null && Math.abs(imb) >= T.imbalanceSoft) {
    bias = imb > 0 ? "long" : "short";
    const pct = (imb * 100).toFixed(0);
    const strength =
      Math.abs(imb) >= T.imbalanceHard ? "strong" : "mild";
    biasReason =
      bias === "long"
        ? `${strength === "strong" ? "Long" : "Mild long"} — bid-heavy imbalance ${pct}%`
        : `${strength === "strong" ? "Short" : "Mild short"} — ask-heavy imbalance ${pct}%`;
  }

  if (absF != null && absF >= T.fundingSoft) {
    // No signed funding on scout candidate — keep bias, annotate caution.
    if (bias === "neutral") {
      biasReason =
        absF >= T.fundingHard
          ? `Neutral — |funding| elevated (${(absF * 100).toFixed(3)}%); no signed rate for tilt`
          : `Neutral — mild |funding|; imbalance not tilted`;
    } else {
      biasReason += ` · |funding| ${(absF * 100).toFixed(3)}% (unsigned)`;
    }
  }

  // --- Reference ---
  let referenceMode: ReferencePriceMode = "microprice";
  let referenceReason = "Microprice — healthy book, lean into size";
  if (thin || wide || volChaos || jumpy) {
    referenceMode = "mid";
    referenceReason = "Mid — safer neutral ref under stress / thin book";
  }

  // --- Leverage / stop (near store defaults 5× / 5%) ---
  let leverage = 5;
  let stopLossPercent = 5;
  let levReason = "Leverage 5× — default for healthy MM book";
  let slReason = "Stop 5% — default session soft-stop";

  if (volChaos || (thin && wide)) {
    leverage = 2;
    stopLossPercent = 3;
    levReason = "Leverage 2× — stressed book / chaotic vol";
    slReason = "Stop 3% — tighter under stress";
  } else if (volElevated || thin || jumpy) {
    leverage = 3;
    stopLossPercent = 4;
    levReason = thin
      ? "Leverage 3× — thin near-mid depth"
      : volElevated
        ? "Leverage 3× — elevated realized range"
        : "Leverage 3× — adverse jump risk";
    slReason = "Stop 4% — slightly tighter vs default";
  } else if (mode === "aggressive" && deep && veryTight) {
    leverage = 5;
    stopLossPercent = 5;
    levReason = "Leverage 5× — aggressive mode on liquid book";
    slReason = "Stop 5% — keep default with Aggressive";
  }

  let inventoryCapFraction: number | undefined;
  let invReason: string | undefined;
  if (thin || volChaos) {
    inventoryCapFraction = 0.35;
    invReason = "Inv cap 35% — limit one-sided build on thin/chaotic book";
  } else if (mode === "aggressive") {
    inventoryCapFraction = 0.45;
    invReason = "Inv cap 45% — slightly tighter under Aggressive";
  }

  return {
    mode,
    bias,
    referenceMode,
    leverage,
    stopLossPercent,
    inventoryCapFraction,
    reasons: {
      mode: modeReason,
      bias: biasReason,
      referenceMode: referenceReason,
      leverage: levReason,
      stopLossPercent: slReason,
      ...(invReason ? { inventoryCapFraction: invReason } : {}),
    },
  };
}

/** Convenience: suggest from a scout candidate's metrics record. */
export function suggestMmSettingsFromCandidate(c: {
  market: string;
  metrics: Record<string, unknown>;
}): ScoutSuggestedSettings {
  return suggestMmSettings(featuresFromScoutMetrics(c.market, c.metrics));
}

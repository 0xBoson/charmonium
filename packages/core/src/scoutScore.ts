import type { ScoutScoreComponent, ScoutFeatures } from "@charmonium/shared";
import {
  SCOUT_TARGETS as T,
  SCOUT_WEIGHTS,
  type ScoutWeightKey,
} from "./scoutWeights.ts";

export {
  SCOUT_WEIGHTS,
  SCOUT_TARGETS,
  SCOUT_WEIGHTS_NOTE,
  SCOUT_WEIGHT_SUM,
  type ScoutWeightKey,
} from "./scoutWeights.ts";

export type { ScoutFeatures };

export interface ScoutScoreResult {
  score: number;
  components: ScoutScoreComponent[];
  warnings: string[];
}

const LABELS: Record<ScoutWeightKey, string> = {
  volume: "24h volume",
  spread: "Spread",
  depth: "Near-mid depth",
  imbalance: "Book imbalance",
  volatility: "Volatility",
  tradeIntensity: "Trade intensity",
  funding: "Funding",
  tradability: "Tick / min notional",
  thinBookRisk: "Thin-book risk",
  adverseJump: "Adverse mid-jump",
};

function clamp01(x: number): number {
  if (!Number.isFinite(x)) return 0;
  return Math.max(0, Math.min(1, x));
}

function lerpScore(x: number, good: number, bad: number, invert = false): number {
  // Maps x onto 0–100; closer to `good` is better unless invert.
  if (!Number.isFinite(x)) return 0;
  if (good === bad) return 50;
  const t = clamp01((x - good) / (bad - good));
  const s = invert ? t : 1 - t;
  return Math.round(s * 1000) / 10;
}

/** Piecewise: rise to peak in [lo,hi], fall outside. Returns 0–100. */
function sweetBand(x: number, dead: number, lo: number, hi: number, chaos: number): number {
  if (!Number.isFinite(x) || x <= 0) return 0;
  if (x >= lo && x <= hi) return 100;
  if (x < lo) {
    if (x <= dead) return 15;
    return 15 + 85 * ((x - dead) / (lo - dead));
  }
  if (x >= chaos) return 10;
  return 100 - 90 * ((x - hi) / (chaos - hi));
}

function rawVolume(vol: number, peerMax: number): number {
  if (!(vol > 0) || !(peerMax > 0)) return 0;
  // log10 scale vs peer max — top of scan set ≈ 100.
  const a = Math.log10(1 + vol);
  const b = Math.log10(1 + peerMax);
  return Math.round(clamp01(a / b) * 1000) / 10;
}

function rawSpread(bps: number): number {
  return lerpScore(bps, T.idealSpreadBps, T.badSpreadBps);
}

function rawDepth(usd: number): number {
  // Higher depth is better: good=target USD, bad=0.
  return lerpScore(usd, T.goodDepthUsd, 0);
}

function rawImbalance(imb: number): number {
  const a = Math.abs(imb);
  if (a <= T.imbalanceSoft) return 100;
  if (a >= T.imbalanceHard) return 15;
  return 100 - 85 * ((a - T.imbalanceSoft) / (T.imbalanceHard - T.imbalanceSoft));
}

function rawIntensity(tpm: number): number {
  // Higher intensity is better.
  return lerpScore(tpm, T.goodTradesPerMin, 0);
}

function rawFunding(absF: number): number {
  if (absF <= T.fundingSoft) return 100;
  if (absF >= T.fundingHard) return 10;
  return 100 - 90 * ((absF - T.fundingSoft) / (T.fundingHard - T.fundingSoft));
}

function rawTradability(minNotional: number | null, tickFrac: number | null): number | null {
  if (minNotional == null && tickFrac == null) return null;
  let s = 100;
  if (minNotional != null) {
    if (minNotional <= T.easyMinNotional) s = Math.min(s, 100);
    else if (minNotional >= 500) s = Math.min(s, 20);
    else s = Math.min(s, 100 - 80 * ((minNotional - T.easyMinNotional) / (500 - T.easyMinNotional)));
  }
  if (tickFrac != null) {
    // Very coarse ticks hurt MM precision (tick > 5 bps of mid).
    const tickBps = tickFrac * 1e4;
    if (tickBps <= 1) s = Math.min(s, 100);
    else if (tickBps >= 20) s = Math.min(s, 25);
    else s = Math.min(s, 100 - 75 * ((tickBps - 1) / 19));
  }
  return Math.round(s * 10) / 10;
}

function rawThin(depthUsd: number | null): number | null {
  if (depthUsd == null) return null;
  if (depthUsd >= T.goodDepthUsd) return 100;
  if (depthUsd <= T.thinDepthUsd) return 10;
  return 10 + 90 * ((depthUsd - T.thinDepthUsd) / (T.goodDepthUsd - T.thinDepthUsd));
}

function rawJump(j: number): number {
  if (j <= T.jumpSoft) return 100;
  if (j >= T.jumpHard) return 10;
  return 100 - 90 * ((j - T.jumpSoft) / (T.jumpHard - T.jumpSoft));
}

/**
 * Score one pair. `peerMaxVolume` is the max 24h notional in the scanned set
 * (for relative volume ranking).
 */
export function scorePair(
  f: ScoutFeatures,
  peerMaxVolume: number,
): ScoutScoreResult {
  const warnings: string[] = [];
  const raws: Partial<Record<ScoutWeightKey, number | null>> = {
    volume: f.volume24hNotional != null ? rawVolume(f.volume24hNotional, peerMaxVolume) : null,
    spread: f.spreadBps != null ? rawSpread(f.spreadBps) : null,
    depth: f.depthNearMidUsd != null ? rawDepth(f.depthNearMidUsd) : null,
    imbalance: f.imbalance != null ? rawImbalance(f.imbalance) : null,
    volatility: f.volFraction != null
      ? Math.round(sweetBand(f.volFraction, T.volDead, T.volSweetLow, T.volSweetHigh, T.volChaos) * 10) / 10
      : null,
    tradeIntensity: f.tradesPerMin != null ? rawIntensity(f.tradesPerMin) : null,
    funding: f.absFunding != null ? rawFunding(f.absFunding) : null,
    tradability: rawTradability(f.minOrderNotional, f.tickFraction),
    thinBookRisk: rawThin(f.depthNearMidUsd),
    adverseJump: f.adverseJumpFraction != null ? rawJump(f.adverseJumpFraction) : null,
  };

  if (f.spreadBps != null && f.spreadBps > T.badSpreadBps) {
    warnings.push(`Wide spread ${f.spreadBps.toFixed(1)} bps`);
  }
  if (f.depthNearMidUsd != null && f.depthNearMidUsd < T.thinDepthUsd) {
    warnings.push("Thin near-mid book");
  }
  if (f.absFunding != null && f.absFunding >= T.fundingHard) {
    warnings.push("Extreme funding");
  }
  if (f.volFraction != null && f.volFraction >= T.volChaos) {
    warnings.push("Chaotic realized range");
  }

  const availableKeys = (Object.keys(SCOUT_WEIGHTS) as ScoutWeightKey[]).filter(
    (k) => raws[k] != null && Number.isFinite(raws[k] as number),
  );
  const availWeight = availableKeys.reduce((s, k) => s + SCOUT_WEIGHTS[k], 0);

  const components: ScoutScoreComponent[] = (Object.keys(SCOUT_WEIGHTS) as ScoutWeightKey[]).map(
    (k) => {
      const weight = SCOUT_WEIGHTS[k];
      const raw = raws[k] ?? null;
      const available = raw != null && Number.isFinite(raw);
      let points = 0;
      if (available && availWeight > 0) {
        // Redistribute: effective weight = weight * (100 / availWeight)
        const eff = (weight / availWeight) * 100;
        points = Math.round(((raw as number) / 100) * eff * 10) / 10;
      } else if (!available) {
        warnings.push(`${LABELS[k]} unavailable`);
      }
      return {
        id: k,
        label: LABELS[k],
        weight,
        raw: available ? Math.round((raw as number) * 10) / 10 : null,
        points,
        available,
        detail: detailFor(k, f),
      };
    },
  );

  // Dedupe generic unavailability noise — keep only once per missing family in warnings list trimmed
  const uniqWarn = [...new Set(warnings.filter((w) => !w.endsWith("unavailable")))];
  const missing = components.filter((c) => !c.available).map((c) => c.label);
  if (missing.length) uniqWarn.push(`Degraded: ${missing.join(", ")}`);

  const score = Math.round(
    Math.max(0, Math.min(100, components.reduce((s, c) => s + c.points, 0))) * 10,
  ) / 10;

  return { score, components, warnings: uniqWarn };
}

function detailFor(k: ScoutWeightKey, f: ScoutFeatures): string | undefined {
  switch (k) {
    case "volume":
      return f.volume24hNotional != null
        ? `$${Math.round(f.volume24hNotional).toLocaleString()} 24h notional`
        : undefined;
    case "spread":
      return f.spreadBps != null ? `${f.spreadBps.toFixed(2)} bps` : undefined;
    case "depth":
    case "thinBookRisk":
      return f.depthNearMidUsd != null
        ? `$${Math.round(f.depthNearMidUsd).toLocaleString()} within ±${T.depthBandBps} bps`
        : undefined;
    case "imbalance":
      return f.imbalance != null ? `${(f.imbalance * 100).toFixed(1)}%` : undefined;
    case "volatility":
      return f.volFraction != null ? `${(f.volFraction * 100).toFixed(2)}% range/mid` : undefined;
    case "tradeIntensity":
      return f.tradesPerMin != null ? `${f.tradesPerMin.toFixed(2)} trades/min` : undefined;
    case "funding":
      return f.absFunding != null ? `|f|=${(f.absFunding * 100).toFixed(4)}%` : undefined;
    case "tradability":
      return [
        f.minOrderNotional != null ? `minNotion $${f.minOrderNotional}` : null,
        f.tickFraction != null ? `tick ${(f.tickFraction * 1e4).toFixed(2)} bps` : null,
      ]
        .filter(Boolean)
        .join(" · ") || undefined;
    case "adverseJump":
      return f.adverseJumpFraction != null
        ? `max jump ${(f.adverseJumpFraction * 1e4).toFixed(1)} bps`
        : undefined;
    default:
      return undefined;
  }
}

export function rankCandidates(
  features: ScoutFeatures[],
): Array<ScoutFeatures & ScoutScoreResult & { rank: number }> {
  const peerMax = Math.max(
    0,
    ...features.map((f) => f.volume24hNotional ?? 0),
  );
  const scored = features.map((f) => {
    const r = scorePair(f, peerMax);
    return { ...f, ...r };
  });
  scored.sort((a, b) => b.score - a.score || (b.volume24hNotional ?? 0) - (a.volume24hNotional ?? 0));
  return scored.map((s, i) => ({ ...s, rank: i + 1 }));
}

/**
 * Avellaneda–Stoikov (2008) + Guéant–Lehalle–Fernandez-Tapia (2013) quoting math.
 *
 * Citations (implement formulas exactly; do not invent A, κ):
 *  - M. Avellaneda & S. Stoikov, "High-frequency trading in a limit order book",
 *    Quantitative Finance 8(3), 217–224 (2008).
 *  - O. Guéant, C.-A. Lehalle, J. Fernandez-Tapia, "Dealing with the Inventory Risk:
 *    A solution to the market making problem", arXiv:1105.3115 (2013).
 *
 * Units (documented for calibration honesty):
 *  - Time is in **seconds**. Volatility σ is absolute mid-move std in **price / √second**
 *    (arithmetic BM as in AS/Guéant: dS = σ dW). MidVolEstimator converts rolling
 *    log-return variance via σ_abs ≈ mid × σ_log.
 *  - Inventory q is **net base size** (shares / lots), same sign as Charmonium
 *    `inventory.netSize` (+long, −short). Consistent with σ in price units when γ is
 *    absolute risk aversion on wealth in quote currency (literature order of magnitude:
 *    Guéant example uses γ ≈ 0.01 when σ, δ are expressed in tick-price units).
 *  - Offsets δ^b, δ^a are **price distance from mid** (not ticks).
 *
 * Calibration honesty:
 *  - σ: measured online from mids (required for AS reservation).
 *  - γ: configured (`asGamma`); default from Guéant example scale — not fitted.
 *  - A, k (κ): fitted online from fills via ln(λ) ≈ ln(A) − k·δ. Until enough samples,
 *    Guéant half-spreads are unavailable; quoter falls back to tick-ladder offsets
 *    while still using AS reservation when σ is ready.
 *  - AS does **not** model adverse selection; Charmonium keeps markout/entry-widen
 *    as a separate toxicity gate.
 */

import {
  DEFAULT_AS_GAMMA,
  DEFAULT_AS_HORIZON_SEC,
} from "./params.ts";

export { DEFAULT_AS_GAMMA, DEFAULT_AS_HORIZON_SEC };

/** Minimum fill samples (distinct δ bins spread) before trusting A,k fit. */
export const INTENSITY_MIN_SAMPLES = 30;

/** Rolling window for mid vol (max samples kept). */
export const MID_VOL_MAX_SAMPLES = 500;

/** Minimum mid samples before σ is considered available. */
export const MID_VOL_MIN_SAMPLES = 8;

export interface AsReservationInput {
  /** Mid / reference price s. */
  mid: number;
  /** Inventory q in base units (+long). */
  q: number;
  /** Absolute risk aversion γ. */
  gamma: number;
  /** Absolute vol σ in price / √second. */
  sigma: number;
  /** Remaining horizon τ in seconds (already capped). */
  tauSec: number;
}

/**
 * AS (2008) reservation price:
 *   r = s − q · γ · σ² · (T − t)
 */
export function asReservation(input: AsReservationInput): number {
  const { mid, q, gamma, sigma, tauSec } = input;
  if (!(mid > 0) || !(sigma >= 0) || !(tauSec >= 0) || !(gamma >= 0)) return mid;
  return mid - q * gamma * sigma * sigma * tauSec;
}

/**
 * AS (2008) optimal half-spread (symmetric around reservation):
 *   δ = γ·σ²·(T−t)/2 + (1/γ)·ln(1 + γ/κ)
 * Requires κ (k). Returned in price units.
 */
export function asOptimalHalfSpread(
  gamma: number,
  sigma: number,
  tauSec: number,
  kappa: number,
): number {
  if (!(gamma > 0) || !(kappa > 0) || !(sigma >= 0) || !(tauSec >= 0)) {
    return Number.NaN;
  }
  return (gamma * sigma * sigma * tauSec) / 2 + (1 / gamma) * Math.log(1 + gamma / kappa);
}

export interface GueantOffsets {
  /** Price distance mid − bid (δ^b). */
  deltaBid: number;
  /** Price distance ask − mid (δ^a). */
  deltaAsk: number;
  /** Shared inventory-risk sqrt term from the paper. */
  sqrtTerm: number;
  /** Symmetric base (1/γ) ln(1+γ/k). */
  base: number;
}

/**
 * Guéant–Lehalle–Fernandez-Tapia (2013) asymptotic closed-form offsets
 * (infinite horizon / production continuous MM), arXiv:1105.3115 §4:
 *
 *   α = (k/2)·γ·σ²
 *   η = A·(1 + γ/k)^(-(1 + k/γ))
 *
 *   δ^b_∞(q) ≈ (1/γ) ln(1+γ/k) + ((2q+1)/2) · √( (σ²γ)/(2kA) · (1+γ/k)^(1+k/γ) )
 *   δ^a_∞(q) ≈ (1/γ) ln(1+γ/k) − ((2q−1)/2) · √( … )
 *
 * Sign check (paper): when long (q>0), bid offset rises (retreats) and ask offset
 * falls (tightens). Implement the paper's minus on the ask inventory term.
 */
export function gueantAsymptoticOffsets(
  q: number,
  gamma: number,
  kappa: number,
  A: number,
  sigma: number,
): GueantOffsets {
  if (!(gamma > 0) || !(kappa > 0) || !(A > 0) || !(sigma >= 0)) {
    return { deltaBid: Number.NaN, deltaAsk: Number.NaN, sqrtTerm: Number.NaN, base: Number.NaN };
  }
  const base = (1 / gamma) * Math.log(1 + gamma / kappa);
  const factor = Math.pow(1 + gamma / kappa, 1 + kappa / gamma);
  const inside = ((sigma * sigma * gamma) / (2 * kappa * A)) * factor;
  const sqrtTerm = Math.sqrt(Math.max(0, inside));
  const deltaBid = base + ((2 * q + 1) / 2) * sqrtTerm;
  const deltaAsk = base - ((2 * q - 1) / 2) * sqrtTerm;
  return { deltaBid, deltaAsk, sqrtTerm, base };
}

/** Cap τ for AS reservation so continuous MM does not explode. */
export function resolveAsTauSec(
  configuredHorizonSec: number | undefined,
  horizonCapSec: number = DEFAULT_AS_HORIZON_SEC,
): number {
  const raw =
    configuredHorizonSec !== undefined && Number.isFinite(configuredHorizonSec) && configuredHorizonSec > 0
      ? configuredHorizonSec
      : horizonCapSec;
  return Math.min(raw, horizonCapSec);
}

// ---------------------------------------------------------------------------
// Mid volatility estimator (empirical σ)
// ---------------------------------------------------------------------------

interface MidSample {
  mid: number;
  tsMs: number;
}

/**
 * Rolling absolute mid volatility in price / √second.
 * Uses log-returns between refreshes, then σ_abs = mid · σ_log (local BM approx).
 */
export class MidVolEstimator {
  private readonly samples: MidSample[] = [];
  private readonly maxSamples: number;
  private readonly minSamples: number;

  constructor(
    maxSamples: number = MID_VOL_MAX_SAMPLES,
    minSamples: number = MID_VOL_MIN_SAMPLES,
  ) {
    this.maxSamples = Math.max(2, maxSamples);
    this.minSamples = Math.max(2, minSamples);
  }

  /** Push a mid observation at wall-clock ms. Ignores non-positive / duplicate ts. */
  push(mid: number, tsMs: number): void {
    if (!(mid > 0) || !Number.isFinite(tsMs)) return;
    const last = this.samples[this.samples.length - 1];
    if (last && tsMs <= last.tsMs) return;
    this.samples.push({ mid, tsMs });
    while (this.samples.length > this.maxSamples) this.samples.shift();
  }

  get sampleCount(): number {
    return this.samples.length;
  }

  /** True once enough returns exist to estimate σ. */
  get ready(): boolean {
    return this.samples.length >= this.minSamples;
  }

  /**
   * Absolute σ in price / √second, or undefined if not ready / degenerate.
   * Annualization is NOT applied — formulas use the same second time unit as τ.
   */
  sigma(): number | undefined {
    if (!this.ready) return undefined;
    const rets: number[] = [];
    for (let i = 1; i < this.samples.length; i++) {
      const a = this.samples[i - 1]!;
      const b = this.samples[i]!;
      const dtSec = (b.tsMs - a.tsMs) / 1000;
      if (!(dtSec > 0)) continue;
      const logRet = Math.log(b.mid / a.mid);
      // Per-√second log vol contribution; convert to absolute at latest mid.
      rets.push(logRet / Math.sqrt(dtSec));
    }
    if (rets.length < this.minSamples - 1) return undefined;
    const mean = rets.reduce((s, x) => s + x, 0) / rets.length;
    let varSum = 0;
    for (const r of rets) {
      const d = r - mean;
      varSum += d * d;
    }
    const sigmaLog = Math.sqrt(varSum / Math.max(1, rets.length - 1));
    if (!(sigmaLog >= 0) || !Number.isFinite(sigmaLog)) return undefined;
    const lastMid = this.samples[this.samples.length - 1]!.mid;
    const sigmaAbs = lastMid * sigmaLog;
    return Number.isFinite(sigmaAbs) ? sigmaAbs : undefined;
  }

  reset(): void {
    this.samples.length = 0;
  }
}

// ---------------------------------------------------------------------------
// Online A, k intensity fit from fill distances
// ---------------------------------------------------------------------------

export interface FillIntensitySample {
  /** |fillPrice − mid| in price units at fill time. */
  delta: number;
  /** Wall time ms (for optional ageing; currently unused). */
  tsMs: number;
}

export interface FittedIntensity {
  /** Arrival intensity intercept A (fills / second / unit δ-bin, model scale). */
  A: number;
  /** Decay κ (k) in 1/price. */
  kappa: number;
  /** Number of samples used. */
  n: number;
}

/**
 * Bin fills by δ and OLS-fit ln(λ) ≈ ln(A) − k·δ.
 * Returns undefined until INTENSITY_MIN_SAMPLES and δ has meaningful spread.
 */
export function fitIntensityParams(
  samples: FillIntensitySample[],
  opts: {
    minSamples?: number;
    /** Bin width in price; default uses adaptive from sample range. */
    binWidth?: number;
    /** Assumed observation window (seconds) for rate λ = count / window. */
    windowSec?: number;
  } = {},
): FittedIntensity | undefined {
  const minSamples = opts.minSamples ?? INTENSITY_MIN_SAMPLES;
  if (samples.length < minSamples) return undefined;

  const deltas = samples.map((s) => s.delta).filter((d) => d >= 0 && Number.isFinite(d));
  if (deltas.length < minSamples) return undefined;

  const dMin = Math.min(...deltas);
  const dMax = Math.max(...deltas);
  if (!(dMax > dMin + 1e-12)) return undefined; // need spread of δ

  const binWidth =
    opts.binWidth !== undefined && opts.binWidth > 0
      ? opts.binWidth
      : Math.max((dMax - dMin) / 8, (dMax - dMin) * 1e-6 + 1e-12);

  const windowSec =
    opts.windowSec !== undefined && opts.windowSec > 0 ? opts.windowSec : 1;

  const bins = new Map<number, number>();
  for (const d of deltas) {
    const key = Math.floor(d / binWidth);
    bins.set(key, (bins.get(key) ?? 0) + 1);
  }
  // Need ≥2 occupied bins for a slope.
  if (bins.size < 2) return undefined;

  const xs: number[] = [];
  const ys: number[] = [];
  for (const [key, count] of bins) {
    const deltaCenter = (key + 0.5) * binWidth;
    const lambda = count / windowSec;
    if (!(lambda > 0)) continue;
    xs.push(deltaCenter);
    ys.push(Math.log(lambda));
  }
  if (xs.length < 2) return undefined;

  // OLS: y = a + b x  with b = −k, a = ln(A)
  const n = xs.length;
  let sumX = 0;
  let sumY = 0;
  let sumXX = 0;
  let sumXY = 0;
  for (let i = 0; i < n; i++) {
    sumX += xs[i]!;
    sumY += ys[i]!;
    sumXX += xs[i]! * xs[i]!;
    sumXY += xs[i]! * ys[i]!;
  }
  const denom = n * sumXX - sumX * sumX;
  if (Math.abs(denom) < 1e-18) return undefined;
  const b = (n * sumXY - sumX * sumY) / denom;
  const a = (sumY - b * sumX) / n;
  const kappa = -b;
  const A = Math.exp(a);
  if (!(kappa > 0) || !(A > 0) || !Number.isFinite(kappa) || !Number.isFinite(A)) {
    return undefined;
  }
  return { A, kappa, n: deltas.length };
}

/**
 * Ring buffer helper for fill intensity samples (engine-owned).
 */
export class FillIntensityBuffer {
  private readonly buf: FillIntensitySample[] = [];
  private readonly max: number;

  constructor(max = 500) {
    this.max = Math.max(minSamplesSafe(INTENSITY_MIN_SAMPLES), max);
  }

  push(delta: number, tsMs: number): void {
    if (!(delta >= 0) || !Number.isFinite(delta)) return;
    this.buf.push({ delta, tsMs });
    while (this.buf.length > this.max) this.buf.shift();
  }

  samples(): readonly FillIntensitySample[] {
    return this.buf;
  }

  fit(opts?: Parameters<typeof fitIntensityParams>[1]): FittedIntensity | undefined {
    return fitIntensityParams([...this.buf], opts);
  }

  reset(): void {
    this.buf.length = 0;
  }
}

function minSamplesSafe(n: number): number {
  return Math.max(2, n);
}

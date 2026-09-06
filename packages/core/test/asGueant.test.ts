import { describe, it, expect } from "vitest";
import {
  asReservation,
  asOptimalHalfSpread,
  gueantAsymptoticOffsets,
  resolveAsTauSec,
  MidVolEstimator,
  fitIntensityParams,
  DEFAULT_AS_GAMMA,
  DEFAULT_AS_HORIZON_SEC,
} from "../src/asGueant.ts";

/**
 * Hand-computed Guéant (2013) asymptotic example (arXiv:1105.3115 §4 numbers
 * in the same units as the paper's figures: σ, A, k, γ).
 *
 * γ=0.01, k=0.3, A=0.9, σ=0.3
 * base = (1/γ) ln(1+γ/k) ≈ 3.278982282299097
 * sqrtTerm ≈ 0.0678658325308838
 */
const G = {
  gamma: 0.01,
  kappa: 0.3,
  A: 0.9,
  sigma: 0.3,
  base: 3.278982282299097,
  sqrtTerm: 0.0678658325308838,
};

describe("asReservation (Avellaneda–Stoikov 2008)", () => {
  it("matches r = s − q·γ·σ²·τ hand example", () => {
    // s=100, q=2, γ=0.01, σ=0.5, τ=60 → r = 100 − 2·0.01·0.25·60 = 99.7
    expect(
      asReservation({ mid: 100, q: 2, gamma: 0.01, sigma: 0.5, tauSec: 60 }),
    ).toBeCloseTo(99.7, 10);
  });

  it("is below mid when long (q > 0)", () => {
    const r = asReservation({
      mid: 80_000,
      q: 0.5,
      gamma: DEFAULT_AS_GAMMA,
      sigma: 10,
      tauSec: 120,
    });
    expect(r).toBeLessThan(80_000);
  });

  it("is above mid when short (q < 0)", () => {
    const r = asReservation({
      mid: 100,
      q: -3,
      gamma: 0.01,
      sigma: 1,
      tauSec: 30,
    });
    expect(r).toBeGreaterThan(100);
  });

  it("equals mid when flat", () => {
    expect(
      asReservation({ mid: 50, q: 0, gamma: 0.01, sigma: 2, tauSec: 100 }),
    ).toBe(50);
  });
});

describe("asOptimalHalfSpread", () => {
  it("matches hand δ = γσ²τ/2 + (1/γ)ln(1+γ/κ)", () => {
    // γ=0.01, σ=0.5, τ=60, κ=0.3 → 0.01*0.25*60/2 + 100*ln(1+0.01/0.3)
    expect(asOptimalHalfSpread(0.01, 0.5, 60, 0.3)).toBeCloseTo(3.3539822822990972, 10);
  });
});

describe("gueantAsymptoticOffsets (Guéant 2013 arXiv:1105.3115)", () => {
  it("matches hand-computed q=0 (symmetric)", () => {
    const { deltaBid, deltaAsk, sqrtTerm, base } = gueantAsymptoticOffsets(
      0,
      G.gamma,
      G.kappa,
      G.A,
      G.sigma,
    );
    expect(base).toBeCloseTo(G.base, 10);
    expect(sqrtTerm).toBeCloseTo(G.sqrtTerm, 10);
    const expected = G.base + 0.5 * G.sqrtTerm;
    expect(deltaBid).toBeCloseTo(expected, 10);
    expect(deltaAsk).toBeCloseTo(expected, 10);
    expect(deltaBid).toBeCloseTo(3.312915198564539, 10);
  });

  it("matches hand-computed q=1 (long: bid wider, ask tighter)", () => {
    const { deltaBid, deltaAsk } = gueantAsymptoticOffsets(
      1,
      G.gamma,
      G.kappa,
      G.A,
      G.sigma,
    );
    // δ^b = base + (3/2)*sqrt ; δ^a = base − (1/2)*sqrt
    expect(deltaBid).toBeCloseTo(3.380781031095423, 10);
    expect(deltaAsk).toBeCloseTo(3.2450493660336552, 10);
    expect(deltaBid).toBeGreaterThan(deltaAsk);
  });

  it("matches hand-computed q=-2 (short: ask wider, bid tighter)", () => {
    const { deltaBid, deltaAsk } = gueantAsymptoticOffsets(
      -2,
      G.gamma,
      G.kappa,
      G.A,
      G.sigma,
    );
    expect(deltaBid).toBeCloseTo(3.177183533502771, 10);
    expect(deltaAsk).toBeCloseTo(3.4486468636263066, 10);
    expect(deltaAsk).toBeGreaterThan(deltaBid);
  });

  it("ask offset decreases when inventory goes from 0 to long", () => {
    const flat = gueantAsymptoticOffsets(0, G.gamma, G.kappa, G.A, G.sigma);
    const long = gueantAsymptoticOffsets(2, G.gamma, G.kappa, G.A, G.sigma);
    expect(long.deltaAsk).toBeLessThan(flat.deltaAsk);
    expect(long.deltaBid).toBeGreaterThan(flat.deltaBid);
  });
});

describe("resolveAsTauSec", () => {
  it("caps at DEFAULT_AS_HORIZON_SEC", () => {
    expect(resolveAsTauSec(10_000)).toBe(DEFAULT_AS_HORIZON_SEC);
  });
  it("uses configured when below cap", () => {
    expect(resolveAsTauSec(60)).toBe(60);
  });
  it("defaults to cap when unset", () => {
    expect(resolveAsTauSec(undefined)).toBe(DEFAULT_AS_HORIZON_SEC);
  });
});

describe("MidVolEstimator", () => {
  it("is not ready until min samples", () => {
    const est = new MidVolEstimator(100, 5);
    est.push(100, 1000);
    est.push(100.1, 2000);
    expect(est.ready).toBe(false);
  });

  it("estimates positive σ from varying mids", () => {
    const est = new MidVolEstimator(100, 5);
    let mid = 100;
    let t = 0;
    for (let i = 0; i < 20; i++) {
      mid *= 1 + (i % 2 === 0 ? 0.001 : -0.0005);
      t += 1000;
      est.push(mid, t);
    }
    expect(est.ready).toBe(true);
    const s = est.sigma();
    expect(s).toBeDefined();
    expect(s!).toBeGreaterThan(0);
  });

  it("ignores non-increasing timestamps", () => {
    const est = new MidVolEstimator();
    est.push(100, 1000);
    est.push(101, 1000); // same ts — ignored
    expect(est.sampleCount).toBe(1);
  });
});

describe("fitIntensityParams", () => {
  it("returns undefined with too few samples", () => {
    const samples = Array.from({ length: 5 }, (_, i) => ({
      delta: 0.1 * (i + 1),
      tsMs: i,
    }));
    expect(fitIntensityParams(samples, { minSamples: 30 })).toBeUndefined();
  });

  it("recovers positive A,κ from synthetic exponential fills", () => {
    // Synthetic: more fills near mid, fewer deep — roughly λ ∝ e^{-kδ}
    const samples: { delta: number; tsMs: number }[] = [];
    const trueK = 2;
    let id = 0;
    for (const delta of [0.1, 0.2, 0.3, 0.5, 0.8, 1.2]) {
      const count = Math.max(1, Math.round(40 * Math.exp(-trueK * delta)));
      for (let i = 0; i < count; i++) {
        samples.push({ delta, tsMs: id++ });
      }
    }
    expect(samples.length).toBeGreaterThanOrEqual(30);
    const fit = fitIntensityParams(samples, {
      minSamples: 30,
      binWidth: 0.15,
      windowSec: 1,
    });
    expect(fit).toBeDefined();
    expect(fit!.A).toBeGreaterThan(0);
    expect(fit!.kappa).toBeGreaterThan(0);
  });
});

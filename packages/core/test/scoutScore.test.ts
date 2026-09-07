import { describe, it, expect } from "vitest";
import {
  scorePair,
  rankCandidates,
  SCOUT_WEIGHTS,
  type ScoutFeatures,
} from "../src/scoutScore.ts";
import { SCOUT_WEIGHT_SUM } from "../src/scoutWeights.ts";

function base(over: Partial<ScoutFeatures> = {}): ScoutFeatures {
  return {
    market: "BTC-USD",
    displayName: "Bitcoin",
    category: "CRYPTO",
    volume24hNotional: 30_000_000,
    spreadBps: 1.2,
    depthNearMidUsd: 80_000,
    imbalance: 0.05,
    volFraction: 0.03,
    tradesPerMin: 12,
    absFunding: 0.00001,
    minOrderNotional: 5,
    tickFraction: 0.1 / 79000,
    adverseJumpFraction: 0.0001,
    ...over,
  };
}

describe("scout weights", () => {
  it("sums to 100", () => {
    expect(SCOUT_WEIGHT_SUM).toBe(100);
    expect(Object.values(SCOUT_WEIGHTS).reduce((a, b) => a + b, 0)).toBe(100);
  });
});

describe("scorePair", () => {
  it("scores a healthy liquid pair highly", () => {
    const r = scorePair(base(), 30_000_000);
    expect(r.score).toBeGreaterThan(85);
    expect(r.components.every((c) => c.available)).toBe(true);
    const pts = r.components.reduce((s, c) => s + c.points, 0);
    expect(Math.abs(pts - r.score)).toBeLessThan(0.2);
  });

  it("penalizes wide spread and thin book", () => {
    const good = scorePair(base(), 30_000_000).score;
    const bad = scorePair(
      base({ spreadBps: 40, depthNearMidUsd: 800, tradesPerMin: 0.2 }),
      30_000_000,
    ).score;
    expect(bad).toBeLessThan(good - 15);
  });

  it("redistributes when book metrics missing", () => {
    const r = scorePair(
      base({
        spreadBps: null,
        depthNearMidUsd: null,
        imbalance: null,
        adverseJumpFraction: null,
      }),
      30_000_000,
    );
    expect(r.score).toBeGreaterThan(0);
    expect(r.score).toBeLessThanOrEqual(100);
    const avail = r.components.filter((c) => c.available);
    expect(avail.length).toBeLessThan(r.components.length);
    expect(avail.every((c) => c.points > 0 || c.raw === 0)).toBe(true);
    expect(r.warnings.some((w) => w.startsWith("Degraded"))).toBe(true);
  });

  it("ranks higher volume above low volume peers", () => {
    const ranked = rankCandidates([
      base({ market: "LOW", volume24hNotional: 100_000, tradesPerMin: 1 }),
      base({ market: "HIGH", volume24hNotional: 40_000_000, tradesPerMin: 15 }),
    ]);
    expect(ranked[0]!.market).toBe("HIGH");
    expect(ranked[0]!.rank).toBe(1);
    expect(ranked[1]!.rank).toBe(2);
  });

  it("sweet-spots moderate vol over dead or chaotic", () => {
    const mid = scorePair(base({ volFraction: 0.03 }), 1e7).score;
    const dead = scorePair(base({ volFraction: 0.001 }), 1e7).score;
    const chaos = scorePair(base({ volFraction: 0.25 }), 1e7).score;
    expect(mid).toBeGreaterThan(dead);
    expect(mid).toBeGreaterThan(chaos);
  });
});

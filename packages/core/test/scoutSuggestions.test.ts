import { describe, it, expect } from "vitest";
import type { ScoutFeatures } from "@charmonium/shared";
import {
  suggestMmSettings,
  suggestMmSettingsFromCandidate,
  featuresFromScoutMetrics,
} from "../src/scoutSuggestions.ts";

function base(over: Partial<ScoutFeatures> = {}): ScoutFeatures {
  return {
    market: "BTC-USD",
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

describe("suggestMmSettings", () => {
  it("suggests Aggressive + neutral on tight deep sweet-vol book", () => {
    const s = suggestMmSettings(base());
    expect(s.mode).toBe("aggressive");
    expect(s.bias).toBe("neutral");
    expect(s.referenceMode).toBe("microprice");
    expect(s.leverage).toBe(5);
    expect(s.stopLossPercent).toBe(5);
    expect(s.reasons.mode.toLowerCase()).toContain("aggressive");
  });

  it("avoids Aggressive when vol elevated; prefers Normal", () => {
    const s = suggestMmSettings(base({ volFraction: 0.1, tradesPerMin: 20 }));
    expect(s.mode).toBe("normal");
    expect(s.leverage).toBeLessThanOrEqual(3);
    expect(s.reasons.mode.toLowerCase()).toContain("normal");
  });

  it("suggests Passive on chaotic + thin book", () => {
    const s = suggestMmSettings(
      base({
        volFraction: 0.22,
        depthNearMidUsd: 2_000,
        spreadBps: 20,
        tradesPerMin: 1,
      }),
    );
    expect(s.mode).toBe("passive");
    expect(s.referenceMode).toBe("mid");
    expect(s.leverage).toBe(2);
    expect(s.stopLossPercent).toBe(3);
  });

  it("tilts bias from imbalance", () => {
    const long = suggestMmSettings(base({ imbalance: 0.4 }));
    expect(long.bias).toBe("long");
    expect(long.reasons.bias.toLowerCase()).toContain("long");

    const short = suggestMmSettings(base({ imbalance: -0.4 }));
    expect(short.bias).toBe("short");
  });

  it("keeps neutral bias when only abs funding elevated", () => {
    const s = suggestMmSettings(
      base({ imbalance: 0.05, absFunding: 0.0006 }),
    );
    expect(s.bias).toBe("neutral");
    expect(s.reasons.bias.toLowerCase()).toMatch(/funding|neutral/);
  });

  it("works from candidate metrics bag", () => {
    const f = base({ spreadBps: 18, depthNearMidUsd: 4_000 });
    const fromFeat = suggestMmSettings(f);
    const fromCand = suggestMmSettingsFromCandidate({
      market: f.market,
      metrics: {
        spreadBps: f.spreadBps,
        depthNearMidUsd: f.depthNearMidUsd,
        imbalance: f.imbalance,
        volFraction: f.volFraction,
        tradesPerMin: f.tradesPerMin,
        absFunding: f.absFunding,
        adverseJumpFraction: f.adverseJumpFraction,
      },
    });
    expect(fromCand.mode).toBe(fromFeat.mode);
    expect(fromCand.bias).toBe(fromFeat.bias);
    expect(featuresFromScoutMetrics("X", { spreadBps: 1 }).spreadBps).toBe(1);
  });
});

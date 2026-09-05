import { describe, it, expect } from "vitest";
import { estimate, estimatedFeeSpend } from "../src/estimator.ts";
import type { EstimateInput } from "@charmonium/shared";

const base: EstimateInput = {
  capital: 10_000,
  leverage: 1,
  mode: "normal",
  makerFeeBps: 1.5,
  takerFeeBps: 3.5,
  durationHours: 24,
};

describe("estimate", () => {
  it("returns positive volume and CPM", () => {
    const r = estimate(base);
    expect(r.expectedVolume).toBeGreaterThan(0);
    expect(r.estimatedCPM).toBeGreaterThan(0);
    expect(r.turnoverPerHour).toBeGreaterThan(0);
  });

  it("brackets the mid with a low/high confidence band", () => {
    const r = estimate(base);
    expect(r.expectedVolumeLow).toBeGreaterThanOrEqual(0);
    expect(r.expectedVolumeLow).toBeLessThan(r.expectedVolume);
    expect(r.expectedVolumeHigh).toBeGreaterThan(r.expectedVolume);
  });

  it("reproduces the Arbital anchor: $5 · 5× · 24h Normal ~ $7–11k", () => {
    const r = estimate({ ...base, capital: 5, leverage: 5, mode: "normal" });
    expect(r.expectedVolumeLow).toBeGreaterThan(6_000);
    expect(r.expectedVolumeLow).toBeLessThan(8_000);
    expect(r.expectedVolumeHigh).toBeGreaterThan(9_500);
    expect(r.expectedVolumeHigh).toBeLessThan(12_000);
  });

  it("aggressive and normal land in the same believable band (not multiples apart)", () => {
    const in5 = { ...base, capital: 5, leverage: 5 };
    const agg = estimate({ ...in5, mode: "aggressive" });
    const nrm = estimate({ ...in5, mode: "normal" });
    const ratio = agg.expectedVolume / nrm.expectedVolume;
    expect(ratio).toBeGreaterThan(0.5);
    expect(ratio).toBeLessThan(2);
  });

  it("aggressive generates more volume than passive", () => {
    const agg = estimate({ ...base, mode: "aggressive" });
    const pas = estimate({ ...base, mode: "passive" });
    expect(agg.expectedVolume).toBeGreaterThan(pas.expectedVolume);
  });

  it("volume scales linearly with capital", () => {
    const a = estimate({ ...base, capital: 10_000 });
    const b = estimate({ ...base, capital: 20_000 });
    expect(b.expectedVolume).toBeCloseTo(a.expectedVolume * 2, 0);
  });

  it("volume scales linearly with leverage", () => {
    const a = estimate({ ...base, leverage: 1 });
    const b = estimate({ ...base, leverage: 3 });
    expect(b.expectedVolume).toBeCloseTo(a.expectedVolume * 3, 0);
  });

  it("volume scales linearly with duration", () => {
    const a = estimate({ ...base, durationHours: 12 });
    const b = estimate({ ...base, durationHours: 24 });
    expect(b.expectedVolume).toBeCloseTo(a.expectedVolume * 2, 0);
  });

  it("CPM at near-zero taker leak approaches maker*100", () => {
    const r = estimate(base, 0);
    expect(r.estimatedCPM).toBeCloseTo(1.5 * 100, 5); // $150/1M all-maker
  });

  it("CPM rises with taker leak", () => {
    const low = estimate(base, 0);
    const high = estimate(base, 0.5);
    expect(high.estimatedCPM).toBeGreaterThan(low.estimatedCPM);
  });

  it("all-maker CPM matches the observed ~$150/1M floor for a single side", () => {
    // both sides maker at 1.5bp => $150/1M per side; two-sided round-trip
    // cost is captured per-fill, so estimator reports per-side bps*100.
    const r = estimate({ ...base, makerFeeBps: 1.5, takerFeeBps: 3.5 }, 0);
    expect(r.estimatedCPM).toBe(150);
  });
});

describe("estimatedFeeSpend", () => {
  it("computes fee spend from volume and CPM", () => {
    expect(estimatedFeeSpend(1_000_000, 300)).toBe(300);
    expect(estimatedFeeSpend(500_000, 300)).toBe(150);
  });
});

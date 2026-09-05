import { describe, it, expect } from "vitest";
import { computeCpmMetrics, roundCpm } from "../src/cpm.ts";
import { resolveModeParams, MODE_PARAMS } from "../src/params.ts";
import type { BotConfig } from "@charmonium/shared";

describe("computeCpmMetrics", () => {
  it("returns zeros when volume is zero", () => {
    const m = computeCpmMetrics({
      volume: 0,
      feesTotal: 1,
      realizedPnl: 0,
      unrealizedPnl: 0,
    });
    expect(m.feeCPM).toBe(0);
    expect(m.allInCPM).toBe(0);
  });

  it("feeCPM = fees/volume*1e6 (known fixture)", () => {
    // $0.15 fees on $1,000 volume => $150 / $1M
    const m = computeCpmMetrics({
      volume: 1_000,
      feesTotal: 0.15,
      realizedPnl: 0,
      unrealizedPnl: 0,
    });
    expect(roundCpm(m.feeCPM)).toBe(150);
    expect(roundCpm(m.allInCPM)).toBe(150);
    expect(m.realizedCPM).toBe(m.feeCPM);
    expect(m.netCPM).toBe(m.allInCPM);
  });

  it("allInCPM subtracts trading PnL (positive PnL lowers cost)", () => {
    // fees 0.15, realized +0.05, unrealized +0.02 on $1k vol
    // all-in cost = 0.15 - 0.05 - 0.02 = 0.08 => CPM 80
    const m = computeCpmMetrics({
      volume: 1_000,
      feesTotal: 0.15,
      realizedPnl: 0.05,
      unrealizedPnl: 0.02,
    });
    expect(roundCpm(m.feeCPM)).toBe(150);
    expect(roundCpm(m.allInCPM)).toBe(80);
  });

  it("allInCPM rises when inventory loses money", () => {
    // fees 0.15, realized 0, unrealized -0.25 => cost 0.40 => CPM 400
    const m = computeCpmMetrics({
      volume: 1_000,
      feesTotal: 0.15,
      realizedPnl: 0,
      unrealizedPnl: -0.25,
    });
    expect(roundCpm(m.feeCPM)).toBe(150);
    expect(roundCpm(m.allInCPM)).toBe(400);
  });

  it("scales linearly with volume", () => {
    const a = computeCpmMetrics({
      volume: 500_000,
      feesTotal: 80,
      realizedPnl: 10,
      unrealizedPnl: -5,
    });
    // fee = 80/5e5*1e6 = 160; all-in = (80-10-(-5))/5e5*1e6 = 75/5e5*1e6 = 150
    expect(roundCpm(a.feeCPM)).toBe(160);
    expect(roundCpm(a.allInCPM)).toBe(150);
  });
});

describe("resolveModeParams", () => {
  const base: BotConfig = {
    venue: "paper",
    market: "BTC-USD.P",
    mode: "normal",
    bias: "neutral",
    referenceMode: "mid",
    capital: 1000,
    leverage: 1,
  };

  it("returns mode defaults when no overrides", () => {
    const m = resolveModeParams(base);
    expect(m.innerTicks).toBe(MODE_PARAMS.normal.innerTicks);
    expect(m.stepTicks).toBe(MODE_PARAMS.normal.stepTicks);
    expect(m.levels).toBe(MODE_PARAMS.normal.levels);
    expect(m.refreshMs).toBe(MODE_PARAMS.normal.refreshMs);
    expect(m.spreadBps).toBeUndefined();
  });

  it("applies Advanced overrides for spread/levels/refresh", () => {
    const m = resolveModeParams({
      ...base,
      spreadBps: 2.5,
      levels: 5,
      refreshMs: 1500,
    });
    expect(m.spreadBps).toBe(2.5);
    expect(m.levels).toBe(5);
    expect(m.refreshMs).toBe(1500);
    expect(m.innerTicks).toBe(MODE_PARAMS.normal.innerTicks);
    expect(m.stepTicks).toBe(MODE_PARAMS.normal.stepTicks);
  });
});

import { describe, it, expect } from "vitest";
import { evaluateRisk } from "../src/risk.ts";
import type { RiskState } from "../src/risk.ts";
import { IMBALANCE_WARN_PCT } from "../src/params.ts";
import type { BotConfig } from "@charmonium/shared";

const cfg: BotConfig = {
  venue: "ondo",
  market: "BTC-USD.P",
  mode: "normal",
  bias: "neutral",
  referenceMode: "mid",
  capital: 10_000,
  leverage: 1,
};

const clean: RiskState = {
  feesTotal: 0,
  realizedPnl: 0,
  unrealizedPnl: 0,
  imbalancePct: 0,
  capital: 10_000,
};

describe("evaluateRisk", () => {
  it("does not halt a healthy state", () => {
    expect(evaluateRisk(clean, cfg)).toEqual({ halt: false });
  });

  it("halts when fees alone reach the budget cap", () => {
    const v = evaluateRisk({ ...clean, feesTotal: 50 }, { ...cfg, budgetCap: 50 });
    expect(v.halt).toBe(true);
    expect(v.reason).toMatch(/budget/i);
  });

  it("counts PnL losses toward the budget cap but not gains", () => {
    const loss = evaluateRisk(
      { ...clean, feesTotal: 10, realizedPnl: -45 },
      { ...cfg, budgetCap: 50 },
    );
    expect(loss.halt).toBe(true); // 10 + 45 = 55 >= 50

    const gain = evaluateRisk(
      { ...clean, feesTotal: 10, realizedPnl: 1000 },
      { ...cfg, budgetCap: 50 },
    );
    expect(gain.halt).toBe(false); // gains don't offset the fee budget
  });

  it("includes unrealized PnL in the drawdown", () => {
    const v = evaluateRisk(
      { ...clean, feesTotal: 5, unrealizedPnl: -50 },
      { ...cfg, budgetCap: 50 },
    );
    expect(v.halt).toBe(true); // 5 + 50 = 55 >= 50
  });

  it("halts on a stop-loss breach measured against capital", () => {
    // 10% stop of 10_000 => 1000 threshold
    const v = evaluateRisk(
      { ...clean, realizedPnl: -1000 },
      { ...cfg, stopLossPercent: 10 },
    );
    expect(v.halt).toBe(true);
    expect(v.reason).toMatch(/stop-loss/i);
  });

  it("does not stop-loss just under the threshold", () => {
    const v = evaluateRisk(
      { ...clean, realizedPnl: -999 },
      { ...cfg, stopLossPercent: 10 },
    );
    expect(v.halt).toBe(false);
  });

  it("warns (without halting) on inventory imbalance over the threshold", () => {
    const v = evaluateRisk({ ...clean, imbalancePct: IMBALANCE_WARN_PCT + 1 }, cfg);
    expect(v.halt).toBe(false);
    expect(v.warning).toMatch(/imbalance/i);
  });

  it("does not warn at or under the imbalance threshold", () => {
    const v = evaluateRisk({ ...clean, imbalancePct: IMBALANCE_WARN_PCT }, cfg);
    expect(v.warning).toBeUndefined();
  });

  it("prefers a hard halt over an imbalance warning", () => {
    const v = evaluateRisk(
      { ...clean, feesTotal: 100, imbalancePct: 90 },
      { ...cfg, budgetCap: 50 },
    );
    expect(v.halt).toBe(true);
    expect(v.reason).toBeDefined();
  });

  it("stop-loss uses margin capital even when leverage multiplies notionals", () => {
    // Engine must pass cfg.capital (margin), not capital*leverage.
    // 10% of 10_000 = 1000; loss of 999 must NOT halt.
    const v = evaluateRisk(
      { ...clean, capital: 10_000, realizedPnl: -999 },
      { ...cfg, leverage: 5, stopLossPercent: 10 },
    );
    expect(v.halt).toBe(false);
    const hit = evaluateRisk(
      { ...clean, capital: 10_000, realizedPnl: -1000 },
      { ...cfg, leverage: 5, stopLossPercent: 10 },
    );
    expect(hit.halt).toBe(true);
  });
});

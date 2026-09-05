import { describe, it, expect } from "vitest";
import { inventoryState, inventorySkew } from "../src/inventory.ts";
import { BIAS_PARAMS, INVENTORY_CAP_FRACTION } from "../src/params.ts";

const deployed = 10_000;
const mark = 100;

describe("inventoryState", () => {
  it("reports flat when there is no position", () => {
    const s = inventoryState(0, mark, deployed, BIAS_PARAMS.neutral);
    expect(s.netNotional).toBe(0);
    expect(s.imbalancePct).toBe(0);
    expect(s.suppress).toBeUndefined();
    expect(s.capNotional).toBe(deployed * INVENTORY_CAP_FRACTION);
  });

  it("neutral bias targets flat", () => {
    const s = inventoryState(10, mark, deployed, BIAS_PARAMS.neutral);
    expect(s.targetNotional).toBe(0);
  });

  it("long bias targets a positive notional", () => {
    const s = inventoryState(0, mark, deployed, BIAS_PARAMS.long);
    // cap * 40/100
    expect(s.targetNotional).toBeCloseTo(s.capNotional * 0.4, 6);
  });

  it("short bias targets a negative notional", () => {
    const s = inventoryState(0, mark, deployed, BIAS_PARAMS.short);
    expect(s.targetNotional).toBeCloseTo(-s.capNotional * 0.4, 6);
  });

  it("computes imbalance as percent of deployed notional", () => {
    const s = inventoryState(10, mark, deployed, BIAS_PARAMS.neutral); // 1000 / 10000
    expect(s.imbalancePct).toBeCloseTo(10, 6);
  });

  it("suppresses buys at/over the long cap", () => {
    const capSize = (deployed * INVENTORY_CAP_FRACTION) / mark; // notional cap -> size
    const s = inventoryState(capSize, mark, deployed, BIAS_PARAMS.neutral);
    expect(s.suppress).toBe("buy");
  });

  it("suppresses sells at/over the short cap", () => {
    const capSize = (deployed * INVENTORY_CAP_FRACTION) / mark;
    const s = inventoryState(-capSize, mark, deployed, BIAS_PARAMS.neutral);
    expect(s.suppress).toBe("sell");
  });
});

describe("inventorySkew", () => {
  const base = { bid: 1, ask: 1 };

  it("leaves quotes unchanged when net equals target", () => {
    const inv = inventoryState(0, mark, deployed, BIAS_PARAMS.neutral);
    expect(inventorySkew(base, inv)).toEqual(base);
  });

  it("shrinks the bid when too long", () => {
    // strongly long, neutral target => dev > 0 => shrink bid, ask untouched
    const inv = inventoryState(40, mark, deployed, BIAS_PARAMS.neutral);
    const out = inventorySkew(base, inv);
    expect(out.bid).toBeLessThan(base.bid);
    expect(out.ask).toBe(base.ask);
  });

  it("shrinks the ask when too short", () => {
    const inv = inventoryState(-40, mark, deployed, BIAS_PARAMS.neutral);
    const out = inventorySkew(base, inv);
    expect(out.ask).toBeLessThan(base.ask);
    expect(out.bid).toBe(base.bid);
  });

  it("lean is bounded by MAX_LEAN (0.6) at full deviation", () => {
    // net notional a full cap beyond target => dev clamps to 1
    const capSize = (deployed * INVENTORY_CAP_FRACTION) / mark;
    const inv = inventoryState(capSize, mark, deployed, BIAS_PARAMS.neutral);
    const out = inventorySkew(base, inv);
    expect(out.bid).toBeCloseTo(0.4, 6); // 1 - 0.6
  });
});

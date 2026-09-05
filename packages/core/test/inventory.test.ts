import { describe, it, expect } from "vitest";
import { inventoryState, inventorySkew } from "../src/inventory.ts";
import {
  BIAS_PARAMS,
  INVENTORY_CAP_FRACTION,
  ENTRY_SIZE_MIN_FACTOR,
  EXIT_SIZE_MAX_FACTOR,
} from "../src/params.ts";

const deployed = 10_000;
const mark = 100;

describe("inventoryState", () => {
  it("reports flat when there is no position", () => {
    const s = inventoryState(0, mark, deployed, BIAS_PARAMS.neutral);
    expect(s.netNotional).toBe(0);
    expect(s.imbalancePct).toBe(0);
    expect(s.suppress).toBeUndefined();
    expect(s.dev).toBe(0);
    expect(s.urgency).toBe("mild");
    expect(s.reduceOnlyExit).toBe(false);
    expect(s.capNotional).toBe(deployed * INVENTORY_CAP_FRACTION);
  });

  it("neutral bias targets flat", () => {
    const s = inventoryState(10, mark, deployed, BIAS_PARAMS.neutral);
    expect(s.targetNotional).toBe(0);
  });

  it("long bias targets a positive notional", () => {
    const s = inventoryState(0, mark, deployed, BIAS_PARAMS.long);
    expect(s.targetNotional).toBeCloseTo(s.capNotional * 0.4, 6);
  });

  it("short bias targets a negative notional", () => {
    const s = inventoryState(0, mark, deployed, BIAS_PARAMS.short);
    expect(s.targetNotional).toBeCloseTo(-s.capNotional * 0.4, 6);
  });

  it("computes imbalance as percent of deployed notional", () => {
    const s = inventoryState(10, mark, deployed, BIAS_PARAMS.neutral);
    expect(s.imbalancePct).toBeCloseTo(10, 6);
  });

  it("suppresses buys at/over the long cap but never the exit (sell) side", () => {
    const capSize = (deployed * INVENTORY_CAP_FRACTION) / mark;
    const s = inventoryState(capSize, mark, deployed, BIAS_PARAMS.neutral);
    expect(s.suppress).toBe("buy");
    expect(s.exitSide).toBe("sell");
    expect(s.suppress).not.toBe(s.exitSide);
  });

  it("suppresses sells at/over the short cap but never the exit (buy) side", () => {
    const capSize = (deployed * INVENTORY_CAP_FRACTION) / mark;
    const s = inventoryState(-capSize, mark, deployed, BIAS_PARAMS.neutral);
    expect(s.suppress).toBe("sell");
    expect(s.exitSide).toBe("buy");
    expect(s.suppress).not.toBe(s.exitSide);
  });

  it("maps |dev| to urgency tiers", () => {
    const capSize = (deployed * INVENTORY_CAP_FRACTION) / mark;
    // |dev| = 0.2 → mild
    expect(
      inventoryState(capSize * 0.2, mark, deployed, BIAS_PARAMS.neutral).urgency,
    ).toBe("mild");
    // |dev| = 0.3 → join
    expect(
      inventoryState(capSize * 0.3, mark, deployed, BIAS_PARAMS.neutral).urgency,
    ).toBe("join");
    // |dev| = 0.6 → improve (+ reduceOnlyExit)
    const hi = inventoryState(capSize * 0.6, mark, deployed, BIAS_PARAMS.neutral);
    expect(hi.urgency).toBe("improve");
    expect(hi.reduceOnlyExit).toBe(true);
    expect(hi.suppress).toBe("buy"); // entry suppressed at improve
  });

  it("force_flatten when unrealized bleed exceeds soft circuit", () => {
    const capSize = (deployed * INVENTORY_CAP_FRACTION) / mark;
    // |dev| = 0.3 (join) + loss 2% of capital 10000 = 200
    const s = inventoryState(capSize * 0.3, mark, deployed, BIAS_PARAMS.neutral, INVENTORY_CAP_FRACTION, {
      unrealizedPnl: -200,
      capital: 10_000,
    });
    expect(s.urgency).toBe("force_flatten");
    expect(s.reduceOnlyExit).toBe(true);
  });
});

describe("inventorySkew", () => {
  const base = { bid: 1, ask: 1 };

  it("leaves quotes unchanged when net equals target", () => {
    const inv = inventoryState(0, mark, deployed, BIAS_PARAMS.neutral);
    expect(inventorySkew(base, inv)).toEqual(base);
  });

  it("shrinks the bid and grows the ask when too long", () => {
    const inv = inventoryState(40, mark, deployed, BIAS_PARAMS.neutral);
    const out = inventorySkew(base, inv);
    expect(out.bid).toBeLessThan(base.bid);
    expect(out.ask).toBeGreaterThan(base.ask);
  });

  it("shrinks the ask and grows the bid when too short", () => {
    const inv = inventoryState(-40, mark, deployed, BIAS_PARAMS.neutral);
    const out = inventorySkew(base, inv);
    expect(out.ask).toBeLessThan(base.ask);
    expect(out.bid).toBeGreaterThan(base.bid);
  });

  it("entry can approach min factor and exit approaches max at full deviation", () => {
    const capSize = (deployed * INVENTORY_CAP_FRACTION) / mark;
    const inv = inventoryState(capSize, mark, deployed, BIAS_PARAMS.neutral);
    const out = inventorySkew(base, inv);
    expect(out.bid).toBeCloseTo(ENTRY_SIZE_MIN_FACTOR, 6);
    expect(out.ask).toBeCloseTo(EXIT_SIZE_MAX_FACTOR, 6);
  });
});

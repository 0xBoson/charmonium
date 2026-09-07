import { describe, it, expect } from "vitest";
import { inventoryState, inventorySkew, clampEntryExposure } from "../src/inventory.ts";
import {
  BIAS_PARAMS,
  INVENTORY_CAP_FRACTION,
  ENTRY_SIZE_MIN_FACTOR,
  EXIT_SIZE_MAX_FACTOR,
  URGENCY_JOIN_DEV,
  URGENCY_IMPROVE_DEV,
  INVENTORY_BLEED_FRACTION,
  INVENTORY_CAP_FRACTION_FEE_FREE,
  SOFT_UNSTICK_ADVERSE_BPS,
  SOFT_UNSTICK_IMPROVE_BPS,
  SOFT_UNSTICK_MIN_DEV,
  SOFT_UNSTICK_PAUSE_ENTRY_DEV,
} from "../src/params.ts";
import { adverseInventoryBps } from "../src/inventory.ts";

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

  it("maps |dev| to urgency tiers (v1.1.2 restored 0.25 / 0.50)", () => {
    const capSize = (deployed * INVENTORY_CAP_FRACTION) / mark;
    // |dev| = 0.10 → mild (< 0.25 join)
    expect(
      inventoryState(capSize * 0.1, mark, deployed, BIAS_PARAMS.neutral).urgency,
    ).toBe("mild");
    // |dev| = 0.20 → mild (< 0.25)
    expect(
      inventoryState(capSize * 0.2, mark, deployed, BIAS_PARAMS.neutral).urgency,
    ).toBe("mild");
    // |dev| = 0.30 → join (≥ 0.25, < 0.50 improve)
    expect(
      inventoryState(capSize * 0.3, mark, deployed, BIAS_PARAMS.neutral).urgency,
    ).toBe("join");
    // |dev| = 0.55 → improve (+ reduceOnlyExit)
    const hi = inventoryState(capSize * 0.55, mark, deployed, BIAS_PARAMS.neutral);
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

  it("soft-stop pacing is disabled (v1.1.2) even at full stop budget", () => {
    const capSize = (deployed * INVENTORY_CAP_FRACTION) / mark;
    // Mild |dev|=0.1; drawdown = 100% of $1 stop — must NOT escalate (Infinity gate)
    const s = inventoryState(
      capSize * 0.1,
      mark,
      deployed,
      BIAS_PARAMS.neutral,
      INVENTORY_CAP_FRACTION,
      { drawdown: 1, stopLossDollars: 1, unrealizedPnl: -0.5, capital: 10 },
    );
    expect(s.urgency).toBe("mild");
    expect(s.reduceOnlyExit).toBe(false);
    expect(s.suppress).toBeUndefined();
  });

  it("drawdown below stop still leaves mild |dev| alone (soft-stop inert)", () => {
    const capSize = (deployed * INVENTORY_CAP_FRACTION) / mark;
    const s = inventoryState(
      capSize * 0.1,
      mark,
      deployed,
      BIAS_PARAMS.neutral,
      INVENTORY_CAP_FRACTION,
      { drawdown: 0.49, stopLossDollars: 1 },
    );
    expect(s.urgency).toBe("mild");
    expect(s.suppress).toBeUndefined();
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

describe("clampEntryExposure (Guéant Q)", () => {
  it("will not place entry that breaches cap given existing position", () => {
    const capFrac = 0.20;
    const capNotional = deployed * capFrac;
    // Position at 80% of Q; entry ladder would add far more than remaining room.
    const netSize = (capNotional * 0.8) / mark;
    const inv = inventoryState(netSize, mark, deployed, BIAS_PARAMS.neutral, capFrac);
    expect(inv.entrySide).toBe("buy");
    const fatEntry = [
      { side: "buy" as const, price: mark - 1, size: 50 }, // 50*99 ≈ 4950 >> remaining
      { side: "buy" as const, price: mark - 2, size: 50 },
      { side: "sell" as const, price: mark + 1, size: 10 }, // exit — must survive
    ];
    const out = clampEntryExposure(fatEntry, inv, { baseIncrement: 0.0001 });
    const buys = out.filter((q) => q.side === "buy");
    const sells = out.filter((q) => q.side === "sell");
    expect(sells).toHaveLength(1);
    expect(sells[0]!.size).toBe(10);
    const entryNotional = buys.reduce((s, q) => s + q.price * q.size, 0);
    const remaining = inv.capNotional * 0.98 - inv.netNotional; // default 2% buffer
    expect(entryNotional).toBeLessThanOrEqual(remaining + 1e-6);
    expect(inv.netNotional + entryNotional).toBeLessThanOrEqual(inv.capNotional + 1e-6);
  });

  it("skips all entry when already at/over cap", () => {
    const capSize = (deployed * INVENTORY_CAP_FRACTION) / mark;
    const inv = inventoryState(capSize, mark, deployed, BIAS_PARAMS.neutral);
    expect(inv.suppress).toBe("buy");
    const quotes = [
      { side: "buy" as const, price: 99, size: 1 },
      { side: "sell" as const, price: 101, size: 1 },
    ];
    // Position already at Q → remaining entry budget is 0; exit must survive.
    const out = clampEntryExposure(quotes, { ...inv, suppress: undefined }, {});
    expect(out.filter((q) => q.side === "buy")).toHaveLength(0);
    expect(out.filter((q) => q.side === "sell")).toHaveLength(1);
  });
});



describe("soft unstick / TreadFi Grid Reset analogue (v1.2.0)", () => {
  it("adverseInventoryBps: long hurt when mid falls; short when mid rises", () => {
    expect(adverseInventoryBps(1, 100, 99)).toBeCloseTo(100, 6); // 100 bps
    expect(adverseInventoryBps(1, 100, 101)).toBe(0);
    expect(adverseInventoryBps(-1, 100, 101)).toBeCloseTo(100, 6);
    expect(adverseInventoryBps(-1, 100, 99)).toBe(0);
    expect(adverseInventoryBps(0, 100, 90)).toBe(0);
    expect(adverseInventoryBps(1, undefined, 90)).toBe(0);
  });

  it("mild |dev| + adverse mid ≥ threshold → join soft-unstick (exit escalates)", () => {
    const capSize = (deployed * INVENTORY_CAP_FRACTION) / mark;
    // |dev|=0.10 < join 0.25; without soft-unstick would stay mild
    const size = capSize * 0.1;
    expect(size / capSize).toBeGreaterThanOrEqual(SOFT_UNSTICK_MIN_DEV);
    const avgEntry = mark; // entry at 100
    // 12 bps adverse on long: mid = 100 * (1 - 0.0012) = 99.88
    const mid = mark * (1 - (SOFT_UNSTICK_ADVERSE_BPS + 2) / 10_000);
    const s = inventoryState(size, mid, deployed, BIAS_PARAMS.neutral, INVENTORY_CAP_FRACTION, {
      avgEntry,
    });
    expect(s.adverseBps).toBeGreaterThanOrEqual(SOFT_UNSTICK_ADVERSE_BPS);
    expect(s.softUnstick).toBe(true);
    expect(s.urgency).toBe("join");
    expect(s.exitSide).toBe("sell");
    expect(s.reduceOnlyExit).toBe(true);
    // |dev|~0.1 < pause threshold → entry still allowed
    expect(s.suppress).toBeUndefined();
  });

  it("deeper adverse → improve soft-unstick (−1 tick exit path)", () => {
    const capSize = (deployed * INVENTORY_CAP_FRACTION) / mark;
    const size = capSize * 0.12;
    const avgEntry = mark;
    const mid = mark * (1 - (SOFT_UNSTICK_IMPROVE_BPS + 1) / 10_000);
    const s = inventoryState(size, mid, deployed, BIAS_PARAMS.neutral, INVENTORY_CAP_FRACTION, {
      avgEntry,
    });
    expect(s.softUnstick).toBe(true);
    expect(s.urgency).toBe("improve");
    expect(s.suppress).toBe("buy"); // improve suppresses entry
  });

  it("no soft-unstick when mid favorable even with material inventory", () => {
    const capSize = (deployed * INVENTORY_CAP_FRACTION) / mark;
    const size = capSize * 0.15;
    const s = inventoryState(size, mark * 1.01, deployed, BIAS_PARAMS.neutral, INVENTORY_CAP_FRACTION, {
      avgEntry: mark,
    });
    expect(s.adverseBps).toBe(0);
    expect(s.softUnstick).toBe(false);
    expect(s.urgency).toBe("mild");
  });

  it("soft-unstick + high |dev| pauses entry (TreadFi pause-on-exposure)", () => {
    const capSize = (deployed * INVENTORY_CAP_FRACTION) / mark;
    const size = capSize * Math.max(SOFT_UNSTICK_PAUSE_ENTRY_DEV, 0.36);
    // Keep |dev| in join band via soft-unstick (not improve-from-dev alone):
    // |dev|=0.36 is join (<0.50); adverse triggers soft-unstick join + pause
    const avgEntry = mark;
    const mid = mark * (1 - (SOFT_UNSTICK_ADVERSE_BPS + 2) / 10_000);
    const s = inventoryState(size, mid, deployed, BIAS_PARAMS.neutral, INVENTORY_CAP_FRACTION, {
      avgEntry,
    });
    expect(s.softUnstick).toBe(true);
    expect(Math.abs(s.dev)).toBeGreaterThanOrEqual(SOFT_UNSTICK_PAUSE_ENTRY_DEV);
    expect(s.suppress).toBe("buy");
    expect(s.exitSide).toBe("sell");
  });

  it("exports researched default thresholds", () => {
    expect(SOFT_UNSTICK_ADVERSE_BPS).toBe(10);
    expect(SOFT_UNSTICK_IMPROVE_BPS).toBe(20);
    expect(SOFT_UNSTICK_MIN_DEV).toBe(0.08);
    expect(SOFT_UNSTICK_PAUSE_ENTRY_DEV).toBe(0.35);
  });
});

describe("v1.1.2 param constants", () => {
  it("restores volume capacity (undo 1.1.1 strangling)", () => {
    expect(URGENCY_JOIN_DEV).toBe(0.25);
    expect(URGENCY_IMPROVE_DEV).toBe(0.50);
    expect(INVENTORY_BLEED_FRACTION).toBe(0.015);
    expect(INVENTORY_CAP_FRACTION_FEE_FREE).toBe(0.20);
  });
});

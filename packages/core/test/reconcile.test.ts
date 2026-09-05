import { describe, it, expect } from "vitest";
import { reconcile } from "../src/reconcile.ts";
import type { DesiredQuote, RestingQuote } from "../src/reconcile.ts";

const opts = { tickSize: 0.01 };

describe("reconcile", () => {
  it("places everything when nothing is resting", () => {
    const desired: DesiredQuote[] = [
      { side: "buy", price: 99.9, size: 1 },
      { side: "sell", price: 100.1, size: 1 },
    ];
    const plan = reconcile(desired, [], opts);
    expect(plan.place).toHaveLength(2);
    expect(plan.cancel).toHaveLength(0);
    expect(plan.keep).toHaveLength(0);
  });

  it("cancels everything when nothing is desired", () => {
    const resting: RestingQuote[] = [
      { orderId: "a", side: "buy", price: 99.9, size: 1 },
      { orderId: "b", side: "sell", price: 100.1, size: 1 },
    ];
    const plan = reconcile([], resting, opts);
    expect(plan.cancel).toEqual(["a", "b"]);
    expect(plan.place).toHaveLength(0);
  });

  it("keeps a resting order whose price and size still match (no churn)", () => {
    const desired: DesiredQuote[] = [{ side: "buy", price: 99.9, size: 1 }];
    const resting: RestingQuote[] = [
      { orderId: "a", side: "buy", price: 99.9, size: 1 },
    ];
    const plan = reconcile(desired, resting, opts);
    expect(plan.keep).toEqual([{ orderId: "a", desired: desired[0] }]);
    expect(plan.place).toHaveLength(0);
    expect(plan.cancel).toHaveLength(0);
  });

  it("keeps within one tick of drift", () => {
    const desired: DesiredQuote[] = [{ side: "buy", price: 99.9, size: 1 }];
    const resting: RestingQuote[] = [
      { orderId: "a", side: "buy", price: 99.91, size: 1 },
    ];
    const plan = reconcile(desired, resting, opts);
    expect(plan.keep).toHaveLength(1);
    expect(plan.cancel).toHaveLength(0);
  });

  it("replaces when price drifts beyond the tolerance", () => {
    const desired: DesiredQuote[] = [{ side: "buy", price: 99.9, size: 1 }];
    const resting: RestingQuote[] = [
      { orderId: "a", side: "buy", price: 99.8, size: 1 },
    ];
    const plan = reconcile(desired, resting, opts);
    expect(plan.cancel).toEqual(["a"]);
    expect(plan.place).toEqual(desired);
    expect(plan.keep).toHaveLength(0);
  });

  it("replaces when size drifts beyond sizeTolFrac even if price matches", () => {
    const desired: DesiredQuote[] = [{ side: "buy", price: 99.9, size: 2 }];
    const resting: RestingQuote[] = [
      { orderId: "a", side: "buy", price: 99.9, size: 1 }, // 50% drift > 25%
    ];
    const plan = reconcile(desired, resting, opts);
    expect(plan.cancel).toEqual(["a"]);
    expect(plan.place).toEqual(desired);
  });

  it("keeps when size drift is within sizeTolFrac", () => {
    const desired: DesiredQuote[] = [{ side: "buy", price: 99.9, size: 1 }];
    const resting: RestingQuote[] = [
      { orderId: "a", side: "buy", price: 99.9, size: 0.9 }, // 10% drift < 25%
    ];
    const plan = reconcile(desired, resting, opts);
    expect(plan.keep).toHaveLength(1);
  });

  it("does not match a buy quote to a sell resting order", () => {
    const desired: DesiredQuote[] = [{ side: "buy", price: 100, size: 1 }];
    const resting: RestingQuote[] = [
      { orderId: "a", side: "sell", price: 100, size: 1 },
    ];
    const plan = reconcile(desired, resting, opts);
    expect(plan.place).toEqual(desired);
    expect(plan.cancel).toEqual(["a"]);
    expect(plan.keep).toHaveLength(0);
  });

  it("matches each desired quote to the nearest resting order", () => {
    const desired: DesiredQuote[] = [
      { side: "buy", price: 100.0, size: 1 },
      { side: "buy", price: 99.98, size: 1 },
    ];
    const resting: RestingQuote[] = [
      { orderId: "far", side: "buy", price: 99.98, size: 1 },
      { orderId: "near", side: "buy", price: 100.0, size: 1 },
    ];
    const plan = reconcile(desired, resting, opts);
    // Each desired keeps the order at its own price; both preserved.
    expect(plan.keep.map((k) => k.orderId).sort()).toEqual(["far", "near"]);
    expect(plan.place).toHaveLength(0);
    expect(plan.cancel).toHaveLength(0);
  });

  it("cancels a surplus resting order not claimed by any desired quote", () => {
    const desired: DesiredQuote[] = [{ side: "buy", price: 100, size: 1 }];
    const resting: RestingQuote[] = [
      { orderId: "keep", side: "buy", price: 100, size: 1 },
      { orderId: "surplus", side: "buy", price: 99.5, size: 1 },
    ];
    const plan = reconcile(desired, resting, opts);
    expect(plan.keep.map((k) => k.orderId)).toEqual(["keep"]);
    expect(plan.cancel).toEqual(["surplus"]);
  });
});

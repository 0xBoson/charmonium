import { describe, it, expect } from "vitest";
import { OrderRegistry } from "../src/orders.ts";
import type { OrderReq, OrderAck, OpenOrder } from "@charmonium/shared";

const req = (over: Partial<OrderReq> = {}): OrderReq => ({
  side: "buy",
  market: "BTC-USD.P",
  type: "limit",
  price: "50000",
  size: "0.01",
  postOnly: true,
  clientOrderId: "c1",
  ...over,
});

describe("OrderRegistry", () => {
  it("tracks intent, then binds orderId on ack", () => {
    const r = new OrderRegistry();
    r.track(req());
    expect(r.live()).toHaveLength(1);
    expect(r.live()[0]!.status).toBe("pending");

    r.applyAck({ orderId: "o1", clientOrderId: "c1", status: "open" });
    expect(r.liveIds()).toEqual(["o1"]);
    expect(r.live()[0]!.status).toBe("open");
  });

  it("marks rejected acks terminal", () => {
    const r = new OrderRegistry();
    r.track(req());
    r.applyAck({ orderId: "", clientOrderId: "c1", status: "rejected", error: "post-only cross" });
    expect(r.live()).toHaveLength(0);
    expect(r.all()[0]!.status).toBe("rejected");
  });

  it("folds a fill update to terminal", () => {
    const r = new OrderRegistry();
    r.track(req());
    r.applyAck({ orderId: "o1", clientOrderId: "c1", status: "open" });
    const upd: OpenOrder = {
      orderId: "o1",
      market: "BTC-USD.P",
      side: "buy",
      price: "50000",
      size: "0.01",
      status: "fullyFilled",
    };
    r.applyUpdate(upd);
    expect(r.live()).toHaveLength(0);
  });

  it("markAllCanceled clears live orders (kill switch invariant)", () => {
    const r = new OrderRegistry();
    r.track(req({ clientOrderId: "c1" }));
    r.track(req({ clientOrderId: "c2" }));
    r.applyAck({ orderId: "o1", clientOrderId: "c1", status: "open" });
    r.applyAck({ orderId: "o2", clientOrderId: "c2", status: "open" });
    expect(r.liveIds()).toHaveLength(2);

    r.markAllCanceled();
    expect(r.live()).toHaveLength(0);
    expect(r.liveIds()).toHaveLength(0);
  });

  it("ack without prior track still registers (reconnect safety)", () => {
    const r = new OrderRegistry();
    r.applyAck({ orderId: "o9", status: "open" });
    expect(r.liveIds()).toEqual(["o9"]);
  });

  it("prune drops old terminal orders but keeps live", () => {
    let t = 1_000_000;
    const r = new OrderRegistry(() => t);
    r.track(req({ clientOrderId: "c1" }));
    r.applyAck({ orderId: "o1", clientOrderId: "c1", status: "canceled" });
    r.track(req({ clientOrderId: "c2" }));
    r.applyAck({ orderId: "o2", clientOrderId: "c2", status: "open" });

    t += 10 * 60_000; // advance 10 min
    r.prune(5 * 60_000);
    expect(r.all().map((o) => o.orderId)).toEqual(["o2"]);
  });

  it("does not blank size with zero from WS update", () => {
    const r = new OrderRegistry();
    r.track(req({ clientOrderId: "c1", size: "0.0015" }));
    r.applyAck({ orderId: "o1", clientOrderId: "c1", status: "open" });
    expect(r.live()[0]!.size).toBe("0.0015");

    const upd: OpenOrder = {
      orderId: "o1",
      market: "BTC-USD.P",
      side: "buy",
      price: "50000",
      size: "0", // Arcus partial payload
      status: "open",
    };
    r.applyUpdate(upd);
    expect(r.live()[0]!.size).toBe("0.0015");
  });
});

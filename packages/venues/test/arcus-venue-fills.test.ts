import { describe, it, expect } from "vitest";
import { ArcusVenue } from "../src/arcus/arcus-venue.ts";
import type { Fill } from "@charmonium/shared";
import type { ArcusWsMessage } from "../src/arcus/ws.ts";

/** 32-byte signing key (hex) — never used for network I/O in these unit tests. */
const SIGNING_KEY = "11".repeat(32);

function venue(): ArcusVenue {
  return new ArcusVenue({
    network: "testnet",
    credentials: {
      signingKey: SIGNING_KEY,
      address: "0x1111111111111111111111111111111111111111",
      accountIndex: 0,
    },
  });
}

function rawFill(overrides: Record<string, unknown> = {}) {
  return {
    fillId: "fid-1",
    orderId: "oid-1",
    marketDisplayName: "BTC-USD",
    side: "BUY",
    price: "100",
    size: "1",
    fee: "0",
    isMaker: true,
    createdAt: Date.now(),
    ...overrides,
  };
}

function route(v: ArcusVenue, msg: ArcusWsMessage): void {
  (v as unknown as { routeWsMessage(m: ArcusWsMessage): void }).routeWsMessage(msg);
}

describe("ArcusVenue userFills snapshot / dedupe", () => {
  it("does not emit fills from subscribed snapshot (seeds dedupe only)", () => {
    const v = venue();
    const emitted: Fill[] = [];
    v.subscribeFills((f) => emitted.push(f));

    route(v, {
      type: "subscribed",
      channel: "userFills",
      contents: { fills: [rawFill({ fillId: "hist-1" }), rawFill({ fillId: "hist-2" })] },
    });
    expect(emitted).toHaveLength(0);

    // Live channel_data with a snapshot fillId must stay suppressed.
    route(v, {
      type: "channel_data",
      channel: "userFills",
      contents: { fills: [rawFill({ fillId: "hist-1" })] },
    });
    expect(emitted).toHaveLength(0);

    // A new live fill emits once.
    route(v, {
      type: "channel_data",
      channel: "userFills",
      contents: { fills: [rawFill({ fillId: "live-1", price: "101", size: "2" })] },
    });
    expect(emitted).toHaveLength(1);
    expect(emitted[0]!.fillId).toBe("live-1");
    expect(emitted[0]!.price).toBe("101");
  });

  it("emits a channel_data fillId only once", () => {
    const v = venue();
    const emitted: Fill[] = [];
    v.subscribeFills((f) => emitted.push(f));

    const payload = {
      type: "channel_data" as const,
      channel: "userFills",
      contents: { fills: [rawFill({ fillId: "dup-1" })] },
    };
    route(v, payload);
    route(v, payload);
    expect(emitted).toHaveLength(1);
    expect(emitted[0]!.fillId).toBe("dup-1");
  });

  it("falls back to orderId|price|size|timestamp when fillId empty", () => {
    const v = venue();
    const emitted: Fill[] = [];
    v.subscribeFills((f) => emitted.push(f));

    const ts = 1_700_000_000_000;
    const raw = rawFill({
      fillId: "",
      id: "",
      orderId: "o9",
      price: "50",
      size: "3",
      createdAt: ts,
    });
    route(v, { type: "channel_data", channel: "userFills", contents: { fills: [raw] } });
    route(v, { type: "channel_data", channel: "userFills", contents: { fills: [raw] } });
    expect(emitted).toHaveLength(1);
  });
});

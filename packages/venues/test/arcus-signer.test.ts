import { describe, it, expect } from "vitest";
import {
  toInt,
  buildPlacePayload,
  buildCancelPayload,
  signScheme1,
  signScheme2,
  deriveApiKey,
  canonicalJson,
  TIF_ALO,
  TIF_GTT,
  OP_PLACE,
  snapToIncrement,
} from "../src/arcus/signer.ts";

const SEED = "01".repeat(32);

describe("arcus toInt", () => {
  it("exact tick division", () => {
    expect(toInt("94500.0", "0.1")).toBe(945000);
    expect(toInt("0.001", "0.00000001")).toBe(100000);
  });

  it("rejects non-multiples", () => {
    expect(() => toInt("1.05", "0.1")).toThrow(/not a multiple/);
  });
});

describe("arcus place payload", () => {
  it("encodes ALO=3, lowercases ad, alphabetical keys, no whitespace", () => {
    const payload = buildPlacePayload({
      address: "0xAbCdEf1234567890AbCdEf1234567890AbCdEf12",
      accountIndex: 0,
      clientId: "cid_1",
      ct: 1713825891591000000n,
      goodTilTimeUs: 4102444800000000n,
      marketId: 1,
      priceTicks: 500000,
      qtyQuantums: 100,
      reduceOnly: false,
      side: "buy",
      tif: TIF_ALO,
    });
    expect(payload.startsWith("{")).toBe(true);
    expect(payload.includes(" ")).toBe(false);
    expect(payload).toContain('"ad":"0xabcdef1234567890abcdef1234567890abcdef12"');
    expect(payload).toContain('"t":3');
    expect(payload).toContain('"op":1');
    expect(payload).toContain('"s":0');
    expect(payload).toContain('"r":0');
    expect(payload).toContain('"c":"cid_1"');
    expect(payload).toContain('"g":4102444800000000000');
    const keys = [...payload.matchAll(/"([a-z]+)":/g)].map((m) => m[1]);
    expect(keys).toEqual(["ad", "ai", "c", "ct", "g", "m", "op", "p", "q", "r", "s", "t", "v"]);
  });

  it("omits client id when empty", () => {
    const payload = buildPlacePayload({
      address: "0x0000000000000000000000000000000000000001",
      accountIndex: 0,
      ct: 1,
      goodTilTimeUs: 2,
      marketId: 1,
      priceTicks: 1,
      qtyQuantums: 1,
      side: "sell",
      tif: TIF_GTT,
    });
    expect(payload.includes('"c":')).toBe(false);
    expect(payload).toContain('"s":1');
    expect(payload).toContain('"op":' + OP_PLACE);
  });
});

describe("arcus cancel payload", () => {
  it("op=2 with id", () => {
    const payload = buildCancelPayload({
      address: "0xABC",
      accountIndex: 0,
      ct: 99,
      orderId: "deadbeef",
      marketId: 1,
    });
    expect(payload).toContain('"op":2');
    expect(payload).toContain('"id":"deadbeef"');
  });
});

describe("arcus signing", () => {
  it("deriveApiKey is 64 hex", () => {
    const pub = deriveApiKey(SEED);
    expect(pub).toMatch(/^[0-9a-f]{64}$/);
  });

  it("scheme1 is deterministic and 128 hex", () => {
    const payload = buildPlacePayload({
      address: "0x0000000000000000000000000000000000000001",
      accountIndex: 0,
      ct: 123,
      goodTilTimeUs: 456,
      marketId: 1,
      priceTicks: 10,
      qtyQuantums: 2,
      side: "buy",
      tif: TIF_ALO,
    });
    const a = signScheme1(payload, SEED);
    const b = signScheme1(payload, SEED);
    expect(a).toBe(b);
    expect(a).toMatch(/^[0-9a-f]{128}$/);
  });

  it("scheme2 includes action + canonical body", () => {
    const body = { accountIndex: 0, address: "0xabc" };
    const sig = signScheme2("100", "cancelAllOrders", body, SEED);
    expect(sig).toMatch(/^[0-9a-f]{128}$/);
    expect(canonicalJson(body)).toBe('{"accountIndex":0,"address":"0xabc"}');
  });
});

describe("snapToIncrement", () => {
  it("snaps to tick", () => {
    expect(snapToIncrement("100.04", "0.1")).toBe("100");
    expect(Number(snapToIncrement("100.06", "0.1"))).toBeCloseTo(100.1);
  });
});

import { describe, it, expect } from "vitest";
import {
  normalizeMarket,
  feeBpsFromTiers,
  ppmToBps,
  maxLeverageFromImf,
  normalizePosition,
  normalizeOpenOrder,
  DEFAULT_MAKER_FEE_BPS,
  DEFAULT_TAKER_FEE_BPS,
} from "../src/arcus/normalize.ts";

describe("arcus normalizeMarket", () => {
  it("maps ONLINE market + fees", () => {
    const m = normalizeMarket(
      {
        marketDisplayName: "BTC-USD",
        fullAssetName: "Bitcoin",
        marketId: 1,
        status: "ONLINE",
        tickSize: "0.1",
        stepSize: "0.0001",
        category: "CRYPTO",
        initialMarginFraction: "0.025",
      },
      { makerFeeBps: 0, takerFeeBps: 2.25 },
    );
    expect(m.symbol).toBe("BTC-USD");
    expect(m.displayName).toBe("Bitcoin");
    expect(m.baseIncrement).toBe("0.0001");
    expect(m.quoteIncrement).toBe("0.1");
    expect(m.maxLeverage).toBe(40);
    expect(m.makerFeeBps).toBe(0);
    expect(m.takerFeeBps).toBe(2.25);
    expect(m.isClosed).toBe(false);
  });

  it("marks OFFLINE as closed", () => {
    const m = normalizeMarket(
      {
        marketDisplayName: "X",
        marketId: 9,
        status: "OFFLINE",
        tickSize: "1",
        stepSize: "1",
      },
      { makerFeeBps: DEFAULT_MAKER_FEE_BPS, takerFeeBps: DEFAULT_TAKER_FEE_BPS },
    );
    expect(m.isClosed).toBe(true);
  });
});

describe("arcus fees", () => {
  it("ppmToBps", () => {
    expect(ppmToBps(200)).toBe(2);
    expect(ppmToBps(225)).toBe(2.25);
  });

  it("feeBpsFromTiers uses level 0", () => {
    const f = feeBpsFromTiers({
      tiers: [
        { level: 0, name: "Base", maker_fee_ppm: 0, taker_fee_ppm: 225 },
        { level: 1, name: "Bronze", maker_fee_ppm: 0, taker_fee_ppm: 190 },
      ],
    });
    expect(f.makerFeeBps).toBe(0);
    expect(f.takerFeeBps).toBe(2.25);
  });
});

describe("maxLeverageFromImf", () => {
  it("0.025 -> 40", () => {
    expect(maxLeverageFromImf("0.025")).toBe(40);
  });
});

describe("normalizePosition / order", () => {
  it("keeps signed size", () => {
    const p = normalizePosition({
      marketDisplayName: "ETH-USD",
      size: "-1.5",
      averageEntryPrice: "2000",
      markPx: "2100",
      unrealizedPnl: "-150",
      leverage: "5",
      side: "SHORT",
    });
    expect(p.size).toBe("-1.5");
    expect(p.market).toBe("ETH-USD");
  });

  it("maps ALO to postOnly", () => {
    const o = normalizeOpenOrder({
      orderId: "abc",
      marketDisplayName: "BTC-USD",
      orderSide: "BUY",
      price: "1",
      size: "1",
      timeInForce: "ALO",
      status: "OPEN",
    });
    expect(o.postOnly).toBe(true);
    expect(o.side).toBe("buy");
  });

  it("prefers remainingSize over missing size/quantity", () => {
    const o = normalizeOpenOrder({
      orderId: "abc",
      marketDisplayName: "BTC-USD",
      orderSide: "SELL",
      price: "80000",
      remainingSize: "0.0015",
      timeInForce: "ALO",
      status: "OPEN",
    });
    expect(o.size).toBe("0.0015");
  });

  it("falls back quantity then size", () => {
    expect(
      normalizeOpenOrder({
        orderId: "1",
        marketDisplayName: "BTC-USD",
        quantity: "0.002",
        price: "1",
      }).size,
    ).toBe("0.002");
    expect(
      normalizeOpenOrder({
        orderId: "2",
        marketDisplayName: "BTC-USD",
        size: "0.003",
        price: "1",
      }).size,
    ).toBe("0.003");
  });
});
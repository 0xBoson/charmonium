import type { Venue } from "../venue.ts";

/** Hyperliquid stub — appears in factory with supported:false until wired. */
export class HyperliquidVenue implements Venue {
  readonly id = "hyperliquid";
  async connect(): Promise<void> { throw new Error("hyperliquid: stub — not yet supported"); }
  async close(): Promise<void> {}
  async getMarkets() { return []; }
  async getPositions() { return []; }
  async getBalance() {
    return { walletBalance:"0", marginBalance:"0", availableMargin:"0", usedMargin:"0", unrealizedPnl:"0", realizedPnl:"0", totalTradingFees:"0", underLiquidation:false };
  }
  subscribeBook() { return () => {}; }
  subscribeFills() { return () => {}; }
  subscribePositions() { return () => {}; }
  subscribeOrders() { return () => {}; }
  async getOpenOrders() { return []; }
  async placeOrders(_reqs: unknown[]): Promise<import("@charmonium/shared").OrderAck[]> {
    throw new Error("hyperliquid: stub"); }
  async cancelOrders() { throw new Error("hyperliquid: stub"); }
  async cancelAll() { throw new Error("hyperliquid: stub"); }
  armDeadMansSwitch() {}
  disarmDeadMansSwitch() {}
}

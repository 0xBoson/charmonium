import type { Venue } from "../venue.ts";

/** Variational stub — appears in factory with supported:false until wired. */
export class VariationalVenue implements Venue {
  readonly id = "variational";
  async connect(): Promise<void> { throw new Error("variational: stub — not yet supported"); }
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
    throw new Error("variational: stub"); }
  async cancelOrders() { throw new Error("variational: stub"); }
  async cancelAll() { throw new Error("variational: stub"); }
  armDeadMansSwitch() {}
  disarmDeadMansSwitch() {}
}

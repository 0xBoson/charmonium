import type { Venue } from "../venue.ts";

/**
 * Polymarket Perps adapter skeleton.
 * UNVERIFIED / TODO: live auth, signing, and WS channels need sandbox keys.
 * Registers in the factory so the UI can list it; connect() throws until configured.
 */
export class PolymarketVenue implements Venue {
  readonly id = "polymarket";

  async connect(): Promise<void> {
    throw new Error("polymarket: not configured — provide API credentials (TODO: live auth)");
  }
  async close(): Promise<void> {}
  async getMarkets() { return []; }
  async getPositions() { return []; }
  async getBalance() {
    return {
      walletBalance: "0", marginBalance: "0", availableMargin: "0", usedMargin: "0",
      unrealizedPnl: "0", realizedPnl: "0", totalTradingFees: "0", underLiquidation: false,
    };
  }
  subscribeBook() { return () => {}; }
  subscribeFills() { return () => {}; }
  subscribePositions() { return () => {}; }
  subscribeOrders() { return () => {}; }
  async getOpenOrders() { return []; }
  async placeOrders(_reqs: unknown[]): Promise<import("@charmonium/shared").OrderAck[]> {
    throw new Error("polymarket: not configured"); }
  async cancelOrders() { throw new Error("polymarket: not configured"); }
  async cancelAll() { throw new Error("polymarket: not configured"); }
  armDeadMansSwitch() {}
  disarmDeadMansSwitch() {}
}

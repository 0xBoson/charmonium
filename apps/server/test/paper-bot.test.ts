import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { EventHub } from "../src/hub.ts";
import { VenueSession } from "../src/session.ts";
import type { Market, BotConfig } from "@charmonium/shared";

/**
 * The M3 paper gate, end-to-end through the real server session + engine +
 * PaperVenue. Fake timers accelerate ~60s of quoting into milliseconds. Asserts
 * the properties that make paper trustworthy: genuine two-sided volume, capped
 * inventory, an all-maker realized CPM matching the estimator floor, and a
 * verified-flat stop.
 */

const BTC: Market = {
  symbol: "BTC-USD.P",
  displayName: "Bitcoin",
  category: "Crypto",
  baseIncrement: "0.0001",
  quoteIncrement: "0.1",
  maxLeverage: 20,
  makerFeeBps: 1.5,
  takerFeeBps: 3.5,
};

const CONFIG: BotConfig = {
  venue: "paper",
  market: "BTC-USD.P",
  mode: "aggressive", // refreshMs 2000, tightest quoting
  bias: "neutral",
  referenceMode: "mid",
  capital: 10_000,
  leverage: 1,
};

interface StreamMsg {
  kind: string;
  channel?: string;
  data?: unknown;
  event?: { type: string; [k: string]: unknown };
}

describe("paper bot gate", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("runs a genuine two-sided session and stops verified flat", async () => {
    const hub = new EventHub();
    const msgs: StreamMsg[] = [];
    hub.addClient({ send: (d) => msgs.push(JSON.parse(d) as StreamMsg) });

    const session = new VenueSession(hub);
    await session.connectPaper({
      markets: [BTC], // avoid the network; use real-shaped increments/fees
      tickMs: 50,
      volBps: 15,
      capital: 10_000,
      seed: 123,
    });
    expect(session.kind).toBe("paper");

    await session.startBot(CONFIG);
    expect(session.botRunning).toBe(true);

    // ~60s of accelerated ticks.
    await vi.advanceTimersByTimeAsync(60_000);

    // Fills seen on the stream, split by side.
    const fills = msgs
      .filter((m) => m.kind === "stream" && m.channel === "fills")
      .map((m) => m.data as { side: string; price: string; size: string; isMaker: boolean });
    expect(fills.length).toBeGreaterThan(0);

    let buyVol = 0;
    let sellVol = 0;
    let makerN = 0;
    for (const f of fills) {
      // Normal quotes are maker; force_flatten soft-IOC may produce rare takers (v1.1.1).
      if (f.isMaker) makerN += 1;
      const notional = Number(f.price) * Number(f.size);
      if (f.side === "buy") buyVol += notional;
      else sellVol += notional;
    }
    expect(makerN / fills.length).toBeGreaterThan(0.7);
    // Genuinely two-sided: both sides trade.
    expect(buyVol).toBeGreaterThan(0);
    expect(sellVol).toBeGreaterThan(0);

    // Latest stats: all-maker CPM at the estimator floor, capped inventory.
    const stats = [...msgs]
      .reverse()
      .find((m) => m.kind === "bot" && m.event?.type === "stats")?.event as
      | { volumeGenerated: number; realizedCPM: number; inventoryImbalancePct: number }
      | undefined;
    expect(stats).toBeDefined();
    if (stats) {
      expect(stats.volumeGenerated).toBeGreaterThan(0);
      // Mostly-maker at 1.5bps => ~150 $/1M; soft-flatten takers may lift slightly.
      expect(stats.realizedCPM).toBeGreaterThanOrEqual(150);
      expect(stats.realizedCPM).toBeLessThan(400);
      // Inventory cap is 50% of deployed; allow a single-fill overshoot.
      expect(stats.inventoryImbalancePct).toBeLessThan(70);
    }

    // Stop => engine cancels + kill switch verifies no resting orders remain.
    // stopBot waits briefly for flatten fills (setTimeout); advance fake timers.
    const stopP = session.stopBot();
    await vi.advanceTimersByTimeAsync(1_000);
    const result = await stopP;
    expect(result.verified).toBe(true);
    expect(result.remaining).toBe(0);
    expect(result.flat).toBe(true);
    expect(session.botRunning).toBe(false);
    expect(await session.getOpenOrders()).toHaveLength(0);
    const positions = await session.getPositions();
    expect(positions.every((p) => Number(p.size) === 0)).toBe(true);

    await session.disconnect();
  });
});

describe("flatten on stop", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("stopBot closes residual inventory (not just cancels orders)", async () => {
    const hub = new EventHub();
    const session = new VenueSession(hub);
    await session.connectPaper({
      markets: [BTC],
      tickMs: 0, // manual ticks
      volBps: 1,
      capital: 10_000,
      seed: 42,
    });

    // Seed residual long inventory WITHOUT running the bot loop.
    session.forcePaperPosition("BTC-USD.P", 0.05, 68_000);
    const before = await session.getPositions();
    expect(before.some((p) => p.market === "BTC-USD.P" && Number(p.size) > 0)).toBe(
      true,
    );

    // Watch book so IOC flatten can see touch.
    session.watchBook("BTC-USD.P");

    const stopP = session.stopBot("operator stop");
    await vi.advanceTimersByTimeAsync(1_000);
    const result = await stopP;
    expect(result.flat).toBe(true);
    expect(result.verified).toBe(true);

    const after = await session.getPositions();
    const btc = after.find((p) => p.market === "BTC-USD.P");
    expect(btc === undefined || Number(btc.size) === 0).toBe(true);

    await session.disconnect();
  });

  it("killAll flattens after cancelAll", async () => {
    const hub = new EventHub();
    const session = new VenueSession(hub);
    await session.connectPaper({
      markets: [BTC],
      tickMs: 0,
      capital: 10_000,
      seed: 7,
    });
    session.forcePaperPosition("BTC-USD.P", -0.02, 68_000);
    session.watchBook("BTC-USD.P");

    const result = await session.killAll({ market: "BTC-USD.P", reason: "kill" });
    expect(result.flat).toBe(true);
    const after = await session.getPositions();
    expect(after.every((p) => Number(p.size) === 0)).toBe(true);

    await session.disconnect();
  });
});

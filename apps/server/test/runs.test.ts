import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventHub } from "../src/hub.ts";
import { VenueSession } from "../src/session.ts";
import { listRuns } from "../src/runs.ts";
import type { Market, BotConfig } from "@charmonium/shared";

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

describe("run history", () => {
  let dir: string;
  let prev: string | undefined;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "charm-runs-"));
    prev = process.env.CHARMONIUM_RUNS;
    process.env.CHARMONIUM_RUNS = join(dir, "runs.jsonl");
  });

  afterEach(async () => {
    if (prev === undefined) delete process.env.CHARMONIUM_RUNS;
    else process.env.CHARMONIUM_RUNS = prev;
    await rm(dir, { recursive: true, force: true });
  });

  it("records start and stop for a paper session", async () => {
    const hub = new EventHub();
    const session = new VenueSession(hub);
    await session.connectPaper({
      markets: [BTC],
      tickMs: 0,
      capital: 5_000,
      seed: 1,
    });

    const config: BotConfig = {
      venue: "paper",
      market: "BTC-USD.P",
      mode: "passive",
      bias: "neutral",
      referenceMode: "microprice",
      capital: 5_000,
      leverage: 1,
      dryRunCycles: 100, // never place — just lifecycle
    };
    await session.startBot(config);
    expect(session.botRunning).toBe(true);

    let runs = await listRuns();
    expect(runs.length).toBe(1);
    expect(runs[0]!.market).toBe("BTC-USD.P");
    expect(runs[0]!.endedAt).toBeUndefined();

    await session.stopBot("operator stop");
    runs = await listRuns();
    expect(runs.length).toBe(1);
    expect(runs[0]!.endedAt).toBeDefined();
    expect(runs[0]!.reason).toBe("user_stop");
    expect(runs[0]!.durationSec).toBeGreaterThanOrEqual(0);
    expect(runs[0]!.totalPnl).toBeDefined();
    expect(runs[0]!.flatAtEnd).toBe(true);

    await session.disconnect();
  });
});

import type { ScoutFeatures } from "@charmonium/shared";
import { PAPER_FALLBACK_MARKETS } from "../paper/paper-venue.ts";
import type {
  PairScout,
  PairScoutCollectOpts,
  PairScoutCollectResult,
} from "./types.ts";

/**
 * Offline / paper Pair Scout — synthetic but ranked features so the UI flow
 * works without mainnet.
 */
export class PaperPairScout implements PairScout {
  readonly venueId = "paper";

  async collectFeatures(
    opts: PairScoutCollectOpts = {},
  ): Promise<PairScoutCollectResult> {
    const topN = opts.topN ?? 10;
    opts.onProgress?.({
      status: "running",
      phase: "markets",
      scanned: 0,
      total: topN,
      message: "Paper scout (synthetic)…",
      startedAt: Date.now(),
    });

    const markets = PAPER_FALLBACK_MARKETS.slice(0, topN);
    const features: ScoutFeatures[] = markets.map((m, i) => {
      const vol = 5_000_000 / (i + 1);
      const mid =
        m.symbol.startsWith("BTC")
          ? 70_000
          : m.symbol.startsWith("ETH")
            ? 3_500
            : m.symbol.startsWith("SOL")
              ? 150
              : 200;
      const tick = Number(m.quoteIncrement);
      return {
        market: m.symbol,
        displayName: m.displayName,
        category: m.category,
        volume24hNotional: vol,
        spreadBps: 1.5 + i * 0.8,
        depthNearMidUsd: 60_000 / (i + 1),
        imbalance: (i % 2 === 0 ? 1 : -1) * 0.08 * (i + 1),
        volFraction: 0.025 + i * 0.004,
        tradesPerMin: 10 / (i + 1),
        absFunding: m.fundingRate != null ? Math.abs(m.fundingRate) : 0.00001,
        minOrderNotional: 5,
        tickFraction: tick > 0 ? tick / mid : null,
        adverseJumpFraction: 0.00008 * (i + 1),
      };
    });

    opts.onProgress?.({
      status: "running",
      phase: "score",
      scanned: features.length,
      total: features.length,
      message: "Scoring paper pairs…",
    });

    return { features, degraded: ["paper_synthetic"] };
  }
}

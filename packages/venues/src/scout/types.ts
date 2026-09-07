import type { ScoutResult, ScoutProgress, ScoutFeatures } from "@charmonium/shared";

/**
 * Venue-agnostic Pair Scout. Collects MM-relevant market features and returns
 * ranked candidates. Implementations may degrade gracefully when a feed is
 * missing (book via WS-only, candles optional, etc.).
 */
export interface PairScout {
  readonly venueId: string;
  /**
   * Scan top markets by volume, enrich with book/trades/vol, return features.
   * `onProgress` is optional UI/progress hook.
   */
  collectFeatures(
    opts: PairScoutCollectOpts,
  ): Promise<PairScoutCollectResult>;
}

export interface PairScoutCollectOpts {
  topN?: number;
  /** Max wait for an L2 snapshot per market (ms). */
  bookTimeoutMs?: number;
  onProgress?: (p: Omit<ScoutProgress, "status"> & { status?: ScoutProgress["status"] }) => void;
}

export interface PairScoutCollectResult {
  features: ScoutFeatures[];
  degraded: string[];
}

export type { ScoutResult, ScoutFeatures };

import { randomUUID } from "node:crypto";
import {
  rankCandidates,
  SCOUT_WEIGHTS_NOTE,
} from "@charmonium/core";
import { createPairScout } from "@charmonium/venues";
import type {
  ScoutCandidate,
  ScoutProgress,
  ScoutResult,
} from "@charmonium/shared";
import type { EventHub } from "./hub.ts";

const CACHE_TTL_MS = 60_000;

/**
 * Pair Scout orchestrator — venue-agnostic collect → pure score → cache.
 * Emits progress on the hub as `{ kind: "scout", progress }` and
 * `{ kind: "scout", result }` when done.
 */
export class ScoutService {
  private progress: ScoutProgress = { status: "idle" };
  private latest: ScoutResult | null = null;
  private running: Promise<ScoutResult> | null = null;

  constructor(private readonly hub: EventHub) {}

  getProgress(): ScoutProgress {
    return this.progress;
  }

  getLatest(): ScoutResult | null {
    return this.latest;
  }

  /**
   * Start (or join) a scout run. Short-TTL cache unless `force`.
   */
  async run(opts: {
    venueKind: string | null;
    network?: string | null;
    topN?: number;
    force?: boolean;
  }): Promise<ScoutResult> {
    const topN = opts.topN ?? 10;
    if (
      !opts.force &&
      this.latest &&
      this.latest.topN === topN &&
      Date.now() - this.latest.finishedAt < CACHE_TTL_MS
    ) {
      this.setProgress({
        status: "done",
        runId: this.latest.runId,
        phase: "cache",
        scanned: this.latest.candidates.length,
        total: this.latest.candidates.length,
        message: "Cached scout result",
        startedAt: this.latest.startedAt,
        finishedAt: this.latest.finishedAt,
      });
      return this.latest;
    }

    if (this.running) return this.running;

    this.running = this.doRun(opts.venueKind, opts.network ?? null, topN).finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async doRun(
    venueKind: string | null,
    network: string | null,
    topN: number,
  ): Promise<ScoutResult> {
    const runId = randomUUID();
    const startedAt = Date.now();

    this.setProgress({
      status: "running",
      runId,
      phase: "start",
      scanned: 0,
      total: topN,
      message: "Starting pair scout…",
      startedAt,
    });

    try {
      const scout = createPairScout({
        kind: venueKind,
        network: network === "testnet" || network === "mainnet" ? network : null,
      });
      const { features, degraded } = await scout.collectFeatures({
        topN,
        onProgress: (p) => {
          this.setProgress({
            status: "running",
            runId,
            startedAt,
            phase: p.phase,
            scanned: p.scanned,
            total: p.total ?? topN,
            message: p.message,
          });
        },
      });

      const ranked = rankCandidates(features);
      const candidates: ScoutCandidate[] = ranked.map((r) => ({
        market: r.market,
        displayName: r.displayName,
        category: r.category,
        rank: r.rank,
        score: r.score,
        components: r.components,
        metrics: {
          volume24hNotional: r.volume24hNotional,
          spreadBps: r.spreadBps,
          depthNearMidUsd: r.depthNearMidUsd,
          imbalance: r.imbalance,
          volFraction: r.volFraction,
          tradesPerMin: r.tradesPerMin,
          absFunding: r.absFunding,
          minOrderNotional: r.minOrderNotional,
          tickFraction: r.tickFraction,
          adverseJumpFraction: r.adverseJumpFraction,
        },
        warnings: r.warnings,
      }));

      const finishedAt = Date.now();
      const result: ScoutResult = {
        runId,
        venue: scout.venueId,
        startedAt,
        finishedAt,
        topN,
        candidates,
        weightsNote: SCOUT_WEIGHTS_NOTE,
        degraded,
      };
      this.latest = result;
      this.setProgress({
        status: "done",
        runId,
        phase: "done",
        scanned: candidates.length,
        total: candidates.length,
        message: `Ranked ${candidates.length} pairs`,
        startedAt,
        finishedAt,
      });
      this.emit({ kind: "scout", result });
      return result;
    } catch (e) {
      const msg = (e as Error).message ?? String(e);
      this.setProgress({
        status: "error",
        runId,
        phase: "error",
        message: msg,
        error: msg,
        startedAt,
        finishedAt: Date.now(),
      });
      throw e;
    }
  }

  private setProgress(p: ScoutProgress): void {
    this.progress = p;
    this.emit({ kind: "scout", progress: p });
  }

  private emit(msg: unknown): void {
    // EventHub has no scout-specific method — use broadcast via emitStream channel.
    try {
      (this.hub as EventHub).emitStream("scout", msg);
    } catch {
      /* ignore */
    }
  }
}

import WebSocket from "ws";
import type { ScoutFeatures } from "@charmonium/shared";
import {
  ArcusRestClient,
  ARCUS_WS_URLS,
} from "../arcus/rest.ts";
import type { ArcusNetwork } from "../arcus/types.ts";
import {
  measureBookHealth,
  adverseJumpFromTrades,
  atrFractionFromCandles,
  type BookLevels,
} from "./bookMetrics.ts";
import type {
  PairScout,
  PairScoutCollectOpts,
  PairScoutCollectResult,
} from "./types.ts";

interface RawScoutMarket {
  marketDisplayName: string;
  fullAssetName?: string;
  marketId: number;
  status: string;
  tickSize: string;
  stepSize: string;
  minOrderNotional?: string;
  markPrice?: string;
  lastTradePrice?: string;
  fundingRate?: string;
  priceChange24h?: string;
  volume24hNotional?: string;
  high24h?: string;
  low24h?: string;
  trades24h?: number;
  category?: string;
  type?: string;
}

/**
 * Arcus Pair Scout — public REST markets/trades/candles + ephemeral public WS
 * L2 snapshots. No signing keys required for feature collection.
 */
export class ArcusPairScout implements PairScout {
  readonly venueId: string;
  private readonly rest: ArcusRestClient;
  private readonly network: ArcusNetwork;

  constructor(network: ArcusNetwork = "mainnet") {
    this.network = network;
    this.venueId = network === "mainnet" ? "arcus-mainnet" : "arcus-testnet";
    this.rest = new ArcusRestClient({ network });
  }

  async collectFeatures(
    opts: PairScoutCollectOpts = {},
  ): Promise<PairScoutCollectResult> {
    const topN = opts.topN ?? 10;
    const bookTimeoutMs = opts.bookTimeoutMs ?? 4_000;
    const degraded: string[] = [];
    const progress = opts.onProgress;

    progress?.({
      status: "running",
      phase: "markets",
      scanned: 0,
      total: topN,
      message: "Fetching markets…",
      startedAt: Date.now(),
    });

    const res = await this.rest.getPublic<{ markets?: RawScoutMarket[] }>(
      "/v1/markets",
    );
    const online = (res.markets ?? []).filter((m) => m.status === "ONLINE");
    online.sort(
      (a, b) =>
        Number(b.volume24hNotional ?? 0) - Number(a.volume24hNotional ?? 0),
    );
    const top = online.slice(0, topN);

    progress?.({
      status: "running",
      phase: "book",
      scanned: 0,
      total: top.length,
      message: `Subscribing L2 for top ${top.length}…`,
    });

    const books = await this.fetchBooks(
      top.map((m) => m.marketDisplayName),
      bookTimeoutMs,
    );
    if ([...books.values()].filter(Boolean).length < top.length) {
      degraded.push("partial_l2_snapshots");
    }
    if (books.size === 0) degraded.push("no_l2_snapshots");

    const features: ScoutFeatures[] = [];
    for (let i = 0; i < top.length; i++) {
      const m = top[i]!;
      progress?.({
        status: "running",
        phase: "enrich",
        scanned: i,
        total: top.length,
        message: `Scanning ${m.marketDisplayName}…`,
      });

      const mark = Number(m.markPrice ?? m.lastTradePrice ?? 0);
      const high = Number(m.high24h ?? 0);
      const low = Number(m.low24h ?? 0);
      let volFraction: number | null =
        mark > 0 && high > 0 && low > 0 ? (high - low) / mark : null;

      const book = books.get(m.marketDisplayName) ?? null;
      const health = book ? measureBookHealth(book) : null;

      let tradesPerMin: number | null = null;
      let adverseJumpFraction: number | null = null;
      try {
        const tradeStats = await this.sampleTrades(m.marketDisplayName);
        tradesPerMin = tradeStats.tradesPerMin;
        adverseJumpFraction = tradeStats.adverseJump;
      } catch {
        // fall back to 24h trade count / 1440
        if (m.trades24h != null) {
          tradesPerMin = m.trades24h / 1440;
          degraded.push(`trades_rest_fallback:${m.marketDisplayName}`);
        } else {
          degraded.push(`trades_unavailable:${m.marketDisplayName}`);
        }
      }

      // Optional candle ATR — refine vol if 24h range missing.
      if (volFraction == null) {
        try {
          const atr = await this.sampleAtr(m.marketDisplayName);
          if (atr != null) volFraction = atr;
        } catch {
          degraded.push(`candles_unavailable:${m.marketDisplayName}`);
        }
      }

      const tick = Number(m.tickSize);
      const tickFraction =
        mark > 0 && tick > 0 ? tick / mark : null;

      features.push({
        market: m.marketDisplayName,
        displayName: m.fullAssetName ?? m.marketDisplayName,
        category: m.category,
        volume24hNotional: Number(m.volume24hNotional ?? 0) || null,
        spreadBps: health?.spreadBps ?? null,
        depthNearMidUsd: health?.depthNearMidUsd ?? null,
        imbalance: health?.imbalance ?? null,
        volFraction,
        tradesPerMin,
        absFunding:
          m.fundingRate != null && m.fundingRate !== ""
            ? Math.abs(Number(m.fundingRate))
            : null,
        minOrderNotional:
          m.minOrderNotional != null ? Number(m.minOrderNotional) : null,
        tickFraction,
        adverseJumpFraction,
      });
    }

    progress?.({
      status: "running",
      phase: "score",
      scanned: top.length,
      total: top.length,
      message: "Scoring…",
    });

    return { features, degraded: [...new Set(degraded)] };
  }

  private async sampleTrades(market: string): Promise<{
    tradesPerMin: number;
    adverseJump: number | null;
  }> {
    const raw = await this.rest.getPublic<{
      trades?: Array<{ price: string; timestamp?: number; size?: string }>;
    }>("/v1/trades", { market, limit: 80 });
    const trades = raw.trades ?? [];
    if (trades.length === 0) return { tradesPerMin: 0, adverseJump: null };
    const prices = trades.map((t) => Number(t.price)).filter((p) => p > 0);
    const ts = trades
      .map((t) => Number(t.timestamp))
      .filter((t) => Number.isFinite(t))
      .sort((a, b) => a - b);
    let tradesPerMin = 0;
    if (ts.length >= 2) {
      // Arcus timestamps are µs
      const spanUs = ts[ts.length - 1]! - ts[0]!;
      const spanMin = spanUs / 1e6 / 60;
      tradesPerMin = spanMin > 0 ? (ts.length - 1) / spanMin : 0;
    }
    return {
      tradesPerMin: Math.round(tradesPerMin * 100) / 100,
      adverseJump: adverseJumpFromTrades(prices),
    };
  }

  private async sampleAtr(market: string): Promise<number | null> {
    const to = BigInt(Date.now()) * 1000n;
    const from = to - 60n * 60n * 1000n * 1000n; // 1h of 1m candles
    const raw = await this.rest.getPublic<{
      candles?: Array<{
        high: string;
        low: string;
        close: string;
      }>;
    }>("/v1/candles", {
      market,
      timeframe: "1m",
      from: from.toString(),
      to: to.toString(),
      limit: 60,
    });
    const candles = (raw.candles ?? [])
      .map((c) => ({
        high: Number(c.high),
        low: Number(c.low),
        close: Number(c.close),
      }))
      .filter((c) => c.high > 0 && c.low > 0 && c.close > 0)
      .reverse();
    return atrFractionFromCandles(candles);
  }

  /**
   * Open a short-lived public WS, subscribe all markets, collect first snapshot.
   */
  private fetchBooks(
    markets: string[],
    timeoutMs: number,
  ): Promise<Map<string, BookLevels | null>> {
    return new Promise((resolve) => {
      const out = new Map<string, BookLevels | null>();
      for (const m of markets) out.set(m, null);
      if (markets.length === 0) {
        resolve(out);
        return;
      }

      const ws = new WebSocket(ARCUS_WS_URLS[this.network]);
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        try {
          ws.close();
        } catch {
          /* ignore */
        }
        resolve(out);
      };

      const timer = setTimeout(done, timeoutMs + 1_500);

      ws.on("open", () => {
        for (const m of markets) {
          ws.send(
            JSON.stringify({
              type: "subscribe",
              channel: "l2Orderbook",
              id: m,
              nLevels: 25,
            }),
          );
        }
      });

      ws.on("message", (raw: WebSocket.RawData) => {
        let msg: {
          type?: string;
          channel?: string;
          id?: string | number;
          contents?: { bids?: [string, string][]; asks?: [string, string][] };
        };
        try {
          msg = JSON.parse(raw.toString());
        } catch {
          return;
        }
        if (
          (msg.type === "subscribed" || msg.type === "channel_data") &&
          (msg.channel === "l2Orderbook" ||
            msg.channel === "l2OrderbookUpdates") &&
          msg.contents
        ) {
          const id = String(msg.id ?? "");
          if (!out.has(id)) return;
          if (out.get(id) != null) return; // keep first snapshot
          const bids = msg.contents.bids ?? [];
          const asks = msg.contents.asks ?? [];
          if (bids.length && asks.length) {
            out.set(id, { bids, asks });
          }
          if ([...out.values()].every((v) => v != null)) {
            clearTimeout(timer);
            // small delay so we don't tear down mid-flight
            setTimeout(done, 50);
          }
        }
      });

      ws.on("error", () => {
        clearTimeout(timer);
        done();
      });

      // Per-market soft timeout handled by overall timer.
      setTimeout(() => {
        /* keep waiting until overall done */
      }, timeoutMs);
    });
  }
}

import type {
  Market,
  Position,
  EstimateInput,
  EstimateOutput,
  OpenOrder,
  OrderReq,
  OrderAck,
  BotConfig,
  ScoutResult,
  ScoutProgress,
} from "@charmonium/shared";

/**
 * Thin client over the local Charmonium server. Same-origin: Next rewrites
 * /api/* to the server process (see next.config.mjs).
 */

async function json<T>(res: Response): Promise<T> {
  const body = (await res.json()) as T & { error?: string };
  if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
  return body;
}

export interface Health {
  ok: boolean;
  connected: boolean;
  kind: string | null;
  env: "sandbox" | "production" | "mainnet" | "testnet" | null;
  botRunning: boolean;
  botConfig: BotConfig | null;
  clients: number;
}

/** Mirrors AccountBalance from @charmonium/venues (all USDC strings). */
export interface Balance {
  walletBalance: string;
  marginBalance: string;
  availableMargin: string;
  usedMargin: string;
  unrealizedPnl: string;
  realizedPnl: string;
  totalTradingFees: string;
  underLiquidation: boolean;
}

/** Mirrors @charmonium/shared RunRecord for the History page. */
export interface RunRecord {
  id: string;
  startedAt: number;
  endedAt?: number;
  venue: string;
  market: string;
  mode: string;
  bias: string;
  capital: number;
  leverage: number;
  config: BotConfig;
  reason?: string;
  volume?: number;
  fees?: number;
  realizedPnl?: number;
  unrealizedPnlAtEnd?: number;
  totalPnl?: number;
  flatAtEnd?: boolean;
  feeCPM?: number;
  allInCPM?: number;
  makerFraction?: number;
  durationSec?: number;
  maxInventoryPct?: number;
}

export const api = {
  health: () => fetch("/api/health").then((r) => json<Health>(r)),

  venues: () =>
    fetch("/api/venues").then((r) =>
      json<{ venues: import("@charmonium/shared").VenueDescriptor[] }>(r),
    ),

  markets: () =>
    fetch("/api/markets").then((r) => json<{ markets: Market[] }>(r)),

  setCredentials: (body: {
    kind?: string;
    apiKeyId?: string;
    apiSecret?: string;
    env?: "sandbox" | "production";
    signingKey?: string;
    address?: string;
    accountIndex?: number;
    apiKey?: string;
  }) =>
    fetch("/api/credentials", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }).then((r) => json<{ ok: boolean; connected: boolean; kind?: string | null }>(r)),

  /** Connect the local paper simulator — no API key required. */
  connectPaper: (body?: {
    seed?: number;
    volBps?: number;
    capital?: number;
    tickMs?: number;
  }) =>
    fetch("/api/session/paper", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body ?? {}),
    }).then((r) =>
      json<{ ok: boolean; connected: boolean; kind: string | null }>(r),
    ),

  startBot: (config: BotConfig) =>
    fetch("/api/bot/start", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ config }),
    }).then((r) => json<{ ok: boolean; botRunning: boolean }>(r)),

  stopBot: () =>
    fetch("/api/bot/stop", { method: "POST" }).then((r) =>
      json<{ ok: boolean; verified: boolean; remaining: number }>(r),
    ),

  positions: () =>
    fetch("/api/positions").then((r) => json<{ positions: Position[] }>(r)),

  balance: () =>
    fetch("/api/balance").then((r) => json<{ balance: Balance }>(r)),

  estimate: (body: EstimateInput) =>
    fetch("/api/estimate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }).then((r) => json<EstimateOutput>(r)),

  watch: (market: string) =>
    fetch("/api/watch", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ market }),
    }).then((r) => json<{ ok: boolean }>(r)),

  orders: () =>
    fetch("/api/orders").then((r) =>
      json<{ open: OpenOrder[]; tracked: unknown[] }>(r),
    ),

  placeOrders: (orders: OrderReq[]) =>
    fetch("/api/orders", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ orders }),
    }).then((r) => json<{ acks: OrderAck[] }>(r)),

  cancelOrders: (orderIds: string[]) =>
    fetch("/api/orders/cancel", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ orderIds }),
    }).then((r) => json<{ ok: boolean }>(r)),

  kill: () =>
    fetch("/api/kill", { method: "POST" }).then((r) =>
      json<{ verified: boolean; remaining: number; flat?: boolean }>(r),
    ),

  runs: () =>
    fetch("/api/runs").then((r) => json<{ runs: RunRecord[] }>(r)),

  run: (id: string) =>
    fetch(`/api/runs/${encodeURIComponent(id)}`).then((r) =>
      json<{ run: RunRecord }>(r),
    ),

  deleteRun: (id: string) =>
    fetch(`/api/runs/${encodeURIComponent(id)}`, { method: "DELETE" }).then((r) =>
      json<{ ok: boolean }>(r),
    ),

  scoutRun: (body?: { topN?: number; force?: boolean }) =>
    fetch("/api/scout/run", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body ?? {}),
    }).then((r) =>
      json<{ ok: boolean; result: ScoutResult; progress: ScoutProgress }>(r),
    ),

  scoutProgress: () =>
    fetch("/api/scout/progress").then((r) =>
      json<{ progress: ScoutProgress }>(r),
    ),

  scoutLatest: () =>
    fetch("/api/scout/latest").then((r) =>
      json<{ result: ScoutResult; progress: ScoutProgress }>(r),
    ),
};

/** Open the server event stream. Reconnects with backoff. */
export function openEventStream(
  onMessage: (msg: unknown) => void,
  onStatus?: (up: boolean) => void,
): () => void {
  let ws: WebSocket | null = null;
  let closed = false;
  let backoff = 500;

  const connect = () => {
    if (closed) return;
    // The server owns the WS; Next dev doesn't proxy upgrades, so connect direct.
    // NEXT_PUBLIC_WS_URL lets a hosted build override the origin.
    const url =
      process.env.NEXT_PUBLIC_WS_URL ??
      (location.protocol === "https:"
        ? `wss://${location.hostname}:8787/ws`
        : `ws://${location.hostname}:8787/ws`);
    ws = new WebSocket(url);
    ws.onopen = () => {
      backoff = 500;
      onStatus?.(true);
    };
    ws.onmessage = (e) => {
      try {
        onMessage(JSON.parse(e.data));
      } catch {
        /* ignore malformed frame */
      }
    };
    ws.onclose = () => {
      onStatus?.(false);
      if (!closed) {
        setTimeout(connect, backoff);
        backoff = Math.min(backoff * 2, 8000);
      }
    };
    ws.onerror = () => ws?.close();
  };

  connect();
  return () => {
    closed = true;
    ws?.close();
  };
}

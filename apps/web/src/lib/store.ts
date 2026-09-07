"use client";

import { create } from "zustand";
import type {
  Market,
  Position,
  OpenOrder,
  ExecutionMode,
  DirectionalBias,
  BotConfig,
  BotEvent,
  ReferencePriceMode,
} from "@charmonium/shared";
import type { Balance, Health } from "./api";

/** Live top-of-book snapshot the dashboard renders. */
export interface BookTop {
  market: string;
  bid?: number;
  ask?: number;
  mid?: number;
  ts: number;
}

interface FillRow {
  market: string;
  side: "buy" | "sell";
  price: number;
  size: number;
  isMaker?: boolean;
  ts: number;
}

/** Live snapshot from the engine's `stats` events. */
export interface BotStats {
  volumeGenerated: number;
  feeCPM: number;
  allInCPM: number;
  /** @deprecated alias of feeCPM */
  realizedCPM: number;
  /** @deprecated alias of allInCPM */
  netCPM: number;
  feesTotal: number;
  realizedPnl: number;
  unrealizedPnl: number;
  openOrders: number;
  inventoryImbalancePct: number;
  makerFraction: number;
  churnRate: number;
}

export interface BotNotice {
  message: string;
  recoverable: boolean;
  ts: number;
}

type SelectPatch = Partial<
  Pick<
    AppState,
    | "market"
    | "mode"
    | "bias"
    | "capital"
    | "leverage"
    | "durationHours"
    | "uiMode"
    | "venueKind"
    | "referenceMode"
    | "dryRunCycles"
    | "spreadBps"
    | "levels"
    | "refreshMs"
    | "inventoryCapFraction"
    | "budgetCap"
    | "stopLossPercent"
    | "requoteTolTicks"
  >
>;

interface AppState {
  health?: Health;
  streamUp: boolean;
  markets: Market[];
  marketsLoaded: boolean;
  balance?: Balance;
  positions: Position[];

  market?: string;
  mode: ExecutionMode;
  bias: DirectionalBias;
  capital: number;
  leverage: number;
  durationHours: number;
  uiMode: "basic" | "advanced";
  venueKind: string;
  referenceMode: ReferencePriceMode;
  dryRunCycles: number;
  spreadBps?: number;
  levels?: number;
  refreshMs?: number;
  inventoryCapFraction?: number;
  budgetCap?: number;
  stopLossPercent?: number;
  requoteTolTicks?: number;

  books: Record<string, BookTop>;
  fills: FillRow[];
  orders: Record<string, OpenOrder>;

  botRunning: boolean;
  botConfig?: BotConfig;
  botStats?: BotStats;
  botNotice?: BotNotice;
  botStartedAt?: number;

  setHealth: (h: Health) => void;
  setStreamUp: (up: boolean) => void;
  /** Clear sticky LIVE when desk WS / API is unreachable while UI thought bot was running. */
  markConnectionLost: (message: string) => void;
  clearBotNotice: () => void;
  setMarkets: (m: Market[]) => void;
  setAccount: (b: Balance | undefined, p: Position[]) => void;
  setOrders: (o: OpenOrder[]) => void;
  select: (p: SelectPatch) => void;
  applyStream: (channel: string, data: unknown) => void;
  applyBotEvent: (e: BotEvent) => void;
}

const TERMINAL_ORDER = new Set([
  "canceled",
  "cancelled",
  "fullyFilled",
  "filled",
  "rejected",
]);

function num(v: unknown, fallback = 0): number {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : fallback;
}

export const useApp = create<AppState>((set) => ({
  streamUp: false,
  markets: [],
  marketsLoaded: false,
  positions: [],
  mode: "normal",
  bias: "neutral",
  capital: 10_000,
  leverage: 5,
  durationHours: 24,
  uiMode: "basic",
  venueKind: "paper",
  referenceMode: "microprice",
  dryRunCycles: 3,
  stopLossPercent: 5,
  books: {},
  fills: [],
  orders: {},
  botRunning: false,

  setHealth: (health) =>
    set((s) => {
      // Desk WS down => never show LIVE even if /api/health still answers.
      const serverRunning = Boolean(health.botRunning);
      const botRunning = s.streamUp && serverRunning;
      return {
        health,
        botRunning,
        botConfig: serverRunning
          ? (health.botConfig ?? s.botConfig)
          : undefined,
        // Bot is live again — drop sticky stop/connection banners.
        ...(botRunning ? { botNotice: undefined } : {}),
      };
    }),
  setStreamUp: (streamUp) =>
    set((s) => {
      if (streamUp) return { streamUp: true };
      // Desk WS down while UI thought bot was running — drop LIVE immediately.
      if (!s.botRunning) return { streamUp: false };
      return {
        streamUp: false,
        botRunning: false,
        botNotice: {
          message:
            "Connection lost — desk WebSocket down. LIVE cleared; if the API process died, flatten manually on the venue (server cannot self-flatten after process death).",
          recoverable: true,
          ts: Date.now(),
        },
      };
    }),
  markConnectionLost: (message) =>
    set((s) => {
      // Only clear sticky LIVE; idle desk need not banner on transient health blips.
      if (!s.botRunning) return {};
      return {
        botRunning: false,
        botNotice: { message, recoverable: true, ts: Date.now() },
      };
    }),
  clearBotNotice: () => set({ botNotice: undefined }),
  setMarkets: (markets) =>
    set((s) => ({
      markets,
      marketsLoaded: true,
      market: s.market ?? markets.find((m) => !m.isClosed)?.symbol ?? markets[0]?.symbol,
    })),
  setAccount: (balance, positions) => set({ balance, positions }),
  select: (p) => set(p),

  setOrders: (list) =>
    set(() => {
      const orders: Record<string, OpenOrder> = {};
      for (const o of list) {
        if (o.orderId && !TERMINAL_ORDER.has(o.status)) orders[o.orderId] = o;
      }
      return { orders };
    }),

  applyStream: (channel, data) =>
    set((s) => {
      if (channel === "book") {
        const b = data as {
          market: string;
          bids?: [string, string][];
          asks?: [string, string][];
          timestamp?: number;
        };
        const bid = b.bids?.[0] ? Number(b.bids[0][0]) : undefined;
        const ask = b.asks?.[0] ? Number(b.asks[0][0]) : undefined;
        const mid =
          bid !== undefined && ask !== undefined ? (bid + ask) / 2 : undefined;
        return {
          books: {
            ...s.books,
            [b.market]: {
              market: b.market,
              bid,
              ask,
              mid,
              ts: b.timestamp ?? Date.now(),
            },
          },
        };
      }
      if (channel === "fills") {
        const f = data as {
          market: string;
          side: "buy" | "sell";
          price: string;
          size: string;
          isMaker?: boolean;
          timestamp?: number;
        };
        const row: FillRow = {
          market: f.market,
          side: f.side,
          price: Number(f.price),
          size: Number(f.size),
          isMaker: f.isMaker,
          ts: f.timestamp ?? Date.now(),
        };
        return { fills: [row, ...s.fills].slice(0, 80) };
      }
      if (channel === "positions") {
        const p = data as Position;
        const rest = s.positions.filter((x) => x.market !== p.market);
        return {
          positions: Number(p.size) === 0 ? rest : [...rest, p],
        };
      }
      if (channel === "orders") {
        const o = data as Partial<OpenOrder> & {
          orderId?: string;
          status?: string;
          error?: string;
        };
        const id = o.orderId;
        if (!id) return {};
        const orders = { ...s.orders };
        const terminal = o.error != null || TERMINAL_ORDER.has(o.status ?? "");
        if (terminal) {
          delete orders[id];
        } else {
          orders[id] = { ...orders[id], ...(o as OpenOrder), orderId: id };
        }
        return { orders };
      }
      return {};
    }),

  applyBotEvent: (e) =>
    set((state) => {
      switch (e.type) {
        case "started":
          return {
            botRunning: true,
            botConfig: e.config,
            botNotice: undefined,
            botStartedAt: Date.now(),
            botStats: undefined,
          };
        case "stopped":
          return {
            botRunning: false,
            botNotice: { message: e.reason, recoverable: true, ts: Date.now() },
          };
        case "stats": {
          const feeCPM = num(e.feeCPM ?? e.realizedCPM);
          const allInCPM = num(e.allInCPM ?? e.netCPM);
          const imbalance = num(e.inventoryImbalancePct);
          const prev = state.botNotice;
          // Drop sticky imbalance banners; live imbalance bar owns that state.
          const clearImbalanceNotice =
            prev?.message?.toLowerCase().includes("inventory imbalance") === true;
          return {
            botStats: {
              volumeGenerated: num(e.volumeGenerated),
              feeCPM,
              allInCPM,
              realizedCPM: feeCPM,
              netCPM: allInCPM,
              feesTotal: num(e.feesTotal),
              realizedPnl: num(e.realizedPnl),
              unrealizedPnl: num(e.unrealizedPnl),
              openOrders: num(e.openOrders),
              inventoryImbalancePct: imbalance,
              makerFraction: num(e.makerFraction, 1),
              churnRate: num(e.churnRate),
            },
            ...(clearImbalanceNotice ? { botNotice: undefined } : {}),
          };
        }
        case "error":
          return {
            botNotice: {
              message: e.message,
              recoverable: e.recoverable,
              ts: Date.now(),
            },
          };
        default:
          return {};
      }
    }),
}));

export function selectedMarket(s: AppState): Market | undefined {
  return s.markets.find((m) => m.symbol === s.market);
}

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

/** Live snapshot from the engine's `stats` events — the running-bot dashboard. */
export interface BotStats {
  volumeGenerated: number;
  realizedCPM: number;
  netCPM: number;
  feesTotal: number;
  realizedPnl: number;
  unrealizedPnl: number;
  openOrders: number;
  inventoryImbalancePct: number;
  makerFraction: number;
  churnRate: number;
}

/** A transient engine notice (imbalance warning, halt reason). */
export interface BotNotice {
  message: string;
  recoverable: boolean;
  ts: number;
}

interface AppState {
  // connection
  health?: Health;
  streamUp: boolean;

  // reference data
  markets: Market[];
  marketsLoaded: boolean;

  // account
  balance?: Balance;
  positions: Position[];

  // Arbital setup selections
  market?: string;
  mode: ExecutionMode;
  bias: DirectionalBias;
  capital: number;
  leverage: number;
  durationHours: number;
  uiMode: "basic" | "advanced";
  venueKind: string;
  referenceMode: import("@charmonium/shared").ReferencePriceMode;
  dryRunCycles: number;
  spreadBps?: number;
  levels?: number;
  refreshMs?: number;
  inventoryCapFraction?: number;
  budgetCap?: number;
  stopLossPercent?: number;

  // live streams
  books: Record<string, BookTop>;
  fills: FillRow[];
  orders: Record<string, OpenOrder>; // keyed by orderId, live only

  // running bot (engine events)
  botRunning: boolean;
  botConfig?: BotConfig;
  botStats?: BotStats;
  botNotice?: BotNotice;

  // actions
  setHealth: (h: Health) => void;
  setStreamUp: (up: boolean) => void;
  setMarkets: (m: Market[]) => void;
  setAccount: (b: Balance | undefined, p: Position[]) => void;
  setOrders: (o: OpenOrder[]) => void;
  select: (p: Partial<Pick<AppState,
    "market" | "mode" | "bias" | "capital" | "leverage" | "durationHours" | "uiMode" | "venueKind" | "referenceMode" | "dryRunCycles" | "spreadBps" | "levels" | "refreshMs" | "inventoryCapFraction" | "budgetCap" | "stopLossPercent">>) => void;
  applyStream: (channel: string, data: unknown) => void;
  applyBotEvent: (e: BotEvent) => void;
}

/** Order statuses that mean the order is no longer resting. */
const TERMINAL_ORDER = new Set([
  "canceled",
  "cancelled",
  "fullyFilled",
  "filled",
  "rejected",
]);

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
  referenceMode: "mid",
  dryRunCycles: 3,
  books: {},
  fills: [],
  orders: {},
  botRunning: false,

  setHealth: (health) =>
    set((s) => ({
      health,
      // Health is authoritative for whether a bot is live (survives a reload
      // mid-run); the WS `started`/`stopped` events keep it real-time between
      // polls. Config follows the same source. Stats/notices are WS-only.
      botRunning: health.botRunning ?? s.botRunning,
      botConfig: health.botConfig ?? s.botConfig,
    })),
  setStreamUp: (streamUp) => set({ streamUp }),
  setMarkets: (markets) =>
    set((s) => ({
      markets,
      marketsLoaded: true,
      // Default the selector to the first liquid market once loaded.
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
        // Raw BookUpdate: bids/asks are [priceStr, sizeStr][], sorted.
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
        // Raw Fill: price/size are strings, side is buy|sell.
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
        return { fills: [row, ...s.fills].slice(0, 60) };
      }
      if (channel === "positions") {
        // Raw Position: size is a signed string.
        const p = data as Position;
        const rest = s.positions.filter((x) => x.market !== p.market);
        return {
          positions: Number(p.size) === 0 ? rest : [...rest, p],
        };
      }
      if (channel === "orders") {
        // The server forwards two shapes on this channel: full OpenOrder updates
        // from the WS stream, and OrderAck objects right after a place call.
        // Both carry orderId + status; an ack may lack price/size until resting.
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
    set(() => {
      switch (e.type) {
        case "started":
          return { botRunning: true, botConfig: e.config, botNotice: undefined };
        case "stopped":
          return {
            botRunning: false,
            botNotice: { message: e.reason, recoverable: true, ts: Date.now() },
          };
        case "stats":
          return {
            botStats: {
              volumeGenerated: e.volumeGenerated,
              realizedCPM: e.realizedCPM,
              netCPM: e.netCPM,
              feesTotal: Number(e.feesTotal),
              realizedPnl: Number(e.realizedPnl),
              unrealizedPnl: Number(e.unrealizedPnl),
              openOrders: e.openOrders,
              inventoryImbalancePct: e.inventoryImbalancePct,
              makerFraction: e.makerFraction ?? 1,
              churnRate: e.churnRate ?? 0,
            },
          };
        case "error":
          // A non-recoverable halt is followed by a `stopped` event.
          return {
            botNotice: {
              message: e.message,
              recoverable: e.recoverable,
              ts: Date.now(),
            },
          };
        // fill/position arrive on the stream channels, not here.
        default:
          return {};
      }
    }),
}));

/** Derived: the selected market's live metadata. */
export function selectedMarket(s: AppState): Market | undefined {
  return s.markets.find((m) => m.symbol === s.market);
}

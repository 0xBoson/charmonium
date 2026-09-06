import type {
  Market,
  OrderReq,
  OrderAck,
  OpenOrder,
  BookUpdate,
  Fill,
  Position,
  Unsubscribe,
} from "@charmonium/shared";
import type { Venue, AccountBalance, VenueCredentials, VenueEnv } from "../venue.ts";
import { OndoRestClient, ONDO_WS_URLS } from "./rest.ts";
import { OndoWsClient, type OndoWsMessage } from "./ws.ts";
import type { RestClientOptions } from "./rest.ts";
import {
  normalizeMarket,
  normalizePosition,
  normalizeFill,
  normalizeBook,
  normalizeOpenOrder,
  type RawContract,
  type RawTradingPair,
  type RawPosition,
  type RawFill,
  type RawBookSnapshot,
  type RawOpenOrder,
} from "./normalize.ts";

const ONDO_BATCH_LIMIT = 20;

export interface OndoVenueOptions {
  env: VenueEnv;
  credentials: VenueCredentials;
  headerNames?: RestClientOptions["headerNames"];
}

/**
 * Ondo Perps venue adapter.
 *
 * Composes the REST client (account/orders/markets) with the resilient WS
 * client (book/fills/positions streams + Dead Man's Switch). Normalizes Ondo's
 * raw payloads into the shared schema types so the engine stays venue-agnostic.
 */
export class OndoVenue implements Venue {
  readonly id = "ondo";
  private readonly rest: OndoRestClient;
  private readonly ws: OndoWsClient;

  // channel -> set of callbacks (demux WS updates)
  private readonly bookCbs = new Map<string, Set<(u: BookUpdate) => void>>();
  private readonly fillCbs = new Set<(f: Fill) => void>();
  private readonly positionCbs = new Set<(p: Position) => void>();
  private readonly orderCbs = new Set<(o: OpenOrder) => void>();

  constructor(opts: OndoVenueOptions) {
    this.rest = new OndoRestClient({
      env: opts.env,
      credentials: opts.credentials,
      headerNames: opts.headerNames,
    });
    this.ws = new OndoWsClient({
      url: ONDO_WS_URLS[opts.env],
      credentials: opts.credentials,
    });
    this.ws.onMessage((msg) => this.routeWsMessage(msg));
  }

  async connect(): Promise<void> {
    await this.ws.connect();
  }

  async close(): Promise<void> {
    this.ws.close();
  }

  onStreamState(cb: (connected: boolean) => void): Unsubscribe {
    return this.ws.onStateChange(cb);
  }

  // ---- Market data ----

  async getMarkets(): Promise<Market[]> {
    const [markets, contracts] = await Promise.all([
      this.rest.get<{ perps?: { tradingPairs?: RawTradingPair[] } }>("/v1/markets"),
      this.rest
        .get<RawContract[]>("/v1/perps/contracts")
        .catch(() => [] as RawContract[]),
    ]);
    const contractByMarket = new Map(contracts.map((c) => [c.market, c]));
    const pairs = markets.perps?.tradingPairs ?? [];
    return pairs.map((p) => normalizeMarket(p, contractByMarket.get(p.market)));
  }

  // ---- Account state ----

  async getPositions(): Promise<Position[]> {
    const raw = await this.rest.get<RawPosition[]>("/v1/perps/positions");
    return (raw ?? []).map(normalizePosition);
  }

  async getBalance(): Promise<AccountBalance> {
    const b = await this.rest.get<{
      walletBalance: string;
      marginBalance: string;
      availableMargin: string;
      usedMargin: string;
      unrealizedPnl: string;
      realizedPnl: string;
      totalTradingFees: string;
      underLiquidation: boolean;
    }>("/v1/perps/balance");
    return {
      walletBalance: b.walletBalance ?? "0",
      marginBalance: b.marginBalance ?? "0",
      availableMargin: b.availableMargin ?? "0",
      usedMargin: b.usedMargin ?? "0",
      unrealizedPnl: b.unrealizedPnl ?? "0",
      realizedPnl: b.realizedPnl ?? "0",
      totalTradingFees: b.totalTradingFees ?? "0",
      underLiquidation: Boolean(b.underLiquidation),
    };
  }

  // ---- Streams ----

  subscribeBook(market: string, cb: (u: BookUpdate) => void): Unsubscribe {
    let set = this.bookCbs.get(market);
    if (!set) {
      set = new Set();
      this.bookCbs.set(market, set);
      this.ws.subscribe("depthBooksPerps", { markets: [market] });
    }
    set.add(cb);
    return () => {
      set!.delete(cb);
      if (set!.size === 0) {
        this.bookCbs.delete(market);
        this.ws.unsubscribe("depthBooksPerps", { markets: [market] });
      }
    };
  }

  subscribeFills(cb: (f: Fill) => void): Unsubscribe {
    if (this.fillCbs.size === 0) this.ws.subscribe("fillsPerps");
    this.fillCbs.add(cb);
    return () => {
      this.fillCbs.delete(cb);
      if (this.fillCbs.size === 0) this.ws.unsubscribe("fillsPerps");
    };
  }

  subscribePositions(cb: (p: Position) => void): Unsubscribe {
    if (this.positionCbs.size === 0) this.ws.subscribe("positionsPerps");
    this.positionCbs.add(cb);
    return () => {
      this.positionCbs.delete(cb);
      if (this.positionCbs.size === 0) this.ws.unsubscribe("positionsPerps");
    };
  }

  subscribeOrders(cb: (o: OpenOrder) => void): Unsubscribe {
    if (this.orderCbs.size === 0) this.ws.subscribe("ordersPerps");
    this.orderCbs.add(cb);
    return () => {
      this.orderCbs.delete(cb);
      if (this.orderCbs.size === 0) this.ws.unsubscribe("ordersPerps");
    };
  }

  // ---- Order management ----

  async getOpenOrders(): Promise<OpenOrder[]> {
    const res = await this.rest.get<RawOpenOrder[] | { orders?: RawOpenOrder[] }>(
      "/v1/perps/orders",
    );
    const raw = Array.isArray(res) ? res : (res.orders ?? []);
    return raw.map(normalizeOpenOrder);
  }

  async placeOrders(reqs: OrderReq[]): Promise<OrderAck[]> {
    const acks: OrderAck[] = [];
    for (let i = 0; i < reqs.length; i += ONDO_BATCH_LIMIT) {
      const chunk = reqs.slice(i, i + ONDO_BATCH_LIMIT);
      if (chunk.length === 1) {
        acks.push(await this.placeOne(chunk[0]!));
      } else {
        const res = await this.rest.post<{ orders?: RawOrderAck[] }>(
          "/v1/perps/orders/batch",
          { orders: chunk },
        );
        for (const o of res.orders ?? []) acks.push(toAck(o));
      }
    }
    return acks;
  }

  private async placeOne(req: OrderReq): Promise<OrderAck> {
    const o = await this.rest.post<RawOrderAck>("/v1/perps/orders", req);
    return toAck(o);
  }

  async cancelOrders(orderIds: string[]): Promise<void> {
    for (let i = 0; i < orderIds.length; i += ONDO_BATCH_LIMIT) {
      const chunk = orderIds.slice(i, i + ONDO_BATCH_LIMIT);
      if (chunk.length === 1) {
        await this.rest.delete(`/v1/perps/orders/${encodeURIComponent(chunk[0]!)}`);
      } else {
        await this.rest.delete("/v1/perps/orders/batch", { orderIds: chunk });
      }
    }
  }

  async cancelAll(): Promise<void> {
    await this.rest.delete("/v1/perps/orders");
  }

  armDeadMansSwitch(timeoutSec: number): void {
    this.ws.armDeadMansSwitch(timeoutSec);
  }

  disarmDeadMansSwitch(): void {
    this.ws.disarmDeadMansSwitch();
  }

  // ---- WS demux ----

  private routeWsMessage(msg: OndoWsMessage): void {
    if (msg.type !== "update" || !msg.channel) return;
    switch (msg.channel) {
      case "depthBooksPerps": {
        const book = normalizeBook(msg.data as RawBookSnapshot);
        const set = this.bookCbs.get(book.market);
        if (set) for (const cb of set) cb(book);
        break;
      }
      case "fillsPerps": {
        const fills = Array.isArray(msg.data) ? msg.data : [msg.data];
        for (const raw of fills as RawFill[]) {
          const fill = normalizeFill(raw);
          for (const cb of this.fillCbs) cb(fill);
        }
        break;
      }
      case "positionsPerps": {
        const positions = Array.isArray(msg.data) ? msg.data : [msg.data];
        for (const raw of positions as RawPosition[]) {
          const pos = normalizePosition(raw);
          for (const cb of this.positionCbs) cb(pos);
        }
        break;
      }
      case "ordersPerps": {
        const orders = Array.isArray(msg.data) ? msg.data : [msg.data];
        for (const raw of orders as RawOpenOrder[]) {
          const order = normalizeOpenOrder(raw);
          for (const cb of this.orderCbs) cb(order);
        }
        break;
      }
    }
  }
}

interface RawOrderAck {
  orderId?: string;
  clientOrderId?: string;
  status?: string;
  error?: string;
  error_code?: string;
}

function toAck(o: RawOrderAck): OrderAck {
  return {
    orderId: o.orderId ?? "",
    clientOrderId: o.clientOrderId,
    status: o.status ?? (o.error ? "rejected" : "open"),
    error: o.error ?? o.error_code,
  };
}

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
import type { Venue, AccountBalance } from "../venue.ts";
import {
  ArcusRestClient,
  ARCUS_WS_URLS,
  tifForOrder,
} from "./rest.ts";
import { ArcusWsClient, type ArcusWsMessage } from "./ws.ts";
import type { ArcusCredentials, ArcusNetwork } from "./types.ts";
import {
  buildPlacePayload,
  buildCancelPayload,
  defaultGoodTilTimeUs,
  nowNs,
  signScheme1,
  snapToIncrement,
  toInt,
  deriveApiKey,
} from "./signer.ts";
import {
  normalizeMarket,
  normalizePosition,
  normalizeFill,
  normalizeOpenOrder,
  normalizeBook,
  feeBpsFromTiers,
  DEFAULT_MAKER_FEE_BPS,
  DEFAULT_TAKER_FEE_BPS,
  type RawMarketInfo,
  type RawFeeTier,
  type RawPosition,
  type RawFill,
  type RawOpenOrder,
  type RawBookContents,
} from "./normalize.ts";

const BATCH_LIMIT = 100;
const DMS_REFRESH_MS = 30_000;
const DMS_LEAD_US = 60_000_000; // 60s ahead in µs

export interface ArcusVenueOptions {
  network: ArcusNetwork;
  credentials: ArcusCredentials;
}

interface CachedMarket {
  info: RawMarketInfo;
  market: Market;
}

/**
 * Live Arcus venue adapter (mainnet / testnet).
 *
 * Trading prefers WebSocket `batchPlaceOrders` / `placeOrder` with Scheme 1
 * Ed25519 signatures and ALO (post-only) when requested. Dead Man's Switch uses
 * REST `POST /v1/scheduleCancel` (Scheme 2) refreshed ~every 30s.
 */
export class ArcusVenue implements Venue {
  readonly id = "arcus";
  private readonly network: ArcusNetwork;
  private readonly creds: ArcusCredentials;
  private readonly rest: ArcusRestClient;
  private readonly ws: ArcusWsClient;
  private readonly apiKey: string;

  private marketsBySymbol = new Map<string, CachedMarket>();
  private marketsById = new Map<number, CachedMarket>();
  private orderMarketIds = new Map<string, number>();

  private readonly bookCbs = new Map<string, Set<(u: BookUpdate) => void>>();
  /** Rate-limit unresolved l2Orderbook miss warnings (ms since epoch). */
  private bookMissLogAt = 0;
  private static readonly BOOK_MISS_LOG_MS = 30_000;
  private readonly fillCbs = new Set<(f: Fill) => void>();
  private readonly positionCbs = new Set<(p: Position) => void>();
  private readonly orderCbs = new Set<(o: OpenOrder) => void>();
  /** Live userFills only — subscribe ACK snapshots seed this without emitting. */
  private readonly seenFillIds = new Set<string>();
  private static readonly SEEN_FILL_IDS_MAX = 5000;

  private dmsTimer?: ReturnType<typeof setInterval>;
  private dmsArmed = false;

  constructor(opts: ArcusVenueOptions) {
    this.network = opts.network;
    this.creds = {
      ...opts.credentials,
      accountIndex: opts.credentials.accountIndex ?? 0,
      address: opts.credentials.address,
    };
    this.apiKey =
      opts.credentials.apiKey ?? deriveApiKey(opts.credentials.signingKey);
    if (
      opts.credentials.apiKey &&
      opts.credentials.apiKey.toLowerCase() !== this.apiKey.toLowerCase()
    ) {
      throw new Error(
        "pasted API Key does not match public key derived from Signing Key",
      );
    }
    this.rest = new ArcusRestClient({
      network: opts.network,
      credentials: { ...this.creds, apiKey: this.apiKey },
    });
    this.ws = new ArcusWsClient({
      url: ARCUS_WS_URLS[opts.network],
      credentials: { ...this.creds, apiKey: this.apiKey },
    });
    this.ws.onMessage((msg) => this.routeWsMessage(msg));
    // On disconnect/reconnect, drop dedupe state so the next subscribed
    // snapshot can re-seed without emitting historical fills as live.
    this.ws.onStateChange((connected) => {
      if (!connected) this.seenFillIds.clear();
    });
  }

  /** Forward venue WS up/down so the session can halt+flatten on sustained loss. */
  onStreamState(cb: (connected: boolean) => void): Unsubscribe {
    return this.ws.onStateChange(cb);
  }

  async connect(): Promise<void> {
    await this.ws.connect();
    await this.refreshMarketsCache();
    // Optional account verify — 404 "no activity yet" is OK (unfunded).
    try {
      await this.rest.getPublic("/v1/account", {
        address: this.creds.address,
        accountIndex: this.creds.accountIndex ?? 0,
      });
    } catch (e) {
      const msg = (e as Error).message ?? "";
      if (!/no activity|404|whitelist/i.test(msg)) {
        // Non-fatal: still allow connect so public markets + later funding work.
        console.warn(`[arcus] account check: ${msg}`);
      }
    }
  }

  async close(): Promise<void> {
    this.disarmDeadMansSwitch();
    this.seenFillIds.clear();
    this.ws.close();
  }

  async getMarkets(): Promise<Market[]> {
    await this.refreshMarketsCache();
    return [...this.marketsBySymbol.values()]
      .filter((c) => c.info.status === "ONLINE")
      .map((c) => c.market);
  }

  async getPositions(): Promise<Position[]> {
    const raw = await this.rest.getPublic<{
      positions?: RawPosition[] | Record<string, RawPosition>;
    }>("/v1/positions", {
      address: this.creds.address,
      accountIndex: this.creds.accountIndex ?? 0,
    });
    const list = Array.isArray(raw.positions)
      ? raw.positions
      : raw.positions
        ? Object.values(raw.positions)
        : Array.isArray(raw)
          ? (raw as unknown as RawPosition[])
          : [];
    return list.map(normalizePosition);
  }

  async getBalance(): Promise<AccountBalance> {
    try {
      const a = await this.rest.getPublic<{
        equity?: string;
        freeCollateral?: string;
        netQuoteBalance?: string;
        netDeposits?: string;
        marginState?: string;
      }>("/v1/account", {
        address: this.creds.address,
        accountIndex: this.creds.accountIndex ?? 0,
      });
      const equity = a.equity ?? "0";
      const free = a.freeCollateral ?? "0";
      const used = String(Math.max(0, Number(equity) - Number(free)) || 0);
      return {
        walletBalance: a.netDeposits ?? a.netQuoteBalance ?? equity,
        marginBalance: equity,
        availableMargin: free,
        usedMargin: used,
        unrealizedPnl: "0",
        realizedPnl: "0",
        totalTradingFees: "0",
        underLiquidation: a.marginState === "inWindDown",
      };
    } catch (e) {
      const msg = (e as Error).message ?? "";
      if (/no activity|404/i.test(msg)) {
        return {
          walletBalance: "0",
          marginBalance: "0",
          availableMargin: "0",
          usedMargin: "0",
          unrealizedPnl: "0",
          realizedPnl: "0",
          totalTradingFees: "0",
          underLiquidation: false,
        };
      }
      throw e;
    }
  }

  subscribeBook(market: string, cb: (u: BookUpdate) => void): Unsubscribe {
    let set = this.bookCbs.get(market);
    if (!set) {
      set = new Set();
      this.bookCbs.set(market, set);
      this.ws.subscribe("l2Orderbook", market, { nLevels: 50 });
    }
    set.add(cb);
    return () => {
      set!.delete(cb);
      if (set!.size === 0) {
        this.bookCbs.delete(market);
        this.ws.unsubscribe("l2Orderbook", market, { nLevels: 50 });
      }
    };
  }

  subscribeFills(cb: (f: Fill) => void): Unsubscribe {
    if (this.fillCbs.size === 0) {
      this.ws.subscribe("userFills", this.creds.address.toLowerCase(), {
        accountIndex: this.creds.accountIndex ?? 0,
      });
    }
    this.fillCbs.add(cb);
    return () => {
      this.fillCbs.delete(cb);
      if (this.fillCbs.size === 0) {
        this.ws.unsubscribe("userFills", this.creds.address.toLowerCase(), {
          accountIndex: this.creds.accountIndex ?? 0,
        });
      }
    };
  }

  subscribePositions(cb: (p: Position) => void): Unsubscribe {
    if (this.positionCbs.size === 0) {
      this.ws.subscribe("positions", this.creds.address.toLowerCase(), {
        accountIndex: this.creds.accountIndex ?? 0,
      });
    }
    this.positionCbs.add(cb);
    return () => {
      this.positionCbs.delete(cb);
      if (this.positionCbs.size === 0) {
        this.ws.unsubscribe("positions", this.creds.address.toLowerCase(), {
          accountIndex: this.creds.accountIndex ?? 0,
        });
      }
    };
  }

  subscribeOrders(cb: (o: OpenOrder) => void): Unsubscribe {
    if (this.orderCbs.size === 0) {
      this.ws.subscribe("orders", this.creds.address.toLowerCase(), {
        accountIndex: this.creds.accountIndex ?? 0,
      });
    }
    this.orderCbs.add(cb);
    return () => {
      this.orderCbs.delete(cb);
      if (this.orderCbs.size === 0) {
        this.ws.unsubscribe("orders", this.creds.address.toLowerCase(), {
          accountIndex: this.creds.accountIndex ?? 0,
        });
      }
    };
  }

  async getOpenOrders(): Promise<OpenOrder[]> {
    const raw = await this.rest.getPublic<
      RawOpenOrder[] | { orders?: RawOpenOrder[]; openOrders?: RawOpenOrder[] }
    >("/v1/openOrders", {
      address: this.creds.address,
      accountIndex: this.creds.accountIndex ?? 0,
    });
    const list = Array.isArray(raw)
      ? raw
      : (raw.orders ?? raw.openOrders ?? []);
    for (const o of list) {
      if (o.orderId && o.marketId !== undefined) {
        this.orderMarketIds.set(o.orderId, o.marketId);
      }
    }
    return list.map(normalizeOpenOrder);
  }

  async placeOrders(reqs: OrderReq[]): Promise<OrderAck[]> {
    if (this.marketsBySymbol.size === 0) await this.refreshMarketsCache();
    const acks: OrderAck[] = [];
    for (let i = 0; i < reqs.length; i += BATCH_LIMIT) {
      const chunk = reqs.slice(i, i + BATCH_LIMIT);
      acks.push(...(await this.placeBatch(chunk)));
    }
    return acks;
  }

  private async placeBatch(reqs: OrderReq[]): Promise<OrderAck[]> {
    const sharedTs = String(nowNs());
    const goodTil = defaultGoodTilTimeUs();
    const elements: Array<{
      body: Record<string, unknown>;
      payload: string;
      signature: string;
      clientId?: string;
    }> = [];

    for (const req of reqs) {
      const cached = this.marketsBySymbol.get(req.market);
      if (!cached) throw new Error(`unknown market: ${req.market}`);
      const { info } = cached;
      if (!req.price || !req.size) {
        throw new Error("limit price and size required");
      }
      const price = snapToIncrement(req.price, info.tickSize);
      const size = snapToIncrement(req.size, info.stepSize);
      const { tifEnum, tifName } = tifForOrder(req.postOnly, req.timeInForce);
      const clientId = sanitizeClientId(req.clientOrderId);
      const payload = buildPlacePayload({
        address: this.creds.address,
        accountIndex: this.creds.accountIndex ?? 0,
        clientId,
        ct: sharedTs,
        goodTilTimeUs: goodTil,
        marketId: info.marketId,
        priceTicks: toInt(price, info.tickSize),
        qtyQuantums: toInt(size, info.stepSize),
        reduceOnly: req.reduceOnly,
        side: req.side,
        tif: tifEnum,
      });
      const signature = signScheme1(payload, this.creds.signingKey);
      const body: Record<string, unknown> = {
        address: this.creds.address,
        accountIndex: this.creds.accountIndex ?? 0,
        marketId: info.marketId,
        orderSide: req.side.toUpperCase(),
        orderType: "LIMIT",
        quantity: size,
        price,
        timeInForce: tifName,
        goodTilTime: goodTil,
        reduceOnly: Boolean(req.reduceOnly),
        timestamp: Number(sharedTs),
      };
      if (clientId) body.clientId = clientId;
      elements.push({ body, payload, signature, clientId });
    }

    // Prefer WS; fall back to REST.
    try {
      if (elements.length === 1) {
        const el = elements[0]!;
        const msg = await this.ws.post("placeOrder", el.body, {
          signature: el.signature,
          timestampNs: sharedTs,
        });
        return [ackFromWs(msg, el.clientId)];
      }
      const batchBody = {
        orders: elements.map((e) => ({ ...e.body, signature: e.signature })),
      };
      const msg = await this.ws.post("batchPlaceOrders", batchBody, {
        signature: elements[0]!.signature,
        timestampNs: sharedTs,
      });
      return acksFromBatchWs(msg, elements);
    } catch {
      if (elements.length === 1) {
        const el = elements[0]!;
        const res = await this.rest.postSignedScheme1<{
          orderId?: string;
          status?: string;
          error?: string;
        }>("/v1/placeOrder", el.body, el.payload, {
          address: this.creds.address,
        });
        if (res.orderId) {
          const mId = el.body.marketId as number;
          this.orderMarketIds.set(res.orderId, mId);
        }
        return [
          {
            orderId: res.orderId ?? "",
            clientOrderId: el.clientId,
            status: res.status ?? "ACK",
            error: res.error,
          },
        ];
      }
      const res = await this.rest.postBatchPlace<{
        responses?: Array<{
          orderId?: string;
          status?: string;
          error?: string;
          marketId?: number;
        }>;
      }>(elements, sharedTs);
      return (res.responses ?? []).map((r, i) => {
        if (r.orderId && r.marketId !== undefined) {
          this.orderMarketIds.set(r.orderId, r.marketId);
        } else if (r.orderId) {
          const mId = elements[i]?.body.marketId as number | undefined;
          if (mId !== undefined) this.orderMarketIds.set(r.orderId, mId);
        }
        return {
          orderId: r.orderId ?? "",
          clientOrderId: elements[i]?.clientId,
          status: r.status ?? "ACK",
          error: r.error,
        };
      });
    }
  }

  async cancelOrders(orderIds: string[]): Promise<void> {
    if (orderIds.length === 0) return;
    // Resolve marketIds
    const missing = orderIds.filter((id) => !this.orderMarketIds.has(id));
    if (missing.length) {
      try {
        await this.getOpenOrders();
      } catch {
        /* best effort */
      }
    }
    const sharedTs = String(nowNs());
    const cancels: Array<{
      body: Record<string, unknown>;
      payload: string;
      signature: string;
    }> = [];
    for (const orderId of orderIds) {
      const marketId = this.orderMarketIds.get(orderId);
      if (marketId === undefined) {
        throw new Error(`cannot cancel ${orderId}: unknown marketId`);
      }
      const payload = buildCancelPayload({
        address: this.creds.address,
        accountIndex: this.creds.accountIndex ?? 0,
        ct: sharedTs,
        orderId,
        marketId,
      });
      const signature = signScheme1(payload, this.creds.signingKey);
      cancels.push({
        body: {
          address: this.creds.address,
          accountIndex: this.creds.accountIndex ?? 0,
          marketId,
          kind: "orderId",
          orderId,
          timestamp: Number(sharedTs),
          signature,
        },
        payload,
        signature,
      });
    }

    try {
      if (cancels.length === 1) {
        const c = cancels[0]!;
        await this.ws.post("cancelOrder", c.body, {
          signature: c.signature,
          timestampNs: sharedTs,
        });
      } else {
        await this.ws.post(
          "batchCancelOrders",
          { cancels: cancels.map((c) => c.body) },
          { signature: cancels[0]!.signature, timestampNs: sharedTs },
        );
      }
    } catch {
      if (cancels.length === 1) {
        const c = cancels[0]!;
        await this.rest.postSignedScheme1(
          "/v1/cancelOrder",
          c.body,
          c.payload,
          { address: this.creds.address },
        );
      } else {
        await this.rest.postBatchCancel(cancels, sharedTs);
      }
    }
  }

  async cancelAll(): Promise<void> {
    const body = {
      address: this.creds.address,
      accountIndex: this.creds.accountIndex ?? 0,
    };
    try {
      await this.ws.postScheme2("cancelAllOrders", body, this.creds.signingKey);
    } catch {
      await this.rest.postSignedScheme2(
        "/v1/cancelAllOrders",
        "cancelAllOrders",
        body,
        { address: this.creds.address },
      );
    }
  }

  armDeadMansSwitch(_timeoutSec: number): void {
    this.dmsArmed = true;
    void this.refreshDms();
    if (this.dmsTimer) clearInterval(this.dmsTimer);
    this.dmsTimer = setInterval(() => void this.refreshDms(), DMS_REFRESH_MS);
    this.dmsTimer.unref?.();
  }

  disarmDeadMansSwitch(): void {
    this.dmsArmed = false;
    if (this.dmsTimer) {
      clearInterval(this.dmsTimer);
      this.dmsTimer = undefined;
    }
    const body = {
      address: this.creds.address,
      accountIndex: this.creds.accountIndex ?? 0,
      // omit time to disarm
    };
    void this.rest
      .postSignedScheme2("/v1/scheduleCancel", "scheduleCancel", body, {
        address: this.creds.address,
      })
      .catch(() => {});
  }

  private async refreshDms(): Promise<void> {
    if (!this.dmsArmed) return;
    const time = Number(BigInt(Date.now()) * 1000n + BigInt(DMS_LEAD_US));
    const body = {
      address: this.creds.address,
      accountIndex: this.creds.accountIndex ?? 0,
      time,
    };
    try {
      await this.rest.postSignedScheme2(
        "/v1/scheduleCancel",
        "scheduleCancel",
        body,
        { address: this.creds.address },
      );
    } catch (e) {
      console.warn(`[arcus] scheduleCancel refresh failed: ${(e as Error).message}`);
    }
  }

  private async refreshMarketsCache(): Promise<void> {
    const [marketsRes, feesRes] = await Promise.all([
      this.rest.getPublic<{ markets?: RawMarketInfo[] }>("/v1/markets"),
      this.rest
        .getPublic<RawFeeTier>("/v1/feetiers")
        .catch(() => undefined),
    ]);
    const fees = feeBpsFromTiers(feesRes);
    if (!feesRes) {
      // Documented fallback — live Base was 0 maker / 2.25 taker bps (2026-09).
      void DEFAULT_MAKER_FEE_BPS;
      void DEFAULT_TAKER_FEE_BPS;
    }
    this.marketsBySymbol.clear();
    this.marketsById.clear();
    for (const info of marketsRes.markets ?? []) {
      const market = normalizeMarket(info, fees);
      const cached = { info, market };
      this.marketsBySymbol.set(info.marketDisplayName, cached);
      this.marketsById.set(info.marketId, cached);
    }
  }

  private routeWsMessage(msg: ArcusWsMessage): void {
    const channel = msg.channel;
    if (!channel) return;
    if (msg.type !== "subscribed" && msg.type !== "channel_data") return;

    switch (channel) {
      case "l2Orderbook":
      case "l2OrderbookUpdates": {
        const { sets, displayMarket } = this.resolveBookListeners(msg.id);
        const book = normalizeBook(
          displayMarket,
          (msg.contents ?? {}) as RawBookContents,
        );
        if (sets.length === 0) {
          this.logBookMissOnce(msg.id);
          break;
        }
        for (const set of sets) for (const cb of set) cb(book);
        break;
      }
      case "userFills": {
        const contents = msg.contents as
          | { fills?: RawFill[] }
          | RawFill
          | RawFill[]
          | undefined;
        const fills = Array.isArray(contents)
          ? contents
          : contents && "fills" in contents && Array.isArray(contents.fills)
            ? contents.fills
            : contents
              ? [contents as RawFill]
              : [];
        // Subscribe ACK often includes a historical snapshot. Seed dedupe only —
        // do not emit (would inflate session volume by ~lifetime recent fills).
        if (msg.type === "subscribed") {
          for (const raw of fills) {
            this.rememberFillId(this.fillDedupeKey(normalizeFill(raw)));
          }
          break;
        }
        for (const raw of fills) {
          const fill = normalizeFill(raw);
          if (!this.rememberFillId(this.fillDedupeKey(fill))) continue;
          for (const cb of this.fillCbs) cb(fill);
        }
        break;
      }
      case "positions": {
        const contents = msg.contents as
          | { positions?: RawPosition[] | Record<string, RawPosition> }
          | RawPosition
          | RawPosition[]
          | undefined;
        let list: RawPosition[] = [];
        if (Array.isArray(contents)) list = contents;
        else if (contents && "positions" in contents) {
          const p = contents.positions;
          list = Array.isArray(p) ? p : p ? Object.values(p) : [];
        } else if (contents && "marketDisplayName" in (contents as object)) {
          list = [contents as RawPosition];
        }
        for (const raw of list) {
          const pos = normalizePosition(raw);
          for (const cb of this.positionCbs) cb(pos);
        }
        break;
      }
      case "orders": {
        const contents = msg.contents as
          | { orders?: RawOpenOrder[] }
          | RawOpenOrder
          | RawOpenOrder[]
          | undefined;
        const orders = Array.isArray(contents)
          ? contents
          : contents && "orders" in contents && Array.isArray(contents.orders)
            ? contents.orders
            : contents
              ? [contents as RawOpenOrder]
              : [];
        for (const raw of orders) {
          if (raw.orderId && raw.marketId !== undefined) {
            this.orderMarketIds.set(raw.orderId, raw.marketId);
          }
          const order = normalizeOpenOrder(raw);
          for (const cb of this.orderCbs) cb(order);
        }
        break;
      }
    }
  }

  /**
   * Resolve bookCbs for an Arcus l2 message id.
   * Subscribe keys use display names (BTC-USD); channel_data may echo numeric marketId.
   * Try the raw id, then marketsById / marketsBySymbol, and fan-out to every matching key.
   */
  private resolveBookListeners(msgId: string | number | undefined): {
    sets: Array<Set<(u: BookUpdate) => void>>;
    displayMarket: string;
  } {
    const raw = String(msgId ?? "");
    const keys = new Set<string>();
    if (raw) keys.add(raw);

    let cached: CachedMarket | undefined;
    if (raw !== "") {
      const asNum = Number(raw);
      if (Number.isFinite(asNum)) cached = this.marketsById.get(asNum);
      if (!cached) cached = this.marketsBySymbol.get(raw);
    }
    if (cached) {
      keys.add(cached.info.marketDisplayName);
      keys.add(String(cached.info.marketId));
    }

    // Fan-out: any existing bookCbs key that matches resolved symbol or marketId.
    for (const key of this.bookCbs.keys()) {
      if (!cached) continue;
      if (
        key === cached.info.marketDisplayName ||
        key === String(cached.info.marketId)
      ) {
        keys.add(key);
      }
    }

    const seen = new Set<Set<(u: BookUpdate) => void>>();
    const sets: Array<Set<(u: BookUpdate) => void>> = [];
    for (const key of keys) {
      const set = this.bookCbs.get(key);
      if (set && set.size > 0 && !seen.has(set)) {
        seen.add(set);
        sets.push(set);
      }
    }

    const displayMarket = cached?.info.marketDisplayName ?? raw;
    return { sets, displayMarket };
  }

  private logBookMissOnce(msgId: string | number | undefined): void {
    const now = Date.now();
    if (now - this.bookMissLogAt < ArcusVenue.BOOK_MISS_LOG_MS) return;
    this.bookMissLogAt = now;
    console.warn(
      `[arcus] l2Orderbook id=${String(msgId ?? "")} had no bookCbs listeners (unresolved or empty)`,
    );
  }

  private fillDedupeKey(fill: Fill): string {
    if (fill.fillId) return fill.fillId;
    return `${fill.orderId}|${fill.price}|${fill.size}|${fill.timestamp}`;
  }

  /** @returns true if newly recorded (caller should emit), false if duplicate. */
  private rememberFillId(id: string): boolean {
    if (this.seenFillIds.has(id)) return false;
    this.seenFillIds.add(id);
    if (this.seenFillIds.size > ArcusVenue.SEEN_FILL_IDS_MAX) {
      const oldest = this.seenFillIds.values().next().value;
      if (oldest !== undefined) this.seenFillIds.delete(oldest);
    }
    return true;
  }
}

function sanitizeClientId(id: string | undefined): string | undefined {
  if (!id) return undefined;
  const cleaned = id.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 36);
  return cleaned || undefined;
}

function ackFromWs(msg: ArcusWsMessage, clientId?: string): OrderAck {
  const result = (msg.result ?? {}) as {
    orderId?: string;
    status?: string;
    error?: string;
  };
  const err =
    typeof msg.error === "string"
      ? msg.error
      : msg.error && typeof msg.error === "object"
        ? msg.error.message
        : result.error;
  return {
    orderId: result.orderId ?? "",
    clientOrderId: clientId,
    status: result.status ?? (msg.status === 202 ? "ACK" : String(msg.status ?? "ACK")),
    error: err,
  };
}

function acksFromBatchWs(
  msg: ArcusWsMessage,
  elements: Array<{ clientId?: string; body: Record<string, unknown> }>,
): OrderAck[] {
  const result = msg.result as
    | { responses?: Array<{ orderId?: string; status?: string; error?: string; marketId?: number }> }
    | undefined;
  const responses = result?.responses;
  if (responses?.length) {
    return responses.map((r, i) => ({
      orderId: r.orderId ?? "",
      clientOrderId: elements[i]?.clientId,
      status: r.status ?? "ACK",
      error: r.error,
    }));
  }
  // Single ack for whole batch
  return elements.map((el) => ({
    orderId: "",
    clientOrderId: el.clientId,
    status: msg.status === 202 ? "ACK" : String(msg.status ?? "ACK"),
  }));
}

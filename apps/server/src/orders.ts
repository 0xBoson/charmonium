import type { OrderReq, OrderAck, OpenOrder } from "@charmonium/shared";

/**
 * Tracks every order Charmonium has placed this process, independent of the
 * venue's own view. This is the safety ledger behind the kill switch: if we
 * placed it, we know its id and can guarantee-cancel it — even if a WS update
 * was missed. Reconciliation (M4) diffs this against the venue snapshot to
 * adopt or cancel orphans.
 */

export type TrackedStatus =
  | "pending" // sent, no ack yet
  | "open" // resting on the book
  | "filled"
  | "canceled"
  | "rejected";

export interface TrackedOrder {
  orderId?: string;
  clientOrderId?: string;
  market: string;
  side: "buy" | "sell";
  price?: string;
  size?: string;
  status: TrackedStatus;
  postOnly?: boolean;
  reduceOnly?: boolean;
  placedAt: number;
  updatedAt: number;
}

const TERMINAL: ReadonlySet<TrackedStatus> = new Set([
  "filled",
  "canceled",
  "rejected",
]);

export class OrderRegistry {
  // Keyed by venue orderId once known; pre-ack orders keyed by clientOrderId.
  private readonly byId = new Map<string, TrackedOrder>();
  private readonly byClient = new Map<string, TrackedOrder>();

  constructor(private readonly now: () => number = () => Date.now()) {}

  /** Record intent before the venue responds. */
  track(req: OrderReq): TrackedOrder {
    const t: TrackedOrder = {
      clientOrderId: req.clientOrderId,
      market: req.market,
      side: req.side,
      price: req.price,
      size: req.size,
      status: "pending",
      postOnly: req.postOnly,
      reduceOnly: req.reduceOnly,
      placedAt: this.now(),
      updatedAt: this.now(),
    };
    if (req.clientOrderId) this.byClient.set(req.clientOrderId, t);
    return t;
  }

  /** Fold in the venue ack: bind the orderId and initial status. */
  applyAck(ack: OrderAck): void {
    const t =
      (ack.clientOrderId && this.byClient.get(ack.clientOrderId)) ||
      (ack.orderId && this.byId.get(ack.orderId)) ||
      undefined;
    const target: TrackedOrder = t ?? {
      market: "",
      side: "buy",
      status: "pending",
      placedAt: this.now(),
      updatedAt: this.now(),
    };
    target.orderId = ack.orderId || target.orderId;
    target.clientOrderId = ack.clientOrderId ?? target.clientOrderId;
    target.status = ack.error ? "rejected" : mapStatus(ack.status);
    target.updatedAt = this.now();
    if (target.orderId) this.byId.set(target.orderId, target);
  }

  /** Fold in a live order update from the WS stream. */
  applyUpdate(o: OpenOrder): void {
    const t =
      this.byId.get(o.orderId) ||
      (o.clientOrderId && this.byClient.get(o.clientOrderId)) ||
      undefined;
    const target: TrackedOrder = t ?? {
      orderId: o.orderId,
      clientOrderId: o.clientOrderId,
      market: o.market,
      side: o.side,
      status: "open",
      placedAt: this.now(),
      updatedAt: this.now(),
    };
    target.orderId = o.orderId || target.orderId;
    target.market = o.market || target.market;
    target.price = o.price ?? target.price;
    // Do not blank a known size with "0"/empty from partial WS payloads.
    target.size = coalesceSize(o.size, target.size);
    target.status = mapStatus(o.status);
    target.updatedAt = this.now();
    if (target.orderId) this.byId.set(target.orderId, target);
  }

  /** Mark everything we think is live as canceled (after a cancelAll). */
  markAllCanceled(): void {
    for (const t of this.byId.values()) {
      if (!TERMINAL.has(t.status)) {
        t.status = "canceled";
        t.updatedAt = this.now();
      }
    }
  }

  markCanceled(orderId: string): void {
    const t = this.byId.get(orderId);
    if (t && !TERMINAL.has(t.status)) {
      t.status = "canceled";
      t.updatedAt = this.now();
    }
  }

  /** Orders we believe are still resting (pending or open). */
  live(): TrackedOrder[] {
    return this.all().filter((t) => !TERMINAL.has(t.status));
  }

  liveIds(): string[] {
    return this.live()
      .map((t) => t.orderId)
      .filter((id): id is string => !!id);
  }

  /** Every tracked order, de-duplicated across the id/client indexes. */
  all(): TrackedOrder[] {
    const seen = new Set<TrackedOrder>();
    for (const t of this.byId.values()) seen.add(t);
    for (const t of this.byClient.values()) seen.add(t);
    return [...seen];
  }

  /** Drop terminal orders older than maxAgeMs to bound memory. */
  prune(maxAgeMs = 5 * 60_000): void {
    const cutoff = this.now() - maxAgeMs;
    for (const [id, t] of this.byId) {
      if (TERMINAL.has(t.status) && t.updatedAt < cutoff) this.byId.delete(id);
    }
    for (const [cid, t] of this.byClient) {
      if (TERMINAL.has(t.status) && t.updatedAt < cutoff)
        this.byClient.delete(cid);
    }
  }
}

/** Keep a real size if an update arrives with blank/"0". */
function coalesceSize(
  incoming: string | undefined,
  existing: string | undefined,
): string | undefined {
  const incOk =
    incoming !== undefined &&
    incoming !== "" &&
    Number(incoming) > 0;
  if (incOk) return incoming;
  const existOk =
    existing !== undefined &&
    existing !== "" &&
    Number(existing) > 0;
  if (existOk) return existing;
  return incoming ?? existing;
}

function mapStatus(s: string | undefined): TrackedStatus {
  switch (s) {
    case "fullyFilled":
    case "filled":
      return "filled";
    case "canceled":
    case "cancelled":
      return "canceled";
    case "rejected":
      return "rejected";
    case "open":
    case "partiallyFilled":
    case "untriggered":
      return "open";
    default:
      return "pending";
  }
}

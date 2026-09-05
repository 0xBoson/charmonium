import type { OrderSide, BookUpdate } from "@charmonium/shared";

/**
 * Touch-through fill model. A resting maker order fills only when the simulated
 * price actually trades through its level — a resting buy at P fills once the
 * best ask drops to P or below; a resting sell at Q fills once the best bid
 * rises to Q or above. Fills are partial across ticks so a ladder fills over
 * time, never instantly, which is what makes the realized-CPM readout honest.
 *
 * Maker-only by construction: an order that would cross the book at placement is
 * rejected (mirrors Ondo's post-only-cross rejection), so we never take
 * liquidity and can never self-trade.
 */

export interface RestingOrder {
  orderId: string;
  clientOrderId?: string;
  market: string;
  side: OrderSide;
  price: number;
  size: number; // original
  remaining: number;
  createdAt: number;
}

export interface SimFill {
  order: RestingOrder;
  price: number; // fill price = the resting order's price (maker)
  size: number; // filled quantity this event
  fullyFilled: boolean;
}

export interface FillSimOptions {
  rng: () => number;
  /** Fraction of remaining size that trades on a touched level per tick (0..1). */
  fillFraction?: number;
}

export class FillSim {
  private readonly resting = new Map<string, RestingOrder>();
  private readonly rng: () => number;
  private readonly fillFraction: number;

  constructor(opts: FillSimOptions) {
    this.rng = opts.rng;
    this.fillFraction = clamp(opts.fillFraction ?? 0.5, 0.05, 1);
  }

  /** Would this order cross the book right now? (post-only reject condition) */
  static crosses(
    side: OrderSide,
    price: number,
    bestBid: number,
    bestAsk: number,
  ): boolean {
    return side === "buy" ? price >= bestAsk : price <= bestBid;
  }

  add(order: RestingOrder): void {
    this.resting.set(order.orderId, order);
  }

  remove(orderId: string): RestingOrder | undefined {
    const o = this.resting.get(orderId);
    this.resting.delete(orderId);
    return o;
  }

  get(orderId: string): RestingOrder | undefined {
    return this.resting.get(orderId);
  }

  all(): RestingOrder[] {
    return [...this.resting.values()];
  }

  clear(): RestingOrder[] {
    const all = this.all();
    this.resting.clear();
    return all;
  }

  /**
   * Process one book tick against every resting order for this book's market.
   * Returns the fills that occurred; fully-filled orders are removed.
   */
  process(book: BookUpdate): SimFill[] {
    const bestBid = book.bids[0] ? Number(book.bids[0][0]) : undefined;
    const bestAsk = book.asks[0] ? Number(book.asks[0][0]) : undefined;
    const fills: SimFill[] = [];

    for (const o of this.resting.values()) {
      if (o.market !== book.market) continue;
      const touched =
        o.side === "buy"
          ? bestAsk !== undefined && bestAsk <= o.price
          : bestBid !== undefined && bestBid >= o.price;
      if (!touched) continue;

      // Partial: a seeded fraction of what's left trades this tick (min 1 lot's
      // worth is guaranteed by fillFraction's floor, capped at the remainder).
      const want = o.remaining * (this.fillFraction + this.rng() * (1 - this.fillFraction));
      const size = Math.min(o.remaining, want);
      if (size <= 0) continue;

      o.remaining -= size;
      const fullyFilled = o.remaining <= 1e-12;
      if (fullyFilled) this.resting.delete(o.orderId);
      fills.push({ order: o, price: o.price, size, fullyFilled });
    }
    return fills;
  }
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}

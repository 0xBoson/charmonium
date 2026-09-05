import type { OrderSide } from "@charmonium/shared";

/**
 * Quote reconciliation: diff the quotes we WANT resting against the quotes we
 * currently HAVE resting, and emit only the necessary cancels + places.
 *
 * The whole point is to avoid cancel-all-then-replace every refresh cycle. That
 * would burn rate limit and — worse — throw away queue position on orders whose
 * price hasn't actually changed. Instead we keep any resting order that still
 * matches a desired quote within a tick, so it holds its place in the book.
 */

export interface DesiredQuote {
  side: OrderSide;
  price: number;
  size: number;
  /** When set, engine places with reduceOnly (urgent flatten exit). */
  reduceOnly?: boolean;
}

export interface RestingQuote {
  orderId: string;
  side: OrderSide;
  price: number;
  size: number; // remaining size
}

export interface ReconcileOpts {
  tickSize: number;
  /** How far (in ticks) a resting price may drift from desired and still count as a match. */
  priceTolTicks?: number;
  /** Relative size drift tolerated before we replace a matched order. */
  sizeTolFrac?: number;
}

export interface ReconcilePlan {
  place: DesiredQuote[];
  cancel: string[]; // orderIds
  keep: { orderId: string; desired: DesiredQuote }[]; // matched + untouched
}

/**
 * Greedy nearest-price matching, per side. For each desired quote we take the
 * closest still-unmatched resting order within the price tolerance; if its size
 * is also close enough we keep it (no churn), otherwise we replace it. Leftover
 * desired quotes are placed; leftover resting orders are canceled.
 */
export function reconcile(
  desired: DesiredQuote[],
  resting: RestingQuote[],
  opts: ReconcileOpts,
): ReconcilePlan {
  const priceTol = (opts.priceTolTicks ?? 1) * opts.tickSize;
  const sizeTol = opts.sizeTolFrac ?? 0.25;

  const plan: ReconcilePlan = { place: [], cancel: [], keep: [] };

  for (const side of ["buy", "sell"] as const) {
    const wants = desired.filter((d) => d.side === side);
    const have = resting.filter((r) => r.side === side);
    const claimed = new Set<string>(); // resting orderIds already matched

    for (const want of wants) {
      // Nearest unclaimed resting order within the price tolerance.
      let best: RestingQuote | undefined;
      let bestDist = Infinity;
      for (const r of have) {
        if (claimed.has(r.orderId)) continue;
        const dist = Math.abs(r.price - want.price);
        if (dist <= priceTol && dist < bestDist) {
          best = r;
          bestDist = dist;
        }
      }

      if (!best) {
        plan.place.push(want);
        continue;
      }

      claimed.add(best.orderId);
      const sizeDrift =
        want.size > 0 ? Math.abs(best.size - want.size) / want.size : 0;
      if (sizeDrift <= sizeTol) {
        plan.keep.push({ orderId: best.orderId, desired: want });
      } else {
        // Price is fine but size moved too much — replace to re-anchor size.
        plan.cancel.push(best.orderId);
        plan.place.push(want);
      }
    }

    // Any resting order on this side we didn't reuse is stale — cancel it.
    for (const r of have) {
      if (!claimed.has(r.orderId)) plan.cancel.push(r.orderId);
    }
  }

  return plan;
}

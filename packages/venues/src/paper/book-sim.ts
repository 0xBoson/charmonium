import type { Market, BookUpdate, BookLevel } from "@charmonium/shared";

/**
 * Synthetic order-book simulator: a seeded geometric random walk on the mid,
 * wrapped in a small ladder of decaying depth. Deterministic given its RNG, so
 * paper runs and tests reproduce exactly.
 *
 * The absolute price level is cosmetic — every Charmonium metric (CPM, turnover,
 * imbalance) is expressed in basis points or as a fraction of notional, so the
 * seed price only affects what the book panel displays, never the economics.
 */

export interface BookSimOptions {
  market: Market;
  /** Starting mid price. */
  mid: number;
  /** Per-tick volatility in basis points (1 sigma of the log-return). */
  volBps: number;
  /** Uniform [0,1) source — seed it for determinism. */
  rng: () => number;
  /** Depth levels synthesized on each side. */
  depth?: number;
  /** Typical size resting at each synthetic level (base units). */
  levelSize?: number;
}

export class BookSim {
  private mid: number;
  private readonly tick: number;
  private readonly halfSpread: number;
  private readonly depth: number;
  private readonly levelSize: number;
  private readonly sigma: number;
  private readonly rng: () => number;
  private ts = 0;

  constructor(private readonly opts: BookSimOptions) {
    this.mid = opts.mid;
    this.tick = Number(opts.market.quoteIncrement) || 0.01;
    // Tightest venue-representable market: one tick each side of mid.
    this.halfSpread = this.tick;
    this.depth = Math.max(1, opts.depth ?? 5);
    this.levelSize = opts.levelSize ?? 10;
    this.sigma = opts.volBps / 10_000;
    this.rng = opts.rng;
  }

  /** Advance the mid one tick along the random walk. */
  step(): void {
    const z = gaussian(this.rng);
    this.mid = Math.max(this.tick, this.mid * Math.exp(this.sigma * z));
    this.ts += 1;
  }

  /**
   * Peg the mid to an external reference (the real-public-book source) instead
   * of the random walk. The ladder + spread are still synthesized around it, and
   * fills touch through this same book — so a run tracks real price action while
   * staying fully self-consistent. A jump moves price through resting levels
   * exactly as a real trade-through would.
   */
  driveTo(mid: number): void {
    if (mid > 0) this.mid = Math.max(this.tick, mid);
    this.ts += 1;
  }

  get bestBid(): number {
    return roundDown(this.mid - this.halfSpread, this.tick);
  }

  get bestAsk(): number {
    return roundUp(this.mid + this.halfSpread, this.tick);
  }

  get midPrice(): number {
    return this.mid;
  }

  /** Current book in the exact Ondo/shared shape (bids desc, asks asc). */
  snapshot(): BookUpdate {
    const bids: BookLevel[] = [];
    const asks: BookLevel[] = [];
    const bid0 = this.bestBid;
    const ask0 = this.bestAsk;
    for (let i = 0; i < this.depth; i++) {
      const size = (this.levelSize * (this.depth - i)) / this.depth; // decays outward
      bids.push([fmt(bid0 - i * this.tick, this.tick), size.toFixed(4)]);
      asks.push([fmt(ask0 + i * this.tick, this.tick), size.toFixed(4)]);
    }
    return {
      market: this.opts.market.symbol,
      bids,
      asks,
      timestamp: this.ts,
    };
  }
}

/** Standard normal via Box–Muller from a uniform source. */
function gaussian(rng: () => number): number {
  let u1 = rng();
  const u2 = rng();
  if (u1 <= 0) u1 = Number.MIN_VALUE; // guard log(0)
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

function roundDown(v: number, step: number): number {
  return Math.floor(v / step) * step;
}
function roundUp(v: number, step: number): number {
  return Math.ceil(v / step) * step;
}
function fmt(v: number, step: number): string {
  const decimals = (String(step).split(".")[1] ?? "").length;
  return v.toFixed(decimals);
}

/** Mulberry32 — tiny seeded PRNG, uniform in [0,1). */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

import type { OrderSide, Fill, Position } from "@charmonium/shared";
import type { AccountBalance } from "../venue.ts";

/**
 * Local account ledger for paper trading. Applies maker fills to a signed
 * position with average-entry accounting, books realized PnL on reducing or
 * flipping fills, accrues maker fees, and reports an AccountBalance in the exact
 * shape the real venue returns — so the GUI and risk engine can't tell the
 * difference.
 */

interface PositionBook {
  size: number; // signed base qty (+long, -short)
  entryPrice: number; // average entry of the open position
  realizedPnl: number;
}

export interface PaperFillInput {
  fillId: string;
  orderId: string;
  clientOrderId?: string;
  market: string;
  side: OrderSide;
  price: number;
  size: number;
  makerFeeBps: number;
  /** When set, fee uses this rate instead of makerFeeBps (taker flatten). */
  takerFeeBps?: number;
  isMaker?: boolean;
  timestamp: number;
}

export class PaperAccount {
  private readonly positions = new Map<string, PositionBook>();
  private feesTotal = 0;
  private leverage = 1;

  constructor(private readonly capital: number) {}

  setLeverage(lev: number): void {
    this.leverage = lev > 0 ? lev : 1;
  }

  /** Apply a maker fill; returns the normalized Fill (with fee + realized PnL). */
  applyFill(input: PaperFillInput): Fill {
    const book = this.positions.get(input.market) ?? {
      size: 0,
      entryPrice: 0,
      realizedPnl: 0,
    };

    const signed = input.side === "buy" ? input.size : -input.size;
    const notional = input.price * input.size;
    const isMaker = input.isMaker !== false && input.takerFeeBps === undefined;
    const feeBps = isMaker
      ? input.makerFeeBps
      : (input.takerFeeBps ?? input.makerFeeBps);
    const fee = (notional * feeBps) / 10_000;
    this.feesTotal += fee;

    let realized = 0;
    const sameDirection = book.size === 0 || Math.sign(signed) === Math.sign(book.size);

    if (sameDirection) {
      // Growing (or opening) the position: blend the average entry.
      const newSize = book.size + signed;
      book.entryPrice =
        newSize === 0
          ? 0
          : (book.entryPrice * book.size + input.price * signed) / newSize;
      book.size = newSize;
    } else {
      // Reducing / closing / flipping: realize PnL on the closed portion.
      const closing = Math.min(Math.abs(signed), Math.abs(book.size));
      const dir = Math.sign(book.size); // +1 long being reduced, -1 short
      realized = (input.price - book.entryPrice) * dir * closing;
      book.realizedPnl += realized;

      const remainderAfterClose = Math.abs(book.size) - closing;
      if (Math.abs(signed) > Math.abs(book.size)) {
        // Flipped through flat — the excess opens a new position at fill price.
        const flipped = Math.abs(signed) - Math.abs(book.size);
        book.size = Math.sign(signed) * flipped;
        book.entryPrice = input.price;
      } else {
        book.size = dir * remainderAfterClose;
        if (book.size === 0) book.entryPrice = 0;
      }
    }

    this.positions.set(input.market, book);

    return {
      fillId: input.fillId,
      orderId: input.orderId,
      market: input.market,
      side: input.side,
      price: String(input.price),
      size: String(input.size),
      fee: fee.toFixed(6),
      isMaker,
      timestamp: input.timestamp,
      pnl: realized !== 0 ? realized.toFixed(6) : undefined,
    };
  }


  /**
   * Test/helper: set absolute inventory without going through the fill stream.
   * Used by flatten-on-stop tests to seed residual perp size.
   */
  forcePosition(market: string, size: number, entryPrice: number): void {
    if (!Number.isFinite(size) || size === 0) {
      this.positions.delete(market);
      return;
    }
    this.positions.set(market, {
      size,
      entryPrice: entryPrice > 0 ? entryPrice : 0,
      realizedPnl: this.positions.get(market)?.realizedPnl ?? 0,
    });
  }

  netSize(market: string): number {
    return this.positions.get(market)?.size ?? 0;
  }

  realizedPnl(market?: string): number {
    if (market) return this.positions.get(market)?.realizedPnl ?? 0;
    let total = 0;
    for (const b of this.positions.values()) total += b.realizedPnl;
    return total;
  }

  get fees(): number {
    return this.feesTotal;
  }

  /** Position snapshot in the shared shape, marked at `mark`. */
  position(market: string, mark: number): Position | undefined {
    const b = this.positions.get(market);
    if (!b || b.size === 0) return undefined;
    const unrealized = (mark - b.entryPrice) * b.size;
    return {
      market,
      size: String(b.size),
      entryPrice: String(b.entryPrice),
      markPrice: String(mark),
      unrealizedPnl: unrealized.toFixed(6),
      leverage: this.leverage,
    };
  }

  unrealizedPnl(marks: Map<string, number>): number {
    let total = 0;
    for (const [market, b] of this.positions) {
      const mark = marks.get(market);
      if (mark !== undefined && b.size !== 0) {
        total += (mark - b.entryPrice) * b.size;
      }
    }
    return total;
  }

  balance(marks: Map<string, number>): AccountBalance {
    const realized = this.realizedPnl();
    const unrealized = this.unrealizedPnl(marks);
    const walletBalance = this.capital + realized - this.feesTotal;
    const marginBalance = walletBalance + unrealized;

    let usedMargin = 0;
    for (const [market, b] of this.positions) {
      const mark = marks.get(market) ?? b.entryPrice;
      usedMargin += (Math.abs(b.size) * mark) / this.leverage;
    }
    const availableMargin = Math.max(0, marginBalance - usedMargin);

    return {
      walletBalance: walletBalance.toFixed(6),
      marginBalance: marginBalance.toFixed(6),
      availableMargin: availableMargin.toFixed(6),
      usedMargin: usedMargin.toFixed(6),
      unrealizedPnl: unrealized.toFixed(6),
      realizedPnl: realized.toFixed(6),
      totalTradingFees: this.feesTotal.toFixed(6),
      underLiquidation: marginBalance <= 0,
    };
  }
}

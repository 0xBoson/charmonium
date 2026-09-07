import type {
  Market,
  ReferencePriceMode,
  BookUpdate,
  OrderSide,
} from "@charmonium/shared";
import { PER_LEVEL_FRACTION } from "./estimator.ts";
import {
  FEE_NEAR_ZERO_BPS,
  INVENTORY_SKEW_TICKS,
  type ModeParams,
  type BiasParams,
} from "./params.ts";
import type { InventoryState } from "./inventory.ts";
import { inventorySkew, clampEntryExposure } from "./inventory.ts";
import type { DesiredQuote } from "./reconcile.ts";
import {
  asReservation,
  gueantAsymptoticOffsets,
  resolveAsTauSec,
  DEFAULT_AS_GAMMA,
  DEFAULT_AS_HORIZON_SEC,
} from "./asGueant.ts";

/**
 * The quoter: given a reference price and the run's config, produce the ladder
 * of passive two-sided quotes we want resting. This is the heart of the market
 * maker — genuinely two-sided (equal levels each side), skewed by bias and by
 * live inventory, and always priced strictly inside a passive band so postOnly
 * never crosses.
 *
 * Inventory-smart (Avellaneda–Stoikov / Guéant — see asGueant.ts + docs/as-gueant.md):
 *  - When σ available: AS reservation r = s − q·γ·σ²·τ (q = net base size).
 *  - Cold start (no σ): fallback reservation = mid − dev × skewTicks × tick.
 *  - When A,k fitted: Guéant asymptotic δ^b(q), δ^a(q) set innermost offsets;
 *    deeper levels ladder with stepTicks. Until then: resolveLevelTickOffsets.
 *  - FULL LADDER shifts around reservation (not size-only).
 *  - urgency tiers let the *exit* side join / improve touch (still postOnly);
 *    the *entry* (adding) side stays behind-touch and widens under stress
 *  - softUnstick (TreadFi Grid Reset): exit prices at mid / mid±1tick postOnly
 *    when mid drifted against avg entry — pair completion before hard stop
 *
 * Spacing is fee/tick-aware:
 *  - makerFeeBps ≈ 0 (e.g. Arcus): innermost = mode.innerTicks from mid,
 *    ladder steps = mode.stepTicks — NOT multi-bps Ondo-era floors.
 *  - material maker fees: half-spread ≥ max(1 tick, makerFee + small edge).
 *  - Advanced spreadBps override: convert bps → ticks, still fee-floored.
 */

export interface QuoteInput {
  reference: number;
  market: Market;
  mode: ModeParams;
  bias: BiasParams;
  deployedNotional: number;
  inventory: InventoryState;
  referenceMode: ReferencePriceMode;
  /** Top-of-book bid when available (from BookUpdate) — postOnly clamp. */
  bestBid?: number;
  /** Top-of-book ask when available (from BookUpdate) — postOnly clamp. */
  bestAsk?: number;
  /**
   * Extra ticks to widen the inventory-*adding* (entry) side after being
   * lifted — short adverse-selection pause. Does not tighten the exit side.
   */
  entryWidenTicks?: number;
  /**
   * Absolute mid vol σ in price/√second from MidVolEstimator.
   * When set, AS reservation replaces the tick-ladder skew heuristic.
   */
  sigma?: number;
  /** Absolute risk aversion γ (BotConfig.asGamma). */
  asGamma?: number;
  /** Horizon τ in seconds before cap (BotConfig.asHorizonSec). */
  asHorizonSec?: number;
  /** Fitted intensity A (fills); with kappa enables Guéant half-spreads. */
  intensityA?: number;
  /** Fitted intensity decay κ (k) in 1/price. */
  intensityKappa?: number;
  /** Master switch; default true when omitted. */
  useAsGueant?: boolean;
}

/** Extra ticks of edge on top of maker fee when fees are material. */
const FEE_EDGE_TICKS = 1;

/**
 * Resolve per-level tick offsets from mid for the current mode + venue fees.
 * Exported for unit tests / diagnostics.
 */
export function resolveLevelTickOffsets(
  mode: ModeParams,
  market: Market,
  reference: number,
): number[] {
  const tick = Number(market.quoteIncrement) || 0.01;
  const makerFeeBps = market.makerFeeBps ?? 0;
  const feeFloorTicks = Math.max(
    1,
    Math.ceil(((Math.max(0, makerFeeBps) / 10_000) * reference) / tick) +
      (makerFeeBps > FEE_NEAR_ZERO_BPS ? FEE_EDGE_TICKS : 0),
  );

  let inner: number;
  let step: number;

  if (mode.spreadBps !== undefined && mode.spreadBps > 0) {
    inner = Math.max(
      feeFloorTicks,
      Math.max(1, Math.round(((mode.spreadBps / 10_000) * reference) / tick)),
    );
    if (mode.levelStepBps !== undefined && mode.levelStepBps > 0) {
      step = Math.max(1, Math.round(((mode.levelStepBps / 10_000) * reference) / tick));
    } else {
      step = Math.max(1, mode.stepTicks);
    }
  } else if (makerFeeBps <= FEE_NEAR_ZERO_BPS) {
    inner = Math.max(1, mode.innerTicks);
    step = Math.max(1, mode.stepTicks);
  } else {
    inner = Math.max(feeFloorTicks, mode.innerTicks);
    step = Math.max(1, mode.stepTicks);
  }

  const offsets: number[] = [];
  for (let i = 0; i < mode.levels; i++) {
    offsets.push(inner + i * step);
  }
  return offsets;
}

/**
 * Cold-start / fallback reservation: mid shifted by inventory deviation.
 * Long (dev>0) → reservation below mid → bids farther, asks closer.
 * Prefer {@link asReservation} when σ is available (AS 2008).
 */
export function reservationPrice(
  mid: number,
  dev: number,
  tick: number,
  skewTicks: number = INVENTORY_SKEW_TICKS,
): number {
  return mid - dev * skewTicks * tick;
}

export function computeQuotes(input: QuoteInput): DesiredQuote[] {
  const {
    reference,
    market,
    mode,
    bias,
    deployedNotional,
    inventory,
    bestBid,
    bestAsk,
    entryWidenTicks = 0,
    sigma,
    asGamma,
    asHorizonSec,
    intensityA,
    intensityKappa,
    useAsGueant = true,
  } = input;
  if (!(reference > 0) || !(deployedNotional > 0)) return [];

  const tick = Number(market.quoteIncrement) || 0.01;
  const baseInc = Number(market.baseIncrement) || 0.0001;
  const perLevelNotional = deployedNotional * PER_LEVEL_FRACTION;

  const leaned = inventorySkew(
    { bid: bias.buySkew, ask: bias.sellSkew },
    inventory,
  );

  const gamma = asGamma !== undefined && asGamma > 0 ? asGamma : DEFAULT_AS_GAMMA;
  const useAs = useAsGueant !== false;
  const sigmaReady =
    useAs && sigma !== undefined && Number.isFinite(sigma) && sigma >= 0;

  // AS reservation when σ available; else tick-skew fallback (cold start).
  let reservation: number;
  if (sigmaReady) {
    const tau = resolveAsTauSec(asHorizonSec, DEFAULT_AS_HORIZON_SEC);
    reservation = asReservation({
      mid: reference,
      q: inventory.netSize, // base units — see docs/as-gueant.md
      gamma,
      sigma: sigma!,
      tauSec: tau,
    });
  } else {
    reservation = reservationPrice(reference, inventory.dev, tick);
  }

  // Guéant asymptotic innermost offsets when A,k fitted; else tick ladder.
  const gueantReady =
    sigmaReady &&
    intensityA !== undefined &&
    intensityKappa !== undefined &&
    intensityA > 0 &&
    intensityKappa > 0;

  let tickOffsets: number[];
  let gueantBidTicks: number[] | undefined;
  let gueantAskTicks: number[] | undefined;
  if (gueantReady) {
    const { deltaBid, deltaAsk } = gueantAsymptoticOffsets(
      inventory.netSize,
      gamma,
      intensityKappa!,
      intensityA!,
      sigma!,
    );
    const step = Math.max(1, mode.stepTicks);
    const levels = Math.max(1, mode.levels);
    // Price offsets → ticks; floor at 1 tick (postOnly band). Asymmetric inners.
    const bidInnerTicks = Math.max(1, Math.round(deltaBid / tick));
    const askInnerTicks = Math.max(1, Math.round(deltaAsk / tick));
    tickOffsets = [];
    gueantBidTicks = [];
    gueantAskTicks = [];
    for (let i = 0; i < levels; i++) {
      tickOffsets.push(Math.max(bidInnerTicks, askInnerTicks) + i * step);
      gueantBidTicks.push(bidInnerTicks + i * step);
      gueantAskTicks.push(askInnerTicks + i * step);
    }
  } else {
    tickOffsets = resolveLevelTickOffsets(mode, market, reference);
    gueantBidTicks = undefined;
    gueantAskTicks = undefined;
  }

  const urgency = inventory.urgency;
  const exitSide = inventory.exitSide;
  const entrySide = inventory.entrySide;
  const exitUrgent =
    urgency === "join" || urgency === "improve" || urgency === "force_flatten";

  let entryExtraTicks = Math.max(0, entryWidenTicks);
  if (urgency === "join") entryExtraTicks += 1;
  else if (urgency === "improve" || urgency === "force_flatten") entryExtraTicks += 2;

  const quotes: DesiredQuote[] = [];

  // Symmetric Avellaneda shift of the whole ladder around reservation.
  // Long (reservation < mid): every ask level closer to mid, every bid farther.
  for (let i = 0; i < tickOffsets.length; i++) {
    const baseOff = tickOffsets[i]!;
    const bidBase = gueantBidTicks !== undefined ? gueantBidTicks[i]! : baseOff;
    const askBase = gueantAskTicks !== undefined ? gueantAskTicks[i]! : baseOff;

    if (inventory.suppress !== "buy") {
      const isExit = exitSide === "buy";
      const isEntry = entrySide === "buy";
      let bidOff = bidBase;
      if (isEntry) bidOff += entryExtraTicks;

      let price: number;
      if (isExit && exitUrgent && i === 0) {
        // Soft unstick → mid (join) / mid+1tick (improve); else join/improve touch.
        price = inventory.softUnstick
          ? exitSoftUnstickPrice("buy", reference, tick, bestBid, bestAsk, urgency)
          : exitTouchPrice("buy", reference, tick, bestBid, bestAsk, urgency);
      } else {
        price = roundDown(reservation - bidOff * tick, tick);
      }

      // Exit may approach/through mid (Avellaneda); entry stays behind-touch.
      price = clampBid(price, reference, tick, bestAsk, {
        allowJoinOrImprove: Boolean(isExit),
      });
      const size = floorTo((perLevelNotional * leaned.bid) / price, baseInc);
      if (price > 0 && size >= baseInc) {
        const q: DesiredQuote = { side: "buy", price, size };
        if (isExit && inventory.reduceOnlyExit) q.reduceOnly = true;
        quotes.push(q);
      }
    }

    if (inventory.suppress !== "sell") {
      const isExit = exitSide === "sell";
      const isEntry = entrySide === "sell";
      let askOff = askBase;
      if (isEntry) askOff += entryExtraTicks;

      let price: number;
      if (isExit && exitUrgent && i === 0) {
        price = inventory.softUnstick
          ? exitSoftUnstickPrice("sell", reference, tick, bestBid, bestAsk, urgency)
          : exitTouchPrice("sell", reference, tick, bestBid, bestAsk, urgency);
      } else {
        price = roundUp(reservation + askOff * tick, tick);
      }

      price = clampAsk(price, reference, tick, bestBid, {
        allowJoinOrImprove: Boolean(isExit),
      });
      const size = floorTo((perLevelNotional * leaned.ask) / price, baseInc);
      if (price > 0 && size >= baseInc) {
        const q: DesiredQuote = { side: "sell", price, size };
        if (isExit && inventory.reduceOnlyExit) q.reduceOnly = true;
        quotes.push(q);
      }
    }
  }
  // Guéant Q: position + entry notionals must not exceed cap (shrink/skip entry only).
  return clampEntryExposure(quotes, inventory, { baseIncrement: baseInc });
}

/**
 * TreadFi Grid Reset analogue: price the behind/exit leg at mid (join) or
 * mid ± 1 tick (improve concession). Still postOnly — never crosses the
 * opposite touch (force_flatten IOC remains the only taker path).
 */
function exitSoftUnstickPrice(
  side: OrderSide,
  reference: number,
  tick: number,
  bestBid: number | undefined,
  bestAsk: number | undefined,
  urgency: InventoryState["urgency"],
): number {
  const canImprove = urgency === "improve" || urgency === "force_flatten";

  if (side === "sell") {
    // Join mid; deeper adverse → try mid − 1 tick (still above bestBid).
    let px = canImprove
      ? roundDown(reference - tick, tick)
      : roundUp(reference, tick);
    if (bestBid !== undefined && Number.isFinite(bestBid)) {
      px = Math.max(px, roundUp(bestBid + tick, tick));
    }
    return px;
  }

  // Buy exit (cover short): join mid; improve → mid + 1 tick (still below ask).
  let px = canImprove
    ? roundUp(reference + tick, tick)
    : roundDown(reference, tick);
  if (bestAsk !== undefined && Number.isFinite(bestAsk)) {
    px = Math.min(px, roundDown(bestAsk - tick, tick));
  }
  return px;
}

/**
 * Innermost exit price for join / improve / force_flatten.
 * Always postOnly-safe: never crosses the opposite touch.
 */
function exitTouchPrice(
  side: OrderSide,
  reference: number,
  tick: number,
  bestBid: number | undefined,
  bestAsk: number | undefined,
  urgency: InventoryState["urgency"],
): number {
  const canImprove = urgency === "improve" || urgency === "force_flatten";

  if (side === "sell") {
    if (bestAsk !== undefined && Number.isFinite(bestAsk)) {
      if (canImprove && bestBid !== undefined && Number.isFinite(bestBid)) {
        const improved = roundDown(bestAsk - tick, tick);
        if (improved > bestBid) return improved;
      }
      return roundUp(bestAsk, tick);
    }
    return roundUp(reference + tick, tick);
  }

  if (bestBid !== undefined && Number.isFinite(bestBid)) {
    if (canImprove && bestAsk !== undefined && Number.isFinite(bestAsk)) {
      const improved = roundUp(bestBid + tick, tick);
      if (improved < bestAsk) return improved;
    }
    return roundDown(bestBid, tick);
  }
  return roundDown(reference - tick, tick);
}

/**
 * postOnly-safe bid.
 * Entry / mild: always ≥1 tick below mid (behind-touch when adding).
 * Exit urgency: may join/improve touch; still never crosses the ask.
 */
function clampBid(
  desired: number,
  reference: number,
  tick: number,
  bestAsk: number | undefined,
  opts: { allowJoinOrImprove: boolean },
): number {
  let price = desired;
  if (!opts.allowJoinOrImprove) {
    price = Math.min(price, roundDown(reference - tick, tick));
  }
  if (bestAsk !== undefined && Number.isFinite(bestAsk)) {
    price = Math.min(price, roundDown(bestAsk - tick, tick));
  }
  return price;
}

/**
 * postOnly-safe ask.
 * Entry / mild: always ≥1 tick above mid.
 * Exit urgency: may join/improve; still never crosses the bid.
 */
function clampAsk(
  desired: number,
  reference: number,
  tick: number,
  bestBid: number | undefined,
  opts: { allowJoinOrImprove: boolean },
): number {
  let price = desired;
  if (!opts.allowJoinOrImprove) {
    price = Math.max(price, roundUp(reference + tick, tick));
  }
  if (bestBid !== undefined && Number.isFinite(bestBid)) {
    price = Math.max(price, roundUp(bestBid + tick, tick));
  }
  return price;
}

/**
 * Fair value from the book. Default path prefers microprice when sizes exist
 * (stronger vs queue imbalance); mid is the fallback. Explicit `mid` mode
 * always uses mid. `grid`/`blend` follow microprice-when-available.
 */
export function referencePrice(
  book: BookUpdate,
  mode: ReferencePriceMode,
): number | undefined {
  const bid = book.bids[0] ? Number(book.bids[0][0]) : undefined;
  const ask = book.asks[0] ? Number(book.asks[0][0]) : undefined;
  const bidSz = book.bids[0] ? Number(book.bids[0][1]) : 0;
  const askSz = book.asks[0] ? Number(book.asks[0][1]) : 0;
  if (bid === undefined && ask === undefined) return undefined;
  if (bid === undefined || ask === undefined) return bid ?? ask;
  const mid = (bid + ask) / 2;
  if (mode === "mid") return mid;
  // microprice / grid / blend: size-weighted when available
  if (bidSz + askSz > 0) {
    return (ask * bidSz + bid * askSz) / (bidSz + askSz);
  }
  return mid;
}

export function topOfBook(book: BookUpdate): {
  bestBid?: number;
  bestAsk?: number;
} {
  const bestBid = book.bids[0] ? Number(book.bids[0][0]) : undefined;
  const bestAsk = book.asks[0] ? Number(book.asks[0][0]) : undefined;
  return {
    bestBid: bestBid !== undefined && Number.isFinite(bestBid) ? bestBid : undefined,
    bestAsk: bestAsk !== undefined && Number.isFinite(bestAsk) ? bestAsk : undefined,
  };
}

function stepDecimals(step: number): number {
  if (!(step > 0)) return 0;
  const s = step.toFixed(12).replace(/0+$/, "").replace(/\.$/, "");
  const dot = s.indexOf(".");
  return dot < 0 ? 0 : s.length - dot - 1;
}

function roundDown(value: number, step: number): number {
  if (step <= 0) return value;
  const d = stepDecimals(step);
  const factor = 10 ** d;
  const stepI = Math.round(step * factor);
  const valueI = Math.floor(value * factor + 1e-8);
  return (Math.floor(valueI / stepI) * stepI) / factor;
}

function roundUp(value: number, step: number): number {
  if (step <= 0) return value;
  const d = stepDecimals(step);
  const factor = 10 ** d;
  const stepI = Math.round(step * factor);
  const valueI = Math.ceil(value * factor - 1e-8);
  return (Math.ceil(valueI / stepI) * stepI) / factor;
}

function floorTo(value: number, step: number): number {
  return roundDown(value, step);
}

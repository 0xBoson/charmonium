import type { OrderSide } from "@charmonium/shared";
import {
  INVENTORY_BLEED_FRACTION,
  INVENTORY_CAP_FRACTION,
  ENTRY_SIZE_MIN_FACTOR,
  EXIT_SIZE_MAX_FACTOR,
  URGENCY_IMPROVE_DEV,
  URGENCY_JOIN_DEV,
  SOFT_STOP_DRAWDOWN_FRACTION,
  EXPOSURE_CAP_BUFFER,
  type BiasParams,
} from "./params.ts";
import type { DesiredQuote } from "./reconcile.ts";

/**
 * Inventory management: how much net position we're carrying, where the bias
 * wants us to sit, and how to lean the two-sided quotes to steer back toward
 * that target (and, since the target for neutral is flat, back to flat).
 *
 * Net inventory is the enemy of min-CPM two-sided volume: it turns a market-
 * making run into a directional bet. Bias deliberately holds a *small* target
 * position (e.g. +40% of cap for Long) but everything mean-reverts — the skew
 * shrinks whichever side would push us further from target, and urgency tiers
 * actively tighten the *exit* (flatten) side so we never just sit on inventory.
 *
 * Hard-cap suppress applies to the **entry** side only. The exit/flatten side
 * is never suppressed — that was the bleed bug (cancel buys, sit long, PnL
 * walks away → all-in CPM blows out despite 0 maker fees).
 *
 * Guéant–Lehalle–Fernandez-Tapia (2013) inventory limits [-Q, Q]: stop posting
 * on the risk-increasing side at the bound. Suppress alone is not enough —
 * resting entry can still fill through Q; see {@link clampEntryExposure} and
 * engine cancel-entry-on-suppress.
 */

export type InventoryUrgency =
  | "mild" // |dev| < URGENCY_JOIN_DEV — size skew + reservation only
  | "join" // |dev| join..improve — exit joins best; entry widens
  | "improve" // |dev| ≥ improve — exit may improve 1 tick; entry near-suppressed
  | "force_flatten"; // soft circuit: inventory PnL bleed while |dev| high

export interface InventoryState {
  netSize: number; // signed base qty (+long, -short)
  netNotional: number; // signed, at mark
  capNotional: number; // hard cap on |netNotional| before we one-side entry
  targetNotional: number; // where the bias wants net to sit (signed)
  imbalancePct: number; // |netNotional| / deployedNotional * 100
  /**
   * Distance from target as a fraction of cap, clamped to [-1, 1].
   * Positive = too long vs target; negative = too short.
   */
  dev: number;
  urgency: InventoryUrgency;
  /** Side that reduces inventory toward target (flatten). */
  exitSide?: OrderSide;
  /** Side that would add inventory away from target. */
  entrySide?: OrderSide;
  /**
   * Side to stop quoting entirely — **entry only**. Never the exit side.
   * Set at/over the hard cap, or when urgency is force_flatten / improve
   * with very high |dev|, or soft-stop pacing (half stop budget spent).
   */
  suppress?: OrderSide;
  /** Exit quotes should be reduce-only (urgent flatten). */
  reduceOnlyExit: boolean;
}

export interface InventoryOpts {
  /** Unrealized PnL on the open inventory (mark − entry) × size. */
  unrealizedPnl?: number;
  /** Margin capital (cfg.capital) for bleed soft-circuit. */
  capital?: number;
  /** Override bleed fraction of capital (default INVENTORY_BLEED_FRACTION). */
  bleedFraction?: number;
  /**
   * Current all-in drawdown (fees + PnL losses) — same definition as risk.drawdown.
   * Used with stopLossDollars for soft-stop pacing.
   */
  drawdown?: number;
  /**
   * Stop-loss threshold in dollars (capital × stopLossPercent / 100).
   * When drawdown ≥ SOFT_STOP_DRAWDOWN_FRACTION × this, escalate to improve-path.
   */
  stopLossDollars?: number;
}

export function inventoryState(
  netSize: number,
  mark: number,
  deployedNotional: number,
  bias: BiasParams,
  capFraction: number = INVENTORY_CAP_FRACTION,
  opts: InventoryOpts = {},
): InventoryState {
  const netNotional = netSize * mark;
  const frac =
    Number.isFinite(capFraction) && capFraction > 0
      ? capFraction
      : INVENTORY_CAP_FRACTION;
  const capNotional = deployedNotional * frac;
  const targetNotional = (capNotional * bias.inventoryTargetPct) / 100;
  const imbalancePct =
    deployedNotional > 0
      ? (Math.abs(netNotional) / deployedNotional) * 100
      : 0;

  const dev =
    capNotional > 0
      ? clamp((netNotional - targetNotional) / capNotional, -1, 1)
      : 0;
  const absDev = Math.abs(dev);

  let exitSide: OrderSide | undefined;
  let entrySide: OrderSide | undefined;
  if (dev > 1e-9) {
    exitSide = "sell";
    entrySide = "buy";
  } else if (dev < -1e-9) {
    exitSide = "buy";
    entrySide = "sell";
  }

  let urgency: InventoryUrgency = "mild";
  if (absDev >= URGENCY_IMPROVE_DEV) urgency = "improve";
  else if (absDev >= URGENCY_JOIN_DEV) urgency = "join";

  // Soft circuit: unrealized loss bleeding while inventory is skewed → max urgency.
  const bleedFrac =
    opts.bleedFraction !== undefined && Number.isFinite(opts.bleedFraction)
      ? opts.bleedFraction
      : INVENTORY_BLEED_FRACTION;
  const capital = opts.capital ?? 0;
  const unrealized = opts.unrealizedPnl ?? 0;
  const bleeding =
    capital > 0 && unrealized < 0 && -unrealized >= bleedFrac * capital;
  if (bleeding && absDev >= URGENCY_JOIN_DEV) {
    urgency = "force_flatten";
  }

  // Soft-stop pacing (ops / inventory risk — Cartea-style earlier action):
  // when drawdown has consumed ≥ half the stop-loss dollar budget, stop adding
  // risk and escalate exit urgency even if |dev| is still mild. Does not invent
  // a CPM formula; maps running inventory/loss pressure to earlier flatten.
  const stopDollars = opts.stopLossDollars ?? 0;
  const dd = opts.drawdown ?? 0;
  const softStop =
    stopDollars > 0 && dd >= SOFT_STOP_DRAWDOWN_FRACTION * stopDollars;
  if (softStop && urgency !== "force_flatten") {
    // Improve-path: entry suppress + reduce-only exit urgency.
    if (urgency === "mild" || urgency === "join") {
      urgency = "improve";
    }
  }

  // Hard-cap suppress: entry side only. Never suppress the flatten side.
  let suppress: OrderSide | undefined;
  if (netNotional >= capNotional) suppress = "buy";
  else if (netNotional <= -capNotional) suppress = "sell";

  // At improve / force_flatten, also suppress entry even below hard cap so we
  // stop adding while we urgently flatten — but still never suppress exit.
  // Soft-stop (above) raises urgency to improve → same path, even if |dev| mild.
  if (
    !suppress &&
    entrySide &&
    (urgency === "improve" || urgency === "force_flatten")
  ) {
    // Previously required absDev >= URGENCY_IMPROVE_DEV; soft-stop can put us
    // on improve with mild |dev|, so gate on urgency alone (still entry-only).
    suppress = entrySide;
  }

  // Soft-stop with inventory but no clear entrySide yet: derive from net sign.
  if (!suppress && softStop) {
    if (netNotional > 1e-9) suppress = "buy";
    else if (netNotional < -1e-9) suppress = "sell";
  }

  // Safety: if somehow suppress == exitSide, clear it.
  if (suppress && exitSide && suppress === exitSide) {
    suppress = undefined;
  }

  const reduceOnlyExit =
    urgency === "improve" || urgency === "force_flatten";

  return {
    netSize,
    netNotional,
    capNotional,
    targetNotional,
    imbalancePct,
    dev,
    urgency,
    exitSide,
    entrySide,
    suppress,
    reduceOnlyExit,
  };
}

/**
 * Asymmetric size skew toward target. Entry side can shrink near zero; exit
 * side can grow up to EXIT_SIZE_MAX_FACTOR × base at full |dev|.
 */
export function inventorySkew(
  base: { bid: number; ask: number },
  inv: InventoryState,
): { bid: number; ask: number } {
  if (inv.capNotional <= 0) return base;
  const absDev = Math.abs(inv.dev);
  if (absDev < 1e-12) return base;

  // Quadratic entry cut: shrinks harder as |dev| rises (inventory-scaled clips).
  // Exit grows slightly super-linear toward EXIT_SIZE_MAX_FACTOR.
  const entryT = absDev * absDev; // 0..1
  const exitT = absDev ** 1.25;
  const entryFactor =
    1 - (1 - ENTRY_SIZE_MIN_FACTOR) * entryT;
  const exitFactor =
    1 + (EXIT_SIZE_MAX_FACTOR - 1) * exitT;

  if (inv.dev > 0) {
    // Too long: bid = entry, ask = exit
    return { bid: base.bid * entryFactor, ask: base.ask * exitFactor };
  }
  // Too short: ask = entry, bid = exit
  return { bid: base.bid * exitFactor, ask: base.ask * entryFactor };
}

/**
 * Guéant-style Q enforcement on desired quotes (v1.1.1).
 *
 * Ensure `position_notional + sum(entry notionals) ≤ capNotional × (1 − buffer)`.
 * Prefer shrinking/skipping **entry** levels (deepest first); **never** touch exit.
 *
 * When flat (no entrySide), each side is clamped independently so a one-sided
 * fill streak cannot blow through Q.
 */
export function clampEntryExposure(
  quotes: DesiredQuote[],
  inv: InventoryState,
  opts: { baseIncrement?: number; bufferFraction?: number } = {},
): DesiredQuote[] {
  if (!(inv.capNotional > 0) || quotes.length === 0) return quotes;

  const buf =
    opts.bufferFraction !== undefined && Number.isFinite(opts.bufferFraction)
      ? clamp(opts.bufferFraction, 0, 0.5)
      : EXPOSURE_CAP_BUFFER;
  const effectiveCap = inv.capNotional * (1 - buf);
  const baseInc =
    opts.baseIncrement !== undefined && opts.baseIncrement > 0
      ? opts.baseIncrement
      : 0;

  const entrySide = inv.entrySide;
  if (entrySide) {
    const entryQuotes = quotes.filter((q) => q.side === entrySide);
    const otherQuotes = quotes.filter((q) => q.side !== entrySide);
    const usedTowardBound =
      entrySide === "buy" ? inv.netNotional : -inv.netNotional;
    const remaining = Math.max(0, effectiveCap - usedTowardBound);
    return [...otherQuotes, ...shrinkEntryToBudget(entryQuotes, remaining, baseInc)];
  }

  // Flat: both sides can add |q| — clamp each against Q independently.
  const buys = quotes.filter((q) => q.side === "buy");
  const sells = quotes.filter((q) => q.side === "sell");
  const remBuy = Math.max(0, effectiveCap - inv.netNotional);
  const remSell = Math.max(0, effectiveCap + inv.netNotional);
  return [
    ...shrinkEntryToBudget(buys, remBuy, baseInc),
    ...shrinkEntryToBudget(sells, remSell, baseInc),
  ];
}

/**
 * Keep innermost levels first; shrink or skip deeper levels to fit budget.
 */
function shrinkEntryToBudget(
  entryQuotes: DesiredQuote[],
  budget: number,
  baseInc: number,
): DesiredQuote[] {
  if (!(budget > 0) || entryQuotes.length === 0) return [];

  const sorted = [...entryQuotes].sort((a, b) => {
    // Innermost first: buys by descending price, sells by ascending price.
    if (a.side === "buy") return b.price - a.price;
    return a.price - b.price;
  });

  let used = 0;
  const out: DesiredQuote[] = [];
  for (const q of sorted) {
    if (!(q.price > 0) || !(q.size > 0)) continue;
    const room = budget - used;
    if (room <= 1e-12) break;
    const notional = q.price * q.size;
    if (notional <= room + 1e-9) {
      out.push(q);
      used += notional;
      continue;
    }
    // Shrink this level to fit; drop if below base increment.
    let newSize = room / q.price;
    if (baseInc > 0) {
      newSize = Math.floor(newSize / baseInc + 1e-12) * baseInc;
    }
    if (newSize > 1e-12 && (baseInc <= 0 || newSize >= baseInc - 1e-12)) {
      out.push({ ...q, size: newSize });
    }
    break;
  }
  return out;
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}

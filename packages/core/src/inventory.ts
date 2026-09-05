import type { OrderSide } from "@charmonium/shared";
import {
  INVENTORY_BLEED_FRACTION,
  INVENTORY_CAP_FRACTION,
  ENTRY_SIZE_MIN_FACTOR,
  EXIT_SIZE_MAX_FACTOR,
  URGENCY_IMPROVE_DEV,
  URGENCY_JOIN_DEV,
  type BiasParams,
} from "./params.ts";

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
 */

export type InventoryUrgency =
  | "mild" // |dev| < 0.25 — size skew + reservation only
  | "join" // |dev| 0.25–0.5 — exit joins best; entry widens
  | "improve" // |dev| > 0.5 — exit may improve 1 tick; entry near-suppressed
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
   * with very high |dev|.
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

  // Hard-cap suppress: entry side only. Never suppress the flatten side.
  let suppress: OrderSide | undefined;
  if (netNotional >= capNotional) suppress = "buy";
  else if (netNotional <= -capNotional) suppress = "sell";

  // At improve / force_flatten, also suppress entry even below hard cap so we
  // stop adding while we urgently flatten — but still never suppress exit.
  if (
    !suppress &&
    entrySide &&
    (urgency === "improve" || urgency === "force_flatten") &&
    absDev >= URGENCY_IMPROVE_DEV
  ) {
    suppress = entrySide;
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

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}

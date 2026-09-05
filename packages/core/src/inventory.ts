import type { OrderSide } from "@charmonium/shared";
import { INVENTORY_CAP_FRACTION, type BiasParams } from "./params.ts";

/**
 * Inventory management: how much net position we're carrying, where the bias
 * wants us to sit, and how to lean the two-sided quotes to steer back toward
 * that target (and, since the target for neutral is flat, back to flat).
 *
 * Net inventory is the enemy of min-CPM two-sided volume: it turns a market-
 * making run into a directional bet. Bias deliberately holds a *small* target
 * position (e.g. +40% of cap for Long) but everything mean-reverts — the skew
 * shrinks whichever side would push us further from target.
 */

export interface InventoryState {
  netSize: number; // signed base qty (+long, -short)
  netNotional: number; // signed, at mark
  capNotional: number; // hard cap on |netNotional| before we one-side
  targetNotional: number; // where the bias wants net to sit (signed)
  imbalancePct: number; // |netNotional| / deployedNotional * 100
  /** Side to stop quoting entirely because we're at/over the cap. */
  suppress?: OrderSide;
}

export function inventoryState(
  netSize: number,
  mark: number,
  deployedNotional: number,
  bias: BiasParams,
  capFraction: number = INVENTORY_CAP_FRACTION,
): InventoryState {
  const netNotional = netSize * mark;
  const frac = Number.isFinite(capFraction) && capFraction > 0 ? capFraction : INVENTORY_CAP_FRACTION;
  const capNotional = deployedNotional * frac;
  const targetNotional = (capNotional * bias.inventoryTargetPct) / 100;
  const imbalancePct =
    deployedNotional > 0
      ? (Math.abs(netNotional) / deployedNotional) * 100
      : 0;

  let suppress: OrderSide | undefined;
  // At/over the long cap, stop buying; at/over the short cap, stop selling.
  if (netNotional >= capNotional) suppress = "buy";
  else if (netNotional <= -capNotional) suppress = "sell";

  return {
    netSize,
    netNotional,
    capNotional,
    targetNotional,
    imbalancePct,
    suppress,
  };
}

/**
 * Scale each side's quoted size to pull net inventory toward target. If we're
 * above target (too long), shrink bids and let asks run; below target, vice
 * versa. The lean is proportional to the distance from target, capped so a side
 * never fully vanishes here (full suppression is the cap's job, not this).
 */
export function inventorySkew(
  base: { bid: number; ask: number },
  inv: InventoryState,
): { bid: number; ask: number } {
  if (inv.capNotional <= 0) return base;
  // Distance from target as a fraction of cap, clamped to [-1, 1].
  const dev = clamp(
    (inv.netNotional - inv.targetNotional) / inv.capNotional,
    -1,
    1,
  );
  // Too long (dev > 0): shrink bid, grow ask. Symmetric for too short.
  const MAX_LEAN = 0.6;
  const bidFactor = 1 - MAX_LEAN * Math.max(0, dev);
  const askFactor = 1 - MAX_LEAN * Math.max(0, -dev);
  return { bid: base.bid * bidFactor, ask: base.ask * askFactor };
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}

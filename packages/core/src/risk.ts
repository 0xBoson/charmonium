import { IMBALANCE_WARN_PCT } from "./params.ts";
import type { BotConfig } from "@charmonium/shared";

/**
 * Risk gate: evaluated every tick before we (re)quote. Two hard halts — the
 * fee/loss budget cap and the stop-loss — plus a soft, recoverable inventory
 * imbalance warning that the quoter's own skew is already working to correct.
 *
 * Halting is decisive: the engine cancels everything and stops. A warning is
 * informational — surfaced to the operator, but the run continues while the
 * inventory lean pulls exposure back toward target.
 */

export interface RiskState {
  /** Cumulative trading fees paid, USDC (always >= 0). */
  feesTotal: number;
  /** Realized PnL to date, USDC (signed). */
  realizedPnl: number;
  /** Open-position unrealized PnL, USDC (signed). */
  unrealizedPnl: number;
  /** |net notional| as a percent of deployed notional, 0..100. */
  imbalancePct: number;
  /** Deployed capital (margin) the stop-loss percent is measured against, USDC. */
  capital: number;
  staleBookMs?: number;
  rejectStreak?: number;
  markJumpBps?: number;
  fundingAbs?: number;
  fundingCircuitBreaker?: boolean;
}

export interface RiskVerdict {
  halt: boolean;
  /** Set when halt is true — the human-readable stop reason. */
  reason?: string;
  /** Non-halting, recoverable condition worth surfacing (e.g. imbalance). */
  warning?: string;
}

/**
 * Total drawdown that counts against the caps: fees paid plus any net PnL loss.
 * Gains don't offset the fee budget (a run bleeding fees while flat should still
 * halt), so only losses are added, never subtracted.
 */
export function drawdown(state: RiskState): number {
  const netPnl = state.realizedPnl + state.unrealizedPnl;
  return state.feesTotal + Math.max(0, -netPnl);
}

export function evaluateRisk(state: RiskState, cfg: BotConfig): RiskVerdict {
  const loss = drawdown(state);

  if (cfg.budgetCap !== undefined && loss >= cfg.budgetCap) {
    return {
      halt: true,
      reason: `Budget cap reached — ${loss.toFixed(2)} spent of ${cfg.budgetCap.toFixed(2)} USDC.`,
    };
  }

  if (cfg.stopLossPercent !== undefined && cfg.stopLossPercent > 0) {
    const stopAt = (state.capital * cfg.stopLossPercent) / 100;
    if (stopAt > 0 && loss >= stopAt) {
      return {
        halt: true,
        reason: `Stop-loss hit — down ${loss.toFixed(2)} USDC (${cfg.stopLossPercent}% of ${state.capital.toFixed(2)}).`,
      };
    }
  }

  if (state.staleBookMs !== undefined && state.staleBookMs > 15000) {
    return { halt: true, reason: `Stale market data (${Math.round(state.staleBookMs/1000)}s).` };
  }
  if ((state.rejectStreak ?? 0) >= 8) {
    return { halt: true, reason: `Reject streak ${state.rejectStreak}.` };
  }
  if ((state.markJumpBps ?? 0) >= 150) {
    return { halt: true, reason: `Mark jump circuit breaker.` };
  }
  if (state.fundingCircuitBreaker && (state.fundingAbs ?? 0) >= 0.01) {
    return { halt: true, reason: `Funding circuit breaker.` };
  }

  if (state.imbalancePct > IMBALANCE_WARN_PCT) {
    return {
      halt: false,
      warning: `Inventory imbalance ${state.imbalancePct.toFixed(1)}% exceeds ${IMBALANCE_WARN_PCT}% — leaning quotes to rebalance.`,
    };
  }

  return { halt: false };
}

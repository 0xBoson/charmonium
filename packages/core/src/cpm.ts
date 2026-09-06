/**
 * CPM (cost per million) — dollars of cost per $1,000,000 of notional volume.
 *
 * Two complementary views:
 *  - feeCPM  — exchange fees only (apples-to-apples vs pre-trade fee estimate)
 *  - allInCPM — fees minus trading PnL (realized + unrealized). Captures inventory
 *               drift / adverse selection. Lower is better when PnL is positive.
 */

export interface CpmInput {
  volume: number;
  feesTotal: number;
  realizedPnl: number;
  unrealizedPnl: number;
}

export interface CpmMetrics {
  /** Fees / volume × 1e6 */
  feeCPM: number;
  /** (fees − realizedPnl − unrealizedPnl) / volume × 1e6 */
  allInCPM: number;
  /** Same as feeCPM — legacy alias. */
  realizedCPM: number;
  /** Same as allInCPM — legacy alias. */
  netCPM: number;
}

export function computeCpmMetrics(input: CpmInput): CpmMetrics {
  const { volume, feesTotal, realizedPnl, unrealizedPnl } = input;
  if (!(volume > 0)) {
    return { feeCPM: 0, allInCPM: 0, realizedCPM: 0, netCPM: 0 };
  }
  const feeCPM = (feesTotal / volume) * 1_000_000;
  const allInCost = feesTotal - realizedPnl - unrealizedPnl;
  const allInCPM = (allInCost / volume) * 1_000_000;
  return {
    feeCPM,
    allInCPM,
    realizedCPM: feeCPM,
    netCPM: allInCPM,
  };
}

export function roundCpm(n: number): number {
  return Math.round(n * 100) / 100;
}


/**
 * History primary PnL: prefer stored totalPnl (closed-session), else
 * realized + unrealizedAtEnd for back-compat with older runs.
 */
export function resolveRunTotalPnl(r: {
  totalPnl?: number;
  realizedPnl?: number;
  unrealizedPnlAtEnd?: number;
}): number {
  if (r.totalPnl !== undefined && Number.isFinite(r.totalPnl)) return r.totalPnl;
  return (r.realizedPnl ?? 0) + (r.unrealizedPnlAtEnd ?? 0);
}

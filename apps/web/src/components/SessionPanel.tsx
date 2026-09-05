"use client";

import { useMemo, useState } from "react";
import { useApp, selectedMarket } from "../lib/store";
import { useEstimate } from "../lib/useEstimate";
import { api } from "../lib/api";
import { fmtUsd, fmtCpm, fmtNum } from "../lib/format";
import { clsx } from "./clsx";

/**
 * The running-bot dashboard. Replaces the setup card once a session is live.
 * The hero is realized CPM measured against the all-maker estimate floor — the
 * entire min-CPM thesis, proven in real time. Around it: cumulative volume,
 * net inventory / imbalance (should orbit the bias target and stay capped),
 * budget burn, realized PnL, and resting-order count. Stop verifies flat.
 */
export function SessionPanel({ onStopped }: { onStopped: () => void }) {
  const config = useApp((s) => s.botConfig);
  const stats = useApp((s) => s.botStats);
  const notice = useApp((s) => s.botNotice);
  const positions = useApp((s) => s.positions);
  const orders = useApp((s) => s.orders);
  const mkt = useApp(selectedMarket);
  const est = useEstimate(mkt);

  const [stopping, setStopping] = useState(false);
  const [stopMsg, setStopMsg] = useState<string | null>(null);

  const estCpm = est.data?.estimatedCPM;
  const realizedCpm = stats?.realizedCPM ?? 0;
  const hasVolume = (stats?.volumeGenerated ?? 0) > 0;

  // CPM delta vs estimate: at/under floor is the win (cyan), over is a warning.
  const cpmDelta =
    hasVolume && estCpm ? realizedCpm - estCpm : undefined;
  const cpmOnTarget = cpmDelta === undefined || cpmDelta <= estCpm! * 0.15;

  const netInventory = useMemo(() => {
    const p = positions.find((x) => x.market === config?.market);
    if (!p) return { size: 0, notional: 0, long: true };
    const size = Number(p.size);
    return {
      size,
      notional: Math.abs(size) * Number(p.markPrice || p.entryPrice || 0),
      long: size >= 0,
    };
  }, [positions, config?.market]);

  const restingCount = Object.keys(orders).length;
  const imbalance = stats?.inventoryImbalancePct ?? 0;
  const fees = stats?.feesTotal ?? 0;
  const budgetCap = config?.budgetCap;
  const burnPct = budgetCap ? Math.min(100, (fees / budgetCap) * 100) : undefined;
  const realizedPnl = stats?.realizedPnl ?? 0;
  const netCpm = stats?.netCPM ?? 0;
  const unrealizedPnl = stats?.unrealizedPnl ?? 0;
  const makerFrac = stats?.makerFraction ?? 1;

  const stop = async () => {
    setStopping(true);
    setStopMsg(null);
    try {
      const r = await api.stopBot();
      setStopMsg(
        r.verified
          ? "Stopped — verified flat."
          : `Stop sent — ${r.remaining} order(s) still resting.`,
      );
      onStopped();
    } catch (e) {
      setStopMsg((e as Error).message);
    } finally {
      setStopping(false);
    }
  };

  const sym = config?.market.replace("-USD.P", "") ?? "—";

  return (
    <section className="animate-rise rounded-2xl border border-line bg-void-800/80 p-6 shadow-panel backdrop-blur-sm">
      <header className="mb-5 flex items-start justify-between">
        <div>
          <div className="flex items-center gap-2 text-2xs uppercase tracking-[0.2em] text-bid">
            <span className="relative flex h-2 w-2">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-bid/60" />
              <span className="relative inline-flex h-2 w-2 rounded-full bg-bid" />
            </span>
            Session live
          </div>
          <h1 className="mt-1 font-display text-xl font-semibold text-ink">
            {sym} · {labelMode(config?.mode)}{" "}
            <span className="text-ink-faint">/ {labelBias(config?.bias)}</span>
          </h1>
        </div>
        <div className="text-right">
          <div className="text-2xs uppercase tracking-wider text-ink-faint">
            Deployed
          </div>
          <div className="font-mono text-sm text-ink tnum">
            {config
              ? `${fmtUsd(config.capital, { compact: true })} · ${config.leverage}×`
              : "—"}
          </div>
        </div>
      </header>

      {/* Hero: realized CPM vs estimate floor */}
      <div className="rounded-xl border border-line bg-void/60 p-5">
        <div className="mb-3 flex items-baseline justify-between">
          <span className="text-2xs uppercase tracking-[0.2em] text-ink-faint">
            Realized CPM · $/1M
          </span>
          <span
            className={clsx(
              "text-2xs",
              !hasVolume
                ? "animate-pulse-soft text-gold"
                : cpmOnTarget
                  ? "text-bid"
                  : "text-gold",
            )}
          >
            {!hasVolume
              ? "warming up…"
              : cpmOnTarget
                ? "at maker floor"
                : "above floor"}
          </span>
        </div>
        <div className="flex items-end justify-between gap-4">
          <div
            className={clsx(
              "font-display text-5xl font-bold tracking-tight tnum",
              !hasVolume ? "text-ink-faint" : cpmOnTarget ? "text-bid" : "text-gold",
            )}
          >
            {hasVolume ? fmtCpm(realizedCpm) : "—"}
          </div>
          <div className="pb-1 text-right text-2xs text-ink-dim">
            <div>
              Est. floor{" "}
              <span className="text-gold tnum">
                {estCpm ? fmtCpm(estCpm) : "—"}
              </span>
            </div>
            {cpmDelta !== undefined && (
              <div className="mt-0.5">
                Δ{" "}
                <span className={cpmOnTarget ? "text-bid tnum" : "text-gold tnum"}>
                  {cpmDelta >= 0 ? "+" : ""}
                  {fmtCpm(cpmDelta)}
                </span>
              </div>
            )}
          </div>
        </div>
        {/* floor gauge — realized as a fraction of 2× the floor */}
        <CpmGauge realized={realizedCpm} floor={estCpm} active={hasVolume} />
      </div>

      {/* Metric tiles */}
      <div className="mt-4 grid grid-cols-2 gap-3">
        <Tile label="Volume generated">
          <span className="font-display text-2xl font-semibold text-ink tnum">
            {fmtUsd(stats?.volumeGenerated ?? 0, { compact: true })}
          </span>
        </Tile>
        <Tile label="Realized PnL">
          <span
            className={clsx(
              "font-display text-2xl font-semibold tnum",
              realizedPnl > 0 ? "text-bid" : realizedPnl < 0 ? "text-ask" : "text-ink",
            )}
          >
            {realizedPnl >= 0 ? "+" : ""}
            {fmtUsd(realizedPnl)}
          </span>
        </Tile>

        <Tile label="Net inventory" hint={`${sym} · imbalance ${fmtNum(imbalance, 0)}%`}>
          <div className="flex items-baseline gap-2">
            <span
              className={clsx(
                "font-mono text-lg tnum",
                netInventory.size === 0
                  ? "text-ink"
                  : netInventory.long
                    ? "text-bid"
                    : "text-ask",
              )}
            >
              {netInventory.size > 0 ? "+" : ""}
              {fmtNum(netInventory.size, 4)}
            </span>
          </div>
          <ImbalanceBar pct={imbalance} long={netInventory.long} />
        </Tile>

        <Tile
          label={budgetCap ? "Budget burn" : "Fees paid"}
          hint={budgetCap ? `cap ${fmtUsd(budgetCap)}` : "no cap set"}
        >
          <span className="font-mono text-lg text-ink tnum">{fmtUsd(fees)}</span>
          {burnPct !== undefined && (
            <div className="mt-2 h-1 overflow-hidden rounded-full bg-void-600">
              <div
                className={clsx(
                  "h-full rounded-full transition-all",
                  burnPct > 80 ? "bg-ask" : "bg-gold",
                )}
                style={{ width: `${burnPct}%` }}
              />
            </div>
          )}
        </Tile>
      </div>

      {/* Resting-order count */}
      <div className="mt-3 flex items-center justify-between rounded-lg border border-line bg-void-800/70 px-4 py-2.5">
        <span className="text-2xs uppercase tracking-wider text-ink-faint">
          Resting quotes
        </span>
        <span className="flex items-center gap-1.5 font-mono text-sm text-ink tnum">
          <span className="h-1.5 w-1.5 rounded-full bg-bid" />
          <span className="h-1.5 w-1.5 rounded-full bg-ask" />
          {restingCount}
        </span>
      </div>

      {/* Engine notice (imbalance warning / halt) */}
      {notice && (
        <p
          className={clsx(
            "mt-3 rounded-lg border px-3 py-2 text-2xs",
            notice.recoverable
              ? "border-gold/40 bg-gold/10 text-gold"
              : "border-ask/40 bg-ask/10 text-ask",
          )}
        >
          {notice.message}
        </p>
      )}

      {/* Stop */}
            <div className="mb-4 grid grid-cols-3 gap-3 rounded-xl border border-line bg-void/40 p-3 text-center">
        <div><div className="text-2xs uppercase text-ink-faint">Net CPM</div><div className="font-mono text-sm text-ink tnum">{fmtCpm(netCpm)}</div></div>
        <div><div className="text-2xs uppercase text-ink-faint">Maker %</div><div className="font-mono text-sm text-ink tnum">{(100 * makerFrac).toFixed(1)}%</div></div>
        <div><div className="text-2xs uppercase text-ink-faint">Unrealized</div><div className="font-mono text-sm text-ink tnum">{fmtUsd(unrealizedPnl)}</div></div>
      </div>

<button
        onClick={stop}
        disabled={stopping}
        className={clsx(
          "mt-5 w-full rounded-xl border border-ask/60 bg-ask/15 px-4 py-4 font-display text-base font-semibold uppercase tracking-wider text-ask transition-all",
          "hover:bg-ask/25 hover:shadow-glow-ask focus:outline-none focus-visible:ring-2 focus-visible:ring-ask/70",
          stopping && "animate-pulse-soft opacity-70",
        )}
      >
        {stopping ? "Stopping — cancelling all…" : "Stop session"}
      </button>
      {stopMsg && (
        <p className="mt-2 text-center text-2xs text-ink-dim">{stopMsg}</p>
      )}
    </section>
  );
}

/* ---- pieces ---- */

function CpmGauge({
  realized,
  floor,
  active,
}: {
  realized: number;
  floor?: number;
  active: boolean;
}) {
  if (!floor || !active) return <div className="mt-4 h-1.5" />;
  // Scale: 0 at left, floor at the marker (66%), 1.5× floor at the right edge.
  const full = floor * 1.5;
  const pct = Math.min(100, (realized / full) * 100);
  const markPct = (floor / full) * 100;
  const onTarget = realized <= floor * 1.15;
  return (
    <div className="relative mt-4 h-1.5 overflow-visible rounded-full bg-void-600">
      <div
        className={clsx(
          "h-full rounded-full transition-all",
          onTarget ? "bg-bid" : "bg-gold",
        )}
        style={{ width: `${pct}%` }}
      />
      {/* floor marker */}
      <span
        className="absolute -top-1 h-3.5 w-px bg-gold/80"
        style={{ left: `${markPct}%` }}
        aria-hidden
      />
    </div>
  );
}

function ImbalanceBar({ pct, long }: { pct: number; long: boolean }) {
  // Center-anchored bar: fills toward cyan (long) or magenta (short).
  return (
    <div className="mt-2 flex h-1 items-stretch overflow-hidden rounded-full bg-void-600">
      <div className="flex flex-1 justify-end">
        {!long && (
          <div className="h-full rounded-l-full bg-ask" style={{ width: `${pct}%` }} />
        )}
      </div>
      <span className="w-px bg-line" />
      <div className="flex flex-1 justify-start">
        {long && (
          <div className="h-full rounded-r-full bg-bid" style={{ width: `${pct}%` }} />
        )}
      </div>
    </div>
  );
}

function Tile({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="rounded-xl border border-line bg-void-800/70 p-4">
      <div className="mb-1.5 flex items-baseline justify-between gap-2">
        <span className="text-2xs uppercase tracking-wider text-ink-faint">
          {label}
        </span>
        {hint && <span className="text-2xs text-ink-faint tnum">{hint}</span>}
      </div>
      {children}
    </div>
  );
}

function labelMode(m?: string): string {
  return m ? m[0]!.toUpperCase() + m.slice(1) : "—";
}
function labelBias(b?: string): string {
  return b ? b[0]!.toUpperCase() + b.slice(1) : "—";
}

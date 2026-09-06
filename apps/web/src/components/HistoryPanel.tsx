"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { api, type RunRecord } from "../lib/api";
import { fmtUsd, fmtCpm, fmtSignedUsd } from "../lib/format";
import { clsx } from "./clsx";

function fmtTime(ms?: number): string {
  if (!ms) return "—";
  const d = new Date(ms);
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function fmtTimeFull(ms?: number): string {
  if (!ms) return "—";
  const d = new Date(ms);
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function fmtDur(sec?: number): string {
  if (sec === undefined || !Number.isFinite(sec)) return "—";
  if (sec < 60) return `${Math.round(sec)}s`;
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  if (m < 60) return `${m}m ${s}s`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m`;
}

function marketSym(market?: string): string {
  if (!market) return "—";
  return market.replace("-USD.P", "");
}


/** Prefer closed-session totalPnl; fall back for older runs. */
function runTotalPnl(r: {
  totalPnl?: number;
  realizedPnl?: number;
  unrealizedPnlAtEnd?: number;
}): number {
  if (r.totalPnl !== undefined && Number.isFinite(r.totalPnl)) return r.totalPnl;
  return (r.realizedPnl ?? 0) + (r.unrealizedPnlAtEnd ?? 0);
}


function ReasonBadge({ reason }: { reason?: string }) {
  const label =
    reason === "risk-halt"
      ? "risk-halt"
      : reason === "user_stop"
        ? "user stop"
        : reason === "kill"
          ? "kill"
          : reason ?? "unknown";

  const tone =
    reason === "risk-halt"
      ? "border-rose/40 bg-rose/10 text-rose"
      : reason === "kill"
        ? "border-amber/40 bg-amber/10 text-amber"
        : reason === "user_stop"
          ? "border-line bg-charcoal-800/80 text-ink-dim"
          : "border-line bg-charcoal-800/60 text-ink-faint";

  return (
    <span
      className={clsx(
        "inline-flex rounded border px-1.5 py-0.5 text-2xs font-semibold uppercase tracking-wider",
        tone,
      )}
    >
      {label}
    </span>
  );
}

export function HistoryPanel() {
  const [runs, setRuns] = useState<RunRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<RunRecord | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const { runs: list } = await api.runs();
      setRuns(list);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const onDelete = async (id: string) => {
    try {
      await api.deleteRun(id);
      if (selected?.id === id) setSelected(null);
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const summary = useMemo(() => {
    const totalRuns = runs.length;
    const totalVolume = runs.reduce((acc, r) => acc + (r.volume ?? 0), 0);
    const withCpm = runs.filter(
      (r) => r.allInCPM !== undefined && Number.isFinite(r.allInCPM) && (r.volume ?? 0) > 0,
    );
    const avgAllIn =
      withCpm.length > 0
        ? withCpm.reduce((acc, r) => acc + (r.allInCPM ?? 0), 0) / withCpm.length
        : undefined;
    const totalPnl = runs.reduce((acc, r) => acc + runTotalPnl(r), 0);
    return { totalRuns, totalVolume, avgAllIn, totalPnl, withCpm: withCpm.length };
  }, [runs]);

  return (
    <div className="animate-rise flex flex-col gap-3">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold tracking-tight text-ink">Session history</h2>
          <p className="mt-0.5 text-2xs uppercase tracking-[0.14em] text-ink-faint">
            Newest first · persisted locally
          </p>
        </div>
        <button
          type="button"
          onClick={() => void refresh()}
          className="rounded border border-line px-2.5 py-1 text-2xs font-semibold uppercase tracking-wider text-ink-dim hover:border-ink-faint hover:text-ink"
        >
          Refresh
        </button>
      </div>

      {/* Summary strip */}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <SummaryStat label="Total runs" value={String(summary.totalRuns)} />
        <SummaryStat
          label="Total volume"
          value={fmtUsd(summary.totalVolume, { compact: true })}
        />
        <SummaryStat
          label="Avg all-in CPM"
          value={
            summary.avgAllIn !== undefined ? fmtCpm(summary.avgAllIn) : "—"
          }
          hint={summary.withCpm > 0 ? `${summary.withCpm} with vol` : undefined}
        />
        <SummaryStat
          label="Total PnL"
          value={fmtSignedUsd(summary.totalPnl)}
          accent={summary.totalPnl >= 0 ? "mint" : "rose"}
        />
      </div>

      {error && (
        <div className="rounded border border-rose/40 bg-rose/10 px-3 py-2 text-xs text-rose">
          {error}
        </div>
      )}

      <div className="grid grid-cols-1 gap-3 lg:grid-cols-[minmax(0,1fr)_320px]">
        {/* Run list */}
        <section className="rounded border border-line bg-charcoal-900/80 shadow-panel">
          {loading && (
            <div className="px-4 py-16 text-center text-xs text-ink-faint">Loading sessions…</div>
          )}

          {!loading && runs.length === 0 && (
            <div className="flex flex-col items-center gap-3 px-6 py-16 text-center">
              <div className="flex h-10 w-10 items-center justify-center rounded border border-line bg-charcoal-800/80">
                <span className="h-2 w-2 rounded-sm bg-blue/70" />
              </div>
              <div>
                <div className="text-sm font-medium text-ink">No sessions yet</div>
                <p className="mt-1.5 max-w-sm text-xs leading-relaxed text-ink-faint">
                  Start a paper or live run from Desk. Each start/stop — including risk-halt —
                  lands here with volume, CPM, and PnL.
                </p>
              </div>
            </div>
          )}

          {!loading && runs.length > 0 && (
            <ul className="divide-y divide-line">
              {runs.map((r) => {
                const active = selected?.id === r.id;
                const pnl = runTotalPnl(r);
                return (
                  <li key={r.id}>
                    <button
                      type="button"
                      onClick={() => setSelected(r)}
                      className={clsx(
                        "w-full px-3 py-3 text-left transition-colors",
                        active ? "bg-blue/10" : "hover:bg-blue/5",
                      )}
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono text-xs font-semibold text-ink">
                              {marketSym(r.market)}
                            </span>
                            <span className="text-2xs capitalize text-ink-dim">
                              {r.venue} · {r.mode}
                              <span className="text-ink-faint">/{r.bias}</span>
                            </span>
                          </div>
                          <div className="mt-1 font-mono text-2xs text-ink-faint tnum">
                            {fmtTime(r.startedAt)}
                            <span className="mx-1.5 text-line">·</span>
                            {fmtDur(r.durationSec)}
                          </div>
                        </div>
                        <ReasonBadge reason={r.reason} />
                      </div>

                      <div className="mt-2.5 grid grid-cols-2 gap-x-3 gap-y-1.5 sm:grid-cols-4">
                        <MiniStat label="Volume" value={fmtUsd(r.volume ?? 0, { compact: true })} />
                        <MiniStat
                          label="All-in CPM"
                          value={
                            r.allInCPM !== undefined && (r.volume ?? 0) > 0
                              ? fmtCpm(r.allInCPM)
                              : "—"
                          }
                        />
                        <MiniStat
                          label="Fee CPM"
                          value={
                            r.feeCPM !== undefined && (r.volume ?? 0) > 0
                              ? fmtCpm(r.feeCPM)
                              : "—"
                          }
                        />
                        <MiniStat
                          label="Total PnL"
                          value={fmtSignedUsd(pnl)}
                          accent={pnl >= 0 ? "mint" : "rose"}
                        />
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        {/* Detail */}
        <aside className="h-fit rounded border border-line bg-charcoal-900/80 shadow-panel lg:sticky lg:top-14">
          <div className="border-b border-line px-3 py-2.5">
            <h3 className="text-2xs font-semibold uppercase tracking-[0.16em] text-ink-faint">
              Detail
            </h3>
          </div>

          {!selected ? (
            <div className="flex flex-col items-center gap-2 px-4 py-14 text-center">
              <p className="text-xs text-ink-dim">Select a session</p>
              <p className="text-2xs text-ink-faint">
                Config snapshot and full metrics appear here.
              </p>
            </div>
          ) : (
            <div className="space-y-3 p-3 text-xs">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="font-mono text-sm font-semibold text-ink">
                    {marketSym(selected.market)}
                  </div>
                  <div className="mt-0.5 text-2xs capitalize text-ink-dim">
                    {selected.venue} · {selected.mode}/{selected.bias}
                  </div>
                  <div className="mt-1 font-mono text-2xs text-ink-faint tnum">
                    {fmtTimeFull(selected.startedAt)}
                    {selected.endedAt ? ` → ${fmtTimeFull(selected.endedAt)}` : ""}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void onDelete(selected.id)}
                  className="shrink-0 rounded border border-rose/40 px-2 py-0.5 text-2xs uppercase tracking-wider text-rose hover:bg-rose/10"
                >
                  Delete
                </button>
              </div>

              <div className="flex items-center gap-2">
                <ReasonBadge reason={selected.reason} />
                <span className="font-mono text-2xs text-ink-faint tnum">
                  {fmtDur(selected.durationSec)}
                </span>
              </div>

              <dl className="grid grid-cols-2 gap-x-3 gap-y-2 rounded border border-line bg-charcoal-800/40 px-2.5 py-2 font-mono tnum">
                <DetailRow label="Volume" value={fmtUsd(selected.volume ?? 0)} />
                <DetailRow
                  label="All-in CPM"
                  value={
                    selected.allInCPM !== undefined && (selected.volume ?? 0) > 0
                      ? fmtCpm(selected.allInCPM)
                      : "—"
                  }
                />
                <DetailRow
                  label="Fee CPM"
                  value={
                    selected.feeCPM !== undefined && (selected.volume ?? 0) > 0
                      ? fmtCpm(selected.feeCPM)
                      : "—"
                  }
                />
                <DetailRow label="Fees" value={fmtUsd(selected.fees ?? 0)} />
                <DetailRow
                  label="Total PnL"
                  value={fmtSignedUsd(runTotalPnl(selected))}
                  accent={runTotalPnl(selected) >= 0 ? "mint" : "rose"}
                />
                <DetailRow
                  label="Realized"
                  value={fmtSignedUsd(selected.realizedPnl ?? 0)}
                />
                <DetailRow
                  label="Unrealized@end"
                  value={fmtSignedUsd(selected.unrealizedPnlAtEnd ?? 0)}
                />
                <DetailRow
                  label="Maker %"
                  value={
                    selected.makerFraction !== undefined
                      ? `${(selected.makerFraction * 100).toFixed(1)}%`
                      : "—"
                  }
                />
                <DetailRow
                  label="Max inv %"
                  value={
                    selected.maxInventoryPct !== undefined
                      ? `${selected.maxInventoryPct.toFixed(1)}%`
                      : "—"
                  }
                />
                <DetailRow
                  label="Capital"
                  value={`${fmtUsd(selected.capital, { compact: true })} · ${selected.leverage}×`}
                />
              </dl>

              <div>
                <div className="mb-1.5 text-2xs uppercase tracking-[0.14em] text-ink-faint">
                  Config snapshot
                </div>
                <pre className="max-h-56 overflow-auto rounded border border-line bg-charcoal-800/80 p-2 font-mono text-2xs leading-relaxed text-ink-dim">
                  {JSON.stringify(selected.config, null, 2)}
                </pre>
              </div>

              <p className="truncate font-mono text-2xs text-ink-faint" title={selected.id}>
                {selected.id}
              </p>
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}

function SummaryStat({
  label,
  value,
  hint,
  accent,
}: {
  label: string;
  value: string;
  hint?: string;
  accent?: "mint" | "rose";
}) {
  return (
    <div className="rounded border border-line bg-charcoal-900/80 px-3 py-2.5">
      <div className="mb-1.5 text-2xs uppercase tracking-wider text-ink-faint leading-normal">
        {label}
      </div>
      <div
        className={clsx(
          "font-mono text-sm font-semibold leading-snug tnum",
          accent === "mint" ? "text-mint" : accent === "rose" ? "text-rose" : "text-ink",
        )}
      >
        {value}
      </div>
      {hint && <div className="mt-0.5 text-2xs text-ink-faint">{hint}</div>}
    </div>
  );
}

function MiniStat({
  label,
  value,
  accent,
}: {
  label: string;
  value: string;
  accent?: "mint" | "rose";
}) {
  return (
    <div>
      <div className="text-2xs text-ink-faint">{label}</div>
      <div
        className={clsx(
          "font-mono text-xs font-medium tnum",
          accent === "mint" ? "text-mint" : accent === "rose" ? "text-rose" : "text-ink",
        )}
      >
        {value}
      </div>
    </div>
  );
}

function DetailRow({
  label,
  value,
  accent,
}: {
  label: string;
  value: string;
  accent?: "mint" | "rose";
}) {
  return (
    <>
      <dt className="text-2xs font-sans text-ink-faint">{label}</dt>
      <dd
        className={clsx(
          "text-right text-2xs",
          accent === "mint" ? "text-mint" : accent === "rose" ? "text-rose" : "text-ink",
        )}
      >
        {value}
      </dd>
    </>
  );
}

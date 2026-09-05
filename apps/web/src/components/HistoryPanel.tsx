"use client";

import { useCallback, useEffect, useState } from "react";
import { api, type RunRecord } from "../lib/api";
import { clsx } from "./clsx";

function fmtTime(ms?: number): string {
  if (!ms) return "—";
  // Display in local browser zone; server stores UTC epoch ms.
  const d = new Date(ms);
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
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

function fmtNum(n?: number, digits = 2): string {
  if (n === undefined || !Number.isFinite(n)) return "—";
  return n.toLocaleString(undefined, {
    maximumFractionDigits: digits,
    minimumFractionDigits: 0,
  });
}

function reasonStyle(reason?: string): string {
  if (!reason) return "text-ink-faint";
  if (reason === "risk-halt") return "text-rose";
  if (reason === "kill") return "text-amber";
  if (reason === "user_stop") return "text-ink-dim";
  return "text-ink-faint";
}

function reasonLabel(reason?: string): string {
  if (!reason) return "running?";
  if (reason === "risk-halt") return "risk-halt";
  if (reason === "user_stop") return "user stop";
  if (reason === "kill") return "kill";
  return reason;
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

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
      <section className="rounded-lg border border-line bg-charcoal-900/80 shadow-panel">
        <div className="flex items-center justify-between border-b border-line px-3 py-2">
          <div>
            <h2 className="text-sm font-semibold text-ink">Session history</h2>
            <p className="text-2xs uppercase tracking-[0.14em] text-ink-faint">
              Newest first · persisted locally
            </p>
          </div>
          <button
            type="button"
            onClick={() => void refresh()}
            className="rounded border border-line px-2 py-1 text-2xs uppercase tracking-wider text-ink-dim hover:border-ink-faint hover:text-ink"
          >
            Refresh
          </button>
        </div>

        {loading && (
          <div className="px-3 py-8 text-center text-xs text-ink-faint">Loading…</div>
        )}
        {error && (
          <div className="mx-3 my-2 rounded border border-rose/40 bg-rose/10 px-2 py-1.5 text-xs text-rose">
            {error}
          </div>
        )}
        {!loading && runs.length === 0 && (
          <div className="flex flex-col items-center gap-2 px-4 py-14 text-center">
            <div className="text-sm text-ink-dim">No runs yet</div>
            <p className="max-w-sm text-xs text-ink-faint">
              Start a paper or live session from Desk. Each start/stop (including risk-halt)
              is recorded here with CPM and inventory metrics.
            </p>
          </div>
        )}

        {runs.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px] border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-line text-2xs uppercase tracking-[0.12em] text-ink-faint">
                  <th className="px-3 py-2 font-medium">Time</th>
                  <th className="px-2 py-2 font-medium">Venue</th>
                  <th className="px-2 py-2 font-medium">Market</th>
                  <th className="px-2 py-2 font-medium">Mode</th>
                  <th className="px-2 py-2 font-medium text-right">Dur</th>
                  <th className="px-2 py-2 font-medium text-right">Volume</th>
                  <th className="px-2 py-2 font-medium text-right">Fees</th>
                  <th className="px-2 py-2 font-medium text-right">Realized</th>
                  <th className="px-2 py-2 font-medium text-right">Fee CPM</th>
                  <th className="px-2 py-2 font-medium text-right">All-in</th>
                  <th className="px-3 py-2 font-medium">End</th>
                </tr>
              </thead>
              <tbody>
                {runs.map((r) => (
                  <tr
                    key={r.id}
                    onClick={() => setSelected(r)}
                    className={clsx(
                      "cursor-pointer border-b border-line/60 transition-colors hover:bg-blue/5",
                      selected?.id === r.id && "bg-blue/10",
                    )}
                  >
                    <td className="px-3 py-2 font-mono text-ink-dim tnum whitespace-nowrap">
                      {fmtTime(r.startedAt)}
                    </td>
                    <td className="px-2 py-2 text-ink-dim">{r.venue}</td>
                    <td className="px-2 py-2 font-mono text-ink">{r.market}</td>
                    <td className="px-2 py-2 text-ink-dim">
                      {r.mode}
                      <span className="text-ink-faint">/{r.bias}</span>
                    </td>
                    <td className="px-2 py-2 text-right font-mono tnum text-ink-dim">
                      {fmtDur(r.durationSec)}
                    </td>
                    <td className="px-2 py-2 text-right font-mono tnum">
                      {fmtNum(r.volume, 0)}
                    </td>
                    <td className="px-2 py-2 text-right font-mono tnum text-ink-dim">
                      {fmtNum(r.fees, 4)}
                    </td>
                    <td
                      className={clsx(
                        "px-2 py-2 text-right font-mono tnum",
                        (r.realizedPnl ?? 0) < 0 ? "text-rose" : "text-mint",
                      )}
                    >
                      {fmtNum(r.realizedPnl, 2)}
                    </td>
                    <td className="px-2 py-2 text-right font-mono tnum text-ink-dim">
                      {fmtNum(r.feeCPM, 1)}
                    </td>
                    <td className="px-2 py-2 text-right font-mono tnum text-ink">
                      {fmtNum(r.allInCPM, 1)}
                    </td>
                    <td className={clsx("px-3 py-2 font-medium", reasonStyle(r.reason))}>
                      {reasonLabel(r.reason)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <aside className="rounded-lg border border-line bg-charcoal-900/80 shadow-panel">
        <div className="border-b border-line px-3 py-2">
          <h3 className="text-sm font-semibold text-ink">Detail</h3>
          <p className="text-2xs uppercase tracking-[0.14em] text-ink-faint">
            Config snapshot + metrics
          </p>
        </div>
        {!selected ? (
          <div className="px-3 py-10 text-center text-xs text-ink-faint">
            Select a row
          </div>
        ) : (
          <div className="space-y-3 p-3 text-xs">
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="font-mono text-ink">{selected.id}</div>
                <div className="mt-0.5 text-ink-faint">
                  {fmtTime(selected.startedAt)}
                  {selected.endedAt ? ` → ${fmtTime(selected.endedAt)}` : ""}
                </div>
              </div>
              <button
                type="button"
                onClick={() => void onDelete(selected.id)}
                className="rounded border border-rose/40 px-2 py-0.5 text-2xs uppercase tracking-wider text-rose hover:bg-rose/10"
              >
                Delete
              </button>
            </div>

            <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5 font-mono tnum">
              <dt className="text-ink-faint">Duration</dt>
              <dd className="text-right text-ink">{fmtDur(selected.durationSec)}</dd>
              <dt className="text-ink-faint">Volume</dt>
              <dd className="text-right text-ink">{fmtNum(selected.volume, 2)}</dd>
              <dt className="text-ink-faint">Fees</dt>
              <dd className="text-right text-ink">{fmtNum(selected.fees, 6)}</dd>
              <dt className="text-ink-faint">Realized</dt>
              <dd className="text-right text-ink">{fmtNum(selected.realizedPnl, 4)}</dd>
              <dt className="text-ink-faint">Unrealized@end</dt>
              <dd className="text-right text-ink">{fmtNum(selected.unrealizedPnlAtEnd, 4)}</dd>
              <dt className="text-ink-faint">Fee CPM</dt>
              <dd className="text-right text-ink">{fmtNum(selected.feeCPM, 2)}</dd>
              <dt className="text-ink-faint">All-in CPM</dt>
              <dd className="text-right text-ink">{fmtNum(selected.allInCPM, 2)}</dd>
              <dt className="text-ink-faint">Maker %</dt>
              <dd className="text-right text-ink">
                {selected.makerFraction !== undefined
                  ? `${(selected.makerFraction * 100).toFixed(1)}%`
                  : "—"}
              </dd>
              <dt className="text-ink-faint">Max inv %</dt>
              <dd className="text-right text-ink">{fmtNum(selected.maxInventoryPct, 1)}</dd>
              <dt className="text-ink-faint">End</dt>
              <dd className={clsx("text-right font-sans", reasonStyle(selected.reason))}>
                {reasonLabel(selected.reason)}
              </dd>
            </dl>

            <div>
              <div className="mb-1 text-2xs uppercase tracking-[0.14em] text-ink-faint">
                Config
              </div>
              <pre className="max-h-64 overflow-auto rounded border border-line bg-charcoal-800/80 p-2 font-mono text-2xs leading-relaxed text-ink-dim">
                {JSON.stringify(selected.config, null, 2)}
              </pre>
            </div>
          </div>
        )}
      </aside>
    </div>
  );
}

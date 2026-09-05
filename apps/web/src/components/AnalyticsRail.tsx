"use client";

import { useMemo } from "react";
import { useApp, selectedMarket } from "../lib/store";
import { useEstimate } from "../lib/useEstimate";
import { fmtUsd, fmtCpm, fmtX, fmtPct } from "../lib/format";
import { clsx } from "./clsx";

/**
 * Always-visible pre-trade analytics rail. Recalculates as setup knobs change.
 * Est. CPM here is fee-only — compare live feeCPM, not all-in.
 */
export function AnalyticsRail() {
  const capital = useApp((s) => s.capital);
  const leverage = useApp((s) => s.leverage);
  const durationHours = useApp((s) => s.durationHours);
  const stopLossPercent = useApp((s) => s.stopLossPercent);
  const balance = useApp((s) => s.balance);
  const mkt = useApp(selectedMarket);
  const est = useEstimate(mkt);

  const available = balance ? Number(balance.availableMargin) : undefined;
  const deployed = capital * leverage;
  const maxLoss =
    stopLossPercent && stopLossPercent > 0
      ? (capital * stopLossPercent) / 100
      : undefined;

  const feeSpend = useMemo(() => {
    if (!est.data) return undefined;
    return (est.data.expectedVolume / 1_000_000) * est.data.estimatedFeeCPM;
  }, [est.data]);

  const marginSafety = useMemo(() => {
    if (available === undefined || !Number.isFinite(available)) return "unknown" as const;
    if (capital <= 0) return "unknown" as const;
    const ratio = available / capital;
    if (ratio >= 1.25) return "green" as const;
    if (ratio >= 1) return "amber" as const;
    return "red" as const;
  }, [available, capital]);

  const feeCpm = est.data?.estimatedFeeCPM ?? est.data?.estimatedCPM;

  return (
    <aside className="flex h-fit flex-col gap-3 rounded border border-line bg-charcoal-900/80 p-4 shadow-panel">
      <div className="flex items-baseline justify-between">
        <h2 className="text-2xs font-semibold uppercase tracking-[0.18em] text-ink-faint">
          Pre-trade analytics
        </h2>
        <span className={clsx("text-2xs", est.loading ? "animate-pulse-soft text-blue" : "text-ink-faint")}>
          {est.loading ? "…" : "live"}
        </span>
      </div>

      <RailRow
        label="Available margin"
        value={available !== undefined ? fmtUsd(available) : "—"}
        tone={
          marginSafety === "green"
            ? "mint"
            : marginSafety === "amber"
              ? "amber"
              : marginSafety === "red"
                ? "rose"
                : undefined
        }
        hint={
          marginSafety === "red"
            ? "Below margin"
            : marginSafety === "amber"
              ? "Tight"
              : marginSafety === "green"
                ? "OK"
                : undefined
        }
      />

      <RailRow
        label="Est. fee CPM"
        value={feeCpm !== undefined ? fmtCpm(feeCpm) : "—"}
        hint="fees only · vs live fee CPM"
        tone="blue"
      />

      <RailRow
        label="Est. fee spend"
        value={feeSpend !== undefined ? fmtUsd(feeSpend) : "—"}
        hint={`${durationHours}h horizon`}
      />

      <div className="rounded border border-line bg-charcoal-800/80 p-3">
        <div className="text-2xs uppercase tracking-wider text-ink-faint">Expected volume</div>
        <div className="mt-1 font-mono text-lg font-semibold text-ink tnum">
          {est.data ? (
            <>
              {fmtUsd(est.data.expectedVolumeLow, { compact: true })}
              <span className="mx-1 text-ink-faint">–</span>
              {fmtUsd(est.data.expectedVolumeHigh, { compact: true })}
            </>
          ) : (
            "—"
          )}
        </div>
        <div className="mt-1 text-2xs text-ink-dim">
          Mid {est.data ? fmtUsd(est.data.expectedVolume, { compact: true }) : "—"} ·{" "}
          {est.data ? fmtX(est.data.turnoverPerHour) : "—"}/h · deployed{" "}
          {fmtUsd(deployed, { compact: true })}
        </div>
      </div>

      <RailRow
        label="Max loss (stop)"
        value={maxLoss !== undefined ? fmtUsd(maxLoss) : "—"}
        hint={
          stopLossPercent
            ? `${fmtPct(stopLossPercent, 0)} × margin ${fmtUsd(capital, { compact: true })}`
            : "no SL set"
        }
        tone={maxLoss !== undefined ? "rose" : undefined}
      />

      <RailRow label="Duration" value={`${durationHours}h`} />

      <div className="mt-1 flex items-center gap-2 rounded border border-mint/30 bg-mint/5 px-2.5 py-2">
        <span className="rounded bg-mint/20 px-1.5 py-0.5 text-2xs font-semibold uppercase tracking-wider text-mint">
          Maker-only
        </span>
        <span className="text-2xs text-ink-dim">postOnly forced · no self-match</span>
      </div>

      {est.error && <p className="text-2xs text-rose">{est.error}</p>}
    </aside>
  );
}

function RailRow({
  label,
  value,
  hint,
  tone,
}: {
  label: string;
  value: string;
  hint?: string;
  tone?: "mint" | "amber" | "rose" | "blue";
}) {
  return (
    <div className="flex items-start justify-between gap-3 border-b border-line/60 pb-2 last:border-0 last:pb-0">
      <div>
        <div className="text-2xs uppercase tracking-wider text-ink-faint">{label}</div>
        {hint && <div className="mt-0.5 text-2xs text-ink-faint">{hint}</div>}
      </div>
      <div
        className={clsx(
          "font-mono text-sm font-semibold tnum",
          tone === "mint"
            ? "text-mint"
            : tone === "amber"
              ? "text-blue"
              : tone === "rose"
                ? "text-rose"
                : "text-ink",
        )}
      >
        {value}
      </div>
    </div>
  );
}

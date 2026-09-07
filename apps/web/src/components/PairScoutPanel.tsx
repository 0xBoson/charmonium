"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import type { ScoutCandidate, ScoutProgress, ScoutResult } from "@charmonium/shared";
import {
  suggestMmSettingsFromCandidate,
  type ScoutSuggestedSettings,
} from "@charmonium/core/scoutSuggestions";
import { api } from "../lib/api";
import { clsx } from "./clsx";

export type ScoutSelectPayload = {
  market: string;
  suggestions: ScoutSuggestedSettings;
};

interface Props {
  connected: boolean;
  selected?: string;
  /** Called when user Selects a scout-ranked pair (includes suggested MM settings). */
  onSelect: (payload: ScoutSelectPayload) => void;
}

export function PairScoutPanel({ connected, selected, onSelect }: Props) {
  const [progress, setProgress] = useState<ScoutProgress>({ status: "idle" });
  const [result, setResult] = useState<ScoutResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [running, setRunning] = useState(false);

  const apply = useCallback((r: ScoutResult, p?: ScoutProgress) => {
    setResult(r);
    if (p) setProgress(p);
    else
      setProgress({
        status: "done",
        runId: r.runId,
        scanned: r.candidates.length,
        total: r.candidates.length,
        finishedAt: r.finishedAt,
      });
  }, []);

  const run = useCallback(
    async (force = false) => {
      if (!connected) {
        setError("Connect venue / account first");
        return;
      }
      setRunning(true);
      setError(null);
      setProgress({
        status: "running",
        phase: "start",
        scanned: 0,
        total: 10,
        message: "Starting pair scout…",
        startedAt: Date.now(),
      });
      const poll = window.setInterval(() => {
        api.scoutProgress()
          .then((x) => setProgress(x.progress))
          .catch(() => {});
      }, 400);
      try {
        const res = await api.scoutRun({ topN: 10, force });
        apply(res.result, res.progress);
      } catch (e) {
        setError((e as Error).message);
        setProgress((p) => ({ ...p, status: "error", error: (e as Error).message }));
      } finally {
        window.clearInterval(poll);
        setRunning(false);
      }
    },
    [connected, apply],
  );

  // Load cache on mount; auto-run once when connected and empty.
  useEffect(() => {
    let cancelled = false;
    api
      .scoutLatest()
      .then((x) => {
        if (!cancelled) apply(x.result, x.progress);
      })
      .catch(() => {
        /* no cache */
      });
    return () => {
      cancelled = true;
    };
  }, [apply]);

  useEffect(() => {
    if (connected && !result && !running && progress.status === "idle") {
      void run(false);
    }
  }, [connected, result, running, progress.status, run]);

  return (
    <div className="space-y-3">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h1 className="mb-1 text-base font-semibold text-ink">Pair Scout</h1>
          <p className="text-2xs text-ink-dim">
            Ranks top ~10 pairs by volume + book health + vol + MM risk. Select one to
            prefill suggested mode/bias/defaults into the start flow (editable).
          </p>
        </div>
        <button
          type="button"
          disabled={!connected || running}
          onClick={() => void run(true)}
          className={clsx(
            "shrink-0 rounded border px-2.5 py-1.5 text-2xs font-semibold uppercase tracking-wider",
            running
              ? "border-line text-ink-faint"
              : "border-blue/50 text-blue hover:bg-blue/10",
          )}
        >
          {running ? "Scanning…" : "Re-scan"}
        </button>
      </div>

      {!connected && (
        <p className="rounded border border-amber-500/30 bg-amber-500/10 px-2.5 py-2 text-2xs text-amber-200">
          Connect venue / account on the previous step, then scout.
        </p>
      )}

      {(running || progress.status === "running") && (
        <div className="rounded border border-line bg-charcoal-800/80 px-3 py-2">
          <div className="mb-1 flex items-center justify-between text-2xs">
            <span className="text-ink-dim">
              {progress.phase ?? "running"} · {progress.message ?? "…"}
            </span>
            <span className="font-mono text-ink-faint tnum">
              {progress.scanned ?? 0}/{progress.total ?? 10}
            </span>
          </div>
          <div className="h-1 overflow-hidden rounded bg-charcoal-700">
            <div
              className="h-full bg-blue transition-all"
              style={{
                width: `${Math.min(
                  100,
                  ((progress.scanned ?? 0) / Math.max(1, progress.total ?? 10)) * 100,
                )}%`,
              }}
            />
          </div>
        </div>
      )}

      {error && (
        <p className="rounded border border-rose/40 bg-rose/10 px-2.5 py-2 text-2xs text-rose">
          {error}
        </p>
      )}

      {result && (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-2xs text-ink-faint">
            <span>
              {result.venue} · {result.candidates.length} pairs
              {result.degraded.length > 0 ? ` · degraded ${result.degraded.length}` : ""}
            </span>
            <span className="font-mono tnum">
              score 0–100
            </span>
          </div>
          <ul className="max-h-[340px] space-y-1 overflow-y-auto pr-0.5">
            {result.candidates.map((c) => (
              <ScoutRow
                key={c.market}
                c={c}
                selected={selected === c.market}
                expanded={expanded === c.market}
                onToggle={() =>
                  setExpanded((x) => (x === c.market ? null : c.market))
                }
                onSelect={() =>
                  onSelect({
                    market: c.market,
                    suggestions: suggestMmSettingsFromCandidate({
                      market: c.market,
                      metrics: c.metrics as Record<string, unknown>,
                    }),
                  })
                }
              />
            ))}
          </ul>
          <p className="text-[10px] leading-snug text-ink-faint">{result.weightsNote}</p>
          <p className="text-[10px] leading-snug text-ink-faint">
            Suggested chips are desk heuristics from scout metrics (editable on Select).
            Manual market pick does not force them.
          </p>
        </div>
      )}
    </div>
  );
}

function ScoutRow({
  c,
  selected,
  expanded,
  onToggle,
  onSelect,
}: {
  c: ScoutCandidate;
  selected: boolean;
  expanded: boolean;
  onToggle: () => void;
  onSelect: () => void;
}) {
  const suggestions = useMemo(
    () =>
      suggestMmSettingsFromCandidate({
        market: c.market,
        metrics: c.metrics as Record<string, unknown>,
      }),
    [c.market, c.metrics],
  );

  const scoreTone =
    c.score >= 75 ? "text-mint" : c.score >= 55 ? "text-blue" : "text-amber-300";
  return (
    <li
      className={clsx(
        "rounded border bg-charcoal-800/90",
        selected ? "border-blue/60 shadow-glow-blue" : "border-line",
      )}
    >
      <div className="flex items-center gap-2 px-2.5 py-2">
        <button
          type="button"
          onClick={onToggle}
          className="flex min-w-0 flex-1 items-center gap-2 text-left"
        >
          <span className="w-5 shrink-0 font-mono text-2xs text-ink-faint tnum">
            #{c.rank}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate font-mono text-sm font-semibold text-ink">
              {c.market}
            </span>
            <span className="block truncate text-2xs text-ink-dim">
              {c.displayName ?? c.category ?? "—"}
              {c.warnings.length > 0 ? ` · ${c.warnings[0]}` : ""}
            </span>
          </span>
          <span className={clsx("shrink-0 font-mono text-sm font-semibold tnum", scoreTone)}>
            {c.score.toFixed(1)}
          </span>
        </button>
        <button
          type="button"
          onClick={onSelect}
          className={clsx(
            "shrink-0 rounded px-2 py-1 text-2xs font-semibold uppercase tracking-wider",
            selected
              ? "bg-blue text-white"
              : "border border-line text-ink-dim hover:border-blue/50 hover:text-blue",
          )}
        >
          {selected ? "Selected" : "Select"}
        </button>
      </div>

      <div className="flex flex-wrap gap-1 px-2.5 pb-2">
        <SuggestChip
          label="Mode"
          value={cap(suggestions.mode)}
          title={suggestions.reasons.mode}
          tone={
            suggestions.mode === "aggressive"
              ? "rose"
              : suggestions.mode === "passive"
                ? "amber"
                : "blue"
          }
        />
        <SuggestChip
          label="Bias"
          value={cap(suggestions.bias)}
          title={suggestions.reasons.bias}
          tone={
            suggestions.bias === "long"
              ? "mint"
              : suggestions.bias === "short"
                ? "rose"
                : "neutral"
          }
        />
        <SuggestChip
          label="Ref"
          value={cap(suggestions.referenceMode)}
          title={suggestions.reasons.referenceMode}
        />
        <SuggestChip
          label="Lev"
          value={`${suggestions.leverage}×`}
          title={suggestions.reasons.leverage}
        />
        <SuggestChip
          label="SL"
          value={`${suggestions.stopLossPercent}%`}
          title={suggestions.reasons.stopLossPercent}
        />
      </div>

      {expanded && (
        <div className="border-t border-line px-2.5 py-2">
          <div className="mb-2 rounded border border-line/80 bg-charcoal-900/50 px-2 py-1.5 text-[10px] leading-snug text-ink-dim">
            <span className="font-semibold uppercase tracking-wider text-ink-faint">
              Why suggested ·{" "}
            </span>
            {suggestions.reasons.mode}. {suggestions.reasons.bias}.{" "}
            {suggestions.reasons.referenceMode}. {suggestions.reasons.leverage}.{" "}
            {suggestions.reasons.stopLossPercent}
            {suggestions.reasons.inventoryCapFraction
              ? `. ${suggestions.reasons.inventoryCapFraction}`
              : ""}
          </div>
          <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
            {c.components.map((comp) => (
              <div
                key={comp.id}
                className={clsx(
                  "rounded border px-2 py-1.5",
                  comp.available ? "border-line bg-charcoal-900/60" : "border-line/50 opacity-50",
                )}
              >
                <div className="flex items-center justify-between gap-1 text-[10px] uppercase tracking-wider text-ink-faint">
                  <span className="truncate">{comp.label}</span>
                  <span className="font-mono tnum">w{comp.weight}</span>
                </div>
                <div className="mt-0.5 flex items-baseline justify-between gap-1">
                  <span className="font-mono text-xs text-ink tnum">
                    {comp.available ? comp.raw?.toFixed(0) : "—"}
                  </span>
                  <span className="font-mono text-2xs text-blue tnum">
                    +{comp.points.toFixed(1)}
                  </span>
                </div>
                {comp.detail && (
                  <div className="mt-0.5 truncate text-[10px] text-ink-faint">{comp.detail}</div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </li>
  );
}

function SuggestChip({
  label,
  value,
  title,
  tone = "neutral",
}: {
  label: string;
  value: string;
  title?: string;
  tone?: "neutral" | "blue" | "mint" | "rose" | "amber";
}) {
  const toneCls =
    tone === "blue"
      ? "border-blue/40 text-blue"
      : tone === "mint"
        ? "border-mint/40 text-mint"
        : tone === "rose"
          ? "border-rose/40 text-rose"
          : tone === "amber"
            ? "border-amber-500/40 text-amber-200"
            : "border-line text-ink-dim";
  return (
    <span
      title={title}
      className={clsx(
        "inline-flex items-center gap-1 rounded border bg-charcoal-900/70 px-1.5 py-0.5 text-[10px] leading-none",
        toneCls,
      )}
    >
      <span className="uppercase tracking-wider text-ink-faint">{label}</span>
      <span className="font-semibold">{value}</span>
    </span>
  );
}

function cap(s: string): string {
  return s.length ? s.charAt(0).toUpperCase() + s.slice(1) : s;
}

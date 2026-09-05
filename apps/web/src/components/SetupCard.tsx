"use client";

import { useMemo } from "react";
import type { ExecutionMode, DirectionalBias } from "@charmonium/shared";
import { useApp, selectedMarket } from "../lib/store";
import { useEstimate } from "../lib/useEstimate";
import { fmtUsd, fmtCpm, fmtX } from "../lib/format";
import { Segmented } from "./Segmented";
import { MarketSelect } from "./MarketSelect";
import { ResonancePeak } from "./ResonancePeak";
import { clsx } from "./clsx";

const MODES: { value: ExecutionMode; label: string; hint: string }[] = [
  { value: "aggressive", label: "Aggressive", hint: "Tight, fast refresh" },
  { value: "normal", label: "Normal", hint: "Balanced cadence" },
  { value: "passive", label: "Passive", hint: "Wide, patient quotes" },
];

const BIASES: {
  value: DirectionalBias;
  label: string;
  hint: string;
  tone: "bid" | "ask" | "neutral";
}[] = [
  { value: "long", label: "Long", hint: "Lead with bids", tone: "bid" },
  { value: "neutral", label: "Neutral", hint: "Even both sides", tone: "neutral" },
  { value: "short", label: "Short", hint: "Lead with asks", tone: "ask" },
];

const CAPITAL_PRESETS = [1_000, 10_000, 50_000, 250_000];

interface Props {
  connected: boolean;
  onStart: () => void;
  onNeedKey: () => void;
}

export function SetupCard({ connected, onStart, onNeedKey }: Props) {
  const markets = useApp((s) => s.markets);
  const marketsLoaded = useApp((s) => s.marketsLoaded);
  const market = useApp((s) => s.market);
  const mode = useApp((s) => s.mode);
  const bias = useApp((s) => s.bias);
  const capital = useApp((s) => s.capital);
  const leverage = useApp((s) => s.leverage);
  const durationHours = useApp((s) => s.durationHours);
  const uiMode = useApp((s) => s.uiMode);
  const venueKind = useApp((s) => s.venueKind);
  const referenceMode = useApp((s) => s.referenceMode);
  const dryRunCycles = useApp((s) => s.dryRunCycles);
  const select = useApp((s) => s.select);
  const mkt = useApp(selectedMarket);

  const est = useEstimate(mkt);

  // Log-scaled magnitude for the resonance peak: $0 → ~$50M maps to 0..1.
  const magnitude = useMemo(() => {
    const v = est.data?.expectedVolume ?? 0;
    if (v <= 0) return 0;
    return Math.min(1, Math.log10(v + 1) / Math.log10(50_000_000));
  }, [est.data?.expectedVolume]);

  const maxLev = mkt?.maxLeverage ?? 20;
  const clampedLev = Math.min(leverage, maxLev);

  return (
    <section className="animate-rise rounded-2xl border border-line bg-void-800/80 p-6 shadow-panel backdrop-blur-sm">
      <header className="mb-5 flex items-center justify-between">
        <div>
          <div className="text-2xs uppercase tracking-[0.2em] text-ink-faint">
            Configure session
          </div>
          <h1 className="mt-1 font-display text-xl font-semibold text-ink">
            Build your volume run
          </h1>
        </div>
        <div className="flex items-center gap-2">
          <div className="flex rounded-full border border-line p-0.5 text-2xs">
            {(["basic", "advanced"] as const).map((m) => (
              <button
                key={m}
                onClick={() => select({ uiMode: m })}
                className={clsx(
                  "rounded-full px-2.5 py-1 capitalize",
                  uiMode === m ? "bg-void-600 text-gold" : "text-ink-dim",
                )}
              >
                {m}
              </button>
            ))}
          </div>
        </div>
      </header>

      {/* Venue */}
      <Field label="Venue" step="00" hint="Multi-DEX plugin">
        <select
          value={venueKind}
          onChange={(e) => select({ venueKind: e.target.value })}
          className="w-full rounded-lg border border-line bg-void-700 px-3 py-3 text-sm text-ink focus:border-gold/60 focus:outline-none"
        >
          <option value="paper">Paper (simulator)</option>
          <option value="ondo-sandbox">Ondo Sandbox</option>
          <option value="ondo-production">Ondo Production</option>
          <option value="polymarket">Polymarket Perps (UNVERIFIED)</option>
          <option value="hyperliquid" disabled>Hyperliquid (stub)</option>
          <option value="variational" disabled>Variational (stub)</option>
        </select>
      </Field>

      {/* Market */}
      <Field label="Pair" step="01">
        <MarketSelect
          markets={markets}
          value={market}
          onChange={(symbol) => select({ market: symbol })}
        />
        {!marketsLoaded && (
          <p className="mt-2 text-2xs text-ink-faint">Loading live markets…</p>
        )}
      </Field>

      {/* Mode */}
      <Field label="Mode" step="02" hint="Execution aggressiveness">
        <Segmented
          ariaLabel="Execution mode"
          options={MODES.map((m) => ({ ...m, tone: "neutral" }))}
          value={mode}
          onChange={(v) => select({ mode: v })}
        />
      </Field>

      {/* Bias */}
      <Field label="Bias" step="03" hint="Directional timing — converges to flat">
        <Segmented
          ariaLabel="Directional bias"
          options={BIASES}
          value={bias}
          onChange={(v) => select({ bias: v })}
        />
      </Field>

      {/* Capital + leverage */}
      <Field label="Capital" step="04">
        <div className="flex items-stretch gap-2">
          <div className="relative flex-1">
            <span className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-ink-faint">
              $
            </span>
            <input
              type="number"
              min={0}
              value={capital}
              onChange={(e) => select({ capital: Number(e.target.value) })}
              className="w-full rounded-lg border border-line bg-void-700 py-3 pl-7 pr-3 font-mono text-base text-ink tnum focus:border-gold/60 focus:outline-none"
            />
          </div>
        </div>
        <div className="mt-2 flex flex-wrap gap-1.5">
          {CAPITAL_PRESETS.map((p) => (
            <button
              key={p}
              onClick={() => select({ capital: p })}
              className={clsx(
                "rounded-md border px-2.5 py-1 text-2xs tnum transition-colors",
                capital === p
                  ? "border-gold/60 bg-void-600 text-gold"
                  : "border-line text-ink-dim hover:border-ink-faint",
              )}
            >
              {fmtUsd(p, { compact: true })}
            </button>
          ))}
        </div>

        {/* leverage */}
        <div className="mt-4 flex items-center justify-between">
          <span className="text-2xs uppercase tracking-wider text-ink-faint">
            Leverage
          </span>
          <span className="font-mono text-sm text-ink tnum">
            {fmtX(clampedLev, 0)}{" "}
            <span className="text-ink-faint">/ {maxLev}× max</span>
          </span>
        </div>
        <input
          type="range"
          min={1}
          max={maxLev}
          step={1}
          value={clampedLev}
          onChange={(e) => select({ leverage: Number(e.target.value) })}
          className="mt-2 w-full accent-gold"
        />
      </Field>

      {/* Live readout — the signature resonance */}
      <div className="mt-6 rounded-xl border border-line bg-void/60 p-5">
        <div className="mb-3 flex items-baseline justify-between">
          <span className="text-2xs uppercase tracking-[0.2em] text-ink-faint">
            Projected volume · {durationHours}h range
          </span>
          <span
            className={clsx(
              "text-2xs",
              est.loading ? "animate-pulse-soft text-gold" : "text-ink-faint",
            )}
          >
            {est.loading ? "estimating…" : "live"}
          </span>
        </div>

        <div className="flex items-end justify-between gap-4">
          <div>
            <div className="font-display text-4xl font-bold tracking-tight text-ink tnum">
              {est.data ? (
                <>
                  {fmtUsd(est.data.expectedVolumeLow, { compact: true })}
                  <span className="mx-1 text-2xl text-ink-faint">–</span>
                  {fmtUsd(est.data.expectedVolumeHigh, { compact: true })}
                </>
              ) : (
                "—"
              )}
            </div>
            <div className="mt-1 flex gap-4 text-2xs">
              <span className="text-ink-dim">
                Est. CPM{" "}
                <span className="text-gold tnum">
                  {est.data ? fmtCpm(est.data.estimatedCPM) : "—"}
                </span>
              </span>
              <span className="text-ink-dim">
                Turnover{" "}
                <span className="text-ink tnum">
                  {est.data ? fmtX(est.data.turnoverPerHour) : "—"}/h
                </span>
              </span>
            </div>
          </div>
        </div>

        <div className="mt-4">
          <ResonancePeak
            magnitude={magnitude}
            mode={mode}
            bias={bias}
            active={!!est.data && !est.loading}
          />
        </div>
        {est.error && (
          <p className="mt-2 text-2xs text-danger">{est.error}</p>
        )}
      </div>

      {uiMode === "advanced" && (
        <div className="mb-5 rounded-xl border border-line bg-void/40 p-4">
          <div className="mb-3 text-2xs uppercase tracking-[0.2em] text-ink-faint">
            Advanced parameters
          </div>
          <div className="grid grid-cols-2 gap-3 text-sm">
            <label className="text-2xs text-ink-dim">
              Reference
              <select
                value={referenceMode}
                onChange={(e) => select({ referenceMode: e.target.value as typeof referenceMode })}
                className="mt-1 w-full rounded-lg border border-line bg-void-700 px-2 py-2 text-ink"
              >
                <option value="mid">Mid</option>
                <option value="microprice">Microprice</option>
                <option value="grid">Grid</option>
                <option value="blend">Blend</option>
              </select>
            </label>
            <label className="text-2xs text-ink-dim">
              Dry-run cycles
              <input
                type="number"
                min={0}
                value={dryRunCycles}
                onChange={(e) => select({ dryRunCycles: Number(e.target.value) })}
                className="mt-1 w-full rounded-lg border border-line bg-void-700 px-2 py-2 font-mono text-ink"
              />
            </label>
            <label className="text-2xs text-ink-dim">
              Budget cap (USDC)
              <input
                type="number"
                min={0}
                value={useApp.getState().budgetCap ?? ""}
                onChange={(e) => select({ budgetCap: e.target.value ? Number(e.target.value) : undefined })}
                className="mt-1 w-full rounded-lg border border-line bg-void-700 px-2 py-2 font-mono text-ink"
              />
            </label>
            <label className="text-2xs text-ink-dim">
              Stop-loss %
              <input
                type="number"
                min={0}
                max={100}
                value={useApp.getState().stopLossPercent ?? ""}
                onChange={(e) => select({ stopLossPercent: e.target.value ? Number(e.target.value) : undefined })}
                className="mt-1 w-full rounded-lg border border-line bg-void-700 px-2 py-2 font-mono text-ink"
              />
            </label>
          </div>
        </div>
      )}

      {/* Primary action */}
      <button
        onClick={connected ? onStart : onNeedKey}
        disabled={!market}
        className={clsx(
          "mt-5 w-full rounded-xl px-4 py-4 font-display text-base font-semibold transition-all",
          "disabled:cursor-not-allowed disabled:opacity-40",
          connected
            ? "bg-gold text-void shadow-glow-gold hover:bg-gold-deep"
            : "border border-gold/60 bg-transparent text-gold hover:bg-gold/10",
        )}
      >
        {connected ? "Start session" : "Connect to start"}
      </button>
      <p className="mt-2 text-center text-2xs text-ink-faint">
        Genuine two-sided passive quotes. No self-matching.
      </p>
    </section>
  );
}

function Field({
  label,
  step,
  hint,
  children,
}: {
  label: string;
  step: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="mb-5">
      <div className="mb-2 flex items-baseline gap-2">
        <span className="font-mono text-2xs text-gold/70 tnum">{step}</span>
        <span className="font-display text-sm font-semibold text-ink">
          {label}
        </span>
        {hint && <span className="text-2xs text-ink-faint">— {hint}</span>}
      </div>
      {children}
    </div>
  );
}

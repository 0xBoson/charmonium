"use client";

import { useMemo, useState } from "react";
import type { ExecutionMode, DirectionalBias } from "@charmonium/shared";
import { useApp, selectedMarket } from "../lib/store";
import { useEstimate } from "../lib/useEstimate";
import { fmtUsd, fmtCpm, fmtX, fmtPct } from "../lib/format";
import { Segmented } from "./Segmented";
import { MarketSelect } from "./MarketSelect";
import { PairScoutPanel, type ScoutSelectPayload } from "./PairScoutPanel";
import { clsx } from "./clsx";

const STEPS = [
  { id: "venue", label: "Venue" },
  { id: "pair", label: "Scout" },
  { id: "mode", label: "Mode" },
  { id: "capital", label: "Capital" },
  { id: "review", label: "Review" },
] as const;

type StepId = (typeof STEPS)[number]["id"];

const MODES: { value: ExecutionMode; label: string; hint: string }[] = [
  { value: "aggressive", label: "Aggressive", hint: "Tight spread · fast fills · higher fee burn" },
  { value: "normal", label: "Normal", hint: "Balanced fills vs inventory risk" },
  { value: "passive", label: "Passive", hint: "Wide · slower · lowest fee CPM" },
];

const BIASES: {
  value: DirectionalBias;
  label: string;
  hint: string;
  tone: "bid" | "ask" | "neutral";
}[] = [
  { value: "long", label: "Long", hint: "Lead bids", tone: "bid" },
  { value: "neutral", label: "Neutral", hint: "Even book", tone: "neutral" },
  { value: "short", label: "Short", hint: "Lead asks", tone: "ask" },
];

const CAPITAL_PRESETS = [1_000, 10_000, 50_000, 250_000];
const DURATION_PRESETS = [1, 4, 12, 24, 48];

interface Props {
  connected: boolean;
  onStart: () => void;
  onNeedKey: () => void;
  startError?: string | null;
}

export function SetupForm({ connected, onStart, onNeedKey, startError }: Props) {
  const [step, setStep] = useState<StepId>("venue");
  const [showAdvanced, setShowAdvanced] = useState(false);

  const markets = useApp((s) => s.markets);
  const marketsLoaded = useApp((s) => s.marketsLoaded);
  const market = useApp((s) => s.market);
  const mode = useApp((s) => s.mode);
  const bias = useApp((s) => s.bias);
  const capital = useApp((s) => s.capital);
  const leverage = useApp((s) => s.leverage);
  const durationHours = useApp((s) => s.durationHours);
  const venueKind = useApp((s) => s.venueKind);
  const referenceMode = useApp((s) => s.referenceMode);
  const dryRunCycles = useApp((s) => s.dryRunCycles);
  const spreadBps = useApp((s) => s.spreadBps);
  const levels = useApp((s) => s.levels);
  const refreshMs = useApp((s) => s.refreshMs);
  const inventoryCapFraction = useApp((s) => s.inventoryCapFraction);
  const budgetCap = useApp((s) => s.budgetCap);
  const stopLossPercent = useApp((s) => s.stopLossPercent);
  const requoteTolTicks = useApp((s) => s.requoteTolTicks);
  const select = useApp((s) => s.select);
  const mkt = useApp(selectedMarket);
  const est = useEstimate(mkt);

  const maxLev = mkt?.maxLeverage ?? 20;
  const clampedLev = Math.min(leverage, maxLev);
  const maxLoss =
    stopLossPercent && stopLossPercent > 0
      ? (capital * stopLossPercent) / 100
      : undefined;

  // Live quoting is tick-competitive when maker fee ≈ 0 (Arcus); Advanced
  // spreadBps is an optional override. Mode presets: 1 / 1–2 / 2–4 ticks.
  const modeDefaults = {
    aggressive: { tickHint: "1 tick", levels: 3, refreshMs: 2000 },
    normal: { tickHint: "1–2 ticks", levels: 3, refreshMs: 5000 },
    passive: { tickHint: "2–4 ticks", levels: 4, refreshMs: 12000 },
  }[mode];

  const effLevels = levels ?? modeDefaults.levels;
  const effRefresh = refreshMs ?? modeDefaults.refreshMs;
  const effInvCap = (inventoryCapFraction ?? 0.5) * 100;

  const stepIdx = STEPS.findIndex((s) => s.id === step);

  const canNext = useMemo(() => {
    if (step === "venue") return !!venueKind;
    if (step === "mode") return !!mode;
    if (step === "pair") return !!market;
    if (step === "capital") return capital > 0 && clampedLev > 0;
    return true;
  }, [step, venueKind, mode, market, capital, clampedLev]);

  const goNext = () => {
    const next = STEPS[stepIdx + 1];
    if (next) setStep(next.id);
  };
  const goBack = () => {
    const prev = STEPS[stepIdx - 1];
    if (prev) setStep(prev.id);
  };

  const modeExplain =
    mode === "aggressive"
      ? "Aggressive tightens spreads and refresh → more fills & volume, higher fee spend and inventory churn."
      : mode === "passive"
        ? "Passive widens spreads and slows refresh → fewer fills, lower fee CPM, slower inventory build."
        : "Normal balances fill rate vs adverse selection — default for most sessions.";

  return (
    <section className="animate-rise rounded border border-line bg-charcoal-900/80 p-4 shadow-panel">
      {/* Wizard progress */}
      <div className="mb-4 flex items-center gap-1 overflow-x-auto">
        {STEPS.map((s, i) => {
          const active = s.id === step;
          const done = i < stepIdx;
          return (
            <button
              key={s.id}
              onClick={() => setStep(s.id)}
              className={clsx(
                "flex items-center gap-1.5 rounded px-2 py-1 text-2xs font-medium uppercase tracking-wider transition-colors",
                active
                  ? "bg-blue/15 text-blue"
                  : done
                    ? "text-mint"
                    : "text-ink-faint hover:text-ink-dim",
              )}
            >
              <span
                className={clsx(
                  "flex h-4 w-4 items-center justify-center rounded-full border font-mono text-[10px]",
                  active
                    ? "border-blue text-blue"
                    : done
                      ? "border-mint text-mint"
                      : "border-line text-ink-faint",
                )}
              >
                {i + 1}
              </span>
              {s.label}
              {i < STEPS.length - 1 && (
                <span className="ml-1 hidden text-line sm:inline">›</span>
              )}
            </button>
          );
        })}
      </div>

      {/* STEP: Venue */}
      {step === "venue" && (
        <div>
          <h1 className="mb-1 text-base font-semibold text-ink">Connect venue / account</h1>
          <p className="mb-3 text-2xs text-ink-dim">
            Paper runs the same engine locally. Live keys never leave your machine session.
          </p>
          <select
            value={venueKind}
            onChange={(e) => select({ venueKind: e.target.value })}
            className="w-full rounded border border-line bg-charcoal-800 px-3 py-2.5 text-sm text-ink focus:border-blue/50 focus:outline-none"
          >
            <option value="paper">Paper (simulator)</option>
            <option value="arcus-mainnet">Arcus Mainnet</option>
            <option value="arcus-testnet">Arcus Testnet</option>
            <option value="ondo-sandbox">Ondo Sandbox</option>
            <option value="ondo-production">Ondo Production</option>
            <option value="polymarket">Polymarket Perps (UNVERIFIED)</option>
            <option value="hyperliquid" disabled>
              Hyperliquid (stub)
            </option>
          </select>
          {!connected && (
            <button
              onClick={onNeedKey}
              className="mt-3 w-full rounded border border-blue/50 px-3 py-2 text-xs font-medium text-blue hover:bg-blue/10"
            >
              Connect account…
            </button>
          )}
          {connected && (
            <p className="mt-2 text-2xs text-mint">Account connected — continue.</p>
          )}
        </div>
      )}

      {/* STEP: Pair Scout */}
      {step === "pair" && (
        <div>
          <PairScoutPanel
            connected={connected}
            selected={market}
            onSelect={(payload: ScoutSelectPayload) => {
              const s = payload.suggestions;
              select({
                market: payload.market,
                mode: s.mode,
                bias: s.bias,
                referenceMode: s.referenceMode,
                leverage: s.leverage,
                stopLossPercent: s.stopLossPercent,
                // Always set — clear prior scout/manual override when omitted.
                inventoryCapFraction: s.inventoryCapFraction,
                // Clear advanced overrides so mode defaults apply cleanly.
                spreadBps: undefined,
                levels: undefined,
                refreshMs: undefined,
                requoteTolTicks: undefined,
              });
              setStep("mode");
            }}
          />
          <div className="mt-4 border-t border-line pt-3">
            <div className="mb-1.5 text-2xs font-semibold uppercase tracking-wider text-ink-faint">
              Or pick manually
            </div>
            <p className="mb-1.5 text-[10px] leading-snug text-ink-faint">
              Manual pick sets the market only — Mode / bias on the next step
              stay at your current values (no scout suggestions forced).
            </p>
            <MarketSelect
              markets={markets}
              value={market}
              onChange={(symbol) => select({ market: symbol })}
            />
            {!marketsLoaded && (
              <p className="mt-2 text-2xs text-ink-faint">Loading markets…</p>
            )}
            {mkt && (
              <div className="mt-3 grid grid-cols-3 gap-2 text-2xs">
                <Stat label="Maker" value={`${mkt.makerFeeBps} bps`} />
                <Stat label="Taker" value={`${mkt.takerFeeBps} bps`} />
                <Stat label="Max lev" value={`${mkt.maxLeverage}×`} />
              </div>
            )}
          </div>
        </div>
      )}

      {/* STEP: Mode + bias */}
      {step === "mode" && (
        <div>
          <h1 className="mb-1 text-base font-semibold text-ink">Participation mode</h1>
          <p className="mb-3 text-2xs text-ink-dim">
            Prefills from Scout when you selected a ranked pair — change anything.
            {" "}
            {modeExplain}
          </p>
          <Segmented
            ariaLabel="Execution mode"
            options={MODES.map((m) => ({ ...m, tone: "neutral" as const }))}
            value={mode}
            onChange={(v) => select({ mode: v })}
          />
          <div className="mt-4">
            <div className="mb-1.5 text-xs font-semibold text-ink">Directional bias</div>
            <Segmented
              ariaLabel="Directional bias"
              options={BIASES}
              value={bias}
              onChange={(v) => select({ bias: v })}
            />
          </div>
        </div>
      )}

      {/* STEP: Capital */}
      {step === "capital" && (
        <div>
          <h1 className="mb-1 text-base font-semibold text-ink">Margin & budget</h1>
          <p className="mb-3 text-2xs text-ink-dim">
            Leverage auto-scales target volume. Stop-loss max loss = SL% × margin.
          </p>

          <div className="relative">
            <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-faint">$</span>
            <input
              type="number"
              min={0}
              value={capital}
              onChange={(e) => select({ capital: Number(e.target.value) })}
              className="w-full rounded border border-line bg-charcoal-800 py-2.5 pl-7 pr-3 font-mono text-sm text-ink tnum focus:border-blue/50 focus:outline-none"
            />
          </div>
          <div className="mt-1.5 flex flex-wrap gap-1">
            {CAPITAL_PRESETS.map((p) => (
              <button
                key={p}
                onClick={() => select({ capital: p })}
                className={clsx(
                  "rounded border px-2 py-0.5 text-2xs tnum",
                  capital === p
                    ? "border-blue/60 bg-charcoal-600 text-blue"
                    : "border-line text-ink-dim",
                )}
              >
                {fmtUsd(p, { compact: true })}
              </button>
            ))}
          </div>

          <div className="mt-3 flex items-center justify-between">
            <span className="text-2xs uppercase tracking-wider text-ink-faint">Leverage</span>
            <span className="font-mono text-xs text-ink tnum">
              {fmtX(clampedLev, 0)} <span className="text-ink-faint">/ {maxLev}×</span>
            </span>
          </div>
          <input
            type="range"
            min={1}
            max={maxLev}
            step={1}
            value={clampedLev}
            onChange={(e) => select({ leverage: Number(e.target.value) })}
            className="mt-1 w-full accent-blue"
          />
          <div className="mt-1 text-2xs text-ink-faint">
            Deployed {fmtUsd(capital * clampedLev, { compact: true })}
          </div>

          <div className="mt-4">
            <div className="mb-1 flex items-center justify-between text-2xs">
              <span className="uppercase tracking-wider text-ink-faint">Duration</span>
              <button
                onClick={() => select({ durationHours: 24 })}
                className="text-ink-faint hover:text-blue"
              >
                reset 24h
              </button>
            </div>
            <div className="flex flex-wrap gap-1">
              {DURATION_PRESETS.map((h) => (
                <button
                  key={h}
                  onClick={() => select({ durationHours: h })}
                  className={clsx(
                    "rounded border px-2 py-1 text-2xs tnum",
                    durationHours === h
                      ? "border-blue/60 bg-charcoal-600 text-blue"
                      : "border-line text-ink-dim",
                  )}
                >
                  {h}h
                </button>
              ))}
            </div>
          </div>

          <div className="mt-4">
            <div className="mb-1 flex items-center justify-between text-2xs">
              <span className="uppercase tracking-wider text-ink-faint">Stop-loss %</span>
              <span className="font-mono text-rose tnum">
                max {maxLoss !== undefined ? fmtUsd(maxLoss) : "—"}
              </span>
            </div>
            <div className="flex items-center gap-2">
              <input
                type="range"
                min={0}
                max={50}
                step={0.5}
                value={stopLossPercent ?? 0}
                onChange={(e) =>
                  select({ stopLossPercent: Number(e.target.value) || undefined })
                }
                className="flex-1 accent-rose"
              />
              <input
                type="number"
                min={0}
                max={100}
                step={0.5}
                value={stopLossPercent ?? ""}
                onChange={(e) =>
                  select({
                    stopLossPercent: e.target.value ? Number(e.target.value) : undefined,
                  })
                }
                className="w-16 rounded border border-line bg-charcoal-800 px-2 py-1 font-mono text-xs text-ink tnum"
              />
            </div>
          </div>

          {/* Advanced drawer */}
          <button
            type="button"
            onClick={() => setShowAdvanced((v) => !v)}
            className="mt-4 flex w-full items-center justify-between rounded border border-line bg-charcoal-800 px-3 py-2 text-xs text-ink-dim hover:border-blue/40 hover:text-blue"
          >
            <span className="font-semibold uppercase tracking-wider">
              Advanced {showAdvanced ? "▴" : "▾"}
            </span>
            <span className="text-2xs text-ink-faint">
              {spreadBps != null ? `${spreadBps}bps` : modeDefaults.tickHint} · {effLevels}lvl · {effRefresh}ms
            </span>
          </button>

          {showAdvanced && (
            <div className="mt-2 space-y-3 rounded border border-blue/25 bg-charcoal-800/70 p-3">
              <Adv
                label="Reference"
                impact="Mid is neutral; microprice leans into size."
              >
                <select
                  value={referenceMode}
                  onChange={(e) =>
                    select({ referenceMode: e.target.value as typeof referenceMode })
                  }
                  className="w-full rounded border border-line bg-charcoal-700 px-2 py-1.5 text-xs text-ink"
                >
                  <option value="mid">Mid</option>
                  <option value="microprice">Microprice</option>
                  <option value="grid">Grid</option>
                  <option value="blend">Blend</option>
                </select>
              </Adv>
              <Adv
                label={
                  spreadBps != null
                    ? `Spread override ${spreadBps} bps`
                    : `Spread auto (${modeDefaults.tickHint})`
                }
                impact="Auto = tick-competitive on fee≈0 venues. Drag to force a bps half-spread."
              >
                <input type="range" min={0.5} max={40} step={0.5} value={spreadBps ?? 4}
                  onChange={(e) => select({ spreadBps: Number(e.target.value) })}
                  className="w-full accent-blue" />
              </Adv>
              <Adv label={`Levels ${effLevels}`} impact="More levels → more resting notional.">
                <input type="range" min={1} max={8} step={1} value={effLevels}
                  onChange={(e) => select({ levels: Number(e.target.value) })}
                  className="w-full accent-blue" />
              </Adv>
              <Adv label={`Refresh ${effRefresh} ms`} impact="Faster → more churn / rate pressure.">
                <input type="range" min={500} max={30000} step={500} value={effRefresh}
                  onChange={(e) => select({ refreshMs: Number(e.target.value) })}
                  className="w-full accent-blue" />
              </Adv>
              <Adv label={`Inventory cap ${fmtPct(effInvCap, 0)}`} impact="Hard one-side suppress past this exposure.">
                <input type="range" min={5} max={100} step={5} value={effInvCap}
                  onChange={(e) => select({ inventoryCapFraction: Number(e.target.value) / 100 })}
                  className="w-full accent-blue" />
              </Adv>
              <div className="grid grid-cols-2 gap-2">
                <Adv label="Dry-run cycles" impact="Warm-up without placing.">
                  <input type="number" min={0} value={dryRunCycles}
                    onChange={(e) => select({ dryRunCycles: Number(e.target.value) })}
                    className="w-full rounded border border-line bg-charcoal-700 px-2 py-1.5 font-mono text-xs text-ink" />
                </Adv>
                <Adv label="Budget cap $" impact="Halt on fees+losses.">
                  <input type="number" min={0} value={budgetCap ?? ""}
                    onChange={(e) => select({ budgetCap: e.target.value ? Number(e.target.value) : undefined })}
                    placeholder="opt"
                    className="w-full rounded border border-line bg-charcoal-700 px-2 py-1.5 font-mono text-xs text-ink" />
                </Adv>
              </div>
              <Adv label="Requote tol (ticks)" impact="Keep orders within N ticks — less churn.">
                <input type="number" min={0} step={0.5} value={requoteTolTicks ?? 1}
                  onChange={(e) => select({ requoteTolTicks: e.target.value ? Number(e.target.value) : undefined })}
                  className="w-full rounded border border-line bg-charcoal-700 px-2 py-1.5 font-mono text-xs text-ink" />
              </Adv>
              <div className="flex items-center gap-2 rounded border border-mint/30 bg-mint/5 px-2 py-1.5">
                <input type="checkbox" checked disabled className="accent-mint" />
                <span className="text-xs text-mint">Passive-only lock · postOnly forced</span>
              </div>
              <button
                type="button"
                onClick={() =>
                  select({
                    spreadBps: undefined,
                    levels: undefined,
                    refreshMs: undefined,
                    inventoryCapFraction: undefined,
                    requoteTolTicks: undefined,
                  })
                }
                className="text-2xs text-ink-faint hover:text-blue"
              >
                Reset overrides → mode defaults
              </button>
            </div>
          )}
        </div>
      )}

      {/* STEP: Review + Deploy */}
      {step === "review" && (
        <div>
          <h1 className="mb-1 text-base font-semibold text-ink">Review & deploy</h1>
          <p className="mb-3 text-2xs text-ink-dim">
            Est. fee CPM is fee-only. Live hero metric is all-in CPM (fees − trading PnL).
          </p>

          <div className="mb-3 grid grid-cols-2 gap-2">
            <ReviewCell label="Venue" value={venueKind} />
            <ReviewCell label="Pair" value={market?.replace("-USD.P", "") ?? "—"} mono />
            <ReviewCell label="Mode" value={`${mode} / ${bias}`} />
            <ReviewCell
              label="Capital"
              value={`${fmtUsd(capital, { compact: true })} · ${clampedLev}×`}
              mono
            />
            <ReviewCell
              label="Est. fee CPM"
              value={est.data ? fmtCpm(est.data.estimatedFeeCPM ?? est.data.estimatedCPM) : "—"}
              mono
              tone="blue"
            />
            <ReviewCell
              label="Target volume"
              value={
                est.data
                  ? `${fmtUsd(est.data.expectedVolumeLow, { compact: true })}–${fmtUsd(est.data.expectedVolumeHigh, { compact: true })}`
                  : "—"
              }
              mono
            />
            <ReviewCell
              label="Max loss (SL)"
              value={maxLoss !== undefined ? fmtUsd(maxLoss) : "—"}
              mono
              tone="rose"
            />
            <ReviewCell label="Duration" value={`${durationHours}h`} mono />
          </div>

          <div className="mb-3 rounded border border-line bg-charcoal-800/80 px-3 py-2 text-2xs text-ink-dim">
            {modeExplain}
          </div>

          <div className="mb-3 flex items-center gap-2 rounded border border-mint/30 bg-mint/5 px-2.5 py-2">
            <span className="rounded bg-mint/20 px-1.5 py-0.5 text-2xs font-semibold uppercase tracking-wider text-mint">
              Maker-only
            </span>
            <span className="text-2xs text-ink-dim">postOnly · no self-match</span>
          </div>

          <button
            onClick={connected ? onStart : onNeedKey}
            disabled={!market}
            className={clsx(
              "w-full rounded px-4 py-3 text-sm font-semibold transition-all",
              "disabled:cursor-not-allowed disabled:opacity-40",
              connected
                ? "bg-blue text-white shadow-glow-blue hover:bg-blue-deep"
                : "border border-blue/60 bg-transparent text-blue hover:bg-blue/10",
            )}
          >
            {connected ? "Deploy session" : "Connect to deploy"}
          </button>
          {startError && (
            <p className="mt-2 rounded border border-rose/40 bg-rose/10 px-3 py-2 text-2xs text-rose">
              {startError}
            </p>
          )}
        </div>
      )}

      {/* Nav */}
      {step !== "review" && (
        <div className="mt-5 flex items-center justify-between gap-2">
          <button
            onClick={goBack}
            disabled={stepIdx === 0}
            className="rounded border border-line px-3 py-2 text-xs text-ink-dim disabled:opacity-30 hover:border-ink-faint"
          >
            Back
          </button>
          <button
            onClick={goNext}
            disabled={!canNext}
            className="rounded bg-blue px-4 py-2 text-xs font-semibold text-white shadow-glow-blue disabled:opacity-40 hover:bg-blue-deep"
          >
            Continue
          </button>
        </div>
      )}
      {step === "review" && (
        <button
          onClick={goBack}
          className="mt-3 text-2xs text-ink-faint hover:text-ink-dim"
        >
          ← Back to capital
        </button>
      )}
    </section>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded border border-line bg-charcoal-800 px-2.5 py-2">
      <div className="mb-1 text-2xs text-ink-faint leading-normal">{label}</div>
      <div className="font-mono text-xs leading-snug text-ink tnum">{value}</div>
    </div>
  );
}

function ReviewCell({
  label,
  value,
  mono,
  tone,
}: {
  label: string;
  value: string;
  mono?: boolean;
  tone?: "blue" | "rose";
}) {
  return (
    <div className="rounded border border-line bg-charcoal-800/80 px-2.5 py-2.5">
      <div className="mb-1.5 text-2xs uppercase tracking-wider text-ink-faint leading-normal">
        {label}
      </div>
      <div
        className={clsx(
          "text-sm leading-snug",
          mono && "font-mono tnum",
          tone === "blue" ? "text-blue" : tone === "rose" ? "text-rose" : "text-ink",
        )}
      >
        {value}
      </div>
    </div>
  );
}

function Adv({
  label,
  impact,
  children,
}: {
  label: string;
  impact: string;
  children: React.ReactNode;
}) {
  return (
    <label className="block">
      <div className="mb-1 text-2xs font-medium text-ink-dim">{label}</div>
      {children}
      <div className="mt-1 text-2xs leading-snug text-ink-faint">{impact}</div>
    </label>
  );
}

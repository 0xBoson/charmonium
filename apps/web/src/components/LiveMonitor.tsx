"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useApp, selectedMarket } from "../lib/store";
import { useEstimate } from "../lib/useEstimate";
import { api } from "../lib/api";
import { fmtUsd, fmtCpm, fmtNum, fmtPct, fmtSignedUsd } from "../lib/format";
import { clsx } from "./clsx";

export function LiveMonitor({ onStopped }: { onStopped: () => void }) {
  const config = useApp((s) => s.botConfig);
  const stats = useApp((s) => s.botStats);
  const notice = useApp((s) => s.botNotice);
  const positions = useApp((s) => s.positions);
  const orders = useApp((s) => s.orders);
  const fills = useApp((s) => s.fills);
  const books = useApp((s) => s.books);
  const balance = useApp((s) => s.balance);
  const startedAt = useApp((s) => s.botStartedAt);
  const mkt = useApp(selectedMarket);
  const est = useEstimate(mkt);
  const connected = useApp((s) => s.health?.connected ?? false);
  const market = config?.market;

  const [stopping, setStopping] = useState(false);
  const [killing, setKilling] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());
  const stopRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    // Arbital pattern: after deploy, focus Stop/flatten for fast abort.
    stopRef.current?.focus();
  }, []);

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    if (!market || !connected) return;
    api.watch(market).catch(() => {});
  }, [market, connected]);

  const hasVolume = (stats?.volumeGenerated ?? 0) > 0;
  const feeCpm = stats?.feeCPM ?? 0;
  const allInCpm = stats?.allInCPM ?? 0;
  const estFeeCpm = est.data?.estimatedFeeCPM ?? est.data?.estimatedCPM;
  const makerFrac = stats?.makerFraction ?? 1;
  // Progress vs estimate: fee-to-fee when maker≈100%
  const feeDelta =
    hasVolume && estFeeCpm !== undefined ? feeCpm - estFeeCpm : undefined;
  const feeOnTarget =
    feeDelta === undefined || (estFeeCpm !== undefined && feeDelta <= estFeeCpm * 0.15);

  const uptimeSec = startedAt ? Math.max(0, Math.floor((now - startedAt) / 1000)) : 0;
  const uptime = formatUptime(uptimeSec);

  const orderList = useMemo(
    () => Object.values(orders).sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0)),
    [orders],
  );

  const netInventory = useMemo(() => {
    const p = positions.find((x) => x.market === config?.market);
    if (!p) return { size: 0, notional: 0, long: true, uPnl: 0 };
    const size = Number(p.size);
    return {
      size,
      notional: Math.abs(size) * Number(p.markPrice || p.entryPrice || 0),
      long: size >= 0,
      uPnl: Number(p.unrealizedPnl),
    };
  }, [positions, config?.market]);

  const imbalance = stats?.inventoryImbalancePct ?? 0;
  const fees = stats?.feesTotal ?? 0;
  const budgetCap = config?.budgetCap;
  const burnPct = budgetCap ? Math.min(100, (fees / budgetCap) * 100) : undefined;
  const top = market ? books[market] : undefined;
  const sym = config?.market.replace("-USD.P", "") ?? "—";

  const stop = async () => {
    setStopping(true);
    setMsg(null);
    try {
      const r = await api.stopBot();
      setMsg(
        r.verified
          ? "Stopped & flattened — verified flat."
          : `Stop sent — ${r.remaining} residual order(s); close remaining manually if needed.`,
      );
      onStopped();
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setStopping(false);
    }
  };

  const kill = async () => {
    setKilling(true);
    setMsg(null);
    try {
      const r = await api.kill();
      setMsg(
        r.verified
          ? "Kill switch — all cancels verified."
          : r.remaining < 0
            ? "Cancel sent; could not verify. DMS still armed."
            : `Kill sent — ${r.remaining} still resting.`,
      );
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setKilling(false);
    }
  };

  return (
    <div className="animate-rise flex flex-col gap-3">
      {/* Status strip */}
      <div className="flex flex-wrap items-center gap-3 rounded border border-line bg-charcoal-900/80 px-3 py-2 text-2xs">
        <span className="flex items-center gap-1.5 font-semibold uppercase tracking-wider text-mint">
          <span className="relative flex h-1.5 w-1.5">
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-mint/50" />
            <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-mint" />
          </span>
          LIVE
        </span>
        <Sep />
        <span className="text-ink-dim">
          Venue <span className="text-ink">{config?.venue ?? "—"}</span>
        </span>
        <Sep />
        <span className="text-ink-dim">
          Market <span className="font-mono text-ink">{sym}</span>
        </span>
        <Sep />
        <span className="text-ink-dim">
          Mode <span className="capitalize text-ink">{config?.mode}</span> /{" "}
          <span className="capitalize text-ink">{config?.bias}</span>
        </span>
        <Sep />
        <span className="font-mono text-ink tnum">{uptime}</span>
        <span className="ml-auto text-ink-faint">
          {config ? `${fmtUsd(config.capital, { compact: true })} · ${config.leverage}×` : ""}
        </span>
      </div>

      {/* Hero: All-in CPM */}
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-[1.2fr_1fr]">
        <div className="rounded border border-line bg-charcoal-900/80 p-4">
          <div className="mb-2 flex items-baseline justify-between">
            <span className="text-2xs uppercase tracking-[0.18em] text-ink-faint">
              All-in CPM · true cost of volume
            </span>
            <span className="text-2xs text-ink-faint">
              fees − trading PnL (incl. unrealized)
            </span>
          </div>
          <div className="flex items-end justify-between gap-4">
            <div
              className={clsx(
                "font-mono text-4xl font-bold tracking-tight tnum",
                !hasVolume
                  ? "text-ink-faint"
                  : allInCpm <= (estFeeCpm ?? Infinity)
                    ? "text-mint"
                    : "text-amber",
              )}
            >
              {hasVolume ? fmtCpm(allInCpm) : "—"}
            </div>
            <div className="pb-1 text-right text-2xs text-ink-dim">
              <div>
                Fee CPM{" "}
                <span className="font-mono text-ink tnum">
                  {hasVolume ? fmtCpm(feeCpm) : "—"}
                </span>
              </div>
              <div className="mt-0.5">
                Est. fee floor{" "}
                <span className="font-mono text-amber tnum">
                  {estFeeCpm !== undefined ? fmtCpm(estFeeCpm) : "—"}
                </span>
              </div>
              {feeDelta !== undefined && (
                <div className="mt-0.5">
                  Fee Δ{" "}
                  <span
                    className={clsx(
                      "font-mono tnum",
                      feeOnTarget ? "text-mint" : "text-amber",
                    )}
                  >
                    {feeDelta >= 0 ? "+" : ""}
                    {fmtCpm(feeDelta)}
                  </span>
                  {makerFrac >= 0.95 && (
                    <span className="ml-1 text-ink-faint">(fee↔fee)</span>
                  )}
                </div>
              )}
            </div>
          </div>
          <p className="mt-2 text-2xs text-ink-faint">
            Live all-in includes inventory / adverse selection. Pre-trade estimate is fee-only.
          </p>
        </div>

        {/* Inventory meter */}
        <div className="rounded border border-line bg-charcoal-900/80 p-4">
          <div className="mb-2 flex items-baseline justify-between">
            <span className="text-2xs uppercase tracking-[0.18em] text-ink-faint">
              Inventory skew
            </span>
            <span className="text-2xs text-ink-faint">short ← neutral → long</span>
          </div>
          <div className="flex items-baseline gap-2">
            <span
              className={clsx(
                "font-mono text-2xl font-semibold tnum",
                netInventory.size === 0
                  ? "text-ink"
                  : netInventory.long
                    ? "text-mint"
                    : "text-rose",
              )}
            >
              {netInventory.size > 0 ? "+" : ""}
              {fmtNum(netInventory.size, 4)}
            </span>
            <span className="text-2xs text-ink-dim">
              {sym} · {fmtUsd(netInventory.notional, { compact: true })}
            </span>
          </div>
          <ImbalanceBar pct={imbalance} long={netInventory.long} />
          <div className="mt-2 flex justify-between text-2xs text-ink-dim">
            <span>
              Imbalance <span className="font-mono text-ink tnum">{fmtPct(imbalance, 0)}</span>
            </span>
            <span>
              uPnL{" "}
              <span className="font-mono tnum">{fmtSignedUsd(stats?.unrealizedPnl ?? 0)}</span>
            </span>
          </div>
          {imbalance > 15 && (
            <p className="mt-2 rounded border border-amber/40 bg-amber/10 px-2 py-1.5 text-2xs text-amber">
              Imbalance elevated — leaning quotes to rebalance. Pause messaging if exposure
              keeps climbing.
            </p>
          )}
        </div>
      </div>

      {/* Primary metrics row */}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-7">
        <Metric label="Volume" value={fmtUsd(stats?.volumeGenerated ?? 0, { compact: true })} />
        <Metric label="All-in CPM" value={hasVolume ? fmtCpm(allInCpm) : "—"} accent="mint" />
        <Metric label="Fee CPM" value={hasVolume ? fmtCpm(feeCpm) : "—"} accent="amber" />
        <Metric
          label="Realized PnL"
          value={fmtSignedUsd(stats?.realizedPnl ?? 0)}
          accent={(stats?.realizedPnl ?? 0) >= 0 ? "mint" : "rose"}
        />
        <Metric label="Unrealized" value={fmtSignedUsd(stats?.unrealizedPnl ?? 0)} />
        <Metric label="Fees" value={fmtUsd(fees)} />
        <Metric label="Maker %" value={fmtPct(makerFrac * 100, 1)} />
      </div>

      {/* Book + quotes + account */}
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
        <Panel title="Order book" subtitle={sym}>
          {!top ? (
            <Empty>Waiting for book…</Empty>
          ) : (
            <div className="grid grid-cols-3 items-center gap-2 py-1">
              <div>
                <div className="text-2xs text-ink-faint">Bid</div>
                <div className="font-mono text-sm text-mint tnum">
                  {top.bid ? fmtNum(top.bid, 2) : "—"}
                </div>
              </div>
              <div className="text-center">
                <div className="font-mono text-base text-ink tnum">
                  {top.mid ? fmtNum(top.mid, 2) : "—"}
                </div>
                <div className="text-2xs text-ink-faint">mid</div>
              </div>
              <div className="text-right">
                <div className="text-2xs text-ink-faint">Ask</div>
                <div className="font-mono text-sm text-rose tnum">
                  {top.ask ? fmtNum(top.ask, 2) : "—"}
                </div>
              </div>
            </div>
          )}
        </Panel>

        <Panel title="Resting quotes" subtitle={`${orderList.length}`}>
          {orderList.length === 0 ? (
            <Empty>No resting orders.</Empty>
          ) : (
            <ul className="max-h-40 divide-y divide-line overflow-y-auto">
              {orderList.map((o) => {
                const buy = o.side === "buy";
                return (
                  <li key={o.orderId} className="flex items-center justify-between py-1.5">
                    <span className="flex items-center gap-2">
                      <span className={clsx("h-1.5 w-1.5 rounded-full", buy ? "bg-mint" : "bg-rose")} />
                      <span
                        className={clsx(
                          "font-mono text-xs tnum",
                          buy ? "text-mint" : "text-rose",
                        )}
                      >
                        {fmtNum(Number(o.price), 2)} × {fmtNum(Number(o.size), 4)}
                      </span>
                    </span>
                    <button
                      onClick={() => api.cancelOrders([o.orderId]).catch(() => {})}
                      className="text-2xs text-ink-faint hover:text-rose"
                    >
                      ×
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </Panel>

        <Panel title="Account">
          <div className="grid grid-cols-2 gap-2 text-xs">
            <div>
              <div className="text-2xs text-ink-faint">Margin</div>
              <div className="font-mono text-ink tnum">
                {balance ? fmtUsd(Number(balance.marginBalance)) : "—"}
              </div>
            </div>
            <div>
              <div className="text-2xs text-ink-faint">Available</div>
              <div className="font-mono text-ink tnum">
                {balance ? fmtUsd(Number(balance.availableMargin)) : "—"}
              </div>
            </div>
          </div>
          {positions.length > 0 && (
            <ul className="mt-2 divide-y divide-line border-t border-line pt-2">
              {positions.map((p) => (
                <li key={p.market} className="flex justify-between py-1 text-2xs">
                  <span className="font-mono text-ink">{p.market.replace("-USD.P", "")}</span>
                  <span className="font-mono tnum text-ink-dim">
                    {fmtNum(Number(p.size), 4)} · {fmtSignedUsd(Number(p.unrealizedPnl))}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>

      {/* Risk + fills */}
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-[1fr_1fr]">
        <Panel title="Risk">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <div className="text-2xs text-ink-faint">
                {budgetCap ? "Budget consumed" : "Fees paid"}
              </div>
              <div className="font-mono text-sm text-ink tnum">{fmtUsd(fees)}</div>
              {budgetCap !== undefined && (
                <div className="mt-0.5 text-2xs text-ink-faint">
                  remaining{" "}
                  <span className="font-mono text-ink tnum">
                    {fmtUsd(Math.max(0, budgetCap - fees))}
                  </span>
                </div>
              )}
              {burnPct !== undefined && (
                <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-charcoal-600">
                  <div
                    className={clsx("h-full rounded-full", burnPct > 80 ? "bg-rose" : "bg-amber")}
                    style={{ width: `${burnPct}%` }}
                  />
                </div>
              )}
            </div>
            <div>
              <div className="text-2xs text-ink-faint">Stop-loss distance</div>
              <div className="font-mono text-sm text-ink tnum">
                {config?.stopLossPercent
                  ? fmtPct(config.stopLossPercent, 1)
                  : "—"}
              </div>
              <div className="mt-0.5 text-2xs text-ink-faint">
                {config?.stopLossPercent
                  ? `cap ${fmtUsd((config.capital * config.stopLossPercent) / 100)}`
                  : "no SL"}
              </div>
            </div>
          </div>
        </Panel>

        <Panel title="Fill tape" subtitle={`${fills.length}`}>
          {fills.length === 0 ? (
            <Empty>No fills yet.</Empty>
          ) : (
            <ul className="max-h-28 divide-y divide-line overflow-y-auto">
              {fills.slice(0, 12).map((f, i) => (
                <li key={`${f.ts}-${i}`} className="flex justify-between py-1 text-2xs">
                  <span className={f.side === "buy" ? "text-mint" : "text-rose"}>
                    {f.side.toUpperCase()}
                  </span>
                  <span className="font-mono text-ink tnum">
                    {fmtNum(f.price, 2)} × {fmtNum(f.size, 4)}
                  </span>
                  <span className="text-ink-faint">{f.isMaker ? "M" : "T"}</span>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>

      {notice && (
        <p
          className={clsx(
            "rounded border px-3 py-2 text-2xs",
            notice.recoverable
              ? "border-amber/40 bg-amber/10 text-amber"
              : "border-rose/40 bg-rose/10 text-rose",
          )}
        >
          {notice.message}
        </p>
      )}

      {/* Controls */}
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <button
          onClick={kill}
          disabled={killing}
          className={clsx(
            "rounded border border-rose/50 bg-rose/10 px-4 py-3 text-sm font-semibold uppercase tracking-wider text-rose",
            "hover:bg-rose/20 focus:outline-none focus-visible:ring-1 focus-visible:ring-rose/60",
            killing && "animate-pulse-soft opacity-70",
          )}
        >
          {killing ? "Cancelling…" : "Kill switch — cancel all"}
        </button>
        <button
          ref={stopRef}
          onClick={stop}
          disabled={stopping}
          className={clsx(
            "rounded border border-blue/50 bg-blue/10 px-4 py-3 text-sm font-semibold uppercase tracking-wider text-blue",
            "hover:bg-blue/20 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue/70",
            stopping && "animate-pulse-soft opacity-70",
          )}
        >
          {stopping ? "Stopping…" : "Stop & flatten"}
        </button>
      </div>
      {msg && <p className="text-center text-2xs text-ink-dim">{msg}</p>}
    </div>
  );
}

function formatUptime(sec: number): string {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  if (h > 0) return `${h}h ${m.toString().padStart(2, "0")}m`;
  return `${m}m ${s.toString().padStart(2, "0")}s`;
}

function Sep() {
  return <span className="text-line">│</span>;
}

function Metric({
  label,
  value,
  accent,
}: {
  label: string;
  value: string;
  accent?: "mint" | "amber" | "rose";
}) {
  return (
    <div className="rounded border border-line bg-charcoal-900/80 px-2.5 py-2">
      <div className="text-2xs uppercase tracking-wider text-ink-faint">{label}</div>
      <div
        className={clsx(
          "mt-0.5 font-mono text-sm font-semibold tnum",
          accent === "mint"
            ? "text-mint"
            : accent === "amber"
              ? "text-amber"
              : accent === "rose"
                ? "text-rose"
                : "text-ink",
        )}
      >
        {value}
      </div>
    </div>
  );
}

function Panel({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle?: string;
  children: React.ReactNode;
}) {
  return (
    <section className="rounded border border-line bg-charcoal-900/80 p-3">
      <div className="mb-2 flex items-baseline justify-between">
        <h3 className="text-2xs uppercase tracking-[0.16em] text-ink-faint">{title}</h3>
        {subtitle && (
          <span className="font-mono text-2xs text-ink-dim tnum">{subtitle}</span>
        )}
      </div>
      {children}
    </section>
  );
}

function ImbalanceBar({ pct, long }: { pct: number; long: boolean }) {
  return (
    <div className="mt-2 flex h-1.5 items-stretch overflow-hidden rounded-full bg-charcoal-600">
      <div className="flex flex-1 justify-end">
        {!long && (
          <div className="h-full rounded-l-full bg-rose" style={{ width: `${Math.min(100, pct)}%` }} />
        )}
      </div>
      <span className="w-px bg-line" />
      <div className="flex flex-1 justify-start">
        {long && (
          <div className="h-full rounded-r-full bg-mint" style={{ width: `${Math.min(100, pct)}%` }} />
        )}
      </div>
    </div>
  );
}

function Empty({ children }: { children: React.ReactNode }) {
  return <div className="py-5 text-center text-2xs text-ink-faint">{children}</div>;
}

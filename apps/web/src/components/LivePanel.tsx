"use client";

import { useEffect } from "react";
import { useApp, selectedMarket } from "../lib/store";
import { api } from "../lib/api";
import { fmtUsd, fmtNum } from "../lib/format";
import { clsx } from "./clsx";

/**
 * Read-only live panel: top-of-book for the selected market plus account
 * balance and open positions. In M1 this proves live sandbox data renders
 * end-to-end; M3 grows it into the running-bot dashboard.
 */
export function LivePanel() {
  const market = useApp((s) => s.market);
  const mkt = useApp(selectedMarket);
  const books = useApp((s) => s.books);
  const balance = useApp((s) => s.balance);
  const positions = useApp((s) => s.positions);
  const connected = useApp((s) => s.health?.connected ?? false);

  // Watch the selected market's book while it's in view (needs a key).
  useEffect(() => {
    if (!market || !connected) return;
    api.watch(market).catch(() => {});
  }, [market, connected]);

  const top = market ? books[market] : undefined;
  const spreadBps =
    top?.bid && top?.ask && top.mid
      ? ((top.ask - top.bid) / top.mid) * 10_000
      : undefined;

  return (
    <div className="flex flex-col gap-4">
      {/* Book */}
      <Panel title="Order book" subtitle={mkt?.symbol.replace("-USD.P", "")}>
        {!connected ? (
          <Empty>Connect a key to stream the live book.</Empty>
        ) : !top ? (
          <Empty>Waiting for book…</Empty>
        ) : (
          <div className="grid grid-cols-3 items-center gap-2 py-2">
            <Quote tone="bid" label="Bid" value={top.bid} />
            <div className="text-center">
              <div className="font-display text-lg font-semibold text-ink tnum">
                {top.mid ? fmtNum(top.mid, 2) : "—"}
              </div>
              <div className="text-2xs text-ink-faint tnum">
                {spreadBps ? `${fmtNum(spreadBps, 1)} bps` : "—"}
              </div>
            </div>
            <Quote tone="ask" label="Ask" value={top.ask} align="right" />
          </div>
        )}
      </Panel>

      {/* Account */}
      <Panel title="Account">
        {!connected ? (
          <Empty>No key connected.</Empty>
        ) : (
          <div className="grid grid-cols-2 gap-3 py-1">
            <Stat
              label="Margin balance"
              value={balance ? fmtUsd(Number(balance.marginBalance)) : "—"}
            />
            <Stat
              label="Available"
              value={balance ? fmtUsd(Number(balance.availableMargin)) : "—"}
            />
          </div>
        )}
      </Panel>

      {/* Positions */}
      <Panel title="Positions" subtitle={`${positions.length}`}>
        {positions.length === 0 ? (
          <Empty>Flat. No open positions.</Empty>
        ) : (
          <ul className="divide-y divide-line">
            {positions.map((p) => {
              const size = Number(p.size);
              const long = size > 0;
              return (
                <li
                  key={p.market}
                  className="flex items-center justify-between py-2"
                >
                  <span className="flex items-center gap-2">
                    <span
                      className={clsx(
                        "h-1.5 w-1.5 rounded-full",
                        long ? "bg-bid" : "bg-ask",
                      )}
                    />
                    <span className="font-mono text-sm text-ink">
                      {p.market.replace("-USD.P", "")}
                    </span>
                  </span>
                  <span className="text-right">
                    <span
                      className={clsx(
                        "font-mono text-sm tnum",
                        long ? "text-bid" : "text-ask",
                      )}
                    >
                      {long ? "+" : ""}
                      {fmtNum(size, 4)}
                    </span>
                    <span className="ml-2 text-2xs text-ink-dim tnum">
                      {fmtUsd(Number(p.unrealizedPnl))} uPnL
                    </span>
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </Panel>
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
    <section className="rounded-xl border border-line bg-void-800/70 p-4">
      <div className="mb-2 flex items-baseline justify-between">
        <h3 className="text-2xs uppercase tracking-[0.18em] text-ink-faint">
          {title}
        </h3>
        {subtitle && (
          <span className="font-mono text-2xs text-ink-dim tnum">{subtitle}</span>
        )}
      </div>
      {children}
    </section>
  );
}

function Quote({
  tone,
  label,
  value,
  align,
}: {
  tone: "bid" | "ask";
  label: string;
  value?: number;
  align?: "right";
}) {
  return (
    <div className={align === "right" ? "text-right" : ""}>
      <div className="text-2xs uppercase tracking-wider text-ink-faint">
        {label}
      </div>
      <div
        className={clsx(
          "font-mono text-base font-semibold tnum",
          tone === "bid" ? "text-bid" : "text-ask",
        )}
      >
        {value ? fmtNum(value, 2) : "—"}
      </div>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="text-2xs uppercase tracking-wider text-ink-faint">
        {label}
      </div>
      <div className="mt-0.5 font-mono text-base text-ink tnum">{value}</div>
    </div>
  );
}

function Empty({ children }: { children: React.ReactNode }) {
  return (
    <div className="py-6 text-center text-2xs text-ink-faint">{children}</div>
  );
}

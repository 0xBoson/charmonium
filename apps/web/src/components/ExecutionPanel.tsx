"use client";

import { useMemo, useState } from "react";
import { useApp, selectedMarket } from "../lib/store";
import { api } from "../lib/api";
import { fmtNum } from "../lib/format";
import { clsx } from "./clsx";
import type { OpenOrder, OrderSide } from "@charmonium/shared";

/**
 * M2 execution controls: the guaranteed-cancel gate made tangible. A prominent
 * kill switch (server-owned — cancels every resting order and verifies flat),
 * a manual postOnly test-order form pre-filled to rest safely, and the live
 * open-orders ledger with per-order cancel. postOnly is forced server-side, so
 * a test quote can never take liquidity.
 */
export function ExecutionPanel() {
  const connected = useApp((s) => s.health?.connected ?? false);
  const orders = useApp((s) => s.orders);
  const market = useApp((s) => s.market);
  const mkt = useApp(selectedMarket);
  const top = useApp((s) => (s.market ? s.books[s.market] : undefined));

  const orderList = useMemo(
    () => Object.values(orders).sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0)),
    [orders],
  );
  const liveCount = orderList.length;

  if (!connected) return null;

  return (
    <div className="flex flex-col gap-4">
      <KillSwitch liveCount={liveCount} />
      <TestOrder market={market} increment={mkt?.quoteIncrement} baseInc={mkt?.baseIncrement} bid={top?.bid} ask={top?.ask} />
      <OpenOrders list={orderList} />
    </div>
  );
}

/* ---- Kill switch ---- */

function KillSwitch({ liveCount }: { liveCount: number }) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<
    | { verified: boolean; remaining: number }
    | { error: string }
    | null
  >(null);

  const kill = async () => {
    setBusy(true);
    setResult(null);
    try {
      setResult(await api.kill());
    } catch (e) {
      setResult({ error: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="rounded-xl border border-ask/40 bg-ask/5 p-4 shadow-panel">
      <div className="mb-2 flex items-baseline justify-between">
        <h3 className="text-2xs uppercase tracking-[0.18em] text-ask">
          Kill switch
        </h3>
        <span className="font-mono text-2xs text-ink-dim tnum">
          {liveCount} resting
        </span>
      </div>
      <button
        onClick={kill}
        disabled={busy}
        className={clsx(
          "w-full rounded-lg border border-ask/60 bg-ask/15 px-4 py-3 font-display text-sm font-semibold uppercase tracking-wider text-ask transition-all",
          "hover:bg-ask/25 hover:shadow-glow-ask focus:outline-none focus-visible:ring-2 focus-visible:ring-ask/70",
          busy && "animate-pulse-soft opacity-70",
        )}
      >
        {busy ? "Cancelling all…" : "Stop — cancel all orders"}
      </button>
      {result && (
        <p
          className={clsx(
            "mt-2 text-2xs",
            "error" in result
              ? "text-ask"
              : result.verified
                ? "text-bid"
                : "text-gold",
          )}
        >
          {"error" in result
            ? result.error
            : result.verified
              ? "Verified flat — no resting orders."
              : result.remaining < 0
                ? "Cancel sent; couldn’t verify. Dead Man’s Switch still armed."
                : `Cancel sent — ${result.remaining} still resting. Retrying advised.`}
        </p>
      )}
    </section>
  );
}

/* ---- Manual test order ---- */

function roundToIncrement(value: number, inc?: string): string {
  const step = inc ? Number(inc) : 0;
  if (!step || step <= 0) return String(value);
  const decimals = (inc!.split(".")[1] ?? "").length;
  return (Math.round(value / step) * step).toFixed(decimals);
}

function TestOrder({
  market,
  increment,
  baseInc,
  bid,
  ask,
}: {
  market?: string;
  increment?: string;
  baseInc?: string;
  bid?: number;
  ask?: number;
}) {
  const [side, setSide] = useState<OrderSide>("buy");
  const [price, setPrice] = useState("");
  const [size, setSize] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  // Suggest a passive price ~20bps outside touch so a postOnly order rests.
  const suggestPrice = () => {
    const ref = side === "buy" ? bid : ask;
    if (ref === undefined) return;
    const passive = side === "buy" ? ref * 0.998 : ref * 1.002;
    setPrice(roundToIncrement(passive, increment));
  };

  const place = async () => {
    if (!market) return;
    setBusy(true);
    setMsg(null);
    try {
      const { acks } = await api.placeOrders([
        {
          side,
          market,
          type: "limit",
          price,
          size,
          postOnly: true,
          timeInForce: "GTC",
          clientOrderId: `cm-test-${Date.now()}`,
        },
      ]);
      const ack = acks[0];
      if (ack?.error) setMsg({ ok: false, text: ack.error });
      else setMsg({ ok: true, text: `Resting — ${ack?.orderId ?? "ok"}` });
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const ready = market && price && size && !busy;

  return (
    <section className="rounded-xl border border-line bg-void-800/70 p-4">
      <div className="mb-3 flex items-baseline justify-between">
        <h3 className="text-2xs uppercase tracking-[0.18em] text-ink-faint">
          Test order
        </h3>
        <span className="text-2xs text-ink-faint">postOnly · forced</span>
      </div>

      {/* side toggle */}
      <div className="mb-3 grid grid-cols-2 gap-1 rounded-lg border border-line p-1">
        {(["buy", "sell"] as const).map((s) => (
          <button
            key={s}
            onClick={() => setSide(s)}
            className={clsx(
              "rounded-md px-3 py-1.5 text-xs font-medium uppercase tracking-wider transition-colors",
              side === s
                ? s === "buy"
                  ? "bg-bid/15 text-bid"
                  : "bg-ask/15 text-ask"
                : "text-ink-faint hover:text-ink-dim",
            )}
          >
            {s === "buy" ? "Bid / long" : "Ask / short"}
          </button>
        ))}
      </div>

      <div className="grid grid-cols-2 gap-2">
        <label className="block">
          <span className="mb-1 flex items-center justify-between text-2xs uppercase tracking-wider text-ink-faint">
            Price
            <button
              type="button"
              onClick={suggestPrice}
              className="text-2xs text-gold hover:text-gold-deep"
            >
              suggest
            </button>
          </span>
          <input
            value={price}
            onChange={(e) => setPrice(e.target.value)}
            inputMode="decimal"
            placeholder={increment ?? "0.00"}
            className="w-full rounded-md border border-line bg-void px-2.5 py-1.5 font-mono text-sm text-ink tnum focus:border-gold/60 focus:outline-none"
          />
        </label>
        <label className="block">
          <span className="mb-1 block text-2xs uppercase tracking-wider text-ink-faint">
            Size
          </span>
          <input
            value={size}
            onChange={(e) => setSize(e.target.value)}
            inputMode="decimal"
            placeholder={baseInc ?? "0.00"}
            className="w-full rounded-md border border-line bg-void px-2.5 py-1.5 font-mono text-sm text-ink tnum focus:border-gold/60 focus:outline-none"
          />
        </label>
      </div>

      <button
        onClick={place}
        disabled={!ready}
        className={clsx(
          "mt-3 w-full rounded-lg border px-4 py-2 font-display text-sm font-semibold tracking-wide transition-all",
          ready
            ? "border-gold/60 bg-gold/10 text-gold hover:bg-gold/20 hover:shadow-glow-gold"
            : "cursor-not-allowed border-line text-ink-faint",
        )}
      >
        {busy ? "Placing…" : "Place resting quote"}
      </button>
      {msg && (
        <p className={clsx("mt-2 break-words text-2xs", msg.ok ? "text-bid" : "text-ask")}>
          {msg.text}
        </p>
      )}
    </section>
  );
}

/* ---- Open orders ledger ---- */

function OpenOrders({ list }: { list: OpenOrder[] }) {
  const [cancelling, setCancelling] = useState<Record<string, boolean>>({});

  const cancel = async (id: string) => {
    setCancelling((c) => ({ ...c, [id]: true }));
    try {
      await api.cancelOrders([id]);
    } catch {
      /* the stream/poll will reconcile if it didn't take */
    } finally {
      setCancelling((c) => ({ ...c, [id]: false }));
    }
  };

  return (
    <section className="rounded-xl border border-line bg-void-800/70 p-4">
      <div className="mb-2 flex items-baseline justify-between">
        <h3 className="text-2xs uppercase tracking-[0.18em] text-ink-faint">
          Open orders
        </h3>
        <span className="font-mono text-2xs text-ink-dim tnum">{list.length}</span>
      </div>
      {list.length === 0 ? (
        <div className="py-6 text-center text-2xs text-ink-faint">
          No resting orders.
        </div>
      ) : (
        <ul className="divide-y divide-line">
          {list.map((o) => {
            const buy = o.side === "buy";
            return (
              <li key={o.orderId} className="flex items-center justify-between py-2">
                <span className="flex items-center gap-2">
                  <span
                    className={clsx(
                      "h-1.5 w-1.5 rounded-full",
                      buy ? "bg-bid" : "bg-ask",
                    )}
                  />
                  <span className="font-mono text-xs text-ink">
                    {o.market.replace("-USD.P", "")}
                  </span>
                  <span
                    className={clsx(
                      "font-mono text-xs tnum",
                      buy ? "text-bid" : "text-ask",
                    )}
                  >
                    {fmtNum(Number(o.price), 2)} × {fmtNum(Number(o.size), 4)}
                  </span>
                </span>
                <button
                  onClick={() => cancel(o.orderId)}
                  disabled={cancelling[o.orderId]}
                  className="rounded-md border border-line px-2 py-1 text-2xs text-ink-dim transition-colors hover:border-ask/60 hover:text-ask disabled:opacity-50"
                >
                  {cancelling[o.orderId] ? "…" : "Cancel"}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

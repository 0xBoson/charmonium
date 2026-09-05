"use client";

import { useState } from "react";
import { api } from "../lib/api";
import { clsx } from "./clsx";

interface Props {
  onClose: () => void;
  onConnected: () => void;
}

/**
 * Connect a venue. Two paths:
 *  - Paper simulator — no key, runs the exact same engine against a local
 *    synthetic book. The default while Ondo sandbox access is pending.
 *  - Live key — paste a trade-scoped API key (one that cannot withdraw).
 * Sandbox is the default and strongly preferred; production requires an
 * explicit toggle.
 */
export function CredentialsModal({ onClose, onConnected }: Props) {
  const [tab, setTab] = useState<"paper" | "live">("paper");
  const [apiKeyId, setId] = useState("");
  const [apiSecret, setSecret] = useState("");
  const [env, setEnv] = useState<"sandbox" | "production">("sandbox");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const connectPaper = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await api.connectPaper();
      if (!r.connected) throw new Error("Simulator did not start.");
      onConnected();
      onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await api.setCredentials({ apiKeyId, apiSecret, env });
      if (!r.connected) throw new Error("Key accepted but venue did not connect.");
      onConnected();
      onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-charcoal/80 p-4 backdrop-blur-sm">
      <div className="w-full max-w-md animate-rise rounded-2xl border border-line bg-charcoal-800 p-6 shadow-panel">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="font-display text-lg font-semibold text-ink">
            Connect a venue
          </h2>
          <button
            onClick={onClose}
            className="text-ink-faint hover:text-ink"
            aria-label="Close"
          >
            ✕
          </button>
        </div>

        {/* path toggle */}
        <div className="mb-5 grid grid-cols-2 gap-1 rounded-lg border border-line p-1">
          {(
            [
              { v: "paper", label: "Paper simulator" },
              { v: "live", label: "Live key" },
            ] as const
          ).map((t) => (
            <button
              key={t.v}
              onClick={() => {
                setTab(t.v);
                setError(null);
              }}
              className={clsx(
                "rounded-md px-3 py-1.5 text-xs font-medium transition-colors",
                tab === t.v
                  ? "bg-charcoal-600 text-blue"
                  : "text-ink-faint hover:text-ink-dim",
              )}
            >
              {t.label}
            </button>
          ))}
        </div>

        {tab === "paper" ? (
          <>
            <p className="mb-5 text-2xs leading-relaxed text-ink-dim">
              Run the full market-making engine against a{" "}
              <span className="text-blue">local synthetic order book</span> — no
              key, no funds. Fills are simulated but the strategy, safety rails,
              and metrics are identical to live. Uses real Ondo market
              increments and fees.
            </p>
            {error && (
              <p className="mb-3 rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-2xs text-danger">
                {error}
              </p>
            )}
            <button
              onClick={connectPaper}
              disabled={busy}
              className={clsx(
                "w-full rounded-lg px-4 py-3 font-display text-sm font-semibold transition-all",
                "bg-blue text-white shadow-glow-blue hover:bg-blue-deep",
                "disabled:cursor-not-allowed disabled:opacity-40 disabled:shadow-none",
              )}
            >
              {busy ? "Starting…" : "Start paper simulator"}
            </button>
          </>
        ) : (
          <>
            <p className="mb-5 text-2xs leading-relaxed text-ink-dim">
              Paste a <span className="text-ink">trade-scoped</span> Ondo Perps
              API key — one that cannot withdraw. Stored locally on this machine
              only.
            </p>

            {/* environment */}
            <div className="mb-4 grid grid-cols-2 gap-1.5">
              {(["sandbox", "production"] as const).map((e) => (
                <button
                  key={e}
                  onClick={() => setEnv(e)}
                  className={clsx(
                    "rounded-lg border px-3 py-2 text-sm font-medium transition-all",
                    env === e
                      ? e === "production"
                        ? "border-rose/70 bg-charcoal-700 text-rose shadow-glow-ask"
                        : "border-bid/70 bg-charcoal-700 text-mint shadow-glow-bid"
                      : "border-line bg-charcoal-800 text-ink-dim hover:border-ink-faint",
                  )}
                >
                  {e === "sandbox" ? "Sandbox" : "Production"}
                </button>
              ))}
            </div>
            {env === "production" && (
              <p className="mb-4 rounded-lg border border-rose/40 bg-rose/10 px-3 py-2 text-2xs text-rose">
                Production uses real funds. Only connect a key you trust here.
              </p>
            )}

            <label className="mb-1 block text-2xs uppercase tracking-wider text-ink-faint">
              API key ID
            </label>
            <input
              value={apiKeyId}
              onChange={(e) => setId(e.target.value)}
              spellCheck={false}
              autoComplete="off"
              className="mb-3 w-full rounded-lg border border-line bg-charcoal-700 px-3 py-2.5 font-mono text-sm text-ink focus:border-blue/60 focus:outline-none"
            />

            <label className="mb-1 block text-2xs uppercase tracking-wider text-ink-faint">
              API secret
            </label>
            <input
              type="password"
              value={apiSecret}
              onChange={(e) => setSecret(e.target.value)}
              spellCheck={false}
              autoComplete="off"
              className="mb-4 w-full rounded-lg border border-line bg-charcoal-700 px-3 py-2.5 font-mono text-sm text-ink focus:border-blue/60 focus:outline-none"
            />

            {error && (
              <p className="mb-3 rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-2xs text-danger">
                {error}
              </p>
            )}

            <button
              onClick={submit}
              disabled={busy || !apiKeyId || !apiSecret}
              className={clsx(
                "w-full rounded-lg px-4 py-3 font-display text-sm font-semibold transition-all",
                "bg-blue text-white shadow-glow-blue hover:bg-blue-deep",
                "disabled:cursor-not-allowed disabled:opacity-40 disabled:shadow-none",
              )}
            >
              {busy ? "Connecting…" : "Connect"}
            </button>
          </>
        )}
      </div>
    </div>
  );
}

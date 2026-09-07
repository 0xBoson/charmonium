"use client";

import { useEffect, useState } from "react";
import { useLiveData } from "../lib/useLiveData";
import { useApp } from "../lib/store";
import { api } from "../lib/api";
import { AppChrome, type AppTab } from "../components/AppChrome";
import { SetupForm } from "../components/SetupForm";
import { AnalyticsRail } from "../components/AnalyticsRail";
import { LiveMonitor } from "../components/LiveMonitor";
import { CredentialsModal } from "../components/CredentialsModal";
import { HistoryPanel } from "../components/HistoryPanel";
import type { BotConfig } from "@charmonium/shared";

export default function Page() {
  useLiveData();
  const [showKey, setShowKey] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const [tab, setTab] = useState<AppTab>("desk");
  const setHealth = useApp((s) => s.setHealth);
  const clearBotNotice = useApp((s) => s.clearBotNotice);

  const refreshHealth = () => api.health().then(setHealth).catch(() => {});
  const connected = useApp((s) => s.health?.connected ?? false);
  const botRunning = useApp((s) => s.botRunning);
  const botNotice = useApp((s) => s.botNotice);

  // Auto-dismiss recoverable stop/connection banners after 20s when idle.
  useEffect(() => {
    if (!botNotice || botRunning || !botNotice.recoverable) return;
    const t = window.setTimeout(() => clearBotNotice(), 20_000);
    return () => window.clearTimeout(t);
  }, [botNotice, botRunning, clearBotNotice]);

  const start = async () => {
    clearBotNotice();
    const s = useApp.getState();
    if (!s.market) return;
    setStartError(null);
    const config: BotConfig = {
      venue: s.venueKind || (s.health?.kind === "paper" ? "paper" : "ondo"),
      market: s.market,
      mode: s.mode,
      bias: s.bias,
      referenceMode: s.referenceMode ?? "microprice",
      capital: s.capital,
      leverage: s.leverage,
      dryRunCycles: s.dryRunCycles ?? 0,
      durationHours: s.durationHours,
      budgetCap: s.budgetCap,
      stopLossPercent: s.stopLossPercent,
      spreadBps: s.spreadBps,
      levels: s.levels,
      refreshMs: s.refreshMs,
      inventoryCapFraction: s.inventoryCapFraction,
      requoteTolTicks: s.requoteTolTicks,
    };
    try {
      await api.startBot(config);
      void refreshHealth();
      setTab("desk");
    } catch (e) {
      setStartError((e as Error).message);
    }
  };

  return (
    <div className="min-h-screen">
      <AppChrome
        onManageKey={() => setShowKey(true)}
        tab={tab}
        onTab={setTab}
      />

      <main className="mx-auto max-w-[1400px] px-4 py-4">
        {!botRunning && botNotice && (
          <div
            className={`mb-3 flex items-start justify-between gap-3 rounded border px-3 py-2 text-xs ${
              botNotice.recoverable
                ? "border-amber-500/40 bg-amber-500/10 text-amber-200"
                : "border-rose/40 bg-rose/10 text-rose"
            }`}
          >
            <span className="min-w-0 flex-1">{botNotice.message}</span>
            <button
              type="button"
              onClick={() => clearBotNotice()}
              className="shrink-0 rounded border border-current/30 px-2 py-0.5 text-[10px] uppercase tracking-wide opacity-80 hover:opacity-100"
            >
              Dismiss
            </button>
          </div>
        )}
        {tab === "history" ? (
          <HistoryPanel />
        ) : botRunning ? (
          <LiveMonitor onStopped={refreshHealth} />
        ) : (
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_300px]">
            <SetupForm
              connected={connected}
              onStart={start}
              onNeedKey={() => setShowKey(true)}
              startError={startError}
            />
            <AnalyticsRail />
          </div>
        )}
      </main>

      {showKey && (
        <CredentialsModal
          onClose={() => setShowKey(false)}
          onConnected={refreshHealth}
        />
      )}
    </div>
  );
}

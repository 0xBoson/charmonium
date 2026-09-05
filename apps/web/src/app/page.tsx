"use client";

import { useState } from "react";
import { useLiveData } from "../lib/useLiveData";
import { useApp } from "../lib/store";
import { api } from "../lib/api";
import { AppChrome } from "../components/AppChrome";
import { SetupForm } from "../components/SetupForm";
import { AnalyticsRail } from "../components/AnalyticsRail";
import { LiveMonitor } from "../components/LiveMonitor";
import { CredentialsModal } from "../components/CredentialsModal";
import type { BotConfig } from "@charmonium/shared";

export default function Page() {
  useLiveData();
  const [showKey, setShowKey] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const setHealth = useApp((s) => s.setHealth);

  const refreshHealth = () => api.health().then(setHealth).catch(() => {});
  const connected = useApp((s) => s.health?.connected ?? false);
  const botRunning = useApp((s) => s.botRunning);

  const start = async () => {
    const s = useApp.getState();
    if (!s.market) return;
    setStartError(null);
    const config: BotConfig = {
      venue: s.venueKind || (s.health?.kind === "paper" ? "paper" : "ondo"),
      market: s.market,
      mode: s.mode,
      bias: s.bias,
      referenceMode: s.referenceMode ?? "mid",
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
    } catch (e) {
      setStartError((e as Error).message);
    }
  };

  return (
    <div className="min-h-screen">
      <AppChrome onManageKey={() => setShowKey(true)} />

      <main className="mx-auto max-w-[1400px] px-4 py-4">
        {botRunning ? (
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

"use client";

import { useState } from "react";
import { useLiveData } from "../lib/useLiveData";
import { useApp } from "../lib/store";
import { api } from "../lib/api";
import { TopBar } from "../components/TopBar";
import { SetupCard } from "../components/SetupCard";
import { SessionPanel } from "../components/SessionPanel";
import { LivePanel } from "../components/LivePanel";
import { ExecutionPanel } from "../components/ExecutionPanel";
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
  const select = useApp.getState; // read setup fields on demand at Start

  const start = async () => {
    const s = select();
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
    };
    try {
      await api.startBot(config);
      // The `started` WS event flips botRunning; refresh health as a fallback.
      void refreshHealth();
    } catch (e) {
      setStartError((e as Error).message);
    }
  };

  return (
    <div className="min-h-screen">
      <TopBar onManageKey={() => setShowKey(true)} />

      <main className="mx-auto grid max-w-6xl grid-cols-1 gap-6 px-5 py-8 lg:grid-cols-[1fr_360px]">
        {botRunning ? (
          <SessionPanel onStopped={refreshHealth} />
        ) : (
          <div>
            <SetupCard
              connected={connected}
              onStart={start}
              onNeedKey={() => setShowKey(true)}
            />
            {startError && (
              <p className="mt-3 rounded-lg border border-ask/40 bg-ask/10 px-3 py-2 text-2xs text-ask">
                {startError}
              </p>
            )}
          </div>
        )}
        <div className="flex flex-col gap-6">
          <LivePanel />
          <ExecutionPanel />
        </div>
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

"use client";

import { useApp } from "../lib/store";
import { APP_VERSION } from "../lib/version";
import { clsx } from "./clsx";

export type AppTab = "desk" | "history";

interface Props {
  onManageKey: () => void;
  tab: AppTab;
  onTab: (t: AppTab) => void;
}

export function AppChrome({ onManageKey, tab, onTab }: Props) {
  const health = useApp((s) => s.health);
  const streamUp = useApp((s) => s.streamUp);
  const botRunning = useApp((s) => s.botRunning);
  const connected = health?.connected ?? false;
  const kind = health?.kind ?? null;
  const env = health?.env;

  const venuePill =
    kind === "paper"
      ? { text: "Paper", cls: "bg-blue/15 text-blue" }
      : env === "production"
        ? { text: "Prod", cls: "bg-rose/15 text-rose" }
        : env === "sandbox"
          ? { text: "Sandbox", cls: "bg-mint/15 text-mint" }
          : null;

  return (
    <header className="sticky top-0 z-40 border-b border-line bg-charcoal/90 backdrop-blur-md">
      <div className="mx-auto flex max-w-[1400px] items-center justify-between px-4 py-2.5">
        <div className="flex items-center gap-3">
          <div className="flex h-6 w-6 items-center justify-center rounded border border-mint/40 bg-mint/10" aria-hidden>
            <span className="h-2 w-2 rounded-sm bg-mint" />
          </div>
          <div>
            <div className="text-sm font-semibold tracking-[0.08em] text-ink">CHARMONIUM</div>
            <div className="text-2xs tracking-[0.12em] text-ink-faint">
              <span className="uppercase tracking-[0.16em]">MM desk</span>
              {" · Version "}
              {APP_VERSION}
            </div>
          </div>
          <nav className="ml-4 flex items-center gap-0.5 rounded border border-line bg-charcoal-800/60 p-0.5">
            {(
              [
                ["desk", "Desk"],
                ["history", "History"],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => onTab(id)}
                className={clsx(
                  "rounded px-2.5 py-1 text-2xs font-semibold uppercase tracking-wider transition-colors",
                  tab === id
                    ? "bg-blue/20 text-blue"
                    : "text-ink-faint hover:text-ink-dim",
                )}
              >
                {label}
              </button>
            ))}
          </nav>
          {botRunning && (
            <span className="ml-1 flex items-center gap-1.5 rounded border border-mint/40 bg-mint/10 px-2 py-0.5 text-2xs font-semibold uppercase tracking-wider text-mint">
              <span className="relative flex h-1.5 w-1.5">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-mint/50" />
                <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-mint" />
              </span>
              Live
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          <span className="flex items-center gap-1.5 text-2xs text-ink-dim">
            <span className={clsx("h-1.5 w-1.5 rounded-full", streamUp ? "bg-mint" : "bg-ink-faint")} />
            {streamUp ? "ws" : "ws down"}
          </span>
          {venuePill && (
            <span className={clsx("rounded px-2 py-0.5 text-2xs font-medium uppercase tracking-wider", venuePill.cls)}>
              {venuePill.text}
            </span>
          )}
          <button
            onClick={onManageKey}
            className={clsx(
              "rounded border px-2.5 py-1 text-xs font-medium transition-colors",
              connected
                ? "border-line text-ink-dim hover:border-ink-faint hover:text-ink"
                : "border-blue/60 text-blue hover:bg-blue/10",
            )}
          >
            {connected ? "Account" : "Connect"}
          </button>
        </div>
      </div>
    </header>
  );
}

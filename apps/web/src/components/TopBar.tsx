"use client";

import { useApp } from "../lib/store";
import { clsx } from "./clsx";

interface Props {
  onManageKey: () => void;
}

export function TopBar({ onManageKey }: Props) {
  const health = useApp((s) => s.health);
  const streamUp = useApp((s) => s.streamUp);
  const connected = health?.connected ?? false;
  const kind = health?.kind ?? null;
  const env = health?.env;
  // The venue pill: paper is a distinct gold "simulated" state; live Ondo shows
  // its environment (sandbox cyan / production magenta).
  const pill =
    kind === "paper"
      ? { text: "Paper", cls: "bg-gold/15 text-gold" }
      : env === "production"
        ? { text: "Production", cls: "bg-ask/15 text-ask" }
        : env === "sandbox"
          ? { text: "Sandbox", cls: "bg-bid/15 text-bid" }
          : null;

  return (
    <header className="sticky top-0 z-40 border-b border-line bg-void/70 backdrop-blur-md">
      <div className="mx-auto flex max-w-6xl items-center justify-between px-5 py-3.5">
        <div className="flex items-center gap-3">
          {/* charmonium mark — bound cyan/magenta pair */}
          <div className="relative h-6 w-6" aria-hidden>
            <span className="absolute left-0 top-1 h-4 w-4 rounded-full bg-bid/70 blur-[1px]" />
            <span className="absolute right-0 top-1 h-4 w-4 rounded-full bg-ask/70 mix-blend-screen blur-[1px]" />
          </div>
          <div className="font-display text-lg font-bold tracking-tight text-ink">
            Charmonium
          </div>
          <span className="hidden text-2xs text-ink-faint sm:inline">
            two-sided volume · min CPM
          </span>
        </div>

        <div className="flex items-center gap-2.5">
          <Dot ok={streamUp} label={streamUp ? "server" : "server down"} />
          {pill && (
            <span
              className={clsx(
                "rounded-full px-2.5 py-1 text-2xs font-medium uppercase tracking-wider",
                pill.cls,
              )}
            >
              {pill.text}
            </span>
          )}
          <button
            onClick={onManageKey}
            className={clsx(
              "rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors",
              connected
                ? "border-line text-ink-dim hover:border-ink-faint hover:text-ink"
                : "border-gold/60 text-gold hover:bg-gold/10",
            )}
          >
            {connected ? "Connected" : "Connect"}
          </button>
        </div>
      </div>
    </header>
  );
}

function Dot({ ok, label }: { ok: boolean; label: string }) {
  return (
    <span className="flex items-center gap-1.5 text-2xs text-ink-dim">
      <span
        className={clsx(
          "h-1.5 w-1.5 rounded-full",
          ok ? "bg-bid shadow-glow-bid" : "bg-ink-faint",
        )}
      />
      {label}
    </span>
  );
}

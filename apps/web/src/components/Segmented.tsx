"use client";

import { clsx } from "./clsx";

interface Option<T extends string> {
  value: T;
  label: string;
  hint?: string;
  tone?: "bid" | "ask" | "neutral";
}

interface Props<T extends string> {
  options: Option<T>[];
  value: T;
  onChange: (v: T) => void;
  ariaLabel: string;
}

/**
 * Segmented control — the core Arbital selector for mode (3) and bias (3).
 * The active segment lights in its tone (cyan bid / magenta ask / gold neutral).
 */
export function Segmented<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
}: Props<T>) {
  return (
    <div
      role="radiogroup"
      aria-label={ariaLabel}
      className="grid gap-1.5"
      style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0,1fr))` }}
    >
      {options.map((o) => {
        const active = o.value === value;
        const toneRing =
          o.tone === "bid"
            ? "border-bid/70 shadow-glow-bid"
            : o.tone === "ask"
              ? "border-ask/70 shadow-glow-ask"
              : "border-gold/70 shadow-glow-gold";
        const toneText =
          o.tone === "bid"
            ? "text-bid"
            : o.tone === "ask"
              ? "text-ask"
              : "text-gold";
        return (
          <button
            key={o.value}
            role="radio"
            aria-checked={active}
            onClick={() => onChange(o.value)}
            className={clsx(
              "group rounded-lg border px-3 py-2.5 text-left transition-all duration-200",
              "focus:outline-none focus-visible:ring-2 focus-visible:ring-gold/60",
              active
                ? clsx("bg-void-700", toneRing)
                : "border-line bg-void-800 hover:border-ink-faint hover:bg-void-700",
            )}
          >
            <div
              className={clsx(
                "font-display text-sm font-semibold tracking-wide",
                active ? toneText : "text-ink",
              )}
            >
              {o.label}
            </div>
            {o.hint && (
              <div className="mt-0.5 text-2xs text-ink-dim">{o.hint}</div>
            )}
          </button>
        );
      })}
    </div>
  );
}

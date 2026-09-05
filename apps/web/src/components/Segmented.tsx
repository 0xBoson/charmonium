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
      className="grid gap-1"
      style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0,1fr))` }}
    >
      {options.map((o) => {
        const active = o.value === value;
        const toneRing =
          o.tone === "bid"
            ? "border-mint/70 shadow-glow-mint"
            : o.tone === "ask"
              ? "border-rose/70 shadow-glow-rose"
              : "border-blue/70 shadow-glow-blue";
        const toneText =
          o.tone === "bid"
            ? "text-mint"
            : o.tone === "ask"
              ? "text-rose"
              : "text-blue";
        return (
          <button
            key={o.value}
            role="radio"
            aria-checked={active}
            onClick={() => onChange(o.value)}
            className={clsx(
              "rounded border px-2.5 py-2 text-left transition-all duration-150",
              "focus:outline-none focus-visible:ring-1 focus-visible:ring-blue/50",
              active
                ? clsx("bg-charcoal-700", toneRing)
                : "border-line bg-charcoal-800 hover:border-ink-faint",
            )}
          >
            <div
              className={clsx(
                "text-xs font-semibold tracking-wide",
                active ? toneText : "text-ink",
              )}
            >
              {o.label}
            </div>
            {o.hint && (
              <div className="mt-0.5 text-2xs text-ink-faint">{o.hint}</div>
            )}
          </button>
        );
      })}
    </div>
  );
}

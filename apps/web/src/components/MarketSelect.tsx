"use client";

import { useMemo, useRef, useState, useEffect } from "react";
import type { Market } from "@charmonium/shared";
import { clsx } from "./clsx";

interface Props {
  markets: Market[];
  value?: string;
  onChange: (symbol: string) => void;
}

export function MarketSelect({ markets, value, onChange }: Props) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const wrap = useRef<HTMLDivElement>(null);
  const selected = markets.find((m) => m.symbol === value);

  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const list = needle
      ? markets.filter(
          (m) =>
            m.symbol.toLowerCase().includes(needle) ||
            (m.displayName?.toLowerCase().includes(needle) ?? false),
        )
      : markets;
    return list.slice(0, 60);
  }, [markets, q]);

  useEffect(() => {
    const onDoc = (e: MouseEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, []);

  return (
    <div ref={wrap} className="relative">
      <button
        onClick={() => setOpen((v) => !v)}
        className={clsx(
          "flex w-full items-center justify-between rounded border border-line bg-charcoal-800 px-3 py-2.5 text-left",
          "transition-colors hover:border-ink-faint focus:outline-none focus-visible:ring-1 focus-visible:ring-blue/50",
        )}
      >
        <span className="flex items-baseline gap-2">
          <span className="font-mono text-sm font-semibold text-ink">
            {selected ? selected.symbol.replace("-USD.P", "") : "Select pair"}
          </span>
          {selected && (
            <span className="text-2xs text-ink-dim">{selected.displayName}</span>
          )}
        </span>
        <span className="text-ink-faint">▾</span>
      </button>

      {open && (
        <div className="absolute z-30 mt-1 w-full animate-rise overflow-hidden rounded border border-line bg-charcoal-800 shadow-panel">
          <input
            autoFocus
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search…"
            className="w-full border-b border-line bg-charcoal-700 px-3 py-2 text-sm text-ink placeholder:text-ink-faint focus:outline-none"
          />
          <ul className="max-h-64 overflow-y-auto py-1">
            {filtered.map((m) => {
              const bare = m.symbol.replace("-USD.P", "");
              const isSel = m.symbol === value;
              return (
                <li key={m.symbol}>
                  <button
                    onClick={() => {
                      onChange(m.symbol);
                      setOpen(false);
                      setQ("");
                    }}
                    className={clsx(
                      "flex w-full items-center justify-between px-3 py-1.5 text-left",
                      isSel ? "bg-charcoal-600" : "hover:bg-charcoal-700",
                    )}
                  >
                    <span className="flex items-baseline gap-2">
                      <span className="font-mono text-sm text-ink">{bare}</span>
                      <span className="text-2xs text-ink-dim">{m.displayName}</span>
                    </span>
                    <span className="text-2xs text-ink-faint tnum">{m.maxLeverage}×</span>
                  </button>
                </li>
              );
            })}
            {filtered.length === 0 && (
              <li className="px-3 py-5 text-center text-xs text-ink-faint">No match.</li>
            )}
          </ul>
        </div>
      )}
    </div>
  );
}

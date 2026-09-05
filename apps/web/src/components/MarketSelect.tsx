"use client";

import { useMemo, useRef, useState, useEffect } from "react";
import type { Market } from "@charmonium/shared";
import { clsx } from "./clsx";

interface Props {
  markets: Market[];
  value?: string;
  onChange: (symbol: string) => void;
}

/** Searchable market picker populated from live venue markets. */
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
          "flex w-full items-center justify-between rounded-lg border border-line bg-void-800 px-3.5 py-3 text-left",
          "transition-colors hover:border-ink-faint focus:outline-none focus-visible:ring-2 focus-visible:ring-gold/60",
        )}
      >
        <span className="flex items-baseline gap-2.5">
          <span className="font-display text-base font-semibold text-ink">
            {selected ? selected.symbol.replace("-USD.P", "") : "Select market"}
          </span>
          {selected && (
            <span className="text-2xs text-ink-dim">{selected.displayName}</span>
          )}
        </span>
        <span className="text-ink-faint">▾</span>
      </button>

      {open && (
        <div className="absolute z-30 mt-2 w-full animate-rise overflow-hidden rounded-lg border border-line bg-void-800 shadow-panel">
          <input
            autoFocus
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search ticker or name…"
            className="w-full border-b border-line bg-void-700 px-3.5 py-2.5 text-sm text-ink placeholder:text-ink-faint focus:outline-none"
          />
          <ul className="max-h-72 overflow-y-auto py-1">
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
                      "flex w-full items-center justify-between px-3.5 py-2 text-left transition-colors",
                      isSel ? "bg-void-600" : "hover:bg-void-700",
                    )}
                  >
                    <span className="flex items-baseline gap-2.5">
                      <span className="font-mono text-sm font-semibold text-ink">
                        {bare}
                      </span>
                      <span className="text-2xs text-ink-dim">
                        {m.displayName}
                      </span>
                    </span>
                    <span className="flex items-center gap-2">
                      {m.isClosed && (
                        <span className="rounded bg-void-600 px-1.5 py-0.5 text-2xs text-ink-faint">
                          closed
                        </span>
                      )}
                      <span className="text-2xs text-ink-faint tnum">
                        {m.maxLeverage}× max
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
            {filtered.length === 0 && (
              <li className="px-3.5 py-6 text-center text-sm text-ink-faint">
                No markets match “{q}”.
              </li>
            )}
          </ul>
        </div>
      )}
    </div>
  );
}

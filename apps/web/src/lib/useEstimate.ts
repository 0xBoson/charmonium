"use client";

import { useEffect, useRef, useState } from "react";
import type { EstimateOutput, Market } from "@charmonium/shared";
import { api } from "./api";
import { useApp } from "./store";

interface EstState {
  data?: EstimateOutput;
  loading: boolean;
  error?: string;
}

/**
 * Debounced live volume/CPM estimate. Recomputes whenever the setup inputs
 * change — this is the Arbital "enter capital → see expected volume" moment.
 * Fees come from the selected market's live metadata.
 */
export function useEstimate(market: Market | undefined): EstState {
  const mode = useApp((s) => s.mode);
  const capital = useApp((s) => s.capital);
  const leverage = useApp((s) => s.leverage);
  const durationHours = useApp((s) => s.durationHours);

  const [state, setState] = useState<EstState>({ loading: false });
  const seq = useRef(0);

  useEffect(() => {
    if (!market || capital <= 0 || leverage <= 0) {
      setState({ loading: false });
      return;
    }
    const id = ++seq.current;
    setState((s) => ({ ...s, loading: true, error: undefined }));

    const t = setTimeout(() => {
      api
        .estimate({
          capital,
          leverage,
          mode,
          makerFeeBps: market.makerFeeBps,
          takerFeeBps: market.takerFeeBps,
          durationHours,
        })
        .then((data) => {
          if (id === seq.current) setState({ data, loading: false });
        })
        .catch((e) => {
          if (id === seq.current)
            setState({ loading: false, error: (e as Error).message });
        });
    }, 220);

    return () => clearTimeout(t);
  }, [market, mode, capital, leverage, durationHours]);

  return state;
}

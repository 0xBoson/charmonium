/**
 * Per-market max leverage caps.
 *
 * NOTE: max leverage is NOT exposed in the live REST OpenAPI spec (verified
 * 2026-08-03). These values come from the Ondo Perps docs "Markets" page and
 * must be re-verified on the live sandbox (the /v1/perps/leverage setter will
 * reject an out-of-range value, which is our runtime source of truth).
 *
 * Default fallback is 10x for any market not listed.
 */
export const ONDO_LEVERAGE_CAPS: Record<string, number> = {
  // Equities
  "AAPL-USD.P": 20,
  "AMD-USD.P": 10,
  "AMZN-USD.P": 10,
  "COIN-USD.P": 10,
  "CRCL-USD.P": 10,
  "GOOGL-USD.P": 10,
  "HOOD-USD.P": 10,
  "INTC-USD.P": 10,
  "META-USD.P": 10,
  "MRVL-USD.P": 10,
  "MSFT-USD.P": 10,
  "MSTR-USD.P": 10,
  "MU-USD.P": 10,
  "NFLX-USD.P": 10,
  "NVDA-USD.P": 10,
  "ORCL-USD.P": 10,
  "PLTR-USD.P": 10,
  "SPCX-USD.P": 10,
  "TSLA-USD.P": 10,
  // Indices
  "US500-USD.P": 20,
  "US100-USD.P": 20,
  // Commodities
  "XAU-USD.P": 20,
  "XAG-USD.P": 20,
  "WTI-USD.P": 20,
  "BRENT-USD.P": 15,
  // ETFs
  "DRAM-USD.P": 10,
  "EWY-USD.P": 10,
};

export const ONDO_DEFAULT_LEVERAGE_CAP = 10;

export function leverageCapFor(market: string): number {
  return ONDO_LEVERAGE_CAPS[market] ?? ONDO_DEFAULT_LEVERAGE_CAP;
}

/** Global per-market position cap in USD (from docs). */
export const ONDO_MAX_POSITION_USD = 1_000_000;

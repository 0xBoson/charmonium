/** Display helpers — all numeric UI uses tabular figures. */

export function fmtUsd(n: number, opts?: { compact?: boolean }): string {
  if (!Number.isFinite(n)) return "—";
  if (opts?.compact) return `$${compact(n)}`;
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 2,
  }).format(n);
}

/**
 * Deterministic compact notation (1_500 → "1.5K", 2_300_000 → "2.3M").
 * Hand-rolled rather than Intl `notation: "compact"` because that formatter
 * differs between the Node SSR runtime and the browser, causing hydration
 * mismatches (e.g. "$1.00K" vs "$1K").
 */
function compact(n: number): string {
  const abs = Math.abs(n);
  const sign = n < 0 ? "-" : "";
  const unit =
    abs >= 1e9
      ? ["B", 1e9]
      : abs >= 1e6
        ? ["M", 1e6]
        : abs >= 1e3
          ? ["K", 1e3]
          : ["", 1];
  const [suffix, div] = unit as [string, number];
  const scaled = abs / div;
  // One decimal, but drop a trailing .0
  const str = scaled >= 100 || suffix === "" ? String(Math.round(scaled)) : trim1(scaled);
  return `${sign}${str}${suffix}`;
}

function trim1(n: number): string {
  const s = n.toFixed(1);
  return s.endsWith(".0") ? s.slice(0, -2) : s;
}

export function fmtNum(n: number, digits = 2): string {
  if (!Number.isFinite(n)) return "—";
  return new Intl.NumberFormat("en-US", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(n);
}

/** CPM is dollars per $1M of volume. */
export function fmtCpm(n: number): string {
  if (!Number.isFinite(n)) return "—";
  return `$${fmtNum(n, 0)}`;
}

export function fmtX(n: number, digits = 1): string {
  if (!Number.isFinite(n)) return "—";
  return `${fmtNum(n, digits)}×`;
}

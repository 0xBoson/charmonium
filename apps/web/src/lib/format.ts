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

function compact(n: number): string {
  const abs = Math.abs(n);
  const sign = n < 0 ? "-" : "";
  const unit =
    abs >= 1e9
      ? (["B", 1e9] as const)
      : abs >= 1e6
        ? (["M", 1e6] as const)
        : abs >= 1e3
          ? (["K", 1e3] as const)
          : (["", 1] as const);
  const [suffix, div] = unit;
  const scaled = abs / div;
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

/** CPM is dollars per $1M of volume. Always use this for fee/all-in CPM. */
export function fmtCpm(n: number): string {
  if (!Number.isFinite(n)) return "—";
  return `$${fmtNum(n, 0)}`;
}

export function fmtX(n: number, digits = 1): string {
  if (!Number.isFinite(n)) return "—";
  return `${fmtNum(n, digits)}×`;
}

export function fmtPct(n: number, digits = 1): string {
  if (!Number.isFinite(n)) return "—";
  return `${fmtNum(n, digits)}%`;
}

export function fmtSignedUsd(n: number): string {
  if (!Number.isFinite(n)) return "—";
  const body = new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 2,
  }).format(Math.abs(n));
  if (n > 0) return `+${body}`;
  if (n < 0) return `-${body}`;
  return body;
}

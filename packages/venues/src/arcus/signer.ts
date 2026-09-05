import { createHash } from "node:crypto";
import * as ed from "@noble/ed25519";

/** Wire @noble/ed25519 sync hashing to Node crypto (required for sync sign/getPublicKey). */
ed.hashes.sha512 = (...msgs: Uint8Array[]): Uint8Array => {
  const h = createHash("sha512");
  for (const m of msgs) h.update(m);
  return new Uint8Array(h.digest());
};

export const OP_PLACE = 1;
export const OP_CANCEL = 2;
export const OP_MODIFY = 3;

export const SIDE_BUY = 0;
export const SIDE_SELL = 1;

export const TIF_GTT = 0;
export const TIF_FOK = 1;
export const TIF_IOC = 2;
export const TIF_ALO = 3;

const enc = new TextEncoder();

export function hexToBytes(hex: string): Uint8Array {
  const h = hex.startsWith("0x") || hex.startsWith("0X") ? hex.slice(2) : hex;
  if (h.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(h)) {
    throw new Error(`invalid hex: expected even-length hex, got length ${h.length}`);
  }
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function bytesToHex(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("hex");
}

/** Derive Ed25519 public key hex (64 chars) from a 32-byte private seed hex. */
export function deriveApiKey(signingKeyHex: string): string {
  const seed = hexToBytes(signingKeyHex);
  if (seed.length !== 32) {
    throw new Error(`signing key must be 32 bytes (64 hex chars), got ${seed.length}`);
  }
  return bytesToHex(ed.getPublicKey(seed));
}

export function nowNs(override?: number | bigint): bigint {
  if (override !== undefined) return BigInt(override);
  return BigInt(Date.now()) * 1_000_000n;
}

export function nowUs(): bigint {
  return BigInt(Date.now()) * 1_000n;
}

/** goodTilTime in epoch microseconds, ~40 days ahead (must be ≥ ~1 month). */
export function defaultGoodTilTimeUs(nowMs = Date.now()): string {
  return String(BigInt(nowMs) * 1_000n + 40n * 86_400n * 1_000_000n);
}

/**
 * Exact decimal → integer ticks/quantums.
 * price/tickSize and size/stepSize must divide with no remainder.
 */
export function toInt(value: string | number, unit: string): number {
  const n = divideExact(String(value), unit);
  if (!Number.isSafeInteger(n)) {
    throw new Error(`toInt overflow: ${value} / ${unit} = ${n}`);
  }
  return n;
}

function divideExact(value: string, unit: string): number {
  // Use integer arithmetic via scaled BigInt to avoid float noise.
  const [vNum, vDen] = toFraction(value);
  const [uNum, uDen] = toFraction(unit);
  // value/unit = (vNum/vDen) / (uNum/uDen) = (vNum * uDen) / (vDen * uNum)
  const num = vNum * uDen;
  const den = vDen * uNum;
  if (den === 0n) throw new Error(`invalid unit: ${unit}`);
  if (num % den !== 0n) {
    throw new Error(`${value} is not a multiple of ${unit}`);
  }
  return Number(num / den);
}

function toFraction(s: string): [bigint, bigint] {
  const t = s.trim();
  if (!t || t === ".") throw new Error(`invalid decimal: ${s}`);
  const neg = t.startsWith("-");
  const raw = neg ? t.slice(1) : t;
  const [whole, frac = ""] = raw.split(".");
  const digits = (whole || "0") + frac;
  const den = 10n ** BigInt(frac.length);
  const num = BigInt(digits || "0");
  return [neg ? -num : num, den];
}

/** Canonical JSON: sorted keys, no whitespace, recursive. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

function sortKeys(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(sortKeys);
  const obj = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(obj).sort()) {
    const v = obj[k];
    if (v === undefined) continue;
    out[k] = sortKeys(v);
  }
  return out;
}

export function signBytes(message: Uint8Array | string, signingKeyHex: string): string {
  const seed = hexToBytes(signingKeyHex);
  if (seed.length !== 32) {
    throw new Error(`signing key must be 32 bytes, got ${seed.length}`);
  }
  const msg = typeof message === "string" ? enc.encode(message) : message;
  return bytesToHex(ed.sign(msg, seed));
}

export interface PlacePayloadInput {
  address: string;
  accountIndex: number;
  clientId?: string;
  ct: bigint | number | string;
  goodTilTimeUs: bigint | number | string; // µs → signed as ns (*1000)
  marketId: number;
  priceTicks: number;
  qtyQuantums: number;
  reduceOnly?: boolean;
  side: "buy" | "sell" | 0 | 1;
  tif: 0 | 1 | 2 | 3; // GTT FOK IOC ALO
}

/** Build Scheme 1 placeOrder canonical payload string (keys alphabetical, no whitespace). */
export function buildPlacePayload(input: PlacePayloadInput): string {
  const ad = input.address.toLowerCase();
  const ct = BigInt(input.ct);
  const g = BigInt(input.goodTilTimeUs) * 1000n; // µs → ns
  const s = input.side === "buy" || input.side === 0 ? SIDE_BUY : SIDE_SELL;
  const r = input.reduceOnly ? 1 : 0;
  const parts: string[] = [
    `"ad":"${ad}"`,
    `"ai":${input.accountIndex}`,
  ];
  if (input.clientId) {
    parts.push(`"c":${JSON.stringify(input.clientId)}`);
  }
  parts.push(
    `"ct":${ct}`,
    `"g":${g}`,
    `"m":${input.marketId}`,
    `"op":${OP_PLACE}`,
    `"p":${input.priceTicks}`,
    `"q":${input.qtyQuantums}`,
    `"r":${r}`,
    `"s":${s}`,
    `"t":${input.tif}`,
    `"v":1`,
  );
  return `{${parts.join(",")}}`;
}

export interface CancelPayloadInput {
  address: string;
  accountIndex: number;
  clientId?: string;
  ct: bigint | number | string;
  orderId?: string;
  marketId: number;
}

export function buildCancelPayload(input: CancelPayloadInput): string {
  const ad = input.address.toLowerCase();
  const ct = BigInt(input.ct);
  const parts: string[] = [
    `"ad":"${ad}"`,
    `"ai":${input.accountIndex}`,
  ];
  if (input.clientId) {
    parts.push(`"c":${JSON.stringify(input.clientId)}`);
  }
  parts.push(`"ct":${ct}`);
  if (input.orderId) {
    parts.push(`"id":${JSON.stringify(input.orderId)}`);
  }
  parts.push(`"m":${input.marketId}`, `"op":${OP_CANCEL}`, `"v":1`);
  return `{${parts.join(",")}}`;
}

/** Scheme 1: sign typed canonical payload bytes directly (no prefix). */
export function signScheme1(canonicalPayload: string, signingKeyHex: string): string {
  return signBytes(canonicalPayload, signingKeyHex);
}

/**
 * Scheme 2: ed25519(timestamp + action + canonical_json(body))
 * action = camelCase path segment (e.g. cancelAllOrders, scheduleCancel).
 */
export function signScheme2(
  timestampNs: string | bigint | number,
  action: string,
  body: unknown,
  signingKeyHex: string,
): string {
  const ts = String(timestampNs);
  const msg = ts + action + canonicalJson(body);
  return signBytes(msg, signingKeyHex);
}

export function authHeaders(opts: {
  apiKey: string;
  timestampNs: string | bigint | number;
  signature: string;
}): Record<string, string> {
  return {
    "X-API-Key": opts.apiKey,
    "X-Timestamp": String(opts.timestampNs),
    "X-Signature": opts.signature,
  };
}

/** Snap a human price/size down (or to nearest exact multiple) onto the increment. */
export function snapToIncrement(value: string | number, increment: string, mode: "floor" | "round" = "round"): string {
  const [vNum, vDen] = toFraction(String(value));
  const [iNum, iDen] = toFraction(increment);
  // value / increment in integer math
  const scaled = vNum * iDen;
  const unit = vDen * iNum;
  let q = scaled / unit;
  const rem = scaled % unit;
  if (mode === "round" && rem * 2n >= unit) q += 1n;
  // q * increment
  const outNum = q * iNum;
  const outDen = iDen;
  return formatDecimal(outNum, outDen);
}

function formatDecimal(num: bigint, den: bigint): string {
  if (den === 1n) return num.toString();
  const neg = num < 0n;
  const n = neg ? -num : num;
  const whole = n / den;
  let frac = (n % den).toString().padStart(den.toString().length - 1, "0");
  // den is power of 10
  const places = (() => {
    let d = den;
    let p = 0;
    while (d > 1n) {
      d /= 10n;
      p++;
    }
    return p;
  })();
  frac = (n % den).toString().padStart(places, "0").replace(/0+$/, "");
  const body = frac ? `${whole}.${frac}` : whole.toString();
  return neg ? `-${body}` : body;
}

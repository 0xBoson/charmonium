import {
  authHeaders,
  deriveApiKey,
  nowNs,
  signScheme1,
  signScheme2,
  buildPlacePayload,
  buildCancelPayload,
  TIF_ALO,
  TIF_GTT,
  TIF_IOC,
  TIF_FOK,
  type PlacePayloadInput,
} from "./signer.ts";
import type { ArcusCredentials, ArcusNetwork } from "./types.ts";

export const ARCUS_BASE_URLS: Record<ArcusNetwork, string> = {
  mainnet: "https://api.arcus.xyz",
  testnet: "https://api.testnet.arcus.xyz",
};

export const ARCUS_WS_URLS: Record<ArcusNetwork, string> = {
  mainnet: "wss://api.arcus.xyz/v1/ws",
  testnet: "wss://api.testnet.arcus.xyz/v1/ws",
};

export class ArcusApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly body?: unknown,
  ) {
    super(message);
    this.name = "ArcusApiError";
  }
}

export interface ArcusRestOptions {
  network: ArcusNetwork;
  credentials?: ArcusCredentials;
  fetchImpl?: typeof fetch;
  maxRetries?: number;
}

export class ArcusRestClient {
  readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly maxRetries: number;
  private readonly creds?: ArcusCredentials;
  readonly apiKey?: string;

  constructor(private readonly opts: ArcusRestOptions) {
    this.baseUrl = ARCUS_BASE_URLS[opts.network];
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.maxRetries = opts.maxRetries ?? 4;
    this.creds = opts.credentials;
    if (opts.credentials) {
      this.apiKey = opts.credentials.apiKey ?? deriveApiKey(opts.credentials.signingKey);
      if (opts.credentials.apiKey && opts.credentials.apiKey !== this.apiKey) {
        throw new Error(
          "pasted API Key does not match public key derived from Signing Key",
        );
      }
    }
  }

  get address(): string {
    return this.creds?.address ?? "";
  }

  get accountIndex(): number {
    return this.creds?.accountIndex ?? 0;
  }

  get<T>(
    path: string,
    query?: Record<string, string | number | undefined>,
  ): Promise<T> {
    return this.request<T>("GET", path, undefined, query, false);
  }

  /** Public or address-scoped read (no signature). Optionally attach X-API-Key. */
  async getPublic<T>(
    path: string,
    query?: Record<string, string | number | undefined>,
  ): Promise<T> {
    return this.request<T>("GET", path, undefined, query, false);
  }

  postSignedScheme1<T>(
    path: string,
    body: unknown,
    canonicalPayload: string,
    query?: Record<string, string | number | undefined>,
  ): Promise<T> {
    if (!this.creds || !this.apiKey) throw new Error("credentials required");
    const ts = canonicalPayload.includes('"ct":')
      ? extractCt(canonicalPayload)
      : String(nowNs());
    const sig = signScheme1(canonicalPayload, this.creds.signingKey);
    return this.request<T>("POST", path, body, query, true, {
      timestampNs: ts,
      signature: sig,
    });
  }

  postSignedScheme2<T>(
    path: string,
    action: string,
    body: unknown,
    query?: Record<string, string | number | undefined>,
  ): Promise<T> {
    if (!this.creds || !this.apiKey) throw new Error("credentials required");
    const ts = String(nowNs());
    const sig = signScheme2(ts, action, body, this.creds.signingKey);
    return this.request<T>("POST", path, body, query, true, {
      timestampNs: ts,
      signature: sig,
    });
  }

  /** Batch place: each order Scheme 1 signed; shared timestamp; X-Signature = any element sig. */
  postBatchPlace<T>(
    orders: Array<{ body: Record<string, unknown>; payload: string; signature: string }>,
    sharedTs: string,
  ): Promise<T> {
    if (!this.creds || !this.apiKey) throw new Error("credentials required");
    const body = {
      orders: orders.map((o) => ({ ...o.body, signature: o.signature })),
    };
    return this.request<T>(
      "POST",
      "/v1/batchPlaceOrders",
      body,
      { address: this.address },
      true,
      { timestampNs: sharedTs, signature: orders[0]!.signature },
    );
  }

  postBatchCancel<T>(
    cancels: Array<{ body: Record<string, unknown>; payload: string; signature: string }>,
    sharedTs: string,
  ): Promise<T> {
    if (!this.creds || !this.apiKey) throw new Error("credentials required");
    const body = {
      cancels: cancels.map((c) => ({ ...c.body, signature: c.signature })),
    };
    return this.request<T>(
      "POST",
      "/v1/batchCancelOrders",
      body,
      { address: this.address },
      true,
      { timestampNs: sharedTs, signature: cancels[0]!.signature },
    );
  }

  private buildPath(
    path: string,
    query?: Record<string, string | number | undefined>,
  ): string {
    if (!query) return path;
    const qs = Object.entries(query)
      .filter(([, v]) => v !== undefined && v !== "")
      .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
      .join("&");
    return qs ? `${path}?${qs}` : path;
  }

  private async request<T>(
    method: string,
    path: string,
    body?: unknown,
    query?: Record<string, string | number | undefined>,
    signed = false,
    auth?: { timestampNs: string; signature: string },
  ): Promise<T> {
    const requestPath = this.buildPath(path, query);
    const bodyStr = body === undefined ? "" : JSON.stringify(body);
    const url = this.baseUrl + requestPath;
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (this.apiKey) headers["X-API-Key"] = this.apiKey;
    if (signed && auth && this.apiKey) {
      Object.assign(
        headers,
        authHeaders({
          apiKey: this.apiKey,
          timestampNs: auth.timestampNs,
          signature: auth.signature,
        }),
      );
    }

    let lastErr: unknown;
    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      try {
        const res = await this.fetchImpl(url, {
          method,
          headers,
          body: bodyStr === "" ? undefined : bodyStr,
        });
        if (res.status === 429 || res.status >= 500) {
          if (attempt < this.maxRetries) {
            await sleep(backoff(attempt, res.headers.get("retry-after")));
            continue;
          }
        }
        const text = await res.text();
        const json = text ? JSON.parse(text) : {};
        if (!res.ok && res.status !== 202) {
          const msg =
            (json as { error?: string }).error ||
            (json as { message?: string }).message ||
            `HTTP ${res.status}`;
          throw new ArcusApiError(msg, res.status, json);
        }
        return json as T;
      } catch (err) {
        lastErr = err;
        if (err instanceof ArcusApiError) throw err;
        if (attempt < this.maxRetries) {
          await sleep(backoff(attempt, null));
          continue;
        }
      }
    }
    throw lastErr instanceof Error
      ? lastErr
      : new Error(`Arcus request failed: ${method} ${path}`);
  }
}

function extractCt(payload: string): string {
  const m = /"ct":(\d+)/.exec(payload);
  if (!m) throw new Error("canonical payload missing ct");
  return m[1]!;
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function backoff(attempt: number, retryAfter: string | null): number {
  if (retryAfter) {
    const secs = Number(retryAfter);
    if (!Number.isNaN(secs)) return secs * 1000;
  }
  return Math.min(1000 * 2 ** attempt, 8000) + Math.random() * 250;
}

/**
 * Map OrderReq to Arcus TIF.
 * postOnly → ALO (normal quoting).
 * Flatten path: postOnly=false + IOC/FOK → aggressive reduce-only exit.
 */
export function tifForOrder(postOnly: boolean | undefined, timeInForce?: string): {
  tifEnum: 0 | 1 | 2 | 3;
  tifName: "GTT" | "FOK" | "IOC" | "ALO";
} {
  if (postOnly) return { tifEnum: TIF_ALO, tifName: "ALO" };
  const tif = (timeInForce ?? "").toUpperCase();
  if (tif === "IOC") return { tifEnum: TIF_IOC, tifName: "IOC" };
  if (tif === "FOK") return { tifEnum: TIF_FOK, tifName: "FOK" };
  return { tifEnum: TIF_GTT, tifName: "GTT" };
}

export type { PlacePayloadInput };

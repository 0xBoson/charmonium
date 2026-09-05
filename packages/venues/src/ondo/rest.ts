import {
  buildAuthHeaders,
  ONDO_HEADERS,
  type AuthHeaderNames,
} from "./signer.ts";
import type { VenueCredentials, VenueEnv } from "../venue.ts";

export const ONDO_BASE_URLS: Record<VenueEnv, string> = {
  sandbox: "https://api.ondoperps-sandbox.xyz",
  production: "https://api.ondoperps.xyz",
};

export const ONDO_WS_URLS: Record<VenueEnv, string> = {
  sandbox: "wss://api.ondoperps-sandbox.xyz/ws",
  production: "wss://api.ondoperps.xyz/ws",
};

/** Ondo response envelope — every REST response wraps payload under `result`. */
export interface OndoEnvelope<T> {
  success: boolean;
  result?: T;
  error?: string;
  error_code?: string;
  deprecated?: string;
}

export class OndoApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly errorCode?: string,
  ) {
    super(message);
    this.name = "OndoApiError";
  }
}

export interface RestClientOptions {
  env: VenueEnv;
  credentials?: VenueCredentials; // omit for public-only endpoints
  headerNames?: AuthHeaderNames;
  maxRetries?: number; // default 4
  fetchImpl?: typeof fetch; // injectable for tests
}

/**
 * Thin authenticated REST client for Ondo Perps.
 *
 * - Signs private requests with HMAC (see signer.ts).
 * - Adaptive backoff on 429 (ambiguity #4: numeric limits undocumented) and 5xx,
 *   honoring Retry-After when present, else exponential with jitter.
 * - Unwraps the { success, result } envelope; throws OndoApiError on failure.
 */
export class OndoRestClient {
  private readonly baseUrl: string;
  private readonly headerNames: AuthHeaderNames;
  private readonly maxRetries: number;
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly opts: RestClientOptions) {
    this.baseUrl = ONDO_BASE_URLS[opts.env];
    this.headerNames = opts.headerNames ?? ONDO_HEADERS;
    this.maxRetries = opts.maxRetries ?? 4;
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }

  get<T>(path: string, query?: Record<string, string | number | undefined>): Promise<T> {
    return this.request<T>("GET", path, undefined, query);
  }

  post<T>(path: string, body?: unknown): Promise<T> {
    return this.request<T>("POST", path, body);
  }

  delete<T>(path: string, body?: unknown, query?: Record<string, string | number | undefined>): Promise<T> {
    return this.request<T>("DELETE", path, body, query);
  }

  private buildPath(path: string, query?: Record<string, string | number | undefined>): string {
    if (!query) return path;
    const qs = Object.entries(query)
      .filter(([, v]) => v !== undefined)
      .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
      .join("&");
    return qs ? `${path}?${qs}` : path;
  }

  private async request<T>(
    method: string,
    path: string,
    body?: unknown,
    query?: Record<string, string | number | undefined>,
  ): Promise<T> {
    const requestPath = this.buildPath(path, query);
    const bodyStr = body === undefined ? "" : JSON.stringify(body);
    const url = this.baseUrl + requestPath;

    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (this.opts.credentials) {
      Object.assign(
        headers,
        buildAuthHeaders(
          this.opts.credentials.apiKeyId,
          this.opts.credentials.apiSecret,
          method,
          requestPath,
          bodyStr,
          this.headerNames,
        ),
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
          const delay = this.backoffDelay(attempt, res.headers.get("retry-after"));
          if (attempt < this.maxRetries) {
            await sleep(delay);
            continue;
          }
        }

        const text = await res.text();
        const json = text ? (JSON.parse(text) as OndoEnvelope<T>) : ({ success: res.ok } as OndoEnvelope<T>);

        if (!res.ok || json.success === false) {
          throw new OndoApiError(
            json.error || `HTTP ${res.status}`,
            res.status,
            json.error_code,
          );
        }
        return json.result as T;
      } catch (err) {
        lastErr = err;
        // Network errors: retry with backoff; API errors: rethrow immediately.
        if (err instanceof OndoApiError) throw err;
        if (attempt < this.maxRetries) {
          await sleep(this.backoffDelay(attempt, null));
          continue;
        }
      }
    }
    throw lastErr instanceof Error
      ? lastErr
      : new Error(`Ondo request failed: ${method} ${path}`);
  }

  private backoffDelay(attempt: number, retryAfter: string | null): number {
    if (retryAfter) {
      const secs = Number(retryAfter);
      if (!Number.isNaN(secs)) return secs * 1000;
    }
    const base = Math.min(1000 * 2 ** attempt, 8000);
    return base + Math.random() * 250; // jitter
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

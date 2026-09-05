import { createHmac } from "node:crypto";

/**
 * Ondo Perps request signing (HMAC-SHA256).
 *
 * From the prose docs:
 *   sign = hex( HMAC_SHA256(secret, timestamp_ms + METHOD + requestPath + body) )
 * where:
 *   - timestamp_ms: current unix ms as a string (must be within 30s of server)
 *   - METHOD: uppercase HTTP verb ("GET", "POST", "DELETE")
 *   - requestPath: path INCLUDING the query string (e.g. "/v1/perps/orders?market=AAPL-USD.P")
 *   - body: raw JSON request body string ("" for GET/DELETE with no body)
 *
 * AMBIGUITY #1 (see docs/ondo-api-findings.md): the OpenAPI security scheme names
 * the key header `X-API-KEY-ID`, while the prose how-to uses `ONDO-KEY-ID` +
 * `ONDO-TIMESTAMP` + `ONDO-SIGN`. We keep the header names in one place so the
 * verify script can flip them once the live sandbox tells us the truth.
 */

export interface AuthHeaderNames {
  keyId: string;
  timestamp: string;
  sign: string;
}

export const ONDO_HEADERS: AuthHeaderNames = {
  keyId: "ONDO-KEY-ID",
  timestamp: "ONDO-TIMESTAMP",
  sign: "ONDO-SIGN",
};

/** Alternative header set to try if the ONDO-* set is rejected by sandbox. */
export const ONDO_HEADERS_ALT: AuthHeaderNames = {
  keyId: "X-API-KEY-ID",
  timestamp: "X-API-TIMESTAMP",
  sign: "X-API-SIGN",
};

export interface SignedRequest {
  headers: Record<string, string>;
  timestamp: string;
}

/**
 * Produce the HMAC signature for a REST request.
 * @param secret   the API secret (ondoApiSecret_...)
 * @param method   HTTP verb
 * @param requestPath path including query string, starting with "/"
 * @param body     raw body string ("" if none)
 * @param timestampMs override for deterministic testing
 */
export function signRest(
  secret: string,
  method: string,
  requestPath: string,
  body: string,
  timestampMs?: number,
): { signature: string; timestamp: string } {
  const ts = String(timestampMs ?? Date.now());
  const prehash = ts + method.toUpperCase() + requestPath + body;
  const signature = createHmac("sha256", secret).update(prehash).digest("hex");
  return { signature, timestamp: ts };
}

/**
 * Build the full auth header set for a REST request.
 */
export function buildAuthHeaders(
  apiKeyId: string,
  secret: string,
  method: string,
  requestPath: string,
  body: string,
  headerNames: AuthHeaderNames = ONDO_HEADERS,
  timestampMs?: number,
): Record<string, string> {
  const { signature, timestamp } = signRest(
    secret,
    method,
    requestPath,
    body,
    timestampMs,
  );
  return {
    [headerNames.keyId]: apiKeyId,
    [headerNames.timestamp]: timestamp,
    [headerNames.sign]: signature,
  };
}

/**
 * WS login signature.
 *   sign = HMAC_SHA256(secret, time_ms + "ondo_perps_ws_login")
 *
 * AMBIGUITY #2: prose is inconsistent about concat order. We expose both and let
 * the verify script determine which the server accepts.
 */
const WS_LOGIN_SUFFIX = "ondo_perps_ws_login";

export function signWsLogin(
  secret: string,
  timeMs?: number,
): { sign: string; time: string } {
  const time = String(timeMs ?? Date.now());
  const sign = createHmac("sha256", secret)
    .update(time + WS_LOGIN_SUFFIX)
    .digest("hex");
  return { sign, time };
}

export function signWsLoginReversed(
  secret: string,
  timeMs?: number,
): { sign: string; time: string } {
  const time = String(timeMs ?? Date.now());
  const sign = createHmac("sha256", secret)
    .update(WS_LOGIN_SUFFIX + time)
    .digest("hex");
  return { sign, time };
}

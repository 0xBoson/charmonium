import { describe, it, expect } from "vitest";
import { createHmac } from "node:crypto";
import {
  signRest,
  buildAuthHeaders,
  signWsLogin,
  signWsLoginReversed,
  ONDO_HEADERS,
  ONDO_HEADERS_ALT,
} from "../src/ondo/signer.ts";

const SECRET = "ondoApiSecret_test_deadbeef";
const KEY_ID = "ondoKeyId_test_1234";

// Reference implementation computed independently to pin the contract.
function ref(secret: string, msg: string): string {
  return createHmac("sha256", secret).update(msg).digest("hex");
}

describe("signRest", () => {
  it("signs prehash = timestamp + METHOD + requestPath + body", () => {
    const ts = 1_700_000_000_000;
    const { signature, timestamp } = signRest(
      SECRET,
      "post",
      "/v1/perps/orders",
      '{"side":"buy"}',
      ts,
    );
    expect(timestamp).toBe(String(ts));
    const expected = ref(SECRET, `${ts}POST/v1/perps/orders{"side":"buy"}`);
    expect(signature).toBe(expected);
  });

  it("uppercases the method", () => {
    const ts = 1;
    const a = signRest(SECRET, "get", "/v1/markets", "", ts).signature;
    const b = signRest(SECRET, "GET", "/v1/markets", "", ts).signature;
    expect(a).toBe(b);
  });

  it("includes the query string in requestPath (caller responsibility)", () => {
    const ts = 42;
    const withQuery = signRest(SECRET, "GET", "/v1/perps/orders?market=AAPL-USD.P", "", ts).signature;
    const without = signRest(SECRET, "GET", "/v1/perps/orders", "", ts).signature;
    expect(withQuery).not.toBe(without);
    expect(withQuery).toBe(ref(SECRET, "42GET/v1/perps/orders?market=AAPL-USD.P"));
  });

  it("empty body signs with trailing nothing", () => {
    const ts = 7;
    const sig = signRest(SECRET, "DELETE", "/v1/perps/orders", "", ts).signature;
    expect(sig).toBe(ref(SECRET, "7DELETE/v1/perps/orders"));
  });

  it("produces a 64-char hex digest", () => {
    const { signature } = signRest(SECRET, "GET", "/x", "");
    expect(signature).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("buildAuthHeaders", () => {
  it("uses ONDO-* header names by default", () => {
    const h = buildAuthHeaders(KEY_ID, SECRET, "GET", "/v1/account", "", ONDO_HEADERS, 100);
    expect(h[ONDO_HEADERS.keyId]).toBe(KEY_ID);
    expect(h[ONDO_HEADERS.timestamp]).toBe("100");
    expect(h[ONDO_HEADERS.sign]).toBe(ref(SECRET, "100GET/v1/account"));
  });

  it("can switch to the X-API-* header set (ambiguity #1 fallback)", () => {
    const h = buildAuthHeaders(KEY_ID, SECRET, "GET", "/v1/account", "", ONDO_HEADERS_ALT, 100);
    expect(h["X-API-KEY-ID"]).toBe(KEY_ID);
    expect(h["X-API-TIMESTAMP"]).toBe("100");
    expect(h["X-API-SIGN"]).toBeDefined();
    expect(h[ONDO_HEADERS.keyId]).toBeUndefined();
  });
});

describe("signWsLogin", () => {
  it("signs time + suffix", () => {
    const { sign, time } = signWsLogin(SECRET, 555);
    expect(time).toBe("555");
    expect(sign).toBe(ref(SECRET, "555ondo_perps_ws_login"));
  });

  it("reversed variant signs suffix + time", () => {
    const { sign } = signWsLoginReversed(SECRET, 555);
    expect(sign).toBe(ref(SECRET, "ondo_perps_ws_login555"));
  });

  it("the two variants differ (so verify can disambiguate)", () => {
    expect(signWsLogin(SECRET, 1).sign).not.toBe(signWsLoginReversed(SECRET, 1).sign);
  });
});

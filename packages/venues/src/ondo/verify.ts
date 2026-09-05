/**
 * Ondo sandbox verification probe.
 *
 * Resolves the documented ambiguities (see docs/ondo-api-findings.md) against
 * the LIVE sandbox. Run once you have a trade-scoped API key:
 *
 *   ONDO_KEY_ID=... ONDO_SECRET=... npm run verify:ondo
 *
 * Optional: ONDO_ENV=production (defaults to sandbox), ONDO_MARKET=AAPL-USD.P.
 *
 * It never places real capital-at-risk orders except one tiny far-from-market
 * postOnly order that it immediately cancels (only if --probe-order is passed).
 */
import {
  ONDO_BASE_URLS,
  ONDO_WS_URLS,
} from "./rest.ts";
import {
  buildAuthHeaders,
  ONDO_HEADERS,
  ONDO_HEADERS_ALT,
  signWsLogin,
  signWsLoginReversed,
  type AuthHeaderNames,
} from "./signer.ts";
import type { VenueEnv } from "../venue.ts";
import WebSocket from "ws";

const env = (process.env.ONDO_ENV as VenueEnv) ?? "sandbox";
const keyId = process.env.ONDO_KEY_ID ?? "";
const secret = process.env.ONDO_SECRET ?? "";
const market = process.env.ONDO_MARKET ?? "AAPL-USD.P";
const baseUrl = ONDO_BASE_URLS[env];
const wsUrl = ONDO_WS_URLS[env];

const log = (...a: unknown[]) => console.log(...a);
const ok = (s: string) => log(`  \x1b[32m✓\x1b[0m ${s}`);
const bad = (s: string) => log(`  \x1b[31m✗\x1b[0m ${s}`);
const info = (s: string) => log(`  \x1b[36mℹ\x1b[0m ${s}`);

async function rawGet(path: string, headers: Record<string, string> = {}) {
  const res = await fetch(baseUrl + path, { headers });
  const text = await res.text();
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    json = text;
  }
  return { status: res.status, json };
}

async function probePublic() {
  log("\n[1] Public market data (no auth)");
  const { status, json } = await rawGet("/v1/markets");
  if (status === 200) {
    const pairs =
      (json as any)?.result?.perps?.tradingPairs ??
      (json as any)?.perps?.tradingPairs ??
      [];
    ok(`/v1/markets -> ${pairs.length} trading pairs`);
    const sample = pairs.find((p: any) => p.market === market) ?? pairs[0];
    if (sample) {
      info(
        `sample ${sample.market}: baseIncrement=${sample.baseIncrement} quoteIncrement=${sample.quoteIncrement}`,
      );
    }
  } else {
    bad(`/v1/markets -> HTTP ${status}`);
  }

  const contracts = await rawGet("/v1/perps/contracts");
  if (contracts.status === 200) {
    const list =
      (contracts.json as any)?.result ?? (contracts.json as any) ?? [];
    const c = (Array.isArray(list) ? list : []).find(
      (x: any) => x.market === market,
    );
    if (c) {
      info(
        `contract ${market}: makerFee=${c.makerFee} takerFee=${c.takerFee} bid=${c.bid} ask=${c.ask} isClosed=${c.isClosed}`,
      );
      info(
        `  -> fee unit check: makerFee=${c.makerFee} ${Number(c.makerFee) < 0.1 ? "(looks like a FRACTION, *10000 for bps)" : "(looks like BPS already)"}`,
      );
    }
  }
}

async function probeAuthHeaders(): Promise<AuthHeaderNames | null> {
  log("\n[2] Auth header scheme (ambiguity #1)");
  if (!keyId || !secret) {
    bad("ONDO_KEY_ID / ONDO_SECRET not set — skipping authenticated probes");
    return null;
  }
  for (const [label, names] of [
    ["ONDO-*", ONDO_HEADERS],
    ["X-API-*", ONDO_HEADERS_ALT],
  ] as const) {
    const path = "/v1/account";
    const headers = buildAuthHeaders(keyId, secret, "GET", path, "", names);
    const { status } = await rawGet(path, headers);
    if (status === 200) {
      ok(`${label} header set accepted (HTTP 200) -> USE THIS SET`);
      return names;
    }
    info(`${label} header set -> HTTP ${status}`);
  }
  bad("Neither header set authenticated. Check key/secret, IP whitelist, or header names.");
  return null;
}

async function probeAccountShape(names: AuthHeaderNames) {
  log("\n[3] Account / margin mode (ambiguity #5)");
  const path = "/v1/perps/balance";
  const headers = buildAuthHeaders(keyId, secret, "GET", path, "", names);
  const { status, json } = await rawGet(path, headers);
  if (status !== 200) {
    bad(`/v1/perps/balance -> HTTP ${status}`);
    return;
  }
  const b = (json as any)?.result ?? json;
  ok(`balance: available=${b.availableMargin} wallet=${b.walletBalance} leverage=${b.leverage}`);
  const acc = await rawGet(
    "/v1/account",
    buildAuthHeaders(keyId, secret, "GET", "/v1/account", "", names),
  );
  const accData = JSON.stringify((acc.json as any)?.result ?? acc.json);
  const marginMode = /isolated/i.test(accData)
    ? "isolated mentioned"
    : /cross/i.test(accData)
      ? "cross mentioned"
      : "no explicit cross/isolated field found";
  info(`margin mode signal: ${marginMode}`);
}

function probeWsLogin(): Promise<void> {
  log("\n[4] WS login sign concat order (ambiguity #2)");
  if (!keyId || !secret) {
    bad("no creds — skipping WS login probe");
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const ws = new WebSocket(wsUrl);
    let tried = 0;
    const variants = [
      ["time+suffix", signWsLogin(secret)],
      ["suffix+time", signWsLoginReversed(secret)],
    ] as const;
    const timeout = setTimeout(() => {
      bad("WS login probe timed out");
      ws.close();
      resolve();
    }, 10_000);

    ws.on("open", () => {
      const [label, sig] = variants[tried]!;
      info(`trying ${label}`);
      ws.send(JSON.stringify({ op: "login", args: { key: keyId, time: sig.time, sign: sig.sign } }));
    });
    ws.on("message", (raw) => {
      const msg = JSON.parse(raw.toString());
      if (msg.type === "loggedIn" || msg.code === 0) {
        ok(`WS login succeeded with variant "${variants[tried]![0]}" -> USE THIS`);
        clearTimeout(timeout);
        ws.close();
        resolve();
      } else if (msg.type === "error" || (msg.code && msg.code !== 0)) {
        info(`variant "${variants[tried]![0]}" rejected: ${msg.msg ?? msg.code}`);
        tried++;
        if (tried < variants.length) {
          const [label, sig] = variants[tried]!;
          info(`trying ${label}`);
          ws.send(JSON.stringify({ op: "login", args: { key: keyId, time: sig.time, sign: sig.sign } }));
        } else {
          bad("Both WS login variants rejected");
          clearTimeout(timeout);
          ws.close();
          resolve();
        }
      }
    });
    ws.on("error", (e) => {
      bad(`WS error: ${e.message}`);
      clearTimeout(timeout);
      resolve();
    });
  });
}

async function main() {
  log(`\x1b[1mOndo verification\x1b[0m  env=${env}  base=${baseUrl}  market=${market}`);
  await probePublic();
  const names = await probeAuthHeaders();
  if (names) {
    await probeAccountShape(names);
  }
  await probeWsLogin();
  log("\n[5] REST rate limits (ambiguity #4): not probed automatically (would need burst traffic).");
  info("The REST client already handles 429 with adaptive backoff.");
  log("\nDone. Update docs/ondo-api-findings.md with any surprises above.");
}

main().catch((e) => {
  console.error("verify failed:", e);
  process.exit(1);
});

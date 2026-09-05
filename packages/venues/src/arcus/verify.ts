/** Arcus verify — public markets smoke + signer self-check */
import { ARCUS_BASE_URLS } from "./rest.ts";
import {
  deriveApiKey,
  buildPlacePayload,
  signScheme1,
  signScheme2,
  toInt,
  TIF_ALO,
  canonicalJson,
  nowNs,
} from "./signer.ts";
import type { ArcusNetwork } from "./types.ts";

const network = (process.env.ARCUS_NETWORK as ArcusNetwork) ?? "mainnet";
const baseUrl = ARCUS_BASE_URLS[network];
const signingKey = process.env.ARCUS_SIGNING_KEY ?? "";
const address = process.env.ARCUS_ADDRESS ?? "";
const accountIndex = Number(process.env.ARCUS_ACCOUNT_INDEX ?? "0");

const log = (...a: unknown[]) => console.log(...a);
const ok = (s: string) => log("  OK " + s);
const bad = (s: string) => log("  FAIL " + s);
const info = (s: string) => log("  .. " + s);

async function main() {
  log("\nArcus verify (" + network + ") " + baseUrl);

  log("\n[1] Public GET /v1/markets");
  const marketsRes = await fetch(baseUrl + "/v1/markets");
  if (!marketsRes.ok) {
    bad("markets HTTP " + marketsRes.status);
    process.exitCode = 1;
    return;
  }
  const marketsJson = (await marketsRes.json()) as {
    markets?: Array<{
      marketDisplayName: string;
      marketId: number;
      status: string;
      tickSize: string;
      stepSize: string;
    }>;
  };
  const markets = marketsJson.markets ?? [];
  const online = markets.filter((m) => m.status === "ONLINE");
  ok(markets.length + " markets (" + online.length + " ONLINE)");
  const btc = markets.find((m) => m.marketDisplayName === "BTC-USD");
  if (btc) {
    info("BTC-USD id=" + btc.marketId + " tick=" + btc.tickSize + " step=" + btc.stepSize);
  }

  log("\n[2] Public GET /v1/feetiers");
  const feesRes = await fetch(baseUrl + "/v1/feetiers");
  if (feesRes.ok) {
    const fees = (await feesRes.json()) as {
      tiers?: Array<{ level: number; maker_fee_ppm: number; taker_fee_ppm: number }>;
    };
    const base = fees.tiers?.[0];
    ok(
      "fee tiers=" + (fees.tiers?.length ?? 0) +
        (base
          ? " base maker=" + base.maker_fee_ppm + "ppm taker=" + base.taker_fee_ppm + "ppm"
          : ""),
    );
  } else {
    bad("feetiers HTTP " + feesRes.status + " — use conservative defaults");
  }

  log("\n[3] Signer unit smoke (ALO=3, toInt exactness)");
  if (!btc) {
    bad("no BTC-USD to exercise toInt");
  } else {
    const p = toInt("79738.2", btc.tickSize);
    const q = toInt("0.001", btc.stepSize);
    ok("toInt price=" + p + " qty=" + q);
    const ts = nowNs();
    const payload = buildPlacePayload({
      address: "0xAbCDEF0000000000000000000000000000000001",
      accountIndex: 0,
      ct: ts,
      goodTilTimeUs: BigInt(Date.now()) * 1000n + 40n * 86_400n * 1_000_000n,
      marketId: btc.marketId,
      priceTicks: p,
      qtyQuantums: q,
      side: "buy",
      tif: TIF_ALO,
    });
    if (!payload.includes('"t":3')) throw new Error("ALO not encoded as t=3");
    if (!payload.includes('"ad":"0xabcdef')) throw new Error("address not lowercased");
    ok("place payload keys ok (ALO=3, ad lowercased)");
    info(payload.slice(0, 120) + "...");

    const fakeKey = "11".repeat(32);
    const apiKey = deriveApiKey(fakeKey);
    const sig = signScheme1(payload, fakeKey);
    if (sig.length !== 128) throw new Error("sig length");
    ok("scheme1 sig len=128 apiKey=" + apiKey.slice(0, 8) + "...");

    const body = { address: "0xabcdef0000000000000000000000000000000001", accountIndex: 0 };
    const s2 = signScheme2(String(ts), "cancelAllOrders", body, fakeKey);
    ok("scheme2 cancelAllOrders sig len=" + s2.length);
    info("canonical body=" + canonicalJson(body));
  }

  if (signingKey && address) {
    log("\n[4] Authenticated account read (optional)");
    const apiKey = deriveApiKey(signingKey);
    info("derived apiKey=" + apiKey.slice(0, 12) + "... accountIndex=" + accountIndex);
    const acc = await fetch(
      baseUrl + "/v1/account?address=" + encodeURIComponent(address) + "&accountIndex=" + accountIndex,
      { headers: { "X-API-Key": apiKey } },
    );
    const text = await acc.text();
    if (acc.ok) ok("account HTTP 200");
    else info("account HTTP " + acc.status + ": " + text.slice(0, 160));
  } else {
    info("skip authenticated probes (set ARCUS_SIGNING_KEY + ARCUS_ADDRESS)");
  }

  log("\nDone.");
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});

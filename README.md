# Charmonium

Multi-DEX market-making dapp optimizing cost per million volume (CPM).
Maker-only / post-only hard invariant. Realized + net CPM first-class.

## Layout

packages/shared — zod schemas (BotConfig, Metrics, modes)
packages/core — quoter, inventory, reconcile, risk, estimator, BotEngine
packages/venues — Venue port + paper + ondo + arcus + polymarket + stubs
apps/server — Fastify + WS session, DMS, order registry
apps/web — Next.js Basic/Advanced UI, LivePanel, Connect, Kill

## Paper demo

cd /home/gun/charmonium
npm install
npm run dev

Open http://127.0.0.1:3000 — Connect Paper — Start.
API/WS on http://127.0.0.1:8787

## Venues

paper — works offline
arcus-mainnet / arcus-testnet — live Arcus (signing hex + address)
ondo-sandbox / ondo-production — live Ondo adapter
polymarket — structure only until configured
hyperliquid / variational — stubs (supported false)


## Connect Arcus

Pick arcus-mainnet in UI, paste signing hex + 0x address, fund account, connect, start MM.
Details in docs/arcus-api.md.

## Quoting (Arcus)

Live quotes are **fee/tick-aware**: on Arcus (maker fee 0, tick $0.10) Normal mode
ladders at ~1 / 3 / 5 ticks from mid — not the old 4/7/10 bps (~$32–$80 on BTC).
Inventory is **smart-MM**: reservation skew + urgency tiers actively flatten
(exit may join/improve touch; entry stays behind-touch). Fee≈0 default inventory
cap defaults to 20% of deployed (v1.1.2; exposure clamp at Q kept). See `docs/smart-mm.md`.

After upgrading, **restart the bot** and cancel any far resting quotes from a prior run.

## Add a venue

1. Implement Venue under packages/venues/src/<name>/
2. Register in VENUE_CATALOG + createVenue in factory.ts
3. Export from index.ts — appears in /api/venues and UI

## Env

See .env.example. Optional passphrase encrypts local creds.
Do not commit .charmonium/ or .env files.

## GitHub

git remote add origin <url> then push.

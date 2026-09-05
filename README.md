# Charmonium

Multi-DEX market-making dapp optimizing cost per million volume (CPM).
Maker-only / post-only hard invariant. Realized + net CPM first-class.

## Layout

packages/shared — zod schemas (BotConfig, Metrics, modes)
packages/core — quoter, inventory, reconcile, risk, estimator, BotEngine
packages/venues — Venue port + paper + ondo + polymarket + stubs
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
ondo-sandbox / ondo-production — live adapter
polymarket — structure only until configured
hyperliquid / variational — stubs (supported false)

## Add a venue

1. Implement Venue under packages/venues/src/<name>/
2. Register in VENUE_CATALOG + createVenue in factory.ts
3. Export from index.ts — appears in /api/venues and UI

## Env

See .env.example. Optional passphrase encrypts local creds.
Do not commit .charmonium/ or .env files.

## GitHub

git remote add origin <url> then push.

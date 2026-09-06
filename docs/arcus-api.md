# Arcus notes
hello
Kinds: arcus-mainnet and arcus-testnet.
Hosts: api.arcus.xyz and api.testnet.arcus.xyz
Paste signing hex + address + account index; fund account
Ed25519 scheme1 place cancel ALO=3
scheme2 cancelAll scheduleCancel
WS trading primary; book channel; DMS heartbeat 30s
Markets public; fee fallback maker0 taker2.25 bps
Smoke script in venues package: verify arcus

## Quoting

Fee/tick-aware: maker=0 → Normal ladders at 1/3/5 ticks from mid (not multi-bps).
Restart bot + cancel old far quotes after upgrade.

## userFills / session volume

Arcus `userFills` subscribe ACK often includes a **historical fill snapshot**.
Charmonium treats that snapshot as seed-only for fillId dedupe and does **not**
emit it to the live fill stream. Session volume / PnL count **live
`channel_data` fills only**, after fillId (or orderId+price+size+timestamp)
dedupe. On WS reconnect the next subscribed snapshot re-seeds without emitting.


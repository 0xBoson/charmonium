# Charmonium update records

Every release that changes behavior **must**:

1. **Bump semver** in all workspace `package.json` files (root, apps/*, packages/*).
   The web desk reads `APP_VERSION` from `apps/web/package.json` via `next.config.mjs`.
2. **Add** `updates/<version>.md` with: problem, research basis, changes, how to verify.
3. **Commit** with a clear `release: x.y.z — …` message as Charmonium `<charmonium@local>`.

## Policy

- Prefer **cited** market-making research (Guéant / Avellaneda–Stoikov / Cartea) over
  invented knobs or ad-hoc CPM formulas.
- Document *why* a constant moved (e.g. lower Q on fee≈0 venues) so future agents
  do not silently revert or hallucinate replacements.
- Do not restart a live bot process unless the operator asks; records are for
  humans and agents reviewing git history.

## Index

| Version | Summary |
|---------|---------|
| [1.3.2](./1.3.2.md) | Scout is wizard step 2 (after Venue) |
| [1.3.1](./1.3.1.md) | Scout suggested MM settings (mode/bias/defaults) per ranked pair |
| [1.3.0](./1.3.0.md) | Pair Scout — rank top pairs (volume/book/vol/MM risk) for start flow |
| [1.2.2](./1.2.2.md) | Arcus L2 book id/display-name match (fix silent no-quotes) |
| [1.2.1](./1.2.1.md) | Dismiss sticky stop-loss / bot notice banner |
| [1.2.0](./1.2.0.md) | TreadFi-style soft unstick / pair completion (Phase B) |
| [1.1.7](./1.1.7.md) | Fix label/value text collision (leading-none) |
| [1.1.6](./1.1.6.md) | Desk spacing: order book / metrics / inventory |
| [1.1.5](./1.1.5.md) | Desk: drop Fee/Est/Δ beside All-in CPM |
| [1.1.4](./1.1.4.md) | pm2 supervision for local API/web (no-watch API start; durable vs concurrently) |
| [1.1.3](./1.1.3.md) | Reliability: clear sticky LIVE on desk/API death; halt+flatten on sustained venue WS loss |
| [1.1.2](./1.1.2.md) | Restore volume capacity (undo 1.1.1 strangling); keep exposure clamp; soft-stop off |
| [1.1.1](./1.1.1.md) | Enforce inventory Q (exposure-aware entry), earlier flatten / soft-stop, cut all-in CPM |
| 1.1.0 | Formula-faithful AS/Guéant quoting with honest calibration (pre-dates this folder) |

## Research / plans (no semver bump)

| File | What |
|------|------|
| [ANALYSIS-cpm-strategy.md](./ANALYSIS-cpm-strategy.md) | Deep dive: CPM identity, 1.1.1 failure, Arbital/TreadFi/Hummingbot/literature |
| [PLAN-next-cpm.md](./PLAN-next-cpm.md) | Phase A = 1.1.2; Phase B soft unstick shipped as 1.2.0 |


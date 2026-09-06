# Avellaneda–Stoikov / Guéant quoting (v1.1)

Charmonium’s reservation and (when calibrated) half-spreads follow published
market-making formulas. This document states **exactly** what is implemented,
what is measured, and what is **not** invented.

## Citations

1. **Avellaneda & Stoikov (2008)** — *High-frequency trading in a limit order book*,
   Quantitative Finance 8(3), 217–224.
2. **Guéant, Lehalle, Fernandez-Tapia (2013)** — *Dealing with the Inventory Risk:
   A solution to the market making problem*, [arXiv:1105.3115](https://arxiv.org/abs/1105.3115).

Code: `packages/core/src/asGueant.ts`, wired through `quoter.ts` / `engine.ts`.

## Formulas implemented

### AS reservation (always preferred when sigma is ready)

    r = s - q * gamma * sigma^2 * (T - t)

- s: mid / reference price
- q: **net base size** (`inventory.netSize`, +long / -short) — not `dev`
- gamma: absolute risk aversion (`BotConfig.asGamma`, default `0.01`)
- sigma: absolute mid vol in **price / sqrt(second)**
- T-t: tau = min(asHorizonSec, DEFAULT_AS_HORIZON_SEC) (default cap **120s**)

Finite-T is capped so continuous MM does not explode; **spreads** prefer the
Guéant infinite-horizon asymptotic when A,k are available.

### AS optimal half-spread (reference; used in tests)

    delta = gamma*sigma^2*(T-t)/2 + (1/gamma)*ln(1 + gamma/kappa)

### Guéant asymptotic offsets (when A,k fitted)

With alpha = (k/2)*gamma*sigma^2,
eta = A*(1+gamma/k)^(-(1+k/gamma)):

    delta^b_inf(q) ~= (1/gamma)*ln(1+gamma/k)
      + ((2q+1)/2) * sqrt( (sigma^2*gamma)/(2*k*A) * (1+gamma/k)^(1+k/gamma) )

    delta^a_inf(q) ~= (1/gamma)*ln(1+gamma/k)
      - ((2q-1)/2) * sqrt( ... )

(Paper signs: long inventory → bid retreats, ask tightens.) Innermost levels use
these price distances (converted to ticks); deeper levels step by `stepTicks`.

## Units

| Symbol | Unit | Notes |
|--------|------|--------|
| Time | seconds | tau, intensity rates |
| sigma | price / sqrt(second) | From rolling mid log-returns × mid (local BM) |
| q | base size | `netSize` |
| delta | price | Distance from mid; quoter rounds to ticks |
| gamma | 1/price (CARA scale) | Guéant example order ≈ **0.01** |

## What is estimated vs configured

| Param | Source | Honesty |
|-------|--------|---------|
| sigma | `MidVolEstimator` on each refresh | **Required**, empirical |
| gamma | `asGamma` / default `0.01` | Configured; Guéant (2013) example scale — **not fitted** |
| tau | `asHorizonSec` capped at 120s | Configured |
| A, kappa (k) | Online OLS on fills: ln(lambda) ≈ ln(A) - k*delta | **Not invented**. Need ≥30 fills with delta spread. Until then: **tick-ladder** offsets (`resolveLevelTickOffsets`) but **still** AS reservation if sigma ready |
| Cold start (no sigma) | `reservation = mid - dev × skewTicks × tick` | Prior Guéant-inspired heuristic (`INVENTORY_SKEW_TICKS=5`) |

## Adverse selection

**AS does not model adverse selection.** Charmonium keeps the existing markout /
entry-widen toxicity gate as a **separate** layer. Do not treat AS/Guéant offsets
as a substitute for that gate.

## Relation to CPM

Lower all-in CPM on fee≈0 venues comes from:

1. Inventory risk priced via measured sigma and reservation (less bleed)
2. Guéant half-spreads once A,k reflect true fill intensity (tighter when
   liquidity is thick, wider when thin — data-driven, not hardcoded)
3. Unchanged: behind-touch **entry**, urgency **exit**, markout widen, soft flatten

See also `docs/smart-mm.md`, `docs/cpm-playbook.md`.

## Config knobs (`BotConfig`)

- `useAsGueant` (default `true`) — master switch
- `asGamma` — risk aversion
- `asHorizonSec` — AS tau before cap

## Restore v1.0.0

The tagged release **before** this math upgrade is `v1.0.0`. See
`docs/RESTORE-v1.0.0.md`.

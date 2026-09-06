# Smart inventory market-making

Charmonium steers inventory with a Guéant-style **reservation price** and
**urgency tiers** on the flatten (exit) side. Goal on fee≈0 venues (Arcus): keep
two-sided maker volume cheap — all-in CPM toward fees (~0) plus residual adverse
selection, not inventory bleed from sitting one-sided.

## Reservation skew

**v1.1+ (preferred):** when mid-vol sigma is ready,
`r = mid − q·γ·σ²·τ` with `q = netSize` (AS 2008). See `docs/as-gueant.md`.

**Cold start / fallback** (no sigma yet):

```
dev = clamp((netNotional − targetNotional) / capNotional, −1, 1)
reservation = mid − dev × skewTicks × tick   # skewTicks = 5
```

When **long**, reservation sits below mid → bids retreat, asks tighten.
Quotes are still post-only clamped. Entry stays behind-touch; exit may join/improve.

## Urgency tiers (`|dev|`)

| Tier | `|dev|` | Exit (flatten) side | Entry (adding) side |
|------|---------|---------------------|---------------------|
| **mild** | `< 0.15` | Reservation + size skew only; stays behind/at passive floor | Behind-touch (mode innerTicks); mild size cut |
| **join** | `0.15–0.35` | Innermost **joins best** (post-only) | Widen +1 tick; harder size cut |
| **improve** | `≥ 0.35` | May **improve touch by 1 tick** if still ALO-safe; `reduceOnly` | Suppressed or very wide |
| **force_flatten** | bleed soft-circuit | Same as improve | Suppressed |
| **soft-stop** | drawdown ≥ 50% of stop-$ | Treated as improve-path | Entry suppressed |

**Hard-cap suppress applies to the entry side only.** The exit/flatten side is
never suppressed — canceling the exit and sitting on inventory was the CPM bleed
bug.

## Size skew

Asymmetric lean: entry size → near `0.05×` at `|dev|=1`; exit size → up to `2×`
base. Mild inventory still mostly size-skews; high inventory price-skews too.

## Fee≈0 inventory cap

When `makerFeeBps ≈ 0`, default cap is **12%** of deployed notional (v1.1.1; was 20%)
vs 50% when fees are material — lower Guéant Q where adverse selection dominates
fees. Advanced `inventoryCapFraction` overrides.

**Exposure-aware entry (v1.1.1):** desired entry notionals are clamped so
`|position| + entry ≤ Q` (small buffer). Resting entry is canceled immediately
when suppressed or at/over cap — suppress alone used to leave in-flight fills
that blew through Q.

## Post-fill path

On fill: debounced retick (~75 ms) so skew updates immediately. Adding fills
start a short adverse-selection pause (widen entry for ~2 refresh cycles).

## Soft circuit

If unrealized inventory loss exceeds ~0.8% of margin capital while `|dev| ≥ 0.15`,
urgency jumps to `force_flatten` (earlier Cartea-style action). Soft-stop pacing:
when drawdown reaches **50% of stop-loss dollars**, treat as improve-path (entry
suppress + exit urgency) even if `|dev|` is mild.

## Invariants

- **postOnly / ALO** for normal quoting — exit improve never crosses as taker.
- **Adding side behind-touch** in Normal (and other modes’ inner offsets).
- Exit/flatten **may** join or improve touch.
- **Stop / kill / force_flatten** may use reduce-only **IOC** (soft taker) so
  residual inventory is actually closed — see `flattenPosition` / CPM playbook.

## See also

`docs/cpm-playbook.md` — what drives all-in CPM on fee≈0 venues and the levers above.

For formula-faithful AS (2008) + Guéant (2013 arXiv:1105.3115) reservation/offsets,
calibration honesty (sigma measured; A,k not invented), and units, see **`docs/as-gueant.md`**.

Restart the bot after upgrading so live quotes pick up the new logic.


## Stop-loss immediacy

Stop-loss / budget is evaluated on **every fill** and **every book mark update**,
not only on the quote refresh timer. On breach the engine latches, cancels
resting quotes, and emits `stopped` so the session kill+flatten runs immediately.

Residual overshoot can still occur while flattening a large open position after
the line is crossed (mark gaps / IOC exit). The bot will not keep quoting past
the stop.

## Session volume

Reported session volume is Σ price×size from **live** venue fills after the
bot starts (Arcus: ignore `userFills` subscribe snapshot; dedupe fillIds).
Pre-session historical fills must not inflate volume or CPM.


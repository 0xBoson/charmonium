# CPM playbook (fee≈0 venues)

On Arcus-like venues **maker ≈ 0**, so all-in CPM is dominated by:

1. **Adverse selection** — getting lifted right before mid runs away
2. **Inventory bleed** — sitting one-sided while mark moves against you
3. **Taker fees / slippage** — only when we *must* flatten (stop/kill / force_flatten)

Fee CPM alone will look ~0; **all-in CPM** is the real scoreboard.

## Levers we implemented

| Lever | What it does |
|-------|----------------|
| **A. Full-ladder Avellaneda skew** | Reservation shifts *both* bid and ask ladders symmetrically. When long, every ask level moves toward mid; every bid retreats. Not size-only. |
| **B. Microprice fair value** | Default reference = microprice when book sizes exist (stronger vs queue imbalance). Mid is fallback; Advanced can force `mid`. |
| **C. Toxicity / markout guard** | After an *adding* fill, if mid moves against us within ~2s, widen entry + short entry pause. |
| **D. Inventory-scaled clips** | Entry notional cuts harder (quadratic) as `\|dev\|` rises; exit clips grow (up to 2.5×). |
| **E. Drift guard** | If mid jumps > N ticks between refreshes → cancel + requote immediately (no stale quotes). |
| **F. Soft taker flatten** | **Only** on `force_flatten` urgency or stop/kill: reduce-only **IOC** through the touch (within ~9% mark band). Never for normal quoting. |
| **G. Exposure-aware Guéant Q (v1.1.1)** | Clamp entry so position + entry notionals cannot exceed Q; cancel resting entry on suppress / at-cap. Fee≈0 default Q = 12% deployed. |
| **H. Earlier urgency / soft-stop (v1.1.1)** | Join/improve thresholds earlier; bleed soft-circuit lower; at 50% of stop-$ escalate to improve-path so we flatten before the full $1 halt more often. |

## Still behind-touch when adding (Normal)

User preference preserved: in Normal (and other modes’ inner offsets), the **entry / adding** side stays behind-touch. Exit/flatten may join or improve.

## Why <$100 all-in CPM still depends on live conditions

Paper fills are synthetic. Live all-in CPM under $100/M requires:

- Low toxicity regimes (or markout guard firing fast enough)
- Flatten speed on stop/risk-halt (IOC reduce-only — now wired)
- Not carrying inventory through a trend

See also `docs/smart-mm.md` for urgency tiers and reservation math.

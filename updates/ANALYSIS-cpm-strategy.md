# Charmonium strategy autopsy — all-in CPM

**Date:** 2026-09-06 19:43 PKT  
**Scope:** Research + run math. No code in this note.  
**Goal:** Consistent all-in CPM under ~$100 (user target).

## 1. The binding identity (from our Arcus runs)

Almost every session dies near **−$1** (10% stop on $10 margin). Fee CPM is ~$0–8.
Maker fraction ≈ 100%. Therefore:

```
allInCPM ≈ 1e6 × stop_dollars / volume_until_stop
```

| Target all-in CPM | Volume needed before ~$1 stop |
|-------------------|-------------------------------|
| 100 | ~$10k |
| 50 | ~$20k |
| Pre-1.1.1 avg ~116 | typical $8–14k |
| Post-1.1.1 latest ~174 | only **$5.7k** (maxInv ~12%) |

**Implication:** Sub-100 CPM is not “smarter AS algebra.” It is **enough clean two-sided turnover before the dollar stop**, and/or **not hitting the stop as often**.

## 2. What 1.1.1 did wrong

1.1.1 tightened Guéant-style Q (fee≈0 cap 0.20→0.12), earlier urgency, soft-stop at 50% of stop budget, exposure-aware entry cancel.

- **Succeeded:** max inventory ~12% (was 45–97%).
- **Failed the scoreboard:** volume collapsed → same ~$1 death → **worse CPM**.

We optimized **inventory %**, not **volume-under-budget / stop avoidance**.

Guéant–Lehalle–Fernandez-Tapia (2013) already implies: tighter Q reshapes quoting *everywhere* and can suppress fill intensity. With a **fixed dollar stop**, $/M can worsen if V falls faster than losses.

## 3. Product research (Arbital / TreadFi / Hummingbot)

### Arbital (public docs)
- Maker-only MM across perp DEXes; Aggressive / Normal / Passive trade volume vs churn.
- Inventory: reduce adding side when skewed; bias changes *timing*, not two-sidedness.
- **Expected Budget** = fees **+** PnL stop (all-in), not fee-only.
- Published “CPM” examples in fee docs are **fee-only** (e.g. 2.5 bps → ~$250 / $1M). That is **not** comparable to our all-in CPM.
- Sources: https://arbital-1.gitbook.io/docs/trading/fee-structure.md , execution-modes, inventory-management, bot-parameters.

### TreadFi (public docs)
- TWAP: split notional **50/50 buy/sell**; maker-only; pause when exposure too large, resume when safe.
- Stop = % of margin (same shape as us). Strategy guidance references ~50 bps hard-stop context.
- **Grid Reset**: soft reprice lagging leg toward mid to unstick *before* hard stop.
- Liquid majors in chop: Grid **−1 bp** + **Aggressive** — accept tiny concession so you don’t stall into stop; high turnover compensates thin per-trade edge.
- Docs: “Passive means higher chance of 50 bp stop-loss.”
- Win-rate predictor weights **stop-loss avoidance ~60%**, profit-if-not-stopped ~40%.
- Sources: https://docs.tread.fi/bots/market-maker-bot , strategies-and-configurations, mid-mode, participation-rate.

### Hummingbot
- Inventory skew adjusts **sizes toward a target band** (range multiplier), not permanent cripple of two-sided quoting.
- AS strategy: reservation via γ; separate size skew η; delay/widen in trends.
- Source: https://hummingbot.org/strategies/v1-strategies/strategy-configs/inventory-skew/

### Literature (actionable takeaways)
- **AS 2008:** reservation skew; does **not** model adverse selection.
- **Guéant et al. 2013:** hard inventory bounds; tighter Q reduces blowups **and** can starve volume.
- **Glosten–Milgrom:** informed flow → widen; measure with markouts.
- **Guéant et al. 2025 (adverse selection + price reading):** naive hard skew can leak inventory to “skew sniffers.”

## 4. Why “vibe-coded bots under $100 CPM” can look better

Without matching definitions, comparisons lie:

1. They report **fee CPM**, we report **all-in CPM**.
2. Larger margin / wider stop → more volume capacity before halt.
3. Higher true exchange volume before stop (Aggressive exit, −1 bp unstick, no premature one-side).
4. Inflated or incomplete volume accounting (we had this bug; fixed in fill-dedupe).
5. Different venues (rebates) or regimes (chop-only).

## 5. Charmonium structural issues

1. **Objective mismatch** — knobs fight inventory %; KPI is all-in CPM under tiny $ stop.
2. **$10 × 10% stop = $1 budget** — one bad minute ends the run; tiny room for inventory variance.
3. **1.1.1 soft-stop / early one-side** — stalls two-sided turnover (anti-TreadFi).
4. **AS without strong toxicity/regime filter** — markout widen exists but no session gate (news/trend).
5. **Behind-touch add** (user preference) — keeps us safer on entry but slows the volume race; must be paired with **fast exit completion**, not entry starvation.

## 6. Bottom line

Low all-in CPM on 0-maker venues = **high-quality two-sided turnover under inventory control**, so losses stay small *relative to* volume.

Starving volume to shrink inventory % (1.1.1) was the wrong first lever. Next work must prioritize **completing pairs**, **soft unstick before hard stop**, and **stop-hit rate**, while keeping honest volume and all-in metrics.

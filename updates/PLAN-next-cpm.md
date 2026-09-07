# Next plan — get all-in CPM under ~$100

**Date:** 2026-09-06 19:43 PKT  
**Status:** Phase A shipped as **1.1.2** (2026-09-06). Phase B shipped as **1.2.0** (2026-09-07). Phase C+ still plan-only.

## Principle

Optimize for: **volume before stop** and **stop avoidance**, not minimum inventory %.

Keep: fill-dedupe, Total PnL after flatten, immediate stop-loss, behind-touch on **adding**.

## Phase A — Undo the damage (1.1.2)

Ship a focused rollback of 1.1.1 strangling:

1. Restore fee≈0 `INVENTORY_CAP_FRACTION_FEE_FREE` toward **0.20** (or slightly below, e.g. 0.18) — not 0.12.
2. Restore urgency join/improve closer to **0.25 / 0.50**.
3. Remove or raise soft-stop pacing (50% of stop → improve-path) — it one-sides too early.
4. **Keep** exposure-aware clamp / cancel-at-Q (good Guéant bound enforcement) but with the looser Q so we don’t starve V.
5. Version **1.1.2** + `updates/1.1.2.md`.

**Success check:** maxInv can exceed 12% again, but session volume before ~$1 stop should move back toward ≥$10k on similar regimes (CPM ≤ ~100 if stop still binds).

## Phase B — TreadFi-style soft unstick — **SHIPPED as 1.2.0**

1. **Grid-reset analogue:** when |dev| high and mid drifts against entry, reprice **exit** more aggressively (join/improve) while **keeping** a reduced but non-zero entry only if under Q — prioritize completing the pair.
2. Optional **−1 tick / −1 bp concession on exit only** when stalled (document as Tread −1 bp idea), still postOnly where possible.
3. **Pause both sides briefly** when exposure extreme, then resume two-sided — don’t permanently suppress entry for half the stop budget.

**Shipped in 1.2.0:** `SOFT_UNSTICK_*` params, avg-entry adverse bps → exit at mid / mid±1tick (postOnly), pause entry at elevated |dev| while unstick active. See `updates/1.2.0.md`.

## Phase C — Instrumentation & regime (so we stop flying blind)

1. Per-run: fee CPM, inventory CPM, stop-hit flag, volume, maxInv, markout toxic count.
2. Optional: skip/widen in high realized σ regimes (session filter).
3. Compare Charmonium volume to Arcus lifetime delta every run (already learned).

## Phase D — Capital / stop realism

With $10 and 10% stop, $1 is a very small error budget. For learning/compare to Arbital-style tests, consider trials at larger margin (Arbital suggests larger test budgets in docs) **or** accept that sub-100 all-in on $1 stop requires ≥$10k clean volume every time.

## Explicit non-goals for 1.1.2

- No new invented AS formulas.
- No tighter Q “because Guéant.”
- No server hot-reload while a live session is running.

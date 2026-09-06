# Restore Charmonium v1.0.0

Tag `v1.0.0` points at the 1.0.0 pin on branch `release/1.0.0` (version bumps /
 release commit) **before** the AS/Guéant math upgrade on `main` (v1.1.0).

**Do not move or delete the `v1.0.0` tag.**

## Exact restore

```bash
cd /home/gun/charmonium
git fetch  # if remote later
git checkout v1.0.0
# or: git checkout release/1.0.0
npm install && npm run build
```

To return to the math upgrade line:

```bash
git checkout main
npm install && npm run build
```

## What v1.0.0 has vs v1.1.0+

| | v1.0.0 | v1.1.0+ |
|--|-------|-------|
| Reservation | mid - dev x skewTicks x tick | AS r when sigma ready |
| Half-spreads | Tick ladder only | Guéant asymptotic when A,k fitted; else ladder |
| Docs | smart-mm.md, cpm-playbook.md | + as-gueant.md |

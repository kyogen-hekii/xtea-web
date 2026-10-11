# Batch 2/4 — G01 runtime integration

Accepted code: `2b6d1a3fe21231f28990f8f889e39f5e0852dded`, integrated into local main by ff-only. No deployment, 4317 restart, push or history rewrite.

## Evidence and independent review

- Clean full gate: `.scratch/gate/2b6d1a3fe212.json` — PASS; 1727 unit passed / 1 skipped, 326 browser passed; check/build passed.
- Gate JSON/logs copied to main `.scratch/gate/` and worktree root `.orchestration/gate-archive/1011b2/` before cleanup.
- Integration worker `01a12b0b-06dc-704f-bcad-280dd16ea7bb`; fresh escalation `01a12b5e-b75f-71fb-b870-503869adcf89`.
- Independent reviewer `01a12b21-6279-7521-a2a8-0861c2151f02`: final fixed-SHA PASS, no blocking findings. Raw report: `.orchestration/1011b2-integration-review3.md` and JSONL. Reviewer inspected source/code/submitted gate; did not execute tests.
- Item reviews: [S02](S02-a5e74fc7.md), [S03](S03-4b7fc208.md), [S04](S04-1fb8c471.md), [S05](S05-732ddcf1.md).

## Integration fixes

Initial full gate `.scratch/gate/2be5c770110b.json` failed. Merge reconciliation separated script warning prefixes from display, aligned numeric fixture comparisons with reviewed getters, and corrected header-reference ownership. See `docs/tasks/G01-integration-evidence.md`.

G01-RV-01: same-alias header/detail snapshots and display mixed; fixed with owner-local cells and header-priority public bindings (`087ae54`, `38f38b3`). G01-RV-02: empty shared-header exclusion set skipped detail editability reset; fixed by phase-based reset (`2b6d1a3`). Negative, synchronous/retained and browser collision regressions included. Both findings independently closed. Intermediate passing gates did not substitute for final review.

## Boundary and ledger

All available criteria integrated. S04/S05 promoted to **implemented**, never verified. S02 remains **partial** on report/header-delete owners; S03 remains **partial** on native binary adapters and report-field runtime owners. No fixable finding parked.

Ledger: **31 implemented / 64 partial / 47 none = 142**, verified 0.
M1: **21/69 implemented**. Group totals (overlapping membership): G00 0/4; G01 7/12; G02 5/18; G03 4/7; G04 2/10; G05 3/9; G06 0/5; G07 0/5; G08 0/3.

Next: re-evaluate S09's newly available XF110/XF310 boundaries while keeping sub-DB recovery blocked; then earlier G02 dependencies made available by these owners. R22 when no earlier unblocked criteria; R17-keys remains U17-blocked. Original distribution/GUI/Mac/restart comparisons remain unverified.

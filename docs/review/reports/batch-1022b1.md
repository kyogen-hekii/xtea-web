# Batch 1022b1 — integration disposition

Local main fast-forwarded to 1804449b02bb39b685af3450fe782fd877247843 only after fresh full PASS: `.scratch/gate/1804449b02bb.json`. Units: 4984 passed, 1 pre-existing skipped; browser exact inventory: 985 passed without retries/skips. This is platform evidence, not original/sample compatibility verification.

## Failure history and fixes

1. Full 0256e6639f3f: XF290 input browser sent a key to disabled restored input. Owner fixed readiness and added held-restore regression at d2e7aea; reviewer 01a16015-af37-7365-a325-ab48b81b4ad7 accepted. Squash c020479. Exact case passed in isolation at each squash 7cbb80a/fb09e4b/250c062/0256e66; this did not erase full failure. See docs/tasks/S23-1022b1-timeout.md.
2. First full c020479: unchanged option-dialog fixture apply connect ETIMEDOUT. Exact-case isolation PASS, no assertion/retry alteration; failed JSON retained as .orchestration/1022b1-full2-failed.json. Underlying transient transport cause unproven.
3. Second full c020479: R29 reload assertion before bootstrap completed. Owner synchronized actual bootstrap and same-run restore at 2780b1e, independently accepted by 01a16015-af3a-76c7-9a9a-cfaf51f2634e; squash adc2871. See docs/tasks/R29-1022b1-full3.md.
4. Full adc28718a7da: actual stale parent debounce query while selectionPrompt pending (409), then normal relist (200). Shared FunctionPrompt cancels timer synchronously, deterministic red/green with exactly-one assertion unchanged, commit db80e8f.
5. Full db80e8ff41e1: old multi-row test assumed unsearched page after accepted search/reload. Synchronize offered rows and assert exactly one query and restored rows; commit 1804449. No production change in this second correction.
6. Full 1804449b02bb: PASS. Full units and both browser phases ran freshly.

Integration fixer: 01a160cf-5627-74f2-92b3-de30a3eb11f9. Independent reviewer: 01a160d5-ab5d-72e1-8488-72c9dded7d95; accepted db80e8ff41e1d42edfd42c43afd62486ff26377a and 1804449b02bb39b685af3450fe782fd877247843. Reports .orchestration/1022b1-integration-review1.md and review2.md, diagnosis docs/tasks/multi-row-1022b1-full4.md and full5.md. Read-only reviews used code and submitted logs, not reviewer-run tests. No unresolved blocking findings.

## Batch boundary

R14/R29/R31/S23 available criteria integrated; only named external criteria parked in their reports. All remain partial; ledger 59 implemented / 47 partial / 36 none of 142; zero verified. M1 47/69: G00 1/4, G01 8/12, G02 11/18, G03 5/7, G04 7/10, G05 9/9, G06 5/5, G07 3/5, G08 0/3. Next eligible G02 R30 XF390 contracts, then G04 E08 XF390 references if earlier groups have no unblocked work. No deployment, 4317 restart, remote push or history rewrite. User mise.toml unchanged.

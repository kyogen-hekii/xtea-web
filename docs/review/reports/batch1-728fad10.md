# Batch 1/4 — available G01 XF290 criteria

Accepted code: `728fad10b039f84f2de682e92e21c5cbd2caaccb`, base `ed9d925`. Local integration only; no deployment, 4317 restart, remote push, history rewrite or original-source edit. User's untracked `mise.toml` preserved.

| Item | Reviewed candidate | Integration | Ledger |
| --- | --- | --- | --- |
| [S02](S02-8e873f13.md) | `8e873f133631` | `c5e82a2` | partial: XF390 |
| [S03](S03-c7cae5c3.md) | `c7cae5c319fc` | `30ce399`, `728fad10` | partial: XF390, native binary/S19, U17 |
| [S08](S08-3a2dd4c1.md) | `3a2dd4c19bb0` | `0f65747` | partial: U04, I04/I05, XF390 |
| [S09](S09-0ca23058.md) | `0ca23058228c` | `de25af3`, `586e345` | partial: I04/I05, XF390 |

## Integration disposition

Coordinator self-check and independent review are distinct. Independent read-only reviewer `01a15094-3f2d-7564-9f8c-d8b8402f91eb` accepted fixed `728fad10` in round 2, subject to current full gate; it did not run tests. Raw reports: worktree-root `.orchestration/1016b1-integration-review{1,2}.md`.

- S02/S03 merge retains selective reference activation, declared Fields, component `reportNullSources`, internal SQL keys and nonnullable-empty lookup.
- S03/S09 merge retains raw component reads and primary-lookup-only missing-row01.
- First full gate `.scratch/gate/de25af38cced.json` failed one S02 unit expectation: S09 source-backed missing-row01 replaces failure/rollback. Isolated the test on every squash tip (first three pass, S09 fails). `586e345` keeps no-AR traps and checks native01/shared parent persistence. Subsequent full gate `.scratch/gate/586e34551803.json` passed.
- RV-INT-01: primary getter identifier still collected unused numeric fields, causing NULL failures. Fresh implementer `01a150ae-5528-74e4-8b52-eea2adb508e8` removed blanket primary collection and added planner/actual-PDF/browser regressions in `728fad10`. Reviewer accepted the correction; no remaining findings.

**Final clean full PASS: `.scratch/gate/728fad10b039.json`** — unit **3541 passed, 1 skipped**; E2E **693 passed**; check/build PASS. This final verdict satisfies the review's outstanding integration condition. Gate JSON/logs are preserved under main `.scratch/gate/` and orchestration archive; no original compatibility claim.

## Progress and next

Ledger remains **47 implemented / 57 partial / 38 none (142)**; verified **0**. This batch completed available criteria, not the absent-owner portions of entire items.

M1: **37/69 implemented**. G00 0/4; G01 7/12; G02 5/18; G03 5/7; G04 7/10; G05 9/9; G06 4/5; G07 0/5; G08 0/3 (groups overlap).

Next earliest-group candidates: **R08** (R32 available), **R13/R14/R28** (XF290 available; R14 re-evaluates I07). Then R29/R30/R31/S22–S24 and E08 available XF290 criteria. Remaining product/external dependencies are not silently removed. Original distribution/GUI, Windows/Mac and recovery comparison remains unverified.

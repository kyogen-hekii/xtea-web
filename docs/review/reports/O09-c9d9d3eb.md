# O09 — 1113 checkpoint 2: system variants, retained XF200 reread and API projections (batch 1111a)

## Disposition

O09 stays `partial`. This checkpoint delivers slices W10, W11 and W12 of the reviewed M1 audit refresh. W12 is partial: 96 physical-column and 197 numeric-classification pointers remain.

- **Worker:** `01a1cdac-9c9d-70ec-8370-f27d52be6005`.
- **Independent reviewer:** `01a1aec8-7055-7725-b3c4-ae519571a97d`, checkpoint 2 rounds 1–2. **ACCEPT** at `c9d9d3eb`.
- **Integration:** `0a291a81`, `5594c308..c9d9d3eb`.
  - The comparison matrix was merged structurally with RTF's alarm conversions.
  - A coordinator re-pin followed (`546ba98a`): RTF changed one shared reader, application-o09-core-outcomes.test.ts (a stale Evaluator UPDATE returns 0, XFTableEvaluator.java:624–630). The four 1113a-system comparisons were re-audited and are unchanged.
- No product code.

## What it contains

All captures were taken with Temurin 8u512-b09, used only for captures (D17).

- **W10:** S14's native independent system-variant outcomes (driver-system-variants-1113a-reference).
- **W11:** the retained XF200 reread through the actual CALL route (driver-record-call-1113a-reference). No new finding.
- **W12:** native API core and Session scalar projections (driver-api-core-1113a-reference, driver-session-scalars-1113a-reference).
- **Guard:** the shared guard now verifies every recorded input asset hash, with historical XML pinned as immutable snapshots.

## Findings and coordinator dispositions

| ID | Difference | Disposition |
| --- | --- | --- |
| O09-1113A-09 | Short NEW variant ID: the original creates no row; the Web inserts. | Fix: refuse visibly, no row (FIX-1113b). |
| O09-1113A-10 | Missing physical control table: the original's getters return empty/0/0. | Fix (FIX-1113b). |
| O09-1113A-11 | Distribution candidate oldValue/list/null-clear differs. | Fix to the distribution version (FIX-1113b). |
| O09-1113A-12 | Nashorn overloaded `setError(false)` keeps the notice. | Fix (FIX-1113b). |
| O09-1113A-13 | CHECK Session attributes survive caller failure, cancel and rollback. | Fix (FIX-1113b). |
| O09-1113A-14 | The original overflows the stack on deep nested cached scripts. | Waits on D19. |
| O09-1113A-15 | Nested empty cancel continues natively. | Fix if still open after RTF (FIX-1113b). |
| O09-1113A-16 | Missing/malformed lookups return defaults natively. | Fix (FIX-1113b). |
| O09-1113A-17 | Duplicate lookup picks a scan-order row. | D16(a) category 1: the Web keeps refusing. |
| O09-1113A-18 | Native scalar coercion leniency; integer overflow. | Fix the leniency; overflow is D16(a) category 1. |
| O09-1113A-19 | Missing calendar: empty-list arithmetic. | Fix (FIX-1113b). |
| O09-1113A-20 | 1868-09-07 formats as Meiji 01. | Fix (FIX-1113b). |
| O09-1113A-21 | formatDate normalizes, returns empty, or uses today. | Fix the first two; today's date waits on D18. |

## Review findings

| ID | Finding | Fix |
| --- | --- | --- |
| RV-O09-1111A-06 | W12's XML input hashes were not verified. | The shared guard verifies all recorded input assets. |
| RV-O09-1111A-07 | malformed-float called the Integer getter. | Calls the captured Float getter on both routes. |

## Gate evidence

- Integration full gate `546ba98a0552` PASS: units 16,359 passed, 116 expected failures, 4 skipped; browser 1,573 passed. This gate also provides the full browser coverage for the earlier O09 1113 checkpoint (8780a06c), whose own gate stopped at a load timeout.

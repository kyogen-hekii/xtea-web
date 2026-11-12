# M1 acceptance follow-ups — XF110 grouping, native numeric empty writes, restore with a real server restart, and the Mac runbook (R11, O03, O06; G03.2, G07.4)

## Disposition

Closes the acceptance follow-ups that the reviewed M1 criteria audit assigned to R11 (G03.2), O03 and O06 (G07.4). Ledger statuses do not change: R11 and O03 stay `implemented`, O06 stays `partial` (actual Mac success is after M1).

- **Branch:** `task/acc-1111a`; task record docs/tasks/M1-acceptance.md.
- **Worker:** `01a1cec6-1646-7046-9c0a-ceaaed1564af`.
- **Independent reviewer:** `01a1cef2-fcf0-75b4-8702-1f6d2f228ffe`, rounds 1–5. **ACCEPT** at `06a867f3`; `e3e3aa81` only re-audits two O09 Evaluator reader pins.
- **Integration:** `e9300c96` on `integrate/1111b`, `4eb5b9bb..e3e3aa81` with identical hunks.

## What it contains

- **R11, XF110 batch grouping:** NULL keys, exact high-precision decimals, zero and multiple groups, and successor rollback, through real query → NEXT → CHECK → UPDATE.
  - Following the original captures (D17, O09-1111A-10): a SQL-read numeric NULL groups with zero (XF110_SubList.java:6561–6596).
  - A setter-assigned empty value and negative zero stay distinct groups (XF110_SubList.java:5685–5695, 1527–1545, 6635–6641; XFUtility.java:1005–1051).
  - Numeric group keys beyond 15 significant digits are refused visibly with their position (O09-1111A-11, D16(a) category 1).
- **Native numeric empty writes:** an empty numeric value becomes zero only in SQL parameters, as the original does when writing (XFUtility.java:902–923; XF110_SubList.java:7417–7437). Events, rebinds and nullable checks still see the empty value. The same rule applies on the XF200, XF110, XF310, Evaluator and operation-form TableOperator write paths. Import and raw SQL checks stay strict.
- **O03:** a backup restored to a different storage root, followed by a real server process restart (new PID), then a design edit, an entry and an inspected PDF (tests/e2e/project-backup-restart.spec.ts).
- **O06:** a Mac runbook with per-step unverified result fields (docs/handoff/issues/O06-mac-runbook.md). The Windows run is not counted as a Mac pass.

## Review findings

| ID | Finding | Fix |
| --- | --- | --- |
| RV-ACC-1111A-01 | The numeric key adapter erased setter origin and the negative-zero sign. | Grouping uses the native internal strings: setter empty and `-0.0` stay separate groups. |
| RV-ACC-1111A-02 | A literal empty numeric assignment failed scalar validation before grouping. | Native empty numeric values are accepted and written as zero in SQL parameters only. |
| RV-ACC-1111A-03 | The SQL-only conversion leaked into AU rebinds and Evaluator validation. | The conversion is confined to SQL parameters; events, rebinds and checks see the empty value. |
| RV-ACC-1111A-04 | Evaluator DELETE built and validated an unused INSERT/UPDATE payload. | DELETE checks BD errors and uses the key and update counter only, as the original does. |

## Gate evidence

- Focused at `06a867f31079` (project-backup-restart, project-backup, batch-grouping, r12-record-crud, aggregate-review, table-evaluator, table-operator-write): browser 35 passed; its one unit failure (stale O09 reader pins) is fixed by `e3e3aa81`.
- Integration full gate `e9300c960e2c` PASS: units 14,548 passed, 4 skipped; browser 1,520 passed.

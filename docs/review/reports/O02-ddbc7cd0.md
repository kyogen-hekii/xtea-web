# O02 — Derby DEFAULT functions, LIKE and shared text comparison (batch 1106b)

## Disposition

O02 stays `partial`. Batch 1106b continued the open case 7 of batch 1106a (docs/review/reports/O02-01632852.md). Cases 1 and 4 stay on D15, and case 6 stays on D2 and D11.

- **Branch and worktree:** `task/o02-1106b`, in worktree `o02-1106a` (recreated), from main `3c2c1049`. Review range `3c2c1049..ddbc7cd0`.
- **Worker:** `01a1acd1-eb2a-752b-8146-90913abc2743` (Sol high), 3 turns; turn 3 ran on the Codex Fast tier.
- **Escalation:** `01a1ad67-f3ec-7722-a040-b4b39403afa6` (Sol xhigh, Fast), 1 turn, for RV-05.
- **Independent reviewer:** `01a1ad08-fa2d-7709-b8fe-c18f8af2f7e5` (Sol xhigh), 3 rounds. **ACCEPT** at `ddbc7cd0`.
- **Integration:** squash `e2bd6251` on `integrate/1106b`; content identical to `git diff 3c2c1049 ddbc7cd0`.

## Case 7 sub-items (docs/tasks/O02.md, "Batch 1106b")

For each form, the worker first checked from the Derby grammar and binder whether the original accepts it in a column DEFAULT.

| Item | State |
| --- | --- |
| 1 Datatype wrappers and extractors | done for extractors and non-temporal wrappers. Open: the temporal-character profiles. |
| 2 SYSFUN and JDBC functions | done: escaped LENGTH, CURDATE and CURTIME, CONCAT, eight SYSFUN methods, and source-exact fdlibm EXP, LN and LOG with the origin notices retained. Open: the remaining math functions and timestamp arithmetic. |
| 3 Wider CASE and CAST | done: IN, BETWEEN and WHEN lists, mixed CASE results, BOOLEAN casts, CLOB CAST lineage, and LIKE/ESCAPE. Open: other CAST profiles and mixed coercions. |
| 4 Dynamic exact-numeric and UTF-16 adapters | done for the supported numeric and string families. |
| 5 Java routines and UDTs | blocked: the routine catalog, signatures, classes, bodies and UDT mappings are missing material. |
| 6 XML | open: the original accepts nested XML, and the shared carrier and adapter are not built yet. |

The shared helpers for runtime predicates live in `packages/storage/src/sql-native-functions.ts`:
- `sqlNativeCompareText`, `sqlNativeCompare` and `sqlNativeLike`;
- registered in SQLite as `xtea_sql_compare` and `xtea_sql_like`.

S30 adopted them in this batch.

## Review findings and fixes

| ID | Finding | Fix |
| --- | --- | --- |
| RV-01 | Dynamic NULLIF compared UTF-16 blobs instead of using blank-padded comparison | typed comparison for non-numeric NULLIF |
| RV-02 | COALESCE converted unselected arguments to the result type | eager evaluation, conversion only after selection |
| RV-03 | No operator-boundary setWidth for DECIMAL; DOUBLE −0 printed as `-0.0` | `BinaryOperatorNode` width and scale per result; zero normalization |
| RV-04 | String ordering by trimmed JavaScript order instead of SQL blank padding | virtual blank padding in UTF-16 units |
| RV-05 | LIKE recursed once per `%`, refusing valid long `%` runs | collapse runs; a suffix of only `%` returns TRUE (`Like.java:186–194`) |

## Gate evidence

- **Focused at `b70163fc7e15`** (base `3c2c1049`; application-apply, sql-console, field-values, legacy-data, runtime, project-backup, modeler-fields): PASS. Browser 34; units 8,566 passed, 4 skipped.
- **Focused at `ffe38b149f3c`** (same specs): PASS. Browser 34; units 9,044 passed, 4 skipped.
- The final fix `ddbc7cd0` (+142) was verified by unit runs, by review, and by the integration full gate.
- **Integration full gate at `70697a3d0cf0`** (O09, O02 and S30): PASS (`../.orchestration/gate-archive/1106b/70697a3d0cf0.json`). Units 10,527 passed, 4 skipped; browser 1,501 passed (1,496 parallel, 5 exclusive), no retries or skips, exact inventory. main was fast-forwarded to `70697a3d`.

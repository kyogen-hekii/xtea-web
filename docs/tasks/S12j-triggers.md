# S12j — Trigger effects on generated workspace writes

Base: `aaaec071` (`task/s12b-compose`). The first PUT in the publication-widening browser case tried to update a table that now had an external audit trigger. The ordinary workspace write policy rejected that whole table. Once that PUT succeeded, the second PUT exposed a separate 422 (`単票の操作IDを確認してください。`): it lacked the positive attempt header used by the first PUT. The fixture now sends `recordSeedHeaders()` on both successful writes. The CHECK, schema, row, audit and publication assertions are unchanged.

## Merge contract

- Only the generated record statement acquires trigger write authority; this does not widen TableOperator, Evaluator, independent execution, numbering, or arbitrary borrowed SQL. The current credential policy still applies. Trigger targets must be ordinary same-project MAIN model tables with a mergeable logical key, or ordinary unmanaged MAIN rowid tables with a verified baseline identity. No managed metadata or imported-data table is enrolled. Unsupported programs or targets fail visibly, with no legacy retry.
- Trusted TEMP recorders capture actual operations and row images in the same SQLite savepoint. The direct write keeps its normal history and version; additional operations get history with before/after images and advance every touched key (both old and new on a key move). Unmanaged versions use the distinct `@sqlite:<table>` namespace and exact string-encoded rowids. The operation log also accounts for inserts subsequently deleted and other net-zero operations.
- Triggered work takes the full dependency fallback described in [FIX-1124d §3](FIX-1124d.md), plus exact unmanaged rowid and per-table trigger-order validation. This deliberately may conflict on an unrelated peer write. Triggered work does not get to skip the writer-lease generation check.
- Main SQLite has no Node `ENABLE_TRIGGER` binding. Within the validated writer transaction, affected triggers are removed, model changesets and exact unmanaged row operations are applied, and original definitions are restored in per-table registration order before the receipt is written. An error rolls back schema, data, versions, history and receipt together. Main never reruns trigger bodies. A disposable aggregate CHECK trial is still a separate scratch image; it does not enlist or publish effects.
- Refusals include indirect/hidden relations, attached writes, protected metadata and credentials, FK participation in this lane, generated/hidden columns, allocator state, rowid-changing model SQL, transaction-wide trigger rollback, unsupported functions, and unverifiable trigger order/row identity. Historical non-trigger FK behavior is unchanged.

## Impact and evidence

| Change | Consumer | Verification |
| --- | --- | --- |
| Generated record dispatch, no legacy fallback | Published native record PUT; normal record and aggregate writes | Exact `working audit` browser case; entire `application-apply.spec.ts`; `application-apply.test.ts`, `application-aggregate-numbering-delete.test.ts` |
| Captured effects and writer-transaction restoration | SQLite image/port, conflict and cancellation | S12j tests in `sqlite-session-workspace.test.ts`: INSERT/UPDATE/DELETE, nested model-to-audit effects, exact nondeterministic BLOB replay, concurrent model/rowid edits, net-zero/tombstones, failed receipt, `RAISE(FAIL)`, savepoint rollback, discard, and unsupported schemas |
| Scope, authorization and unaffected operator lane | Port, coordinator, TableOperator | `sqlite-session-workspace.test.ts`, `application-transaction-coordinator.test.ts`, `application-table-operator-write.test.ts` |

Build and `npm run check` passed. Port 4441, one Playwright worker: publication case **1/1**, full `application-apply.spec.ts` **9/9**. Focused S12j units **11/11**; five containing/direct-consumer unit files **393/393** (`--maxWorkers=2`). The guard recorder saw no events in the focused or browser runs; the containing units produced two intentional `XF200 mixed or unregistered frame` refusals from the `mixed child` negative controls, and no ordinary hits. No full gate or independent review was run.

## Inventory only — other schema limits

| Input / creation route | Foreign-key participation | Generated columns | AUTOINCREMENT |
| --- | --- | --- | --- |
| CONCEPTWARE MfgOrder160627 original Derby sample | 0 imported key-column mappings across 58 `XEAD` business tables | 0 generation declarations in the column catalog | 0 Derby identity increments (the analogous native mechanism) |
| MfgOrder and checked-in `.xeaf` fixture imports | XML `Refer` and `Relationship` are model data, not physical FKs on runtime publication; legacy row import emits `STRICT`, ordinary columns, and the declared PK only | `TypeOptions=VIRTUAL` is a model/script field, not a SQLite generated column; legacy row import does not copy generated/default expressions | Native allocation not copied; model numbering is distinct |
| Authored model → runtime publication, including CREATE TABLE text import | Fresh runtime DDL does not synthesize FKs; text importer consumes FK syntax with an explicit “ignored” notice | Fresh publication skips virtual fields; text importer rejects GENERATED/IDENTITY rather than lowering to an ordinary field | Fresh runtime DDL emits no allocator clause |
| Modeler SQLite DDL output | **Yes**: eligible design relationships become real FKs (`packages/model/src/modeler-ddl.ts`, `foreignClause`). This is the separate Modeler export/inspection path, not fresh runtime publication | No generated column emitted | No AUTOINCREMENT emitted |
| Externally authored SQLite / synthetic D7 fixtures | **Yes** | **Yes** | **Yes** |

The Derby inspection used a scratch copy of the archived DB and the bundled Derby 10.4.2.0 driver; JDBC `getImportedKeys` and `SYS.SYSCOLUMNS` supplied the counts. The original DB was not opened or changed. Import/publication evidence: `docs/legacy-data.md`, `packages/storage/src/legacy-data.ts` (STRICT table DDL), `packages/storage/src/application-migration.ts` (fresh DDL vs retained clauses), and `packages/model/src/sql-ddl.ts` (CREATE TABLE importer). D7 examples: `application-migration-objects.test.ts` and `application-migration-table-sql.test.ts`. Retention of previously external DDL is distinct from creation by the normal model path. No behavior for these other schema classes changed.

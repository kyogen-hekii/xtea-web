# Unit-test speed plan

Created 2026-10-28 from a read-only analysis of the gate unit logs (full runs `98de993599a6` on a quiet machine and `3a6d013cacce` under load). The user approved items 1–4 below. Changing the focused gate's unit selection was **rejected**: focused and full gates keep their current unit scope.

## Goal and rules

- Bring the unit stage on a quiet machine from about 740 s toward 350–450 s, and remove timeouts that are caused only by machine load.
- Do not weaken any assertion or coverage. Do not raise any timeout or budget. Fix load timeouts structurally.
- Do not select tests by sample IDs. Production changes keep their behavior and contracts; only speed changes.
- Each phase is its own branch, independent review, focused gate and integration.

## Measured findings

- **Who uses the time.**
  - `packages/storage` takes 96% of unit time.
  - 3,631 tests (63% of the total) take 0.3–1 s each. This fixed cost per test matters more than the handful of slow tests.
  - The 4 workers are always busy, so the wall time is about the summed test time ÷ 4.
- **A. Checkpoint backup.** Every apply checkpoint starts a Node child process for the backup (`packages/storage/src/sqlite.ts:68-84`, called from `application-store.ts:730-740`). The gate history steps up when this was introduced (`4460dfc7`): about 29% more time per test.
- **B. Operator reads.** Every TableOperator/TableEvaluator read runs `spawnSync` with a 2 s deadline that includes Node startup, and serializes the DB through stdin (`application-operator-isolate.ts:144-166`). Under load, startup alone can exceed the deadline. This caused the false "SQLite実行時間の上限" failure in XF290 direct `lateFailure`.
- **C. Seeding.** Seed rows are committed one by one, at 11–14 ms per insert: `application-prompt-list-edge.test.ts:108,147-148`, `application-filter-review.test.ts:29-48`, `application-filter-floating.test.ts:80-99`, `apps/server/src/project-assets-review.test.ts:35,408`.
- **D/E. Per-test and per-call setup.** Every test creates a fresh project: mkdtemp → create → save → apply → seed. Every runtime call reopens the DB and re-parses the active definition (`index.ts:705-751`, `application-store.ts:520`).
- **F/G. Per-row script cost.**
  - A new async QuickJS module and VM, plus a 25 KB prelude, for each frame.
  - The full field definitions are sent with every row.
  - Scripts are re-evaluated and report bindings re-parsed with acorn for every row (`application-rule-execution.ts:730-732,1436-1456`, `packages/model/src/script-bindings.ts:17`).
  - Together these cost 8–15 ms per row in the 1000-row tests.
- **J. Temp directories.** `%TEMP%` held about 1.09 million `xtea-*` test directories, because tests do not remove what they create (421 `mkdtempSync` sites and 86 `rmSync` calls).

## Phases

### TS1: low-risk test and tooling changes, plus measurement

1. Seed inside a single transaction in the files listed under C. Audit other per-row seed loops in unit tests and convert them too. The rows must stay identical.
2. Give each unit run its own temp root:
   - in vitest config or global setup, point `TMP`, `TEMP` and `TMPDIR` to `.scratch/unit-tmp/<run>`, and remove it at teardown;
   - make sure the gate's unit stage and `npm run test` both use it;
   - where a test's own cleanup is trivial, add it.
3. Measure, and record the numbers in this document. Instrumentation must stay out of production behavior: use a test-only environment flag, or keep it uncommitted.
   - Run 4 representative files on a quiet machine: report-argument-contracts, option-delete, filter-review, table-operator. Count child-process launches (checkpoint and isolate) and commits per file.
   - Collect the `experimental.importDurations` output.
   - Take a CPU profile of RV-03 (`application-header-read-count.test.ts`) and R25-RV-01 (`application-filter-floating.test.ts`).
   - These numbers size TS2 and TS3.

### TS2: persistent helpers for the checkpoint backup and isolated reads (production, medium risk)

- Replace the per-call child processes A and B with long-lived helpers that are called synchronously, for example through `Atomics.wait` or a synchronous pipe. Keep the same backup method, lock order and OS-level hard deadline.
- The read deadline must exclude helper startup.
- On a deadline, kill and restart the helper.
- If the helper crashes, fall back to the current spawn.
- Tests must cover deadline, kill, restart, crash fallback and concurrency, and confirm that budgets and results are unchanged. Mac operation still needs to be checked.

### TS3: per-row script cost and setup caching (core runtime, higher risk)

Use TS1's profile to choose the changes:
- memoize the pure `retainedScriptBindings`;
- register field definitions once per VM and send only values per row;
- cache the parsed active definition by revision and content hash;
- measure whether async WebAssembly modules can be pooled.

Then add template project snapshots for the high-count matrix files:
- report-argument-contracts;
- report-transactions;
- evaluator-header-detail-report;
- check-list-header-detail-report;
- report-prompt;
- option-delete;
- list-actions.

Create, save, apply and seed once per definition hash, then copy into a fresh root for each test. Tests that check apply itself keep the real path.

## Out of scope

- The focused gate's unit selection.
- Raising timeouts.
- `isolate: false` and test-only `synchronous=OFF`, unless TS1's measurements show they matter. Each would need its own decision.

## TS1 measurements

Measured 2026-10-28 23:02–2026-10-29 00:11 JST on Windows 11 Pro 10.0.26200, Ryzen 5 7640HS (6 cores/12 logical), Node 24.19.0, Vitest 4.1.11. These are individual `npm run test -- <file> --maxWorkers=1` runs, not a full gate. Baselines used a new manually created scratch temp directory; after runs use the new per-run temp setup. No test assertion, timeout, SQLite durability setting or Vitest isolation setting was changed. The machine is shared and visibly got busier during the first after runs; the later measurements are included rather than presenting a load-driven speedup as a controlled result. Times below are Vitest's **test-body totals**, not full process wall time; import and teardown are excluded.

| File (`packages/storage/src/` unless stated) | Before (s) | First after (s) | Later after (s), if repeated |
| --- | ---: | ---: | ---: |
| `application-report-argument-contracts.test.ts` | 103.52 | 150.51 | — |
| `application-option-delete.test.ts` | 35.30 | 52.45 | — |
| `application-filter-review.test.ts` | 150.00 | 151.41 | 96.31 |
| `application-filter-floating.test.ts` | 265.91 | 326.53 | 189.52 |
| `application-prompt-list-edge.test.ts` | 44.07 | 1.56 | — |
| `apps/server/src/project-assets-review.test.ts` | 15.77 | 13.22 | — |
| `application-column-values.test.ts` | 6.37 | 4.37 | — |
| `application-field-options.test.ts` | 2.42 | 1.49 | 1.61 |
| `application-native-binary.test.ts` | 7.86 | 7.01 | — |
| `application-table-evaluator.test.ts` | 17.69 | 14.17 | — |
| `application-table-operator.test.ts` | 41.96 | 39.86 | — |
| `application-subdb-header-batch.test.ts` | 12.53 | 8.00 | — |
| `subdb.test.ts` | 6.15 | 4.09 | — |
| `numbering-key-upgrade.test.ts` | 22.90 | 16.02 | — |
| `application-reference-report.test.ts` | 21.47 | 13.71 | — |
| `application-subdb-evaluator.test.ts` | 6.86 | 4.81 | — |
| `application-reference-migration.test.ts` | 0.920 | 0.689 | — |
| `header-detail.test.ts` | 34.47 | 21.49 | — |

All listed after runs passed. A separate two-worker compatibility run of `project-backup-review`, `application-numbering`, `application-apply`, `application-table-operator-write`, server `auth` and `unit-temp` passed 131 tests across six files (51.38 s Vitest duration; root removed). The first `application-subdb-header-batch` baseline with the **unprefixed** long scratch path failed opening SQLite; the reported 12.53 s baseline is the passing run with a Windows extended-length `\\?\` temp path. The prompt-list final after run and the later field-options run also exercise their new per-test cleanup. First after wall times for the four representative files were respectively 159.34, 59.97, 158.52 and 44.60 s; baseline wall times were 108.91, 39.63, 154.58 and 47.23 s. Raw local logs and profiles are under `.scratch/ts1/` and are not gate evidence.

### Child launches and commit-boundary counts

Four separate one-worker **post-TS1** runs used an uncommitted `.scratch/ts1/count-config.ts` and test-only setup to wrap Node's child-process and SQLite methods. The counters observe checkpoint `execFileSync` calls in `sqlite.ts`, operator-isolate `spawnSync` calls, successful explicit SQL `COMMIT`, and successful write/DDL statements executed with SQLite autocommit enabled. `PRAGMA user_version` and outer savepoint releases are included when they execute outside a transaction. All four completed with the full test count. No other `execFileSync` or `spawnSync` calls were observed in these workers.

| File | Checkpoint launches | Operator isolates | Explicit SQL commits | Autocommit write/DDL | Total observed boundaries | On-disk DB | In-memory DB |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| report-argument-contracts (287 tests) | 290 | 0 | 5,573 | 589 | 6,162 | 6,147 | 15 |
| option-delete (102 tests) | 102 | 0 | 1,788 | 219 | 2,007 | 1,992 | 15 |
| filter-review (32 tests) | 36 | 0 | 1,658 | 20,078 | 21,736 | 1,712 | 20,024 |
| table-operator (19 tests) | 24 | 433 | 287 | 43 | 330 | 315 | 15 |

These are **SQL-level logical boundary counts**, not a native SQLite commit-hook or fsync count: explicit read-only commits are counted; a successful autocommit write statement is counted even if `IF NOT EXISTS`/`OR IGNORE` did not modify pages; backup internals and commits in child processes are not observed. Node's `node:sqlite` API does not expose a commit hook, so exact physical SQLite commits remain unverified without native tracing/instrumentation. The filter-review result includes the transient in-memory evaluation databases (not 20,024 disk commits); its autocommit writes include 11,440 `INSERT INTO results` calls. The measurement wrappers did not modify SQL or timeout/budget behavior. Under heavier load the first instrumented table-operator run completed the synchronous matrix but Vitest reported its existing 30 s timeout at 31.25 s; a later one-worker run passed all 19 with the same 24/433 and 330 counts. No timeout was raised.

### Import durations

On a separate instrumented `application-report-argument-contracts` run, `--reporter=default --experimental.importDurations.print --experimental.importDurations.limit=30` printed the following top 30. This was during the busier interval; total is inclusive, so totals across modules are not additive. Vitest reported 5.82 s summed self / 31.31 s summed inclusive and a 7.31 s slowest inclusive import.

| Module (paths abbreviated) | Self (ms) | Total (ms) |
| --- | ---: | ---: |
| `application-report-argument-contracts.test.ts` | 193 | 7,310 |
| `packages/storage/src/index.ts` | 685 | 6,990 |
| `packages/storage/src/workspace-files.ts` | 215 | 3,700 |
| `packages/model/src/index.ts` | 1,390 | 2,790 |
| `packages/storage/src/application-runtime.ts` | 274 | 1,300 |
| `packages/storage/src/application-execution.ts` | 195 | 1,020 |
| `packages/storage/src/application-rule-execution.ts` | 206 | 996 |
| `packages/model/src/application.ts` | 412 | 779 |
| `packages/storage/src/application-system-variants.ts` | 35 | 696 |
| `packages/storage/src/application-store.ts` | 127 | 661 |
| `packages/storage/src/application-table-operator.ts` | 100 | 551 |
| `packages/storage/src/application-report-pdf.ts` | 18 | 543 |
| `packages/storage/src/application-operator-sql.ts` | 205 | 449 |
| `packages/storage/src/application-migration.ts` | 123 | 441 |
| `packages/storage/src/application-record-values.ts` | 42 | 315 |
| `@pdf-lib/fontkit/dist/fontkit.umd.js` | 263 | 263 |
| `pdf-lib/cjs/index.js` | 262 | 262 |
| `packages/storage/src/application-operator-typed-sql.ts` | 75 | 244 |
| `packages/storage/src/application-reference-predicate.ts` | 37 | 231 |
| `packages/storage/src/application-fixed-where.ts` | 74 | 195 |
| `packages/legacy-import/src/index.ts` | 117 | 186 |
| `packages/storage/src/application-report-adapters.ts` | 32 | 185 |
| `packages/storage/src/application-script-environment.ts` | 171 | 176 |
| `zod/index.js` | 173 | 173 |
| `node-sql-parser/index.js` | 168 | 168 |
| `packages/storage/src/application-report-graphics.ts` | 20 | 153 |
| `packages/model/src/report-definition.ts` | 41 | 144 |
| `tests/fixtures/report-arguments.ts` | 24 | 129 |
| `packages/model/src/model-maintenance.ts` | 16 | 126 |
| `packages/model/src/modeler-classifications.ts` | 123 | 124 |

### CPU profiles and sizing

A test-only Vitest setup used Node's inspector `Profiler.start` in `beforeAll` and `Profiler.stop` in `afterAll`; profiles cover test bodies and fixture setup, not the separate backup/isolate processes. Samples and their time deltas are attributed to the top frame, including native work, waiting and scheduling; these are not isolated CPU-cycle or helper-startup measurements.

- `application-header-read-count.test.ts`, both `RV-03 initial` cases: 35.16 s sampled; QuickJS WASM frames together 26.96 s (76.7%). Largest individual self frames were WASM `[222]` 2.48 s (7.05%), `[464]` 1.97 s (5.61%), `[24]` 1.29 s (3.67%); `RuleExecution.bind` 1.28 s (3.64%), WASM `[652]` 1.26 s (3.59%), `states` 0.67 s (1.90%), native `prepare` 0.38 s (1.08%), native `spawn` 0.35 s (0.99%). QuickJS JS wrappers together were another 1.77 s (5.0%).
- `application-filter-floating.test.ts`, one `R25-RV-01 FLOAT XF100 ordinary/retained` case: 39.32 s sampled; QuickJS WASM frames together 24.60 s (62.6%), JS wrappers another 2.43 s (6.2%). Largest individual self frames were WASM `[221]` 2.57 s (6.53%), native `exec` 1.44 s (3.66%), `RuleExecution.bind` 1.41 s (3.59%), WASM `[23]` 1.29 s (3.27%), `[464]` 1.22 s (3.09%), `[652]` 1.16 s (2.95%), `states` 0.85 s (2.16%), native `prepare` 0.77 s (1.95%) and `DatabaseSync` 0.66 s (1.65%). WASM symbols are unnamed; do not infer their exact internal operations from the numbers.

**TS2 sizing:** medium-to-high risk, roughly 6–10 engineering days plus platform validation, split into a checkpoint-helper increment (roughly 2–3 days) and isolated-read helper/deadline/crash/restart increment (roughly 4–6 days). The 290/287 report checkpoints and 433 operator isolates in 19 tests justify both paths; profiles above do not quantify child CPU or individual startup time. Preserve synchronous ordering, backup semantics and hard OS deadlines; test concurrent ownership, startup exclusion, kill/restart, crash/fallback and Windows/Mac operation.

**TS3 sizing:** higher risk, roughly 10–17 engineering days plus broad compatibility/performance validation. Start with pure binding memoization and measured per-row transfer/VM work, then definition-cache invalidation and snapshot fixtures as separately reviewable increments. WASM dominates the two profiles, but anonymous frames do not establish that any proposed cache or pool is safe or will deliver a particular speedup; measure each change without weakening the guest budgets or assertions. Template copies must exclude apply-path tests and preserve isolation/numbering behavior.

### Focused scope and existing consumers

| Changed surface or shared behavior | Affected consumers / operations searched | Exact evidence / focused selection | Exclusion reason |
| --- | --- | --- | --- |
| Transactional seed loops, including legacy asset migration | Four finding-C fixtures; other direct unit loops and synthetic legacy/binding fixtures; `project-assets.spec.ts` has the corresponding legacy identity and over-quota UI flows | Every changed unit file is in the timing table and passed; focused browser cases `project-assets.spec.ts` matching `migrated legacy identity|over-quota restored assets` | Other changes are unit-only fixture construction; no production/browser code or browser fixture imports changed. Loops exercising intermediate writes, revision-dependent API operations or already inside a transaction were not folded together. |
| Shared Vitest temp lifecycle and inherited `os.tmpdir()` | All unit workers, nested Node children, SQLite paths and cleanup; both npm and the gate invoke `vite.config.ts` | `packages/storage/src/unit-temp.test.ts`; `node --test tools/gate-unit-temp.test.mjs` exercises actual npm/gate-style commands, two workers sharing one root, concurrent isolated runs, failed run, Windows long paths and an intentionally open SQLite DB; storage/server project-backup, system-variants and `data-boundaries` (including its child-process project read) passed individually, as did the separate two-worker backup, numbering, apply, operator-write and auth run | Browser processes use Playwright's config, not this Vitest setup. Abrupt process termination and real Mac operation remain unverified; full unit/E2E regression is pending integration. |

The gate requires an explicit spec even for a unit/tooling-only diff. The asset cases are the closest direct compatibility smoke for the changed legacy asset seed; they are not evidence of any changed production behavior. Recommended focused command (not run in TS1):

```powershell
$env:XTEA_TEST_WORKERS='2'
npm run gate -- --focused --spec tests/e2e/project-assets.spec.ts --grep 'migrated legacy identity|over-quota restored assets' --reason 'Transactional legacy asset fixtures and shared unit-temp lifecycle; exercise identity restore and over-quota recovery alongside affected units'
```

The fixed preflight runs automatically. Focused success would be review evidence only; a fresh full gate on the integration tip remains required.

# S12e — retained screens (Area B)

Base: `origin/task/s12b-compose` at `b35ea779dc2aa3fdd29a459c11efab215a6addba`.
Branch: `devin/s12e-retained`.

The host switch remains publicly OFF. The temporary local `XTEA_S12_FORCE_HOST`
override in `apps/server/src/app.ts` is used only for forced-ON reproductions and
is excluded from every commit.

## Environment and baseline

- Resolved `Stale installed package hash: node_modules/d3-color` without bypassing
  validation or changing reviewed hashes: the blueprint's `npm install --no-save
  --package-lock=false` installed unlocked `d3-color` 3.1.1, while the base lock
  and inventory require 3.1.0. `npm ci` restored the locked tree and the reviewed
  hash. `docs/distribution/materials.json` and `package-lock.json` are unchanged.
- Baseline `npm run build` passed after `npm ci`; the distribution stage verified
  extraction of 302 files. Log: `.orchestration/s12e-retained/baseline-build.log`.
- Installed the documented browser artifact with `npm exec playwright install
  chromium`; Chromium and its headless shell (Playwright build 1243) are now
  available under `/home/ubuntu/.cache/ms-playwright`.
- The first scoped browser attempt did not execute tests because Chromium was
  absent. After installation, the forced-ON scoped run executed 5 tests: 3 failed,
  2 passed. The two `batch-update` cases passed; the failures are the two invalid
  edit-message assertions and the 251-row continuation assertion in
  `batch-list.spec.ts`. Log: `.orchestration/s12e-retained/step1-browser-postinstall.log`.
- Forced-ON focused Vitest baseline: 10 passed, 2 failed, 40 skipped. The failures
  are the two `W1f real aggregate add XF110` expectations in
  `apps/server/src/workspace-aggregate-addition.test.ts` (expected `selection`,
  received `batch`). That test explicitly enables Session workspace roots before
  app creation, so it does not exercise the local override. It is not among the
  assigned T4/T1 row IDs; ownership is not assigned by this handoff and remains
  for cross-area triage.
- The owner-close guard recorder created no log for the focused Vitest or browser
  runs: 0 recorded guard hits. The recorder writes only on an unported-guard
  event.
- `npm run check` reached `vp check` and stopped on formatting in
  `packages/storage/src/application-execution.ts`; that file is unchanged in
  Group E1 and differs from the requested base through earlier branch work. T4
  rows 29–31, 33–34, and 146–147 are closed; rows 280–281 still fail and other
  assigned rows remain open.

## Change → consumer → test impact

| Change | Consumer | Test/evidence |
| --- | --- | --- |
| Mark recoverable retained XF110 batch-reply validation/refusal messages as errors in `BorrowedXf000Execution.#subList`, while leaving the legacy `ScriptExecution` path unchanged. | The `BatchDialog` is consumed by `apps/web/src/ExecutionBatch.tsx` through `ExecutionMessage`; error severity renders the alert expected by retained edit validation. | Exact browser acceptance: `tests/e2e/batch-list.spec.ts` cases `BatchBrowser` and `OtherBatchBrowser` assert the input-digit error alert and retry. Source-level regressions: `packages/storage/src/application-borrowed-batch.test.ts` and the switched case in `application-list-lifecycle.test.ts`; OFF consumer coverage: `application-batch-navigation.test.ts`. |
| Preserve retained edit validation alerts and the status after a valid draft-only `batchEdit`; do not classify CHECK's field-state summary as a second page alert. | The `BatchDialog` is consumed by `apps/web/src/ExecutionBatch.tsx` through `ExecutionMessage` and the `FieldStateMessages` controls. | `tests/e2e/batch-list.spec.ts` asserts both the invalid-input alert and the later unsaved-draft status; `tests/e2e/batch-update.spec.ts` guards against duplicate summary/field alerts. |
| Remove the accidental 200-row total cap from the switched XF110 server-owned selection set and NEXT dispatch; preserve the separate 200-row contract for non-batch RETURN_ROWS. | `application-workspace-execution.ts` validates batch replies; `BorrowedXf000Execution.#selection` accumulates page deltas and starts `#subList`; `ExecutionBatch.tsx` selects each visible page. | `tests/e2e/batch-list.spec.ts` has the 251-target cross-page test. `packages/model/src/execution.ts` documents that XF110 has a server-owned target set with no business cardinality cap, unlike other frames. |
| Route retained XF100 `ProcessRowIfOnlyOne` detail rows through the auto-selection reply rather than direct list close (incomplete WIP). | `BorrowedXf000Execution.#selection` produces `autoSelection`; `WorkspaceExecution` consumes it through the retained selection/reply dispatcher and invokes `DetailFunction`. | `tests/e2e/initial-continuation-review.spec.ts`: row 280 still fails at line 154 (`child 1` absent); row 281 shows `row1 updated` after this change but fails the query-count assertion (1 received, 2 expected). |
| Keep a distinct retained XF310 detail scope bound to each row snapshot between initial load and CHECK. | The `nativeAggregateRead` path in `loadBorrowedAggregateAsync` is consumed by `BorrowedXf000Execution.#aggregate`, then `AggregateFrame.validateRetainedCheck`; switch-OFF reads do not supply `nativeAggregateRead`. | `tests/e2e/clob-detail-review.spec.ts` preserves the unchanged Web/imported XF310 CLOB assertions (2 target cases pass ON); the containing four-case spec passes ON/OFF. Direct consumer suites are recorded below. |

Retained batch presentation changes are limited to `BorrowedXf000Execution.#subList`; switch-OFF `ScriptExecution` is not edited. The 251-target case now passes its full NEXT/edit/PREV/restore journey. A separate retained XF100 detail auto-selection change is still incomplete: the post-write test displays the child-updated row, but its retained-query count is one instead of two, and the initial-list child message is not rendered. T4 rows 146–147 are now closed: retained XF310 aggregate reads previously reused one live detail scope across rows while storing copied row values, so CHECK rebound fresh CLOB fields and replaced the old-value carrier identity. The retained read now gives each row its own live scope and keeps that scope as the row values; the forced-ON Web/imported CHECK cases preserve the old CLOB identity. No test oracle changed.

## Assigned row ledger

Row numbers are the physical source rows (including the header) from the assigned
S12d files. Untested rows are explicitly left open until reproduced or covered.

### Assigned T4 rows

| T4 rows | Status | First failure / evidence |
| --- | --- | --- |
| 29, 30 | Closed | Baseline first failed at `batch-list.spec.ts` line 64 because retained `messageSeverity` was absent. The severity fix plus the matching draft-only success status now pass both `BatchBrowser` and `OtherBatchBrowser` cases; switch-OFF consumer tests also pass. |
| 31 | Closed | First forced-ON failure was `batch-list.spec.ts` line 193: the retained XF110 selection set stopped at 200. Removing the total cap (the model comment specifies no XF110 business cardinality cap) makes all 251 targets survive selection, NEXT, sparse edits, PREV, and browser restore. One intermediate uninstrumented run timed out at line 200 with `/reply` pending; temporary stage tracing then showed all 251 row reads and grouping initialization complete, and the final uninstrumented 5-case build+Playwright run passed the full test. |
| 33, 34 | Closed | The selected `BatchUpdateBrowser` and `DifferentUpdateBrowser` cases exercise CHECK/retry/restore, UPDATE, close, and the exact return path. Latest forced-ON run passes both; the duplicate-alert regression from the first severity patch was removed by leaving CHECK field-state summaries at status severity. Switch-OFF consumer tests also pass. |
| 146–147 | Closed | Baseline forced-ON Web and imported XF310 cases failed at `clob-detail-review.spec.ts` line 59: retained `action:'check'` closed `Launch` with `RETURN_CODE=99` and `old Clob advanced`. `listRecordSteps` reused one retained detail scope and copied values into the row snapshot; the later CHECK rebound fresh detail fields. It now allocates a separate scope for each retained aggregate row and retains the live scope as that row's values. The unchanged Web/imported XF310 assertions both pass with the switch ON; the full containing spec passes ON and OFF. 0 recorded guard hits. |
| 280, 281 | Still failing | Forced-ON baseline failed at `initial-continuation-review.spec.ts` lines 154 (`child 1` absent) and 208 (`row1 updated` absent). Trace confirmed `DetailFunction` mode, one offered row, and no child message on the initial-list response. Widening the retained auto-selection mode and routing detail through `autoSelection` now exposes the child update, but the initial child-message assertion still fails at line 154 and the post-write case fails at line 209 (`queries` received 1, expected 2). A first direct-close experiment returned the root's generic `行を返信せずに戻りました。` result instead of running the child. Do not call this group closed. |
| 156–162, 203, 292–293, 303–307, 343, 347, 383–384, 392–393, 397, 420–435, 437, 441, 447–448, 646–648, 696, 700–701 | Open; not yet reproduced | No focused case run for these rows yet. |

### T1 rows assigned to “T4 / retained”

| T1 rows | Status | First failure / evidence |
| --- | --- | --- |
| 63, 66, 91, 105, 165–166, 168–172, 174–190, 193–201, 205–206, 209, 233–234, 236–237, 249, 261–262, 266, 294, 344, 346, 358–362, 376–377, 381–382, 385, 390–391, 399–400, 444, 451–453, 455–459, 521–523, 528, 559, 561, 615–623, 629, 632–640, 643–644, 657–658, 661, 663 | Open; not yet reproduced | No focused case run for these rows yet. |

Excluded T1 ownership rows: `65, 74, 84–87` belong to T2 cancellation; `238` is an
OFF-control fixture and remains OFF.

## Staged test counts and checkpoints

| Stage | Switch | Result |
| --- | --- | --- |
| Focused Vitest baseline | ON | 10 passed, 2 failed, 40 skipped; see environment baseline above. |
| Containing/direct storage test files | ON | Latest run after source edits: `application-borrowed-batch`, `application-list-lifecycle`, and `application-batch-navigation`: 3 files, 77 tests passed. Log: `.orchestration/s12e-retained/group-b3-unit-on.log`. |
| Containing/direct storage test files | OFF | Same 3 files: 3 files, 77 tests passed. Log: `.orchestration/s12e-retained/group-b3-unit-off.log`. |
| Direct consumer files | OFF | `application-batch-grouping`, `application-execution`, `batch-grouped-update`: 3 files, 74 tests passed. Log: `.orchestration/s12e-retained/group-b3-consumers-off.log`. |
| Scoped Playwright baseline (post Chromium install) | ON, `--workers=1` | 5 tests: 2 passed, 3 failed; 0 recorded guard hits. |
| Build then scoped Playwright, first post-fix | ON, `--workers=1` | Build passed and verified 302 files; 5 selected cases: 4 passed, 1 failed at 251-target edit-page entry. Log: `.orchestration/s12e-retained/group-b3-browser-on.log`. |
| 251-target diagnostic | ON, `--workers=1` | Temporary stage tracing; 1 selected case passed. It reported all 251 detail rereads, navigation entry, grouping initialization and edit-page offers. Debug instrumentation was removed before final verification. Log: `.orchestration/s12e-retained/group-b4-debug-browser-on.log`. |
| Build then scoped Playwright, final | ON, `--workers=1` | `npm run build` passed and verified 302 files; all 5 selected cases passed, including the full 251-target navigation/edit/reload case (40.2s). 0 recorded guard hits. Logs: `.orchestration/s12e-retained/group-b5-build.log`, `.orchestration/s12e-retained/group-b5-browser-on.log`. |
| Adjacent reply-refusal check (classification row 32, not assigned) | ON, `--workers=1` | `batch API rejects stale step, foreign record, wrong screen and forged UPDATE without consuming held input`: 1 passed; 0 guard hits. Log: `.orchestration/s12e-retained/group-c1-reply-refusal-on.log`. |
| Assigned T4 rows 146–147, baseline | ON, `--workers=1` | 2 failed at `clob-detail-review.spec.ts` line 59; retained CHECK returned completed Launch with `RETURN_CODE=99` and the `old Clob advanced` diagnostic. 0 guard hits. Log: `.orchestration/s12e-retained/group-d1-clob-on.log`. |
| Assigned T4 rows 280–281, baseline | ON, `--workers=1` | 2 failed: row 280 at line 154 (`child 1` missing); row 281 at line 208 (`row1 updated` missing). 0 guard hits. Log: `.orchestration/s12e-retained/group-c2-continuation-on.log`. |
| Assigned T4 rows 280–281, direct-close experiment | ON, `--workers=1` | Build passed (302 files); 2 failed. The start returned a completed root with generic return text rather than the child continuation. Logs: `.orchestration/s12e-retained/group-c3-build.log`, `.orchestration/s12e-retained/group-c3-continuation-on.log`. |
| Assigned T4 rows 280–281, retained auto-selection experiment | ON, `--workers=1` | Build passed (302 files); 2 failed. Row 280 still fails at line 154; row 281 now renders `row1 updated` but fails line 209 because `queries` is 1, expected 2. 0 guard hits. Logs: `.orchestration/s12e-retained/group-c4-build.log`, `.orchestration/s12e-retained/group-c4-continuation-on.log`. |
| Group E1 focused failing cases and containing browser spec | ON, `--workers=1` | The two assigned XF310 cases pass; the full `clob-detail-review.spec.ts` contains 4 tests and all 4 pass (two XF110 controls and two XF310 cases). 0 recorded guard hits. Log: `/home/ubuntu/.orchestration/s12e-retained/group-e1-browser-on.log`. |
| Group E1 containing browser spec | OFF, `--workers=1` | All 4 tests pass. 0 recorded guard hits. Log: `/home/ubuntu/.orchestration/s12e-retained/group-e1-browser-off.log`. |
| Group E1 retained aggregate consumer files | ON | `application-aggregate-numbering-delete.test.ts` and `application-o09-mixed-write-endings.test.ts`: 2 files, 578 passed, 4 expected failures; 0 recorded guard hits. Log: `/home/ubuntu/.orchestration/s12e-retained/group-e1-consumers-on.log`. |
| Group E1 retained aggregate consumer files | OFF | Same 2 files: 578 passed, 4 expected failures. Log: `/home/ubuntu/.orchestration/s12e-retained/group-e1-consumers-off.log`. |
| Group E1 CLOB field-value consumer | OFF | `application-field-values-review-round2.test.ts`: 1 file, 12 passed. Log: `/home/ubuntu/.orchestration/s12e-retained/group-e1-clob-consumer-off.log`. |
| Group E1 build | ON | `npm run build` passed; verified 302 files. Log: `/home/ubuntu/.orchestration/s12e-retained/group-e1-build.log`. |
| Remaining assigned T4/T1 browser baseline | ON, `--workers=1` | 153 tests selected across 37 specs; 80 outcomes currently emitted. Two guard events observed (`XF300 checklist`, `XF300 dialog`); the full test result and per-row classifications are pending. Log: `.orchestration/s12e-retained/step1-assigned-browser-on.log`; guard log: `.orchestration/s12e-retained/step1-assigned-browser-on-guards.jsonl`. |
| `npm run check` | OFF/default | Failed at `vp check`: `packages/storage/src/application-execution.ts (43ms)`, `Found formatting issues in 1 file (682ms, 8 threads). Run vp check --fix to fix them.` `tsc --noEmit` completed; `node tools/check-e2e-sync.mjs` was not reached. The file is not part of the Group E1 diff and has earlier-branch changes relative to `origin/task/s12b-compose`; not changed here. |

Previous checkpoint `f6407a36` is pushed to `origin/devin/s12e-retained`. The
Group E1 changes for T4 rows 146–147 are ready for the next push; the force
override is removed from the worktree. T4 rows 29–31, 33–34, and 146–147 are
closed; rows 280–281 still fail. Other assigned T4/T1 browser cases remain in
the forced-ON baseline or are not yet reproduced.

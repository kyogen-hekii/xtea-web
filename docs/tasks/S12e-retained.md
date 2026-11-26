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
- The initial remaining-row forced-ON browser baseline recorded 2 ordinary-path
  guard events: `XF300 checklist` and `XF300 dialog`. The targeted retained XF300
  checklist and header InputDialog callers now pass after generic dispatch was
  added; the targeted runs and the containing ON/OFF browser runs recorded 0
  post-fix guard hits. The recorder writes only on an unported-guard event.
- `npm run check` has not been run. The latest uninstrumented scoped browser run
  closes T4 rows 29–31 and 33–34; remaining assigned rows are still open.

## Change → consumer → test impact

| Change | Consumer | Test/evidence |
| --- | --- | --- |
| Mark recoverable retained XF110 batch-reply validation/refusal messages as errors in `BorrowedXf000Execution.#subList`, while leaving the legacy `ScriptExecution` path unchanged. | The `BatchDialog` is consumed by `apps/web/src/ExecutionBatch.tsx` through `ExecutionMessage`; error severity renders the alert expected by retained edit validation. | Exact browser acceptance: `tests/e2e/batch-list.spec.ts` cases `BatchBrowser` and `OtherBatchBrowser` assert the input-digit error alert and retry. Source-level regressions: `packages/storage/src/application-borrowed-batch.test.ts` and the switched case in `application-list-lifecycle.test.ts`; OFF consumer coverage: `application-batch-navigation.test.ts`. |
| Preserve retained edit validation alerts and the status after a valid draft-only `batchEdit`; do not classify CHECK's field-state summary as a second page alert. | The `BatchDialog` is consumed by `apps/web/src/ExecutionBatch.tsx` through `ExecutionMessage` and the `FieldStateMessages` controls. | `tests/e2e/batch-list.spec.ts` asserts both the invalid-input alert and the later unsaved-draft status; `tests/e2e/batch-update.spec.ts` guards against duplicate summary/field alerts. |
| Remove the accidental 200-row total cap from the switched XF110 server-owned selection set and NEXT dispatch; preserve the separate 200-row contract for non-batch RETURN_ROWS. | `application-workspace-execution.ts` validates batch replies; `BorrowedXf000Execution.#selection` accumulates page deltas and starts `#subList`; `ExecutionBatch.tsx` selects each visible page. | `tests/e2e/batch-list.spec.ts` has the 251-target cross-page test. `packages/model/src/execution.ts` documents that XF110 has a server-owned target set with no business cardinality cap, unlike other frames. |
| Route retained XF100 `ProcessRowIfOnlyOne` detail rows through the auto-selection reply rather than direct list close (incomplete WIP). | `BorrowedXf000Execution.#selection` produces `autoSelection`; `WorkspaceExecution` consumes it through the retained selection/reply dispatcher and invokes `DetailFunction`. | `tests/e2e/initial-continuation-review.spec.ts`: row 280 still fails at line 154 (`child 1` absent); row 281 shows `row1 updated` after this change but fails the query-count assertion (1 received, 2 expected). |
| Dispatch retained XF300 `dialog` and `checklist` actions through the existing `#scriptDialog` and `#auxiliaryDialog` helpers. | The retained XF300 `RuleExecution.control` runs inside `BorrowedXf000Execution.#header`; `WorkspaceExecution.#present` and `reply()` already admit, park, and resume the same borrowed frame, so the missing dispatch belongs at the owner boundary, not in `/reply`. The legacy `ScriptExecution` route is untouched. | Forced-ON browser cases `check-list.spec.ts` / `XF300 header and detail checklist callers resume in the same browser frame` and `header-execution.spec.ts` / `detail read input resumes the pending search instead of using a separate query connection` pass; each recorded 0 guard hits. `group-e1-browser-on.log` includes the first; `group-e1-xf300-dialog-on.log` includes the second. |
| Reject changed values for disabled retained record controls and batch-edit controls in `WorkspaceExecution.#present` before resolving the parked wait. | `apps/server/src/app.ts` routes switched runtime replies to the workspace owner; `WorkspaceExecution.reply()` calls the active `#present.send`, while `BorrowedXf000Execution.#subList` previously caught `nav.validate()` failures after the wait resumed and returned a re-offered state (HTTP 200). The validation is now a pure admission check against the offered `RecordDialog.controls` / `BatchDialog.editable` state, so rejected edits do not consume the step or mutate the draft. | Existing refusal assertions in `tests/e2e/field-state.spec.ts` (batch and record replies) and `tests/e2e/r14-record-controls.spec.ts` (protected record replies) remain unchanged. Rebuilt forced-ON focused cases: 9/9 pass, 0 guard hits; containing ON files: 26 executions, 15 pass/11 fail, 4 retained-CHECK guard hits; containing OFF files: 26/26 pass, 0 guard hits; direct OFF consumers: 92/92 pass. |

The `application-execution.ts` edit is needed because the retained `/reply`
dispatcher only delivers an admitted reply to its parked wait; it does not own
`RuleExecution.control` action dispatch. Before this change, the XF300 owner
raised the unported-bridge guard for these two actions. Dispatching by the
documented action kinds reuses the existing retained wait helpers without
sample-specific behavior or changing switch-OFF execution.

Retained batch presentation changes are limited to `BorrowedXf000Execution.#subList`; switch-OFF `ScriptExecution` is not edited. The 251-target case now passes its full NEXT/edit/PREV/restore journey. A separate retained XF100 detail auto-selection change is still incomplete: the post-write test displays the child-updated row, but its retained-query count is one instead of two, and the initial-list child message is not rendered. Rows 146–147 also fail in the retained XF310 CHECK path; the response closes `Launch` with `RETURN_CODE=99` and diagnostic `check [BU/BR()]: old Clob advanced`. The field-identity mechanism is not yet fully traced.

## Assigned row ledger

Row numbers are the physical source rows (including the header) from the assigned
S12d files. Untested rows are explicitly left open until reproduced or covered.

### Assigned T4 rows

| T4 rows | Status | First failure / evidence |
| --- | --- | --- |
| 29, 30 | Closed | Baseline first failed at `batch-list.spec.ts` line 64 because retained `messageSeverity` was absent. The severity fix plus the matching draft-only success status now pass both `BatchBrowser` and `OtherBatchBrowser` cases; switch-OFF consumer tests also pass. |
| 31 | Closed | First forced-ON failure was `batch-list.spec.ts` line 193: the retained XF110 selection set stopped at 200. Removing the total cap (the model comment specifies no XF110 business cardinality cap) makes all 251 targets survive selection, NEXT, sparse edits, PREV, and browser restore. One intermediate uninstrumented run timed out at line 200 with `/reply` pending; temporary stage tracing then showed all 251 row reads and grouping initialization complete, and the final uninstrumented 5-case build+Playwright run passed the full test. |
| 33, 34 | Closed | The selected `BatchUpdateBrowser` and `DifferentUpdateBrowser` cases exercise CHECK/retry/restore, UPDATE, close, and the exact return path. Latest forced-ON run passes both; the duplicate-alert regression from the first severity patch was removed by leaving CHECK field-state summaries at status severity. Switch-OFF consumer tests also pass. |
| 203 | Closed | Forced-ON `XF110 list, detail and batch controls render native state and survive rejection/reload/correction` refusal probe now returns 422 before consuming the held reply; focused rebuilt browser run passed (1/1, 0 guard hits). |
| 146–147 | Still failing | Forced-ON Web and imported XF310 cases both fail at `clob-detail-review.spec.ts` line 59: the expected CHECK alert `まだ保存` is absent. Trace shows the submitted retained `action:'check'` reply closes `Launch` with `RETURN_CODE=99`; `errorDiagnostics` contains `ルールの実行を取り消しました: check [BU/BR()]: old Clob advanced`. The reachable failing path is confirmed; why the old CLOB carrier/identity is wrong remains unverified. 0 guard hits. |
| 280, 281 | Still failing | Forced-ON baseline failed at `initial-continuation-review.spec.ts` lines 154 (`child 1` absent) and 208 (`row1 updated` absent). Trace confirmed `DetailFunction` mode, one offered row, and no child message on the initial-list response. Widening the retained auto-selection mode and routing detail through `autoSelection` now exposes the child update, but the initial child-message assertion still fails at line 154 and the post-write case fails at line 209 (`queries` received 1, expected 2). A first direct-close experiment returned the root's generic `行を返信せずに戻りました。` result instead of running the child. Do not call this group closed. |
| 157, 160, 303–304, 392–393, 397, 447–448, 696 | Closed | Forced-ON baseline passed each selected case once. These are 10 distinct assigned rows (not retry counts); the full baseline had 153 executions and no Playwright retries. |
| 156, 158–159, 161, 343, 383–384, 646, 648 | Still failing | First assertion is `expect(locator).toBeVisible()`; exact test title, assertion line, and locator are keyed by the same physical row ID in `.orchestration/s12c/browser-classification.csv`; raw run: `.orchestration/s12e-retained/step1-assigned-browser-on.log`. |
| 162 | Still failing | First failure is a locator click against a closed page/context/browser in the broad-run result; exact assertion and source row: CSV row 162 and `step1-assigned-browser-on.log`. |
| 292 | Still failing | First assertion is `expect(received).toHaveLength(expected)`; exact expected/received and source location: CSV row 292 and `step1-assigned-browser-on.log`. |
| 293, 305–307 | Still failing | First assertion is `expect(locator).toHaveValue(expected)`; exact value and source location are row-specific in CSV and the broad-run log. |
| 347 | Still failing | First failure is `page.waitForEvent`: target page/context/browser closed; exact source/test entry: CSV row 347 and broad-run log. |
| 437, 441 | Still failing | First failure is `scrollIntoViewIfNeeded`: target page/context/browser closed; exact source/test entry: CSV rows 437 and 441 and broad-run log. |
| 647 | Still failing | First assertion expected 2 and received 3; exact test and assertion are CSV row 647 and the broad-run log. |
| 700–701 | Still failing | First failure is `locator.fill`: target page/context/browser closed; exact source/test entries are CSV rows 700–701 and the broad-run log. |
| 420–435 | Still failing / dependent setup cases pending classification | The next forced-ON rerun included the complete O01 spec, including both G08.1 groups' prerequisites: 36 O01 test executions, 16 assigned rows, 0 retries. Rows 420–421 first failed with a visible dialog remaining (`getByRole('dialog')`: expected 0, received 1); row 422 timed out selecting `Orders search`; row 423 expected 2 selected-row checkboxes, received 0; row 424 timed out on the authored order button. Row 425 failed the PDF/XLSX `toMatchObject`; row 426 failed the backup/restore `toMatchObject`. Rows 427–428 then failed with `ENOENT` for `o01-model-authored-restore.bin` at `tests/e2e/support/o01-model-restore.ts:46`; these are dependent setup fallout, not product failures. Row 429 first failed with a visible dialog remaining; row 430 timed out selecting the `Journey search` row; row 431 timed out on the native order button. Rows 432–433 failed their PDF/backup `toMatchObject`; rows 434–435 then failed with `ENOENT` for `o01-model-native-restore.bin` at the same helper. Prerequisites passed before these assigned cases, so rows 420–426 and 429–433 are genuine first-failure candidates; keep their ownership in retained until traced. Full-run evidence: `.orchestration/s12e-retained/group-e1-browser-on.log`. |

### T1 rows assigned to “T4 / retained”

| T1 rows | Status | First failure / evidence |
| --- | --- | --- |
| 66, 266, 455, 459, 559 | Closed | Forced-ON baseline passed each selected case once. |
| 91 | Closed | Forced-ON `XF300 header and detail checklist callers resume in the same browser frame` passes; the post-fix run has 0 guard hits. The same containing case also passes with switch OFF. |
| 236 | Closed | Forced-ON `detail read input resumes the pending search instead of using a separate query connection` passes (1 test, 0 guard hits). This exercises `session.getInputDialog()` from a retained XF300 detail rule. |
| 249 | Still failing | Forced-ON `NULL remains an invocation error, while input cancellation returns normally to the caller` first fails at `tests/e2e/header-key-input.spec.ts:330`: the `プロジェクトの詳細` dialog count is expected 0 after cancel but is 1. The containing OFF run passes this test; leave the retained ON cancellation behavior open, not reassigned. |
| 209, 629, 633–636, 638–639 | Closed | Retained disabled-control refusal probes in `field-state.spec.ts` and `r14-record-controls.spec.ts` pass forced ON after rebuilt server output; all 9 selected cases (including T4 row 203), 0 retries, 0 guard hits. Exact run: `.orchestration/s12e-retained/group-f-refusal-on-built.log`. |
| 63, 190, 261, 390–391, 399–400, 521–523, 528, 618–621, 632, 644 | Still failing | First assertion is `expect(locator).toBeVisible()`; exact locator, test title, and source assertion are keyed by physical row ID in CSV and the broad-run log. |
| 105 | Still failing | First assertion is `expect(locator).toBeChecked()`; exact locator/source assertion is CSV row 105 and the broad-run log. |
| 165, 168–170 | Still failing | First assertion is `expect(received).toContain(expected)`; exact values/source assertion are CSV rows and the broad-run log. |
| 166, 177–178 | Still failing | First assertion expected locator count 0 and received 1; exact locator/source assertion is keyed by these CSV rows and the broad-run log. |
| 171–172, 174–176, 179–180, 182–189 | Still failing | `detail-row-add.spec.ts` first fails in `records()` while polling `GET /execute/<function>/records`: `response.ok()` remains false and the poll times out at the `.toBe(true)` assertion (test source lines 168–170; the callers' exact rows are in CSV). No downstream record-count assertion is reached. |
| 181 | Still failing | First assertion is `expect(received).toHaveLength(expected)`; exact expected/received and source location are CSV row 181 and the broad-run log. |
| 193–201 | Still failing | First failure is `page.waitForEvent`: target page/context/browser closed; exact first-failure blocks and source rows are in CSV and the broad-run log. |
| 205 | Still failing | Fixture POST fails first with `{"error":"このセッションは処理の実行・入力待ちです。","fields":{}}`; the unchanged `response.ok()` assertion receives false at `field-state.spec.ts:299` (CSV row 205 / broad-run test at line 214). |
| 206 | Still failing | Forged aggregate request expects 422 but receives 404 at `field-state.spec.ts:433`; this is the first failure for the row, before later UI assertions. |
| 233 | Still failing | First failure is the 30-second test timeout at `prompt-exchange.spec.ts:500`; raw test report is in the broad-run log. |
| 234, 237 | Still failing | First assertion is `expect(locator).toHaveText(expected)`; exact text/source assertion is keyed in CSV and the broad-run log. |
| 262 | Still failing | First assertion expected locator count 2 and received 0; exact selector/source assertion is CSV row 262 and the broad-run log. |
| 294, 344, 615, 643, 658 | Still failing | First assertion is `expect(locator).toHaveValue(expected)`; exact value/source assertion is keyed by each row in CSV and the broad-run log. |
| 346, 358, 360–362 | Still failing | First failure is `page.waitForEvent`: target page/context/browser closed; exact source/test entries are in CSV and the broad-run log. |
| 359 | Still failing | First assertion expected 1 and received 0; exact test/source assertion is CSV row 359 and the broad-run log. |
| 376 | Still failing | First assertion expected HTTP 200 but received 422; exact request and source assertion are CSV row 376 and the broad-run log. |
| 377, 385, 640 | Still failing | First failure is `locator.click`: target page/context/browser closed; exact source/test entries are in CSV and the broad-run log. |
| 381–382, 451–453, 456–458 | Still failing | First setup assertion expects `response.ok() === true` and receives false (record seed/write setup); exact request, test title, and source assertion are keyed by each CSV row. Downstream product assertions did not execute. |
| 444 | Still failing | First failure is `TypeError: Cannot read properties of undefined (reading 'FocusAggregate_PROJECT.TITLE')` at `o08-accessibility.spec.ts:620`; exact row is CSV 444. |
| 561 | Still failing | First failure is a 90-second test timeout at `prompt.spec.ts:223`, waiting for the `検索` button in the `プロジェクトの選択` dialog; exact row is CSV 561. |
| 616–617, 622–623 | Still failing | First failure is a seed/setup response with `Expected: true; Received: false`; the corresponding setup request/assertion is row-specific in CSV and the broad-run log. |
| 637 | Still failing | First assertion expected selected tab `controls` and received `helper` at `r14-record-controls.spec.ts:1132`. |
| 657 | Still failing | First assertion is `expect(locator).toContainText(expected)`; exact content/source assertion is CSV row 657 and the broad-run log. |
| 661, 663 | Still failing | First assertion expected `record` and received `undefined`; exact test/source assertion is CSV rows 661 and 663 and the broad-run log. |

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
| Remaining assigned T4/T1 browser baseline | ON, `--workers=1` | 153 assigned row IDs produced 153 Playwright executions across 37 specs; 15 passed and 138 failed. The 153 assigned rows correspond to 151 unique `(spec,title)` labels because two O01 title pairs are duplicated across authored/native groups. Playwright retries are 0. Two guard events observed (`XF300 checklist`, `XF300 dialog`). The 16 O01 row outcomes from this grep-only run were invalid for product classification because prerequisites were omitted; see the full-spec rerun below. Logs: `.orchestration/s12e-retained/step1-assigned-browser-on.log`, `.orchestration/s12e-retained/step1-assigned-browser-on-guards.jsonl`. |
| XF300 focused retained owner unit coverage | ON | `application-header-key-input.test.ts`: 1 file, 343 tests passed; no guard log. Log: `.orchestration/s12e-retained/group-e1-header-key-input-on.log`. |
| Direct storage consumers | OFF | `application-execution`, `application-header-execution`, `application-check-list-retained`, `application-input-dialog-callers`: 4 files, 113 tests passed; 0 guards. Log: `.orchestration/s12e-retained/group-e1-consumers-off.log`. |
| XF300 build and targeted dialog browser case | ON | `npm run build` passed; distribution extraction verified 302 files. The exact XF300 detail InputDialog case passed: 1 test, 0 retries, 0 guards. Logs: `.orchestration/s12e-retained/group-e1-build.log`, `.orchestration/s12e-retained/group-e1-xf300-dialog-on.log`. |
| Containing browser files and O01 prerequisite-aware rerun | ON, `--workers=1` | `check-list.spec.ts`, `header-key-input.spec.ts`, and the full `o01-model-journeys.spec.ts`: 120 test executions, 91 passed, 29 failed, 0 retries, 0 guard hits (13.1m). The XF300 checklist case passed. Failures include 10 XF310 DELETE checklist cases and the XF310 common-owner checklist case (first failure: expected `Detail BD 1` checkbox but page showed `Header BD`); `header-key-input` row 238 is an OFF control and fails only because this run forces the host ON, while row 249 has the retained cancellation failure above. O01 prerequisites ran; the 16 assigned rows have the first failures recorded in the ledger, and restore-file ENOENTs are dependent fallout, not product failures. Log: `.orchestration/s12e-retained/group-e1-browser-on.log`. |
| Containing browser files | OFF/default | `check-list.spec.ts` and `header-key-input.spec.ts`: 84 test executions, 84 passed, 0 retries, 0 guard hits (8.7m), including the row 238 OFF control and row 249. Log: `.orchestration/s12e-retained/group-e1-browser-off.log`. |
| Retained protected-reply refusals | ON, `--workers=1` | `npm run build` passed (302 verified distribution files); 9 exact refusal cases across rows 203, 209, 629, 633–636, 638–639 passed, 0 retries, 0 guard hits. Log: `.orchestration/s12e-retained/group-f-refusal-on-built.log`. |
| Containing `field-state.spec.ts` and `r14-record-controls.spec.ts` | ON, `--workers=1` | 26 executions: 15 passed, 11 failed, 0 retries; 4 `retained CHECK child` guard hits. Failures: row 214 busy-session seed (`このセッションは処理の実行・入力待ちです。`); row 344 expected 422/received 404; rows 482, 585 alert not visible; four R14 XF390 nested journeys then hit closed-page failures; row 633 retained XF110 prompt alert not visible; row 637 expected selected tab `controls`/received `helper`; row 645 IMAGE journey hit closed-page after the earlier timeout. The exact report is `.orchestration/s12e-retained/group-f-containing-on.log`; these are not attributed to the refusal fix. |
| Same containing browser files | OFF/default | 26 executions, 26 passed, 0 retries, 0 guard hits. Log: `.orchestration/s12e-retained/group-f-containing-off.log`. |
| Direct storage consumer files | OFF/default | `application-field-state.test.ts`, `application-batch-navigation.test.ts`, `application-record-controls.test.ts`: 3 files, 92 tests passed. Log: `.orchestration/s12e-retained/group-f-consumers-off.log`. |
| `npm run check` | OFF/default | Pending. |

override is removed before this checkpoint. T4 rows 29–31 and 33–34 are closed;
override is removed from `apps/server/src/app.ts` before committing. T4 rows
Previous pushed checkpoint: `7238d493` on `origin/devin/s12e-retained`. The
protected-reply admission change and test evidence above are included in this
follow-on checkpoint. The temporary force override is absent from the committed
tree. T4 rows 29–31 and 33–34, baseline-pass rows, and focused rows 91/236 are
closed; rows 146–147, 249, 280–281, O01 rows 420–435, detail-row-add cases, and
the remaining broad-run failures stay open with their first failures recorded
above. `npm run check` remains outstanding until all assigned Area B work is
complete.

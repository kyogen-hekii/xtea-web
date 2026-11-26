# S12e — Area C: Flip, startup/U2, discovery

Base: `b35ea779dc2aa3fdd29a459c11efab215a6addba` (`origin/task/s12b-compose`). Branch: `devin/s12e-flip`. Public `sessionWorkspaceRootsEnabled` remains OFF; the force-host override is local-only and must be removed before commit.

## Inventory reconciliation

The S12c CSV has 766 data rows, including 517 `Flip`, 10 `U2`, and one `W7` row (528 target rows). S12d T1 reports **173 closed / 67 remaining or unverified / 288 deferred**, with **46 unobserved Flip** rows. Rejoining its accessible row lists and prior targeted row dispositions to the physical CSV IDs yields **173 closed / 280 explicitly deferred / 75 residual candidates**: 31 rows have prior observed/open evidence and 44 are not named in the accessible observed-row tables. This differs from the T1 summary by **8 residual rows and 2 unobserved rows**. The raw artifacts referenced at `.orchestration/s12d-t1-flip/` are absent from the accessible worktree, so the discrepancy is preserved rather than guessed away.

### Residual candidate ledger (physical CSV row IDs)

| Status in accessible row evidence | Owner | Physical CSV row IDs | Count |
| --- | --- | --- | ---: |
| Previously observed/open; rerun and classify | Flip, except rows 12 and 760 | 6, 151, 152, 155, 218, 219, 232, 238, 282, 283, 405, 406, 407, 408, 409, 410, 411, 412, 413, 414, 415, 416, 417, 418, 419, 553, 554, 555, 562 | 29 |
| Previously observed/open; W7, outside Area C | W7 | 12 | 1 |
| Previously observed/open; explicit U2 contract recheck | U2 | 760 | 1 |
| No observed-row entry in accessible T1 tables; discovery rerun required | Flip | 367, 368, 369, 370, 371, 372, 373, 374, 668, 669, 670, 671, 675, 676, 677, 678, 679, 680, 681, 682, 683, 684, 685, 686, 687, 688, 689, 690, 693, 694, 695, 697, 698, 699, 702, 709, 710, 711, 715, 752, 753, 754, 755, 756 | 44 |

The initial Area C set was 73 Flip candidates plus eight explicitly assigned U2 rechecks `449, 716, 719, 720, 721, 759, 760, 761` (**81 rows**). These U2 rows remain assigned even where earlier targeted evidence exists because the handoff requires current rechecks. Row 12 remains W7-owned and is not included in Area C closure counts. At the prior checkpoint, after the first 18-row Flip chunk and the row-232 containing-file rerun, counts were 12 closed, three still failing in Area C, 11 reassigned, and 55 Flip candidates pending. The latest 55-row rerun updates those dispositions below.

| Explicit U2 row | Prior disposition / current rerun |
| ---: | --- |
| 449 | Stale cursor 409 after cancel; ON rerun passed. |
| 716 | Browser recertification after SQL context refresh; ON rerun passed. |
| 719 | Read-only CONTROL outcome; after gating all workspace image copies before reservation preflight and exposing the nonterminal read-only denial to the guest, ON focused case passed 1/1. Status was `Remote controls read-only`, return code `00`, snapshot bytes unchanged; no guard event. |
| 720 | Applied snapshot outcome; ON rerun passed. |
| 721 | Read-only history outcome; ON rerun passed. |
| 759 | Public construction exception; the selected raw/generated TableOperator browser case passed ON. |
| 760 | Source decision below; committed seed and separate post-owner-commit XF000 Session writer match the original Driver. The Session-write result and durable receipt pass, but the unchanged ON audit-fault assertion still gets `not authorized` instead of `audit unavailable`; reassigned to Area B workspace-image merge-safety ownership for the verified trigger-bearing history-table cause below. |
| 761 | Browser retest; ON rerun passed. |

### Current per-row disposition

| Disposition | Rows | Count |
| --- | --- | ---: |
| Closed in this handoff | U2 449, 716, 719, 720, 721, 759, 761; Flip 6, 152, 219, 238, 282, 283, 374, 405, 408, 414, 553, 668–671, 677, 680, 683, 685, 687, 689, 697, 702, 709, 710, 715 | 33 |
| Still failing; Area C owns | Flip 411–413, 417–419, 554–555, 562, 693–695, 698–699, 711, 753–756 | 19 |
| Reassigned to Area B: retained journeys / workspace-image merge safety | Flip 151 (copied tab did not show the live-execution message at `concurrency-recovery.spec.ts:151`), 155 (loaded-membership summary absent at `d13-review.spec.ts:19`), 218 (owner logout expected 200, received 401 at `filter-history.spec.ts:420`), 232 (concurrent child edit: expected `別の画面`, received `Not committed; pending work retained` at `header-detail.spec.ts:92`), 406, 407 (retained XF200 dialogs do not close after save), 409, 415 (selected-set conflict status absent at `o01-generic-execution.spec.ts:414`), 410, 416 (XF310 conflict assertion expects `別の画面`, receives `Not committed; pending work retained` at line 511 after the direct update succeeds), 676, 679, 682 (retained child form absent at `report-transactions.spec.ts:170`), 752 (retained-wait dialog absent at `table-evaluator.spec.ts:215`), U2 760 (`checkMergeTable` rejects trigger-bearing `xtea_app_history`; `#writePolicy` denies INSERT before the trigger can raise `audit unavailable`) | 15 |
| Reassigned to Area A: reports and report outcomes | Flip 367–373 (malformed-report diagnostics absent at `malformed-report.spec.ts:94,110`), 675 (report start says displayed batch editor not found at `report-pdf.spec.ts:143`), 678, 681, 684 (handled-99 checkpoint table mismatch at `report-transactions.spec.ts:221`), 686, 688, 690 (ordinary report output list not empty at `report-transactions.spec.ts:410`) | 14 |
| Pending current rerun | — | 0 |
| Outside Area C (W7-owned) | 12 (not part of this area's 81-row set) | 0 |

### Latest 55-row discovery rerun — switch ON, workers=1

The 55 residual candidates were selected by physical CSV row ID, across six targeted Playwright chunks. The already-passing build is reused because no product build input changed during the test-only fixture and record edits. Results: 15 passed / 40 failed; 29 remain Area C, seven are reassigned to Area A, and four to Area B. Six guard events were recorded: three retained-CHECK-child events during Area B report-transaction rows, and three Evaluator bridge events during the Area C table-evaluator chunk. The latter are ordinary selected paths and violate the zero-guard goal.

| Chunk (physical CSV rows) | Selected | Passed | Failed | Guard hits |
| --- | ---: | ---: | ---: | ---: |
| 405–419 | 15 | 3 | 12 | 0 (row 405 plus the full O01 spec rerun with prerequisites) |
| 553–555, 562 | 4 | 0 | 4 | 0 |
| 668–671 | 4 | 4 | 0 | 0 |
| 675–690 | 16 | 6 | 10 | 3 (Area B retained CHECK child) |
| 693–695, 697–699, 702, 709–711 | 10 | 4 | 6 | 0 |
| 715, 752–756 | 6 | 1 | 5 | 3 (Area C Evaluator bridge) |
| **Total** | **55** | **15** | **40** | **6** |

| Physical CSV row | Disposition | First failure / reason |
| ---: | --- | --- |
| 405 | Closed — Area C | The retained XF200 `AUTO_NUMBER` insert now reserves through the persistent workspace port; the focused `numbering.spec.ts` case passes ON and OFF (1/1 each). ON guard log: 0 lines. No oracle changed. The dispatch trace and fix are recorded below. |
| 406 | Reassigned — Area B, current first failure | Latest O01 ON run: `o01-generic-execution.spec.ts:147` expects the authored record dialog to close after a successful save, but it remains open. This is retained XF200 screen lifecycle. The latent direct stale-write request at line 172 now carries a fresh `X-Xtea-Record-Attempt`; ON still stops before it, while the full OFF file passes. No A/B code was changed. |
| 407 | Reassigned — Area B, current first failure | Latest O01 ON run: `o01-generic-execution.spec.ts:113` expects the imported reader dialog to close after a successful save, but it remains open. This is retained XF200 screen lifecycle. Its latent direct-write setup now carries a fresh attempt header; ON still stops before it, while the full OFF file passes. No A/B code was changed. |
| 408 | Closed — Area C | The authored `UI numbered registration and API seed for update modules` case passes ON and OFF; `o01-generic-execution.spec.ts:360` finds saved cell `P9`, and the batch seed and subsequent header/detail reads complete. |
| 409 | Reassigned — Area B | Full O01 ON run reaches the XF110 selected-set race but `o01-generic-execution.spec.ts:414` cannot find the expected status `子の処理でレコードが変更されています`. This is a retained batch-screen conflict-feedback failure. |
| 410 | Reassigned — Area B, current first failure | The direct record update now sends a fresh attempt UUID and a distinct `X-Xtea-Tab`; the update succeeds. The unchanged XF310 conflict assertion at `o01-generic-execution.spec.ts:511` expects `別の画面` but receives `Not committed; pending work retained.` This is retained-screen conflict feedback. |
| 411 | Still failing — Area C, blocked downstream | The O01 backup/restore case reads `Initial journey` instead of expected `Journey saved header` at `o01-generic-execution.spec.ts:564`; the preceding XF310 case stops at row 410's retained conflict-feedback failure before its aggregate commit. Keep C disposition pending until retest after B's screen fix. |
| 412 | Still failing — Area C, blocked downstream | The Workshop restore journey is not produced because row 411 depends on the XF310 journey that stops at row 410's retained conflict-feedback failure. Retest after that blocker. |
| 413 | Still failing — Area C, blocked downstream | `o01-generic-execution.spec.ts` cannot open the Workshop restore artifact for restored-caller/numbering checks; the artifact is absent because the preceding journey stops at row 410's retained conflict-feedback failure. |
| 414 | Closed — Area C | The imported `UI numbered registration and API seed for update modules` case passes ON and OFF; `o01-generic-execution.spec.ts:360` finds saved cell `P9`, and the batch seed and subsequent header/detail reads complete. |
| 415 | Reassigned — Area B | Full O01 ON run reaches the imported XF110 selected-set race but `o01-generic-execution.spec.ts:414` cannot find the expected status `子の処理でレコードが変更されています`. This is a retained batch-screen conflict-feedback failure. |
| 416 | Reassigned — Area B, current first failure | Same as row 410: the direct update with attempt UUID and distinct `X-Xtea-Tab` succeeds; the unchanged XF310 conflict assertion at `o01-generic-execution.spec.ts:511` expects `別の画面` but receives `Not committed; pending work retained.` |
| 417 | Still failing — Area C, blocked downstream | The imported O01 backup/restore case reads `Initial journey` instead of expected `Journey saved header` at `o01-generic-execution.spec.ts:564`; the preceding XF310 case stops at row 416's retained conflict-feedback failure before its aggregate commit. Keep C disposition pending until retest after B's screen fix. |
| 418 | Still failing — Area C, blocked downstream | The Expedition restore journey is not produced because row 417 depends on the XF310 journey that stops at row 416's retained conflict-feedback failure. Retest after that blocker. |
| 419 | Still failing — Area C, blocked downstream | `o01-generic-execution.spec.ts` cannot open the Expedition restore artifact for restored-caller/numbering checks; the artifact is absent because the preceding journey stops at row 416's retained conflict-feedback failure. |
| 553 | Closed — Area C | The direct invalid-code control now includes a fresh attempt UUID, so the switched-host route reaches the unchanged business rejection; the `prompt-list.spec.ts:204` `CODES` assertion passes in the full ON file. |
| 554 | Still failing — Area C | `prompt-list.spec.ts:320`: 30-second timeout waiting for the candidate-list free-input field. |
| 555 | Still failing — Area C | `prompt-list.spec.ts:435`: expected bound reference-name options `Remote A/B/Z`; received no options. |
| 562 | Still failing — Area C | `prompt.spec.ts:503`: direct XF100 save remains waiting with `採番には保存先のあるSQLiteが必要です。` |
| 668 | Closed | `record-rule-call.spec.ts` passed. |
| 669 | Closed | Web reference-editor case passed. |
| 670 | Closed | Imported reference-editor case passed. |
| 671 | Closed | RV-02 mixed-type reference-editor case passed. |
| 675 | Reassigned — Area A | `report-pdf.spec.ts:143`: report start fails because the displayed batch-edit screen cannot be found. |
| 676 | Reassigned — Area B | `report-transactions.spec.ts:170`: child-checkpoint-close form is absent; one retained-CHECK-child guard event in this report chunk. |
| 677 | Closed | XF290 missing-01 report-transaction case passed. |
| 678 | Reassigned — Area A | `report-transactions.spec.ts:221`: handled-99 checkpoint table does not match. |
| 679 | Reassigned — Area B | `report-transactions.spec.ts:170`: modern XF390 child-checkpoint-close form is absent; one retained-CHECK-child guard event in this report chunk. |
| 680 | Closed | Modern XF390 missing-01 report-transaction case passed. |
| 681 | Reassigned — Area A | `report-transactions.spec.ts:221`: modern XF390 handled-99 checkpoint table does not match. |
| 682 | Reassigned — Area B | `report-transactions.spec.ts:170`: legacy XF390 child-checkpoint-close form is absent; one retained-CHECK-child guard event in this report chunk. |
| 683 | Closed | Legacy XF390 missing-01 report-transaction case passed. |
| 684 | Reassigned — Area A | `report-transactions.spec.ts:221`: legacy XF390 handled-99 checkpoint table does not match. |
| 685 | Closed | XF290 missingCode native-call case passed. |
| 686 | Reassigned — Area A | `report-transactions.spec.ts:410`: ordinary XF290 output list was not empty. |
| 687 | Closed | Modern XF390 missingCode native-call case passed. |
| 688 | Reassigned — Area A | `report-transactions.spec.ts:410`: ordinary modern XF390 output list was not empty. |
| 689 | Closed | Legacy XF390 missingCode native-call case passed. |
| 690 | Reassigned — Area A | `report-transactions.spec.ts:410`: ordinary legacy XF390 output list was not empty. |
| 693 | Still failing — Area C | `rule-events.spec.ts:120`: expected field value `write summary` was not present. |
| 694 | Still failing — Area C | `rule-events.spec.ts:253`: expected field value `read tail` was not present. |
| 695 | Still failing — Area C | `rule-events.spec.ts:394`: expected unsaved-change alert was absent. |
| 697 | Closed | Imported multi-event/held-rule case passed. |
| 698 | Still failing — Area C | `rule-events.spec.ts:761`: expected `delete phase veto` alert was absent. |
| 699 | Still failing — Area C | Same first failure at `rule-events.spec.ts:761`: expected `delete phase veto` alert was absent. |
| 702 | Closed | Native table script-events editor case passed. |
| 709 | Closed | Web-created session-rate metadata case passed. |
| 710 | Closed | Session startup date-filter/restart case passed. |
| 711 | Still failing — Area C | `settle.spec.ts`: selected delayed-parent/child-list case timed out at 30 seconds in `startAndSettle`. |
| 715 | Closed | XF200 prompt single-selection case passed. |
| 752 | Reassigned — Area B | `table-evaluator.spec.ts:215`: remote-primary retained-wait dialog was absent. |
| 753 | Still failing — Area C | Latest ON run: `table-evaluator.spec.ts:370` expects waiting with `logs: [unique]`, `commits: 0`, but receives failed with empty logs and `commits: 0`. The focused test now records no unported-bridge guard event; failure still needs diagnosis. |
| 754 | Still failing — Area C | Latest ON run: the direct record request at `table-evaluator.spec.ts:484` returns 409 `{"kind":"closed","error":"単票の処理を終了しました。保存完了としては扱いません。","returnCode":"99"}` instead of 201. No guard event in the latest focused/full table-evaluator runs. |
| 755 | Still failing — Area C | Same current first failure at `table-evaluator.spec.ts:484`: 409 closed / return code `99` instead of 201; no guard event in the latest run. |
| 756 | Still failing — Area C | Same current first failure at `table-evaluator.spec.ts:484`: 409 closed / return code `99` instead of 201; no guard event in the latest run. |

The report-chunk guard log contained three `Owner close: unported borrowed XF000 bridge: retained CHECK child` events from `RuleExecution.control`; these are assigned to Area B with rows 676/679/682. The earlier table-evaluator diagnostic chunk contained three `Owner close: unported bridge: Evaluator` events. The latest focused rows 753–756 and full `table-evaluator.spec.ts` ON rerun recorded zero guard events after admitting the direct XF200 `syncRead` Evaluator bridge. Rows 753–756 still fail as detailed above, so zero guard hits is demonstrated only for that fresh file run, not yet confirmed across Area C's full ordinary-path inventory.

The first O01 selection initially omitted each describe's UI definition-name setup test; the failure at `originalId` was therefore not a valid row disposition. A rerun included the full O01 spec (the grep-pattern generator had a syntax error, so Playwright ran all 17 tests in that file): both setup tests and the design-only case passed, and all 14 assigned rows 406–419 still failed as recorded above. The direct control seed at `o01-generic-execution.spec.ts:339–351` already uses `recordSeedHeaders()`; the old CSV note that this seed lacks the attempt header is not current evidence.

The earlier row 232 fixture-setup failure was missing `X-Xtea-Record-Attempt`; that setup is now present. The current row 232 test is the batch-editor/concurrent-child-edit case at `header-detail.spec.ts:8`; focused ON reaches its final conflict assertion and fails because it expects `別の画面` but receives `Not committed; pending work retained` at line 92. The containing file passes OFF (3/3). Its retained drafts and concurrent-child conflict outcome are assigned to Area B; no assertion was changed.

The previous checkpoint incorrectly mapped the native header/detail test to row 232. The CSV's physical line 233 is that native test. Before the generic header fix, its Playwright trace showed a 422 reply with `action: headerRow` and the workspace-unavailable message. `WorkspaceExecution.header` admitted tabs, queries, checks, row returns and buttons but not row/link/prompt actions (`application-workspace-execution.ts:413–453`), while the registered XF300 frame validates and handles those actions (`application-execution.ts:1573, 7934–7950`). The workspace adapter now admits valid `headerRow`, `headerLink` and `headerPrompt` replies to that existing validation. The row 233 focused ON case passes 1/1 afterward; this row was not in the initial 81-row residual set.

The containing-file ON run also exposed physical CSV line 234 (`common child XF310...`): expected `Later row rejected` inside detail row 2 at `header-detail.spec.ts:367–370`, but no row-local alert was present. The containing file passes OFF. This is an error-presentation/reporting outcome assigned to Area A; row 234 was not in the initial 81-row residual set and is tracked as a supplemental discovery, not silently added to its denominator.

### Flip candidate chunk A — switch ON, workers=1

`npm run build` passed (`✔ Build complete in 1755ms`), then 18 selected CSV candidates ran across the containing files. Six passed: 6, 152, 219, 238, 283, 374. Twelve failed: 151, 155, and 218 were reassigned to Area B for retained-tab/list/history journeys; 367–373 to Area A for malformed-report diagnostic rendering; 232 and 282 initially remained Area C. The later containing-file rerun reassigns 232 to Area B; row 282 is now closed after correcting the switched-host request counter. Row 234 is a separate, supplemental Area A discovery from the containing-file run. The guard recorder produced no file and appends only on a hit: 0 ordinary-path guard events in chunk A.

## Row 760 source decision

The pinned original Driver source settles the oracle: Session SQL uses a separate auto-commit connection and must not rely on the owner's uncommitted row. In `Session.java`, lines 695–704 describe/create the manual-commit and separate auto-commit connections; lines 3759–3772 pass `true` in both Session `createTableOperator` overloads. In `XFTableOperator.java`, lines 669–696 select the auto-commit Session connection for the main database and execute SQL on that selected connection. JavaDB's default isolation is documented as `TRANSACTION_READ_COMMITTED` at `Session.java:695–697`.

Pinned source: [Session.java](https://github.com/xead/XeadDriver/blob/6c077773b74c6d7dbcc253835cf8d347e4ffb1ef/src/xeadDriver/Session.java) and [XFTableOperator.java](https://github.com/xead/XeadDriver/blob/6c077773b74c6d7dbcc253835cf8d347e4ffb1ef/src/xeadDriver/XFTableOperator.java). This is not an open source question. Row 760 seeds ID 1 through a separate committed XF000 run before the scenario, so its Session SQL duplicate rejection no longer depends on seeing an owner's uncommitted row.

The environment-dependent write order is removed. The owner root now commits before the ID 3 Session write; a separate XF000 run invokes `session.createTableOperator` after that owner commit in both modes. This reflects the original Driver's separate auto-commit Session connection (`Session.java:695–704, 3759–3772`; `XFTableOperator.java:669–696`) without making the two runs assert different connection ordering. The switch-OFF fixture explicitly calls `instance.commit()` after that Session statement because the OFF path bypasses the workspace execution branch that supplies `independentOperators` (`index.ts:2420–2428, 2462–2465`); an OFF rerun without this commit left ID 3 unpersisted. The ON fixture does not owner-commit the Session statement and asserts that it adds one durable independent receipt with `changedRows: 1` and `auditRows: 1`. The existing final physical-data, history and version assertions are unchanged. The focused ON run passed the new Session-result and receipt assertions before reaching the still-failing `hostFault` assertion.

## Change → consumer → test

| Change | Consumer / invariant | Test |
| --- | --- | --- |
| `WorkspaceExecution.header` admits documented XF300 `headerRow`, `headerLink`, and `headerPrompt` replies to the frame's existing source/selection validation | `BorrowedXf000Execution` dispatches XF300 through the registered header callback; `ScriptLauncher` emits these header actions | `tests/e2e/header-detail.spec.ts`, physical CSV line 233; focused ON 1/1 passed after the fix |
| Switch-OFF header/runtime compatibility remains on the existing execution path | `ApplicationStore` and borrowed XF000/XF300 execution consumers with `XTEA_S12_FORCE_HOST` unset | `npx vitest run packages/storage/src/application-header-key-input.test.ts packages/storage/src/application-execution.test.ts`: 2 files / 357 tests passed |
| Row 760: seed ID 1 in a committed XF000 run; run the ID 3 Session write through a separate post-owner-commit XF000 function, committing it through the legacy owner only when the switch is OFF; assert its durable independent receipt ON | `ApplicationSessionWorkspaces.register` supplies `createIndependentOperators` in workspace mode; Session SQL uses its separate auto-commit connection and its receipt is independent of the owner's commit | `tests/e2e/table-operator-reads.spec.ts`; existing W4 coverage in `packages/storage/src/application-table-operator.test.ts` and `packages/storage/src/sqlite-session-workspace.test.ts` |
| Bind workspace Session `getNextNumber`/`setNextNumber` to independent durable numbering reservations and mirror the result into the base/local workspace image | `ProjectStore.startExecution` passes scoped adapters through the borrowed `XF000` and `RuleExecution` Session bridges; workspace list/aggregate and direct XF200 roots also bind through `sessionApi`; `SqliteSessionWorkspacePort` owns journaled writes; ordinary sessions retain the existing database path | `packages/storage/src/sqlite-session-workspace.test.ts` Session API case; `tests/e2e/numbering.spec.ts` row 405 ON/OFF; `packages/storage/src/application-execution.test.ts` and `packages/storage/src/application-rule-execution.test.ts` as direct consumers |
| Reserve generated XF200 `AUTO_NUMBER` values through the retained workspace's persistent `reserveRecordNumbers` port and mirror them before INSERT; keep the pathless `automaticNumbers(db, ...)` fallback for non-workspace execution | `ProjectStore.startExecution` and aggregate-child construction pass the callback to `WorkspaceExecution`; its retained record handler forwards it through `BorrowedXf000Execution.#record` to `RecordInvocation.write` and `generatedInsertValues` | `tests/e2e/numbering.spec.ts` row 405 and `tests/e2e/o01-generic-execution.spec.ts` rows 408/414; `packages/storage/src/application-record-execution.test.ts` and `packages/storage/src/application-execution.test.ts` OFF |
| In workspace `setSystemVariant`, check the main, base, and local DB-tagged bindings before reservation preflight, then return a nonterminal `ReadOnlySubDbWrite` as a guest error | `SqliteSessionWorkspacePort.setSystemVariant` must not let `image.assertReservationTarget` resolve a remote table through `physicalTable`; `BorrowedXf000Execution` preserves the catchable read-only CONTROL outcome | `tests/e2e/subdb-apply.spec.ts` row 719 ON/OFF; four direct consumer files OFF (59 tests) |
| Count the switched host's initial listing in its POST `/start` request for row 282, without changing the downstream read-effect assertions | `initial-continuation-review.spec.ts` request counter recognizes the workspace start path only when `XTEA_S12_FORCE_HOST=1`; the OFF path keeps its retained-query counter | `tests/e2e/initial-continuation-review.spec.ts`, physical CSV row 282; focused ON 1/1, containing file OFF 5/5 |
| Add an attempt UUID to direct record-write fixtures and a distinct tab identity to the concurrent XF310 writer | Switched `ownedRecord` requires `X-Xtea-Record-Attempt`; test runtime `X-Xtea-Tab` selects an independent client workspace. No production behavior changed. | O01 rows 406/407 (latent write), 410/416; prompt-list row 553. Downstream assertions stay unchanged. |
| Admit a direct workspace `XF200` `syncRead` rule to the coordinated native Evaluator bridge. A temporary coordinated business-constraint-to-`-1` mapping was removed after it left first failures unchanged and triggered TS2322. | `ownedRecord` gates `ProjectStore.openWorkspaceDirectRecord` on the host switch; `directRecordRules` binds `syncRead`, owner transaction, and registered projection. The failure is still C-owned: the new path no longer emits the unported Evaluator guard, but rows 753–756 remain failed and the error that closes the owner is unverified. | `tests/e2e/table-evaluator.spec.ts` rows 753–756, focused and full file ON; full file OFF. `application-table-evaluator.test.ts`, `application-rule-execution.test.ts`, and `application-execution.test.ts` OFF. |

## Staged evidence

| Step | Required scope | Result |
| --- | --- | --- |
| 1 | Focused failing cases, switch ON | Row 719 first failed because the status was absent; temporary diagnostic captured the unsupported CONTROL physical-table error. After the workspace-copy guard and bridge handling, focused ON passed 1/1 with return code `00`, message `Remote controls read-only`, and unchanged snapshot bytes. Row 760 committed-seed case: 0/1 at `table-operator-reads.spec.ts:523` (`audit unavailable` expected, `not authorized` received); independent receipt assertions passed first and the remaining cause is reassigned to Area B below. Row 282's focused counter case passed 1/1. Row 232: 0/1 at `header-detail.spec.ts:92`; row 233 after the XF300 fix: 1/1. Row 719, row 282, and row 232/233 focused runs had 0 guard hits. |
| 2 | Containing test file, ON and OFF | `subdb-apply.spec.ts`: 2/2 ON and 2/2 OFF, including row 719; 0 guard events in either run. `table-operator-reads.spec.ts`: with the source-backed separate Session writer, ON 3/4 (row 760 still fails at `hostFault`) and OFF 4/4; row 760 is reassigned to Area B for merge-safety ownership. `header-detail.spec.ts`: ON 1/3 passed (row 233); row 232 failed on the conflict message and row 234 on row-local error presentation. OFF 3/3 passed. `initial-continuation-review.spec.ts`: row 282 passes; ON 2/5 overall (rows 278, 280, and 281 fail as recorded below), OFF 5/5. |
| 3 | Directly affected consumers, OFF | `application-record-execution.test.ts` and `application-execution.test.ts`: 2 files / 20 tests passed after the retained number-reservation wiring. Earlier direct consumers passed 4 files / 59 tests for row 719, 2 files / 65 tests for row 760, and 2 files / 357 tests for XF300/runtime. All were OFF. |
| 4 | `npm run build`, then selected Playwright cases with `--workers=1` | Post-override-removal build passed (`✓ built in 4.67s`; `✔ Build complete in 2420ms`). Row 405 `numbering.spec.ts` passed ON and OFF (1/1 each); the ON guard log had 0 lines. Full O01 file: ON 5 passed / 12 failed (17 total), OFF 17/17; the ON guard log had 0 lines. Rows 408 and 414 pass in the O01 numbered-registration cases; the remaining O01 first failures/owners are listed in the row table. The six earlier discovery guard events remain; three are Area C Evaluator hits. |
| Supplemental | Assigned U2 browser cases, ON, `--workers=1` | Initial eight-case run passed 6/8 (449, 716, 720, 721, 759, 761). Row 719 subsequently passed focused ON and in the containing file ON/OFF. Row 760 still fails at `table-operator-reads.spec.ts:474` (`audit unavailable` expected, `not authorized` received) and is reassigned to Area B with the verified merge-safety cause below. |
| Flip chunk A | `npm run build`, then 18 selected inventory candidates ON, `--workers=1` | 6 passed / 12 failed in 2.5m. Passed 6, 152, 219, 238, 283, 374. Initial failures: Area B 151,155,218; Area A 367–373; Area C 232,282. Row 232 was subsequently reassigned to Area B after the containing-file rerun. No guard log / 0 hits. |
| Flip discovery chunks | Six selected chunks, 55 physical CSV rows ON, `--workers=1`; reused the prior passing build because product build inputs were unchanged | 15 passed / 40 failed. Per-chunk counts and every row's first failure/owner are in the discovery ledger above. Three Area B retained-CHECK-child guard events and three Area C Evaluator bridge events were recorded. |
| O01 prerequisite-complete rerun | Full `o01-generic-execution.spec.ts` ON and OFF, including the prerequisite tests | ON 5 passed / 12 failed of 17; OFF 17/17. Both numbered-registration cases pass ON and OFF, including `P9` and the batch-seed/header/detail reads (rows 408/414 pass). Current ON first failures: retained XF200 dialogs remain open for rows 406/407; the XF110 selected-set conflict status is absent for 409/415; the XF310 direct record write lacks `x-xtea-record-attempt` for 410/416; backup/restore rows 411–413 and 417–419 are blocked by that aborted journey. The earlier isolated grep excluded its required UI-definition setup and failed at the committed-project prerequisite; the full-file run includes it. ON guard log: 0 lines. |
| Row 760 diagnostic | `npm run build`, then only the row 760 Playwright case ON with temporary SQL-authorizer/workspace-image tracing | Build passed (`✔ Build complete in 1775ms`). The failing hostFault created workspace image 4 after `broken_audit` was present: `historyTrigger:true`; `#installCounters` skipped `xtea_app_history` because `checkMergeTable` rejected its trigger-bearing schema, leaving `historyChecked:false`. `WorkspaceImage.#writePolicy` then returned `SQLITE_DENY` for `SQLITE_INSERT` (`code:18`) on `xtea_app_history`; the denying authorizer scope was index 0, source `(code, table, _column, schema, trigger) => this.#writePolicy(code, table, schema, trigger)`. Thus the workspace policy blocks the statement before SQLite can execute the injected trigger and raise `audit unavailable`. Temporary tracing was removed; no assertion was changed. Guard recorder produced no file (0 owner-close guard events). |
| Final check | `npm run check` | Passed, exit 0: `pass: All 1632 files are correctly formatted`; `Found 0 errors and 15 warnings in 1566 files`. The post-record-edit verification is the final `npm run check` output in the handoff. |
| Attempt-header setup continuation | Full O01 and prompt-list files ON/OFF, `--workers=1`; build preceded browser cases | O01 ON 5/17 passed, 12 failed; OFF 17/17. The row 410/416 direct updates now succeed with attempt UUID and distinct tab, then fail at retained XF310 feedback (`別の画面` expected, `Not committed; pending work retained.` received at line 511); rows 406/407 still stop at retained XF200 close assertions before latent writes. Prompt-list ON 5/7 passed, 2 failed; OFF 7/7. Row 553's `CODES` assertion passes; rows 554/555 remain at the candidate-list free-input timeout and empty reference options. O01 and prompt-list guard logs: 0 events. |
| Evaluator bridge diagnostic | Build then focused rows 753–756 ON; full `table-evaluator.spec.ts` ON/OFF with `--workers=1`; direct consumers OFF | Build passed (`✓ built in 3.96s`; `✔ Build complete in 1980ms`). The focused 4 cases remain 4 failed; the containing file was ON 5 passed / 5 failed and OFF 10/10. ON guard log is absent (0 events). Direct consumers `application-table-evaluator.test.ts`, `application-rule-execution.test.ts`, and `application-execution.test.ts` OFF: 3 files / 113 tests passed. The switch-gated `RuleExecution.coordinatedEvaluator` now admits `syncRead` only for `XF200`, removing the prior three guard events on this file run. Rows 753–756 still fail; a temporary coordinated business-constraint mapping did not change their first failures and was removed after `npm run check` found `application-table-evaluator.ts(1189,7): error TS2322`. The exact exception leading to return code 99 remains unverified. Final `npm run check` passed: All 1632 files formatted; 0 errors and 15 warnings. |

Owner-close guard hits in the recorded runs: six from the original discovery run, including three Area B retained-CHECK-child events and three historical Area C Evaluator bridge events. Row 405, O01, prompt-list, and the latest table-evaluator ON reruns add zero hits; the latest table-evaluator containing file alone has zero guard events, but rows 753–756 remain failing. Current dispositions across the original 81-row assignment are 33 closed, 19 still failing in Area C, 14 reassigned to Area A, and 15 to Area B. Supplemental CSV line 234 is an additional Area A containing-file discovery outside that denominator; line 233 passed after the generic XF300 adapter fix. The full Area C zero-guard goal is not yet established. No row is closed from aggregate totals alone.

Initial baseline run after the user restored the lockfile-aligned dependency tree: `npm run build` passed on Node `v24.22.2`. The first focused ON Playwright attempt could not launch because Chromium was absent; after installing the Playwright Chromium browser, the original row 760 case reached the switched host and failed at `waiting.logs`: expected `primary-key`, received `[]`. A committed-seed attempt with the independent Session write before owner commit returned 409 `Not committed; pending work retained`; that result was traced to the full-snapshot dependency on `xtea_app_history` and was not evidence of owner/session connection aliasing. The current fixture no longer uses environment-dependent ordering: the ID 3 Session statement runs in a separate XF000 function after the owner commits, with the ON path asserting its durable independent receipt. The host-fault mismatch remains as described below.

## Current checkpoint status

The row 760 committed-seed ON case still fails at the later audit-fault control with `not authorized` before final physical-data assertions; its Session-write result and durable receipt pass first, and the remaining failure is reassigned to Area B merge-safety ownership. The row 233 native XF300 path passes after admitting the documented header reply. Physical CSV row 232 remains a switch-ON failure owned by Area B (concurrent child-edit conflict message); supplemental row 234 is an Area A row-local error-presentation failure. Row 719 passes ON/OFF; row 282 is closed by switched-host request counting. The original 55-row discovery run was 15 passed / 40 failed; after the row 405 and attempt-header reruns, the 81-row assignment is 33 closed, 19 C failures, 14 A, and 15 B. Table-evaluator rows 753–756 still fail; their latest ON file run has zero guard events, while the earlier discovery captured three ordinary Area C guard hits. No A/B implementation was changed in this group.

### Row 282 switched-host initial listing

The physical CSV row 282 is `tests/e2e/initial-continuation-review.spec.ts`, title “zero/all reads past the old page limit; explicit same-filter refresh reruns read effects, reload does not”. Its first failure was at line 249: expected one query, received zero. In workspace mode the initial listing is carried by the POST `/start` request, so the test counter now counts that request only when `XTEA_S12_FORCE_HOST=1`; the read-effect assertions are unchanged. The focused ON case passed 1/1. The containing file passed OFF 5/5 and ON 2/5, with row 282 passing. The three adjacent ON failures are outside this work and reassigned to Area B retained-screen ownership: row 278 at line 72 expected `ReadTimes === "2"` but received `undefined`; row 280 at line 154 could not find `child 1`; row 281 at line 208 could not find `row1 updated`. These cases were not modified.

### Row 760 diagnostic status

The denial path is verified for the reported row 760 scenario: the Playwright server trace shows workspace image 4 was created with the injected history trigger present; `checkMergeTable` rejected the trigger-bearing history table and `#installCounters` left it out of `#checked`; the image's `#writePolicy` then denied the history INSERT through the exact active SQL-authorizer scope. The `broken_audit` SQLite trigger therefore never ran. No broad WorkspaceImage merge-policy change was made; the existing `audit unavailable` assertion and unported-trigger guard remain unchanged. The original Driver source settles the Session visibility question and the fixture now reflects it. The remaining failure is in the broad workspace-image merge-safety boundary, outside Area C's SQL/startup path; row 760 is reassigned to Area B for this exact cause. Do not admit trigger-bearing tables or change/retarget the assertion.

### Row 719 read-only CONTROL path

The first failure was an absent status at `subdb-apply.spec.ts:99`; the captured start state was failed with `サブDB CONTROL / WebRemoteControls_Variants の実行は未対応です。`. A guard only on the main workspace connection still reached this error because `WorkspaceImage.assertReservationTarget` resolves the base image's physical table before reservation preflight. The final fix applies `assertMainWrite` to the main, base, and local connections before that resolution, and the workspace Session bridge returns a nonterminal `ReadOnlySubDbWrite` as a guest error. This preserves the script's catch and unchanged snapshot assertion. Focused ON passed 1/1; the containing file passed 2/2 ON and 2/2 OFF; direct consumers passed 4 files / 59 tests OFF; no row 719 guard event occurred.

### Row 405 retained XF200 generated-number dispatch

The reachable path is `RecordForm` → `ScriptLauncher` POST `/start` and `/runs/:id/reply` → `ProjectStore.startExecution` → switch-gated `WorkspaceExecution` → its retained XF200 presenter → `BorrowedXf000Execution.#record` → `RecordInvocation.write` → `persistWriteSteps`/`generatedInsertValues`. The inserted field's `AUTO_NUMBER` is generated by the record insert path; it does not use the unrelated `Session.getNextNumber()` bridge. Before this change, the retained `RecordInvocation` did not receive `reserveNumbers`, so `generatedInsertValues` fell back to `automaticNumbers(db, ...)` on the borrowed workspace view, which has no persistent SQLite location and produced `採番には保存先のあるSQLiteが必要です。`.

The fix wires the existing `SqliteSessionWorkspacePort.reserveRecordNumbers` operation through both root and aggregate-child `WorkspaceExecution` construction, `BorrowedXf000Execution.#record`, and `RecordInvocation.write`. This uses generic function dispatch, mirrors the reservation through the existing port, and leaves the optional callback absent on the switch-OFF path. No test oracle changed. `tests/e2e/numbering.spec.ts` passes ON and OFF (1/1 each); the ON guard log has 0 lines. O01's authored and imported numbered-registration cases pass ON and OFF (rows 408 and 414); the direct header/detail reads also pass. `application-record-execution.test.ts` plus `application-execution.test.ts` passed OFF (2 files / 20 tests). The full O01 file is ON 5/17 and OFF 17/17; its remaining failures and owners are itemized above.

## Checkpoint inventory, ownership, and browser targets

At checkpoint entry, `devin/s12e-flip` tracked an existing `origin/devin/s12e-flip` at `ae7b5255d63d792c93bdb39ffc4d1f3be7530de0` (`fix: handle read-only workspace CONTROL writes`); local and remote tips matched. The requested base `origin/task/s12b-compose` is `b35ea779dc2aa3fdd29a459c11efab215a6addba`. No force override is in the checkpoint.

Coverage reconciliation: the CSV contains 766 data rows (517 Flip, 10 U2, one W7). The assigned Area C set is 73 Flip candidates plus U2 `449, 716, 719, 720, 721, 759, 760, 761` (81 total); W7 row 12 is excluded. The 73 Flip candidates are covered by the earlier 18-row run and the subsequent 55-row discovery run. T1's summary names 46 unobserved Flip rows, while the accessible row lists identify 44: `367–374, 668–671, 675–690, 693–695, 697–699, 702, 709–711, 715, 752–756`. The referenced raw `.orchestration/s12d-t1-flip/` artifacts are absent; the 2-row difference remains unresolved, not guessed. Current dispositions across the 81 assigned rows are 33 closed, 19 still failing in C, 14 reassigned to A, and 15 reassigned to B. C failures are `411–413, 417–419, 554–555, 562, 693–695, 698–699, 711, 753–756`. A owns `367–373, 675, 678, 681, 684, 686, 688, 690`; B owns `151, 155, 218, 232, 406, 407, 409, 410, 415, 416, 676, 679, 682, 752, U2 760`.

The own-row dispositions now include Flip rows 405, 408, 414, and 553 closed. Rows 406–407, 409/415, and 410/416 are reassigned to B for current retained-screen failures; 406/407 retain latent direct-write setup behind their screen failure, and 410/416 reach the unchanged conflict assertion after the direct update succeeds. Rows 411–413 and 417–419 remain C-owned but blocked downstream of that retained conflict feedback; rows 554/555, 562, 693–695, 698–699, 711, and 753–756 remain C-owned. U2 449, 716, 719–721, 759, and 761 remain closed; U2 760's source-backed Session visibility decision is settled but its audit-fault outcome is reassigned to B; Flip 232's concurrent-child conflict is reassigned to B. Row 760 follows the original Driver: `Session.java:695–704, 3759–3772` and `XFTableOperator.java:669–696` show a separate auto-commit Session connection, so Session SQL must not see an owner's uncommitted row. The source is pinned at commit `6c077773b74c6d7dbcc253835cf8d347e4ffb1ef` in the preceding section.

Exact browser targets (physical CSV row @ test-start line):

| Playwright file | Assigned physical CSV rows @ test-start lines |
| --- | --- |
| `tests/e2e/application-apply.spec.ts` | 6@589 |
| `tests/e2e/concurrency-recovery.spec.ts` | 151@41, 152@41, 155@41 |
| `tests/e2e/filter-history.spec.ts` | 218@54, 219@210 |
| `tests/e2e/header-detail.spec.ts` | 232@34 |
| `tests/e2e/header-key-input.spec.ts` | 238@77 |
| `tests/e2e/initial-continuation-review.spec.ts` | 282@249 |
| `tests/e2e/initial-listing.spec.ts` | 283@73 |
| `tests/e2e/malformed-report.spec.ts` | 367–374@46 |
| `tests/e2e/numbering.spec.ts` | 405@47 (failing save assertion at line 95) |
| `tests/e2e/o01-generic-execution.spec.ts` | 406–407@180, 408@350, 409@393, 410@448, 411@287, 412–413@261, 414@350, 415@393, 416@448, 417@287, 418–419@261 |
| `tests/e2e/option-dialog.spec.ts` | U2 449@219 |
| `tests/e2e/prompt-list.spec.ts` | 553–555@31 |
| `tests/e2e/prompt.spec.ts` | 562@471 |
| `tests/e2e/record-rule-call.spec.ts` | 668@39 |
| `tests/e2e/reference-editor.spec.ts` | 669–670@421, 671@603 |
| `tests/e2e/report-pdf.spec.ts` | 675@125 |
| `tests/e2e/report-transactions.spec.ts` | 676–683@118, 684–690@299 |
| `tests/e2e/rule-events.spec.ts` | 693@95, 694@225, 695@344, 697@544, 698–699@718 |
| `tests/e2e/script-events-editor.spec.ts` | 702@193 |
| `tests/e2e/session-rates.spec.ts` | 709@27 |
| `tests/e2e/session.spec.ts` | 710@25 |
| `tests/e2e/settle.spec.ts` | 711@42 |
| `tests/e2e/single-selection.spec.ts` | 715@98 |
| `tests/e2e/sql-context.spec.ts` | U2 716@87 |
| `tests/e2e/subdb-apply.spec.ts` | U2 719@98, U2 720@209 |
| `tests/e2e/subdb-controls.spec.ts` | U2 721@129 |
| `tests/e2e/table-evaluator.spec.ts` | 752@138, 753–755@481, 756@481 |
| `tests/e2e/table-operator-reads.spec.ts` | U2 759@209, U2 760@404 (audit-fault assertion at line 523) |
| `tests/e2e/table-operator-write.spec.ts` | U2 761@46 |

Scope note: row 405 is a C-owned Flip row. Its generic Session-number reservation/mirroring touches storage and `ProjectStore` Session/SQL-context adapters, not just fixture setup. That fits the assigned SQL-context/sub-DB routing and startup/replay regions, but is broader than a test-only flip migration. No sample-specific dispatch was added. The public switch remains off; the local-only force override was removed before this checkpoint. The row-405, O01, and prompt-list ON reruns added zero guard hits, but the earlier discovery run still records three ordinary Area C Evaluator guard hits. Scoped shell Playwright reruns were performed; no UI-driven manual inspection was done.

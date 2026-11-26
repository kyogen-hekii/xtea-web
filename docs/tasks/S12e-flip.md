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

### Numbering and attempt/frame change impact

| Change | Consumer path | Existing test coverage |
| --- | --- | --- |
| `sqlite-session-workspace.ts` file-backed `getNextNumber`, exposed by `application-session-workspaces.ts`; `application-session.ts` binds it to a workspace DB view, and `index.ts` binds root, detached-timer, list, and direct-record views | `sessionApi().getNextNumber()` and XF200 generated-number reservation on the selected Session workspace | `tests/e2e/numbering.spec.ts` (405), `tests/e2e/prompt.spec.ts` U4 (562); switch-OFF U4 is unchanged and passes |
| `ProjectStore.startExecution` passes `reserveRecordNumbers` through `WorkspaceExecution` to `BorrowedXf000Execution.#record`, then `RecordInvocation.write`/`persistWriteSteps` | Retained XF200 generated INSERTs reserve on the file-backed project DB instead of falling back to an empty-location borrowed connection | `tests/e2e/numbering.spec.ts` (405); O01 numbered-registration/API-seed tests (408, 414) |
| Borrowed XF200 return maps are restored with their `MapTransfer.graph.returned` roots before JSON-safe result projection | Preserves exceptional numeric values in the public `resultNumbers` sidecar for the workspace execution response | `tests/e2e/prompt.spec.ts` U4 assertions at 508–528 (562); sidecar assertions now pass ON |
| Fresh `X-Xtea-Record-Attempt` headers on stale-save and invalid-control requests; the concurrent XF310 writer uses one fresh `X-Xtea-Tab` on both its read and write | Attempt validation is distinct from per-tab Session ownership; the external writer is a separate Session while the retained XF310 Session waits | O01 rows 406/407 still stop at the earlier retained XF200 binding error; rows 411/417 reach the retained merge-conflict message after the distinct-tab write; `prompt-list.spec.ts` row 553 passes |

Current focused ON evidence after numbering and request-identity changes: row 405 passes; O01 rows 408/414 pass, and the child-selection steps for rows 410/416 are reached. Full O01 is 5 passed / 12 failed. Rows 406/407 stop at the retained XF200 save/close boundary with the `physicalTable()` missing-binding error (`application-store.ts:521`), before the stale PUT; rows 409/415 stop at the absent retained XF110 selected-set status. Rows 411/417 use a distinct `X-Xtea-Tab` on both external read and write; the PUT succeeds, then the retained save receives `Not committed; pending work retained.` instead of the unchanged `別の画面` assertion (`o01-generic-execution.spec.ts:511`). The later snapshot assertion is not reached. Rows 412/418 read `Initial journey` instead of `Journey saved header`, and rows 413/419 lack the restore artifact, downstream of the preceding retained conflict. These O01 boundaries are Area B. Row 553 passes focused ON 1/1; prompt-list is 5/7 ON and 7/7 OFF, with rows 554/555 at missing retained XF100 dialog/options boundaries. For row 562, the borrowed XF200 sidecar now passes its unchanged assertions at `prompt.spec.ts:508–528`; the same test then sends root XF100 `selectionPrompt` at `:533`, which is rejected with 422 `このワークスペース実行では使用できない操作です。` because the selection reply adapter admits query/select/close but not this prompt action (`application-workspace-execution.ts:634–656`). That retained XF100 prompt boundary is Area B. The separate definition-driven selection prompt at `:223` also remains blocked by the unsupported workspace operation.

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
| Closed in this handoff | U2 449, 716, 719, 720, 721, 759, 761; Flip 6, 152, 219, 238, 282, 283, 374, 405, 408, 410, 414, 416, 553, 668–671, 677, 680, 683, 685, 687, 689, 697, 702, 709, 710, 711, 715, 753 | 37 |
| Still failing; Area C owns | — | 0 |
| Reassigned to Area B: retained journeys / workspace-image merge safety | Flip 151 (copied tab did not show the live-execution message at `concurrency-recovery.spec.ts:151`), 155 (loaded-membership summary absent at `d13-review.spec.ts:19`), 218 (owner logout expected 200, received 401 at `filter-history.spec.ts:420`), 232 (concurrent child edit: expected `別の画面`, received `Not committed; pending work retained` at `header-detail.spec.ts:92`), 406–407 (retained XF200 form missing-table-binding error before stale PUT), 409/415 (retained XF110 selected-set status absent), 411/417 (retained XF310 merge-conflict message), 412–413/418–419 (downstream save/restore checks blocked by that retained conflict), 554/555 (retained XF100 dialog/options absent), 562 (retained XF200 result sidecar omitted after save), 676, 679, 682 (retained child form absent at `report-transactions.spec.ts:170`), 693–695 and 698–699 (retained XF310 rule/status outcomes absent), 752 (retained-wait dialog absent at `table-evaluator.spec.ts:215`), 754–756 (ordinary retained Evaluator bridge calls hit the unported guard), U2 760 (`checkMergeTable` rejects trigger-bearing `xtea_app_history`; `#writePolicy` denies INSERT before the trigger can raise `audit unavailable`) | 30 |
| Reassigned to Area A: reports and report outcomes | Flip 367–373 (malformed-report diagnostics absent at `malformed-report.spec.ts:94,110`), 675 (report start says displayed batch editor not found at `report-pdf.spec.ts:143`), 678, 681, 684 (handled-99 checkpoint table mismatch at `report-transactions.spec.ts:221`), 686, 688, 690 (ordinary report output list not empty at `report-transactions.spec.ts:410`) | 14 |
| Pending current rerun | — | 0 |
| Outside Area C (W7-owned) | 12 (not part of this area's 81-row set) | 0 |

### Latest 55-row discovery rerun — switch ON, workers=1

The 55 residual candidates were selected by physical CSV row ID, across six targeted Playwright chunks. The already-passing build was reused because no product build input changed during the test-only fixture and record edits. Initial result: 15 passed / 40 failed; at that point 29 were assigned to Area C, seven to Area A, and four to Area B. Six guard events were recorded: three retained-CHECK-child events during Area B report-transaction rows, and three Evaluator bridge events during the table-evaluator chunk. Follow-up diagnosis reclassified the Evaluator rows 754–756 to Area B; current Area C guard count is zero.

| Chunk (physical CSV rows) | Selected | Passed | Failed | Guard hits |
| --- | ---: | ---: | ---: | ---: |
| 405–419 | 15 | 0 | 15 | 0 (the full O01 spec rerun included all candidates and prerequisites) |
| 553–555, 562 | 4 | 0 | 4 | 0 |
| 668–671 | 4 | 4 | 0 | 0 |
| 675–690 | 16 | 6 | 10 | 3 (Area B retained CHECK child) |
| 693–695, 697–699, 702, 709–711 | 10 | 4 | 6 | 0 |
| 715, 752–756 | 6 | 1 | 5 | 3 (Area B Evaluator bridge) |
| **Total** | **55** | **15** | **40** | **6** |

| Physical CSV row | Disposition | First failure / reason |
| ---: | --- | --- |
| 405 | Closed | Focused ON numbering case passes after generated XF200 inserts use the file-backed reservation callback. |
| 406 | Reassigned — Area B | Retained XF200 save leaves its form open with the missing-table-binding alert (`application-store.ts:521`, O01 line 147); the stale PUT at `:172–182` is not reached. |
| 407 | Reassigned — Area B | Same retained XF200 save boundary for the imported application (`o01-generic-execution.spec.ts:113`); stale PUT is not reached. |
| 408 | Closed | Full O01 ON run passes the numbered-registration/API-seed case. |
| 409 | Reassigned — Area B | Nested XF110 selected-set operation reaches its retained dialog, but the expected `子の処理でレコードが変更されています` status is absent at `o01-generic-execution.spec.ts:415`. |
| 410 | Closed | XF310 journey reaches and passes the child-record-selection steps; its later conflict-message assertion is row 411. |
| 411 | Reassigned — Area B | Distinct-tab external write succeeds; retained XF310 save receives `Not committed; pending work retained.` instead of `別の画面` at `o01-generic-execution.spec.ts:511`. The following snapshot assertion is not reached. |
| 412 | Reassigned — Area B | Backup test reads `Initial journey` instead of `Journey saved header` at `:568`, downstream of the preceding retained conflict. |
| 413 | Reassigned — Area B | Restore artifact is absent at `:605` because the prerequisite backup journey did not complete after the retained conflict. |
| 414 | Closed | Full O01 ON run passes the numbered-registration/API-seed case. |
| 415 | Reassigned — Area B | Imported XF110 selected-set operation has the same missing retained status at `:415`. |
| 416 | Closed | Imported XF310 journey reaches and passes child-record selection; its later conflict-message assertion is row 417. |
| 417 | Reassigned — Area B | Same distinct-tab retained XF310 conflict outcome as row 411 (`:511`); the unchanged Japanese assertion does not match the workspace message. |
| 418 | Reassigned — Area B | Imported backup reads `Initial journey` instead of `Journey saved header` because the retained conflict prevents final save (`:568`). |
| 419 | Reassigned — Area B | Imported restore artifact is absent after the prerequisite backup journey fails (`:605`). |
| 553 | Closed | Fresh attempt header admits the invalid-control request to `CODES` validation; focused ON passes 1/1. |
| 554 | Reassigned — Area B | ON prompt-list run has no retained XF100 candidate-list dialog or field at `prompt-list.spec.ts:240`; the runner menu remains visible. |
| 555 | Reassigned — Area B | Direct `/references` returns `Remote B`, but the retained XF100 select has zero options at `prompt-list.spec.ts:436`. |
| 562 | Reassigned — Area B | Borrowed XF200 now restores the `resultNumbers` sidecar (assertions at `prompt.spec.ts:508–528` pass ON); the test then fails at root XF100 `selectionPrompt` with 422 at `:533`. `WorkspaceExecution` returns the unsupported-operation refusal from its selection reply validator (`application-workspace-execution.ts:634–656`); this retained prompt port belongs to B. |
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
| 693 | Reassigned — Area B | Retained XF310 detail field stays `before 2` instead of the AS/AU rule result `write summary` at `rule-events.spec.ts:120`. |
| 694 | Reassigned — Area B | Retained XF310 detail field stays `before 2` instead of the AS rule result `read tail` at `rule-events.spec.ts:253`. |
| 695 | Reassigned — Area B | The retained XF310 CHECK/preview action does not render the expected `まだ保存していません` status at `rule-events.spec.ts:394`. |
| 697 | Closed | Imported multi-event/held-rule case passed. |
| 698 | Reassigned — Area B | Header DELETE remains at the retained `BD event wait`; the expected `delete phase veto` alert is absent at `rule-events.spec.ts:761`. |
| 699 | Reassigned — Area B | Same retained header DELETE/`BD event wait` boundary as row 698 (`:761`). |
| 702 | Closed | Native table script-events editor case passed. |
| 709 | Closed | Web-created session-rate metadata case passed. |
| 710 | Closed | Session startup date-filter/restart case passed. |
| 711 | Closed | Workspace startup carries the initial child list in POST `/start`; test-only route gating now holds that response without changing the OFF reply-route setup. Full `settle.spec.ts` passes 5/5 ON and 5/5 OFF. |
| 715 | Closed | XF200 prompt single-selection case passed. |
| 752 | Reassigned — Area B | `table-evaluator.spec.ts:215`: remote-primary retained-wait dialog was absent. |
| 753 | Closed | The definition-driven Evaluator case passes ON and OFF; the current selected ON guard log contains only the three public table-rule cases below. |
| 754 | Reassigned — Area B | Public table-rule path returns a storage error instead of HTTP 201 and hits `Owner close: unported borrowed XF000 bridge: Evaluator` (`application-execution.ts:981, 5702–5806`). |
| 755 | Reassigned — Area B | Same ordinary unported Evaluator bridge boundary as row 754; this public table-rule variant produces one of the three guard events. |
| 756 | Reassigned — Area B | Same ordinary unported Evaluator bridge boundary as row 754; this public table-rule variant produces one of the three guard events. |

The report-chunk guard log contained three `Owner close: unported borrowed XF000 bridge: retained CHECK child` events from `RuleExecution.control`; these are assigned to Area B with rows 676/679/682. The table-evaluator chunk contained three `Owner close: unported bridge: Evaluator` events in the public table-rule rejection variants (unique, foreign-key, and varchar-length) at `table-evaluator.spec.ts:404`; the workspace bridge guard is reached and returns the storage error before HTTP 201. These are rows 754–756 and are Area B-owned retained Evaluator ports. The three Evaluator guard events are not Area C hits; the temporary guard remains enabled.
The local WIP admission experiment later recorded zero Evaluator guard events on its focused/full table-evaluator run but left the row 753 status and rows 754–756 closed-response failures; it is not treated as a verified resolution. The exact current dispatch and exception must be rechecked after merging the new `BorrowedXf000Execution` changes. The temporary guard remains enabled.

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
| Switched-host settlement test gates the initial child-list payload on POST `/start`; the OFF path keeps its separate `selectionQuery` reply route | `startAndSettle` waits while the parent response and child list are pending | `tests/e2e/settle.spec.ts`: 5/5 ON and 5/5 OFF |
| `WorkspaceExecution.header` admits documented XF300 `headerRow`, `headerLink`, and `headerPrompt` replies to the frame's existing source/selection validation | `BorrowedXf000Execution` dispatches XF300 through the registered header callback; `ScriptLauncher` emits these header actions | `tests/e2e/header-detail.spec.ts`, physical CSV line 233; focused ON 1/1 passed after the fix |
| Switch-OFF header/runtime compatibility remains on the existing execution path | `ApplicationStore` and borrowed XF000/XF300 execution consumers with `XTEA_S12_FORCE_HOST` unset | `npx vitest run packages/storage/src/application-header-key-input.test.ts packages/storage/src/application-execution.test.ts`: 2 files / 357 tests passed |
| Row 760: seed ID 1 in a committed XF000 run; run the ID 3 Session write through a separate post-owner-commit XF000 function, committing it through the legacy owner only when the switch is OFF; assert its durable independent receipt ON | `ApplicationSessionWorkspaces.register` supplies `createIndependentOperators` in workspace mode; Session SQL uses its separate auto-commit connection and its receipt is independent of the owner's commit | `tests/e2e/table-operator-reads.spec.ts`; existing W4 coverage in `packages/storage/src/application-table-operator.test.ts` and `packages/storage/src/sqlite-session-workspace.test.ts` |
| Bind workspace Session `getNextNumber`/`setNextNumber` to independent durable numbering reservations and mirror the result into the base/local workspace image | `ProjectStore.startExecution` passes scoped adapters through the borrowed `XF000` and `RuleExecution` Session bridges; workspace list/aggregate and direct XF200 roots also bind through `sessionApi`; `SqliteSessionWorkspacePort` owns journaled writes; ordinary sessions retain the existing database path | `packages/storage/src/sqlite-session-workspace.test.ts` Session API case; `tests/e2e/numbering.spec.ts` row 405 ON/OFF; `packages/storage/src/application-execution.test.ts` and `packages/storage/src/application-rule-execution.test.ts` as direct consumers |
| In workspace `setSystemVariant`, check the main, base, and local DB-tagged bindings before reservation preflight, then return a nonterminal `ReadOnlySubDbWrite` as a guest error | `SqliteSessionWorkspacePort.setSystemVariant` must not let `image.assertReservationTarget` resolve a remote table through `physicalTable`; `BorrowedXf000Execution` preserves the catchable read-only CONTROL outcome | `tests/e2e/subdb-apply.spec.ts` row 719 ON/OFF; four direct consumer files OFF (59 tests) |
| Count the switched host's initial listing in its POST `/start` request for row 282, without changing the downstream read-effect assertions | `initial-continuation-review.spec.ts` request counter recognizes the workspace start path only when `XTEA_S12_FORCE_HOST=1`; the OFF path keeps its retained-query counter | `tests/e2e/initial-continuation-review.spec.ts`, physical CSV row 282; focused ON 1/1, containing file OFF 5/5 |
| Add an attempt UUID to direct record-write fixtures and a distinct tab identity to the concurrent XF310 writer | Switched `ownedRecord` requires `X-Xtea-Record-Attempt`; test runtime `X-Xtea-Tab` selects an independent client workspace. No production behavior changed. | O01 rows 406/407 (latent write), 410/416; prompt-list row 553. Downstream assertions stay unchanged. |
| WIP: admit direct workspace `XF200` `syncRead` rules to the coordinated Evaluator bridge; not yet accepted pending exact owner-close and scope/settlement verification | The direct record path is switch-gated through `ProjectStore.openWorkspaceDirectRecord`; the source branch and current owner error must be correlated before treating this admission as correct. | Rows 753–756 in `tests/e2e/table-evaluator.spec.ts`; current local WIP focused/full ON/OFF evidence below. |

## Staged evidence

| Step | Required scope | Result |
| --- | --- | --- |
| 1 | Focused failing cases, switch ON | Row 719 first failed because the status was absent; temporary diagnostic captured the unsupported CONTROL physical-table error. After the workspace-copy guard and bridge handling, focused ON passed 1/1 with return code `00`, message `Remote controls read-only`, and unchanged snapshot bytes. Row 760 committed-seed case: 0/1 at `table-operator-reads.spec.ts:523` (`audit unavailable` expected, `not authorized` received); independent receipt assertions passed first and the remaining cause is reassigned to Area B below. Row 282's focused counter case passed 1/1. Row 232: 0/1 at `header-detail.spec.ts:92`; row 233 after the XF300 fix: 1/1. Row 719, row 282, and row 232/233 focused runs had 0 guard hits. |
| 2 | Containing test file, ON and OFF | `subdb-apply.spec.ts`: 2/2 ON and 2/2 OFF, including row 719; 0 guard events in either run. `table-operator-reads.spec.ts`: with the source-backed separate Session writer, ON 3/4 (row 760 still fails at `hostFault`) and OFF 4/4; row 760 is reassigned to Area B for merge-safety ownership. `header-detail.spec.ts`: ON 1/3 passed (row 233); row 232 failed on the conflict message and row 234 on row-local error presentation. OFF 3/3 passed. `initial-continuation-review.spec.ts`: row 282 passes; ON 2/5 overall (rows 278, 280, and 281 fail as recorded below), OFF 5/5. |
| 3 | Directly affected consumers, OFF | `npx vitest run packages/storage/src/application-execution.test.ts packages/storage/src/sqlite-session-workspace.test.ts packages/storage/src/application-timer-subdb.test.ts packages/storage/src/application-system-variants.test.ts`: 4 files / 59 tests passed. Earlier row-760 consumers passed 2 files / 65 tests, and XF300/runtime consumers passed 2 files / 357 tests. All were OFF; row 719 direct-consumer run had no guard events. |
| 4 | `npm run build`, then selected Playwright cases with `--workers=1` | Latest product build passed (`✔ Build complete in 2086ms`). Row 719 focused case passed ON 1/1; its containing `subdb-apply.spec.ts` passed 2/2 ON and 2/2 OFF. Row 282 focused ON passed 1/1; containing `initial-continuation-review.spec.ts` was ON 2/5 and OFF 5/5. Row 760's containing file remains ON 3/4 and OFF 4/4 with the audit-fault failure reassigned. Row 719's focused and containing runs had 0 guard events; the six discovery guard events remain as recorded above. |
| Supplemental | Assigned U2 browser cases, ON, `--workers=1` | Initial eight-case run passed 6/8 (449, 716, 720, 721, 759, 761). Row 719 subsequently passed focused ON and in the containing file ON/OFF. Row 760 still fails at `table-operator-reads.spec.ts:474` (`audit unavailable` expected, `not authorized` received) and is reassigned to Area B with the verified merge-safety cause below. |
| Flip chunk A | `npm run build`, then 18 selected inventory candidates ON, `--workers=1` | 6 passed / 12 failed in 2.5m. Passed 6, 152, 219, 238, 283, 374. Initial failures: Area B 151,155,218; Area A 367–373; Area C 232,282. Row 232 was subsequently reassigned to Area B after the containing-file rerun. No guard log / 0 hits. |
| Flip discovery chunks | Initial run of six selected chunks, 55 physical CSV rows ON, `--workers=1`; reused the prior passing build because product build inputs were unchanged | Initial run: 15 passed / 40 failed. Follow-up reruns and boundary checks updated the final row dispositions to 23 closed, 32 reassigned, zero Area C; the three Evaluator guard events are now assigned to Area B rows 754–756. Per-row first failures/owners are in the discovery ledger above. |
| O01 containing file | Full `o01-generic-execution.spec.ts` ON and OFF after attempt headers and the separate-tab writer setup | ON 5/17, OFF 17/17; 0 guard events. Rows 405/408/414 and child selection 410/416 pass; remaining O01 first failures are assigned to B at the retained XF200/XF110/XF310 boundaries above. |
| Prompt files | Full `prompt-list.spec.ts` and `prompt.spec.ts`, ON/OFF | After the borrowed result-map fix, prompt-list is 5/7 ON and 7/7 OFF; row 553 passes and 554/555 fail at retained XF100 dialog/options. Prompt is 2/4 ON and 4/4 OFF; row 562's sidecar assertions pass, then its XF100 selectionPrompt fails at the verified B boundary above. Combined: 7/11 ON, 11/11 OFF. |
| Settlement and rule/evaluator cases | `settle.spec.ts` full file ON/OFF; `rule-events.spec.ts` and `table-evaluator.spec.ts` ON/OFF, `--workers=1` | Settlement passes 5/5 ON and 5/5 OFF after the switch-aware start-response test setup. Rule-events file: 2/7 ON, 7/7 OFF; rows 693–695 fail on unchanged XF310 detail/status values at lines 120, 253, and 394, and rows 698–699 fail while the retained header DELETE remains at its BD wait without the expected alert at line 761; these are Area B event/screen outcomes. Table-evaluator file: 5/10 ON, 10/10 OFF; row 753 passes, row 752 misses its retained-wait dialog, and rows 754–756 produce three ordinary Evaluator bridge guard hits in the public table-rule variants, assigned to B. A supplemental, non-inventory test at `:303` also fails at the root start response (expected waiting with a unique diagnostic, received failed with no logs); the command did not log an Evaluator guard for that case, so its cause/owner is not claimed here. The command's grep pattern did not narrow these invocations, so the counts are full scoped-file results. |
| Direct storage consumers, OFF | Numbering, workspace, session and runtime consumer tests | 5 files / 116 tests passed. |
| Row 760 diagnostic | `npm run build`, then only the row 760 Playwright case ON with temporary SQL-authorizer/workspace-image tracing | Build passed (`✔ Build complete in 1775ms`). The failing hostFault created workspace image 4 after `broken_audit` was present: `historyTrigger:true`; `#installCounters` skipped `xtea_app_history` because `checkMergeTable` rejected its trigger-bearing schema, leaving `historyChecked:false`. `WorkspaceImage.#writePolicy` then returned `SQLITE_DENY` for `SQLITE_INSERT` (`code:18`) on `xtea_app_history`; the denying authorizer scope was index 0, source `(code, table, _column, schema, trigger) => this.#writePolicy(code, table, schema, trigger)`. Thus the workspace policy blocks the statement before SQLite can execute the injected trigger and raise `audit unavailable`. Temporary tracing was removed; no assertion was changed. Guard recorder produced no file (0 owner-close guard events). |
| Attempt-header setup continuation | Full O01 and prompt-list files ON/OFF, `--workers=1`; build preceded browser cases | O01 ON 5/17 passed, 12 failed; OFF 17/17. The row 410/416 direct updates now succeed with attempt UUID and distinct tab, then fail at retained XF310 feedback (`別の画面` expected, `Not committed; pending work retained.` received at line 511); rows 406/407 still stop at retained XF200 close assertions before latent writes. Prompt-list ON 5/7 passed, 2 failed; OFF 7/7. Row 553's `CODES` assertion passes; rows 554/555 remain at the candidate-list free-input timeout and empty reference options. O01 and prompt-list guard logs: 0 events. |
| Post-merge focused rerun | `npm run build`; `npx vitest run packages/storage/src/application-execution.test.ts`; two Playwright tests ON, `--workers=1` | Build passed (2142ms); unit file 14/14 passed. Numbering row 405 passed; row 562's unchanged sidecar assertions passed before its XF100 `selectionPrompt` returned the verified Area B 422. No guard log was created. |
| Merged final check | `npm run check` | Passed, exit 0: all 1632 files correctly formatted; 0 errors and 16 warnings in 1566 files. |
| Local Evaluator WIP (pre-merge source) | Build and focused/file checks on the local branch before syncing `origin/devin/s12e-flip` | Build passed; table-evaluator focused rows 753–756 remained 4 failed, full file ON 5 passed / 5 failed and OFF 10/10, with 0 fresh guard events. Direct consumers OFF: 3 files / 113 tests. This predates the incoming return-map/record-run changes and is not current branch evidence. |
| Final local check before merge | `npm run check` | Passed: all 1632 files formatted; 0 errors and 15 warnings. |
| Merged final check from origin | `npm run check` | Passed: all 1632 files formatted; 0 errors and 16 warnings in 1566 files. |

Owner-close guard hits in the recorded runs: six total, comprising three Area B retained-CHECK-child events and three Area B Evaluator bridge events; zero ordinary-path guard hits remain assigned to Area C. Within the original 81-row assignment, 37 are closed, 30 are reassigned to Area B, 14 to Area A, and zero remain Area C. The 55 discovery candidates now have 23 closed and 32 reassigned, with zero unclassified Area C failures. Supplemental CSV line 234 is an additional Area A containing-file discovery outside the 81-row denominator; line 233 passed after the generic XF300 adapter fix. No row is closed from aggregate totals alone.
The merged branch record counts 37 closed, 30 reassigned to B, 14 to A, and zero remaining in C. This count includes rows 754–756 as B based on the recorded `BorrowedXf000Execution` guard path. The local WIP run before the remote merge showed the same public record failure after bypassing `RuleExecution`'s guard, so the owner-exception correlation is being re-verified; do not treat the WIP admission as settled until scope/settlement tests and the fresh guard trace are complete. No row is closed from aggregate totals alone.

Initial baseline run after the lockfile-aligned dependency tree was restored: `npm run build` passed on Node `v24.22.2`. The first focused ON Playwright attempt could not launch because Chromium was absent; after installing the Playwright Chromium browser, the original row 760 case reached the switched host and failed at `waiting.logs`: expected `primary-key`, received `[]`. A committed-seed attempt with the independent Session write before owner commit returned 409 `Not committed; pending work retained`; that result was traced to the full-snapshot dependency on `xtea_app_history` and was not evidence of owner/session connection aliasing. The current fixture no longer uses environment-dependent ordering: the ID 3 Session statement runs in a separate XF000 function after the owner commits, with the ON path asserting its durable independent receipt. The host-fault mismatch remains as described below.

## Current checkpoint status

The row 760 committed-seed ON case still fails at the later audit-fault control with `not authorized` before final physical-data assertions; its Session-write result and durable receipt pass first, and the remaining failure is reassigned to Area B merge-safety ownership. The row 233 native XF300 path passes after admitting the documented header reply. Physical CSV row 232 remains a switch-ON failure owned by Area B (concurrent child-edit conflict message); supplemental row 234 is an Area A row-local error-presentation failure. Row 719 passes ON/OFF; row 282 is closed by switched-host request counting. Across the 55 discovery rows, 23 are closed and 32 reassigned (14 A, 18 B), with zero remaining Area C failures. Rows 754–756 account for three Area B Evaluator guard events; no ordinary Area C guard hits remain. No retained-screen or report execution fixes were made.
The row 760 committed-seed ON case still fails at the later audit-fault control with `not authorized` before final physical-data assertions; its Session-write result and durable receipt pass first, and the remaining cause is reassigned to Area B merge-safety ownership. The row 233 native XF300 path passes after admitting the documented header reply. Physical CSV row 232 remains a switch-ON failure owned by Area B; row 234 is supplemental Area A. Row 719 passes ON/OFF; row 282 and row 711 are closed by switched-host request counting/settlement setup. The incoming remote record reports rows 753 and prompt row 562 closed, with rows 754–756 assigned to Area B at the retained borrowed-XF000 Evaluator guard; these assignments are being checked against a fresh run after syncing. The user-mandated row 754–756 exception/scope investigation remains active.

### Row 282 switched-host initial listing

The physical CSV row 282 is `tests/e2e/initial-continuation-review.spec.ts`, title “zero/all reads past the old page limit; explicit same-filter refresh reruns read effects, reload does not”. Its first failure was at line 249: expected one query, received zero. In workspace mode the initial listing is carried by the POST `/start` request, so the test counter now counts that request only when `XTEA_S12_FORCE_HOST=1`; the read-effect assertions are unchanged. The focused ON case passed 1/1. The containing file passed OFF 5/5 and ON 2/5, with row 282 passing. The three adjacent ON failures are outside this work and reassigned to Area B retained-screen ownership: row 278 at line 72 expected `ReadTimes === "2"` but received `undefined`; row 280 at line 154 could not find `child 1`; row 281 at line 208 could not find `row1 updated`. These cases were not modified.

### Row 760 diagnostic status

The denial path is verified for the reported row 760 scenario: the Playwright server trace shows workspace image 4 was created with the injected history trigger present; `checkMergeTable` rejected the trigger-bearing history table and `#installCounters` left it out of `#checked`; the image's `#writePolicy` then denied the history INSERT through the exact active SQL-authorizer scope. The `broken_audit` SQLite trigger therefore never ran. No broad WorkspaceImage merge-policy change was made; the existing `audit unavailable` assertion and unported-trigger guard remain unchanged. The original Driver source settles the Session visibility question and the fixture now reflects it. The remaining failure is in the broad workspace-image merge-safety boundary, outside Area C's SQL/startup path; row 760 is reassigned to Area B for this exact cause. Do not admit trigger-bearing tables or change/retarget the assertion.

### Row 719 read-only CONTROL path

The first failure was an absent status at `subdb-apply.spec.ts:99`; the captured start state was failed with `サブDB CONTROL / WebRemoteControls_Variants の実行は未対応です。`. A guard only on the main workspace connection still reached this error because `WorkspaceImage.assertReservationTarget` resolves the base image's physical table before reservation preflight. The final fix applies `assertMainWrite` to the main, base, and local connections before that resolution, and the workspace Session bridge returns a nonterminal `ReadOnlySubDbWrite` as a guest error. This preserves the script's catch and unchanged snapshot assertion. Focused ON passed 1/1; the containing file passed 2/2 ON and 2/2 OFF; direct consumers passed 4 files / 59 tests OFF; no row 719 guard event occurred.

### Row 405 switched Session numbering follow-up

The target browser journey is the runtime start/reply path for `BrowserNumbers_Edit`, with `AUTO_NUMBER` calling `session.getNextNumber()`. The ON run fails after save with the alert above; the latest test project's `data.sqlite3.numbers` contains an empty `events` table. The owner-close recorder reports 0 lines on all three ON attempts and the OFF run. I routed the workspace number adapter through both the borrowed XF000 and RuleExecution Session bridges; the ON failure persisted, so the actual bridge/provider dispatch that produces the no-location alert is not established and row 405 remains open. Do not infer that the reservation callback ran from the sidecar's existence alone.

Fresh focused evidence for this continuation: `application-execution.test.ts` plus `application-rule-execution.test.ts` passed OFF (2 files / 26 tests); the workspace-number port test passed 1/1 and its remaining cases passed 31/31. The final `npm run build` passed (`✓ built in 3.97s`, `✔ Build complete in 1913ms`). `numbering.spec.ts` passed OFF (1/1) and failed ON in three runs (0/1 each, at line 95); the three ON guard logs and OFF guard log each had 0 lines. The final `npm run check` passed (exit 0: all 1632 files formatted; 0 errors, 15 warnings in 1566 files). The WorkspaceExecution option type now includes the existing `independentOperators` and `nativeFunctionCloseObserver` properties passed by its callers. The local `XTEA_S12_FORCE_HOST` override was removed after testing; initial WIP commit `a60a4b46` was pushed to `origin/devin/s12e-flip`.

## Checkpoint inventory, ownership, and browser targets

At checkpoint entry, `devin/s12e-flip` tracked an existing `origin/devin/s12e-flip` at `ae7b5255d63d792c93bdb39ffc4d1f3be7530de0` (`fix: handle read-only workspace CONTROL writes`); local and remote tips matched. The requested base `origin/task/s12b-compose` is `b35ea779dc2aa3fdd29a459c11efab215a6addba`. No force override is in the checkpoint.

Coverage reconciliation: the CSV contains 766 data rows (517 Flip, 10 U2, one W7). The assigned Area C set is 73 Flip candidates plus U2 `449, 716, 719, 720, 721, 759, 760, 761` (81 total); W7 row 12 is excluded. The 73 Flip candidates are covered by the earlier 18-row run and the subsequent 55-row discovery run. T1's summary names 46 unobserved Flip rows, while the accessible row lists identify 44: `367–374, 668–671, 675–690, 693–695, 697–699, 702, 709–711, 715, 752–756`. The referenced raw `.orchestration/s12d-t1-flip/` artifacts are absent; the 2-row difference remains unresolved, not guessed. Current dispositions across the 81 assigned rows are 29 closed, 29 still failing in C, 14 reassigned to A, and 9 reassigned to B. C failures are `405, 406–419, 553–555, 562, 693–695, 698–699, 711, 753–756`. A owns `367–373, 675, 678, 681, 684, 686, 688, 690`; B owns `151, 155, 218, 232, 676, 679, 682, 752, U2 760`.

The own-row dispositions remain: U2 449, 716, 719–721, 759, and 761 closed; U2 760's source-backed Session visibility decision is settled but its audit-fault outcome is reassigned to B; Flip 232's concurrent-child conflict is reassigned to B; Flip 405 remains C-owned and failing. Row 760 follows the original Driver: `Session.java:695–704, 3759–3772` and `XFTableOperator.java:669–696` show a separate auto-commit Session connection, so Session SQL must not see an owner's uncommitted row. The source is pinned at commit `6c077773b74c6d7dbcc253835cf8d347e4ffb1ef` in the preceding section.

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

Scope note: row 405 is a C-owned Flip row. Its generic Session-number reservation/mirroring touches storage and `ProjectStore` Session/SQL-context adapters, not just fixture setup. That fits the assigned SQL-context/sub-DB routing and startup/replay regions, but is broader than a test-only flip migration. No sample-specific dispatch was added. The public switch remains off; the local test override has been removed. The row-405 path had zero guard hits. Follow-up switched-host runs confirm the three Evaluator bridge hits are at rows 754–756 and belong to Area B; zero ordinary guard hits remain assigned to Area C. Browser functional reruns after the merge are recorded above; visual state was not checked.

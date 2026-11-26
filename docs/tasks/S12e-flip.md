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
| `RecordInvocation.write` supplies the retained number-reservation callback only when the XF200 table has a non-virtual automatic-number field | Plain retained XF200 creates do not resolve an unused NumberingTable; automatic-number creates retain the existing reservation path | `application-call-lifetime.test.ts` (workspace OFF/ON); O01 rows 406/407 ON/OFF |
| Borrowed Session allowlist includes `getNextNumber`/`setNextNumber`, and borrowed XF000 selection rules receive the registered Session-number callbacks | Guest scripts in borrowed XF000 lists and retained XF200 records reach the intended callbacks | `application-borrowed-main-list.test.ts`; `application-call-lifetime.test.ts` |
| Borrowed XF200 return maps are restored with their `MapTransfer.graph.returned` roots before JSON-safe result projection | Preserves exceptional numeric values in the public `resultNumbers` sidecar for the workspace execution response | `tests/e2e/prompt.spec.ts` U4 assertions at 508–528 (562); sidecar assertions now pass ON |
| Fresh `X-Xtea-Record-Attempt` headers on stale-save and invalid-control requests; the concurrent XF310 writer uses one fresh `X-Xtea-Tab` on both its read and write | Attempt validation is distinct from per-tab Session ownership; the external writer is a separate Session while the retained XF310 Session waits | O01 rows 406/407 now pass after the retained XF200 no-auto-number reservation fix; rows 410/416 are the complete XF310 tests and fail at the merge-conflict assertion; `prompt-list.spec.ts` row 553 passes |

Inherited ON/OFF evidence after the attempt-header changes had O01 at 5/17 ON and 17/17 OFF, and prompt-list at 5/7 ON and 7/7 OFF. The follow-up in this record closes rows 406/407; rows 409/415 still lack the retained XF110 selected-set status; rows 410/416 fail their full XF310 scenarios at the unchanged conflict assertion; rows 411/417 read `Initial journey` instead of `Journey saved header`; rows 412/418 and 413/419 then miss the restore artifact. These are concrete retained-screen/restore boundaries. Prompt-list rows 554/555 lack the retained XF100 dialog/options. For row 562, the borrowed XF200 sidecar assertions at `prompt.spec.ts:508–528` pass; then the root XF100 `selectionPrompt` at `:533` is refused by the selection-reply validator (`application-workspace-execution.ts:634–656`). The fresh merged-input run confirms this is a C-owned workspace-execution dispatch boundary, not a retained-screen B boundary. The separate definition-driven selection prompt at `:223` is also refused as an unsupported workspace operation.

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
| Closed in this handoff | U2 449, 716, 719, 720, 721, 759, 761; Flip 6, 152, 219, 238, 282, 283, 374, 405–408, 414, 553, 668–671, 677, 680, 683, 685, 687, 689, 697, 702, 709, 710, 711, 715, 753 | 37 |
| Still failing / unverified in the Area C inventory (owner/reachability unresolved where noted) | Flip 218 (owner logout expected 200, received 401 at `filter-history.spec.ts:420`; this is an auth endpoint, not a retained-screen failure, and switch-specific reachability is unverified), Flip 562 (sidecar assertions pass; root XF100 `selectionPrompt` is refused at the workspace reply validator), Flip 754–756 (three direct-record Evaluator guard hits; see source trace below), U2 760 (workspace-image history INSERT is denied before the trigger; not a retained-screen boundary) | 6 |
| Reassigned to Area B: concrete retained-screen boundaries | Flip 151 (copied tab did not show the live-execution message at `concurrency-recovery.spec.ts:87`), 155 (loaded-membership summary absent at `d13-review.spec.ts:19`), 232 (concurrent child edit: expected `別の画面`, received `Not committed; pending work retained` at `header-detail.spec.ts:92`), 409/415 (retained XF110 selected-set status absent), 410/416 (whole XF310 test fails at the retained merge-conflict assertion), 411/417 (UI backup reads `Initial journey` instead of `Journey saved header`), 412–413/418–419 (restore artifact is absent after the backup test fails), 554/555 (retained XF100 dialog/options absent), 676, 679, 682 (retained child form absent at `report-transactions.spec.ts:170`), 693–695 and 698–699 (retained XF310 rule/status outcomes absent), 752 (retained-wait dialog absent at `table-evaluator.spec.ts:215`) | 24 |
| Reassigned to Area A: reports and report outcomes | Flip 367–373 (malformed-report diagnostics absent at `malformed-report.spec.ts:94,110`), 675 (report start says displayed batch editor not found at `report-pdf.spec.ts:143`), 678, 681, 684 (handled-99 checkpoint table mismatch at `report-transactions.spec.ts:221`), 686, 688, 690 (ordinary report output list not empty at `report-transactions.spec.ts:410`) | 14 |
| Pending current rerun | — | 0 |
| Outside Area C (W7-owned) | 12 (not part of this area's 81-row set) | 0 |

### Historical initial 55-row discovery run — switch ON, workers=1

The initial selected run covered 55 physical CSV rows across six targeted Playwright chunks and recorded 15 passed / 40 failed. The per-chunk table below is historical run evidence, not the current ownership count. The final audit reconciles these rows to 21 closed, 30 reassigned (7 Area A, 23 Area B), and four still Area C (562, 754–756). Six historical guard events comprised three retained-CHECK-child hits at Area B report screens and three `Owner close: unported bridge: Evaluator` hits at the direct-record Evaluator bridge in C; the latter are not borrowed XF000 retained-screen events.

| Chunk (physical CSV rows) | Selected | Passed | Failed | Guard hits |
| --- | ---: | ---: | ---: | ---: |
| 405–419 | 15 | 3 | 12 | 0 (rows 405, 408, 414 pass; the other 12 physical rows fail at their first mapped assertions) |
| 553–555, 562 | 4 | 0 | 4 | 0 |
| 668–671 | 4 | 4 | 0 | 0 |
| 675–690 | 16 | 6 | 10 | 3 (Area B retained CHECK child) |
| 693–695, 697–699, 702, 709–711 | 10 | 4 | 6 | 0 |
| 715, 752–756 | 6 | 1 | 5 | 3 (C direct-record Evaluator bridge) |
| **Total** | **55** | **15** | **40** | **6** |

| Physical CSV row | Disposition | First failure / reason |
| ---: | --- | --- |
| 405 | Closed | Focused ON numbering case passes after generated XF200 inserts use the file-backed reservation callback. |
| 406 | Closed | The authored O01 plain-form XF200 path now completes ON; the stale PUT assertion is reached. The prior first failure was the retained save's missing NumberingTable binding. |
| 407 | Closed | The imported O01 plain-form XF200 path now completes ON; the stale PUT assertion is reached. The prior first failure was the retained save's missing NumberingTable binding. |
| 408 | Closed | Full O01 ON run passes the numbered-registration/API-seed case. |
| 409 | Reassigned — Area B | Nested XF110 selected-set operation reaches its retained dialog, but the expected `子の処理でレコードが変更されています` status is absent at `o01-generic-execution.spec.ts:415`. |
| 410 | Reassigned — Area B | Entire XF310 discard/late-rejection/CHECK/child-conflict/commit/PDF/XLSX test; first failure at line 511 is `Not committed; pending work retained.` instead of `別の画面`. Earlier child selection passing is not closure. |
| 411 | Reassigned — Area B | UI backup test fails at line 568: expected `Journey saved header`, received `Initial journey`. |
| 412 | Reassigned — Area B | Restored-caller test fails with ENOENT for the run-local restore artifact at line 606. |
| 413 | Reassigned — Area B | Restored-numbering test fails with ENOENT for the run-local restore artifact at line 618. |
| 414 | Closed | Full O01 ON run passes the numbered-registration/API-seed case. |
| 415 | Reassigned — Area B | Imported XF110 selected-set operation has the same missing retained status at `:415`. |
| 416 | Reassigned — Area B | Entire imported XF310 scenario; first failure at line 511 is `Not committed; pending work retained.` instead of `別の画面`. |
| 417 | Reassigned — Area B | Imported UI backup test fails at line 568: expected `Journey saved header`, received `Initial journey`. |
| 418 | Reassigned — Area B | Imported restored-caller test fails with ENOENT for the run-local restore artifact at line 606. |
| 419 | Reassigned — Area B | Imported restored-numbering test fails with ENOENT for the run-local restore artifact at line 618. |
| 553 | Closed | Fresh attempt header admits the invalid-control request to `CODES` validation; focused ON passes 1/1. |
| 554 | Reassigned — Area B | ON prompt-list run has no retained XF100 candidate-list dialog or field at `prompt-list.spec.ts:240`; the runner menu remains visible. |
| 555 | Reassigned — Area B | Direct `/references` returns `Remote B`, but the retained XF100 select has zero options at `prompt-list.spec.ts:436`. |
| 562 | Still failing — Area C | The borrowed XF200 `resultNumbers` sidecar assertions at `prompt.spec.ts:508–528` pass ON; the following root XF100 `selectionPrompt` at `:533` receives the workspace unsupported-operation refusal (422) from `application-workspace-execution.ts:634–656`. The fresh route trace reaches the C workspace-execution reply validator; it is not evidence of a retained-screen B boundary. |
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
| 753 | Closed | The definition-driven Evaluator test at `table-evaluator.spec.ts:242` passes in the fresh merged-input ON and OFF file runs. The separate `:303` mapped-constraint test is not this inventory row. |
| 754 | Still failing — Area C | Public table-rule variant returns HTTP 500 instead of 201 at `table-evaluator.spec.ts:484` and records `Owner close: unported bridge: Evaluator`. The direct `/records` route calls `directRecordRules`, which installs the `RuleExecution` sync-read binding; the guard is `legacyOnly` at `application-rule-execution.ts:1126–1134, 1293–1295`, not the borrowed XF000 guard. |
| 755 | Still failing — Area C | Same direct-record `RuleExecution` Evaluator guard and HTTP 500 as row 754; this variant contributes one of the three fresh guard hits. |
| 756 | Still failing — Area C | Same direct-record `RuleExecution` Evaluator guard and HTTP 500 as row 754; this variant contributes one of the three fresh guard hits. |

The report-chunk guard log contained three `Owner close: unported borrowed XF000 bridge: retained CHECK child` events from `RuleExecution.control`; these are concrete retained child-screen failures for rows 676/679/682. The table-evaluator guard log and the fresh merged-input run each record three `Owner close: unported bridge: Evaluator` events for the unique, foreign-key, and varchar-length direct-record variants at `table-evaluator.spec.ts:404`. Source reachability is verified: `app.ts:2144` dispatches `openWorkspaceDirectRecord`; `application-runtime.ts:6083–6096` calls `directRecordRules`; `application-rule-execution.ts:4028–4055` constructs `RuleExecution` with the sync-read binding; the `coordinatedEvaluator` gate excludes this borrowed sync-read case (`:1011–1018`), and the exact `legacyOnly` guard executes (`:1126–1134, 1293–1295`). Thus rows 754–756 are C-owned ordinary-path guard hits, not B retained-screen cases. The guard remains enabled.
The temporary `syncRead && XF200` admission experiment produced zero guard events but left the failures and did not establish owner, scope, or settlement invariants; it was removed and is not accepted. A separate non-inventory mapped-constraint test at `table-evaluator.spec.ts:303` still fails at `/start` with `status: failed` and empty logs in the fresh run. It is not row 753 and is not assigned to B as generic Evaluator runtime ownership; it remains supplemental C evidence outside the 81-row denominator.

An initial O01 selection omitted each describe's UI definition-name test; that attempt is not row evidence. Before this follow-up, the full file run was 5/17 ON and 17/17 OFF. The current full O01 run is 7/17 ON and 17/17 OFF: rows 406/407 and 408/414 pass; rows 409–413 and 415–419 fail at their recorded first assertions. The direct control seed at `o01-generic-execution.spec.ts:339–351` uses `recordSeedHeaders()`; the old CSV note that this seed lacks the attempt header is not current evidence.

The earlier row 232 fixture-setup failure was missing `X-Xtea-Record-Attempt`; that setup is now present. The current row 232 test is the batch-editor/concurrent-child-edit case at `header-detail.spec.ts:8`; focused ON reaches its final conflict assertion and fails because it expects `別の画面` but receives `Not committed; pending work retained` at line 92. The containing file passes OFF (3/3). Its retained drafts and concurrent-child conflict outcome are assigned to Area B; no assertion was changed.

The previous checkpoint incorrectly mapped the native header/detail test to row 232. The CSV's physical line 233 is that native test. Before the generic header fix, its Playwright trace showed a 422 reply with `action: headerRow` and the workspace-unavailable message. `WorkspaceExecution.header` admitted tabs, queries, checks, row returns and buttons but not row/link/prompt actions (`application-workspace-execution.ts:413–453`), while the registered XF300 frame validates and handles those actions (`application-execution.ts:1573, 7934–7950`). The workspace adapter now admits valid `headerRow`, `headerLink` and `headerPrompt` replies to that existing validation. The row 233 focused ON case passes 1/1 afterward; this row was not in the initial 81-row residual set.

The containing-file ON run also exposed physical CSV line 234 (`common child XF310...`): expected `Later row rejected` inside detail row 2 at `header-detail.spec.ts:367–370`, but no row-local alert was present. The containing file passes OFF. This is an error-presentation/reporting outcome assigned to Area A; row 234 was not in the initial 81-row residual set and is tracked as a supplemental discovery, not silently added to its denominator.

### Flip candidate chunk A — switch ON, workers=1

`npm run build` passed (`✔ Build complete in 1755ms`), then 18 selected CSV candidates ran across the containing files. Six passed: 6, 152, 219, 238, 283, 374. Twelve failed. Rows 151/155 were initially assigned to B for retained-tab/list boundaries; row 218 was also initially assigned to B, but the final audit removes it from B because its first failure is an owner logout HTTP status, not a retained-screen boundary. The ON run does not establish that logout failure is caused by Session-workspace dispatch, so row 218 remains open in C pending reachability evidence. Rows 367–373 went to A for malformed-report diagnostics; 232 and 282 initially remained C. The later containing-file rerun assigns row 232 to B at the concrete child-edit conflict screen; row 282 is now closed after correcting the switched-host request counter. Row 234 is a separate, supplemental Area A discovery. The guard recorder produced no file: 0 ordinary-path guard events in chunk A.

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
| Row 760: seed ID 1 in a committed XF000 run; run the ID 3 Session write through a separate post-owner-commit XF000 function, committing it through the legacy owner only when the switch is OFF; assert its durable independent receipt ON | `ApplicationSessionWorkspaces.register` supplies `createIndependentOperators` in workspace mode; Session SQL uses its separate auto-commit connection and its receipt is independent of the owner's commit | `tests/e2e/table-operator-reads.spec.ts`; existing W4 coverage in `packages/storage/src/application-table-operator.test.ts` and `packages/storage/src/sqlite-session-workspace.test.ts`; audit-fault outcome remains C-open because it is WorkspaceImage SQL policy, not a retained-screen boundary |
| Bind workspace Session `getNextNumber`/`setNextNumber` to independent durable numbering reservations and mirror the result into the base/local workspace image | `ProjectStore.startExecution` passes scoped adapters through borrowed `XF000` and `RuleExecution` Session bridges; workspace list/aggregate and direct XF200 roots also bind through `sessionApi`; ordinary sessions retain the existing database path | `packages/storage/src/sqlite-session-workspace.test.ts` Session API case; `tests/e2e/numbering.spec.ts` row 405 ON/OFF; `packages/storage/src/application-execution.test.ts`, `application-rule-execution.test.ts`, and `application-numbering.test.ts` as direct consumers |
| Preserve borrowed Session `returnMap` values, including typed result sidecars, when projecting an XF000 result through workspace execution | The guest writes through `__borrowedMaps().returnMap`; `hostReturnMap` restores the projected map before root reply dispatch | `tests/e2e/prompt.spec.ts` row 562 ON/OFF: `resultNumbers` assertions pass before the separate root XF100 `selectionPrompt` route fails; this remains C-open |
| Forward retained XF200 record-number reservation into the runtime invocation options | Retained direct-record writes use the workspace reservation callback while ordinary sessions retain their existing fallback | `tests/e2e/numbering.spec.ts` row 405 and O01 rows 408/414 ON/OFF; direct consumers are listed in the fresh final audit |
| In workspace `setSystemVariant`, check the main, base, and local DB-tagged bindings before reservation preflight, then return a nonterminal `ReadOnlySubDbWrite` as a guest error | `SqliteSessionWorkspacePort.setSystemVariant` must not let `image.assertReservationTarget` resolve a remote table through `physicalTable`; `BorrowedXf000Execution` preserves the catchable read-only CONTROL outcome | `tests/e2e/subdb-apply.spec.ts` row 719 ON/OFF; four direct consumer files OFF (59 tests) |
| Count the switched host's initial listing in its POST `/start` request for row 282, without changing the downstream read-effect assertions | `initial-continuation-review.spec.ts` request counter recognizes the workspace start path only when `XTEA_S12_FORCE_HOST=1`; the OFF path keeps its retained-query counter | `tests/e2e/initial-continuation-review.spec.ts`, physical CSV row 282; focused ON 1/1, containing file OFF 5/5 |
| Add an attempt UUID to direct record-write fixtures and a distinct tab identity to the concurrent XF310 writer | Switched `ownedRecord` requires `X-Xtea-Record-Attempt`; test runtime `X-Xtea-Tab` selects an independent client workspace. No production behavior changed. | O01 rows 406/407 (latent write), 410/416; prompt-list row 553. Downstream assertions stay unchanged. |
| Rejected WIP: direct workspace `XF200` `syncRead` admission to coordinated Evaluator | Source and the fresh raw guard log show this is `RuleExecution.legacyOnly`, not a borrowed XF000 retained-screen call. The trial suppressed the guard but did not resolve the responses or prove scope/settlement invariants, so it was removed. | Fresh `table-evaluator.spec.ts` ON/OFF runs; rows 753–756 and the exact dispatch evidence below. |

## Staged evidence

| Step | Required scope | Result |
| --- | --- | --- |
| 1 | Focused failing cases, switch ON | Row 719 first failed because the status was absent; after the workspace-copy guard and bridge handling, focused ON passed 1/1 with return code `00`, message `Remote controls read-only`, and unchanged snapshot bytes. Row 760 committed-seed case: 0/1 at `table-operator-reads.spec.ts:523` (`audit unavailable` expected, `not authorized` received); independent receipt assertions pass first, and its verified WorkspaceImage SQL-policy failure remains C-open. Row 282's focused counter case passed 1/1. Row 232: 0/1 at `header-detail.spec.ts:92`; row 233 after the XF300 fix: 1/1. Row 719, row 282, and row 232/233 focused runs had 0 guard hits. |
| 2 | Containing test file, ON and OFF | `subdb-apply.spec.ts`: 2/2 ON and 2/2 OFF, including row 719; 0 guard events in either run. `table-operator-reads.spec.ts`: with the source-backed separate Session writer, ON 3/4 (row 760 still fails at `hostFault`) and OFF 4/4; row 760 remains C-open for the WorkspaceImage SQL-policy failure. `header-detail.spec.ts`: ON 1/3 passed (row 233); row 232 failed on the conflict message and row 234 on row-local error presentation. OFF 3/3 passed. `initial-continuation-review.spec.ts`: row 282 passes; ON 2/5 overall (rows 278, 280, and 281 fail as recorded below), OFF 5/5. |
| 3 | Directly affected consumers, OFF | `npx vitest run packages/storage/src/application-execution.test.ts packages/storage/src/sqlite-session-workspace.test.ts packages/storage/src/application-timer-subdb.test.ts packages/storage/src/application-system-variants.test.ts`: 4 files / 59 tests passed. Earlier row-760 consumers passed 2 files / 65 tests, and XF300/runtime consumers passed 2 files / 357 tests. All were OFF; row 719 direct-consumer run had no guard events. |
| 4 | `npm run build`, then selected Playwright cases with `--workers=1` | Latest product build passed (`✔ Build complete in 2086ms`). Row 719 focused case passed ON 1/1; its containing `subdb-apply.spec.ts` passed 2/2 ON and 2/2 OFF. Row 282 focused ON passed 1/1; containing `initial-continuation-review.spec.ts` was ON 2/5 and OFF 5/5. Row 760's containing file remains ON 3/4 and OFF 4/4 with the audit-fault failure reassigned. Row 719's focused and containing runs had 0 guard events; the six discovery guard events remain as recorded above. |
| Supplemental | Assigned U2 browser cases, ON, `--workers=1` | Initial eight-case run passed 6/8 (449, 716, 720, 721, 759, 761). Row 719 subsequently passed focused ON and in the containing file ON/OFF. Row 760 still fails at `table-operator-reads.spec.ts:474` (`audit unavailable` expected, `not authorized` received) and is reassigned to Area B with the verified merge-safety cause below. |
| Flip chunk A | `npm run build`, then 18 selected inventory candidates ON, `--workers=1` | 6 passed / 12 failed in 2.5m. Passed 6, 152, 219, 238, 283, 374. Initial failures: Area B 151,155,218; Area A 367–373; Area C 232,282. Row 232 was subsequently reassigned to Area B after the containing-file rerun. No guard log / 0 hits. |
| Flip discovery chunks | Historical initial run of six selected chunks, 55 physical CSV rows ON, `--workers=1` | Initial output: 15 passed / 40 failed, six guards. Final audited dispositions are 21 closed, 30 reassigned (7 A, 23 B), and 4 still C (562, 754–756). Three Evaluator guard events are C direct-record bridge hits; the other three are B retained-CHECK child hits. |
| O01 containing file | Full `o01-generic-execution.spec.ts` ON and OFF after attempt headers and separate-tab writer setup, `--workers=1` | ON 5/17, OFF 17/17; 0 guard events in both. Physical rows 406–419: 2/14 pass (408/414); the other 12 fail at their mapped first assertion: 406/407 retained XF200 save, 409/415 XF110 status, 410/416 full XF310 scenario, 411/417 UI backup, 412/418 restored caller, 413/419 restored numbering. |
| Prompt files | Full `prompt-list.spec.ts` and `prompt.spec.ts`, ON/OFF | Fresh merged-input run: prompt-list 5/7 ON, 7/7 OFF; row 553 passes and 554/555 fail at retained XF100 dialog/options. Prompt 2/4 ON, 4/4 OFF; row 562 sidecar assertions pass, then the root XF100 `selectionPrompt` gets the 422 workspace-operation refusal at the C reply validator. Combined: 7/11 ON, 11/11 OFF. |
| Settlement, rule, and Evaluator cases | Full `settle.spec.ts`, `rule-events.spec.ts`, `table-evaluator.spec.ts`, ON/OFF, `--workers=1` | Fresh: settlement 5/5 ON and OFF; rule-events 2/7 ON and 7/7 OFF, with failures at retained XF310 detail/status and header DELETE waits (B); table-evaluator 5/10 ON and 10/10 OFF. Row 753's definition-driven test at `:242` passes; row 752 misses its retained-wait dialog (B); rows 754–756 return HTTP 500 and produce three C `Owner close: unported bridge: Evaluator` hits. The distinct non-inventory `:303` root `/start` test fails with status failed and empty logs; it is supplemental C evidence, not row 753 and not B generic runtime ownership. |
| Final merged-input browser audit | Fresh `npm run build`, then `numbering.spec.ts`, `o01-generic-execution.spec.ts`, `prompt-list.spec.ts`, `prompt.spec.ts`, `rule-events.spec.ts`, `settle.spec.ts`, and `table-evaluator.spec.ts`, ON and OFF, `--workers=1` | ON: 25 passed / 26 failed of 51; OFF: 51/51 passed. ON per-file: numbering 1/1; O01 5/17; prompt-list 5/7; prompt 2/4; rule-events 2/7; settle 5/5; table-evaluator 5/10. The three ON guard hits are all the exact C Evaluator error above. Raw logs: `.scratch/s12e-final-merged-on-build.log`, `.scratch/s12e-final-merged-on-e2e.log`, `.scratch/s12e-final-merged-on.guard.jsonl`, `.scratch/s12e-final-merged-off-build.log`, `.scratch/s12e-final-merged-off-e2e.log`. The local force-host override was removed before the OFF build/run and is absent from the committed tree. |
| Directly affected consumers, OFF | `application-numbering`, `sqlite-session-workspace`, `application-execution`, `application-rule-execution`, and `application-table-operator` tests | Fresh merged-input run: 5 files / 140 tests passed; raw log `.scratch/s12e-final-merged-off-consumers.log`. |
| Row 760 diagnostic | `npm run build`, then only the row 760 Playwright case ON with temporary SQL-authorizer/workspace-image tracing | Build passed (`✔ Build complete in 1775ms`). The failing hostFault created workspace image 4 after `broken_audit` was present: `historyTrigger:true`; `#installCounters` skipped `xtea_app_history` because `checkMergeTable` rejected its trigger-bearing schema, leaving `historyChecked:false`. `WorkspaceImage.#writePolicy` then returned `SQLITE_DENY` for `SQLITE_INSERT` (`code:18`) on `xtea_app_history`; the denying authorizer scope was index 0, source `(code, table, _column, schema, trigger) => this.#writePolicy(code, table, schema, trigger)`. Thus the workspace policy blocks the statement before SQLite can execute the injected trigger and raise `audit unavailable`. Temporary tracing was removed; no assertion was changed. Guard recorder produced no file (0 owner-close guard events). |
| Attempt-header setup continuation | Full O01 and prompt-list files ON/OFF, `--workers=1`; build preceded browser cases | O01 ON 5/17 passed, 12 failed; OFF 17/17. The row 410/416 direct updates now succeed with attempt UUID and distinct tab, then fail at retained XF310 feedback (`別の画面` expected, `Not committed; pending work retained.` received at line 511); rows 406/407 still stop at retained XF200 close assertions before latent writes. Prompt-list ON 5/7 passed, 2 failed; OFF 7/7. Row 553's `CODES` assertion passes; rows 554/555 remain at the candidate-list free-input timeout and empty reference options. O01 and prompt-list guard logs: 0 events. |
| Inherited pre-audit focused run | Earlier post-merge build, `application-execution.test.ts`, numbering row 405 and row 562 focused ON tests | Recorded build and 14/14 unit passes; numbering passed; row 562 sidecar assertions passed before the workspace-operation refusal. This evidence predates the fresh full-file run above and is not used to settle row 562 ownership. |
| Current final post-audit check | `npm run check` after the final ledger edit | Exit 0; all 1632 files correctly formatted; 0 errors and 16 warnings in 1566 files. Raw output is `.scratch/s12e-final-check.log`. Historical pre-merge/merged checks had 15/16 warnings respectively and are not current evidence. |

Current audited 81-row ledger after the retained XF200 follow-up: 37 closed, 24 reassigned to B, 14 to A, and 6 still C (`218, 562, 754–756, U2 760`). All 24 B rows are concrete retained-screen/report boundaries. The 55 discovery rows are 21 closed, 30 reassigned (7 A, 23 B), and 4 still C (`562, 754–756`). Historical six-chunk guard evidence comprises three B retained-CHECK-child events and three C `Owner close: unported bridge: Evaluator` events; the fresh final audit logs three hits, all C. Supplemental CSV line 234 remains an Area A discovery outside the 81-row denominator; row 233 passes. No row is closed from aggregate totals alone.
The temporary `syncRead && XF200` admission experiment was removed: it suppressed the guard but did not resolve the failures or prove borrow/scope/settlement invariants. The unported-scope guard remains enabled.

Remote/merge audit: at checkpoint entry `origin/devin/s12e-flip` and local both pointed to `ae7b5255`. Local work then added `a60a4b46`, `b26ba523`, `9af3e87f`, `71497d32`, and rejected WIP checkpoint `43d8fa66`. Remote changes arriving afterward were `ff178b96` (workspace XF200 numbering), `442fd14a` (upstream integration merge), `89550d51` (retained XF200 reservation), `f48398cb` (attempt-header integration), and `e8808dc6` (O01 ledger reconciliation). Our sync merges were `485add42` (parents `43d8fa66` and `f48398cb`) and `ab570b4d` (parents `485add42` and `e8808dc6`), followed by record-only `f1296d88`. Two merge attempts reported exactly `CONFLICT (content): Merge conflict in docs/tasks/S12e-flip.md`; the captured outputs name no product-code conflict. The record conflict was resolved by keeping the current row evidence while incorporating incoming results; code integration retained one reservation callback and the shared attempt-header helper without changing assertions. No force-push was used. The incoming branch's test claims are distinguished from the fresh final audit: current ON/OFF and direct-consumer raw logs are the `.scratch/s12e-final-merged-*` files listed in the evidence table.

Initial baseline run after the lockfile-aligned dependency tree was restored: `npm run build` passed on Node `v24.22.2`. The first focused ON Playwright attempt could not launch because Chromium was absent; after installing the Playwright Chromium browser, the original row 760 case reached the switched host and failed at `waiting.logs`: expected `primary-key`, received `[]`. A committed-seed attempt with the independent Session write before owner commit returned 409 `Not committed; pending work retained`; that result was traced to the full-snapshot dependency on `xtea_app_history` and was not evidence of owner/session connection aliasing. The current fixture no longer uses environment-dependent ordering: the ID 3 Session statement runs in a separate XF000 function after the owner commits, with the ON path asserting its durable independent receipt. The host-fault mismatch remains as described below.

## Current checkpoint status
The final 81-row ledger is 37 closed / 24 B retained-screen or report boundaries / 14 A report outcomes / 6 still C (`218, 562, 754–756, U2 760`). Fresh merged-input browser evidence is 25 passed / 26 failed ON and 51/51 OFF across seven affected files; direct consumers previously passed 5 files / 140 tests OFF. Row 753's definition-driven Evaluator test at `table-evaluator.spec.ts:242` passes. Row 562's typed sidecar passes but its root XF100 `selectionPrompt` is refused by the C workspace reply validator. Rows 754–756 hit the exact C `RuleExecution.legacyOnly` guard. Row 218 stays open in C because its owner-logout HTTP failure has no verified retained-screen or switch-specific causal link. Row 760's Session visibility oracle is source-settled, but the audit-fault failure is the WorkspaceImage SQL policy, not a retained-screen boundary; it remains open in C. Row 233 passes; row 232 remains a B child-edit screen failure; row 719 passes ON/OFF; row 282 is closed. This evidence audit made no broad implementation changes.
### Row 282 switched-host initial listing

The physical CSV row 282 is `tests/e2e/initial-continuation-review.spec.ts`, title “zero/all reads past the old page limit; explicit same-filter refresh reruns read effects, reload does not”. Its first failure was at line 249: expected one query, received zero. In workspace mode the initial listing is carried by the POST `/start` request, so the test counter now counts that request only when `XTEA_S12_FORCE_HOST=1`; the read-effect assertions are unchanged. The focused ON case passed 1/1. The containing file passed OFF 5/5 and ON 2/5, with row 282 passing. The three adjacent ON failures are outside this work and reassigned to Area B retained-screen ownership: row 278 at line 72 expected `ReadTimes === "2"` but received `undefined`; row 280 at line 154 could not find `child 1`; row 281 at line 208 could not find `row1 updated`. These cases were not modified.

### Row 760 diagnostic status

The denial path is verified for the reported row 760 scenario: the Playwright server trace shows workspace image 4 was created with the injected history trigger present; `checkMergeTable` rejected the trigger-bearing history table and `#installCounters` left it out of `#checked`; the image's `#writePolicy` then denied the history INSERT through the exact active SQL-authorizer scope. The `broken_audit` SQLite trigger therefore never ran. No broad WorkspaceImage merge-policy change was made; the existing `audit unavailable` assertion and unported-trigger guard remain unchanged. The original Driver source settles the Session visibility question and the fixture now reflects it. Because this is a WorkspaceImage SQL-policy failure rather than a retained-screen boundary, row 760 remains C-open; no broad fix is attempted here. Do not admit trigger-bearing tables or change/retarget the assertion.

### Row 719 read-only CONTROL path

The first failure was an absent status at `subdb-apply.spec.ts:99`; the captured start state was failed with `サブDB CONTROL / WebRemoteControls_Variants の実行は未対応です。`. A guard only on the main workspace connection still reached this error because `WorkspaceImage.assertReservationTarget` resolves the base image's physical table before reservation preflight. The final fix applies `assertMainWrite` to the main, base, and local connections before that resolution, and the workspace Session bridge returns a nonterminal `ReadOnlySubDbWrite` as a guest error. This preserves the script's catch and unchanged snapshot assertion. Focused ON passed 1/1; the containing file passed 2/2 ON and 2/2 OFF; direct consumers passed 4 files / 59 tests OFF; no row 719 guard event occurred.

### Row 405 switched Session numbering follow-up

The target browser journey is the runtime start/reply path for `BrowserNumbers_Edit`, with `AUTO_NUMBER` calling `session.getNextNumber()`. The ON run fails after save with the alert above; the latest test project's `data.sqlite3.numbers` contains an empty `events` table. The owner-close recorder reports 0 lines on all three ON attempts and the OFF run. I routed the workspace number adapter through both the borrowed XF000 and RuleExecution Session bridges; the ON failure persisted, so the actual bridge/provider dispatch that produces the no-location alert is not established and row 405 remains open. Do not infer that the reservation callback ran from the sidecar's existence alone.

Fresh focused evidence for this continuation: `application-execution.test.ts` plus `application-rule-execution.test.ts` passed OFF (2 files / 26 tests); the workspace-number port test passed 1/1 and its remaining cases passed 31/31. The final `npm run build` passed (`✓ built in 3.97s`, `✔ Build complete in 1913ms`). `numbering.spec.ts` passed OFF (1/1) and failed ON in three runs (0/1 each, at line 95); the three ON guard logs and OFF guard log each had 0 lines. The final `npm run check` passed (exit 0: all 1632 files formatted; 0 errors, 15 warnings in 1566 files). The WorkspaceExecution option type now includes the existing `independentOperators` and `nativeFunctionCloseObserver` properties passed by its callers. The local `XTEA_S12_FORCE_HOST` override was removed after testing; initial WIP commit `a60a4b46` was pushed to `origin/devin/s12e-flip`.

## Checkpoint inventory, ownership, and browser targets

At checkpoint entry, `devin/s12e-flip` tracked an existing `origin/devin/s12e-flip` at `ae7b5255d63d792c93bdb39ffc4d1f3be7530de0` (`fix: handle read-only workspace CONTROL writes`); local and remote tips matched. The requested base `origin/task/s12b-compose` is `b35ea779dc2aa3fdd29a459c11efab215a6addba`. No force override is in the checkpoint.

Coverage reconciliation: the CSV contains 766 data rows (517 Flip, 10 U2, one W7). The assigned Area C set is 73 Flip candidates plus U2 `449, 716, 719, 720, 721, 759, 760, 761` (81 total); W7 row 12 is excluded. The 73 Flip candidates were covered by the earlier 18-row run and the subsequent 55-row discovery run. T1's summary names 46 unobserved Flip rows, while accessible row lists identify 44: `367–374, 668–671, 675–690, 693–695, 697–699, 702, 709–711, 715, 752–756`; the referenced raw `.orchestration/s12d-t1-flip/` artifacts are absent, so the two-row difference remains unresolved, not guessed. Final audited dispositions are 37 closed, 6 still C (`218, 562, 754–756, U2 760`), 14 A (`367–373, 675, 678, 681, 684, 686, 688, 690`), and 24 B (`151, 155, 232, 409–413, 415–419, 554–555, 676, 679, 682, 693–695, 698–699, 752`). The 55 discovery rows are 21 closed, 4 C (`562, 754–756`), 7 A, and 23 B. Supplemental row 234 remains outside the denominator.

The own-row dispositions: U2 449, 716, 719–721, 759, and 761 are closed; U2 760 remains C-open for the WorkspaceImage SQL-policy failure after the source-backed Session visibility decision; Flip 232 remains B-owned at the concurrent-child conflict screen; Flip 405 is closed by the fresh numbering run. Row 760 follows the original Driver: `Session.java:695–704, 3759–3772` and `XFTableOperator.java:669–696` show a separate auto-commit Session connection, so Session SQL must not see an owner's uncommitted row. The source is pinned at commit `6c077773b74c6d7dbcc253835cf8d347e4ffb1ef`.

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
| `tests/e2e/o01-generic-execution.spec.ts` | 406–407@19, 408@337, 409@384, 410@443, 411@562, 412@605, 413@617, 414@337, 415@384, 416@443, 417@562, 418@605, 419@617 |
| `tests/e2e/option-dialog.spec.ts` | U2 449@219 |
| `tests/e2e/prompt-list.spec.ts` | 553–555@31 |
| `tests/e2e/prompt.spec.ts` | 562@365 |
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
| `tests/e2e/table-evaluator.spec.ts` | 752@93, 753@242, 754–756@404 |
| `tests/e2e/table-operator-reads.spec.ts` | U2 759@209, U2 760@404 (audit-fault assertion at line 523) |
| `tests/e2e/table-operator-write.spec.ts` | U2 761@46 |

Scope note: row 405 is closed by generic Session-number reservation/mirroring through storage and `ProjectStore` Session/SQL-context adapters; this is within C's assigned routing/startup regions and is not sample-specific. The public switch remains off; the temporary force-host override was removed before the OFF build/run and is absent from the final diff. The fresh ON guard log contains three ordinary C hits at rows 754–756 (`Owner close: unported bridge: Evaluator`); B's three retained-CHECK-child hits are inherited report-transaction evidence. Browser checks were shell Playwright runs; no visual UI inspection was performed.

### Retained XF200 reservation and borrowed Session-number follow-up

Pre-edit evidence at `c001ff1f`: a root XF000 opening a plain XF200 form with no automatic-number fields completed and persisted row `B` with the workspace switch OFF. With the switch ON, the same save remained at the record dialog with `データベースに適用されていないテーブルです: ` and did not persist the row. `RecordInvocation.write` supplied `reserveNumbers` unconditionally; `generatedInsertValues` called it, and the XF200 workspace reservation path asserted a NumberingTable even with an empty automatic-target list. The fix supplies that callback only when a non-virtual `autoNumberId` field exists.

The borrowed XF000 list guest rule `session.getNextNumber('PLAIN'); session.setNextNumber('PLAIN',42);` returned `LIST.RETURN_CODE === '99'` and invoked neither registered callback before the allowlist change. The source gate checks `borrowedRuleSessionMethods` before the callback branches. The retained XF200 test uses a real NumberingTable control row and create-phase guest script setting 43 then calling get; with the method names absent, the workspace-ON run did not reach the retained record dialog. After the allowlist and selection-callback wiring changes, OFF and ON complete and the seeded current value reaches 44 (set to 43, then consumed by get). The earlier review no longer listing `_0002` is not treated as evidence of resolution; the concrete pre-fix guest-boundary failure confirms it.

| Check | Result |
| --- | --- |
| Focused plain XF200 create regression | 1 passed; test exercises switch OFF and ON, and the row persists in both. |
| Scoped storage tests: `application-call-lifetime`, `application-borrowed-main-list`, `application-rule-execution`, `application-numbering`, `sqlite-session-workspace` | 5 files, 212 tests passed. |
| Build with force-host test hook (ON browser run) | `✔ Build complete in 3393ms`. |
| Build after removing force-host hook (OFF browser run) | `✔ Build complete in 2688ms`. |
| O01 Playwright, `--workers=1` | ON 7 passed / 10 failed; OFF 17/17 passed. Rows 406/407 now pass ON; remaining ON failures are rows 409–413 and 415–419 at prior retained-screen/restore failures. |
| O01 owner-close guard recorder | No log file on ON or OFF (0 events). |

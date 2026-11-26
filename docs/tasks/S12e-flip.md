# S12e — Area C: Flip, startup/U2, discovery

Base: `b35ea779dc2aa3fdd29a459c11efab215a6addba` (`origin/task/s12b-compose`). Branch: `devin/s12e-flip`. Public `sessionWorkspaceRootsEnabled` remains OFF; the force-host override is local-only and must be removed before commit.

## Inventory reconciliation

**CSV ownership audit:** The accessible inventory contains 44 unique physical IDs with `Owner=Flip`. Current dispositions are 22 closed, 8 reassigned to B, 14 to A, and 0 C-open; rows 752–756 passed merged-tip ON/OFF containing-file checks. U2 row 760 is outside this inventory and is now closed after the strict no-publication focused ON test, containing-file ON/OFF checks, and trigger-policy unit regressions; see final verification below. T1's aggregate says “46 unobserved Flip,” but its raw run artifacts are unavailable. U2 rows 759/761 may explain the arithmetic difference of two; that is inference, not verified membership. The exact historical membership of the aggregate 46 remains unresolved.

The S12c CSV has 766 data rows, including 517 `Flip`, 10 `U2`, and one `W7` row (528 target rows). S12d T1 reports **173 closed / 67 remaining or unverified / 288 deferred**, with an aggregate of **46 unobserved cases**. Rejoining the accessible row lists and prior targeted dispositions to physical CSV IDs yields **173 closed / 280 explicitly deferred / 75 residual candidates**: 31 rows have prior observed/open evidence and 44 are not named in the accessible observed-row tables. The only available classification CSV is the S12c inventory, not S12d's run `verdict.csv`; `.orchestration/s12d-t1-flip/` and its chunk/result artifacts are absent. The 46-versus-44 discrepancy remains unresolved; its missing membership cannot be reconstructed without those artifacts.

### Residual candidate ledger (physical CSV row IDs)

| Status in accessible row evidence | Owner | Physical CSV row IDs | Count |
| --- | --- | --- | ---: |
| Previously observed/open; rerun and classify | Flip, except rows 12 and 760 | 6, 151, 152, 155, 218, 219, 232, 238, 282, 283, 405, 406, 407, 408, 409, 410, 411, 412, 413, 414, 415, 416, 417, 418, 419, 553, 554, 555, 562 | 29 |
| Previously observed/open; W7, outside Area C | W7 | 12 | 1 |
| Previously observed/open; explicit U2 contract recheck | U2 | 760 | 1 |
| No observed-row entry in accessible T1 tables; discovery rerun required | Flip | 367, 368, 369, 370, 371, 372, 373, 374, 668, 669, 670, 671, 675, 676, 677, 678, 679, 680, 681, 682, 683, 684, 685, 686, 687, 688, 689, 690, 693, 694, 695, 697, 698, 699, 702, 709, 710, 711, 715, 752, 753, 754, 755, 756 | 44 |

The initial Area C set was 73 Flip candidates plus eight explicitly assigned U2 rechecks `449, 716, 719, 720, 721, 759, 760, 761` (**81 rows**). These U2 rows remain assigned even where earlier targeted evidence exists because the handoff requires current rechecks. Row 12 remains W7-owned and is not included in Area C closure counts. At the prior checkpoint, after the first 18-row Flip chunk and the row-232 containing-file rerun, counts were 12 closed, three still failing in Area C, 11 reassigned, and 55 Flip candidates pending. The latest 55-row rerun updates those dispositions below.

### Numbering and attempt/frame change impact

### Direct-record Evaluator bridge impact (current work)

| Change | Consumer path | Required regression coverage |
| --- | --- | --- |
| `WorkspaceImage` key/predicate dependency tracking and exact version reads; `sqlite-workspace-view.ts` recognizes fixed host metadata probes without classifying business SQL as metadata | Direct XF200 Evaluator reads/writes share the borrowed Session image; unrelated independent Session keys must not conflict while actually read/written keys still do | Row 754 unique rejection ON; WorkspaceImage predicate/version concurrency cases ON/OFF; row 754 assertions remain unchanged |
| `SqliteWorkspaceView.scope` connects coordinator Evaluator savepoints to image segment/restore bookkeeping | `TableEvaluators.#openScope` release, rollback, cancellation and checkpoint paths | `application-table-evaluator.test.ts` scope/rewind cases; row 754 nested rejection and committed-receipt assertions |
| Direct-record Owner TableOperators and generated Evaluator reads/writes use `executeWorkspaceOperator` when the image capability is available | `directRecordRules.execute`, `TableEvaluators.readSelected` / `persistWrite`; ordinary paths retain the legacy fallback when no image capability exists | `table-evaluator.spec.ts` rows 754–756 ON/OFF after row 754 and targeted scope/concurrency tests pass |
| Row 752 seeds on a distinct tab before SubDB bind and surfaces nonterminal `ReadOnlySubDbWrite` as a guest error | The primary switched XF000 Session first creates its immutable `WorkspaceImage` after binding; its script can catch the read-only `TableEvaluator` denial and continue in the same scope | Current focused I04 ON 1/1; containing `table-evaluator.spec.ts` ON/OFF 11/11 each; direct consumers OFF: `application-execution.test.ts` 14/14 and targeted SubDB denial 1 passed / 104 skipped; WorkspaceImage focused regressions 14/46; all current guard logs 0 events |

| Change | Consumer path | Existing test coverage |
| --- | --- | --- |
| `sqlite-session-workspace.ts` file-backed `getNextNumber`, exposed by `application-session-workspaces.ts`; `application-session.ts` binds it to a workspace DB view, and `index.ts` binds root, detached-timer, list, and direct-record views | `sessionApi().getNextNumber()` and XF200 generated-number reservation on the selected Session workspace | `tests/e2e/numbering.spec.ts` (405), `tests/e2e/prompt.spec.ts` U4 (562); switch-OFF U4 is unchanged and passes |
| `ProjectStore.startExecution` passes `reserveRecordNumbers` through `WorkspaceExecution` to `BorrowedXf000Execution.#record`, then `RecordInvocation.write`/`persistWriteSteps` | Retained XF200 generated INSERTs reserve on the file-backed project DB instead of falling back to an empty-location borrowed connection | `tests/e2e/numbering.spec.ts` (405); O01 numbered-registration/API-seed tests (408, 414) |
| `RecordInvocation.write` supplies the retained number-reservation callback only when the XF200 table has a non-virtual automatic-number field | Plain retained XF200 creates do not resolve an unused NumberingTable; automatic-number creates retain the existing reservation path | `application-call-lifetime.test.ts` (workspace OFF/ON); O01 rows 406/407 ON/OFF |
| Borrowed Session allowlist includes `getNextNumber`/`setNextNumber`, and borrowed XF000 selection rules receive the registered Session-number callbacks | Guest scripts in borrowed XF000 lists and retained XF200 records reach the intended callbacks | `application-borrowed-main-list.test.ts`; `application-call-lifetime.test.ts` |
| Borrowed XF200 return maps are restored with their `MapTransfer.graph.returned` roots before JSON-safe result projection | Preserves exceptional numeric values in the public `resultNumbers` sidecar for the workspace execution response | `tests/e2e/prompt.spec.ts` U4 assertions at 508–528 (562); sidecar assertions now pass ON |
| Fresh `X-Xtea-Record-Attempt` headers on stale-save and invalid-control requests; the concurrent XF310 writer uses one fresh `X-Xtea-Tab` on both its read and write | Attempt validation is distinct from per-tab Session ownership; the external writer is a separate Session while the retained XF310 Session waits | O01 rows 406/407 now pass after the retained XF200 no-auto-number reservation fix; rows 410/416 are the complete XF310 tests and fail at the merge-conflict assertion; `prompt-list.spec.ts` row 553 passes |
| Workspace XF100 `selectionPrompt` catches `promptResult` scalar-conversion errors and keeps the parent list pending | Nonscalar child GET values are prompt validation failures, not terminal host failures | `application-prompt-exchange.test.ts`: workspace-enabled XF000 guest script returns `{candidate:'invalid'}`; baseline ended `failed` with `受け取る項目の値を確認してください: CODE`; fixed case remains on the parent selection and displays the prompt error |
| Merged generated-write dependency tracking uses actual bound INSERT values where proven and retains conservative fallback for unproven bindings; WorkspaceImage scope bookkeeping remains in place | Direct-record XF200 Evaluator writes validate their actual generated inputs in the shared per-Session image | The pre-merge 409 trace is superseded: merged-tip `table-evaluator.spec.ts` passed ON/OFF 11/11 each, including rows 754–756; 0 guard events |

The pre-reservation-fix O01 run was 5/17 ON and 17/17 OFF; the fresh scoped O01 run after the plain XF200 fix remains 7/17 ON and 17/17 OFF, with rows 406/407 and 408/414 passing. Rows 409/415 first fail at the missing retained XF110 selected-set status (`:413`); rows 410/416 fail their full XF310 scenarios at the unchanged conflict assertion (`別の画面` expected, `Not committed; pending work retained.` received); rows 411/417 first receive `Initial journey` instead of `Journey saved header`; rows 412/418 and 413/419 then fail because the restore artifact was not created. Prompt-list rows 554/555 lack retained XF100 dialog/options. Row 562's earlier `selectionPrompt` refusal is superseded by the bounded route. The separate definition-driven prompt test at `prompt.spec.ts:175` is supplemental, not row 562; the current ON run fails its protected-key alert assertion at `:337`, while OFF passes.

| Explicit U2 row | Prior disposition / current rerun |
| ---: | --- |
| 449 | Stale cursor 409 after cancel; ON rerun passed. |
| 716 | Browser recertification after SQL context refresh; ON rerun passed. |
| 719 | Read-only CONTROL outcome; after gating all workspace image copies before reservation preflight and exposing the nonterminal read-only denial to the guest, ON focused case passed 1/1. Status was `Remote controls read-only`, return code `00`, snapshot bytes unchanged; no guard event. |
| 720 | Applied snapshot outcome; ON rerun passed. |
| 721 | Read-only history outcome; ON rerun passed. |
| 759 | Public construction exception; the selected raw/generated TableOperator browser case passed ON. |
| 760 | Closed: source confirms Session SQL uses a separate auto-commit connection (`Session.java:695–704, 3759–3772`; `XFTableOperator.java:669–696`). The pre-fix current-tip baseline returned `not authorized`; after the capability-scoped fix the unchanged audit-fault assertion reaches `audit unavailable`. Focused ON/OFF and containing-file ON/OFF cases passed. |
| 761 | Browser retest; ON rerun passed. |

### Current per-row disposition

| Disposition | Rows | Count |
| --- | --- | ---: |
| Closed in this handoff | U2 449, 716, 719, 720, 721, 759–761; Flip 6, 152, 219, 238, 282, 283, 374, 405–408, 414, 553, 562, 668–671, 677, 680, 683, 685, 687, 689, 697, 702, 709, 710, 711, 715, 752–756 | 43 |
| Still failing / unverified in the Area C inventory | None | 0 |
| Reassigned to Area B: concrete retained-screen boundaries | Flip 151 (copied tab did not show the live-execution message at `concurrency-recovery.spec.ts:87`), 155 (loaded-membership summary absent at `d13-review.spec.ts:19`), 218 (second tab remains in `ApplicationRunner`'s active-version checking alert rather than showing the busy/retained-screen message at `filter-history.spec.ts:65`), 232 (concurrent child edit: expected `別の画面`, received `Not committed; pending work retained` at `header-detail.spec.ts:92`), 409/415 (retained XF110 selected-set status absent), 410/416 (whole XF310 test fails at the retained merge-conflict assertion), 411/417 (UI backup reads `Initial journey` instead of `Journey saved header`), 412–413/418–419 (restore artifact is absent after the backup test fails), 554/555 (retained XF100 dialog/options absent), 676, 679, 682 (retained child form absent at `report-transactions.spec.ts:170`), 693–695 and 698–699 (retained XF310 rule/status outcomes absent) | 24 |
| Reassigned to Area A: reports and report outcomes | Flip 367–373 (malformed-report diagnostics absent at `malformed-report.spec.ts:94,110`), 675 (report start says displayed batch editor not found at `report-pdf.spec.ts:143`), 678, 681, 684 (handled-99 checkpoint table mismatch at `report-transactions.spec.ts:221`), 686, 688, 690 (ordinary report output list not empty at `report-transactions.spec.ts:410`) | 14 |
| Pending current verification (subset of C-open) | None | 0 |
| Outside Area C (W7-owned) | 12 (not part of this area's 81-row set) | 0 |

### Historical initial 55-row discovery run — switch ON, workers=1

The initial selected run covered 55 physical CSV rows across six targeted Playwright chunks and recorded 15 passed / 40 failed. The per-chunk table below is historical run evidence, not the current ownership count. Before row 562 closed, the audit reconciled these rows to 21 closed, 30 reassigned (7 Area A, 23 Area B), and four still Area C (562, 754–756). After the current merged-tip Evaluator rerun, the 55-row disposition is 28 closed, 20 reassigned to B, 7 to A, and 0 C-open. Six historical guard events comprised three retained-CHECK-child hits at Area B report screens and three `Owner close: unported bridge: Evaluator` hits at the direct-record Evaluator bridge in C; the latter are not borrowed XF000 retained-screen events.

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
| 562 | Closed — Area C | The physical CSV entry at `.orchestration/s12c/browser-classification.csv:562` maps to `prompt.spec.ts:471`, U4 INSERT / GET typed-key case. The original `:471` failure was the missing record-attempt header, now present via `recordSeedHeaders()` at `:464`; the current test starts at `:365` and reaches root `selectionPrompt` at `:533`. A fresh pre-fix ON run returned 422 `このワークスペース実行では使用できない操作です。` at reply helper `:497` with zero guard hits. `ExecutionReply` documents `selectionPrompt` in `model/src/execution.ts:429–480`, but the workspace adapter fell to `unavailable()` and the borrowed reply consumer had no prompt route. The route now dispatches it through the existing nested XF100 frame. In the current scoped run, the row-562 test passes ON and OFF; `prompt.spec.ts` is 3/4 ON (supplemental `:175` fails) and 4/4 OFF. |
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
| 752 | Closed — Area C | The original-order failure was caused by the primary tab's Session creating its cached `WorkspaceImage` before `tools/subdb.ts bind`; `#issue()` captures the per-Session image (`sqlite-session-workspace.ts:170–175`), and SubDB lookup fails closed when the snapshot lacks `READ` (`subdb.ts:734–736`). I04 now seeds through a fresh `X-Xtea-Tab` before binding, so the primary tab's first switched Session is created after bind and reads the immutable `READ` snapshot without any live refresh. Its `e.update(true)` then reaches `assertMainWrite()` (`application-table-evaluator.ts:658–670`; `application-store.ts:486–512`), which throws nonterminal status-422 `ReadOnlySubDbWrite` before effects. `TableEvaluators.#withView` leaves nonterminal 422 refusals unmarked (`application-table-evaluator.ts:272–308`), and `ownerEvaluatorBoundary.request` passes ordinary requests through; the `__evaluator` bridge formerly translated only `ProtectedFieldReadError` and rethrew this denial. It now returns a guest `Error` only for nonterminal `ReadOnlySubDbWrite`, matching the existing `__session` path (`application-execution.ts:6001–6008`), while terminal errors and protected-field sidecar handling are unchanged. The existing script catch, wait/cancel, pending-journal removal, committed shadow-row, and SubDB snapshot-byte assertions are unchanged. The merged-tip focused I04 ON run passed 1/1; containing `table-evaluator.spec.ts` passed 11/11 ON and 11/11 OFF with 0 guard events. |
| 753 | Closed | The mapped Evaluator INSERT case passed in the merged-tip focused ON group; its expected wait/unique rejection assertions were unchanged. |
| 754 | Closed | The focused generated-rejection case passed ON at the merged tip. No `#full` trace was collected because the lead-directed focused batch passed. |
| 755 | Closed | The focused generated-rejection case passed ON at the merged tip. No `#full` trace was collected because the lead-directed focused batch passed. |
| 756 | Closed | The generated rejection key uses the existing primary-key projection; the focused ON case now passes with its assertions unchanged. |

Historical report-chunk logs contained three `Owner close: unported borrowed XF000 bridge: retained CHECK child` events from `RuleExecution.control`; these were concrete retained child-screen failures for rows 676/679/682. A pre-merge direct-record Evaluator run logged three `Owner close: unported bridge: Evaluator` events for rows 754–756; its source trace verified that the borrowed sync-read path reached the `legacyOnly` guard. That trace is historical and is not evidence for the merged tip: the current `table-evaluator.spec.ts` ON/OFF runs each passed 11/11 with 0 guard events, and focused row 752 also logged 0. The guard remains enabled.
The temporary `syncRead && XF200` admission experiment produced zero guard events but left the failures and did not establish owner, scope, or settlement invariants; it was removed and is not accepted. A separate non-inventory mapped-constraint test at `table-evaluator.spec.ts:303` still fails at `/start` with `status: failed` and empty logs in the fresh run. It is not row 753 and is not assigned to B as generic Evaluator runtime ownership; it remains supplemental C evidence outside the 81-row denominator.

An initial O01 selection omitted each describe's UI definition-name test; that attempt is not row evidence. Before this follow-up, the full file run was 5/17 ON and 17/17 OFF. The current full O01 run is 7/17 ON and 17/17 OFF: rows 406/407 and 408/414 pass; rows 409–413 and 415–419 fail at their recorded first assertions. The direct control seed at `o01-generic-execution.spec.ts:339–351` uses `recordSeedHeaders()`; the old CSV note that this seed lacks the attempt header is not current evidence.

The earlier row 232 fixture-setup failure was missing `X-Xtea-Record-Attempt`; that setup is now present. The current row 232 test is the batch-editor/concurrent-child-edit case at `header-detail.spec.ts:8`; focused ON reaches its final conflict assertion and fails because it expects `別の画面` but receives `Not committed; pending work retained` at line 92. The containing file passes OFF (3/3). Its retained drafts and concurrent-child conflict outcome are assigned to Area B; no assertion was changed.

The previous checkpoint incorrectly mapped the native header/detail test to row 232. The CSV's physical line 233 is that native test. Before the generic header fix, its Playwright trace showed a 422 reply with `action: headerRow` and the workspace-unavailable message. `WorkspaceExecution.header` admitted tabs, queries, checks, row returns and buttons but not row/link/prompt actions (`application-workspace-execution.ts:413–453`), while the registered XF300 frame validates and handles those actions (`application-execution.ts:1573, 7934–7950`). The workspace adapter now admits valid `headerRow`, `headerLink` and `headerPrompt` replies to that existing validation. The row 233 focused ON case passes 1/1 afterward; this row was not in the initial 81-row residual set.

The containing-file ON run also exposed physical CSV line 234 (`common child XF310...`): expected `Later row rejected` inside detail row 2 at `header-detail.spec.ts:367–370`, but no row-local alert was present. The containing file passes OFF. This is an error-presentation/reporting outcome assigned to Area A; row 234 was not in the initial 81-row residual set and is tracked as a supplemental discovery, not silently added to its denominator.

### Flip candidate chunk A — switch ON, workers=1

`npm run build` passed (`✔ Build complete in 1755ms`), then 18 selected CSV candidates ran across the containing files. Six passed: 6, 152, 219, 238, 283, 374. Twelve failed. Rows 151/155 were initially assigned to B for retained-tab/list boundaries. The earlier row-218 logout attribution was a physical-CSV mapping error: row 218 is the normal filter-defaults test at `filter-history.spec.ts:9`, while R26 owner logout is physical row 219 at line 99. The old row-218 seed failure at CSV line 54 is already addressed by `recordSeedHeaders()` at current line 52; the fresh ON run now reaches the distinct-tab retained-screen assertion at line 65, described in the latest bounded audit below. Rows 367–373 went to A for malformed-report diagnostics; 232 and 282 initially remained C. The later containing-file rerun assigns row 232 to B at the concrete child-edit conflict screen; row 282 is now closed after correcting the switched-host request counter. Row 234 is a separate, supplemental Area A discovery. The guard recorder produced no file: 0 ordinary-path guard events in chunk A.

## Row 760 source decision

The pinned original Driver source settles the oracle: Session SQL uses a separate auto-commit connection and must not rely on the owner's uncommitted row. In `Session.java`, lines 695–704 describe/create the manual-commit and separate auto-commit connections; lines 3759–3772 pass `true` in both Session `createTableOperator` overloads. In `XFTableOperator.java`, lines 669–696 select the auto-commit Session connection for the main database and execute SQL on that selected connection. JavaDB's default isolation is documented as `TRANSACTION_READ_COMMITTED` at `Session.java:695–697`.

Pinned source: [Session.java](https://github.com/xead/XeadDriver/blob/6c077773b74c6d7dbcc253835cf8d347e4ffb1ef/src/xeadDriver/Session.java) and [XFTableOperator.java](https://github.com/xead/XeadDriver/blob/6c077773b74c6d7dbcc253835cf8d347e4ffb1ef/src/xeadDriver/XFTableOperator.java). This is not an open source question. Row 760 seeds ID 1 through a separate committed XF000 run before the scenario, so its Session SQL duplicate rejection no longer depends on seeing an owner's uncommitted row.

The environment-dependent write order is removed. The owner root now commits before the ID 3 Session write; a separate XF000 run invokes `session.createTableOperator` after that owner commit in both modes. This reflects the original Driver's separate auto-commit Session connection (`Session.java:695–704, 3759–3772`; `XFTableOperator.java:669–696`) without making the two runs assert different connection ordering. The switch-OFF fixture explicitly calls `instance.commit()` after that Session statement because the OFF path bypasses the workspace execution branch that supplies `independentOperators` (`index.ts:2420–2428, 2462–2465`); an OFF rerun without this commit left ID 3 unpersisted. The ON fixture does not owner-commit the Session statement and asserts that it adds one durable independent receipt with `changedRows: 1` and `auditRows: 1`. The existing final physical-data, history and version assertions are unchanged. The current-tip baseline reproduced the `not authorized` failure at the injected trigger. The fix admits only source-null `main` `INSERT` on `xtea_app_history`; trigger writes remain denied, and history UPDATE/DELETE remain denied. `checkMergeTable` still excludes trigger-bearing schemas, while `prepareMerge` now refuses any appended audit row when history was not checked, preventing publication and receipt. Focused ON and containing-file ON/OFF cases pass.

## Change → consumer → test

| Change | Consumer / invariant | Test |
| --- | --- | --- |
| Validate a workspace XF100 `selectionPrompt`, route it through the borrowed list frame, invoke the documented prompt target, and apply returned filter mappings | `WorkspaceExecution.reply` keeps its current-step/replay checks; `BorrowedXf000Execution.#selection` resumes the parked owner and invokes the child under that frame before requerying mapped filters | Physical CSV row 562 (`prompt.spec.ts`, U4 at `:365`, original first failure `:471`); focused ON 1/1, containing file 3/4 ON (row 562 passes; supplemental `:175` failure documented below), 4/4 OFF, direct consumers 6 files / 139 tests OFF; row-562 guard log 0 |
| Switched-host settlement test gates the initial child-list payload on POST `/start`; the OFF path keeps its separate `selectionQuery` reply route | `startAndSettle` waits while the parent response and child list are pending | `tests/e2e/settle.spec.ts`: 5/5 ON and 5/5 OFF |
| `WorkspaceExecution.header` admits documented XF300 `headerRow`, `headerLink`, and `headerPrompt` replies to the frame's existing source/selection validation | `BorrowedXf000Execution` dispatches XF300 through the registered header callback; `ScriptLauncher` emits these header actions | `tests/e2e/header-detail.spec.ts`, physical CSV line 233; focused ON 1/1 passed after the fix |
| Switch-OFF header/runtime compatibility remains on the existing execution path | `ApplicationStore` and borrowed XF000/XF300 execution consumers with `XTEA_S12_FORCE_HOST` unset | `npx vitest run packages/storage/src/application-header-key-input.test.ts packages/storage/src/application-execution.test.ts`: 2 files / 357 tests passed |
| Row 760: seed ID 1 in a committed XF000 run; run the ID 3 Session write through a separate post-owner-commit XF000 function, committing it through the legacy owner only when the switch is OFF; assert its durable independent receipt ON | `ApplicationSessionWorkspaces.register` supplies `createIndependentOperators` in workspace mode; Session SQL uses its separate auto-commit connection and its receipt is independent of the owner's commit | Prior b17 evidence: focused ON/OFF 1/1 each, containing-file ON/OFF 4/4 each, direct workspace/operator consumers OFF 82/82. The audit abort propagated without durable effects. The stricter post-400a no-publication/receipt assertion is pending rerun; keep row 760 open until it passes. |
| Bind workspace Session `getNextNumber`/`setNextNumber` to independent durable numbering reservations and mirror the result into the base/local workspace image | `ProjectStore.startExecution` passes scoped adapters through borrowed `XF000` and `RuleExecution` Session bridges; workspace list/aggregate and direct XF200 roots also bind through `sessionApi`; ordinary sessions retain the existing database path | `packages/storage/src/sqlite-session-workspace.test.ts` Session API case; `tests/e2e/numbering.spec.ts` row 405 ON/OFF; `packages/storage/src/application-execution.test.ts`, `application-rule-execution.test.ts`, and `application-numbering.test.ts` as direct consumers |
| Keep positive direct XF200 fixture writes on fresh `recordSeedHeaders()` attempts; use a separate `X-Xtea-Tab` for the concurrent child writer | The switched host distinguishes each record attempt from per-tab Session ownership; row 232's original conflict/data/draft assertions remain unchanged after seed admission | `tests/e2e/header-detail.spec.ts` row 232: containing file ON 1/3, OFF 3/3; row 232's first downstream failure is the unchanged conflict-message assertion at `:92` (`Not committed; pending work retained` instead of `別の画面`), assigned to B retained-screen behavior |
| Preserve borrowed Session `returnMap` values, including typed result sidecars, when projecting an XF000 result through workspace execution | The guest writes through `__borrowedMaps().returnMap`; `hostReturnMap` restores the projected map before root reply dispatch | `tests/e2e/prompt.spec.ts` row 562 ON/OFF: `resultNumbers` assertions and the completed root XF100 prompt route pass |
| Forward retained XF200 record-number reservation into the runtime invocation options | Retained direct-record writes use the workspace reservation callback while ordinary sessions retain their existing fallback | `tests/e2e/numbering.spec.ts` row 405 and O01 rows 408/414 ON/OFF; direct consumers are listed in the fresh final audit |
| In workspace `setSystemVariant`, check the main, base, and local DB-tagged bindings before reservation preflight, then return a nonterminal `ReadOnlySubDbWrite` as a guest error | `SqliteSessionWorkspacePort.setSystemVariant` must not let `image.assertReservationTarget` resolve a remote table through `physicalTable`; `BorrowedXf000Execution` preserves the catchable read-only CONTROL outcome | `tests/e2e/subdb-apply.spec.ts` row 719 ON/OFF; four direct consumer files OFF (59 tests) |
| Count the switched host's initial listing in its POST `/start` request for row 282, without changing the downstream read-effect assertions | `initial-continuation-review.spec.ts` request counter recognizes the workspace start path only when `XTEA_S12_FORCE_HOST=1`; the OFF path keeps its retained-query counter | `tests/e2e/initial-continuation-review.spec.ts`, physical CSV row 282; focused ON 1/1, containing file OFF 5/5 |
| Add an attempt UUID to direct record-write fixtures and a distinct tab identity to the concurrent XF310 writer | Switched `ownedRecord` requires `X-Xtea-Record-Attempt`; test runtime `X-Xtea-Tab` selects an independent client workspace. No production behavior changed. | O01 rows 406/407 (latent write), 410/416; prompt-list row 553. Downstream assertions stay unchanged. |
| Rejected WIP: direct workspace `XF200` `syncRead` admission to coordinated Evaluator | Source and the fresh raw guard log show this is `RuleExecution.legacyOnly`, not a borrowed XF000 retained-screen call. The trial suppressed the guard but did not resolve the responses or prove scope/settlement invariants, so it was removed. | Fresh `table-evaluator.spec.ts` ON/OFF runs; rows 753–756 and the exact dispatch evidence below. |

## Staged evidence

| Step | Required scope | Result |
| --- | --- | --- |
| 1 | Focused failing cases, switch ON | Row 719 first failed because the status was absent; after the workspace-copy guard and bridge handling, focused ON passed 1/1 with return code `00`, message `Remote controls read-only`, and unchanged snapshot bytes. Row 760 committed-seed case: 0/1 at `table-operator-reads.spec.ts:523` (`audit unavailable` expected, `not authorized` received); independent receipt assertions pass first, and its verified WorkspaceImage SQL-policy failure remains C-open. Row 282's focused counter case passed 1/1. Row 232: 0/1 at `header-detail.spec.ts:92`; row 233 after the XF300 fix: 1/1. Row 719, row 282, and row 232/233 focused runs had 0 guard hits. |
| 2 | Containing test file, ON and OFF | Historical containing run: `subdb-apply.spec.ts` 2/2 ON and OFF; `table-operator-reads.spec.ts` ON 3/4, OFF 4/4; `header-detail.spec.ts` ON 1/3, OFF 3/3; `initial-continuation-review.spec.ts` ON 2/5, OFF 5/5. The focused U2 760 case was subsequently rerun clean and passed 1/1 ON and OFF; row 232 remains the B conflict-screen failure at `:92`. |
| 3 | Directly affected consumers, OFF | `npx vitest run packages/storage/src/application-execution.test.ts packages/storage/src/sqlite-session-workspace.test.ts packages/storage/src/application-timer-subdb.test.ts packages/storage/src/application-system-variants.test.ts`: 4 files / 59 tests passed. Earlier row-760 consumers passed 2 files / 65 tests, and XF300/runtime consumers passed 2 files / 357 tests. All were OFF; row 719 direct-consumer run had no guard events. |
| 4 | `npm run build`, then selected Playwright cases with `--workers=1` | Latest product build passed (`✔ Build complete in 2086ms`). Row 719 focused case passed ON 1/1; its containing `subdb-apply.spec.ts` passed 2/2 ON and 2/2 OFF. Row 282 focused ON passed 1/1; containing `initial-continuation-review.spec.ts` was ON 2/5 and OFF 5/5. Row 760's containing file remains ON 3/4 and OFF 4/4 with the audit-fault failure C-open for WorkspaceImage SQL policy. Row 719's focused and containing runs had 0 guard events; the six discovery guard events remain as recorded above. |
| Supplemental | Assigned U2 browser cases, ON, `--workers=1` | Initial eight-case run passed 6/8 (449, 716, 720, 721, 759, 761). Row 719 subsequently passed focused ON and in the containing file ON/OFF. Row 760 still fails at `table-operator-reads.spec.ts:474` (`audit unavailable` expected, `not authorized` received) and remains C-open with the verified WorkspaceImage merge-safety cause below. |
| Flip chunk A | `npm run build`, then 18 selected inventory candidates ON, `--workers=1` | 6 passed / 12 failed in 2.5m. Passed 6, 152, 219, 238, 283, 374. Initial failures: Area B 151,155,218; Area A 367–373; Area C 232,282. Row 232 was subsequently reassigned to Area B after the containing-file rerun. No guard log / 0 hits. |
| Flip discovery chunks | Historical initial run of six selected chunks, 55 physical CSV rows ON, `--workers=1` | Initial output: 15 passed / 40 failed, six guards. Pre-row-562 audited dispositions were 21 closed, 30 reassigned (7 A, 23 B), and 4 still C (562, 754–756); current counts are reconciled below. Three Evaluator guard events are C direct-record bridge hits; the other three are B retained-CHECK child hits. |
| O01 containing file | Full `o01-generic-execution.spec.ts` ON and OFF after attempt headers and separate-tab writer setup, `--workers=1` | ON 5/17, OFF 17/17; 0 guard events in both. Physical rows 406–419: 2/14 pass (408/414); the other 12 fail at their mapped first assertion: 406/407 retained XF200 save, 409/415 XF110 status, 410/416 full XF310 scenario, 411/417 UI backup, 412/418 restored caller, 413/419 restored numbering. |
| Prompt files (pre-row-562 fix) | Full `prompt-list.spec.ts` and `prompt.spec.ts`, ON/OFF | Pre-fix merged-input run: prompt-list 5/7 ON, 7/7 OFF; row 553 passes and 554/555 fail at retained XF100 dialog/options. Prompt 2/4 ON, 4/4 OFF; row 562 sidecar assertions pass, then the root XF100 `selectionPrompt` gets the 422 workspace-operation refusal. This historical result is superseded for row 562 by the bounded verification below. |
| Settlement, rule, and Evaluator cases | Full `settle.spec.ts`, `rule-events.spec.ts`, `table-evaluator.spec.ts`, ON/OFF, `--workers=1` | Fresh: settlement 5/5 ON and OFF; rule-events 2/7 ON and 7/7 OFF, with failures at retained XF310 detail/status and header DELETE waits (B); table-evaluator 5/10 ON and 10/10 OFF. Row 753's definition-driven test at `:242` passes; row 752 misses its retained-wait dialog (B); rows 754–756 return HTTP 500 and produce three C `Owner close: unported bridge: Evaluator` hits. The distinct non-inventory `:303` root `/start` test fails with status failed and empty logs; it is supplemental C evidence, not row 753 and not B generic runtime ownership. |
| Final merged-input browser audit | Fresh `npm run build`, then `numbering.spec.ts`, `o01-generic-execution.spec.ts`, `prompt-list.spec.ts`, `prompt.spec.ts`, `rule-events.spec.ts`, `settle.spec.ts`, and `table-evaluator.spec.ts`, ON and OFF, `--workers=1` | ON: 25 passed / 26 failed of 51; OFF: 51/51 passed. ON per-file: numbering 1/1; O01 5/17; prompt-list 5/7; prompt 2/4; rule-events 2/7; settle 5/5; table-evaluator 5/10. The three ON guard hits are all the exact C Evaluator error above. Raw logs: `.scratch/s12e-final-merged-on-build.log`, `.scratch/s12e-final-merged-on-e2e.log`, `.scratch/s12e-final-merged-on.guard.jsonl`, `.scratch/s12e-final-merged-off-build.log`, `.scratch/s12e-final-merged-off-e2e.log`. The local force-host override was removed before the OFF build/run and is absent from the committed tree. |
| Directly affected consumers, OFF | `application-numbering`, `sqlite-session-workspace`, `application-execution`, `application-rule-execution`, and `application-table-operator` tests | Fresh merged-input run: 5 files / 140 tests passed; raw log `.scratch/s12e-final-merged-off-consumers.log`. |
| Row 760 diagnostic | `npm run build`, then only the row 760 Playwright case ON with temporary SQL-authorizer/workspace-image tracing | Build passed (`✔ Build complete in 1775ms`). The failing hostFault created workspace image 4 after `broken_audit` was present: `historyTrigger:true`; `#installCounters` skipped `xtea_app_history` because `checkMergeTable` rejected its trigger-bearing schema, leaving `historyChecked:false`. `WorkspaceImage.#writePolicy` then returned `SQLITE_DENY` for `SQLITE_INSERT` (`code:18`) on `xtea_app_history`; the denying authorizer scope was index 0, source `(code, table, _column, schema, trigger) => this.#writePolicy(code, table, schema, trigger)`. Thus the workspace policy blocks the statement before SQLite can execute the injected trigger and raise `audit unavailable`. Temporary tracing was removed; no assertion was changed. Guard recorder produced no file (0 owner-close guard events). |
| Attempt-header setup continuation | Full O01 and prompt-list files ON/OFF, `--workers=1`; build preceded browser cases | O01 ON 5/17 passed, 12 failed; OFF 17/17. The row 410/416 direct updates now succeed with attempt UUID and distinct tab, then fail at retained XF310 feedback (`別の画面` expected, `Not committed; pending work retained.` received at line 511); rows 406/407 still stop at retained XF200 close assertions before latent writes. Prompt-list ON 5/7 passed, 2 failed; OFF 7/7. Row 553's `CODES` assertion passes; rows 554/555 remain at the candidate-list free-input timeout and empty reference options. O01 and prompt-list guard logs: 0 events. |
| Inherited pre-audit focused run | Earlier post-merge build, `application-execution.test.ts`, numbering row 405 and row 562 focused ON tests | Recorded build and 14/14 unit passes; numbering passed; row 562 sidecar assertions passed before the workspace-operation refusal. This evidence predates the fresh full-file run above and is not used to settle row 562 ownership. |
| Pre-row-562 final audit check | `npm run check` after the prior ledger edit | Exit 0; all 1632 files correctly formatted; 0 errors and 16 warnings in 1566 files. Raw output is `.scratch/s12e-final-check.log`; the current bounded check is below. |
| Row 562 final check | `npm run check` after the row-562 source and record updates; `git diff --check` | Current run: exit 0; `Found 0 errors and 16 warnings in 1566 files`; diff check produces no output. Raw output: `.scratch/s12e-row562-check-final.log`. |

Historical audited ledger at the `7da5e319` remote checkpoint: 38 closed, 24 reassigned to B, 14 to A, and 5 still C (`218, 754–756, U2 760`). All 24 B rows were concrete retained-screen/report boundaries. The 55 discovery rows were 22 closed, 30 reassigned (7 A, 23 B), and 3 still C (`754–756`). Historical six-chunk guard evidence comprises three B retained-CHECK-child events and three C `Owner close: unported bridge: Evaluator` events; the prior fresh audit logs three hits, all C. The bounded row-562 ON runs recorded zero guard events. Supplemental CSV line 234 remains an Area A discovery outside the 81-row denominator; row 233 passes. No row is closed from aggregate totals alone.
The temporary `syncRead && XF200` admission experiment was removed: it suppressed the guard but did not resolve the failures or prove borrow/scope/settlement invariants. The unported-scope guard remains enabled.

Remote/merge audit: at checkpoint entry `origin/devin/s12e-flip` and local both pointed to `ae7b5255`. Local work then added `a60a4b46`, `b26ba523`, `9af3e87f`, `71497d32`, and rejected WIP checkpoint `43d8fa66`. Remote changes arriving afterward were `ff178b96` (workspace XF200 numbering), `442fd14a` (upstream integration merge), `89550d51` (retained XF200 reservation), `f48398cb` (attempt-header integration), and `e8808dc6` (O01 ledger reconciliation). Our sync merges were `485add42` (parents `43d8fa66` and `f48398cb`) and `ab570b4d` (parents `485add42` and `e8808dc6`), followed by record-only `f1296d88`. Two merge attempts reported exactly `CONFLICT (content): Merge conflict in docs/tasks/S12e-flip.md`; the captured outputs name no product-code conflict. The record conflict was resolved by keeping the current row evidence while incorporating incoming results; code integration retained one reservation callback and the shared attempt-header helper without changing assertions. No force-push was used. The incoming branch's test claims are distinguished from the fresh final audit: current ON/OFF and direct-consumer raw logs are the `.scratch/s12e-final-merged-*` files listed in the evidence table.

Initial baseline run after the lockfile-aligned dependency tree was restored: `npm run build` passed on Node `v24.22.2`. The first focused ON Playwright attempt could not launch because Chromium was absent; after installing the Playwright Chromium browser, the original row 760 case reached the switched host and failed at `waiting.logs`: expected `primary-key`, received `[]`. A committed-seed attempt with the independent Session write before owner commit returned 409 `Not committed; pending work retained`; that result was traced to the full-snapshot dependency on `xtea_app_history` and was not evidence of owner/session connection aliasing. The current fixture no longer uses environment-dependent ordering: the ID 3 Session statement runs in a separate XF000 function after the owner commits, with the ON path asserting its durable independent receipt. The host-fault mismatch remains as described below.

## Current checkpoint status
At the `7da5e319` checkpoint, the 81-row ledger was 38 closed / 24 B retained-screen or report boundaries / 14 A report outcomes / 5 still C (`218, 754–756, U2 760`). The 55 discovery rows were 22 closed, 23 B, 7 A, and 3 still C (`754–756`). Row 562 was already closed by the bounded prompt route, and rows 406/407 were closed by the retained XF200 reservation fix. The pre-merge full audit remains historical (25 passed / 26 failed ON; 51/51 OFF across seven files). Combined ON/OFF validation for the merged code is recorded in the follow-up section below. Rows 754–756 still hit the exact C `RuleExecution.legacyOnly` guard. At that checkpoint row 218 was left open because its owner-logout HTTP failure had not been mapped to the physical CSV identity; the latest bounded audit corrects that mapping. Row 760 remains C-open for the WorkspaceImage SQL policy failure after the source-backed Session visibility decision. Row 233 passes; row 232 remains a B child-edit screen failure; rows 719 and 282 are closed.
### Row 282 switched-host initial listing

The physical CSV row 282 is `tests/e2e/initial-continuation-review.spec.ts`, title “zero/all reads past the old page limit; explicit same-filter refresh reruns read effects, reload does not”. Its first failure was at line 249: expected one query, received zero. In workspace mode the initial listing is carried by the POST `/start` request, so the test counter now counts that request only when `XTEA_S12_FORCE_HOST=1`; the read-effect assertions are unchanged. The focused ON case passed 1/1. The containing file passed OFF 5/5 and ON 2/5, with row 282 passing. The three adjacent ON failures are outside this work and reassigned to Area B retained-screen ownership: row 278 at line 72 expected `ReadTimes === "2"` but received `undefined`; row 280 at line 154 could not find `child 1`; row 281 at line 208 could not find `row1 updated`. These cases were not modified.

### Row 562 root XF100 `selectionPrompt`

**Identity and trace.** The physical entry `.orchestration/s12c/browser-classification.csv:562` names `tests/e2e/prompt.spec.ts:471`, “U4 INSERT HTTP POST and GET restore typed keys; direct XF100 filters consume the live 10”. Its original first failure at `:471` was `単票の操作IDを確認してください。`; the current fixture supplies `recordSeedHeaders()` at `:464`, so that is no longer the row's current failure. The test begins at `:365`, starts the XF100 directly at `:531`, and sends `selectionPrompt` for `ITEM.TARGET` at `:533–536`. A fresh forced-ON pre-fix run built successfully and then returned HTTP 422 `このワークスペース実行では使用できない操作です。` from the reply helper at `:497`; its guard log had zero lines.

**Cause and route.** `executionReplySchema` documents `selectionPrompt` in the `ExecutionReply.action` enum (`packages/model/src/execution.ts:429–480`), and the switch-OFF `ApplicationExecution` handler implements the filter prompt flow (`application-execution.ts:11912–12003`). The workspace `selection` adapter did not validate/map that documented action and fell through to `unavailable()` (pre-fix line 656). The borrowed `BorrowedSelectionReply` type and `BorrowedXf000Execution.#selection` consumer also had no prompt variant; accepting it at the adapter alone would have reached `unportedBorrow('list action')`. The generic fix validates the filter and `PROMPT_CALL` target, maps the reply to an internal prompt variant, invokes the target with `promptParameters` under the current borrowed frame, honors `xf100ReturnTo`, maps eligible results through `promptResult`, and re-runs the list with the exchanged filters. No sample IDs, assertions, or switch-OFF runtime path changed.

**Safeguards and checks.** The route still enters through `WorkspaceExecution.reply`, whose replay and current `pending.stepId` checks remain at `application-workspace-execution.ts:1025–1089`; the borrowed list resumes the exact parked owner/wait at `application-execution.ts:4929–4930`, invokes the child with its parent frame, and authorizes the parent after return. No wait settles the owner or creates a separate Session. The current ON/OFF builds passed (`✔ Build complete in 2294ms` / `2021ms`). In the current scoped browser run, row 562 passes both modes; `prompt.spec.ts` is 3/4 ON and 4/4 OFF. Its supplemental `:175` case fails ON at `:337` because the protected-key alert is absent; this is not row 562 and remains unassigned. O01 is 7/17 ON and 17/17 OFF, with rows 406/407 and 408/414 passing. The scoped storage run after the prompt conversion fix passed 245 tests across eight files. The current browser run did not enable the guard recorder. Visual inspection was not performed.

### Rows 754–756 direct-record Evaluator bridge — blocked at the owner port

The physical CSV identity is the three-case loop at `tests/e2e/table-evaluator.spec.ts:403–443`: row 754 is `unique`, row 755 is `foreign-key`, and row 756 is `varchar-length`. The fixture creates a unique index on the Evaluator target and then creates `actual_child` referencing the target primary key at lines 473–476, before the direct-record request. No test assertions or row identities were changed.

The direct-record route borrows once (`application-runtime.ts:5976`) and passes the same owner/view to `directRecordRules` at line 6085. In a temporary admission experiment, only `syncRead.suspendRecordCommit === true` plus XF200 function type was admitted; the trace showed `directRecordEvaluator: true`, `nativeEvaluator: true`, and scope depth 1 before the write, while `TableEvaluators.beginWrite` created the nested depth-2 scope. The native-catch trace in `.scratch/s12e-row754-nativecatch-stack-e2e.log` captured `vmFault:false`, `atomicWriteFaults:true`, a live Evaluator token, and the actual guest exception `cannot read property 'execute' of null` at `<input>:2:104`. The scoped abort completed and returned depth to 1 before the exception propagated to the direct-record caller. This located the first failure in the `BC/BR()` Evaluator write. The constructor's uppercased `RULESTATEMENT_ROWS` did not match the logical ID; temporarily using the existing case-folded logical-ID classifier made construction proceed. Routing the before-rule `INSERT` through the tracked workspace operator returned 1, as captured in `.scratch/s12e-row754-write-policy-trace-e2e.log`. These diagnostic changes were removed from the final tree.

That exposed the actual owner-port blocker: the subsequent generated Evaluator `UPDATE` fails during DML preparation with `not authorized`; the SQL-policy trace records authorizer action `code:23` (`SQLITE_UPDATE`), physical table `app_a8a842f1c19d81092ca290da`, column `ID`, main schema, and no trigger source. This table is the fixture's `EvaluatedRows` target. In `sqlite-workspace-image.ts:259–277`, `#installCounters` excludes both sides of every FK relation from `#checked`; the test's `actual_child` foreign key therefore excludes this target. `#writePolicy` at lines 320–338 permits main writes only for a checked table with no trigger source, so the generated write is denied before the unique-index rejection can map to `-1`. `TableEvaluators.#withView` treats this non-business SQLite policy error as terminal and calls `coordinator.failOwner` at lines 271–283; the scope trace consequently reports `ended`. The focused post-admission row-754 ON run returned HTTP 500 (expected 201), with 0 lines in its focused guard log. The unported Evaluator guard was suppressed only during that temporary admission experiment; it remains in the final code. Rows 755/756 and the containing-file ON/OFF have not been run.

The generated Evaluator target is authorized only while the image view's generated-write scope is active, and the image's `rollback-to` and `release` operations are now issued separately by the coordinator adapter. The unported-scope guard remains in the source; no assertion was changed.

Fresh exact-dependency evidence: the forced-ON row-754 run showed an `xtea_app_versions` divergence at document `RuleStatement`, table `RuleStatement_Rows`, key `["3"]`, token `f5967d88-f17c-4780-857a-eb21e668ec21`. The recorded dependency snapshot had `full=true`, `fullTables=["EvaluatedRows"]`, key predicates for `EvaluatedRows` and `RuleStatement_Rows` rows 1 and 4, a version read for `EvaluatedRows/["7"]`, and local writes for `RuleStatement_Rows` rows 1 and 4; row 3 was not among the key dependencies. Thus the observed conflict came from broad validation, not an overlapping row-3 dependency. The first full-validation trigger was the generated-counter `PRAGMA table_info`; after replacing it with `workspaceColumnExists`, the next trace reached direct-record generated DML, which is now wrapped with its exact key predicate. A later trace reached the reference-key lookup in `validateReferences`, now also tracked by exact target key for main-database tables (external DB references remain fail-closed). The latest fresh row-754 run still returned 409, so another full-dependency trigger remains unverified and no conflict behavior was cleared.

Checks in this continuation: the five containing storage test files passed 160/160 ON and 160/160 OFF after the scope/managed-table fixes, but before the latest generated-write/reference tracking changes; those suites must be rerun. The latest fresh build passed (`✔ Build complete in 1824ms`, 302 files, extraction verified). The latest row-754 Playwright run after reference tracking failed 0/1 at the unchanged HTTP 201 assertion (received 409); the guard recorder had no event file (0 recorded events). `git diff --check` passed. Rows 755/756, affected-consumer reruns, and final `npm run check` remain pending. No commit or push was made; the force-host hook is still local and must be removed before any checkpoint.

At the prior merged checkpoint, the ledger was 38 closed, 24 B, 14 A, and 5 still C (`218, 754–756, U2 760`); the latest physical-row audit below supersedes its row-218 disposition.

Temporary pre-merge experiment checks: build passed (`✓ built in 4.40s`; `✔ Build complete in 2172ms`); direct consumers OFF passed 2 files / 99 tests. Post-merge checks on the merged branch: build passed (`✓ built in 5.22s`; `✔ Build complete in 3359ms`); directly affected consumers OFF passed 5 files / 227 tests; `npm run check` passed with 0 errors and 16 warnings in 1566 files. The full `table-evaluator.spec.ts` ON/OFF runs and rows 755/756 remain pending because the row-754 generated write is blocked at the WorkspaceImage owner port.

### Row 760 prior diagnostic (superseded by the latest focused rerun)

An earlier forced-ON run traced a history INSERT denial: image 4 was created with the injected trigger present; `checkMergeTable` rejected that trigger-bearing history table, `#installCounters` left it out of `#checked`, and `#writePolicy` denied the INSERT before the SQLite trigger could raise `audit unavailable`. A later continuation passed ON/OFF but did not reproduce that denial; the 24d1 merged tip reproduced it again. The current cause and narrow policy restoration are recorded in the latest verification section below.

### Row 719 read-only CONTROL path

The first failure was an absent status at `subdb-apply.spec.ts:99`; the captured start state was failed with `サブDB CONTROL / WebRemoteControls_Variants の実行は未対応です。`. A guard only on the main workspace connection still reached this error because `WorkspaceImage.assertReservationTarget` resolves the base image's physical table before reservation preflight. The final fix applies `assertMainWrite` to the main, base, and local connections before that resolution, and the workspace Session bridge returns a nonterminal `ReadOnlySubDbWrite` as a guest error. This preserves the script's catch and unchanged snapshot assertion. Focused ON passed 1/1; the containing file passed 2/2 ON and 2/2 OFF; direct consumers passed 4 files / 59 tests OFF; no row 719 guard event occurred.

### Row 405 switched Session numbering follow-up

The target browser journey is the runtime start/reply path for `BrowserNumbers_Edit`, with `AUTO_NUMBER` calling `session.getNextNumber()`. The ON run fails after save with the alert above; the latest test project's `data.sqlite3.numbers` contains an empty `events` table. The owner-close recorder reports 0 lines on all three ON attempts and the OFF run. I routed the workspace number adapter through both the borrowed XF000 and RuleExecution Session bridges; the ON failure persisted, so the actual bridge/provider dispatch that produces the no-location alert is not established and row 405 remains open. Do not infer that the reservation callback ran from the sidecar's existence alone.

Fresh focused evidence for this continuation: `application-execution.test.ts` plus `application-rule-execution.test.ts` passed OFF (2 files / 26 tests); the workspace-number port test passed 1/1 and its remaining cases passed 31/31. The final `npm run build` passed (`✓ built in 3.97s`, `✔ Build complete in 1913ms`). `numbering.spec.ts` passed OFF (1/1) and failed ON in three runs (0/1 each, at line 95); the three ON guard logs and OFF guard log each had 0 lines. The final `npm run check` passed (exit 0: all 1632 files formatted; 0 errors, 15 warnings in 1566 files). The WorkspaceExecution option type now includes the existing `independentOperators` and `nativeFunctionCloseObserver` properties passed by its callers. The local `XTEA_S12_FORCE_HOST` override was removed after testing; initial WIP commit `a60a4b46` was pushed to `origin/devin/s12e-flip`.

## Checkpoint inventory, ownership, and browser targets

At checkpoint entry, `devin/s12e-flip` tracked an existing `origin/devin/s12e-flip` at `ae7b5255d63d792c93bdb39ffc4d1f3be7530de0` (`fix: handle read-only workspace CONTROL writes`); local and remote tips matched. The requested base `origin/task/s12b-compose` is `b35ea779dc2aa3fdd29a459c11efab215a6addba`. No force override is in the checkpoint.

Coverage reconciliation at the `7da5e319` checkpoint: the CSV contains 766 data rows (517 Flip, 10 U2, one W7). The assigned Area C set is 73 Flip candidates plus U2 `449, 716, 719, 720, 721, 759, 760, 761` (81 total); W7 row 12 is excluded. The 73 Flip candidates were covered by the earlier 18-row run and the subsequent 55-row discovery run. T1's summary names 46 unobserved Flip rows, while accessible row lists identify 44: `367–374, 668–671, 675–690, 693–695, 697–699, 702, 709–711, 715, 752–756`; the referenced raw `.orchestration/s12d-t1-flip/` artifacts are absent, so the two-row difference remains unresolved, not guessed. At that checkpoint dispositions were 38 closed, 5 still C (`218, 754–756, U2 760`), 14 A (`367–373, 675, 678, 681, 684, 686, 688, 690`), and 24 B (`151, 155, 232, 409–413, 415–419, 554–555, 676, 679, 682, 693–695, 698–699, 752`). The 55 discovery rows were 22 closed, 3 C (`754–756`), 7 A, and 23 B. Supplemental row 234 remains outside the denominator.

The own-row dispositions: U2 449, 716, 719–721, 759, and 761 are closed; U2 760 remains C-open for the WorkspaceImage SQL-policy failure after the source-backed Session visibility decision; Flip 232 remains B-owned at the concurrent-child conflict screen; Flip 405 and 562 are closed. Row 760 follows the original Driver: `Session.java:695–704, 3759–3772` and `XFTableOperator.java:669–696` show a separate auto-commit Session connection, so Session SQL must not see an owner's uncommitted row. The source is pinned at commit `6c077773b74c6d7dbcc253835cf8d347e4ffb1ef`.

Exact browser targets (physical CSV row @ test-start line):

| Playwright file | Assigned physical CSV rows @ test-start lines |
| --- | --- |
| `tests/e2e/application-apply.spec.ts` | 6@589 |
| `tests/e2e/concurrency-recovery.spec.ts` | 151@41, 152@41, 155@41 |
| `tests/e2e/filter-history.spec.ts` | 218@9 (CSV failure at54; current ON failure at65), 219@99 (CSV failure at210; logout at429) |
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
| `tests/e2e/table-operator-reads.spec.ts` | U2 759@209, U2 760@322 (CSV failure at404; current audit-fault assertion at522) |
| `tests/e2e/table-operator-write.spec.ts` | U2 761@46 |

Scope note: row 405 is closed by generic Session-number reservation/mirroring through storage and `ProjectStore` Session/SQL-context adapters; this is within C's assigned routing/startup regions and is not sample-specific. The public switch remains off. The temporary force-host override and source trace instrumentation were removed before the checkpoint; neither is in the final tree. The earlier merged-input ON guard log had three ordinary C hits at rows 754–756 (`Owner close: unported bridge: Evaluator`); the later focused row-754 temporary-admission trace had 0 guard hits for that variant. The final direct-record code retains the guard and does not include that admission experiment. B's three retained-CHECK-child hits are inherited report-transaction evidence. Browser checks were shell Playwright runs; no visual UI inspection was performed.

### Retained XF200 reservation and borrowed Session-number follow-up

Pre-edit evidence at `c001ff1f`: a root XF000 opening a plain XF200 form with no automatic-number fields completed and persisted row `B` with the workspace switch OFF. With the switch ON, the same save remained at the record dialog with `データベースに適用されていないテーブルです: ` and did not persist the row. `RecordInvocation.write` supplied `reserveNumbers` unconditionally; `generatedInsertValues` called it, and the XF200 workspace reservation path asserted a NumberingTable even with an empty automatic-target list. The fix supplies that callback only when a non-virtual `autoNumberId` field exists.

The borrowed XF000 list guest rule `session.getNextNumber('PLAIN'); session.setNextNumber('PLAIN',42);` returned `LIST.RETURN_CODE === '99'` and invoked neither registered callback before the allowlist change. The source gate checks `borrowedRuleSessionMethods` before the callback branches. The retained XF200 test uses a real NumberingTable control row and create-phase guest script setting 43 then calling get; with the method names absent, the workspace-ON run did not reach the retained record dialog. After the allowlist and selection-callback wiring changes, OFF and ON complete and the seeded current value reaches 44 (set to 43, then consumed by get). The earlier review no longer listing `_0002` is not treated as evidence of resolution; the concrete pre-fix guest-boundary failure confirms it.

| Check | Result |
| --- | --- |
| Focused plain XF200 create regression | 1 passed; test exercises switch OFF and ON, and the row persists in both. |
| Scoped storage tests after the prompt conversion fix | 8 files, 245 tests passed. |
| Build with force-host test hook (ON browser run) | `✔ Build complete in 2294ms`. |
| Build after removing force-host hook (OFF browser run) | `✔ Build complete in 2021ms`. |
| O01 Playwright, `--workers=1` | ON 7/17 passed; OFF 17/17 passed. Rows 406/407 and 408/414 pass ON; remaining ON failures are rows 409–413 and 415–419 at the first failures above. |
| Prompt Playwright, `--workers=1` | ON 3/4 passed; OFF 4/4 passed. Row 562 passes in both modes; supplemental `prompt.spec.ts:175` fails only ON at the protected-key alert assertion `:337`. |
| Guard recorder for these full-file runs | Not enabled for the current ON/OFF Playwright commands; this run adds no guard-hit count. |
### Latest bounded audit: physical rows 218/219 and U2 760

This section supersedes earlier row-218 logout mappings and the `7da5e319`/`2d795548` ledger counts. Physical CSV rows were re-read from `.orchestration/s12c/browser-classification.csv` before updating ownership.

| Physical row | Current identity and result | Disposition |
| --- | --- | --- |
| 218 | `filter-history.spec.ts` test starting at line 9 (`normal filter defaults...`), not the R26 logout test. Its old CSV line-54 failure (`record attempt` missing) is already fixed by `recordSeedHeaders()` at current line 52. In the fresh ON containing-file run, setup and initial list assertions pass; the first current failure is line 65: the second tab expects `処理の実行・入力待ち`, but its alert remains `有効版を確認しています。有効版を再確認編集へ戻る`. The alert is `ApplicationRunner`'s `identityCheck === 'checking'` state (`ApplicationRunner.tsx:79–88, 285–316`), reached while the first tab retains its list. | Reassigned from C to B as a concrete retained-screen boundary; no B implementation changed. |
| 219 | R26 owner/logout test at `filter-history.spec.ts:99`; CSV failure location 210 is in its earlier direct seed, now using record-attempt headers. A fresh ON trace showed `/api/auth/session` 200, `authenticated:true`, `role:'owner'`, and an owner logout lifetime; the raw `/api/auth/logout` request then returned 401 `{"error":"認証セッションが変更されました。"}` because the test omitted `x-xtea-owner-logout-lifetime`. The workspace logout route requires that header (`auth.ts:616–620`); `/api/auth/session` supplies it and the web client sends it (`App.tsx:73–79, 149–157`). | Test-only setup corrected to retrieve the session lifetime and conditionally send the header. The existing logout-200 and stale-cookie assertions are unchanged. This is physical row 219, not row 218, and is not counted as a row-218 closure. |
| U2 760 | `table-operator-reads.spec.ts` test starting at line 322; the original CSV failure was at line 404. Fresh focused test passes ON 1/1 and OFF 1/1, including source-backed Session visibility/receipt and the unchanged injected audit-fault assertion. | Closed; prior ON `not authorized` failure did not reproduce. |

For row 760, the earlier `WorkspaceImage` trace recorded a history INSERT denied before `broken_audit` at `table-operator-reads.spec.ts:516–517`; see the prior diagnostic above. The same selected test now passes ON and OFF without a WorkspaceImage policy change. That earlier diagnosis remains evidence for its run, but is not the current result; why it was not reproduced remains unknown.

**Current 81-row ledger:** 39 closed, 25 reassigned to B, 14 to A, and 3 still C (Flip `754–756`). The B set is `151, 155, 218, 232, 409–413, 415–419, 554–555, 676, 679, 682, 693–695, 698–699, 752`; each is a concrete retained-screen/report boundary. The A set remains `367–373, 675, 678, 681, 684, 686, 688, 690`. The 55-row discovery subset is unchanged at 22 closed, 7 A, 23 B, and 3 C (`754–756`); row 218 is in the earlier 18-row subset, not the 55-row subset. Rows 754–756 still require a supported generated-write port for the direct XF200 owner/nested scope. No rows 754–756 were changed.

### Incoming remote commit audit

At the original sync audit, `origin/devin/s12e-flip` had advanced from `ae7b5255` to remote tip `7da5e31955910a0d7e92e4caaccda5a4fe721ddd`; the merge result `2d795548c15476b7588ee66550e0d8b4d8fbb849` was already both local and remote at this bounded step's entry. All six incoming commits below were authored and committed by Devin AI `<158243242+devin-ai-integration[bot]@users.noreply.github.com>`.

| Full hash | Subject | Changed inputs and scoped evidence |
| --- | --- | --- |
| `1b278f8a3edc9662ffcbbacde7109fa0c06f9f02` | `fix: skip empty retained XF200 numbering reservation` | `application-runtime.ts`: skip an unused reservation when there are no automatic-number targets. Rows 406/407 pass in the scoped O01 ON/OFF run (ON 7/17 total; OFF 17/17). |
| `4d28b4083db7677352eb6ff0ffc1fbd0258f12fc` | `fix: expose Session numbering to borrowed rules` | `application-execution.ts`, `application-rule-execution.ts`, and tests `application-borrowed-main-list.test.ts`, `application-call-lifetime.test.ts`; the recorded scoped storage run passed 8 files / 245 tests. |
| `6df173200237d2cd41f8c6873f7d04456ae2d6f3` | `merge: route workspace XF100 selection prompts` | Merge of the XF100 prompt route (`application-execution.ts`, `application-workspace-execution.ts`) and the row-562 fix; row 562 passes focused ON 1/1 and in `prompt.spec.ts` (3/4 ON, 4/4 OFF; the unrelated supplemental test accounts for the ON failure). |
| `e6dcdcef8e2b2351852fc294bee4d40adbea2c72` | `merge: preserve remote evaluator record` | Documentation-only merge resolution; no product input changed. `git show --cc --stat` reports only `docs/tasks/S12e-flip.md`. |
| `26bad19f37af18a221e7b4ff6a9743f5c8ca19e5` | `fix: keep workspace list on invalid prompt result` | `application-execution.ts` plus `application-prompt-exchange.test.ts`; the workspace-enabled invalid-result case is included in the recorded 8-file / 245-test storage run. |
| `7da5e31955910a0d7e92e4caaccda5a4fe721ddd` | `docs: record final scoped S12e checks` | Documentation-only; no product input changed. |

The ledger comparison is against local `faba0ea5`: it already counted row 562 closed. The only newly closed assigned rows in the incoming six-commit delta are 406 and 407; they are covered by the O01 ON/OFF result above. The post-merge scoped raw logs record the seven-file audit (ON 25 passed / 26 failed, OFF 51 passed) at `.scratch/s12e-final-merged-on-e2e.log` and `.scratch/s12e-final-merged-off-e2e.log`, direct consumers OFF at 5 files / 140 tests in `.scratch/s12e-final-merged-off-consumers.log`, and merged ON/OFF builds plus check in the corresponding `.scratch/s12e-final-merged-*-build.log` and `.scratch/s12e-final-check.log`. The earlier merge outputs named conflicts only in `docs/tasks/S12e-flip.md`; no product-code conflict was reported. `6df17320` brings the prompt route from its second parent, while `e6dcdcef` is docs-only. No substantive product conflict was silently resolved.

The force-host switch was implemented only as a temporary local test hook in `apps/server/src/start.ts` and removed before this record update; it is absent from the final source. The row-218/219 ON/OFF runs above used that temporary host opt-in. No visual UI inspection was performed.

| Check in this bounded step | Result |
| --- | --- |
| Physical row 219 logout, focused ON after the test setup correction | 1/1 passed; the pre-fix ON reproduction returned 401 with `認証セッションが変更されました。` despite a valid owner session. |
| `filter-history.spec.ts` containing file | ON 2/3 (physical row 218 fails at line 65; rows 219 and the third test pass); OFF 3/3. The second tab's actual alert was `有効版を確認しています。有効版を再確認編集へ戻る`, not the expected busy-screen message. |
| U2 row 760, focused test | Earlier ON run failed at the audit assertion; current clean focused rerun passed 1/1 ON and 1/1 OFF. The previous failure did not reproduce. |
| Clean-source `npm run build` after removing the force-host hook | `✓ built in 3.67s`; `✔ Build complete in 1793ms`; exit 0. Raw log: `.scratch/s12e-row218-760-clean-build.log`. |
| Pre-merge `npm run check` (before the three later remote prompt commits) | `pass: All 1632 files are correctly formatted`; `Found 0 errors and 16 warnings in 1566 files`; exit 0. |
| Pre-merge `git diff --check` | Exit 0; no output. |

### Prompt conversion boundary and recorder follow-up

At matching baseline `7da5e319`, the workspace prompt conversion catch logged the nonscalar `CODE` error and continued the list without unwinding child SQL. The boundary reproduction had the prompt child call a nested XF000 writer that inserted `CHILD`, then return `CODE: { candidate: 'invalid' }`. After conversion rejection, a fresh parent-list query for `CHILD` returned one row (`expected ... length 0 but got 1`), showing that successful child return left SQL pending in the parent owner's transaction. The successful borrow return goes through `#returnBorrow`/`coordinator.retire`, which returns the borrow without settling that transaction; the normal XF100 selection close calls `#commit` for a non-99 return code.

The fix scopes the existing borrowed prompt invocation with the coordinator SAVEPOINT boundary. Conversion rejection aborts that scope and retains the submitted unsent filters as `filterDraft`; successful conversion and routed close finish the scope. Boundary tests cover a pending child write removed by rejection, a pending parent `PARENT` write still visible afterward, and a child `instance.commit()` receipt (`commits > 0`) with `CHILD` still visible after conversion rejection. The operation still uses one borrow; the catch does not synthesize a dispatch, receipt, or parent map.

The switch-OFF counterpart in `ScriptExecution` saves `selectionFilterDraft`, opens `boundary()` before the prompt invocation, and calls `endBoundary(attempt, true)` on conversion failure. The existing `application-prompt.test.ts` mapping-error case verifies the retained draft, offered page, and parent VM; that focused OFF case passed. The pinned Java Driver source was not present in this checkout, so no direct upstream Java citation is claimed; the OFF implementation and its regression are the checked compatibility baseline.

Fresh ON validation used the matching build (`✔ Build complete in 2022ms`) and the owner-close recorder preload for the O01/prompt files with `--workers=1`: **21 cases, 10 passed, 11 failed, 0 guard events**. The recorder subscribed and the Playwright web-server inherited the exported variables; no event file was created. O01 was 7/17 ON and prompt was 3/4 ON. The failures remain the previously recorded retained XF110/XF310/backup/restore assertions and the separate protected-key prompt assertion; no assertion was weakened. OFF 21/21 and the prior 245 storage-test evidence remain valid and were not repeated. The focused storage boundary file passed 11 tests; `application-filter-prompt.test.ts` passed 17 tests and the OFF mapping-error case passed 1 test.

This prompt-conversion note was recorded against the `2d795548` checkpoint and inherited its then-current **38 closed, 24 B, 14 A, 5 C** ledger. Its row-218/logout attribution is superseded by the physical CSV audit above. The current 81-row ledger is **38 closed, 25 B, 14 A, 4 C**; rows 754–756 still have the direct-record Evaluator / WorkspaceImage policy dependency documented earlier, and U2 row 760 still has the trigger-policy dependency above.

Follow-up review found that the c840 reset was too broad: the same successful-search reset ran during an automatic detail-return relist. The regression exercises an invalid prompt draft, selects its row, opens the XF300 detail, edits and saves the header through its XF200 function, then returns to the list. Before the fix, the saved title was present after the automatic refresh, but the focused test failed with `AssertionError: expected undefined to deeply equal { '0': '2026', '1': 'unsent draft' }`. This verifies that the saved-record route returned through the XF100 detail child and executed the relist, rather than inferring reachability from source alone.

`BorrowedXf000Execution.#selection` has four `search` callers: initial listing, successful prompt mapping, explicit `selectionQuery`, and the automatic detail-return refresh for child return codes 10/20/30. The reset is now opt-in from only the explicit `selectionQuery` caller and still occurs only after a successful non-continuation read. Initial listing and detail-return searches preserve the rejected draft; successful prompt mapping continues to clear it in its existing mapping path. The regression verifies the draft survives the actual XF200 save/automatic relist, then a successful explicit query for `A` updates `lastQuery` and clears it. `application-prompt-exchange.test.ts` passed 12/12 and `application-execution.test.ts` passed 14/14. The current 81-row ledger remains 38 closed, 25 B, 14 A, and 4 C; the 55-row discovery subset remains 22 closed, 7 A, 23 B, and 3 C.

The PR #4 `git_pr_checks` snapshot for c840f864 returned 0 passed, 0 failed, 0 pending, and 0 skipped: no actual CI jobs or logs were available. Optional Devin Review was not awaited.

### Saved-record continuation consumer impact

| Changed behavior | Direct consumer and caller | Focused regression |
| --- | --- | --- |
| The borrowed XF100 detail-return refresh keeps its last submitted query, partial page, and rejected filter draft distinct. | `ScriptLauncher.tsx` passes `selection.lastQuery` and `selection.filterDraft` to `FunctionPrompt`; `loadSelection` forwards its query to the retained selection reply. | `application-prompt-exchange.test.ts` saves a row, verifies the partial page and draft, rejects a draft-filter continuation, then accepts the same cursor with the submitted filters. |
| Continue Reading and Read All in workspace selection use the query represented by the current page, not the unsent filter draft shown in the remounted prompt. | `ApplicationWorkspaceExecution` marks workspace selection dialogs; `ScriptLauncher.tsx` forwards the opt-in to `FunctionPrompt.tsx`, which builds both continuation requests. Legacy `ScriptExecution` leaves the opt-in unset. | `FunctionPrompt.test.tsx` covers both workspace controls, the unset legacy-style default, and a successful filter search followed by a remount with the latest `initialQuery`; the storage regression verifies the workspace dialog flag, accepted continuation cursor, and `lastQuery` update. |

The saved-record path is reachable with `InitialReadCount='1'` and two rows. The boundary regression now performs an invalid prompt, XF300 detail, XF200 save, and automatic relist; after relist, `lastQuery` still has only the submitted tenant filter, the partial page remains, and the rejected prompt draft is separate. A continuation carrying that draft leaves row A, `lastQuery`, and `hasMore` unchanged; the same cursor with the submitted filters returns row B while preserving the visible draft. Before the UI fix, both new `FunctionPrompt.test.tsx` cases failed with `expected '{"0":"2026","1":"unsent draft"}' to be '{"0":"2026","1":"A"}'`, showing Continue Reading and Read All sent the draft. The storage guard continues to enforce query-key equality.

The fix is opt-in only for `ApplicationWorkspaceExecution` selection dialogs. `ScriptLauncher` forwards `continuationUsesSubmittedFilters`; the legacy `ScriptExecution` listing does not set it, so the component retains its prior draft-based payload when the switch-OFF route is used. The component regression covers this unset default. After the fix, `FunctionPrompt.test.tsx` plus `FunctionPrompt-pagination.test.tsx` passed 18/18, the record-save boundary regression passed 1/1, and `npm run build` completed in 2053ms. No task-row disposition changed; the latest ledger remains 38 closed, 25 B, 14 A, and 4 C (55-row discovery subset: 22 closed, 23 B, 7 A, 3 C). Rows 754–756 still require a supported generated-write port for direct XF200 owner/nested scope, and U2 row 760 still requires a WorkspaceImage audit-fault seam.

### Later remote prompt-exchange commits

While this bounded audit was in progress, `origin/devin/s12e-flip` advanced from `2d795548c15476b7588ee66550e0d8b4d8fbb849` to `c840f864e0d503d082ca6be2085f61ea685bed25`. These commits were all authored and committed by Devin AI `<158243242+devin-ai-integration[bot]@users.noreply.github.com>`:

| Full hash | Subject | Changed inputs and scoped evidence |
| --- | --- | --- |
| `bf1de1419ad623019e2f3e963e7b56d31f69a4c3` | `fix(storage): roll back rejected borrowed prompts` | `application-execution.ts`, `application-workspace-execution.ts`, and `application-prompt-exchange.test.ts`; adds a nested prompt cancellation boundary and rollback/receipt cases. Fresh post-merge focused run includes these cases. |
| `376c3e145ebd1c17d1212f810b7ea7f37f158e03` | `docs: record prompt rollback and guard evidence` | Documentation only. |
| `c840f864e0d503d082ca6be2085f61ea685bed25` | `fix(storage): reset borrowed prompt draft after search` | Adds `filterDraft` reset after a successful non-continuation search and a regression in `application-prompt-exchange.test.ts`. The fresh post-merge focused run verifies this behavior. |

These three commits add no new CSV row closure; row 562 was already closed at the local `2d795548` base. The merge reported one content conflict in `docs/tasks/S12e-flip.md`; the three product/test files merged without conflict, and the conflict resolution retained both the physical-row audit here and the prompt-conversion evidence above while correcting stale row-218 ledger text. No product-code conflict was silently resolved.

Fresh validation of the merged prompt inputs: `application-prompt-exchange.test.ts`, `application-filter-prompt.test.ts`, and `application-prompt.test.ts` passed **3 files / 30 tests** (`.scratch/s12e-merged-prompt-tests.log`); the merged-source build passed (`✓ built in 4.05s`, `✔ Build complete in 1968ms`, `.scratch/s12e-merged-prompt-build.log`). The remote record's prior ON/OFF browser evidence remains inherited: prompt file 3/4 ON and 4/4 OFF (with row 562 passing); it was not rerun after the later search-draft reset. No new E2E failure is inferred from that inherited run. The current 81-row ledger remains 38 closed, 25 B, 14 A, and 4 C.

Earlier merged-tree `npm run check` before this final prompt verification: `pass: All 1632 files are correctly formatted`; `Found 0 errors and 16 warnings in 1566 files`; exit 0. `git diff --cached --check` also exited 0.

### Final user-requested prompt.spec.ts verification

For this local-only run, `apps/server/src/app.ts:createApp` temporarily used the exact force hook `if (process.env.XTEA_S12_FORCE_HOST === '1' && !store.sessionWorkspaceRootsEnabled) store.enableSessionWorkspaceRoots();`; `start.ts` was not changed. The hook was removed before the final check and push. After build, `prompt.spec.ts --workers=1` ran with the absolute `owner-close-guard-recorder.mjs` preload and separate ON/OFF `XTEA_S12_GUARD_LOG` files.

| Run | Result |
| --- | --- |
| Prompt ON | 3/4 passed. Row-562/U4 case at line 365 passed. The known supplemental definition-driven case at line 175 still fails at line 338: expected `変更できないキー項目` alert was not found. |
| Prompt OFF | 4/4 passed, including row 562. |
| Owner-close guard recorder | 0 events ON; 0 events OFF. The recorder was loaded by absolute `NODE_OPTIONS=--import=file:///.../tests/fixtures/owner-close-guard-recorder.mjs`; each run used a separate log. |
| Build before these runs | `✓ built in 3.64s`; `✔ Build complete in 1765ms`; exit 0. |

The filter-history evidence remains ON 2/3 and OFF 3/3 (physical row 218 is the known B-screen failure; the physical row-219 logout test passes after its setup fix). At that earlier prompt-only verification, U2 row 760 was still recorded as ON-failing and OFF 1/1; this continuation reran it cleanly and passed 1/1 ON and OFF. The prompt verification added no guard events.

Final `npm run check` after removing the temporary `createApp` override: `pass: All 1632 files are correctly formatted`; `Found 0 errors and 16 warnings in 1566 files`; exit 0. The override, recorder preload, and any diagnostic trace are absent from the final product diff.
## Coordinator reconciliation: `origin/devin/s12e-reports`
### Saved-record continuation latest-query follow-up

The successful explicit-search path is grounded across the UI and retained workspace execution. `FunctionPrompt` submits the current filter key on Search/Re-search. `ScriptLauncher.loadSelection` posts that query as `action: 'selectionQuery'`, receives the next execution state, and calls `receive(next)`; its renderer keys `FunctionPrompt` by the returned `pending.stepId` and supplies `selection.lastQuery` as `initialQuery`. In `BorrowedXf000Execution.search`, a successful explicit non-continuation query stores `lastQuery = requested` and clears the rejected draft. The focused storage regression asserts the new `lastQuery.filters` after that successful query. The component regression then remounts with those latest filters and verifies that both Continue Reading and Read All submit them, rather than the first query's filters.

Focused validation on the current source: `FunctionPrompt.test.tsx` passed 16/16 after the remount case was added. The other three containing/direct-consumer files (`FunctionPrompt-pagination.test.tsx`, `application-prompt-exchange.test.tsx`, and legacy `application-execution.test.ts`) passed 44 tests in the scoped run. `npx tsc --noEmit` passed after the test was added. The existing matching product build passed (`✔ Build complete in 2053ms`); no production source changed after that build. The two selected browser cases (`direct read blocks retain one VM and globally sort evaluated rows`, exercising Continue Reading, and `imported default-all filters fill accepted-row pages, next/back retain them and read-all completes the set`, exercising Read All) passed ON 2/2 and OFF 2/2 with `--workers=1`. These two focused browser runs did not load the owner-close guard recorder and therefore add no new guard measurement. No full suite or gate was run; no visual screenshot was taken.

The focused continuation work does not change row dispositions. The checked-out ledger remains 38 closed, 25 B, 14 A, and 4 C; the 55-row discovery subset remains 22 closed, 23 B, 7 A, and 3 C. The open C rows recorded in the current source are 754–756 (direct XF200 owner/nested generated-write port) and U2 760 (WorkspaceImage audit-fault seam). The historical thread also contains a 38-closed/38-reassigned/5-C count; this differs from the current per-row task record and is not substituted for it.

### Reconciliation change → consumer → test

| Change | Consumer / invariant | Test |
| --- | --- | --- |
| Resolve the six numbering/reservation conflicts to one `numberingTarget` path and one Session reservation implementation. Keep `getNextNumber` and `setNextNumber` registrations, the single `independentOperators` route, journal recovery/reconciliation, and sequence-bounded image mirroring. | `application-numbering.ts:numberingTarget` serves automatic and Session numbering; `ApplicationSessionWorkspaces`, `WorkspaceExecution`, `index.ts`, `SqliteSessionWorkspacePort.#sessionNumber`, `numbering-journal.ts`, and `WorkspaceImage.mirrorReservation` use the shared route. No parallel per-area target or reservation path remains. | `sqlite-session-workspace.test.ts` 37/37, including F9/F11, Session number and nested system-variant reservations; `application-numbering.test.ts` 48/48; `application-frame-transactions.test.ts` 171/171. Row 722 in `system-variants.spec.ts` passed ON and OFF, 1/1 each. |
| Keep active retained-CHECK numbering local: when `hasNumberingPreview(view)` is true, call `getNextNumber(view, document, id)` directly rather than `sessionApi(view)`, which is bound to the independent Session-number callback. | `BorrowedXf000Execution.#frame` lets CHECK and child XF000 read/update the provisional preview only; no durable reservation is emitted until the actual save. The no-preview workspace route still uses the independent reservation callback. | `application-aggregate-numbering-delete.test.ts` retained CHECK preview case: initially failed with one extra journal event at line 1491; after the routing fix, focused enabled-workspace test passed 1/1 and the full file passed 182/182. No assertion was changed. `application-report-transactions.test.ts` passed 165/165. |

The authoritative 81-row inventory above is unchanged: 38 closed, 39 reassigned, four Area C rows still open (Flip 754–756 and U2 760). The supplemental project-backup browser selection below does not change those dispositions.

### Dependency restoration and verification

The single blueprint maintenance install (`npm install --no-save --package-lock=false`) had left semver-newer package trees under `node_modules`. I inspected `tools/distribution.mjs`, the repo maintenance guidance, `package-lock.json`, and `docs/distribution/materials.json`; restored d3-color 3.1.0 and the 11 mismatched d3 packages, React/React DOM, and semver only after each tarball's SHA-512 matched the lock integrity and its extracted tree matched the reviewed catalog. A fresh scan checked 45 reviewed trees with zero mismatches; the only absent entry was optional/external `node_modules/@img/sharp-win32-x64`. The validator, lockfile, and reviewed catalog were not weakened or edited. No further dependency install was run.

| Verification step | Result |
| --- | --- |
| Targeted retained-CHECK preview, workspace roots enabled in the fixture | 1 passed, 181 skipped. |
| Containing/consumer unit files | `sqlite-session-workspace.test.ts` 37; `application-aggregate-numbering-delete.test.ts` 182; `application-report-transactions.test.ts` 165; `application-frame-transactions.test.ts` 171; `application-numbering.test.ts` 48; `project-backup.test.ts` plus `project-backup-review.test.ts` 86. **689 tests passed across 7 files.** These are focused files, not the full unit suite. |
| Switch-OFF direct consumers | `application-numbering.test.ts` and the two project-backup unit files: 134 passed. |
| Remaining switch-OFF containing files | `sqlite-session-workspace.test.ts`, `application-aggregate-numbering-delete.test.ts`, `application-report-transactions.test.ts`, and `application-frame-transactions.test.ts`: 555/555 passed in this continuation. Combined with the earlier 134 OFF tests, all same seven files now passed in both modes: 689 ON / 689 OFF. |
| `npm run build` before focused browser runs (local-only host-force hook present) | `✓ built in 3.81s`; `✔ Build complete in 1843ms`; extraction verified. |
| Row 722 browser, ON / OFF | `tests/e2e/system-variants.spec.ts` passed 1/1 ON and 1/1 OFF. Recorder: 0 events in both runs. |
| Project-backup/independent-numbering browser, ON / OFF | `tests/e2e/project-backup.spec.ts` focused case failed in both modes before backup assertions, at line 300: Playwright's click on the backup button timed out after 30s while the button detached. Trace showed the page/API requests returned 200; the cause is not established. The same browser case is not repaired here. Recorder: 0 events in both runs. |
| Clean build after removing the local-only host-force hook | `✓ built in 3.68s`; `✔ Build complete in 1789ms`; extraction verified. |
| `npm run check` | The first post-merge run found formatting in `sqlite-session-workspace.ts`; after formatting that file, the final run passed: `pass: All 1632 files are correctly formatted`; `Found 0 errors and 17 warnings in 1566 files`; exit 0. |

The first post-restoration consumer selection exposed the journal-event regression above; the code now routes preview reads through the current view and all subsequent unit consumers pass. The browser backup failure was reproduced with the switch both forced ON and unset, so it is not evidence of an ON/OFF difference; it remains a separate UI-navigation blocker. The guard recorder was not loaded for the unit runs, so no unit guard-hit count is claimed. The force hook was removed from `apps/server/src/app.ts` before the clean build and is absent from the worktree diff.
### Continuation verification on `bc57d202`

The installed dependency tree initially failed the build provenance check with `Stale installed package hash: node_modules/d3-color`. After confirming the lockfile was unchanged, one `npm ci` restored the lockfile-pinned tree; the missing Playwright Chromium executable was installed with `npx playwright install chromium`. No dependency manifest was edited.

| Step | Check | Result |
| --- | --- | --- |
| 1. Focused failures, ON | `header-detail.spec.ts` row 232, the three generated Evaluator rejection cases, and `table-operator-reads.spec.ts` row 760; Playwright `--workers=1` | 0/5 passed. Row 232's unchanged first failure remains `header-detail.spec.ts:92` (`別の画面` expected, `Not committed; pending work retained.` received); an isolated rerun confirmed 0 guard events. Rows 754–756 each fail with HTTP 500 at `table-evaluator.spec.ts:484` and account for the three `Owner close: unported bridge: Evaluator` guard events. Row 760 reaches the unchanged audit fault assertion at `table-operator-reads.spec.ts:522` (`audit unavailable` expected, `not authorized` received). |
| 2. Containing files, ON | `header-detail.spec.ts`, `table-evaluator.spec.ts`, `table-operator-reads.spec.ts`, `--workers=1` | 9/17 passed: header-detail 1/3, table-evaluator 5/10, table-operator-reads 3/4. The eight failures match the existing B/C dispositions; no row was newly closed or reassigned. Guard recorder: 3 events, all from generated Evaluator rows 754–756. |
| 2. Containing files, OFF | Same three files, `XTEA_S12_FORCE_HOST` unset, `--workers=1` | 17/17 passed; 0 guard events. |
| 3. Direct consumers, OFF | `npx vitest run packages/storage/src/application-numbering.test.ts packages/storage/src/sqlite-session-workspace.test.ts packages/storage/src/application-execution.test.ts packages/storage/src/application-rule-execution.test.ts packages/storage/src/application-table-operator.test.ts` | 5 files / 140 tests passed. |
| Browser build | `npm run build` with the local force-host hook | `✔ Build complete in 1813ms`; exit 0. Playwright Chromium was available after installing the matching browser. |

The 81-row ledger remains 38 closed, 25 reassigned to B, 14 to A, and 4 C-open (`754–756`, U2 `760`); the 55-row discovery subset remains 22 closed, 23 B, 7 A, and 3 C-open (`754–756`). The focused and containing-file runs reproduced the recorded first failures and did not change row ownership. After removing the local hook, final `npm run check` passed: `pass: All 1632 files are correctly formatted`; `Found 0 errors and 16 warnings in 1566 files`; exit 0.

Saved-record continuation follow-up final `npm run check`: all 1632 files formatted; 0 errors and 16 warnings in 1566 files; exit 0. `git diff --check` passed.

### Combined remote continuation verification before push

The fetched continuation adds `continuationUsesSubmittedFilters` from `WorkspaceExecution` through `ScriptLauncher` to `FunctionPrompt`: Continue Reading and Read All use the last submitted query while retaining the visible unsent filter draft.

| Change | Consumer / invariant | Test |
| --- | --- | --- |
| Carry the last submitted filters through saved-record continuation actions. | `WorkspaceExecution` → `ScriptLauncher` → `FunctionPrompt`; drafts remain visible, while continuation uses `lastQuery.filters`. | Four scoped files (`FunctionPrompt.test.tsx`, `FunctionPrompt-pagination.test.tsx`, `application-prompt-exchange.test.ts`, `application-execution.test.ts`): 46/46 passed after fixing local duplicate-React resolution. The first run failed 20 tests because root and `apps/web/node_modules` resolved separate React/React DOM 19.3.0 copies; removing the redundant ignored nested copies made both resolve to the root instances. No tracked dependency file changed. |
| Exercise continuation and pagination consumers before runtime projection was fixed. | `FunctionPrompt` retained-screen pagination and direct-read continuation. | `direct read blocks retain one VM and globally sort evaluated rows` passed 1/1 ON and 1/1 OFF; recorder 0 in both. `imported default-all filters fill accepted-row pages, next/back retain them and read-all completes the set` passed 1/1 OFF, but failed twice ON at line 110 after Next showed row 76: Previous remained disabled, and the failure DOM showed 100 loaded / 149 scanned, range `1–100`, and disabled Previous. Recorder 0 in all attempts. No assertion was changed. |

The enabled switch is the reachable route in this E2E: the host force hook enables it, storage constructs `WorkspaceExecution`, its generic `selection` callback sets `continuationUsesSubmittedFilters: true`, `RuntimePresentationService.snapshot` projects the active execution through `runtimeExecutionPresentation`, and the runtime presentation GET returns the projection read by `RuntimeApplicationRunner`. The previous selection Zod schema omitted this optional field, so it stripped it before `ScriptLauncher` could pass it to `FunctionPrompt`; the merged `41217b19` adds it and its projection regression verifies JSON preserves the boolean. I checked whether the E2E needed a post-save relist; it does not, but the flag is set in the generic selection callback, so that does not make the projection path unreachable. However, the same default-all Previous-button failure persisted after the schema fix. The projection loss is therefore verified as a real continuation-state bug, but it is not confirmed as the cause of the remaining pagination failure.

| Post-projection check | Consumer / invariant | Result |
| --- | --- | --- |
| Runtime response projection | `runtimeExecutionPresentation` schema and presentation endpoint. | `runtime-execution-projection.test.ts` plus `runtime-presentation-endpoints.test.ts`: 32/32 passed on the merged tree. The post-fix build with the local force hook passed (`✔ Build complete in 2104ms`, extraction verified, 302 files). |
| Retest selected browser consumers, ON / OFF | `FunctionPrompt` direct read and default-all pagination, `--workers=1`. | ON: direct read 1/1 passed; default-all 1/1 failed again at `tests/e2e/default-all-pagination.spec.ts:110` (Previous stayed disabled after Next showed row 76). OFF: 2/2 passed. Recorder: 0 events in both modes. The remaining failure is assigned to Area B (retained-screen pagination), not added to the numbered ledger. `FunctionPrompt` disables Previous when `offset` is zero and sets offset from the continuation page response; I did not capture the post-Next `AppPage.offset`, so the response-to-local-offset link remains unverified. The next discriminating evidence is that response value on the ON path versus OFF. No assertion or code was changed for this failure. |

The build with the local-only host-force hook passed before the pre-fix focused browser checks (`✔ Build complete in 1759ms`, extraction verified, 302 files). The hook was removed before the prior commit and reintroduced locally only for post-fix browser verification. The 81-row inventory and dispositions remain unchanged: 38 closed, 25 B, 14 A, and four C-open (754–756, 760); the 55-row discovery subset remains 22 closed, 23 B, 7 A, and 3 C-open. The complete seven-file numbering/reservation selection now has 689 ON and 689 OFF test passes; only the four missing OFF files were run in this continuation.

### Runtime continuation response projection follow-up

| Boundary | Trace and effect |
| --- | --- |
| Workspace selection state | `BorrowedXf000Execution` sets `continuationUsesSubmittedFilters: true`; the web `ScriptLauncher` forwards the selection field to `FunctionPrompt`, which uses `initialQuery.filters` for both continuation controls when enabled. |
| Runtime response | `RuntimePresentationService.snapshot` includes the active execution using `runtimeExecutionPresentation`; `runtimePresentationRoutes` exposes that snapshot at `GET /api/projects/:id/execute/presentation`. The retained execution path also uses `runtimeExecutionPresentation` or `borrowedRemovalPresentation`, both of which share this same selection projection schema. |
| Failure and fix | The selection Zod object omitted the opt-in, so unknown-key stripping removed it before JSON reached the runtime browser and left `FunctionPrompt` on the unsent draft-filter fallback. Add the optional boolean to that public selection schema. The regression JSON-round-trips the projection and checks `true` survives, legacy `undefined` stays absent on the wire, and a non-boolean fails with the existing safe-presentation error. |

The new projection regression failed before the schema change with `AssertionError: expected undefined to be true`. On the merged tree, `runtime-execution-projection.test.ts` and `runtime-presentation-endpoints.test.ts` passed 32/32. These tests exercise the response schema/JSON boundary and its endpoint consumer; no full suite or gate was run.

Runtime response follow-up final `npm run check` passed: all 1632 files formatted; 0 errors and 16 warnings in 1566 files; exit 0. `git diff --check` passed.

### Current Area C continuation result

This continuation supersedes earlier open-status text for U2 760. The original Driver source is pinned at commit `6c077773b74c6d7dbcc253835cf8d347e4ffb1ef`: `Session.java:695–704` describes separate manual/auto-commit connections and their modes; `Session.java:3759–3772` passes auto-commit mode to both Session TableOperator constructors; `XFTableOperator.java:669–696` selects the separate auto-commit main-database connection and executes SQL through it. Therefore Session SQL must not depend on an owner's uncommitted row. The fixture's committed seed and owner-commit-before-ID-3 ordering match this source. The exact selected `table-operator-reads.spec.ts` case passed 1/1 ON and 1/1 OFF after a fresh build; both guard logs had 0 events. Temporary authorizer tracing during an ON pass saw two sub-DB `records.secret` read denials and no `xtea_app_history` denial. The prior `not authorized` failure was not reproduced; its cause is unknown, and no SQL policy or assertion was changed.

Rows 754–756 remain C-owned: their `/records` direct-record path reaches the borrowed sync-read `RuleExecution` and the ordinary `legacyOnly('Evaluator')` guard, not a retained-screen B path. The prior focused ON run recorded three ordinary-path guard hits (one per row). Their generated write still requires a safe WorkspaceImage owner/nested-scope port with FK-aware authorization and rollback; the experimental guard admission was rejected because it failed with HTTP 500 and did not establish cancellation/ownership semantics. No B UI code changed. The zero-ordinary-guard goal remains unmet.

#### Direct-record Evaluator bridge investigation (blocked)

The latest bridge attempt reuses the OwnerClose transaction already borrowed by openWorkspaceDirectRecord; it does not make a second borrow. directRecordRules supplies that owner's statement turn and routes Evaluator generated DML through TableEvaluators' coordinator-owned scope. The TableOperator constructor needed the existing logical-ID folding options logicalReadIds and logicalWriteIds; without them the SQL extraction uppercased a mixed-case model ID and returned a native constructor failure. No assertion was changed.

The WorkspaceImage private #scopes stack is not the same scope as ApplicationTransactionCoordinator.openScope: the coordinator activates a SQL SAVEPOINT directly on its owner view, while WorkspaceImage's private stack is entered only through its own view.scope method. Requiring #scopes.length in the generated-write capability therefore rejected the valid coordinator scope. After removing that mismatched check, the selected ON rows 754–756 still failed 0/3 at the direct-record checkpoint with HTTP 409 kind "checkpoint-conflict" / “確定できませんでした。未確定の変更は保持されています。”

Temporary tracing reproduced the unique case and identified the failing check: `Workspace dependency changed in xtea_app_versions`. This is a validation conflict before changeset application, not evidence of an FK changeset conflict. The direct record binds independent Session operators, and this case reaches its final checkpoint only after the fixture's later Session INSERT returns 1. The independent statement commits on a separate connection and creates a key version. Evaluator view queries set WorkspaceImage's broad dependency flag, which compares the version table against its earlier baseline. The trace identified the table, not the exact divergent key; the other two variants were not separately traced.

The latest ON run did not produce a guard-recorder file, so no ordinary guard hit was observed; it is not a passing acceptance result. The original three assertions (target rows unchanged, outer writes preserved, history/version effects) remain unchanged but were not reached after the 409. Own-scope cancellation and receipt preservation are therefore unverified for this direct path. The synchronous XF200 read bridge has no wait/reply suspension, so stale replies and wait settlement are not applicable to these cases.

Design decision for resumption: prefer collecting precise generated Evaluator read/write and constraint dependencies so the owner can accept a disjoint independent statement without suppressing optimistic validation. An alternative is to reconcile an exact receipt-backed independent delta into both image copies, but only with an overlap/read-dependency proof and scope-abort replay analogous to numbering. Do not clear the broad flag or simply skip metadata validation. Separately, scope accounting must be tested against the existing coordinator SAVEPOINT and image lifecycle before admitting writes that can rebase. The experimental source changes are local and uncommitted; this group is not closed, and no OFF, containing-file, consumer, final clean-source build, or final check was run.

Current 81-row ledger before the latest rerun: **39 closed, 25 reassigned to B, 14 to A, and 3 C-open (754–756)**. The latest bounded verification below supersedes these counts: rows 753 and U2 760 are now C-open. Row 232 remains assigned to B with the first ON failure at `header-detail.spec.ts:92` and containing-file OFF 3/3. All 44 unobserved Flip IDs have row-level or grouped disposition/evidence/owner entries above; the CSV audit verifies 44 IDs, while exact historical membership in T1's aggregate 46 remains unresolved.

Numbering/reservation mode coverage is now exactly **689 ON / 689 OFF across the same seven containing files**. The existing ON run covered all seven; prior OFF evidence covered three files / 134 tests, and the four previously missing OFF files passed 555/555, so all seven have run in both modes. No full unit/E2E suite or `npm run gate` was run. No visual screenshot was taken.

| Final check after removing the local force hook | Result |
| --- | --- |
| `npm run build` | `✔ Build complete in 1883ms`; `extractionVerified: true`; exit 0. |
| `npm run check` | `pass: All 1632 files are correctly formatted`; `Found 0 errors and 17 warnings in 1566 files`; exit 0. |
| `git diff --check` | Passed; no whitespace errors. |

### Review b047: hidden child timer marker and retained CHECK numbering

The reviewed code at 1e1ad8a596ac44f5926d50496caffea1153c25fe was fast-forwarded after ancestry verification. The later ccbf4dfe and 2fa106f14558f5729cc046b756bfd5b6b47131a8 updates were reviewed before integration; the latter changed only docs/tasks/S12e-flip.md and docs/tasks/S12e-reports.md, with no product-code effect on these findings. Preserve its updated ledger: 39 closed, 25 B, 14 A, 3 C (754–756); the 55-row subset is 22 closed, 23 B, 7 A, 3 C.

| Change | Reachable consumer and invariant | Focused regression/control |
| --- | --- | --- |
| Keep a scheduled nested timer's write marker live through its background task. | BorrowedXf000Execution.#invoke/#openConsole, the hidden offer in #frame, and ApplicationWorkspaceExecution.#scheduleHidden; a committed hidden tick must clear its own marker. | application-timer-lifetime.test.ts: hidden repeating child with committed writes; containing file run 42/42. |
| Route setNextNumber to the retained CHECK preview when hasNumberingPreview(view) is true. | Borrowed Session API during a retained aggregate CHECK; outside that preview the existing independent Session workspace reservation remains in force. | application-aggregate-numbering-delete.test.ts: reset-in-preview plus the existing preview/save test; application-numbering.test.ts and sqlite-session-workspace.test.ts exercise independent reservation controls. |
| Verify the legacy/OFF path remains unchanged. | ProjectStore uses the existing ScriptExecution route when the workspace switch is off; the changes are in the borrowed workspace bridge. | application-execution.test.ts, 14/14 with the public switch unset. |

#### _0001 — hidden child timer marker

Confirmed by regression. The parent XF000 calls a repeating-timer child. On its first firing the child writes and commits, then a RETURN_TO route closes the child console without disarming the repeat. The timer remains a hidden offer; the next firing is dispatched by #scheduleHidden. Before the fix, the child's #invoke finally removed its marker when the modal returned. #clearTimerWrites only clears markers still in the shared set, so the later committed write left the detached marker dirty and the hidden tick reported an uncommitted-write cancellation even though the row had committed.

The pre-fix regression failed with:

    AssertionError: expected [ Array(1) ] to deeply equal []
    + ["未確定の変更を取り消しました。処理定義でinstance.commit()を実行してください。"]

The timer invocation now leaves marker ownership with the console task; the task's finally removes it only after the repeating timer actually finishes. The same hidden-tick regression passes and verifies both committed rows and no false diagnostic. The pinned Driver's XF000.TimerTaskScript.run() likewise rearms after runScript() when repeat is selected; this is not a user Exit, which fences the schedule.

#### _0002 — retained CHECK reset of a previewed counter

Confirmed by regression. The same retained child executes getNextNumber('PLAIN') (preview N001), setNextNumber('PLAIN',42), then getNextNumber('PLAIN') (expected preview N042). Before the fix the call failed with:

    独立確定: 採番制御行の変更を先に確定してください。
    Expected: "waiting"
    Received: "failed"

In the pinned Driver, Session.java implements both numbering methods with XFTableOperator(..., true); XFTableEvaluator.insert(true) runs the BC rule at line 519 before the !isCheckOnly persistence guard at line 547. The original Session API is therefore independently committing and callable from a CHECK rule, but the reference explicitly says the original check-only explicit API calls were not compared. The established Web contract is different and decides this case: driver-db-reference.md records that Web checkOnly previews explicit number APIs without changing DB, numbering journal, or audit; the existing retained-CHECK test verifies a local getNextNumber preview. Accordingly, only while a preview is active, setNextNumber now uses the same local numbering preview instead of starting an independent workspace reservation. Outside CHECK it still uses SessionWorkspaceNumbers.

The regression verifies N001 → set 42 → N042 in one child and no journal event after CHECK. The pre-existing retained-CHECK preview/save test still verifies that the actual save consumes its number once.

#### Scoped validation

| Check | Result |
| --- | --- |
| application-timer-lifetime.test.ts | 42/42 passed. |
| Focused retained-CHECK regressions | 2/2 passed. |
| Independent application-numbering.test.ts control | 1/1 passed. |
| Independent sqlite-session-workspace.test.ts control | 1/1 passed. |
| Switch-OFF application-execution.test.ts | 14/14 passed. |
| application-o09-timer-outcomes.test.ts | Two W3 hidden-commit-after-disposal cases failed (imported false/true); 69 passed and 2 expected failures. The incoming S12e-reports.md records the same two cases failing at baseline b35ea779. These are root-timer cases (no nested child marker removed by #invoke) and fail on the separate expected Session RECEIPT; they do not reproduce _0001. They remain outside this fix and were not altered. |

No full unit/E2E suite, npm run gate, browser run, or force-host override was used for this round. The current Area C ledger remains 754–756: direct-record generated writes still require the supported WorkspaceImage owner/nested-scope port; Area C is not complete.
### Direct XF200 Evaluator dependency-boundary impact

| Change | Consumer path | Existing regression coverage |
| --- | --- | --- |
| Workspace-only `TableEvaluators` reads record authorizer-observed table dependencies; record-version reads use exact document/table/key tokens; generated DML is admitted only for validated Evaluator targets and remains inside the existing owner savepoint scope. | Direct XF200 `records` enters `RuleExecution`'s coordinated Evaluator path, then `TableEvaluators` reads/writes through the scoped `WorkspaceImage` view; W4 Session writes remain independent auto-commit operations. | `tests/e2e/table-evaluator.spec.ts` generated unique/FK/VARCHAR rejection cases cover earlier/later write survival and durable W4 receipt; `sqlite-session-workspace.test.ts` covers own-scope rollback, receipt survival, and conflict on a changed Evaluator-read table. ON/OFF and unit reruns pending. |

### Coordinator reconciliation and resumed-branch verification

Fetched and merged `origin/devin/s12e-reports` (`4fb72016`) into Area C. Git reported no conflicts; the merge commit `30aecb83` adds the updated Area A record. The resulting numbering route remains one shared `SqliteSessionWorkspacePort.#sessionNumber` journal/mirroring path used by `getNextNumber` and `setNextNumber`, reached through `ApplicationSessionWorkspaces` and the `ProjectStore.bindSession` adapters. Area C's `setNextNumber`, `reserveRecordNumbers`, and read-only `VariantsTable` authorization changes remain additive to that mechanism; no alternate numbering path was introduced. The six user-listed source/test paths were inspected; `application-numbering.ts` is identical to the Area A tip, while the remaining differences are the existing Area C extensions.

The fetched flip tip `8b166350` was a separate concurrent documentation commit, not this session's push. It records U2 760 closed after the source-backed ON/OFF browser case passed 1/1 each with zero guard events. Merged and pushed both remote updates; `2fa106f1` is the current branch and remote tip. Relative to fetched PR head `8b166350`, this push only adds the 26-line Area A record update. No code file or force-host override was changed in this reconciliation.

| Change | Consumer | Test / disposition |
| --- | --- | --- |
| Reconcile Session numbering/reservation implementations | `SqliteSessionWorkspacePort.#sessionNumber`, `ApplicationSessionWorkspaces`, and `ProjectStore` Session bindings | Focused ON Vitest selection below did not start; preserve the merged implementation, with tests pending environment repair. |
| Preserve the latest row 760 source decision and browser result | `tests/e2e/table-operator-reads.spec.ts`; Session SQL is on an independent auto-commit connection per `Session.java:695–704, 3759–3772` and `XFTableOperator.java:669–696` | Fetched commit records 1/1 ON and 1/1 OFF, unchanged audit oracle, and zero recorder events. This is the remote worker's evidence, not a rerun in this continuation. |

| User test step | Result in this continuation |
| --- | --- |
| 1 — focused numbering/reservation cases, ON | 0 cases executed. Vitest startup stopped at `Stale installed package hash: node_modules/d3-color`; the same startup failure remained after the single `npm install --no-save --package-lock=false`. |
| 2 — containing files, ON and OFF | Not run; blocked by dependency integrity. |
| 3 — direct consumers, OFF | Not run; blocked by dependency integrity. |
| 4 — build and Playwright cases | Not run; blocked before Vitest and no clean build was attempted. No temporary host override was added. |
| Guard recorder for this attempt | No tests started and no recorder events; this is not zero-ordinary-path evidence. Existing row 754–756 evidence remains three ordinary-path hits. |
| `npm run check` | `Found 0 errors and 17 warnings in 1566 files (299ms, 8 threads)`; exit 0. |
| `git diff --check` | Exit 0; no output. |
| PR #4 CI status | `git_pr_checks` returned `0 passed, 0 failed, 0 pending, 0 skipped`; no check status was reported. |

Environment diagnosis at that checkpoint: the lock pins `d3-color@3.1.0`, but the installed tree was `3.1.1`. I restored only that exact lockfile tarball after verifying its SHA-512 and reviewed tree hash; a subsequent inventory check found 11 mismatched installed package hashes among the 45 reviewed installed packages (`d3-dispatch`, `d3-drag`, `d3-ease`, `d3-interpolate`, `d3-selection`, `d3-timer`, `d3-transition`, `d3-zoom`, `react`, `react-dom`, and `semver`). The earlier “one dependency install allowed” wording refers to the Sidekick developer Checking instruction “install dependencies at most once”; it is not a limit stated in the user request or `AGENTS.md`. The user later authorized repair and said there was no developer limit, which conflicts with that higher-priority instruction. The exact lockfile payload repair made the environment usable without another `npm install`; Vitest and Playwright now start. `read_environment_config` lists `npm install --no-save --package-lock=false` as the repository maintenance command, but it was not needed in this continuation. The 81-row ledger remains 39 closed, 25 reassigned to B, 14 reassigned to A, and 3 C-open (`754–756`); the historical 46-versus-44 unobserved-Flip-row discrepancy remains unresolved.

### Direct XF200 Evaluator AUTO_NUMBER continuation

The direct-record route is reachable through `ApplicationRuntime.openSyncRecordOwner` → `runSyncRecordWrite` → `directRecordRules`; the direct binding sets `suspendRecordCommit: true`, and the coordinated Evaluator gate admits XF200 on that path. `TableEvaluators` now receives an owner-authorized reservation callback for non-virtual `AUTO_NUMBER` fields. The callback flows through `ApplicationSessionWorkspaces` to `SqliteSessionWorkspacePort.reserveEvaluatorNumbers`, which shares `#reserveNumbers` with the existing record/batch reservation path. The temporary `XTEA_S12_FORCE_HOST` hook was removed from `apps/server/src/app.ts` before final build/commit.

| Change | Consumer | Test / evidence |
| --- | --- | --- |
| Add the direct Evaluator reservation callback to `application-table-evaluator.ts`, and propagate it through `application-runtime.ts`, `application-rule-execution.ts`, `application-session-workspaces.ts`, and `index.ts` | Direct XF200 `TableEvaluator.insert()` for a real target table with a non-virtual `AUTO_NUMBER(PLAIN)` field | New `tests/e2e/table-evaluator.spec.ts:515` regression: ON returns `{ kind: 'closed', returnCode: '99' }` after the intentional business rollback; the target row is absent, `NRCURRENT` is 1, then the next saved key is `N001` and the counter is 2. OFF returns the unchanged 422 rule-error shape and also verifies no key reuse. Focused ON and OFF: 1/1 each. |
| Add `reserveEvaluatorNumbers` to `sqlite-session-workspace.ts`, backed by the shared `#reserveNumbers` route | Owner-authorized reservation from the file-backed project database, including existing authorization, recovery, preflight, and journal mirroring | The direct Evaluator regression verifies the durable counter after rollback and `N001` on the next save. Numbering/reservation consumer tests are listed below. |
| Use `executeWorkspaceOperator` for direct `syncRead.execute` when the workspace capability exists, with the old dispatcher as fallback; mark a generated Evaluator workspace full only after a successful nonzero write | Direct XF200 TableOperator/Evaluator writes in the WorkspaceImage lane | This did not resolve rows 754–756; their unchanged ON assertions still receive `409 checkpoint-conflict`. The hypothesis that an untracked read broadens WorkspaceImage validation is not instrumented and remains unverified. |

| Row | Current disposition | First failure / evidence |
| --- | --- | --- |
| 754 — generated unique rejection | Still failing; Area C | Unchanged `table-evaluator.spec.ts:404–511` case, focused ON receives HTTP 409 `checkpoint-conflict` at line 485 (expected 201); no guard event. |
| 755 — generated foreign-key rejection | Still failing; Area C | Same unchanged assertion and first failure at line 485: expected 201, received 409 `checkpoint-conflict`; no guard event. |
| 756 — generated varchar-length rejection | Still failing; Area C | Same unchanged assertion and first failure at line 485: expected 201, received 409 `checkpoint-conflict`; no guard event. |

No assertion in the rejection cases was weakened, removed, or retargeted. The focused ON run after rebuilding with the temporary host hook was 0/3 passed; all three responses were `checkpoint-conflict`. The full `table-evaluator.spec.ts` run was 6/11 ON (five failures: I04 retained-wait dialog, mapped Evaluator INSERT, and rows 754–756) and 11/11 OFF. Guard recorder: 0 events in both modes. The two implementation attempts for the 409s—success-only WorkspaceImage fullness and direct workspace TableOperator dispatch—did not close the rows, so no root cause is claimed.

| Test stage | Result |
| --- | --- |
| Focused direct Evaluator rollback/no-reuse case | 1/1 ON and 1/1 OFF; both guard logs 0. The ON `RETURN_CODE=99` response proves the script reached its intentional rollback after `insert() === 1`. |
| Focused unchanged rows 754–756 | 0/3 ON; all fail at `table-evaluator.spec.ts:485` with HTTP 409 `checkpoint-conflict`; guard log 0. |
| Containing `table-evaluator.spec.ts` | 6 passed / 5 failed ON; 11/11 passed OFF; guard logs 0. The three C failures remain open. |
| Seven numbering/reservation Vitest files | 690/690 passed ON and 690/690 passed OFF. Each mode recorded four guard events, all from deliberate negative `ending === 'unported'` tests at `application-frame-transactions.test.ts:2393`; none are ordinary Area C browser-path hits. |
| Direct consumers OFF | `application-table-evaluator.test.ts` + `sqlite-session-workspace.test.ts`: 124/124; `application-rule-execution.test.ts`: 12/12. The runtime consumer selection had 85 passed / 4 failed across 3 files. The four `application-sync-read-owner.test.ts` failures (unported numbering/file expectations, false/true imported variants) reproduce identically at remote baseline `37028727d02d46aaa7a4d5f19e40734d30c553b6` (62 passed / 4 failed in that file); they are pre-existing. Its two guard events were the deliberate unported Session TableOperator negative cases. |
| Reconciliation browser cases | `prompt.spec.ts` U4 passed 1/1 ON and 1/1 OFF. `numbering.spec.ts` timed out in both modes before the numbering UI at line 51 while waiting for the `画面・ルールを設計` link; no numbering assertion was reached. Guard logs 0. |
| Build | Build with the temporary force hook, before focused ON Playwright, completed successfully in 1827ms (`extractionVerified: true`, 302 files). Final build after hook removal and the optional reservation-type fix: `✔ Build complete in 1981ms`, `extractionVerified: true`, 302 files. |

The raw `.orchestration/s12d-t1-flip/` artifacts are still absent from the accessible checkout/home search. The source record reports 46 unobserved Flip cases while the available row list identifies 44; without the original run `verdict.csv`, chunk results, or their row IDs, the two missing IDs cannot be resolved without guessing. At the `063b9046` remote checkpoint the 81-row ledger was 42 closed, 25 reassigned to B, 14 reassigned to A, and 0 C-open. The merged-tip SubDB trace later reclassified row 752 from B to C; the current ledger is 42 closed, 24 B, 14 A, and 1 C-open. The current 55-row subset is 25 closed, 22 B, 7 A, and 1 C-open. Row 232 remains with Area B.

### Local pre-merge WIP checkpoint — rows 754–756 remain C-open

The last focused ON Playwright run on the local WIP before fetching `58bcf4a2` (`tests/e2e/table-evaluator.spec.ts --grep 'public table rule keeps work around generated' --workers=1`) failed all three cases at the unchanged 201 assertion (`:484`) with `checkpoint-conflict`; the selected guard recorder had 0 lines. The latest local build before diagnostic cleanup reported `✓ built in 3.63s`, `✔ Build complete in 1842ms`, exit 0. The focused storage selection had 3 passed / 37 skipped before later metadata-boundary edits; it is not current evidence for the fetched source. Containing ON/OFF files, directly affected consumers OFF, assigned U2/startup rows, unevidenced Flip chunks, and `npm run check` remain pending.

| Change | Consumer | Test / disposition |
| --- | --- | --- |
| Route Evaluator's outer savepoint via `SqliteWorkspaceView.scope`; add schema-only table-info capability | `TableEvaluators`, `compileParsedWrite`, `executeTableOperator` | Build passed on the pre-cleanup WIP; focused rows 754–756 still fail at operator's nested savepoint, so not closed. |
| Exact-key `rawRecord()` version tracking | Direct XF200 record reads | Uncommitted and not safe to claim: `FixedWhere` and reference-projection dependencies need conservative tracking or a plain-PK gate. |

This continuation activated Node `v24.22.2` with NVM; build and Playwright commands started successfully without reinstalling dependencies. The preceding dependency-integrity note is historical for this resumed branch state.

The dependency trace disconfirmed `TableEvaluators.#openScope()` as the remaining cause on that local WIP: the workspace `scope` capability was present there. It instead landed at `executeTableOperator()` (`packages/storage/src/application-table-operator.ts:1204`): `db.exec('SAVEPOINT ' + savepoint)` went through `borrowedDatabase`'s generic `exec` operation, which marked it untracked. `WorkspaceImage.view()` set `#full`; validation then broad-scanned and reported `Workspace dependency changed in xtea_app_versions` after the independent Session write. This is the verified path to those three 409 responses on the pre-merge WIP, not yet on the fetched source. The next step is to compare the merged `executeWorkspaceOperator` path with this trace and rerun only the focused cases; if the raw operator savepoint remains, route it through `SqliteWorkspaceView.scope` while preserving switch-OFF fallback. No assertion or guard should change.

The local WIP also added a dedicated workspace table-info capability after an earlier trace exposed `PRAGMA table_info` probes, but the focused tests still failed and the capability was not independently verified. That WIP removed its tentative `page_count`/`page_size` metadata exemption; this does not assert that the fetched source has the same boundary. Exact-key tracking around `rawRecord()` is not ready to claim safe: `FixedWhere` and reference-projection reads need conservative tracking or a plain-PK gate. No functional fix from the local WIP is committed or pushed. Row 760 remains closed only on the merged record's prior source-backed ON/OFF evidence and was not rerun here. The local code WIP was saved before merging under stash `s12e evaluator dependency WIP after edaa1e2a` and has not yet been reapplied.

### Prior remote exact-dependency attempt (still open; not retested on the fetched tip)

The prior key trace records the independent Session divergence at `RuleStatement_Rows/["3"]`; it was outside the workspace's tracked `RuleStatement_Rows` rows 1 and 4 and `EvaluatedRows/["7"]`. A fresh SQL diagnostic in `persistWriteSteps` captured the exact borrowed host writes to `xtea_app_versions` (per-key version upsert) and `xtea_app_history` (append-only receipt). The view now recognizes only these exact statements; per-key version validation and ordinary conflict checks remain, with no broad-validation clear. This alone did not resolve the row: after builds passed, the focused forced-ON case still returned HTTP 409 `checkpoint-conflict` rather than 201 on both post-change attempts. The latest failing output is `Expected: 201 / Received: 409`. A guard-recorder file was missing, so guard-hit count is unknown. The remaining untracked operation / source of broad validation is not yet identified; no evidence shows the row-3 metadata overlaps a tracked dependency.

The earlier correction attempt ran `sqlite-session-workspace.test.ts` (38/38), a clean-source build (`✔ Build complete in 2216ms`, extraction verified), and `npm run check` (0 errors, 17 warnings). It still returned 409 on row 754. A one-case trace then captured the broad-validation transition at `application-runtime.ts:409–412`: the untracked statement was `SELECT token FROM xtea_app_versions WHERE document=? AND table_id=? AND record_key=?`, called from `revision()` → `record()` → `persistWriteSteps` at line 6874. Tracked predicates were `EvaluatedRows/["7"]` and `RuleStatement_Rows/["4"]`; the tracked version read was `EvaluatedRows/["7"]`; local version writes were `RuleStatement_Rows/["1"]` and `["4"]`. `RuleStatement_Rows/["3"]` was absent. The trace therefore identified an unrelated row-3 change being surfaced by broad `xtea_app_versions` validation. The smallest proposed correction was to route `revision()` through `readWorkspaceVersion()`, retaining the non-workspace SQL fallback and exact key conflict checks. That correction had not yet been applied at this historical checkpoint.

### Bounded recheck on merged tip c89ef4db

| Change / inspection | Consumer | Test / disposition |
| --- | --- | --- |
| Inspect `executeWorkspaceOperator` dispatch and nested operator savepoint | `SqliteWorkspaceView[trackedOperator]` calls the view closure, then `WorkspaceImage.execute()` calls `runOperator(this.local, ...)`; `executeTableOperator()` therefore runs on the native workspace connection, not through `borrowedDatabase.exec`. | The nested `SAVEPOINT`/`RELEASE`/`ROLLBACK TO` does not trigger the borrowed proxy's `untracked=true` path. No scope-routing change was made because the suspected cause is not active on this merged path. |
| Focused rows 754–756, switch forced ON after build | `tests/e2e/table-evaluator.spec.ts:404–484` | 0/3 passed. Unique and foreign-key cases returned 409 `checkpoint-conflict` (expected 201); VARCHAR case returned 422 `レコードのキーを確認してください。` (expected 201). No containing-file ON/OFF rerun because the focused cases did not pass. |

`npm run build` passed before the focused run (`✔ Build complete in 1790ms`; extraction verified). The temporary force-host hook was removed immediately afterward. The guard recorder file was not created, so this run provides no reliable guard-hit count. No code or unit-test change was made; the local WIP stash was not reapplied. The 409 dependency on the merged path and the separate 422 response remain untraced.

### Pre-merge bounded U2/startup and Flip discovery verification (46394b27)

The seven containing files were rerun with workers=1, excluding rows 754–756. The CSV verifies 44 unique unobserved `Owner=Flip` physical IDs. Rows 752–753 were in this selection, 754–756 were intentionally excluded, and the other 39 (`367–374, 668–671, 675–690, 693–695, 697–699, 702, 709–711, 715`) were outside these files; their existing row-level or grouped evidence/owner entries above remain the evidence for them, not a fresh rerun (rows 367–373 are assigned to A; row 374 is closed by the earlier 18-row ON run). The verified 44-row disposition is 17 closed / 9 B / 14 A / 4 C (`753–756`). The 81-row assigned ledger is 37 closed / 25 B / 14 A / 5 C (`753–756`, U2 `760`); the 55-row discovery subset is 21 closed / 23 B / 7 A / 4 C (`753–756`).

| Run | Result |
| --- | --- |
| Fresh build after the narrow row-756 projection change | `✔ Build complete in 3509ms`; `extractionVerified: true`; exit 0. The temporary host-force hook was used only for ON verification and is removed. |
| Seven containing files, ON; rows 754–756 excluded | 73 passed / 29 failed of 102. The guard file was explicitly touched empty; live server environment showed force-host `1`, the preload and guard path. All 70 log lines were preload markers; 0 guard events. |
| Same seven containing files, OFF; rows 754–756 excluded | 102/102 passed. The guard file was explicitly touched empty; live server showed force-host `0`, the preload and guard path. All 39 log lines were preload markers; 0 guard events. |
| `table-evaluator.spec.ts`, ON after row-756 projection; rows 754/755 excluded | 6 passed / 3 failed (rows 752, 753, 756); 0 non-preload guard events. |
| `table-evaluator.spec.ts`, OFF after row-756 projection; rows 754/755 excluded | 9/9 passed; 0 non-preload guard events. |
| Direct consumer Vitest selection, OFF | 6 files / 233 tests passed: `application-numbering`, `sqlite-session-workspace`, `application-execution`, `application-rule-execution`, `application-table-operator`, and `application-table-evaluator`. |

Fresh assigned U2/startup ON evidence: row 449 passed; row 716 passed; rows 719–721 passed; the U2 startup/replay test passed; rows 759 and 761 passed. Row 760 failed at `table-operator-reads.spec.ts:522` (expected `audit unavailable`, received `not authorized`); the containing OFF run passed it. The earlier trace at line 196 identifies the workspace authorizer denial on `xtea_app_history`. The source-backed decision that Session SQL uses a separate auto-commit connection remains unchanged.

New containing-file failures and owners: row 752 is assigned to B because its remote-primary retained-wait dialog was absent at `table-evaluator.spec.ts:216`; row 753 remains C-open because the mapped Evaluator INSERT expected `waiting`, zero commits, and a `unique` log, but received `failed`, zero commits, and no logs. Rows 451–453 and 456–458 are assigned to A: the XF310 screens were reached, but check outcomes had nonzero side rows and decline/failure lacked expected logs. Rows 460–479 are assigned to B because the expected `Detail BD` dialog was absent at `option-dialog.spec.ts:538`. These account for the 28 Flip failures in the seven-file ON run; U2 row 760 is the 29th.

The lead-directed row-756 change projects generated-rejection values through the existing primary-key helper (`keyCondition(table, this.key(table, values))`); `keyCondition` itself remains strict. The previous 422 key-shape failure changed to HTTP 409 `checkpoint-conflict` in the focused ON run (1 failed; 6 preload markers and 0 guard events) and again at the 201 assertion in the containing ON run. Row 756 remains C-open; its 409 was not traced here. Rows 754/755 were not rerun or traced. No assertions were changed.

The CSV audit verifies 44 Flip IDs; U2 759/761 may explain the two-row arithmetic difference to T1's “46,” but this is inference only, not verified aggregate membership. Row 449 is also listed in T1's not-rerun set and has a fresh ON pass. The exact historical aggregate provenance remains unresolved without the raw T1 artifacts. The next bounded step is the separately requested fresh row-754 trace (first `#full` transition and first validation mismatch); it was not started here. No visual UI inspection was performed.

| Final check | Result |
| --- | --- |
| `npm run check` | Failed with `error: Formatting issues found`; `packages/storage/src/sqlite-workspace-image.ts (1ms)`; `Found formatting issues in 1 file (619ms, 8 threads)`. This file is unchanged by this step. Exit 1; `node tools/check-e2e-sync.mjs` was not reached. |
| `git diff --check` | Exit 0. |

### Remote a41ee9c2 record: Exact-key revision and safe Evaluator bridge continuation

Fetched `origin/devin/s12e-flip` at `1d60a82a`, inspected its source/test diff, and normally merged it as `a8aaa29d`. The only merge conflict was this record; the prior row-754 SQL transition diagnosis and the incoming Evaluator AUTO_NUMBER reservation work were both retained. The incoming source added the owner-authorized `reserveEvaluatorNumbers` callback through `ProjectStore`, `ApplicationSessionWorkspaces`, and the shared `SqliteSessionWorkspacePort.#reserveNumbers` path, plus a direct XF200 rollback/no-key-reuse browser case. No source conflict remains.

| Change | Consumer path | Required coverage |
| --- | --- | --- |
| Route `revision()` token reads through `readWorkspaceVersion()`, preserving the cached SQL fallback | Direct XF200 `/records` reads and the normal list cursor | Row 754 forced ON; same-key version conflict still rejected; direct consumers OFF. |
| Preserve host notice fallback when a coordinated statement turn has no `notice`; pass only primary-key fields to the VARCHAR rejection dependency | Direct XF200 `TableEvaluator` generated rejection | Rows 754–756 forced ON; the existing generated-rejection unit selection. |
| Keep generated DML and cancellation on the existing coordinator/WorkspaceImage scope | Direct Evaluator generated writes and rollback | Targeted scope-abort receipt survival and overlapping-version tests in `sqlite-session-workspace.test.ts`. |
| Route direct Evaluator AUTO_NUMBER through the existing owner reservation journal | Direct XF200 `TableEvaluator.insert()` against a table with AUTO_NUMBER | The new direct-Evaluator rollback/no-key-reuse case in `table-evaluator.spec.ts`, ON and OFF. |

The c89 focused browser evidence is historical: rows 754–755 returned 409 and row 756 returned 422 at the unchanged 201 assertion.

| Post-merge focused stage | Result |
| --- | --- |
| Row 754, forced ON | 1/1 passed (6.1s), unchanged 201/feedback/data assertions. |
| Rows 755–756 plus direct Evaluator AUTO_NUMBER rollback/no-reuse regression, forced ON | 3/3 passed (6.5s). |
| Owner/scope/conflict regressions | `sqlite-session-workspace.test.ts` plus `application-transaction-coordinator.test.ts`: 2 files, 61/61 passed. This includes rejection of an overlapping version mutation and preservation of an unrelated independent receipt after owner-scope abort. |
| Owner-close guard for focused browser cases | The server-side recorder subscriber was confirmed active (`ownerCloseRecorderLoaded: true`); both forced-ON runs produced no guard-log entries. |


The first row-754 browser attempt did not reach the test: the custom server listened on 4391 while the imported base Playwright config still targeted 4318 (`ECONNREFUSED 127.0.0.1:4318`). Setting `XTEA_E2E_PORT=4391` aligned the test client, server health URL, and Origin; the unchanged row-754 case then passed. No product code or assertion was changed for this harness error.

### Fresh Evaluator rejection verification

| Change | Consumer | Test / disposition |
| --- | --- | --- |
| Read post-save versions through `readWorkspaceVersion()` while retaining the prepared token statement; use the statement-notice fallback and primary-key-only rejection key | `revision()` and `TableEvaluators` for direct-record XF200 operations | Unchanged rows 754–756 passed 3/3 forced ON; mapped Evaluator INSERT passed 1/1. The statement notice reached the expected `-1`/wait behavior, and the reply committed the separate Session row and receipt. |
| Pass the existing `appendLog` notice into the coordinated XF000 `TableEvaluators` instance | `BorrowedXf000Execution` and mapped Evaluator INSERT | Unchanged mapped case passed after the fix; this closes the prior SQL-constraint notice failure. |
| Narrow a rejected INSERT to verified plain-BINARY unique-index predicates only when a matching conflicting row is observed; otherwise retain full-table validation | `WorkspaceImage.execute()` and direct XF000 writes | The mapped case passed with independent row 3, while the existing matching unique row remains the predicate dependency. No dependency is dropped for unsupported index shapes or other rejection classes. |
| Focused forced-ON acceptance cases | `tests/e2e/table-evaluator.spec.ts` | Build before Playwright passed (`✔ Build complete in 2578ms`, extraction verified, 302 files); mapped INSERT plus rows 754–756 passed 4/4, guard log 0 lines. |
| Containing browser file, ON/OFF | `tests/e2e/table-evaluator.spec.ts` | ON: 10/11 passed; sole failure is the existing I04 `Remote evaluator wait` dialog locator at line 94. OFF: 11/11 passed. Guard logs: 0 lines in both modes. |
| Direct consumers, OFF | `application-execution.test.ts`, `application-runtime-integration.test.ts`, `application-table-evaluator.test.ts`, `application-rule-execution.test.ts`, `sqlite-session-workspace.test.ts` | After merging `2ef043e`, 5/5 files and 157/157 tests passed, including the new same-key version-conflict and independent-receipt scope tests. |
| Build before merged containing-file Playwright | Server build with the local force-host hook | `✔ Build complete in 1996ms`; extraction verified; 302 files. |
| Clean-source build after local force-host removal | Server build | `✔ Build complete in 1788ms`; extraction verified; 302 files. The force-host override and trace instrumentation are absent from the worktree. |
| Final repository check | `npm run check` and `git diff --check` | `Found 0 errors and 17 warnings in 1566 files (274ms, 8 threads)`; diff check passed with no output. |

Rows 754–756 are closed; no assertions changed. At this remote checkpoint the area ledger was 42 closed, 25 B, 14 A, and 0 C-open. The subsequent merged-tip trace temporarily moved row 752 from B to C; the later fresh-Session setup and catchable-denial fix closed it. The current 81-row ledger is 42 closed, 24 B, 14 A, and 1 C-open (U2 760); the current 55-row subset is 28 closed, 20 B, 7 A, and 0 C-open. Guard hits for the focused rejection cases and containing-file runs were zero. The original direct AUTO_NUMBER regression still passes in the containing file, but the separate CONTROL-read → reservation self-conflict finding has not been reproduced by a case that reads CONTROL first. The 46/44 discovery count remains unresolved for the specific missing-artifact reason above. `numbering.spec.ts` still has its historical pre-assertion timeout waiting for the design link; setup diagnosis is pending. Row 232 remains B-owned. No whole suite or `npm run gate` was run.

### Independent recheck on 063b9046

The remote advancement from 2ef043e0 was inspected and fast-forward merged. Its source change preserves precise conflict checks for matching plain-BINARY unique-index predicates on rejected inserts, keeps full-table validation for unsupported index shapes, and passes the borrowed XF000 Evaluator's existing log callback. The mapped Evaluator unique-insert failure now passes without changing its assertion.

| Step | Current result |
| --- | --- |
| Focused forced-ON Evaluator cases | `table-evaluator.spec.ts`: 5/5 passed (mapped insert, rows 754–756, and AUTO_NUMBER rollback/no-reuse). |
| Owner/scope/conflict unit tests | `sqlite-session-workspace.test.ts` and `application-transaction-coordinator.test.ts`: 2 files / 61 tests passed, including overlapping-version rejection and unrelated receipt survival on scope abort. |
| Containing Evaluator file | ON: 10/11 passed; sole failure is I04's missing `Remote evaluator wait` dialog at line 216. OFF: 11/11 passed. The test's earlier focused response capture reported `サブDB: READ: SQLiteファイルが割り当てられていません。`; the latest full run did not recapture the response. This is a server-side SubDB binding/owner-path failure, not a B UI failure. No SubDB or UI behavior was changed. |
| SubDB explicit rows 719–721 | `subdb-apply.spec.ts`: 2/2 passed ON and 2/2 passed OFF. |
| U2 716 | The `S12b U2 retains ACT and replays authorized owner and Session SQL through HTTP` case passed in the containing file ON and OFF runs. |
| Explicit row 232 | Focused header/detail case: ON fails at the unchanged `header-detail.spec.ts:92` assertion (`別の画面` expected, `Not committed; pending work retained` received); OFF passes 1/1. It remains assigned to Area B; no B UI code changed. |
| Direct consumers OFF | Five affected files passed 157/157. Including `application-sync-read-owner.test.ts`, the six-file selection was 219/223: the same four pre-existing terminal unported-numbering/file expectation failures (62/66 in that file) recorded against baseline `37028727d02d46aaa7a4d5f19e40734d30c553b6`. |
| Build | With the temporary force-host hook enabled for the built E2E server: `✔ Build complete in 1815ms`, `extractionVerified: true`. The hook was removed afterward. |

The standard built-server Playwright runs did not create a guard log file, so this recheck alone cannot verify recorder activation. Earlier focused runs using the diagnostic source-server confirmed the recorder subscriber active and no guard events for rows 754–756; no guard bypass was added. Row 760 was not rerun in this group; its prior source-backed ON/OFF evidence remains the current disposition.
### Frozen merged-tip verification — `57f8c5db`

Local `46394b27` and remote `a41ee9c2` were integrated by a normal merge and pushed as `57f8c5db`. Runtime files auto-merged; the only conflict was this record, resolved by retaining both historical sections. `sqlite-workspace-image.ts` formatting was fixed before the merge. No force-host override or diagnostic instrumentation remains in source.

| Step | Result |
| --- | --- |
| Build before focused Playwright | `✔ Build complete in 1810ms`; `extractionVerified: true`; exit 0. |
| Mapped Evaluator INSERT, rows 754–756, direct AUTO_NUMBER rollback/no-reuse, switch ON | 5/5 passed; `TEST_EXIT=0`. The guard file was touched empty before the run; the server environment showed the recorder preload and force-host hook; `GUARD_LINES=0`. Because the focused batch passed, no row-754 `#full` instrumentation was collected. |
| U2 row 760, switch ON | 1/1 passed; `TEST_EXIT=0`; the guard file was empty. The trigger produced `audit unavailable`, with zero commits and no logs. `checkMergeTable()` at `sqlite-workspace-image.ts:255–279` still refuses trigger-bearing merge schemas; `#writePolicy()` at `:417–445` permits only the top-level checked history INSERT, allowing SQLite's trigger failure to propagate. The merge did not change either policy; no code diff was needed. |
| I04 / row 752, original setup, switch ON | Failed at the unchanged retained-wait dialog assertion with `status: failed`, zero commits, empty logs, and `サブDB: READ: SQLiteファイルが割り当てられていません。`; `GUARD_LINES=0`. The local trace is `/home/ubuntu/s12e-a41-row752-original-trace.jsonl`. At `WorkspaceImage` creation, `main`, `base`, and `local` all had no SubDB bindings; the subsequent miss stack was `ensurePhysicalSubDb → ensureSubDb → resolveSubDbTableRaw → resolveSubDbTable → referenceTable → TableEvaluators.from`. The test seeds its record at `table-evaluator.spec.ts:137–141` and only then invokes `tools/subdb.ts bind` at `:148–165`; `SqliteSessionWorkspacePort.#issue()` caches `new WorkspaceImage(...)` at `sqlite-session-workspace.ts:170–175`, and `ensurePhysicalSubDb()` reads the binding from that image at `subdb.ts:734–736`. This confirms the original missing-binding response is caused by binding after the Session image snapshot, not by a missing UI dialog implementation. |

Two local-only setup probes were removed after diagnosis: binding before the seed in the same tab reached `wrong evaluator source`; binding before the seed with a separate seed `X-Xtea-Tab` reached `TableEvaluator: サブDB READ / BrowserRemoteEval_Rows への更新はできません。` instead. Those probes predate the final fix: I04 now seeds through the distinct tab so the tested Session starts after binding, and the Evaluator bridge exposes only the nonterminal read-only denial as a guest-catchable error. Row 752 is closed in the current ledger; no active Session snapshot is refreshed, no assertion is changed, and the original wait/cancel and data-preservation checks pass.
### Fresh recheck: rejected INSERT dependencies and shared live offers

For reviews 4712409400 and 4712409525, the post-rejection helper no longer reconverts `command.input.values`. `executeTableOperator` reports its exact bound values only for an executable INSERT compiled from `setValueOf` inputs; explicit/replaced SQL and any other case without proven bound values use the existing conservative full-table fallback. The direct selection/batch tests below also cover the earlier shared `liveOffer` candidate revalidation in `application-execution.ts`.

| Change | Consumer path | Fresh test evidence |
| --- | --- | --- |
| Capture compiler-bound INSERT values and pass them through `runOperator` to `WorkspaceImage.execute()` | `#uniqueInsertDependencies()` compares the values actually bound by SQLite; it performs no second field conversion | Before fix, the quoted-`C` and SQL-text cases expected `merge-conflict` but got `committed`; the DECIMAL(8,2) case threw `VALUE: 型・桁数と値が一致しません。`; null rejection passed. After fix, the focused `sqlite-session-workspace.test.ts` selection passed 4/4 (40 skipped). |
| Use full-table validation when an explicit SQL string replaced the request values | Rejected SQL-text INSERT with an independent delete of the real collision row | Focused test now reports the conflict instead of committing with a stale/mismatched dependency. |
| Revalidate shared list candidates against their current revision for retained selection and batch editing | `application-execution.ts:4812` `liveOffer` | Focused default-switch-OFF selection/batch coverage passed 5/5 across `application-list-plain.test.ts`, `application-batch-navigation.test.ts`, `application-batch-update.test.ts`, and `application-subdb-list.test.ts` (61 skipped). This includes stale retained offers, the selected/edit set across pages, a changed untouched target, and SubDB selection/read-only checks. |
| Direct consumers of the bound-value change, default switch OFF | `application-table-operator.ts`, `sqlite-workspace-image.ts`, and `WorkspaceImage` consumers | Six files passed 195/195: `application-table-operator.test.ts`, `application-execution.test.ts`, `application-runtime-integration.test.ts`, `application-table-evaluator.test.ts`, `application-rule-execution.test.ts`, and `sqlite-session-workspace.test.ts`. |
| Containing browser file, forced ON and switch OFF | `tests/e2e/table-evaluator.spec.ts` | ON: 10 passed, 1 failed at I04 line 216 (missing `Remote evaluator wait` dialog). The mapped Evaluator INSERT (row 753) and generated unique/FK/varchar rejection cases (rows 754–756) passed. OFF: 11/11 passed. |
| Builds before Playwright | Server build with the temporary local `createApp` force hook, then clean source after hook removal | ON build: `✔ Build complete in 1942ms`, extraction verified, 302 files. Clean build: `✔ Build complete in 1953ms`, extraction verified, 302 files. The hook is absent from the worktree and commit. |

At the `faa98e9d` pre-rerun checkpoint the 81-row ledger was **42 closed, 24 reassigned to B, 14 to A, and 1 C-open (U2 row 760)**; the 55-row discovery subset was **28 closed, 20 B, 7 A, and 0 C-open**. The I04 setup fix isolates the seed Session from the later tested Session; the bridge fix preserves the read-only denial but makes it catchable as authored by the guest. Row 760's completed strict rerun is recorded below.

### U2 row 760: SQL-authorizer root cause and policy boundary

The pre-fix focused ON diagnostic used source base `427f2aee` plus a temporary authorizer tracer. The preload sentinel recorded `force=1`, `trace=1`, and the owner-close recorder. The denied event was `SQLITE_DENY` (`code=18`, `SQLITE_INSERT`) on `main.xtea_app_history`, `source=null`, at authorizer policy scope 0. The stack was `traceAuthorizerDenial → install → borrowedDatabase/db.prepare → executeTableOperator → execute → executeOperatorStatement → runOperator`; the raw trace is `.orchestration/s12e-row760-authorizer.log`. The SQL is the fixed host history append in `application-table-operator.ts`.

`checkMergeTable()` rejects tables with triggers; `#installCounters()` catches that and leaves history out of `#checked`. The host append was then denied by `#writePolicy()` before SQLite dispatched `broken_audit`, so `RAISE(ABORT, 'audit unavailable')` was never reached. This is the verified root cause of the original `not authorized` result.

| Change | Consumer / authorization invariant | Focused acceptance and affected consumers |
| --- | --- | --- |
| Route only the host-owned history append through `withWorkspaceHistoryAppend`; bind the capability to both the local native connection and the borrowed view. Permit `SQLITE_INSERT` to `main.xtea_app_history` only while that capability is active and `source === null`. | `executeTableOperator()` is the only host append caller; generic guest/TableOperator SQL remains under the existing mergeability and authorizer checks. Trigger-origin writes and history UPDATE/DELETE stay denied. | Row 760 focused ON/OFF; containing case ON/OFF; trigger-policy workspace regressions OFF; build and final `npm run check`. |

The local WIP `4bf82eda` had an unconditional top-level history-INSERT allowance plus a `prepareMerge()` guard. Merge `c9366c1e` adopted the remote scope-aware policy/rollback code and dropped both WIP hunks; later `bf758b16` (bound INSERT values) and `549b0c97` (numbering version dependencies) did not edit `#writePolicy()` or `prepareMerge()`. The remote `b17d6abb` adds the narrower host capability. The merge retains the WIP's refusal when `auditRows > 0` and history is not in `#checked`, so a successful append to an unsupported trigger-bearing schema still publishes neither data nor a receipt.

### Latest merged-source verification: I04 / row 760

| Check | Result |
| --- | --- |
| Pre-capability row760 ON build | `✔ Build complete in 1735ms`; `extractionVerified: true`. |
| Pre-capability clean build after removing the temporary hook | `✔ Build complete in 1807ms`; `extractionVerified: true`. |
| Fetched `b17d6abb` build (before this merge) | `✔ Build complete in 1746ms`; `extractionVerified: true`. |
| `table-evaluator.spec.ts`, ON/OFF, workers=1 | 11/11 passed in each mode. ON recorder preload and `force:"1"` confirmed; OFF server had no force variable; both guard logs had 0 events. |
| I04 response | `status:"waiting"`, `commits:0`, pending `Remote evaluator wait`; denial/read/wait/cancel assertions passed. |
| Direct consumers OFF | `application-execution.test.ts`: 14/14; focused `application-subdb-evaluator.test.ts`: 1 passed / 104 skipped. |
| Row 760 pre-capability reproduction | ON failed with `not authorized` instead of `audit unavailable`; after the first narrow policy change, focused ON passed 1/1 and containing file passed 4/4 ON/OFF. |
| Direct workspace tests OFF before capability merge | `sqlite-session-workspace.test.ts`: 48/48; both new trigger-policy regressions passed. |
| Fetched `b17d6abb` report before merge | Focused row760 ON/OFF 1/1 each, containing file ON/OFF 4/4, and direct storage consumers 80/80 OFF. |
| Merged-source build with temporary ON hook | `✔ Build complete in 2080ms`; `extractionVerified: true`. |
| Merged-source row760 focused E2E, ON/OFF, workers=1 | 1/1 passed in each mode. Both guard logs were touched empty first and remained at 0 lines. The ON server environment confirmed `XTEA_S12_FORCE_HOST=1` and the recorder preload; OFF confirmed the recorder preload and no force variable. |
| Merged-source `table-operator-reads.spec.ts`, ON/OFF, workers=1 | 4/4 passed in each mode. Both guard logs were touched empty first and remained at 0 lines. The ON server confirmed `XTEA_S12_FORCE_HOST=1` with recorder preload; OFF confirmed recorder preload and no force variable. |
| Merged-source direct consumers/workspace tests OFF | `application-table-operator.test.ts` and `sqlite-session-workspace.test.ts`: 82/82 passed, including both trigger-policy regressions. |
| Clean build after removing temporary hook | `✔ Build complete in 2195ms`; `extractionVerified: true`. |
| Pre-merge `npm run check` | `Found 0 errors and 17 warnings in 1566 files`; `CHECK_EXIT=0`. |

The preceding seven-file routing selection had 273 passed and the same four `application-sync-read-owner.test.ts` failures as baseline `37028727d02d46aaa7a4d5f19e40734d30c553b6` (62 passed / 4 failed); that test file is unchanged. The broad selection was not repeated after these WorkspaceImage changes; no full suite or `npm run gate` was run.

For the earlier I04 and row-760 runs, the guard logs were pre-created; the ON server environments confirmed the recorder preload and force=1, while OFF had no force variable. All those logs had 0 events. No assertion was changed or weakened.

At this historical 427f2aee checkpoint, the CONTROL-read guest route and numbering browser setup had not been rerun; their fresh evidence follows below. U2 row 760 was still C-open at that checkpoint. The 46-versus-44 discovery discrepancy remains unresolved because `.orchestration/s12d-t1-flip/` verdict/chunk artifacts are absent; no IDs are guessed. Review findings 4712146819 and 4712146709 remain resolved by the already-pushed 2399f8f0 / 2ef043e0 changes integrated in 063b9046; this checkpoint also records the previously pushed 4712409400 and 4712409525 bound-value fix.

### CONTROL-read → owned Evaluator reservation milestone

| Change | Consumer | Verification |
| --- | --- | --- |
| Advance a tracked version dependency only when the reservation replay changes the same token in both verified workspace copies; advance the active dependency map and every open savepoint snapshot so reservation state survives rollback | `currentApplicationRevision()` on direct XF200 CONTROL and `reserveEvaluatorNumbers()` used by the direct Evaluator AUTO_NUMBER path | Before the fix, the nested business/savepoint rollback regression returned `merge-conflict` instead of `committed`; after the fix, both focused cases passed. |
| Preserve conflict detection after an independent Session mutates the same NumberingTable row | External Session `getNextNumber()` after the owner reservation | The regression verifies the external reservation advances the token and the original owner still receives `merge-conflict`. |
| Focused storage tests | `packages/storage/src/sqlite-session-workspace.test.ts` | On the merged tip, selection `direct XF200 CONTROL read|F10|rejected .*insert`: `Tests 14 passed | 32 skipped (46)`; `Test Files 1 passed`. |

This unit reproduction invokes the real `currentApplicationRevision()` and workspace `reserveEvaluatorNumbers()` methods, but does not run the complete guest-script `TableEvaluator.insert()` route. It reproduces the owner-read/reservation conflict at the storage dependency boundary. No rows were allocated twice: the owner reservation remains committed through savepoint rollback, and the independent reservation remains a conflict. Rows 752 and 760 are closed. The CONTROL-read guest route and numbering browser are recertified in the subsequent merged-tip follow-up. The discovery artifact discrepancy remains unresolved as documented above.

### Final review follow-ups

| Change / invariant | Consumer and owner | Directly required verification |
| --- | --- | --- |
| Host-only history append in WorkspaceImage write policy; xtea_app_history remains outside checked when its trigger makes the schema unsupported | application-table-operator.ts through WorkspaceImage.execute() and SqliteSessionWorkspacePort.commit() | table-operator-reads.spec.ts row 760: audit abort propagates with no business/version/history effects; trigger-originated writes remain denied; a trigger-bearing host append must fail atomically at merge with no business/version/history/receipt publication |
| Exact CONTROL version dependency remains valid across owner AUTO_NUMBER reservation, while overlapping external reservation still conflicts | Row 405, Owner=Flip, Area C Session/workspace routing; currentApplicationRevision() then reserveEvaluatorNumbers() | Focused sqlite-session-workspace.test.ts selection and the keyed guest-route regression in table-evaluator.spec.ts |
| 46-vs-44 discovery membership | S12d T1 aggregate compared with accessible S12c inventory and S12e physical-ID list | Reconcile only from available source lists; do not infer missing IDs from the aggregate |

For changeset capture, WorkspaceImage creates this.local.createSession() without a table filter (line 348) and prepareMerge() returns the unfiltered changeset (lines 966–984); SqliteSessionWorkspacePort applies those deltas at checkpoint (line 556). Thus checked is the write-policy/mergeability allowlist, not the changeset table filter. Because changesets are unfiltered, the explicit prepareMerge refusal is necessary: the scoped local append may succeed, but an audit row on an unsupported trigger schema must not publish. The focused regression requires that refusal and unchanged business/history/version/receipt state. Trigger DML still enters write policy with a non-null source and is not covered by the top-level history exception (sqlite-workspace-image.ts:429–465).

CONTROL-read verification: row 405 is Flip-owned and belongs to the C Session/workspace numbering route (recorded above at lines 252, 276, and 298). The focused command npm exec -- vitest run packages/storage/src/sqlite-session-workspace.test.ts -t 'direct XF200 CONTROL read' passed 2 tests / 44 skipped. The same-owner case reads CONTROL before reserving, rolls back nested business savepoints, and checkpoints successfully; the separate Session case still rejects an overlapping NumberingTable token change. The merged-tip row-405 Playwright regression also exercises a keyed TableEvaluator CONTROL read before AUTO_NUMBER reservation, then verifies rollback and no number reuse.

Discovery reconciliation: S12c's available inventory has the Class, Owner, File, Line, Title, Error, and Disposition source list; the accessible S12e residual table enumerates 44 unique physical Owner=Flip IDs. S12d T1 records an aggregate of 46 unobserved Flip cases, but the S12d verdict.csv, chunk results, and per-case list are absent. The available list confirms the 44 accessible IDs but cannot identify or classify the other two; U2 rows 759/761 remain an unverified hypothesis, not an explanation. No IDs are invented.

At the pre-rerun checkpoint, dispositions were 42 closed / 24 B / 14 A / 1 C-open (U2 row 760 pending rerun); the 55-row discovery subset was 28 closed / 20 B / 7 A / 0 C-open; the 44-row accessible Flip subset was 22 closed / 8 B / 14 A / 0 C-open. The 46-versus-44 membership gap remains explicit; it does not reopen already classified ledger rows.

Fetched remote `400a75e2` reported that a no-op trigger on xtea_app_history allowed the operation to complete and publish business/version/history rows, reasoning that the SQLite changeset is unfiltered. That behavior conflicts with the existing unsupported-schema mergeability invariant and is not adopted. The regression preserves the committed-data and receipt assertions while requiring the current branch's `prepareMerge` guard to reject an audit row on an unsupported trigger schema with zero commits and unchanged durable business/history/version/receipt effects. The trigger-configuration cases use fresh X-Xtea-Tab values so each WorkspaceImage receives the intended schema. At this checkpoint the no-publication browser assertion and focused storage regressions were pending; the completed rerun is recorded below.
This unit reproduction invokes the real `currentApplicationRevision()` and workspace `reserveEvaluatorNumbers()` methods, but does not run the complete guest-script `TableEvaluator.insert()` route. It reproduces the owner-read/reservation conflict at the storage dependency boundary. No rows were allocated twice: the owner reservation remains committed through savepoint rollback, and the independent reservation remains a conflict. The later guest-route regression and current merged-tip evidence follow below; the discovery artifact discrepancy remains unresolved as documented above.

### Historical follow-up at `55925b7b`

The branch was fetched and fast-forwarded from `427f2aee` to `55925b7b`; the concurrent tip changed the task record only. The latest remote is preserved. No new PR was created.

| Area | Fresh evidence |
| --- | --- |
| Keyed CONTROL → direct XF200 Evaluator AUTO_NUMBER | The regression uses the documented guest API `createTableEvaluator(NumberingTable)`, `addKeyValue('IDNUMBER', 'PLAIN')`, `select()`, and `next()`. `IDNUMBER` is the fixture's NumberingTable primary key and `PLAIN` is seeded; this is a valid keyed TableEvaluator read, not an unfiltered TableOperator substitute. It precedes the existing Evaluator insert, business rollback, and no-reuse assertions. `table-evaluator.spec.ts` passed 11/11 ON and 11/11 OFF, including this case. |
| Reservation boundary and independent conflict | `sqlite-session-workspace.test.ts` passed 46/46 ON and 46/46 OFF. The owned CONTROL token advance survives nested business/savepoint rollback; the independent Session reservation still advances the token and makes the owner conflict. |
| Row 752 / I04 | `table-evaluator.spec.ts` passed 11/11 ON and 11/11 OFF; the existing denial/read/wait/cancel assertions were unchanged. Direct consumers OFF (`application-execution.test.ts`, `application-subdb-evaluator.test.ts`, `application-table-evaluator.test.ts`, `application-numbering.test.ts`) passed 254/254 across four files. The ON/OFF Playwright server markers confirmed the preloader was active; guard logs had 0 events. |
| Numbering browser setup | The fresh pre-repair Playwright trace showed setup POST/PUT/apply/seed responses 201/200/200/201, successful 200 page/API reads, then browser `pageError`: `Cannot read properties of null (reading 'useState')` in `index-BR78PEj4.js`; the page snapshot remained on the workspace loading state, so the design link never rendered. The bundle map contained two physical React and ReactDOM copies (`apps/web/node_modules` and root `node_modules`); both were 19.3.0 but resolved to different module identities. The lockfile contains only root `node_modules/react` and `node_modules/react-dom`. The untracked workspace copies were moved outside the repo to `/home/ubuntu/.devin-files/s12e-react-duplicate-backup`; root and app resolution then matched, and the rebuilt bundle map contained one React/ReactDOM copy each. With no tracked Vite change, `numbering.spec.ts` passed 1/1 ON and 1/1 OFF, so its numbering assertions executed. |
| Row 760 / source-backed oracle | The pinned XEAD Driver source remains unchanged: `Session.java:695–704, 3759–3772` uses a separate auto-commit Session connection; `XFTableOperator.java:669–696` executes on the selected Session connection. The fixture commits seed ID 1 before the separate ID 3 Session write. Fresh focused Playwright: ON 0/1 at `table-operator-reads.spec.ts:525` (`audit unavailable` expected, `not authorized` actual), OFF 1/1. The test file and its final data/history/version assertions are unchanged. The current denial chain is the fail-closed workspace policy described in the Row 760 table above; the older direct authorizer log is inherited, not a fresh trace. No policy or assertion was weakened to turn this into a pass. |
| Final build and selected browser checks | ON build: `✔ Build complete in 1857ms`, 302 files, `extractionVerified: true`; full `table-evaluator.spec.ts` passed 11/11 ON and OFF after the environment repair. After removing the local host override, clean build: `✔ Build complete in 1744ms`, 302 files, `extractionVerified: true`; selected clean-source OFF Playwright (`table-evaluator.spec.ts` + `numbering.spec.ts`, `--workers=1`) passed 12/12. Both runs recorded 0 guard events; the browser preloader marker included `list-scan-server.mjs`. |
| Final static check | `npm run check` exited 0: `Found 0 errors and 16 warnings in 1566 files (267ms, 8 threads)`. |

### Latest follow-up after `b17d6abb`

The concurrent host-history change scopes the history-table authorizer exception to internal append calls only. The trigger remains executable and reports its actual `audit unavailable` error. The pre-fix ON repro at 55925b7 returned `not authorized`; after merge, `table-operator-reads.spec.ts` passed 4/4 ON and 4/4 OFF, including row 760. Assertions and source-backed Session ordering are unchanged.

| Check | Result |
| --- | --- |
| `table-evaluator.spec.ts` + `numbering.spec.ts`, ON | 12/12; guard events 0. |
| Direct storage/runtime consumers OFF | Vitest reported 6 files and 334 tests passed from the seven explicitly selected files. |
| Clean build and selected OFF browser cases | Build completed in 1823ms; 302 files, extraction verified. `table-evaluator.spec.ts`, `numbering.spec.ts`, and `table-operator-reads.spec.ts`: 16 passed; guard events 0; server preloader marker present. |
| `npm run check` | `pass: All 1632 files are correctly formatted (647ms, 8 threads)`; `Found 0 errors and 16 warnings in 1566 files (268ms, 8 threads)`; exit 0. |

At that merged-tip checkpoint, the 81-row ledger was **42 closed, 24 reassigned to B, 14 to A, and 1 C-open (U2 row 760 pending re-verification)**. The 55-row subset was 28 closed, 20 B, 7 A, 0 C-open; the accessible 44-ID inventory was 22 closed, 8 B, 14 A, 0 C-open. The 46-versus-44 discovery discrepancy remains unresolved because raw T1 artifacts are unavailable; no missing IDs were searched for or guessed. No whole suite, `npm run gate`, or visual review was run.

### Final review verification on merged tip

Row 405 is a Flip-owned Area C Session/workspace numbering case. The focused Playwright selection `direct XF200 Evaluator AUTO_NUMBER survives a business rollback without key reuse` passed ON 1/1 (`1 passed (6.1s)`) and OFF 1/1 (`1 passed (6.0s)`). Its guest script performs a keyed NumberingTable `TableEvaluator` read before AUTO_NUMBER insertion, rolls back the first generated write, and verifies that the following insert receives `N001` without reuse. ON used `XTEA_S12_FORCE_HOST=1` and the temporary local host opt-in; after removing that hook, the clean build passed (`✔ Build complete in 2052ms`, 302 files, `extractionVerified: true`) and the OFF test ran with the force variable unset. No `apps/server/src/app.ts` change is committed. A separate guard recorder was not activated for this row-405 run, so it is not zero-guard evidence.

The remote `400a75e2` result confirms that `#checked` does not filter the SQLite changeset, but its successful-publication policy conflicts with the existing unsupported-schema mergeability invariant. The scoped host-only history capability remains narrow, and the `prepareMerge` guard refuses unsupported trigger-bearing schemas; the regression preserves committed-data and receipt assertions and verifies no business, version, history, or receipt state is published. Trigger-originated writes and history UPDATE/DELETE remain denied.

Before the final strict row-760 rerun, counts were 81-row ledger **42 closed / 24 B / 14 A / 1 C-open**, 55-row discovery subset **28 / 20 / 7 / 0**, and accessible 44-ID Flip subset **22 / 8 / 14 / 0**. The aggregate 46-versus-44 discrepancy remains unresolved: S12d's verdict, chunk, and per-case artifacts are unavailable; the accessible source list contains 44 IDs. No missing IDs or U2 explanation are inferred.

The following containing-file report is preserved from the concurrent upstream branch at the permissive `400a75e2` behavior; it does not verify the stricter no-publication assertion required here.

The current counts remain 81-row ledger **43 closed / 24 B / 14 A / 0 C-open**, 55-row discovery subset **28 / 20 / 7 / 0**, and accessible 44-ID Flip subset **22 / 8 / 14 / 0**. The aggregate 46-versus-44 discrepancy remains unresolved: S12d's verdict, chunk, and per-case artifacts are unavailable; the accessible source list contains 44 IDs. No missing IDs or U2 explanation are inferred.

### Remote containing-file ON/OFF report at permissive `400a75e2` (historical; not current verification)

Both builds and all four browser invocations used Node 24.22.2 and `--workers=1`. The ON build used a temporary local opt-in in `apps/server/src/app.ts` with `XTEA_S12_FORCE_HOST=1`; that hook was removed before the clean OFF build, and neither the hook nor recorder instrumentation is committed.

| Containing file | Forced ON | Switch OFF | Active recorder events |
| --- | --- | --- | --- |
| `tests/e2e/table-evaluator.spec.ts` | 11 passed (18.3s) | 11 passed (18.9s) | ON: 0; OFF: 0 |
| `tests/e2e/table-operator-reads.spec.ts` | 4 passed (11.6s) | 4 passed (11.1s) | ON: 0; OFF: 0 |

The Evaluator file includes row 405's keyed CONTROL read before AUTO_NUMBER reservation; that test passed in both full-file runs, and the ON recorder observed 0 events across the file, including row 405. The TableOperator file includes the row-760 host-history regression; it passed in both modes, with its ON trigger-originated-write and successful-history-append assertions exercised under the forced switch.

For these runs, temporary instrumentation in `tests/e2e/support/list-scan-server.mjs` subscribed in the server process to `xtea.owner-close.unported`. Each run wrote an activation sentinel with `hasSubscribers: true`; both ON sentinels recorded `force: "1"`, and the OFF sentinels recorded no force value. The event counts above count actual channel publications, not missing log files. The ON build completed in 1799ms (302 files, `extractionVerified: true`); the clean OFF build completed in 1760ms (302 files, `extractionVerified: true`).

That remote report counted 43 closed / 24 reassigned to B / 14 reassigned to A / 0 C-open while accepting successful trigger-bearing publication. The local strict rerun below uses the no-publication assertion; the separate 46-versus-44 discovery discrepancy and its unverified membership remain unchanged.

### Final strict row-760 verification

The strict row-760 test passed with the switch forced ON, requiring the unsupported-schema checkpoint failure, zero commits, and unchanged business/history/version/receipt state. The top-level history append still reaches the trigger; the existing mergeability invariant rejects publication for the unsupported trigger schema. Trigger-originated writes remain denied. The original user-facing committed-data/receipt assertions remain intact; the unsupported-schema refusal is described here as the existing implementation invariant, not as a direct user quote.

| Check | Result |
| --- | --- |
| Build with temporary local host hook | `✔ Build complete in 1915ms`; `extractionVerified: true`; exit 0. |
| Strict row 760, ON, focused with verified recorder | 1 passed (`1 passed (8.2s)`); the pre-initialized guard log remained at 0 events. |
| Server preload proof | One server-process record confirmed `forceHost: "1"`, the configured guard-log path, and `recorderPreloadInNodeOptions: true`; proof: `/home/ubuntu/.devin-files/s12e-row760-preload-proof.jsonl`. The initialized guard log `/home/ubuntu/.devin-files/s12e-row760-final.guard.jsonl` contains 0 lines. |
| `table-operator-reads.spec.ts`, ON / OFF | 4/4 ON (`4 passed (18.9s)`); 4/4 OFF (`4 passed (13.3s)`). |
| Trigger-policy selections in `sqlite-session-workspace.test.ts`, OFF | 2 passed / 46 skipped (`Test Files 1 passed`; `Tests 2 passed | 46 skipped`). |
| Keyed CONTROL-read → AUTO_NUMBER rollback/no-reuse case, ON / OFF | 1/1 ON (`1 passed (5.9s)`); 1/1 OFF (`1 passed (6.2s)`). |

The first post-edit OFF containing-file attempt exposed that `xtea_workspace_receipts` does not exist in switch-OFF databases. The test snapshot now queries receipts only in the forced-ON run; no product behavior changed, and the final ON/OFF runs above passed. The temporary `apps/server/src/app.ts` host hook was removed before commit. The final `npm run check` result is reported with this checkpoint.

The 81-row ledger is now **43 closed / 24 B / 14 A / 0 C-open**. The 55-row discovery subset remains **28 / 20 / 7 / 0**; the accessible 44-ID Flip subset remains **22 / 8 / 14 / 0**. The 46-versus-44 historical membership gap remains unresolved because the raw T1 artifacts are unavailable.

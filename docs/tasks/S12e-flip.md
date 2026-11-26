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

The initial Area C set was 73 Flip candidates plus eight explicitly assigned U2 rechecks `449, 716, 719, 720, 721, 759, 760, 761` (**81 rows**). These U2 rows remain assigned even where earlier targeted evidence exists because the handoff requires current rechecks. Row 12 remains W7-owned and is not included in Area C closure counts. After the first 18-row Flip chunk, six candidates closed and 12 failed; the containing-file rerun reassigns row 232 to Area B, leaving 12 closed, three still failing in Area C, 11 reassigned, and 55 Flip candidates pending within the original 81-row set.

| Explicit U2 row | Prior disposition / current rerun |
| ---: | --- |
| 449 | Stale cursor 409 after cancel; ON rerun passed. |
| 716 | Browser recertification after SQL context refresh; ON rerun passed. |
| 719 | Read-only CONTROL outcome; ON rerun fails because `Remote controls read-only` status is missing after start/settle. Area C owns the SQL/sub-DB route. |
| 720 | Applied snapshot outcome; ON rerun passed. |
| 721 | Read-only history outcome; ON rerun passed. |
| 759 | Public construction exception; the selected raw/generated TableOperator browser case passed ON. |
| 760 | Source decision below; committed seed and mode-aware fixture remain. ON still fails at the downstream audit-fault assertion; OFF passed in the prior containing-file run. |
| 761 | Browser retest; ON rerun passed. |

### Current per-row disposition

| Disposition | Rows | Count |
| --- | --- | ---: |
| Closed in this handoff | U2 449, 716, 720, 721, 759, 761; Flip 6, 152, 219, 238, 283, 374 | 12 |
| Still failing; Area C owns | U2 719 (read-only CONTROL status absent), U2 760 (`hostFault` expected `audit unavailable`, received `not authorized`), Flip 282 (listing query count expected 3, received 2 at `initial-listing.spec.ts:74`) | 3 |
| Reassigned to Area B: retained screens / history journeys | Flip 151 (copied tab did not show the live-execution message at `concurrency-recovery.spec.ts:151`), 155 (loaded-membership summary absent at `d13-review.spec.ts:19`), 218 (owner logout expected 200, received 401 at `filter-history.spec.ts:420`), 232 (concurrent child edit: expected `別の画面`, received `Not committed; pending work retained` at `header-detail.spec.ts:92`) | 4 |
| Reassigned to Area A: malformed-report outcomes | Flip 367, 368, 369, 370, 371, 372, 373; diagnostics are missing from the expected pending dialog or rendered dialog (`malformed-report.spec.ts:94,110`) | 7 |
| Pending current rerun | Flip 405–419, 553–555, 562, 668–671, 675–690, 693–695, 697–699, 702, 709–711, 715, 752–756 | 55 |
| Outside Area C (W7-owned) | 12 (not part of this area's 81-row set) | 0 |

The earlier row 232 fixture-setup failure was missing `X-Xtea-Record-Attempt`; that setup is now present. The current row 232 test is the batch-editor/concurrent-child-edit case at `header-detail.spec.ts:8`; focused ON reaches its final conflict assertion and fails because it expects `別の画面` but receives `Not committed; pending work retained` at line 92. The containing file passes OFF (3/3). Its retained drafts and concurrent-child conflict outcome are assigned to Area B; no assertion was changed.

The previous checkpoint incorrectly mapped the native header/detail test to row 232. The CSV's physical line 233 is that native test. Before the generic header fix, its Playwright trace showed a 422 reply with `action: headerRow` and the workspace-unavailable message. `WorkspaceExecution.header` admitted tabs, queries, checks, row returns and buttons but not row/link/prompt actions (`application-workspace-execution.ts:413–453`), while the registered XF300 frame validates and handles those actions (`application-execution.ts:1573, 7934–7950`). The workspace adapter now admits valid `headerRow`, `headerLink` and `headerPrompt` replies to that existing validation. The row 233 focused ON case passes 1/1 afterward; this row was not in the initial 81-row residual set.

The containing-file ON run also exposed physical CSV line 234 (`common child XF310...`): expected `Later row rejected` inside detail row 2 at `header-detail.spec.ts:367–370`, but no row-local alert was present. The containing file passes OFF. This is an error-presentation/reporting outcome assigned to Area A; row 234 was not in the initial 81-row residual set and is tracked as a supplemental discovery, not silently added to its denominator.

### Flip candidate chunk A — switch ON, workers=1

`npm run build` passed (`✔ Build complete in 1755ms`), then 18 selected CSV candidates ran across the containing files. Six passed: 6, 152, 219, 238, 283, 374. Twelve failed: 151, 155, and 218 were reassigned to Area B for retained-tab/list/history journeys; 367–373 to Area A for malformed-report diagnostic rendering; 232 and 282 initially remained Area C. The later containing-file rerun reassigns 232 to Area B; row 282 remains an Area C failure. Row 234 is a separate, supplemental Area A discovery from the containing-file run. The guard recorder produced no file and appends only on a hit: 0 ordinary-path guard events in chunk A.

## Row 760 source decision

The pinned original Driver source settles the oracle: Session SQL uses a separate auto-commit connection and must not rely on the owner's uncommitted row. In `Session.java`, lines 695–704 describe/create the manual-commit and separate auto-commit connections; lines 3759–3772 pass `true` in both Session `createTableOperator` overloads. In `XFTableOperator.java`, lines 669–696 select the auto-commit Session connection for the main database and execute SQL on that selected connection. JavaDB's default isolation is documented as `TRANSACTION_READ_COMMITTED` at `Session.java:695–697`.

Pinned source: [Session.java](https://github.com/xead/XeadDriver/blob/6c077773b74c6d7dbcc253835cf8d347e4ffb1ef/src/xeadDriver/Session.java) and [XFTableOperator.java](https://github.com/xead/XeadDriver/blob/6c077773b74c6d7dbcc253835cf8d347e4ffb1ef/src/xeadDriver/XFTableOperator.java). This is not an open source question. Row 760 seeds ID 1 through a separate committed XF000 run before the scenario, so its Session SQL duplicate rejection no longer depends on seeing an owner's uncommitted row.

The remaining mode-dependent order for the separate ID 3 Session write is explained by the workspace's snapshot contract, not by different Session routing: the root's duplicate/replay rejections set `WorkspaceImage.#full` when `execute` returns `-1` (`sqlite-workspace-image.ts:446–479`); in that mode `validate` scans `xtea_app_history` (`:512–524`), while `executeTableOperator` writes an audit row (`application-table-operator.ts:1312–1321`). A Session-lane write before the owner checkpoint therefore changes a full-scan dependency and the owner receives the observed 409 `Not committed; pending work retained`; `SqliteSessionWorkspacePort.commit` validates before applying the changeset and maps `DependencyConflict` to `merge-conflict` (`sqlite-session-workspace.ts:423–466`). This is an expected conflict in this fixture, not evidence that independent Session SQL was routed through the owner. The current environment-dependent order is still in the test. Next, remove that branch by placing the ID 3 Session write in a separate XF000 run after the owner root commits, and assert its independent receipt in ON mode while preserving the final data/history/version assertions. That setup change is not yet implemented.

## Change → consumer → test

| Change | Consumer / invariant | Test |
| --- | --- | --- |
| `WorkspaceExecution.header` admits documented XF300 `headerRow`, `headerLink`, and `headerPrompt` replies to the frame's existing source/selection validation | `BorrowedXf000Execution` dispatches XF300 through the registered header callback; `ScriptLauncher` emits these header actions | `tests/e2e/header-detail.spec.ts`, physical CSV line 233; focused ON 1/1 passed after the fix |
| Switch-OFF header/runtime compatibility remains on the existing execution path | `ApplicationStore` and borrowed XF000/XF300 execution consumers with `XTEA_S12_FORCE_HOST` unset | `npx vitest run packages/storage/src/application-header-key-input.test.ts packages/storage/src/application-execution.test.ts`: 2 files / 357 tests passed |
| Row 760: seed ID 1 in a separate committed XF000 run; current fixture still has a mode-dependent ID 3 Session-write order, pending replacement with a separate post-commit Session run | `ApplicationSessionWorkspaces.register` supplies `createIndependentOperators`; Session SQL must use committed visibility, and an independent receipt must not be conflated with the owner's pending snapshot | `tests/e2e/table-operator-reads.spec.ts`; existing W4 coverage in `packages/storage/src/application-table-operator.test.ts` |

## Staged evidence

| Step | Required scope | Result |
| --- | --- | --- |
| 1 | Focused failing cases, switch ON | Row 760 committed-seed case: 0/1 passed at `hostFault` (`audit unavailable` expected, `not authorized` received). Physical CSV row 232: 0/1 passed at `header-detail.spec.ts:92` (`別の画面` expected, `Not committed; pending work retained` received). Physical CSV row 233 after the XF300 header fix: 1/1 passed. Recorder output was absent in these runs (0 owner-close guard events). |
| 2 | Containing test file, ON and OFF | `table-operator-reads.spec.ts`: committed-seed ON 3/4 and OFF 4/4; row 760 remains at `hostFault`. `header-detail.spec.ts`: ON 1/3 passed (row 233); row 232 failed on the conflict message and row 234 on row-local error presentation. OFF 3/3 passed. Recorder output was absent (0 owner-close guard events). |
| 3 | Directly affected consumers, OFF | Row 760 consumers: `npx vitest run packages/storage/src/application-table-operator.test.ts packages/storage/src/sqlite-session-workspace.test.ts`: 2 files / 65 tests passed. XF300/runtime consumers: `npx vitest run packages/storage/src/application-header-key-input.test.ts packages/storage/src/application-execution.test.ts`: 2 files / 357 tests passed. Both OFF; 0 owner-close guard events. |
| 4 | `npm run build`, then selected Playwright cases with `--workers=1` | After the XF300 adapter change, `npm run build` passed (`✔ Build complete in 1768ms`). The focused row 233 browser case passed ON 1/1; the full `header-detail.spec.ts` run was ON 1/3 and OFF 3/3 as recorded in Step 2. The focused row 232 ON case failed at its unchanged conflict assertion. 0 owner-close guard events. |
| Supplemental | Assigned U2 browser cases, ON, `--workers=1` | 8 selected cases: 6 passed / 2 failed in 37.1s. Passed 449, 716, 720, 721, 759, 761. Row 719 first failed at `subdb-apply.spec.ts:99`: expected `Remote controls read-only`, but the status element was absent. Row 760 first failed at `table-operator-reads.spec.ts:474`: expected `audit unavailable`, received `not authorized`. Guard recorder produced no file; it appends only on a guard event, so 0 ordinary guard hits. |
| Flip chunk A | `npm run build`, then 18 selected inventory candidates ON, `--workers=1` | 6 passed / 12 failed in 2.5m. Passed 6, 152, 219, 238, 283, 374. Initial failures: Area B 151,155,218; Area A 367–373; Area C 232,282. Row 232 was subsequently reassigned to Area B after the containing-file rerun. No guard log / 0 hits. |
| Row 760 diagnostic | `npm run build`, then only the row 760 Playwright case ON with SQL-authorizer trace enabled | Build passed (`✔ Build complete in 1828ms`). The focused case still failed at `hostFault`; trace emitted `[WebServer] {"tag":"xtea-s12-auth-deny","policy":"scope","code":18,"table":"xtea_app_history","column":null,"schema":"main","trigger":null}`. This proves a SQL policy scope denied an INSERT on `xtea_app_history` before a trigger program was named; it does not identify which scope denied it. The diagnostic instrumentation was removed. |
| Final | `npm run check` | Passed, exit 0: `Found 0 errors and 17 warnings in 1566 files (306ms, 8 threads)`. |

Owner-close guard hits: 0 across all recorded runs. Current counts within the original 81-row assignment are 12 closed, 3 still failing in Area C, 11 reassigned to Areas A/B, and 55 Flip candidates pending. Supplemental CSV line 234 is an additional Area A containing-file discovery outside that denominator; line 233 passed after the generic XF300 adapter fix. No row is closed from aggregate totals alone.

Initial baseline run after the user restored the lockfile-aligned dependency tree: `npm run build` passed on Node `v24.22.2`. The first focused ON Playwright attempt could not launch because Chromium was absent; after installing the Playwright Chromium browser, the original row 760 case reached the switched host and failed at `waiting.logs`: expected `primary-key`, received `[]`. A committed-seed attempt with the independent Session write before owner commit returned 409 `Not committed; pending work retained`; the final fixture puts that write after the owner commit only in ON mode and preserves the original write-before-commit ordering in OFF mode. The direct-read and committed-seed variants both reached the downstream host-fault control in ON mode but returned `not authorized` instead of the expected `audit unavailable`; that failure's cause is not established. The Playwright recorder showed no guard events.

## Current checkpoint status

The row 760 committed-seed ON case still fails at the later audit-fault control with `not authorized` before final physical-data assertions. The row 233 native XF300 path now passes after admitting the documented header reply. Physical CSV row 232 remains a switch-ON failure owned by Area B (concurrent child-edit conflict message); supplemental row 234 is an Area A row-local error-presentation failure. `header-detail.spec.ts` passes 3/3 OFF and 1/3 ON. The selected U2 run passed 6/8; row 719 lacks the read-only status and row 760 retains the audit-fault mismatch. The first Flip chunk passed 6/18; the other candidate chunks remain pending.

### Row 760 diagnostic status

The denial is narrowed but not fully diagnosed. The SQL-authorizer trace identifies an active scope denying an INSERT to `xtea_app_history` (`SQLITE_INSERT` is action code 18); it rules out a credential-policy denial and indicates that the trigger did not execute in this attempt (`trigger:null`). `WorkspaceImage.#writePolicy` permits history INSERT only when the table is in `#checked`; `checkMergeTable` rejects tables with triggers and `#installCounters` skips tables it cannot validate. This is the leading code path, but the trace did not identify the scope, and I have not captured whether this test's `WorkspaceImage` was created from a base containing `broken_audit`. `ApplicationStore.withRuntime` can reuse a `RuntimeSession` for a client/project when definition and identity are unchanged (`packages/storage/src/index.ts:1735–1753`), while `SqliteSessionWorkspacePort.#issue` reuses `state.image` after its first borrow (`sqlite-session-workspace.ts:162–169`). The test creates the trigger only after the root and D16 calls. The next discriminating evidence is the actual session/image lifetime plus `#checked.has('xtea_app_history')` at denial. Do not label this candidate confirmed yet.

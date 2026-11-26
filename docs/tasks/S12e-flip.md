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
| 760 | Source decision below; committed seed and a separate post-owner-commit XF000 Session writer are in the fixture. ON still fails at the downstream audit-fault assertion; the new independent-receipt assertion passed before that failure. |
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

The environment-dependent write order is removed. The owner root now commits before the ID 3 Session write; a separate XF000 run invokes `session.createTableOperator` after that owner commit in both modes. This reflects the original Driver's separate auto-commit Session connection (`Session.java:695–704, 3759–3772`; `XFTableOperator.java:669–696`) without making the two runs assert different connection ordering. The switch-OFF fixture explicitly calls `instance.commit()` after that Session statement because the OFF path bypasses the workspace execution branch that supplies `independentOperators` (`index.ts:2420–2428, 2462–2465`); an OFF rerun without this commit left ID 3 unpersisted. The ON fixture does not owner-commit the Session statement and asserts that it adds one durable independent receipt with `changedRows: 1` and `auditRows: 1`. The existing final physical-data, history and version assertions are unchanged. The focused ON run passed the new Session-result and receipt assertions before reaching the still-failing `hostFault` assertion.

## Change → consumer → test

| Change | Consumer / invariant | Test |
| --- | --- | --- |
| `WorkspaceExecution.header` admits documented XF300 `headerRow`, `headerLink`, and `headerPrompt` replies to the frame's existing source/selection validation | `BorrowedXf000Execution` dispatches XF300 through the registered header callback; `ScriptLauncher` emits these header actions | `tests/e2e/header-detail.spec.ts`, physical CSV line 233; focused ON 1/1 passed after the fix |
| Switch-OFF header/runtime compatibility remains on the existing execution path | `ApplicationStore` and borrowed XF000/XF300 execution consumers with `XTEA_S12_FORCE_HOST` unset | `npx vitest run packages/storage/src/application-header-key-input.test.ts packages/storage/src/application-execution.test.ts`: 2 files / 357 tests passed |
| Row 760: seed ID 1 in a committed XF000 run; run the ID 3 Session write through a separate post-owner-commit XF000 function, committing it through the legacy owner only when the switch is OFF; assert its durable independent receipt ON | `ApplicationSessionWorkspaces.register` supplies `createIndependentOperators` in workspace mode; Session SQL uses its separate auto-commit connection and its receipt is independent of the owner's commit | `tests/e2e/table-operator-reads.spec.ts`; existing W4 coverage in `packages/storage/src/application-table-operator.test.ts` and `packages/storage/src/sqlite-session-workspace.test.ts` |

## Staged evidence

| Step | Required scope | Result |
| --- | --- | --- |
| 1 | Focused failing cases, switch ON | Current row 760 committed-seed case with separate Session writer: 0/1 passed at `table-operator-reads.spec.ts:523` (`audit unavailable` expected, `not authorized` received); its new result and durable-receipt assertions passed first. Physical CSV row 232: 0/1 passed at `header-detail.spec.ts:92` (`別の画面` expected, `Not committed; pending work retained` received). Physical CSV row 233 after the XF300 header fix: 1/1 passed. Recorder output was absent in these runs (0 owner-close guard events). |
| 2 | Containing test file, ON and OFF | `table-operator-reads.spec.ts`: with the source-backed separate Session writer, ON 3/4 (row 760 still fails at `hostFault`) and OFF 4/4; the OFF-only owner commit in the writer preserves row ID 3. `header-detail.spec.ts`: ON 1/3 passed (row 233); row 232 failed on the conflict message and row 234 on row-local error presentation. OFF 3/3 passed. Recorder output was absent (0 owner-close guard events). |
| 3 | Directly affected consumers, OFF | Row 760 consumers: `npx vitest run packages/storage/src/application-table-operator.test.ts packages/storage/src/sqlite-session-workspace.test.ts`: 2 files / 65 tests passed. XF300/runtime consumers: `npx vitest run packages/storage/src/application-header-key-input.test.ts packages/storage/src/application-execution.test.ts`: 2 files / 357 tests passed. Both OFF; 0 owner-close guard events. |
| 4 | `npm run build`, then selected Playwright cases with `--workers=1` | After the XF300 adapter change and removal of temporary row-760 tracing, `npm run build` passed (`✔ Build complete in 1857ms`). The focused row 233 browser case passed ON 1/1; the full `header-detail.spec.ts` run was ON 1/3 and OFF 3/3 as recorded in Step 2. The focused row 232 ON case failed at its unchanged conflict assertion. The row-760 containing file was ON 3/4 and OFF 4/4. 0 owner-close guard events. |
| Supplemental | Assigned U2 browser cases, ON, `--workers=1` | 8 selected cases: 6 passed / 2 failed in 37.1s. Passed 449, 716, 720, 721, 759, 761. Row 719 first failed at `subdb-apply.spec.ts:99`: expected `Remote controls read-only`, but the status element was absent. Row 760 first failed at `table-operator-reads.spec.ts:474`: expected `audit unavailable`, received `not authorized`. Guard recorder produced no file; it appends only on a guard event, so 0 ordinary guard hits. |
| Flip chunk A | `npm run build`, then 18 selected inventory candidates ON, `--workers=1` | 6 passed / 12 failed in 2.5m. Passed 6, 152, 219, 238, 283, 374. Initial failures: Area B 151,155,218; Area A 367–373; Area C 232,282. Row 232 was subsequently reassigned to Area B after the containing-file rerun. No guard log / 0 hits. |
| Row 760 diagnostic | `npm run build`, then only the row 760 Playwright case ON with temporary SQL-authorizer/workspace-image tracing | Build passed (`✔ Build complete in 1775ms`). The failing hostFault created workspace image 4 after `broken_audit` was present: `historyTrigger:true`; `#installCounters` skipped `xtea_app_history` because `checkMergeTable` rejected its trigger-bearing schema, leaving `historyChecked:false`. `WorkspaceImage.#writePolicy` then returned `SQLITE_DENY` for `SQLITE_INSERT` (`code:18`) on `xtea_app_history`; the denying authorizer scope was index 0, source `(code, table, _column, schema, trigger) => this.#writePolicy(code, table, schema, trigger)`. Thus the workspace policy blocks the statement before SQLite can execute the injected trigger and raise `audit unavailable`. Temporary tracing was removed; no assertion was changed. Guard recorder produced no file (0 owner-close guard events). |
| Final | `npm run check` | Passed, exit 0: `Found 0 errors and 17 warnings in 1566 files (306ms, 8 threads)`. |

Owner-close guard hits: 0 across all recorded runs. Current counts within the original 81-row assignment are 12 closed, 3 still failing in Area C, 11 reassigned to Areas A/B, and 55 Flip candidates pending. Supplemental CSV line 234 is an additional Area A containing-file discovery outside that denominator; line 233 passed after the generic XF300 adapter fix. No row is closed from aggregate totals alone.

Initial baseline run after the user restored the lockfile-aligned dependency tree: `npm run build` passed on Node `v24.22.2`. The first focused ON Playwright attempt could not launch because Chromium was absent; after installing the Playwright Chromium browser, the original row 760 case reached the switched host and failed at `waiting.logs`: expected `primary-key`, received `[]`. A committed-seed attempt with the independent Session write before owner commit returned 409 `Not committed; pending work retained`; that result was traced to the full-snapshot dependency on `xtea_app_history` and was not evidence of owner/session connection aliasing. The current fixture no longer uses environment-dependent ordering: the ID 3 Session statement runs in a separate XF000 function after the owner commits, with the ON path asserting its durable independent receipt. The host-fault mismatch remains as described below.

## Current checkpoint status

The row 760 committed-seed ON case still fails at the later audit-fault control with `not authorized` before final physical-data assertions. Its separate Session-write result and durable-receipt checks pass first. The row 233 native XF300 path now passes after admitting the documented header reply. Physical CSV row 232 remains a switch-ON failure owned by Area B (concurrent child-edit conflict message); supplemental row 234 is an Area A row-local error-presentation failure. `header-detail.spec.ts` passes 3/3 OFF and 1/3 ON. The selected U2 run passed 6/8; row 719 lacks the read-only status and row 760 retains the audit-fault mismatch. The first Flip chunk passed 6/18; the other candidate chunks remain pending.

### Row 760 diagnostic status

The denial path is verified for the reported row 760 scenario: the Playwright server trace shows workspace image 4 was created with the injected history trigger present; `checkMergeTable` rejected the trigger-bearing history table and `#installCounters` left it out of `#checked`; the image's `#writePolicy` then denied the history INSERT through the exact active SQL-authorizer scope. The `broken_audit` SQLite trigger therefore never ran. This is a fault-injection path, not an ordinary successful TableOperator path; owner-close guard events remained zero. The remaining decision is how to preserve the existing `audit unavailable` fault oracle while keeping the unported-trigger guard and the workspace's merge safety. Do not simply admit all trigger-bearing tables or change/retarget the assertion.

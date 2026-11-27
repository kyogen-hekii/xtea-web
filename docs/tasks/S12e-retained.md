# S12e — retained screens (Area B)

Base: `origin/task/s12b-compose` at `b35ea779dc2aa3fdd29a459c11efab215a6addba`.
Branch: `devin/s12e-retained`.

The host switch remains publicly OFF. The temporary local
`XTEA_S12_FORCE_HOST` `createApp` override was used only for forced-ON
reproductions, then removed before final checks; it is absent from the worktree.

## Authoritative current status — bounded assigned-row recheck

The current unique assigned-row ledger is **162 IDs: 111 closed, 51 open**.
The pushed `9102ac54` checkpoint began at 84 closed / 78 open. I reran exactly
those 78 then-open IDs from the ledger and CSV; 27 passed and 51 failed. The
two BYTEA rows 381–382 were subsequently rechecked and closed in both switch
modes. Older checkpoint totals and the detailed ledger below are historical,
not a second current count.
This run used tree `9102ac54`; it preceded the newly fetched remote commits
`372a37a6` and `a6a94c6b`, whose retained-CHECK changes are not included in
these results.

The bounded run used the rebuilt forced-ON server, `--workers=1`, exact CSV
title filters, and the verified recorder across 23 groups. It executed 98
tests total (78 assigned plus 20 O01 prerequisites); 27 assigned cases passed
and 51 failed. All 23 per-group guard logs were parsed: 0 events and 0 invalid
lines. The recorder positive control passed 24/24 and emitted six real events.
Group files and raw logs are under
`.orchestration/s12e-retained/recheck78-verified-final-*`; group IDs are in
`recheck78-verified-final-groups.tsv`. O01 was the only full-file filter because
20 tests were required setup for its 16 assigned cases.

The 27 recheck passes are rows 165–166, 168–170, 193–201, 262, 344, 346–347,
358, 360–361, 383–384, 390–391, and 399–400. The 51 remaining recheck failures
are rows 63, 105, 156, 158–159, 161–162, 261, 292–294, 305–307, 343, 359,
362, 376–377, 385, 420–435, 437, 441, 632, 640, 643–644, 646–648, 657–658,
661, 663, and 700–701, with exact first failures recorded in the group logs
and the handoff report. These 51 failures are the current open set. The ledger
and group file both contain 78 original open IDs; neither includes row 167, so
no closure or assignment is inferred for it.

Rows 381–382 are closed after a stable full flow in both modes. `ScriptLauncher`
has been restored to the pre-`70f5cd20` completed-state fallback
(`listChildMessage` or the generic completion text); the unconditional
`aggregateSaved` notice there was unnecessary and changed OFF behavior.
`aggregateSaved` is not workspace-only. This XF310 notice is owned by the
parent `OrdinaryAggregateLauncher` (`.function-runtime`), whose successful
`onFinished` branch increments `generation`, keeps `aggregateKey` selected,
and sets the success message. The child key includes `generation`, so this
remounts the `ScriptLauncher`; its `autoStart` effect then posts a new
`/execute/BinaryAggregate_BATCH/start` with the same key parameters and a new
request ID. This is intentional, not a duplicate React effect: the same
retained invocation/reopen flow exists in the original R20 implementation and
is expected by `field-state.spec.ts:684–691` and
`aggregate-review.spec.ts:236`.

The capture proves that request sequence for ON/imported and OFF/Web. The
accepted-save reply is HTTP 200, `status: completed`, `RETURN_CODE: "20"`,
`aggregateSaved: true`, `commits: 1`. The subsequent `/start` has the same
`TENANT`/`CODE` parameters and a new request ID; it returns HTTP 200 with
`status: waiting` and a pending aggregate whose header is `accepted` and whose
BYTEA payloads are present. After that request is processed and `settled(page)`
returns, the editor is visible and the parent success notice remains visible.
The earlier code-99 restart was a test-fixture error, not a product lifecycle
failure: the new `ScriptExecution` had no `headerInitial` variant, but the
`header-bytes` BR rule assumed byte 1 from the prior invocation and rejected
the saved byte-75 payload (`header current/old cast: 75/true/true/undefined`),
which cleared the parent's message. The test now seeds the binary baseline
once per invocation for both header and detail rules while preserving the
old/current, chooser-object identity, exact-four checkpoint, rejected-save
equality, and no-data-effect assertions. It keeps the original immediate
notice assertion ordering, then additionally asserts the notice after the
newly opened editor settles. No public marker or product lifecycle change was
added.

Final `native-binary-aggregate.spec.ts`: **2/2 ON, 2/2 OFF** with
`--workers=1`; guard recorder **0 events, 0 invalid lines** in each mode.
`ScriptLauncher-runtime-scope.test.tsx` OFF: **19/19**. The exact forced-ON
`createApp` hook was removed before final build/commit; no `start.ts` override
exists. The compatible remote advance `ec6e494c` was merged; its affected
`application-frame-transactions.test.ts` passes **193/193**. Override-free
build: complete in 1826ms, 302 files, extractionVerified true. `npm run check`:
all 1632 files correctly formatted; 0 errors and 19 warnings in 1566 files.
`git diff --check` passes. Diagnostic traces are under
`.orchestration/s12e-retained/notice-cause-final-on.log` and
`notice-cause-final-off.log`; final full cases are in
`notice-final-full-on.log` and `notice-final-full-off.log`.

Rows 280–281 remain closed on their unchanged assertions at merged tip
`d16e8346`; focused continuation ON passed 2/2, and both target cases pass in
the containing ON/OFF runs. The separate 52-row all-reads test is not an
assigned row. Its original query-request oracle is restored: the forced-ON
containing file currently passes 4/5 and fails at line 249 with `Expected: 1 /
Received: 0`; the forced-OFF containing file passes 5/5. The earlier trace
showed only the POST start request before the assertion; its response included
`pending.dialog.page`, but that page object is not a query request. The query
counter continues to count only `/query` and `selectionQuery` reply requests.
No original Driver source proof or same-event observer was verified to justify
retargeting that oracle, so the ON failure remains unresolved and the inline
page is not synthesized as a query. This does not change the assigned-row
ledger.

Assigned CSV row 249 (`tests/e2e/header-key-input.spec.ts:319`) is closed. This
is distinct from the unassigned all-reads test at
`tests/e2e/initial-continuation-review.spec.ts:249` above. Pinned source was
retrieved through `docs/inventory/sources.json` at XeadDriver commit
`6c077773b74c6d7dbcc253835cf8d347e4ffb1ef`, and each file hash matched the
inventory: [`XF300.java`](https://github.com/xead/XeadDriver/blob/6c077773b74c6d7dbcc253835cf8d347e4ffb1ef/src/xeadDriver/XF300.java)
`ebfc5c99ae4010940e8f7b59956cc00893871157695a1c5285d0d1e378f8448b`,
[`XF000.java`](https://github.com/xead/XeadDriver/blob/6c077773b74c6d7dbcc253835cf8d347e4ffb1ef/src/xeadDriver/XF000.java)
`2108965927cc757f9fd95709fe25996eb34644f0cab7480997cbd3ded16271bb`, and
[`Session.java`](https://github.com/xead/XeadDriver/blob/6c077773b74c6d7dbcc253835cf8d347e4ffb1ef/src/xeadDriver/Session.java)
`598412ec8a021a1a90adca6d98839830ca5563ef2e04a8acd9281719e6b56e5d`.
`XF300.java:1276` dereferences the explicit null key; `1383–1386` route it to
`cancelWithException`, which shows an error message (`1200–1205`) and rolls back
then closes with `RETURN_CODE=99` (`1147–1151`). Actual key-input cancellation
returns `01` and closes at `1294–1299`. `XF000.java:481–496` receives the child
map and marks the caller's error flag for `99`; `Session.java:4077–4079`
delegates to `functionLauncher.execute`. The `FunctionLauncher` implementation
is not in the pinned inventory, so exact repeated-instance reuse in the full
Java cancel-then-null sequence is unverified.

The forced-ON runtime trace proves the test's sequential Web path: the first
XF300 call offers key input and is cancelled; the second has an own `TENANT`
property whose value is `null`, catches the null-key error, and offers
`unloaded-after-catch`. The trace records `normalErrorReturn=true`, no loaded
header; the final browser assertion confirms the error modal has no tabs.
`HeaderInvocation.unloadedDialog` carries only the diagnostic without a
header/page (`application-runtime.ts:5594–5608`), and
`ScriptLauncher.tsx:1694–1703` renders it as an error `Notice` in a modal,
corresponding to Driver's exception message dialog. The old forced-ON
`header` count of zero conflated that error modal with a loaded header. Only
that ON oracle changed: it now requires one no-tab modal with a `NULL` alert;
OFF retains its zero-dialog assertion and root alert. The first interim OFF run
exposed an unconditional ON expectation (`Expected: 1 / Received: 0`); the
mode-specific assertion preserves the original OFF behavior.

Row-249 browser and direct-storage validation used the exact local `createApp`
override for ON, then removed it before commit: focused ON 1/1, containing ON
25/25 (excluding the `switch=false` control), containing OFF 26/26, and direct
storage consumers OFF 378 passed with 4 expected failures across 2 files. The
guard recorder counted 0 events in all four runs; its positive control passed
`application-owner-close.test.ts` 24/24 with 6 real events, and the standalone
probe recorded 1. Logs are under `.orchestration/s12e-retained/row249-final-*`.
These browser/direct results predate merged remote commit `234ea737` (merge
`e7e28d04`), whose only runtime changes are in retained XF310 `AggregateFrame`
CHECK state/revision handling; that code is not reached by row 249's
`HeaderInvocation.read`/unloaded-error path, so its browser and direct checks
remain applicable without a rerun.

Post-merge, `application-frame-transactions.test.ts` passed 175/175. Its guard
recorder reported 4 events from the existing intentional refusal tests: 2
`Session TableOperator factory` and 2 unported retained CHECK-child dispatches;
the corresponding tests assert terminal refusal. The merged-tree override-free
build passed (`✔ Build complete in 1918ms`, 302 files,
`extractionVerified: true`), and `npm run check` passed with
`Found 0 errors and 19 warnings in 1566 files (321ms, 8 threads)`. Logs:
`.orchestration/s12e-retained/row249-merged-frame-transactions.log`,
`.orchestration/s12e-retained/row249-merged-frame-transactions.guard.jsonl`,
`.orchestration/s12e-retained/row249-merged-override-free-build.log`, and
`.orchestration/s12e-retained/row249-merged-check.log`.

R08 rows 615 and 618–621 are closed on current-tip unchanged assertions. The
focused forced-ON selection passed 5/5; containing `r08-list-actions.spec.ts`
passed 9/9 ON and 9/9 OFF; direct list/filter-prompt/header consumers passed
160/160 OFF. All four guard logs recorded 0 events. The old first failures
(missing `年度` at line 137 and missing `共有値の再読取` after reload at line
573) were not reproduced on the merged tip. No product code or test assertions
were changed for R08, so this is a recheck closure, not a new fix attribution.
Logs: `.orchestration/s12e-retained/row08-focused-on.log`,
`row08-containing-on.log`, `row08-containing-off.log`, and
`row08-direct-consumers-off.log`.

O01 rows 420–435 remain separate: their interaction failures and restore-asset
`ENOENT` failures require independent triage.

The guard recorder was preloaded by absolute file URL with a separate
`XTEA_S12_GUARD_LOG` per run. The corrected-oracle containing ON and OFF runs
recorded 0 owner-close guard events each; the recorder positive control passed
`application-owner-close.test.ts` (24/24) and recorded 6 actual
`observeUnportedOwnerClose` events. The standalone recorder smoke probe also
recorded 1 event.

Separately, the d16 focused row 280–281 logs passed 2/2 forced ON and 2/2 OFF
with one worker. Their recorder files contain eight ready records and zero
guard-event records: `/home/ubuntu/.orchestration/s12e-retained/d16-auto-pre-on-guards.jsonl`
and `d16-auto-off-guards.jsonl`; traces are under
`/home/ubuntu/.devin-files/d16-auto-pre-on/` and `/home/ubuntu/.devin-files/d16-auto-off/`.

The separate stale-page revision defect reproduced through the valid row-280
browser flow before the fix. After the AR read rule ran (`ReadRuleUpdated=yes`)
and the automatic child returned (`ChildCalls=1`) without a relist, manually
selecting the displayed row returned HTTP 422 (`このワークスペース実行では使用できない操作です。`)
and child 2 did not run. Evidence: `/home/ubuntu/.orchestration/s12e-retained/stale-before-fix-on-2.log`.
The page held the read's old revision while the Workspace offer used
`currentApplicationRevision`; its manual selection adapter requires an exact
`{ key, revision }` match. The fix updates only that same displayed page row's
revision when the Workspace auto-selection fallback creates the fresh offer.
It does not change the `liveOffer` current-revision check or the adapter's
offered-row equality checks, so subsequent stale client replies remain rejected.
The new row-280-derived regression then selects the same visible row, receives
HTTP 200, runs child 2, and keeps its request count at one. The remote
`0d9407a2` checkpoint reported the containing file 6/6 ON and OFF while the
page-object query-count adjustment was present. Those counts are historical,
not evidence for the restored HTTP query-request oracle; the current merged
tree is being revalidated. This is not an additional assigned-row closure.

The filtered resumed-XF310 option-dialog cases pass 10/10 forced ON and 10/10
OFF. Ten direct storage consumer suites pass 581/581 with no host override;
roots-enabled unit fixtures opt in explicitly, including the roots-OFF CHECK
compatibility regression. Override-free build: `✔ Build complete in 1762ms`,
302 files, `extractionVerified: true`. Final `npm run check`: `Found 0 errors
and 19 warnings in 1566 files (304ms, 8 threads)`, exit 0.
The all-reads correction `npm run check` passed with `Found 0 errors and 19
warnings in 1566 files (270ms, 8 threads)`. `git diff --check` is clean. For
BYTEA tracing, the exact local `createApp` override was temporarily rebuilt,
then removed along with receipt instrumentation before final validation. No
`start.ts` hook was added.

Rows 381–382 were closed at `9102ac54` based on the snapshot and exact-four-checkpoint evidence below. The current retained-notice marker review reopens them as recorded above. The original forced-ON chooser failure was a fixture snapshot issue: `page.request`
seeded records using the primary tab identity, opening a Session workspace
before the test directly updated the base `data.sqlite3`; the retained header
SELECT then read the already-open workspace view, with `PRAGMA database_list`
showing an empty `main.file`, while OFF read the updated base file. The test
uses a fresh tab only under the local forced-ON environment, after the fixture
update; OFF setup is unchanged. This makes the retained header SELECT return
the injected BYTEA and progresses both cases to the rejected-save assertion.

The four receipts are legitimate CHECK checkpoints, not receipts from the
rejected save. I fetched pinned
`XeadDriver/src/xeadDriver/XF310.java` from the inventory URL at commit
`6c077773b74c6d7dbcc253835cf8d347e4ffb1ef`; the file SHA256
`1528a00fc63c40f9ed639de709149aa11fa75333b354220a93b9ad4784f5cbb4` matches
`docs/inventory/sources.json`. Exact Driver lines 1764–1769 roll back/close only
when `isClosing`; otherwise they call `commit()`. The retained equivalent in
`application-execution.ts:3327–3331` checkpoints each non-refused XF310 CHECK.
The sanitized receipt trace for each test run shows four
`native-automatic` receipts at sequences 2, 5, 8 and 11, each with zero changed
rows, audit rows and outputs; every stack is
`#retainedCheck -> runCheck -> #retainedRemove -> #aggregate`. The last check
response reported four cumulative commits, and no fifth receipt occurred
during the rejected save.

Web run `298fba3c-8792-4d9a-8a5e-ae663f226ae3` receipt/checkpoint pairs:
`a552ebc8-b349-468a-8e43-2d5dd0f4005c` / `75d87354-0ae7-4d1b-84cc-580ea1d2ca9b`,
`b0e86d0d-e996-4568-9735-1228d2c196b3` / `bdc7f5e4-805f-491c-977c-b0e86440b9d0`,
`a13120ff-94e6-41d0-88ae-d55f58b56e26` / `8379fb73-acfa-4dbf-8a74-0c724ef6b613`,
and `b51957ee-2365-47e5-93c6-f568fd047802` / `f077a4e2-22c2-418b-aa4f-0f60a2f7b767`.
Imported run `fbca413e-c0ac-45e7-ae12-e4f01b1cf5cc` pairs:
`430597ba-d310-43fc-b6e8-359cf2869da8` / `c0fd131b-221e-488b-b32b-ee901ec17b34`,
`ddd54d61-82cc-4ef8-9c04-74acc41a15a9` / `c611b6cd-202d-48c7-962b-9d765fbfe0be`,
`40ab7f7f-29ed-4222-992c-1e85257ea2e7` / `573dcb15-7956-4ac6-9c54-81966f9a32a9`,
and `b6f699e1-bee2-4024-9111-475d0e0bea44` / `113d08b6-3e51-4431-aea0-ce3d6dee031f`.

The forced-ON rejected-save oracle requires exactly four pre-save CHECK commits
and equality after rejection; OFF still requires `commits: 0`. Both paths retain
the no-saved-aggregate and unchanged-data assertions. Source review showed
`aggregateSaved` is not workspace-only: with the host switch OFF,
`ProjectStore.startExecution` falls through to `ScriptExecution`
(`packages/storage/src/index.ts:2421,2581–2604`), and ordinary root XF310 SAVE
sets the flag (`packages/storage/src/application-execution.ts:10585`). The
BYTEA notice is rendered by `OrdinaryAggregateLauncher`, whose `onFinished`
handler keys the existing notice on `aggregateSaved`
(`apps/web/src/OrdinaryAggregateLauncher.tsx:102–114`). No additional
presentation flag was retained. The earlier local `ScriptLauncher` marker
experiment did not affect this E2E path and was removed after the trace.

The direct consumers of `ScriptLauncher` include `ApplicationRunner`,
`RuntimeApplicationRunner` (three call sites), `AggregateRowAdditions`,
`FunctionPrompt`, `OrdinaryAggregateLauncher`, `RecordForm`, and
`OrdinaryHeaderLauncher`. After removing the marker experiment, the six
available runtime/list/prompt/aggregate/launcher suites passed **95/95** with
no host override (`notice-final-direct-consumers.log`). There are no dedicated
`ApplicationRunner`, `OrdinaryAggregateLauncher`, `RecordForm`, or
`OrdinaryHeaderLauncher` unit suites; the unchanged BYTEA E2E covers the
aggregate launcher in both host modes.

The guard recorder positive control passed
`application-owner-close.test.ts` 24/24 and recorded six real events; per-run
guard counts for the bounded recheck are recorded below.

The first forced-ON option attempt happened before rebuilding the dist server
after adding the local-only `createApp` hook; E2E starts `dist/server/index.mjs`.
That stale-bundle run observed 0 side rows and later 409 list-cap errors after
failed cases. It is superseded, not a product failure: after the hook was
compiled, the forced-ON set passed 10/10. The hook was then removed and the
override-free bundle rebuilt before OFF tests and the final check. No override
was committed; `apps/server/src/start.ts` was not changed.

Prior completed retained-group logs (not rerun for the all-reads oracle correction):
`.orchestration/s12e-retained/final-latest-focused-on-built.log`,
`final-latest-containing-on-built.log`,
`final-latest-containing-off.log`,
`allreads-trace-focused-on.log`, `allreads-containing-on.log`,
`allreads-final-containing-off.log`, `allreads-final-build-override-free.log`,
and `allreads-final-check.log`. The `allreads-logical-count-focused-on.log`
candidate used the now-reverted page-object counter and is not current oracle
evidence.
`final-latest-options-on-built.log`,
`final-latest-options-off.log`,
`final-latest-storage-off.log`,
`final-latest-build-on.log`,
`final-latest-build-override-free.log`, and
`final-latest-check.log`.

Restored-oracle logs:
`.orchestration/s12e-retained/allreads-restored-oracle-on.log`,
`.orchestration/s12e-retained/allreads-restored-oracle-off.log`,
`.orchestration/s12e-retained/guard-recorder-owner-close-unit-valid.log`,
`.orchestration/s12e-retained/guard-recorder-owner-close-unit-valid.jsonl`,
`.orchestration/s12e-retained/guard-recorder-smoke-current.jsonl`, and
`.orchestration/s12e-retained/oracle-correction-check.log`.

The scoped trace from the pre-merge source records row 280's one-row initial page,
the retained query handoff, suppression of its duplicate read, auto-selection
dispatch, and completion with `child 1`; the existing test asserts one query
and no extra query after reload. Row 281's trace records automatic child return
code 20 without a route, a new refresh token on the route-less relist, and
suppression of recursive auto-selection; the existing test asserts two queries
after relisting and none on reload. This is owner handoff, not query-count
tuning: the initial query is the browser's ownership boundary for the next
selection state, so it must not resolve with the stale pre-child page. Only the
same normalized query already read to seed the initial offer is suppressed;
changed queries still search normally. After a route-less post-write child, the
page is cleared and the new refresh token permits one relist while preventing
the same child from recurring. The trace predates the additional single-mode
liveness guard; both target fixtures set `DetailFunction`, so they do not
enter that guarded branch. It also predates the source-backed CHECK correction
`5943a226`; the correction changes CHECK write handling, while the merged
continuation selection/relist symbols remain present. The dynamic trace itself
was not repeated, but the latest forced-ON focused browser run passed 2/2 on
the current merge. Temporary trace instrumentation and the local override were
removed before the override-free build/check. Log:
`.orchestration/s12e-retained/continuation-trace-on.log`.

Build/check evidence from the earlier pre-`5943a226` checkpoint is historical;
the current-tip results and logs are listed above. Prior logs:
`.orchestration/s12e-retained/continuation-merged-final-build-override-free.log`
and `.orchestration/s12e-retained/continuation-merged-final-check.log`.

| Change | Consumer / invariant | Current evidence |
| --- | --- | --- |
| Retain one-row XF100 automatic selection as an owner-dispatched continuation; keep the initial HTTP waiter pending until the child completes, and suppress only the duplicate same-query read. | `BorrowedXf000Execution.#selection` marks the pending initial query only for WorkspaceExecution; `WorkspaceExecution.#present` hides the stale pre-child page and resolves the captured waiter after automatic reply completion. A changed query clears the marker and runs normally. | Row 280 observes `child 1`, `row1`, and one retained query; reload preserves the child result without another query. |
| Relist once after a route-less post-write child without recursively auto-selecting. | Retained `RETURN_CODE=20` clears the prior page/offers and requests one new retained query; the next query suppresses auto-selection for that relist. Non-workspace borrowed callers keep their previous route-less behavior. | Row 281 observes `row1 updated`, two retained queries after the post-write relist, and no second child after reload. |
| Keep revision fallback specific to retained Workspace selection and reject a row that is no longer live. | If an initial read row is absent from live offers, only the workspace path consults `currentApplicationRevision`; an undefined revision does not create an offer or automatic selection. Reply admission validates the exact pending step and offered row before consuming its wait. | `application-list-continuation.test.ts` passes the roots-ON deleted-row case: the stale selection is refused and the held reply remains pending. `application-list-actions.test.ts` also covers duplicate, stale, and foreign checked CALL replies preserving its wait. |

## Record-continuation and phase-veto stop details

The last pushed checkpoint before this WIP was `4909a86f` on
`devin/s12e-retained`. This handoff records that checkpoint plus the unfinished
record-continuation/phase-veto work below; the final handoff commit is the
commit that adds this section. The current assigned ledger remains **162 IDs:
111 closed, 51 open**. This stop closes no additional IDs. The closed set is
unchanged from the authoritative ledger above; the 27 newly closed IDs from
the 78-row recheck are listed there. The exact open IDs are:

`63, 105, 156, 158–159, 161–162, 261, 292–294, 305–307, 343, 359, 362,
376–377, 385, 420–435, 437, 441, 632, 640, 643–644, 646–648, 657–658, 661,
663, 700–701`.

IDs use the classification CSV's row numbering (with its header as row 1); the
`File`, `Line`, and `Title` columns in
`.orchestration/s12c/browser-classification.csv` are the exact test mapping.
The bounded ON rerun covered 78 assigned IDs plus 20 O01 prerequisites: 27
assigned passed and 51 failed across 98 executions / 23 groups. The first
failures reported for each currently open ID were:

| IDs | First failure in the bounded ON rerun |
| --- | --- |
| 63 | Missing `閉じたownerのBC` dialog at `call-lifetime.spec.ts:764`. |
| 105 | `Beta` checkbox remained unchecked at `check-list.spec.ts:678`. |
| 156, 158–159 | Row 156 missed `読込済み 123件（走査 123行）`; rows 158–159 missed `キーが見つからなかった1件`. |
| 161 | Missing `row 100` cell at `d14-sparse.spec.ts:103`. |
| 162 | Timed out clicking `前へ` at `default-all-pagination.spec.ts:110`. |
| 261 | Missing `候補の呼出を終了しました`. |
| 292 | Row-count assertion mismatch. |
| 293–294, 305–307 | Prompt-value assertions failed. |
| 343 | Missing `Instance child`. |
| 359, 362 | Expected request count 1 / status 409; observed 0 / 200. |
| 376–377 | Row 376 expected one parent query and received two; row 377 missed `候補の呼出を終了しました`. |
| 385 | Timed out clicking `固定バイナリを消去` at `native-binary-blob.spec.ts:95` after page closure; the prior trace also had a unique-key error on a second start. |
| 420–435 | Rows 420–421 and 429 retained a dialog (expected 0, got 1); rows 422/430 timed out selecting `Orders search` / `Journey search`; row 423 expected 2 selected-row checkboxes and got 0; rows 424/431 timed out on authored/native order buttons; rows 425/432 failed PDF/XLSX `toMatchObject`; rows 426/433 failed backup/restore `toMatchObject`; rows 427–428 and 434–435 hit `ENOENT` for the authored/native restore assets. |
| 437, 441 | Timed out scrolling the control into view at `o08-accessibility.spec.ts:34`. |
| 632, 640 | Row 632 missed `XF110 retained prompt`; row 640 timed out clicking `連絡先`. |
| 643–644 | Row 643 missed `linked task`; row 644 missed the `Line edit` dialog. |
| 646, 648 | Missing `登録後の処理` dialog. |
| 647 | Expected 2 commits, received 3. |
| 657–658 | Row 657 missed `登録しました。`; row 658 failed its saved-name field assertion. |
| 661, 663 | Expected pending dialog kind `record`, received `undefined`. |
| 700–701 | Timed out at `runtime.spec.ts:109` waiting for `バックアップして適用` after the dependency-conflict / busy-session sequence. |

The latest focused command was broader than the assigned group filter. It ran
7 tests and reported **6 passed / 1 failed**, guard recorder **0 valid / 0
invalid**. Only open IDs 648 and 663 were selected: row 648 (XF310 configured
successor error) still missed `登録後の処理`; row 663 (XF200 update/cross-phase)
passed. The other five cases were not open assigned rows. Rows 646, 647, 657,
658, and 661 were not selected, so they remain open; no row is closed from this
focused run. Containing ON/OFF and direct-consumer OFF checks for this group
were not run.

Pinned-source correction: the nearby `XF290 report successor 99` case is
physical CSV row 649, not one of the 51 open IDs. `XF290.java` hash
`6b394c14c603c51974002d79cf8b78847ee6dca69983905bc502b5321d8a6e60` at pinned
XeadDriver commit `6c077773b74c6d7dbcc253835cf8d347e4ffb1ef` shows lines 139–159
browse the PDF when `isClosing` is false; lines 315–330 set code 99 / rollback
for a closing error but do not make a normal returned Map code 99 a close latch.
The test now expects the PDF for XF290 Map99 and retains its PDF-content and
no-data-effect assertions. It passed in the focused run; this does not close an
open row.

Row 648 remains unresolved. Its trace shows a start response waiting on the
`後続処理付き登録` dialog and a reply response HTTP 200 / completed with parent
`RETURN_CODE: 10`; the parent logs contain `ルールの実行を取り消しました:
read-failure [AR,BU/AR()]: browser successor failed`. Pinned `XF310.java`
matches hash `1528a00fc63c40f9ed639de709149aa11fa75333b354220a93b9ad4784f5cbb4`;
lines 1094–1100 show the child's script-error dialog and code-99 close.
`XF200.java:1646–1653` calls the configured child, catches Java exceptions,
then sets the parent return code to 10 without inspecting the child's Map.
This makes normal child code 99 a plausible explanation, but the trace did not
capture the child's `BorrowedReturn` fields or UI dispatch, so the Web notice
root cause is not confirmed. The attempted `caughtScriptError` propagation did
not resolve the row and was dropped. The next discriminator is a narrow trace
of the child return Map / `normalErrorReturn` / fault fields at the parent
after-insert dispatch, not an early wait for transient text.

The retained record action now brackets `RecordInvocation.write()` with
Workspace's existing `#openCancellationScope(bound, 'record_action')` and
settles the scope on veto/error versus successful write. The previous phase
trace showed a retry reaching a duplicate-key error after a veto; the current
focused run only passed assigned row 663, not row 661. This WIP still needs the
exact row-661 case, containing ON/OFF runs, and direct-consumer OFF coverage.
The private `BorrowedXf000Options.record` transport is registered only by
`WorkspaceExecution`; `ProjectStore.startExecution` constructs that executor
under `#workspaceEnabled` (`packages/storage/src/index.ts:2434–2463`). The
switch-OFF path remains the existing `ScriptExecution` path, although its
direct-consumer coverage for this WIP was not run.

The exact local `createApp` force hook has been removed from `apps/server/src/app.ts`;
no `start.ts` hook remains. The ineffective `caughtScriptError` capture and
after-insert fallback were dropped. No notice behavior or switch-OFF code was
changed in this stop handoff. The guard recorder had 0 valid / 0 invalid lines
across all 23 bounded-recheck groups; its positive control passed 24/24 and
recorded six events. After removing the temporary hook and unsuccessful error
propagation attempt, the override-free build completed in 1970ms (302 files,
`extractionVerified: true`); `npm run check` reported 0 errors and 19 warnings
in 1566 files (303ms, 8 threads); `git diff --check` was clean. No browser test
was rerun after that final cleanup.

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
  added; those targeted runs recorded 0 post-fix guard hits. The retained XF310
  CLOB cases also pass with 0 recorded guard hits. The recorder writes only on
  an unported-guard event.
- The previously reported `application-execution.ts` formatting failure was
  addressed with `node_modules/.bin/vp check --fix`: 0 errors, 14 warnings, and
  `pass: Formatting completed for checked files`. The formatter's unrelated
  edits to `packages/model/src/script-bindings.ts` and `packages/storage/src/index.ts`
  were restored; neither file remains modified. The last full `npm run check`
  passed at merged checkpoint `8787ce09` with 0 errors and 17 warnings across
  1,566 files, before the row-249 and detail-row-add investigations. A final
  check was pending at that checkpoint; later checks are recorded below. Rows
  29–31, 33–34, and 146–147 were closed then; row 249 and other assigned rows
  were still open then. Rows 280–281 are closed in the current continuation
  status above.

## Prompt exchange group checkpoint (historical WIP; superseded below)

Exact CSV/spec mappings: row 233 is `header-detail.spec.ts:164` (declaration at
line 122); row 234 is `header-detail.spec.ts:335` (declaration at line 279);
row 237 is `header-execution.spec.ts:217` (declaration at line 176), “detail
rows call their function and checked rows return to the caller”; rows 521–523
are the filter/header/detail variants at `prompt-exchange.spec.ts:521`
(generated at line 500); row 528 is `prompt-exchange.spec.ts:836` (declaration
at line 812); row 559 is `prompt.spec.ts:50` (declaration at line 7); row 561
is `prompt.spec.ts:212` (declaration at line 175).

The forced-ON focused run after the merged checkpoint selected rows 233, 234,
521–523, 528, 559, and 561 with `--workers=1`: **6 passed, 2 failed (45.3s)**.
Rows 233, 521–523, 528, and 559 passed that run. Row 234's first final-read
failure was a test-session mismatch, not a retained write failure: UI requests
use `runtime-fetch.ts` to send `X-Xtea-Tab` from `sessionStorage`; `app.ts`
includes that tab in `runtimeClient`, and the workspace aggregate route selects
the Session root by that client. The test's direct `page.request` final query
omitted the tab header, so it queried the cookie-only client root, which still
had the original data. The test setup now sends the active tab ID; no assertion
changed. Its focused forced-ON rerun passes: **1 passed (11.4s)**. At this WIP
checkpoint, containing ON/OFF and direct-consumer OFF validation remained
pending. Later containing runs close row 234 as recorded below. A corrected
8-case forced-ON run passed 5 and failed 3 (2.6m):
rows 233, 522–523, 528, and 559 passed; row 234 timed out filling row 2's
`作業名`, row 521 lacked the recoverable-prompt alert, and row 561's nested
prompt search click ended with its target page/context closed. Log:
`.orchestration/s12e-retained/prompt-group-corrected-on.log`. The row 234
explicit-tab candidate separately passed 1/11.4s, but the incoming branch
removed that manual header; containing ON/OFF validation of the merged test is
pending.

Row 561's first failure was the missing row alert at `prompt.spec.ts:338`.
Pre-merge diagnostics first exposed `Projection finish: refused (busy)`; with the
local LIFO cleanup candidate, the preceding `WEB_TASK.OWNER` protected-key
refusal became visible. The local `AggregateRowAddition` prompt-completion
callback now attaches that error to the prompted field and preserves the draft,
but its catch is broader than the expected validation error and must be
restricted before completion. The unmodified forced-ON test then passed the
row-alert/draft assertions and failed at line 358: its records GET used the same
tab while the reopened retained owner was parked at a wait, returning HTTP 409
`このセッションは処理の実行・入力待ちです。`. A temporary close-before-read
candidate passed 1/1 (12.3s), but is reverted because it changes the OFF
journey. Use the established forced-ON stable observer-tab setup instead; the
downstream record assertions stay unchanged. These prompt results predate the
incoming merge and do not validate the merged tree. The temporary projection
instrumentation is removed. Logs: `.orchestration/s12e-retained/prompt-group-after-merge-focused-on.log`
`.orchestration/s12e-retained/prompt-group-corrected-on.log`,
`.orchestration/s12e-retained/row234-tab-query-on.log`,
`.orchestration/s12e-retained/row561-diagnostic-on.log`, and
`.orchestration/s12e-retained/row561-scope-cleanup-on.log`. The pre-merge
diagnostic build passed with 302 files and extraction verified. No guard log was
written in the row 234 or row 561 focused runs. Containing

### Final merged-tree prompt group

Rows 233, 234, 521–523, 528, and 561 are now closed: their unchanged target
cases pass in the containing forced-ON and OFF browser files. Row 561 uses a
stable observer tab only when forced ON, leaving the retained owner parked and
preserving the OFF request sequence and downstream record assertions. The
unexpected-error callback regression passes with session workspace roots
enabled, and only `PromptValidationError` / `FieldValidationError` are mapped
to recoverable field errors; terminal and other errors propagate.

The current containing-browser run is 18 passed / 24 failed ON and 42/42 OFF,
with zero recorded guard hits. The 22 `prompt-exchange.spec.ts` failures map to
T3/report rows 530–540 and 542–552 per `S12d-t1.md` (first assertions are PDF
counts or missing report-prompt diagnostics); they remain outside this area.
The other ON failures are the concurrent-child-edit assertion at
`header-detail.spec.ts:8` and the U4 SQLite assertion at `prompt.spec.ts:382`;
neither is mapped here to an assigned retained-prompt row. Direct storage
consumers passed 260/260 OFF. `runtime-restored-prompts.spec.ts` now passes 4/4
ON and 4/4 OFF. The reproduced OFF chain was a client protocol mismatch: the
restored response included a `frameId`, and `AggregateEditor` sent its private
aggregate-owner header on the legacy row-preview request. The OFF
`/aggregate/row` route calls `guardUnportedAggregateOperation`; without a direct
registration it rejects that header with 409. The missing preview then caused
`/aggregate/add` to reject the draft with 422. `AggregateEditor` now attaches
that header only for the switched/direct path, preserving the ON owner protocol
and the OFF legacy request. Assertions are unchanged; guard hits are zero.

The post-merge row-190 `CALL_TO_ADD` case passes 1/1 forced ON with zero guard
hits, preserving its explicit `caughtScriptError` path. At that merged
checkpoint (historical), the ledger was 162 IDs: 74 closed, 88 open. Rows
451–453 and 456–458 are closed
after epoch-aware CHECK validation without changing their assertions. Rows
700–701 are open again because the unchanged full journey fails without
test-injected cancellation. Row
237's retained `RETURN_ROWS` branch
now sets `選択行を返信しました。` when the rows are returned without routing;
its focused ON and OFF cases pass. Rows 617 and 622–623 also pass their focused
ON/OFF cases and the current ON containing run. Row 616 passes its forced-ON
target case after retained CALL relist/reset support, but its current OFF
containing run remains pending. Rows 381–382 remain at the downstream BYTEA
failure. The filtered XF310 option-dialog set passes 10/10 ON and 10/10 OFF,
including all six assigned CHECK/decline/failure rows. Row 444 is mapped and
closed below.
The final check exposed `TS2339` in the merged retained owner because it read
`operation.draft` for every union variant. Guarding with `'draft' in operation`
preserves submitted state for variants that carry it and leaves selection,
cancel, and finish on their existing state; the row-190 error checks are
unchanged.

### Current options and OUTPUT impact

| Change | Consumer | Test/evidence |
| --- | --- | --- |
| Retained XF310 CHECK preview settlement | `BorrowedXf000Execution.#retainedCheck` → `AggregateFrame.validateRetainedCheck` | `tests/e2e/option-dialog.spec.ts`: exact ordinary and atomic/common-child CHECK cases forced ON, then containing file ON/OFF |
| Retained XF310 decline/error completion | `BorrowedXf000Execution.#retainedAggregateAction` → retained completion logs and owner scope | Same option-dialog file: exact decline/failure cases ON, then containing file ON/OFF |
| Workspace OUTPUT image and warning parity | `ProjectStore.outputExecutionExcel` → `WorkspaceExecution.outputExcel` → `applicationExcelOutput` | `application-excel-output.test.ts` retained image/warning case; full OUTPUT suite OFF |
| Preserved remote CALL/reference selection and OUTPUT admission | `WorkspaceExecution` selection dispatch and `BorrowedXf000Execution` list actions | `application-list-actions.test.ts` and `application-frame-transactions.test.ts` OFF |

## Change → consumer → test impact

| Change | Consumer | Test/evidence |
| --- | --- | --- |
| Restore the pre-70f5 completed-state fallback in `ScriptLauncher`; keep the XF310 aggregate notice stable through its intended retained restart. | Standalone `ScriptLauncher` no longer branches unconditionally on `aggregateSaved` (which also exists in OFF mode). In the XF310 E2E, `OrdinaryAggregateLauncher.onFinished` retains the key and increments the generation; the keyed child remounts and `autoStart` posts the next invocation. | `native-binary-aggregate.spec.ts` preserves the original immediate notice assertion, then checks the notice after the reopened editor settles: 2/2 ON and 2/2 OFF, guard 0/0 each. `ScriptLauncher-runtime-scope.test.tsx`: 19/19 OFF. `application-frame-transactions.test.ts`: 193/193 after remote `ec6e494c`. No public notice field or product lifecycle change. |
| Superseded: raw-value fingerprint and offered-key re-evaluation designs for retained CHECK. | The current correction follows pinned Driver behavior: after CHECK owner writes, preserve the server-held offered rows and drafts; refresh only live revision tokens and the aggregate membership baseline. No selection simulation or read-rule replay is used. | The previous evaluator was removed after verifying XF310 CHECK→SAVE retains the existing table rows. See the current source-backed record below. |
| QueryPage review item — unconfirmed / escalated, not closed. | The first-party `ReferencePicker` path dispatches `reference`; `WorkspaceExecution.queryPage` returns its registered `reference.page(query)` before the `#queryDispatch` / `deferAuto` path. `RuntimePresentationService.workspaceQuery` permits `referenceId` only for XF200. Non-reference `FunctionPrompt` searches use `/reply` with `selectionQuery`. | The one-row browser probe reached a one-record `/query` response and a visible reference option, then observed a reply carrying `selection` before its manual-click assertion. The setup did not establish the reply's source. The incomplete regression was removed per user triage; latest review omitted this item. It remains unconfirmed/escalated, with no production change or assigned-row closure. |
| Follow pinned Driver XF310 CHECK→SAVE behavior for owner self-writes, preserving the already offered rows and draft. | AggregateFrame.rebaseCheckOwnerState refreshes the live header and original offered-row revision tokens without replacing aggregate values, then updates only the existing membership baseline using the original header context. assertAggregateFresh remains before guest rules. The duplicate selected-key evaluator and raw candidate-key equality check are removed; there is no filter, reference-chain, REFLECT, or read-rule replay. Limitation: aggregateMembership hashes SQL candidates and referenced-table rows, not virtual or side-effecting AR/BR/BU outcomes. | Pinned XeadDriver source SHA 6c077773b74c6d7dbcc253835cf8d347e4ffb1ef: XF310.java:102–107 dispatches CHECK to checkErrorsToUpdate(true,true); 470–476 performs the initial detail selection; 1479–1597 populates the current table rows (this selection routine has no CHECK/SAVE call site); 1598–1668 validates the current table rows and reports CHECK success; 1681–1723 processes only explicit removals and rows still in jTableMain; 8768–8827 puts key and update-counter predicates in generated UPDATE. The self-membership matrix preserves hidden rows, original offers and drafts across owner filter/reference writes. External writers before CHECK are rejected by pre-rule assertAggregateFresh; writers before CHECK and during a suspended child are rejected by workspace checkpoint conflicts. Focused 47 passed; containing 192 passed; seven direct storage consumers 311 passed. ON/OFF builds reported extractionVerified=true. Browser ON option-dialog 2/2 passed; the ON check-list case still fails in its nested TableEvaluator boundary assertion (`atomic boundary lost` at tests/fixtures/check-list-retained.ts:44) before the expected nested checklist. This fixture/runtime path is unchanged by the selection correction and needs separate diagnosis; OFF check-list plus option-dialog 3/3 passed. The specified recorder preload observed zero owner-close events in both modes. |
| Current CHECK validation and limitation | The source correction is limited to the retained XF310 CHECK baseline and its direct storage consumers. The unresolved ON checklist boundary failure is not attributed to this change. | The post-merge check recorded before the DELETE regression follow-up was `Found 0 errors and 19 warnings in 1566 files (284ms, 8 threads)`. The follow-up `npm run check` reports `All 1632 files are correctly formatted (660ms, 8 threads)` and `Found 0 errors and 19 warnings in 1566 files (305ms, 8 threads)`; `git diff --check` passed. Visual UI review was not performed. |
| Preserve pinned XF310 offered-row behavior when CHECK itself inserts or deletes a detail. | A successful owner CHECK write refreshes baseline revisions only for originally offered rows that still exist and refreshes membership using the original offer context. An owner-inserted detail remains in storage but is not added to the already offered draft; SAVE processes the original rows. If CHECK deletes an originally offered detail, rebase returns false rather than rereading it and throwing 404; CHECK completes, and a later SAVE is refused because the offered row is missing, leaving the real deletion intact. | Pinned XeadDriver source SHA 6c077773b74c6d7dbcc253835cf8d347e4ffb1ef: XF310.java:1598–1668 CHECK validates existing displayed rows; 1681–1723 SAVE processes current displayed rows and does not delete absent rows; 8768–8827 includes the update-counter predicate. New storage tests verify self-insert persists while the original draft saves, and self-delete completes then refuses SAVE; child rollback tests remain unchanged. |
| Header DELETE after a CHECK self-insert without an enforced incoming reference follows Driver's removed-row queue; no delete-only membership fence is added. | Pinned XF310 queues only rows explicitly removed from the grid and processes that queue before deleting the header. `AggregateFrame.aggregateDeleteSteps` processes submitted removals, then `guardDelete` blocks only configured enforced incoming references; there is no implicit cascade. | A new roots-ON storage regression inserts a detail during CHECK (the retained offer stays at one row), then deletes the header with the fixture reference unenforced. The header is removed while both detail rows remain, matching pinned XeadDriver SHA 6c077773b74c6d7dbcc253835cf8d347e4ffb1ef, XF310.java:1894–1935, 2161–2195, 2269–2271. Focused reproduction 1/1; containing transactions 193/193; existing enforced-reference guard suite 27/27. Existing enforced-reference guard coverage remains in `application-check-list-delete.test.ts`; adding a fence for this case would be stricter than Driver. |
| Retain submitted state only for draft-bearing retained addition actions. | `BorrowedXf000Execution.#aggregate` receives the discriminated `AggregateAdditionInput`; `select`, `cancel`, and `finish` have no `draft`, while `list`, `prompt`, and `call` do. The explicit `'draft' in operation` guard matches the existing retained workspace owner and was required by the final `tsc --noEmit` failure after merging row-190 behavior. It does not alter the explicit `caughtScriptError` checks. | `npm run check` (TypeScript), plus the post-merge row-190 forced-ON case that verifies unchanged child-error and draft-preservation assertions. |
| Mark recoverable retained XF110 batch-reply validation/refusal messages as errors in `BorrowedXf000Execution.#subList`, while leaving the legacy `ScriptExecution` path unchanged. | The `BatchDialog` is consumed by `apps/web/src/ExecutionBatch.tsx` through `ExecutionMessage`; error severity renders the alert expected by retained edit validation. | Exact browser acceptance: `tests/e2e/batch-list.spec.ts` cases `BatchBrowser` and `OtherBatchBrowser` assert the input-digit error alert and retry. Source-level regressions: `packages/storage/src/application-borrowed-batch.test.ts` and the switched case in `application-list-lifecycle.test.ts`; OFF consumer coverage: `application-batch-navigation.test.ts`. |
| Preserve retained edit validation alerts and the status after a valid draft-only `batchEdit`; do not classify CHECK's field-state summary as a second page alert. | The `BatchDialog` is consumed by `apps/web/src/ExecutionBatch.tsx` through `ExecutionMessage` and the `FieldStateMessages` controls. | `tests/e2e/batch-list.spec.ts` asserts both the invalid-input alert and the later unsaved-draft status; `tests/e2e/batch-update.spec.ts` guards against duplicate summary/field alerts. |
| Remove the accidental 200-row total cap from the switched XF110 server-owned selection set and NEXT dispatch; preserve the separate 200-row contract for non-batch RETURN_ROWS. | `application-workspace-execution.ts` validates batch replies; `BorrowedXf000Execution.#selection` accumulates page deltas and starts `#subList`; `ExecutionBatch.tsx` selects each visible page. | `tests/e2e/batch-list.spec.ts` has the 251-target cross-page test. `packages/model/src/execution.ts` documents that XF110 has a server-owned target set with no business cardinality cap, unlike other frames. |
| Apply the repository's required formatting to the retained `#selection` uniqueness guard (no semantic change). | The guard accepts a de-duplicated row selection before `#subList` consumes the retained XF110 reply. | `application-borrowed-batch`, `application-list-lifecycle`, and `application-batch-navigation`: 77 tests pass with the switch ON and OFF; `npm run check` passes. |
| Keep the displayed one-row page revision aligned with the retained offer only when that same Workspace read advanced the row revision. | `BorrowedXf000Execution.#selection` refreshes the read row revision; `WorkspaceExecution.#present` validates the manual row payload against selectable offers; `ScriptLauncher.select` sends the displayed key/revision. | New row-280-derived case in `tests/e2e/initial-continuation-review.spec.ts` asserts read-rule update, automatic child return without relist, and manual reselection. The remote `0d9407a2` checkpoint reported 6/6 ON/OFF while the page-object query-count adjustment was present; current merged-tree validation is pending. `application-execution.test.ts` and `application-list-continuation.test.ts` passed 26/26 OFF at that checkpoint and retain stale-revision rejection. |
| Route retained XF100 `ProcessRowIfOnlyOne` detail rows through the auto-selection reply rather than direct list close. | `BorrowedXf000Execution.#selection` produces `autoSelection`; `WorkspaceExecution` consumes it through the retained selection/reply dispatcher and invokes `DetailFunction`. The initial query handoff keeps the HTTP owner pending until the child result; the post-write route-less relist suppresses recursion. | Rows 280–281 pass their unchanged ON assertions 2/2 focused; their current-containing results are recorded above. Row 280 observes `child 1` and one retained query; row 281 observes `row1 updated` and two queries after relisting. The separate all-reads case is unassigned and remains subject to the original HTTP query-request oracle; no page-object value is counted as a query. |
| Keep the displayed one-row page revision aligned with the retained offer only when that same Workspace read advanced the row revision. | `BorrowedXf000Execution.#selection` refreshes the read row revision; `WorkspaceExecution.#present` validates the manual row payload against selectable offers; `ScriptLauncher.select` sends the displayed key/revision. | New row-280-derived case in `tests/e2e/initial-continuation-review.spec.ts` asserts read-rule update, automatic child return without relist, and manual reselection. The remote `0d9407a2` checkpoint reports 6/6 ON/OFF with the page-object query-count adjustment present; current-tree validation is pending. `application-execution.test.ts` and `application-list-continuation.test.ts` passed 26/26 OFF at that checkpoint and retain stale-revision rejection. |
| Dispatch retained XF300 `dialog` and `checklist` actions through the existing `#scriptDialog` and `#auxiliaryDialog` helpers. | The retained XF300 `RuleExecution.control` runs inside `BorrowedXf000Execution.#header`; `WorkspaceExecution.#present` and `reply()` already admit, park, and resume the same borrowed frame, so the missing dispatch belongs at the owner boundary, not in `/reply`. The legacy `ScriptExecution` route is untouched. | Forced-ON browser cases `check-list.spec.ts` / `XF300 header and detail checklist callers resume in the same browser frame` and `header-execution.spec.ts` / `detail read input resumes the pending search instead of using a separate query connection` pass; each recorded 0 guard hits. `group-e1-browser-on.log` includes the first; `group-e1-xf300-dialog-on.log` includes the second. |
| Reject changed values for disabled retained record controls and batch-edit controls in `WorkspaceExecution.#present` before resolving the parked wait. | `apps/server/src/app.ts` routes switched runtime replies to the workspace owner; `WorkspaceExecution.reply()` calls the active `#present.send`, while `BorrowedXf000Execution.#subList` previously caught `nav.validate()` failures after the wait resumed and returned a re-offered state (HTTP 200). The validation is now a pure admission check against the offered `RecordDialog.controls` / `BatchDialog.editable` state, so rejected edits do not consume the step or mutate the draft. | Existing refusal assertions in `tests/e2e/field-state.spec.ts` (batch and record replies) and `tests/e2e/r14-record-controls.spec.ts` (protected record replies) remain unchanged. The earlier focused refusal run passed 9/9; the containing 26-execution ON result (15 pass/11 fail, 4 CHECK guard hits) was historical and predates the guard-path fix below. Current combined containing ON/OFF results are recorded in the guard-fix row. |
| Give forced-ON `detail-row-add.spec.ts` record-count probes a stable observer `X-Xtea-Tab`, while leaving switch-OFF requests unchanged. The probe reads committed rows in a separate Session instead of attempting another borrow from the active aggregate Session. | `apps/server/src/app.ts` derives `runtimeClient` from `X-Xtea-Tab`; the switched `/records` route delegates to the workspace list owner. This is test setup only; application storage admission and record-count assertions are unchanged. | Initial same-tab forced-ON candidate polls returned 409 with `{"error":"このセッションは処理の実行・入力待ちです。","fields":{}}`. Focused candidate cases pass 2/2 ON and 2/2 OFF; the full `detail-row-add.spec.ts` now passes 21/21 ON and 21/21 OFF after the row-190 fix, 0 retries and 0 guard hits. |
| Propagate a caught child-script failure from retained aggregate `CALL_TO_ADD` as an error and preserve the submitted aggregate draft when the owner re-offers the screen. | `BorrowedXf000Execution.#frame` captures the caught guest error; `#aggregate` turns it into the existing retained aggregate error path. `AggregateEditor` restores `AggregateDialog.input` when no row-addition-specific draft exists. This is the retained owner/client path; switch-OFF `ScriptExecution` is unchanged. | Row 190's unchanged forced-ON acceptance now displays `外部処理の失敗`, keeps the edited header, adds no detail row, and reaches the malformed-map checks. The focused case passes 1/1; the containing `detail-row-add.spec.ts` passes 21/21 ON and OFF; direct OFF consumers pass 14/14; all recorded guard counts are 0. |
| Remove uncommitted `create` rows locally before routing persisted-row deletion through the retained approval callback. | `ScriptLauncher` offers retained `removalApproval` and its removal callback is unavailable while another reply is busy; `AggregateEditor` is also consumed by `ApplicationRunner`, `HeaderDetailRunner`, and `RuntimeApplicationRunner`. Non-retained callers keep their existing local behavior. | Forced-ON stale-delete cases pass 3/3; the containing `detail-row-add.spec.ts` passes all deletion cases in its 20/21 ON run and 21/21 OFF run. `apps/web/src/AggregateEditor-race.test.tsx` passes 9/9 OFF. All recorded guard counts are zero. |
| Keep a distinct retained XF310 detail scope bound to each row snapshot between initial load and CHECK. | The `nativeAggregateRead` path in `loadBorrowedAggregateAsync` is consumed by `BorrowedXf000Execution.#aggregate`, then `AggregateFrame.validateRetainedCheck`; switch-OFF reads do not supply `nativeAggregateRead`. | `tests/e2e/clob-detail-review.spec.ts` preserves the unchanged Web/imported XF310 CLOB assertions (2 target cases pass ON); the containing four-case spec passes ON/OFF. Direct consumer suites are recorded below. |
| Re-offer retained XF310 field-state diagnostics after a refused validation save. | `AggregateEditor.save(false)` calls `retained.submit(input(), false)`; `ScriptLauncher` sends `action: 'save'`; `BorrowedXf000Execution.#aggregate` consumes the refusal from `#retainedAggregateAction`. For an `AggregateCheckDiagnostic` only, it now obtains `aggregate.restore()` and restores the submitted draft via `restoreDraft`. `AggregateEditor.receiveOffer` then receives the refreshed field-state maps while retaining user values. The legacy `ScriptExecution` and the separate retained CHECK path are unchanged. | Forced-ON exact cases in `tests/e2e/field-state.spec.ts` (lines 482 and 585) initially failed at `.field-error` visibility; response traces showed an aggregate message but empty header/row `fieldStates`. Both cases pass after the change. Despite the handoff's “CHECK” label, both requests were `action: "save"`. No assertion or oracle changed. |
| Historical rejected candidate: distinguish row 249's bare-null invocation by API origin or a prior key-input cancel. | `HeaderInvocation.read` catches `NullHeaderKey` for the retained native owner and opens the unloaded-header modal. The initial-null O09 probes use the same `instance.callFunction` API; no source evidence was then available to justify changing the result after an earlier cancellation. | At that earlier checkpoint row 249 remained open. The API-origin-only candidate passed its browser test but caused four O09 explicit-null modal-return failures. The later shared-history candidate also passed row 249, but was removed because no source-backed rule supported the sequence distinction. This is historical candidate evidence; the pinned sources and current oracle are recorded above. |
| Admit retained header-row and XF100 selection-prompt replies; surface retained batch-prompt exceptions at error severity; stage component-origin aggregate row removal without invoking native removal approval. | `WorkspaceExecution` validates retained header/selection/record replies; `BorrowedXf000Execution.#header`, `#record`, `#selection`, and `#retainedRemove` consume them; `ScriptLauncher` and `AggregateEditor` preserve the pending state/draft. | Initial focused forced-ON run: 8 selected cases, 5 pass / 3 fail; first failures are recorded above. Later target rows 233, 234, 521–523, 528, 559 and 561 are closed. Prompt containing files: 18 passed / 24 failed ON (22 T3/report rows plus 2 unmapped cases), 42/42 OFF; direct storage consumers 7 files, 260/260 OFF. The current final `npm run check` result is below. |
| Preserve the aggregate draft for typed prompt-value/key validation and field validation; propagate unexpected callback failures. | `AggregateRowAddition.preparePrompt` owns this retained prompt-completion callback and sees `applyFormPrompt`'s protected-key refusal; `WorkspaceExecution` only delivers the reply and cannot distinguish that recoverable row-field error from a programmer/runtime failure. A small `PromptValidationError` type in `packages/model/src/prompt.ts` marks only existing prompt-value and locked-key validation outcomes, while `FieldValidationError` covers ordinary input rules. The storage change remains limited to this callback in `packages/storage/src/application-row-addition.ts`, not the general `/reply` dispatcher. `AggregateEditor` renders the refreshed detail offer and preserves the draft. The switched-host test change uses a stable observer tab only when `XTEA_S12_FORCE_HOST=1`; the retained wait, OFF request sequence, and downstream assertions remain unchanged. | Exact browser acceptance: `tests/e2e/prompt.spec.ts` row 561, unchanged alert/draft/data assertions. Storage failure-path regression: `application-aggregate-prompt-integration.test.ts` injects a `TypeError` from `AggregateFrame.refreshOffer` and asserts it escapes field-error conversion; typed mapping is covered in `application-prompt.test.ts`. Direct consumers to run OFF: `application-aggregate-prompt-integration.test.ts`, `application-retained-prompt.test.ts`, `application-prompt-exchange.test.ts`, `application-filter-prompt.test.ts`, `application-prompt.test.ts`, `application-aggregate-numbering-delete.test.ts`; browser consumer: `runtime-restored-prompts.spec.ts`. |
| Dispatch a retained CHECK child through an already registered function-type owner instead of rejecting it before owner dispatch; preserve the guard for unregistered child types. | `BorrowedXf000Execution.#invoke` admits registered selection/header/record/aggregate owners (or an admitted report) while carrying the parent transaction owner and `checkView`; `/reply` remains only the parked-wait delivery path. | Four focused `R14 XF390` cases pass ON, 4/4 with 0 guards. Containing `field-state.spec.ts` + `r14-record-controls.spec.ts` pass 26/26 ON and 26/26 OFF, 0 guards. Direct OFF consumers pass 501/501 in 8 files. Build verified 302 files; logs are listed in the guard section below. |
| Match the retained header-row reply status when `RETURN_ROWS` updates the caller without routing away. | `BorrowedXf000Execution.#header` consumes the header reply delivered by `WorkspaceExecution`; the legacy `ScriptExecution.#header` path and the OFF behavior are unchanged. | Row 237's unchanged `header-execution.spec.ts` assertion verifies the status, retained row values, and return to the caller. The focused forced-ON trace showed both `headerCheck` replies accepted before `headerRows`; the retained branch previously omitted the status that the legacy branch already sets. |
| Give the positive R08 review fixture writes unique record-attempt headers. | `r08ReviewFixture` is consumed only by `tests/e2e/r08-list-actions.spec.ts`; the browser-only fixture now lives under `tests/e2e/support` and uses the shared seed-header helper. | Rows 616–617 and 622–623 are the exact `RV-01`, configured `RETURN_ROWS`, and `RV-02` cases; unchanged downstream assertions remain the acceptance checks. The forced-ON baseline traced all four first failures to the missing `X-Xtea-Record-Attempt` on the fixture seed POST. |
| Admit documented retained XF100 `CALL(...)` and `LINKED_CALL(...)` list actions plus Excel output against the active selection offer. | `WorkspaceExecution` validates enabled list buttons, linked row identity and the offered checked set before `BorrowedXf000Execution.#selection` dispatches by the model's configured call/mapping; `WorkspaceExecution.outputExcel` projects the still-pending dialog/page without consuming the wait. Legacy `ScriptExecution` remains unchanged. | `r08-list-actions.spec.ts` `RV-01` and both `RV-02` keyboard variants cover checked-row preservation, CALL/LINKED errors and routing, and Excel export. Traces reproduced the initial 422 `selectionButton` refusal, then the separate Excel refusal, and now the unsupported retained `selectionLink` after Excel succeeds. |

The `application-execution.ts` edit is needed because the retained `/reply`
dispatcher only delivers an admitted reply to its parked wait; it does not own
`RuleExecution.control` action dispatch. Before this change, the XF300 owner
raised the unported-bridge guard for these two actions. Dispatching by the
documented action kinds reuses the existing retained wait helpers without
sample-specific behavior or changing switch-OFF execution.

Historical row-249 investigation note, before pinned-source retrieval: the
first forced-ON failure was the remaining header dialog at
`tests/e2e/header-key-input.spec.ts:330` (expected 0, received 1). The actual
retained path is `BorrowedXf000Execution.#frame` → `#invoke` → `#header` →
`HeaderInvocation.read`: a bare `TENANT: null` throws `NullHeaderKey`, and the
retained native catch signals owner-close and presents the unloaded-header
modal. O09's initial-null cases reach the same `instance.callFunction` API and
expect that modal. The hash-verified capture
`docs/inventory/driver-header-key-endings-1118-reference.json` contains
separate original-source explicit-null and actual key-cancel cases for pinned
1.3.34 and binary 1.3.36. Each case calls `instance.callFunction('KH_VIEW')`
once and the caller continues afterwards: explicit null returns 99 and records
an NPE at `XF300.fetchHeaderRecord` (pinned line 1276, binary line 1278), with
one notification; key Cancel returns 01 with no exception or notification.
No captured case calls again with null after Cancel. At that earlier stage, the
capture hashed `XF300.java` as
`ebfc5c99ae4010940e8f7b59956cc00893871157695a1c5285d0d1e378f8448b` and
`xteadrv.jar` as
`3b4c39c49dc4aa1c816570e80fb27e4c50bf99652f51e20a7cdc06f398d83754`; it
identified the extracted source only by a Windows temp path. A targeted local
scan then found no source/archive under `/home/ubuntu`; this was not a permanent
blocker. The pinned source now retrieved and the current oracle are summarized
at the top. No captured original-source case exercises cancel-then-null as one
sequence, so instance reuse in that sequence remains unverified. At that earlier
checkpoint the row remained open and no candidate policy or oracle had been
adopted; the current closure is recorded above.

Retained batch presentation changes are limited to `BorrowedXf000Execution.#subList`; switch-OFF `ScriptExecution` is not edited. The 251-target case now passes its full NEXT/edit/PREV/restore journey. A separate retained XF100 detail auto-selection change is still incomplete: the post-write test displays the child-updated row, but its retained-query count is one instead of two, and the initial-list child message is not rendered. T4 rows 146–147 are now closed: retained XF310 aggregate reads previously reused one live detail scope across rows while storing copied row values, so CHECK rebound fresh CLOB fields and replaced the old-value carrier identity. The retained read now gives each row its own live scope and keeps that scope as the row values; the forced-ON Web/imported CHECK cases preserve the old CLOB identity. No test oracle changed.

## Reference-selection checkpoint (CSV rows 700–701)

| Change | Consumer / invariant | Evidence |
| --- | --- | --- |
| Admit generic XF200 `reference` replies in `RecordInvocation`; expose the existing reference-page reader | `BorrowedXf000Execution.#record` performs reference selection in the borrowed Session and applies only an offered candidate/revision | Focused forced-on case: 2 passed, 168 skipped. Containing files: ON 184/184, OFF 184/184. Direct consumers OFF: 15/15. Logs: `.orchestration/s12e-retained/ref-reference-focused-final.log`, `on-containing.log`, `off-containing.log`, `off-consumers.log`. |
| Temporarily resume the same retained owner around reference-page reads, then re-wait on the same step and refresh its epoch | `WorkspaceExecution.queryPage` and `RuntimePresentationService.workspaceQuery` query while XF200 selection is pending without settling or creating a second Session borrow | Focused test initially exposed `No active manual transaction use-right`; after this fix the focused authored/imported cases pass. |
| Project reference-page results against the authorized target table | Runtime-principal `/query` consumer continues to enforce active retained function/reference identity | Imported runtime browser path passes in both viewports ON and OFF; final counts are recorded below. |
| Add the existing record-attempt header to the imported runtime journey's direct conflict probe. | The switched XF200 write endpoint requires an attempt ID before admitting the request; the original 409, draft retention, and save assertions stay unchanged. | The direct conflict probe still passes. After the normal list close, the unaltered forced-ON journey times out at `runtime.spec.ts:109` waiting for `バックアップして適用`; OFF passes 2/2. |
| Expose cancellation for the exact retained run in checkpoint-conflict state; keep retry and unrelated actions fenced. | `ScriptLauncher.act` admits only DELETE `/runs/<current-id>` while `checkpointConflict` is present; `WorkspaceExecution.cancel` retires the current execution scope. | Separate scope test: `ScriptLauncher-runtime-scope.test.tsx` 19/19 OFF; `application-delete-transactions.test.ts` 30/30 ON and OFF. This UI capability is not used to close rows 700–701. |
| Preserve the retained reference-page result type, narrow Excel output to function-bearing dialogs, and make non-selection button replies type-safe. | `AppPage` is imported for retained reference reads; reference identity is captured only after selection validation; unsupported Excel output and list-button dispatch remain rejected without changing switch-OFF execution. | Focused consumers OFF: 282/282 tests pass (`retained-type-consumers.log`); final `npm run check` is recorded below. |

The original retained-reference failure at CSV rows 700–701 was a 422 on
`runtime.spec.ts:39` (`このワークスペース実行では使用できない操作です。`).
Reference dispatch/page reads now pass their focused and containing checks. The
subsequent normal close/apply journey is a separate, still-failing path. The
normal `閉じて戻る` button calls `reply(true)`
(`ExecutionHeader.tsx:272–273`, `ScriptLauncher.tsx:1769–1771`), which sends
the existing workspace reply. `BorrowedXf000Execution.#selection` accepts the
close at `application-execution.ts:5146–5148`; its ordinary XF100 close calls
the native-automatic checkpoint at `application-execution.ts:4772–4773`.
The prior trace shows this checkpoint returns
`Workspace dependency changed in xtea_definition_versions`: the Session is
pinned to applied revision 1 while the definition dependency has advanced to
revision 2. `WorkspaceImage.validate` scans and rejects that changed metadata
at `sqlite-workspace-image.ts:523`; `WorkspaceExecution.#settle` preserves the
pending work as a waiting `checkpointConflict`
(`application-workspace-execution.ts:928–938`). This is not settled as a
successful close.

The old ON-only test block then sent DELETE to cancel that exact waiting run
before continuing to apply the definition. No original Driver source supports
that added action: `FIX-1124b-owner-close-design.md:14` describes XF100's
native error-close/Map99 rollback and ordinary `cancelWithMessage`, not a
workspace DELETE after normal close. The block has been removed from
`runtime.spec.ts`. With the normal journey restored, forced ON fails in both
viewports at line 109 while waiting for `バックアップして適用`; OFF passes
2/2. The checkpoint conflict protects stale Session state and is not suppressed.
Rows 700–701 remain open; the earlier 2/2 ON result that used the test-injected
DELETE is historical and does not close them.

`ScriptLauncher` still exposes a separate explicit conflict-cancel action;
its dispatcher permits only DELETE for that exact current run
(`ScriptLauncher.tsx:631–636,1140–1160`). Its own scope/transaction tests remain
the evidence for that feature, not for the normal close/apply journey.

The guard recorder was verified with a synthetic diagnostics-channel event,
which wrote exactly one JSONL entry. The final forced-ON browser run produced
no guard log, establishing 0 guard hits for the run.

## Historical assigned row ledger at 9102ac54 (pre-recheck; superseded)

Row numbers are the physical source rows (including the header) from the assigned
S12d files. Untested rows are explicitly left open until reproduced or covered.

### Assigned T4 rows

| T4 rows | Status | First failure / evidence |
| --- | --- | --- |
| 29, 30 | Closed | Baseline first failed at `batch-list.spec.ts` line 64 because retained `messageSeverity` was absent. The severity fix plus the matching draft-only success status now pass both `BatchBrowser` and `OtherBatchBrowser` cases; switch-OFF consumer tests also pass. |
| 31 | Closed | First forced-ON failure was `batch-list.spec.ts` line 193: the retained XF110 selection set stopped at 200. Removing the total cap (the model comment specifies no XF110 business cardinality cap) makes all 251 targets survive selection, NEXT, sparse edits, PREV, and browser restore. One intermediate uninstrumented run timed out at line 200 with `/reply` pending; temporary stage tracing then showed all 251 row reads and grouping initialization complete, and the final uninstrumented 5-case build+Playwright run passed the full test. |
| 33, 34 | Closed | The selected `BatchUpdateBrowser` and `DifferentUpdateBrowser` cases exercise CHECK/retry/restore, UPDATE, close, and the exact return path. Latest forced-ON run passes both; the duplicate-alert regression from the first severity patch was removed by leaving CHECK field-state summaries at status severity. Switch-OFF consumer tests also pass. |
| 203 | Closed | Forced-ON `XF110 list, detail and batch controls render native state and survive rejection/reload/correction` refusal probe now returns 422 before consuming the held reply; focused rebuilt browser run passed (1/1, 0 guard hits). |
| 146–147 | Closed | Baseline forced-ON Web and imported XF310 cases failed at `clob-detail-review.spec.ts` line 59: retained `action:'check'` closed `Launch` with `RETURN_CODE=99` and `old Clob advanced`. `listRecordSteps` reused one retained detail scope and copied values into the row snapshot; the later CHECK rebound fresh detail fields. It now allocates a separate scope for each retained aggregate row and retains the live scope as that row's values. The unchanged Web/imported XF310 assertions both pass with the switch ON; the full containing spec passes ON and OFF. 0 recorded guard hits. |
| 280, 281 | Closed | Exact unchanged acceptance cases pass focused forced ON (2/2) and both target cases pass within containing ON/OFF runs. Row 280 observes `child 1`, `row1`, one retained query, and stable reload. Row 281 observes `row1 updated`, two queries including the post-write relist, and no recursive child after reload. The separate unassigned 52-row all-reads case remains unresolved: containing ON is 4/5, failing at line 249 with `Expected: 1 / Received: 0`; containing OFF is 5/5. The initial page embedded in the start response is not counted as an HTTP query. |
| 157, 160, 303–304, 392–393, 397, 447–448, 696 | Closed | Forced-ON baseline passed each selected case once. These are 10 distinct assigned rows (not retry counts); the full baseline had 153 executions and no Playwright retries. |
| 156, 158–159, 161, 343, 383–384, 646, 648 | Still failing | First assertion is `expect(locator).toBeVisible()`; exact test title, assertion line, and locator are keyed by the same physical row ID in `.orchestration/s12c/browser-classification.csv`; raw run: `.orchestration/s12e-retained/step1-assigned-browser-on.log`. |
| 162 | Still failing | First failure is a locator click against a closed page/context/browser in the broad-run result; exact assertion and source row: CSV row 162 and `step1-assigned-browser-on.log`. |
| 292 | Still failing | First assertion is `expect(received).toHaveLength(expected)`; exact expected/received and source location: CSV row 292 and `step1-assigned-browser-on.log`. |
| 293, 305–307 | Still failing | First assertion is `expect(locator).toHaveValue(expected)`; exact value and source location are row-specific in CSV and the broad-run log. |
| 347 | Still failing | First failure is `page.waitForEvent`: target page/context/browser closed; exact source/test entry: CSV row 347 and broad-run log. |
| 437, 441 | Still failing | First failure is `scrollIntoViewIfNeeded`: target page/context/browser closed; exact source/test entry: CSV rows 437 and 441 and broad-run log. |
| 647 | Still failing | First assertion expected 2 and received 3; exact test and assertion are CSV row 647 and the broad-run log. |
| 700–701 | Still failing | The original reference-reply 422 at `runtime.spec.ts:39` is fixed by the retained reference dispatch/page path. However, with the ON-only DELETE removed, the full unchanged journey fails in both viewports at `runtime.spec.ts:109`, waiting for `バックアップして適用` after the normal XF100 close meets the stale `xtea_definition_versions` checkpoint conflict. The prior trace captured `Workspace dependency changed in xtea_definition_versions`; source chain and no-cancel ON/OFF results are in the reference checkpoint above. |
| 420–435 | Still failing | The forced-ON rerun included the complete O01 spec and prerequisites: 36 O01 test executions, 16 assigned rows, 0 retries. Rows 420–421 first failed with a visible dialog remaining (`getByRole('dialog')`: expected 0, received 1); row 422 timed out selecting `Orders search`; row 423 expected 2 selected-row checkboxes, received 0; row 424 timed out on the authored order button. Row 425 failed the PDF/XLSX `toMatchObject`; row 426 failed the backup/restore `toMatchObject`. Rows 427–428 failed with `ENOENT` for `o01-model-authored-restore.bin` at `tests/e2e/support/o01-model-restore.ts:46`; these are dependent setup fallout, not product failures. Row 429 first failed with a visible dialog remaining; row 430 timed out selecting the `Journey search` row; row 431 timed out on the native order button. Rows 432–433 failed their PDF/backup `toMatchObject`; rows 434–435 failed with `ENOENT` for `o01-model-native-restore.bin` at the same helper. Prerequisites passed before these assigned cases. The exact first failures and setup fallout are recorded above; no reassignment is inferred. Full-run evidence: `.orchestration/s12e-retained/group-e1-browser-on.log`. |

### T1 rows assigned to “T4 / retained”

| T1 rows | Status | First failure / evidence |
| --- | --- | --- |
| 66, 266, 455, 459, 559 | Closed | Forced-ON baseline passed each selected case once. |
| 91 | Closed | Forced-ON `XF300 header and detail checklist callers resume in the same browser frame` passes; the post-fix run has 0 guard hits. The same containing case also passes with switch OFF. |
| 236 | Closed | Forced-ON `detail read input resumes the pending search instead of using a separate query connection` passes (1 test, 0 guard hits). This exercises `session.getInputDialog()` from a retained XF300 detail rule. |
| 249 | Closed; source-backed error-modal oracle | Pinned `XF300.java` confirms explicit null reaches the error-message/rollback/close path (RETURN_CODE 99), while key-input cancellation closes with 01; the Web trace confirms the exact cancel-then-null order. The forced-ON assertion now distinguishes the no-tab error modal from a loaded header; OFF's zero-dialog assertion is unchanged. Focused ON 1/1, containing ON 25/25 and OFF 26/26, direct consumers OFF 378 passed with 4 expected failures. |
| 209, 629, 633–636, 638–639 | Closed | Retained disabled-control refusal probes in `field-state.spec.ts` and `r14-record-controls.spec.ts` pass forced ON after rebuilt server output; all 9 selected cases (including T4 row 203), 0 retries, 0 guard hits. Exact run: `.orchestration/s12e-retained/group-f-refusal-on-built.log`. |
| 63, 261, 390–391, 399–400, 632, 644 | Still failing | These rows retain their recorded first failures; row 521 is tracked separately below after its focused ON pass. |
| 618–621 | Closed | Current-tip unchanged `RV-R08-05` variants (MENU/self × nested false/true) pass in containing R08 ON and OFF (9/9 each); the former missing-dialog failure is not reproduced. |
| 521 | Closed | CSV row 521 is the retained filter-prompt variant generated at `prompt-exchange.spec.ts:500`; its unchanged assertion passes in the current containing ON/OFF runs. |
| 522–523, 528 | Closed | Rows 522–523 are the retained header/detail prompt variants (`prompt-exchange.spec.ts:521`, generated at line 500); row 528 is the record-to-InputDialog prompt (`prompt-exchange.spec.ts:836`, declaration at line 812). Their unchanged assertions pass in the current containing ON/OFF runs. |
| 105 | Still failing | First assertion is `expect(locator).toBeChecked()`; exact locator/source assertion is CSV row 105 and the broad-run log. |
| 165, 168–170 | Still failing | First assertion is `expect(received).toContain(expected)`; exact values/source assertion are CSV rows and the broad-run log. |
| 166 | Still failing | First assertion expected locator count 0 and received 1; exact locator/source assertion is keyed by CSV row 166 and the broad-run log. |
| 171–172, 174–176, 179–180, 182–189 | Closed | Forced-ON candidate selection purchase and delivery cases pass 2/2 after `records()` uses a separate stable observer tab; the remaining rows pass in the containing `detail-row-add.spec.ts` run (21/21 ON and OFF). The unchanged downstream record-count assertions are reached. Initial same-tab requests returned HTTP 409 with `{"error":"このセッションは処理の実行・入力待ちです。","fields":{}}`; the exact busy-guard branch/disjunct was not instrumented, so no storage path was changed. |
| 177–178 | Closed | `RV-R21-06 deleted row` and `deleted row error` pass after uncommitted `create` rows use the existing local draft-removal path while a preview reply is pending. The focused forced-ON deletion selection passes 3/3; all three deletion rows pass in the containing 21/21 ON and 21/21 OFF runs. No assertions changed. |
| 181 | Closed | `INT-RV01 ... row deletion through final SAVE` passes after the stale uncommitted row is removed locally; the containing `detail-row-add.spec.ts` passes 21/21 ON and 21/21 OFF. No assertions changed. |
| 190 | Closed | The baseline first failed at `tests/e2e/detail-row-add.spec.ts:908` because the retained aggregate-add child exception was consumed as a normal return. Propagating the caught child error makes the unchanged alert assertion pass; the next run exposed a second issue at line 909 (`失敗しても保持` expected, `元の見出し` received). The owner now retains the submitted `operation.draft`, and `AggregateEditor` restores `AggregateDialog.input` if there is no row-addition-specific draft. The unchanged row-190 case passes 1/1 forced ON, including the edited-header, no-detail-row, zero-record and malformed-map checks. The full containing spec passes 21/21 ON and 21/21 OFF; 0 retries and 0 guard hits. |
| 193–201 | Still failing | First failure is `page.waitForEvent`: target page/context/browser closed; exact first-failure blocks and source rows are in CSV and the broad-run log. |
| 205 | Closed | The earlier fixture POST refusal at `field-state.spec.ts:299` (CSV row 205 / test declaration line 214) is superseded by the latest merged containing run: the unchanged test passes ON and OFF. |
| 206 | Closed | The earlier forged-aggregate 422/404 mismatch at `field-state.spec.ts:433` is superseded by the latest merged containing run: the unchanged test passes ON and OFF. |
| 233 | Closed | CSV row 233 is `native definitions open header tabs from a list, edit a child and retain parent context` (`header-detail.spec.ts:164`; test declaration line 122). Its unchanged assertion passes in the containing ON/OFF runs. |
| 234 | Closed | CSV row 234 is `common child XF310 shows later-rule failure, retains drafts across browser restoration, CHECKs and retries an atomic removal/update` (`header-detail.spec.ts:335`; declaration line 279). Its unchanged assertion passes in the containing ON/OFF runs; the final records read uses the active tab identity. |
| 237 | Closed | CSV row 237 is `detail rows call their function and checked rows return to the caller` (`header-execution.spec.ts:217`; declaration line 176). When retained `rowsReturn()` does not route away, the owner now sets `選択行を返信しました。`; focused ON and OFF cases pass with the unchanged status assertion and seeded records. |
| 262 | Still failing | First assertion expected locator count 2 and received 0; exact selector/source assertion is CSV row 262 and the broad-run log. |
| 294, 344, 643, 658 | Still failing | First assertion is `expect(locator).toHaveValue(expected)`; exact value/source assertion is keyed by each row in CSV and the broad-run log. |
| 615 | Closed | `configured XF100 buttons and LINKED calls retain state, keyboard/reload, composite keys and narrow layout` passes unchanged in containing R08 ON and OFF (9/9 each); the former missing-`年度` failure is not reproduced. |
| 346, 358, 360–362 | Still failing | First failure is `page.waitForEvent`: target page/context/browser closed; exact source/test entries are in CSV and the broad-run log. |
| 359 | Still failing | First assertion expected 1 and received 0; exact test/source assertion is CSV row 359 and the broad-run log. |
| 376 | Still failing | First assertion expected HTTP 200 but received 422; exact request and source assertion are CSV row 376 and the broad-run log. |
| 377, 385, 640 | Still failing | First failure is `locator.click`: target page/context/browser closed; exact source/test entries are in CSV and the broad-run log. |
| 381–382 | Closed | Exact-four pre-save CHECK checkpoints, rejected-save equality/no-data effects, and existing accepted-save persistence/status assertions pass 2/2 ON and 2/2 OFF. The aggregate-specific terminal notice now uses the completed reply's `aggregateSaved` flag. |
| 451–453 | Closed | The filtered XF310 option-dialog set passes 10/10 ON and 10/10 OFF, including ordinary check/decline/failure. The 4c imported/native input-refusal, explicit-child, and recovery matrix passes 6/6 after epoch-aware scope settlement. |
| 456–458 | Closed | The filtered XF310 option-dialog set passes 10/10 ON and 10/10 OFF, including atomic/common-child check/decline/failure. The same 4c epoch matrix passes 6/6. |
| 444 | Closed | Exact CSV row 444 maps to `O08 RV04: 390px ordinary inline XF310 reveals invalid header after bottom CHECK and preserves ordinary restoration scroll` (`o08-accessibility.spec.ts:513`); the adjacent nested-modal variant is the second case. Line 620 is the ordinary-inline saved-value read, not a different test. Same-tab ON read returned 409 while the retained owner was waiting; forced-ON-only observer-tab setup passes both variants ON and OFF. Assertions are unchanged. |
| 561 | Closed | CSV row 561 is `definition-driven prompts exchange filter, form and aggregate values; cancel and protected keys preserve drafts` (`prompt.spec.ts:212`; declaration line 175). Its unchanged row-alert, draft, and record assertions pass with a separate stable observer tab only under forced ON; OFF omits the observer header and keeps the original retained wait. `PromptValidationError` and `FieldValidationError` are the only expected recoverable errors handled by the retained completion callback; the unexpected-`TypeError` regression passes in the roots-enabled integration test. |
| 616 | Closed | CSV row 616 is `RV-01: checked offered rows survive CALL cancel/00, LINKED20 and recoverable exception, but relists clear them` (`r08-list-actions.spec.ts:351`). The focused target passes 1/1 ON and 1/1 OFF after retained Excel output, configured LINKED dispatch, and CALL return-code 10/20/30 relist/reset support; the ON containing case also passes. The OFF target logged 0 guard events. |
| 617 | Closed | CSV row 617 is `configured RETURN_ROWS and NULL retain authoritative source return semantics in the browser` (`r08-list-actions.spec.ts:439`). It passes in the current forced-ON containing run and the prior focused ON/OFF cases. |
| 622–623 | Closed | CSV rows 622–623 are the RV-02 duplicate Position/Number keyboard-resolution cases (`r08-list-actions.spec.ts:594`). Both pass in the current forced-ON containing run and the prior focused ON/OFF cases. |
| 637 | Closed | The earlier RV-07 first assertion expected selected tab `controls` and received `helper` at `r14-record-controls.spec.ts:1132`; the unchanged test passes in the latest merged containing ON and OFF runs. |
| 657 | Still failing | First assertion is `expect(locator).toContainText(expected)`; exact content/source assertion is CSV row 657 and the broad-run log. |
| 661, 663 | Still failing | First assertion expected `record` and received `undefined`; exact test/source assertion is CSV rows 661 and 663 and the broad-run log. |

Excluded T1 ownership rows: `65, 74, 84–87` belong to T2 cancellation; `238` is an
OFF-control fixture and remains OFF.

## Staged test counts and checkpoints

| Change | Consumer | Test evidence |
| --- | --- | --- |
| Gate `AggregateEditor`'s row-preview owner header on the switched/direct predicate. | OFF `/aggregate/row` guard rejects owner headers without direct registration; the resulting missing preview prevented retained prompt-add validation. | Full `runtime-restored-prompts.spec.ts` passes 4/4 ON and 4/4 OFF, 0 guards; see the causal trace and implementation row above. |
| Use a stable observer tab to read the committed O08 RV04 result only under the forced-ON host. | The active retained XF310 owner is still waiting after save; same-tab `/record` read returned 409. | Exact CSV row 444 maps to both O08 RV04 variants. They pass 2/2 ON and 2/2 OFF with unchanged field-state and saved-value assertions. |

| Stage | Switch | Result |
| --- | --- | --- |
| Prompt containing browser files | ON, `--workers=1` | 18 passed / 24 failed; rows 233, 234, 521–523, 528, 559, and 561 passed; 0 guard hits. 22 failures map to T3/report rows 530–540 and 542–552; the remaining two are `header-detail.spec.ts:8` and `prompt.spec.ts:382`, not mapped to an assigned retained-prompt row. Log: `.orchestration/s12e-retained/prompt-containing-on.log`. |
| Prompt containing browser files | OFF, `--workers=1` | 42/42 passed; 0 guard hits. Log: `.orchestration/s12e-retained/prompt-containing-off.log`. |
| Prompt storage consumers | OFF | 7 files, 260/260 passed. Log: `.orchestration/s12e-retained/prompt-direct-consumers-off.log`. |
| Restored-prompt browser consumer | ON, `--workers=1` | 4/4 passed; 0 guard hits. Log: `.orchestration/s12e-retained/runtime-restored-on.log`. |
| Restored-prompt browser consumer | OFF, `--workers=1` | 4/4 passed; 0 guard hits. Log: `.orchestration/s12e-retained/runtime-restored-off-final.log`. |
| Row 237 + exact row 444 RV04 consumers | ON, `--workers=1` | Row 237 fails 0/1 at `header-execution.spec.ts:254` (missing `選択行を返信しました。` status); after the observer setup, row 444's two variants pass 2/2. 0 guard hits. Logs: `.orchestration/s12e-retained/row237-444-on.log`, `row444-on.log`. |
| Row 237 + exact row 444 RV04 consumers | OFF, `--workers=1` | 3/3 passed; row 237 plus both RV04 variants, 0 guard hits. Log: `.orchestration/s12e-retained/row237-444-off.log`. |
| Direct web consumers of `AggregateEditor` / runtime aggregate restore | OFF/default | `AggregateEditor-race.test.tsx`: 9/9 passed; `RuntimeAggregateRestore-real.test.tsx` and `RuntimeAggregateDetached-real.test.tsx`: 11/11 passed. Logs: `.orchestration/s12e-retained/aggregate-editor-direct-off.log`, `aggregate-runtime-direct-off.log`. |
| Row 561 observer-tab case | ON, `--workers=1` | 1/1 passed (13.9s), no guard events. Log: `.orchestration/s12e-retained/row561-observer-on.log`. |
| Row-190 post-merge child-error case | ON, `--workers=1` | 1/1 passed (8.8s), no guard events; explicit `caughtScriptError` behavior retained. Log: `.orchestration/s12e-retained/row190-post-merge-on.log`. |
| Retained prompt error-path unit coverage | ON | `application-aggregate-prompt-integration.test.ts`: 3/3 passed with roots enabled, including injected `TypeError` propagation. `application-prompt.test.ts` and `input-prompt.test.ts` passed in the focused multi-file run; an earlier combined run had 41 passed / 1 regression-test setup failure before the regression enabled roots. |
| Historical build before the retained-prompt merge | OFF | `npm run build`: passed in 3027ms; 302 files, extraction verified. Log: `.orchestration/s12e-retained/runtime-restored-build-off-final.log`. |
| Historical `npm run check` before the retained-prompt merge | ON/OFF | Exit 0; `Found 0 errors and 17 warnings in 1566 files`. The required `check-e2e-sync.mjs` step completed. Log: `.orchestration/s12e-retained/current-final-check.log`. |
| Retained prompt focused acceptance, pre-merge local WIP | ON, `--workers=1` | Latest unchanged row-561 test reached its existing alert/draft assertions, then failed 0/1 at `prompt.spec.ts:358` because the records GET returned HTTP 409 while the same tab's retained owner was parked at a wait. Temporary close-before-read candidate passed 1/1 (12.3s) but was reverted because it changed OFF behavior. No guard file was written. Logs: `.orchestration/s12e-retained/row561-field-error-on.log` and `row561-field-error-after-close-on.log`; not current merged-tree evidence. |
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
| Assigned T4 rows 280–281, baseline (historical) | ON, `--workers=1` | 2 failed: row 280 at line 154 (`child 1` missing); row 281 at line 208 (`row1 updated` missing). 0 guard hits. Log: `.orchestration/s12e-retained/group-c2-continuation-on.log`. |
| Assigned T4 rows 280–281, direct-close experiment (historical) | ON, `--workers=1` | Build passed (302 files); 2 failed. The start returned a completed root with generic return text rather than the child continuation. Logs: `.orchestration/s12e-retained/group-c3-build.log`, `.orchestration/s12e-retained/group-c3-continuation-on.log`. |
| Assigned T4 rows 280–281, retained auto-selection experiment (historical) | ON, `--workers=1` | Build passed (302 files); 2 failed. Row 280 still failed at line 154; row 281 rendered `row1 updated` but failed line 209 because `queries` was 1, expected 2. 0 guard hits. Logs: `.orchestration/s12e-retained/group-c4-build.log`, `.orchestration/s12e-retained/group-c4-continuation-on.log`. |
| Remaining assigned T4/T1 browser baseline | ON, `--workers=1` | 153 assigned row IDs produced 153 Playwright executions across 37 specs; 15 passed and 138 failed. The 153 assigned rows correspond to 151 unique `(spec,title)` labels because two O01 title pairs are duplicated across authored/native groups. Playwright retries are 0. Two guard events observed (`XF300 checklist`, `XF300 dialog`). The 16 O01 row outcomes from this grep-only run were invalid for product classification because prerequisites were omitted; see the full-spec rerun below. Logs: `.orchestration/s12e-retained/step1-assigned-browser-on.log`, `.orchestration/s12e-retained/step1-assigned-browser-on-guards.jsonl`. |
| XF300 focused retained owner unit coverage | ON | `application-header-key-input.test.ts`: 1 file, 343 tests passed; no guard log. Log: `.orchestration/s12e-retained/group-e1-header-key-input-on.log`. |
| Direct storage consumers | OFF | `application-execution`, `application-header-execution`, `application-check-list-retained`, `application-input-dialog-callers`: 4 files, 113 tests passed; 0 guards. Log: `.orchestration/s12e-retained/group-e1-consumers-off.log`. |
| XF300 build and targeted dialog browser case | ON | `npm run build` passed; distribution extraction verified 302 files. The exact XF300 detail InputDialog case passed: 1 test, 0 retries, 0 guards. Logs: `.orchestration/s12e-retained/group-e1-build.log`, `.orchestration/s12e-retained/group-e1-xf300-dialog-on.log`. |
| Containing browser files and O01 prerequisite-aware rerun | ON, `--workers=1` | `check-list.spec.ts`, `header-key-input.spec.ts`, and the full `o01-model-journeys.spec.ts`: 120 test executions, 91 passed, 29 failed, 0 retries, 0 guard hits (13.1m). The XF300 checklist case passed. Failures include 10 XF310 DELETE checklist cases and the XF310 common-owner checklist case (first failure: expected `Detail BD 1` checkbox but page showed `Header BD`); `header-key-input` row 238 is an OFF control and fails only because this run forces the host ON, while row 249 has the retained cancellation failure above. O01 prerequisites ran; the 16 assigned rows have the first failures recorded in the ledger, and restore-file ENOENTs are dependent fallout, not product failures. Log: `.orchestration/s12e-retained/group-e1-browser-on.log`. |
| Containing browser files | OFF/default | `check-list.spec.ts` and `header-key-input.spec.ts`: 84 test executions, 84 passed, 0 retries, 0 guard hits (8.7m), including the row 238 OFF control and row 249. Log: `.orchestration/s12e-retained/group-e1-browser-off.log`. |
| Retained protected-reply refusals | ON, `--workers=1` | `npm run build` passed (302 verified distribution files); 9 exact refusal cases across rows 203, 209, 629, 633–636, 638–639 passed, 0 retries, 0 guard hits. Log: `.orchestration/s12e-retained/group-f-refusal-on-built.log`. |
| Containing `field-state.spec.ts` and `r14-record-controls.spec.ts` | ON, `--workers=1` | Historical pre-guard-fix run: 26 executions, 15 passed, 11 failed, 0 retries; 4 `retained CHECK child` guard hits. Its first failures are recorded above; the later merged run now passes 26/26 ON with 0 guards. Log: `.orchestration/s12e-retained/group-f-containing-on.log`. |
| Same containing browser files | OFF/default | 26 executions, 26 passed, 0 retries, 0 guard hits. Log: `.orchestration/s12e-retained/group-f-containing-off.log`. |
| Direct storage consumer files | OFF/default | `application-field-state.test.ts`, `application-batch-navigation.test.ts`, `application-record-controls.test.ts`: 3 files, 92 tests passed. Log: `.orchestration/s12e-retained/group-f-consumers-off.log`. |
| Retained XF310 validation-save exact cases (`field-state.spec.ts:482,585`) | ON, `--workers=1` | Baseline: 2 failed at `.field-error` visibility; the response carried the diagnostic message but field-state maps were empty (`fieldstate-baseline-on.log`). After the fix, both pass (`fieldstate-fix-on.log`); both also pass in the latest merged containing-file run. No recorded guard events. |
| Containing `field-state.spec.ts` | ON, `--workers=1` | Latest merged run: 8 executions, 6 passed and 2 failed. Target lines 482 and 585 pass. Remaining first failures: line 299 seed/setup response `このセッションは処理の実行・入力待ちです。`; line 433 forged write expected 422, received 404. 0 retries and 0 guard events. Log: `.orchestration/s12e-retained/fieldstate-current-on.log`. |
| Containing `field-state.spec.ts` | OFF/default, `--workers=1` | Latest merged run: 8 passed, 0 retries and 0 guard events. Log: `.orchestration/s12e-retained/fieldstate-current-off.log`. |
| Direct storage consumers of field-state and aggregate execution | OFF/default | `application-field-state.test.ts`, `application-batch-navigation.test.ts`, `application-record-controls.test.ts`, `application-frame-transactions.test.ts`, `application-aggregate-numbering-delete.test.ts`: 5 files, 443 tests passed. Log: `.orchestration/s12e-retained/fieldstate-consumers-off.log`. |
| Merged build plus containing browser run | ON then OFF, `--workers=1` | `npm run build` passed and verified 302 files. Current merged `field-state.spec.ts` results are recorded above. Build log: `.orchestration/s12e-retained/fieldstate-current-build.log`. |
| Combined merge checkpoint build, force override removed | OFF/default | `npm run build` passed; distribution extraction verified 302 files. Log: `.orchestration/s12e-retained/group-merge-build-final.log`. |
| Combined merge checkpoint retained protected-reply cases | ON, `--workers=1` | 9 exact refusal cases passed, 0 retries and 0 guard hits. The recorder creates its log only on a hit; no log was created. Log: `.orchestration/s12e-retained/group-merge-refusal-on.log`. |
| Combined merge checkpoint containing browser files | ON, `--workers=1` | 26 executions: 15 passed, 11 failed, 0 retries, 4 retained-CHECK guard events. The first-failure set and diagnostics match the preceding forced-ON run recorded above. Log: `.orchestration/s12e-retained/group-merge-containing-on.log`; guard log: `.orchestration/s12e-retained/group-merge-containing-on-guards.jsonl`. |
| Combined merge checkpoint containing browser files | OFF/default, `--workers=1` | 26 executions, 26 passed, 0 retries, 0 guard hits. Log: `.orchestration/s12e-retained/group-merge-containing-off.log`. |
| Combined merge checkpoint direct storage consumers | OFF/default | `application-field-state.test.ts`, `application-batch-navigation.test.ts`, `application-record-controls.test.ts`: 3 files, 92 tests passed. Log: `.orchestration/s12e-retained/group-merge-consumers-off.log`. |
| Combined merge checkpoint diff validation | n/a | `git diff --check` passed after resolving the documentation-only conflict. |
| Final build after the retained save fix with override removed | OFF/default | `npm run build` passed and verified 302 files. Log: `.orchestration/s12e-retained/fieldstate-final-build-no-override.log`. |
| Final `npm run check` after the retained save fix | OFF/default | Passed: 0 errors and 17 warnings in 1,566 files; all files formatted, TypeScript check and e2e-sync check completed. Log: `.orchestration/s12e-retained/fieldstate-final-check.log`. |
| Group E1 (XF310) focused failing cases and containing browser spec | ON, `--workers=1` | The two assigned XF310 cases pass; the full `clob-detail-review.spec.ts` contains 4 tests and all 4 pass (two XF110 controls and two XF310 cases). 0 recorded guard hits. Log: `/home/ubuntu/.orchestration/s12e-retained/group-e1-browser-on.log`. |
| Group E1 (XF310) containing browser spec | OFF, `--workers=1` | All 4 tests pass. 0 recorded guard hits. Log: `/home/ubuntu/.orchestration/s12e-retained/group-e1-browser-off.log`. |
| Group E1 (XF310) retained aggregate consumer files | ON | `application-aggregate-numbering-delete.test.ts` and `application-o09-mixed-write-endings.test.ts`: 2 files, 578 passed, 4 expected failures; 0 recorded guard hits. Log: `/home/ubuntu/.orchestration/s12e-retained/group-e1-consumers-on.log`. |
| Group E1 (XF310) retained aggregate consumer files | OFF | Same 2 files: 578 passed, 4 expected failures. Log: `/home/ubuntu/.orchestration/s12e-retained/group-e1-consumers-off.log`. |
| Group E1 (XF310) CLOB field-value consumer | OFF | `application-field-values-review-round2.test.ts`: 1 file, 12 passed. Log: `/home/ubuntu/.orchestration/s12e-retained/group-e1-clob-consumer-off.log`. |
| Group E1 (XF310) build | ON | `npm run build` passed; verified 302 files. Log: `/home/ubuntu/.orchestration/s12e-retained/group-e1-build.log`. |
| Formatting-fix consumer files | ON, `XTEA_S12_FORCE_HOST=1` | `application-borrowed-batch`, `application-list-lifecycle`, `application-batch-navigation`: 3 files, 77 passed. Log: `/home/ubuntu/.orchestration/s12e-retained/format-fix-unit-on.log`. |
| Formatting-fix consumer files | OFF/default | Same 3 files: 3 files, 77 passed. Log: `/home/ubuntu/.orchestration/s12e-retained/format-fix-unit-off.log`. |
| Row-249 focused null-key unit cases | ON | The existing `8b private null instance/session` modal-return cases pass: 2 passed, 341 skipped, 0 recorded guard hits. Log: `/home/ubuntu/.orchestration/s12e-retained/group-e2-row249-focused-unit.log`. |
| Header-key-input unit file | ON | `application-header-key-input.test.ts`: 343 passed. Log: `/home/ubuntu/.orchestration/s12e-retained/group-e2-row249-refined-unit-on.log`. |
| Header-key-input unit file | OFF | `application-header-key-input.test.ts`: 343 passed. Log: `/home/ubuntu/.orchestration/s12e-retained/group-e2-row249-refined-unit-off.log`. |
| Row-249 focused browser case | ON, `--workers=1` | Exact `NULL remains an invocation error, while input cancellation returns normally to the caller`: 1 passed, 0 recorded guard hits. Log: `/home/ubuntu/.orchestration/s12e-retained/group-e2-row249-focused-browser-on-filtered.log`. |
| Initial row-249 browser selection attempt | ON, `--workers=1` | The `npm exec` invocation ran all 26 tests despite the requested grep: 25 passed, and the only failure was the expected row-238 `switch=false` OFF control. Row 249 itself passed in that run; no guard log. Reran the focused case with `npx` and the containing file with an explicit `switch=false` exclusion. Log: `/home/ubuntu/.orchestration/s12e-retained/group-e2-row249-focused-browser-on.log`. |
| Header-key-input containing browser file | ON, `--workers=1` | 25 passed, excluding only the row-238 `switch=false` OFF control; row 249 passed. 0 recorded guard hits. Log: `/home/ubuntu/.orchestration/s12e-retained/group-e2-header-key-input-on.log`. |
| Header-key-input containing browser file | OFF, `--workers=1` | 26 passed, including the row-238 OFF control and row 249. 0 recorded guard hits. Log: `/home/ubuntu/.orchestration/s12e-retained/group-e2-header-key-input-off.log`. |
| API-origin-only null-key candidate (rejected) | OFF/default | `application-o09-header-key-endings.test.ts`: 4 private `explicit-null-pending/prefix` modal-return cases failed (`31 passed, 4 failed, 4 expected fail`) because `NullHeaderKey` propagated instead of entering the unloaded-header catch. Log: `/home/ubuntu/.orchestration/s12e-retained/group-e2-o09-header-key-endings-off.log`. |
| Shared-cancel-history candidate (removed; not a fix) | ON | The targeted 4 O09 modal-return cases passed; this candidate also made row 249 pass, but was removed because no original Driver source evidence supports the sequence-dependent distinction. Logs: `/home/ubuntu/.orchestration/s12e-retained/group-e2-null-after-cancel-private-null-on.log` and `/home/ubuntu/.orchestration/s12e-retained/group-e2-null-after-format-row249.log`. These are candidate-only, not current-code evidence. |
| Candidate containing-file unit results (historical) | ON / OFF | `application-header-key-input.test.ts`: 343 passed in each mode under the removed candidate. Logs: `/home/ubuntu/.orchestration/s12e-retained/group-e2-null-after-cancel-header-unit-on.log` and `/home/ubuntu/.orchestration/s12e-retained/group-e2-null-after-cancel-header-unit-off.log`; the pending rerun note applied only at that checkpoint. Current OFF consumer evidence is in the authoritative summary above. |
| Candidate O09 consumer result (historical) | OFF | `application-o09-header-key-endings.test.ts`: 35 passed, 4 expected failures under the removed candidate. Log: `/home/ubuntu/.orchestration/s12e-retained/group-e2-null-after-cancel-o09-consumer-off.log`; the pending rerun note applied only at that checkpoint. Current OFF consumer evidence is in the authoritative summary above. |
| Candidate build and browser results (historical) | ON | Build: 302 files, extraction verified. Candidate row 249: 1 passed; containing browser file: 25 passed ON excluding row-238 OFF control and 26 passed OFF. These results do not validate current code. Logs: `/home/ubuntu/.orchestration/s12e-retained/group-e2-null-after-format-build.log`, `...-row249.log`, `...-browser-on.log`, and `...-browser-off.log`. |
| Application-execution formatter | OFF/default | `node_modules/.bin/vp check --fix`: 0 errors, 14 warnings; `pass: Formatting completed for checked files`. Reverted unrelated formatter changes to `script-bindings.ts` and `storage/src/index.ts`. Log: `/home/ubuntu/.orchestration/s12e-retained/application-execution-format-fix.log`. |
| Row-249 browser build | ON | `npm run build` passed; 302 files, extraction verified. Log: `/home/ubuntu/.orchestration/s12e-retained/group-e2-row249-build.log`. |
| `npm run check` | OFF/default | Passed after formatting fix; output: `Found 0 errors and 17 warnings in 1566 files (304ms, 8 threads)`. Command chain `tsc --noEmit && vp check && node tools/check-e2e-sync.mjs` exited 0. Log: `/home/ubuntu/.orchestration/s12e-retained/format-fix-check.log`. |
| Detail-row-add focused forced-ON stale-delete cases | ON, `--workers=1` | 3 passed, 0 retries, 0 guard hits. The temporary row-count logs confirmed the draft row remained before the `AggregateEditor` change; those logs were removed. |
| Detail-row-add records-poll candidates | ON/OFF, `--workers=1` | 2 cases passed in each switch mode; the helper uses a stable observer tab only when forced ON. The original same-tab ON requests returned HTTP 409; no storage admission path was changed. |
| Containing `detail-row-add.spec.ts` | ON, `--workers=1` | 21 executions: 20 passed, 1 failed at row 190's alert assertion; 0 retries, 0 guard hits. |
| Containing `detail-row-add.spec.ts` | OFF, `--workers=1` | 21 passed, 0 retries, 0 guard hits. |
| Direct `AggregateEditor` consumer | OFF/default | `AggregateEditor-race.test.tsx`: 9 passed. |
| Row 190 error diagnostic after attempted owner propagation | ON, `--workers=1` | The single selected case failed again at the alert assertion after an unverified `caughtScriptError` propagation experiment. The reply diagnostic showed `aggregateAddition call`, HTTP 200, pending aggregate, no message and no child; the execution log contained `PURCHASE_RETURN / execute script: 外部処理の失敗`. The experiment was removed; no production fix is claimed. |
| Row 190 retained child-error and draft-preservation acceptance | ON, `--workers=1` | Final focused run: 1 passed, 0 guard hits. The unchanged case verifies the child-error alert, retained header edit, no detail row, zero committed records, and malformed-map refusal. Log: `.orchestration/s12e-retained/row190-focused-final-on.log`. |
| Containing `detail-row-add.spec.ts` after row-190 fix | ON / OFF, `--workers=1` | 21 passed ON and 21 passed OFF; 0 retries and 0 guard hits in both modes. Logs: `.orchestration/s12e-retained/detail-row-add-on.log` and `detail-row-add-off.log`. |
| Direct OFF consumers after row-190 fix | OFF/default | `application-addition-integration.test.ts` and `AggregateEditor-race.test.tsx`: 2 files, 14 passed. |
| Row-190 build after error/draft fix | ON build setup | `npm run build` passed; distribution extraction verified 302 files. Log: `.orchestration/s12e-retained/row190-final-build.log`. |
| Detail-row-add build after diagnostic revert | ON | `npm run build` passed; distribution extraction verified 302 files. Log: `.orchestration/s12e-retained/group-detail-row-add-final-build.log`. |

An earlier fetch found `origin/devin/s12e-retained` at `ad5412f4`, after the
local row-190 checkpoint was created from `d4004e44`. Incoming commit
`ad5412f4` adds a narrowly gated `AggregateCheckDiagnostic` re-offer path in
`BorrowedXf000Execution.#aggregate`; Git auto-merged this separate hunk without
a code conflict with the local retained `CALL_TO_ADD` child-error/draft fix.
The documentation conflict was resolved by preserving the incoming field-state
validation evidence and row-444 source/mapping ambiguity alongside the local
records-poll, stale-delete, and row-190 results, as well as prior row-249 and
protected-reply evidence. The force override is absent from
`apps/server/src/app.ts`. The historical ledger at that merge checkpoint
mapped 162 unique assigned rows (57 T4 and 105 T1): 62 closed and 100 still
open, with first-failure or passing evidence recorded per row. The next
historical checkpoint recorded 63 closed and 99 open. O01 rows 427–428 and 434–435 are downstream restore-file
ENOENT setup fallout, not independent product failures. Detail-row-add records
polling, stale deletion, and row 190 are closed. The forced-ON cases at
`field-state.spec.ts:482` and `:585` pass after the incoming retained-save fix,
T1 row 444 is now closed against the exact O08 RV04 titles. At that historical
checkpoint row 249 remained open because the cancel-then-null Driver distinction
was unverified; rows 280–281, O01 rows 420–435, and other recorded browser
failures also remained open then.
The four historical retained-CHECK guard hits are eliminated below. The
remote branch's check did not validate that combined local checkpoint; at that
time the final check remained pending. The current local final check passes as
recorded in the staged test table.
The prompt-group merge with `origin/devin/s12e-retained` at `84a72979` auto-merged
the code and was reconciled by combining the local prompt evidence with the
incoming retained-CHECK guard evidence. The row ledger was recomputed by
expanding the assigned T4/T1 row ranges and deduplicating row IDs: 162 unique
assigned rows, 55 closed and 107 open, with no duplicate row entries. The prompt
group did not close any row. The row-190 `CALL_TO_ADD` caught-child-error check
remains in the merged owner path. The earlier broad browser baseline covered
153 row IDs; that execution sample is distinct from the full ledger.

## Retained CHECK child guard isolation and fix

The earlier 26-execution containing ON run recorded four `retained CHECK child`
events. Individual forced-ON reproductions isolated one event in each of these
`R14 XF390` cases (classification CSV lines 624–627): modern Web prompt child,
modern Web caller and child, legacy imported prompt child, and legacy imported
caller and child. The prompt-child stacks pass through `RuleExecution.control`;
the caller-and-child stacks pass through the report-owner call frame. All four
originate at `BorrowedXf000Execution.#invoke`'s retained-CHECK guard, not the
separate `#retainedCheck.callXf000` type check. Each definition's `nested`
outcome calls its `XF200` child (`tests/fixtures/r14-record-report.ts`), and
each test reaches that outcome (`tests/e2e/r14-record-controls.spec.ts:92–111`).

The guard previously rejected every child except `XF000` and registered
reports before considering the registered retained owner handlers. It now
permits a function type only when its `selection`, `header`, `record`, or
`aggregate` owner is registered (or it is an admitted report). `#invoke` then
borrows under the same transaction owner and carries the parent's `checkView`
into the typed owner. The retained `callXf000` guard remains unchanged, as does
the unregistered-child guard; no assertions, reply admission, or switch-OFF
behavior changed.

After rebuilding the merged server, the four focused ON cases passed **4/4**
with **0 guard hits**. The containing `field-state.spec.ts` and
`r14-record-controls.spec.ts` run passed **26/26 ON** and **26/26 OFF**, each
with **0 guard hits**. Direct OFF consumers passed **501/501 tests across 8
files** (`application-execution`, `application-frame-transactions`,
`application-record-execution`, `application-record-controls`,
`application-header-execution`, `application-aggregate-execution`,
`application-list-lifecycle`, and `application-report-error-return`). The build
passed and verified 302 distribution files. Logs: build
`.orchestration/s12e-retained/guard-merged-build.log`; focused
`.orchestration/s12e-retained/guard-merged-focused-*.log`;
containing ON/OFF `.orchestration/s12e-retained/guard-merged-containing-*.log`;
direct OFF `.orchestration/s12e-retained/guard-merged-direct-consumers-off.log`.

guard fix has not been used to close or reassign rows whose S12d ownership was
At that guard-fix checkpoint (historical), the Area B ledger was **162 assigned
IDs: 63 closed, 99 open**; the latest merged containing runs close rows 205,
206 and 637 as recorded above. This guard fix has not been used to close or
reassign rows whose S12d ownership was not directly mapped to those four
containment cases. The older group-F broad-run failure list above is historical;
its four guard hits are eliminated by this fix. The prior `npm run check` result
is for the earlier merged checkpoint, not the current WIP.

## Seed/setup and retained list-action group (prior WIP; updated below)

At this prior WIP checkpoint (historical) the ledger was **162 unique assigned IDs: 76
closed, 86 open**. Row 237 and rows 617 / 622–623 retain their earlier focused
ON/OFF evidence; they were not retested in this turn. Row 616's forced-ON
target passes, while its OFF
containing validation remains pending. The eight requested setup tests were
reproduced ON after the seed-header correction; all eight still fail at the
downstream product behavior in the row ledger above. These counts and results
belong to the prior checkpoint; the current option-dialog and OUTPUT evidence
below supersedes the corresponding earlier claims.

- Retained graph reconciliation, focused R08 ON: `5 passed (21.0s)` after the
  UI-child calls began transferring and applying the active RuleExecution
  graph. Log: `.orchestration/s12e-retained/r08-focused-on-return-graph.log`.
- Direct storage consumers after that edit: `Test Files 2 passed (2)`;
  `Tests 113 passed (113)`. These cover ordinary and roots-enabled paths in
  `application-list-actions.test.ts` and `application-workspace-execution`.
- Build after the retained owner edit: `✔ Build complete in 1933ms`, 302 files,
  `extractionVerified: true`, exit 0. Log:
  `.orchestration/s12e-retained/return-graph-build.log`.
- Requested seed/options targets ON, `--workers=1`: `8 failed`; rows 381–382
  fail after the run completes with the missing retained BYTEA header binding;
  rows 451–453 and 456–458 fail on CHECK side effects or absent diagnostics in
  `done.logs`. Exact first failures are recorded per row above. The recorder
  produced no guard-event file for this run. Log:
  `.orchestration/s12e-retained/setup-seed-failures-on.log`.
- The CALL selection dispatcher now rejects duplicate, stale, foreign and
  over-limit selections before consuming its wait. New storage tests assert the
  held state is unchanged. OUTPUT tests assert current selection source/page,
  stale-step/source/client refusal and unchanged pending state. The direct
  storage run above passed; explicit parity for the legacy image resolver and
  output warnings remains under review.
- Required full containing ON/OFF runs for native BYTEA and option-dialog,
  direct-consumer OFF, R08 containing OFF, and final `npm run check` remain
  pending. No visual verification was performed.

The temporary host override was removed before this checkpoint and is absent
from the commit. This is a safe WIP checkpoint, not a claim that the 12-row
setup group is closed.

## Reference-conflict recovery continuation

| Change | Consumer | Test evidence |
| --- | --- | --- |
| Add a cancel action to the retained checkpoint-conflict panel and permit only its current-run DELETE through the client guard. | `ScriptLauncher` dispatches to the existing `WorkspaceExecution.cancel` route; all non-cancel operations remain fenced while conflicted. | The focused scope and delete tests pass as recorded above. The earlier `runtime.spec.ts` ON 2/2 used a test-injected DELETE; without it the journey is ON 0/2 at line 109 and OFF 2/2. |
| Verify that cancellation does not discard an earlier explicit checkpoint. | Existing workspace transaction cancellation semantics; no storage behavior was changed in this step. | `application-delete-transactions.test.ts`: 30 passed ON and 30 passed OFF. `ScriptLauncher-runtime-scope.test.tsx`: 19 passed OFF. |

The forced-ON runtime trace exposed the stale dependency as
`Workspace dependency changed in xtea_definition_versions`. The ON-only test
cancellation was removed rather than treating downstream assertions as proof
of the original journey. The current no-cancel run is 0/2 ON and 2/2 OFF; both
guard recorders had zero rows (the recorder was previously validated by one
synthetic diagnostic event). The temporary host override is local-only and
must be removed before commit.

- Post-merge forced-ON build: `✔ Build complete in 1805ms`,
  `"extractionVerified": true`. Log:
  `.orchestration/s12e-retained/merge-runtime-build-on.log`.
- Post-merge final build without the local override: `✔ Build complete in
  1726ms`, `"extractionVerified": true`. Log:
  `.orchestration/s12e-retained/merge-runtime-build-final.log`.
- Browser, `runtime.spec.ts --workers=1`: post-merge ON 2/2 (20.5s) and OFF
  2/2 (14.2s); 0 guard hits in both runs. Logs:
  `.orchestration/s12e-retained/merge-runtime-on.log` and
  `merge-runtime-off.log`.
- Post-merge `application-delete-transactions.test.ts`: 30/30 ON and 30/30
  OFF. `ScriptLauncher-runtime-scope.test.tsx` passed 19/19 OFF before the
  remote integration; `ScriptLauncher.tsx` was unchanged by that integration.
- Final post-merge `npm run check` output is included in the handoff.

`application-list-actions.test.ts` already contained retained tests at the
pre-merge branch HEAD; the local formatting-only change is one assertion
reflow. The remote integration also adds OUTPUT tests, so the current merged
diff includes that work separately. The earlier check had reported the
pre-existing formatting drift, and the formatter fix is minimal.

## Option-dialog retained XF310 CHECK (current WIP)

Rows 451–453 map to the unchanged `resumed XF310 ordinary options: check`,
`decline`, and `failure` cases at `tests/e2e/option-dialog.spec.ts:220`;
rows 456–458 map to the same three outcomes for `atomic/common child` at that
loop. Their generic fixture path is `tests/fixtures/option-owners.ts:30-42,
45-67`: ordinary mode inserts through the rule's TableOperator path; atomic
mode inserts through TableEvaluator and its BC/AC scripts. No sample-specific
behavior or option-dialog assertion change is present.

- Historical pre-scope focused ON cases: **6 passed (29.1s)** after logging
  native-catch errors at the retained XF310 OwnerClose transition. This result
  predates the preview-scope implementation and is not evidence for the current
  CHECK behavior. Log:
  `.orchestration/s12e-retained/options-native-catch-focused.log`.
- Exact forced-ON target run on pre-merge tree `e90efe37` with the temporary
  trusted-host override: **4 passed / 2 failed (26.7s)**. The unchanged ordinary and atomic CHECK
  cases fail at `option-dialog.spec.ts:412`: expected 0 side-effect rows,
  received 1 and 2 respectively. Both decline and failure outcomes pass in
  this focused run. Log: `.orchestration/s12e-retained/options-focused-on-current.log`.
- Two uncommitted predicate experiments (stable frame ID, then active local
  preview context) produced the same first failures: **4 passed / 2 failed**.
  They were reverted; logs are
  `.orchestration/s12e-retained/options-focused-on-frame-id.log` and
  `.orchestration/s12e-retained/options-focused-on-stack.log`. The exact
  retained-owner matching cause is still unverified.
- Pre-merge direct storage consumers on `e90efe37`, run without the temporary
  host override: **4 files, 405 passed / 1 failed**. The failure is
  `application-list-actions.test.ts:975`: the expected and received state
  differ only by the 15-digit precision warning in `logs` and sequence 1→2;
  pending dialog/step and commits remain unchanged. The three other files
  (`application-frame-transactions`, `application-table-evaluator`, and
  `application-excel-output`) passed. Log:
  `.orchestration/s12e-retained/current-direct-consumers-off.log`.
- Pre-merge override-free build on `e90efe37`: `✔ Build complete in 2762ms`;
  302 files, extraction verified, exit 0. Log:
  `.orchestration/s12e-retained/current-build-off-final.log`.
- Pre-merge `npm run check` on `e90efe37`: `Found 0 errors and 18 warnings
  in 1566 files`, exit 0. Log:
  `.orchestration/s12e-retained/current-merged-check-final.log`.
- This group has not passed containing ON/OFF, and no focused test was added
  that commits a prefix, checks receipt/live-draft preservation through CHECK,
  then retries. The preview implementation remains unvalidated; no assertion
  changed. The earlier 257/257 direct transaction and TableEvaluator result
  predates the merge and is historical only.
- OUTPUT source comparison: legacy `ScriptExecution.outputExcel` validates the
  active waiting step, calls the shared `applicationExcelOutput` with the
  SQL-backed `resolveOutputAsset`, and appends successful-output warnings via
  `appendLog` (which increments the state sequence). The workspace path uses
  the committed project-asset snapshot via `resolveOutputAssetFromAssets`,
  validates the same waiting step and function authorization, calls the same
  output builder, then records warnings through `recordOutputWarnings` and
  `#set` (also incrementing the sequence). Both paths preserve the pending
  wait and record warnings; both asset resolvers use the same model asset
  resolution and 10,000-item / 8MiB limits, with different storage backends.
  The current run confirms the exact-state equality at
  `application-list-actions.test.ts:975` fails only because logs gain the
  precision warning and sequence changes 1→2; pending wait and commits remain
  unchanged. It is a list-actions consumer assertion, not an image-resolver
  gap. The test now deep-compares the full state while allowing only the
  returned precision warning in logs and the corresponding sequence increment;
  pending step and commit count remain exact. The native XF100 Double
  conversion is sourced to XF100.java:1847–1848 and the captured native Excel
  range XF100.java:1649–1908; docs/inventory/driver-outputs-1111a-reference.md
  records the Web lossless-value warning. The original Java source is not in
  this checkout; the inventory preserves the captured native source range and
  result. This does not claim that the native Driver logs the Web warning.
  Focused case: 1/1 passed; the full application-list-actions.test.ts file:
  99/99 passed.
- The trusted host override used for the exact ON run was temporary and has
  been removed. No switch-OFF behavior or option-dialog assertion changed.

The remote branch's registered RuleExecution marker and TableEvaluator
predicate were an earlier candidate for the workspaceReplay dispatch path.
The final implementation removes that marker plumbing and uses an
epoch-owned scope around retained CHECK header preparation. The 4c matrix had
shown that an unconditional abort after child rewind could discard post-rewind
B; the epoch-aware close now finishes the reactivated scope.

The full 83-test option-dialog.spec.ts file was not completed: a prior ON run
was stopped when progress reached test 31 and non-target native DELETE cases
hit 30-second timeouts. It has no final summary and is not containing
validation. The merged-tree filtered 10-test set passes ON/OFF below.
Direct storage consumers OFF passed 358/358 after the remote merge across
application-frame-transactions, application-table-evaluator, and
application-list-actions; list-actions is 101/101, including two retained
filter-draft cases added by the remote merge. The pre-merge consumer run was
356/356 with 99 list-actions cases.
The warning-state mismatch at application-list-actions.test.ts:975 is
corrected with an exact full-state expectation preserving the pending wait and
commit count. At that checkpoint (historical), the unique assigned-row ledger
was 162 IDs: 74 closed, 88 open.
Rows 451–453 and 456–458 remain closed; rows 700–701 are reopened because the
unchanged full journey fails without test-injected cancellation. Full
continuation and full containing-file validation remain pending.
The remote branch's registered RuleExecution preview predicate/discard
callback was a prior candidate for its TableOperator and TableEvaluators. The
final implementation removes that marker plumbing: one cancellation scope
encloses the whole retained CHECK header-preparation pass and covers the
registered RuleExecution dispatch path without a matcher. Coordinator rewind
rebinds scopes to the new epoch, so the close callback aborts only in the
captured original epoch and finishes a reactivated scope after an epoch change.

After marker removal and the remote merge, the filtered `resumed XF310`
containing set passes 10/10 ON and 10/10 OFF with one browser worker. It
includes the six assigned ordinary/common-child check, decline, and failure
cases plus the existing save and cancel controls. Logs:
`.orchestration/s12e-retained/merged-xf310-containing-on.log` and
`.orchestration/s12e-retained/merged-xf310-containing-off.log`.
The 4c input-refusal / explicit-child / recovery matrix passes 6/6 within the
merged direct consumer run. Existing assertions observe the active epoch
transition, durable prefix and post-rewind B, audit/version state, committed
receipts, and retained draft offer. The OUTPUT test keeps the remote 15-digit
warning assertion plus exact whole-state warning and sequence equality,
unchanged pending wait, and unchanged commit count; it passes within the
101/101 list-actions file. Consumer log:
`.orchestration/s12e-retained/merged-direct-consumers-off.log`.

The 4c input-refusal / explicit-child / recovery selection passes 6/6 across
imported and native fixtures. Existing assertions observe the active epoch
transition, durable prefix and post-rewind B, audit/version state, committed
receipts, and the retained draft offer. The preview opens a coordinator scope
on the current owner; it does not call borrow or request a second Session
borrow. No test identifiers or existing assertions changed. The historical
ledger at that checkpoint was 74 closed / 88 open.

### Latest ordinary CHECK trace and impact map

One forced-ON ordinary CHECK was run with temporary tracing:

```text
Running 1 test using 1 worker
Expected: 0
Received: 1
at tests/e2e/option-dialog.spec.ts:412
```

The captured preview.begin event was in BorrowedXf000Execution instance 2,
owner 1, frame 085fdb85-fe95-47f9-958e-31599be7fb11,
RetainedXF310_BATCH, depth 0. Its active preview had the same owner and
function ID. The stack continued through prepareHeader, aggregateWritePass,
ordinaryPass, and aggregateWriteSteps. preview.end reported the same owner/frame
and an empty preview list. The temporary trace did not emit a TableOperator or
TableEvaluator dispatch event, even though the side-row assertion observed one
inserted row; its saved output is
.orchestration/s12e-retained/ordinary-check-owner-trace.log.

Source tracing identifies the dispatch gap: AggregateFrame.validateRetainedCheck
passes beginPreviewScope to aggregateWriteSteps; prepareHeader invokes
prepareWriteSteps(db, rules, ...), whose rule body dispatch is the captured
RuleExecution. Its TableOperator __table bridge uses the workspace
workspaceReplay/executeWorkspaceOperator path in
application-rule-execution.ts, not the BorrowedXf000Execution bridge where
the owner/function matcher was installed. Thus the matcher was not consulted;
the evidence does not indicate an owner-ID or function-ID mismatch. The trace
captured the preview owner/frame, but not the actual INSERT stack from the
separate RuleExecution adapter. No alternate matcher was tried.

| Change | Direct consumer and affected path | Focused coverage |
| --- | --- | --- |
| Retained CHECK child writes and preview isolation | `BorrowedXf000Execution.#beginAggregateCheckPreview` tracks the XF310 owner/function; owner TableOperator and TableEvaluator writes abort only their own preview scopes, while the enclosing scope finishes so normal XF000 child writes survive with or without a child rollback. Original Driver audit: `FIX-1124b-owner-close-design.md:20,61` (`XF310.java:1579–1596`). | `application-frame-transactions.test.ts` roots-enabled normal-return and post-rollback cases; 4c matrix; containing transaction, TableEvaluator, and TableOperator tests. No existing oracle changed. |
| OUTPUT warning state | Legacy ScriptExecution.outputExcel appends warnings through appendLog; workspace RuntimeExecution.outputExcel deduplicates with recordOutputWarnings then calls #set | application-list-actions.test.ts retained OUTPUT test retains stale-step/source/client assertions and checks the precise warning, sequence, pending, and commit delta |
| Staged retained deletion undo | AggregateEditor.toggleRemoval stages the undo locally after an approved existing-row deletion; it does not re-dispatch the private removal presenter | AggregateEditor-race.test.tsx:176, visible “削除を取り消す” changes back to “行を削除” without another remove request |
| Retained selection filter drafts through child replies | ScriptLauncher sends `values: filters`; WorkspaceExecution.#present carries them into BorrowedSelectionReply, and BorrowedXf000Execution.#selection merges only offered filter indices into `lastQuery` before dispatch. Child parameters remain definition-derived. | `application-list-actions.test.ts` roots-enabled button/link cases preserve `filters` after child return and make the child reject a leaked filter parameter |
| Read-only BYTEA companion admission | `WorkspaceExecution.#present` admits only the exact companion returned by `nativeXf200ByteaCompanionSource` for an editable submitted BYTEA control; `RecordInvocation.accept` remains authoritative for binary selection, extension validity, and application. | `application-native-binary.test.ts` roots OFF/ON companion save plus unrelated read-only edit refusal; direct `application-record-insert-keys.test.ts` consumers OFF |

Pre-epoch scope validation: the focused ordinary CHECK and atomic/common-child CHECK each passed once; the 10 XF310 option-dialog cases passed ON (10/10) and OFF (10/10). The OUTPUT warning test passed. The direct storage consumers OFF run reported 267 passed and two failures, both `4c retained XF310 CHECK input refusal` (imported false/true). At `application-frame-transactions.test.ts:2527`, the broad savepoint discarded the later `NOTE` write B from the input-refusal child path. This run is superseded by the final epoch-aware validation above.

At the 8b6b60ea record point, the implementation captured the owner's active
epoch when the retained CHECK header-preview scope opened. Coordinator source
and scope tests show rewind invalidates the old epoch and rebinds scopes in the
new epoch, so the scope may still report active after a child rewind. On close
it aborted only when the active epoch was still the captured one; otherwise it
finished the reactivated scope and preserved post-rewind work. That version
passed the 4c matrix, the six browser rows, and the 10-case XF310 containing
filter ON/OFF; the follow-up below records the subsequent preview-write fix.

### Branch integration note

Local checkpoint `b0a5e615` was merged with remote tip `a2149d2d`. The
merge conflict was confined to this task record; it is resolved by retaining
the current option-dialog failure evidence and OUTPUT comparison alongside the
remote row-237/700–701 closures and 69-closed / 93-open ledger. Remote
`ScriptLauncher` cancellation behavior and `runtime.spec.ts` coverage were
preserved. The only overlapping source change, removal of the duplicate
`AppPage` import, is identical on both branches; no product-code conflict or
force-push occurred.

- Final merged-tree build, override absent: `✔ Build complete in 1800ms`;
  302 files, extraction verified, exit 0. Log:
  `.orchestration/s12e-retained/current-merged-build-final.log`.
- Final merged-tree `npm run check`, override absent: `Found 0 errors and 18
  warnings in 1566 files`, exit 0. Log:
  `.orchestration/s12e-retained/current-merged-check-postmerge.log`.

### Findings 4–5 focused follow-up

- Finding 4 reproduced before the fix: clicking the visible undo for an
  existing retained row staged as `delete` left it deleted. The fix keeps
  retained approval for non-deleted rows and lets an existing staged delete
  toggle locally back to `update`; its regression verifies no second removal
  request. `AggregateEditor-race.test.tsx`: 10/10 passed.
- Finding 5 reproduced before the fix: both roots-enabled button and link
  returns yielded `lastQuery: { offset: 0 }` instead of the changed filter.
  The fix carries the filter values through the workspace adapter and records
  them in `lastQuery`; the child test also rejects receiving filter index `0`
  as a parameter. Focused button/link cases: 2/2 passed; containing
  `application-list-actions.test.ts`: 101/101 passed; legacy filter-preservation
  case: 1/1 passed.
- These focused fixes do not change the assigned-row ledger or claim additional
  rows closed. No broad browser run or visual verification was performed.
- Final `npm run check`, after formatting the changed storage source/test files:
  `Found 0 errors and 18 warnings in 1566 files (301ms, 8 threads)`, exit 0.

### Merged epoch-aware CHECK validation at 6da1b700

The local epoch-scope commit `9367c6d4` was merged with remote tip
`4cd949e2` and pushed as `6da1b700`. The merge retained the remote
selection-filter draft propagation, staged-delete undo, and removal of the
ON-only test-injected runtime cancellation; the storage conflict keeps the
epoch-owned preview scope and omits the obsolete marker/TableEvaluator
plumbing. At that merged checkpoint (historical), the unique assigned-row
ledger was 162 IDs: 74 closed, 88 open;
rows 700–701 remain open after the unchanged full journey failed without the
injected cancellation.

- Direct storage consumers OFF: 3 files passed, 358/358 tests. The 4c
  input-refusal / explicit-child / recovery matrix is 6/6 within this run;
  application-list-actions is 101/101, including OUTPUT warning/wait
  preservation and the two retained filter-draft child cases. Log:
  `.orchestration/s12e-retained/merged-direct-consumers-off.log`.
- The filtered `resumed XF310` browser set passed 10/10 ON and 10/10 OFF,
  one worker each. Logs:
  `.orchestration/s12e-retained/merged-xf310-containing-on.log` and
  `.orchestration/s12e-retained/merged-xf310-containing-off.log`.
- `AggregateEditor-race.test.tsx`: 10/10 passed after the merge. Log:
  `.orchestration/s12e-retained/merged-aggregate-editor-race.log`.
- Final override-free build: `✔ Build complete in 1905ms`, 302 files,
  extraction verified, exit 0. Log:
  `.orchestration/s12e-retained/merged-final-build.log`.
- Final override-free `npm run check`: 0 errors and 18 warnings in 1566 files,
  exit 0. Log:
  `.orchestration/s12e-retained/merged-final-check-record.log`.
- `git diff --check` is clean. The temporary `XTEA_S12_FORCE_HOST` hook was
  removed before these final checks and is absent from the pushed tree.

The ordinary CHECK diagnostic trace captured preview begin/end owner, frame,
and header-preparation stack, but did not capture the actual side-effect
INSERT's owner/frame or TableOperator/TableEvaluator call stack. The dynamic
dispatch link remains unverified; the temporary instrumentation was removed.

### Review finding 2 and CHECK preview-write follow-up after 8b6b60ea

The remote `8b6b60ea` advance was documentation-only and was fast-forwarded
before this follow-up; its earlier validation history remains above. The
recorded epoch-aware implementation still failed both reported CHECK cases:
with no child rollback it discarded the normal child write, and after child
rollback it committed the XF310 header's preview-only TableOperator and
TableEvaluator writes. The fix tracks the active retained XF310 owner/function,
wraps owner TableOperator writes in abort-only nested scopes, marks TableEvaluator
writes preview-only, and always finishes the enclosing preview scope. The
RuleExecution adapter receives the same preview predicate/callback as the
direct owner bridge. Child executions do not match the parent function context.
No additional Session borrow or settlement-on-wait path was added.

For Driver semantics, I compared against the repository's source-backed audit
at `FIX-1124b-owner-close-design.md:20,61`, which cites `XF310.java:1579–1596`:
a non-closing CHECK keeps eligible child work in the commit lane while preview
effects stay out of it. No oracle or existing assertion changed.

- BYTEA pre-fix regression: `application-native-binary.test.ts` had 1 pass
  (roots OFF) and 1 failure (roots ON); the valid companion submit threw
  `この入力項目は変更できません。` from `validateWorkspaceControlEdits`.
- BYTEA after fix: `application-native-binary.test.ts` passed 41/41, including
  both switch values; direct `application-record-insert-keys.test.ts` BYTEA
  consumers OFF passed 6/6. The regression still rejects an unrelated
  read-only ID edit before submitting the valid companion.
- CHECK pre-fix regressions: 2/2 failed in `application-frame-transactions.test.ts`
  (roots ON). With no rollback, the expected child `note 2` was absent; after
  rollback, `note 3` and `preview evaluator` incorrectly survived alongside
  the child write.
- CHECK after fix: the two focused cases passed 2/2 and the containing
  `application-frame-transactions.test.ts` passed 172/172, including the 4c
  imported/native matrix (focused matrix 6/6). Direct consumers OFF passed:
  `application-table-evaluator.test.ts` 87/87,
  `application-table-operator.test.ts` 34/34, and
  `application-table-operator-write.test.ts` 108/108.
- At the remote CHECK/BYTEA follow-up checkpoint (historical), no assigned row
  was closed by that group and its ledger was 74 closed / 88 open; rows 700–701
  remained open. The current ledger is in the authoritative summary above. No
  browser or visual check was needed for these storage-only changes. The
  temporary host override remains absent.
- The first post-implementation `npm run check` reported formatting issues in
  `application-execution.ts` and `application-workspace-execution.ts`; targeted
  `vp check --fix` formatted only those changed files. The post-format check
  reported `Found 0 errors and 19 warnings in 1566 files (304ms, 8 threads)`,
  exit 0. The remaining lint warnings are recorded in the command output.

### Finding 3 — retained XF100 mapped filter-prompt invalidation

After a successful retained XF100 filter prompt maps at least one editable
filter value, the list now matches the legacy exchange behavior: update the
filters, reset offset/more state, refresh the query identity, and invalidate the
page, offers, cursor, and checked rows. The exchange does not issue a search;
the next search remains explicit. No-exchange, prompt-failure, and other
non-selection-prompt behavior is unchanged. The legacy comparison is the
existing `application-execution.ts:12339–12369` implementation; no oracle was
changed and no original Driver source was needed for this parity fix.

| Change | Consumer | Test |
| --- | --- | --- |
| Successful mapped XF100 filter prompt invalidates retained selection state | `WorkspaceExecution` selection presentation and `FunctionPrompt` page/selection restoration | `application-filter-prompt.test.ts` retained regression and containing suite; direct prompt consumers below |

- The focused forced-roots regression passed **1/1** (8 skipped); the containing
  `application-filter-prompt.test.ts` passed **9/9**. Its existing default-root
  tests remain OFF and the new regression explicitly enables roots.
- Direct prompt consumers without host override passed OFF: `application-prompt.test.ts`
  **11/11**, `application-prompt-review.test.ts` **45/45**,
  `application-prompt-exchange.test.ts` **7/7**,
  `application-retained-prompt.test.ts` **22/22**, and
  `application-report-prompt.test.ts` **119/119**.
- At the remote mapped-filter checkpoint (historical), no row was attributed to
  this fix or newly closed and the checkpoint ledger was 74 closed / 88 open.
  The current ledger is in the authoritative summary above. No browser guard
  recorder was used for these storage unit tests, so guard hits were not
  measured. No browser or visual check was required for this storage-only
  change.

### CHECK trial DML versus real script writes

The source audit and behavior description below remain current. Its test,
build, check, and ledger figures are historical remote-checkpoint evidence;
latest merged-tree results are in the authoritative summary above.

The previous retained CHECK preview suppression was incorrect. The pinned
XeadDriver source is at commit
`6c077773b74c6d7dbcc253835cf8d347e4ffb1ef`; fetched `XF310.java`,
`Session.java`, `XFTableEvaluator.java`, and `XF000.java` match the SHA-256
hashes and byte sizes in `docs/inventory/sources.json`.

`XF310.java:1646` runs the header BU script before its CHECK branch;
`1662–1668` suppress only the native generated header update for CHECK.
The normal tail at `1764–1769` rolls back when the parent is closing, otherwise
commits. The child call at `1109–1117` adopts its return map without setting
the parent closing flag. `XF000.java:538–544` calls Session commit/rollback,
and `Session.java:3289–3308` routes those calls to the shared JDBC transaction.
Thus CHECK script TableOperator writes and default TableEvaluator writes are
real Session writes, not trial DML. The default evaluator `insert()` uses
`insert(false)` (`XFTableEvaluator.java:507–509`); generated insert/update DML
is gated by `!isCheckOnly` (`547–567`, `576–580`, `620–627`). Session
attributes are stored in the shared attribute map (`Session.java:4289–4298`)
and are not rewound with SQL.

This matches `FIX-1124b-owner-close-design.md:120–125`: only generated
check-only DML is trial; guest/child writes are not dispatched into that lane,
and real and trial writes must not be mixed in a savepoint and filtered later.
Accordingly, retained CHECK no longer opens an owner-write discard scope or
marks evaluator writes preview-only. Generated check-only DML gating remains
unchanged. After a child rollback, earlier epoch writes disappear, while later
owner and child writes reach the non-closing parent's automatic checkpoint.

| Change | Consumer | Regression |
| --- | --- | --- |
| Remove per-write rollback and preview-only evaluator markers | Retained XF310 owner TableOperator and TableEvaluator | `application-frame-transactions.test.ts`: owner insert/readback and evaluator write/readback |
| Remove outer preview-scope plumbing | Retained XF310 CHECK through `AggregateFrame.validateRetainedCheck` and aggregate write preparation | Same test: normal child persistence and child rollback followed by owner writes |
| Restore direct Java checkpoint semantics in the roots-enabled test | Nested XF000 commit/rollback, Session attributes, automatic CHECK tail | Same test asserts exact commit counts and committed rows; generated header/detail rows remain unchanged |
| Count real script/child writes after CHECK's non-closing automatic checkpoint | Option-dialog resumed XF310 ordinary and atomic child flows | `tests/e2e/option-dialog.spec.ts`: roots ON CHECK preserves 1 ordinary / 2 atomic side rows; switch-OFF keeps its zero-row expectation |

The earlier section “Review finding 2 and CHECK preview-write follow-up” records
the superseded implementation and is not the current behavior.

- Before the fix, roots-enabled focused cases failed: the owner TableOperator
  write was not visible to the immediate read, and nested child checkpoint
  expectations were suppressed. After the fix, the focused CHECK pattern passed
  **31 tests** (141 skipped) in `application-frame-transactions.test.ts`.
- Containing and directly affected default-root/OFF consumers passed:
  `application-frame-transactions.test.ts`,
  `application-table-evaluator.test.ts`,
  `application-table-operator.test.ts`, and
  `application-table-operator-write.test.ts` — **4 files, 401 tests passed**.
- Compatibility coverage keeps the original roots-OFF child commit/rollback
  oracle as a separate test: CHECK leaves storage and Session attributes
  unchanged until save. The roots-ON counterpart follows the pinned shared
  Session behavior and checkpoints completed script writes immediately; this
  switched difference does not alter OFF behavior. The containing transaction
  file passes with both cases present: **173/173 tests**.
- The first targeted browser run exposed the obsolete forced-ON expectation
  that CHECK side rows must remain at zero (observed 1 ordinary / 2 atomic).
  The pinned XF310 script/checkpoint lines above prove those BU script writes
  are real. The option-dialog assertion now expects them only when
  `XTEA_S12_FORCE_HOST=1`; switch-OFF retains the zero-row expectation. The
  remote checkpoint's selected `option-dialog.spec.ts` CHECK cases with
  `--workers=1`: roots ON
  **2/2 passed**, roots OFF **2/2 passed**.
- Remote-checkpoint override-free build: `✔ Build complete in 1814ms`,
  `"extractionVerified": true`, exit 0. Remote-checkpoint `npm run check`, exit 0:
  `Found 0 errors and 19 warnings in 1566 files (329ms, 8 threads)`. The
  initial check reported formatting issues in the changed transaction test and
  TableEvaluator file; targeted `vp fmt` corrected those two files before the
  final check. `git diff --check` is clean.
- The temporary `XTEA_S12_FORCE_HOST` line was removed from `apps/server/src/app.ts`
  before final build/check and is absent from the commit. At the remote
  CHECK-script-semantics checkpoint (historical), no assigned row was closed
  and that checkpoint ledger was 74 closed / 88 open. The current ledger is in
  the authoritative summary above.

## Handoff (stopped)

- The last pushed checkpoint before these stopped WIPs was
  `4909a86f49180b1db09feff77ee0459eab9aa358`. The current record-continuation /
  phase-veto WIP is committed as `62f6c798`; compatible remote checklist WIP
  `ca7ac009` and its documentation commit `23bda3cf` were merged in
  `d589e436`. This section records the final stopped state.
- The assigned-row ledger remains **162 total: 111 closed / 51 open**. No Area B
  row was closed and no new group was started during this handoff.
- Closed row IDs: 29–31, 33–34, 66, 91, 146–147, 157, 160, 165–166, 168–172,
  174–190, 193–201, 203, 205–206, 209, 233–234, 236–237, 249, 262, 266,
  280–281, 303–304, 344, 346–347, 358, 360–361, 381–384, 390–393, 397,
  399–400, 444, 447–448, 451–453, 455–459, 521–523, 528, 559, 561, 615–623,
  629, 633–639, and 696. Their closure evidence remains in the row-specific
  entries above.
- Open row IDs and their retained first-failure summaries:
  - 63, 261, 632, 644: the existing row entries say the prior first failures
    remain; the referenced raw group logs are absent from this checkout, so
    their exact assertions could not be recovered here.
  - 105: `toBeChecked`; 156, 158–159, 161, 343, 646, 648:
    `toBeVisible`; 162: click against a closed page/context/browser.
  - 292: length mismatch; 293–294, 305–307, 344, 643, 658:
    `toHaveValue`; 359: expected 1, received 0.
  - 362: `page.waitForEvent` after the target page/context/browser closed;
    376: expected HTTP 200, received 422; 377, 385, 640: click against a closed
    page/context/browser.
  - 420–421 and 429: visible dialog remained; 422: timeout selecting
    `Orders search`; 423: expected two selected checkboxes, received zero;
    424: authored order button timeout; 425: PDF/XLSX `toMatchObject`; 426:
    backup/restore `toMatchObject`; 427–428: missing
    `o01-model-authored-restore.bin`; 430: timeout selecting `Journey search`;
    431: native order button timeout; 432–433: PDF/backup
    `toMatchObject`; 434–435: missing `o01-model-native-restore.bin`.
  - 437, 441: `scrollIntoViewIfNeeded` after the target page/context/browser
    closed; 647: expected 2, received 3; 657: `toContainText`; 661, 663:
    expected `record`, received `undefined`; 700–701: at
    `runtime.spec.ts:109`, the normal XF100 close hits
    `Workspace dependency changed in xtea_definition_versions` while waiting
    for `バックアップして適用`.
- The detailed physical-row first-failure matrix for the bounded 78-row recheck,
  the exact current selection of rows 648/663, and the unresolved row-648 trace
  are in the earlier **Record-continuation and phase-veto stop details** section.
  That section supersedes these abbreviated labels for the latest 78-row run.
- Work in progress at stop: the roots-OFF CHECK self-insert compatibility test
  passed and confirms the current membership fingerprint still rejects the
  stale offer without a production restoration of the removed raw-key check.
  For the checklist, pinned Driver source SHA
  `6c077773b74c6d7dbcc253835cf8d347e4ffb1ef` shows XF000 commit/rollback
  delegate to Session, while the Web host refuses settlement asynchronously
  during TableEvaluator operations. The false synchronous `atomic boundary lost`
  probe was removed. Forced-ON XF110 passes, but XF310 still fails in
  `tests/e2e/check-list.spec.ts:689`: its answer helper compares against the
  pre-CHECK baseline after the root CHECK has committed the two real Effects
  inserts (IDs 1/2, values 7/42). The post-CHECK expectation was updated to
  those source-backed side effects, but the earlier answer-helper assertion
  remains to be reconciled. Switch-OFF checklist cases pass. The current
  recorder saw zero owner-close events in both modes.
- The temporary `apps/server/src/app.ts` force override was removed and is
  absent from both WIP commits. The ineffective `caughtScriptError` capture and
  after-insert fallback were dropped because they did not fix row 648. The
  continuation WIP's override-free build passed (1970ms, 302 files,
  `extractionVerified: true`). After merging the remote tests/docs,
  `npm run check` passed with 0 errors and 19 warnings in 1566 files (276ms,
  8 threads); this check preceded the documentation-only reconciliation above.
  No browser test, CI run, or new Area B group was started after the stop. Raw
  traces and run logs remain untracked under `.orchestration/s12e-retained/`.

# S12e — reports, checklists and cancel scopes

Branch: `devin/s12e-reports` (base `origin/task/s12b-compose`, `b35ea779`). The public host switch remains OFF. The local-only `createApp` force override was removed from `apps/server/src/app.ts` before delivery.

## Change → consumer → test impact

| Changed surface or shared behavior | Affected existing consumers/operations | Exact spec/case or unit evidence | Exclusion reason, if any |
| --- | --- | --- | --- |
| Root borrowed invocation cancellation scope in `ApplicationExecution.#invoke` | Forced-ON owner run: `ProjectStore.startExecution` selects `WorkspaceExecution`; owner DELETE reaches `WorkspaceExecution.cancel`, which retires the pending borrow as abandoned; `#invoke` calls `coordinator.retire(owner, true)`. The root frame previously had no `abortOnRetire` scope around its pre-wait provisional writes. | `packages/storage/src/application-frame-transactions.test.ts` — `W1a receipt before child wait and drain: none` (forced workspace roots; committed receipt must survive cancel); `apps/server/src/workspace-dialog.test.ts` (workspace-root dialog lifecycle); `tests/e2e/option-dialog.spec.ts` — `mouse choice and cancel button return numeric values; leaving the run discards provisional writes` (forced-ON cancellation and OFF compatibility). | Nested `#invoke` callers pass their parent frame and keep their existing purpose-specific scopes; detached timer delivery has a distinct owner and does not satisfy the root predicate. Verified call-site search. Switch-OFF `Execution` does not use `ApplicationExecution.#invoke`. |
| Root XF000 system-variant independent write under cancellation scope | `ApplicationExecution.#frame` dispatches `session.setSystemVariant`; the root frame marks its cancellation scope so the independent write can coexist only with the registered serializer scope, without admitting child/nested scopes. | `tests/e2e/system-variants.spec.ts` row 722, forced ON and OFF. | Switch-OFF uses the legacy `Execution` route; nested frames still fail the `frame.depth === 0` requirement. |
| Report/checklist/Evaluator ordinary paths (no dedicated production edit) | XF110 nested atomic checklist, XF390 checklist matrix, variant journal, XF290/XF390 report Evaluators, standalone Evaluator. The 40 open U3 cases are in `check-list`, `system-variants`, `table-evaluator-report`, and `table-evaluator`; report unit consumers are `application-report-error-return.test.ts` and `application-evaluator-report.test.ts`. | Forced-ON Playwright selection: all 40 CSV rows, one worker, guard recorder preloaded; include physical CSV line 751 (`XF390 legacy-detail Evaluator uncaught`). | `S12d-t3.md` says “Open U3 (40)” but its listed ranges sum to 39 and omit 751. The CSV identifies 751 as the missing row; this record uses the CSV list. |
| Switch-OFF cancellation path | Existing option-dialog scenario through the legacy `Execution` path, plus storage tests that do not enable workspace roots. | `tests/e2e/option-dialog.spec.ts` without `XTEA_S12_FORCE_HOST`; `packages/storage/src/application-execution.test.ts` cancellation coverage; report unit files above run without workspace-root activation where applicable. | No change is made to the legacy execution implementation. |

## Root-cancel diagnosis and implementation

The forced-ON route is reachable: the temporary `createApp` override enables workspace roots; `ProjectStore.startExecution` chooses `WorkspaceExecution`; the DELETE route delegates to `cancelExecution`; `WorkspaceExecution.cancel` rejects the pending reply with `retireBorrowedWait`; `ApplicationExecution.#invoke` retires that root owner with `abandoned=true`. `ApplicationTransactionCoordinator.retire` aborts only scopes whose binding has `abortOnRetire`. Before this change, the root `#invoke` opened no scope before the root's provisional write and dialog wait, so retirement retained that write. `#invoke` now opens its existing SAVEPOINT-backed cancellation scope only for a non-parent, non-detached root. It does not checkpoint or settle at the wait; normal return releases the scope, while abandoned retirement rolls it back. Explicit earlier checkpoints remain governed by the coordinator's scope rebind and receipt behavior.

The first post-scope 40-case run showed that row 722's top-level XF000 `session.setSystemVariant` caller must retain its existing independent journal path. The adapter allowed a regular root only with its registered serializer scope (`activeScopeDepth === 1`); the new root scope added one more and produced the visible refusal “この処理の途中ではシステム変数を独立確定できません。” The frame now marks the root cancellation scope, and this one independent operation permits exactly the serializer scope plus that root scope; nested/child scopes remain refused. Row 722 passed with the switch OFF, which rules out a baseline fixture failure.

## Follow-up review — proof and plan

The first focused 40-row results had been recorded without observing the server's effective host flag. This follow-up proves it directly: `playwright.config.ts` starts `node tests/e2e/support/list-scan-server.mjs`, which imports the built server. Playwright 1.63 constructs the web-server environment as `{ ...process.env, ...this._options.env }` (`node_modules/playwright/lib/runner/index.js:871–875`), so the test command's `XTEA_S12_FORCE_HOST=1` survives the config's port/data overrides. With a temporary startup/route diagnostic in `app.ts`, the browser server printed `S12_HOST_PROOF sessionWorkspaceRootsEnabled=true` and four `POST execute/start workspaceRoots=true` lines. That server ran the root-cancel test and the row-722 system-variant test: 2 passed. The cancel case posts to `/api/projects/:id/execute/:functionId/start`, then DELETEs `/api/projects/:id/execute/runs/:id`; its post-cancel record query returned zero rows. `ProjectStore.startExecution` branches on `#workspaceEnabled` at `packages/storage/src/index.ts:2420`, selecting the `WorkspaceExecution` route. The system-variant case completed its XF000 write and verified the value after reload. Temporary force/log code was removed from `app.ts` after this proof.

Next, before another long browser batch: (1) run the same five affected containing unit files ON and OFF (`application-frame-transactions`, `workspace-dialog`, `application-execution`, `application-report-error-return`, `application-evaluator-report`); (2) fetch the pinned XeadDriver 1.3.34 source at commit `6c077773b74c6d7dbcc253835cf8d347e4ffb1ef` from the URLs in `docs/inventory/sources.json`, verify the manifest hashes, and cite XF290/XF390 semantics; (3) reproduce the backup-numbering and dirty-tick T2 failures individually with the host proof enabled, trace their reachable scope/cancel paths, and only reassign a verified unrelated cause to an actual S12e area; (4) add a focused regression that combines root cancellation, durable independent variant data, and survival of earlier committed data/receipts. No additional validation batch has run yet.

## Assigned U3 rows and current disposition

The exact 40 CSV physical lines are 104; 106–127; 722; 730–731; 734–736; 739–741; 744–746; 749–751; and 757–758. The pre-edit focused ON run passed 40/40; the final post-fix one-worker browser run passed all 40 again with no guard events.

| CSV line(s) | Disposition | First failure / evidence |
| --- | --- | --- |
| 104; 106–127 | Closed | Final post-fix one-worker ON browser run passed these cases; no ordinary guard events. |
| 722 | Closed | First post-scope ON run failed at “Settings saved” because the new scope raised `activeScopeDepth`; the page showed “この処理の途中ではシステム変数を独立確定できません。” The root-scope marker now permits exactly the registered serializer scope plus the root cancellation scope. Final ON run and the OFF direct-consumer run passed. |
| 730–731; 734–736; 739–741; 744–746; 749–751; 757–758 | Closed | Final one-worker ON browser run passed these cases; no oracle changes were made. The original Java sources for XF290/XF390 were unavailable, so source-specific behavior remains unverified (see boundary below). |

## T2 rows

| Row | Disposition | First failure / evidence |
| --- | --- | --- |
| Root cancel retains provisional write | Closed | Pre-edit forced-ON `option-dialog.spec.ts`: expected 0 rows after DELETE, received 1. The final forced-ON browser run passed the root-cancel case; switch-OFF option-dialog file passed 83/83. |
| Backup wait blocked by numbering | Reassigned to U2; no backup-path fix in Area A | Pre-edit forced-ON `project-backup.spec.ts`: expected `waiting`, received `completed` before reaching the backup wait; the script's unsupported numbering prerequisite is the blocker. |
| Dirty immediate ticks lack rollback | Reassigned to W3; no timer/tick fix in Area A | Pre-edit forced-ON `r02-console.spec.ts`: expected an alert/log containing `未確定`, but none appeared. |

## Report-source boundary

No `XF290.java` or `XF390.java` source file was present under `/home/ubuntu` when searched. `S12d-t3.md` records prior XF390 source-line citations (`493–525`, `1158–1186`, `179–186`, `592–599`, with `addTablesToDocument` at `745–749` and the local table catch at `1051–1056`), but those Java lines could not be independently inspected in this work. No report oracle or test assertion was changed. XF290/XF390 source behavior remains unverified here.

## Verification log

| Stage | Evidence |
| --- | --- |
| 1 — focused ON failures | Pre-edit: 40 U3 browser cases passed. Three T2 cases were run ON: all failed as described above. Post-edit root-cancel Playwright case passed 1/1; it was re-run in the final 41-case browser selection. |
| 2 — containing files ON/OFF | ON after the variant-scope fix: `application-frame-transactions.test.ts` + `apps/server/src/workspace-dialog.test.ts`, 172 passed across 2 files. OFF: `application-execution.test.ts`, `application-report-error-return.test.ts`, and `application-evaluator-report.test.ts`, 191 passed across 3 files. The ON recorder captured four intentional negative-control guard events: two `Session TableOperator factory` refusals in `4b imported XF000 snapshot` and two `retained CHECK child` refusals in the `3b r1 registered XF310 Evaluator` `unported` case. These are expected unsupported-path tests, not ordinary Area A paths. |
| 3 — direct consumers OFF | `tests/e2e/option-dialog.spec.ts` ran in full with the switch OFF: 83 passed. The `system-variants.spec.ts` row 722 also passed 1/1 OFF. In both runs `XTEA_S12_FORCE_HOST` was unset, so the switch stayed OFF. |
| 4 — build and browser ON | Final build passed. The one-worker Playwright selection contained all 40 U3 rows plus the root-cancel case: 41 passed in 4.9m; final guard log absent (0 events). The earlier post-scope run had 39 passed and the row 722 active-scope failure, fixed as described above. |
| `npm run check` | Exit 0. Package script ran `tsc --noEmit && vp check && node tools/check-e2e-sync.mjs`; `vp check` printed: `Found 0 errors and 17 warnings in 1566 files (289ms, 8 threads)`. |

## Guard hits and delivery

Pre-edit focused U3 run, the first post-scope 40-case browser run, the final 41-case browser run, and root-cancel case recorded no ordinary guard events. The Stage 2 ON unit suite's four hits are the intentional negative controls described above. The temporary override is removed.

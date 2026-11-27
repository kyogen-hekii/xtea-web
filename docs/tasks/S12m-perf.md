# S12m — Retained list reply latency

Base `dcb6b7f4`, Session workspace ON. Port 4452, Edge, single-worker traces before and after. No changes to browser assertions or timeouts.

## Before: where the time went

The reproduction passed 3/3 but took 31.5–33.9 seconds per test. In the server CPU profile (Node Inspector samples, `.orchestration/s12m-perf/server-sample-*.cpuprofile`), five consecutive windows during Main selection/paging had 1.96–3.73 s inclusive in `liveOffer`. Of that, 1.46–3.24 s (75–87%) was in SQLite `setAuthorizer`, 0.38–0.66 s inclusive in repeated fixed-where/context compilation, and 0.17–0.22 s in repeated `authorizeWorkspace`. These are nested stack times, not additive. `structuredClone` accounted for 6–14 ms per window. The guarded reply entrypoint was not hot; no unported-scope event occurred. Image allocation, merge validation and recovery were not in those reply stacks.

Main presentation rechecked each loaded row plus each selected row separately; the SubList rechecked each edit row. Each check re-entered the same Session view, rebuilt the same read plan and switched the SQLite authorizer several times. SQLite invalidates prepared statements on `sqlite3_set_authorizer`, so repeatedly installing and removing an unchanged policy also got more expensive as the run accumulated statements. Read-all and edit entry additionally run real BR/AR or BU phases and serialize each row's guest field state. In the sampled heavy windows `runRuleStepsAsync` accounted for 4.38/7.29 s inclusive, `projectOffer` 3.75/5.69 s inclusive, and SQLite `setAuthorizer` 0.26/4.92 s. These windows include sampling/build-machine variance and are neither per-reply wall durations nor additive. These operations do not persist the retained run.

| Change | Direct consumers / invariants | Verification |
| --- | --- | --- |
| Keep the default authorizer installed only during synchronous generated MAIN offer checks, outside any compilation that can resolve a managed attachment. Skip SQL-policy switches for borrow-checked non-SQL property/method lookup. Tightened caller policy and generated/history privileges still install and restore independent scopes. | Borrowed XF100/XF110, workspace statements, D15 and credential policy. No additional borrow, no policy hold across a wait and no raw SQLite connection escapes. | Workspace port (including new retained statement/nested denial test), credential SQL and D15 dependency units; XF100 list consumers and XF110 batch consumers. |
| Reuse one admitted read view and keyed statement per validation group; still read every current row and version, and enlist the exact dependency for each key. Preserve separate snapshots around guest execution, and keep the existing compiler for fixed predicates or remote tables. Use a bounded statement cache for generated point reads to avoid accumulating short-lived statements in the native pager during BR/AR and BU. | Main offered/selected rows, SubList edit validation, D13 paging and stale/edit rules. No caching row data across waits, rule bodies, rebase or restores. | Borrowed Main/SubList, batch navigation/update/grouping, cached list and continuation units; `batch-list`, `batch-update`, `batch-grouping` and direct consumers identified by action, UI control and retained query grep. |

A wait does not settle. No code in checkpoint, receipt, Session restore/recovery, cancellation or replay changed.

## Reply trace comparison

Order: first search, Read All, first select-all, then five page replies interleaved with select-all, then enter-edit after reload. Page replies include the test's deliberate 200 ms interception delay. Values are milliseconds; the trace files also contain the subsequent edit-page replies.

- Main `8d5e2efa` (reported): `643 2339 18 242 17 246 18 241 18 265 15 254 8 2391`
- Compose `dcb6b7f4` (reported): `961 3973 224 403 262 423 278 478 407 555 396 598 412 4733`
- Local compose repeat 1: `1202 4861 253 557 768 1223 290 462 314 500 376 493 317 4625`
- Local compose repeat 2: `1067 4508 240 502 306 447 350 471 366 523 369 579 416 4669`
- Local compose repeat 3: `1042 4595 245 457 319 487 340 481 396 555 345 577 408 4741`
- Fixed repeat 1: `1099 3989 60 242 66 257 80 261 75 242 84 247 56 4118`
- Fixed repeat 2: `802 3235 40 243 45 236 54 244 55 242 67 237 44 3236`
- Fixed repeat 3: `783 3056 38 244 50 231 52 238 55 232 66 237 41 3261`

Light select-all replies fell from 240–768 ms locally to 38–84 ms, and page replies are back near the OFF reference (231–261 ms including the intentional 200 ms delay). Read-all and edit entry improved, but remain above the reported OFF reference: 3.06–3.99 s and 3.24–4.12 s respectively, versus 2.34/2.39 s. Both still run actual per-row rules and field-state serialization. The original selectors and budgets are unchanged. A build with only grouped checks/policy holding timed out twice in three; the final build also bounds the generated point statement cache.

## Test results

- Build passed; **3/3** final single-worker traced repeats. **315/315** direct tests in ten unit files (`--maxWorkers=2`).
- Initial four-worker browser consumer sweep: **923/926** in 52 grep-selected specs. Three `prompt-list` assertions failed because the initial policy hold was too broad: the verified sub-DB resolver correctly refused to attach under a read policy. No policy or managed-attachment rule was relaxed. Moving the hold inside the generated MAIN point check restored the original sub-DB path and also avoided policy activation on unrelated list reads.
- Final four-worker rerun: **44/44** across `batch-list`, `batch-update`, `batch-grouping`, `prompt-list` (all three original failures), `single-selection`, `initial-read-count`, `subdb-controls` and `subdb-apply`. The 251-target case passed in 27.7 s. The other browser consumers were not rerun on the final revision.
- `npm run check` and `git diff --check` passed. No unported-scope guard hits in the final runs. No full suite or gate.

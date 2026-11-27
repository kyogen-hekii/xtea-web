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

## Round 2 — Heavy replies

Built `8d5e2efa` in a temporary detached worktree with its own `@xtea/*` links and the same installed external dependencies, then removed it with `tools/worktree-remove.mjs`. Port 4452, Edge, one worker, existing test and assertions. A local Inspector preload captured each reply from HTTP request to response, rather than fixed wall-clock sampling windows. Compare the same second and 14th replies. Inclusive sample times in ms overlap; the profiled ON run exceeded the unchanged browser limit, but the server wrote the completed reply profile.

| Reply / samples | Local OFF `8d5e2efa` | ON `5bac32b0` | Round 2 ON |
| --- | ---: | ---: | ---: |
| Read All, profiled server wall | 2,351 | 4,976 | 3,995 |
| Read All, `runRuleStepsAsync` / `projectOffer` inclusive | 2,097 / 1,992 | 4,566 / 3,848 | 3,608 / 3,160 |
| Read All, `authorizeWorkspace` / credential `storeStamp` inclusive | — | 1,533 / 950 | 494 / 285 |
| Enter Edit, profiled server wall | 2,710 | 5,416 | 4,656 |
| Enter Edit, `runRuleStepsAsync` / `projectOffer` inclusive | 2,289 / 2,272 | 4,693 / 4,166 | 3,913 / 3,779 |
| Enter Edit, `authorizeWorkspace` / credential `storeStamp` inclusive | — | 1,410 / 860 | 536 / 329 |

The remaining ON-only hot path after round 1 was repeated authoritative identity checking per generated row phase. `withView` reached the same root identity guard twice (execution dispatch and connection), and field-state binding/collection made repeated guarded serializer trips. Credential store/path checks are real filesystem operations. SQLite policy toggles were no longer dominant in the exact ON heavy samples (27/122 ms inclusive in `withSqlPolicy`); cloning was 9/16 ms. The actual BR/AR/BU guest execution and field-state serialization remain on both hosts.

| Change | Consumer / boundary | Verification |
| --- | --- | --- |
| Share one successful identity check per exact guard within a synchronous generated host read phase. The root registers the same guard already used for dispatch; additional connection guards retain their own checks. | Borrowed XF100/XF110 row traversal and field bind/collect. No caching across a guest body or await, and the borrow/epoch/transaction and mixed-scope checks still run. | 52-spec four-worker consumer selection from round 1; borrowed batch/main-list, cached list and continuation units. |
| Generated offer projection uses the lexical read proof, not a shared scratch snapshot. | Each serializer still creates/disposes its own scratch when needed. Getter TableOperator use, commit preflight, dispatch and persistence keep fresh checks. | Port regression: same guard once on the synchronous read stack; a fresh effect and the next microtask both reject a revoked guard. SQL-policy and D15 units; credential and continuation browser consumers. |

Reply traces (same 14 entries as above; ms):

- Local OFF (profiled): `791 2573 84 286 79 285 80 282 85 287 88 284 73 2715`
- Local ON `5bac32b0` (profiled): `1133 5198 117 326 155 339 169 336 162 348 189 367 141 [browser timed out; server 5416]`
- Round 2 ON repeat 1 (trace only): `932 3402 49 237 57 246 55 235 56 250 78 263 47 3196`
- Round 2 ON repeat 2 (trace only): `595 3049 43 241 51 250 55 236 53 232 70 255 41 3566`
- Round 2 ON repeat 3 (trace only): `854 3035 40 244 47 244 59 251 62 256 64 247 42 3674`

Without the profiler the three round-2 repeats passed. Read All median **3.05 s** (1.19× the local profiled OFF trace); Enter Edit median **3.57 s** (1.31× local OFF; target not fully met). Use the profiled-to-profiled numbers to attribute the saved work, not the mixed-mode ratios as a strict throughput benchmark. No timeout/assertion, persistence, authorizer or resume/recovery changes.

Final round-2 verification (before review fix): build and `npm run check` passed; **3/3** traced single-worker repeats, **316/316** direct tests in ten unit files, and **926/926** in the 52-spec four-worker sweep (24.6 minutes). The 251-target case passed in 24.1 s under four-worker load. No guard events in those runs. No full gate run.

## Review fix — S12M-01

One `steps.next()` can serialize row 1's offer and then fetch row 2. The `warning` getter in the offer serializer can run authored code, so authorization from before it must not authorize the next row. On `5eae5132`, the real XF110 Main → SubList regression observed generated SQL stepping with key `2` after the row 1 getter triggered revocation. The fixed run refuses the read, emits no edit offer or receipt, and leaves committed data untouched.

| Change | Consumer / boundary | Verification |
| --- | --- | --- |
| Suspend and clear the generated-read proof at `RegisteredOfferProjection.run`'s guest entry; restore an empty proof on return or throw. | Registered serializers, including nested field/Map serialization and getters; the ordinary generator rule body already runs outside the cache. Getter SQL and checkpoint/persistence checks still require fresh authorization; scratch creation/disposal is unchanged. | `application-borrowed-batch.test.ts` S12M-01, borrowed Main and other registered projection consumers. |
| Exercise nested denial on a warmed generated point statement, in addition to a retained statement. | Workspace statement cache; the narrower policy must win even on a cache hit. | `sqlite-session-workspace.test.ts`: denied under nesting, usable again after scope exit, no settlement. |

Expected performance impact, not a new browser measurement: the round-2 profiles saved about 1.04 s (Read All) and 0.87 s (Enter Edit) of inclusive `authorizeWorkspace` work. The fence can give back part of that saving, up to roughly those amounts in comparable profiles; pure host checks still coalesce, and the round-1 SQLite policy/statement improvements are unchanged. Browser timing is deferred to the coordinator while the gate holds both slots.

Verification: the focused regressions passed **3/3**, and **706/706** tests passed in 13 direct unit files (`--maxWorkers=2`). The recorder saw no ordinary guard events; two deliberate unported retained CHECK child controls still refused. `npm run check` and `git diff --check` passed. No build, browser, or gate run for this fix.

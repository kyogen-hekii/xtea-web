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

## Round 3 — XF300 row-rule scan stalls

Port 4452, Edge. Profiled the two header-tabs RV01 variants on detached `8d5e2efa` (then removed with `tools/worktree-remove.mjs`) and `0e5f2b8b`. Both engines drained immediately resolved rule promises as microtasks, not event-loop yields. Neither engine let a ready socket callback run during a long scan. Legacy OFF retains a file-backed transaction and is deliberately not scheduled cooperatively here: interleaving a synchronous competing writer on that file can block the event loop waiting for the very transaction that yielded. The shipped workspace scan works on an isolated private image.

For the non-first-tab variant, server Inspector samples put 3.29/3.26 s (OFF) and 7.56/7.35 s (ON) in the first 500 rows and continuation. Inclusive `projectOffer` grew from 2.64/2.57 s to 5.78/5.61 s; `authorizeWorkspace` alone was 2.04/2.07 s (credential-store stamps 1.25/1.31 s, nested). SQLite `setAuthorizer` was at most 3 ms in those ON samples. Binding and field-state serialization went from roughly 1.4 and 1.2 s to 2.7–2.8 and 2.8 s, respectively (also inclusive and overlapping). This was not an image copy or persistence per row.

| Change | Consumer / invariant | Tests |
| --- | --- | --- |
| Register the same generated read authority on the XF300 borrow; reuse the existing compiled literal binding path for scalar detail scopes and compile the row initializer once. | Borrowed header/detail binds and serialization. Definitions are reconstructed per bind; guest entry still fences reauthorization. No skipped/reordered BR/AR/AS or getters. | `header-tabs` RV01 exact row trace; `application-header-{tabs,read-count,execution,key-input}.test.ts`; six-spec repro and grep-selected consumers. |
| Emit a scheduler-only marker at a row boundary after about 40 ms of work. Await `setImmediate`, then revalidate the active XF300 use-right, connection and authority before continuing. | Shipped XF300 private-image scans only; the source cursor is detached. No policy or authorization cache spans the yield. The active borrow is neither parked nor released; execution remains running and duplicate input/starts remain fenced. No checkpoint, publication or visibility of pending changes at the yield. | `runtime-execution-real.test.ts` schedules a second real login's session request from the first row BR; it receives 200 before scan completion while a same-borrow start is refused with 409. Existing RV01, cancel, recovery and session workspace controls. |

Trace replies below list only rows scanned (initial 500, continue 500, read all remaining; milliseconds). For the disabled-first variant the first scan is on `/start`.

| Variant | Local OFF (profiled) | ON before (profiled) | ON after (trace only, three repeats) |
| --- | --- | --- | --- |
| Non-first | `3291 3264 1259` | `7560 7355 3164` | `4615 4499 1754`; `4124 4051 1743`; `4130 3903 1657` |
| Disabled first | `2914 3155 1312` | `6663 7592 3122` | `3947 3939 1661`; `4340 4060 1735`; `4119 4092 1625` |

The first two columns include Inspector overhead. The ON trace-only after runs use the same unchanged browser assertions, including the ordered row trace. A cooperative slice is a scheduling opportunity, not a hard deadline for a single guest row or synchronous SQLite operation.

The same six-spec four-worker repro passed **399/399** (previously 398/399 with a timeout). The timed-out XF310 DELETE checklist date save went from 32.59 s to 10.25 s; the overlapping XF290 session/zero case went from 16.54 s to 7.2 s. Across non-header-tabs tests that overlapped either RV01 variant, median duration was 8.94/14.43 s before and 7.16/6.83 s after (overlap membership can change). The longest overlapping case dropped from 32.59 s to 13.48 s; across all 399 matched cases the median was 3.01 → 3.37 s. RV01 itself took 23.79/21.87 s at four workers while other requests made progress, versus 18.15/16.50 s in the earlier monopolizing repro. Server-side HTTP sampling counted 57/52 auth checks within the RV01 test windows, including 33/28 completed inside a >1 s reply, with max handler times 112/44 ms. These server timings do not include time before the request handler enters; the mid-scan HTTP unit regression separately checks the scheduling boundary.

Final verification: build passed, **6/6** single-worker traced repeats, **599/599** tests in eight direct unit files, and **1,019/1,019** four-worker cases across the 63-spec grep-selected sweep. The RV01 cases took 13.5/11.5 s locally on profiled OFF, 25.2/23.4 s on profiled ON before, and 15.5–17.4/14.9–15.8 s in the final single-worker runs. No owner-close guard events. `npm run check` and `git diff --check` passed. No full gate run.

### S12M-02 — cancellation during a scan slice

| Review fix | Consumers / invariant | Direct tests |
| --- | --- | --- |
| Latch the cancel request before waiting. Every scheduled scan resume checks it before advancing the generator or revalidating the use-right. Acknowledged cancellation uses the existing abandoned-owner cleanup, not the native catch or terminal fault path. | XF300 Read All, run DELETE, W6 `releaseBusy`, retained header and checkpoint consumers. The cancelled run returns its borrow without dispatching `AS()` or publishing another offer; earlier committed rows and receipts survive. The separate request latch leaves non-cooperative waits and conflict cleanup on their existing path. | `runtime-execution-real.test.ts`: actual DELETE and logout/releaseBusy admitted during Read All, unchanged committed rows/receipts, private write discarded, no new offer, fresh borrow on the same Session. DELETE also starts a fresh HTTP execution; `releaseBusy` keeps the W6 HTTP start barrier. The promptness case checks that the scan is still `running` after the competing start returns 409. |

Negative control (resume check disabled): both paths took a second checkpoint; `releaseBusy` also let the Read All reply deliver a new wait.

Verification: **746/746** in eight direct consumer files and **4/4** selected W6 auth-evidence cases (`--maxWorkers=2`). The initial lane with unfiltered auth evidence reached the command time limit without a summary. The completed lanes recorded no ordinary guard events; four deliberate Session TableOperator and retained CHECK child refusal events remained. `npm run check` and `git diff --check` passed. No browser or gate run for this fix.

#### S12M-02 re-review — attached execution scopes

| Review fix | Consumers / invariant | Direct tests |
| --- | --- | --- |
| Open a cancellation savepoint for the root of a separately retained execution that borrows from a host parent. On parked retirement, unwind only as far as that execution's boundary, then return the borrow to the parent. | XF310 `CALL_TO_ADD` and field `PROMPT_CALL` share `startChild` and this type-independent scope for XF000/100/110/200/290/300/310/390. Resumed, parked, and nested waits must not leak uncommitted child work or retire parent scopes; successful return and checkpoint/rebase retain the existing settlement rules. | `workspace-aggregate-addition.test.ts`: live XF300 Read All and parked XF300/XF000 run DELETE, then finish row-add and end the original Session; the parent's earlier pending row publishes, the child row does not, and the earlier receipt survives. Existing owner/runtime row-add, prompt, timer and conflict tests cover the successful lanes. `application-transaction-coordinator.test.ts` also checks a parked nested descendant returns to a live parent savepoint, with the old wait invalidated. |

Audit: `ProjectStore.startChild` is the only host path that registers a distinct cancelable `WorkspaceExecution` with a parent token. `startFromList` is a trusted inline handoff with no separate run DELETE or releaseBusy handle. Calls inside `BorrowedXf000Execution` use the same execution's cancellation scope, not a separate HTTP run. Root XF300's existing displayed-read and parked-checkpoint rules are unchanged.

The gap predated cooperative scanning: on `fe3c6a9f`, cancelling either the XF300 additional-read offer or the XF000 option dialog retired the aggregate parent's borrow, so row-add finish returned 409. Ending the Session without finishing still published the cancelled child's write in both cases. The active Read All cancel returned the parent borrow, but also leaked the child's write at Session End. All three scenarios passed with the fix.

Verification: **4/4** focused cases and **418/418** in eight direct unit files (`--maxWorkers=2`), including the owner/runtime row-add matrix and existing root XF300 cancel and releaseBusy cases. No ordinary guard events; four deliberate Session TableOperator and retained CHECK child refusals. `npm run check` and `git diff --check` passed. No Playwright or gate run.

### S12M-03 — retain pending work when retiring a conflict

| Review fix | Consumers / invariant | Direct tests |
| --- | --- | --- |
| Retire a parked checkpoint in return mode, not abandon mode. The coordinator releases every retired scope, root or attached, without rollback (RV-21). | Conflict DELETE returns the borrow without retrying, rewinding, or publishing. Ordinary abandon still rolls back the cancellable scope against its current epoch. | `workspace-aggregate-addition.test.ts`: conflict DELETE followed by a same-Session read, stale retry refusal, unchanged independent rows and receipts; ordinary `PROMPT_CALL` DELETE and post-checkpoint DELETE followed by Session End. `auth-evidence.test.ts`: root conflict retirement. |

On `cc5c0bf7`, the conflict DELETE test read `seed` instead of the child's pending update from the same Session. With the fix, all **276** tests in four direct files and all **8** selected root conflict/W6 tests passed (`--maxWorkers=2`). No ordinary guard events; only the existing deliberate Session TableOperator and retained CHECK child refusals. `npm run check` and `git diff --check` passed. No Playwright or gate run.

## Round 4 — retained-list latency under contention

The gate #7 failure and coordinator's six-spec run are distinct. The latter used the approved 15 s budget (`1dc2a000`): **404/405**, Read All **3.114 s**, Enter Edit **23.265 s**. Matching the failing reply's wall-clock interval to `e2e-final-contention.json` shows overlapping XF290 argument, XF310 key-input and XF110 grouping tests, but **no header-tabs RV01 test**. An instrumented same-six repeat did not reproduce the 23 s reply (404/405 again, this time a 5 s grouped UPDATE display timeout). The three whole-set server requests were 4.68/4.83/4.21 s in request order, and their request callbacks registered one HTTP turn each, not hundreds of `Immediate` turns. Retained promise continuations inherit the original start's async context, so the hook's uncorrected per-request 'behind' time was not reliable; it included the reply's own work. The old browser trace cannot break the 23.265 s into CPU, runnable wait and network admission. A matched single-worker async-hooks run, correlating the retained context back to the live reply, measured baseline Enter Edit at 3.792 s in **one HTTP turn, zero Immediate turns**, with no measured time attributed to competing request callbacks. Patched Enter Edit took 3.020 s with 64 `Immediate` turns; patched Read All took 3.427 s with 68. Those turns are row-budget yields, not per-rule yields. This rules out a macrotask on each `callGuestAsync` in the measured workload; no VM trampoline change.

| Change | Consumers / invariant | Tests |
| --- | --- | --- |
| Share XF300's row-boundary slice budget with the workspace XF100/XF110 Main and XF110 Enter Edit loops. Do not yield between individual rule steps. | Detached Main source and already selected SubList targets only; no legacy file transaction or live SQL iterator at the yield. Retain the same active borrow and check cancel, authority and view before continuing. | XF110 Read All/Enter Edit active-turn and cancel regressions; XF300 RV01 and root/attached cancellation; batch-list, batch-grouping and related retained list consumers. |
| Reuse compiled scalar binding/reset code in XF110 SubList; keep actual row/state evaluation and the same fresh definition objects. | BU/AR ordering, detail cell identity, reference fields, binary fallbacks, grouping and validation. No proof shared across guest entry or across a slice. | Borrowed-batch, batch-navigation/grouping/update and runtime wire tests; traced batch-list before/after. |

With the patch, the same six specs at four workers passed **405/405** in 14.8 min. Server handler time for the 251-row Read All/Enter Edit/re-entry was **6.237/5.504/4.942 s** (all below 8 s); the coordinator's original 3.114/23.265 s were browser trace times, not handler-only. The new Read All was slower than the original sample and the instrumented repeat under their different overlap schedules. In the RV01 windows, the longest overlapping non-header case was 13.01/12.40 s (vs. 13.69/13.69 s in the instrumented repeat). The date-save CHECK-list case took 12.40 s vs. 13.69 s in that repeat and 32.59 s in the pre-round-3 stall repro. There was no timeout or comparable stall window; 37/38 auth requests finished inside >1 s replies in the two RV01 windows, with max auth handler times of 92/99 ms. Handler times exclude any queue before the HTTP handler starts.

Single worker, three browser traces per case (seconds, in run order):

| Action | Repeats | Median |
| --- | --- | ---: |
| Batch Read All | 4.723, 2.894, 2.796 | 2.894 |
| Batch Enter Edit | 2.317, 2.299, 2.295 | 2.299 |
| Batch re-entry | 2.582, 2.226, 2.145 | 2.226 |
| RV01 non-first: first / continue / remainder | 3.206/3.061/1.257; 3.126/3.000/1.263; 3.060/3.008/1.266 | 3.126 / 3.008 / 1.263 |
| RV01 disabled-first: first / continue / remainder | 3.455/3.069/1.256; 3.180/3.060/1.283; 3.290/3.021/1.322 | 3.290 / 3.060 / 1.283 |

The median single-worker batch times did not regress against the earlier ~3.0/3.2 s reference, although the first Read All was slower. The XF300 scans retained the ordered row trace. Build and all **9/9** traced executions passed, followed by **361/361** direct units (`--maxWorkers=2`). No existing test assertion or timeout was changed by this patch.

The four-worker 63-spec sweep passed **1,018/1,019**. The sole failure was `s12-runtime-admission.spec.ts:210` (restored aggregate child switch): child DELETE returned 200, then successor start returned 409, so the `Successor wait` dialog never appeared. A bounded three-repeat follow-up reproduced the same missing-successor failure twice on both the patch and baseline `1dc2a000`; each also had one auth-store contention failure. This failure predated the round-4 diff but was an integration regression, not a pre-existing integration failure. See the bisect below. The batch case and both RV01 variants passed in the sweep. Recorded no owner-close guard events in the main verification lanes. `npm run check` and `git diff --check` passed; no full gate run. Logs/traces: `.orchestration/s12m-r4/`.

### Restored aggregate child switch

Built each requested revision in a detached worktree and ran `s12-runtime-admission.spec.ts:210` alone, one worker and five repeats. `18c28e1a`, `dcb6b7f4`, `0b3b8ef3`, and `fe3c6a9f` each passed **5/5**. `cc5c0bf7` was first bad (**0/5**), and `77064bd3` was also **0/5**. Every bad case timed out waiting for `Successor wait`. The parent correctly survives child cancellation after `cc5c0bf7`, but the aggregate's row-add reservation was still held for the unconsumed reply. The switch UI sends DELETE then starts the next function, without a row-add Finish. The start was rejected by the still-reserved Session, not by the child's use-right.

| Change | Consumers / invariant | Tests |
| --- | --- | --- |
| For the exact attached child, wait for the parent to drain and park before acknowledging cancellation; release its row-add reservation while leaving the cancelled reply available for explicit Finish. | Owner/runtime DELETE, restored runtime switch, ordinary row-add Finish. Successful child replies and active operations remain reserved. No new SQL or change to authorization, scoped rollback, retained conflict work, or receipts. | `workspace-aggregate-addition.test.ts` exercises immediate same-Session successor start after DELETE without Finish and checks unchanged committed data and receipts. Without the fix the new test gets 409 after the successful DELETE. The same file covers ordinary Finish, attached cancellation, and conflict DELETE; `runtime-execution-real.test.ts` covers root cancellation. |

The separate auth-store failure was in the same switch case's `provision()` setup (`s12-runtime-admission.spec.ts:62`): the expected HTTP 201 from `POST /users` was a 503 (`認証情報の処理が混み合っています。`). The `18c28e1a` parallel browser lane hit an earlier owner-login 429 in one repeat, not the provisioning assertion. A separate real HTTP unit diagnostic at `18c28e1a`, using one valid owner login and three concurrent provisions in separate projects, reproduced exactly 201/201/503 with that message. The two-derivation cap predates this work and was not changed. Both scratch worktrees were removed.

Verification: switch **10/10** at one worker; whole admission spec **39/39** in isolation (Playwright used one worker for the single file) and **39/39** as part of the final four-worker sweep. Direct units **417 passed, 1 skipped** across nine files, and six-spec contention **405/405** (Read All / Enter Edit / re-entry: **5.25 / 4.55 / 4.45 s** server-side). The first 63-spec sweep overlapped another browser workload and finished **997/1,019**, including 17 timeouts; the switch passed. The same sweep rerun at four workers with both slots claimed to exclude competing browser runs passed **1,019/1,019** (29.2 min), including the switch in 7.0 s. Build, `npm run check`, and `git diff --check` passed. No owner-close guard events in the completed verification lanes. Logs: `.orchestration/s12m-switch/`.

**r10 review P1 (coordinator fix on the compose tip):** an attached child stopped on a checkpoint conflict also reads `cancelled` after DELETE. The release from the row above freed its row-add reservation too. A successor could then start before Finish, and the unconsumed child reply was lost. `WorkspaceExecution` now records a host-only `retiredOnConflict` when DELETE retires a conflict (RV-21), and `cancelExecution` releases the reservation only for an ordinary cancel. The `conflict-delete` case in `workspace-aggregate-addition.test.ts` now asserts:
- a successor start gets 409 after DELETE;
- it still gets 409 after a repeated DELETE;
- the existing Finish-then-read path still works.

Without the fix the new assertion got 200. Both direct files passed 64/64, and `npm run check` passed.

### Gate #8: SubList template admission

The unchanged `application-interpreter-templates.test.ts` case passed with the `RuleExecution` source from `0b3b8ef3`, `fe3c6a9f`, `cc5c0bf7` and `77064bd3`; `714ec241` was the first bad revision. Round 4 admitted compiled bindings based on editing mode alone. The refusal probe sets that mode without initializing a row or a VM. Compiling the template then attempts a guest entry with the initial deadline of zero. The interrupt is immediate; no elapsed script budget or cooperative yield is involved.

| Change | Consumers / invariant | Tests |
| --- | --- | --- |
| Admit editing templates only for detail scopes registered by the borrowed XF110 SubList row initializer. | Retains the scalar fast path for initialized SubList rows. Other editing scopes decline templates before touching the VM; no budget, SQL, authorization, or scheduler changes. | Unchanged template refusal/object-literal oracle and borrowed-batch coverage; storage application and server runtime consumer lanes. |

Verification (`--maxWorkers=2`): **49/49** focused tests; all **312** storage application files passed (**15,774 passed, 4 expected failures**); all **18** server runtime files passed (**368 passed, 3 skipped**). `npm run check` and `git diff --check` passed. No Playwright or gate run. Logs: `.orchestration/s12m-template/`.

### Gate #9: direct-record completion and the initial picker

The first observed bad revision was the public workspace flip, `0219de38` (two matching 409s in 12 executions). The same signature reproduced at `f739948f`, `18c28e1a`, `dcb6b7f4`, `0b3b8ef3`, `714ec241`, and `1f566571`; the earlier legacy-main run on `8d5e2efa` passed 12/12. Some older lanes separately failed owner login with 429. Source inspection places the exposure at the flip: before it the ordinary record POST did not reserve a workspace turn. This is not a round-3/4 slice regression.

The actual failing request was the automatic picker scheduled when Apply mounted the first XF200 (`ApplicationRunner.tsx`, list effect), **not** a picker started by the later click on the already selected function. In the first `se-repro` trace the POST starts at 8859 ms and returns 201 at 9416 ms; the picker starts at 9030 ms and finishes with 409 at 9318 ms; the click starts at 9418 ms. `openSyncRecordOwner` already returned the borrow and released its reservation before resolving the successful write. A different schedule also produced a valid but empty picker read *before* the seed.

| Change | Consumer / invariant | Tests |
| --- | --- | --- |
| Publish an exact in-flight record reservation handoff for picker admission. Wake it after return/release or when a checkpoint parks; keep the reservation at a parked checkpoint. | Owner/runtime picker waits only on the already admitted, finite record operation on its Session. Ordinary turn and authorization checks still apply after waking; no extra borrow, retries, checkpoint or admission past a conflict. | Real HTTP test pauses a POST after reservation, sends a picker GET, and checks both concurrent and immediate post-201 reads. With the route handoff disabled the overlapping GET returns 409. The conflict branch confirms that the picker does not wait for a retained reply. |
| Explicitly refresh the browser picker after the out-of-band seed, even if the first function is already selected. | Initial auto-read may validly predate seeding. The existing refresh button invalidates the old delivery; no assertion or timeout changes. | `script-events-editor.spec.ts`, native table case and full file. |

Reservation audit (`ProjectStore.workspaceTurns`): idle timer drain clears in the awaited completion; root run terminal callback clears before state delivery (live waits stay reserved); hidden timer success clears in settlement, and timer retirement owns fault/stop cleanup; standalone list releases in awaited `finally` except parked conflicts; aggregate open/preview and synchronous actions release in `finally` except approval/conflict holds; aggregate child row-add keeps its continuation reservation until terminal drain/Finish or the exact cancellation handoff from fix5 (conflict-retired children remain reserved). A direct record's terminal delivery already follows cleanup and release; the new handoff tracks that lifetime without changing its write or replay semantics.

Verification: **24/24** targeted browser repeats at four workers and **5/5** in the full editor spec. Both focused HTTP variants passed, including after replacing `Promise.withResolvers` with the project's supported Promise API. The broad unit invocation included all requested storage application tests and ran **662 files: 23,742 passed, 4 expected failures, 8 skipped**; the explicit server runtime/workspace lane ran **21 files: 425 passed, 3 skipped**. Both used `--maxWorkers=2`. Build, `npm run check`, and `git diff --check` passed. The detached worktree was removed. Evidence: `.orchestration/s12m-record/`.

## Gate #7 follow-up: whole-set wait budget (user decision 2026-11-28)

Gate #7 (`.scratch/gate/0b3b8ef34993.json`) passed every unit test. At 2 minutes, `batch-list.spec.ts:148` timed out again: under four workers, with `batch-grouping` and `argument-contracts` running at the same time, Read All took 4.8 s and Enter Edit did not finish within 5 s. Run alone, the same replies take about 3.0 s and 3.2 s, against 2.35 s and 2.4 s on the legacy host. The remaining 1.3x per-row cost of whole-set BR/AR/BU work is a known follow-up after M1.

Following the user's decision, only the three whole-set waits in that case get a 15 s expect budget: the Read All landing and the two Enter Edit landings. Page NEXT, selection, restore and every assertion keep their defaults and checks.

## Gate #8: cancellation status vs. disposal failure

| Change | Direct consumers | Evidence |
| --- | --- | --- |
| Use scope-abandonment fault provenance, not the general disposal diagnostic, to select the public cancel status | Runtime cancellation, Session recovery, nested owners and workspace retirement | Unchanged `RV-I05-1102A-04`, scope-abort fault control, inline Evaluator/XF200 regressions, full requested runtime/workspace/application unit selections |

Gate #8 on `5e332df4` exposed the status regression from `0d0d1310`. The coordinator now tags faults from scope quiescence and SQL scope abort/finish, separately from returning the borrow or disposing host effects. An actual scope-abandonment fault still faults the Session and presents `failed`; a post-retirement disposal failure preserves `cancelled` and remains available through `disposalFailure` (including the injected AggregateError). Scope ordering, the retirement marker, conflict retirement, and the Asyncify interrupt are unchanged. No change to the Session recovery test.

Ran all **333** requested unit files with `--maxWorkers=2`: **16,200 passed, 1 failed, 3 skipped**. The one failure, `application-interpreter-templates.test.ts` (trusted expression object-literal control), produced the same VM budget error on an isolated rerun and on `9cfb0f13`; left out of scope. On the final code all three lifecycle files passed (**107 passed, 1 skipped**), including the unchanged Session recovery oracle, Evaluator/record CALL/inline and scope-fault controls. `npm run check` and `git diff --check` passed. No Playwright or gate run. Logs: `.orchestration/s12m-fix6-g8/`.

## Round 13: classify by completed retirement scope work

| Change | Direct consumers | Evidence |
| --- | --- | --- |
| Mark scope completion once, after all required unwinding and intermediate borrow returns | Coordinator, cancelled inline/report/record slices, parked conflict DELETE and Session recovery | `application-transaction-coordinator`, `application-borrowed-batch`, `runtime-execution-real`, `workspace-aggregate-addition`, unchanged `runtime-session-recovery` disposal oracle |

Review r13 of `7e310343`: classify by progress, not the failing operation. The coordinator marks retirement scope work complete only after all required scope cleanup and intermediate returns, at the boundary before final root disposal. A failed return to an enclosing scope or attached lender is incomplete. RV-21 still releases scopes without rollback on ordinary conflict DELETE; a real SQLite RELEASE fault now reaches the terminal `failed` response instead of being masked by cancellation or escaping the request. The parked VM still receives only the retirement interrupt, not a guest-visible SQL error.

Fault controls cover the nested Evaluator → XF110 borrow return (lost pending image, intact durable rows/receipts, no guest catch/finally), an actual SQLite missing-savepoint RELEASE on conflict DELETE, and the unchanged `RV-I05-1102A-04` post-abandonment disposal diagnostic. The successful conflict DELETE and same-Session verification remain unchanged.

With `--maxWorkers=1`, the eight suites finished with **578 passed, 2 expected failures, 1 skipped**, counting the final coordinator and workspace aggregate suites in place of their initial runs. `npm run check` and `git diff --check` passed. No Playwright or gate run. Logs: `.orchestration/s12m-fix6-r13/`.

## Round 8: abandon before owner cleanup

| Change | Direct consumer | Evidence |
| --- | --- | --- |
| Coordinator abandons an active or parked execution segment before delivery of retirement | Nested Evaluator, XF200 button CALL, inline lists, modal waits and attached owners | Real HTTP inline/AC/CALL regressions; coordinator, workspace, report and execution unit files |

On `9cfb0f13`, the real HTTP Evaluator AC and XF200 button CALL tests reproduced the loss of earlier pending Session SQL after a cancelled reply. Plain inline XF110 passed. The slice and the parked presentation now enter the same coordinator abandonment path before the retirement marker reaches any owner `finally`. The coordinator drains scopes inner-first through the current execution boundary, not through an attached execution's lender. Evaluator and projection cleanup consequently see ended scopes. Genuine abort faults still fence the workspace and surface as failures; conflict retirement still uses the non-abandoning path.

The three real HTTP tests preserve earlier pending writes, roll back the cancelled writes, and assert no new offer, result, receipt or guest continuation. Coordinator tests verify active and parked LIFO cleanup, lender preservation, stale step rejection and a genuine abort fault. **597/597 direct tests** passed across 14 files with two workers. Build, `npm run check` and `git diff --check` passed. No Playwright or gate run. Evidence: `.orchestration/s12m-fix6-r8/`.

## Round 4 review P1: inline cancellation

| Change | Direct consumer | Evidence |
| --- | --- | --- |
| Keep host retirement distinct from projection poisoning; stop both rule and XF000 Asyncify bridges before guest resumption | Inline XF110, nested modal/record/Evaluator and parked owners | Real HTTP inline DELETE regression; direct execution, coordinator, projection, and rule tests |
| Move D13 key advancement and SQL after the cooperative resume fence | Borrowed Main scans, read-all, missing/sparse keys | Main/batch units, six-spec contention and 63-spec sweep |

Round 4 exposed cancellation while the inline callee owns the current slice. The callee first gives the borrow back; poisoning the resumed parent's projection at that point discards the Session image instead of abandoning the root savepoint. Use one host-only retirement marker for both Asyncify bridges. They return a private non-JSON reply only after arming the VM interrupt. The trusted adapter reaches a QuickJS interrupt poll before dispatching authored code, so a catchable guest exception cannot enter `catch` or `finally`. The boundary rethrows the original marker; `coordinator.retire(..., true)` abandons the exact scopes. Real projection/SQL failures still poison the owner. In D13 the source yields before taking the next key, including missing rows; the resume check precedes its read.

The real HTTP regression reproduced on `714ec241` (baseline Vitest aliased `@xtea/storage` to the detached tree to avoid workspace symlink crossover): after DELETE the same Session saw `1,2` instead of `11,2`. The fixed test keeps `11,2` in Session, `1,2` in committed SQL, no new receipt or modal/result, and no guest continuation status.

Verification (`.orchestration/s12m-fix6/`):

- Direct units: **592/592** across 14 files, including the inline DELETE regression. Six guard events came from existing private probes; no browser guard log was emitted. Build, `npm run check`, and `git diff --check` passed.
- Port 4453, four workers, 100% processor cap (verified, unchanged). The first six-spec run stopped without a JSON verdict. Across two fresh-host shards the six specs passed **403/405**; both `header-tabs` RV01 failures were seed-script VM interruptions before re-entry. No timeout or assertion changes.
- The 63-spec sweep ran all **1,019 distinct cases** across five fresh-host shards: **1,003 passed, 16 failed**. Shard 3 had 12 failures spanning D14, paged Excel, grouped filtering, report links, RETURN_ROWS, and header tabs. Shard 5 had the separately owned successor-start failure and three 401s. These are recorded as red, not assumed fixed or classified as flakes. No change to the successor-start path and no full gate run.

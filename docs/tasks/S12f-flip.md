# S12 stage 12 / U6b — public Session workspace cutover

Base: `20fad745` (`task/s12b-compose`). The configured HTTP server installs the complete workspace graph before route registration and startup recovery. No environment variable, HTTP parameter, project, or guest selects legacy behavior. An existing store with live legacy state cannot be promoted in place. On deploy, the fresh store has no pre-deploy list readers, reply state or run IDs. A continuation is not a fresh list query, and durable start receipts still refuse replay of the old start request. Explicit test hosts still construct the legacy graph in a separate store. The temporary scope guard and recorder remain.

## Change → consumer → test

| Change | Consumer | Evidence selection |
|---|---|---|
| Select the workspace graph on app construction and freeze the host mode | Startup/recovery, owner and runtime HTTP admission, route policy and store dispatch | `start.test.ts`, `session-workspace-host.test.ts`, `runtime-route-policy.test.ts`, `runtime-direct-presentation.test.ts` |
| Keep legacy graph explicitly constructible, including injection fixtures | Owner-auth, aggregate and direct-record fixtures, isolated timer server | `owner-auth-fixture.test.ts`, `aggregate.test.ts`, `record-controls.test.ts`, `record-images.test.ts`; browser `r12-record-crud`, `header-key-input`, representative legacy timer |
| Use exact observed Session identity for non-settling teardown | Shared browser runtime fixture, canceled and unobserved replies | `runtime-session-cleanup`, `s12-runtime-admission` |
| Use active protocol and shipped business oracles | Retained list/record/prompt controls, binary fields, report, CHECK and SQL diagnostics | Browser containing specs in conversion inventory below |

## Conversion inventory

| Browser spec / support file | Replaced with |
|---|---|
| `aggregate-review`, `header-key-input`, `native-binary-aggregate`, `native-binary-batch`, `native-binary-display`, `native-binary-selection` | Shipped retained replies, binary keys and W1 catch/close oracles; `header-key-input` also runs separate explicit ON/OFF timer controls. |
| `check-list`, `input-dialog`, `option-dialog`, `record-continuation`, `r14-record-controls` | Shipped CHECK rule writes, commit receipts, numbering and Map99 behavior; the generated trial writes still must not publish. |
| `detail-row-add`, `multi-row`, `o08-accessibility`, `prompt` | Exact independent observer tab, not a second operation on the same busy owner. |
| `settle` | Hold the inline initial read delivery on the exact `/start` turn. `initial-continuation-review` already verifies the successful exact selection response and was not edited. |
| `report-transactions` | Authored Map99 skips the report's native checkpoint but allows the parent to commit prior work; keep thrown/canceled controls distinct. |
| `table-evaluator`, `table-operator-reads` | Shipped statement diagnostics and receipts; no explicit extra Session writer commit to compensate for the previous OFF behavior. |
| `runtime-session-cleanup`, `support/runtime-session-cleanup.ts` | Cancel known runs, discard only an observed Session with `X-Xtea-Session-Id` (including its presence on rejected starts), and do not call business End when no selector exists. `s12-runtime-admission` already follows the actual logout wire and was not edited. |
| `support/input390.ts`, `input-dialog`, `r14-record-controls` | Positive-only seed attempt IDs and distinct setup Sessions where run bootstrap competed with the seed. Keep runtime replies and after-state assertions unchanged. |
| `record-continuation` report successor | XF390 authored Map99 can produce a valid PDF (Driver `XF390.java:181–199,499–509`); the test requires the download and still checks the separate close-checkpoint and business data outcomes. |
| `r12-record-crud`, `support/without-forced-workspace-host.ts`, `support/timer-server.ts`, `tests/fixtures/legacy-host.ts` | OFF is an isolated fixture constructor, not an environment mutation. The injected record fixture and the isolated legacy clock fixture are not startup paths. |

The remaining force-environment reference is deliberately out of scope: `tests/e2e/argument-contracts.spec.ts:38` (`switchedReportContracts`). Hand off diagnostics at 41; output/cancel checks at 332, 387 and 406; BR behavior at 527; and the nested report/checkpoint/output assertions at 713, 743, 774, 776, 792, 810, 836 and 846. No change to that file.

## Verification

Browser runs use the built process on port 4441, one worker and a shared directory slot released in `finally`. All runtime test runs preload the absolute recorder URL and use separate guard logs in `.orchestration/s12f-flip/`. No full suite or gate was run.

- Targeted units: 240/244 passed initially (10 files). The revised cutover fixture passed 2/2 in the focused rerun, giving 241/244 by latest result. It covers an actual legacy list continuation, stale 409 on the new host, positive fresh list and root operations, and refusal of the old run ID and durable start receipt. Zero recorder events. The 3 remaining unit failures below also reproduced on unchanged `20fad745` with the same selections and zero events.
- Baseline failures: `aggregate-review.test.ts`, 11a RV-03 external detail write during approval (`failed` instead of `returned`); `runtime-direct-presentation.test.ts`, W1b numbered CREATE checkpoint retry (201 instead of 409) and W2 runtime `retry-swap` (timeout). The numbered and list cases explicitly select the workspace graph on both revisions, and the 11a private fixture does not go through HTTP. No oracle changes applied.
- `npm run build` passed with verified archive extraction. `npm run check` and `git diff --check` passed (0 errors, 19 lint warnings).
- Containing browser run: **415 passed, 41 failed** out of **456** in 23 specs, including the already converted initial continuation and runtime-admission controls. Focused follow-ups: **27/29** after seed-attempt, stale-start observation and Map99 PDF corrections; **8/10** after isolating seed Sessions from run bootstrap; the three remaining direct XF290 AR() prompt consumers passed **3/3**. Latest results, deduplicated by spec/title: **444 passed, 12 failed**. The legacy timer representative passed **1/1** in a separate run; the legacy unloaded-key control and injected record POST/PATCH/DELETE controls also passed in the containing/focused runs. No ordinary or intentional recorder events in any of these runs.

### Remaining browser blockers (latest result)

| Spec | Count | First failing contract |
|---|---:|---|
| `header-key-input` | 1 | Explicit switched W1a unloaded wait: after cancel and a peer commit, the original Session reads `seed` instead of its pending `B`. OFF control passes. |
| `input-dialog` | 6 | Two compound/date DELETE cases return one commit instead of zero; two preview canceled prompts lose the expected restored child; two Web/imported XF290 read/reference cases deliver an undefined `messageSeverity` instead of `error` after a thrown prompt. |
| `option-dialog` | 4 | Composite/date DELETE atomic CHECK refuses a checkpoint as unauthorized; the matching atomic WRITE counts two commits instead of one. |
| `r14-record-controls` | 1 | Virtual-field errors do not project the expected `controls` tab (`helper` is returned). |

These are unresolved switched-path failures, not proven acceptable oracle changes. The branch is not release-ready on this evidence. `argument-contracts` was excluded as requested.

## Unit blockers (S12g)

| Blocker and focused history | Change → direct consumer |
|---|---|
| W1b numbered CREATE: `b22d6bd6`, `778cbcf5`, and `8b166350` passed; `90d70851` (first bad, adjacent to `8b166350`), `153fd473`, and `20fad745` returned 201. Dependency tracking now distinguishes real reads from incidental host lookups. The test changed an unrelated row without making either checkpoint depend on it; restoring broad false conflicts would undo that distinction. | Fixture setup now reads the peer-edited row in BC before the explicit checkpoint and again in AC after rebase, before automatic publication (`XF200.java:1602–1612` runs AC between insert and commit). No W1b assertions or runtime semantics changed: both real conflicts, exact retries, no early row, and one reservation remain required. Covered by the full `runtime-direct-presentation` file and `sqlite-session-workspace`. |
| W2 runtime `retry-swap`: `ae118acc` passed in 21.1s, `778cbcf5` in 27.9s, `153fd473` timed out, and `20fad745` passed narrowly at 29.6s. The original whole-file path timed out; the same assertions also passed on a quieter focused run. This was load-sensitive, not a deterministic lost continuation. The repeated full presentation lookup on every list work-view access dates to `24738f2e`. | Keep the full presentation lookup at entry and delivery. On each live work-view access, validate the authenticated namespace, identity, direct grant, revision and definition bytes with one current scope read instead of rebuilding/cloning the presentation. No grant caching and no longer timeout. Covered by the W2 real HTTP matrices, `function-authorization` grant/identity/definition refusals, `runtime-route-policy`, `session-workspace-host`, and `application-cached-list-owner`. |

Full `runtime-direct-presentation.test.ts`: **127/127 passed**, default ON including its explicit legacy lanes. The retry-swap case took 23.8s (pre-fix whole-file run timed out). Direct consumers: **88/88 passed** across five files. Zero recorded guard events in the final unit runs. `npm run check` and `git diff --check` passed. Logs and focused bisect results: `.orchestration/s12g/`. No full gate run; the separate aggregate-review failure and browser blockers are outside S12g.

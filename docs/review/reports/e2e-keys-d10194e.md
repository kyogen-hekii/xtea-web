# E2E keyboard readiness integration

## Revision and scope

- Base: `4dfbd51f48a3da6b4b6dc85d88e1e6cd39c52f20` (O08 available scope integrated).
- Product commit: `a8040f7`; keyboard migration and reviewed implementation: `d10194ebf74a5ac57f1b3f403f96d1976afd76bb`. The original `task/e2e-keys` commits remain unchanged.
- Worktree: `../../worktrees/xtea-web/integration/e2e-keys`.
- Independent reviewer: `openai-codex/gpt-6.1-sol:xhigh`, persistent session `01a164d4-ecdc-773c-af8c-2e6205e1f2d0`, via `.agents/skills/delegate-pi/SKILL.md`. Read-only review; the reviewer inspected the submitted logs and did not independently execute tests.
- Raw request/report/session logs: `../../worktrees/xtea-web/.orchestration/e2e-keys/`.

## Criteria and disposition

| Criterion | Implementation and evidence | State |
| --- | --- | --- |
| Deferred frame work stays pending through callback/cancellation | `activityFrame`, five Editor callers, `activity.test.ts`, bookmark/search browser cases | Implemented; focused pass; reviewed |
| Ordinary keys and focus wait for idle/enabled targets | Four helpers in `tests/e2e/support/settle.ts`; loading-disabled input regression and existing keyboard/script callers | Implemented; focused pass; reviewed |
| Existing concurrency checks retain their meaning | Twelve reasoned raw key/focus calls, including O08 early tab input; two reasoned held-save sleeps; thirteen other fixed waits replaced | Inventory checked; focused pass; reviewed |
| O08 behavior survives conflict resolution | Six conflicted specs restored from O08 before transformation; new accessibility spec transformed; original assertions and route holds preserved | Merge audit and independent review found no blocking issue |
| Unmarked raw calls are rejected | `tools/check-e2e-sync.mjs` and helper guidance in gate/orchestrator/reviewer docs | Check passed |
| Full integration authorization and timing | The exact integration tip, fresh unit/E2E evidence and helper timing are recorded in the local JSON artifacts below | Required before fast-forward; not inferred from focused success |

The migration changes 274 existing call sites in 25 specs. The new regression adds one helper call, giving 275 static calls in 26 specs; 29 specs changed overall.

## Test evidence

Canonical focused verdict: `.scratch/gate/d10194ebf74a.focused.json` (`integrationEligible: false`). The first focused attempt failed before browser interaction because the launch host omitted the Windows Program Files location and Playwright could not find installed Edge. After supplying the standard child-process OS paths, the same source revision passed. The failed invocation remains in the unique gate logs and `.orchestration/e2e-keys/focused-environment-failure.json`; no product or assertion change was used to recover it.

Local evidence is copied to the main checkout before disposable integration-worktree cleanup:

- `.scratch/e2e-keys/migrated.json`: the 29-spec, four-worker migration attempt (312 passed, one timeout, remaining cases skipped/interrupted). Retries were disabled and the shared gate slot was held. This is preserved failed evidence, not acceptance. The mandatory full gate includes all these specs and supplies their final coverage.
- `.scratch/e2e-keys/integration.json`: exact copy of the canonical `.scratch/gate/<sha>.json` full verdict. Its `sha` identifies the integration tip; its fresh unit and full browser steps authorize fast-forward only when clean and passing. This alias is created only after full success.
- `.scratch/e2e-keys/timing.txt`: the supplied `steps-overhead.mjs` output from that full gate's parallel E2E JSON. Helper-step time includes the key/focus action and waiting; it is not a measured net performance penalty.

The report commit changes documentation only after the reviewed implementation. Its source tree is the one submitted to the fresh full gate. Original-format behavior and Mac operation are not newly verified by this infrastructure work. No capability status is promoted.

## Independent review

No blocking findings at `d10194ebf74a5ac57f1b3f403f96d1976afd76bb`. C1–C5 and the focused evidence were accepted; the remaining migration run, full gate and timing evidence are the coordinator's checks.

RV-01 (non-blocking, deferred): `tests/e2e/settle.spec.ts` simulates a one-second delayed asset response before asserting that the input is disabled. Under extreme load the response may precede the precondition probe. An explicit response hold would remove this timing-dependent precondition. The reviewer did not require a code change or another review round for this task.

## Preserved migration failure

The migration attempt timed out in the XF390 modern reference-editor scenario. The preceding thirteen typing helper steps completed normally (each at most 1,038 ms). Browser trace action `call@13425` completed the input-value assertion in about 137 ms; its test-side assertion step completed about 24.7 seconds after it began. The next helper then started after the overall 30-second test deadline and failed after about 114 ms. Other workers recorded a similar roughly 25-second delay in the same interval.

Installed Playwright records its action end time before awaiting after-call instrumentation and recording an after-snapshot, and sends the worker response afterward. Thus the trace places the unexplained delay after action evaluation; it does not prove snapshot I/O, transport, or another particular root cause. There was no evidence of lost typed text or a helper waiting for a permanently pending application. The failure JSON, trace and diagnosis remain under the external evidence directory above.

The same independent reviewer inspected the additional evidence and found no proven helper implementation blocker, while retaining uncertainty about the delay. It explicitly allowed proceeding to the required fresh full gate, without stress repeats, timeout changes or another code change. Its follow-up report is preserved separately. The failed migration attempt is not relabeled a success.

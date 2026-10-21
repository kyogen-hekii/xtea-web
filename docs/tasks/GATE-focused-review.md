# Gate: focused review and browser-only support inputs

User request: implement the two proposed optimizations on a separate branch.
Baseline: 60ab3cad0c8b3da12f56122f51053b9af0054520.
Branch/worktree: task/gate-focused-review, worktrees/xtea-web/gate-focused-review.

O05 is being implemented independently. Its 2205075 → dd2b4ce browser-only correction changed 76 specs and added tests/fixtures/runtime-test.ts. Gate evidence showed unchanged runtime/environment/dependencies but a new unit source hash and changed coverage, causing another 550-second passing unit execution. The quick gate also ran all 923 E2E in 2135 seconds before independent review.

## Acceptance criteria

1. Add explicit --focused review verification requiring exact existing --spec paths and a nonempty --reason; allow one optional --grep. Reject contradictory, absent and invalid selections before expensive work, with failed verdicts/downstream skips. Existing docs/quick and fresh full behavior remains.
2. Always run fresh tooling/check/build/fixed preflight. Run focused browser contracts before units. Validate actual report membership and a passing execution in every named spec; reject absent/skipped/retried/flaky/unexpected results and setup errors. Do not add duplicate browser assertions.
3. Mark focused evidence as limited review coverage, never integration-eligible. Keep its .focused.json and logs distinct from canonical full evidence. Integration requires the reviewed code and clean passing fresh full, as before.
4. Exclude committed browser-only support from unit content/changed-coverage keys with conservative reference/metadata guards. Retain shared fixture/config/runtime/dependency/native/unknown/dirty safeguards and immutable provenance. Full never reuses.
5. Adopt the actual O05 Playwright-only helper from fixed gate-passing dd2b4ce into tests/e2e/support and update the 76 existing callers. Preserve its bytes and existing assertions; bring no O05 production code into this main-based branch. Reconcile the old helper path when later integrating after O05. Work only in this branch, accommodating concurrent O05 work.
6. Add offline executable regressions for focused failure ordering, exact scope/results, integration rejection and cache boundaries. Demonstrate real focused success, full fresh success and broad-unit reuse after a browser-support-only change; preserve original evidence/logs.
7. Obtain an independent read-only review at a fixed revision; distinguish coordinator execution from reviewer-submitted log inspection. Fix substantive findings.
8. Keep this branch reviewable and main/user mise.toml untouched by this task. No capability ledger promotion, model/worker setting change, deployment, remote push, 4317 action, original-source change or main history rewrite. Do not alter the ongoing batch run plan.

## Completion

Implemented and independently reviewed at `3a58793ab416a10a37cd5a8ef36a877c1c21f1f4`; fresh full passed. A separate retained benchmark branch demonstrated broad-unit reuse after a browser-support-only comment, then the task branch returned to the reviewed code and added documentation only. See the [review and verification record](../review/reports/GATE-focused-3a58793.md) for fixed revisions, gate JSON, measured scope, timings and limitations. This task branch has not been integrated into main; reconcile O05's old helper path and run fresh full on the future integration tip.

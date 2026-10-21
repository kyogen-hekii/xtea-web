# Gate: parallel browsers with an exclusive backup phase

User scope: isolate the backup tests, run other spec files with two Playwright workers, and measure the result. Do not split the whole suite into worktrees or change product behavior.

2026-10-21 user override: set the ordinary phase to four workers for now, keeping backup at one. The original two-worker full evidence below remains historical evidence for 04250b7; it must not be relabeled as four-worker validation. Validate this setting with the existing native regressions and a selected real gate using at least four ordinary spec files; a fresh four-worker full run remains pending.

Four-worker setting verification: `7ffe61b07971a9c169de2315610aa0490a8fb13c`, `.scratch/gate/7ffe61b07971.json` quick PASS. The 84 existing native regressions pass; the selected browser run passed 19 ordinary cases across four actual worker indices, followed by 5 backup cases with one worker and no phase overlap. Artifacts are retained under worktree-root `.orchestration/gate-e2e-four/`. This is selected quick evidence, not four-worker full validation or a new full-speed measurement. Main remains unchanged by this task.

Baseline: `804e369303a370af6be09faab893aed61592a0ef` (O05 integrated). Branch: `task/gate-e2e-parallel`.

## Acceptance criteria

1. Preserve runtime/tooling/check/fresh build/preflight/unit ordering. Full units run freshly once. The earlier focused/cache optimization remains a separate branch; do not silently merge it here.
2. In gate E2E, run selected ordinary spec files with two workers while preserving in-file order. Then run selected `tests/e2e/project-backup.spec.ts` exclusively with one worker. No temporal overlap between phases. Preserve existing test assertions and Playwright config defaults for bare invocations.
3. List actual selected tests through Playwright before running phases. Verify phase results against that inventory: every selected case exactly once, no duplicates/unexpected cases, skipped/retried/flaky/missing results or setup errors. Preserve quick/explicit scope. A backup-only selection must not launch the rest of the suite.
4. Fail fast. A failed parallel phase prevents backup execution. Preserve individual phase logs, JSON reports, expected inventory and a combined failing/passing gate result. Full remains all-browser fresh verification, never reuse or partial coverage.
5. Cover planning, exact file patterns, membership and failure sequencing with meaningful offline regressions; independently review a fixed clean revision; fix substantive findings.
6. Run a clean full gate on the reviewed code, measure parallel and backup phase wall time, and compare honestly with the integrated O05 serial full evidence. Keep retained failure evidence. Timing under concurrent batches is not an isolated performance benchmark.
7. Keep work on this branch. Do not modify the running S03 batch/worktree, its plan, main, the ledger, user mise.toml, model/worker settings, deployment or 4317. No push/history rewrite. Use worktree-remove.mjs for cleanup of any review snapshot.

## Completion

Implemented and independently reviewed without findings at `04250b7a6f3362852a57ff6f7b47fef34607cea5`. Clean fresh full passed: 4580 unit passed / 1 skipped; ordinary 922 and exclusive backup 5 browser cases passed. Browser time was 1665 seconds versus the preserved O05 serial full's 2286 seconds; this is a comparison under differing concurrent load/data, not a controlled speedup guarantee. See the [review and measurement record](../review/reports/GATE-e2e-04250b7.md). Final code remains that reviewed/full-tested revision with documentation-only completion records added. Main is not changed by this task.

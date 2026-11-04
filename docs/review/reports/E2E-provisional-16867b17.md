# E2E — session cleanup owns requests cancelled before dispatch

## Disposition

Integrated outside a batch (coordinator fix, 2026-11-05). It is browser test support, not a `capabilities.json` item, so the ledger does not change.

- **Branch and worktree:** `task/e2e-provisional`, from `0daaec7c`, in worktree `gate-readers`. Implemented by the coordinator.
- **Independent reviewer:** `01a1a7e9-ccf3-746b-b2ee-f60b04f48a4e` (Sol xhigh), 1 round. **ACCEPT** at `16867b17`, with no findings.
- **Integration:** cherry-picked as `b13b9c88` on `integrate/fix1105`; ff-only.

## Problem

The full gate on `0daaec7c` failed in `tests/e2e/input-chooser.spec.ts:11` (owner, imported=true). Every step of the test body passed; teardown (`RuntimeSessionCleanup.withBrowser` → `drain`) failed with "Runtime test request has no owning xtea-runtime cookie: …/execute/runs/<id>/host-chooser".

A browser request cancelled before the network layer reports only its provisional headers, without the Cookie the browser attaches on dispatch, so `request.allHeaders()` resolved without one. The spec cancels choosers and reloads while host-chooser requests may be in flight (`input-chooser.spec.ts:191–245`; `HostChooser.tsx` aborts on cancel). The reviewer confirmed that Playwright falls back to provisional headers when a request fails without a response.

## What changed

`watchBrowser` treats a request whose resolved headers carry no Cookie like the existing closed-target fallback: the runtime cookie (and auth) known at dispatch names the owner only while the jar is unchanged, and the request stays unresolved, so teardown runs the retained recovery GET, cancellation and Session End. A changed jar, a missing required auth and a Cookie header without a runtime cookie still fail closed.

## Tests

- New cases in `tests/e2e/runtime-session-cleanup.spec.ts`: provisional headers with a stable jar recover the exact owner (recovery GET, run cancellation, Session End); with a changed jar they fail with the original error. The stable case fails with the gate's message on the parent `0daaec7c`.
- `npx playwright test tests/e2e/runtime-session-cleanup.spec.ts tests/e2e/input-chooser.spec.ts --workers=2` at `16867b17`: 27 passed. `npm run check` passes (2 pre-existing warnings).

## Gate evidence

- **Integration full gate at `0daaec7cc289`** (gate tooling fix and O07 plain lists): FAIL in browser only (`../.orchestration/gate-archive/fix1105/0daaec7cc289.json`). Tooling, check, build and preflight passed, and units ran fresh: 7,727 passed, 4 skipped. The browser stage stopped at its first failure after 552 passed: `input-chooser.spec.ts:11` (owner, imported=true) failed in teardown with the harness error fixed by this fix; 3 cases were interrupted and 866 did not run. Batch 1105a workers ran only single-file vitest during this gate.
- **Fix and the remaining browser cases at `b13b9c88`** (the harness fix on that tip; test support only): every case of the 119 spec files with any case not passed ran with 3 workers, 1,090 passed; `project-backup.spec.ts` ran alone, 5 passed (`../.orchestration/gate-archive/fix1105/b13b9c88-targeted-*.log`). The full gate was not rerun, following the rule for harness failures; main was fast-forwarded to `b13b9c88`.

# M2 W4LOAD: four-worker E2E timeouts after M2 (handoff)

**Status:** fix applied, focused verification passed; full gate pending. The worker (gpt-6.2-sol) stopped when its OpenAI session expired. The coordinator committed its uncommitted work and verified it.

## Symptom

A full local Playwright run on `integrate/m2-all` `35424bff` with `--workers=4` (the gate's parallel phase) failed five specs. They passed with one worker and on main `760efd7e`.

| Spec | Failure |
| --- | --- |
| `project-backup-restart.spec.ts:16` | test timeout 30 s around the real server restart |
| `s12-runtime-admission.spec.ts:1175` | second server: expected 200, got 0 (readiness predicate timed out) |
| `subdb-apply.spec.ts:106` | test timeout; `Response has been disposed` |
| `prompt-list.spec.ts:76` | test timeout, page closed |
| `runtime-restored-prompts.spec.ts:11` (imported) | test timeout; truncated zip download |

## Root cause (as found by the worker)

The M2 operational-history work runs a synchronous sweep of every project's operational journal when `ProjectStore` starts, and again in a 5-minute timer. It also recovers interrupted runs. The four-worker E2E data root holds hundreds of projects, so the sweep blocks server startup and the event loop. That delays readiness and any request in the timer turn. Restart/second-server specs time out first.

The specs also started `tsx tools/subdb.ts` for each sub-DB bind. That transpiles the server per call and is slow under load.

## Changes

- `packages/storage/src/index.ts`:
  - The startup and periodic sweeps are now incremental (`scheduleOperationalSweep`): one project per `setImmediate` turn, unref'd, cancelled on shutdown.
  - Until the first pass finishes, `operationalHistory(id)` reconciles that project once on demand (`operationalRecovery`). History reads therefore never miss interrupted-run recovery.
  - Shutdown still sweeps all projects synchronously, as before.
- `packages/storage/src/operational-history.test.ts`:
  - The periodic test advances 2 ms more, covering the deferred project turn.
  - The recovery test now checks that startup defers recovery and that the first history read reconciles dead writers exactly once.
- `tests/e2e/support/bind-subdb.ts` (new): binds sub-DBs through the built `dist/server/subdb.mjs` CLI, asynchronously, instead of `tsx`. Used by `subdb-apply.spec.ts` and `prompt-list.spec.ts`.
- `tests/e2e/project-backup-restart.spec.ts`:
  - Settles and closes the restore landing page before killing its server.
  - After the restart, checks the old login through `context.request` and opens a fresh page.

## Verification (coordinator, on this branch)

- `npm run check`: 0 errors (20 baseline warnings).
- `operational-history.test.ts` + `application-list-lifecycle.test.ts`: 41/41.
- After `npm run build`, the five specs above at `--workers=4 --retries=0`: 54/54 passed.

## Remaining

- `runtime-restored-prompts` and `s12-runtime-admission` were not edited. They pass once startup no longer blocks. Recheck them in the full gate.
- Run the Windows full gate (`npm run gate -- --full`) alone on the integration tip.

# ER1 — fresh E2E data root for every Playwright run

## Disposition

ER1 is integrated. It is test tooling with no production behavior change. It is not a `capabilities.json` item, so the ledger does not change.

- **Branch and worktree:** `task/e2e-root`, from main `2f8547e`, in worktree `testspeed-1028`.
- **Worker:** `01a18560-9e1b-7353-8bad-0866b0b2b32e` (Terra max), 2 turns.
- **Independent reviewer:** `01a18318-e986-7027-ab37-3d3538dd6991` (Sol xhigh), 2 rounds. The final round was **Code PASS** at `d48cfe4d`, on the condition of a fresh full gate on the integration tip.
- **Integration:** squash `cabd2d9` on `integrate/1029d`, plus the gate-found test fix `c24f1ce`; ff-only.

## Why

The 2026-10-29 integration gate failed in preflight. `GET`/`POST /api/projects` each took about 26 s. The worktree's shared `.scratch/e2e-projects` held 5,416 projects (1.07 GB) accumulated over earlier runs, and the filesystem cache was cold. With a warm cache the same case took 7 s. Worker checkouts had accumulated between 300 and 3,000 projects each.

## What changed

- **Fresh root.** Each Playwright invocation creates `.scratch/e2e-runs/run-<epoch-ms>-<pid>-<random>`, unless `XTEA_E2E_DATA_DIR` is set explicitly.
- **One shared root per run.** The controller publishes the root and its owner PID.
  - The root is reused only by the owner itself and its direct children: the loader, the workers and the web server. Global setup runs in the controller.
  - Any other process that inherits the variables starts a new root. This includes a nested Playwright command spawned from a test.
  - Nothing depends on Playwright-internal paths.
- **Single source of truth.** `tests/e2e/support/data-root.ts` is used by:
  - `playwright.config.ts`;
  - owner auth setup and `localOwner`;
  - every spec that opens SQLite, backups or owner files directly. 36 specs were changed mechanically.

  No spec hard-codes `.scratch/e2e-projects` any more. Specs that start their own server keep their own roots.
- **Gate.** Each browser phase gets its own default root: preflight, inventory, parallel and exclusive. An explicit override is passed only to browser commands, and is then shared on purpose.
- **Pruning.** Candidates are only generated direct children that are:
  - not among the newest three;
  - more than six hours old;
  - not the current root;
  - not pinned;
  - plain directories, not links;
  - owned by a PID that is confirmed gone.

  A candidate is claimed by one atomic rename to a quarantine name that can never be swept, re-verified there (identity of parent and directory, pin, age, liveness) and only then deleted. A mismatch, or a failed or partial delete, stays quarantined and is logged.
- **Old roots.** Old `.scratch/e2e-projects` directories are never touched. Move them aside by hand.
- **Documentation.** README, docs/gate.md and the handoff docs describe the new location.

## Review findings (all fixed and confirmed)

- **RV-ER1-01:** pruning could delete a directory replaced after the final check. It now claims by rename and verifies inside the tombstone. A deterministic test injects a replacement after the last check.

The coordinator also replaced the original Playwright entry-path detection with the owner/parent PID rule, so a Playwright upgrade cannot silently split roots.

## Residuals

- Quarantined or partially deleted tombstones need manual cleanup.
- An adversarial swap of the parent or tombstone after the final check is not prevented, because there is no handle-relative delete.
- A separate CLI started directly by the controller shares its root.
- Mac operation is unverified.

## Gate evidence

- **Focused at `4eb715ca39b0`:** PASS. Browser 73 cases in 41 specs (`docs/tasks/er1-focused-cases.json`). The data-root unit tests run in the gate's tooling stage.
- **The RV-ER1-01 fix and PID rule after `4eb715ca`:** the worker ran 21 data-root units and 7 + 2 two-worker browser cases. It is covered by the integration full gate: the full gate on the integration tip `cabd2d979d4d` (`.scratch/gate/cabd2d979d4d.json`), plus direct runs after a test fix.
  - **Units:** 5923 passed, 1 skipped. Preflight: 2 passed.
  - **Browser parallel phase:** stopped at its first failure. 1182 passed, 1 failed, 3 interrupted and 128 not run. The exclusive phase did not start. ER1's fresh roots worked in every phase.
  - **The failure:** `rule-events.spec.ts:139` "S02 review-2 XF310…". Its final records read came back **409**, because it ran while the completed run's follow-up requests were still in flight. The test parsed the body without checking it. It is the same pattern `6d85b5a` fixed for S02-B34-RV02.
  - **Fix:** `c24f1ce` makes both reads in that test assert the response with its body, after `settled(page)`. Assertions are unchanged. The case then passed 6/6 (2 workers).
  - **Cases not run in the gate were run directly** on the same build with the fix:
    - every failed, interrupted and not-run parallel case, selected by `file:line` from the gate report: 149 passed (3 workers);
    - the exclusive `project-backup.spec.ts`: 5 passed (1 worker).
  - Full was not rerun.
  - The other unchecked records reads, about 66 sites in 30 specs, are follow-up TF1.

No deployment, remote push, original-source change or original-platform verification is claimed.

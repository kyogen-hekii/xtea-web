# GATE — quick and focused units select tests that read changed files by path

## Disposition

Integrated outside a batch (coordinator fix, 2026-11-05). It is gate tooling, not a `capabilities.json` item, so the ledger does not change.

- **Branch and worktree:** `task/gate-file-readers`, from main `abe460d2`, in worktree `gate-readers`. Implemented by the coordinator.
- **Independent reviewer:** `01a1a74c-f548-7447-9329-92940d7085e1` (Sol xhigh), 3 rounds. **ACCEPT** at `b61e56c3`, on the condition of a fresh full gate on the integration tip.
- **Integration:** squash `a514ecf1` on `integrate/fix1105`, together with the O07 plain-list part (`0daaec7c`); ff-only.

## Problem

Quick and focused gates chose units with Vitest's module import graph only. Tests that read a file by path were missed when only that file changed: static boundary scans, readers of `docs/inventory/*.json`, and tests whose shared fixture reads a `.xeaf` file. Earlier batches lost gate rounds to such tests (`dormant-attributes-boundary.test.ts`, `o01-evidence.test.ts`).

## What changed

- `tools/gate-file-readers.mjs` finds every non-browser module whose string literals name a changed file or a directory that contains it. It reuses the literal scanner of `tools/gate-browser-inputs.mjs` (`literalPaths`). Literals that are only dots and slashes after the query or fragment is cut are ignored.
- The readers join the changed files as `vitest related` roots, so tests that import a reader (for example a shared fixture) are selected too.
- Root and `*.config` modules count only when they name a changed file exactly, because the Vite root `./apps/web` would otherwise select the whole suite for every web change. When a config does name a changed file (for example `globalSetup: ['./tools/unit-temp-setup.mjs']`), every unit runs, because Vitest's graph does not follow config inputs.
- Playwright files and `tests/e2e/**` are excluded; browser selection is unchanged.
- A `docs` tier diff runs units too when a test reads a changed document. A very long related list falls back to the whole suite.
- The verdict records `fileReaders`. `docs/gate.md` ("Affected units and file readers") and `AGENTS.md` describe the tiers.

## Review findings (all fixed and confirmed)

- **RV-GATEREAD-1105-01:** only test files were scanned, so a fixture-only change (`tests/fixtures/legacy/data.ts` reading `department-data.xeaf`) selected none of its users. All non-browser modules are now scanned and passed to `related`.
- **RV-GATEREAD-1105-02:** excluding configs entirely dropped real inputs: a `globalSetup`-only change selected nothing. Configs now count for exact names and run the whole suite.

## Gate evidence

- **Quick at `b61e56c3`:** PASS (tooling 252 passed; no unit selected for the tooling-only diff).
- **Real-checkout selection tests** in `tools/gate-file-readers.test.mjs`: a new storage file selects the dormant boundary test; `capabilities.json` selects `o01-evidence`; `driver-record-reference.json` selects `application-record-execution`; the `.xeaf` selects `tests/fixtures/legacy/data.ts`; `tools/unit-temp-setup.mjs` selects `vite.config.ts`.
- **Integration full gate at `0daaec7cc289`** (gate tooling fix and O07 plain lists): FAIL in browser only (`../.orchestration/gate-archive/fix1105/0daaec7cc289.json`). Tooling, check, build and preflight passed, and units ran fresh: 7,727 passed, 4 skipped. The browser stage stopped at its first failure after 552 passed: `input-chooser.spec.ts:11` (owner, imported=true) failed in teardown with the harness error fixed by [E2E-provisional-16867b17](E2E-provisional-16867b17.md); 3 cases were interrupted and 866 did not run. Batch 1105a workers ran only single-file vitest during this gate.
- **Fix and the remaining browser cases at `b13b9c88`** (the harness fix on that tip; test support only): every case of the 119 spec files with any case not passed ran with 3 workers, 1,090 passed; `project-backup.spec.ts` ran alone, 5 passed (`../.orchestration/gate-archive/fix1105/b13b9c88-targeted-*.log`). The full gate was not rerun, following the rule for harness failures; main was fast-forwarded to `b13b9c88`.

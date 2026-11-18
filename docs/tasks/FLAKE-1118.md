# FLAKE-1118 — bound the XF390 browser journeys

## Scope and impact

Test-only timing repair from `a6153af4`; no product code, timeout increases, retries, gate or dependency/browser downloads. The task explicitly requests direct Playwright verification instead of a gate. Existing test timeouts and repository parallelism configuration are unchanged.

| Changed surface | Existing consumers/operations found by search | Exact evidence | Exclusions |
| --- | --- | --- | --- |
| Three long S23 XF390 Web/Modern/Legacy cases in `tests/e2e/input-dialog.spec.ts` | Header and both detail blocks; typed values and binding identity; nested prompt failure/cancel/accept; validation, mobile layout, reload, reply replay, caller checkpoint and PDF | All eight replacement binding cases; full spec alone and four-worker runs below | Original per-stage browser assertions are partitioned by binding, not removed |
| Spec-local `acceptInput390Stages` | Same real run/reply API and fixture rules; browser recovery after API advancement | Every advanced stage title and reply status asserted; each stage's original browser assertions run in a sibling case | `support/input390.ts` and shared fixtures unchanged |
| Other cases in `input-dialog.spec.ts` | XF290, ordinary InputDialog, nested/typed prompts, stage 0/5/15 commit/rollback/normal99, nested cancellation | Entire spec in every verification run | No implementation changes outside the three replaced cases and their new local helper |
| Large paging fixture setup in `header-read-count.spec.ts` | RV-02 browser paging/reload and both RV-05 RETURN_ROWS cases use 52 rows; all other `seed` callers use 3 | Entire 10-case spec alone and twice with four workers | Only large fixture setup changes; small/native cases retain the original API seed path; all UI assertions untouched |

Search: `prepareHeaderDetailInput` is consumed only by `input-dialog.spec.ts`; `seed` in `header-read-count.spec.ts` is spec-local. No shared helper or production surface changes.

## Measurement and design

All browser commands used the installed `node node_modules/@playwright/test/cli.js test`, `XTEA_E2E_PORT=4338`, `--retries=0 --forbid-only --trace=on --reporter=list,json`. Fresh `npm run build` supplied the normal production server. JSON, list logs and trace ZIPs remain under ignored `.orchestration/flake-1118/` in this checkout.

Baseline commands:

- Alone: `tests/e2e/input-dialog.spec.ts --grep 'S23 XF390 (Web|Modern|Legacy): typed' --workers=1`.
- Load: `tests/e2e/input-dialog.spec.ts tests/e2e/reference-editor.spec.ts tests/e2e/o01-generic-execution.spec.ts tests/e2e/header-read-count.spec.ts --grep 'S23 XF390 (Web|Modern|Legacy): typed|E08 XF390|O01 |RV-05 ' --workers=4`.
- Reports: `before-alone.json` (3 passed), `before-load.json` (12 passed, Web timeout reproduced).

| Original XF390 case | Alone | Four-worker load |
| --- | ---: | ---: |
| Web | 18.149 s | 31.770 s, timed out |
| Modern | 19.241 s | 27.912 s |
| Legacy | 11.859 s | 22.547 s |

### Trace findings

Loaded Web expired during the second detailed prompt sequence, **before PDF generation**. Trace API-span totals (overlapping spans are not additive): alone Web 56 clicks / 4.46 s, 33 settle polls / 3.01 s, 13 reloads / 1.51 s; loaded Web had already consumed 6.46 s in 32 clicks, 4.47 s in 20 polls, 2.51 s in eight reloads when it expired. Its longest completed action was only 1.43 s. Cumulative repeated UI work, not one stuck wait or PDF inspection, consumed the budget.

Split by binding: header (stages 0–4), first detail (5–14), second detail (15–24; absent in Legacy). Each independent case performs one complete nested failure/cancel/accept and validation/recovery journey. Stages outside that binding advance through normal API replies retaining fixture defaults; no fabricated run state or direct DB seeding. Each stage's original focus/disabled/hidden/padded/KANJI/TEXTAREA checks, pending DB snapshot and successful/rejected reply replay still run through the browser in a sibling case. Every replacement case completes the actual report and asserts all typed results, exact checkpoint effects/history/version counts, parent recovery/commit, unchanged source tables and real PDF header/reference/both rows.

Final loaded traces bound each replacement to 16–21 clicks, 5–6 reloads and 13–15 settle polls, versus the original Web/Modern 56/13/33. Synchronization helpers and their waits are unchanged.

The header variant newly checks effects spanning header and detail together: snapshot `ORDER BY rowid` sorts the INTEGER PRIMARY KEY header IDs (5100+) after detail IDs (1100+/2100+). Its expected order accounts for that without relaxing the exact table assertion. Initial split smoke exposed this expectation mismatch; corrected before acceptance runs.

### Other repaired near-timeout case

`header-read-count.spec.ts` RV-05 reached 30.0 s in today's supplied logs. Baseline load traces spend 15.72 / 11.99 s before browser navigation (108 POSTs including setup), out of 20.986 / 16.881 s total for `both=false/true`. The larger fixture now uses one normal XF000 API execution with explicit `instance.commit()` instead of 106 separate create-record requests. It asserts successful completion and the exact inserted count. Existing three-row setup and all browser assertions remain unchanged; no DB shortcut or timeout change. An initial seed smoke failed because the explicit commit was missing; the failure was diagnosed and fixed before the whole-spec acceptance runs.

## Verification

Full changed spec verification (no skips, retries, flaky or unexpected results):

| Run/report under `.orchestration/flake-1118/` | Command scope | Result |
| --- | --- | --- |
| `after-alone.json` | Entire `input-dialog.spec.ts --workers=1` | 50 passed, 267.99 s |
| `header-after-alone.json` | Entire `header-read-count.spec.ts --workers=1` | 10 passed, 35.86 s |
| `final-load-1.json` | Both entire changed specs, `--workers=4 --fully-parallel` | 60 passed, 133.05 s |
| `final-load-2.json` | Both entire changed specs, `--workers=4 --fully-parallel` | 60 passed, 129.62 s |

`--fully-parallel` is an invocation-only load probe so these two files really supply four concurrent browser workers; it does not change normal serial-within-file gate execution. The original failure was separately reproduced using normal four-file/four-worker scheduling. Earlier intermediate whole-input-spec four-worker reports `after-load-1.json` and `after-load-2.json` also passed all 50 cases; maximum replacement duration was 17.443 s.

| Replacement case | Alone | Final four-worker run 1 | Final four-worker run 2 |
| --- | ---: | ---: | ---: |
| XF390 Web header | 5.853 s | 11.114 s | 12.083 s |
| XF390 Web first detail | 6.810 s | 13.454 s | 12.978 s |
| XF390 Web second detail | 7.175 s | 12.535 s | 14.337 s |
| XF390 Modern header | 5.996 s | 11.217 s | 10.765 s |
| XF390 Modern first detail | 7.269 s | 13.038 s | 14.113 s |
| XF390 Modern second detail | 8.045 s | 14.214 s | 13.822 s |
| XF390 Legacy header | 5.705 s | 10.281 s | 13.810 s |
| XF390 Legacy first detail | 7.591 s | 12.741 s | 14.867 s |

| Large-data case | Before four-worker load | After alone | After four-worker run 1 | After four-worker run 2 |
| --- | ---: | ---: | ---: | ---: |
| RV-02 browser paging/reload | Not measured | 3.530 s | 8.183 s | 6.342 s |
| RV-05 RETURN_ROWS both=false | 20.986 s | 2.411 s | 7.881 s | 5.360 s |
| RV-05 RETURN_ROWS both=true | 16.881 s | 3.736 s | 9.358 s | 6.299 s |

Static checks: `tsc --noEmit` passed from the filesystem-canonical checkout path; `vp check` passed (0 errors, 10 warnings in untouched files); `node tools/check-e2e-sync.mjs` and `git diff --check` passed. Logs: `tsc-canonical.log`, `vp-check.log`. The first typecheck invocation used the harness's lower-cased cwd and failed TS1261 against the canonical Windows workspace links (`C:/users/.../documents/.../09_captures` versus `C:/Users/.../Documents/.../09_Captures`); after diagnosing that environmental path mismatch, one corrected invocation with `cwd=realpathSync.native('.')` passed without source/config changes. No independent review or gate claimed.

## Other slow cases in today's supplied logs

Scanned the specified archive and integration glob, retaining logs modified on **2026-11-18 local time** (not UTC, which would incorrectly exclude the morning runs). Sources: archive `1111b-e2e-{298be7e8,42f42ae7,983756b3}.log` and their backup logs; integration `298be7e8ceef`, `42f42ae7dbf5`, `55345e8fd8dd`, `983756b3e3c7`, `af75735eae4f` `*.e2e-parallel.log`. Earlier-day logs were inspected by search but excluded from today's table. Every observed duration >=25 s is listed below; identical duration observations are collapsed. Original target Web was 31.7 / 32.6 s in these logs; Modern's historical 32.3 s failure is in an October 29 log, not today's subset.

In the table, XF390 checklist suffix means “header/detail/reference/output choices restore without replay across shared checkpoints”; XF290 checklist suffix means “BR/AR/child selections survive reload and shared checkpoints”.

| Other case | Observed durations (s) | Disposition |
| --- | --- | --- |
| `check-list.spec.ts`: XF110 common owner checklist before/after atomic writes restores choices, CHECK draft and saves once | 25.0 | Follow-up; no change |
| `check-list.spec.ts`: XF290 Web single ordinary common failure at AR() | 28.2 | Follow-up; no change |
| `check-list.spec.ts`: XF290 Web single rollback common finish | 26.3 | Follow-up; no change |
| `check-list.spec.ts`: XF390 imported compound check common finish | 26.5, 28.9 | Existing 60 s timeout; not the failing 30 s pattern |
| `check-list.spec.ts`: XF390 imported compound checkpoint common failure L:AR() | 25.2 | Existing 60 s timeout |
| `check-list.spec.ts`: XF390 imported compound ordinary common cancel L:child | 25.3 | Existing 60 s timeout |
| `check-list.spec.ts`: XF390 imported compound ordinary common failure caller | 27.3, 31.2, 35.1, 37.5 | Existing 60 s timeout |
| `check-list.spec.ts`: XF390 imported compound ordinary common failure N:AR() | 26.8, 29.8, 35.7 | Existing 60 s timeout |
| `check-list.spec.ts`: XF390 imported compound ordinary common finish | 29.4, 32.8, 34.1 | Existing 60 s timeout |
| `check-list.spec.ts`: XF390 imported compound ordinary direct finish | 27.4, 28.0, 32.9 | Existing 60 s timeout |
| `check-list.spec.ts`: XF390 imported compound ordinary direct native L:BR | 33.2, 35.7, 37.6 | Existing 60 s timeout |
| `check-list.spec.ts`: XF390 imported compound rollback common finish | 27.9, 28.4, 36.9 | Existing 60 s timeout |
| `check-list.spec.ts`: XF390 Web single check common finish | 26.3, 28.8 | Existing 60 s timeout |
| `check-list.spec.ts`: XF390 Web single ordinary common failure caller | 30.0, 31.2, 33.1 | Existing 60 s timeout |
| `check-list.spec.ts`: XF390 Web single ordinary common failure N:AR() | 27.1, 31.8, 32.0 | Existing 60 s timeout |
| `check-list.spec.ts`: XF390 Web single ordinary common finish | 28.8, 30.1, 37.9 | Existing 60 s timeout |
| `check-list.spec.ts`: XF390 Web single ordinary direct finish | 27.4, 27.8, 34.3 | Existing 60 s timeout |
| `check-list.spec.ts`: XF390 Web single ordinary direct native L:BR | 27.0, 28.2, 38.8 | Existing 60 s timeout |
| `check-list.spec.ts`: XF390 Web single rollback common finish | 28.9, 29.6, 29.7 | Existing 60 s timeout |
| `filter-history.spec.ts`: R26 authenticated owner and two users isolate history across functions/projects/process restart; revocation and forged IDs cannot cross it | 35.5, 39.4, 41.3, 52.2 | Existing 150 s timeout; not the failing 30 s pattern |
| `header-read-count.spec.ts`: RV-05 RETURN_ROWS both=true | 30.0 | Fixed here; final loaded runs 9.358 / 6.299 s |
| `input-dialog.spec.ts`: XF290 InputDialog ImportedDate all native BR/AR phases/typed prompts/recovery/PDF | 25.2 | Follow-up; preserved per task's requirement to keep other InputDialog cases' behavior |
| `input-dialog.spec.ts`: XF290 InputDialog Web all native BR/AR phases/typed prompts/recovery/PDF | 26.8, 27.3 | Same exclusion; no timeout changes |

Additional measurement (not in the supplied today's >=25 s inventory): baseline load probe `reference-editor.spec.ts` E08 XF390 web/modern took 32.536 / 26.788 s and passed. This editor-focused journey is left as a separate follow-up rather than expanding this repair into editor interaction coverage.

## Review round 1 follow-up (`00f1f91a`)

| Changed surface | Affected consumer / operation | Acceptance evidence | Exclusions |
| --- | --- | --- | --- |
| RV-FLAKE-1118-1111A-01: ordinary reply API, multiple nested prompt failure/recovery cycles | XF390 Web, Modern and Legacy in one real run per design. Two or three distinguishable nested GET results stay in the Map after later failures; only SQL after the last rollback reaches the child commit. | Three `one run retains earlier selections` cases verify the retained drafts, diagnostics, exact child and parent effects, audit/history and versions, and all typed stage results. | No synthetic state; the split UI cases still verify browser reload/replay and real PDF. |
| RV-FLAKE-1118-1111A-02: next block after browser reply | Header → detail 1 on all designs; detail 1 → detail 2 on Web and Modern | Earlier segment asserts next dialog visible and `Report code` focused before any API advancement or reload. | No focus assertion moved into the setup path. |
| XF290 InputDialog at its unchanged 30 s timeout | Web, ImportedDate and Preview; BR exception, BR/AR reference phases, chained typed results, held recovery, parent/preview close and report PDF | Split at `AR(party)`. Each phase still takes the full browser validation, prompt cancel and nested accept, reload and replay path in a sibling. Unfocused phases advance via the real PUT/GET (including the BR exception); both non-preview journeys check all five chosen results, and the late journey retains the original checkpoint/PDF and held-restore assertions. The earlier browser reply asserts next-dialog autofocus. | Existing XF290 prompt checkpoint/decline and cancellation cases are unchanged; preserved by whole-spec runs. |
| Duplicate checklist keyboard wait | XF110/XF310 common owner; XF290 and XF390 report checklists, including every parameterized row in the slow-case inventory | One settled targeted Space per selection instead of focus+settle then press+settle. Focus, selected rows, all reloads, API rejection/replay and checkpoint assertions remain. Entire `check-list.spec.ts` runs. | Unrelated checklist keyboard callers unchanged. |

Actual limits checked: XF110 and XF290 checklists and XF290 InputDialog use 30 s; XF390 checklist variants already use 60 s; filter-history R26 already uses 150 s. Filter-history's 52.2 s peak leaves 97.8 s of headroom. Its single test ties together the same principals' live history and persistence across restart and revocation, so it was left intact rather than duplicating its four-context/two-project setup for a case far from timing out.

### Round 1 verification and timings

Ran full `tests/e2e/input-dialog.spec.ts` (56 cases) and `tests/e2e/check-list.spec.ts` (58 cases), with the same installed CLI, port, trace/JSON settings and zero retries as above. `r1-final-1.json`: **114/114 passed** with `--workers=1` (828.29 s); `r1-final-4a.json` and `r1-final-4b.json`: **114/114 passed each** with `--workers=4 --fully-parallel` (497.99 s and 408.08 s). All have zero skipped, flaky or unexpected results. `tsc --noEmit` (canonical cwd), `vp check` (0 errors, 10 warnings in untouched files), synchronization checker and `git diff --check` passed. Raw artifacts under `.orchestration/flake-1118/`; no gate or repeat independent review claimed here.

| XF390 replacement case | Alone (s) | Load 1 (s) | Load 2 (s) |
| --- | ---: | ---: | ---: |
| Web header | 6.914 | 16.287 | 14.748 |
| Web first detail | 7.874 | 16.607 | 14.135 |
| Web second detail | 8.524 | 15.535 | 14.591 |
| Modern header | 6.249 | 11.879 | 12.501 |
| Modern first detail | 7.724 | 19.562 | 15.660 |
| Modern second detail | 8.165 | 17.475 | 12.439 |
| Legacy header | 6.766 | 15.206 | 10.780 |
| Legacy first detail | 7.953 | 15.734 | 12.640 |
| Web repeated rollback | 3.270 | 9.601 | 7.416 |
| Modern repeated rollback | 3.426 | 9.092 | 6.312 |
| Legacy repeated rollback | 2.571 | 6.919 | 5.310 |

Before the original split, the equivalent combined XF390 journeys took 31.770 s (Web timeout), 27.912 s (Modern) and 22.547 s (Legacy) under load. Before the review fixes, the split timings are in the earlier replacement table; the repeated-rollback case did not exist. The historical runs use different load shapes; these observations are not a controlled benchmark.

| XF290 InputDialog variant | Unsplit load (s) | Split alone (s) | Split load 1 (s) | Split load 2 (s) |
| --- | ---: | ---: | ---: | ---: |
| Web read/reference | 21.709 | 9.402 | 17.247 | 14.394 |
| Web after-read/checkpoint | 21.709 | 7.114 | 14.101 | 12.441 |
| ImportedDate read/reference | 20.261 | 9.102 | 16.054 | 15.832 |
| ImportedDate after-read/checkpoint | 20.261 | 7.230 | 13.250 | 11.017 |
| Preview read/reference | 19.053 | 9.252 | 16.450 | 12.853 |
| Preview after-read/checkpoint | 19.053 | 6.909 | 12.762 | 9.745 |

Baseline report `r1-checklist-before.json` ran selected XF290 InputDialog, checklist, reference-editor and O01 cases concurrently with `--workers=4`. In its XF110 trace, nine `focusOn` calls took 2.173 s total, including their redundant settles. The checklist repair removes that settle per selection while keeping the keyboard action and focus assertion. Per-inventory checklist times below are before (today's archive peak, not matched load) and after (the three whole-spec runs):

| Inventory checklist case | Archive peak (s) | Alone (s) | Load 1 (s) | Load 2 (s) |
| --- | ---: | ---: | ---: | ---: |
| XF110 common owner | 25.0 | 8.635 | 15.638 | 16.107 |
| XF290 Web ordinary common failure AR() | 28.2 | 6.002 | 13.486 | 9.835 |
| XF290 Web rollback common finish | 26.3 | 6.697 | 11.708 | 14.276 |
| XF390 imported check common finish | 28.9 | 16.254 | 23.746 | 23.134 |
| XF390 imported checkpoint common failure L:AR() | 25.2 | 12.992 | 26.421 | 26.817 |
| XF390 imported ordinary common cancel L:child | 25.3 | 11.042 | 24.675 | 17.679 |
| XF390 imported ordinary common failure caller | 37.5 | 16.355 | 27.337 | 23.589 |
| XF390 imported ordinary common failure N:AR() | 35.7 | 17.795 | 28.499 | 24.613 |
| XF390 imported ordinary common finish | 34.1 | 15.999 | 33.505 | 35.844 |
| XF390 imported ordinary direct finish | 32.9 | 14.993 | 32.733 | 27.854 |
| XF390 imported ordinary direct native L:BR | 37.6 | 15.008 | 25.174 | 29.229 |
| XF390 imported rollback common finish | 36.9 | 15.851 | 37.208 | 26.529 |
| XF390 Web check common finish | 28.8 | 15.390 | 27.516 | 25.659 |
| XF390 Web ordinary common failure caller | 33.1 | 15.642 | 34.130 | 23.586 |
| XF390 Web ordinary common failure N:AR() | 32.0 | 16.487 | 29.339 | 26.013 |
| XF390 Web ordinary common finish | 37.9 | 16.941 | 29.327 | 35.215 |
| XF390 Web ordinary direct finish | 34.3 | 16.006 | 30.013 | 29.032 |
| XF390 Web ordinary direct native L:BR | 38.8 | 14.660 | 25.814 | 25.645 |
| XF390 Web rollback common finish | 29.7 | 16.098 | 26.187 | 31.476 |

The targeted baseline probe measured XF110 common owner at 18.607 s and the XF290 Web failure/rollback journeys at 9.448 / 15.426 s. In final runs all XF290 checklist variants stayed below 20.33 s of 30 s, and all XF390 checklist variants below 37.21 s of 60 s. Several individual times vary upward under the different load, so the evidence is the removed duplicate wait and observed headroom, not a claim of universal speedup. No further split to the 60 s checklist cases or 150 s filter-history case was needed. Full integration acceptance remains the coordinator's responsibility.

## Review round 2 follow-up (`06274e26`)

| Finding / change | Affected operations | Evidence |
| --- | --- | --- |
| RV-FLAKE-1118-1111A-03: check the same run through commit | XF290 Web and ImportedDate first-half browser replies and identical reply replays now feed the child and parent assertions; both halves share exact rows, audit/history and version checks. The Preview run checks no output and an unchanged baseline snapshot. | All six XF290 InputDialog cases in all three whole-spec runs. |
| RV-FLAKE-1118-1111A-04: preserve existing focus through settlement | For XF110/XF310 `Nested evaluator choices`, XF390 `L:child` and XF290 `child`, focus Alpha, settle, then send Space to the currently focused element without refocusing. Keep the focus and selection assertions. | Whole checklist spec; all other stages keep the targeted key send. `support/settle.ts` and its other consumers are unchanged. |

### Round 2 verification and timings

Both full specs (`input-dialog.spec.ts`, 56 cases; `check-list.spec.ts`, 58 cases) passed **114/114** in each run, with no skips, retries, flaky or unexpected results. Same CLI, port and capture settings as round 1. `r2-final-1.json`: `--workers=1`, 663.22 s; `r2-final-4a.json` and `r2-final-4b.json`: `--workers=4 --fully-parallel`, 364.26 s and 307.26 s. Logs, JSON and traces remain in `.orchestration/flake-1118/`. `tsc --noEmit` from canonical cwd, `vp check` (0 errors, 10 warnings in untouched files), E2E synchronization check and `git diff --check` passed. No product, gate, timeout or retry changes.

| Case or group (maximum for groups) | Actual timeout (s) | Before load 1 / 2 (s) | After alone (s) | After load 1 / 2 (s) |
| --- | ---: | ---: | ---: | ---: |
| XF290 InputDialog Web read/reference | 30 | 17.247 / 14.394 | 7.056 | 16.563 / 12.394 |
| XF290 InputDialog Web after-read/checkpoint | 30 | 14.101 / 12.441 | 5.789 | 12.263 / 12.356 |
| XF290 InputDialog ImportedDate read/reference | 30 | 16.054 / 15.832 | 7.656 | 13.318 / 11.623 |
| XF290 InputDialog ImportedDate after-read/checkpoint | 30 | 13.250 / 11.017 | 5.866 | 10.603 / 9.327 |
| XF290 InputDialog Preview read/reference | 30 | 16.450 / 12.853 | 7.154 | 11.697 / 15.111 |
| XF290 InputDialog Preview after-read/checkpoint | 30 | 12.762 / 9.745 | 5.259 | 8.591 / 9.694 |
| XF110 common owner checklist | 30 | 15.638 / 16.107 | 7.513 | 14.808 / 11.402 |
| XF310 common owner checklist | 30 | 16.991 / 14.103 | 7.342 | 14.050 / 12.778 |
| XF290 checklist matrix | 30 | 20.328 / 14.276 | 5.382 | 11.795 / 9.854 |
| XF390 checklist matrix | 60 | 37.208 / 35.844 | 15.339 | 29.536 / 27.842 |
| All cases with a 30 s timeout | 30 | 23.217 / 16.489 | 9.363 | 16.563 / 15.111 |

Before is round 1's four-worker reports. Machine load varied, so these timings establish the headroom observed in each run, not an isolated speedup. Every case finished within its configured timeout.

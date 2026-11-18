# FLAKE-O01 — bound the O01 browser journeys

Test-only from `aff46414`. Preserve all O01 criteria and assertions, including state continuity, post-failure invariants, real output before/after restore and restored numbering. Keep the 30 s limit, no retries or skips, no production/config changes.

## Change → consumer → test impact

| Changed surface | Existing consumers/operations | Exact selected evidence | Exclusions |
| --- | --- | --- | --- |
| Split composed workshop/expedition cases into persisted serial phases | UI Editor save/reload/apply, numbered register, XF110 cancel/restart and rollback, XF310 discard/CHECK/conflict/commit, outputs and backup; historical O01 journey selector | Both complete `o01-generic-execution.spec.ts` suites under the unchanged journey title (all child cases); also run unchanged calendar, loans and design-only cases | No production controls or shared helpers/fixtures change. |
| Bound Modeler/Editor/runtime setup and restore cases | Both G08.1 suites use exact-name API lookup to reopen the persisted project and settle startup before asserting launcher identity. Native Modeler save, Editor save/apply, group and stock registration, archive verification and restored output/numbering are separate. The common-start probes also call the local runtime helper. | All of `o01-model-journeys.spec.ts` (19 A, 11 B and four common-start probes) | Read-only catalog lookup replaces setup navigation, not a catalog-search criterion. A/B's actual definition and business-data workflows remain UI coverage. Neither `observeBusiness` nor shared runtime/settle/backup helpers change. |
| Keep O01 evidence descriptions aligned with case boundaries | `docs/inventory/o01-evidence.json`; exact scope/selector and immutable acceptance denominator checked by its sole unit reader | `packages/model/src/o01-evidence.test.ts` plus the whole `o01-*` browser set | Historical reports remain historical. No capability promotion or owner regression changes. |

Searched the two O01 files and their shared imports (`o01-applications`, `o01-authored`, `o01-observe`, settle, records/snapshot), the composed journey title, G08.1 suite selectors, and `o01-evidence.json` consumers. Existing header/detail, batch, output and backup controls are exercised by the retained O01 cases, not changed here. The catalog-wide `project-backup.spec.ts` is not run concurrently with these tests.

## Initial split: four-worker timings (before review fixes)

Fresh `npm run build`; before and both after probes used `node node_modules/@playwright/test/cli.js test o01-generic-execution.spec.ts o01-model-journeys.spec.ts header-detail.spec.ts --workers=4 --retries=0 --forbid-only --max-failures=1 --reporter=list,json`. `header-detail` adds a fourth concurrent worker without changing serial scheduling. This scoped load did not reproduce integration gate `47b5a0a4040c`'s 30 s authored workshop timeout. A previous broad run (`gate-archive/1111b-e2e-c49b20ca.log`) also failed during B's groups/stock **setup**, waiting on launcher identity; the helper now settles startup before asserting identity.

† = duration of the original unsplit parent case, not a timing estimate of an individual phase. Times are elapsed seconds per case, not suite totals.

| Case | Before (s) | After A (s) | After B (s) |
| --- | ---: | ---: | ---: |
| Generic · calendar shared edit/validate/save/reload/apply/execute | 11.243 | 7.603 | 8.241 |
| Generic · loans shared edit/validate/save/reload/apply/execute | 12.149 | 8.625 | 9.174 |
| Generic · design-only | 1.791 | 1.407 | 1.351 |
| Workshop · definition edit/save/reload/apply | 19.355† | 3.166 | 3.167 |
| Workshop · numbered registration and API seed | 19.355† | 1.978 | 2.401 |
| Workshop · XF110 rollback/CHECK/cancel/restart/commit | 19.355† | 3.547 | 3.867 |
| Workshop · XF310 discard/reject/CHECK/conflict/reload/commit | 19.355† | 3.429 | 3.817 |
| Workshop · real PDF/XLSX from committed header | 19.355† | 2.132 | 2.076 |
| Workshop · backup/restore/reload equality | 19.355† | 2.339 | 2.704 |
| Workshop · restored PDF/XLSX and next number | 19.355† | 2.436 | 2.847 |
| Expedition · definition edit/save/reload/apply | 16.509† | 2.620 | 2.918 |
| Expedition · numbered registration and API seed | 16.509† | 1.515 | 1.640 |
| Expedition · XF110 rollback/CHECK/cancel/restart/commit | 16.509† | 2.869 | 3.002 |
| Expedition · XF310 discard/reject/CHECK/conflict/reload/commit | 16.509† | 2.838 | 3.326 |
| Expedition · real PDF/XLSX from committed header | 16.509† | 1.650 | 1.937 |
| Expedition · backup/restore/reload equality | 16.509† | 2.119 | 2.475 |
| Expedition · restored PDF/XLSX and next number | 16.509† | 2.034 | 2.191 |
| A · empty project and six SQL domains | 5.608 | 4.592 | 4.793 |
| A · Orders table | 3.835 | 3.020 | 2.970 |
| A · Lines table | 7.070 | 4.510 | 5.687 |
| A · Sequence control table | 6.369 | 4.111 | 4.324 |
| A · compound FAMILY/domain propagation and control schema | 3.818 | 3.321 | 3.467 |
| A · E02 preview/convert and numbering definition | 3.317 | 2.368 | 2.858 |
| A · author records functions/settings | 3.476 | 2.713 | 3.137 |
| A · author search functions/settings | 3.222 | 2.634 | 2.908 |
| A · author updates functions/settings | 3.520 | 2.582 | 3.020 |
| A · author reports functions/settings | 3.552 | 2.930 | 3.683 |
| A · reload all screens/settings and apply | 3.419 | 2.536 | 2.696 |
| A · control and numbered registration | 3.189 | 2.506 | 2.694 |
| A · three child lines | 4.155 | 3.001 | 3.234 |
| A · search and child return | 2.986 | 2.468 | 2.604 |
| A · XF110 selected update | 2.389 | 1.987 | 2.187 |
| A · XF310 CHECK and save | 2.442 | 2.019 | 2.449 |
| A · PDF/XLSX before backup | 2.521 | 2.448 | 2.600 |
| A · backup/new-directory restore equality | 5.117† | 2.571 | 2.607 |
| A · restored PDF/XLSX and A08 | 5.117† | 2.620 | 2.571 |
| B · native import and Modeler edit/save | 7.291† | 3.699 | 3.498 |
| B · Editor search/group screen edit/save/reload/apply | 7.291† | 4.337 | 4.211 |
| B · control/numbered and header/line registration | 5.955 | 4.717 | 5.067 |
| B · search and child return | 6.216 | 3.199 | 3.237 |
| B · XF310 CHECK/save/reload | 3.816 | 3.419 | 3.079 |
| B · UI group registration | 7.894† | 2.837 | 3.003 |
| B · UI stock registration | 7.894† | 3.550 | 4.241 |
| B · XF110 selected update | 2.855 | 2.514 | 2.458 |
| B · PDF/XLSX before backup | 3.438 | 2.482 | 2.910 |
| B · backup/new-directory restore equality | 6.941† | 3.094 | 3.414 |
| B · restored PDF/XLSX and P1 | 6.941† | 3.103 | 3.540 |
| Start policy · first HTTP failure | 2.203 | 1.738 | 1.766 |
| Start policy · first execution failure | 2.168 | 1.945 | 2.143 |
| Start policy · first transport failure | 2.421 | 1.829 | 1.945 |
| Start policy · automatic and explicit starts | 3.312 | 2.368 | 2.886 |

## Initial split verification

| Report | Selection | Result |
| --- | --- | --- |
| `before.json` | Baseline `aff46414`, both specs + header/detail, four actual workers | 38/38 (35 O01), 83.835 s |
| `after-4a.json` | `812b4576`, both specs + header/detail, four actual workers | 54/54 (51 O01), 59.636 s |
| `after-4b.json` | Same, second fresh run | 54/54 (51 O01), 65.155 s |
| `after-2.json` | Entire `o01-.*\.spec\.ts$` set, two actual workers | 51/51, 85.466 s |

Direct runs each used a fresh port/data root. The execution reports contain one successful attempt per case, no retries, skips, unexpected results or report errors; selections match across after runs (apart from the intentional header/detail load companion). Reports/logs are in `.scratch/flake-o01/`, copied to the worktree root's `.orchestration/flake-o01/`. `npm run check` passed (`tsc --noEmit`, `vp check` with 0 errors/10 warnings in untouched files, browser sync check). `git diff --check`, O01 inventory unit (5/5) and read-only observer check (1/1) passed.

Focused gate verdict: `.scratch/gate/812b45769a94.focused.json`. Tooling/check/build/preflight and all 51 selected browser cases passed. The overall verdict is **FAIL**: the unmodified `packages/storage/src/application-o09-producer.test.ts:303` fork-tree timeout test exited before worker readiness, reporting comparison-reader timeout and unconfirmed Windows process-tree cleanup (stop command exit 255); all other selected unit cases passed or failed as expected. Not retried or changed in this test-only O01 task. No integration verdict is claimed for the initial split.

## Review round 1 follow-up

| Finding / change | Direct consumers | Evidence selection |
| --- | --- | --- |
| RV-FLAKE-O01-1111A-01: replace generic serial failure propagation with default ordered execution | Both generic Workshop/Expedition suites. Later tests verify committed application/header/detail; restored cases use UUIDs and exact pre-backup baseline from a run-root test artifact (restore preserves project name). No mutable worker state. | All sections of `o01-generic-execution.spec.ts`; temporary Workshop PDF failure injection verifies backup/restore and numbering still pass after failures. |
| RV-02: report from the same runner right after XF310 save | The existing XF310→XF000→XF290/XF100 transition for both generic variants; same real report reader reused by restored output. | Both `XF310 … commit and same-runner PDF/XLSX` cases and both restored report cases; full generic spec. |
| RV-03: one save after unsaved Modeler-to-Editor handoff | Native B's TravelDates field/SK, search and group screens, reload/apply, later data and restore checks. | Full `o01-model-journeys.spec.ts`, including native B's `UI native import → unsaved Modeler field/key edits → Editor edits → one save`. |
| O09 producer fork-tree startup race | `application-o09-producer.test.ts` timeout/cancel cases, their fixed nested vp/Vitest and live SQLite writer fixture, helper's fail-closed reader stop and publication. No runtime or fixture changes. | Filtered timeout case alone plus full producer file with six O09 companion files under `--maxWorkers=4` three times. An exploratory run with `o09-reader-process.test.ts` also passed the producer file; its own two startup failures are listed below. |

Only the producer test virtualizes the existing 20 s reader timer: the callback is held until the atomic readiness file and active PID checks prove both SQLite writers are live. The mock is restored on spawn; other reader/cleanup timers and the outer test limit stay real and unchanged. The startup handshake is bounded independently so failure still reaches the awaited cleanup. The test awaits publication and reader cleanup, then checks direct-child reaping, all known PIDs dead, both write locks available, no uncommitted rows, and no passing publication/retained lock.

### Round 1 verification

Direct Playwright and Vitest only; no gate was run for this follow-up. Reports under `.scratch/flake-o01/`, archived to the worktree root's `.orchestration/flake-o01/`:

| Reports | Result |
| --- | --- |
| `r1-final-4a.json`, `r1-final-4b.json` | Both full O01 specs (`17 + 34`) and 3 `header-detail` companions: **54/54 twice** with four actual workers, 80.028 s / 77.489 s overall. No skips, retries or unexpected results. |
| `r1-final-2.json` | Whole `o01-*` set: **51/51** with two actual workers, 109.817 s. No skips, retries or unexpected results. |
| `r1-mutation.json` | Workshop only, deliberate wrong PDF-text expectations in original and restored output, command-wide fail-fast off. Both assertions failed as intended, while UI backup/restore and separate restored numbering passed (5 passed, 2 intentional failures, zero skipped). Mutation removed before final runs. |
| `r1-producer-alone.json` | Targeted timeout case **1/1**, 10.075 s; other 13 not selected by title filter. |
| `r1-producer-final-load-{1,2,3}.json` | `--maxWorkers=4`: producer **14/14** each; 7 files, **396 passed + 76 expected failures** each. Timeout case took 12.882 / 12.097 / 11.523 s. Saved `*-tree.json` confirms both variants cleaned up on every run. |

In four-worker runs 1/2, Workshop XF310 including same-runner PDF/XLSX took 6.310 / 6.292 s, Expedition 5.738 / 4.649 s, and native B's combined unsaved Modeler/Editor case 4.975 / 5.678 s.

The six producer load companions were `o09-comparison.test.ts` and `application-o09-{api-core,numeric-contracts,native-record,native-owners,automatic-owner-endings}.test.ts`. In the broader exploratory `r1-producer-load-1.json`, the producer also passed **14/14** (timeout case 24.074 s); two unchanged `o09-reader-process.test.ts` silent-survivor cases failed their 500 ms stop-command preflight under concurrent browser/unit load. That file was left unchanged and not retried; the final four-worker selection retained the other six O09 files for load. `npm run check` passed (`tsc`, `vp check`: zero errors and ten existing warnings, browser sync), as did `git diff --check` and the O01 inventory unit (5/5).

## Review round 2 follow-up: remaining RV-01 (Modeler A/B)

| Change | Consumer / risk | Direct evidence |
| --- | --- | --- |
| Use ordered default groups rather than serial failure/skip semantics | A and B each retain their UI-created project; the report and backup tests independently confirm the active definition, saved header/detail and selected values. A and B can still overlap. | Full `o01-model-journeys.spec.ts` (20 A, 12 B and 4 unchanged policy cases), twice with four workers; temporary failed PDF checks on both variants. |
| Persist separate run-local archive handoffs and split repeated outputs from numbering | A/B backup and distinct-UUID restore, exact application/business/audit/version baseline and source untouched. Repeated outputs and next `A08`/`P1` start from separately verified restore state; no mutable worker state. | Full model spec and mutation proof for both numbering cases after failed original and restored PDF checks. No shared browser helper, runtime or Generic changes. |
| Align inventory descriptions, keeping suite selectors and acceptance claims | `packages/model/src/o01-evidence.test.ts` direct reader | Full O01 browser set with two workers and inventory unit. |

Direct verification at `c26e3d4d`; no gate run. Reports are in `.scratch/flake-o01/`, copied to the worktree root's `.orchestration/flake-o01/`.

| Report | Result |
| --- | --- |
| `r2-4a.json`, `r2-4b.json` | Model spec **36/36 twice** with four actual workers, 53.099 s / 62.899 s total. Slowest cases 5.123 s / 6.056 s. |
| `r2-2.json` | Entire `o01-*` set **53/53** (36 Modeler + 17 Generic) with two actual workers, 105.758 s. |
| `r2-mutation.json` | A and B only, no command-wide fail-fast. Wrong original and restored PDF text assertions produced exactly four intentional failures; each variant's UI restore and independent `A08`/`P1` case passed (28 passed, 4 failed, 0 skipped). The mutation was removed before final runs. |

Final browser reports have no skips, retries, unexpected results or report errors. `tsc --noEmit`, `vp check` (zero errors, ten existing warnings), browser sync, `git diff --check` and the O01 inventory unit (5/5) passed. The initial smoke exposed the native fixture's fixed-width `P9` key padding in the new read-only prerequisite assertion; the final assertion checks the committed `CHAR(8)` value.

## Criteria kept

| Before | Retained evidence |
| --- | --- |
| Calendar/loans with invalid ID, cancelled apply, stale definition and record writes, rejected/cancelled register, rejected input reload, UI create/update, native alias/source, default-deny host outcome | Existing generic pair unchanged. |
| Composed Workshop/Expedition are structurally different; UI definition name edit/save/reload/apply; UI allocates and shows `P9` | Each composed suite runs `UI definition name edit, save, reload and apply` and `UI numbered registration and API seed for update modules` on the same project. The control row still uses `/records`; the initial header/detail rows now join the existing XF000 batch for groups and stock. The seed must complete and header, line and decimal cost are read back. |
| Generic XF110 Alpha filter selects exactly two; rejection, AU selected-set conflict, CHECK, cancel and restart, successful update, chosen and excluded counts | `XF110 rejection, selected-set conflict, CHECK, cancel/restart and commit`; user-visible rejection/conflict/CHECK, immediate full snapshots at each failure/check/cancel before continuing the same UI session, then successful restart/update, ID1 = 11 and excluded ID3 = 3. |
| Generic XF310 discard, late rejection, CHECK, conflicting concurrent child write, latest reload and successful write | The XF310 case keeps the original assertions together, including immediate full snapshots with the post-concurrent-commit baseline, latest child label and final child readback. It then launches the report caller on the same runner. |
| Generic XF000→XF290/XF100, real output contains committed header, backup validation, different ID, reload/equality, repeated real outputs, independent next `P1`, original untouched | Same-runner output follows the XF310 save. Later ordered cases assert the saved values before backup, validate and check the restored UUID/data on reload, repeat real output, then independently check the next `P1`. Both output calls read actual XLSX worksheet/PDF text; Escape closes the child before the caller exposes the PDF. Both projects are compared to the original application and full business/audit/version baseline; next `P1` leaves the original unchanged. |
| A: UI-authored six SQL domains/13 aliased fields/tables/compound keys, FAMILY, domain propagation, E02 conversion and numbering, nine screens/settings and reload/apply; B: native import, source tree, required field/SK, list filter, group screen and apply | A's design/Editor tests unchanged except how they reopen the project. B navigates to Editor with its Modeler draft still dirty and the server state unchanged, edits the Editor definitions and saves both together. The test checks the original native tree, required `TravelDates` field, SK and screen definitions. The next phase reloads and applies the saved revision. |
| A/B UI control, numbered and related row registration, search miss/hit and child return; native group/stock registration; selected XF110, unaffected excluded row, XF310 CHECK/save and B reload | Existing G08.1 registration/search/update cases; B's new group-screen and stock-row phases still register every original group/row in the UI. A/B verify exact XF110 quantities and unchanged excluded row, XF310 unchanged CHECK snapshot and saved header/line; B checks recovered header/line after reload. |
| A/B PDF/XLSX inspection before and after backup, read-only invariance, different directory, exact application/data/audit/version state, restored quantities, design/alias/key observations, next A08/P1, unchanged original | Both preserve the pre-backup output case. Backup/restore still uses downloaded bytes, UI validation and confirmation, distinct UUID, reload equality and quantity/design checks. Two separate tests reopen the committed restore and compare it against the original pre-backup snapshot: one reads the repeated PDF/XLSX (including page count and numbered cell) and checks invariance; the other registers A08/P1 and checks the original is unchanged. |
| Common-start fails closed/no duplicate; design-only stays unapplied with no physical app table | Existing helper-policy cases and generic design-only case unchanged. |

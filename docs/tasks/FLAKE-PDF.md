# FLAKE-PDF — bound the PDF byte-budget regression

Test-only from `72c4f081`. No product caps, timeout, retries or gate changes. Keep the 30 s timeout and the real 16 MiB PDF refusal in all six byte cases.

## Baseline

On Windows/Node 24.19, used `node node_modules/vite-plus/bin/vp test run`. Each byte case ran by exact title with `--maxWorkers=1`; the load probe used `--maxWorkers=4` and the entire resource-limit, transaction, PDF and graphics-review files. All six filtered cases and all 210 cases in the four-file run passed here. This does not dispute the reported full-gate or main-alone timeouts: the independent instrumented original XF290/instance run below did reproduce a timeout. The companion files started together but finished at different times, so `--maxWorkers=4` is not a claim that four workers remained busy for every case.

| Real PDF byte case | Alone (s) | Four-worker selection (s) |
| --- | ---: | ---: |
| XF290 / instance | 18.042 | 22.906 |
| XF290 / session | 23.300 | 20.826 |
| XF390 modern / instance | 22.114 | 22.183 |
| XF390 modern / session | 22.305 | 23.470 |
| XF390 legacy / instance | 20.792 | 21.582 |
| XF390 legacy / session | 20.623 | 21.482 |

An ignored timing probe used a temporary test copy with pass-through PDF method timers. On the original XF290/instance path generating all three PNGs took less than 73 ms; the three uploads took 752 ms. After uploads it spent 30.167 s in the remaining setup and only reached `startExecution` at 31.120 s. The test timed out without reaching PDF embedding/serialization. Static inspection shows the test uploads before `applyApplication`, which computes `applicationPlanToken` twice against the live DB and once against its before-apply backup. The fingerprint reads all committed rows (including asset BLOBs) and JSON-serializes them; this suite needlessly fingerprints and backs up three 6 MiB assets during setup. Its PNG promise is already shared once per file, not regenerated for each case in a full-file run.

Plan: move the fixture uploads after apply, so the real report sees the same kind of stored asset without heavy schema-publication setup. Bring the three real PNGs just over the byte boundary and retain a single lazy fixture promise. No mock or bypass of the real writer or its byte check; if timing is instead dominated by unavoidable report rendering, stop and report rather than change production code. The renderer checks final bytes after `pdf.save`; test setup cannot add an early rejection without changing the contract.

## Change → consumer → test impact

| Change | Consumer / risk | Evidence |
| --- | --- | --- |
| Move test-only asset arrangement after apply and shrink cached input | Six byte cases in `application-report-resource-limits.test.ts` (XF290, XF390 modern, XF390 legacy × instance/session). Reports resolve assets at execution from the DB, not from the applied draft. | Each byte case alone and entire 18-case file three times with `--maxWorkers=4`; time an actual byte refusal. |
| Existing `ProjectStore`, renderer and shared report fixtures | PDF transactions, layout/graphics and asset consumers | No change to production code or the shared fixtures. The baseline load run also covers report transactions, PDF and graphics review. |

## Criteria kept

| Criterion | Required evidence in all six cases |
| --- | --- |
| Real PDF exceeds the unchanged budget; terminal refusal survives either guest call style and its catch | Actual project image bytes, real `startExecution`, `failed` state and `出力サイズの上限(16MB)` (not text, pages, missing image or format). |
| Rollback preserves only the earlier durable checkpoint | `commits === 1`; exact `KEEP` notes, unchanged earlier audit/history and version prefixes plus one entry each; session attributes remain only `keep` and `pending`. |
| No published PDF, pending response or return result | Empty outputs, undefined pending/result, and identical stored terminal execution state. |
| Same report shapes and original text/page coverage | All three report variants and both guest APIs remain. The 12 text/page cases and their diagnostics remain unchanged. |

## Result and verification

`a417e434` applies the schema before the fixture assets are uploaded. The renderer still reads the assets from the project DB, builds the real PDF, checks its final length and refuses it without publishing. The fixture has only three distinct PNGs, reused from one lazy promise per file invocation. A pass-through profile of the revised XF290/instance case measured apply **0.357 s**, uploads **0.643 s**, total `startExecution` **1.805 s**, including **0.946 s** in `pdf.save` (only **0.053 s** in final serialization). The saved PDF was **16,798,726 bytes** (21,510 bytes over 16 MiB), immediately refused with the expected byte diagnostic. No early-check product change or synthetic refusal was needed. The costly pre-render work was avoidable test arrangement, not the report path under test.

| Real PDF byte case | Before alone (s) | After alone (s) | Before load (s) | After load 1 (s) | After load 2 (s) | After load 3 (s) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| XF290 / instance | 18.042 | 2.747 | 22.906 | 3.123 | 4.631 | 3.356 |
| XF290 / session | 23.300 | 3.402 | 20.826 | 2.709 | 4.823 | 2.562 |
| XF390 modern / instance | 22.114 | 3.164 | 22.183 | 2.694 | 4.073 | 2.400 |
| XF390 modern / session | 22.305 | 2.933 | 23.470 | 2.613 | 4.006 | 2.399 |
| XF390 legacy / instance | 20.792 | 3.357 | 21.582 | 2.677 | 3.887 | 2.543 |
| XF390 legacy / session | 20.623 | 3.398 | 21.482 | 2.623 | 3.223 | 2.447 |

- Each of the six byte cases passed alone. All three `--maxWorkers=4` invocations passed **210/210** including **18/18** in the test file. They used the same four files as baseline and no repeats within an invocation; companion files drain at different times. These are direct unit checks, not a full gate claim.
- `npm run check` passed (`tsc --noEmit`, `vp check` with 10 existing warnings and zero errors, browser synchronization check); `git diff --check` passed. No gate run.
- Raw JSON, profiles and logs are under `.scratch/flake-pdf/`, copied to the worktree root's `.orchestration/flake-pdf/`.

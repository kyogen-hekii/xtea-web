# S12h report and retained storage unit failures

Base: `b127d907`. Unit-only verification; no browser, build or gate.

| Change / risk | Consumers | Evidence |
| --- | --- | --- |
| XF110 and XF310 retained error boundaries | Evaluator AC and aggregate load/CHECK outcomes, Map and receipts | `application-check-list-retained`, `application-aggregate-load-owner`, targeted direct consumers |
| Evaluator insert validation | Login and retained rule evaluator, generated numbers and SQL diagnostics | `application-rtf-evaluator-review`, Evaluator and numbering consumers |
| Retained workbook test cleanup | Workbook output and workspace shutdown | `application-excel-output` |

## Failure → classification → fix

| Failure | Class | Cause and focused evidence | Fix | Tests |
| --- | --- | --- | --- | --- |
| XF110 Evaluator AC saved count after five throw variants | (a) Stale fixture assumption; oracle still valid | `d05e331b` switched XF110 to the shared duplicate-key-aware fixture for real CHECK writes (`XF110_SubList.java:1320–1360,1449–1452`). The test's source substitution silently stopped matching. All five pass on its parent and fail at the commit. | Capture the actual count at the new insert site, with an explicit check that instrumentation matched. Keep exact Map, diagnostics, receipts and UPDATE effects. | Five focused cases and all 28 checklist tests. |
| XF310 continues materialized rows and AS after a local reference fault (Web and imported) | (b) Runtime regression | `319979e8` split live detail column scopes to keep CLOB bindings for later CHECK; it also split them after a fault had already closed the editor. Both pass on its parent and fail at the commit. `XF310.java:1504–1514,1519–1534,1579` reinitializes the live columns for the next cursor row and uses them for AS. | Reuse the failed row's live binding for the rest of that closed traversal, copying row values out so later reads cannot overwrite them. Keep independent edit scopes on successful load. | Both unchanged fault cases plus two new Web/imported CLOB repeated-CHECK controls; full load-owner file and aggregate consumers. |
| Evaluator PK VARCHAR overflow, numbered and non-numbered | (b) Runtime regression | `4bf82eda` passes; the dependency added in `58bcf4a2` overvalidated the predicate. The parent of `2ef043e0` rejects the key shape; `2ef043e0` and `46394b27` project the actual PK but still apply the storage width at lookup. `XFTableEvaluator.java:547–562,690–765,919–975` separates duplicate lookup, numbering and SQL failure. | Bind the rejection dependency with the same lookup-width policy as the duplicate SELECT. Keep the DML width and existing SQL `-1`, numbering and audit assertions. | Both focused cases and all 10 RTF Evaluator tests; Evaluator, numbering and workspace consumers. |
| Retained OUTPUT with image and rounding notice | (c) Windows fixture cleanup | The test first appears at `5b0b8941` and already fails there: canceling the run leaves a Session workspace connection alive when the fixture removes the directory. | Await store shutdown before removal. No retry or timeout change; image bytes, warning deduplication and unchanged wait/receipts are still asserted. | Focused repro and all 50 Excel tests. |

The original focused selection reproduced **10/10 failures** at `b127d907` and `20fad745`. At `153fd473` five passed and five failed; at `b35ea779` all nine then-existing cases passed (the retained OUTPUT test did not exist). Logs: `.orchestration/s12h-reports/`.

## Verification

- Assigned cases **10/10** and new CLOB controls **2/2**. The four containing files passed **136/136**.
- Direct consumers: **1,304 passed, four expected failures, one timeout** in 16 files. The extra timeout was the simultaneous first-apply numbering journal test (30-second limit), which passed **1/1** in an isolated focused run without changing its timeout or assertions. No guard events recorded in the passing selections.
- `npm run check` and `git diff --check` passed. No Playwright, build or gate run.

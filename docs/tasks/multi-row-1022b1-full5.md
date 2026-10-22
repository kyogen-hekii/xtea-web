# XF100 — full5 searched-prompt reload synchronization

Implementation self-check only. Independent review and the next full integration gate remain coordinator work.

## Trace diagnosis

Target: `db80e8ff41e1d42edfd42c43afd62486ff26377a`. Inspected `.scratch/gate/db80e8ff41e1.json`, its `ea629584-cd45-4772-924f-7d6784187bfe.e2e-parallel` report, and the failing `multi-row-a-Web-created-re-539e5--exchanging-code-10-columns/trace.zip` and error context. Extracted trace: `.scratch/multi-row-full5-trace/`.

The prompt was **not missing or stuck in recovery**. The snapshot shows both offered rows, enabled row checkboxes and `再検索`, not the initial `検索` button the test was waiting to click.

- First `検索` click ended at monotonic **810534.609 ms**; reload began at **810535.017** and ended at **811265.609**.
- The 180 ms debounced `selectionQuery` was sent at **810719.410**, during navigation. Its old document lost the response (trace status/time `-1`), but the server accepted it.
- Authoritative run recovery GET at **811447.971** returned 200 with the same run `65680efc-dd9c-478f-b8fb-10476d91e8a7`, an advanced selection step `9868ffe1-78f7-4235-b090-33aa316ba7d0`, the first query's refresh token `d976fde1-328c-4df6-8079-a9c908c0fbf1`, and both offered rows.
- `FunctionPrompt` correctly initializes its searched state from the recovered page/query. Its search control is consequently `再検索`. The test incorrectly assumed reload always cancelled the first search before server acceptance; it then exhausted its unchanged 30-second budget waiting for a control that should no longer exist.

No runtime defect was found in this failure. It is distinct from full4's competing draft query, whose reviewed production fix and deterministic regression remain unchanged.

## Deterministic red / green and correction

To force the accepted-search branch, add an assertion that both row checkboxes are offered **before** reload while retaining the old post-reload `検索` click. This deterministically reproduces the same timeout without sleeps, artificial response delays or retries:

- Red: `.scratch/multi-row-full5-red.log`, `.scratch/multi-row-full5-red-artifacts/`. The trace shows one successful selection query and recovery of the same searched step/page; the old initial-search click times out.
- Green: `.scratch/multi-row-full5-green.log`, `.scratch/multi-row-full5-green-artifacts/`. Same pre-reload synchronization, but the corrected test asserts two restored checkboxes and selects them without issuing another search. The trace recovers the same offered step, then successfully sends `returnRows`, reopens the prompt, returns NULL and cancels the record.

Diagnostic scope: `npm run test:e2e -- tests/e2e/multi-row.spec.ts --grep "a Web-created record prompt closes RETURN_ROWS" --max-failures=1 --retries=0 --trace on`.

Only the first case in `tests/e2e/multi-row.spec.ts` changes. It now establishes a known offered page before reload, asserts both restored choices afterward, and counts exactly one retained query before reload and after restored selection. Checkbox `check()` retains Playwright's enabled/actionability wait. All existing RETURN_ROWS/code-10 no-exchange, KEYS/NULL draft and no-record-save assertions remain. No optional search fallback, widened selector, timeout/assertion weakening, retry, production/helper/fixture change, capability-ledger edit or full gate was introduced.

## Focused review evidence

```text
npm run gate -- --focused --base db80e8ff41e1d42edfd42c43afd62486ff26377a --spec tests/e2e/multi-row.spec.ts --spec tests/e2e/record-prompt.spec.ts --spec tests/e2e/initial-read-count.spec.ts --reason "Full5 searched-prompt reload readiness; exact retained query count, KEYS RETURN_ROWS/NULL draft preservation, ordinary record-to-list prompt recovery and held/direct XF100 page recovery; preserve reviewed full4 exactly-one relist regression"
```

The named related callers are the existing ordinary XF200 record-to-list prompt reload scenario (`record-prompt.spec.ts`) and held/direct XF100 page/read-count recovery (`initial-read-count.spec.ts`). All multi-row cases include the reviewed full4 delayed filter-prompt regression. Authoritative verdict: `.scratch/gate/<submitted-sha-prefix>.focused.json` (review-only, not integration acceptance). No external blocker was found.

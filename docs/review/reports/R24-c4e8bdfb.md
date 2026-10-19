# R24 — reviewed integration

- Worktree: `../../worktrees/xtea-web/r24-xf390`; branch retained as `task/r24-xf390`.
- Worker: `01a153de-55bf-7540-8e9c-f610dafe6315`; escalation: `01a15420-4a36-7513-bdcf-bf7807d10539`.
- Independent reviewer: `01a15407-2cdf-7323-97c3-cddb7e7b319b` (read-only source/code/submitted-log review, no test execution).
- Accepted implementation SHA: `c4e8bdfb14caba331c2f4d2a8ee4d8078b91377f`; independently accepted browser follow-up: `9b9f35ebfbd6d13a7222d89eee6329cfe413a677`.
- Integration: `23f5448dfdd5` + `fb25dbf5041e`, fast-forwarded to local main after full PASS. No deployment/push.

## Checklist disposition

All six `docs/tasks/R24.md` criteria implemented and integrated: (1) legacy/modern normalization, defaults/diagnostics/metadata; (2) editable persistence/export round trips and real PDF equivalence; (3) exact row/reference/output events; (4) scope/component/Map identity through asynchronous waits; (5) transaction/cancellation/error/publication; (6) unit/import/API/browser evidence. Paths and source anchors: `docs/header-detail-report-events.md`.

## Independent findings and resolution

- RV-01: undeclared detail aliases shadowed inherited header components. First fix corrected getter membership; round two found direct script identifiers still materialized undeclared columns. Fresh escalation restricted script dependency collection to declared reference Fields, preserving explicit output/order/downstream dependencies. Direct/getter identity/value/color/PDF regressions added. Final review: resolved.
- RV-02: named function expressions changed mutable declaration self-bindings. Anonymous expression lowering and unit/runtime regressions: resolved.
- RV-03: legacy header KeyFields ignored and fixtures inconsistent with source. Versioned normalization, valid fixtures, non-PK lookup and precedence/export regressions: resolved.
- RV-04: empty rules ran shared ScriptFunctions. Empty/whitespace/Hold distinctions tested: resolved.
- Final implementation review: zero blocking findings for all six criteria. No wording-only review loop.

## Gate evidence

Authoritative JSONs copied to main `.scratch/gate/` before worktree cleanup:

| Revision | Verdict | Counts from JSON |
| --- | --- | --- |
| `c4e8bdfb14ca` | quick PASS | See `.scratch/gate/c4e8bdfb14ca.json` |
| `9b9f35ebfbd6` | quick PASS | See `.scratch/gate/9b9f35ebfbd6.json` |
| `23f5448dfdd5` | full FAIL | 4062 unit passed, 1 skipped; 833 browser passed, 1 failed |
| `fb25dbf5041e` | full PASS | 4062 unit passed, 1 skipped; 834 browser passed |

The initial full failure was a retained Runner button selected during Editor navigation. Isolated red/green evidence and unchanged assertions are in `docs/tasks/R24-integration-browser.md`. A rendered `aria-current` wait fixes synchronization without product changes, sleep/timeout/force-click/skip or weakened expectations. The reviewer separately accepted that follow-up; full integration gate then passed under Node 24.19.0.

Ledger: R24 **implemented**, compatibility **unverified**. Original Driver/PDF/failure-case and Windows/Mac recovery comparisons remain; no sample compatibility or dependent capability promotion is implied. R23/R24 priority override is now satisfied. Next batch resumes M1 G01, beginning with S02 and other source-backed XF390 dependency resumptions; unrelated external blockers remain.

Batch ledger: 50 implemented / 56 partial / 36 none of 142 (0 verified). M1: 38/69 implemented; G00 0/4, G01 7/12, G02 6/18, G03 5/7, G04 7/10, G05 9/9, G06 4/5, G07 0/5, G08 0/3.

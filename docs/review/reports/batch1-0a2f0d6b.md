# Unattended batch 1/4 — G03 integration

2026-10-11. Local main advanced ff-only to accepted code `0a2f0d6b97b0bb0ec7933f3ef6028563e96db194`. No deployment, 4317 restart, remote push or history rewrite.

## Disposition

| Item | Reviewed candidate | Squash | Ledger | Checklist/report |
|---|---|---|---|---|
| R10 | bbb9fcf1366a | 9c855bd | implemented | [R10](R10-bbb9fcf1.md) |
| R11 | 62e23f274e7c | 41b67d6 | implemented | [R11](R11-62e23f27.md) |
| R20 | 32616cd800e0 | 54e4fde | implemented | [R20](R20-32616cd8.md) |
| R21 | bbfec18575bd | fb21b35 | partial | [R21](R21-bbfec185.md) |

Individual reports retain worktrees, worker/escalation/reviewer UUIDs, criterion states and gate counts. All available criteria integrated; no fixable findings parked. Native AddRowList exchange criteria remain externally blocked by absent implementation/help evidence. Canonical ledger IDs are R10 CHECK/UPDATE, R11 grouping, R20 XF310 simultaneous update, R21 row additions; older dependency records used incorrect labels.

## Independent integration review and evidence

Implementation glue session `01a1293b-9b54-7199-8706-7c0421753f51`; fresh escalation `01a12997-4f62-7582-b4ab-9c185d872c00`. Independent reviewer `01a12973-9d00-74ae-8c2e-62bfd3f18204` returned **no blocking findings** at the accepted code SHA. Reviewer performed source/code/test/log inspection, not independent test execution. Final report retained locally at worktree-root `.orchestration/1008b1-integration-review7.jsonl`; module reports and earlier rounds retained alongside it.

Gate authority: `.scratch/gate/0a2f0d6b97b0.json`, **full PASS**, matching SHA and clean tree. JSON counts: unit 1525 passed / 1 skipped; browser 315 passed. Earlier failed/passed integration gates and logs remain archived under worktree-root `.orchestration/gate-archive/1008b1/`; they are not substituted for the final verdict.

| Finding | Fix and final disposition |
|---|---|
| INT-RV01 | Late preview values/constraints and one-time script state: replaced partial guest rewind with script-free host intent prepare/discard and acknowledged execution. Preserve row identity, VM/global/closure/lexical state, field oldValue, readonly/diagnostics, retry and accepted versions. Cached host controls avoid accessor execution in intent replies. Closed. |
| INT-RV02 | Existing generated-link references still run BU reads/oldValue/AR checks; only truly ungenerated persistence constraints defer. Closed. |
| INT-RV03 | Final row persistence retains all-row projected reference graph, including valid acyclic direction changes. Closed. |
| INT-RV04 | Response serialization/reconciliation participates in SQL/session/numbering boundaries. CHECK side effects cannot leak into later SAVE; failed async reconciliation uses dry numbering while genuine rule/child committed reservations survive. Closed. |

Regression locations and source-backed owning-runtime adaptations are in [integration implementation evidence](../../tasks/1008b1-integration-evidence.md). Main integration increments after squashes: `f6d06d0`, `f68beff`, `6cab508`, `ffaf6f2`, `b579773`, `83a375c`, `06c44cd`, `edaabfd`, `0a2f0d6`. Reviews stayed distinct from worker self-checks; interruptions were resumed with the same UUID and did not count as verdicts.

## Progress and next batch

Ledger: **29 implemented / 66 partial / 47 none = 142**, zero verified. M1: **19/69 implemented**.

| Group | Implemented/items |
|---|---|
| G00 | 0/4 |
| G01 | 5/12 |
| G02 | 5/18 |
| G03 | 4/7 |
| G04 | 2/10 |
| G05 | 3/9 |
| G06 | 0/5 |
| G07 | 0/5 |
| G08 | 0/3 |

Group lists overlap; unique M1 denominator is 69. Next: re-evaluate earliest G01 dependencies now that XF110 update and XF310 common ownership exist, especially S03/S04/S05 and S02/S09; select whole unblocked items before R22. Do not reselect R21's native criterion until evidence is supplied. R17-keys stays U17-blocked.

Implementation is not original verification: distribution 1.3.36 GUI/failure comparisons, Mac and process-restart recovery remain unverified; no sample/application-wide compatibility claim is made.

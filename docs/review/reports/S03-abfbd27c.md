# S03 — native binary field values (partial)

## Disposition

Partial progress integrated: native BYTEA/BINARY/BLOB physical storage, typed guest carriers, current/old values, conversions, byte-safe keys, migration/backup and the XF100/XF110/XF200/XF300/XF310/XF290/XF390 consumers. S03 stays `partial`. U17 numeric provenance, the I02 definition round-trip, vendor JDBC objects, the native desktop editor and GUI/Mac comparison remain.

- Worktree: `s03-1027b1`, branch `task/s03-1027b1` (batch 1027b1).
- Worker: `01a17bca-6ec7-77cb-ba3a-08f2737916fc` (Terra max). The 174-minute second turn is the main cost of the batch.
- Independent reviewer: `01a17c9d-2204-761c-a01c-d2ffa49d8cbb` (Sol xhigh). Read code, sources and submitted logs; did not run tests.
- Reviewed SHAs: `88d8d12cfaf9c47efa3740f9a97276f7ca4bdab8` (round 1, four blocking findings), `abfbd27c09b7d7ddccd5ec63aab8a4216910e443` (round 2, accepted on condition of a passing full gate; base `8582cbb`).
- Integration: `0ed666e` (squash). Merge with S12: `application-evaluator-callers.test.ts` keeps S12's reviewed `exhaustQuickJSHeap` stimulus instead of S03's ArrayBuffer variant.

## Checklist

See [task](../../tasks/S03.md), section "1027b1 worker disposition".

| Criterion | State |
| --- | --- |
| 1 Source matrix | Partial: `xeadServer.Relation` and vendor JDBC object classes unverified |
| 2 Storage, NULL/empty, carriers, conversions, keys, migration | Partial: implemented; vendor JDBC, desktop editor and U17 open |
| 3 Snapshots, links, reference clearing, Evaluator/Operator, screens | Open: hidden/virtual/reference and JDBC variants not enumerated as cases |
| 4 Children, waits, cancellation, retry, isolation | Open: not every native owner/transition enumerated |
| 5 Imported/Web values and controls | Open: JDBC and desktop editor comparisons |
| 6 Mapping and evidence | Done for this revision |

Criteria 3–5 are written as open-ended coverage. The next S03 task must list their remaining cases explicitly before dispatch.

## Findings and fixes

- RV-S03-1027-01 (P1): an empty native byte key bypassed reference and delete checks. Type-aware missing-value predicate across writes, reads, delete protection, cycles and stored graphs; tests on all four native types.
- RV-S03-1027-02 (P2): BR initialization was treated as a physical BYTEA read. Initialization, physical load and virtual retention separated; XF100/XF110 BR/AR tests over two rows.
- RV-S03-1027-03 (P2): an asynchronous file read could overwrite later edits. Per-read tickets, latest-draft updates, save/CHECK gating and cancel/unmount invalidation; delayed-read browser cases for XF200, XF110 and XF310.
- RV-S03-1027-04 (P2): `XFByteArray.setType(null)` became `"null"`. Null preserved and propagated to linked fields.
- NB-S03-01 (wording): Modeler warning limited to the remaining JDBC and external-editor gaps.

## Gate evidence

- Focused: `s03-1027b1/.scratch/gate/88d8d12cfaf9.focused.json` (round 1). The round-2 focused run at `abfbd27c09b7` passed the browser stage (616 cases) and was cut off by the worker's command timeout before units, so it has no verdict. The integration full run replaces it.
- Integration full: `integration/1027b1/.scratch/gate/0ed666e10294.json`: clean PASS, integrationEligible=true; fresh units **5408 passed / 1 skipped**, browser preflight **2 passed**, full browser **1213 passed** (1208 parallel + 5 exclusive, no retries/skips). Paths are under `../../worktrees/xtea-web/`; JSON and logs archived in `.orchestration/gate-archive/1027b1/`.

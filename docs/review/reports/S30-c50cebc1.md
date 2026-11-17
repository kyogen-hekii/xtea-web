# S30 — predicate functions through O02's catalog, D15 context in predicates, D16 binary and wildcard rules, read snapshots (batch 1111a)

## Disposition

S30 is promoted to `implemented` for M1. Every case in docs/tasks/S30.md, "Batch 1111a", is done, apart from case 7: external DB dialects stay after M1 (D2). The comparison with the original covers source-defined Derby 10.12 results; it was not run against the original, so `compatibility` stays `unverified`.

- **Branch and worktree:** `task/s30-1111a`, in worktree `s30-1111a`.
- **Worker:** `01a1cfd8-acef-766f-9113-dca774b347f9`.
- **Independent reviewer:** `01a1aec9-6bae-75b3-9c1a-b4171606f7d6`.
  - Rounds 1–14: **ACCEPT** at `0922c1f3` for the batch.
  - Round 15, on the coordinator merge and RV-17 (`8fda3112..c50cebc1`): **ACCEPT** with no findings. RV-17 is resolved; the reviewer found no remaining module capture or rename dependency in any serialized program source in packages/, and no semantic drift in the refactored numeric, temporal and SQL helpers.
- **Integration:** `af75735e`, content identical to `git diff 3bcb92f3 c50cebc1`, applied onto `8aa13974`.
  - Two files had changed on both sides: o09-comparisons.json and o09-comparison.test.ts. Their 3-way patches applied cleanly.
  - The first squash, `55345e8f` (up to `8fda3112`), failed its full gate on the built server (RV-17 below) and was replaced.
- **Merge commit:** the reviewed tip had merged integration tip `104d7198`. Then the provider usage limit stopped all workers. While they were stopped, the coordinator merged main `3bcb92f3` into the branch as `8fda3112`.
  - The only conflict was the import block of `packages/storage/src/application-runtime.ts`. Both sides' imports were kept: D14-TIME's scan budget and clock, and S30's `listReadRows`. D14's frozen-key snapshot and S30's non-source read stay separate paths.
  - tsc and the ten D14/S30 composition suites (246 tests) passed before the gate.
  - The merge was reviewed in round 15.

## Cases (docs/tasks/S30.md, "Batch 1111a")

| Case | State |
| --- | --- |
| 1 / C7 byte-preserving LENGTH and concatenation | done. Every catalog family has source-defined predicate evidence on main and both SQL children. |
| 2 / C2–4, C6 function families | done. The census lists the statistical aggregates, LOCATE/TRIM/SUBSTRING legality, binary MIN/MAX/COUNT DISTINCT and ORDER BY under the final binary rule, IDENTITY_VAL_LOCAL as typed NULL (no identity column can be reached) and CURRENT ISOLATION as the Driver's `CS`. |
| 3 / LOB, XML, formatters | done. LOB comparisons are refused and COUNT ALL is allowed; XML is D16 category 3; locale forms use D15. |
| 4 / E18 audit | done. Four positive authored/imported outcome selectors (normal, failure, cancel, conflict) are accepted by O09's guard and merged into the existing E18 outcomes. |
| 5 / D16 refusal table | done. The task document and runtime guide list every refused form with its category and reason. |
| 6 / D15 in predicates | done. Identity, schema and role context and the en_US/ja_JP LONG fixed-UTC profiles use the same adapters as DEFAULT. A once-per-execution preflight refuses stale SQL in all three readers. |
| 7 / external dialects | after M1 (D2). |

## Review findings and fixes

| ID | Finding | Fix |
| --- | --- | --- |
| RV-01 | Long binary family was not canonical. | One canonical long-binary family. |
| RV-02 / 03 | Static variable-bit plans were not safe. | Static plan safety checks. |
| RV-04 / 05 | Computed binary values crossed the boundary. | Computed binary values are refused. |
| RV-06 | Context-dependency enumeration was incomplete. | Complete consultation inventory; every context-consulting conversion records its dependency. |
| RV-07 / 08 | The binary operand boundary was not final. | Final rule: only IS [NOT] NULL, COUNT, =, <>, IN and NOT IN with Derby pad semantics, plus plain selection; ordering and reductions are refused. |
| RV-09 | Context was checked per row. | Once-per-execution preflight, independent of rows. |
| RV-10 | Wildcards lost their families during validation. | Wildcard columns and families kept until every check has run. |
| RV-11 | Read ownership granted a business transaction. | An implicit read cursor keeps its snapshot without becoming a business transaction. |
| RV-12 / 13 | Wildcard join order; ambiguous ORDER names. | USING/NATURAL in Derby order; ambiguous ORDER names refused. |
| RV-14 | Read-owned SQL was still open when AR independent APIs ran. | Read-owned rows detached before AR. |
| RV-15 | Oversized payloads reached Node. | Refused inside SQLite before transfer. |
| RV-16 | The charge SQL grew quadratically and failed on wide rows. | One shared balanced charge expression; the exact 2,000-column boundary works on stock SQLite limits. |
| RV-17 (found by the full gate on `55345e8f`) | A function serialized into the child programs read the module import `constants`; the bundler renamed it to `constants$2`, so TableOperator scripts failed on the built server with a ReferenceError. Unit tests run from source and could not see it. | Every serialized helper graph is a closed factory with injected dependencies. The static guard serialized-program-guard.test.ts fails on free identifiers. Built-server browser specs pass. |

## Gate evidence

- Integration full gate `af75735eae4f`: clean PASS. Fresh units 18,086 passed, 222 expected failures, 4 skipped; browser preflight 2 passed; full browser 1,573 passed (parallel plus 5 exclusive), no retries or skips.
- The earlier full gate on `55345e8fd8dd` passed units (18,082) and failed the browser phase on RV-17.

# Batch 3/4 — integration acceptance

- Base `0e4345c11b1aba146f8d444ff231c8d1e1e6e816`; accepted code **`1b684d6e9291fb2373e552ed3ba9824d8742c704`**, ff-only integrated into local main.
- Squashes: S08 `606df1b`, S09 `18bee0a`, R13 `4495fb5`, R25 `0352c25`. Integration fixes `44999e9`, `1b684d6`.
- Independent integration reviewer: `01a12be3-f646-7561-99d5-4f312a5a0d52` (`openai-codex/gpt-6.1-sol:xhigh`); implementation regression worker `01a12bea-10ec-7427-ac8f-497b4db91d35` (`high`). Coordinator resolved overlapping transaction/control/afterInsert hunks; implementation self-checks are distinct from reviewer verdicts.
- Evidence: **`.scratch/gate/1b684d6e9291.json`**, clean full PASS; JSON summaries: **1830 unit passed, 1 skipped; 338 E2E passed**. No original-version verification claim.
- Raw reviews/logs stay outside Git under worktree-root `.orchestration/1011b3-integration-review{1,2}.{md,jsonl}`. Gate JSON/logs archived to main `.scratch/gate/` and worktree-root `.orchestration/gate-archive/` before cleanup.

## Findings and disposition

Module evidence: [S08](S08-51710200.md), [S09](S09-eb430b95.md), [R13](R13-28d46f07.md), [R25](R25-00be0404.md). All available criteria accepted, with named external/design/absent-owner blockers only.

**RV-INT-01 (blocking, closed):** R25 REFLECT/readiness used synchronous guest evaluation outside S09's checkpoint prohibition. Guest getters could commit pending parent data before Asyncify rejected the synchronous call. Common prohibition now covers these and adjacent synchronous binding/reset/old-value/map helpers; normal async checkpoints remain permitted. Four REFLECT/readiness and four adjacent-helper commit/rollback regressions reproduce old failures and verify fixed behavior. Separate-connection data/history/revisions, published session, commit count and legitimate later calls are covered. Independent round 2 reviewed final SHA and gate, found no additional blocker, and confirmed all module fixes preserved.

Nonblocking old Evaluator-dialog wording was followed up in `docs/record-rule-call-runtime.md`; wording did not cause an additional review round.

## Boundary and totals

All four available implementations integrated; ledger remains **partial** for each:

- S08: U04 RangeKey, I04/I05 subDB contract, R15/R16/R23/R24 report owners.
- S09: I04/I05 subDB contract, R15/R16/R23/R24 report owners, R22 header-delete owner.
- R13: R15/R16/R23/R24 report successors.
- R25: R23/R24 XF390 filter owner.

Ledger: **31 implemented / 64 partial / 47 none = 142**, verified 0. M1: **21/69 implemented**. Groups: G00 0/4, G01 7/12, G02 5/18, G03 4/7, G04 2/10, G05 3/9, G06 0/5, G07 0/5, G08 0/3 (group memberships overlap).

Next: G02 R28/R29/R30/R31 newly available XF110/XF310 paths, then S22/S23/S24 with S08 atomic suspension now available; reassess R14 owner dependencies. No re-selection of blocked report/subDB/U04 criteria without their dependencies. R17-keys remains U17-blocked. No deployment, 4317 restart, remote push or history rewrite.

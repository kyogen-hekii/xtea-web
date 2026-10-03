# E14-name-replace — integrated bounded slice

- Scope: previewed, atomic literal case-insensitive replacement of current runtime function/menu names in the unsaved draft; save/apply remain separate. IDs, scripts, SQL, URLs and retained source are excluded.
- Reviewed SHA: `9611d9f68a8fa9b7398e4f7e16467d21f9c9e97c`; base `5574f2598559`.
- Integration commit: `911c2da4323c`.
- Worker session: `01a0ff3b-0a49-7786-b014-455b62900610`; independent reviewer: `01a0ff46-2f1a-73d4-a366-954af6a509ac` (two rounds).
- RV-E14-01: Unicode lowercase expansion could map matches to overlapping original spans and consume characters twice. Fixed with leftmost nonoverlapping original spans and replacement/empty-replacement regressions. Round two: resolved, no additional blockers or wording follow-ups.
- Gate evidence: `.orchestration/batches/batch-7-name-replace/9611d9f68a8f.json` (quick pass); `911c2da4323c.json` in the same directory (full pass: 425 unit, 101 E2E). These local copies preserve the worktree `.scratch/gate/<sha>.json` verdicts after cleanup.
- Raw independent reports: `.orchestration/batches/batch-7-name-replace/{review,rereview}.jsonl`. Reviewer read code and submitted evidence; did not execute tests. Coordinator inspected the helper/UI and ran the integration gate.
- Remaining: broad E14 replacement, native distribution behavior comparison and Mac verification. Public source inspection and Web regressions do not establish original verification; E14 remains partial. No deployment or sample-compatibility completion claim.

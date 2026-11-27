# S12k report settlement

Base `f0115b90`; original failures: `e2e-18c28e1a.json`.

| Change | Consumer / risk | Evidence |
| --- | --- | --- |
| Distinguish report return, SQL receipt and output delivery | Authored 99 and caught helper faults; exact returned Map, caller rewind and unrelated commits | `argument-contracts`, `header-detail-report-events`, `report-transactions`, G08.2 RV01/RV08 controls |
| Preserve fault presentation during modal turns | Malformed report, option and checklist caller/terminal diagnostic | `malformed-report`, earlier option/checklist controls, report error/argument/prompt and coordinator units |

| Failure | Cause | Fix |
| --- | --- | --- |
| Ten XF290/XF390 instance Map99/error cases and the S02 late block failure | The 13-case selection failed 13/13 at both `f0115b90` and first parent `f739948f`. The other parent `9d91f053` already contained `b1ed60a9`; its report settlement changes are identical at the merge. `b1ed60a9` discarded all unreceipted output on rewind, including the exact PDF already adopted when XF000's normal Map99 close rewound SQL. `9d91f053` protected nested return IDs during a report helper catch, but did not cover XF000 close. | Keep PDF settlement and provenance together: a normal artifact can enter a real checkpoint; a caught helper artifact can accompany a valid return, but an unrelated receipt cannot acquire it. In XF000's normal latched close preserve only its exact returned output, not unrelated pending artifacts. Preserve the separate in-rule helper-ID exception, actual caller-fault and explicit rollback paths, prompt rejection, receipted bytes, and completed-run admission. `XF000.java:481–496,752–769`; `XF290.java:138–159,665–713`; `XF390.java:179–199,1051–1056,1183–1219`. |
| Two malformed XF390 InputDialog cases | `b1ed60a9` routes actual report faults back to the invoking component, but replaced its authored message when restoring the InputDialog. | Preserve the authored message and accepted draft; append the current prompt's diagnostic only for that restored offer. Exact reply replay and subsequent clean dialog stay unchanged. |

No browser assertion, timeout or retry change. The parent worktree bundle served its report case replay; its distribution staging did not qualify as a release build because the dependency junction resolved shared model sources outside that detached tree. The fixed branch used its own successful build.

## Verification

- All **13/13** assigned failures passed. Full `argument-contracts.spec.ts`: **288/288**, three fresh-host shards with 96 distinct cases each. The three other containing report specs passed **27/27** in full.
- Edge: **41/41** selected G08.2 RV01/RV08, CHECK/DELETE and earlier option/checklist controls; **29/29** selected successor, prompt and uncaught Evaluator cases. All browser runs used port 4443, one worker, and zero retries; passing runs recorded no guard events.
- Direct report/argument/prompt, Evaluator and coordinator consumers passed **672/672** across six files. Build, `npm run check`, and `git diff --check` passed. No whole suite or gate run.
- Evidence: `.orchestration/s12k/{base,parent,final-*}.json`, `build-final.log`, `consumers.log`, and `check.log`.

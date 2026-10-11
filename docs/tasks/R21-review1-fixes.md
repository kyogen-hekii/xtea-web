# R21 review 1 fixes

Target review: `../.orchestration/r21-1008b1-review1.md`, reviewed tip `2e4f9635e18e`. Implementation self-check, not a replacement independent review. Required clean-tip gate JSON is supplied with the returned SHA.

## Original evidence verified before changing code

Read the supplied XF310.java:1028–1035 shared header bindings; 2085–2156 shared detail BC and staged row construction; 2285–2469 CALL_TO_ADD mappings, current header getters, self routing and 00/10 acceptance. Session.java:4077–4078 delegates through the same Session, and 4288–4298 reads/writes its attribute map. The common executor's explicit commit publishes its session checkpoint.

For the requested R11 distinction, read XF000.java:472–497 (`callFunction` marks errorHasOccured on normal 99), 538–543 (explicit commit/rollback are unconditional), 616–625 (error close rolls back), 742–776 (normal script 99 is an error close, not a thrown child exception). Session.executeFunction directly returns the child's Map and does not mark its caller's error flag. Normal 99 must not poison subsequent explicit commits as an exception would. No product deviation is introduced for this distinction.

## Finding dispositions

| Finding | Disposition and regression evidence |
| --- | --- |
| RV-R21-01 | Fixed. All AggregateFrame row re-previews now use the same speculative SQL savepoint boundary as candidate/source staging. Successful guest input is retained; SQL business rows, version rows and history roll back. Rejected field mutations restore existing guest objects in place. Storage regression covers selection, row edit, header edit, rejected preview, failed save, discard and unchanged raw business/version/history snapshots. The existing atomic-save test now also edits before saving, ensuring one final durable auxiliary insertion. |
| RV-R21-02 | Fixed. Added-row DTO carries accepted server preview version. Initial restore seeds browser counters; addition application uses monotonic maximum versions. Browser regression: selection, accepted edit, child wait, reload, cancellation, first post-restore edit, final saved value. |
| RV-R21-03 | Fixed. Accepted BC captures shared header values and constraints into the held offer, retained draft and UI. Subsequent PUT_FROM reads the updated header. Both candidate and external multiple-row cases are covered, plus a later-row rejection that restores header values/editability and stages no prefix. Browser coverage checks visible computed header, readonly state, next child's parameter and final save. Header-offer refreshes no longer reset the addition owner's modal/child state. |
| RV-R21-04 | Fixed. Common session publication callback identifies commit versus ordinary close/rollback. Borrowed children publish only explicit commits immediately, updating the parent's published-session baseline as well. Uncommitted attributes stay isolated. Exception/cancellation after commit and parent discard retain committed DB/session state while dropping later transient attributes. |
| RV-R21-05 | External blocker remains, limited to native AddRowList exchange/acceptance. Re-search of supplied Java finds only getAddRowListTitle; XF310_AddRowList, AddRowListTable and ADD_SELECTED implementation are absent, and Function310.HTML is absent. Web extension fixtures are not native compatibility evidence. |

R11 shared-executor regressions explicitly distinguish a normal 99 Map handled by Session.executeFunction, XF000.callFunction's 99 close code with an unconditional explicit commit, and a caught child exception that still prevents commit. Existing lifetime/execution expectations were not weakened. The first clean gate (`.scratch/gate/e90cbf05213d.json`) caught a batch read-rule error Map incorrectly classified as normal 99 at an XF000 caller. Added explicit rule-error provenance to that screen's error-close result: direct screen callers still receive the source-backed 99 Map, while XF000 child failures retain the existing failure/rollback contract. The unchanged batch-navigation test and the normal-99/exception regressions now both pass.

Evidence files: `packages/storage/src/application-row-addition.test.ts`, `tests/e2e/detail-row-add.spec.ts`; related retained-frame/transaction regression coverage remains in `header-detail.test.ts`, `application-call-lifetime.test.ts` and `application-execution.test.ts`.

## Integration

Keep the optional accepted preview version/header-offer DTOs and rollback boundary when adapting R20's async RuleSteps. Retain commit/close/rollback publication reasons in shared constructor merges. Ordinary close remains deferred for borrowed aggregate children; explicit commit is not deferred to parent save. No ledgers, original source, other implementation worktrees, deployment or remote history were changed.

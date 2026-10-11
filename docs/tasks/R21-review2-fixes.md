# R21 review 2 escalation fixes

Resumed candidate `6960d247996d4269e0d1fd71a15e15c34e7aa625` in place. Review input: `../.orchestration/r21-1008b1-review2.md`. This is implementation self-check/disposition, not another independent review.

## Finding dispositions

| Finding | Disposition |
| --- | --- |
| RV-R21-06 | Fixed in `apps/web/src/AggregateEditor.tsx`. Deleting a row immediately retires its preview version. Responses must match both that live row version and the current draft/header generation before applying header values, constraints, row values or errors. Header input, replacement addition drafts and frame reload/cleanup advance the generation. Current previews still use the existing server-owned BC offer and save path. |
| RV-R21-01–04 | Earlier fixes preserved; review 2 confirmed their resolution. No storage/executor/source-contract changes in this escalation. Existing speculative SQL, restored versions, shared BC header state and explicit child commit/session regressions remain in the required gate's affected suite. |
| RV-R21-05 | Valid external native-evidence blocker, unchanged. The supplied revision lacks the AddRowList implementation/ADD_SELECTED dispatch and Function310.HTML body. Native import/acceptance needs those originals and a native fixture; Web-extension fixtures do not substitute for them. |

## Concrete regressions

`tests/e2e/detail-row-add.spec.ts` holds the real server response after processing, rather than fabricating an offer:

- Candidate addition → row edit → delayed successful reply → row deletion → newer header input → reply release. Assert the row stays removed, the header stays new, and final API reads show the new saved header with no detail insertion. This reproduces the previous candidate's overwrite to `元の見出し`.
- The same lifetime sequence with a genuine BC rejection. The removed row's delayed error cannot surface against the current draft; final save retains the newer header.
- A surviving row's newer header preview completes before its older reply. Releasing the older reply preserves both header/detail input through final save.

The scenarios wait for save to become enabled after release, ensuring the preview UI continuations have completed before asserting input preservation. Delay promises are released in `finally`.

## Acceptance / verification boundary

Criteria 1–6 retain the evidence matrix and native limitation in [R21-result.md](R21-result.md); [review 1 fixes](R21-review1-fixes.md) remain applicable. This change specifically strengthens criteria 4 (input/lifetime preservation), 5 (safe normal editing/errors), and 6 (delayed-response regressions). No ledger promotion, recursive delegation, deployment or remote push.

Verification authority is the clean committed tip's `.scratch/gate/<SHA-prefix>.json`, returned with its exact SHA/path in the worker handoff. The gate explicitly includes `detail-row-add.spec.ts`, `header-detail.spec.ts`, `call-lifetime.spec.ts` and `batch-list.spec.ts`, in addition to affected unit tests and any selector additions. R20/R11 integration glue, native distribution comparison, Mac operation and integration-tip full gate remain separate integration/evidence work, not parked fixable findings from this review.

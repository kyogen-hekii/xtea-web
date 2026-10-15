# 1014b1 independent integration review fixes

Implementation self-check for RV-INT-01/02/03 from `../../.orchestration/1014b1-integration-review1.md`, reviewed revision `9e179d61e10b029710517988ca842cfe4ea6d215`. Not an independent review verdict or full integration acceptance. E11/E12/E13/E22 criteria and their evidence are unchanged.

## Dispositions and regression proof

- **RV-INT-01:** `editDefinitionNodes()` now routes changed canonical ScreenField options through `screenFieldWithOptions()`, the ordinary form's transformation. It covers bulk-property and JSON editing, including nested fields edited by selecting an entire function/detail, without scanning or changing unknown native metadata. Unchanged options do not overwrite separately authored canonical captions. The model regression covers fields, columns, filters, batch fields, candidate fields and detail fields. The browser regression starts with form-authored `CAPTION(Old),HIDDEN`, applies bulk `CAPTION(New)`, checks caption/visibility, Undo/Redo, save/reload, native export/reimport and editing again through the ordinary form. Unknown native child preservation remains asserted.
- **RV-INT-02:** the identity-bearing document is now the common input boundary for every DefinitionEditor surface, not only the node panel. Existing WeakMap identities are materialized before scan/replace or other editors clone owners. This is an unpublished, editor-only upgrade until an actual edit, with the same identified history baseline as before. No business-ID rebinding fallback or ambiguity guard was added/relaxed. Browser regressions select a non-first metadata-free owner, edit through scan, preserve its existing ScriptEditor DOM/input, travel history and apply replacement. A second case keeps a colliding-ID owner selected while scanning System (ambiguous function owners remain intentionally excluded from scan results), proving that clone ownership does not depend on a unique business ID.
- **RV-INT-03:** option buttons expose a stable index-based `data-runtime-focus-key`, included by shared `focusIdentity()`. Same-name buttons no longer collide in launcher-local focus memory. The focus regression runs both without a provider and under the production-equivalent RuntimeFocusProvider, suspends/restores the second same-name choice, asserts focused/pressed index and verifies Enter replies `(false, 1)`.

The new RV-INT-01 browser and model tests failed before the fixes with stale caption/visibility; RV-INT-02's ordinary scan case failed by switching to XF000. Browser reproduction log: `.scratch/1014b1-review-before.log`. The provider-backed RV-INT-03 unit test failed before the index identity fix by focusing/pressing the first choice. Development browser check after correction: `.scratch/1014b1-review-after.log`. Final authority is the returned clean repair SHA's `.scratch/gate/<sha12>.json`, not these development checks.

## Evidence preservation and scope

The existing **full**, clean PASS at `9e179d61e10b` was copied without modification to:

- `../../.orchestration/gate-archive/9e179d61e10b-full.json`
- `../../.orchestration/gate-archive/9e179d61e10b-full.log`

Both archived files were byte-compared to the originals before running a new gate. The original `.scratch/gate/9e179d61e10b.{json,log}` files also remain untouched. A new quick gate uses the new repair SHA; full gate/integration decisions remain with the coordinator.

No known blocker or unaddressed RV-INT-01/02/03 finding. No delegation, ledger/main changes, remote operations, deployment or cleanup.

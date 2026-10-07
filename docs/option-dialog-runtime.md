# S22 — OptionDialog runtime

## Source contract

Read-only reference: `../.orchestration/sources/XeadDriver/src/xeadDriver/` (Driver public 1.3.34, `6c077773`, pinned in `docs/inventory/sources.json`). Distribution documentation is 1.3.36; `Session.HTML:241–246` is indexed in `manual-coverage.json` / `details.json`. This implementation is source-backed, not a new distribution GUI comparison or independent review.

- `XFOptionDialog.java:83–110`: append string options in order, including duplicates; invalid indices return `""`; row count; explicit width.
- `XFOptionDialog.java:112–142`: each request resets the result to -1, builds a new single-selection list initially selecting index 0, retains all options, and freezes automatic width on the first request until `setWidth(0)` resets it.
- `XFOptionDialog.java:156–173`: Enter or a mouse click returns the selected numeric index; window close retains -1. Empty-list Enter also returns -1.
- `Session.java:1366–1369`: every `getOptionDialog()` returns a new object, unlike InputDialog's reusable lifecycle.

## Implementation and intentional Web differences

`application-script-dialogs.ts` implements the full public API in the existing QuickJS VM. `setWidth` and both explicit/default width now travel through `scriptDialogSchema` and the common suspended-dialog DTO. There is no application-ID dispatch and no new execution engine. The existing non-public `clear()` Web extension remains; the Java source has it commented out, so it is not used as acceptance evidence.

Swing uses font metrics plus 30 pixels and screen centering. The Java-free Web adapter estimates automatic width as 8 CSS pixels per Latin glyph / 16 per other code point plus the source's 30-pixel allowance. It retains the source's first-request caching and `setWidth(0)` reset. `Modal.width` uses the requested width, a 220-pixel usable-control minimum, and a viewport-minus-32-pixel maximum. Thus small/negative widths are safely clamped, large text wraps, and large dialogs scroll instead of overflowing. Pixel-identical fonts, fixed row heights and non-resizable Swing dimensions are deliberately not reproduced.

`ExecutionOption.tsx` preserves existing mouse/button callers, with an accessible pressed-state button group and roving focus. First option is selected/focused for every request, including repeated titles. Up/Down/Home/End change selection; Enter confirms the focused numeric index. Close, Escape and Cancel return -1 without aborting the enclosing script. Empty-list Enter uses the focused Cancel control to return -1. Space and visible help/cancel controls are Web accessibility additions. Browser reload restores the authoritative pending request and resets UI selection to the first option; it does not replay script statements or uncommitted writes. Process restart is not live-VM restoration.

Option replies reject out-of-range/noninteger choices, invented values, unrelated actions or selection DTOs, and cancel-with-choice. The common run owner, step ID, identical-replay and stale-different-reply checks remain authoritative. Invalid replies leave the pending request and transaction untouched.

## Checklist / evidence locations

The verdict for a committed revision is `.scratch/gate/<12-character-sha>.json`, produced with `npm run gate -- --spec tests/e2e/option-dialog.spec.ts`. This document maps evidence; it does not substitute for that verdict.

| S22 criterion | Implementation | Focused evidence |
| --- | --- | --- |
| 1 — complete API | `application-script-dialogs.ts` OptionDialog | `application-option-dialog.test.ts`: complete API; widths/reset |
| 2 — duplicates, freshness, repeat/reset, numeric/cancel results | same VM class; `ExecutionOption` keyed by pending step | complete API test in two definitions; browser duplicate-index, repeat-title, mouse, empty Enter and cancel cases |
| 3 — meaningful explicit/default width, responsive accessible keyboard controls | `execution.ts` width DTO; optional `Modal.width`; `ExecutionOption`; option CSS | unit cached/default/reset width checks; browser narrow vs 620px, mobile overflow, Up/Down/Home/End/Enter/focus and close/Escape/Cancel |
| 4 — VM/transaction/owner lifetime and available non-XF000 owners | existing `ScriptExecution.dialog/control/reply`, with option-only reply validation | `application-option-dialog.test.ts`: restore, provisional write, once-only commit, forged/stale/replay/owner/cancel; `application-option-rule.test.ts`: XF100 async row read, XF200 record read/parent cancellation, XF300 header read |
| 5 — genericity and source-backed differences | generic shared definitions and DTO | `tests/fixtures/option-dialog.ts`: renamed definition with extra table, extra field and renamed menu; `tests/e2e/option-dialog.spec.ts`; this record |

### External owner boundary

The supported suspended owners exercised here are XF000, XF100 async list reads, XF200 retained record rules and XF300 retained header rules. A synchronous direct list-query route is not an interactive owner; use the existing execution `selectionQuery` action, as the XF100 test does.

The `application-option-rule.test.ts` atomic-owner probe confirms rollback and an explicit refusal: the common atomic TableEvaluator mutation callback still rejects transaction changes, function calls **and dialogs** in `application-execution.ts`'s async `__control` bridge (`evaluators.inOperation` guard) (`TableEvaluatorの更新ルール内では取引の確定・取消・対話呼出はできません。`). Allowing a wait there requires the mutation/savepoint owner to support suspended interactive execution; changing that transaction contract is outside OptionDialog ownership. This is a concrete remaining platform owner dependency, not an unsupported OptionDialog method or an alternate-engine deferral. Integration adds R09 XF110 retained navigation. `application-batch-navigation.test.ts` covers OptionDialog confirm/cancel during BU entry, PREV/NEXT, draft and pending-write retention. R10/R11 batch/write phases, XF290 (R15–R16), XF310 (R20–R22) and XF390 (R23–R24) still need their owners; atomic evaluator suspension belongs to S08. These boundaries do not prevent the five unblocked checklist criteria for currently available suspended owners, but full cross-owner/distribution parity remains unverified.

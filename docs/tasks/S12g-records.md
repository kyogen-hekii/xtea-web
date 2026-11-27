# S12g records

Base `0219de38`, shipped workspace host ON. Explicit legacy fixtures stay separate.

| Change / investigation | Consumer | Regression |
| --- | --- | --- |
| Unloaded XF300 cancel and pending owner work | Session read after peer commit | `header-key-input.spec.ts` W1a switched/legacy |
| XF310 DELETE and evaluator checkpoint routing | Retained InputDialog/OptionDialog before and after write | Compound/date DELETE cases in `input-dialog.spec.ts` and `option-dialog.spec.ts` |
| Prompt child restoration and error notice | Preview input and XF290 read/reference prompts | RV-S23 and XF290 InputDialog cases |
| Virtual-field error presentation | Retained XF200 edit/reload | `r14-record-controls.spec.ts` RV-07 |
| Approval conflict retirement | Borrowed XF310 and external detail revisions | `aggregate-review.test.ts` 11a RV-03; existing approval consumers |

## Disposition

| Assigned blocker | Result |
| --- | --- |
| XF300 unloaded wait (1) | Closed. Retire an admitted root read/display wait without rolling back its SQL tail. The initial NULL catch still rewinds before detail BR; cancel preserves the subsequent pending B and does not merge it. Explicit legacy control also passes. `XF300.java:1147–1177,1192–1205`. |
| XF310 compound/date InputDialog DELETE (2) | **Open: coordinator ruling on receipt oracle.** Both original assertions still expect zero total commits after the first AD cancellation. That invocation already ran a successful CHECK, so it has one receipt before DELETE begins. `XF310.java:103–107` dispatches CHECK; `1764–1769` commits the non-closing CHECK tail. The AD exception rolls back DELETE, not that earlier checkpoint (`1930–1954`, `1094–1100`). A temporary probe changing only the first AD total from 0 to 1 passed both complete cases, including unchanged SQL/history/version and later BD/AD outcomes. Reverted the probe; recommend asserting one receipt before DELETE and the same one on cancellation. |
| Preview canceled prompts (2) | Closed. During retained SubList CHECK row validation, the XF000 prompt sees the existing checkpoint refusal contract and can open its own retained dialog. The enclosing CHECK still runs real BU rules and can checkpoint at its tail. Both plain Map99 and MENU restore paths pass. |
| Web/imported XF290 read/reference prompts (2) | Closed. A thrown InputDialog prompt publishes its diagnostic with error severity on the reoffered parent; normal Map99 remains separate. |
| Composite/date OptionDialog atomic DELETE (4) | Closed. An automatic XF310 DELETE tail reached from an active Evaluator write does not publish the child prefix independently. CHECK discards the atomic child effects; WRITE publishes with the outer checkpoint. Ordinary DELETE and authored explicit checkpoint controls remain separate. |
| XF200 virtual-field validation (1) | Closed. CHECK leaves the selected tab in place; SAVE still reveals the field's error tab, as in the explicit legacy path. |
| 11a RV-03 external approval conflict (1 unit) | Closed. The single-pager fixture manually rolls back its clean transaction to admit the peer write. It now restores the cancellation savepoints that its rollback destroyed, so the stale Yes is refused and the exact owner can retire. Real workspace behavior and all original state/receipt assertions are unchanged. |

The containing InputDialog run also exposed a setup race: the changed-ID nested prompt's positive seed now uses its own tab and asserts the real response, without changing its runtime assertions.

## Evidence

- Baseline reproduced 11 browser failures with the initial selector (it did not select `ImportedDate`) and the 11a unit failure. Focused after fixes: 11/11 browser, including both explicit W1a lanes, and 1/1 approval unit. The uncommitted receipt-oracle probe passed 3/3 (both DELETE cases and the isolated seed case).
- Final containing browser runs, one worker on port 4442: `header-key-input` and `r14-record-controls` **44/44**, `option-dialog` **83/83**, `input-dialog` **54/56**. Total **181/183**; only the two receipt oracles above remain red.
- Containing units: **421/421** across five files; direct consumers **668 passed + 4 expected failures** across six files. No ordinary guard hits. The consumer recorder logged two deliberate retained CHECK child refusals and two Session TableOperator probes. Build and `npm run check` passed (0 errors, 19 warnings). No default-host override was used. Local logs: `.scratch/s12g-records/`.

# S12f records

Base `d4ba206b`. Physical S12c CSV row numbers (header = 1); the supplied title for 385 is in `native-binary-blob.spec.ts`, 640 in `r14-record-controls.spec.ts`, and 644 in `r18-header-calls.spec.ts`. Select exact CSV titles rather than the shorthand file mapping in the assignment.

| Change | Consumer / invariant | Selected regression |
| --- | --- | --- |
| Settle XF200 native faults and AC/AU/AD close at the shared boundary; keep recoverable veto scoped | Record CREATE/UPDATE/DELETE, history and row revisions on rollback | `application-frame-transactions.test.ts` native action matrix; `record-phase-veto.spec.ts` rows 661/663 |
| Carry a real child rule fault, not an ordinary Map99, back to the post-insert action | Configured XF110/XF310 successor and failure notice without undoing the already committed insert | `record-continuation.spec.ts` rows 646–648, 657–658; retained frame and aggregate consumers |
| Preserve the XF300/XF100 draft on prompt cancel or exchange error | Filter editing, accepted remap, relist and linked child refresh | `header-prompt.spec.ts` 261, `multi-row.spec.ts` 376–377, `r18-header-calls.spec.ts` 643–644; `application-borrowed-main-list.test.ts`, header and aggregate consumers |
| Inherit evaluator context into InputDialog and scope plain Map99; marshal borrowed wire values losslessly; block explicit checkpoint inside the scoped SubList CHECK | Before/after DML callbacks, exact Long, nested cancellation/MENU, CHECK vs SAVE | `input-dialog.spec.ts` 292–294, 305–307; `application-input-dialog-callers.test.ts`, `workspace-dialog.test.ts`, `application-borrowed-batch.test.ts` |
| Project authored XF110 list buttons and XF310 live Map when presenting actions | Keyboard/click OUTPUT, existing offered action and focus | `keyboard-controls.spec.ts` 359/362; retained batch/list/aggregate consumers |
| Isolate setup/observer Sessions, avoid duplicate BLOB trace keys and record the independent numbering boundary | Record prompts, IMAGE wait without caller commit, BLOB/empty/NULL | `r14-record-controls.spec.ts` 632/640, `native-binary-blob.spec.ts` 385 |

## Row disposition

All 23 assigned rows closed on a built forced-ON host and passed again on the switch-OFF host. No rows remain open, deferred, or reclassified.

| CSV row | Disposition |
| --- | --- |
| 261 | Closed: XF300 filter draft survives cancellation and mapping failure without rereading the parent. |
| 292 | Closed: XF000 evaluator's inserted row survives nested prompt cancellation; restore and exact reply checks pass. |
| 293 | Closed: XF110 CHECK does not let a prompt child settle the scoped trial work; SAVE produces one durable effect. |
| 294 | Closed: retained XF310 CHECK commits only the real BU effect, and SAVE separately commits the edited records and its own effect. |
| 305 | Closed: preview child normal99 returns to the parent, with no error diagnostic. |
| 306 | Closed: preview child normal99 carries the MENU route without a checkpoint. |
| 307 | Closed: exact Long and offered candidate identity survive cancel, reload, and PUT. |
| 359 | Closed: XF110 OUTPUT is offered and works through click and keyboard. |
| 362 | Closed: XF310 OUTPUT availability follows the live rule Map, and click/key and pending checks pass. |
| 376 | Closed: code 10 relists immediately; aggregate field exchange keeps the draft and a separate Session observes the saved row. |
| 377 | Closed: XF100 survives cancel, reload and mapping error with no parent requery or VM replay; the child query is attributed to its offered step. |
| 385 | Closed: unique per-invocation trace keys avoid out-of-band deletes; exact BINARY/BLOB, empty and NULL oracles pass. |
| 632 | Closed: XF200/XF110 preserves tab, controls and draft; initial Map99 does not display XF110 Main on the switched host. |
| 640 | Closed: IMAGE preview/select/cancel/reload keep caller work pending; only numbering advances independently. |
| 643 | Closed: ordinary XF300 launch retains tab-20 link edits, child reload and source-specific refresh. |
| 644 | Closed: imported definition round-trip retains link calls in NONE row mode. |
| 646 | Closed: XF110 successor error shows the diagnostic without revoking committed insertion or changing the parent result. |
| 647 | Closed: XF310 successor CHECK and SAVE have distinct receipts; the caller keeps its own result Map. |
| 648 | Closed: XF310 successor error preserves committed insertion and shows the diagnostic. |
| 657 | Closed: continuation recovers after reload and cancellation preserves the earlier save. |
| 658 | Closed: post-insert child opens only after commit and returns to the list. |
| 661 | Closed: XF200 create veto preserves phase order, replay and rollback, with retry. |
| 663 | Closed: XF200 update veto preserves phase order, replay and rollback, with retry. |

Oracle corrections apply only to forced ON. `XF310.java:1646,1662–1668,1764–1769` runs BU on CHECK and commits unless closing, but skips generated header DML. Row 294 uses separate CHECK and SAVE effect keys and checks the exact CHECK history/version delta while all business tables stay unchanged; row 647 counts the CHECK receipt. `XF110.java:447–452` returns the initial Map99 before showing Main (632); parent assertions remain. `Session.java:1980–2002` and `XFTableOperator.java:669–675` place numbering on the auto-commit connection (640); the journal and no-caller-commit oracles remain. The OFF assertions are retained.

## Staged verification

Read the gate marker before testing. Local logs and exact selector results are under `.scratch/s12f-records/`. The force override was temporary; the default remains OFF. No guards were removed.

| Stage | Result | Guard hits |
| --- | --- | --- |
| Focused ON, native action and InputDialog cases | 60 passed | 0 |
| Containing unit files ON | 222 passed / 3 files | 4 deliberate negative controls |
| Same files OFF | 222 passed / 3 files | 4 deliberate negative controls |
| Affected consumers OFF (borrowed Main/SubList, aggregate review, grouped updates, header calls/detail) | 180 passed / 6 files | 4 deliberate negative controls |
| Build and exact browser rows ON | Build passed; 23 passed | 0 |
| Exact browser rows OFF | 23 passed | 0 |
| `npm run check` after override removal | Passed (0 errors, 19 warnings) | — |

Zero ordinary-path hits. Each containing run's four hits are two intentional `retained CHECK child` refusals and two Session TableOperator projection probes in `application-frame-transactions.test.ts`. The consumer hits are four Session TableOperator projection probes in `application-aggregate-review.test.ts`.

## Fix round (base `153fd473`)

| Finding | Fix and direct consumer | Tests | Result |
| --- | --- | --- | --- |
| RV-01 | Gate retained row hiding on an actual approval path, not an authored button. Keep component staging/undo and directly approved removal distinct. Consumers: ScriptLauncher retained XF310 and direct aggregate editors. | `AggregateEditor-race.test.tsx`: staging and restored draft → undo → SAVE with an offered `REMOVE_ROW`, also actual approval vs missing callback. `workspace-requests.test.tsx`; `aggregate-review.spec.ts`: child draft undo and borrowed approval. | Fixed. Unit cases and OFF retained child browser undo passed. Borrowed definition-button No/closing No passed both modes; the row-action regression is corrected in the follow-up below. |
| RV-05 | Decide in `sessionApi` for both methods. The current view's preview outranks explicit or view-bound independent callbacks. Consumers: XF000 bridge, borrowed RuleExecution, aggregate CHECK and independent numbering. | `application-aggregate-numbering-delete.test.ts`: direct BU and XF000 child perform get → set → get; verify the public counter and full journal at CHECK/cancel and the exact three transitions after SAVE. Consumer numbering, borrowed list and SQLite workspace units; existing numbered IMAGE browser case. | Fixed. Unit cases and numbered IMAGE browser passed ON/OFF. Outside preview, independent numbering still follows `Session.java:1980–2025`. |
| RV-08 Web draft veto (`fc4f91a3`) | Restore the explicit grid-draft path removed from the switched presenter. Authored `REMOVE_ROW` still validates then asks for approval; hide it only once queued. Remove stale draft-validation errors before a new selected-row command. Consumers: retained grid, native approval and CHECK/SAVE. | Full `aggregate-review`/`header-detail` ON/OFF, native approval and close-only controls. | Fixed. Both RV-08 cases pass unchanged in both modes. |
| Concurrent child edit (`51fb06ab` exposed the cross-Session gap) | Preflight offered keys against the committed image before writing and keep the submitted draft on a 409. Explicit reload refreshes only an admitted, clean root with no other waits or staged outputs. The merge check still handles races after preflight. | Full `header-detail` ON/OFF; real SQLite refresh control checks a peer commit, no new receipt, and no loss of pending SQL or output; public TableOperator smoke ON/OFF. | Fixed. The existing conflict, draft retention, reload and subsequent SAVE assertions all pass unchanged. |
| W1c CHECK approval regression (`a6570615`) | The Web launcher explicitly marks its grid CHECK; admit the marker only on an offered grid-draft editor. Unmarked CHECK still translates deletion intents into native `REMOVE_ROW` approval, including explicitly selected NEW rows. | W1c bisection, containing units and both browser specs ON/OFF, affected consumers OFF. | Fixed. W1c 24/24 ON; all five former failures pass in both containing runs. Browser assertions unchanged. |
| W1f detached XF110 oracle | Expect batch Main with no rows selected and an enabled NEXT. Keep runtime recovery confirmation, cancellation, finish, and zero persisted detail rows unchanged. No runtime change. | Exact parent/candidate pair; full `workspace-aggregate-addition.test.ts` ON/OFF; aggregate HTTP consumers OFF; `workspace-aggregate-children.spec.ts` detached XF110 owner/runtime. | Fixed: 40/40 each mode; 2/2 browser; consumer exception below. |
| Removal follow-up (`54655bb4`) | The workspace dispatcher selects `stage-removal` only for the Web draft affordance without an offered authored `REMOVE_ROW`. Internal native `remove` always uses approval when validation permits it, even with no source ID. Hide deleted rows only on the actual approval path or after direct approval. | Parent Yes/Escape; full `aggregate-review.spec.ts` and `header-detail.spec.ts` ON/OFF; native approval, aggregate, model and Web units. | Fixed. Yes/Escape and the motivating row 234 pass ON/OFF with unchanged browser assertions. |

Initial fix round: 24 focused ON; 197 containing ON and 197 OFF; 149 direct consumers OFF. Build and check passed. Browser: 3/5 ON and 4/6 OFF before the approval follow-up.

The motivating change is WIP `54655bb4`, `docs/tasks/S12e-retained.md` “Prompt exchange group checkpoint” / change-to-consumer table, physical row 234: `header-detail.spec.ts` “common child XF310 shows later-rule failure, retains drafts across browser restoration, CHECKs and retries an atomic removal/update”. The fixture has no authored `REMOVE_ROW` action; it uses the Web convenience gesture and keeps the draft visible. `XF310.java:2161–2203,2265–2267` runs BD validation, asks for confirmation on an admitted native command, and queues/removes the row only after Yes. It does not use a source ID to decide whether to ask.

Follow-up verification: parent `b35ea779` built, Yes/Escape **2/2** (detached `review-wc-c`, port 4447). Final build and `npm run check` passed (19 warnings, 0 errors). Focused ON units **21**; consumers OFF **475 passed + 4 expected failures** across five files. All three target browsers pass in both full-file runs. Full files OFF: **14/14** (`aggregate-review` 11/11, `header-detail` 3/3). Full files ON: **11/14** (`aggregate-review` 9/11, `header-detail` 2/3). A detached `153fd473` build reproduced all three ON failures at the same assertions: ordinary and child RV-08 expect `削除予定` after the BD veto, and the concurrent-child-edit case expects `別の画面` but receives `Not committed; pending work retained.` Those three were resolved in the later follow-up above. No ordinary guard hits; four deliberate Session TableOperator projection probes in the final OFF consumers. Logs: `.scratch/s12f-records/follow-*`.

Final three-case follow-up: `fc4f91a3` removed `stageAggregateGridRemoval` (the S12c path restored by `c952c49b`) and routed the grid action through immediate BD/approval. `51fb06ab` moved the concurrent child update to an actual peer tab; the retained image could no longer detect it through its local revision check, so SAVE first saw it at merge. The correction makes that an offer-validation refusal, not a different message for a parked merge conflict. An explicit refresh does not run a new execution or discard unpublished caller work. No browser assertions changed.

Final build and `npm run check` passed (0 errors, 19 warnings). The two complete browser files passed **14/14 ON and 14/14 OFF**. Close-only and public SQL regression browsers passed **2/2 ON and 2/2 OFF**. Producer units: **112 passed and 2 failed each mode**, counting the new clean-root proof run separately on ON. The two unrelated `W1f real aggregate add XF110` tests reproduced unchanged at detached `153fd473`: the offered kind is `batch`, while the test expects `selection`. OFF direct consumers: **471 passed, 4 expected failures**. Zero ordinary-path guard hits; four deliberate Session TableOperator probes in direct consumers. Logs: `.scratch/s12f-records/three-*`.

W1f follow-up: the expectation came from `526c1d5a`. Detached focused runs confirmed **2/2** on `e07d2f9f` and **0/2** on its child `db590395`, which introduced the typed batch Main offer when NEXT is enabled. This matches `XF310.java:2367–2373` (CALL_TO_ADD invokes the child normally), `XF110.java:427–450` (list and display Main), and `XF110.java:1276–1289` (NEXT requests SubList). The fixture's `newFunction(..., 'XF110')` has NEXT, so `selection` was stale, not a runtime defect.

Final W1f evidence: focused ON **2/2**; containing file **40/40 ON and 40/40 OFF**; related detached owner/runtime browser **2/2**; build and `npm run check` passed (0 errors, 19 warnings); no guard hits. Broader OFF consumers: **61 passed, 5 failed**. The five failures in `apps/server/src/aggregate.test.ts` post a CHECK containing delete intents and expect `aggregateRemovalApproval`, but the current runtime returns `aggregate`. The exact W1c subset was **24/24** at `153fd473`. The W1f commit changed only the separate test; the W1c runtime regression is fixed below. Logs: `.scratch/s12f-records/w1f-*`.

W1c follow-up: the bisect midpoint `2f1315a0` passed **24/24**, ruling out it and the earlier `9149600e` as the start of the observed regression. Its immediate successor `a6570615` regressed to **19/24**: it applied Web grid staging to all retained CHECK packets. The switch is now per admitted action, not per workspace host. The Web staging path does not translate reversible draft deletes into a native gesture; the existing native path still validates and asks before queueing, as in `XF310.java:2174–2203` and `2265–2267`. No test oracle changed.

Final verification: **343/343 ON and 343/343 OFF** across `aggregate.test.ts`, `workspace-aggregate-addition.test.ts`, `AggregateEditor-race.test.tsx`, `application-aggregate-numbering-delete.test.ts`, and `sqlite-session-workspace.test.ts`. OFF direct consumers: **494 passed and 4 expected failures** across seven files. Full `aggregate-review.spec.ts` and `header-detail.spec.ts`: **14/14 ON and 14/14 OFF**, including Yes/Escape, row 234, both RV-08 cases, and concurrent child edit. Build and `npm run check` passed (0 errors, 19 warnings). Zero ordinary guard hits; four deliberate Session TableOperator probes in the OFF consumer run. Logs: `.scratch/s12f-records/w1c-*`.

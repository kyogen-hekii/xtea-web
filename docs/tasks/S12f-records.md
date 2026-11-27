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
| RV-01 | Gate retained row hiding on an actual approval path, not an authored button. Keep component staging/undo and directly approved removal distinct. Consumers: ScriptLauncher retained XF310 and direct aggregate editors. | `AggregateEditor-race.test.tsx`: staging and restored draft → undo → SAVE with an offered `REMOVE_ROW`, also actual approval vs missing callback. `workspace-requests.test.tsx`; `aggregate-review.spec.ts`: child draft undo and borrowed approval. | Fixed. Unit cases and OFF retained child browser undo passed. Borrowed definition-button No/closing No passed both modes; pre-existing row-action fixture mismatch below. |
| RV-05 | Decide in `sessionApi` for both methods. The current view's preview outranks explicit or view-bound independent callbacks. Consumers: XF000 bridge, borrowed RuleExecution, aggregate CHECK and independent numbering. | `application-aggregate-numbering-delete.test.ts`: direct BU and XF000 child perform get → set → get; verify the public counter and full journal at CHECK/cancel and the exact three transitions after SAVE. Consumer numbering, borrowed list and SQLite workspace units; existing numbered IMAGE browser case. | Fixed. Unit cases and numbered IMAGE browser passed ON/OFF. Outside preview, independent numbering still follows `Session.java:1980–2025`. |

Verification: 24 focused ON; final containing evidence 197 ON and 197 OFF (184 storage and 13 Web each; the Web file was rerun after extending the restored-draft case); 149 direct consumers OFF. Build and `npm run check` passed (19 warnings, 0 errors). Browser: 3/5 ON, 4/6 OFF. No guard recorder hits in any stage.

Browser blocker outside RV-01: the injected `11a borrowed REMOVE_ROW: Yes` / `Escape` cases time out in both modes waiting for `submitted`, before row hiding is evaluated. The trace confirms the source-less row request reached the fixture. `153fd473` already returns a staged removal directly for `action.source === undefined && !prepared.diagnostic` instead of emitting approval; the fixture awaits an approval before signaling `submitted`. This branch and the browser assertions were left unchanged. Logs: `.scratch/s12f-records/fix-*`.

# S12f — reports and checklists

Base `d4ba206b`, public switch OFF. IDs below are physical CSV lines (header at 1). The CSV/Area C handoff takes precedence over shifted spec references.

| Change to audit | Consumer | Test evidence |
| --- | --- | --- |
| Report error/diagnostic handoff and report-local SQL/output | XF290/XF390, XF200 CALL, Script/Input/Checklist/Option waits and replay | `application-report-error-return.test.ts`, `application-evaluator-report.test.ts`, `malformed-report`, `report-transactions` |
| Report CALL_TO_ADD setup and real output delivery | Ordinary XF310, detached report, return routing | `workspace-aggregate-addition.test.ts`, `report-pdf`, `return-routing` |
| XF310 CHECK vs SAVE lifecycle, CHECK side effects and scoped cancellation | Retained checklist and Evaluator; pending SQL, checkpoint, no replay | `application-aggregate-review.test.ts`, `application-frame-transactions.test.ts`, `check-list` |

## Source audit and implementation

- **Report exception handoff.** `XF290.java:138–159,315–354` and `XF390.java:179–199,493–531` distinguish the error notification and JDBC rewind from the returned 99 Map. Switched execute-level definition/render catches now queue a bounded diagnostic outside the guest Map. The next retained record or script dialog projects it once, alongside any authored message. Reload and exact reply replay preserve that offered diagnostic; the subsequent dialog starts clean. Terminal policy/VM/Map faults still use their original failure paths.
- **Report 99 transaction and output.** Native rendering is tested on `isClosing`, not on the return code (`XF290.java:138–145,392–425`; `XF390.java:179–186,567–599`); native helper catches already rewind (`XF290.java:665–713`; `XF390.java:1051–1056,1183–1219`). Keep those helper paths, including legitimate PDF generation and the later blocks' pending effects. Mirror the existing Web child-local rollback for a plain authored 99 in the switched coordinator; do not rewind the enclosing owner or Session attributes. At a non-report root's 99 delivery, withhold only unreceipted report outputs, not bytes published by a real checkpoint.
- **Detached report.** The standalone XF310 test opens a real frame, then sends its returned owner and a fresh attempt on `/aggregate/add` when the frame supplies that authority. The OFF fixture and assertions stay unchanged.
- **Checklist.** `XF310.java:102–106,1622–1624,1661–1669,1764–1769` calls BU before the CHECK-only branch and commits when not closing; `XF310.java:1155–1160` delegates to `Session.java:3297–3328`. The fixture's BU invokes `TableEvaluator.insert(false)`, not the editor's generated UPDATE. `XFTableEvaluator.java:506–569,694–716` runs BC before checking the key; on a duplicate it marks the key, returns zero, and does not fire AC. Thus keep the CHECK effects, assert exact rows/audit/versions immediately after CHECK, and keep those bytes as the baseline at every SAVE wait. On the switched SAVE the authored repeat must prove its exact duplicate keys and unchanged values, then acknowledge the refused repeat (not fake a second AC wait). Compare final audit/version totals to the original baseline. OFF retains its actual first-write AC wait and original no-effects CHECK oracle.

## Row dispositions

| IDs | First forced-ON failure at `d4ba206b` | Final |
| --- | --- | --- |
| 367, 371 | Retained XF200 dialog missing the malformed-report diagnostic. | Closed, ON/OFF. |
| 368, 372 | Input prompt replay returned only `Caller message`. | Closed, ON/OFF. |
| 369, 373 | Checklist missing the malformed-report diagnostic. | Closed, ON/OFF. |
| 370 | Option dialog missing the malformed-report diagnostic. | Closed, ON/OFF (legacy option also passed as a control). |
| 675 | Standalone XF310 `/aggregate/add` refused because the frame authority was absent. | Closed, ON/OFF; actual PDF bytes and parent restoration still asserted. |
| 678, 681, 684 | Authored 99 leaked report-local INSERT into the parent's later checkpoint. | Closed, ON/OFF across XF290 and modern/legacy XF390. |
| 686, 688, 690 | Nested ordinary fault returned 99 but advertised an unreceipted report in the enclosing XF000 result. | Closed, ON/OFF across all three report variants. CSV 690 is `report-transactions` RV08 legacy ordinary, not the shifted `return-routing` reference. |
| 105 | SAVE wait compared committed CHECK effects to the pre-CHECK snapshot; a repeated insert also cannot fire AC. | Closed, ON/OFF; XF110 ran alongside as a control. |

**15 closed, 0 remaining/reassigned.** Raw artifacts: `.orchestration/s12f-reports/`.

| Stage | Evidence |
| --- | --- |
| Focused ON | 56 report/Evaluator unit cases passed; initial assigned browser repro 0/16 (includes legacy-option control); checklist then 1/1 after source audit. |
| Containing files | Three report/rule unit files, 231/231 each ON and OFF. |
| Consumers OFF | 56 checklist/aggregate and 4 report consumer tests passed. A wider four-file pass exposed 25 pre-existing non-report failures: 22 private `5a` record SQL/version assertions and three HTTP aggregate removal/XF110 offer assertions. Reproduced all 25 with `application-execution.ts` restored to `d4ba206b` (22 other focused cases passed). Ten report regressions initially seen in the wider pass were fixed and covered by the final containing-file runs. |
| Built-host browser | Final 17/17 ON and 17/17 OFF at port 4443 (all 15 assigned rows plus legacy option and XF110 controls), one Playwright worker. Zero ordinary guard events in the final recorded unit and browser runs. |

`npm run check` and `git diff --check` passed with the force override removed. Public switch remains OFF.

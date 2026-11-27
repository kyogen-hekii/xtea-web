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

## RV01 parent-error follow-up

| Change | Consumer | Evidence |
| --- | --- | --- |
| Distinguish a report helper's returned Map99 in the current rule from an escaping fault | XF290/XF390 retained report root and nested call; byte/diagnostic publication and retained Session receipts | Two RV01 `parentError` cases, full `argument-contracts`, option/checklist/report transaction controls, direct report/list/presentation consumers and the isolated frame-transaction run |

A native report helper catch can return 99 with a rendered PDF (`XF290.java:138–159,665–713`; `XF390.java:179–199,1051–1056,1183–1219`). `XF000.java:481–496` distinguishes successful Map adoption from an exception escaping the call. The borrowed report dispatcher now tracks a returned helper Map99 in the current caller rule only. After a retained resume, a helper catch in that same caller can finish normally with Map99, its diagnostic and registered outputs. A standalone resumed fault, execute-level fault, or terminal host refusal does not gain this treatment. A later rule cannot inherit earlier handling. No fixture-specific selection or browser assertion change. New direct workspace-root controls cover all three report variants: a resumed fault without a returned report Map still fails, replays exactly, suppresses output and leaves only its earlier committed SQL/audit/versions.

Focused browser: **2/2**. A contiguous full run hit a teardown `401` and cascaded after 127 passes. The complete default-host spec then passed **288/288** across three fresh-host shards (96 each, 288 distinct case IDs, one worker per run). Controls: **24/24** option/checklist/report transactions and **5/5** uncaught Evaluator reports. Direct unit consumers: **473/473** across five files, including `application-report-error-return` and all three new negative controls. The isolated frame-transaction retry completed: **195/195**, with four expected private guard probes. No browser or direct-consumer guard hits. Build, `npm run check`, and `git diff --check` passed. Logs: `.orchestration/s12f-reports/rv01-*`.

## Argument-contracts cutover verification

| Change | Consumer | Evidence |
| --- | --- | --- |
| Adopt the configured workspace host's report diagnostics and output contract | XF290/XF390 Map adoption, nested reports and receipts | Entire `argument-contracts` spec; option/checklist/report transactions |
| Assert receipt-backed Session prefix and the native XF110/XF310 close timing | RV01 and RV-07 retained owners and their callers | Focused RV01/RV-07, full spec; report, frame and presentation unit consumers |

Merged the default-host cutover at `0219de38`. This spec now asserts the shipped workspace behavior directly. Its W1h retry-authorized host also explicitly selects the workspace graph; there is no legacy host in this spec.

- **RV01:** Assert the whole checkpoint attribute snapshot (`{ checkpoint: 'parent' }`) during the retained wait. Exact equality rejects every post-receipt attribute leak (`Session.java:3297–3328,4289–4298`). All later business and artifact assertions remain in place.
- **RV-07 main:** Verify the same shown XF110 list is retained after the cancellation and exit it before checking the existing `01` timing, live Map/adoption and parent effects (`XF110.java:751–784,5857–5871`).
- **RV-07 aggregateWrite:** Verify the UPDATE's final `20` stamp and rewind of the exact pre-SAVE records/versions. Preserve the independent live `21`, held entry and Map identity checks (`XF310.java:1086–1091,1744–1749,1764–1769,1155–1160`).

Two previously masked RV01 `parentError` failures remain for coordinator disposition. After the approved snapshot check succeeds, the direct XF290 root returns `failed` instead of the spec's workspace expectation `completed`. The resumed helper already renders, but `BorrowedXf000Execution.#run` emits a terminal result for a root `reportContinuationFault`; the existing legacy-store unit oracle (`application-report-argument-contracts.test.ts`) also distinguishes direct-root failure from a borrowed Map99. Native XF290 returns its Map and can still browse after a helper catch (`XF290.java:138–159,315–354,670–713`), but does not specify Web run status or download publication. Neither root-failure policy nor the unapproved browser completion/PDF assertions were changed.

Verification at port 4443 with one worker: **286/288** default-host `argument-contracts` (only the two RV01 cases above), **24/24** option/checklist/report-transaction controls, and **1/1** explicit legacy W1a in `header-key-input` (`switch=false`). The focused RV01/RV-07 run was **11/13**, including the two unchanged `priorTerminal` controls. All selected browser runs recorded zero guard events. Direct presentation/list/report unit consumers passed **177/177** across four files, and the six focused legacy `parentError` unit controls passed. The optional expanded frame-transaction run timed out without a verdict. Build, `npm run check`, and `git diff --check` passed. Evidence: `.orchestration/s12f-reports/cutover-{full,controls,legacy-explicit,focus}.json` and `cutover-{direct,root-oracle,build,check}.log`.

## Argument-contracts follow-up (pre-cutover)

| Group | Consumer | Verification |
| --- | --- | --- |
| W1h retained query checkpoint and replay | Owner/runtime XF100 query, automatic single and explicit multi-selection | Focused W1h; `runtime-presentation-{service,endpoints}`, `application-list-continuation`, full `argument-contracts` ON/OFF |
| RV01 published Session and report provenance | Report caller after real checkpoint, recoverable 99 and terminal guard | Focused RV01; `application-report-error-return`, option/checklist/report transactions |
| RV17 query exhaustion | Deferred XF100 read owner, host retirement on VM failure | Focused RV17 and full `argument-contracts` ON/OFF |
| RV-07 Map close | XF110 main and XF310 update ending; both Map and SQL boundaries | Focused RV-07, `application-frame-transactions`, full `argument-contracts` ON/OFF |

### Three-checkpoint reproduction

The 17-case probe includes W1h's passing closed control; each was forced ON with a newly built host and one worker. Results: `b35ea779` 5 pass/12 fail (all W1h pass); `d4ba206b` 1 pass/16 fail; `153fd473` 1 pass/16 fail. RV01, RV17 and RV-07 predate the S12e merge. Raw results: `bisect-<sha>.json`.

- **W1h (four fixed, both modes):** Devin `7d2bb177` required a current dialog even for an admitted exact list-query replay; keep that current-offer requirement for reference queries, but preserve the original retained list contract behind `queryFunction` and the existing exact query fingerprint. `b1b42351` dropped the explicit-query auto-selection handoff: for that lane only, keep the page until the HTTP query captures it, then consume the same presented row and wait for the next state. The browser initial/deferred and detail relist lanes keep their existing rules. The focused cases assert retry/replay equality, stable receipts, exact page sizes and completion/wait status.
- **RV17 (one fixed):** XF100.java:433–469 lists even with `InitialListing=F` if there is no editable filter. The scenario expressly means to exhaust the VM during a subsequent `/query`; supply a real editable filter instead of suppressing an obligatory native initial read. Keep the exact failure, release and SQL assertions.
- **RV01 (six pending oracle decision):** `47a333c8` asserts that `checkpoint` is absent at a running modal, even though the fixture sets it before a real report checkpoint. `35f432d7` intentionally publishes the admitted Session snapshot at a successful receipt; current report/checklist controls depend on observing that prefix but not later pending attributes. `Session.java:3297–3328,4289–4298` distinguishes SQL checkpoint from live attributes and does not specify an HTTP delay. Retain the receipt-backed snapshot policy and ask the coordinator to approve a test correction (assert exact checkpoint attribute plus absence of later pending attributes), rather than hiding a published prefix for this fixture.
- **RV-07 main (three pending oracle decision):** The already-shown XF110 list's manual-list action calls `selectRowsAndList()` and `saveFilterValues()` (`XF110.java:5857–5871`), not `execute`'s first-display predicate (`427–453`). `cancelWithMessage` writes live 01 and sets `isClosing` but does not hide (`779–784`); the setter does hide (`751–777`). The existing contract requires completion without the current shown owner closing, opposite to this boundary. A source-aligned oracle would observe the retained owner, explicitly exit it, then inspect the live Map and parent effects.
- **RV-07 aggregateWrite (two pending oracle decision):** XF310.java:1086–1091 writes live 21 at the API turn; 1744–1749 unconditionally stamps 20 when the generated UPDATE reaches AU, even if a child replaced the Map during BU. 1764–1769 then rewinds the shared JDBC transaction if closing (`1155–1160`, `Session.java:3297–3328`). The existing test expects the caller's pre-UPDATE write to survive that rewind and, for child-zero, expects 0 instead of the later generated stamp. Do not alter the established UPDATE tail to satisfy it. Keep the independent API-time code/identity assertions and revise only the final-close SQL/Map oracle if approved.

### Verification and handoff

Runtime and fixture fix: `099d7daa`. Fresh `argument-contracts.spec.ts` at port 4443 with one worker: **277/288 ON; 288/288 OFF**. The 11 remaining ON cases are exactly the six RV01 and five RV-07 oracle decisions above; the four W1h cases, RV17, and all 16 previously fixed report cases passed. The targeted ON recheck was **22/22** (W1h including the closed control, RV17, and the 16 report cases). Selected option/checklist/report-transaction controls were **24/24 in each mode**; directly affected unit consumers OFF **177/177**. No ordinary guard events recorded. `npm run check` and `git diff --check` passed; the force override was not committed. Reports in `.orchestration/s12f-reports/args-*.json` and `args-impact-off.log`.

## Fix round

| Finding | Fix / consumer | Tests | Result |
| --- | --- | --- | --- |
| P1-1 follow-up | `git log -S` identifies `35f432d7`: it added the resumed-rule early return for the XF390 option/checklist caller wait and uncaught report Evaluator paths. In keeping with XF290.java:138–159,665–713 and XF390.java:179–199,1051–1056,1183–1219, finish PDF assembly after the helper catch and carry the native filename and Web handle to the caller. End further interactive collection at that boundary, without another report prompt. A retained wait does not make registered bytes downloadable. XF000's explicit rollback abandons unreceipted resumed artifacts; an outer script failure does not advertise outputs or newly assembled handles. Receipted bytes are not deleted by failure cleanup. | Full `argument-contracts` ON/OFF; option/checklist/report transactions ON/OFF; five uncaught Evaluator controls ON; report/Evaluator unit consumers OFF. | All 16 targeted cases pass ON without oracle edits. No new full-file reds. |
| P1-1 | Preserve a rendered authored Map99 PDF at XF000 completion. A root script exception discards unreceipted outputs, not output IDs already acknowledged by a receipt. An unrelated fault PDF is not advertised on an enclosing 99. | `argument-contracts` string99: both Map adoption and Session invocation, header/detail byte downloads and replay; `report-transactions` RV08 ordinary retained-record fault | String99 and RV08 fixed; resumed-rule throw cases remain open (below). |
| P1-2 / RV-04 | XF290.java:315–330 and XF390.java:493–509: skip the report checkpoint on authored 99 without aborting its SQL scope. Actual helper rewind, cancellation and Evaluator trial discard still follow their own boundaries. | `report-transactions` all three handled-99 variants: prove the live parent can read the row, separate connection cannot see it during the wait/reload, then assert exact row/audit/version after parent save. Keep the OFF rollback oracle; run missing-01 and RV08 controls. | Fixed; all selected transaction cases ON/OFF. |
| P1-3 / RV-03 | XF110_SubList.java:1320–1360,1449–1452: validate real BU then skip generated persistence; the native non-closing tail commits. Mark genuine discard-only Evaluator scopes and deny merge in the coordinator across all borrowed descendants (not just XF000). | `input-dialog`, `check-list`, `option-dialog` real XF110 waits/checkpoint/save; new coordinator test attempts explicit and automatic XF300 commits under an ancestor trial, aborts trial, then checks only BU is committed. | Fixed; focused ON and containing selections ON/OFF. |

**Before the follow-up**, the 16 wider `argument-contracts` ON failures reproduced with the three runtime files restored to `153fd473`: ten Maps `/error` cases see no PDF, six nested-failure cases lack `FILE_NAME`. The original helper would render after a caught rule exception (`XF290.java:138–159,665–713`; `XF390.java:179–199,1051–1056,1183–1219`), but the existing switched host deliberately exits the resumed rule's rendering path early to satisfy the retained option/checklist caller-boundary contract. These failures happen before output filtering. The coordinator's follow-up decision separates rendering from publication; the row above records the implementation. Neither assertion set was changed.

Evidence (`.orchestration/s12f-reports/fix-*`): 5 focused ON unit passes; 340 containing-file passes in each mode; 108 OFF consumer passes. Focused browser ON 22/22; adjacent cases ON 47/63 and OFF 63/63; baseline-only red comparison 0/16. Zero ordinary guard hits. No whole suite or gate run.

Follow-up evidence (`.orchestration/s12f-reports/follow-*`): 45 focused ON unit passes and 231 OFF consumer passes; 21/21 focused ON browser (16 report cases and five Evaluator controls). Full `argument-contracts`: 272/288 ON, 284/288 OFF. All 16 remaining ON failures reproduced with `application-execution.ts` restored to the prior commit (`d05e331b`): four W1h query, six RV01 checkpoint-attribute, one RV17 XF100 exhaustion and five RV-07 retained Map cases. The four OFF failures are the same W1h cases and exercise explicitly switched HTTP fixtures. Option/checklist/report transactions: 86/86 ON; 69 initially passed OFF and all 17 remaining passed after a fresh host (the initial long OFF chunk ended in an authentication cascade). No guard log events.

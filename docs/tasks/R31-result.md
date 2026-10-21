# R31 implementation disposition — batch 1022b1

## Current resumption: XF390 applicability and control evidence

Base `b740a06`. Read AGENTS.md, docs/gate.md, the task, prior R31 result/review, button/header references and ADR0005. Pinned read-only Driver source is `../.orchestration/sources/XeadDriver`, HEAD **1.3.34 `6c077773b74c6d7dbcc253835cf8d347e4ffb1ef`**. This resumption changes only keyboard/control acceptance evidence, not frame lifetime, record controls, typed dialogs, original source or the ledger. No delegation, deployment, push or independent-review claim.

### Source applicability

- **XF390 is headless in both definition forms.** The complete 3,541-line `XF390.java` contains no JButton, JTabbedPane, key listener, InputMap/ActionMap, KeyStroke, function-key setup or DISABLED_BUTTON_LIST/DISABLED_TAB_LIST reader. It extends `Component` (`:58`), prepares parameters/VMs, fetches the header and browses the generated PDF (`:120–199`). `:493–541` closes/commits, supports script cancellation and calls children; none creates an interactive report screen. Internal `evaluatingScriptTabIndex` selects a script/output block, not a user tab.
- `:345–359` reads ordered modern Detail definitions or clones the legacy root into one output block. This changes report content, not keyboard applicability. The legacy browser case imports actual single-detail XML, then authors independently scoped wait probes in the common canonical model: legacy root Script children otherwise belong to both readers. It does **not** claim native legacy per-owner script encoding.
- Caller Number/Position keys remain source-backed by `XF100:923–983`, `XF200:1085–1166`, `XF300:1460–1533`, `XF310:1408–1472` and the prior XF110 trace. XF200 `:1071–1083,1229–1245` and ADR0005 govern sensible focus and invocation-local restrictions; a BU edit of the parameter Map is not invented as a new XF200 dynamic-button API. Existing XF310 dynamic restrictions remain covered.
- No XF390-native Escape/F1/button/tab/navigation bindings are added. Escape and choices belong to the **active script dialog or child**; the headless report decides how that answer affects cancellation. Shared PDF links retain native Enter activation after the caller completes; bytes remain private while it waits.

### Whole-item criterion mapping

| # | Disposition and evidence |
|---|---|
| 1 | Complete on available owners. New Web ordinary, modern-imported retained and legacy-imported ordinary XF200 → XF390 browser cases prove F3/F6 final-Position aliases and pointer CALL parity; no report panel is invented. Prior XF100/110/200/300/310 keys and OUTPUT cases remain selected. |
| 2 | Complete on available owners. New storage test rejects disabled, overwritten and unknown report CALL slots without consuming state; restrictions survive CHECK/child return/reload. It also rejects parent CALL sources in an active report wait and stale changed requests. Browser assertions prove disabled F8, final source IDs and no duplicate output. Existing type-valid tab restrictions, aggregate dynamic restrictions and forged-operation regressions remain. |
| 3 | Complete on available owners. New browser cases prove header Escape, child cancel click, nested header/detail choice navigation/Enter, restored launch-button focus, sensible caller-field focus after child reload, accepted draft preservation, caller reload and final Escape. Keyboard/pointer report content and page operators match; completed PDFs support native link Enter without losing focus. Prior search/tab/prompt/validation/XF290 tests remain. |
| 4 | Complete. New cases cover modifier/repeat/composition/keyCode-229 guards, no caller F2/F3/F6/F8/F10 leakage through waits, deterministic held launch **and nested-choice** requests, duplicate/Escape suppression while pending, held recovery and active-child-only keys. Exactly two successful outputs emerge from four accepted launches (two cancelled), not from ignored keys. |
| 5 | Complete on available paths. `application-keyboard-controls.test.ts` adds report-specific retained state/server enforcement. `keyboard-controls.spec.ts` adds three source-form/caller combinations with scope, focus, stale, held pending/recovery, output parity and narrow layout assertions. Browser-only fixture lives at `tests/e2e/support/report-keyboard.ts`; no production/unit code imports it. The exact clean focused gate runs the **entire** keyboard spec, including existing caller/XF290/OUTPUT compatibility, then affected units. The final handoff supplies its SHA and `.scratch/gate/<sha>.focused.json`. |
| 6 | Available resumption complete. R23/R24 are integrated and no longer dependencies. Prior XF110, retained XF310, available R21 CALL_TO_ADD, R22 operations, XF290 and R32 OUTPUT evidence is preserved. The existing shared control engine already enforces the new report paths; no report-specific production shortcut or native control is necessary. |

### Remaining external blockers and evidence limits

1. **R21 native ADD_SELECTED source/compatibility evidence** for the native selection-definition/dialog path. The available generic AddRowList and CALL_TO_ADD paths remain enforced and tested; this does not defer them.
2. **S26 active-help browsing policy**: approved sandboxed HTML/PDF viewer, relative-link navigation and explicit host-filesystem authorization for absolute/file: HelpURL. Authorized relative downloads via I07 already work and are not blocked.

No R23/R24, R22, XF290 or OUTPUT owner remains blocked for R31. Distribution 1.3.36 interactive-keyboard comparison and Mac operation remain unverified evidence, not new implementation blockers. Focused verification is not full regression/integration authorization; fresh full gate and independent review remain the coordinator's responsibility. Earlier sections below are historical, including their superseded XF390 dependency.

## Historical batch 1018b3

### Historical resumption

Base `747a265`. Read task checklist, prior R31 evidence/reviews, button/header-execution references and ADR0005. Original sources are read-only at `../.orchestration/sources/`; `XeadDriver` HEAD is pinned **1.3.34 `6c077773b74c6d7dbcc253835cf8d347e4ffb1ef`**. No ledger, frame-lifetime, Map-conversion, dialog-owner, source or deployment edits; no delegation or independent-review claim.

| # | Disposition on available capabilities |
| --- | --- |
| 1 | Complete. Existing final Number/Position dispatch is reused for newly integrated OUTPUT on XF100/110/200/300/310, including overwritten EXIT-to-OUTPUT aliases. XF110 main/edit stages remain distinct. XF290 is noninteractive, not an absent control engine (see source trace below). |
| 2 | Complete. Storage tests reject overwritten, disabled and unknown OUTPUT slots even when another OUTPUT is enabled, without consuming the offered step or committing. XF310 CHECK-derived dynamic restrictions reject both aliases and forged output requests. Existing disabled tabs/buttons and aggregate operation enforcement is preserved; no DISABLED contract is invented for XF100/110/290. |
| 3 | Complete on available paths. Click and key OUTPUT produce identical XLSX bytes/current drafts; pending completion restores the triggering control/input. Keyboard context-menu Escape restores the table opener without closing the parent. F1 and menu clicks deliver authorized local help downloads. Existing search/tab/reload/child-close/validation regressions remain. |
| 4 | Complete. Output popup now shares active-dialog/repeat/IME/keyCode-229 guards, rejects inappropriate modifiers and preserves Shift+F10/native context activation. Pending OUTPUT ignores repeat actions and Escape. Help resolutions are project/reference keyed and aborted on replacement: a late response cannot enable another menu/project. |
| 5 | Complete on available paths. `application-excel-output.test.ts`, `RuntimeMenuHelp.test.tsx`, `runtime-controls.test.tsx` and `tests/e2e/keyboard-controls.spec.ts` extend existing evidence with all-five-screen OUTPUT aliases, disabled/forged/dynamic/stale/pending requests, click/key byte parity, focused draft retention, popup focus, narrow layout, authorized help, missing/unsafe help and native PDF link Enter. The final clean-tree gate JSON supplied with the worker SHA is authoritative. |
| 6 | Available resumption complete. XF290 R15/R16, R32 OUTPUT and I07 resolver are no longer blockers. XF110 R09–R11, retained XF310 R20, available R21 CALL_TO_ADD and integrated R22 DELETE/numbering/removal remain covered. Only the concrete dependencies below remain. |

### Newly traced pinned source

- `XFUtility:2680 onward`: exact strings 2–12 bind function keys. `XF100:923–983`, `XF110:867–916`, `XF200:1085 onward`, `XF300:1460–1533`, `XF310:1408–1472` bind Number to the final Position action. Existing eligibility/disabled behavior is unchanged.
- OUTPUT actions: `XF100:1373–1375`, `XF110:1295–1297`, `XF110_SubList:1200–1204,1600–1602`, `XF200:1554–1556`, `XF300:2012–2014`, `XF310:2273–2275` browse the Excel result without closing the screen. XF100/300 also expose table popups (`XF100:964–967,1316–1318`; `XF300:1504–1507,1903–1905`). Web keys and popup/clicks use the same offered OUTPUT source; output does not advance the retained reply step.
- **XF290 has no key listeners, InputMap, KeyStroke, function-key setup or interactive function panel anywhere in its 1,899-line source.** It extends `Component`, executes `fetchTableRecord`, calls `session_.browseFile(createPDFFileAndGetURI())` (`:136–146`) then closes (`:157–160`). Thus no XF290 Escape/F1/definition keys are invented; any script child dialog retains its own existing owner. The download link uses accessible native Enter activation. R15/R16 are integrated, not blocked.
- `Session:1219,1392–1408`: help is selected-menu HelpURL, not function-derived. I07 `/assets/resolve` and `/assets/download` now authorize relative/`<CURRENT>` menu references; missing/ambiguous/unsafe references stay diagnostic. Downloads stay octet-stream + attachment + CSP sandbox + nosniff. Uploaded HTML is never rendered in the application origin. Safe HTTP(S) help remains unchanged.
- Supplied Function100/300/310.HTML key/restriction sections are retained in `manual-coverage.json`; these source-backed controls do not claim new distribution 1.3.36 GUI or Mac verification.

### Current concrete external dependencies

1. **R23/R24 XF390**: its report owner/selection UI is not integrated. No guessed function-screen keys are added for an absent owner.
2. **R21 native ADD_SELECTED evidence**: generic AddRowList controls are enforced, but native selection-definition/dialog compatibility evidence remains an owning-capability dependency. Available CALL_TO_ADD is complete.
3. **S26 help browsing policy, narrowly**: project-relative help is now authorized and downloadable. There is no approved sandboxed HTML/PDF help viewer/relative-link policy, nor explicit host-filesystem authorization for absolute/file: HelpURL. These remain visible blocked references or inert downloads, not silently opened documents. This is NOT an absent I07 resolver or a blocker to available help delivery.

No remaining concrete R22 operation is deferred by this resumption. Distribution 1.3.36 interactive keyboard comparison and Mac operation remain **unverified evidence**, not implementation claims.

## Integration regression follow-up

Integration full gate `../integration/1018b3/.scratch/gate/44608f90b0d4.json` exposed the missed `editor-menus.spec.ts:44` warning assertion. Reproduced on clean candidate `3e5d965` with `npm run gate -- --spec tests/e2e/editor-menus.spec.ts`; its local gate JSON records the failure. The Editor and canonical validation now share `menuHelpReferenceNotice`: retain the safe-HTTP(S) warning while explaining authorized relative downloads and blocked absolute/parent/non-HTTP(S) URL navigation. This also resolves nonblocking wording finding **NB-R31-01** without granting any new access. The browser assertion remains and now additionally checks the authorization policy, no unsafe links, and warning removal for safe HTTPS; model tests retain relative and unsafe references without promising access. Final clean-tree gate runs explicitly include both `editor-menus.spec.ts` and `keyboard-controls.spec.ts`; the handoff supplies the final SHA/JSON.

## Historical batch 1013b4 disposition

Resumed R22 integration `60d6376` from task clarification `75fd161`. Read the [previous accepted review](../review/reports/R31-476b56f8.md), [earlier review](../review/reports/R31-f77f25b3.md), [R22 evidence](R22-evidence.md) and pinned read-only Driver 1.3.34 `6c077773` source. No ledger, original-source, deployment, argument-conversion, prompt-exchange or invocation-lifetime redesign changes; no delegation or independent-review claim.

## Historical 1013b4 numbered criterion disposition

| # | State | 1013b4 evidence |
|---|---|---|
| 1 | Implemented on available owners | Existing Number/Position dispatch covers header DELETE, pre-BC ADD_ROW and selected-row REMOVE_ROW. Ordinary composite-key and nested date-key browser cases prove final Position aliases for DELETE (F2/F9) and REMOVE_ROW (F5/F6), not visual positions. REMOVE_ROW clicks and keys use the same focused/selected detail and staged-removal helper. |
| 2 | Implemented on available owners | DELETE preflight rejects explicit disabled, overwritten, unknown and non-DELETE slots even if another DELETE is enabled. REMOVE_ROW publishes enabled final slots; controls and per-row staging share the same aggregate removal permission. Storage/browser tests prove static/dynamic/overwritten-slot refusal of forged CHECK/save/DELETE removals before consuming the reply step, plus BD/AS veto and DB/audit/revision invariance. No XF310 disabled-tab contract is invented. |
| 3 | Implemented on available owners | Existing focus hooks restore ADD_ROW/DELETE triggers after waits/cancel and prioritize invalid header fields after BD wait cancellation. REMOVE_ROW remembers row identity independently of definition-button focus, confirms the selected target, restores the opener on cancel, and focuses the row's undo control after staging or BD veto. Reload recovers DELETE confirmation; nested DELETE/SAVE return 30/20. Existing search/tab/prompt/child-close regressions remain. |
| 4 | Implemented | New DELETE/numbering tests prove modifier/repeat/IME guards, child-only keys, pending duplicate suppression, independent Escape, confirmation/BD wait cancellation, stale reply refusal and narrow-layout usability. No other dialog's keyboard behavior changed. |
| 5 | Implemented on available owners | `aggregate-operations.test.ts`, `application-keyboard-controls.test.ts` and `keyboard-controls.spec.ts` cover final REMOVE_ROW slots, ordinary/retained controls, selected targets, cancellation/focus, pending-new-row discard, existing BD/AS veto and successful single-row deletion in unrelated composite/date-key definitions. Previous DELETE/numbering regressions remain. The task gate JSON is the authoritative clean-tree test verdict (supplied with the worker SHA). |
| 6 | Available resumption complete; named external dependencies retained | Header DELETE, pre-BC numbering and their nested waits are no longer blocked. XF110 R09–R11, XF310 R20 and available R21 CALL_TO_ADD remain implemented. Only the concrete external owners/adapters listed below remain unavailable. |

Source anchors re-read for this resumption: `XF310:1248–1261` Number restrictions; `:1408–1472` Enter/F1/Escape and final Position dispatch; `:1876–1952` DELETE confirmation, detail queue then header BD/AD and commit; `:2020–2145` pre-BC numbering/addition; `:2161–2225` native selected-row REMOVE_ROW validation/confirmation; `:2240–2278` action dispatch. The Function310 help body remains absent from supplied source copies; its inventory entry is retained. Distribution GUI/keyboard comparison and Mac operation remain unverified, not implementation blockers.

## Prior batch 4/4 evidence

Resumed integrated work from `a103adc` (task clarification `26bdaca`). This earlier resumption completed available XF110 R09–R11, retained XF310 R20 and available R21 CALL_TO_ADD control paths; the evidence below remains applicable except for the superseded DELETE/numbering dependency.

## Source-backed criteria

Read-only pinned Driver 1.3.34 `6c077773b74c6d7dbcc253835cf8d347e4ffb1ef` copies at `../.orchestration/sources/` (the shared source directory, not this worker's local `.orchestration/`):

- `XFUtility.getKeyStroke`, `XF100:923–983`, `XF200:1085–1144`, `XF300:1460–1533`, `XF310:1408–1472`: exact Number strings 2–12 bind Position actions. Overwritten positions retain earlier key aliases; repeated Numbers use the last binding. Existing record mode eligibility is preserved.
- `XF110:867–916`: main stage binds EXIT/NEXT/OUTPUT only; edit-stage owner already supplies EXIT/PREV/UPDATE/OUTPUT. `XF110:1809–1886`: Ctrl+L normal listing, Ctrl+Shift+L reversed definition ordering, first-row Up to filters/search and Enter/Space row selection. Native accessible Tab/Shift+Tab and Space behavior is retained.
- `XF200:1071–1083,1230 onward`, `XF300:1359–1380`, `XF310:1248–1261`: first editable component and type-specific restrictions. No disabled-tab contract is invented for XF110/XF310, nor disabled-button contract for XF100/XF110. Existing [button reference](../inventory/driver-button-reference.md), [header reference](../inventory/driver-header-reference.md) and [ADR0005](../adr/0005-deterministic-button-restrictions.md) remain authoritative.
- XF110 prompt field listeners (`4374 onward`), XF200 PromptCallField (`3828 onward`), XF310 PromptCallField (`5545 onward`): Shift+Enter prompt activation. Web also accepts it on the associated input/textarea/cell.
- `XF310:157–161,1408 onward`: independent Escape/menu return, Enter CHECK in editable single-line fields, definition actions in both header/detail areas. Editable textarea newline and caret/selection behavior remain native.
- `Session:1392 onward`: F1 uses selected-menu help, not an inferred function URL. Safe HTTP(S) help and visible diagnostics are preserved.

Manual coverage remains indexed in `docs/inventory/manual-coverage.json`. Driver 1.3.36 GUI comparison and Mac operation are unverified; this work does not claim independent review or compatibility verification.

| # | State | Implementation/evidence |
|---|---|---|
| 1 | Complete on all available owners | Prior XF100/XF200/XF300 controls preserved. XF110 uses stage-specific `batchButtonKeys`; retained ordinary/nested XF310 binds `definitionButtonKeys` to authoritative final-slot controls, including CALL_TO_ADD and EXIT. No Number inferred from visual position or Web fallback. Unsupported actions stay visible/disabled. |
| 2 | Complete on all available owners | `aggregateButtons` publishes exact final-slot restrictions alongside existing operation restrictions. Disabled/overwritten CALL_TO_ADD and disabled ADD_SELECTED entry are rejected before consuming the retained reply step. Dynamic controls reconcile on acknowledged turns using the existing captured parameter map; preflight does not execute guest getters. Disabled ADD_ROW still rejects forged new rows, but does not forbid editing/CHECK of rows already authorized by CALL_TO_ADD. Existing record/header forged-operation enforcement is preserved. |
| 3 | Complete on all available owners | XF110 checkbox Enter/row arrows, prompt Shift+Enter for batch inputs/cells and Ctrl+L/Ctrl+Shift+L are wired. Reversal applies to the whole definition ordering and key tie-breakers, not a guessed first column. XF310 single-line Enter CHECK and independent Escape/menu return work. Shared launcher-local focus memory covers inline/modal XF310 and identifies distinct detail regions. Restoring/search/stage/child-close/validation focus preserves editable-input behavior. |
| 4 | Complete | Shortcuts use the same enabled DOM controls as clicks, scope to the active dialog, and reject modifiers/repeat/IME and pending/recovery turns. Aggregate Modal receives busy state. Input Enter cannot fall through to implicit SAVE for ignored keys. Editable-cell arrows and textarea newline remain native. |
| 5 | Complete on available paths | `application-keyboard-controls.test.ts`: forged disabled/overwritten ordinary and nested aggregate calls without advancing step, fresh restriction reset, dynamic CHECK restrictions, authorized CALL rows versus forged ADD_ROW, Escape MENU result and complete-order reversal. `function-keys.test.ts`/`runtime-controls.test.tsx`: final slots, exact tokens, visible dependencies, cell prompt guards and caret preservation. `tests/e2e/keyboard-controls.spec.ts` preserves previous tests and adds XF110 stage/alias/row/prompt/search/reload/narrow tests plus ordinary/nested XF310 disabled keys, child boundaries/focus, CHECK, reload and stale replies. |
| 6 | Complete dependency inventory; available resumption finished | XF110 and retained XF310 are no longer reported absent. CALL_TO_ADD controls use the integrated retained owner. The existing AddRowList browser path is enforced but is not claimed as native R21 ADD_SELECTED compatibility evidence. Remaining dependencies are listed below. |

## Historical dependencies (superseded by 1018b3)

Prior batches listed XF290 R15/R16, R32 OUTPUT and S26/I07 local/relative delivery as absent. Those owners/adapters are now integrated and the available control paths are complete. The current dependency list at the top replaces that earlier inventory; it does not defer any available R22 operation.

## Review 1 corrections (RV-R31-01–03)

All blocking review findings are fixed, not parked. Implementation self-check first reproduced four browser failures against `ac84bc4`: candidate Enter left all three rows unchanged; the second enabled ADD_SELECTED slot was missing; ownerless imported ADD_SELECTED disappeared; and read-only ordinary XF310 lacked in-screen focus.

- **RV-R31-01:** AggregateEditor checks DOM ownership before either shortcut dispatch or ignored-input Enter suppression. Portalled child forms keep their native Enter submit, while parent modifier/repeat/IME Enter still cannot submit SAVE. Focus memory also ignores portalled child targets.
- **RV-R31-02:** Available candidate owners render every final ADD_SELECTED slot, including separate IDs, disabled reasons and overwritten-position key aliases. Initial list operations carry an optional definition button ID; retained preflight rejects disabled/overwritten slots without consuming the step. The old unnumbered Web fallback/re-search requests remain compatible. Ownerless imported actions remain visible/disabled with an R21 dependency reason. This fixes the available Web path, independently of native ADD_SELECTED evidence.
- **RV-R31-03:** Inline focus restoration falls back from editable fields to enabled operations, then an in-screen focus target. AggregateEditor is focusable even without eligible descendants. Read-only opening/reload can receive its shortcuts.

`tests/e2e/keyboard-controls.spec.ts` now includes the four baseline counterexamples; storage regression covers all-disabled, overwritten and individually disabled initial list operations plus enabled final-slot success. Model regression retains the ownerless slot and dependency reason. These are implementation self-checks, not a new independent review verdict.

## RV-R31-04 remediation

Independent review `../.orchestration/r31-1013b4-review1.md` targeted `d1677289e64cd565769846e486ba1b5bfecd262e`. It correctly rejected treating REMOVE_ROW control wiring as an external dependency. The former always-disabled expectation and blocker are removed; this is an implementation fix, not a relabeling. This section is the worker's self-check, not an independent re-review verdict.

- Source `../.orchestration/sources/XF310.java:2161–2225,2265` uses the active detail row, detail BD and header BD/AS, confirmation/cancel, then a removed-row queue (current rows) or discard (pending rows). `aggregateButtons` now exposes supported final REMOVE_ROW slots with exact restrictions. `AggregateEditor` tracks the focused/selected row by stable key/new-row ID, keeping the selection when the user focuses a definition control. Keyboard aliases and clicks open a shared Modal confirmation for that target and call the same draft mutation as the per-row Web removal/undo controls. Focusable row sections also permit selecting read-only rows.
- Confirmation cancellation changes neither draft membership nor DB effects and returns focus to the opener. Confirmed staging focuses the selected row's undo control; newly created rows are discarded and focus falls back to the nearest remaining row. A refused deleted row exposes an invalid undo control so the existing focus hooks lead the user back to the recoverable row rather than an unrelated header field. Shared shortcut guards exclude modifiers/repeat/IME and child/background dispatch.
- Persistence is unchanged: `application-runtime.ts`'s common aggregate write steps retain detail BD and header BD/AS validation, veto accumulation and CHECK/save/DELETE ownership. Web removal remains staged/deferred, as documented in [R22 evidence](R22-evidence.md): it does not claim native Swing's immediate pre-confirmation script timing. The confirmation explicitly explains the deferred validation. This timing adaptation remains visible compatibility debt, not an excuse to disable the available definition control or a new implementation blocker.
- `RV-R31-04` browser cases prove ordinary and nested Number/Position aliases, click/key success, row-1 versus row-2 selection, exact disabled slots, dynamic restrictions, guarded forged CHECK, cancel/opener focus, confirmation scope, BD refusal and correctable undo, new-row discard and successful single-row DB deletion without affecting the other parent. Storage cases additionally prove overwritten-slot restrictions, step-preserving CHECK/save/DELETE refusal, detail BD and selected-row header BD/AS vetoes, raw DB/audit/revision invariance and SAVE return 20. No alternate save engine, ledger edits, delegation or changes to other dialogs' keyboard behavior were introduced.

## Verification record

Run the task-prescribed clean-tree `npm run gate -- --spec tests/e2e/keyboard-controls.spec.ts` on the final implementation commit. The worker handoff supplies its fixed SHA and `.scratch/gate/<sha-prefix>.json`; that JSON is the authoritative verdict. Gate evidence is separate from independent review and ledger promotion. No deployment or push is performed.

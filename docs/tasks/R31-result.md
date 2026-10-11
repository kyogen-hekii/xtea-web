# R31 implementation disposition — batch 4/4

Resumed integrated work from `a103adc` (task clarification `26bdaca`). Previous disposition/review: [R31-f77f25b3](../review/reports/R31-f77f25b3.md). This resumption completes available XF110 R09–R11, retained XF310 R20 and available R21 CALL_TO_ADD control paths. No ledger, original source, argument-conversion, prompt-exchange or invocation-lifetime redesign changes.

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

## Concrete remaining dependencies

1. **R15/R16 XF290, R23/R24 XF390**: no PDF owning screen/action engine is integrated. Existing unsupported-type diagnostics remain visible; keyboard controls cannot manufacture those owners.
2. **R22 concrete native definition operations**: parent DELETE and native detail-numbering/AS operation adapters are not available. Definition DELETE/REMOVE_ROW are visibly unavailable with R22 reasons; existing generic aggregate row-delete UI and regression checks are not relabeled native definition-action completion.
3. **R21 native ADD_SELECTED evidence**: the integrated generic AddRowList browser owner exists, but native selection-dialog/definition semantics remain an owning capability/evidence dependency. Available CALL_TO_ADD is completed here, not blocked.
4. **R32 OUTPUT**: Excel output/download adapter is absent. Definition actions remain visible/disabled with R32 reasons.
5. **S26/I07 local/relative help**: an authorized, scoped content/browser resolver is absent. Safe HTTP(S) selected-menu help works; no arbitrary local path is opened. Missing menu help is a visible diagnostic.

## Review 1 corrections (RV-R31-01–03)

All blocking review findings are fixed, not parked. Implementation self-check first reproduced four browser failures against `ac84bc4`: candidate Enter left all three rows unchanged; the second enabled ADD_SELECTED slot was missing; ownerless imported ADD_SELECTED disappeared; and read-only ordinary XF310 lacked in-screen focus.

- **RV-R31-01:** AggregateEditor checks DOM ownership before either shortcut dispatch or ignored-input Enter suppression. Portalled child forms keep their native Enter submit, while parent modifier/repeat/IME Enter still cannot submit SAVE. Focus memory also ignores portalled child targets.
- **RV-R31-02:** Available candidate owners render every final ADD_SELECTED slot, including separate IDs, disabled reasons and overwritten-position key aliases. Initial list operations carry an optional definition button ID; retained preflight rejects disabled/overwritten slots without consuming the step. The old unnumbered Web fallback/re-search requests remain compatible. Ownerless imported actions remain visible/disabled with an R21 dependency reason. This fixes the available Web path, independently of native ADD_SELECTED evidence.
- **RV-R31-03:** Inline focus restoration falls back from editable fields to enabled operations, then an in-screen focus target. AggregateEditor is focusable even without eligible descendants. Read-only opening/reload can receive its shortcuts.

`tests/e2e/keyboard-controls.spec.ts` now includes the four baseline counterexamples; storage regression covers all-disabled, overwritten and individually disabled initial list operations plus enabled final-slot success. Model regression retains the ownerless slot and dependency reason. These are implementation self-checks, not a new independent review verdict.

## Verification record

Run the task-prescribed clean-tree `npm run gate -- --spec tests/e2e/keyboard-controls.spec.ts` on the final implementation commit. The worker handoff supplies its fixed SHA and `.scratch/gate/<sha-prefix>.json`; that JSON is the authoritative verdict. Gate evidence is separate from independent review and ledger promotion. No deployment or push is performed.

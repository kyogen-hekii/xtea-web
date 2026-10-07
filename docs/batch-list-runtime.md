# R09 — XF110 navigation and retained editing

Implementation self-check, not independent review. No capability ledger promotion is made here.

## Source-backed criteria mapping

Read-only sources: `../.orchestration/sources/XeadDriver/src/xeadDriver/XF110.java` and `XF110_SubList.java` (public Driver pin/distribution distinction remains as recorded in `docs/tasks/R09.md`).

| R09 criterion | Source / implementation | Evidence |
| --- | --- | --- |
| 1. One imported/Web-created definition and ordinary route | XF110 construction/execute 295–448, specifications 456–620; shared model `newFunction`, importer columns/filters retain attributes and sourceTree; DefinitionEditor exposes InitialListing/InitialReadCount; ApplicationRunner starts the common execution engine | `packages/legacy-import/src/batch-navigation.test.ts`; `tests/e2e/batch-list.spec.ts` editor save/reload/apply test and two differently named application definitions |
| 2. Extraction, order, keys, references, authoritative selected rows | XF110 listing 927–1165, resort 1167–1230, row checks 1910–1925 and 2423–2438; shared typed SQL/reference/rule adapters, source-row read blocks, retained typed resort without re-running reads; offers are invocation-owned and key/revision-checked | `packages/storage/src/application-batch-navigation.test.ts`: distinct applications, composite PK/reference filter, selected-only NEXT, blocks, resort; browser/API foreign-row/step rejection |
| 3. NEXT, editing, PREV, conditions | XF110 doButtonAction 1272–1304; SubList request 766–843, checked-row re-read/entry initialization 1233–1314 (`BU/BR()` → AR reference-fetch sequence → `BU/AR()`), actions/PREV 1580–1620; `BatchNavigation` and `applicationBatchRows` retain drafts, selection and filter input; PREV does not execute a new search | Unit extraction/edit/back/change-conditions and browser reload/navigation tests |
| 4. Common invocation, owner, parameters/variants/transaction, returns | XF110 execute initializes 21; closeFunction 768–780 does **not** commit. Main cancelWithMessage returns 01; SubList cancelWithMessage exits with main's 21 (973–982). Read/script exceptions roll back and return 99. Escape returns MENU. `ScriptExecution.batch` uses the existing VM/control bridge, invocation boundaries, replay records, authenticated owner and definition locks | Unit nested caller, uncommitted caller EXIT, main/sublist script cancellation, source-error 99/rollback, cell prompt continuation, restore/replay/owner checks; browser/API stale step and apply rejection |
| 5. Accessible selection/editing and constraints | Stage-specific Position/Number buttons; Enter/Space checkbox operation, F-key actions, Escape, focus restoration and scrollable table. Shared RecordInput/value/choice validators; NoUpdate/identity fields blocked; BU field error/warning/color/editability/value-list state retained. Cell PROMPT_CALL uses common child dispatch. PROMPT_LIST uses server-owned composite-key candidates with source-specific query/blank-key rules (SubList 5130–5377 and 7733 onward), not client-supplied reference records | Unit typed retry/immutable/forged edits, cell prompt and reference-list mapping; browser keyboard NEXT, immutable fields, invalid-number retry and retained draft |
| 6. Unit/API/browser regression coverage | Same fixtures run against arbitrary IDs, not application-name dispatch | `packages/storage/src/application-batch-navigation.test.ts`, importer test and `tests/e2e/batch-list.spec.ts` |

## Ownership / external blockers

- **R10:** BatchTable/BatchField layout, defaults, batch references and batch-record association/creation remain a separately owned adapter. Original metadata is retained; definitions naming BatchTable display an explicit R10 notice. This does not block checked detail-row navigation or scalar/reference detail-cell editing.
- **R11:** CHECK/UPDATE write validation, optimistic write lifecycle, database persistence and successful UPDATE/RETURN_CODE=20 are not implemented by R09. UPDATE is a visible disabled definition button; forged UPDATE/check/save actions are rejected without consuming the held step. No success is fabricated. BU initialization on NEXT is a read/edit-entry phase only, not UPDATE checking or persistence.
- **R32:** Original OUTPUT/Excel generation remains visibly disabled with an adapter dependency, independently of navigation.
- Original GUI comparison, Mac execution/recovery and distribution-versus-pinned behavioral comparison remain **unverified**. Browser reload restores a live server invocation, not recovery after a server restart.

## State semantics

- Main selection flags are server-owned. A fresh extraction or native column resort resets flags. Pagination/restore does not execute scripts again. NEXT requires at least one offered row and re-reads precisely those rows using shared typed key/reference adapters.
- PREV retains main conditions/list/marks. Edited drafts are retained by record identity **and storage revision**; a changed record cannot inherit an old draft. Retaining drafts on re-entry is an intentional modern extension: native SubList.request reconstructs its rows on every NEXT. It does not imply a database update.
- XF110 has no selected/edit-row cardinality cap. Main-page checks transfer validated add/remove deltas into one server-owned target set. NEXT operates on that entire set. Editing uses 50-row **display** pages, sends only changed cells, and retains accepted edits plus edit-page position on the invocation. PREV/re-entry/restore never split the business target set. Other function types keep their prior selection-envelope limits. Existing HTTP byte/resource budgets remain in force; they do not define an XF110 target-set size limit.
- Use **編集値を保持**, PREV or a child prompt/list action to accept local edits into the server-owned draft. Unsaved keystrokes are not a durable recovery journal; accepted drafts survive browser reload while the invocation is live. Session end/whole-run abort drops drafts and rolls back uncommitted business effects.
- Normal EXIT and script cancellation do not commit a caller's transaction. A caller must decide to commit; explicit script commits retain the existing common runtime semantics. Only the separately owned R11 lifecycle may produce update success.
- Imported unknown/native content is retained. Specialized content outside the shared field/query adapters is not silently rewritten into ordinary text or application-specific code.

## Review round 1 disposition (implementation self-check)

Both blocking findings in `../.orchestration/r09-b4-review1.md` were confirmed against original source, not waived:

- **R09-RV-01 fixed:** SubList:1276–1280 wraps `fetchDetailReferRecords("AR", ...)` (1105–1153) in BU/BR() and BU/AR(). The entry path now initializes row bindings once, executes that exact native sequence, and keeps BU assignments/field state through the AR fetch. Reference BU events do not execute on NEXT. Draft retention now overlays only accepted edited cells rather than an old entire row snapshot, so fresh calculated values/state on re-entry are not replaced by stale unedited values. Reference/no-reference tests assert event trace, primary/reference values, editability/warning/color/value-list state and committed script audit side effects over two entries.
- **R09-RV-02 fixed:** SubList:1247–1314 iterates every checked main row without a 200-row cap. XF110 selection/edit schemas remove that business cap, with server-owned incremental marks and sparse paged edits to avoid whole-set retransmission from the UI. Boundary tests cover 199/200/201; unit/browser tests retain one 251-row set across pages, NEXT, edits, PREV, re-entry, restore and replay. Unoffered/duplicate delta rows remain rejected; no R11 UPDATE success is introduced.

Evidence: `packages/storage/src/application-batch-navigation.test.ts` and `tests/e2e/batch-list.spec.ts`. This is the implementation disposition, not an independent re-review of the revised commit. R10/R11/R32 and the unverified original GUI/Mac/recovery comparisons above remain unchanged.

## Review round 2 disposition (implementation self-check)

- **R09-RV-03 reproduced and fixed:** SubList:1105–1153 loads each found reference with `setValueOfResultSet` (6559–6600), which sets its old value to the DB value before reference AR scripts. The retained-binding flag previously suppressed that snapshot on NEXT, leaving the script-facing old value empty and incorrectly marking an unmodified reference as changed. Successful AR reference reads now capture their old values even when BU bindings are retained; they do not reinitialize primary values or field state. Missing references do not acquire a new baseline.
- `packages/storage/src/application-batch-navigation.test.ts` reproduces the previous failure and checks current/old/change detection inside reference AR before assignment, after assignment and after reverting. PREV→NEXT re-entry reads a different reference through a BU-assigned key (`Beta` then `Alpha`), while primary old values, BU primary/reference state and accepted drafts remain intact. A missing-reference case protects BU values and the initial old baseline. The existing reference/no-reference event-order and 251-target regressions remain unchanged.

This is implementation self-check evidence, not an independent review. Ownership boundaries and unverified comparisons above are unchanged.

## Shared focus gate blocker disposition (implementation self-check)

- The failed `buttons.spec.ts` trace shows `fill` targeting the disabled description textarea across the DISPLAY→EDIT reply, but the resulting save payload contains the description text appended to quantity. `Modal` restored/reset focus in a passive effect after the reply enabled controls, permitting a focus change between field selection and text insertion. This is a product race, not a missing test sleep.
- The relevant `components.tsx`, `ExecutionRecord.tsx` and `RecordInput.tsx` blobs are identical at base `b982393` and pre-fix `27b8d10`; the race predates R09. The deterministic component regression fails against that unchanged modal by taking focus as fields become ready, before its passive restore. The shared fix opens the dialog and restores focus in layout effects, before ready controls can accept user interaction. Remembered/error focus, mode resets, disabled/hidden eligibility and connected-opener restoration keep their existing priority; ordinary draft renders do not refocus or reset input/caret.
- `apps/web/src/components-focus.test.tsx` covers that exact timing and preservation contract. `tests/e2e/buttons.spec.ts` holds the real EDIT response while `fill` auto-waits, then checks focus, description, unchanged quantity and the saved record without sleeps or weaker assertions. Existing batch and keyboard/prompt/header focus tests use the same shared modal.
- Failed gate/trace evidence is retained outside Git at `../.orchestration/r09-focus-blocker/pre-fix-gate/` and `../.orchestration/r09-rv03-first-gate/`; the deterministic red-test log and base blob comparison are in `../.orchestration/r09-focus-blocker/`. These are diagnostic self-checks, not independent review.

## Gate evidence

Run on the committed clean revision: `npm run gate -- --spec tests/e2e/batch-list.spec.ts --spec tests/e2e/buttons.spec.ts --spec tests/e2e/keyboard-controls.spec.ts` (selector may add specs).
The authoritative verdict is `.scratch/gate/<commit-prefix>.json` (returned with the worker handoff), not this implementation self-check. No deployment, remote push, original-source edit, capability-ledger edit or independent review is included.

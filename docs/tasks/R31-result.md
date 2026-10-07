# R31 implementation disposition

Scope: definition-derived controls on the available retained XF100/XF200/XF300 screens, including ordinary entry points; shared dialog keyboard/focus handling. No ledger edits. R28 prompt exchange, R29 lifetime/replay and R30 argument conversion/consumption remain unchanged.

## Source-backed criteria

Pinned Driver 1.3.34 `6c077773b74c6d7dbcc253835cf8d347e4ffb1ef`, read-only copies under `../.orchestration/sources/`:

- `XFUtility.java:2680–2716`: only exact Number strings 2–12 become function keys.
- `XF100.java:923–983`, `XF200.java:1085–1144`, `XF300.java:1460–1533`, `XF310.java:1408–1472`: Number binds a Position action; overwritten slots retain earlier key aliases, repeated Number binds the last slot. XF200 mode/INQ eligibility is distinct from disabled state.
- `XF100.java:2001–2030,2084 onward`: row arrows, Enter activation/checkbox toggle; first-row Up returns to filters. Web retains native Tab/Shift+Tab traversal and Space checkbox activation rather than replacing accessible controls with a Swing table.
- `XF200.java:1071–1083,1100–1107,3828–3836`: first visible editable field focus, independent CHECK/Enter, Ctrl+T and prompt Shift+Enter. Web also accepts Shift+Enter on the associated input, not only its prompt button.
- `XF200.java:1230 onward`, `XF300.java:1359–1380`, `XF310.java:1248 onward`: type-specific restriction enforcement. Existing [button reference](../inventory/driver-button-reference.md), [header reference](../inventory/driver-header-reference.md) and [ADR0005](../adr/0005-deterministic-button-restrictions.md) remain authoritative; no XF100 disabled-list restriction was invented.
- `Session.java:1392 onward`: F1 opens the selected **menu's** help URL, not an inferred per-function URL. Safe HTTP(S) menu help is usable; missing/unsafe help has a visible diagnostic.

Manual coverage remains indexed in `docs/inventory/manual-coverage.json` for Function100/300/310.HTML. This implementation adds no Driver 1.3.36 GUI/keyboard comparison; that comparison and Mac operation are unverified, not implementation blockers.

| # | Disposition | Implementation/evidence |
|---|---|---|
| 1 | Complete for available screens; owning-runtime blocked elsewhere | `function-keys.ts` and shared DOM activation use exact Number, mode eligibility, Position aliases and existing source-tree metadata recovery. XF100 uses its existing alias resolver; XF200/XF300 now use the same enabled control for click/key activation, including dialog-heading focus. Unnumbered Web fallbacks acquire no guessed keys. |
| 2 | Complete for available screens; XF310 blocked | Existing server restrictions/forged-reply checks are retained, including dynamic tab/field state and invocation-local lists. Keyboard actions click the same disabled controls. `buttonsWritable` is additive setup metadata, not a new operation or argument rule: a disabled/overwritten EDIT button does not imply INQ. Storage regression rejects disabled header buttons/tabs without advancing the step and proves a fresh call resets restrictions. Existing record/header restriction suites remain applicable. |
| 3 | Complete for available screens; unavailable adapters listed below | Escape is independent of numbered EXIT, CHECK is independent of EDIT/save, Ctrl+T and enabled tab arrows work, row arrows/Enter work, prompt Shift+Enter works. Launcher-scoped focus memory restores caller controls after child close/remount; search preserves focus, mode change/recovery chooses an editable input, validation chooses an enabled visible invalid input first. Native input/textarea and accessible button/checkbox behavior is retained. |
| 4 | Complete | Active-dialog scoping, no document keyboard listener, modifier/repeat/composition guards, pending/recovery guards, single DOM click path. Repeated/modifier input Enter cannot fall through to implicit record save. Checklist/input dialogs also pass busy to Modal. |
| 5 | Complete for available screens | New `application-keyboard-controls.test.ts`, `function-keys.test.ts`, `runtime-controls.test.tsx` and `tests/e2e/keyboard-controls.spec.ts`: exact keys/aliases, disabled controls, ordinary nested prompt/child focus, row/tab/search, stale step, pending and held reload recovery, narrow layout. Relevant pre-existing restriction, prompt and list-action regressions remain unchanged. |
| 6 | Complete dependency enumeration; no unavailable type claimed supported | XF310 prototype now exposes its unavailable definition actions with owner reasons; its existing aggregate UI is not relabeled a retained XF310 runtime. |

## Concrete blockers and owners

1. **R20**: `application-execution.ts` has no retained XF310 invocation/dialog/reply engine. The ordinary `HeaderDetailRunner`/`AggregateEditor` path is a stateless aggregate prototype. There is no authoritative XF310 definition-action, CHECK/Enter, pending/restoring or restriction state to bind/validate. Implementing those operations here would replace the owning runtime or falsely claim support.
2. **R21**: XF310 ADD_ROW/ADD_SELECTED/CALL_TO_ADD/AddRowList retained selection/child-return controls are unavailable. Their definition buttons remain disabled with R21 reasons, not mapped to the prototype's generic add-row UI.
3. **R22**: XF310 definition DELETE, parent deletion/AS collection and detail numbering controls lack their owning runtime. Definition DELETE stays disabled with an R22 reason, not mapped to a partial aggregate delete.
4. **R09–R11 / R15–R16 / R23–R24**: XF110 and PDF XF290/XF390 owning screen/action engines are unavailable; shortcuts cannot manufacture those screens. Existing unsupported-type diagnostics remain visible.
5. **R32**: OUTPUT Excel generation/download adapter is absent for available list/header/record screens. Those actions remain visible, disabled, with R32 reasons; no shortcut bypasses this.
6. **S26/I07**: selected-menu help with a local/relative URI needs a scoped, authorized content/browser resolver. Safe HTTP(S) help works; no arbitrary local path is opened. Missing menu/help URL is a source-backed diagnostic, not a blocker requiring new runtime behavior.

## Verification record

Initial gate evidence: `.scratch/gate/9a85c30f4ab1.json` (failed: a now-disambiguated prototype/definition button locator and the unchanged decimal RANGE matrix test's 30s timeout under concurrent unit workers). The final clean-tree gate uses the repository-supported `XTEA_TEST_WORKERS=1` setting without changing timeout, assertions or test selection.

Run the prescribed clean-tree `npm run gate -- --spec tests/e2e/keyboard-controls.spec.ts` on the final implementation commit. Authoritative verdict: `.scratch/gate/<implementation-sha-prefix>.json` (returned in the worker handoff). This document does not substitute self-check prose for that JSON and does not claim independent review, deployment, distribution compatibility or capability-ledger promotion.

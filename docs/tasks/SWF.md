# SWF — repeated script-editor Replace Next

## Acceptance criteria

- In a script containing `id = id;`, setting local search to `id` and replacement to `identifier`, then choosing Replace Next twice produces `identifier = identifier;`.
- Saving and reloading the design retains the corrected script text.
- Replace Next still replaces a match selected by Find Next; Unicode search offsets, Greek search and Replace All remain unchanged.

## Change-to-consumer-to-test impact

| Changed surface or shared behavior | Affected existing consumers/operations | Exact spec/case or unit evidence | Exclusion reason, if any |
| --- | --- | --- | --- |
| `ScriptEditor` Replace Next post-edit selection and shared selection restoration | Direct mounts in `DefinitionEditor.tsx`, `Modeler.tsx` and `EditorSystemInspector.tsx`; all use the same handler. The acceptance flow exercises the function-script mount in `DefinitionEditor`. | New case in `tests/e2e/script-editor.spec.ts`: two Replace Next clicks followed by save/reload. `apps/web/src/ScriptEditor-selection.test.tsx` covers shared toolbar selection restoration. | No host-specific behavior changes; the changed handler and textarea selection are shared by all mounts. Host-specific workflows are not separately exercised. |
| Existing local search and replacement operations in the same editor panel | Find Next-selected replacement, Unicode offsets, Replace All and Greek search | Existing `format preserves multiline literals and comments; Unicode local replace uses original caret offsets` and `nested templates, Greek search and scoped table operators roundtrip without changing saved ID code` cases in `tests/e2e/script-editor.spec.ts`; `apps/web/src/script-editing.test.ts` covers wrapped find, Unicode mapping and Replace All. | `findInScript` and `replaceAllInScript` are unchanged; their existing helper coverage remains applicable. |

## Boundary and untested scope

The change is limited to where the caret is restored after local Replace Next. Search matching, wrapping, Replace All, name mode, save semantics and host-specific workflows are not changed. The focused gate covers the script-editor E2E spec and affected units; broader application E2E and full-gate regressions remain outside this focused review.

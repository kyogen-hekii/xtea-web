# M08 review 1 — RV-01 / RV-02 / RV-03

Target reviewed: `60ab6895c214e478f9b884c614f7125087acd6a7`. Findings: worktree-parent `.orchestration/m08-1015b2-review1.md`. These are implementation corrections/self-checks, not an independent re-review or ledger promotion.

| Finding | Correction | Regression evidence |
| --- | --- | --- |
| RV-01: unknown IOTableField metadata mistaken for an empty operation | Shared `nativeDefinitionHasUnmanagedMetadata` checks actual immutable **source and template** nodes, not only descriptor-projected attributes. Unknown attributes, children, text/comments/instructions, missing/ambiguous/wrong-kind provenance prevent disposal. Known Descriptions remains canonically editable. Field save validation also rejects bypass by deleting the projected I/O field row in the same API write while its I/O owner survives. Explicitly removing the entire I/O owner releases that dependency. | `packages/legacy-import/src/modeler-fields.test.ts`: both `Future="keep"` and unknown child, direct source and copy-only after original I/O deletion, blocked field delete, unchanged input, retained native export. `packages/storage/src/application-modeler-fields.test.ts`: same source/template cases, direct writes with/without projected row removal, unchanged revision/reload/export. `tests/e2e/modeler-fields.spec.ts`: disabled Delete plus simultaneous API row-removal rejection and reload. Existing blank-operation lifecycle regression remains. |
| RV-02: generated domain adopts a deleted domain's source | Automatic domain IDs reserve **all original DataType IDs**, current IDs and unresolved reference IDs. `overlayDomains` uses only an explicit source identity to reuse an imported node; a new domain's business ID is not provenance. | `packages/legacy-import/src/modeler-fields.test.ts`: delete unused native DataType 1 with unknown attribute/child, add individual VARCHAR field, export/reimport; generated ID differs, old metadata absent, sourceTree unchanged. Explicit Web domain ID reuse also does not acquire old metadata. |
| RV-03: foreign physical type words emitted as BasicType | Shared `packages/model/src/native-data-types.ts` converts both individual fields and dictionary domains. Numeric physical types become SignedNumber; character types become String; DATE/TIME/TIMESTAMP become Date with the exact temporal SQLExpression retained; BOOLEAN becomes Boolean/Length 1/Decimal 0. Explicit native types retain their vocabulary. Explicit domain SQL wins over suggested physical SQL. Unsupported conversions and invalid dimensions produce target-qualified errors without mutating the input. | `packages/model/src/native-data-types.test.ts`: documented native vocabulary, physical SQL, dimensions, native values, unsupported/invalid failures. Import/export regressions assert **native BasicType and SQLExpression**, not merely a Web self-roundtrip: DECIMAL(12,3) emits SignedNumber/12/3 with DECIMAL(12,3); VARCHAR emits String; BOOLEAN emits Boolean/1/0; explicit SQL preserved; unsupported field/domain export fails without mutation. |

## Source-backed adapter contract

Read-only pinned `../.orchestration/sources/XeadModeler/Modeler.java` at `68f1535b1c5dd80a327dfced37be401ecd3093c9`:

- **2673–2678:** BasicType vocabulary is exactly SignedNumber, UnsignedNumber, String, Date, Boolean, Object.
- **24010 / 24106:** only SignedNumber and UnsignedNumber use numeric Length.Decimal presentation.
- **33782–33803:** native nonnumeric Decimal is zero; Boolean Length is fixed to one.
- **10242–10245:** physical DDL uses the separate SQLExpression, not BasicType. The adapter preserves concrete integer/string/temporal SQL words separately from their logical native category, without parsing user SQL or inferring identity from names.
- **20941–21015:** field deletion protects key membership and meaningful IOTableField instructions. Preserving unknown raw XML is an additional conservative Web safety rule, not a claim that the original Java GUI understands future metadata.

Native reimport returns the native category (`SignedNumber`, etc.) and retained SQLExpression rather than pretending the Web physical label (`DECIMAL`, etc.) is a valid native BasicType. Approximate floating types, timezone-specific names, arbitrary custom types and binary serialization are not guessed by this adapter; new/edited incompatible exports fail explicitly. Untouched unknown/incomplete imported dictionary entries remain provenance, not evidence of compatibility. An imported TableField with no DataTypeID retains its unchanged unspecified type (the importer's VARCHAR/0/0 fallback); this is not treated as an asserted physical VARCHAR(0). New Web VARCHAR(0) is diagnosed.

## Verification

Required clean-HEAD command:

```text
npm run gate -- --spec tests/e2e/modeler-fields.spec.ts
```

Authoritative verdict: `.scratch/gate/<commit-first-12>.json` (exact SHA/path in worker handoff). Gate JSON retains selected unit/browser evidence and logs; focused pre-commit checks are not a substitute. Original GUI/Mac compatibility and integration-tip full gate remain unverified/separate. No original sources, key/history algorithms, ledger, deployment or remote state were changed.

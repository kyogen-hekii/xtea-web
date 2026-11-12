# E02 — Modeler design tables to runtime definitions (batch 1111a)

## Disposition

E02 becomes `implemented`. It was added to M1 as the dependency of G08.1 ("モデル設計→画面定義→…"): before this, a design model could not become runtime definitions in the Web.

- **Branch:** `task/e02-1111a`, task record docs/tasks/E02.md.
- **Worker:** `01a1cf03-a148-74eb-8f0a-6e00b8f3e072`.
- **Independent reviewer:** `01a1cf6e-f114-73b5-ae40-84a16662cc77`, rounds 1–2. **ACCEPT** at `b1caba34`.
- **Integration:** `6448dcfb` on `integrate/1111b`, identical hunks.

## What it contains

One generic operation for Web-created and imported design models, following the original Editor's import of Modeler tables (DIM = the Editor's import dialog source; line citations in docs/tasks/E02.md):
- **Identity:** table IDs from UseTableNameToCreateTable/Alias/SortKey with the original's camel conversion and uppercase; field IDs from Alias else Name, never internal design IDs; a reviewable mapping with provenance (DIM:283–290, 324–360, 1364–1391, 1499–1503).
- **Types and attributes:** domain SQLExpression resolution (size, scale, Length fallback), field order, names, remarks, nullability, NoUpdate, DERIVABLE→VIRTUAL.
- **Keys and relationships:** compound PK order, SK/XK with A/D direction; child→parent references derived from validated FAMILY/SUBTYPE/REFFER pairs, no DB foreign keys inferred (DIM:806–852, 1535–1576).
- **Plan, apply, repeat, cancel:** an immutable plan lists additions, changes, removals and retained design-only elements; apply validates with the shared validator and changes only the draft; cancel changes nothing; re-running shows differences and refuses destructive changes visibly.
- **Functions:** optional conversion of design functions with separate external IDs, all eight function shapes, authored screens preserved.
- **UI:** "設計から実行定義へ" from the Modeler and the screen/rule designer; the converted runtime definition is selected so screen design continues.

## Review findings

| ID | Finding | Fix |
| --- | --- | --- |
| RV-E02-1111A-01 | Line terminators in Summary/Descriptions could break the generated XF000 script comment. | All ECMAScript line terminators and legacy `#EOL#` are guarded; preserved scripts are not rewritten. |
| RV-E02-1111A-02 | IOTable order followed the display SortKey instead of the XML entry order. | Conversion uses the canonical XML entry order (DIM:1770–1796). |
| RV-E02-1111A-03 | New runtime keys could reuse source identities. | Each new key gets a deterministic opaque Web identity, stable through save, export and reimport. |
| RV-E02-1111A-04 | Omitted XK direction compared unequal to explicit A. | Comparison treats omitted as A (DIM:1691–1705); serialization unchanged. |

## Gate evidence

- Focused at `2aad5956d58b` together with G08.1 (o01-model-journeys, design-runtime-conversion, o01-generic-execution, workspace and the other journey specs): browser 64 passed, units 13,088 passed.
- Integration full gate `44639701dbd6` PASS: units 15,228 passed, 27 expected failures, 4 skipped; browser 1,555 passed. Two earlier runs on this integration (`19672876`, `5c7fea4e`) stopped on browser bulk seeds that ran into the 750 ms guest step budget under load; fixed by `5c7fea4e` and `44639701` (shared seed-steps helper).

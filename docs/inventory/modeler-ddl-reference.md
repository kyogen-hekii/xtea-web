# M35 — Modeler DDL source contract

## Original evidence actually read

Distribution help is Modeler **1.4.50**, identified by [sources.json](sources.json). Installed copy used here: `C:/workspace/xtea-migration/out/bundle-20261005-2300/app-data/XTeaLab/modeler/help/` (CP932, decoded only into ignored scratch files). Its hashes match the inventory:

| Original | SHA-256 | Relevant lines |
| --- | --- | --- |
| `MainMenu.HTML` | `a4aff99dc05bf523f9a8f551d71c52ac3f53cbbdd2576d831e877f2d6d82e26f` | 46–48: generation/settings, table ID/name and field alias/name, every field regardless of attribute classification, DataType SQLExpression, diagnostics |
| `System.HTML` | `b652a8bffa5dcac9a5e4c3ab64587c5ee659a38755e3ca28fe4c42b421412bb8` | 49–51: shared data type dictionary and field uses |
| `TableKey.HTML` | `74e738a502292cacc6298c484d5b754945d5211f8928d68158d81ea3b68af6b3` | 52: XK asc/desc; 62–73: domain correspondence independent of names/order, FAMILY subset, repeated-domain ambiguity; 76–82: PK/SK versus FK orientation and conditional exclusions |

Public source is **1.4.49**, pinned to `68f1535b1c5dd80a327dfced37be401ecd3093c9`, not a claim to have run the 1.4.50 binary:

- [Modeler.java](https://github.com/xead/XeadModeler/blob/68f1535b1c5dd80a327dfced37be401ecd3093c9/src/xeadModeler/Modeler.java): read full generator `10109–10718`, settings load `6172–6213`, settings update `27594–27709`, batch export `9500–9583`, table preview `23738–23748`, and initial flags `245–252`. Cache: `../.orchestration/sources/XeadModeler/Modeler.java`.
- [DialogCreateTableStatement.java](https://github.com/xead/XeadModeler/blob/68f1535b1c5dd80a327dfced37be401ecd3093c9/src/xeadModeler/DialogCreateTableStatement.java): read entire file; controls `87–190`, load `198–237`, apply `250–286`. Retrieved from that exact pin into ignored `.scratch/` because the shared cache contains only Modeler.java.

No sample names, IDs, SQL fingerprints or business records select behavior.

## Exact original settings and behavior

| Setting | Meaning and source |
| --- | --- |
| `UseTableNameToCreateTable` | true = Table@Name; false = Table@Alias, otherwise Table@SortKey (the help's displayed ID), otherwise Name (`10205–10217`). Web reads canonical SortKey when present, including intentional empty, then the old canonical code fallback for definitions lacking that attribute. Never substitutes the relationship's business table ID. |
| `DDLConvertCamel` | Acronym-aware upper-case/underscore conversion (`10130–10166`), all-uppercase names unchanged. Applied consistently to table, field, constraint and index identifiers in Web. |
| `DDLCommentMark` | Prefix of the table heading comment. Default `--` when all six original DDL settings are empty. |
| `DDLSectionMark` | CREATE TABLE/INDEX suffix, default `;`. Native FK and COMMENT ON branches incorrectly hardcode `;`; Web uses the selected terminator consistently. `GO` and `/` are emitted on their own line. |
| `DDLAdditionalParms` | Raw text **inside** the CREATE TABLE parentheses after a comma, not an engine suffix (`10303–10320`). Web exposes this placement explicitly; adds a DB-specific-fragment warning. |
| `DDLCommentWithAlias` | `0`/`false`: none; `1`/`true`: inline `COMMENT 'logical name'` only for nonempty aliases different from the name; `2`: COMMENT ON TABLE and every COLUMN. Empty in the configured legacy branch means no comments. |
| `DDLIgnoreFK` | true omits all relationship-derived ALTER TABLE foreign constraints. It does not remove PK/SK/index definitions or alter model relationships. |
| `ignoreKeyDefinitionWarnings` | Session-only checkbox, **not** an XML attribute (`245–252`, dialog apply). In Web it hides non-error diagnostics only. Ambiguous keys still block all SQL; it cannot approve native guessed fields. |

There is **no source PK-disable setting**, dialect selector, or executable DB operation in this dialog. PK/SK are always generated when nonempty; native empty PK/SK (`*none`) emit no constraint, and empty unconnected FK definitions emit nothing. A relationship referring to an empty key is an error. XK fields use ordered `fields[]` with aligned component A/D metadata; native SortKey was already projected to this order on import. FK key definitions alone do not create constraints without a relationship. All fields, including derived/virtual fields, are included. Table selection in Web extends the original all-table export and individual-table preview; references to unselected parents are included with an explicit dependency warning.

Original grouped defaults matter: when all six DDL attributes are empty, comment=`--`, separator=`;`, comments=`1`, FK enabled and conversion enabled; initial table-name flag is false. In the configured branch, missing comment/separator are empty, boolean flags are false only on literal `false` (ignoreFK true only on literal `true`), and table-name defaults true. Save writes all seven persistent settings together, so a newly saved Web setting has unambiguous subsequent defaults. Unknown settings are kept and diagnosed, not silently normalized.

### Physical fields and constraints

- `DataType@SQLExpression` is the physical SQL declaration verbatim, **not** an interpolation of BasicType/Length/Decimal (`10244–10253`). E.g. a BasicType INTEGER of logical length 8 can intentionally declare `BIGINT`; changing the logical length does not silently change SQLExpression. Shared domain projections must agree with field type/size/scale. Missing/duplicate domains, missing SQLExpression and unsupported SQL type syntax block output.
- Web individual fields (no shared/native DataType reference) use their canonical type/size/scale: character/binary length, DECIMAL/NUMERIC/NUMBER precision/scale, integer/real/float/date/time/timestamp/text/blob primitives. Unsupported types are errors. The renderer checks live field dimensions against the canonical size/scale schema before interpolation, including unsaved drafts: finite integers only, size 0–1000000 and scale 0–100; individual character/numeric type rules apply afterward. This is the same renderer, not a separate imported-model path.
- `TableField@Default` precedes `NOT NULL`; canonical nullable is the inverse projection of native NotNull (`10255–10259`). Source accepts arbitrary expressions. Web currently accepts quoted strings, numeric/boolean/null literals, DATE/TIME/TIMESTAMP literals and CURRENT_DATE/TIME/TIMESTAMP (optional precision), optionally parenthesized. Other defaults are visible errors, not copied as unvalidated SQL.
- PK = `<physical table>_PK`, SK = `_SK1…`, XK = `_XK1…`, FK = `_FK1…` per child table; ordered keys use the canonical imported/new model order. PK/SK do not have sort-direction semantics. Unknown/misaligned directions are errors rather than ignored metadata.
- FAMILY/REFFER and forward SUBTYPE: **Table2 references Table1**; referenced Table1 key order drives both SQL lists. FAMILY child key is a strict superset; REFFER child key is FK; SUBTYPE endpoints are equal-sized PK/SK keys.
- Reverse SUBTYPE: **Table1 references Table2**; referenced Table2 key order drives both SQL lists. Correspondence is by unique **domain identity**, not physical type equality, equal field names or positional pairing. Explicit Web mappings must agree and cannot bypass ambiguity.
- **ExistWhen1** suppresses forward FAMILY/REFFER/SUBTYPE; **ExistWhen2** suppresses only reverse SUBTYPE (`10391`, `10501–10502`, `10588–10589`). Any nonempty text (including whitespace) counts. `ddlReferenceIsConditional` is an isolated integration seam for M11's parallel shared condition helper; this task does not implement condition editing or relationship classification.

## Deliberate differences and visible limitations

1. Distribution help describes table ID/name but public source additionally implements the name override and Alias → SortKey → Name fallback. Both are exposed; it would be incorrect to call this a byte-for-byte 1.4.50 behavioral verification. No binary comparison was performed.
2. Public generator sometimes falls back to equal field names, or the last same-domain candidate when warning-ignore is true, and writes `(?)` for unresolved keys (`10430–10464`, `10543–10577`, `10634–10675`). Web **rejects ambiguity**, emits diagnostics and suppresses the entire downloadable SQL artifact. No guessed names or partial files.
3. Native XK table names bypass case conversion, and COMMENT ON uses SortKey/Alias even when those aren't the generated names (`10331`, `10361–10372`). Web consistently uses the actual selected physical names; string literals double single-quotes and reject backslashes rather than guessing SQL-mode-dependent escaping (including MySQL with or without NO_BACKSLASH_ESCAPES). Identifiers use doubled double-quotes and reject controls/empty/overlong names. Case-conversion collisions and duplicate/missing owners are errors.
4. Output is honestly labelled an **X-TEA generic SQL template, not SQLite execution SQL and not a universal DB dialect**. Double-quoted identifiers require ANSI quoting (MySQL needs ANSI_QUOTES); inline COMMENT is MySQL-family syntax, COMMENT ON is PostgreSQL/Oracle-family syntax. User-defined SQLExpression and additional fragments require target-DB review. Table/constraint identifier length limits differ by DB. There is intentionally no “execute” action.
5. Source accepts arbitrary prefix, terminator, SQLExpression and additional SQL text. Web supports comment marks empty/`--`/`#`/`//`, terminators empty/`;`/`/`/`GO`, physical type expressions with numeric parameters, and balanced additional fragments with quoted literals/identifiers. Unsupported settings/type/default syntax and statement separators/comments/DDL commands in SQL fragments are errors; raw additional parameters also receive a warning. The fragment scanner rejects unquoted `#`, `--`, `/*` and `//` comment openers, and rejects backslashes even inside quoted fragments/defaults so SQL modes cannot change quote boundaries. Only ordinary single/double quoting (including N-prefixed strings) is scanned: dollar/backtick/bracket quoting and alternative string prefixes such as Oracle q-quotes are diagnosed instead of guessed. Comment-like text within correctly quoted, backslash-free literals remains data. Metadata remains saveable/exportable even when generation is blocked. Runtime table references in a design are explicitly diagnosed; native design relationships are the constraint source.
6. Settings overlay only the seven DDL root attributes during native export; source trees, unknown XML, classifications and both conditions remain untouched. Preview/download have no storage or business DB dependency. Settings enter the normal draft/revision/save path only through explicit “apply settings to draft”.

## Review remediation — RV-M35-01–03

All three concrete report inputs were reproduced at the renderer boundary as failing regression tests against `e1db422`: the backslash-plus-quote inline COMMENT, the multiline `#` fragment, and unsaved VARCHAR length `10.5` each produced nonempty SQL. Regression names retain the finding IDs in `packages/model/src/modeler-ddl.test.ts` and `tests/e2e/modeler-ddl.spec.ts`.

- **RV-M35-01 fixed:** one literal renderer diagnoses backslashes for both inline COMMENT and COMMENT ON table/column literals; no downloadable SQL survives an error. It does not silently strip source names or require a particular backslash SQL mode. Raw fragments/defaults also reject backslashes inside quotes.
- **RV-M35-02 fixed:** the scanner recognizes/rejects unquoted MySQL `#` comments as well as the other supported comment openers, and rejects unsupported dialect quoting rather than mis-tokenizing it. The exact multiline counterexample is tested in unit/browser checks, including hidden general warnings and disabled download; properly quoted `#` text remains accepted.
- **RV-M35-03 fixed:** renderer-boundary checks reuse the canonical field size/scale schema, not HTML validation or save-time validation. Unit cases cover fractional, negative, NaN/infinite and over-limit dimensions for individual types and an invalid shared-domain projection. The report's direct browser download route was not reproduced: existing `saveTable()` already rejects those dimension edits. Browser coverage preserves that protection and tests an additional DDL UI guard: while a rejected table edit/error remains pending, preview is empty and download disabled rather than exposing the last valid definition's SQL. After correcting the controls, download works without persisting/applying anything.

This is implementation remediation/self-check evidence, not a second independent review. Original-release binary equivalence is still unverified, not an implementation blocker.

## Acceptance checklist / evidence paths

| M35 criterion | State | Implementation and tests |
| --- | --- | --- |
| 1. CREATE fields/types/nullability/names/selection; no execution | Implemented | `packages/model/src/modeler-ddl.ts`; model unit tests; storage sentinel/schema and inactive-revision assertions |
| 2. PK/SK/XK, reordered composites, FAMILY/REFFER/bidirectional SUBTYPE, ambiguity | Implemented | model unit tests exercise each orientation and fail-closed invalid definitions; imported storage/browser fixtures use reordered differently named keys |
| 3. Real settings, correct condition endpoint, preserve metadata | Implemented | settings load/save and isolated condition decision; `packages/legacy-import/src/native-export.ts` DDL-only root overlay; storage export/reimport and unknown-child tests |
| 4. Accessible settings/preview/diagnostics/download; design-only, deterministic, safe identifiers/dialect | Implemented | `apps/web/src/ModelerDdl.tsx`, `modeler-ddl.css`, targeted `Modeler.tsx` wiring; browser desktop/narrow/download/new-design tests |
| 5. Unit/storage/browser breadth and condition-helper seam | Implemented | `packages/model/src/modeler-ddl.test.ts`, `packages/storage/src/application-modeler-ddl.test.ts`, `tests/e2e/modeler-ddl.spec.ts` |

Verification record is the task gate JSON under `.scratch/gate/<commit-prefix>.json` for the returned clean commit. These are implementation/self-check criteria, not an independent review or promotion to verified compatibility. External blocker for original-release behavioral equivalence: an independently captured 1.4.50 output/behavior oracle (especially the known public-source differences); it does not block the available implementation criteria above.

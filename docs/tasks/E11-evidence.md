# E11 — whole function-definition editing evidence

## Scope and source boundary

This is editing/model/import evidence, **not** completion of report generation, timers, preview (E12), definition history/copy (E13), launch/settings (E22), or original-Driver behavioral certification. No capability ledger was edited. Independent approval of the fixes below is not claimed.

The original public distribution was recovered without executing its installer or Java:
`https://dbc.in.coocan.jp/XTeaDriverInstaller230127.zip` → `Files/help/` and `Files/Readme.txt`.
The eight Function HTML files, FunctionList.HTML, XeafFileFormat.pdf and Readme.txt all match **every corresponding SHA256 in docs/inventory/sources.json**, Driver/Editor 1.3.36. Originals and CP932-to-UTF8 reading copies remain outside Git in `../.orchestration/sources/driver/`. Public Java is the existing pinned XeadDriver checkout at `6c077773b74c6d7dbcc253835cf8d347e4ffb1ef` (1.3.34); it is supplemental, not substituted for the recovered distribution help.

Source locations used:

| Original | Exact definition evidence |
| --- | --- |
| Function000.HTML | L28–43: ID/type/name, console/timer expression/message and executable Script; service ownership also inventoried by the PDF |
| Function100.HTML | L33–48: root settings; L56–98: columns and filters; function-key section: position, number, caption and action |
| Function110.HTML | L33–43: roots; L50–63: columns; L66–101: filters; L117–140: batch table/group/fields; L149–158: function keys |
| Function200.HTML | L34–46: roots **including ContinueAdd absent from PDF index**; L52–69: fields; L76–78: tabs/tab fields; L80–89: buttons |
| Function290.HTML | L36–46: roots; L48–89: ordered phrases, block/alignment/margins/signed spacing, phrase expressions, font/size/style |
| Function300.HTML | L30–37: roots; L43–57: fields; L59–76: up to 20 details; L78–136: detail columns/filters/buttons; L137–146: structure settings |
| Function310.HTML | L34–46: roots; L52–68: fields; L77–91: columns; L93–101: buttons; PDF: AddRowListColumn/AddRowListButton |
| Function390.HTML | L31–39: roots; L41–83: HeaderPhrase (including FOOTER); L85–103: **maximum 10** report details, fonts, **RowNoWidth absent from PDF index**; L109–125: report columns |
| XeafFileFormat.pdf | All `System/Function[XF…]` scopes and descendants indexed in details.json; 34 scopes / 231 attribute locations before six HTML supplements |
| XF290.java / XF390.java | XF290 L1363–1444, XF390 L2050–2131: AlignmentMargin legacy compatibility plus MarginLeft/MarginRight; XF290 L1492–1506: native font-style values; XF390 L364–375: caption/table fonts and RowNoWidth |
| XFUtility.java | `getSortedListModel` and XeadNode comparison: stable attribute-string order, not numeric order; normalized export writes zero-padded Order for sorted children (not buttons) |
| XF100.java | L944–979: Button setup iterates physical DOM order; later Position and Number assignments win, regardless of an uninterpreted Order attribute |

Recovered help resolves two easily missed differences: `Direction=NORMAL` (not a newly invented PORTRAIT value), and `FOOTER` is legal for XF390 HeaderPhrase but not XF290 Phrase. Signed SpacingAfter is intentional (e.g. -18 merges paragraphs). New forms cover all six additional help/source attributes as well as the complete PDF matrix. Imported unfamiliar enum values remain visible and retained.

## Full attribute/child matrix

Implementation authority: `packages/model/src/function-definitions.ts` (`functionAttributeMatrix`, `functionHelpAttributes`), with an exhaustive inventory comparison in `packages/model/src/function-definitions.test.ts`. The following is the complete **237-location** editing matrix. There are no JSON-only legal children. `Order` is edited through accessible up/down operations, not a second contradictory numeric order field.

| Scope | Every documented editable attribute |
| --- | --- |
| XF000 | ID, Type, SubsystemID, Name, TimerOption, TimerMessage, ServiceName, Script |
| XF100 | ID, Type, SubsystemID, Name, PrimaryTable, KeyFields, OrderBy, FixedWhere, DetailFunction, ParmType, ParmAdditional, InitialListing, ProcessRowIfOnlyOne, Size, InitialReadCount, InitialMsg |
| XF100/Column | DataSource, Order, FieldOptions |
| XF100/Filter | DataSource, Order, FieldOptions |
| XF100/Button | Position, Number, Caption, Action |
| XF110 | ID, Type, SubsystemID, Name, PrimaryTable, KeyFields, OrderBy, FixedWhere, Size, InitialReadCount, InitialListing, InitialMsg, BatchTable, BatchKeyFields, BatchWithKeyFields, BatchRecordFunction, BatchRecordFunctionMsg |
| XF110/Column | DataSource, Order, FieldOptions |
| XF110/Filter | DataSource, Order, FieldOptions |
| XF110/BatchField | DataSource, Order, FieldOptions |
| XF110/Button | Position, Number, Caption, Action |
| XF200 | ID, Type, SubsystemID, Name, PrimaryTable, KeyFields, FixedWhere, FunctionAfterInsert, Size, UpdateOnly, InitialMsg, DataName, **ContinueAdd** |
| XF200/Field | DataSource, Order, FieldOptions |
| XF200/Tab | Caption |
| XF200/Tab/TabField | DataSource, Order, FieldOptions |
| XF200/Button | Position, Number, Caption, Action |
| XF290 | ID, Type, SubsystemID, Name, PrimaryTable, KeyFields, PageSize, Direction, Margins, WithPageNumber |
| XF290/Phrase | Block, Order, Value, Alignment, AlignmentMargin, SpacingAfter, FontID, FontSize, FontStyle, **MarginLeft, MarginRight** |
| XF300 | ID, Type, SubsystemID, Name, HeaderTable, HeaderKeyFields, FixedWhere, HeaderFunction, HeaderParmAdditional, Size, StructureTable, StructureUpperKeys, StructureChildKeys, StructureOrderBy, StructureRootText, StructureNodeText, StructureNodeDefaultIcon, StructureNodeIconsFieldID, StructureNodeIconsFieldValues, StructureNodeIcons, StructureViewWidth, StructureViewTitle |
| XF300/Field | DataSource, Order, FieldOptions |
| XF300/Detail | Caption, Order, Table, KeyFields, HeaderKeyFields, OrderBy, FixedWhere, DetailFunction, ParmType, ParmAdditional, InitialReadCount, InitialListing, InitialMsg |
| XF300/Detail/Column | DataSource, Order, FieldOptions |
| XF300/Detail/Filter | DataSource, Order, FieldOptions |
| XF300/Detail/Button | Position, Number, Caption, Action |
| XF310 | ID, Type, SubsystemID, Name, HeaderTable, HeaderKeyFields, HeaderFixedWhere, DetailTable, DetailKeyFields, DetailFixedWhere, DetailOrderBy, StartInAddMode, Size, InitialMsg |
| XF310/Field | DataSource, Order, FieldOptions |
| XF310/Column | DataSource, Order, FieldOptions |
| XF310/AddRowListColumn | DataSource, Order, FieldOptions |
| XF310/AddRowListButton | Position, Number, Caption, Action |
| XF310/Button | Position, Number, Caption, Action |
| XF390 | ID, Type, SubsystemID, Name, HeaderTable, HeaderKeyFields, HeaderFixedWhere, DetailTable, DetailKeyFields, DetailFixedWhere, DetailOrderBy, PageSize, Direction, Margins, WithPageNumber |
| XF390/HeaderPhrase | Block, Order, Value, Alignment, AlignmentMargin, SpacingAfter, FontID, FontSize, FontStyle, **MarginLeft, MarginRight** |
| XF390/Column | DataSource, Order, Width, Alignment, FieldOptions |
| XF390/Detail | Caption, CaptionFontSize, CaptionFontStyle, Order, Table, KeyFields, HeaderKeyFields, OrderBy, FixedWhere, FontID, FontSize, FontStyle, **RowNoWidth** |
| XF390/Detail/Column | DataSource, Order, Width, Alignment, FieldOptions |

### Canonical and UI mapping (applies to every matrix row)

| Attribute group | Canonical owner / form control |
| --- | --- |
| Function ID / Type / Name / SubsystemID | `fn.id/type/name/group`; named ID input, existing type selector and name input, subsystem input |
| PrimaryTable / HeaderTable | `fn.table`; typed reference text control `機能属性 …`, shared table diagnostics |
| HeaderKeyFields | `fn.headerKeys`; semicolon-delimited key control, not a stale raw attribute override |
| XF310 DetailTable / DetailKeyFields / DetailFixedWhere / DetailOrderBy | `fn.details[0].table/keyFields/attributes.FixedWhere/attributes.OrderBy`; root attribute controls and existing detail forms share these projections |
| XF310 HeaderFixedWhere | canonical FixedWhere alias, falling back to native HeaderFixedWhere only when absent; authored empty wins |
| XF390 legacy DetailTable/keys/conditions/order, root Column | native legacy root settings in `fn.attributes` and `fn.columns`; kept separate from new-style `fn.details[]` so neither generation erases the other |
| Script | `fn.scripts[event=execute].text`; attribute textarea and existing ScriptEditor edit the same executable value |
| Other function attributes | `fn.attributes[name]`; `機能属性 <name>` controls. Booleans preserve absent/T/F; numeric controls preserve strings; categorical controls preserve unfamiliar original values; expressions/messages use text/textarea |
| DataSource / FieldOptions | screen-field `.source/.options`; named source editor, option string input, caption and visibility projections. Existing native option expressions remain editable, not rewritten per sample |
| Field/column/filter/batch Order | canonical array order; accessible up/down controls; original source-node identity follows the object |
| Report Width / Alignment | screen-field `.attributes.Width/Alignment`; numeric / categorical controls on root and detail columns |
| Tab / TabField | `.tabs[].caption`, stable tab identity and `.fields[].tab`; RecordLayoutEditor CRUD/order plus field membership editor; deleting a tab deliberately moves its fields to the main panel |
| Buttons | `.caption/.action/.number/.position`; ButtonEditor add/edit/delete and new up/down controls. Position and Number are independent; duplicate positions/numbers are not silently normalized |
| Detail Caption/Table/keys | `.name/.table/.keyFields/.headerFields`; existing typed detail forms; all other matrix detail attributes use `明細属性 <name>` controls |
| Detail Order | `.details[]` array order; previous and next operations; max XF300=20, XF310=1, XF390=10 |
| Phrase/HeaderPhrase | `.phrases[].attributes[name]`, stable `.id/.sourceNodeId`; PhraseEditor controls for every matrix attribute except array-owned Order; add/edit/delete/up/down |
| Function/detail/table scripts | Existing shared ScriptEditor, event/target validation and script ordering remain in place (not a second E11 scripting implementation) |
| XF310 Web extensions | Existing AddRowListEditor remains shared: candidate table, columns/filters/buttons, mapping/headerMapping, fixedWhere/orderBy. Pre-existing synthetic-detail filters/buttons are also retained as Web model content, not rejected as illegal native slots. Native export rejects unrepresentable Web extensions; complete Web JSON remains available. Native unresolved mapping is not fabricated from a sample |

The original Editor locks ID/type after creation. The existing Web type-conversion control is retained; changing type keeps children and exposes illegal combinations instead of deleting them. The new canonical ID control similarly retains immutable native provenance and leaves dangling references visible. This is a modern editing affordance, not a claim that the old UI permitted renaming, and does not implement E13 copy/history.

## Criterion evidence

1. **Complete inventory and editing.** Exhaustive PDF-scope test plus explicit HTML supplements; `FunctionAttributeEditor.tsx`, `PhraseEditor`, `DefinitionEditor.tsx`, existing RecordLayoutEditor and AddRowListEditor. All eight types can also be created from the UI; XF000 does not require a table.
2. **Typed CRUD/order and navigable failures.** `functionDefinitionProblems` feeds both validateApplication and definitionInspection. Illegal child/type combinations, dangling tabs, duplicate child identities, invalid numeric/boolean values, phrase blocks/font ranges, structure width and report-detail limits have paths. Diagnostic links navigate to the function/row/control. Bad numeric imports remain visible rather than disappearing in a browser number input. Child deletion is explicit; unsupported runtime types do not disable their editing forms.
3. **Single persistence model and preservation.** Both creation/import use the same Zod schema and save boundary. Every newly imported screen field, batch field, button, tab and report detail/phrase has provenance independent of business IDs. Native overlay clones immutable provenance, resolves by identity, reconciles only owned child slots, preserves unknown attributes/descendants and mixed content, and lets canonical changes/deletions win. Unit tests cover reorder/delete/tab moves, both XF390 generations, known-attribute removal, and copied/cross-owner/wrong-kind/duplicate identity rejection. The additive `functionDefinitionIdentityVersion=1` marks new projections without rewriting old revisions. For older saves that lack child provenance, native XML export fails closed with a reimport instruction instead of guessing positions; complete canonical JSON export still preserves their source. Old unprojected phrases are materialized on first edit, and explicit `[]` never resurrects source phrases.
4. **Actual UI lifecycle and executable values.** The dedicated browser spec performs form edits on all eight types, both newly created and imported, save/reload, actual Web download/import, sourceHash/sourceTree equality, apply, XF000 edited script result, XF200 record writes and XF100 edited descending OrderBy. Invalid child combinations are navigable without mutation; schema-rejected save preserves the local draft and saved/active revisions; a concurrent writer yields 409 without overwriting either draft; saved-but-unapplied launcher edits do not affect the active execution. Existing detail-call, record/tab and function/detail script-owner regressions remain acceptance paths for executable XF110/200/300/310 owners.
5. **Dedicated tests and regressions.** `packages/model/src/function-definitions.test.ts`, `packages/legacy-import/src/function-definitions.test.ts`, `tests/fixtures/function-definition-editor.ts`, `tests/e2e/function-definition-editor.spec.ts`, and `apps/web/src/FunctionAttributeEditor.test.tsx`. Existing import preservation, storage draft/conflict and editor specs are retained, not replaced with JSON-only editing tests.

### Runtime availability and uncertainties kept visible

- XF000 script execution, XF100/110 lists, XF200 record forms, XF300 header/details and XF310 aggregate owners remain the shared runtime. Editing a supported definition does not add a new sample-specific interpreter.
- XF290/XF390 PDF execution is **unavailable** and explicitly stated next to their forms; phrase keyword expressions are editable/persisted/exported, not claimed executable. The report endpoint continues rejecting unsupported launches.
- XF000 TimerOption/TimerMessage/ServiceName are editable but old timer/service scheduling remains explicitly unavailable. Other owner-specific runtime gaps (including legacy layout/rendering differences) are not certified by this editing task.
- Native `exportRuntimeFunctionsXml` is a function-scoped library overlay, not a claim of full native application export. It rejects unrepresentable Web-only definitions (held or multiple execute scripts, or independent XF310 detail-header keys/detail-only controls) instead of silently flattening them. The existing Web JSON export/import is the complete document-preserving UI route.
- Original GUI execution, Java-based PDF rendering and Mac operation were not run. They are not E11 editing blockers and are not claimed as compatibility evidence. No external dependency blocks the bounded editing criteria.

## Verification record

The initial gate `.scratch/gate/3da8fc282b44.json` exposed two regressions: the pre-existing XF310 synthetic-detail Web filter/button content must remain legal, and the scan twin-projection assertion must additionally retain the newly projected provenance/raw attributes. Both were corrected without changing the filter fixtures or weakening their behavioral checks. The authoritative final commit-scoped verdict is the **gate JSON returned with the worker SHA**, under `.scratch/gate/<SHA12>.json`, produced by:

`npm run gate -- --spec tests/e2e/function-definition-editor.spec.ts`

Use that JSON (and its referenced log/spec selection), not this document as a second prose test tally. Prior exploratory runs are implementation self-checks only; no deployment, 4317 instance change, push or independent re-review of the fixes was performed.

## Review 1 blocking-findings disposition

Input: `../.orchestration/e11-1014b1-review1.md`, independent read-only review of `081943d93089633d3eb10160a068c453da447595`. The full 237-location matrix and criteria 1–5 above remain acceptance requirements; these fixes do not narrow the whole item. Final verdict remains the clean fix-commit gate JSON returned with the SHA.

| Finding | Fix and counterexample regression |
| --- | --- |
| RV-01 | Function selection/list keys now use a stable owner, never the editable business ID. Imported source identity is kept separate; older Web owners receive additive `editorIdentity` metadata on their first edit, persisted through save/reload. Duplicate supplied owner identities get distinct local keys and are repaired on edit. Replacement/deletion targets the exact object; business-ID-only navigation refuses ambiguous targets. ScriptEditor receives the exact owner for its context instead of finding another function with the colliding ID. Metadata-free external import/save replacement can rebind only a unique business ID at that boundary, before rendering, keeping ScriptEditor mounted and preserving external-revision invalidation of asynchronous checks/completions. An ambiguous external replacement clears selection instead of guessing; a dedicated regression covers unique import/save and ambiguous import followed by explicit owner selection. Dedicated browser regressions for both new and imported definitions rename the later XF100 to the earlier XF000 ID, edit its name, save/reload while colliding, correct/save/reload, collide again and delete only XF100, then verify XF000 and its scripts survive. Invalid draft IDs remain diagnosable rather than erasing owners. |
| RV-02 | Mandatory canonical `scripts` and `details` arrays treat `[]` as explicit deletion, unlike optional unprojected phrase/batch content. Script/detail attribute access no longer falls back to old snapshots; native XF310 export does not fall back to the old root Column twin. UI detail deletion also clears the obsolete twin, and adding a later detail via attribute controls starts with empty columns. Definition scan does not offer the deleted snapshot Script or orphaned detail predicate as live editable content. Import/model regression deletes both collections, JSON saves, exports/reimports, checks empty attributes/collections/columns and keeps immutable source/raw snapshots. Browser regression performs real deletion/save/reload/native roundtrip/Web reimport/apply; the empty launcher explicitly reports no startup script instead of executing its deleted original. |
| RV-03 | Button import and the older-save metadata adapter retain DOM order; the native exporter preserves physical canonical order and uninterpreted source Order attributes. Import/runtime regression uses Order `2`, `10`, `1` with repeated Position and Number, checks last-position action and last-key binding through `listButtons`/`listButtonKeys`, and repeats after save/native export/reimport and via the older-save adapter. Source: pinned XF100.java L944–979, not the field/script sorting utility. |
| RV-04 | Every direct FieldOptions form now shares `screenFieldWithOptions` with definition-scan option edits, synchronizing CAPTION/HIDDEN into canonical caption/visibility, including list/detail/filter/batch/candidate owners. Visibility controls synchronize the HIDDEN token for all those owners too. Removing CAPTION clears an unchanged derived caption, but preserves a separately authored canonical label (the existing imported batch editor regression). Model regression covers replacement/removal/empty caption, independent labels and immutable raw attributes. Browser regression edits XF100 Column and XF110 BatchField options, verifies save/reload and native reimport, then applies the reimport and verifies the changed visible list heading and absent hidden heading against a seeded row. |

Before production fixes, the added RV-02/03 import tests failed on the resurrected Script and wrong button order; RV-01/04 browser counterexamples failed on the unintended XF000 selection and still-checked HIDDEN column. These are reproduction self-checks, not independent review. The first fix gate `.scratch/gate/2ae6acbaf1e8.json` exposed older metadata-free import/save selection regressions; those were corrected without modifying the existing diagnostic/script-editor/script-syntax assertions. The final returned SHA/JSON supersedes that failed intermediate gate. No external blocker remains for these four fixes. Runtime/report/platform limitations above remain unchanged.

## Review 2 RV-05 disposition

Input: `../.orchestration/e11-1014b1-review2.md`, read-only review of `b9f33d3ce95a35c4e00a022581178accb1c1d1ae`. It confirms RV-01–04 resolved and identifies one new blocking native-export case. This fix is an implementation self-check, not a new independent review.

- **RV-05 fixed:** before the guard, an imported XF000 execute rule with `Hold=T` exported successfully and reimported with `attributes: {}`; runnable execute-rule count changed from zero to one. Source check: pinned `XF000.java` L742–750 executes the root Script directly, with no Hold representation. `exportRuntimeFunctionsXml` now rejects held execute rules with an explicit canonical-JSON instruction, just as it already rejects multiple execute rules. The shared editor attribute projection deliberately retains the held body; it must not hide or erase editable code to make native export appear safe.
- **Regression:** the native-format limitation test in `packages/legacy-import/src/function-definitions.test.ts` now covers new and imported documents, single execute + `Hold=T`, complete canonical JSON retention of text/metadata/source, and unchanged input after rejection. Both new/imported counterexamples failed before the production guard (export did not throw).
- **Adjacent safety:** explicit `Hold=F` permits the single-rule native roundtrip; active-plus-held execute rules still hit the multiple-slot rejection rather than selecting one. Child Script slots on function/detail owners keep `Hold=T` and explicit `Hold=F` across export/reimport, overriding their imported Hold snapshot without changing immutable source. Exact `Hold=T` matching follows the existing shared runtime; ordinary non-held export and explicit deletion remain covered by the retained all-eight-type and RV-02 tests.
- **Verification:** the authoritative result is the clean fix-commit `.scratch/gate/<SHA12>.json` returned with the SHA, from `npm run gate -- --spec tests/e2e/function-definition-editor.spec.ts`. No ledger, runtime dispatcher or UI behavior was changed. No external blocker remains for RV-05; the runtime/report/platform limitations above are unchanged.

# M2 — G4 Modeler output and model I/O gaps

Branch `task/m2-g4modeler`, base `ee4bf7e6`. Scope follows [G2MODELER](M2-G2MODELER.md), [GAPMODELER](M2-GAPMODELER.md), [BGAP](M2-BGAP.md), the capability criteria, [source inventory](../inventory/sources.json) and [XML/API index](../inventory/details.md). The inventoried installed desktop source directory was absent. Citations are to the inventoried original help and the prior source audits at pinned `68f1535b`; no native executable comparison. These commands belong to Modeler authoring/publication, not the Driver Session/script API. No dependencies added.

## M33 — partial

- `modeler-native-lists.ts`, `modeler-design-output.ts` (model/storage), `modeler-output-routes.ts`, and `Modeler{DesignFunctions,Domains,Classifications,DesignOutput}.tsx`: function I/O CSV scoped to the exact selected draft function, data type and classification CSV, all through the shared keyboard/context menu, owner endpoint and UTF-8/CP932 adapter. Table workbook sections include key IDs/order and use position/descriptions. WebPage design workbook embeds a validated PNG/JPEG attachment named by the existing workbook screenshot convention or directly referenced as the page; CSV emits the image path. A missing capture is explicit in the artifact. Styled panel/spool rendering and transcript are preserved.
- Sources: `MainMenu.HTML:44,50,54`, `FunctionIO.HTML:29,36,67`, `DialogDocuments.java:384–547,818–875,1634–1676,2112–2429,2481–2553,2622–2700,2781–2960`, `XeadFileFormat.pdf` IO and key attributes. Assumption: the web spreadsheet uses the same project-relative screenshot convention for HTML metadata, not the desktop OS path or automatic capture.
- Tests: `modeler-output-routes.test.ts` selected I/O and bounds refusal, workbook image bytes/absence/annotated output and usage; `modeler-design-output.spec.ts`, `modeler-import.spec.ts` downloads. Remaining: actual HTML→bitmap generation, field-level I/O grids not included in these CSVs, exact native workbook templates/page breaks and native comparison.

## M34 — partial

- `ModelerPrintScenes.tsx` prints ER slide example data as SVG lines rather than a scrolling embedded element; both static decorations and slide data contribute their full printed width/height. `ModelerHtmlPrint.tsx` can lay out sanitized fixed HTML at the selected paper's scaled content width rather than the modal width before measuring and tiling. Browser pagination/fit remain available; known unsupported measurements still refuse visibly.
- Sources: `MainMenu.HTML:23`, `Table.HTML:78–81` / ER, `FunctionIO.HTML:36,67`, `Modeler.java:16504–16530,16717–16930,19550–19675,25378–25497,36619–36633`, `XeadFileFormat.pdf` p.2 Instance. Assumption: approximate SVG text bounds and screen-layout slices; can split lines or graphics at a page seam.
- Tests: `modeler-print-layout.test.tsx` long ER slide content and existing clipping/fit geometry; `modeler-webpage-io.spec.ts` paper-width fixed preview. Remaining: viewport-dependent/authored print CSS and horizontal overflow for fixed mode, custom paper and printer preferences, true native decoration metrics, and physical browser print/render verification.

## M36 — partial

- `modeler-sql-types.ts`, `modeler-sql-import.ts`, `sql-ddl.ts`, `modeler-ddl.ts`, `ModelerImport.tsx`: fixed/variable/long `FOR BIT DATA` types and SQL expressions retained. The existing Modeler-only FK grammar also accepts `ALTER TABLE … ADD [CONSTRAINT name] FOREIGN KEY …` against a creating table in the same submission; relationship metadata is preserved and the completed batch is checked atomically. No SQL execution or grammar change in E18's default parser path.
- Sources: `ImportSQL.HTML:16,22,32–34`, `DialogImportSQL.java:109–238,371–575,747–913`, `XeadFileFormat.pdf` DataType SQLExpression, Driver `Table.HTML:76–80,123–125` and `DataTypeTable.pdf` for binary classes (see [M2-G2IO](M2-G2IO.md)). Assumption: Modeler may resolve same-batch forward declarations since no SQL statements are executed; existing destination tables are not ALTER targets.
- Tests: `modeler-import.test.ts` generic DDL/metadata, unchanged E18 refusal, unsupported ALTER and atomic failure; `modeler-import.spec.ts` imports/saves via the standard UI. Remaining/refused: broader ALTER sequencing, schema-qualified/conditional/temporary definitions, unit modifiers, bare NUMBER, unsigned/enums/sets, special engine syntax, generated identities, MATCH PARTIAL and mappings that cannot be represented using unique Modeler keys/types. Multi-dialect execution parity not asserted.

## M37 — partial

- `modeler-merge-business.ts` remaps topology on append to a matched nonempty flow, translates the donor nodes as a block to the right of the destination's boundary/shapes when needed, and preserves destination shapes, boundary and cumulative slide timings. `modeler-merge.ts`, `application.ts`, `ModelerImport.tsx` and `Modeler.tsx` persist the most recent successful merge log with the accepted document, following the same draft, undo, save and reload path. Refusal/preview and cancellation do not persist new logs.
- Sources: [M37 handoff](../handoff/issues/M37.md), `ImportXead.HTML:23–39,67–69,95–98,133–145`, `DialogImportXEAD.java:400–597,830–1163,1862–1950,2666–2820`, `XeadFileFormat.pdf` SubjectArea/Dataflow. Assumption: apply a fixed layout gutter instead of guessing cross-model identity. Only the latest accepted log belongs to the canonical revision; older saved revision recovery follows normal project behavior.
- Tests: `modeler-merge-business.test.ts` append translation, topology and log; server `modeler-import.test.ts` preview-only then ordinary save/reload; `modeler-import.spec.ts` confirms log UI after reload. Remaining: transfers of opaque children/templates/assets, engine expressions and executable dependencies, idempotent flow re-import, exact text-aware layout/collision handling, multi-entry import audit and native comparisons.

## M38 — partial

- `modeler-external-sync.ts`, `ModelerExternalModels.tsx`: detect a tracked upstream ID replacement of the sole primary key with equal ordered membership and keep the destination key ID/relationships while associating the new donor ID. Local deletion is retained when upstream is unchanged, and prompts local/upstream on a later upstream edit. Unsafe dependent field/key deletion or mutation, missing fields and key collisions still refuse the candidate.
- Sources: `System.HTML:29–31`, `Table.HTML:78–81`, `XeadFileFormat.pdf` RefFiles, SynchFile and TableKey; [M2-REFS](M2-REFS.md). Assumption: a tracked sole PK is a semantic slot; don't infer renames for untracked or other keys.
- Tests: `modeler-external-sync.test.ts` follow the replacement, dependent mutation refusal, local deletion and both decisions; `modeler-external-manual.spec.ts` preview and persistence of the rebind. Remaining: ambiguity/keyless reconciliation, general renames, per-attribute conflict merge, upstream dictionaries/scripts/relationships, engine-dependent forms, project-wide background/saved synchronization and native behavior parity.

## M39 — partial

- `modeler-manual.ts`, `modeler-project.ts`, `ModelerManual.tsx`: publication now embeds and reports the saved design revision for immutable edition provenance; the same revision and output bytes deduplicate, later revisions publish separately, and existing digest links still deliver the original bytes. Retains owner-only catalog/revoke/download and offline scriptless HTML.
- Sources: `Index.html`, `Role.HTML:56–78`, `manualServer/README.txt`, `FunctionIO.HTML:29,36,67`, `Modeler.java:6504–6542,23089–23155`. Assumption: explicit in-project publication plus standalone download; historical revisions cannot be rebuilt from past attachment contents.
- Tests: `modeler-project.test.ts` saved-revision provenance, stable old link/new edition, authorization and stale publication; `modeler-external-manual.spec.ts` publication status and role/screen journey. Remaining: public hosting/access policy and native manualServer protocol, automatic HTML screenshots, unrestricted/remote HTML subresources, historical rebuild and native comparison.

## M17 — partial

- `modeler-whole-scan.ts`, `modeler-extension-text.ts`: retained prose on native descriptor owners (and System root), without duplicate canonical slots, is searchable/editable via existing sparse overlay. Menu options expose independent canonical captions and prose; source/UUID identity survives reordering and keeps the target FunctionID out of replacement. Reuses scan's editor/navigation and bookmark tools; unaddressable options still refused.
- Sources: [M17 handoff](../handoff/issues/M17.md), `MainMenu.HTML:19,35–37`, `DialogScan.java:196–231,516–1007`, `XeadFileFormat.pdf` descriptors and `editor/help/XeafFileFormat.pdf` menu projection. Assumption: conservative prose-attribute names only, never structural tokens, and legacy options lacking stable identity aren't matched by ordinal or shared function ID.
- Tests: `modeler-scan-gaps.test.ts` source tree unchanged, independent repeated option text and native writeback; `modeler-native-scan.spec.ts` projected-owner extension save/reload. Remaining: persistent bookmark slots, more old lossy/ambiguous owners and custom fields not safely classified as prose, and direct jumps into every specialized editor.

## Focused scope and existing consumers

| Change | Direct consumers | New/expanded evidence and follow-up |
| --- | --- | --- |
| CSV and workbook routes | Tools list picker; selected function, classification/domain inspectors; workbook media and annotated canvas fallbacks | `modeler-output-routes.test.ts`; `modeler-design-output.spec.ts`, `modeler-import.spec.ts`. Existing CP932, usage/multi-sheet scope and media assertions kept; real Excel and browser checks deferred. |
| ER and HTML preview geometry | ER print tiles and slide data; WebPage fixed/ordinary/fit toolbar | `modeler-print-layout.test.tsx`; `modeler-webpage-io.spec.ts`; ER editor/live presentation not changed; physical and browser printing deferred. |
| Binary DDL and ALTER grammar | SQL authoring route, generic DDL, E18 default grammar and existing FK refusal | Model and server `modeler-import.test.ts`; `modeler-import.spec.ts`; unchanged SQLTools, native export and SQLite consumers deferred to integration. |
| Matched flow translation and log | Import preview/confirm/cancel, business flow canvas/print, canonical draft/history/save | `modeler-merge-business.test.ts`, server `modeler-import.test.ts`; `modeler-import.spec.ts`; browser/undo regression deferred. |
| Deletion and replacement baseline | External preview/conflict editor/reconfirm/polling, saved table and relation checks | `modeler-external-sync.test.ts`; `modeler-external-manual.spec.ts`; timing/browser regressions deferred. |
| Revision-marked manual | Owner publish/catalog/download/revoke and offline view | `modeler-project.test.ts`; `modeler-external-manual.spec.ts`; browser and native deployment deferred. |
| Source prose and menu-option owners | Whole scan/edit/replacement/bookmark and native export | `modeler-scan-gaps.test.ts`; `modeler-native-scan.spec.ts`; existing category navigation/browser regressions deferred. |

## Bulk verification

Node 24.19.0. `npm run check` passed with 0 errors and 20 pre-existing lint warnings. `npx vp test run` with `--maxWorkers=2` passed all 44 tests in the 8 changed unit files (`apps/server` modeler import/output routes/project, `apps/web` print layout, `packages/legacy-import` scan gaps, `packages/model` external sync/import/merge business). No Playwright, install, full unit run, gate or push. Browser specs authored, not executed.

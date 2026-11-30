# M2 Modeler gap work

Branch `task/m2-gapmodeler`; started by fast-forwarding `integrate/m2b` to `941aec57`. Scope is the eight assigned ledger IDs. The installed help/native GUI and manualServer were not available at the inventoried XTeaLab path. Citations refer to the [source inventory](../inventory/sources.json), [XML/attribute index](../inventory/details.md), and source-backed prior task records rather than new original-binary comparisons. These are Modeler authoring/export commands, not Driver Session methods. No dependency, runtime execution, or business-data changes.

## M01 — partial

- `modeler-er-samples.ts`, `ModelerERSamples.tsx`: author, edit, clear and toggle `SubsystemTable@Instance` / `@ShowInstance` on a uniquely addressed box, independently of native `Instance` child slides. Uses the common draft and existing exporter. Explicit editing of the old synthetic slide still migrates that singleton; adding a real slide no longer clears an independent annotation.
- Source: Modeler `MainMenu.HTML:24–29`, `System.HTML:31–34,55`, `Table.HTML` ER view; `XeadFileFormat.pdf` SubsystemTable and Instance entries; [M01 handoff](../handoff/issues/M01.md) and [M2-MGAP](M2-MGAP.md). Text uses native `#EOL#` encoding; ambiguous box/owner and invalid XML text are refused.
- Tests: `modeler-structural-gaps.test.ts` write/reopen with a retained slide, and `modeler-erdocs.spec.ts` annotation entry alongside slide authoring.
- Remaining: no generic unmodeled/unknown extension structure editing, ambiguous duplicate owner structural moves, unrestricted cross-parent moves, complete root/leaf order controls, or exhaustive native-reader parity.

## M17 — partial

- `modeler-whole-scan.ts`, `modeler-extension-text.ts`: key/key component, reference prose, menu and ER sample text addresses; native samples use source IDs and Web samples use unique frame numbers. Component addresses use the containing key identity and unique field membership. Existing scan editor jumps independently to the address and replacement revalidates the snapshot. Unknown-node attribute scope now includes conventional prose suffixes (e.g. UserRemarks), not arbitrary names or ID/ref tokens.
- Source: `MainMenu.HTML:19,35–37`, `DialogScan.java:196–231,516–1007`, `XeadFileFormat.pdf` TableKeyField and Instance; [M17 handoff](../handoff/issues/M17.md), [M2-MGAP](M2-MGAP.md). XML source is immutable; scan updates use canonical properties or the sparse source-text overlay.
- Tests: `modeler-scan-gaps.test.ts` independent hits, replacement, nested writeback and preserved TargetID; `modeler-native-scan.spec.ts` key-component navigation/edit.
- Remaining: unknown non-prose extension attributes, projected attributes without a verified write path, read-only identity/reference tokens, lost older provenance, invalid/duplicate sample addresses (the edit validator refuses them), frame renumbering of Web samples, persisted bookmarks and direct focus inside every original editor.

## M33 — partial

- `modeler-native-lists.ts`, `modeler-design-output.ts`, `modeler-output-routes.ts`, `Modeler.tsx`: selected-table key grid CSV through existing owner/encoding/escaping adapter; includes native list order, ID, type, components and direction. Function sheets now include external design document and IO field position/source/CRUD columns. The key list is also available in Tools; labels are Web additions, not a claim of an exact native key CSV template.
- Source: `MainMenu.HTML:44,50,54`, `DialogDocuments.java:384–547,818–875,2112–2429,2481–2553,2622–2700,2781–2960`, `XeadFileFormat.pdf` IO field descriptors; [M2-PRINT](M2-PRINT.md), [M2-BGAP](M2-BGAP.md).
- Tests: `modeler-output-routes.test.ts` exact scope and out-of-range refusal, `modeler-design-output.spec.ts` independent field and key downloads.
- Remaining: original workbook template fidelity (function summary and IO sections, detailed table usage/key placements, grouping/empty labels), annotated text runs (FG/BG/underline), HTML rasterization, CSV commands on other grids (including usage, IO, dictionaries), native wrapping/pagination and Excel/native comparisons.

## M34 — partial

- `ModelerPrintScenes.tsx`: enabled native static ER instance text is rendered as SVG with multiline bounds, including off-screen/negative-origin content. Slide mode uses its existing slide track. `ModelerHtmlPrint.tsx`: measured fit-to-one-page option after the current sanitized preview's images/fonts load. Explicit 10–300% print still lets the browser break pages; fit below 10% is refused visibly. Uses existing A4/A3/Letter, margin and orientation semantics. Approximate screen content measurement is not a promise about page-specific authored print CSS or a printer's margins.
- Source: `MainMenu.HTML:23`, `Table.HTML` ER, `FunctionIO.HTML:36,67`, `Modeler.java:16504–16530,16717–16930,19550–19675,25378–25497`; [M2-PRINT](M2-PRINT.md).
- Tests: `modeler-print-layout.test.tsx` annotated ER spans many tiles, geometry and fit-scale/refusal; `modeler-webpage-io.spec.ts` scriptless preview, fixed scale and fit invocation.
- Remaining: no deterministic HTML page preview or physical page count/print verification; browser owns actual pagination and can override CSS. No custom papers, remote HTML print, persisted printer settings, exact desktop routing/font metrics or all native instance decoration variants.

## M36 — partial

- `modeler-sql-types.ts`, `modeler-sql-import.ts`, `sql-ddl.ts`: Modeler design profile accepts explicit 1–9 digit temporal fractional-second precision, time zones, LONG VARCHAR/VARBINARY and additional LOB forms. Domains retain temporal precision in SQLExpression. FK parser admits explicit default-equivalent MATCH SIMPLE/NO ACTION/NOT DEFERRABLE/INITIALLY IMMEDIATE; non-default semantics and repeated ON events refuse atomically. Extra types are not registered in E18 or advertised as executable across databases.
- Source: `ImportSQL.HTML:16,22,32–34`, `DialogImportSQL.java:109–238,371–575,747–913`, `XeadFileFormat.pdf` DataType SQLExpression; [M2-BGAP](M2-BGAP.md). Explicit zero precision remains refused rather than merging it with omitted precision; FK default equivalence assumes standard SQL semantics.
- Tests: `modeler-import.test.ts` precision, FK, E18 separation and prior atomic refusal cases; `modeler-import.spec.ts` timestamp on saved SQL-imported design.
- Remaining: non-default FK actions/match/deferral, unrepresentable FK mappings, constraint-name round trip, bare NUMBER, enum/sets, identity/generated/engine syntax, schema-qualified and temporary/conditional statements, precision/modifier forms outside the validated profile (e.g. CHAR vs BYTE, unsigned), ALTER/import sequencing, and original/native output comparisons.

## M37 — partial

- `modeler-merge-business.ts`, `modeler-merge.ts`, `ModelerImport.tsx`: append remapped incoming nodes and arrows to a matched nonempty flow without discarding destination shapes or boundary. Warn that placements may overlap (importing twice appends twice; no guessed per-shape match). A second pass rebinds simple table Refer mappings by visible table and field IDs, matching destination references by alias; missing dependencies and alias-to-different-target conflicts refuse. Native source identities/baselines do not cross models. Downloadable UTF-8 preview/error log; confirm and revision-checked save remain separate.
- Source: `ImportXead.HTML:23–39,67–69,95–98,133–145`, `DialogImportXEAD.java:830–1163,1862–1950,2666–2820`, and [M37 handoff](../handoff/issues/M37.md). Native replacement is intentionally not used for locally populated drawings.
- Tests: `modeler-merge-business.test.ts` distinct appended topology and mapped references with a forward dependency; `modeler-import.spec.ts` preview-log download.
- Remaining: no arbitrary scripts or opaque table children/attributes, compound/qualified Refer chains, inferred dependencies, copy templates/assets, automatic overlap/layout resolution, complete no-op repeat imports, persistent server-side import log, or native comparator.

## M38 — partial

- `application.ts`, `modeler-external-sync.ts`, `ModelerExternalModels.tsx`: per-path field/key baselines written only by accepted sync. Review upstream deletions and key replacements, keep untracked locals, preserve unchanged upstream values when destination edits differ, refuse overlapping local/upstream edits and changes blocked by relationships, reference keys, managed metadata or existing dependencies. Native writeback does not emit the Web baseline. Older path/digest entries can establish a baseline on review. No automatic writes.
- Source: `System.HTML:29–31`, `Table.HTML:78–81`, `XeadFileFormat.pdf` RefFiles/SynchFile; [M2-REFS](M2-REFS.md). An exact same-ID matching key (or new key) is tracked; ambiguous/key-ID-less variants remain conservative. Merge is per entry, not per attribute.
- Tests: `modeler-external-sync.test.ts` replacement, upstream deletion and local-edit conflict; `modeler-external-manual.spec.ts` review lists deletion counts in the existing stale-confirmation/save journey.
- Remaining: no native auto-apply/polling, merge-choice UI, field renames/key-ID replacement inference, keyless metadata reconciliation, external relationship/script import, upstream dictionary synthesis, or historical/native sync comparisons.

## M39 — partial

- `modeler-manual.ts`, `modeler-project.ts`, `ModelerManual.tsx`: prefer a validated attached screenshot under the existing FormID / native screenshot naming rules for panel/spool; otherwise use existing styled design SVG. Remove technical-only notes from published IO summaries. Owner-only digest-checked `index.html` download is self-contained with an inert CSP and can be hosted separately on a static host. It does not open an anonymous route on this application or expose project files.
- Source: `Index.html`, `Role.HTML:56–78`, `manualServer/README.txt` (inventory), `FunctionIO.HTML:29,36,67`, `Modeler.java:6504–6542,23089–23155`; [M2-REFS](M2-REFS.md), [M2-PRINT](M2-PRINT.md). Screenshot lookup uses the project's root, not OS paths; directly attached webpage rasters are still supported.
- Tests: `modeler-project.test.ts` owner download headers, screenshot precedence, styled fallback, atomic refusal; `modeler-external-manual.spec.ts` download and role/task/screen navigation.
- Remaining: no automatic hosting/catalog/revocation or manualServer protocol, no HTML-to-screenshot renderer or CSS/images subresource bundling for actual HTML files, no host/network files, fixed project-root screenshot lookup, native browser/template comparisons pending.

## Focused scope and existing consumers

| Changed surface | Direct consumers/operations | Changed test evidence | Deferred consumer checks |
| --- | --- | --- | --- |
| ER native instance update and existing draft/export | Sample editor, legacy singleton conversion, diagram print | `modeler-structural-gaps.test.ts`, `modeler-erdocs.spec.ts`, annotated tile in `modeler-print-layout.test.tsx` | Existing `modeler-er-samples.test.ts` (unchanged), native app and browser packages |
| Scan address collection, replacement, text overlay | Scan editor/selection/bookmarks, xead import and native output | `modeler-scan-gaps.test.ts`, `modeler-native-scan.spec.ts` | Existing `modeler-whole-scan.test.ts` (unchanged), UI and native comparison |
| Key grid/export routes and function output rows | Tools CSV/XLSX, field context export, table inspector, shared native list adapter | `modeler-output-routes.test.ts`, `modeler-design-output.spec.ts` | Existing `modeler-native-lists.test.ts` (unchanged), desktop workbook inspection |
| ER annotation geometry and HTML print | ER/Slide print preview, WebPage asset preview and print | `modeler-print-layout.test.tsx`, `modeler-webpage-io.spec.ts` | Actual cross-browser/physical printing and pagination |
| Modeler DDL profile and shared FK parser | SQL import preview/save; E18 grammar consumer without profile | `modeler-import.test.ts` with E18 refusal and `modeler-import.spec.ts` | Existing `sql-ddl.test.ts` and console specs (unchanged); no runtime adapter change |
| Selective merge and downloadable import log | Native upload preview, cancellation, draft/revision save, table/flow/procedure editors | `modeler-merge-business.test.ts`, `modeler-import.spec.ts` | Existing server import/business-flow tests (unchanged); scripts/qualified refs are intentionally refused |
| Accepted external sync baselines | Owner external model inspection, table preview/confirm, normal Save, optional stored schema and native exporter | `modeler-external-sync.test.ts`, `modeler-external-manual.spec.ts` | Full native sync/save comparison and browser execution |
| Manual screenshot lookup and download | Saved revision publication, existing workspace artifacts, M31 screenshot policy | `modeler-project.test.ts`, `modeler-external-manual.spec.ts` | Static deployment/browser and original manualServer verification; no runtime resource changes |

## Bulk verification

- `npm run check` passed: zero errors, 20 warnings in unchanged files.
- `npx vp test run` on the eight changed unit files: 39 tests passed. Files: `apps/server/src/{modeler-output-routes,modeler-project}.test.ts`, `apps/web/src/modeler-print-layout.test.tsx`, `packages/legacy-import/src/{modeler-scan-gaps,modeler-structural-gaps}.test.ts`, `packages/model/src/{modeler-external-sync,modeler-import,modeler-merge-business}.test.ts`.
- No gate, full unit suite or Playwright execution; integration checks are deferred to the coordinator.

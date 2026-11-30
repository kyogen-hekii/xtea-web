# M2 G5 Modeler — remaining engineering slices

Branch `task/m2-g5modeler`, base `0f97a9b1`. Scope follows [G4MODELER](M2-G4MODELER.md), [G4DRIVER](M2-G4DRIVER.md), [G2MODELER](M2-G2MODELER.md), [MODELERCORE](M2-MODELERCORE.md), [IODESIGN](M2-IODESIGN.md), [BGAP](M2-BGAP.md), [REFS](M2-REFS.md), the capability criteria, [source inventory](../inventory/sources.json) and [XML index](../inventory/details.md). The inventoried Modeler/Driver help installation was absent; positions below refer to that inventory and prior pinned-source audits at `68f1535b`, not a new desktop comparison. All commands here are Modeler design operations; no corresponding Driver Session/script calls or business DB writes. No dependencies added. Added explicit project-authored provenance mappings for new production modules in `docs/distribution/materials.json` (required even by the default unit config).

## M01 — partial

- `modeler-native-structure.ts`, `ModelerNativeStructure.tsx`, `Modeler.tsx`: shared descriptor inventory/placement inspector. Reorder same-kind/same-parent projected siblings in list order (swap validated SortKeys where used, else swap canonical positions). Move any of the four supported Function IO kinds between uniquely addressed functions, keeping the original source identity, attributes, and children. Refuse ambiguous endpoints, occupied IO ID/SortKey, and existing source or dangling destination procedure links. Uses the same design draft/undo/PUT and existing XML overlay as specialized editors.
- Sources: [M01 handoff](../handoff/issues/M01.md), `MainMenu.HTML:24–29`, `System.HTML:31–34,55`, `FunctionIO.HTML:19–47,67–84`, `XeadFileFormat.pdf` pp. 2–4. Assumption: retain IO business ID and order where safe; do not rewrite source/target references or rename project files when filenames depend on the function.
- Tests: `modeler-structural-gaps.test.ts` preserves unknown children and styles through export/re-import, rejects referenced move, swaps dictionary sort order; `modeler-native-placement.spec.ts` moves a report through the UI, then edits/saves/reloads it.
- Remaining: generalized create/delete or arbitrary cross-parent moves for projected elements, unknown/unprojected structural XML, independently mutable ambiguous duplicates without source identity, root/leaf collections outside the descriptor list, attachments/opaque reference rebinding, exact native export parity. Flow nodes/lines, TaskAction hierarchy and mixed-kind I/O order retain their specialized rules.

## M17 — partial

- `modeler-scan-bookmarks.ts`, `ModelerWholeScan.tsx`: slots 1–9 and stale/deleted markers survive reload and remount without changing design revisions; key is project/document on this browser profile, and no prose or hit text is persisted. `modeler-scan-editor-target.ts` and `Modeler.tsx`: optional jump from the scan editor to the resolved Role/Task/procedure step or the owning Function/IO, with IOTable field selection when supported. Existing scan entry points, search/replace semantics and inline fallback stay intact.
- Sources: [M17 handoff](../handoff/issues/M17.md), `MainMenu.HTML:19,35–37`, `DialogScan.java:196–231,516–1007`, `XeadFileFormat.pdf` descriptors. Assumption: personal bookmarks are browser preferences, not native document attributes, and a missing owner observed in a draft stays tombstoned until explicitly reassigned.
- Tests: `modeler-scan-bookmarks.test.ts` storage normalization, scope, tombstone reuse, moved IO editor resolution; `modeler-native-scan.spec.ts` reload/jump and `modeler-native-placement.spec.ts` specialized report jump.
- Remaining: server/account/cross-device or concurrent-tab storage, tombstones for deletions never observed by that browser, additional unaddressable/old lossy owners and ambiguous names, scan slots not classified as prose, stable identities for renumbered Web ER slides, and exact attribute/row jumps in every specialized editor. This does not broaden the text replacement allowlist.

## M28 — partial

- `modeler-io-canvas.ts`, `ModelerIOCanvas.tsx`: move a styled report rectangle to an explicit row/column as one undoable transition, including overlapping source/destination; cut from the original snapshot and overwrite at the destination using the existing rich clipboard geometry. Reject out-of-bounds/unsupported formats and source styles carrying opaque metadata; no partial draft writes.
- Sources: `FunctionIO.HTML:67–77,84+`, `XeadFileFormat.pdf` p. 3 `IOSpool`/`IOSpoolStyle`, pinned `Modeler.java:25378–25404,29024–29170,30555–30623,31742–31931`. Assumption: explicit placement is overwrite, not insertion, with the existing Web code-point columns and native UTF-16 style offsets.
- Tests: `modeler-io-canvas.test.ts` overlapping styled move/out-of-bounds; `modeler-native-placement.spec.ts` reports across functions, layout edit and save/reopen.
- Remaining: OS clipboard interchange, drag auto-scroll and touch gestures, native byte-column/grapheme/font metrics and all border-joining variants, original rendering/physical print parity.

## M36 — partial

- `modeler-sql-types.ts`, `modeler-sql-import.ts`, `sql-ddl.ts`, `modeler-ddl.ts`: design-only `CHAR(n BYTE|CHAR)` and `VARCHAR2(n BYTE|CHAR)` preserve the explicit modifier in generated domain SQLExpression and generic DDL. Refuse when domain generation is off and in SQLite DDL (no silent length-unit conversion). Allow multiple comma-separated `ADD [CONSTRAINT name] FOREIGN KEY` clauses in a single same-batch ALTER. No SQL execution or E18 default grammar expansion.
- Sources: `ImportSQL.HTML:16,22,32–34`, `DialogImportSQL.java:109–238,371–575,747–913`, `XeadFileFormat.pdf` DataType SQLExpression; [G4MODELER](M2-G4MODELER.md). Assumption: retain recognized syntax as the physical SQL declaration, not a guarantee that arbitrary dialects accept or execute it.
- Tests: `modeler-import.test.ts` generic DDL, two named FK mappings, E18/SQLite and domains-off refusal; `modeler-import.spec.ts` import and reopen from the normal UI.
- Remaining: wider dialect grammar and ALTER sequencing, schema-qualified/temporary/conditional tables, other modifier families, bare NUMBER, enums/sets/unsigned, generated/engine-specific forms, `MATCH PARTIAL`, FK mappings without representable unique keys and full native/DB comparisons.

## M37 — partial

- `modeler-merge-business.ts`, `modeler-merge-flow-repeat.ts`, `native-definitions.ts`: mark new append batches in saved Web metadata. Only an intact, most recent equivalent batch in the same flow is suppressed (same mapped role/task/link topology, attributes, relative horizontal layout and absolute vertical layout). An altered or unrelated drawing still appends with the existing translation. This shares the existing selective preview/log/confirm/save transaction with table-script and reference rebinding; no opaque code execution or cross-model identity assumptions.
- Sources: [M37 handoff](../handoff/issues/M37.md), `ImportXead.HTML:23–39,67–69,95–98,133–145`, `DialogImportXEAD.java:400–597,830–1163,1862–1950,2666–2820`, `XeadFileFormat.pdf` SubjectArea/Dataflow, Driver `XeafFileFormat.pdf` p. 2 Script. Assumption: compare mapped semantics instead of donor object IDs, ignore uniform horizontal translation, avoid guessing older matches. Batch markers are not emitted to xead.
- Tests: `modeler-merge-business.test.ts` repeat refusal-to-duplicate, changed-donor append and existing reference/script paths; `modeler-import.spec.ts` select a flow and a scripted table together, persist then re-preview.
- Remaining: deduplication after native re-import or across intervening appends, opaque templates/assets/children, arbitrary script references/engine expressions and executable dependency inference, all exact placement rules, multi-entry import audit and desktop comparison. Existing supported table Refer/Script merge grammar is unchanged.

## M38 — partial

- `modeler-sync-field-merge.ts`, `modeler-external-sync.ts`: compare tracked field name/description and their XML mirrors as independent groups; other field shape/metadata are one protected group. Independent changes converge, conflicting edits still enter the existing local/upstream review; dependency guards remain. `ModelerExternalMonitor.tsx`, `Modeler.tsx`: opt-in design-wide background change detection across accepted table baselines, independent of which table is selected; deduplicates paths and uses existing owner-only reference API. Offers a jump for review, never changes a draft or a saved revision. The existing open-table automatic draft option is unchanged.
- Sources: `System.HTML:29–31`, `Table.HTML:78–81`, `XeadFileFormat.pdf` RefFiles/SynchFile and TableKey, [REFS](M2-REFS.md). Assumption: monitor the open design, poll every 30 seconds with up to 25 reference files, and flag content digest changes even if only another table changed upstream.
- Tests: `modeler-external-sync.test.ts` independent and overlapping edits; `modeler-external-manual.spec.ts` monitor result and no implicit sync after an upstream file change.
- Remaining: server/background job when editor is closed, automatic saved synchronization, project-wide batch apply, arbitrary per-attribute/type/key merging, keyless/rename/ambiguity reconciliation, upstream dictionaries/scripts/relationships, native automatic timing/parity.

## M39 — partial

- `application-store.ts` and storage `index.ts`: read a named saved revision through the same definition hydration as the current draft, without restoring it. `modeler-project.ts`, `modeler-manual.ts`, `ModelerManual.tsx`: owner-only revision-checked rebuild from an earlier saved revision number. Produces an inert, explicitly labeled design-only edition using saved canvas descriptions and styles, never current attachments; refuses a referenced historical WebPage attachment atomically. Uses existing digest publication/catalog/download/revoke.
- Sources: `Index.html`, `Role.HTML:56–78`, `manualServer/README.txt`, `FunctionIO.HTML:29,36,67`, `Modeler.java:6504–6542,23089–23155`. Assumption: saved definition history and mutable attachment inventory have different lifetimes; old attachment bytes are not assumed recoverable. A rebuild does not claim byte identity with an earlier full publication.
- Tests: `modeler-project.test.ts` authorization, stale expected revision, older title and immutable draft; refuses missing historical asset coverage with no edition write. `modeler-external-manual.spec.ts` rebuild then opens the historic edition.
- Remaining: historical attachment snapshots and full replay fidelity, revision picker/history enumeration, anonymous hosting/access policy and native manualServer protocol, automated raster screenshots and broader HTML/subresources, native comparison.

## Focused scope and existing consumers

| Changed surface | Affected existing consumers/operations | New/expanded evidence | Deferred/excluded |
| --- | --- | --- | --- |
| Native descriptor placement | Function IO/canvas inspector, procedure link resolver, original children/metadata, design draft/undo/native export | `modeler-structural-gaps.test.ts`, `modeler-native-placement.spec.ts` | Existing `modeler-structure.spec.ts`, `modeler-procedure-links.spec.ts` and native reader suites deferred to integration. |
| Scan slots and jumps | Scan picker, deletion/reuse, scan text editor, procedure and IO inspector state | `modeler-scan-bookmarks.test.ts`, `modeler-native-scan.spec.ts`, `modeler-native-placement.spec.ts` | Existing `modeler-whole-scan.spec.ts` and definition bookmark regressions deferred. |
| Report rectangle move | Rich clipboard, overlap/style ownership, canvas editor, persistence | `modeler-io-canvas.test.ts`, `modeler-native-placement.spec.ts` | Existing `modeler-io-canvas.spec.ts` keyboard/print consumers deferred; no runtime report change. |
| Modeler grammar & DDL | SQL import preview, shared parser's E18 profile, generic exporter/SQLite refusal | `modeler-import.test.ts`, `modeler-import.spec.ts` | Existing `sql-ddl.test.ts`, `sql-console.spec.ts` and native DDL consumers deferred. |
| Flow import batch marker | Selective preview/cancel/apply, saved merge log, flow/procedure views, XML overlay | `modeler-merge-business.test.ts`, `modeler-import.spec.ts` | Existing server import/flow and native-reader regression suites deferred. |
| Sync grouping and monitor | Tracked fields, relationship/dependency validation, selecting tables and manual/automatic single-table review | `modeler-external-sync.test.ts`, `modeler-external-manual.spec.ts` | No server timer or saved writes; browser timing deferred. |
| Historical read and manual rebuild | Current draft hydration, owner publication, inert download/catalog and revocation | `modeler-project.test.ts`, `modeler-external-manual.spec.ts` | Existing application-store/runtime hydration regression suite deferred; no historical attachment or data restore. |

## Bulk verification

`npm run check` passed (0 errors, 20 pre-existing warnings). The seven changed unit files passed (50 tests) with `npx vp test run … --maxWorkers=2`: `packages/model/src/{modeler-import,modeler-external-sync,modeler-io-canvas,modeler-merge-business}.test.ts`, `packages/legacy-import/src/modeler-structural-gaps.test.ts`, `apps/web/src/modeler-scan-bookmarks.test.ts`, `apps/server/src/modeler-project.test.ts`. The first run detected missing distribution source mappings before starting; the new mappings are included. Browser specs were authored/updated but not executed. No full unit run, gate, dependency install or push.

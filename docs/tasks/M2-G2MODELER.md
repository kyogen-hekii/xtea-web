# M2 Modeler gap closure, third pass

Branch `task/m2-g2modeler`, base `66c5d642`. Scope: M01, M17, M33, M34, M36–M39. Read the ledger draft, [capability criteria](../inventory/capabilities.json), [attribute index](../inventory/details.md), [source inventory](../inventory/sources.json), and [prior gap passes](M2-GAPMODELER.md). The installed 1.4.50 files were not present at the inventoried XTeaLab path. References below are to inventory locations and the pinned-source audit in [M2-MGAP](M2-MGAP.md), [M2-BGAP](M2-BGAP.md), [M2-PRINT](M2-PRINT.md), and [M2-REFS](M2-REFS.md); no new native binary comparison is claimed. These are design authoring/output commands, not Driver Session APIs. No business data or runtime dispatch changed.

## M01 — partial

- `packages/model/src/model-relations.ts`, `apps/web/src/Modeler.tsx`: move the selected root relationship one position independently of the ER placements. Resolves the exact native/source owner or Web ID, refuses stale/ambiguous identities, preserves attached unknown children and uses ordinary draft/undo/save/native export.
- Source: [handoff](../handoff/issues/M01.md), `MainMenu.HTML:24–29`, `System.HTML:31–34,55`, `XeadFileFormat.pdf` Relationship and SubsystemRelationship. Assumption: order is XML/canonical definition order, not diagram rendering order.
- Tests: `modeler-structural-gaps.test.ts` edits, exports and reopens reversed order with source extensions; `modeler-structure.spec.ts` adds the save/reload journey.
- Remaining: generalized structural editing of unprojected elements, cross-parent moves, other root/leaf ordering and native comparison.

## M17 — partial

- `packages/model/src/modeler-whole-scan.ts`, `apps/web/src/Modeler.tsx`: separate scan/edit/bookmark owners for repeated native relationship IDs, selection of the exact relation, table context for key components, diagram context for boxes/samples and a bookmark target for unannotated key components. Still edits the canonical model; identities and reference tokens are not replaceable prose.
- Source: [handoff](../handoff/issues/M17.md), `MainMenu.HTML:19,35–37`, `DialogScan.java:196–231,516–1007`, native relationship/key attributes in `XeadFileFormat.pdf`. Assumption: source identity is usable only when retained and unambiguous; Web key components use unique field membership.
- Tests: `modeler-scan-gaps.test.ts` independently finds and edits a duplicate relationship after reorder; `modeler-native-scan.spec.ts` adds nested key-component bookmark and jump.
- Remaining: persistent bookmark slots; independent owner identities for other ambiguous business nodes, older lossy snapshots and renumbered Web ER frames; unknown non-prose attrs and direct focus in every original editor.

## M33 — partial

- `modeler-native-lists.ts`, `modeler-design-output.ts` (model/storage), `modeler-output-routes.ts`, `Modeler.tsx`: right-click/disclosure UTF-8 or CP932 list for the selected table's usage grid, using exact canonical draft scope. Native-style columns here are Web-defined labels; exact original template is not asserted.
- `packages/storage/src/modeler-canvas-image.ts`, `packages/storage/src/modeler-design-output.ts`, `apps/server/src/modeler-manual.ts`: share fixed-column native canvas artwork. XLSX inserts PNG artwork for annotated panels/spools when no validated screenshot has precedence; keeps the plain text transcript. FG, BG, underline and layer order use the canonical UTF-16 runs. Invalid styles refuse; artwork follows Excel row bounds and shared image limits. Font/rendering differs from Swing and is not editable rich-cell text.
- Source: `MainMenu.HTML:44,50,54`; `DialogDocuments.java:384–547,818–875,2112–2429,2481–2553,2622–2700,2781–2960`; panel/spool style nodes in `XeadFileFormat.pdf`. Tests: `modeler-output-routes.test.ts` exact draft/owner scope and workbook media/transcript; `modeler-design-output.spec.ts` usage grid download. Manual regression test continues to check SVG layers.
- Remaining: actual HTML-to-bitmap workbook images, CSV menus on IO and dictionary grids, exact workbook/usage templates, pagination and native Excel comparison.

## M34 — partial

- `apps/web/src/ModelerHtmlPrint.tsx`: opt-in fixed-page preview and print for the sanitized project HTML snapshot. Bounded paper-content boxes, fixed scale, counted and clipped slices in scriptless frames; routine browser-flow and fit options remain. Refuses known viewport-dependent/overflowing content, missing subresources and overlarge output rather than silently switching mode. Assumption: preserve screen layout and slice it, not reflow at element/line boundaries.
- Source: `MainMenu.HTML:23`, `Table.HTML` ER view, `FunctionIO.HTML:36,67`, `Modeler.java:16504–16530,16717–16930,19550–19675,25378–25497`. Tests: `modeler-print-layout.test.tsx` page geometry, caps and escaped snapshot; `modeler-webpage-io.spec.ts` fixed preview and ordinary print invocation.
- Remaining: authored print/media CSS and responsive/full-width overflow layouts in fixed mode; browser painting/physical print output of nested frames; exact native metrics, custom paper and persistent printer preferences. Content may be clipped at page seams by design; no cross-browser physical-page guarantee.

## M36 — partial

- `sql-ddl.ts`, `modeler-sql-import.ts`, `modeler-sql-types.ts`, `modeler-ddl.ts`: design importer retains named FK constraints and recognized `ON DELETE`/`ON UPDATE`, `MATCH FULL`/`SIMPLE`, and deferral syntax as relationship metadata. Generic DDL emits the validated clauses; SQLite structure reconciliation refuses non-default semantics. Supports standard spelled-out binary, character and national character large-object aliases in the design profile. The E18 caller does not opt into the profile or change its treatment of FK clauses.
- Source: `ImportSQL.HTML:16,22,32–34`, `DialogImportSQL.java:109–238,371–575,747–913`, native DataType SQLExpression in `XeadFileFormat.pdf`. Assumption: Web relationship metadata preserves semantics for the generic SQL exporter; desktop consumers need not interpret the added attributes.
- Tests: `modeler-import.test.ts` metadata, generic SQL, SQLite refusal, dialect aliases, and atomic failure; `modeler-import.spec.ts` checks persisted non-default action via the ordinary import route/UI.
- Remaining/refused: MATCH PARTIAL, unsupported explicit FK mapping, schema-qualified/conditional/temporary tables, bare NUMBER, unit modifiers, unsigned/enums/sets, sequences/generated/engine syntax and ALTER sequencing; no dialect-specific execution/parity. Existing unique-domain mapping constraints still apply.

## M37 — partial

- `packages/model/src/modeler-merge.ts`: same-name table scripts merge with destination-local IDs and other scripts intact; script text is copied opaquely with an explicit warning, not executed, rewritten or validated as proof of compatibility. Rebind multi-column and owner-/prior-alias-qualified `WithKeyFields` through selected or already-matched visible fields/tables; reject missing, forward, ambiguous and incompatible destination ordering. No partial writes. Retain simple Optional metadata and normalize Order when required for native reload. Source identities never move between models.
- Source: [handoff](../handoff/issues/M37.md), `ImportXead.HTML:23–39,67–69,95–98,133–145`, `DialogImportXEAD.java:830–1163,1862–1950,2666–2820`, table/reference attributes and Driver `XeafFileFormat.pdf` Script descriptors. Assumption: exact nonblank script name is the match key within one table; arbitrary code references are not inferable.
- Tests: `modeler-merge-business.test.ts` qualified reference rebind, idempotent named scripts and refused forward reference; `modeler-import.spec.ts` native XML upload with script, log and saved result.
- Remaining: opaque children/template/asset transfers, compound engine expressions or ambiguous reference chains, cross-model executable dependencies, rewrite of IDs in code, persistent server import log and native comparator.

## M38 — partial

- `packages/model/src/modeler-external-sync.ts`, `apps/web/src/ModelerExternalModels.tsx`: explicit opt-in on the open table polls its associated file every 30 seconds and applies a conflict-free candidate to the undoable draft after rechecking current digest and draft, never auto-saves. For tracked simultaneous field/key edits and overlapping upstream deletions, compare whole entries, select local or upstream, and explicitly confirm. Preserving an edited entry against upstream deletion detaches it from the baseline. Hard relationship/reference/use guards still refuse unsafe changes. Choices are bound to one source snapshot and draft.
- Source: `System.HTML:29–31`, `Table.HTML:78–81`, `XeadFileFormat.pdf` RefFiles/SynchFile. Assumption: polling/opt-in lifetime is the open table; first synchronization still edits no saved revision. Tests: `modeler-external-sync.test.ts` choices, retention after deletion and unchanged-source baselines; `modeler-external-manual.spec.ts` auto draft vs saved revision and existing stale-confirm/save journey.
- Remaining: project-wide/background sync, automatic saved revision writes, merge per attribute or across a local delete/rename, keyless/ambiguous identities, unrepresentable dependencies, upstream domains/scripts/relationships and native automatic timing parity.

## M39 — partial

- `apps/server/src/modeler-project.ts`, `modeler-manual.ts`, `modeler-manual-html.ts`, `apps/web/src/ModelerManual.tsx`: owner-only catalog of stored digest editions and revision-checked revocation. Existing publication from saved revision, manual role/task/step navigation, static download and image precedence remain. Attached UTF-8 Web pages get an inert offline static HTML capture with local CSS and raster images (including supported CSS `url()`); it is embedded in a sandboxed frame. Missing/unsupported subresources abort publication atomically. Direct legacy missing file reports remain visible. No server outbound requests or arbitrary host file reads.
- Source: `Index.html`, `Role.HTML:56–78`, `manualServer/README.txt` inventory, `FunctionIO.HTML:29,36,67`, `Modeler.java:6504–6542,23089–23155`. Assumption: owner hosting is in-app; copies downloaded or separately hosted cannot be revoked. Static capture strips scripts, actions and active content; it is not a runtime screenshot. Stylesheet imports, custom fonts, SVG, srcset and unsupported CSS forms are not bundled.
- Tests: `modeler-project.test.ts` offline CSS/image bundle, atomic missing resource, auth and stale revoke; `modeler-external-manual.spec.ts` catalog after reload and revoke, plus prior role/task/screen navigation.
- Remaining: anonymous/external manualServer protocol and admin policy, actual HTML raster screenshots, unrestricted HTML/assets/recursive CSS, OS path preferences and native comparison.
- Dependency: `apps/server/package.json` now directly declares exact `parse5@8.0.1` (already present via dev tools). The lockfile promotes it and `entities@8.1.0` to production; captured existing MIT/BSD notice bytes and tree hashes in `docs/distribution`. No package installation. Coordinator should reconcile the lockfile hash/inventory if merging other lockfile changes and verify distribution in the integration gate.

## Focused scope and existing consumers

| Change | Direct consumers | Changed test evidence | Integration follow-up |
| --- | --- | --- | --- |
| Root relationship collection order | Modeler selection, draft/save and native export reconciliation; diagram placements separate | `modeler-structural-gaps.test.ts`; `modeler-structure.spec.ts` | Relationship/diagram browser suites and native viewer |
| Source-addressed scan owners | Whole scan hit, exact replacement, nested editor jumps, temporary bookmark slots | `modeler-scan-gaps.test.ts`; `modeler-native-scan.spec.ts` | Existing whole-scan/definition-bookmark browser regressions |
| Usage list and shared canvas artwork | Tools and inspector CSV, Modeler workbook assets/fallback and manual screen display | `modeler-output-routes.test.ts`, `modeler-project.test.ts`; `modeler-design-output.spec.ts` | Existing native lists, actual workbook viewers, preexisting matrix and Driver Excel primitives unchanged |
| Fixed HTML panels | WebPage preview, ordinary browser print and fit, fixed mode | `modeler-print-layout.test.tsx`; `modeler-webpage-io.spec.ts` | Browser print dialog and physical paint unverified; no shared flow/ER tiler change |
| FK/type profile and generic SQL renderer | Owner import/DDL preview, SQLite verification, shared E18 parser without Modeler profile | `modeler-import.test.ts`; `modeler-import.spec.ts` | Existing SQL console/parser and SQLite verification regressions |
| Donor table scripts/prior-alias refs | Owner upload/preview/log/confirm, native exchange, save history | `modeler-merge-business.test.ts`; `modeler-import.spec.ts` | Existing modeler import route coverage, encoded native export and external desktop behavior |
| Sync choices and polling | Owner external reference inspection, undo/draft and revisioned save | `modeler-external-sync.test.ts`; `modeler-external-manual.spec.ts` | Browser timing, stale responses and multi-tab save coordination |
| Manual catalog, sandbox capture and revoke | Saved publication, workspace revision checks, authenticated route and offline download | `modeler-project.test.ts`; `modeler-external-manual.spec.ts` | Browser sandbox and offline rendering, distribution dependency startup and packaged server |

## Bulk verification

- `npm run check`: passed, zero errors and 20 unchanged warnings.
- `npx vp test run` on eight changed unit files: 45 tests passed. Files: `apps/server/src/{modeler-project,modeler-output-routes}.test.ts`, `apps/web/src/modeler-print-layout.test.tsx`, `packages/model/src/{modeler-external-sync,modeler-import,modeler-merge-business}.test.ts`, `packages/legacy-import/src/{modeler-scan-gaps,modeler-structural-gaps}.test.ts`.
- No gate, Playwright, complete unit suite, install or push. Integration gate and native comparison deferred.

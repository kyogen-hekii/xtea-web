# M1 criterion audit — batch 1111a

Audit date: 2026-11-11. **Fixed main baseline: `1bf9803dc3ff0d01b7bb2026aa3669442d55fe0d`.** Later worker branches are not evidence on this baseline. This is a documentation/evidence audit, not an independent implementation review, a fresh browser run, deployment approval, or milestone completion.

Authority: [the unchanged 36 acceptance conditions](m1-midpoint.md), [progress/completion rule](progress.json), [decisions D1–D16 and X1–X4](m1-decisions.md), [ADR 0008](../adr/0008-engine-internals-and-rare-features.md). The capability ledger is read-only. Its `implemented` means implementation acceptance, not original comparison. Historical reports can say implemented although a later finding reopened the item: S14/R05/R16 are examples. Existing progress notes/commits/verificationHistory are retained as historical records; this proposal's current conclusions are the per-part tables below, not the old notes. Source citations below identify the original contract through committed source-audit documents; no original executable was run for this audit.

## Classification and scope

- **evidenced**: the stated part has implementation/assertion or documentary evidence on this main baseline. This does not promote the whole capability to `verified`.
- **pending**: a named ledger owner covers the missing implementation/comparison/acceptance evidence. An implemented owner can still lack the narrower milestone evidence; such newly identified follow-ups are identified below.
- **held**: only an explicitly after-M1 part under D2/D8/D9/D10/X1/X3/X4. A hold is not an implemented feature. X2 is *unverified*, not an after-M1 waiver. D11/D14/D15 are now decisions to implement; D16 requires visible atomic refusal and editable definitions, not blanket completion.
- **gap**: the milestone asks for a behavior/evidence deliverable not covered by the implemented owner checklist or the named open work. These need an explicit acceptance task; related ledger IDs are listed, not silently redefined.

A proposed criterion is `verified` only if every part is evidenced or held. Otherwise it is `in_progress` when some work/evidence exists; `pending` is reserved for a wholly unstarted criterion. Source-backed implementation is sufficient where the criterion asks to implement a rule; where it explicitly asks for original execution/comparison, Web-only expectations and source reading are insufficient. The audit does not turn unknown historical capture commands into provenance.

> **Update at integration 92c96266 (2026-11-12, coordinator):** GAP-01 and GAP-02 are integrated (2a771a7e, docs/review/reports/M35-50a0b9ea.md), and FIX-1106c closes the S14 and R05 parts (92c96266, docs/review/reports/FIX-0b54748d.md). G01.4, G02.4, G05.3 and G05.4 are therefore `verified` in progress.json: 22 verified / 14 in_progress. The tables below keep the audited state at main 1bf9803d.

## Summary — 18 verified / 18 in_progress / 0 pending (after review RV-M1A-1111A-01)

| Criterion | Proposed status | Remaining reason |
| --- | --- | --- |
| G00.1 | in_progress | O09: complete distribution/pinned-source classification, especially Modeler relationship behavior |
| G00.2 | in_progress | O09: original six-owner/reference/AS event logs, not just Web event matrix |
| G00.3 | in_progress | O09: complete original transaction/termination outcome coverage |
| G00.4 | in_progress | O09: the capture procedure does not yet cover outputs (PDF/XLSX from dedicated report definitions); display, return values, DB values and events are covered (RV-M1A-1111A-01) |
| G01.1 | verified | Evaluator API, validation and CHECK invariance evidenced |
| G01.2 | in_progress | O09/S16: original concurrency and unresolved abnormal-return differences |
| G01.3 | verified | Operation-form local shared transaction, precision, audit and conflict paths evidenced |
| G01.4 | in_progress | S14: independent system-variant durability missing |
| G02.1 | verified | Six types use shared retained callers; native AddRowList held X1 |
| G02.2 | in_progress | R05 error close; R30/S01 outcome re-audit |
| G02.3 | verified | Dialog/prompt/candidate controls evidenced; D2/D8 holds remain visible |
| G02.4 | in_progress | R05: later-block read failure leaves child waiting |
| G03.1 | verified | All-row CHECK/UPDATE, late-failure and selected-set conflict evidence |
| G03.2 | in_progress | O09/R11: NULL/precision and original grouping/follow-up comparison evidence incomplete |
| G03.3 | verified | Available additions/mixed update/numbering/AS/delete; native AddRowList held X1 |
| G03.4 | verified | Browser events/control/errors, 20 tabs and explicit bounds/continuation |
| G04.1 | verified | Typed editing/new-import shared forms and save/apply consumers |
| G04.2 | verified | Located syntax, events/Hold and dependency/use diagnostics/navigation |
| G04.3 | verified | Copy identity, dependency deletion and atomic undo/conflict preservation |
| G04.4 | verified | Search/replacement, menu and inert layout preview; unknown metadata retained |
| G05.1 | verified | Domain uses, propagation/invalid preview and design-only reload |
| G05.2 | verified | Key/domain-based classification, conditions, drawing and guards |
| G05.3 | in_progress | **GAP-02:** individual Modeler field copy on design-only definitions is missing; other CRUD/history/geometry evidenced |
| G05.4 | in_progress | **GAP-01:** SQLite DDL preview and temporary-DB structure comparison |
| G06.1 | verified | Genuine XF290 PDF, Japanese project font, events and FILE_NAME/failure handling |
| G06.2 | in_progress | R16 missing-image continuation; O09 original graphics/boundary comparisons |
| G06.3 | verified | Genuine XLSX OUTPUT of the stated displayed set with typed/formatted values |
| G06.4 | in_progress | O09 original PDF/XLSX comparison; D9 license decision held |
| G07.1 | verified | Whole manifest/history/DB/assets and snapshot busy/writer protection |
| G07.2 | verified | Validated new-project restore; existing replacement is not exposed |
| G07.3 | verified | Corruption/path/version/staging failures and full restored-content checks |
| G07.4 | in_progress | O03 actual server-restart journey; O06 Mac operation runbook/checklist (owner outside the 78-item M1 union) |
| G08.1 | in_progress | O01 full two-app journey still starts from fixtures, not model design in both journeys |
| G08.2 | in_progress | O09 six audits/original method comparisons; original application execution held X3 |
| G08.3 | in_progress | O01/O09 final exact-tip full integration verdict required |
| G08.4 | in_progress | Final integration/ledger reconciliation and authorized live update/data-invariance record |

## Gaps requiring explicit acceptance work

1. **GAP-01 — G05.4, SQLite design DDL.** M35 generates an explicitly *generic X-TEA SQL template*. It emits `ALTER TABLE … ADD CONSTRAINT`, optional inline `COMMENT` / `COMMENT ON` and source SQLExpression/settings. There is no SQLite-target renderer for design-model relationships, and no test applies the previewed design DDL to a disposable SQLite DB and compares columns/types/PK/SK/XK/FK/conditional exclusions. `docs/tasks/M35.md` deliberately requires no execution; O02 applies **runtime** definitions and is not this missing design-DDL consumer. Required work: a shared SQLite-target transform/preview, correct conditional relationship mapping, disposable application/structural assertion, and explicit remaining other-dialect scope. Do not mark G05.4 verified from M35's implemented status.
2. **GAP-02 — G05.3, individual Modeler field copy.** Original pinned Modeler 1.4.49 `68f1535b`, `Modeler.java:21435–21489` (`pasteChildNode` / Paste TableField), creates a new field ID/order, copies field attributes/domain, and adds applicable IOTableField entries. The source was read from the read-only sibling source cache. `apps/web/src/Modeler.tsx` exposes table copy and field add/delete/up/down, but no field-copy operation; `packages/model/src/modeler-fields.ts` has no copy transform. E13's `copyDefinitionNode` can copy fields, but its node panel is mounted only for `editorDocument.kind === 'runtime'` (`apps/web/src/ApplicationStudio.tsx:760–810`), so it does not supply design-only Modeler field copy. M07 owns whole-table copy; M08's completed C1 explicitly covers add/remove/reorder, not field copy; M16 records accepted operations but does not add this one. Required work: an explicit Modeler single-field copy action using shared identity/provenance/dependency rules, new/imported design-only save/reload and one-step Undo/Redo tests. Whole-table copied descendants are not evidence for copying an individual field.

The missing G07.4 Mac runbook is **not** an uncovered-ledger gap: a repository-wide search found **O06**, `docs/handoff/issues/O06.md`, “修正設計と作業順” 3, which explicitly owns a Mac operation procedure and separate result recording. O06 is absent from the 78-item M1 group union. Its *procedure-only* part therefore needs an explicit M1 acceptance follow-up; do not pull all Mac installation/distribution acceptance into M1 or claim Mac success.

Existing-target overwrite is **not** counted as a gap: G07.2 says “if restoring into an existing project”; the implementation exposes only new UUID restoration. The source/unrelated target remains intact, and collision is refused. Adding overwrite later must first meet the backup/atomic-replacement condition.

## Pending parts by ledger owner

These are acceptance obligations, not proposed capability-ledger edits.

| Owner | Criteria/part still missing on main |
| --- | --- |
| S14 | G01.4 (and G08.2): `setSystemVariant` must independently persist through caller cancel/failure with consistent audit/revision/recovery. Source `Session.java:2152–2174`; current core failure/cancel tests assert the old shared rollback. FIX-1106c is not integrated. |
| R05 | G02.2/G02.4 and G08.2: second/later XF100 read-block error must close99/cancel the child rather than retain its wait; retain the parent’s already committed checkpoint. Two `test.fails` are reproductions, not acceptance. |
| R16 | G06.2/G08.2: missing native image must report/omit that chunk and continue PDF where the source does, while preserving the project asset boundary. Current tests require whole-report failure. |
| O07 | G08.1/G08.3 integration acceptance: D14 bounded sparse-filter scanning, found/scanned counts and continuation still open; a first 50-row page is not sufficient when almost no rows match. D13 is implemented; explicit read-all has no approved latency target. This is not an added performance requirement on G03.4. |
| O02 | G08.1/G08.2 final acceptance: D11 per-user enforced-reference publication, D15 project SQL context, standard DEFAULT/temporal/CAST work under D16. D2 external DB remains held. These do not block the already tested O03 archive mechanisms. |
| S30 | G08.1/G08.2: remaining standard predicate functions/shared O02 adapters and D15 context; finish E18's new predicate audit. D16 rare/internal forms require complete refusal, not silent results. |
| S01 | G02.2/G08.1/G08.2: finish standard Java/Nashorn runtime adapters and Map/argument outcome audit R30; record/refuse D16 rare forms. Parse-only E14 syntax success is not runtime interoperability. |
| O01 | G08.1: two structurally different applications must each include actual model-design and screen-definition operations in the complete numbered/update/output/restore journey, with the remaining adapters integrated. G08.3: exact final-tip full gate. G08.4: final integrated platform/current-state report. |
| O09 | G00.1–3, G01.2, G03.2, G06.2/G06.4, G08.2: original comparison/provenance gaps below; six remaining definition audits **S14, R05, R30, E18, O02, O09 producer**. Completing six Web audits alone does not complete these original comparisons. Fresh dedicated-method captures lack Java here; **not held by X3**. |
| S16 / O09 (new acceptance follow-up, owner already implemented) | G01.2: source returns empty string for negative-number check-character failure, Web throws; original concurrency/cancel/reset comparison not complete. Documented difference is not proof of matching return semantics. D16's error-detail waiver does not waive success/failure/return behavior. Resolve or obtain a specific decision; no implicit waiver proposed. |
| R11 / O09 (new acceptance follow-up, owner already implemented) | G03.2: assert NULL grouping and exact high-precision calculated/aggregated batch values end to end, then compare zero/multiple groups and successor failure transactions against original. Existing lexical/composite grouping test does not assert NULL/decimal aggregation precision. |
| O03 (new acceptance follow-up, owner already implemented) | G07.4: recorded Windows **actual server process restart**, on an alternate restored root, then design edit/input/output. `new ProjectStore` / new in-process Hono app and browser reload are useful evidence, not a killed/restarted server. |
| O06 (existing partial owner outside the M1 78-item union) | G07.4: create the concrete Mac alternate-root/restart/design/input/output runbook and unverified/result fields. `docs/handoff/issues/O06.md` explicitly owns Mac procedures, but the procedure is not yet supplied. Actual Mac success remains after-M1 under the plan; this missing documentation is not held. |
| O09 / final M1 acceptance | G08.4: authorized live deployment and fresh before/after proof of 58 tables / 744 rows / draft+active revision 2 / full normalized values, definitions and asset invariants. The 2026-09-21 observations are historical, not a current observation. Worker cannot authorize the 4317 update. |

### Approved holds, not hidden work

D2: external DB connection/DDL/shared transaction/recovery/candidates; D8: virtual-SQL prompt candidates; D9: final distribution/license decisions (not absence of font notices); D10: sub-DB PhysicalID/ModuleID and sub-DB-owned XF310; X1: native AddRowList/ADD_SELECTED exchange without matching Driver/help; X3: execution of the original application/DB/assets copy; X4: real attended screen-reader output. X2 remains visible as missing old Modeler confirmation, not `held`. D12 numeric boxing and ADR 0006 floating text are specification differences, not unfinished engineering or blanket numeric waivers.

## Assertion evidence key

The following test bodies were inspected, not merely their titles. Names below are declaration titles; `%s` / template parameters expand as stated. Historical gates are cited through the corresponding committed review report. This audit did not rerun their browsers. Each criterion table points to these paths/keys to avoid repeating long test names.

| Key | Test path and inspected case/assertion |
| --- | --- |
| T01 | `packages/storage/src/application-table-evaluator.test.ts`: **Evaluator matches the captured original CRUD counts/events/counters and corrects delete checkOnly** (three counter modes × unrelated table IDs; counts/events/remaining rows); **Evaluator reads reference aliases in order and rejects missing references, bad values and parent deletion**; **checkOnly, field rejection and caught after-event errors undo rule writes and their audit entries**; **stale snapshots, duplicate keys and retained clear predicates cannot overwrite another record**; **both addKeyValue overloads invalidate an already selected cursor and its write target**. |
| T02 | `packages/storage/src/application-numbering.test.ts`: **numbering matches original wrap, check characters, rollback and setNextNumber in renamed control tables**; **zero width, signed values, 32-bit overflow and counter overflow follow the captured original behavior** (explicit NEGATIVECD divergence); **AUTO_NUMBER matches original check/create events, all row values and the independently committed counter after rollback**; **AUTO_NUMBER validates before reserving; checkOnly previews explicit numbering and failed creates keep consumed numbers**. **process exit after reservation recovers exactly once and multiple processes never receive duplicate numbers** is Web recovery/concurrency, not native concurrency comparison. `tests/e2e/numbering.spec.ts` is the UI consumer cited by S16's report. |
| T03 | `packages/storage/src/application-nested-transactions.test.ts`: **successful session-only close publishes attributes; failure restores the last checkpoint**, **nested child checkpoints both parent and child work, then parent rollback discards only later work**, **composite keys use the same parent/child checkpoint and revision path**. `application-table-evaluator.test.ts`: **untouched 0.10 and high-precision DECIMAL survive preview, update and reload** asserts raw `999999999999999999.99` unchanged, while explicitly distinguishing the native float getter from raw persistence. |
| T04 | `packages/storage/src/application-o09-core-outcomes.test.ts`: **O09 G01 %s normal definition operations publish exact values and metadata** (Web/imported; actual rows/counters/history, old/change/warning/variant/tax/rate/code/number outputs); **stale Evaluator and variant form offers preserve the winning write** asserts winning BU/AU, losing BU/no AU and exact Session/audit baseline. Its late-failure/cancel cases currently assert S14's **wrong-for-source** rollback: not evidence for independent variants. |
| T05 | `packages/storage/src/application-rule-events.test.ts`: **EventP comma/semicolon, EventR, Hold and original empty-phase wildcard selection**, **XF310 selects AR,BU once at every header/detail/reference/summary target in source order**, **XF310 … CHECK/mixed CRUD has one ordered primary/reference/summary/after sequence**, **XF100 rows run BR, ordered reference phases, AR and terminal Web phase once; empty result runs no row phases**. `application-field-state.test.ts`: **… XF110 main/sublist/batch API matrix preserves native differences and snapshots** asserts no-op/read-only and dynamic color/error/list differences, isolated snapshots; S04 report maps the six owner consumers. |
| T06 | `packages/storage/src/application-session-rates.test.ts`: **annual and monthly overloads use configured tables, float rates, fiscal sequence and annual fallback**, **tax dates and category, classification live values and guest bridge cover overloads and failures** (float rounding, fallback/NULL/date/category/live description assertions). S15 report links direct/guest/browser `tests/e2e/session-rates.spec.ts`. |
| T07 | `packages/storage/src/application-call-lifetime.test.ts`: **ordinary record CALL retains mode, draft, field, oldValue and variant through input, nested child and recovery** (retained draft, replay, foreign/stale reply rejection); **a completed grandchild commits shared preceding work but parent cancellation removes only subsequent writes**; **ordinary XF100 read suspends into input and child without replaying its VM, and retains page/query on recovery**. `application-argument-contracts.test.ts` source matrix/Map/type-specific cases and `docs/inventory/driver-argument-contract-reference.json` delimit reserved-key contracts. |
| T08 | `packages/storage/src/application-check-list.test.ts`: **CheckList APIs match distributed Driver behavior across seven cases (%s)** checks exact presented rows/order/initial selections/replies against both-version captures; **checklist rejects forged/duplicate selections and preserves the same wait; cancellation rolls back pending writes**. `packages/storage/src/application-input-dialog-callers.test.ts`: **atomic Evaluator ${mutation} InputDialog before/after mutation, typed nested prompts, restore/replay and ${mode}**, **${kind} cancelling a suspended nested prompt unwinds the atomic owner without exposing pending mutation** check protected parent inputs, nested prompt cancel/exception, caller binding and complete DB/history/revision invariance. `packages/storage/src/application-input-dialog.test.ts`: **whole API, defaults and field identities survive requests (%s)**, **constraint/type failures do not consume a request; forged/protected cancel writes also fail**, **candidate index preserves duplicate labels/values and original object identity; forged indexes do not consume a step**. `application-prompt-list.test.ts`: **all prompt modes use trusted active sources for %s web/imported definitions and persist options**, **retained XF100 selection and XF300 detail tabs validate candidates and reject stale or foreign ownership**; assertions check modes 0/1/2, defaults, exact offered rows and forged values. |
| T09 | `packages/storage/src/application-batch-update.test.ts`: **… all-row CHECK invariant and successful UPDATE/replay**, **CHECK collects every typed/required/length field error, rolls back script effects and permits retry**, **later AU exception coherently rolls back rows/effects (prior explicit commit=…)**, **whole selected set catches … of untouched later row, rolls back and allows restore/retry**. Full rows/audit/revisions and explicit-commit contrast, not just a success message. Browser `tests/e2e/batch-update.spec.ts` and `batch-list.spec.ts` in R09/R10 reports. |
| T10 | `packages/storage/src/application-batch-grouping.test.ts`: **… multiple/equal/composite groups insert once, preserve typed generated links, AU-before-AC and one follow-up/key** (two groups, detail links and AU/AC trace), **lexical source order, composite breaks and empty grouping (one group) are stable and do not mutate rows** (empty array too), **… failure rolls back uncommitted inserts, detail/version/audit changes together** (detail/AC/followThrow). These do **not** assert NULL/decimal aggregate precision or run the native successor. Browser `tests/e2e/batch-grouping.spec.ts` is mapped in R11 report. |
| T11 | `packages/storage/src/application-aggregate-numbering-delete.test.ts`: **native numbers are visible before BC, parent/composite scoped, hidden, retained across CHECK/retry and never reallocated at persistence**, **native draft keys roll back while independent AUTO_NUMBER remains consumed after a late create failure**, **DELETE confirms/cancels before rules; removed detail BD/header AS then detail AD precede wildcard header BD/AD, async wait/replay and parent return 30**. R20/R21/R22 reports map `tests/e2e/aggregate-review.spec.ts`, `detail-row-add.spec.ts`, `aggregate-numbering-delete.spec.ts`, `header-detail.spec.ts`; X1 does not waive CALL_TO_ADD or the available Web candidates. |
| T12 | `tests/e2e/function-definition-editor.spec.ts`: **${mode}: all eight function types have typed attributes and child CRUD, save/reload and export/reimport** checks the attribute matrix, list/button/batch/tab/phrase/detail forms, exact stored values/source retention. `packages/storage/src/application-o09-editor-outcomes.test.ts`: **O09 editor %s %s edits, failed validation, history cancellation and stale saves share canonical definitions** covers E05/E08/E09/E10/E11/E13 Web/imported projections, atomic invalid save, undo/redo and stale revision. |
| T13 | `tests/e2e/script-syntax.spec.ts`: **checks unsaved text, navigates to the exact UTF-16 position and saves without side effects**, **E14 classifies all four native/Web grammar outcomes without executing** (original-valid/Web-unsupported, Web-only, invalid, both-valid; exact textarea selection). `tests/e2e/definition-diagnostics.spec.ts`: **draft inspection navigates owners without save/apply, on narrow viewport**; E15 report records computed-ID unresolved distinction and indexed-path navigation fixes. |
| T14 | `tests/e2e/definition-history.spec.ts`: **import boundary, dependent references, unknown native subtree, save conflict and recovery** checks rejected dependent delete, copied unknown descendant's distinct internal ID, untouched menu link, unchanged subtree, preserved local draft and undo/redo after 409; **copy and atomic bulk edits, validation recovery, reorder/delete and document-local history** checks one-step multi-node undo. `packages/model/src/definition-nodes-review.test.ts` supplies unit counterexamples (E13 report). |
| T15 | `tests/e2e/definition-scan.spec.ts`: **draft scan result edits, preview replacement, field lookup, bookmarks and narrow viewport** checks preview and explicit draft application. `tests/e2e/definition-preview.spec.ts`: **new unsaved definition previews, navigates, edits layout and persists before any apply/launch** and **imported draft layout, hidden fields, diagnostics and function keys have no DB/session/numbering effects and never change active definitions** assert tabs/layout/current definitions/no requests/no writes. `definition-history.spec.ts`: **RV-02 node panel uses menu slots and reference Order on move/save/reload** checks exact slot and call order. |
| T16 | `packages/model/src/modeler-domains.test.ts`: **stable identities, multi-table propagation and relationship revalidation without mutation**, **bulk reassigns only selected uses; previews physical reference mismatch and malformed mappings** (type/size/scale, missing domains, FK mismatch). `tests/e2e/modeler-domains.spec.ts`: **new design shares one domain across tables, previews/cancels, commits atomically and reloads without apply**; **field-created domain previews final FK assignment and blocks invalid relation; cancel leaves draft untouched**. |
| T17 | `tests/e2e/modeler-keys.spec.ts`: **imported four key types: membership/deletion guards, order-only moves, A/D no-ops and native metadata survive narrow save/reload**; **API key constraints reject bypasses atomically and permit valid endpoint repair**. `tests/e2e/modeler-relations.spec.ts`: **composite design: reverse drags draw all semantic terminals; invalid/duplicate keys do not mutate; edit/remove persists on narrow screen**, **inconsistent and incomplete native relationships stay visible and unchanged until explicit removal**. Model unit paths: `packages/model/src/modeler-keys.test.ts`, `model-relations.test.ts`, `modeler-relationship-conditions.test.ts`; M09/M10/M11 reports delimit source-backed rules. |
| T18 | `tests/e2e/modeler-history.spec.ts`: **new narrow-screen model: table/field/key operations restore exact content, branch history and guard text undo**, **imported domain propagation, cancelled preview and diagram multi-edit are single exact operations**, **save lock/reset, document-local switch/revert/cancel, conflict and import/load/project boundaries**. `tests/e2e/modeler-diagram-operations.spec.ts`: **diagram-local multi-move, undo, endpoints, hidden-edge restore and automatic layout persist on narrow screen** asserts exact x/y/width/endpoints and unchanged other diagram. `application-o09-modeler-outcomes.test.ts` (T19) supplies storage transformation/history checks; M07/M08 reports map table/field copy/delete/order unit owners. |
| T19 | `packages/storage/src/application-o09-modeler-outcomes.test.ts`: **O09 Modeler %s %s edit, rejection, history cancellation and optimistic conflict preserve the design** (M04/M07/M08/M09/M10/M11/M12/M16; exact expected projections). **O09 M35 %s generates SQL and diagnoses invalid definitions without applying DB changes** explicitly asserts no activation. `packages/model/src/modeler-ddl.test.ts`: **physical shared SQL expressions, null/default, composite reordered differently named domain keys and PK/SK/XK**, **ExistWhen1 blocks forward for all native types; ExistWhen2 blocks only reverse subtype, including whitespace** inspect strings only; not SQLite application evidence. |
| T20 | `packages/storage/src/application-report-pdf.test.ts`: **XF290 %s reads caller-uncommitted data, references, retained variants and returns real replay-safe PDF** checks FILE_NAME, dimensions/text/events/output ownership; **primary qualified keys take precedence; missing keys fail and missing records close with 01** checks no PDF. **renderer repeats two-column headers, wraps paragraphs, honors ordering/alignment/negative spacing and page breaks** checks actual pages. `tests/e2e/report-pdf.spec.ts`: **${prefix}: common caller generates downloadable PDF from uncommitted record and references, including narrow browser** checks downloaded bytes, page sizes and no missing-read output. |
| T21 | `tests/e2e/report-graphics.spec.ts`: **normal server XF290 composes formatting/assets/geometry/styles, six decoded barcodes and secure browser download** checks Japanese text, large number, operators and independent decode. `packages/storage/src/application-o09-output-outcomes.test.ts`: **O09 PDF graphics %s publishes real output, refuses partial failure and rolls back a cancelled caller** asserts present source-incompatible missing-image whole failure; not completion of R16. `tests/fixtures/report-graphics.ts` enumerates EAN8/EAN13/39 (Code39)/128 (Code128)/NW7 (Codabar)/PDF417, not six aliases of one encoder. |
| T22 | `packages/storage/src/application-excel-output.test.ts`: **real XLSX from retained %s: Unicode, structure, exact values, no formula, no commit, repeat and parent survival** (five types; numeric/string/XML/styles/order), **XF100 exports the currently offered page/order only and accepts only visible-column permutations** (actual filtered set/permutations), **RV-R08-03: %s filter remarks retain original indices, duplicate sources, nonempty values and explicit clearing**. `tests/e2e/excel-output.spec.ts`: **${type}: authenticated real XLSX download preserves visible screen, current draft, repeat and parent frame on narrow UI** checks actual ZIP parts/type/value/date/precision warning, same step/no commit. |
| T23 | `packages/storage/src/project-backup.test.ts`: **complete ${mode} snapshot/restoration to another root preserves history, sparse rowids, typed values, audit, assets and independent reserved numbers after restart** (DELETE/WAL; full schema/all table rows/sidecar/assets, new store, post-restore input and number); **${form} uses the same archive path, exact definitions/provenance, revisions and restart; restored report consumes image/font/attachment** (authored/imported/design-only/unsaved; edit and PDF on new store). This is in-process reopen, not actual server process restart. |
| T24 | `packages/storage/src/project-backup.test.ts`: **malformed manifests, traversal, duplicates, missing assets/files, invalid metadata, inactive revisions, SQLite and versions fail closed after private staging**, **staged migration failure, publication failure, explicit cancel, expiry and restart-orphan cleanup leave current projects untouched** (original bytes/list invariant, private staging empty). `apps/server/src/project-backup.test.ts`: **HTTP whole backup staged preview/cancel/confirm into a new root and reopened server preserves definitions, history, binary assets and active state** uses a new *in-process* app/store and unrelated-target assertions. |
| T25 | `tests/e2e/project-backup.spec.ts`: **whole authored project UI download → validation/cancel → new-project restore preserves full DB/revisions/assets; editing and real XF390 font/image consumption after reload**, **busy input-wait refuses backup, corrupt/staged failures publish nothing, and restored independent numbering never reuses the reserved number** (download, preview, checkbox, separate UUID, exact files/assets, editor save and actual PDF; no server-process restart). |
| T26 | `tests/e2e/o01-generic-execution.spec.ts`: **O01 ${…}: shared edit/validate/save/reload/apply/execute with rejection, cancel and conflicts** (single DATE calendar vs composite/aliased loans); **O01 ${…}: numbered registration → batch/header-detail/call → PDF/Excel → whole restore** (workshop/expedition, actual persistence snapshots and both outputs repeated after restore); **O01 design-only: UI editing/save/reload retains a model without DB application**. `tests/e2e/support/o01-applications.ts`: journey imported branch changes header/link key type and adds TravelDates; journey still loads generated model fixtures and edits only function name before apply. |
| T27 | `packages/model/src/o09-comparison.test.ts`: **O09 denominator, original cases, versions, reader selectors, M1 definitions and gaps remain explicit**, plus mutation guards for absent/duplicate/skip/fails/discovery selectors. `docs/inventory/o09-comparisons.json`, `tools/o09-comparison.ts`, `tools/o09-definition-audit.ts` distinguish source-only, Web-only and original capture/provenance. A passing guard validates catalog integrity, not every milestone behavior. |

## G00 — source and comparison definitions

### G00.1 — proposed `in_progress`

Sources: `docs/inventory/sources.json`; `docs/inventory/driver-db-reference.md` (Driver 1.3.36 vs pinned 1.3.34 `6c077773`); `driver-field-reference.md` (setValueList version differences); `driver-header-execution-reference.md`; `modeler-key-reference.md` / `modeler-ddl-reference.md` (Modeler 1.4.50 help/javap vs pinned 1.4.49 `68f1535b`). Reports: `docs/review/reports/O09-e031e043.md`, `O09-3e4eb96c.md`, `M35-ce738dbf.md`.

| Concrete part | Evidence paths | Class | Note |
| --- | --- | --- | --- |
| Version/pins/help/source positions for calls, numbering, Evaluator and events | Above references; `docs/inventory/rule-events-matrix.md`; T01/T02/T07/T27 | evidenced | Captures and static contracts distinguished; not whole-source equivalence. |
| Report and relationship contract/source locations | `docs/report-pdf-runtime.md`; `docs/inventory/modeler-ddl-reference.md`; M10/M11/M35 reports; T17/T19/T20 | evidenced | Help vs source differences and unexecuted native behavior visible. |
| Complete M1 distribution-versus-fixed-source classification for these six domains | `docs/inventory/o09-comparisons.md`; T27 | pending | O09: static Modeler key/javap and source-only report contracts are not the missing complete behavior classification. X2 does not make this verified. |

### G00.2 — proposed `in_progress`

Sources: `docs/inventory/rule-events-matrix.md` owner rows cite `XF000:742–792`, `XF100:1017–1073`, `XF110_SubList:1247–1299,1316–1437`, `XF200:1201–1221,1321–1389`, `XF300:1304–1345,1567–1719`, `XF310:1207–1397,1625–1744`, `XFTableEvaluator:441–679`. Reports: `docs/review/reports/S02-85349fc4.md`, `E10-406adbb1.md`.

| Concrete part | Evidence paths | Class | Note |
| --- | --- | --- | --- |
| Effective BR/AR/BC/AC/BU/AU/BD/AD, reference phases, AS and Hold combinations/order for six owners + Evaluator | `docs/inventory/rule-events-matrix.md`; `packages/model/src/script-events.ts`; T01/T05 | evidenced | AS is a phase; read-only owners do not invent CRUD; Hold skipped. |
| Comparison logs, including referenced XF110/XF310 and all stated owner paths | `driver-db-reference.json`, `driver-record-reference.json`, `driver-header-execution-reference.json`; T27 | pending | O09: limited injected original logs do not cover complete matrix. Web ordered traces are not original execution. |

### G00.3 — proposed `in_progress`

Sources: `docs/nested-transactions-runtime.md`; `docs/inventory/driver-db-reference.md`; `driver-record-reference.md`; `driver-selection-exit-reference.md`. Reports: `docs/review/reports/S09-adc56d2b.md`, `S16-fbb29f30.md`, `O09-3e4eb96c.md`.

| Concrete part | Evidence paths | Class | Note |
| --- | --- | --- | --- |
| Original numbering cancel/reset and omitted/explicit/*NONE counters | `docs/inventory/driver-db-reference.json`; T01/T02 | evidenced | Both Driver versions captured; delete CHECK inversion explicitly recorded. |
| Original selected record/list/header commit, return and parent rollback contracts | `driver-record-reference.json`, `driver-selection-exit-reference.json`, `driver-header-execution-reference.json`; T03/T07 | evidenced | Limited routes/injection boundaries only. |
| Every target explicit commit/rollback/cancel/exception/RETURN_CODE/uncommitted-close meaning replaced by tested contract | `docs/nested-transactions-runtime.md`; `docs/inventory/o09-comparisons.json`; T27 | pending | O09: complete original six-owner outcome coverage missing; no inference from all Web tests passing. |

### G00.4 — proposed `in_progress`  

Independent review RV-M1A-1111A-01 (2026-11-12): `tools/verify-driver-reference.ts` and `DriverProbe.java` do not capture report outputs, and docs/tasks/O09.md has no procedure for capturing the original's PDF/XLSX from dedicated report definitions. The output part is pending on O09 (batch 1111a cases 12–13, with the D17 Java runtime); the other parts below remain evidenced.

Sources: `docs/inventory/driver-db-reference.md` replay/isolation procedure; `docs/tasks/O09.md` fresh-capture queue and boundaries. Report: `docs/review/reports/O09-e031e043.md`.

| Concrete part | Evidence paths | Class | Note |
| --- | --- | --- | --- |
| Preserve original files; temporary DB/dedicated definitions and before/after hashes | `tools/verify-driver-reference.ts`; `tools/reference-probe/DriverProbe.java`; `docs/inventory/driver-db-reference.json` | evidenced | Runs disposable Derby with explicit injection boundaries; never daily-use production DB. |
| Capture displayed/internal returns, all DB rows and events through reusable procedures | Above producer; `tools/verify-driver-reference.ts`; `docs/tasks/O09.md`; `docs/inventory/o09-comparisons.json`; T27 | evidenced | Procedure exists; completing all captures remains G00.1–3/G06.4, not implied here. |
| Capture outputs (PDF/XLSX from dedicated report definitions) through a reusable procedure | none yet: `DriverProbe.java` and `tools/verify-driver-reference.ts` do not capture report outputs | pending | O09 batch 1111a cases 12–13 with the D17 Java runtime (RV-M1A-1111A-01). |
| Java isolated to reference investigation; no Java/Oracle daily dependency | `package.json`; `docs/architecture.md`; `docs/inventory/driver-db-reference.md` | evidenced | SQLite/QuickJS platform; current absence of reference Java is recorded, not silently solved. |

## G01 — shared update infrastructure

### G01.1 — proposed `verified`

Sources: `XFTableEvaluator.java:199,434–679,1616–1640`, cited in `docs/table-evaluator-runtime.md` / `docs/inventory/driver-db-reference.md`. Reports: `docs/review/reports/S08-c034b49a.md`, `S08-3f474720.md`, `I04-3f35ae0f.md`.

| Concrete part | Evidence paths | Class | Note |
| --- | --- | --- | --- |
| Keys/values/select/next/clear/getField/CRUD | `packages/storage/src/application-table-evaluator.ts`; T01; `tests/e2e/table-evaluator.spec.ts` (S08 report) | evidenced | Clear retains predicates; cursor invalidates on changed keys. |
| Shared required/type/size/duplicate/reference/event checks | `application-evaluator-environment.ts`; T01/T05 | evidenced | Actual bad/reference/stale mutations tested, not schema validation alone. |
| CHECK leaves DB/numbering/audit unchanged | T01/T02 | evidenced | Rule side effects roll back; explicit number APIs simulate; delete correction follows the M1 rule. |
| External/sub-DB physical cases outside available local contract | `docs/milestones/m1-decisions.md` D2/D10 | held | Read-only SQLite support/refusal is implemented; external work is not counted implemented. |

### G01.2 — proposed `in_progress`

Sources: `Session.java:1980–2094`, `XFTableEvaluator.java:546–552,1631–1640`; `docs/numbering-runtime.md`; ADR 0004. Report: `docs/review/reports/S16-fbb29f30.md`.

| Concrete part | Evidence paths | Class | Note |
| --- | --- | --- | --- |
| get/set/AUTO_NUMBER, arbitrary configured control table, prefix/width/cycle/overflow | T02; `packages/storage/src/application-numbering.ts`; `docs/inventory/driver-db-reference.json` | evidenced | Real original expected values consumed; no sample-ID dispatch. |
| Web parallel requests/cancel/reset/recovery/checkOnly | T02; `tests/e2e/numbering.spec.ts`; ADR 0004 | evidenced | Durable independent reservation, not business rollback. |
| G00 original concurrency/cancel/reset comparison and abnormal-return agreement | `docs/numbering-runtime.md`; `docs/inventory/o09-comparisons.md`; T02/T27 | pending | O09/S16: native concurrency not captured; NEGATIVECD throws vs original empty string remains a comparison diff. D16 error wording waiver is not return-value waiver. |

### G01.3 — proposed `verified`

Sources: `docs/table-operator-runtime.md`, `docs/table-evaluator-runtime.md`, `docs/nested-transactions-runtime.md` (`Session:3289–3328`, per-owner checkpoints). Reports: `docs/review/reports/S07-0af349ac.md`, `S08-c034b49a.md`, `S09-adc56d2b.md`, `I05-41cfca96.md`.

| Concrete part | Evidence paths | Class | Note |
| --- | --- | --- | --- |
| Operation-form Operator/Evaluator, screen/script/child shared transaction | `packages/storage/src/application-table-operator.ts`; T01/T03/T04/T07 | evidenced | Parent and child checkpoint data effects asserted. |
| Failure after explicit commit; uncommitted termination; matching audit/conflict behavior | T03/T04; `application-frame-transactions.test.ts` (S09 report) | evidenced | Earlier committed rows survive; losing write has no AU/history publication. |
| Counter modes/composites/20-digit decimal/NULL-empty | T01/T03; `docs/field-values-runtime.md` | evidenced | Exact stored decimal vs native script float distinguished; no arbitrary epsilon acceptance. |
| External DB connection/shared transaction | `m1-midpoint.md` G01.3; D2 | held | External capability retained. Raw SQL full-dialect compatibility is explicitly outside this operation-form criterion, not an additional hold. |

### G01.4 — proposed `in_progress`

Sources: event matrix; `docs/field-values-runtime.md`; `docs/field-state-runtime.md`; `Session.java:2152–2189,2252–2370`. Reports: `docs/review/reports/S02-85349fc4.md`, `S03-f402e79e.md`, `S04-1fb8c471.md`, `S05-732ddcf1.md`, `S14-e29f1724.md`, `S15-bd467663.md`.

| Concrete part | Evidence paths | Class | Note |
| --- | --- | --- | --- |
| Six-owner events, invocation variants, old/change and retained dynamic controls/save checks | T04/T05/T07; `application-instance-state.test.ts`; `tests/e2e/field-state.spec.ts` | evidenced | No-op read-only component APIs kept distinct from editable controls. |
| KUBUN/VALUES/BOOLEAN; configured rate helpers/type/rounding | `application-field-options.test.ts`; T06; `tests/e2e/session-rates.spec.ts` | evidenced | Defined metadata, binary32 and explicit malformed/missing failures. |
| System-variable updates with correct independent durability | T04; `docs/review/reports/O09-3e4eb96c.md` | pending | S14 known source mismatch. Existing successful get/set alone is insufficient. |

## G02 — search, records and retained calls

### G02.1 — proposed `verified`

Sources: `docs/r29-call-lifetime-runtime.md`, `docs/inventory/driver-argument-contract-reference.json`; R29 owner/source matrices. Reports: `docs/review/reports/R29-9c057a65.md`, `R20-32616cd8.md`, `R09-81debe43.md`, `R22-b850918d.md`.

| Concrete part | Evidence paths | Class | Note |
| --- | --- | --- | --- |
| Six types connected to common frame, including new XF110/XF310 | `packages/storage/src/application-execution.ts`; T07/T09/T11; R29 report | evidenced | Owning runtimes used, not imitation as XF200. |
| A→B→C, buttons/script/PROMPT_CALL, parent unsaved values/search/variants return | T07; `tests/e2e/call-lifetime.spec.ts`; `tests/e2e/record-prompt.spec.ts` (R29/R28 reports) | evidenced | Actual wait, nested child, cancel, replay and restoration assertions. |
| Native AddRowList-dependent entry | D/X decision X1; R29 remaining | held | Only the missing native exchange form, not ordinary CALL_TO_ADD. |

### G02.2 — proposed `in_progress`

Sources: `docs/inventory/driver-argument-contract-reference.json`; `docs/argument-contracts-runtime.md`; `XF100.java:1223–1230,815–818,855–867`. Reports: `docs/review/reports/R30-8064f13b.md`, `R31-37c8f205.md`, `O09-3e4eb96c.md`.

| Concrete part | Evidence paths | Class | Note |
| --- | --- | --- | --- |
| Typed KEYS/COLUMNS/NULL/RETURN_ROWS/NULL button/RETURN_TO/INSTANCE_MODE/messages/disabled tabs-buttons/FOCUS_TAB | `packages/storage/src/application-argument-contracts.test.ts`; T07; source matrix; `tests/e2e/argument-contracts.spec.ts` | evidenced | Type-specific consumption, not indiscriminate enforcement of all keys on all owners. |
| Cancel/replay/stale step/definition revision guards | T07/T08; `application-frame-transactions.test.ts`; `tests/e2e/concurrency-recovery.spec.ts` | evidenced | Old offers rejected and input retained. |
| Read exception terminates child; full native Map/runtime outcome audit | `application-o09-list-outcomes.test.ts`; `docs/tasks/O09.md` remaining R30 | pending | R05 failure close + R30/S01 re-audit. Expected failures are not passing acceptance. |
| Native ADD_SELECTED argument exchange | X1 | held | Not all Map or ordinary selection work. |

### G02.3 — proposed `verified`

Sources: `docs/check-list-runtime.md`; `docs/tasks/S23-evidence.md`; `docs/prompt-list-runtime.md`; `docs/record-prompt-runtime.md`. Reports: `docs/review/reports/S24-d9d7fa9f.md`, `S23-9e0f4b74.md`, `R27-26b78051.md`, `R28-321c68f6.md`.

| Concrete part | Evidence paths | Class | Note |
| --- | --- | --- | --- |
| Checklist multi/initial/sort/cancel and InputDialog nested prompt | `application-check-list.test.ts`; `application-input-dialog.test.ts`; T08; `tests/e2e/check-list.spec.ts`, `input-dialog.spec.ts` | evidenced | Source-backed request API and retained parent draft/lifetime, not only static options. |
| PROMPT_LIST0/1/2, dynamic choices and shared authoritative offers | T08; `tests/e2e/prompt-list.spec.ts` | evidenced | Modes/defaults/empty cases and exact offered candidates asserted. |
| Reject hidden/noneditable tampering; preserve input on child cancel/error | T07/T08; `docs/tasks/O08-evidence.md`; `tests/e2e/o08-accessibility.spec.ts` | evidenced | Hidden storage restoration and protected cancel payloads checked. |
| Virtual SQL/external candidates | D8/D2 | held | File chooser and full Java GUI APIs explicitly later in original criterion. |

### G02.4 — proposed `in_progress`

Sources: `docs/selection-exit-runtime.md`, `docs/r08-list-actions.md`, `docs/r12-record-crud-runtime.md`, `docs/record-continuation-runtime.md`, `docs/header-execution-runtime.md`; `XF100:1223–1230`. Reports: `docs/review/reports/R05-9a10095.md`, `R08-fee64409.md`, `R12-eedb7d56.md`, `R13-f9b71216.md`, `R18-69312df4.md`, `R31-58ffc7d6.md`.

| Concrete part | Evidence paths | Class | Note |
| --- | --- | --- | --- |
| XF100 suppression/read-more/single-row, ADD/CALL/EXIT | R05/R08 reports; `application-initial-listing.test.ts`, `application-list-continuation.test.ts`; T07/T26 | evidenced | D13 intentionally changes default-all to explicit continuation. |
| XF200 modes/COPY/DELETE, continue-add/successor; XF300 header/detail calls | T07/T11/T26; `tests/e2e/r12-record-crud.spec.ts`, `record-continuation.spec.ts`, `header-execution.spec.ts` | evidenced | Earlier committed saves survive successor failure by shared checkpoint policy. |
| REFLECT/IGNORE_IF_ZERO and target tabs/keys | `docs/filter-groups-runtime.md`; R25/R31 reports; `tests/e2e/keyboard-controls.spec.ts` | evidenced | Shared filter/control owners, not sample-specific behavior. |
| Later-block read exception | `application-o09-list-outcomes.test.ts` O09-1106C-02 | pending | R05 still reopened on baseline. Tree/all special inputs remain explicitly outside this condition. |

## G03 — batch and header/detail updates

### G03.1 — proposed `verified`

Sources: `XF110_SubList.java:1112–1153,1316–1464`; `docs/batch-list-runtime.md`, `docs/batch-update-runtime.md`; independent-number contract `docs/inventory/driver-db-reference.md`. Reports: `docs/review/reports/R09-81debe43.md`, `R10-bbb9fcf1.md`, `R11-62e23f27.md`.

| Concrete part | Evidence paths | Class | Note |
| --- | --- | --- | --- |
| Select/edit/CHECK/save; PREV/NEXT and conditions return | T09/T10; `application-batch-navigation.test.ts`; `tests/e2e/batch-list.spec.ts` | evidenced | Retained >200-row target set, reentry and draft preservation. |
| Every row's errors; late row exception/selected-set conflict leaves no uncommitted earlier rows/audit/revisions | T09/T26 | evidenced | Explicit commit contrast is not conflated with uncommitted rollback. |
| Detail numbers transactional; independent control numbers remain consumed | T02/T10/T11; ADR 0004 | evidenced | Both native draft numbers and AUTO_NUMBER consequences asserted. |

### G03.2 — proposed `in_progress`

Sources: `XF110_SubList.java:546+,1050–1095,1316–1464,6680+,6924–6944`; `docs/tasks/R11.md`. Report: `docs/review/reports/R11-62e23f27.md`.

| Concrete part | Evidence paths | Class | Note |
| --- | --- | --- | --- |
| BatchTable/BatchField grouping, generated links and BatchRecordFunction per key | T10; `tests/e2e/batch-grouping.spec.ts` | evidenced | Real generated rows and one follow-up per group; AU-before-AC trace. |
| Multiple/equal/composite groups, zero rows and follow-up failure rollback | T10 | evidenced | Empty-array grouping and detail/AC/followThrow rollback are asserted. |
| NULL and aggregate precision + original outcome/transaction comparison | `application-batch-grouping.test.ts`; `docs/inventory/o09-comparisons.json` | pending | R11/O09 acceptance follow-up: lexical grouping helper tests do not exercise NULL/high-precision calculated batch values; no original grouped-run capture. |

### G03.3 — proposed `verified`

Sources: `docs/tasks/R21-result.md`; `docs/tasks/R22-evidence.md`; `XF310.java:1876–1952,1987–2034,2110,6884,8615–8617`. Reports: `docs/review/reports/R20-32616cd8.md`, `R21-bbfec185.md`, `R22-1c8c578c.md`, `R22-b850918d.md`.

| Concrete part | Evidence paths | Class | Note |
| --- | --- | --- | --- |
| Native AddRowList/ADD_SELECTED source/exchange | X1 | held | No matching supplied native implementation/help. Web candidates remain separately tested. |
| CALL_TO_ADD and available candidate key mapping, duplicate/parent checks | `application-row-addition.test.ts`, `application-addition-integration.test.ts`; `tests/e2e/detail-row-add.spec.ts`; R21 report | evidenced | Shared offered rows and mapped keys, not trusting arbitrary client additions. |
| Header/detail atomic mixed CRUD/CHECK/collection conflict | T09/T11/T26; `application-aggregate-execution.test.ts`; R20 report | evidenced | Actual late rejection and concurrent winning row retained. |
| Detail numbering, AS, parent DELETE and detail-before-header order | T11; `tests/e2e/aggregate-numbering-delete.spec.ts` | evidenced | CHECK/retry/input/replay and queued-delete semantics asserted. |

### G03.4 — proposed `verified`

Sources: `docs/inventory/rule-events-matrix.md`; `docs/tasks/r17-read-count.md`; `docs/tasks/O07-evidence.md`. Reports: `docs/review/reports/R17-be99dd95.md`, `R17-fd2301df.md`, `R10-bbb9fcf1.md`, `R20-32616cd8.md`, `O08-1d5116a9.md`, `O07-3f834769.md`.

| Concrete part | Evidence paths | Class | Note |
| --- | --- | --- | --- |
| XF300 twenty tabs and disabled/suppressed tab/read timing | `application-header-tabs.test.ts`; `tests/e2e/header-tabs.spec.ts`, `header-read-count.spec.ts`; R17 reports | evidenced | Twenty real tabs and retained return paths, not merely a limit constant. |
| XF110/XF310 event/control/error progress in browser | T09/T11; `tests/e2e/rule-events.spec.ts`, `batch-update.spec.ts`, `aggregate-review.spec.ts`; S02/O08 reports | evidenced | CHECK error/correct/reload/save and busy states; not a claim of S25's outside-M1 public progress API. |
| Bounds visible before refusing; no silently omitted target success | `docs/tasks/O07-evidence.md`; `application-list-snapshot-budget.test.ts`; O07 report | evidenced | Explicit snapshot bounds and continuation/read-all distinguish partial presentation from processed full set. D14 performance remains pending elsewhere. |

## G04 — Editor authoring and diagnostics

### G04.1 — proposed `verified`

Sources: `docs/tasks/E11-evidence.md` attribute matrix; Driver Function000/100/110/200/290/300/310 help indexed there. Reports: `docs/review/reports/E11-59adfcbe.md`, `E08-f05767bb.md`, `S16-fbb29f30.md`, `R15-74a2fe08.md`.

| Concrete part | Evidence paths | Class | Note |
| --- | --- | --- | --- |
| Six screen types + XF290 attributes/items/detail/buttons/calls/exchange/phrases typed CRUD | T12; `packages/legacy-import/src/function-definitions.test.ts`; E11 report | evidenced | Visible forms; JSON bulk editor is optional, not normal-operation prerequisite. |
| Numbering/candidate attributes and save/reload/apply to actual consumers | T02/T08/T20/T26; `tests/e2e/definition-integration.spec.ts` | evidenced | Field AUTO_NUMBER, configured source and actual outputs/use paths separate from generic attribute retention. |
| New/import same editing/validation/storage path | T12/T14; `application-o09-editor-outcomes.test.ts` | evidenced | Native unknown attributes retained; invalid drafts editable and apply diagnostics visible. |
| Native ADD_SELECTED/external DB only | X1/D2/D10 | held | No weakening of available common editor forms. |

### G04.2 — proposed `verified`

Sources: `docs/tasks/E10-evidence.md`, `docs/tasks/e15-diagnostics.md`, `docs/tasks/E14.md` Nashorn/Editor grammar citations. Reports: `docs/review/reports/E09-de6e5cc.md`, `E10-406adbb1.md`, `E14-45927176.md`, `E15-1d3956a.md`.

| Concrete part | Evidence paths | Class | Note |
| --- | --- | --- | --- |
| Located nonexecuting syntax errors and target navigation | T13; `packages/model/src/native-script-syntax.test.ts`; E14 report | evidenced | UTF-16 positions and original/Web grammar distinctions, not runtime equivalence. |
| Event/order/Hold schedules and invalid owner/type/button targets | T05/T12; `packages/model/src/script-events.test.ts`; E10 report | evidenced | Held targets retained; no invented automatic Evaluator phases. |
| Broken refs, unused function/use sites and computed-ID unresolved distinction | `packages/model/src/definition-diagnostics.test.ts`; T13; E15 report | evidenced | Indexed retained settings navigation fixed by coordinator, not claimed independently re-reviewed. |

### G04.3 — proposed `verified`

Sources: `docs/tasks/E13-evidence.md` (Editor MainMenu/Table copy/history contract). Report: `docs/review/reports/E13-e5082280.md` and `batch1-7bf0f13d.md`.

| Concrete part | Evidence paths | Class | Note |
| --- | --- | --- | --- |
| Copy separates internal/source descendant identities and retains appropriate references | T14; `packages/model/src/definition-nodes-review.test.ts`; E13 report | evidenced | Original/copy unknown child IDs differ; incoming menu still points to original. |
| Dependency-aware delete and multi-node atomic operation | T14 (dependent ref and mixed-owner/font/db cases) | evidenced | Final-state dependency removal allowed; invalid mutation does not enter history. |
| One-operation Undo/Redo; save conflict/cancel preserves other edits | T12/T14 | evidenced | Exact snapshot reversal, per-document histories, local buffer after 409. |

### G04.4 — proposed `verified`

Sources: `docs/tasks/E14.md` (`DialogScan.java:473–787`); `docs/tasks/E12-evidence.md`; `docs/tasks/E05.md`. Reports: `docs/review/reports/E14-45927176.md`, `E12-cec6dd78.md`, `E05-4e057915.md`.

| Concrete part | Evidence paths | Class | Note |
| --- | --- | --- | --- |
| Definition/script full-text search and selected replacement preview | T15; `packages/model/src/definition-scan.test.ts`; E14 report | evidenced | Explicit preview/apply, syntax validation atomic; IDs excluded from accidental text replacement. |
| Menu labels/order/calls | T12/T15; `tests/e2e/menu-editor.spec.ts`; E05 report | evidenced | Slot/function identity separate; rename/delete apply-grant checks retained. |
| Layout/tabs/disabled-button inert preview | T15; `packages/model/src/screen-layout.test.ts`; E12 report | evidenced | No runtime requests/DB effects; preview navigation reaches real controls. |
| IDs/unsupported original attributes not silently changed/deleted | T12/T14; native export/import tests in E11/E13/E14 reports | evidenced | Canonical explicit edits overlay only owned fields; unknown source subtrees survive. |

## G05 — Watanabe ER and model editing

### G05.1 — proposed `verified`

Sources: `modeler/help/System.HTML:49–51`, TableField and MainMenu, pinned Modeler domain routines in `docs/tasks/M04.md`. Report: `docs/review/reports/M04-eba64bd.md`.

| Concrete part | Evidence paths | Class | Note |
| --- | --- | --- | --- |
| Domain type/size/scale and field assignments | T16; `packages/model/src/modeler-domains.ts` | evidenced | Stable domain identity; equal physical types do not merge domains. |
| Uses including referenced endpoints; propagation/inconsistency preview/cancel | T16 | evidenced | Actual reference mismatch and final assignment checked before commit. |
| Design-only save/reload without data/application | T16; T26 design-only case | evidenced | activeRevision remains null; model usable without business DB. |

### G05.2 — proposed `verified`

Sources: `docs/inventory/modeler-key-reference.md` (`Modeler.java:20504–20544,25778–25849,35828–35846`); `docs/inventory/modeler-ddl-reference.md` TableKey.HTML:62–82 and relationship domain mapping. Reports: `docs/review/reports/M09-e167e2a0.md`, `M10-a6f8368b.md`, `M11-456df705.md`.

| Concrete part | Evidence paths | Class | Note |
| --- | --- | --- | --- |
| PK/SK/FK/XK, composite membership/order/A-D and dependency guards | T17; `packages/model/src/modeler-keys.test.ts` | evidenced | Immutable kind/PK and native XK direction semantics, unknown direction preserved/no-op. |
| FAMILY/SUBTYPE/REFFER from key/domain correspondence, not name/order | T17/T19; `packages/model/src/model-relations.test.ts` | evidenced | Reordered differently named endpoints, reverse drags and invalid/ambiguous cases. |
| Conditional existence draw/check; inconsistent changes diagnosed and editable | T17; `modeler-relationship-conditions.test.ts`; M11 report | evidenced | Both endpoint conditions and NULL semantics separate; no guessed reclassification. |

### G05.3 — proposed `in_progress`

Sources: `docs/tasks/M07.md`, `M08-evidence.md`, `M16-evidence.md`, `M12.md` original Modeler operation inventories; pinned Modeler 1.4.49 `68f1535b` `Modeler.java:21435–21489` individual TableField paste (read-only source cache). Reports: `docs/review/reports/M07-5705844.md`, `M08-ffe5fe73.md`, `M16-1e8b9117.md`, `M12-94ceaa7.md`.

| Concrete part | Evidence paths | Class | Note |
| --- | --- | --- | --- |
| Table add/copy/delete/order and field add/delete/order with identity/dependency safety | T18/T19; `packages/legacy-import/src/modeler-tables.test.ts`, `packages/model/src/modeler-fields.test.ts`; M07/M08 reports | evidenced | Table list order is editable via SortKey; field up/down is explicit. Copying all descendants with a table is not individual field copy. |
| Individual field copy in Modeler, including design-only definitions | `apps/web/src/Modeler.tsx:2035–2140,2475`; `packages/model/src/modeler-fields.ts`; `apps/web/src/ApplicationStudio.tsx:760–810`; `docs/tasks/M08.md` | gap | GAP-02: no Modeler field-copy control/transform; runtime-only Editor node copy does not close it. |
| Related multi-element Undo/Redo, cancel/conflict preservation | T18/T19; `packages/model/src/definition-history.test.ts` | evidenced | Generated relation+field operation and diagram move restore exact documents. |
| Width/endpoints/multi-move/visibility, application-specific diagrams and reload | T18; `packages/legacy-import/src/diagram-operations.test.ts`; M12 report | evidenced | Other diagram coordinates remain unchanged; hidden relation is not deleted. |

### G05.4 — proposed `in_progress`

Sources: `docs/inventory/modeler-ddl-reference.md` (`Modeler.java:10109–10718`); `docs/tasks/M35.md`. Report: `docs/review/reports/M35-ce738dbf.md`.

| Concrete part | Evidence paths | Class | Note |
| --- | --- | --- | --- |
| Generic type/key/reference generation, conditional endpoint exclusions and preview | T19; `apps/web/src/ModelerDdl.tsx`; `tests/e2e/modeler-ddl.spec.ts` | evidenced | Honest generic template label; source settings retained. |
| **SQLite-target** DDL generated from design model and previewed | `packages/model/src/modeler-ddl.ts`; M35 task/report | gap | GAP-01: generic ALTER/COMMENT output is not SQLite CREATE/constraint syntax. |
| Apply that output to a temporary DB and compare physical structure | T19; `packages/storage/src/application-modeler-ddl.test.ts` | gap | GAP-01: tests explicitly prove no application; runtime O02 apply is a different input path. |
| Other DB dialect scope visibly remaining | `docs/inventory/modeler-ddl-reference.md` limitations | evidenced | No universal-dialect or execution claim. |

## G06 — definition-driven output

### G06.1 — proposed `verified`

Sources: `docs/report-pdf-runtime.md` (`XF290:163–312,392–710,1404–1477`; `XFUtility:1784–1853`; `Session:671–682`). Reports: `docs/review/reports/R15-74a2fe08.md`, `S02-8e873f13.md`, `I07-ead1400b.md`.

| Concrete part | Evidence paths | Class | Note |
| --- | --- | --- | --- |
| Page settings/Japanese project font/Text/DataSource/SystemVariant/Date/DateTime | T20/T21; `application-report-pdf.test.ts` Japanese-font case; `tests/e2e/report-pdf.spec.ts` | evidenced | Real PDF dimensions/text/ToUnicode and actual downloaded bytes. |
| Read/output lifecycle, retained data and FILE_NAME return | T20; S02/S09 report event/transaction tests | evidenced | Caller-uncommitted reads and source ordering; success-close shared commit. |
| Read/key failure never returns a successful output | T20 | evidenced | Missing primary closes01 with zero outputs; exception produces no file. R16 rendering omission semantics are tracked separately. |

### G06.2 — proposed `in_progress`

Sources: `docs/report-graphics-runtime.md`; `docs/compatibility/edit-codes.md`; `XF290:471–476,505–508,547–632`; `XFUtility:1693–1728`. Reports: `docs/review/reports/R16-c96dce32.md`, `I08-6a673334.md`, `O09-3e4eb96c.md`.

| Concrete part | Evidence paths | Class | Note |
| --- | --- | --- | --- |
| Line/Rect/Image/DataSourceImage, real formats/fonts/assets | T21; `application-report-graphics.test.ts`, `application-report-graphics-review.test.ts`; I07 report | evidenced | Real operators/coordinates/pixels and final field formatting, not a fake PDF text wrapper. |
| Six genuine barcode types enumerated/rendered/decoded | T21; `packages/model/src/barcode.test.ts`; I08 report | evidenced | EAN8, EAN13, 39 (Code39), 128 (Code128), NW7 (Codabar), PDF417. Independent decode is Web/encoding evidence, not original output comparison. |
| Missing asset handling matches native continuation | T21; `docs/review/reports/O09-3e4eb96c.md` | pending | R16: current strict entire-report failure is the known mismatch. |
| Long/NULL/large-number/page-break/missing-resource and six-type **original** comparison | T20/T21; `docs/inventory/o09-comparisons.json` | pending | O09: Web real-PDF inspection exists; native PDF boundary/legacy non-ASCII PDF417 evidence does not. Not held by X3. |

### G06.3 — proposed `verified`

Sources: `docs/excel-output.md` (`XF100:1649–1908`, `XF200:1864–2070`, `XF110_SubList:2208–2401`). Report: `docs/review/reports/R32-0b396ab4.md`.

| Concrete part | Evidence paths | Class | Note |
| --- | --- | --- | --- |
| XF100/XF110 list and XF200 record OUTPUT actual XLSX | T22; `packages/storage/src/application-excel-output.ts`; `tests/e2e/excel-output.spec.ts` | evidenced | Also other supported owners, without requiring arbitrary ExcelFileOperator API. |
| Filtered displayed set, order/columns, Unicode/NULL/decimal/date/format | T22 | evidenced | Numeric cells vs exact-text precision, style XML, native date text and unsaved offer values checked. |
| Page-only export is not labelled all records; output does not save/change step | `docs/excel-output.md`; T22; `apps/web/src/RuntimeOutputMenu.tsx` | evidenced | Current-page contract explicit; no implicit unseen-page fetch, commit, UPDATE or parent loss. |

### G06.4 — proposed `in_progress`

Sources: `docs/report-pdf-runtime.md`, `docs/excel-output.md`, `docs/project-assets.md`, `docs/distribution/materials.json`. Reports: R15/R16/R32/I07/I08/O10/O09 reports cited above.

| Concrete part | Evidence paths | Class | Note |
| --- | --- | --- | --- |
| PDF extracted strings/numbers/page sizes/boundaries/images and Excel cell type/value/format/order inspection | T20/T21/T22; `tests/fixtures/pdf-inspection.ts`, `report-graphics-inspection.ts`, `read-xlsx.ts` | evidenced | Inspect actual outputs, but against Web/source expectations. |
| Corresponding **original** PDF and Excel comparison | `docs/inventory/o09-comparisons.json`; `docs/review/reports/O09-e031e043.md` | pending | O09: no complete original output oracle/reader covering these projections. All six Web audits cannot substitute. |
| Font notice/use basis, relative paths and output retention documented | `tests/fixtures/fonts/OFL.txt`; `docs/report-pdf-runtime.md`; `docs/project-assets.md`; `docs/excel-output.md` | evidenced | Project font required; PDF 10-minute scoped retention; XLSX direct response/blob cleanup. |
| Final font/distribution licensing decision | D9; `docs/tasks/O10-evidence.md` | held | Notices are evidence, not legal/distribution authorization. |
| No unintended DB changes by read-only export | T22/T26; `application-report-transactions.test.ts` | evidenced | Native successful report close can commit caller work; do not mislabel that defined checkpoint as read-only side-effect-free execution. |

## G07 — backup and restore

### G07.1 — proposed `verified`

Sources: `docs/tasks/O03-evidence.md` corrects native Index.html:60 definition BackupFolder versus stronger Web whole-project contract; shared SQLite page-copy/ADR 0004. Report: `docs/review/reports/O03-dd84b170.md`.

| Concrete part | Evidence paths | Class | Note |
| --- | --- | --- | --- |
| Versioned manifest/hash covering definitions/history/business DB/assets/journal | `packages/model/src/project-backup.ts`; T23/T25 | evidenced | Full raw DB pages/tables and assets, not current visible rows only. |
| Input-wait/writing cannot create inconsistent snapshot | `project-backup.test.ts` busy-writer/input-wait case; T25; O03 evidence | evidenced | Main/journal locks and paired copy; retained wait/external writer refusal; private cleanup on failure. |

### G07.2 — proposed `verified`

Sources: Web project contract in `docs/tasks/O03.md` C3 and `O03-evidence.md` API/UI/publication section. Report: `docs/review/reports/O03-dd84b170.md`.

| Concrete part | Evidence paths | Class | Note |
| --- | --- | --- | --- |
| Inspect upload, validated preview and explicit confirmation | T24/T25; `apps/server/src/project-backup.ts`; `apps/web/src/ProjectBackup.tsx` | evidenced | Cancel before publication leaves project count/content unchanged. |
| Restore into a fresh project/location | T23/T24/T25 | evidenced | New UUID, different target root and exact definitions/history/assets. |
| If existing-target replacement is used, back it up and do not replace before validation | `docs/tasks/O03-evidence.md`; T24 publication-collision assertion | evidenced | Antecedent not exposed: only new-target restore exists. Collision refuses; do not claim existing-target replacement implementation. |

### G07.3 — proposed `verified`

Sources: O03's stronger Web recovery contract; `docs/tasks/O03-evidence.md` format/validation/remediation. Report: `docs/review/reports/O03-dd84b170.md` (three rounds, hostile schema and import-management fixes).

| Concrete part | Evidence paths | Class | Note |
| --- | --- | --- | --- |
| Bad paths/corruption/hash/version/missing assets detected | T24/T25; `packages/storage/src/project-backup-review.test.ts` | evidenced | Correctly rehashed hostile SQLite objects also rejected, not only bad JSON/hash. |
| Mid-staging/migration/publication failure retains existing project | T24 | evidenced | Injected post-extraction failure, target collision, cancel/expiry; empty staging and original bytes/list. |
| All values/counts/keys/revisions/asset hashes before/after | T23/T25 | evidenced | Full schema/table dump incl typed BLOB/NULL/64-bit data/rowids and sidecar, not a selected-row smoke. |

### G07.4 — proposed `in_progress`

Sources: `docs/tasks/O03.md` C6; `docs/adr/0002-node-sqlite-for-initial-runtime.md` default platform roots; `docs/tasks/O03-evidence.md`. Reports: `docs/review/reports/O03-dd84b170.md`, `O05-87b556c5.md`.

| Concrete part | Evidence paths | Class | Note |
| --- | --- | --- | --- |
| Alternate-root restored design edit, data input/number reservation and PDF consumption after reopening | T23/T24/T25 | evidenced | Windows evidence; portable node:path/store root implementation. |
| Actual Windows server process restart and the full restored-root design/input/output re-run | T23/T24; O05 process-recovery evidence | pending | O03 acceptance follow-up: new store/Hono object is not server process restart; O05 restart does not by itself exercise the restored project/output journey. |
| Mac-compatible shared path handling; do not claim Mac success | `packages/storage/src/project-backup.ts` (ProjectRestores); `docs/tasks/O03-evidence.md` | evidenced | Logical archive paths never become arbitrary host destinations; actual Mac remains unverified. |
| Mac equivalent operation procedure and unverified/result fields | `docs/handoff/issues/O06.md` design step 3; milestone G07.4 | pending | O06 owns the missing concrete runbook/checklist but is outside the selected M1 group union. Actual Mac execution is after-M1 per the plan, not substituted by Windows. |

## G08 — integration acceptance

### G08.1 — proposed `in_progress`

Sources: milestone Web integration contract; `docs/tasks/O01.md`, `docs/inventory/o01-evidence.json`. Report: `docs/review/reports/O01-1cb93e42.md`.

| Concrete part | Evidence paths | Class | Note |
| --- | --- | --- | --- |
| Two applications differ structurally and run new/import in one build | T26; `tests/e2e/support/o01-applications.ts` | evidenced | Calendar single DATE key vs loans composite+alias; workshop vs expedition key-type/extra-table changes. Not just renamed IDs. |
| Numbered register/search/child/batch/header-detail/PDF/Excel/backup/separate UUID restore on both | T26 | evidenced | Same modified business data observed after update/output/restore; failure/CHECK/conflict snapshots immediate. |
| Actual model design → screen definition within each complete journey | T26 | pending | O01: journeys load generated definitions and edit a function name; separate design-only and Modeler feature tests do not prove the stated complete composed journey. Add actual model operations for both shapes. |
| Remaining standard runtime/SQL/publication adapters integrated in same build | `docs/inventory/o01-evidence.json`; S01/S30/O02/O07 remaining | pending | O01 owns final recomposed acceptance, not a claim that every blocked adapter was exercised by existing available journeys. |
| Native AddRowList/external DB/attended AT | X1/D2/X4 | held | Only affected after-M1 paths. |

### G08.2 — proposed `in_progress`

Sources: `docs/inventory/o09-comparisons.md`, `docs/tasks/O09.md`; `docs/platform-verification.json`; `docs/record-frame-verification.json`. Reports: `docs/review/reports/O09-e031e043.md`, `O09-3e4eb96c.md`.

| Concrete part | Evidence paths | Class | Note |
| --- | --- | --- | --- |
| Original application copy re-audit: initial/args/update-cancel/output outcomes separated | `docs/milestones/m1-decisions.md` X3 | held | Original application/DB/assets copy absent; historical initial/open-cancel counts are not all scenarios. |
| Dedicated definitions' normal/failure/cancel/conflict audits | T04/T09–T11/T19–T27; `docs/inventory/o09-comparisons.json` | pending | O09 six remaining audits: S14/R05/R30/E18/O02/producer. Other 69 are Web outcome audits, not full-attribute/native comparisons. |
| Original dedicated-definition comparison, remaining differences not marked passed | `docs/inventory/o09-comparisons.md`; T27 | pending | O09: missing capture/provenance, known S14/R05/R16 differences, source-only results stay distinct. Java environment absent, not X3 waiver. |
| M1-external unsupported forms retained as overall debt | `capabilities.json` remaining; D2/D8/D9/D10/X1/X3/X4; ADR 0008 | evidenced | No ledger denominator reduction; D16 refusal rules retain editable definitions and named diagnostics. |

### G08.3 — proposed `in_progress`

Sources: `docs/gate.md`; `docs/tasks/O08-evidence.md`; milestone exact-tip acceptance. Reports: `docs/review/reports/O08-1d5116a9.md`, `O09-3e4eb96c.md`, `S30-1ccd1610.md`.

| Concrete part | Evidence paths | Class | Note |
| --- | --- | --- | --- |
| Prior TypeScript/lint/format/Vitest/build/Edge integration passes | O09/S30 reports: `.scratch/gate/9c6ad518d777.json` (archived); `docs/gate.md` | evidenced | Historical exact SHA only; 2 expected XF100 failures still represent known bugs. No new full gate run in this audit. |
| Desktop/390px/keyboard, rejected-input retention/interruption/replay/reload, PDF/Excel assertions | `tests/e2e/o08-accessibility.spec.ts`; `docs/tasks/O08-evidence.md`; T07/T08/T20–T26 | evidenced | Actual operations and focused invalid visibility, not overflow alone; automated semantics are not human AT. |
| All existing+added suites/build/check pass on final combined implementation tip | `docs/gate.md`; O01/O09 final acceptance | pending | Must run fresh full after this batch's changes; worker is prohibited from gate/Playwright here. A docs check/unit pass cannot authorize integration. |
| Real screen-reader output | X4 | held | Browser accessibility snapshot does not substitute. |

### G08.4 — proposed `in_progress`

Sources: `progress.json` completionRule; `m1-midpoint.md` G08.4; deployment approval boundary in AGENTS.md.

| Concrete part | Evidence paths | Class | Note |
| --- | --- | --- | --- |
| Review all 36 evidence/differences; keep ledger and milestone meaning separate | This audit; proposed `progress.json`; `docs/inventory/capabilities.json` | evidenced | Audit is a proposal. No capability promotion and no milestone complete. |
| Final reconciled ledger/platform state after batch integration | O01/O09 final acceptance; capability ledger | pending | Baseline has 59/78 implemented; held parts remain distinct. Do not include unmerged worker commits. |
| Authorized running-Web update + fresh original 58-table/744-row/definition revision-2 invariance | `progress.json` historical verificationHistory originalBusinessData; `tools/verify-application.ts`; O09 final acceptance | pending | Old hash/counts are not current; deployment/4317 needs user authorization. No original/live data was touched here. |
| Keep M1 consumption separate; complete only when rule met | This summary; `progress.json` unchanged milestone status/completionRule | evidenced | 18 proposed verified is not 18/36 of engineering effort, and not full-feature completion. |
| Refresh and separately report the whole-product completion estimate | O01 final current-state acceptance; `m1-midpoint.md` progress-meaning section | pending | The old 45%-range target is a plan, not a measured current estimate. Reassess remaining full-product work/original comparisons after integration; do not derive it from 19/36 or 59/78. |

## Audit verification and change impact

| Changed document | Direct consumer/risk | Check |
| --- | --- | --- |
| New `docs/milestones/m1-criteria-audit.md` | Human M1 acceptance; risk of overstated original or integration evidence | Fixed baseline, per-part classes, exact inspected test assertions, explicit gaps/holds; source paths checked. No production/browser change. |
| Proposed `docs/milestones/progress.json` | `packages/model/src/o09-comparison.test.ts` and `tools/o09-comparison.ts` (78-item group union) | Preserve groups/capabilities/format/history/completionRule; single-file Vitest `--maxWorkers=1`. Python record checkers discover this document through existing references; no new browser scope. |

Requested reader search: `git grep -l "progress.json\|m1-criteria-audit" -- "*.test.*" tools` found `packages/model/src/o09-comparison.test.ts` plus the non-test tools `check-handoff-issues.py`, `check-review-records.py`, and `o09-comparison.ts`. Single-file `npx vp test run packages/model/src/o09-comparison.test.ts --maxWorkers=1` passed **40/40**. `npx vp check` ran **once**, exit 0: all 1,321 format targets pass; zero lint errors and five existing unrelated warnings. The final status proposal was retested successfully (40/40, 37.15 s); logs: `.scratch/m1-audit-unit-final.log`, `.scratch/m1-audit-check.log`. A targeted `vp fmt` attempt found both documentation paths excluded by repository formatter rules and changed nothing; JSON validity, preserved non-status/evidence structure, 36-section/status agreement, cited repository paths and `git diff --check` were checked separately. These are documentation self-checks, not a gate verdict. No `npm run gate`, Playwright, delegation, push, mise.toml, capability-ledger or live-data change is part of this task.

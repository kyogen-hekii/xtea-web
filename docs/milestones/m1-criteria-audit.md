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

## Refresh 2026-11-13

### Baseline, interpretation and proposal

This refresh audits **main `d77d37682a147f38f07ab81d96c4a40ff8c9b13d`**, not the old `1bf9803d` baseline above. The preceding audit, accepted at `f7e685e3`, is retained as history. Only the thirteen criteria still `in_progress` are reconsidered. **No capability/progress status is changed by this document.** This is an implementation/evidence self-check, not an independent review, a new native capture, a gate or permission to deploy.

Read authorities: all 36 conditions in [m1-midpoint.md](m1-midpoint.md), [progress.json](progress.json), all D1–D17/X entries in [m1-decisions.md](m1-decisions.md), and [ADR 0008](../adr/0008-engine-internals-and-rare-features.md). Classification here is:

- **evidenced**: the specified implementation, assertion, capture or procedure exists on this fixed main; the table says whether it is Web-only, source-backed or an actual original comparison. A test declaration was checked against its body/fixture, not just a report's disposition.
- **pending**: engineering or acceptance evidence remains, including work implemented only on another branch. `W01`–`W20` below name dispatchable remaining slices and their owners. The RV-M1A-1111A-01 correction adds an exhaustive matrix-to-slice crosswalk; W01–W09 alone were not a complete G08.2 comparison backlog.
- **held**: a named missing external input/environment, not an engineering backlog. **after-M1** identifies a recorded decision, not a successful feature. X2 and X3 remain missing; D17 explicitly leaves their G00.1/G08.2 dependent parts after M1. No whole criterion here is proposed `parked`: each incomplete criterion still has selectable engineering/acceptance work.
- **Specification difference is not a native pass.** D16 refusals can evidence the agreed visible/located/atomic/editable Web contract, but remain `diff`/non-compatible original forms. D12/ADR 0007, ADR 0006, ADR 0004 and D13/D14 have their own narrow contracts; D16 does not subsume them. Error returns, event order, cancellation, rollback and DB effects cannot be waived as error-detail differences.

**Branch boundary:** RTF is accepted and in its integration gate **per the coordinator's assignment**, but is not on this main. Read `git show task/rtf-1111a:docs/tasks/RTF.md` and its canonical native-reader/repair assertions at **`09d922e1`**. The branch includes main's FIX-1112a composition and the caught-error severity repair. It is **pending integration**, not fresh engineering still required for those repaired paths. No committed `docs/review/reports/RTF*.md` was present in that branch at inspection; the coordinator's independent report/gate must accompany integration. S30 `task/s30-1111a` at **`45df89ad`** and S01 `task/s01-1106c` at **`9a9f3325`** are likewise not main evidence. Their current task sections supersede their older open/closed statements; neither is treated as integrated by this audit.

| Criterion | Proposed status | Remaining owner on this baseline |
| --- | --- | --- |
| G00.1 | in_progress | O09 version-difference classification (W01); Modeler distribution confirmation after-M1 X2/D17 |
| G00.2 | in_progress | O09 remaining original event/reference/AS matrix logs (W02) |
| G00.3 | in_progress | RTF integration; O09 remaining owner/root outcome comparisons (W03/W04) |
| G00.4 | **verified** | None for the procedure criterion; capture completion belongs to the other criteria |
| G01.2 | in_progress | RTF integration of empty numbering returns/AUTO_NUMBER outcomes (W04) |
| G02.2 | in_progress | RTF integration; S01 → R30 outcome re-audit (W04/W05) |
| G03.2 | in_progress | RTF successor99 integration; O09 dispatch-failure comparison boundary (W04/W06) |
| G06.2 | in_progress | O09 remaining native XF290 boundary/format/resource comparisons (W07) |
| G06.4 | in_progress | O09 remaining native PDF/XF110-XF200 Excel projections (W07) |
| G08.1 | in_progress | S30/S01 and RTF integration, then O01 composed acceptance (W04/W05/W08) |
| G08.2 | in_progress | O09 complete matrix comparison backlog, including S14 and retained XF200 reread (W02–W08/W10–W20); S30/S01/RTF; original application after-M1 X3 |
| G08.3 | in_progress | Coordinator final combined-tip full gate and S01 resource repair (W05/W08) |
| G08.4 | in_progress | Coordinator final reconciliation, authorized live update/data invariance and separate estimate (W09) |

### Refresh evidence index (exact files/cases and limits)

The old T01–T27 remain useful for unchanged parts. These additional keys identify the inspected current assertions. Case templates below are exact declarations, with their parameter dimensions stated; they are not invented aggregate test names.

| Key | Evidence on main and what the assertions actually establish |
| --- | --- |
| F01 — original core | `packages/storage/src/application-o09-native-core.test.ts`: **O09 native core ${route} compares Evaluator reference rows and ordered events**, **O09 native core ${route} compares Evaluator normal and explicit rollback outcomes**, **O09 native core ${route} compares XF000 caller-visible close and explicit transaction effects** (`route=Web/imported`). Reads `docs/inventory/driver-core-1111a-reference.json`; adjacent **O09-1111A-01a ${route} VARCHAR failure returns the captured native count and field error**, **O09-1111A-01b ${route} stale counter returns the captured native count without throwing**, **O09-1111A-02 ${route} XF000 ${original.case} returns the native map and resumes its caller** are still `test.fails` on main. `RV-O09-1111A-01 recaptured operation logs preserve both INSERT values and exact raw publications` checks the corrected real oracle. Scope/source/actual argv: `docs/inventory/driver-core-1111a-reference.md`, immutable probe identified there. |
| F02 — original owners/numbering | `packages/storage/src/application-o09-native-owners.test.ts`: **O09 owner ${route} ${original.owner}/${original.case} compares close rows and return code** (five owners × six close modes, with special cases declared separately); **O09 phases ${route} ${original.operation}/${original.referenceFound} compares native event and row projection**; **O09 summary ${route} rows=${original.rows} reference=${original.referenceFound} matches native detail and AS order**. Owner close/current-row/trace effects are actually compared. Native XF200 DELETE/AD is **not** measured by the BD-prefix case; Web AD is separately asserted. XF100/error-close is an ordinary captured match, but the separate **O09-1111A-06 ${route} rollback BR rule reaches its next statement** and **O09-1111A-05 ${route} ${original.owner}/${original.case} returns captured native rows and code** remain alarms. `application-o09-native-numbering.test.ts`: **O09 numbering ${route} serial original returns and control counters match**, **O09 numbering ${route} reset and caller cancellation retain independently committed control values**, **O09 numbering ${route} records native overlap duplicates versus ADR0004 atomic reservations**; **O09-1111A-04 ${route} missing numbering ID returns the captured native empty string** remains inverted. Capture/source: `docs/inventory/driver-owners-1111a-reference.{md,json}`. Native overlap returns T007 twice, Web T007/T008: explicitly approved ADR 0004 safety difference, not a match. |
| F03 — grouping | `packages/storage/src/application-batch-acceptance.test.ts`: **G03.2 NULL/equal/lexical grouping and exact calculated/aggregated decimals: ${JSON.stringify(groups)}**, **G03.2 zero rows never insert a batch or call the successor**, **G03.2 a real successor exception rolls back all uncommitted groups/details/audit/versions**. Real query→NEXT→CHECK→UPDATE; exact non-key DECIMAL calculations/sums and all rows/history/versions, not helper-only grouping. The last title/body still expects final99 on main and is superseded on RTF by native final20; its rollback assertion alone does not prove the return contract. `application-o09-group-keys.test.ts`: **O09-1111A-10 typed NULL zero native membership authored/imported %s**, **O09-1111A-11 typed precision positional refusal authored/imported %s**, **O09-1111A-10/11 typed composite positional refusal authored/imported %s**. Actual generated header/detail links are compared; >15-significant-digit group keys refuse before BU/BC/numbering/writes, preserve exact snapshots, then allow definition editing. This is the recorded D16(a) category-1 refusal, **not** successful native grouping. Capture/source: `driver-groups-1111a-reference.{md,json}`. |
| F04 — native batch and CHECK | `packages/storage/src/application-o09-native-batch.test.ts`: **O09 native batch ${original.case} authored/imported %s** (CHECK/UPDATE zero/single/multi), **O09-1111A-13 CHECK preserves native caller prefix after rollback authored/imported %s**, **O09 CHECK caller completes cleanly after explicit rollback authored/imported %s**; **O09-1111A-02 batch caller continues after original child99 authored/imported %s** is still inverted. Reads both sides of `driver-batch-1111a-reference.json`, same captured XML/scripts; compares full detail/header/audit/pending rows, trace, generated links and final20. **O09 native batch child returns and modal dispatcher refusal remain distinct captured boundaries** only inspects the original dispatch-error result, not a Web counterpart. `application-fix-1112a.test.ts`: **O09-1111A-13 CHECK ${outcome} checkpoints caller only on normal validation imported=%s** (49 outcomes × two routes); full caller/audit/version/session checkpoint versus speculative numbering/writes, typed validation, exception/cancel/refusal controls. `docs/tasks/FIX-1112a.md` enumerates every native count/false site. |
| F05 — delivered native outputs | `packages/storage/src/application-o09-native-outputs.test.ts`: **O09 output ${item.case} authored/imported %s** (`text-numbers`, `page-boundaries`, `geometry-images`, and six barcode cases); **O09-1111A-08 PDF pages match original membership authored/imported %s**; **O09 output list-cells authored/imported %s**; **O09-1111A-09 Excel cell has original numeric value and type authored/imported %s**; **O09-1111A-12 Excel NULL cell has captured numeric zero authored/imported %s**. Hashes/reads actual original bytes and real Web files. Line/Rect positions, image pixels/two drawing occurrences, six independently decoded symbols, text, seven-page marker membership and XF100 cell projections are measured. General image placement, field formatting/fetch and original XF110/XF200 Excel exports are not established by these cases. Native PDF large numbers here are injected **presentation strings**, not field formatting. `docs/inventory/driver-outputs-1111a-reference.{md,json}` lists exact injection/transaction limits. |
| F06 — boundaries/fonts | `packages/storage/src/application-output-1111a.test.ts`: **RV-OUT-1111A-02 original ${item.case} flush order imported=%s** and **RV-OUT-1111A-02 capture provenance and exact research inputs remain byte-pinned without Java** read `report-boundary-1111a-reference.json`/`report-boundary-1111a-readback.json`; actual image matrices, text baselines/page membership and sizes match at bottom715/716/717, including image-only baseline753. Other `RV-OUT-1111A-01` offset/wrap tests are source-derived, not newly captured variants. `application-o09-native-fonts.test.ts`: **O09 font style-NORMAL authored/imported %s**, **O09 font style-BOLD authored/imported %s**, **O09 font style-ITALIC authored/imported %s**, **O09 font style-BOLDITALIC authored/imported %s**, **O09 font style-UNDERLINE authored/imported %s**, **O09 font japanese authored/imported %s**: actual style effects/CID/ToUnicode/embedded outlines for the three-glyph Noto subset, not all glyphs/font metrics. Capture/source: `driver-fonts-1111a-reference.{md,json}`. |
| F07 — image recovery/Excel regression | `packages/storage/src/application-report-image-recovery.test.ts`: **R16 ${route} ${kind} $name warns and omits exactly the unavailable chunks**, **R16 ${route} blank datasource image warns without a placeholder or layout shift**, **R16 ${route} aggregate image budget remains a fatal report error**, **R16 ${route} per-image pixel refusal is recoverable but external-value errors are not**. `application-o09-output-outcomes.test.ts`: **O09 PDF graphics %s publishes real output, refuses partial failure and rolls back a cancelled caller** now asserts a successful missing-image warning/PDF/commit and separate fatal non-image/cancel outcomes; this is no longer the old whole-report missing-image failure. Origin/secret warning cases are separate. These are source-backed **Web** tests, not fresh native missing-image captures. `application-fix-1112a.test.ts`: **O09-1111A-12 ${type} all numeric NULL types export zero without draft or DB mutation imported=%s** covers five owners/seven publishable numeric types, DB/draft invariance; F05 supplies the original XF100 oracle. |
| F08 — publication/context | `packages/storage/src/application-dynamic-reference-validation.test.ts`: **D11(c) %s per-user publication/use** (USER_ATTRIBUTE/SESSION_ATTRIBUTE), **D11(c) ${imported ? 'imported' : 'Web'} ${enforcement} width mismatch is atomic even empty=${empty}**, **O02 safe dynamic branch never exempts an independent enforced static branch from stored-row validation**. Key-shape publication is distinct from per-user runtime filtering; static validation remains. `sql-compatibility-context-runtime.test.ts`: **${kind} DEFAULT %s is dynamic through apply, add-copy, reopen and context change** (`kind=authored/sql/native`, six registers), **all SQL registers use the same values in main, persistent and one-shot predicates, nested projections and ordinary named columns**. `sql-locale-context.test.ts`: **RV06 runtime range failures and RV07 literal modes replay identically in all three readers**, **native callbacks refuse corrupted territory/profile pairs, and NULL skips context lookup**, plus profile matrices. D15 values are explicit project settings, not Web login/OS locale guesses. These close the previous O02 dependency, not all remaining S30 predicates. |
| F09 — SQL/definition audits | `packages/storage/src/application-o09-sql-publication.test.ts`: **O09 E18 normal authored/imported %s**, **O09 E18 failure authored/imported %s**, **O09 E18 cancel authored/imported %s**, **O09 E18 conflict authored/imported %s**; **O09 O02 normal authored/imported %s**, **O09 O02 failure authored/imported %s**, **O09 O02 cancel authored/imported %s**, **O09 O02 conflict authored/imported %s**. Actual SQL child rollback/start-abort/reap and competing-writer/publication effects, not refusal-only selectors. `application-o09-producer.test.ts` and `tools/o09-{comparison,producer-lifecycle,reader-process}.ts` cover actual definition work, atomic false/failed/stale/cancel publication and bounded tree cleanup. The current catalog has 74/75 of the additional four-outcome audits; R30 still awaits S01. This is Web-only owner evidence, **not 74/75 original comparisons**. `packages/model/src/o09-comparison.test.ts` guards provenance/reader hashes and the distinction between normal assertions and `test.fails`; it does not prove every behavior in the matrix. |
| F10 — actual two-app journeys | `tests/e2e/o01-model-journeys.spec.ts`, serial suites **G08.1 A: authored model-to-restore journey** and **G08.1 B: native expedition model-to-restore journey**. A actually creates six domains, three tables/13 fields, compound FAMILY mapping, converts via E02, authors screens/settings, registers A07, selects/updates XF110, CHECK/saves XF310, downloads PDF/XLSX, restores a different UUID/directory and gets A08. B actually imports eight tables, adds a required DATE-table companion field/SK, edits screens, registers P9, searches/calls, CHECK/saves header/detail, performs separate **UI XF110 selection → selected-row edits/update; unselected row stays unchanged**, downloads both files and restores/repeats with the next P1. Both **PDF/XLSX before backup leave committed state unchanged** and restore cases compare full observed business state/definitions. `tests/e2e/support/o01-observe.ts` is read-only; no recovery/seed shortcut substitutes for these operations. Older T26 fixture-start journeys are no longer the only composed evidence. |
| F11 — restart/runbook | `tests/e2e/project-backup-restart.spec.ts`: **G07.4 alternate-root restore survives a real server process restart, then browser design edit, data entry and PDF** really awaits old-child exit, checks a new PID, reauthenticates, saves/reloads the design, enters the new row and reads its PDF on the restored root; source root remains unchanged. `docs/handoff/issues/O06-mac-runbook.md` supplies the separate install/alternate-root/restart/design/input/PDF procedure and explicitly unverified per-step fields. This corroborates already-verified G07.4, not Mac execution or a fourteenth status change. |

**Integrated independent reports/provenance:** `docs/review/reports/O02-ec0897e1.md` (integration `6efcc972`), `O02-233ea38d.md` (`5a81e781`), `OUT-3183a13a.md` (`c13d0fed`), `ACC-e3e3aa81.md` (`e9300c96`), `E02-b1caba34.md` (`6448dcfb`), `O01-2aad5956.md` (`145cc3ca`), `O09-ed9e3c76.md` (`2a33d3ef`), `FIX-2675c995.md` (`104d7198`); image fix `R16-b314885c.md` (`50312802`). Integration evidence is the actual JSON cited by those reports: `.scratch/gate/92c9626679c5.json`, `.scratch/gate/e9300c960e2c.json`, `.scratch/gate/44639701dbd6.json`, and `.scratch/gate/104d7198d3ae.json`. These are historical integration verdicts for their own inputs, not a new audit run or a verdict for the not-yet-combined S30/S01/RTF tip. Inverted alarms and skipped cases are not original compatibility passes.

All **new 1111a original** captures above identify installed Driver **1.3.36**, compiled pin **1.3.34 `6c077773`**, **Temurin 8u512-b09**, exact argv, immutable probe/input hashes and unchanged originals. Do not label them Oracle1.8.0_45 runs. Old captures with unknown historical commands remain unknown; F01's explicit corrected re-capture does not repair every old capture's provenance. New output assets are byte-preserved/test-only; no Java is a product or ordinary-test dependency (D17).

### G00.1 — proposed `in_progress`

| Concrete milestone part | Current evidence/classification | Remaining owner |
| --- | --- | --- |
| Record distribution Modeler1.4.50 / Editor-Driver1.3.36 versus fixed Modeler1.4.49 `68f1535b`, Editor1.3.34 `ee19a276`, Driver1.3.34 `6c077773`; source/help positions | **evidenced** — `docs/inventory/sources.json`, `driver-db-reference.md`, `driver-argument-contract-reference.json`, `modeler-key-reference.md`, `modeler-ddl-reference.md`, and F01–F06 retain versions/positions. Static/help/javap contracts are labelled as such. | — |
| Classify M1 call/numbering/Evaluator/event/report differences, without claiming complete source equality | **evidenced for captured slices** — F01/F02/F04–F06 compare both versions; `driver-field-reference.md` preserves the measured setValueList version differences; native/Web findings and authorized differences stay separate. **pending for closure of the six-domain classification** — no complete distribution-versus-pin classification for the still-unmeasured event/return/report branches in W02/W03/W07; raw-pointer equality is not a classification of unexamined source paths. | O09 W01, using those capture owners; do not reopen completed captured slices |
| Relationship rules and Modeler distribution confirmation | **evidenced** source/help locations: `modeler-key-reference.md` (TableKey.HTML62–82; Modeler key/domain routines), `modeler-ddl-reference.md` (Modeler10109–10718, conditional endpoints). Old javap covers a bounded key-order operation, not complete relationship classification. Missing matching Modeler distribution remains **held X2 / after-M1 by D17** for original-release confirmation; no fabricated Modeler execution. Source-only classification around that hold is still selectable W01. | X2 external material; O09 for source classification |

### G00.2 — proposed `in_progress`

| Concrete milestone part | Current evidence/classification | Remaining owner |
| --- | --- | --- |
| Effective combinations/order for BR/AR/BC/AC/BU/AU/BD/AD, reference-before/after, AS/Hold for XF000/100/110/200/300/310 and Evaluator | **evidenced** source matrix `docs/inventory/rule-events-matrix.md`, `packages/model/src/script-events.ts`, T01/T05; inspected `application-rule-events.test.ts` **EventP comma/semicolon, EventR, Hold and original empty-phase wildcard selection**, **XF310 selects AR,BU once at every header/detail/reference/summary target in source order**, **XF310 ${retained ? 'retained' : 'compatibility'} CHECK/mixed CRUD has one ordered primary/reference/summary/after sequence**. Read-only/N/A combinations are not invented events; AS is a phase. | — |
| Original Evaluator and XF000 logs | **evidenced**, bounded F01: real Evaluator primary/reference/Hold/CRUD traces and XF000 execution/transaction contexts; XF000 does not own screen CRUD. Native delete-CHECK inversion remains a recorded safety specification difference, not a pass. | — |
| Original XF200 and XF110 batch event branches | **evidenced**, bounded F02/F04 and F03: XF200 read/reference/BC/BU/BD-prefix/AC/AU with Hold; `driver-record-1111a-reference.json` plus `application-o09-native-record.test.ts` **O09 native record ${original.case} authored/imported %s** strengthens actual field/SQL/key validation for hit/miss/CHECK/update. XF110 original sublist BU/BC/AU/AC and successor traces run real methods/scripts. **pending:** XF200 native DELETE/AD and remaining all-role/ordered-reference/Hold paths, XF110 main-list/read-reference and sublist reference cases not supplied by that bounded batch XML. | O09 W02 |
| Original XF100/XF300/XF310 reference/read/CRUD/AS logs as applicable | **evidenced** F02 only for XF300 zero/two-row detail/reference/AS and close methods; prior header/tab captures retain their injection limits. **pending:** XF100 actual row/reference/Hold loop; XF300 header/other-tab/reentry logs; XF310 header/detail/reference/Hold/mixed CRUD/AS/BD-AD. Web exact traces are not original logs. | O09 W02; X1 only for unavailable native AddRowList, not these ordinary paths |

### G00.3 — proposed `in_progress`

| Concrete milestone part | Current evidence/classification | Remaining owner |
| --- | --- | --- |
| Original explicit commit/rollback, unconfirmed close, RETURN_CODE99 for six target owners | **evidenced** F01 nested XF000 plus F02 five screen close methods, exact inside/durable rows and codes; initial close codes are source-backed per owner. Ordinary close commits XF100/XF300 non99 caller work, not XF110/XF200/XF310. These are method comparisons, not full execute/modal-handler coverage. | — |
| Cancellation/exception and caller continuation, committed prefix versus pending tail | **pending**: main F01/F02 still alarms for XF000 caught exception/cancel and XF100/XF300 cancel/rollback API. RTF W04 repairs them and preserves terminal authorization/VM/invalid-Map refusal, but is not integrated. Its native Map99 continuation must not be replaced by blanket caller failure. | RTF W04 |
| Complete target-path meaning for unresolved normal termination, root versus nested ownership, real owner exceptions and returns | **pending** W03: F01 explicitly does not certify Web unresolved-root policy; F02 closes injected owners, not their actual error dialogs/read/write paths. Replace the old generic “discard unconfirmed” statement with owner/caller/checkpoint contracts and actual original comparisons for still-unmeasured paths. Error-detail timing/text may differ by D16; return/effects may not. | O09 W03 (with S09/R29 owner if a real mismatch appears) |
| Number cancellation/reset and omitted/explicit/*NONE update-counter forms | **evidenced** T01/T02/F01/F02: original retained control rows/reset after caller rollback and Evaluator counter modes; native concurrency now measured with approved ADR0004 difference. Abnormal empty returns still **pending** RTF under G01.2. | RTF W04, not a new concurrency investigation |
| XF110 CHECK/successor checkpoint semantics | **evidenced** finding13 F04/FIX-1112a: speculative CHECK state is discarded first; a normal/ordinary-validation CHECK commits prior caller work. **pending** native child99 continues to later successor/final20 (finding02); ordinary caught exception is not a terminal dispatch fault. | RTF W04; O09 W06 for separate dispatch boundary |

### G00.4 — proposed `verified`

| Concrete milestone part | Current evidence/classification | Remaining owner |
| --- | --- | --- |
| Preserve originals; use disposable DB/dedicated definitions, hash inputs before/after | **evidenced** `tools/verify-driver-reference.ts`, `tools/reference-probe/DriverProbe.java`, F01–F06 committed capture provenance/snapshots. Research profiles fail visibly on failed capture; no user DB was used. | — |
| Procedure for display/returns, all business DB values and ordered events | **evidenced** core/owners/batch/record profiles and their scope documents; F01/F02/F04 compare declared full table projections, not just code00. A procedure can retain unread/unmatched observations honestly without declaring them compatible. | — |
| Procedure for actual original/Web PDF/XLSX outputs | **evidenced** `docs/inventory/o09-output-capture-procedure.md` §§1–4: pin producer before capture, stage/hash exact original bytes, run actual Web consumer, independently inspect artifacts, register finite projections/differences. `--outputs`/`--fonts` and `tools/capture-report-boundary.ts` produced the artifacts read in F05/F06. This closes RV-M1A-1111A-01's specific missing-output-procedure gap. | —; completing comparisons is W07, not a missing procedure |
| Isolated research Java only; no Java/Oracle daily dependency | **evidenced** D17 full-path research JDK, unchanged PATH/JAVA_HOME/mise; production SQLite/QuickJS and Java-free readers. Procedure availability is not original GUI/all-output compatibility. | — |

### G01.2 — proposed `in_progress`

| Concrete milestone part | Current evidence/classification | Remaining owner |
| --- | --- | --- |
| getNextNumber/setNextNumber/AUTO_NUMBER from arbitrary configured control tables; prefix/digits/cycle/overflow | **evidenced** T02: `application-numbering.test.ts` **numbering matches original wrap, check characters, rollback and setNextNumber in renamed control tables**, **zero width, signed values, 32-bit overflow and counter overflow follow the captured original behavior**, **AUTO_NUMBER matches original check/create events, all row values and the independently committed counter after rollback**. F01 re-capture bridges exact old payloads. Configured IDs, not sample dispatch. | — |
| Concurrent calls and cancellation/reset comparison with G00 | **evidenced**, including the actual original two-Session overlap F02 and actual Web subprocess uniqueness. Native duplicate overlap is retained as **ADR0004 specification difference**, not a pass or D16 error detail. Reset/caller-rollback/control rows agree; Web durable recovery/parallel assertions T02 remain. | — |
| Missing ID/negative-check-character abnormal returns; generated empty value, insert outcome and controls | **pending integration** F02 finding04 and `application-numbering.test.ts` **O09-1111A-NEGATIVECD negative check-character numbering returns captured native values** alarm still fail natively on main. RTF returns empty without publishing a reservation; AUTO_NUMBER blank CHAR INSERT/AC and failed INSERT generated-value retention have additional source-backed regressions. See branch `application-rtf-evaluator-review.test.ts` **RV-RTF-1111A-03 ${cause} AUTO_NUMBER inserts a blank CHAR NOT NULL primary key and runs AC**, **RV-RTF-1111A-01/02 ${kind} VARCHAR overflow keeps SQL -1, generated value and consumed number**. D16 does not waive this return/effect gap. | RTF W04; no new S16 algorithm task before integration |

### G02.2 — proposed `in_progress`

| Concrete milestone part | Current evidence/classification | Remaining owner |
| --- | --- | --- |
| Type-specific reserved arguments/returns: KEYS/COLUMNS; numeric/string/NULL; RETURN_ROWS, NULL button, RETURN_TO, INSTANCE_MODE, INITIAL_MESSAGE, disabled buttons/tabs, FOCUS_TAB | **evidenced** source contract `driver-argument-contract-reference.json`, T07 and `application-argument-contracts.test.ts` **source matrix inventories every type and reserved key without erasing unavailable owners**, **Java Map operations, live views, entries, iteration, shallow copy and serialization**, **nested Map replacement, graph identity and shared header ADD in %s**. Type-specific no-consumption is distinguished from enforcing a key everywhere; source-only matrix is not a new native run. | — |
| Cancel, resend/stale step and definition-revision conflicts retain the parent | **evidenced** T07/T08, `tests/e2e/argument-contracts.spec.ts`, `concurrency-recovery.spec.ts`; FIX-1106c later-read failure is already main, not pending old R05. **pending** corrected caught-child99/cancel/terminal paths and associated browser expectations are on RTF only. | RTF W04 |
| Remaining Map/Java runtime argument semantics and R30 four-outcome audit | **pending** S01/W05. Current Map success cases do not establish the new runtime adapters' live-accessor/proxy/private-codec, exception-kind/position, lexical and resource contracts. R30 is the sole remaining additional O09 definition audit; run it after integrated adapters, preserve non-string-key serialization refusal and ADR0007 number semantics. RTF fixes native99 outcomes but is not all S01/R30 closure. | S01 → R30/O09 W05 |
| Native ADD_SELECTED/AddRowList-dependent exchange | **after-M1 X1**, matching Driver/help unavailable. This is not a hold on ordinary six-type arguments/calls. | X1 external material |

### G03.2 — proposed `in_progress`

| Concrete milestone part | Current evidence/classification | Remaining owner |
| --- | --- | --- |
| BatchTable/BatchField grouping and one BatchRecordFunction call per generated key | **evidenced** T10/F03/F04: multiple/equal/composite groups, generated links, AU-before-AC and ordered A/B successor calls; actual native branch runs same business scripts, not a copied reducer. | — |
| Zero rows and NULL grouping | **evidenced** F03/F04 and typed F03 finding10: native numeric SQL NULL groups with zero, stored detail NULL persists. Native empty private branch versus Web empty selection has equal zero data effects, **not identical admission/close behavior**. Web zero-row NEXT visibly refuses, never claims a hidden successful update. | — |
| Aggregation/calculation precision and limits | **evidenced** Web exact non-key DECIMAL sums/calculations F03 and actual original batch 1.005/2.675/−0.005 script sum/rounding F04; no numeric lexeme is compared through lossy Number conversion. >15-significant-digit group-key forms have **evidenced D16 category-1 refusal**, not native aggregation success (F03). Setter empty/negative-zero origins remain distinct per ACC source audit. | — |
| CHECK versus normal validation, caller checkpoint, exception/cancel/refusal | **evidenced** finding13/F04 and FIX-1112a per-site enumeration, shared commit after preview disposal (`application-execution.ts` CHECK path). Ordinary field diagnostics commit prior caller prefix; real exception/closing/refusal does not. This supersedes old “CHECK never commits caller work” assumptions. | — |
| Successor failure outcome and transaction comparison | **pending integration** finding02: original child99 rolls back pending batch work, then continues successor B/final UPDATE20. Main still alarms and F03 still asserts obsolete final99. RTF changes that assertion to **G03.2 a caught successor exception returns99 while batch completes20 with uncommitted effects rolled back**, preserving the full snapshot. **pending comparison** of the separate original dispatcher exception: F04's final case is original-only/HeadlessException, not a matched Web dispatch-failure test. | RTF W04; O09 W06 (do not substitute returned99 for a real dispatcher fault) |

### G06.2 — proposed `in_progress`

| Concrete milestone part | Current evidence/classification | Remaining owner |
| --- | --- | --- |
| Line/Rect/Image/DataSourceImage and single-report formatting | **evidenced** T20/T21/F05/F06; actual PDF operators, native line/rectangle bounds, image bytes/draw counts and captured image/text/page-boundary positions. `application-report-graphics.test.ts` **all five block font styles and per-block sizes reach PDF font/text operators**, **PNG/JPEG/GIF/WebP assets use real decoded bytes, native aspect/default scaling and signed offsets** are Web/source-backed additions, not original files for every format. | — |
| Images/fonts from registered assets; missing/unreadable/unsafe assets do not change the defined report semantics | **evidenced** F07/R16 source-backed omission, safe sanitized positioned warning and continued PDF/return/checkpoint; fatal non-image errors remain atomic. Asset store/portable report tests T20/T21 and F06 font capture prove actual consumption. **pending** original dedicated missing/blank/undecodable-image and missing-font-asset comparison; existing F05/F06 native inputs are present, not the missing-asset paths. | O09 W07; R16 engineering fix is already integrated |
| Long text, NULL, large numeric fields and page breaks on dedicated definitions versus original | **evidenced in part** F05/F06 ninety-marker pagination and captured image boundary; F06 Latin styles/three Japanese glyphs. **pending** real field-formatted NULL/large-number and long/Japanese wrapping/resource cases against original: F05's numeric strings were injected displays, so they are not that oracle. | O09 W07 |
| Enumerate/implement/compare all six original barcode types, no display substitution | **evidenced** F05 independently decodes actual native/Web EAN8, EAN13, 39/Code39, 128/Code128, NW7/Codabar, PDF417. **pending** previously recorded legacy non-ASCII PDF417 comparison and applicable invalid/NULL data outcomes; ASCII payload decode does not settle character conversion. No D16 decision waives that case. | O09 W07 (I08/R16 owner only if a mismatch is found) |

### G06.4 — proposed `in_progress`

| Concrete milestone part | Current evidence/classification | Remaining owner |
| --- | --- | --- |
| PDF original text/numeric presentation/page count/boundaries/images | **evidenced**, bounded F05/F06; findings08/page count and captured image baselines fixed on main, styles/actual embedded three-glyph outlines compared. **pending** G06.2 field-format/resource cases and unmeasured image placement/format combinations needed for its dedicated definitions. XF390/all typography is broader debt, not added as an M1 requirement. | O09 W07 |
| Excel original cell type/value/format/order for XF100/110/200 outputs | **evidenced** F05 native XF100 actual hydration/export, both routes, Unicode/newlines/safe text/hidden exclusion; finding09 numeric large decimal with visible precision warning and finding12 numeric NULL0/format are ordinary matching assertions now. F07 tests all five Web owners/seven numeric types. **pending** original XF110 and XF200 workbook projections, DATE/other display-format/filtered-column order variants: shared Web serializer coverage alone does not measure those original owner methods. | O09 W07 |
| Font use basis, relative asset paths and retention | **evidenced** `tests/fixtures/fonts/OFL.txt`, `docs/project-assets.md`, `docs/report-pdf-runtime.md`, `docs/excel-output.md`, F06 input/font hashes. Project-relative assets; scoped PDF ten-minute retention and direct XLSX response/blob cleanup recorded. No license ownership is inferred from matching glyphs. Final distribution/license decisions are **after-M1 D9**. | O10 D9 only; no engineering hold on comparisons |
| No unintended DB changes | **evidenced** T22/F05/F07/F10: before/after rows/offers for read-only exports, restored-state comparisons, explicit report checkpoint behavior. Native private PDF generation has no DB/event lifecycle; its empty table observation is not proof that arbitrary caller work never commits. Defined successful report-close commits remain intentional. | — |

### G08.1 — proposed `in_progress`

| Concrete milestone part | Current evidence/classification | Remaining owner |
| --- | --- | --- |
| Two structurally different apps created/imported in one build | **evidenced** F10 A three-table compound-domain order model via E02 versus B eight-table native/date-key expedition model. Not just different IDs. E02 conversion shares canonical validation/persistence with imported definitions. | — |
| Each: model design → screen definition → numbered entry → search/child → XF110 and XF310 update → PDF/Excel → backup/other-directory restore | **evidenced** F10 exact serial cases and byte/data assertions. A/B actual Modeler operations close the previous fixture-only composition gap; both include separate XF110 select/edit/update and restored next-number/output operations. F11 separately supplies restored-root real restart, already G07.4. | — |
| Remaining promised shared runtime/SQL adapters integrated, then the same composed acceptance on their combined binary | **pending** W08: O02 D11/standard DEFAULT families/D15 and O07 D14 are now integrated; do not continue listing them as open decisions. Remaining S30 standard typed predicates/LOB/binary/refusal/context routes and S01 standard runtime/Map/exception/resource contracts are still branches, plus RTF native99. Existing journeys certify their executed grammar, not every absent adapter. | S30/S01/RTF → O01 W04/W05/W08 |
| Unavailable external cases, not ordinary journey work | **after-M1** D2 external DB, D8 virtual-SQL candidates, D10 designated subDB forms, X1 native AddRowList, X4 attended screen-reader output; actual Mac final acceptance is after M1 by plan. D9 distribution is not needed to run these local journeys. | Named decisions/X items only |

### G08.2 — proposed `in_progress`

| Concrete milestone part | Current evidence/classification | Remaining owner |
| --- | --- | --- |
| Original unmodified order-production copy: initial, argumented, update/cancel and output; success/unsupported/business rejection separated | **held X3 / after-M1 X3 and D17** for original execution: unchanged application/DB/assets copy absent. `docs/platform-verification.json` / `docs/record-frame-verification.json` retain historical bounded copy audits, not a current all-scenario run. X2 separately limits old Modeler confirmation. | X3 external copy; not a blocker for dedicated definitions |
| Dedicated definitions: normal/failure/cancel/conflict Web outcome audits | **evidenced**, bounded T04/T09–T27/F09 with main S14/R05/E18/O02/O09 producer updates; **pending** final R30 audit after S01 plus re-audit affected outcomes after RTF/S30 integration. The other 74 audits remain Web-only wherever the frozen matrix says so: their original-comparison owners are assigned individually in the correction crosswalk below, including **S14's four independently committed variant outcomes (W10)**. A recorded four-outcome projection is not full-attribute or native compatibility. | S01 → R30/O09 W05; W08; complete W10–W20 crosswalk |
| Compare M1 dedicated definitions with original normal/failure/cancel/conflict and do not pass residual differences | **evidenced in part** F01–F06 fresh D17 originals materially replace old “Java unavailable” blockers. **pending** W02/W03/W06/W07 remaining owner/event/root/dispatch/output projections, **same-owner XF200 reread W11**, the Web-only API/editor/model/operations outcomes and unread projections exhaustively assigned below (W10–W20), and RTF findings01a/01b/02/04/05/06/NEGATIVECD; these alarms remain inverted on main, not matches. Re-capture needed historical unknown-provenance projections where no fresh bridge exists; do not invent old argv. | O09 W02/W03/W06/W07/W10–W20, RTF W04 |
| Keep non-M1 unsupported features and accepted specification differences visible | **evidenced** unchanged 142-item ledger, explicit matrix gaps/non-comparisons/differences. Finding14 is internal read-only component encoding, **not a behavior comparison**; public script/data/trace controls remain ordinary matches (F04 record companion). D16 refusal11 is not native numeric success; ADR0004 overlap and delete CHECK adaptation remain separate. Future original help/sample/project use reopens a category-3 exclusion. | —; S30/S01 future refusal inventories must be preserved at integration |

### G08.3 — proposed `in_progress`

| Concrete milestone part | Current evidence/classification | Remaining owner |
| --- | --- | --- |
| TypeScript/lint/format, all existing/additional Vitest, production build and Edge E2E | **evidenced historically** by the integration JSONs above, latest code tip `.scratch/gate/104d7198d3ae.json`; doc-only `d77d3768` records it. **pending** fresh final combined-tip full verdict once S30/S01/RTF and acceptance corrections are integrated. Passing `test.fails` alarms and documented skips are not proof the corresponding acceptance behaviors pass. | Coordinator W08; worker does not run gate |
| Desktop/390px, keyboard, invalid-input retention, interrupt/resend/reload and genuine PDF/Excel | **evidenced** T07/T08/T20–T26, `tests/e2e/o08-accessibility.spec.ts`, `keyboard-controls.spec.ts`, F10/F11 and actual artifact inspections F05–F07. Existing shared-focus/caught-error changes on RTF require their selected browser consumers again after integration, not inference from these old runs. Real attended screen-reader reading is **after-M1 X4**, not simulated by the browser accessibility tree. | W08; X4 only for attended output |
| Do not loosen timeouts; separate heavy/resource tests from browser work | **evidenced** gate contract and unchanged production-step budget/seed-steps remedy in `44639701`. **pending engineering on S01**: branch `docs/tasks/S01-trusted-cost-1113.md` records trusted-call regression and two unchanged method-memory timeouts, not an external hold or a current passing capacity verdict. No acceptance may come from a larger heap/timeout or a smaller workload. | S01 W05; coordinator W08 |

### G08.4 — proposed `in_progress`

| Concrete milestone part | Current evidence/classification | Remaining owner |
| --- | --- | --- |
| Reconcile all 36 evidence/differences and update capability/progress records | **evidenced in part** reviewed prior audit, integrated follow-ups and this refresh proposal. **pending** coordinator's final decisions and record reconciliation after all selected integrations. Historical notes remain history, not present completion claims. This worker changes neither ledger nor progress.json. | Coordinator/O01/O09 W09 |
| Update the running Web version and prove existing 58 tables/744 rows/definition revision2 unchanged | **pending**, authorized deployment/observation task W09. Historical `progress.json` hash/count/revision2 and last recorded 4317 deployment are not a current measurement. Need fresh before/after complete normalized DB values/definitions/assets plus versions/counts, with recovery if a check fails. Audit does not touch or authorize 4317. | Coordinator with user deployment authorization; not a D/X engineering waiver |
| Report whole-platform estimate separately from M1 consumption; complete only when every condition and integration rule holds | **evidenced** rule/denominators retained; **pending** final assessed whole-product estimate/current-state report, not “45% because planned” or verified-criteria/36 as an effort percentage. Current sample captures do not certify original order-production or full 142-item compatibility. Keep M1 `in_progress` until the actual completion rule is met. | Coordinator W09 |

### Smallest remaining dispatchable slices

These are remaining **acceptance/engineering slices**, not new ledger items or status edits. Integrate accepted repairs before duplicating their implementation. Do not bundle all O09 debt into one vague “finish compatibility” task.

| ID / owner | Smallest remaining work and source-backed completion evidence |
| --- | --- |
| **W01 — O09, G00.1** | Produce the missing six-domain version-difference closure map, using existing captures first: call/numbering/Evaluator/events/report/relationship, each with distribution version, pin, exact help/source/method positions, same/different/unverified/after-M1 classification and next capture pointer. Scope to M1, not whole-source diff resolution. Sources: `sources.json`; `driver-argument-contract-reference.json` per-owner citations; `rule-events-matrix.md`; `Session.java:1980–2094`; `XFTableEvaluator.java:441–679`; `XF290.java:392–710`; Modeler `TableKey.HTML:62–82`, `Modeler.java:10109–10718`. X2/D17 covers unavailable Modeler-release confirmation only; static work and all available Driver classifications stay selectable. |
| **W02 — O09, G00.2/G08.2** | Extend original event probes in finite owner slices: first XF100 row/reference/Hold and XF110 main/sublist reference logs; then XF200 native DELETE/AD; then XF300 header/tab reentry and XF310 applicable header/detail/reference/mixed CRUD/AS/delete. Reuse `rule-events-matrix.md` as denominator and record N/A rather than inventing phases. Sources: XF1001017–1073; XF110948–1001; SubList1050–1153,1247–1464; XF2001201–1221,1321–1389,1778–1786; XF3001304–1345,1567–1719; XF3101207–1397,1625–1744,1876–2034. Require actual original ordered traces/Hold/reference hit-miss and Java-free readers on both definition routes, explicit injected boundaries. Existing F01/F02/F04 matching slices must not be recaptured solely to inflate counts. |
| **W03 — O09/S09/R29, G00.3/G08.2** | After RTF, close the remaining owner-outcome contract: root versus nested unresolved XF000 exit and each still-unmeasured applicable screen read/write exception/cancel/RETURN_CODE path. Record inside and durable rows, explicit-commit prefix/pending tail, caller continuation/return map and counter effects. Sources: `docs/nested-transactions-runtime.md` owner table; Session3289–3328; XF000280–357,571–649; XF100815–867; XF110747–800; XF200876–972; XF3001148–1257; XF3101047–1161. F02's manually invoked close/error sequence cannot stand in for actual exception-handler execution. Error-dialog text/stack is D16 category2, but return/effects still need an oracle; identify any genuinely human GUI-only input separately rather than parking headless engineering. |
| **W04 — RTF integration (not new implementation)** | Integrate accepted `task/rtf-1111a` only with its independent report and clean full integration gate; reconcile canonical O09 alarms/readers/hashes and F03 successor return expectation. Main outstanding findings01a/01b/02/04/05/06/NEGATIVECD must become ordinary original-outcome assertions, not deletion of alarms or assertions of old wrong behavior. Preserve FIX-1112a CHECK/classification and Excel NULL0, native99 continuation/explicit checkpoints and sticky terminal authorization/VM/invalid-Map refusal. Sources: `task/rtf-1111a:docs/tasks/RTF.md`; XFTableEvaluator547–562,580–633,919–975; Session1980–2094; XF000579–627/Session2992–2999; XF110_SubList1429–1459; XF100833–867/XF3001170–1190; XF290145–161/XF390188–201. Branch exact tests F01/F02/F04 plus `application-report-error-return.test.ts` **RV06 ${kind}/${api}/${checkpoint}: cancelled checklist -> caught report99 -> caller commit and continuation**, **RV06 ${kind}/${refusal}: genuine terminal refusal still poisons a caught call and blocks later commit**, and `application-error-diagnostics.test.ts` **caught diagnostic ${kind}/${api}/exception=${exception}: trusted severity, exact continuation and once-only dialog delivery**. A valid99 is not permission to swallow a true host refusal or downgrade its diagnostic. |
| **W05 — S01 → R30/O09/O01** | Finish S01's remaining source-backed standard class/census/lexical/exception-kind-and-position and authored/imported runtime criteria, including the shared trusted-call performance/retirement repair recorded at `task/s01-1106c:docs/tasks/S01-trusted-cost-1113.md`; do not claim branch candidate/gate success. D16 removes exhaustive rare Java catalogue/stack/message/timing parity only, not the standard set or found help/sample uses. Sources: ADR0008 standard set; `task/s01-1106c:docs/tasks/S01.md` cases7–10/12–14 and `S01-standard-1112.md`; Session805; XF000304,744; `driver-argument-contract-reference.json` Map/OpenJDK citations. Once integrated, complete the **one remaining R30** dedicated normal/failure/cancel/conflict audit with live Map/accessor/identity/transfer, source-native return and terminal-refusal assertions; rerun affected argument/instance/retained consumers. Engineering-blocked performance is not `held` or after-M1. |
| **W06 — O09, G03.2/G08.2** | After W04 resolves returned99, supply the Web counterpart of native `/binary/batchWrites/8` and `/pinned/batchWrites/8`, or source-prove and explicitly delimit why the injected transport boundary has no product analogue without calling it a match. Use an actual terminal dispatch/transport failure, not a caught ordinary XF000 exception (which returns99). Compare no residual uncommitted headers/details/audit/version state, earlier explicit checkpoint and caller outcome. Sources: `driver-batch-1111a-reference.md`, actual SubList1316–1461/1429–1459 and exception catch; F04 native-only HeadlessException guard. Native modal presentation itself remains unmeasured; D16 permits text/timing differences, not fabricated rollback equality. |
| **W07 — O09 with R15/R16/R32/I08 only for measured fixes, G06.2/G06.4/G08.2** | Two small capture slices using the existing G00.4 procedure: **(a)** XF290 actual field formatting for NULL/large numeric/long-Japanese wrap/page-break plus missing/blank/undecodable images and missing registered fonts, remaining required image placement and non-ASCII PDF417; inspect real text/values/pages/geometry/pixels/decoded payload and source-defined omit/fallback-versus-fatal outcomes. Sources XF290471–476,505–508,547–632,634–710,1404–1477; XFUtility1693–1728,1784–1853; `driver-outputs-1111a-reference.md` explicitly injected display boundary and `driver-fonts-1111a-reference.md` three-glyph limit. **(b)** original XF110/XF200 workbook exports with filtered set/column order, NULL/decimal/date/Japanese formats; inspect logical cell type/value/format/order and DB effects, not ZIP byte equality. Sources XF110_SubList2208–2401, XF2001864–2070; compare existing T22/F07 Web outputs. Findings08/09/12 and captured boundary/font cases are already fixed/evidenced; do not reopen them or expand this slice to all XF390/fonts/ExcelFileOperator APIs. |
| **W08 — S30 integration, then coordinator/O01/O09 final acceptance** | Finish review/refusal fixes and integrate `task/s30-1111a` shared standard predicates, six-scope publication and main/persistent/one-shot adapters, preserving integrated D15(b) context. Sources: branch `docs/tasks/S30.md` current RV04/05 and case6 sections, Derby `sqlgrammar.jj:6090–6765,6941–7505,7607–7656`, `DataDictionaryImpl:231–255`, ADR0008. Remaining branch review work includes static computed-binary category3 refusal after the recorded usage audit; variable-bit plan reductions are category1 refusals, native-illegal long-bit operations are not specification waivers. Preserve editable located atomic refusal and reopen on actual original-use evidence; no blanket D16 pass. After W04/W05/S30, O01 runs the F10 journeys and affected existing consumers on the **same combined build**, O09 refreshes affected selectors, coordinator obtains fresh full gate with separate heavy-unit/browser evidence. Original dedicated comparisons W02/W03/W06/W07 and the complete W10–W20 crosswalk below remain separate acceptance obligations even if this gate passes. |
| **W09 — coordinating session, G08.4** | Reconcile all36 proposals/differences with integrated revisions/gates and the full-feature ledger; report platform progress separately from sample comparisons and M1 consumption. Obtain user authorization for running-Web update/4317; snapshot/backup and record fresh before/after58-table/744-row/definition2 **complete normalized values/definitions/assets** invariance using the existing verification tools, then report rollback/recovery if not invariant. Sources: G08.4/completionRule in milestone/progress; AGENTS deployment boundary; `tools/verify-application.ts`, `tools/verify-record-frames.ts`, historical `progress.json:verificationHistory`. Refresh whole-product estimate from remaining work, not a criteria-count ratio. No worker can close deployment/goal completion by a document edit. |

### RV-M1A-1111A-01 correction — exhaustive G08.2 comparison ownership

Independent review accepted G00.4's `verified` proposal and correctly rejected W01–W09 as a complete comparison backlog. In particular, **S14 has no original capture/reader at all** (`rows[id=S14].captures/comparisons/outcomes` are empty), although its four `definitionAudits` outcomes are exercised on the **Web only**; and **XF200 same-owner reread** is explicitly excluded by the live reader. Both are **pending engineering/acceptance**, not covered by the RTF repairs, not held by Java/X3, and not waived by D16. They are now W10 and W11.

#### Frozen denominator and how to read this crosswalk

The input is the unchanged `docs/inventory/o09-comparisons.json` on main `d77d3768` (also unchanged at this audit revision), SHA-256 **`b4cbc779a9ed3cad5ba392a756f465a65bf838f784e4c9027d2e95fa7a36fea2`**. It contains **78 `m1` IDs, 75 `definitionAudits` × four outcome slots = 300 slots (269 exercised/Web-only, 27 declared not-applicable, four pending/R30), 120 `comparisons`, 24 `captures` and 3,633 registered raw case pointers**. R12/R13/S09 are the three M1 items with earlier dedicated comparisons rather than a `definitionAudits` row; their still-unmeasured outcome/projection scope is included below. E02 is an integrated journey dependency, not an invented 79th row of this frozen matrix.

This is a **dispatch-coverage inventory**, not a fresh comparison verdict. `N/F/C/K` means normal/failure/cancel/conflict. An owner assigned `NFCK` owns **each** slot, including checking a declared N/A against the native API and its owning transaction; do not manufacture cancel/conflict on a synchronous scalar/read-only renderer. A native counterpart that truly does not exist must be documented as a bounded **non-comparison of a Web extension**, with the source/product-contract reason and Web acceptance retained; it must never be relabelled a native pass or silently waived. The matrix's existing N/A text is evidence to check, not authority to omit a row. `definitionAudits[id].sources`, `.scope`, `.outcomes[outcome].selectors`, and the resolved `definitionSelectors` are the **exact finite case list** for each item below; this audit does not enlarge that list to every possible API/attribute permutation. For R12/R13/S09 use their explicit comparison IDs in the comparison table. Broader ledger scope remains visible in the ledger.

The source-cited native tasks below must use the same synthetic definitions/data/scripts as those selectors (or record a necessary, source-backed platform representation transform), with both installed/pinned provenance and actual Web consumers. Compare meaningful returned values/types/NULL/rounding, event order, model/definition effects and business/control rows. Audit/version/session metadata that only the Web owns stays a Web invariant, not a fictitious Derby column. **Implementing/integrating S01/S30, passing a full gate, or completing a Web audit does not close these original comparisons.** D1/D5/D6/D11/D12/D13/D14/D15/D16 and X1–X4 apply only to their named parts; no blanket policy waiver applies to a whole item.

#### Added finite slices (all are owned; none is an implicit pass)

| Slice / comparison owner | Finite remaining cases, source and completion boundary |
| --- | --- |
| **W10 — O09 + S14: independent system variants** | Execute **all four S14 audit outcomes** through real native `getSystemVariant*`/`setSystemVariant` on a configured synthetic VariantsTable, then compare with `core-normal`, `core-failure`, `core-cancel`, `core-conflict`. Normal: read/set/read value, existing-row counter and insert form. Failure/cancel: make ordinary caller work pending, update the variant, then fail/cancel/rollback caller; record independently durable control value/counter and the ordinary caller tail separately. Conflict: retain a form/Evaluator snapshot, update the variant through the independent API, attempt stale save and retain the winner. Source **Session.java:2095–2174**, especially auto-commit setter2152–2174 and `XFTableOperator.java:671–680`; `docs/session-runtime.md` S14. Web evidence is `packages/storage/src/application-o09-core-outcomes.test.ts` **O09 G01 %s normal definition operations publish exact values and metadata**, **… late failure rolls back completed operations but retains independent numbering**, **… explicit execution cancel discards pending definition state but not numbering**, **… stale Evaluator and variant form offers preserve the winning write** (the failure/cancel bodies also independently assert variants), plus `application-system-variant-recovery.test.ts`. Native short-ID insertion, malformed/missing variants and return fallbacks reached by these fixtures must be recorded, not silently classed as D16 error wording. Native control data/counters are compared; Web journal/audit/exactly-once recovery remains separately asserted. D17 permits these captures now. |
| **W11 — O09 + R12/R29: retained XF200 reread** | Close the exact original-only **`driver-record-1111a-reference.json:/binary/recordLoops/2` and `/pinned/recordLoops/2`**. `application-o09-native-record.test.ts:107` filters out `case==='reread'`; **O09 native record same-owner reread is captured but not substituted with a new Web frame** at144 only asserts native data. `driver-record-1111a-reference.md` leaves both pointers unread. Select the source-equivalent **public retained-frame** action (e.g. documented child-return reread if that is the actual owner route), retain the same frame/VM and field identities, externally change LABEL, then compare initial→reloaded field/reference values, repeated BR/AR/entry-BU trace, variant/old-value state and DB effects. Source **XF200.java:1185–1250,1395–1458,1675–1713**, execute417–421 and call-return reread947–977; preserve the native fixture's injected EDIT admission boundary. If no public retained route exists, report/implement that generic missing route with R12/R29; cancelling and launching another frame is not a comparison. No X2/X3/D16 decision defers this case. |
| **W12 — O09 + S03/S04/S05/S06/S07/S08/S15/S16/S17: scalar, field and session API projections** | Four finite sub-slices, limited to the selectors in the 78-item table: **(a)** field value/old/change, warning/clear and cursor execute/next/reset/CRUD/checkOnly/clear predicates, including the unread `fieldControls` and `clear` payloads; **(b)** instance variant/dynamic script retained identity and failure/cancel; **(c)** the configured six rate/tax/classification signatures with the selector's missing/duplicate/malformed values and original fallback returns; **(d)** leap-day/date offset and invalid format/calendar scalar outcomes. Sources `XFFieldScriptable.java:47–63`, `XFTableEvaluator.java:441–677,982–1032`, `XFTableOperator.java:630–702,1045–1067`, `XF200.java:2101–2145`, `Session.java:1596–1715,1980–2031,2176–2189,2253–2370`. Existing Web selectors are exact input lists, not native oracles. A documented Web throw versus native0/empty fallback is **pending disposition/fix**, not automatically permitted by D16. Scalar cancel/no-write-conflict N/A is checked against source and routed to W03/I05 for the caller/connection outcome. Numbering's already captured overlap/empty-return repair remains W04/ADR0004, not a second implementation. ADR0006/0007 and D4 apply only to the exact text/boxing/negative-zero forms they name. |
| **W13 — O09 + I04/I05/E08/E18/O02/S30: SQL, connection and publication** | Compare the concrete `subdb-*`, `connection-*`, `publication-e18-*`, `publication-o02-*` selector scenarios: main versus read-only secondary reads and failed writes, caller checkpoint/rollback and stale connection rebind; COALESCE/NULLIF/subquery/DATE and configured DEFAULT values/DDL effects; actual query/write failure, interruption/cancel and a competing writer. Source `Session.java:619–702`, `XFTableOperator.java:448–520,649–702`, `XFTableEvaluator.java:769–813,1156–1204`; Derby SQL functions/DEFAULT sources indexed by `docs/tasks/O02.md` and `docs/tasks/S30.md`. A Web SQLite console remains explicitly SQLite; feed equivalent validated M1 expressions to Derby rather than pretending arbitrary SQLite SQL is native Driver SQL. Separate Web revisioned preview/publication/attachment rebind semantics from the native query/DDL/data effects. Check D11/D15 at their agreed use/publication boundary; refuse unsupported context/rare/internal forms visibly per the actual decision, never count refusal as a successful native value. **D2 external server dialects and D10's two designated subDB cases only** remain after M1; managed SQLite snapshot/read/ownership work is not waived. Original D3 dormant metadata must stay inert. W08 integration is a prerequisite, not this comparison's evidence. |
| **W14 — O09 + R05–R31/S22–S24: interactive state/selection/argument contracts** | Three finite batches: **(a)** XF100 single/multi/NULL/ADD/CALL/LINKED and XF200 save/COPY/continuous-add/post-insert/PROMPT_CALL, same maps/values/codes and pending/committed rows; **(b)** six-type nested calls, filter groups/default/history/PROMPT_LIST0/1/2, twenty-tab XF300 calls, disabled controls/function keys and stale/foreign/replayed replies; **(c)** Option/Input/CheckList presented/default/typed/selected/sort/clear/cancel results. Each batch uses exactly the corresponding audit selectors and listed historical raw roots below, not arbitrary existing callers. Sources `driver-argument-contract-reference.json` per-owner method positions; `XF100.java:1218–1480,3082–3284`, `XF200.java:947–977,1568–1772`, `XF300.java:1207–1220,4661–4675`, `Session.java:2191–2251`, `XFUtility.java:2680–2717`, `XFOptionDialog.java:83–142`, `XFInputDialog.java:137–219,281–294`, `XFCheckListDialog.java:127–213,276–334`. Pair native action/lifetime outcomes with the public Web action, not browser-specific HTTP step IDs on Swing; map replay/ownership checks to their explicit Web safety contract without certifying them native. Scope includes the remaining projections of otherwise partly matched comparisons (e.g. record-call VALUE-only, NULL-button shared commit, full header-action Maps/rows). W02 handles ordered event loops, W03 transaction owner endings, W05 the remaining R30 adapter audit and W11 same-owner reread; those tasks do not replace the interactive projections here. **X1** applies only to unavailable native AddRowList/ADD_SELECTED, **D8** only virtual-SQL candidates, **D12/D13/D14** only their designated differences. |
| **W15 — O09 + Editor owners: definition-editing and native-load outcomes** | Use the exact editor audit edits/invalid attempts/abandoned or undone drafts/stale saves: menus, references, scripts/events/Hold, eight function shapes, layout preview, copy/history, scan/replacement/diagnostics and settings/related-design navigation; compare semantic saved native definition and resulting diagnostics/activation, not pixel appearance or HTTP revision numbers. Include **all15 `/cases/0–14`** of `editor-script-syntax-reference.json` with the real checker/runtime-position consumers (W05 for missing adapters), and actual native prompt inputs rather than constants. Sources per-item `definitionAudits.sources`: Editor2682–2690,2867–2910,3115–3120,15850–15869,16927–16990,20897–20993,28171–28180; original `DialogScan` sources indexed by E14. For I02, run edited runtime `.xeaf` through the available native Editor/Driver load path and compare retained IDs/unknown attributes/line-break/script meaning; old Modeler `.xead` confirmation alone remains X2/W16. Native has no Web save-token/preview implementation: source-establish that boundary and retain the Web conflict/immutable-preview acceptance as a non-comparison, not a native pass. Existing approved modern UI differences do not waive definition effects or script success/failure. |
| **W16 — O09 + Modeler/I02: nine design-definition outcomes** | For **M04/M07/M08/M09/M10/M11/M12/M16/M35** selectors, prepare the same domain/table/field/key/relationship/condition/diagram/history/DDL inputs, record before/after semantic definitions, diagnostics, cancellation/Undo and relevant generated SQL; compare domain identity, endpoint/key order/conditions and per-diagram geometry rather than reconstructing old appearance. Sources `definitionAudits[id].sources` (explicit Modeler positions in the table) and `modeler-ddl-reference.md:10109–10718`. **Matching Modeler distribution confirmation is held X2 / after-M1 D17**, including I02 old-Modeler read. Static/pinned-source classification and fixture preparation remain engineering now (W01); do not claim a javap key-toggle observation covers all nine operations. SQLite-target DDL/revision conflicts are explicit Web extensions of the original template/editor contract and require their Web assertions, not an invented native SQLite execution. This slice records the missing native counterpart/material per outcome, not a blanket all-Modeler implementation exemption. |
| **W17 — O09 + S12/S19/S26/S27: identity and external-effect contracts** | Capture/compare precisely the selector inputs for verified legacy login/user attributes/menu use, sandbox chooser copy/rename/delete, immediate program token/stdout/exit/file/URL delivery and HTTP ordered parameters/headers/status/error bodies. Use fresh synthetic temporary files, a fixed harmless child and offline loopback endpoint, **not** user files/network/deployment. Sources `Session.java:511–525,1025–1035,1258–1333,3359–3388,3605–3664,3691–3730`, `XFHttpRequest.java:62–109`. Observe effect bytes/requests/returns and whether caller failure/cancel undoes them; synchronous methods have no fictitious cancel operation. D1 explicitly changes direct authorization/credential migration and revocation, D5 explicitly adds allowlists/default denial: compare the native legacy behavior, separately assert the agreed Web policy and record the intentional difference for each affected outcome. Web stale policy/file-offer tokens have no native HTTP revision analogue; test the agreed safety effect rather than manufacturing native token equality. D5 is **not** an after-M1 waiver. |
| **W18 — O09 + O01/O02/O03/O05/O07/O08/O09/O10: operational/stronger-Web contract reconciliation** | A finite per-selector counterpart audit, not another implementation gate: **(a)** native definition BackupFolder save/reload/failed destination and original transaction recovery/crash baseline versus Web whole-project backup/staging/restore/revision safety; **(b)** the exact binary/list lifecycle workload and original all-row behavior versus D6/D13/D14 bounded Web policy; **(c)** semantic enabled keyboard/settings/alert and two dedicated-app normal/failure/cancel/conflict journeys versus same exported synthetic definitions on the original; **(d)** comparison-producer/manifest verifier normal/failure/cancel/stale input cases. Sources original `Index.html:26–27,60,70` (corrected in `docs/tasks/O03-evidence.md`), `XF200.java:936–972,4066–4089,4330–4383`, `Session.java:3289–3328`, `XF300.java:1579–1733`, plus each operational audit's sources and the explicit M1 G07/G08 contract. Whole-DB/assets/hash-manifest/staged restore, OS runner-tree cleanup and immutable comparison publication are **stronger/new Web mechanisms**, not features native Index39/48 proves; classify their absence of native counterpart with those source/product-contract citations and retain the Web NFCK evidence as such. Do not ask a native executable to produce a Web manifest/lock/revision token. **D9** defers final distribution/license judgment only; **X4** defers attended screen-reader output only; actual Mac execution is after M1 by the plan, not substituted by Windows. Native original application-copy scenarios remain X3; the synthetic dedicated-app comparisons here do not. Every row below gets a disposition record, never a blanket O-item pass. |
| **W19 — O09 + R02: timer/console** | Execute the exact `timer-import`, `timer-failure`, `timer-cancel`, `timer-conflict` scenarios against native XF000 timer/console: tick count/order, Stop/exit, thrown later tick/committed prefix, first-tick cancel and overlapping due attempts. Source **XF000.java:796–824,989–1005,1168–1188**; Web fixture `tests/fixtures/execution.ts` and `application-timer-{lifetime,execution}.test.ts`. Compare observable ticks/returns/data/stop effects, not Swing event identity versus Web due-generation tokens; record serialization/replay guard as a Web invariant if native has no equivalent. Timers entered M1 as R02 dependency; the plan's broader after-M1 service/timer scope is not permission to omit this selected R02 audit. |
| **W20 — O09: finite oracle/projection/provenance closure** | Reconcile **every one of the 120 named comparisons and 3,633 case IDs in this frozen matrix** with the two tables below: use actual fresh reader results, complete-payload equality bridges only, exact installed/pinned versions and qualified provenance. For each missing input/reader/projection either run/register the finite native/Web counterpart owned below, or retain a **named non-comparison/decision reason** without asserting native equality. Recover historical invocation evidence or re-capture required M1 projections under D17; unknown old argv may not be invented. Source `tools/o09-comparison.ts:476–605` payload bridge/reader verdict, `tools/o09-definition-audit.ts` selector admission, `docs/inventory/o09-comparisons.md` provenance rules. Exact generated SQL/temporary absolute paths/font names/metadata are not automatically semantic equality requirements; compare predicate/effect/asset identity through their owning slice, explain raw exclusion, and keep it unread/non-compared if not read. D12/ADR0007 applies only to boxing/type/string-origin differences in the **110+79+8** research cases; classify each actual case, route non-boxing value/NULL/precision differences to W05/W12, do not label all numeric observations waived. D16 does not excuse a missing ordinary result reader. This is 120 finite records/24 finite captures, not “finish all compatibility.” |

#### All 78 M1 items → outcome/projection slice

Every row owns N/F/C/K (even where the current row has no native `comparisons`), unless a more precise slot assignment is shown. The **exact selector keys** remain in the frozen `definitionAudits[id]`; descriptions below identify what those named cases actually do. For the 27 declared N/A slots, the indicated owner must verify the source reason and cross-link the caller/data owner; N/A is not an original pass. All rows also use W20 for provenance/reader registration. Existing matched slices are reused, not run merely to increase counts. The table assigns only residual native comparison/disposition work and does not reopen an already accepted implementation status.

| M1 item | Outcome/projection owner | Finite selector scenario / source or recorded limit |
| --- | --- | --- |
| S02 | W02, W03, W12 — NFCK | `core-*`: BC/AC/BU/AU and Session effects; other events via W02, caller failure/cancel/conflict via W03; XFTableEvaluator511–633. |
| S09 | W03 — NFCK | Existing `auto-number`, `selection-close`, `dedicated-update/insert`, native owner/XF000 outcomes plus still-unmeasured transaction projections; Session3289–3328. |
| O09 | W18, W20 — NFCK | `producer-normal/failure/cancel/conflict`; source-native data operation versus stronger Web report publication/runner lifecycle, not a native report format. |
| O10 | W18 — NFCK; D9 only final license/distribution decision | `distribution-verifier`: exact definition payload, missing attribution, stale artifact; cancel is a synchronous-read N/A to confirm, not deployment. |
| S03 | W12 — NFCK | `core-*` live value/oldValue/changed; XFFieldScriptable47–51, Evaluator982–1032; D12 only numeric provenance. |
| S04 | W12 — NFC; K source N/A checked there | `core-*` warning/clear/enabled/editable; local presentation has no competing write, record conflict belongs to S03/S08. |
| S05 | W12, W14 — NFC; K source N/A checked there | `core-*`, `dynamic-state`: instance variants and same-VM dynamic script/cancel; XF2002101–2145. |
| S06 | W12, W13 — NFC; K read-cursor N/A checked via I05 | `core-*` Operator execute/next/reset; no optimistic cursor write; XFTableOperator630–700,1045–1067. |
| S07 | W12, W13 — NFC; K SQL/connection failure boundary | `core-*` Operator writes/caller rollback; authored raw SQL is not an optimistic loaded-row API. |
| S08 | W12, W03, W04 — NFCK | `core-*` CRUD/CHECK/counter conflicts; captured traces/rows limited, native return repairs W04 and unread clear/field projections W12. |
| S14 | **W10 — NFCK** | `core-normal/failure/cancel/conflict`: independent variant value/counter durability and held stale form; **no current original capture/reader**. |
| S15 | W12 — NF; C/K scalar/read-only N/A checked there | `core-normal`, `rate-failure`, `tax-code-failure`; all6 rate/tax/code signatures, malformed fallback returns; Session2176–2189,2253–2370. |
| S16 | W04, W12, W03 — NFCK | `core-*`, `number-race`; reuse native sequential/reset/overlap; ADR0004 overlap difference, remaining native failure/cancel/control-value projections explicit. |
| S17 | W12 — NF; C/K scalar N/A checked there | `core-normal`, `date-failure`: leap-day/date/calendar/format; Session1596–1715. |
| S19 | W17 — NFCK | `files-normal/failure/cancel/conflict`: actual file/chooser effects and ownership; Session1258–1333,3691–3730; D5 policy boundary. |
| I04 | W13 — NFCK | `subdb-normal/failure/cancel`, `connection-conflict`; only external server/D10-designated cases after M1, not the managed read-only snapshot. |
| I05 | W13, W18 — NFCK | `connection-lifetime/failure/conflict`, cancellation/rollback/commit-failure/rebind; Session619–702; external servers after-M1 D2. |
| R05 | W02, W03, W14 — NFCK | `list-normal/read-failure/cancel/conflict`: initial/next-block actual owner reads, ordinary terminal99 versus authored parent guard. |
| R06 | W14, W04 — NFCK | `list-*`, `single-normal/failure`: KEYS/COLUMNS, exception versus returned99 and stale offer; XF1001218–1480. |
| R07 | W14 — NFCK | `list-*`, `multiple-failure`: ordered RETURN_ROWS/code10, explicit NULL, NULL button and stale reply; XF1001425–1474. |
| R08 | W14 — NFCK | `actions-normal-cancel/failure/conflict`: ADD/CALL/LINKED draft/committed child/requery/checks. |
| R12 | W11, W14, W03 — NFCK | `buttons`, `record-save`, `dedicated-update/insert`, native read/check/update; **same-owner reread** not another launch. |
| R13 | W14, W03 — NFCK | `post-insert-code`, `dedicated-insert`: continuous add, afterInsert normal/99/exception/cancel and committed prefix. |
| R14 | W14, W12 — NFC; K presentation N/A checked there | `record-controls/import`, `core-cancel`: tab membership/controls/typed correction; data-save conflicts cross-link R12. |
| R18 | W14, W02, W03 — NFCK | `header-calls/import/failure`: twenty-tab links/row calls, exact parent page/Map/draft return and child99/exception. |
| R25 | W14, W13 — NF; C/K predicate N/A checked there | `query-groups`, `filter-failure`: physical/computed OR and numeric filter recovery, not a native fallback pass. |
| R26 | W14, W17 — NFCK | `history-import/failure/retained`: defaults/user attributes/autonomous history/competing preferences; Session2191–2251, D1 identity boundary. |
| R27 | W14, W13 — NFCK | `prompt-list-retained`: modes0/1/2 and trusted candidates; virtual-SQL after-M1 D8, external sources D2 only. |
| R28 | W14 — NFCK | `prompt-retained/protected`: composite protected destination, exact decimal/VM state, child cancel and stale requery; native prompt raw root included below. |
| R29 | W14, W03, W04 — NFCK | `call-record/failure/cancel`, `list-normal`: nested shared lifetime, checkpoint and idempotent return; unavailable X1 exchange only after M1. |
| R30 | W05, W14, W20 — NFCK pending audit and comparison | No exercised audit yet; Map/argument/type outcomes after S01; existing native Map subsets do not cover all reserved-key/live-view/transfer results. |
| R31 | W14, W18 — NFCK | `keyboard-defined-controls`, `header-original/retained-controls`: enabled keys/disabled tabs/busy/modal; native action semantics, not DOM event equality. |
| S22 | W14 — NFCK | `option-normal-cancel/guards`: actual option/default/cancel-1 and request ownership; XFOptionDialog83–142. |
| S23 | W14, W17 — NFCK | `input-normal-cancel/guards`: typed/default/protected values/cancel-1; external-PC-file authority only D5/S26, not waived. |
| S24 | W14 — NFCK | `checklist-normal/failure/conflict`: full presented/selected/sort/clear/cancel and parent rollback; pinned-version row-count difference retained. |
| S12 | W17 — NFCK, D1 intentional policy parts explicit | `identity-legacy-login/attributes/invalid/revoke/resume-conflict`; native credential/login projection versus agreed stronger Web authorization. |
| S26 | W17 — NFK; C synchronous N/A checked there | `host-program/files/policy-conflict`; immediate granted effects/returns, no fictitious undo; D5 allowlist is not after M1. |
| S27 | W17 — NFK; C synchronous N/A checked there | `http-normal/form/failure/revoked`; offline actual requests/headers/redirect policy and return values; D5 boundary. |
| R02 | W19 — NFCK | `timer-import/failure/cancel/conflict`; actual tick/Stop/cancel/commit and overlapping due attempts. |
| I02 | W15, W16 — NF; C/K pure-converter N/A checked there | `export-normal/failure`; runtime native Editor/Driver load selectable; old Modeler `.xead` confirmation held X2/D17. |
| R09 | W02, W14, W03 — NFCK | `batch-navigation/read-failure/child-cancel`: selected set/PREV/reentry, actual failure/exit/caller work; SubList766–799,1580–1620. |
| R10 | W02, W03, W14 — NFCK | `batch-check-retry/cancel/write-conflict`: all-row diagnostic/correction, key/counter race and CHECK caller checkpoint after FIX-1112a. |
| R11 | W02, W06, W14, W04 — NFCK | `group-followup/failure/boundary`: child waits/normal cancel, BC/reference/key errors and changed reply; native batch write branch only partly covers these variants. |
| R17 | W02, W14 — NFCK | `header-calls/import/read-failure`: tabs/query/child restoration and error/ownership; D12 numeric key and D13/D14 pagination differences narrow. |
| R20 | W02, W03, W14 — NFCK | `aggregate-mixed/failure/race`: mixed create/update/delete/CHECK, late-row child checkpoint, collection race/reload. |
| R21 | W14 — NFCK; X1 only native AddRowList/ADD_SELECTED | `addition-normal/failure/conflict-cancel`: native available CALL_TO_ADD/type/key/parent mapping and Web candidates; do not claim unavailable native list exchange. |
| R22 | W02, W03, W14 — NFCK | `aggregate-number/number-failure/delete/delete-conflict`: pre-BC detail numbers, header-AS/delete order and destructive race; XF3101919–1942,2161–2225. |
| E05 | W15 — NFCK | `editor-E05`: menu labels/slots/calls; Editor2682–2690,28171–28180. |
| E08 | W15, W13 — NFCK | `editor-E08`: ordered aliases/key mapping/conditions; Editor16927–16960; external DB after-M1 D2 only. |
| E09 | W15, W05 — NFCK | `editor-E09`: text/name/history plus all15 native syntax cases; Editor850–868,16965–16990. |
| E10 | W15, W02 — NFCK | `editor-E10`: order/EventP/EventR/Hold effect after save; Editor16965–16990,20897–20993. |
| E11 | W15, W14, W07 — NFCK | `editor-E11`: eight function shapes/fields/details/phrases; native definitions plus runtime meaning, not every untested attribute. |
| E12 | W15 — NF; C/K immutable-projection N/A checked there | `layout-normal/native/failure`: layout/tabs/keys and invalid settings; no pixel-equality demand. |
| E13 | W15 — NFCK | `editor-E13`: bulk node edit/copy/undo/redo and save effects; native semantic identity, Web save-token extension separated. |
| E14 | W15, W05 — NFK; C immutable-plan N/A checked there | `scan-plan`: literal replacement/provenance/stale plan; original scan inputs/outputs, syntax timing only D16 category2. |
| E15 | W15 — NF; C/K read-only-inspection N/A checked there | `diagnostics-normal/failure`: missing targets/dynamic usage/malformed retained source; no write-owned conflict. |
| E22 | W15, W18 — NFCK | `editor-launch-panels`: settings, abandoned draft/stale related target; Editor2867–2910; Web navigation not native Java process execution. |
| E18 | W13 — NFCK | `publication-e18-*`: actual SQL reader/duplicate rollback/start-abort/reap/winner; raw SQLite console not a Derby dialect claim. |
| M04 | W16 — NFCK; X2/D17 original-release confirmation | `modeler-M04`: domain size/SQL type propagation; Modeler27862–27885. |
| M07 | W16 — NFCK; X2/D17 original-release confirmation | `modeler-M07`: table metadata/classification lifecycle; Modeler28423–28488. |
| M08 | W16 — NFCK; X2/D17 original-release confirmation | `modeler-M08`: field name/order/lifecycle; Modeler8747–8767. |
| M09 | W16 — NFCK; X2/D17 original-release confirmation | `modeler-M09`: secondary-key creation/composition; Modeler20535–20554. |
| M10 | W16 — NFCK; X2/D17 original-release confirmation | `modeler-M10`: PK/PK→PK/FK endpoints/type; Modeler25900–25920. |
| M11 | W16 — NFCK; X2/D17 original-release confirmation | `modeler-M11`: two-sided conditions/diagnostics; Modeler28652–28676. |
| M12 | W16 — NFCK; X2/D17 original-release confirmation | `modeler-M12`: diagram-local node movement; Modeler18666–18693. |
| M16 | W16 — NFCK; X2/D17 original-release confirmation | `modeler-M16`: undo/redo/exact persisted definition; Modeler8560–8572. |
| M35 | W16 — NF; C/K pure-generator N/A checked there | `modeler-ddl`: SQL and diagnostics; Modeler10388,10485–10486,10591. Native-release confirmation X2/D17, SQLite target is Web extension. |
| R15 | W07, W03 — NFC; K immutable-output N/A checked there | `pdf-graphics-outcomes`: actual read/output/return/cancel/atomic failure; captured private renderer alone does not measure execution close. |
| R16 | W07 — NFC; K immutable-output N/A checked there | `pdf-graphics-outcomes`: image omission versus fatal non-image, shapes/barcodes/resource/page effects. |
| R32 | W07, W14 — NFCK | `xlsx-normal/failure/cancel/conflict`: offered/unsaved record/list cells, order/format and retained owner; not only numeric E2/E3. |
| I07 | W07, W17 — NFCK | `assets-portable-report/report-failure/stale`, `pdf-graphics-outcomes`: font/image/attachment path resolution/bytes/failure; distinguish modern portable-store revisions from native filesystem. |
| I08 | W07, W12 — NF; C/K stateless-format N/A checked there | `format-dates/numbers`, `pdf-graphics-outcomes`: all16 date,6 numeric,6 barcode formats including error/NULL; XFUtility1398–1677,1892–1938. |
| O02 | W13, W18 — NFCK | `publication-o02-*`: DEFAULT/schema/data effects and preview/refusal/stale application; D11/D15 policy, external D2 only after M1. |
| O03 | W18 — NFCK | `backup-normal/failure/publication`: original definition-backup baseline versus explicit stronger Web whole-project contract; native Index60/70, not39/48. |
| O05 | W18, W03 — NFCK | `concurrent-normal-cancel/crash/stale`: native committed/pending/counter effects versus Web recovery/version safety. |
| O07 | W18 — NFCK; D6/D13/D14 narrow policies | `capacity-binary/release/dispose-failure/cancel/publication`: bounded workload/retirement/ownership; no native resource-limit equivalence inferred. D14 is decided, despite stale matrix wording. |
| O01 | W08, W18, W15 — NFCK | `list-normal/cancel/conflict`, `pdf-graphics-outcomes`, `editor-E11`; same exported dedicated definitions, not original application X3. |
| O08 | W18, W14 — NFCK; attended AT only X4 | `editor-launch-panels`, `keyboard-defined-controls`: semantic keyboard/labels/alerts/target safety, modern UI not pixel copying. |

#### Every comparison ID → residual-projection owner (120/120)

The table includes even partially matched IDs: **a matched declared projection is reused, not reset to missing**, while its omitted values/lifetime/outcomes go to the named finite owner. `*` below is a prefix expansion over **this frozen 120-ID set only**, with the exact expansion count shown; no future comparison is silently admitted. Every ID belongs to exactly one row; W20 additionally checks fresh reader/provenance for all rows. A reader missing at execution time is W20 plus that row's owner, not a fresh native behavioral difference.

| Exact comparison ID(s) / finite prefix | IDs | Owner of residual original projection/outcomes |
| --- | --- | --- |
| `numbering`, `number-edges`, `negative-number-diff`, `auto-number` | 4 | W12/W03; known empty-return repair W04, overlap ADR0004 not native match. |
| `evaluator`, `evaluator-delete-diff`, `evaluator-field`, `evaluator-clear` | 4 | W12/W02/W03; per-step values/field/control/clear predicates, native delete-CHECK inversion recorded separately. |
| `choices`, `field-source` | 2 | W12: distribution-versus-pin field list/changed/clear and descriptions, not only the fixed-source subset. |
| `buttons`, `record-save`, `post-insert-code`, `record-call` | 4 | W14/W03: OUTPUT/first-fetch, full map/row/event/pending effects beyond code or VALUE-only; ADR0005 first-init difference only where specified. |
| `checklist`, `column-values`, `column-selection`, `multi-row` | 4 | W14/W12: pinned CheckList difference and physical DECIMAL/DOUBLE/NULL values, not an injected-string/hand-constant oracle. |
| `routes`, `null-return`, `selection-close` | 3 | W14/W03/W04: complete maps, shared commit/cancel/exception/RETURN_TO and non00 initial codes. |
| `header-controls`, `header-mutation`, `header-row-mode` | 3 | W14/W02: full tab/action/row exchange and DB effects beyond enabled/selected map keys/INSTANCE_MODE. |
| `dedicated-update`, `dedicated-insert` | 2 | W14/W03: unmeasured fields/events/failure/cancel/conflict; existing captured LABEL/ID/pending rows are reused. |
| `1111a-evaluator-references`, `1111a-evaluator-delete-diff`, `1111a-evaluator-outcomes`, `1111a-evaluator-return-diff`, `1111a-evaluator-conflict-diff` | 5 | W02/W12/W03; return/count alarms W04; preserve explicit CHECK policy difference. |
| `1111a-xf000-transactions`, `1111a-xf000-error-diff` | 2 | W03/W04: root/actual handler/caller continuation, not another code-only assertion. |
| `1111a2-owner-*` | 30 | W03/W04: all five owners × six endings; actual script checkpoint/exception path beyond manually called close. |
| `1111a2-record-*` | 10 | W02/W11/W14: native DELETE/AD, binding/SQL/admission/retained reread not covered by phase-only injections. |
| `1111a2-summary-*` | 4 | W02/W14: actual header/field/tab/reentry beyond zero/two-row injected detail loop. |
| `1111a2-number-*` | 4 | W12/W04: existing captured serial/reset reused, controlled overlap ADR0004, missing ID native return repaired only after integration. |
| `1111a3-output-*` | 12 | W07: field formatter/fetch/event/lifetime/image/style/type/order omissions beyond the declared delivered-file projections. |
| `1111a3-groups-*` | 5 | W02/W06/W14: group-key captures versus actual CHECK/writes/cancel/admission/successor; >15-digit key refusal is D16(a) category1, not success. |
| `1111a-font-*` | 7 | W07: input identity reused, three-glyph/style scope stays narrow; required font/resource/wrap cases still pending. |
| `1111a-batch-*` | 8 | W02/W06/W14/W04: branch/transport/empty admission/typed failure/normal child cancel beyond matching normal batch scripts. |
| `1111a-record-*` | 4 | W11/W14/W02: same-owner lifetime/other controls/delete; read-only internal wire encoding excluded only by finding14 disposition. |
| `out-1111a-pdf-text-and-pages`, `out-1111a-excel-numeric`, `out-1111a-image-boundary` | 3 | W07: exact matched pages/E2/boundaries reused; no admission/transaction/all-output-owner inference. |

#### Every raw unread/original-only projection → slice

A deterministic structural inventory used the **same complete-case payload bridge key as `tools/o09-comparison.ts`**: root name (`pointer.split('/')[2]`) plus SHA256 of the whole captured JSON case payload. **971 of 3,633 registered pointers have no linked expected-value reader after that bridge**, before considering runtime reader/provenance failure. This is not a new runtime verdict: some unlinked cases may have tests outside the catalog; W20 must inspect/register real assertions rather than call them unimplemented. Repeated cumulative payloads remain separate raw observations, not 971 distinct behaviors. Fresh-source provenance and runtime selector completeness remain additional requirements for the other 2,662 pointers.

The following **disjoint root/file rules cover all971**. They apply to every `caseIds` entry without a bridge reader in each named root across the frozen24 captures; listed index sets make the finite boundaries explicit. No original-only path is left to a generic final gate.

| Unlinked raw root/case set (both sides where present, across cumulative captures) | Raw pointers | Owner / exact missing projection or disposition |
| --- | --- | --- |
| `clear/sqlAfterClear` | 24 | W12/W13/W20: compare retained predicate/query meaning and resulting rows after clear, not native-versus-SQLite physical SQL spelling; document a justified raw SQL-text exclusion, never fake textual equality. |
| `fieldControls/field`, `fieldControls/cleared` | 30 | W12: dynamic-list/changed/cleared distribution-versus-pin values; current fixed-source-only projection is insufficient. |
| `xf200Buttons/21–27` | 42 | W14/W07: omitted button/OUTPUT/initialization results, retain ADR0005's exact first-fetch difference only. |
| `xf200Actions/3` | 18 | W14/W03: remaining update action outcome/row/event/caller effects, not only save code. |
| `xf200InsertActions/3–4` | 36 | W14/W03: post-insert continuation/successor outcomes beyond after-failure-code. |
| `xf200Prompts/0–3` | 72 | W14: identical native injected prompt inputs versus actual Web exchange; reading originals and separately asserting constants is not comparison. |
| `xf200RuleCalls/1–3` | 54 | W14/W03/W04: cancelled/committed/error child return/state/checkpoint effects beyond first VALUE. |
| `xf100ColumnValues/34–41` | 96 | W12/W14: missing DOUBLE/DECIMAL reply/value/type cases; only approved ADR0006/0007 text/boxing differences, not NULL/precision loss. |
| `xf100NullReturns/1,2,4,5` | 40 | W14/W03: non00 initial code/NULL button maps and shared transaction effects. |
| `xf100SingleSelectionExits/1,2,4,5,7,8,10,11` | 64 | W14/W03: remaining child/selection/close data effects with the actual caller. |
| `xf100MultiRows/3–4` | 28 | W14: remaining RETURN_ROWS selection/close/maps; no fake DB-column equality from string-injected native rows. |
| `pinned/checkLists/0–6` not identical to distribution payload | 56 | W14/W20: compare both original versions, record the row-count contract/version difference rather than reuse a nonidentical binary payload. |
| `xf300Actions` remaining indices: header-reference0–23; header-execution0–19,23–26 | 96 | W14/W03/W02: full action/caller refresh/return/database trace, not only CHILD_CHANGED/REMOVE_ME keys. |
| `xf300RowActions/4–19` | 32 | W14/W03: full KEYS/COLUMNS/RETURN_ROWS/99 maps and transaction consequences. |
| `driver-header-tabs-reference.json:/xf300TabReads/cases/0–54` | 55 | W02/W14/W20: real Web counterpart for all55 finite tab observations, not a verifier test comparing probe structure. |
| `editor-script-syntax-reference.json:/cases/0–14` | 15 | W15/W05/W20: actual checker/lowering/runtime-position results; D16 category2 permits timing/text details only. |
| `number-provenance-reference.json:/native/cases/0–109`; `number-shadow-oracle.json:/native/cases/0–78`; `xf300-key-boxing-blocker.json:/selectedCases/{binary,pinned}/0–3` | 197 | W20/W05/W12: classify each case against **D12(c)/ADR0007** (and D4/ADR0006 where actually applicable); shadow experiment is not shipped implementation. Keep non-boxing arithmetic/type/NULL/value cases selectable; do not turn a numeric-research inventory self-test into compatibility. |
| `driver-outputs-1111a-reference.json:/binary/imageInput/file`, `/pinned/imageInput/file`; `report-boundary-1111a-reference.json:/binary/imageInput/{file,sha256,bytes}`, `/pinned/imageInput/{file,sha256,bytes}` | 8 | W07/W20: same logical input bytes/asset identity versus unportable temporary paths; actual boundary test reads bytes but registry does not link these roots. Register the genuine hash/size assertions or record path-only non-comparison explicitly. |
| `driver-outputs-1111a-reference.json:/{binary,pinned}/businessRowsAfter` | 2 | W07/W03: method-only empty table is not a full report transaction; add actual owner/caller DB-effect comparison or retain precisely bounded original-only observation. |
| `driver-fonts-1111a-reference.json:/{binary,pinned}/fontInput/file` | 2 | W07/W20: temporary filename versus registered font's hash/bytes/use, no host-path equality claim. |
| `driver-batch-1111a-reference.json:/{binary,pinned}/batchWrites/8` | 2 | **W06**: native dispatcher/HeadlessException guard still has no measured Web terminal-failure counterpart. |
| `driver-record-1111a-reference.json:/{binary,pinned}/recordLoops/2` | 2 | **W11**: original-only same-owner reread; no cancel/reopen substitution or D16 waiver. |

For repeatability, per-capture **raw-pointer count / no-bridge-reader count** is recorded for all24 inputs. Zero means “a reader is structurally linked”, **not** “fresh runtime/provenance passes” or whole-feature completion. File names below resolve under `docs/inventory/`.

| Capture file | Raw | No bridge reader |
| --- | --- | --- |
| `driver-button-reference.json` | 406 | 90 |
| `driver-checklist-reference.json` | 142 | 32 |
| `driver-column-value-reference.json` | 280 | 52 |
| `driver-db-reference.json` | 76 | 2 |
| `driver-field-reference.json` | 92 | 5 |
| `driver-header-execution-reference.json` | 590 | 170 |
| `driver-header-reference.json` | 544 | 138 |
| `driver-header-tabs-reference.json` | 55 | 55 |
| `driver-multi-row-reference.json` | 154 | 36 |
| `driver-record-reference.json` | 128 | 25 |
| `driver-return-routing-reference.json` | 312 | 60 |
| `driver-selection-exit-reference.json` | 336 | 76 |
| `editor-script-syntax-reference.json` | 15 | 15 |
| `number-provenance-reference.json` | 110 | 110 |
| `number-shadow-oracle.json` | 79 | 79 |
| `xf300-key-boxing-blocker.json` | 8 | 8 |
| `driver-core-1111a-reference.json` | 112 | 2 |
| `driver-owners-1111a-reference.json` | 96 | 0 |
| `driver-outputs-1111a-reference.json` | 28 | 4 |
| `driver-groups-1111a-reference.json` | 10 | 0 |
| `driver-fonts-1111a-reference.json` | 18 | 2 |
| `driver-batch-1111a-reference.json` | 18 | 2 |
| `driver-record-1111a-reference.json` | 10 | 2 |
| `report-boundary-1111a-reference.json` | 14 | 6 |
| **Total** | **3,633** | **971** |

The **eight explicit `nonComparisons` records are also assigned**, not lost behind their label:

| Record's exact case/file identity | Disposition owner |
| --- | --- |
| `O09-1111A-14 optional reference internal encoding is outside comparison authored/imported %s` (`application-o09-native-record.test.ts`) | Finding14's recorded FIX-1112a coordinator disposition excludes only raw component encoding; public script/data/events remain compared. W11/W14 must preserve that boundary, not expand it to reread/NULL behavior. |
| `O09-1111A-06 ${route} rollback BR rule reaches its next statement` (`application-o09-native-owners.test.ts`) | W04 repair/integration; W03/W20 for an actual native BR API observation if needed. Native close called rollback outside BR, so it never captured a BR marker result. |
| `O09 native record same-owner reread is captured but not substituted with a new Web frame` | **W11**, pending, not waived. |
| `O09 native batch child returns and modal dispatcher refusal remain distinct captured boundaries` | **W06**, pending terminal transport comparison, not native99. |
| `KEYS echoes parameters; physical NULL columns clear mapped text and selection commits survive parent cancellation` (`application-record-prompt.test.ts`) | W14: compare actual Web outputs with the exact native prompt maps; original constants alone are not a reader. |
| `the tabs gate accepts 55 equal cases while comparing prior sections by structure only` (`driver-tabs-verifier.test.ts`) | W02/W14/W20: all55 Web/native tab projections, not verifier-self-test evidence. |
| `the pinned inventory accepts exactly the 110 observations and 39 fixed assertions` (`number-provenance-verifier.test.ts`) | W20 casewise D12/ADR0007 classification; non-boxing cases W05/W12, no generic numeric waiver. |
| `the native reference retains exact input hashes, 79 IDs and 28 independent fixed assertions` (`number-shadow-experiment.test.ts`) | W20/D12: unshipped shadow subset is not implementation evidence; ordinary non-boxing semantics remain W05/W12. |

The three `nonCaptureDocuments` are accounted for as well: `r17-tabs-verification.json` is an integration record (**W20**, actual raw tabs owned W02/W14); `driver-argument-contract-reference.json` is static source contract (**W05/W14/W20**, not measured outcomes); `modeler-key-reference.json` is static help/javap (**W01/W16**, X2/D17 release-confirmation limit). The original unmodified application copy remains **X3**, not a blanket hold on any of the synthetic cases above.

**Closure rule for this correction:** G08.2 stays `in_progress`. A slice completes only when each assigned outcome/pointer/projection has actual qualified native/Web evidence, a precisely documented contract non-comparison for a genuinely new Web mechanism, or the specific recorded decision/held material cited above. No gate, 74/75 Web-audit total, or newly filled dispatch table can make those outcomes original comparisons. G00.4's accepted `verified` proposal and all other status proposals/ledger/progress files are unchanged.

**Correction verification:** `.scratch/m1-refresh-review-crosswalk.json` records the frozen matrix hash, exact78-item coverage (no missing/duplicate IDs), all300 audit slots' owning item, disjoint120-ID comparison-prefix expansion, all24 per-capture raw/unlinked counts and the22 disjoint raw-root rules checked against each of the971 unlinked pointers (zero pointers without an owner). These are ownership/structural checks, not behavioral passes. Fresh `npx --no-install vp test run packages/model/src/o09-comparison.test.ts --maxWorkers=1 --reporter=json --outputFile=.scratch/m1-refresh-review-guard.json` passes57/57 with no failed/pending cases. `npx --no-install vp check` ran once for this correction: exit0, zero errors/six unchanged warnings. Earlier audit content before the Refresh heading and all13 proposed status values were checked unchanged; only this document differs, and `git diff --check` passes. No native run, product/test change, gate, delegation, download/install, live operation or ledger/progress edit was performed.

### Refresh self-check scope

| Changed path | Direct consumer/risk | Verification |
| --- | --- | --- |
| `docs/milestones/m1-criteria-audit.md` (Refresh section only; pre-refresh history retained) | Human dispatch/status proposal; stale reports or Web-only assertions mistaken for original evidence; accidental ledger/status changes | Read main code/fixtures/native artifacts' provenance and current source-audit records; inspect RTF/S30/S01 separately by `git show`; check exact cited paths/declarations, thirteen criterion rows and preservation of the previous content. No production/test/browser behavior changed. |

Fresh documentation self-checks: `npx --no-install vp test run packages/model/src/o09-comparison.test.ts --maxWorkers=1 --reporter=json --outputFile=.scratch/m1-refresh-o09-reader.json` **57/57 pass**, zero failed/pending. `npx --no-install vp check` ran once: exit0, zero errors/six existing unrelated warnings. Reader search found no test reading this audit by path; the conservative adjacent comparison/progress guard above was checked anyway. Append-only byte-prefix preservation, all thirteen section/status rows, literal repository paths (branch-only paths checked in their named Git refs), unchanged ledger/progress and `git diff --check` were checked separately. These are self-checks, not integration evidence. No gate, native execution, build/browser run, download/install, recursive delegation, deployment, remote push or ledger/progress edit belongs to this refresh.

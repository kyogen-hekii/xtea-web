# R25: filter operands, grouping and reflection

## Source and version boundary

Read-only evidence is the pinned Driver 1.3.34 source at commit
`6c077773b74c6d7dbcc253835cf8d347e4ffb1ef`:

- `XF100.java:3005–3173`, `XF300.java:5527–5695`: REFLECT wins; default operand
  switches apply in fixed order GE, GT, LE, LT, SCAN, GENERIC, not XML token order.
  NE is also exposed by the native operand menu/action (`XF100:3093–3100`).
- `XF100:1550–1573,5680–5703,5750–5771`, `XF300:3941–3962,8318–8343`:
  only specified filters participate. SQL and evaluated filters form **separate**
  active sequences: adjacent same-source/operand conditions on each path are OR,
  groups are AND. Neither a blank condition nor a specified condition on the other
  path splits that path's sequence. Primary SQL and evaluated refer/virtual
  predicates retain fixed/parent conditions. XF300's ordinary SQL loop has the
  same path separation at `8405–8424`.
- `XF100:3676–3867,4284–4412`, `XF300:6519–6710`: typed comparisons, quoted
  empty string, case-insensitive text scan/prefix, and evaluated trimmed text/null.
  Native physical equality retains database case sensitivity; evaluated text equality
  folds case. Physical SCAN/GENERIC preserve native SQL LIKE `%`/`_` patterns;
  evaluated columns use native literal String.contains/startsWith semantics.
  Explicit empty BOOLEAN codes remain distinct from unspecified input.
- `XFUtility.java:2131–2359`: timestamp segments use lower bounds for GE/LT and
  upper bounds for GT/LE. Compact fixed-width keys preserve those results on valid
  stored timestamps, accept normalized separators, and retain fractional precision.
- `XF100:1027–1083,3682–3717`, `XF300:1577–1643,6523–6557`: REFLECT assigns
  column values at selection stages, not SQL. It runs after primary BR(), after
  reference AR(alias), and after terminal AR(). Therefore terminal rules see the
  reflected value, and a terminal assignment to that column is reflected again.
  Comparisons and REFLECT execute in definition order at each selection stage;
  a comparison before REFLECT reads the pre-reflection value, not the final overlay.
  Final reflection is a guest column setter too, so display and reply values agree.
  Web applies this semantic consistently to physical columns too; the pinned XF100
  and XF110 primary-physical fast paths return true before their REFLECT branches,
  unlike XF300. This source asymmetry is explicit, not an application-specific workaround.
- `XF110.java:2661–2674,2837,1378–1400,5341–5370,5416–5445`: the same
  operand/group contract, independently scanned SQL and evaluated sequences.
  `3334–3374,3418–3505,3912–3940,4116–4199` supplies typed validation,
  reflection and specified-value checks. `954–1017` initializes each selection row,
  reads the primary row, runs AR BR(), selects/reflects, then reference AR stages,
  terminal AR() and final selection/reflection. Blank reflection is unspecified;
  changing or clearing filter inputs must not retain a prior row's reflected value.
- `XeadDriver/src/xeadDriver/XF110_SubList.java:1247–1280,1104–1153,6561–6622`:
  NEXT initializes checked rows and rereads physical DB values, snapshots old values,
  runs BU BR(), fetches references with AR (including AR BR() and AR()), and runs
  BU AR(). **Selection REFLECT values are not copied/reapplied to edit rows**.
  PREV preserves the selection screen's own filter values/offers, not edit-read reflection.

Help owners are `driver/help/Function100.HTML:77–105` and
`Function300.HTML:94–129`, indexed in `docs/inventory/manual-coverage.json` and
`docs/xtea-help-source-index.json`. Their original Shift-JIS HTML bodies and decoded
`.utf8.txt` companions are now available in the read-only source cache (1020b2).
Both describe EQ, SCAN, GENERIC, numeric inequalities, virtual REFLECT, and consecutive
same-field/same-operand OR groups joined by AND. Neither documents IGNORE_IF_ZERO.
The source additionally establishes typed temporal comparisons and NE. The earlier
missing-help statement was accurate for batch 3's snapshot, not this resumption.

### IGNORE_IF_ZERO: deliberately not inferred from the token

Every inspected check in the pinned filter classes is commented out, including
`XF100:4418–4420,4447–4449,4491–4493,4519–4521` and
`XF300:6293–6295,6317–6319,6363–6365,6428–6430`, and
`XF110:3936,4001,4060,4084,4128,4156`.
The active SQL and specified-value paths do not omit numeric zero. The implemented
pinned behavior accepts/preserves IGNORE_IF_ZERO but **zero remains a specified
comparison value**; blank/null omit the condition. Negative/nonzero values compare
normally. No zero-skipping semantics were invented.

The recovered Function100/Function300 help bodies do not mention IGNORE_IF_ZERO
(or a zero-skipping option), so they supply no conflicting zero semantics to implement.
The pinned source contract and zero/blank distinction remain implemented and tested.
Driver 1.3.36 executable behavior and original Windows/Mac comparison remain
**unverified** compatibility evidence, not implementation blockers; absence of a help
token is not proof of behavior in every release. Do not claim full distribution
compatibility without that comparison. Originals and distribution files were not modified.

## Numbered task-to-test mapping

| R25 criterion | Implementation and exact evidence |
| --- | --- |
| 1 | `application-query.ts`, shared `filter-operands.ts` / `filter-time.ts` and SQLite adapter. `application-filter-groups.test.ts`: “active consecutive OR skips blank filters…” (renamed IDs, fixed predicate, refer AND, totals and two pages); “SQL and evaluated OR sequences stay independent…” (specified physical/refer interleaving in both directions, fixed predicates, parent constraints, totals, three list pages and two detail pages); parameterized “typed numeric comparison…” (all six operators, physical/virtual); “temporal normalized operands…” (date, timestamp prefix, string prefix/scan, null/quoted-empty, validation). Existing `application-query.test.ts` retains exact decimal, refer/virtual order, parent pagination and source-block tests. |
| 2 | `listRecordSteps` runs compiled ordered comparison/reflection steps at native selection stages and final rows; `RuleExecution.applyFilterReflection` synchronizes host and guest fields without resetting row state. “REFLECT ordering is after primary BR()…” asserts exact primary/refer/terminal trace, reapplication, no history/data changes; “REFLECT can target a physical column…” asserts display-only physical reflection. Browser spec asserts the same trace. |
| 3 | “IGNORE_IF_ZERO follows pinned source…” covers zero, signed zero, blank, null, negative and positive values. Source/version ambiguity and missing comparison evidence are described above; they do not block the implemented pinned-source behavior. |
| 4 | Common `compileQuery` / `listRecordSteps` is used by ordinary XF100 lists, retained XF100 selection frames, ordinary XF300 detail tabs, retained XF300 tabs, and existing XF310 aggregate detail reads. “ordinary XF300 tabs, retained XF100 and retained XF300 tabs…” exercises each and a second retained tab; “REFLECT can target a physical column…” exercises XF310 with default zero/reflection values. Ordinary calls and retained VMs have the same predicate pipeline. XF110 R09–R11 is now integrated and uses that same shared pipeline, not a second evaluator. “XF110 %s ordinary/retained groups, pagination, REFLECT lifetime and edit reread” covers two renamed ID sets, specified refer interleaving, fixed predicates, totals/two pages, repeated/cleared reflection, NEXT fresh BU/AR reads, PREV and retained restoration with no data/history effects. “%s typed filter contract” and “%s additional filter contract” now run for both XF100 and XF110 (all numeric operators, temporal/text/null/empty, zero and validation, source blocks); physical REFLECT runs for both owners. “XF110 typed REFLECT validates values before rules…” covers zero, date/timestamp, invalid values and no predicate/persistence. XF390 R23/R24 is now integrated; it has no native interactive Filter owner. Its actual FixedWhere/parent-key read path is covered by the 1020b2 tests below, not silently skipped or given an invented REFLECT UI. Existing record/reference picker lists that call `listRecordSteps` inherit the same evaluator. |
| 5 | `validateApplication` and runtime compiler share operand/type diagnostics. `application-filter-import.test.ts` imports actual XML for XF100 and XF110 with two distinct ID sets per type, combined options/precedence, Editor scan-edit, caption synchronization, save/reload/apply and equivalent runtime values; `filter-operands.test.ts` covers combination precedence. “server rejects malformed filter indices…” covers forged locks and invalid operand/type definitions. `tests/e2e/filter-groups.spec.ts` edits canonical options in the Editor, saves/reloads/applies, and filters in the browser with OR both across a blank condition and across a specified reference on the other evaluation path, AND, zero and reflection. |

The browser spec also includes “XF110 Editor reload, real grouped filtering and selection-only REFLECT survive browser restore”: canonical option edit/save/reload/apply, physical OR across a specified refer condition, refer AND, zero equality, selection/restore/NEXT/PREV/clear reflection, HTTP index rejection and unchanged stored values. Screenshot: `.scratch/filter-groups-xf110.png` (generated by the gate run). This supplements, rather than replaces, the prior XF100 browser case.

## Batch-3 resumption disposition

Historical batch-3 disposition, superseded by the 1020b2 source audit below:
R25 criteria 1–3 and 5 retained their integrated implementation with XF110 owner
evidence as above. Criterion 4 covered every then-implemented filter owner; the
reported remaining dependency was XF390 R23/R24. Those report runtimes are now
integrated, and the audit establishes that neither is a native interactive filter
owner. Earlier XF110/"R20/R21" and XF390 absent-owner blocker wording is obsolete. Shared behavior already routes
through `compileQuery` / `listRecordSteps`; no additional type-specific evaluator,
transaction change (S09), or successor change (R13) was needed. The independent
review of the first evidence commit found three pre-existing shared semantics defects;
the follow-up fixes and exact regression mapping are below. Selection-only lifetime
remains pinned to the original source. Distribution 1.3.36 executable
and Windows/Mac original behavior comparison remain unverified compatibility evidence,
not additional absent implementation owners; the recovered help bodies are now inspected. Gate evidence is returned with the clean
worker SHA in `.scratch/gate/<sha>.json`; no independent review is claimed here.

## Review-1 follow-up (RV-01 / RV-02 / RV-03)

All three original counterexamples were reproduced by `application-filter-review.test.ts`
before the fixes (display/reply mismatch; comparison-before-reflection incorrectly empty;
short/qualified numeric OR incorrectly empty). Expectations were not weakened.

| Finding | Shared fix and regression evidence |
| --- | --- |
| RV-01 | `RuleExecution.applyFilterReflection` uses the guest column setter as well as the host assignment, including final selection after terminal AR(). `RV-01 final REFLECT synchronizes display/reply and cached-page actual COLUMNS/RETURN_ROWS reply` tests ordinary display/reply equality, retained pages 0 → 100 → 50, and the actual server-authoritative row/button return map (`held`, not `terminal rule`). Source: XF100:1081–1094,3682–3717. |
| RV-02 | `compileQuery.selectionAt` preserves the evaluated filter sequence (OR comparison groups and REFLECT setter steps), independent of the SQL sequence. `listRecordSteps` evaluates those steps against each position's current values, including final selection; post-selection processing only sorts/pages, never rechecks predicates against the reflected overlay. `RV-02 XF100/XF110 ordered comparison/reflection reverse=… ordinary and retained totals/pages` tests comparison → REFLECT and reverse order, primary/reference/terminal staging, fixed predicates, total 65 versus 0, both pages, and retained page restoration. `RV-02 XF300 ordinary/retained detail filter ordering…` additionally covers both orders under the parent constraint on ordinary and retained detail tabs, including paging back. XF310's AS read-tail contract is retained separately from display filtering; `application-rule-events-review.test.ts` remains in the focused self-check. Source: XF110:1378–1400,3334–3374 and corresponding XF100/XF300 loops. |
| RV-03 | Group IDs use the resolved canonical alias/field plus operand. `RV-03 XF110 qualified/unqualified numeric OR survives save/reload, ordinary and retained paging` checks accepted `COST` / `<table>.COST` definitions preserved through save/reload/apply, -1 OR 0, refer AND, fixed exclusion, 65 unique rows/two pages and identical retained results. Source: XF110:2837. |

Follow-up verdict is the clean worker SHA's `.scratch/gate/<sha>.json`, returned to
the coordinator. This is implementation self-check evidence, not independent re-review.
At this historical review point XF390 R23/R24 was absent; that blocker is removed
by the 1020b2 audit and report-condition evidence below.

## Review-2 escalation (RV-01 / RV-02)

Both remaining counterexamples were reproduced before the shared fix in
`application-filter-review.test.ts`: whitespace/CHAR reflected display values differed
from guest replies, and comparison → REFLECT on terminal-only INPUT returned zero
rows instead of 130 after a reference stage. The original RV-03 regression remains
unchanged and passing.

- **RV-01:** `RuleExecution.applyFilterReflection` now transfers the guest setter's
  converted internal/reply value back to the host, retaining exact numeric text
  rather than using a rounded script getter. Source: `XFUtility.java:1005–1022`,
  `XF100.java:5417–5419`, `XF110.java:5067–5069`; final display/columnMap capture:
  `XF100.java:1081–1094`, `XF110.java:1000–1009`.
  The original actual COLUMNS/RETURN_ROWS tests now run plain, ASCII-whitespace and
  CHAR cases, with ordinary display/reply equality, retained pages 0 → 100 → 50,
  live reference/terminal guest-getter trace, and actual selected-row return values.
  Direct guest tests additionally cover control whitespace, preserved Unicode NBSP,
  CHAR padding, exact BIGINT/DECIMAL transfer and unchanged color/enabled/editability.
- **RV-02:** REFLECT changes value origin but preserves the separate `ruleAssigned`
  marker. `assignedSources` uses that marker, never a REFLECT setter's `columnOrigin`.
  Thus reflection alone cannot promote virtual readiness before terminal selection.
  Source: `XF110.java:958–1009,3334–3375,5067–5069,5623–5625` separates
  readiness transitions from setters; XF100 has the same separation at
  `1027–1083,5349–5350,5417–5419`.
  “REFLECT never readies a terminal virtual…” covers comparison → REFLECT and
  reverse order for ordinary/retained XF100/XF110, two reference stages, three
  unique pages (130 versus zero rows), and restored cached pages. XF300 detail
  ordering tests now also cover this terminal virtual under parent constraints.
  Direct guest tests prove reflection neither creates nor clears real rule assignment.
- `tests/e2e/filter-groups.spec.ts` preserves prior assertions while submitting
  whitespace literals and CHAR targets; XF110 now also compares terminal INPUT
  before REFLECT, across search, reload, NEXT/PREV and clearing reflected inputs.

This is implementation self-check evidence, not an independent review disposition.
No additional implementation blocker was found in that historical follow-up. The
then-absent XF390 implementation and help-body boundaries are superseded below;
original executable/Windows/Mac compatibility comparison remains unverified.

Default/history resolution and candidate selection retain their existing paths;
R26/R27 own changes to those behaviors. No capability/progress/review records are
changed by this implementation.

## Active 1020b2 resumption: XF390 is not an interactive filter owner

R23 and R24 are integrated. Reading **all** of recovered Function390 help, the
complete detail condition builder and actual row-read/output loop establishes:

- `driver/help/Function390.HTML:18–21,77–109,112–205` describes a key-parameter
  invocation that directly reads and emits PDF. The table block defines OrderBy
  and **FixedWhere on physical detail fields**, including user/session attributes
  (:85–93). Unlike Function100/300, it has no search-condition/Filter definition,
  operand menu, REFLECT, zero suppression or interactive report filter panel.
- Pinned `XeadDriver/src/xeadDriver/XF390.java:2556–2675` constructs the detail
  table, header/detail key mapping, order and scripts. `:2677–2777` builds SELECT
  with the header key equalities AND **parenthesized** FixedWhere, then physical
  order (default Detail KeyFields). No Filter nodes/operands are read.
- `XF390.java:835–886` initializes columns per SQL-selected row, runs BR,
  loads primary values, runs AR BR(), reference BR/AR and terminal AR();
  `:887–1017` emits or buffers/sorts **every** selected row. There is no
  `isTheRowToBeSelected` call or REFLECT pass. Native `getUserValueOf` /
  `setUserValueOf` at :1323–1328 merely expose shared filter-history storage;
  their presence does not create a Filter owner or a report predicate.
- `readHeaderDetailReportBlock` already implements that native path through the
  shared typed `compileQuery` / `compileFixedWhere`, parent constraints, reference
  lookup and rule/PDF adapters. It does **not** use interactive `listRecordSteps`
  or re-evaluate FixedWhere after rules. `applyFilterReflection` at the sorted
  output tail is a shared column-setter helper used for buffered output replay
  (:969–1010), **not** execution of a report Filter definition.
- Existing canonical validation (`functionDefinitionProblems` and
  `headerDetailReportDefinition`) already rejects root/detail Filter definitions
  for XF390 while preserving editable drafts. The Editor does not offer empty
  report filter panels; invalid imported/canonical filters remain visible and
  cannot be silently published. No additional report filter engine or UI was
  appropriate, and no application-specific behavior was added.

The source-backed resolution therefore removes the old absent-runtime blocker,
not an unsupported warning. No native filter owner remains absent for R25.
XF100/XF110 ordinary/retained, XF300 ordinary/retained tabs, XF310 detail reads,
and shared picker/add-row list reads retain their existing common semantics.
R13 successors, R26 defaults/history, R27 candidates and R28 prompt exchange are
unchanged; no capabilities/progress/review records were edited.

### Every numbered criterion and fresh focused evidence

All prior tests/assertions remain. New fixture `tests/fixtures/report-filter-conditions.ts`
uses two independently named authoring origins and single/compound parents, typed
negative/zero/nonzero prices, date/timestamp, prefix, NULL/blank markers, a reference
column, two independent blocks and adversarial matching rows outside the parent.

| R25 criterion | 1020b2 source and test mapping (in addition to the preserved mapping above) |
| --- | --- |
| 1 | XF390 :2677–2777, help :85–93. Eight tests in `packages/storage/src/application-report-filter-conditions.test.ts`, including four “XF390 native/web compound=… FixedWhere keeps typed OR inside parent constraints, before row rules and across PDF pages” cases: exact 65 distinct selected IDs and reference/descending PDF order across more than three pages, fixed AND plus numeric OR, negative/zero vs excluded nonzero, date range via session attributes, timestamp boundary, prefix, NULL/empty, independent second block OR plus parent key. Matching inactive/wrong-parent/wrong-tenant rows cannot escape. Existing interactive typed/null/paging/source-block tests remain unchanged. |
| 2 | XF390 :835–1017 has row rules but no Filter/REFLECT stage. New tests assert exact BR → primary → reference → terminal stages and 65 rule-observed IDs. Terminal rules change the printed text so it no longer matches FixedWhere: all selected rows still print (no post-rule filtering). A repeated direct report invocation leaves full stored detail rows and `xtea_app_history` identical. All actual owners' REFLECT order, guest/display/reply normalization and selection-only XF110 lifetime regressions remain intact. |
| 3 | Recovered Function100 :77–105 / Function300 :94–129 have no IGNORE_IF_ZERO declaration; pinned commented checks remain authoritative for the supported release. Existing zero/signed-zero/blank/null/negative/nonzero tests are preserved. XF390 has neither a token owner nor a zero-skipping stage: its new condition fixture deliberately selects both -1 and 0 and excludes +1. Executable-version/OS comparison remains explicitly unverified, not silently inferred. |
| 4 | Native XF390 has **no interactive filter owner**, proved above; actual supported conditions are now tested through its integrated R23/R24 reader, both web/native definitions and single/compound keys. Existing ordinary/retained XF100/XF110/XF300 and XF310 tests are preserved. No absent implementation owner is parked. |
| 5 | New storage cases run native XML export/import → canonical save/reload/apply and Web definitions through the same path, with distinct IDs. Four “XF390 native/web root/detail Filter definitions remain editable drafts but server publication rejects rather than ignoring REFLECT” cases preserve combined SCAN/REFLECT/IGNORE_IF_ZERO/VALUE options, assert saved/reloaded invalid drafts, publication rejection and unchanged active revision. `tests/e2e/filter-groups.spec.ts` retains both prior interactive browser tests and adds native-compound/web-single XF390 Editor FixedWhere edit/save/reload/apply, exact 60-row multi-page private PDF download, absence of invented filter inputs and HTTP 422 for forged report Filter publication with draft/active-state preservation. |

Read-only help provenance (SHA-256 of original Shift-JIS HTML; decoded companions
have matching line layout):

- Function100.HTML: `1953b5f8ee5d6e6ed770522e167d18bee8ca0b64c54a41940f0d164a4ac781ae`
- Function300.HTML: `db88db3207faa2148066052acdd9de5f17a5e691eadc76a2db1ae33b67021a94`
- Function390.HTML: `9ce503ec4e2ac84336461f73df36bfbb66a71b4e81382ac0a7905fa1bd738828`

The cache's XeadDriver HEAD remains `6c077773b74c6d7dbcc253835cf8d347e4ffb1ef`;
top-level XF100.java and the pinned repository copy have identical SHA-256
`c24bab99f8afc5149ddf06a66dc01ee54a6949bb47bee710612146d1cf5ebd57`.
Originals were read only. No independent review or original OS/distribution
verification is claimed. Canonical self-check verdict: the returned clean worker
SHA's `.scratch/gate/<sha>.json`, using Node 24.19.0 and
`npm run gate -- --spec tests/e2e/filter-groups.spec.ts`.

### R25-RV-01 follow-up: virtual FLOAT is not a physical persistence type

The independent review counterexample was reproduced before the fix: all twelve
new `application-filter-floating.test.ts` cases failed with the physical-type
rejection for FLOAT, REAL, DOUBLE or DOUBLE PRECISION. Direct normalization reached
`sqlValue` through REFLECT; ordinary comparisons reached the same rejection via
`bindQueryValue`. Existing migration deliberately excludes virtual fields from its
physical type check, so successful definition publication had hidden this runtime gap.

`application-virtual-floating.ts` now shares validated finite numeric conversion
between REFLECT normalization and query binding **only for virtual FLOAT-family
fields**. Pinned `XFUtility.java:843–856` maps all four types to FLOAT;
`XF100.java:3734–3770` compares with Double, not binary32. The adapter shares
`javaNumericInput.getStringNumber` with native guest setters (including the native
case-sensitive E gate), rejects invalid/nonfinite/overflow input, and retains raw
REFLECT transfer text for the existing ordered guest setter. Evaluated queries use
REAL affinity in their isolated in-memory row table so numeric predicates and sort
order do not accidentally become lexical string operations. BIGINT and exact
DECIMAL/NUMERIC paths are unchanged. DOUBLE PRECISION now also receives the same
numeric SCAN/GENERIC validation as the other FLOAT-family types.

`application-filter-floating.test.ts` covers all four types in ordinary and retained
XF100/XF110 paths: all six comparisons, consecutive EQ OR, negative/zero values,
65-row numeric descending order/two pages with fixed/refer predicates, binary64
precision just above one, comparison-before-REFLECT readiness through primary,
reference and terminal events, guest/display reflection, cached-page restoration,
clearing/replacing inputs, invalid ordinary/retained requests, and unchanged full
stored rows/history. It also proves physical normalization/binding and migration
still reject each type. This does not add physical FLOAT persistence support.
The prior precision/ordering/readiness regressions and their assertions remain
unchanged. `filter-operands.test.ts` adds all four numeric validation aliases.
The focused browser spec adds real XF110 FLOAT filtering/reflection, restore/clear,
HTTP 422 for nonfinite comparison/reflection and unchanged stored physical values.
Canonical evidence is the returned follow-up SHA's clean-tree gate JSON, not a claim
of independent re-review.

### R25-RV-02 escalation: convert original Unicode-whitespace transfer text

The review-2 counterexample was reproduced on `f6e7e67`: the accepted input
`"\u00a01E2\u00a0"` bound comparison **100** while the real REFLECT setter exposed
**0**. Before the fix, the new conversion assertions failed with 100 instead of 0;
the ordinary XF100 regression selected zero rows instead of the expected zero-valued
row. No existing expectations were relaxed.

`virtualFloatingValue` now calls the existing shared `javaNumericInput.getStringNumber`
with the **original input**, exactly as the guest column setter does. The trimmed
view remains solely for finite decimal input validation, not conversion. Source:
`XFUtility.java:179–210` uses a case-sensitive uppercase-E branch with Java
`Double.parseDouble`; Unicode whitespace fails that parse and the native catch returns
`"0"`. Without uppercase E, the same routine strips nonnumeric characters instead.
`XFUtility.java:1037–1045` passes the original value into that routine for FLOAT
assignment, and `XF100.java:3734–3740` does so for numeric filter comparison. Thus
NBSP/exponent becomes 0 on both paths, NBSP/ordinary decimal still becomes its
numeric value, and ASCII-whitespace exponent still parses normally. REFLECT retains
its original transfer text and native setter; exact DECIMAL/BIGINT and physical
persistence adapters are unchanged.

Fresh regression mapping in `application-filter-floating.test.ts`:

- The four “virtual conversion accepts finite numbers without enabling physical
  persistence” cases cover NBSP, OGHAM SPACE, EM SPACE, LINE/PARAGRAPH SEPARATOR,
  NARROW NBSP and BOM; positive/negative uppercase exponents, lowercase exponents,
  ordinary decimal and ASCII whitespace. Unicode-wrapped invalid/nonfinite/overflow
  inputs still fail both normalization and binding. Existing physical normalization,
  binding and migration rejection assertions remain unchanged for all four types.
- The eight “ordinary/retained numeric compare, OR, ordering, REFLECT readiness and
  no persistence” cases use FLOAT/REAL/DOUBLE/DOUBLE PRECISION in XF100/XF110 with
  distinct IDs. NBSP exponent, EM SPACE exponent, BOM signed exponent, NBSP decimal
  and ASCII-whitespace exponent each select the exact expected CALC equality row
  while reflecting the **same input** into INPUT. Actual guest rules read INPUT at
  reference and terminal stages; display agrees with those getters and ordinary/
  retained records agree. Every case also checks the full 65-row reflected set,
  two pages and restored cached records. Existing fixed/refer scope, readiness,
  precision, clearing, invalid requests and unchanged stored rows/history remain.
- The real XF110 browser case in `tests/e2e/filter-groups.spec.ts` adds ordinary
  HTTP comparison/guest-REFLECT equality for NBSP exponent, retained search and
  browser restore with the original literal preserved, plus ASCII exponent
  comparison/reflection. Exact selected rows and guest traces distinguish 0 from
  100 and from the ASCII case; prior invalid-input and stored-value assertions remain.

All five numbered R25 criteria retain their source/test mapping above; the shared
conversion closes the remaining review blocker for criteria 1/2 without adding an
XF390 filter owner or changing R26/R27 behavior. No ledger was edited. This is
implementation self-check evidence only; the returned committed SHA's
`.scratch/gate/<sha>.json` is the canonical verdict under Node 24.19.0. Original
1.3.36 executable and Windows/Mac comparisons remain unverified compatibility work.

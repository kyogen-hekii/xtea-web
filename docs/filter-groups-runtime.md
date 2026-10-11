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

Help owners are `driver/help/Function100.HTML:78–85,100–103` and
`Function300.HTML`, indexed in `docs/inventory/manual-coverage.json` and
`docs/xtea-help-source-index.json`. **Their original HTML bodies are absent from
this supplied `.orchestration/sources` snapshot** (and the local source search).
The index gives headings, not authoritative body semantics.

### IGNORE_IF_ZERO: deliberately not inferred from the token

Every inspected check in the pinned filter classes is commented out, including
`XF100:4418–4420,4447–4449,4491–4493,4519–4521` and
`XF300:6293–6295,6317–6319,6363–6365,6428–6430`, and
`XF110:3936,4001,4060,4084,4128,4156`.
The active SQL and specified-value paths do not omit numeric zero. The implemented
pinned behavior accepts/preserves IGNORE_IF_ZERO but **zero remains a specified
comparison value**; blank/null omit the condition. Negative/nonzero values compare
normally. No zero-skipping semantics were invented.

Distribution-version reconciliation remains **unverified**, not an implementation
blocker: original help body / Driver 1.3.36 behavior is unavailable here. The pinned
source contract and zero/blank distinction are implemented and tested. Do not claim
full distribution compatibility without that additional read-only comparison.
Originals and distribution files were not modified.

## Numbered task-to-test mapping

| R25 criterion | Implementation and exact evidence |
| --- | --- |
| 1 | `application-query.ts`, shared `filter-operands.ts` / `filter-time.ts` and SQLite adapter. `application-filter-groups.test.ts`: “active consecutive OR skips blank filters…” (renamed IDs, fixed predicate, refer AND, totals and two pages); “SQL and evaluated OR sequences stay independent…” (specified physical/refer interleaving in both directions, fixed predicates, parent constraints, totals, three list pages and two detail pages); parameterized “typed numeric comparison…” (all six operators, physical/virtual); “temporal normalized operands…” (date, timestamp prefix, string prefix/scan, null/quoted-empty, validation). Existing `application-query.test.ts` retains exact decimal, refer/virtual order, parent pagination and source-block tests. |
| 2 | `listRecordSteps` runs compiled ordered comparison/reflection steps at native selection stages and final rows; `RuleExecution.applyFilterReflection` synchronizes host and guest fields without resetting row state. “REFLECT ordering is after primary BR()…” asserts exact primary/refer/terminal trace, reapplication, no history/data changes; “REFLECT can target a physical column…” asserts display-only physical reflection. Browser spec asserts the same trace. |
| 3 | “IGNORE_IF_ZERO follows pinned source…” covers zero, signed zero, blank, null, negative and positive values. Source/version ambiguity and missing comparison evidence are described above; they do not block the implemented pinned-source behavior. |
| 4 | Common `compileQuery` / `listRecordSteps` is used by ordinary XF100 lists, retained XF100 selection frames, ordinary XF300 detail tabs, retained XF300 tabs, and existing XF310 aggregate detail reads. “ordinary XF300 tabs, retained XF100 and retained XF300 tabs…” exercises each and a second retained tab; “REFLECT can target a physical column…” exercises XF310 with default zero/reflection values. Ordinary calls and retained VMs have the same predicate pipeline. XF110 R09–R11 is now integrated and uses that same shared pipeline, not a second evaluator. “XF110 %s ordinary/retained groups, pagination, REFLECT lifetime and edit reread” covers two renamed ID sets, specified refer interleaving, fixed predicates, totals/two pages, repeated/cleared reflection, NEXT fresh BU/AR reads, PREV and retained restoration with no data/history effects. “%s typed filter contract” and “%s additional filter contract” now run for both XF100 and XF110 (all numeric operators, temporal/text/null/empty, zero and validation, source blocks); physical REFLECT runs for both owners. “XF110 typed REFLECT validates values before rules…” covers zero, date/timestamp, invalid values and no predicate/persistence. **Only XF390 report's absent owning runtime (R23/R24) remains blocked.** Existing record/reference picker lists that call `listRecordSteps` inherit the same evaluator. |
| 5 | `validateApplication` and runtime compiler share operand/type diagnostics. `application-filter-import.test.ts` imports actual XML for XF100 and XF110 with two distinct ID sets per type, combined options/precedence, Editor scan-edit, caption synchronization, save/reload/apply and equivalent runtime values; `filter-operands.test.ts` covers combination precedence. “server rejects malformed filter indices…” covers forged locks and invalid operand/type definitions. `tests/e2e/filter-groups.spec.ts` edits canonical options in the Editor, saves/reloads/applies, and filters in the browser with OR both across a blank condition and across a specified reference on the other evaluation path, AND, zero and reflection. |

The browser spec also includes “XF110 Editor reload, real grouped filtering and selection-only REFLECT survive browser restore”: canonical option edit/save/reload/apply, physical OR across a specified refer condition, refer AND, zero equality, selection/restore/NEXT/PREV/clear reflection, HTTP index rejection and unchanged stored values. Screenshot: `.scratch/filter-groups-xf110.png` (generated by the gate run). This supplements, rather than replaces, the prior XF100 browser case.

## Batch-3 resumption disposition

R25 criteria 1–3 and 5 retain their integrated implementation and now have XF110
owner evidence as above. Criterion 4 is complete for every currently implemented
filter owner; the remaining implementation dependency is **XF390 R23/R24 only**.
Earlier XF110/"R20/R21" blocker wording is obsolete. Shared behavior already routes
through `compileQuery` / `listRecordSteps`; no additional type-specific evaluator,
transaction change (S09), or successor change (R13) was needed. The independent
review of the first evidence commit found three pre-existing shared semantics defects;
the follow-up fixes and exact regression mapping are below. Selection-only lifetime
remains pinned to the original source. Distribution 1.3.36 help/body
and Windows/Mac original behavior comparison remain unverified compatibility evidence,
not additional absent implementation owners. Gate evidence is returned with the clean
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
No additional owner blocker was discovered: XF390 R23/R24 remains absent.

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
No additional implementation blocker was found; the existing XF390 and unavailable
original-distribution/Windows/Mac compatibility boundaries above are unchanged.

Default/history resolution and candidate selection retain their existing paths;
R26/R27 own changes to those behaviors. No capability/progress/review records are
changed by this implementation.

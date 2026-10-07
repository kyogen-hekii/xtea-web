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
  Web applies this semantic consistently to physical columns too; the pinned XF100
  primary-physical fast path returns true before its REFLECT branch, unlike XF300.
  This source asymmetry is explicit, not an application-specific workaround.

Help owners are `driver/help/Function100.HTML:78–85,100–103` and
`Function300.HTML`, indexed in `docs/inventory/manual-coverage.json` and
`docs/xtea-help-source-index.json`. **Their original HTML bodies are absent from
this supplied `.orchestration/sources` snapshot** (and the local source search).
The index gives headings, not authoritative body semantics.

### IGNORE_IF_ZERO: deliberately not inferred from the token

Every inspected check in the pinned filter classes is commented out, including
`XF100:4418–4420,4447–4449,4491–4493,4519–4521` and
`XF300:6293–6295,6317–6319,6363–6365,6428–6430`.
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
| 2 | `listRecordSteps` applies compiled reflection values to the common row rule scope at native selection stages and final rows. “REFLECT ordering is after primary BR()…” asserts exact primary/refer/terminal trace, reapplication, no history/data changes; “REFLECT can target a physical column…” asserts display-only physical reflection. Browser spec asserts the same trace. |
| 3 | “IGNORE_IF_ZERO follows pinned source…” covers zero, signed zero, blank, null, negative and positive values. Source/version ambiguity and missing comparison evidence are described above; they do not block the implemented pinned-source behavior. |
| 4 | Common `compileQuery` / `listRecordSteps` is used by ordinary XF100 lists, retained XF100 selection frames, ordinary XF300 detail tabs, retained XF300 tabs, and existing XF310 aggregate detail reads. “ordinary XF300 tabs, retained XF100 and retained XF300 tabs…” exercises each and a second retained tab; “REFLECT can target a physical column…” exercises XF310 with default zero/reflection values. Ordinary calls and retained VMs have the same predicate pipeline. Native XF110 batch/list and XF390 report owners are not implemented owning filter runtimes here; no filter behavior is claimed for those absent owners. Existing record/reference picker lists that call `listRecordSteps` inherit the same evaluator. |
| 5 | `validateApplication` and runtime compiler share operand/type diagnostics. `application-filter-import.test.ts` imports actual XML with two distinct ID sets, combined options/precedence, Editor scan-edit, caption synchronization, save/reload/apply and equivalent runtime values; `filter-operands.test.ts` covers combination precedence. “server rejects malformed filter indices…” covers forged locks and invalid operand/type definitions. `tests/e2e/filter-groups.spec.ts` edits canonical options in the Editor, saves/reloads/applies, and filters in the browser with OR both across a blank condition and across a specified reference on the other evaluation path, AND, zero and reflection. |

Default/history resolution and candidate selection retain their existing paths;
R26/R27 own changes to those behaviors. No capability/progress/review records are
changed by this implementation.

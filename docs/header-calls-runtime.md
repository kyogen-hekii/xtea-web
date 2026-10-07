# R18 — XF300 retained calls and ordinary launch

## Source contract

Pinned read-only `XeadDriver` revision `6c077773b74c6d7dbcc253835cf8d347e4ffb1ef`, `src/xeadDriver/XF300.java`:

- `doButtonAction` L1917–2113: HEADER copies/cleans parameters and refreshes all readable tabs on 20; ADD passes the parent's mutable parameter map and refreshes the active tab on 10; CALL copies/cleans parameters and refreshes all readable tabs on 10/20. HEADER/CALL 30 closes. RETURN_ROWS rebuilds the active tab's selected column map, then routes only an already-set RETURN_TO.
- `callLinkedFunction` L3416–3466: fresh map containing only positional LINKED_CALL_TO_PUT → LINKED_CALL_TO_PUT_TO values; qualified destination also adds `substring(dotIndex)`, **including the leading dot**. No parent-map inheritance. No header/row reread, message replacement, child code/value merge. Only child RETURN_TO is routed.
- `processRow` L3468 onward: ordinary KEYS/COLUMNS calls and replies have different maps and refresh scope; retained existing behavior is not reused for linked returns.
- `XF300_DetailColumn` L5009–5026: LINKED_CALL overrides the column's URL presentation; mapping order is definition order. URL is a table field TypeOptions attribute.
- `returnTo` L1157–1166: self removes RETURN_TO; MENU sets it; other nonempty targets close without copying the child's map.

The distributed `driver/help/Function300.HTML` is referenced by [the source manifest](inventory/sources.json) and [R17's help-source references](handoff/issues/R17.md). That distribution is **not available in this worker's checkout or local XTeaLab**, so it was not re-read or re-executed here. Pinned Java source and the existing [Driver comparison](inventory/driver-header-execution-reference.md) supply the implementation contract; no fresh binary/GUI equivalence is claimed. [ADR 0006](adr/0006-java8-floating-point-text.md) remains the only approved numeric text difference.

## Implementation and criteria evidence

| R18 criterion | Implementation / focused evidence |
| --- | --- |
| 1 — same retained ordinary/nested execution | `ApplicationRunner` routes ordinary XF300 to `OrdinaryHeaderLauncher`: key entry/preview only, then `ScriptLauncher` start/reply/recovery. Removed the legacy XF300 action/RecordForm engine from `HeaderDetailRunner`; XF310 aggregate editor remains. Existing `application-header-execution.test.ts` preserves HEADER/ADD/CALL/EXIT, row replies, RETURN_ROWS, checks, parameter mutation and refresh/routing cases. Browser `r18-header-calls.spec.ts` asserts direct launch does not POST to stateless record/detail APIs, plus ordinary HEADER edit and child return. |
| 2 — validated column offers and mapping | `headerLink` identifies `[activeTabId, definitionColumnIndex]` plus offered row key/revision. No function ID, row value or mapping is trusted from the browser. Visible linked columns work even for NONE/checkbox row modes. Shared model parser validates positional mappings and qualified sources; hidden key columns and reference aliases use the existing source-aware boxed column model. Storage tests cover leading-dot destination aliases, qualified keys, integers, null text, malformed/missing mappings and two different application IDs. LINKED 00/10/20/30 tests assert no parent refresh/message/map change; return routing is tested independently. |
| 3 — 20 tabs | Storage traverses every tab's independent link and row call, preserves per-tab query state on switch/child/recovery, rejects a previous tab's link offer, and traverses checks/RETURN_ROWS across all 20 independent table maps. Requery clears only that tab's checks. Existing `application-header-tabs.test.ts` and `header-tabs.spec.ts` retain all-tab button refresh/deferred-listing regressions. Browser uses tab 20 and reloads both the child and returned parent. |
| 4 — boundaries and protection | Linked calls use the same child SAVEPOINT/failure checkpoint as other retained calls. Tests cover cancellation, exception, 99, committed-then-exception durability, forged revision/column, other-tab source, stale step and owner isolation. Existing nested transaction and selection-exit regressions are retained; no XF100 action behavior is changed. |
| 5 — editor/import persistence and browser | No parallel link-definition format: ScreenField.options remains the common editor/import/runtime format. Storage imports native XML with mismatched composite ROOT/PERIOD+ID → LINES/YEAR+OWNER+SEQ keys, edits/saves/reloads/applies, preserves sourceTree, and invokes its link despite NONE row activation. Browser tests edit/save/reload/apply web-created and imported options, direct key selection, another-tab link, child return and reload, no linked refresh versus ordinary row refresh, and safe/unsupported URL presentation. |

## Deliberate boundaries

- Safe URL navigation permits explicit http(s) and mailto, new window with noopener/noreferrer. Local files, backslash paths, credentials, executable/unknown schemes and control characters remain visible as `URL未対応`, never opened. This replaces Java `browseFile` local access explicitly rather than silently treating local paths as Web URLs.
- Invalid links remain visible with a definition error. Invalid/missing source mappings reject the call instead of Java's alert-and-partially-send behavior for invalid content; validated definitions follow the source mapping contract.
- Child exception/99 recovery follows the existing Web transaction contract: rollback uncommitted child effects, preserve explicit child commits and retain the parent. This is not a new claim of full Java GUI error-history equivalence.
- R17-keys/U17, InitialReadCount, StructureTable, OUTPUT and other unrelated unsupported features remain explicit and out of this call-routing item. No ledger is edited or feature promoted by this worker.

## R18-RV-01 — implementation disposition

The blocking large-INTEGER/BIGINT finding is fixed in the shared XF300 column conversion, not by a linked-only or application-specific override. `headerRowColumnValue` reuses the existing `xf100ReturnColumn` Long transfer; XF100 behavior and the common VM `LongBox` adapter are unchanged. NULL/empty integer sentinels remain strings, safe integers remain JSON numbers, and signed-64-bit integers beyond the safe range use canonical `$xteaLong` envelopes. `RETURN_ROWS` explicitly takes the envelope's exact text rather than concatenating `[object Object]`.

Source: XF300 L5293–5323 parses nonempty integers with `Long.parseLong`; L1653 puts those values in the row map, and L3438–3449 forwards them without converting to strings. The regression in `application-header-calls.test.ts` runs INTEGER and BIGINT LINKED calls for both signs beyond 2^53 and both signed-Long endpoints. It checks qualified/leading-dot aliases, exact row and stored text, boxed VM type, `n + 0` and division with Number coercion, and Map forwarding/return through another child VM. NULL/safe-integer and exact RETURN_ROWS text tests accompany it. These tests failed before the fix and pass after it. Existing header, Long-transfer and numeric-column tests are retained.

Exact unoperated Long identity is preserved; ordinary JavaScript arithmetic still follows the source Number/Double coercion instead of switching to native bigint arithmetic. No numeric precision requirement or ADR0006 scope is relaxed. This is the implementation disposition; independent re-review and coordinator acceptance remain separate.

## Integration follow-up — fixed-where and prompt lifecycle

The additional gate on clean `69312df48ad039d8453135fad253214e88312d79` reproduced both integration failures (`.scratch/gate/69312df48ad0.json`, with `fixed-where.spec.ts` and `prompt.spec.ts` explicitly selected). Neither required a runtime change:

- `fixed-where.spec.ts` attempted editor navigation behind an open modal. It now closes and awaits the retained header before navigation/reapplication. It keeps the header/detail FixedWhere persistence, parent isolation, excluded-row and restored-row assertions, and awaits the actual retained search reply before asserting an excluded row cannot be retrieved.
- `prompt.spec.ts` used the old inline `.function-runtime tbody tr` locator and assumed prompt return re-listed a deferred tab. The captured reply/snapshot showed the filter mapped correctly and the page remained unlisted. Pinned `XF300.java` L7314–7362 maps editable filter values without invoking listing. The test now checks the returned retained header/filter map, explicitly presses the search action, checks that reply's filter map and exact row key, and checks the one-row result inside the header modal. It closes that modal before switching to XF310. Existing form/cancel/protected-key/draft and final saved-data assertions remain intact.

These are test migrations to the source-prescribed retained lifecycle, not removal of filter/query coverage or restoration of a second stateless runtime. The follow-up commit's gate includes both failing specs and the R18 call spec; coordinator still owns the integration full gate.

## Verification record

Self-checks are not independent review. The worker returns its clean commit and `npm run gate -- --spec tests/e2e/r18-header-calls.spec.ts` JSON from `.scratch/gate/<commit-prefix>.json`; that artifact is the gate verdict. Coordinator owns independent review and integration. The focused storage tests retain R17/R06/R07 checks rather than changing their assertions to accommodate links.

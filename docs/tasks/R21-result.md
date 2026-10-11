# R21 worker handoff — candidate/external row addition

## Disposition

**Partial whole-item acceptance: do not promote R21 yet.** The generic Web candidate pipeline and source-backed CALL_TO_ADD pipeline are implemented. Native AddRowList exchange semantics remain blocked on missing original evidence, not on R20. No ledger edits or independent-review claim.

## Original evidence and concrete blocker

Inspected the supplied read-only `../.orchestration/sources/XeadDriver/src/xeadDriver/XF310.java` (pinned public Driver 1.3.34):

- 872–916: CALL_TO_ADD GET_TO destinations are added as hidden detail columns, including reference aliases.
- 1983–2018: ADD_ROW; 2020–2160: initialize a new row, copy ordered parent keys, apply returned sources, fetch references/run BC, retain per-row constraints, reject duplicate keys. No detail INSERT here.
- 2251–2275: definition-button dispatch; 2285–2469: ordered PUT_FROM/PUT_TO/GET_FROM/GET_TO, header values, forced RETURN_TO=self, common child execution, 00/10 acceptance, vector/scalar row construction.
- 3604: getAddRowListTitle returns the ADD_ROW caption. This snapshot contains **no XF310_AddRowList class, AddRowListTable reader, or ADD_SELECTED dispatch**. The supplied source tree contains only Java files. Function310.HTML's body and the newer/distribution AddRowList implementation were not supplied; `docs/inventory/manual-coverage.json` locates that help but does not contain its contract. `details.md` indexes AddRowListColumn/AddRowListButton attributes, not their exchange semantics.

Needed to finish criterion 1: provide the original AddRowList class/implementation and Function310.HTML (distribution Driver 1.3.36 or a matching source revision), resolve its source/filter/key exchange attributes, and add native import/round-trip fixtures and acceptance cases. Guessing attribute meanings is not compatibility. Native metadata is retained, unresolved candidate exchanges are diagnosed, and independent CALL_TO_ADD operations remain usable.

## Criteria and implementation evidence

| Criterion | Evidence / status |
| --- | --- |
| 1 Definitions, authoring, validation, round-trip | Optional shared `ModelFunction.addRowList`; `detail-row-add.ts` action/parser validation; `DefinitionEditor.tsx` candidate source, columns, filters, ordered editable/removable mappings and buttons; legacy column/button projection with provenance and unknown metadata. JSON persistence and feature-scoped `exportRuntimeRowAdditionXml` overlay. `model/src/detail-row-add.test.ts`, `legacy-import/src/detail-row-add.test.ts`. **Native exchange contract blocked as above.** The XML `WebAddRowList*` mapping/condition attributes are explicitly Web extensions, not claims about original attributes. |
| 2 Candidate offers / staged rows | `application-row-addition.ts` retains owner/frame-scoped offers; source adapter uses shared typed query, fixed conditions, filters and references with header predicates. Multiple rows, typed/composite keys, source/parent mismatches, duplicate selections/detail keys and changed reference values checked server-side. A rollback preview boundary prevents eager BC SQL persistence. `application-row-addition.test.ts` covers two independent shapes, reference destinations, nulls, invalid conversions, filters, stale/forged/replaced offers and atomic publication. |
| 3 External additions | Configured child runs through the existing ScriptExecution, on the parent's borrowed connection/session. Forced self RETURN_TO; server-held execution result only; 00/10 vectors and scalar broadcast; reference destinations reach BC without inventing foreign-key assignments. Cancel, failure, missing/malformed reply, route mismatch and replay preserve the staged draft. Unit/model tests and external browser cases. |
| 4 Lifetime / owner / save path | Retained draft, header/detail VM, field states, rowPreviews and isolated session survive nested child waits. `ExecutionState.aggregateOwner` restores the parent editor on browser reload. Common run routes authenticate the child; offer/execution/step IDs reject forgery or reconsumption. Existing `AggregateFrame.write` is the only header/detail save implementation. Nested tests assert parent variant retention, deferred session publication and final shared save. |
| 5 Usable normal XF310 UI | `AggregateRowAdditions.tsx/.css`: modal checkbox selection, search and shared filters, selection changes, cancellation, errors, mobile wrapping; common ScriptLauncher for children. Portal ownership avoids false unsaved-navigation prompts; parent controls lock during waits. Browser cases cover cancellation, duplicate errors, failure, malformed reply and reload. |
| 6 Coverage | `packages/storage/src/application-row-addition.test.ts`, `packages/model/src/detail-row-add.test.ts`, `packages/legacy-import/src/detail-row-add.test.ts`, `tests/e2e/detail-row-add.spec.ts`, and content-only `tests/fixtures/detail-row-add.ts`. Composite numeric/CHAR parent and unrelated DATE/CHAR delivery shape; multiple/null/ref mappings; conditions; invalid/duplicate/stale/forged/replayed selections/replies; child cancellation/failure; restore; no eager writes; final atomic save with rejected-write retry. Gate JSON for the returned clean SHA is the verification authority and is returned separately. |

## Intentional safer deviations

- Native StringTokenizer treats `<ListSeparator>` as a set of delimiter characters. Web splits the literal separator (or semicolon); mismatched vectors, empty tokens, missing/null/object replies reject the **whole** mapped batch instead of silently adding a partial prefix.
- Native null PUT_FROM warns and still calls with an incomplete map. Web rejects before starting the child. Explicit null does not fall back to the old header value.
- Native GET_TO can override a parent foreign key. Web rejects a mismatched parent rather than allowing a staged cross-parent row.
- Non-self RETURN_TO is an explicit error for this staged-add operation rather than silently navigating away with unsaved edits.
- Preview SQL effects roll back; accepted rows/constraints remain staged and BC participates in the existing atomic save. Explicit child commits retain the common execution contract and are not a new aggregate-save path.
- Candidate source reads are capped at 1000, selection/vector batches at 200, and the existing aggregate at 1000 detail rows. These are explicit safety limits: errors/disabled selection controls, never silent truncation.
- Generated keys are left to the existing save/numbering owner, not allocated by the addition helper. Duplicate checks defer only keys that have an unallocated documented generated component.

## Integration notes (R20 / R10 / R11)

- Additive helpers in `application-runtime.ts`: `aggregateAdditionHeaderScope`, `aggregateAdditionSource`, `validateAggregateAdditionDraft`, `stageAggregateAddition`. They use the existing frame, rules, snapshot/offer, key mapping, reference/BC and rowPreviews interfaces. Do not replace them with another save implementation. Header input activates the retained parent guest cells (detail binding deliberately inherits those cells rather than replacing their values).
- Preserve rowPreviews' trusted server baseline and version 0 for mapped additions; normal preview edits advance from version 1. Preview has an additive optional `header` argument; the UI supplies current header input and re-previews new rows when it changes. The addition observer retains only accepted-version preview values, not ignored stale/replayed input. An unconsumed terminal child reply locks its original draft until finish, as well as while the child is waiting. R20 retains ownership of write events, check-only and atomic completion. Number allocation/deletion remain outside R21.
- `ScriptExecution` adds one trailing, default-false `keepDatabaseOpen` argument. Only borrowed aggregate children set it. R10/R11's existing construction/lifetime is unchanged. The coordinator should retain this flag when merging their constructor/finally changes.
- Shared merge locations: model schemas/validation, storage index aggregate restore/preview/start methods, ScriptExecution constructor/finally, AggregateEditor tools/draft restore/portal guard, ApplicationRunner's parent-restore branch. New behavior is mostly in separate addition helper/UI/test files. `ScriptLauncher.request` calls the additive `aggregate-child-recovery.ts` helper after a 409 reply only for a borrowed child: a terminal common-run state can dismiss a stale modal without accepting the stale reply. Ordinary R10/R11 runs are unaffected.
- If R20 makes aggregate BC/query execution asynchronous, adapt these synchronous additive rule adapters to its async RuleSteps entry points while retaining the same staged-offer contract. Full integration-tip gate remains required. Candidate filter function-prompts remain visibly disabled rather than opening an unowned secondary execution.

Distribution behavior comparison and Mac operation remain unverified; synthetic Web exchange fixtures do not prove native AddRowList compatibility.

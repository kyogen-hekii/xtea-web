# R11 grouping/follow-up integration handoff

R10 owns detail CHECK/UPDATE. This branch deliberately does **not** add a competing
UPDATE loop or enable UPDATE ahead of that owner. No capability ledger changes.

## Exact integration hook

`BatchNavigation.grouping` is the invocation-owned `BatchGrouping` instance.
On NEXT, `frame.grouping.prepare(rules)` allocates the batch objects without BC,
reads or writes **before** `applicationBatchRows` runs detail BU. Grouped-value
initialization and batch BC/reference phases still run **after** that detail read.
Input, checkbox, prompt/list actions and common continuation/reply checks are connected.
`rules.setBatchEditing(true)` remains active throughout the edit stage, including
R10 CHECK/UPDATE/AU and resumed waits; PREV switches it to false. Do not restore
main bindings immediately after NEXT or clear the retained batch-field scope.

In R10's CHECK/UPDATE attempt, inside its existing shared boundary/numbering preview:

1. Check **all** detail rows first with R10's retained BU/reference/field/key/conflict
   checks. Defer the batch-generated link fields (`configuration.links`) rather than
   treating their pre-insert nulls as invalid user edits.
2. `await frame.grouping.check(rules, frame.rows)` checks BC/reference stages, fields,
   choices, mapped group values, reference/key constraints. CHECK stops here: no
   auto-number reservation or batch insert.
3. UPDATE calls:

```ts
await frame.grouping.update(
  rules,
  checkedRows,
  async (row, links) => {
    // row.values and links are QUALIFIED sources, including hidden generated links.
    // Keep row.key/revision for the conflict check. Rebase the prepared row's link
    // values immediately before persistence (not against browser edit eligibility).
    // Persist + version/audit + AU with R10's one shared detail adapter.
  },
  async (functionId, parameters) => {
    const failedBefore = this.failedChild;
    const child = await this.invoke(functionId, parameters, depth + 1);
    this.guard();
    if (this.failedChild !== failedBefore)
      throw new Error(String(child.returnMap.RETURN_MESSAGE ?? '子の処理が失敗しました。'));
    return child;
  },
);
```

The helper stably sorts native string grouping keys, inserts once at each break,
passes appropriately normalized generated/mapped values to each detail, runs every
AU before batch AC, then calls the follow-up for each generated primary key if the
user's retained checkbox is selected. Non-batch definitions pass rows through.

Do not wrap this in a second database/transaction or use `startExecution` for the
follow-up. Use the common `invoke` above so call-stack limits, retained waits,
return maps, routes, failures, explicit child commit/rollback and boundaries retain
the shared invocation semantics. Native follow-up results do not replace the
parent return map: every normally returned map, including `RETURN_CODE=99`, is
ignored and the next generated key is called (SubList:1432–1435). Only an actual
child exception interrupts the loop; do not turn a normal 99 into `failedChild`.
Roll back the attempt/shared uncommitted writes for exceptions, including
batch/detail versions and audit. Independently journalled AUTO_NUMBER reservations
and explicit script commits are intentionally not undone by a later rollback.

Finally remove the R10 dependency/disabled UPDATE reason and run the integration
full gate. Add grouped UPDATE/actual follow-up E2E assertions to
`tests/e2e/batch-grouping.spec.ts`; this branch's browser tests exercise the already
connected definition/input/prompt/restore contract rather than claiming a disabled
UPDATE is end-to-end working. R10 is concurrent integration work, not an external
blocker and not grounds for promoting this isolated branch by itself.

## Additive adapters and shared-file merge notes

- `packages/model/src/batch-grouping.ts`: canonical `batchFields`, old-save native
  fallback, configuration validation, editable batch fields and stable grouping.
- `packages/storage/src/application-batch-grouping.ts`: initialization, input,
  prompt/list mapping, CHECK and grouped insert/AU/AC/follow-up orchestration.
- `application-runtime.ts`: `applicationPrepareBatchFields` shares the same
  hidden-reference plan as BC and creates initial batch objects without scripts,
  DB reads/writes or number reservation. Appended `applicationBatchReferences` and
  `applicationBatchInsert` adapters reuse reference steps, typed persistence,
  AUTO_NUMBER/auto-detail numbering, constraints, versions and audit. Create defers
  AC; it is not an XF200 function invocation and does not repeat BC.
- `application-rule-execution.ts`: additive `setBatchFieldScope` distinguishes
  BatchField objects from XF110 detail columns and selects sublist bindings.
  BatchField globals remain available to AU only within the sublist; assignments
  are collected back to shared batch state. PREV restores main bindings without
  discarding batch objects. Globals and `getFieldObjectByID` share the active map,
  with batch precedence for duplicate names only in the sublist. Batch activation
  keeps the active detail map: BC/reference/AC see the same detail objects last
  selected by BU/AU. Batch scripts can mutate these live objects, but do not copy
  them back into detail row snapshots (native batch runScript versus detail
  runScript:6924–6943,7639–7674). The BatchField old getter is current value,
  old setter is inert, and changed status is false.
- Candidate actions do not run BC/reference scripts. VALUES/KUBUN prompt lists
  accept scalar codes; only record-reference lists accept authoritative list offers.
  BatchField prompt GET applies only on 00, with RETURN_TO handled first.
- `application-execution.ts`: additive batch-input dialog property, NEXT initialize,
  batch-field prompt/list branches and rejection of batch payloads on other dialogs.
  Keep R10's update branch when combining. The remaining dependency text now names
  R10 correctly; R10 should remove it at integration.
- Shared model/import/editor changes add optional canonical `batchFields`; unknown
  function/field metadata and the source tree remain intact. Canonical empty lists
  override retained raw XML. No schema migration discards old user content.

## Criteria and source evidence

Read-only pinned `XF110_SubList.java` (Driver 1.3.34): setup 546–760; batch initial
values 838–885; BC/reference sequence 1050–1101; validation/update/AC/follow-up
1316–1464; duplicate keys/key breaks 1464–1552; native comparator 5685+; batch
fields/null checks 3466+; batch table insert/numbering 6680–6801; detail Refer-to-batch
links 7310–7350 and generated link assignments 7417–7460. The distributed 1.3.36
Function110 manual headings are mapped in `docs/inventory/manual-coverage.json`
(1803+); the full original HTML is not present in this worktree's source mirror.
No original-source edits or claims of binary compatibility verification.

| Criterion | Implementation/evidence in this branch |
| --- | --- |
| 1 | Model/import/editor controls, configuration and definition diagnostics; `packages/legacy-import/src/batch-grouping.test.ts` covers round-trip, unknown metadata, old-save fallback/canonical precedence. |
| 2 | `BatchGrouping.initialize/check/update`, common numbering/persistence adapters; grouping tests cover multiple/equal/composite/string keys, typed generated keys, protected detail links, no numbering on CHECK, unrelated IDs. |
| 3 | Helper + adapters preserve BC/reference, insert before detail/AU, all AC afterward; tests assert ordering and BC→AC field identity; detail/AC/child failures roll back batch/detail audit/versions. |
| 4 | Checkbox/input wired to common replies, common prompt child stack tested on/off/cancel/waits/replays. Follow-up helper receives the common `invoke` callback at the R10 integration hook; module tests cover keys, off, waits, normal cancel, 99/throw. |
| 5 | Unit/API tests in `application-batch-grouping.test.ts`, two different definitions at 440px in `batch-grouping.spec.ts`; definition save/reload, batch values and checkbox restore, common child prompt wait/reload, and no writes on EXIT. Whole-update/browser conflicts and actual follow-up stack require the combined R10 integration gate. |
| 6 | One additive companion and exact above hook; no competing detail implementation. |

## Review 1 dispositions (RV-01–08)

Verified the pinned source before changes: combo dispatch 8069–8130 and candidate
operations 8041–8061; prompt reply gate/routing 8531–8577; hidden fields and chained
references 673–740; shared binding 531–543; internal key strings 3639+, 6782 and
XFUtility XFHashMap 2773–2807; old-value contract 3706–3714; key-only AC and ignored
follow-up return maps 1415–1435; exception rollback/close 984–998; Session 2944+.

All eight blocking findings have source-backed regressions in
`application-batch-grouping.test.ts`. RV-01/02/04 also have browser regressions in
`batch-grouping.spec.ts`. Normal-99 failure expectations were replaced with the
native contract (all generated keys called, ordinary maps ignored); thrown-child
rollback assertions remain. No approved product deviation is claimed.

- RV-01: scalar VALUES/KUBUN dispatch and code validation, primary and reference.
- RV-02: no candidate BC dispatch; BC event counts and DB/audit/session effects;
  real BC script failure rolls back and ends the invocation, not a damaged VM retry.
- RV-03: shared lexical identifier analysis, BC/AC hidden fields and chained keys.
- RV-04: 00/10/21/99 plus self/MENU RETURN_TO tested via actual common prompt child.
- RV-05: internal key strings, with large BIGINT and composite keys (no Number path).
- RV-06: insertion/AU state is shared; AC resets only keys and accumulates non-keys.
- RV-07: BC/AU/AC old-value getters/setters/change status match BatchField semantics.
- RV-08: normal 99 is not an exception; all key calls continue. Real exceptions fail.

R10's connection/full integration gate remains as above. No R21 changes or claims
about its missing AddRowList source evidence are made in this bounded R11 fix.

## Review 2 disposition (RV-09)

RV-01–08 remain resolved per the independent second review of `3f987bcdac51`.
The new RV-09 binding leak was reproduced and fixed, not parked. Pinned
`XF110.java:714–719,2033–2045` owns main bindings separately from
`XF110_SubList.java:531–543,2732–2739`; BatchField priority is sublist-only.

- The VM tracks the bindings actually exposed, including batch-only names, and
  restores the retained main/sublist map on stage changes. PREV detaches batch
  globals immediately; the next main read uses its own shared-alias column object.
  Re-NEXT reuses the batch objects and input/checkbox state. No batch state reset
  or application-ID dispatch was introduced.
- `application-batch-grouping.test.ts` adds the review's shared `category.NAME`
  Alpha → PREV/fresh all-row read → Beta → PREV/fresh read → Alpha API case.
  It extends RV-06/07 with main/sublist switches, batch-only global removal, active
  `getFieldObjectByID` identity and the existing three-AU/two-AC cumulative state
  and old-value assertions. Before the fix the stage regressions failed; the
  diagnostic log is `.orchestration/rv09-red.log` (outside Git).
- `tests/e2e/batch-grouping.spec.ts` adds the same shared-alias refresh/re-NEXT
  sequence at 440px, with main NOTE values and retained input/checkbox checks
  after reload. No R10 UPDATE success or native binary comparison is claimed.

This is implementation self-check/disposition, not a third independent review.
The combined R10 UPDATE/follow-up connection and integration full gate still belong
to the coordinator's integration step above; they are not an external blocker.
R21's missing native AddRowList evidence remains a separate external blocker and
was not used to defer RV-09. GUI/Mac/restart recovery remain unverified.

## Review 3 disposition (RV-10)

The independent third review of `06127bda2117` confirmed RV-01–09 and identified
RV-10: activating batch BC/AC discarded the current detail bindings. The minimal
NEXT and module probes both reproduced `missing detail field` before the fix;
`.orchestration/rv10-red.log` retains those diagnostic results outside Git.

Source recheck: `XF110_SubList.java:531–543` registers batch and detail together;
`:766–789,1247–1314` reads all checked detail rows before batch initialization;
`:2722–2739,6924–6943` uses those same bindings in batch scripts. The last selected
or updated detail objects remain available during BC/AC, while batch fields take
precedence over duplicate names. No table-ID or application-name dispatch is used.

- Guest activation now distinguishes batch scope explicitly and never replaces
  the active detail map with it. Globals, `getFieldObjectByID` and dynamic scripts
  use the composed detail-plus-batch map. PREV still restores main-only bindings.
- Holistic inspection also found that first-NEXT detail BU previously lacked the
  constructed batch objects. `prepare` now allocates primary and required hidden
  reference fields before BU, retaining existing objects/state and dispatching no
  BC or reference reads. The existing BC event order is unchanged.
- Unit/API regressions cover normal NEXT, BC/reference/AC lookup and identity,
  hidden/null detail fields, batch availability before first BU, live BC/AC detail
  mutations without rewriting row snapshots, input activation/dynamic access,
  same-table duplicate names, stage restore, row-scope transfer, and BC input
  waits with confirm/cancel and replay. Hidden chained-reference preparation is
  tested without BC execution. Prior old-value and cumulative AU/AC tests remain.
- The 440px RV-09 browser refresh/re-NEXT test now also runs BC detail lookups and
  displays the active detail ID, while preserving its original main-row/input/
  checkbox/reload assertions.

This is implementation self-check, not another independent review. R10 connection
and the integration full gate remain coordinator work; R21 native AddRowList
source absence remains independent. No fixable binding finding was parked.

Verification is the committed revision's `.scratch/gate/<sha>.json`, not an
independent review. Promotion remains the coordinator's responsibility after the
combined implementation and integration gate, never `verified` here.

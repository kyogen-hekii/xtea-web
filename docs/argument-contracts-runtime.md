# R30 — argument/return Map contracts

## Checked source matrix

[driver-argument-contract-reference.json](inventory/driver-argument-contract-reference.json) records all eight function types, reserved keys, starting/closing codes, consumption timing, copy/sharing and type-specific keys. Basis: public Driver 1.3.34 at `6c077773b74c6d7dbcc253835cf8d347e4ffb1ef`; distribution target 1.3.36. Instance help positions are retained in [manual-coverage.json](inventory/manual-coverage.json) and [details.md](inventory/details.md). The supplied read-only source copies include the Java implementation, not the full distribution HTML; the matrix explicitly cites indexed help positions rather than claiming a fresh HTML comparison.

Existing comparisons: [header execution](inventory/driver-header-execution-reference.md), [return routing](inventory/driver-return-routing-reference.md), [column values](inventory/driver-column-value-reference.md), [buttons](inventory/driver-button-reference.md). In particular, the three header action probes distinguish mutation of the **argument** Map from the child's **returned** Map. The public HashMap type itself exposes live collection views; the previous Web keySet snapshot did not.

## Implementation

- Shared guest Map adapter: getters, mutation, shallow putAll/clone, null versus absent, zero/empty values, live key/value/entry views, iterator removal, entry setValue and structural-change diagnostics. Java 8 default collection operations are available. Ordering is unspecified, not an emulation of Java HashMap bucket order. Hash/equality helpers use guest scalar types (Number as Double, tagged Long as Long) and stable opaque object identities. Java host reflection and monitor facilities are not collection APIs.
- Arguments/returns crossing VMs carry an internal reference graph separately from their JSON values. Map getter identity, start-copy value aliasing, held object/array/nested Map/Long references, child mutations (including objects later removed from the Map) and returnMap replacement survive suspension. Graph IDs never enter public results or business storage. Serialization diagnoses non-string keys, cycles, undefined/function/symbol/bigint/nonfinite values instead of silently dropping/coercing them. Non-string/null keys remain distinct in script-only Maps, but the JSON runtime boundary requires string keys.
- `instance.callFunction` shares the argument Map, mutates its existing object on return, replaces the returnMap object and returns void, as in Java. `session.executeFunction` returns a Map, accepts Map/null arguments, shares the supplied Map but neither replaces the instance returnMap nor applies instance routing. Test fixtures which previously tried `putAll(void)` now call the void API correctly.
- XF100 read rules receive the **full** argument Map, not just filters. Successful nonempty listing consumes INITIAL_MESSAGE from both Maps; an empty listing consumes neither. Its rule Map changes and return deletions are retained through subsequent queries, replies and recovery. Reserved-key diagnostics run before releasing the selection savepoint.
- XF200 and XF300 consume INITIAL_MESSAGE from the current argument Map after initialization rules, retaining the return copy. Null and empty are explicit blank messages. Non-String values are diagnosed. Header disabled-list consumption remains non-null-only and preserves the return copy; control enforcement is unchanged.
- XF200 button CALL copies arguments, removes INSTANCE_MODE before extras, adopts **only** the child code, rereads on 10/20 and displays explicit non-null messages (including empty), otherwise the native code message. It uses existing routing primitives, without redesigning R29 routing. CALL buttons use the existing numbered/disabled-button enforcement path; no keyboard or focus policy is added.
- Header child messages and final launcher/menu messages use the existing source-backed return-code message fallback, without replacing explicit empty strings. XF000 close records nonempty returned messages. Missing/null/object RETURN_CODE is a visible diagnostic, not silently repaired; valid scalar codes (including numeric zero) remain unchanged.

R28 owns prompt exchange/mapping; R29 owns frame routing/lifetime; R31 owns keyboard/focus and disabled-control enforcement. These changes only add shared transformations and wire up available CALL behavior.

## Checklist disposition

| R30 criterion | State | Evidence / remaining dependency |
| --- | --- | --- |
| 1. Script Map inventory and coherent adapter | Implemented | Shared Map/transfer adapters; storage Map/view/reference/serialization tests |
| 2. Type-specific reserved-key matrix | Implemented | Checked JSON above, covering all eight types, no assumption of uniform consumption |
| 3. Missing contracts on available types | Implemented for ordinary XF000 and XF100/XF110/XF200/XF300/retained XF310; blocked only for absent operations below | Shared script calls, XF200 button CALL, header HEADER/CALL/ADD, type-specific consumption, return replacement/deletion and messages |
| 4. Storage/browser tests and invariants | Implemented for available types; blocked for absent owning runtimes | `packages/storage/src/application-argument-contracts.test.ts`, `packages/storage/src/application-argument-review.test.ts`, `packages/storage/src/application-retained-argument-contracts.test.ts`, existing execution/header/record/batch/aggregate/routing/Long/transaction suites, `tests/e2e/argument-contracts.spec.ts` |
| 5. Concrete dependency enumeration | Implemented | Below |

Verification artifact: after committing, run `npm run gate -- --spec tests/e2e/argument-contracts.spec.ts` on a clean tree. Authoritative verdict: `.scratch/gate/<commit-sha>.json`. This is implementation self-check evidence, not independent review or distribution verification.

## R30-RV-01/02/03 repair self-check

All three review counterexamples were reproduced before the repair. The new regression suite initially failed on premature commits, duplicate values remaining, and equivalent boxed Long lookup; these are measured implementation self-checks, not a new independent reviewer verdict.

- **RV-01:** XF100/XF300 native `closeFunction` dereferences the final code before commit (`XF100.java:833–836`, `XF300.java:1169–1172`). Shared automatic-close validation now runs before any commit, including cancellation, EXIT, NULL, routed button/link/filter calls and row/RETURN_ROWS paths; XF200 save uses the same guard. Explicit script commits remain independent of transient return maps. Native row replies still construct valid codes before validation. Only the **string** `99` skips automatic commit, without scalar coercion; XF100 NULL retains that code. Earlier explicit checkpoints remain durable.
- **RV-02:** `values().removeAll` visits every target entry rather than removing once per supplied value. Duplicate zero/empty/null/equivalent Long values, self-removal, another live input view and still-attached sibling views are covered.
- **RV-03:** non-string keys use the same equality as views/default operations, including boxed Long integer equality (also `0`/`-0` Long text), while retaining the original key on overwrite. Numeric guest keys retain Double signed-zero/NaN semantics; Long and Number keys remain different types. Script-only key support does not relax the string-key JSON boundary.

Public collection-contract cross-check: supplementary OpenJDK 8 source tag `jdk8u402-b06`, `AbstractCollection.java:370–382`, `HashMap.java:568–584,630–662,814–847`, `Long.java:1074–1079`, `Double.java:797–801`; stable source URLs are in the checked matrix. This is source inspection, not a Java/distribution execution claim. The nonblocking XF300 matrix wording is corrected to distinguish HEADER/CALL-30, HEADER-20, CALL-10/20 and ADD-10 propagation from ordinary unadopted child codes.

Regressions: `packages/storage/src/application-argument-review.test.ts` asserts business rows, revision tokens, audit/history, published session attributes and commit counts across missing/null/object codes on available screen close paths, plus valid row-code repair and explicit checkpoint controls. `tests/e2e/argument-contracts.spec.ts` adds XF100/XF300 failed-close reload/replay checks with durable values/revisions/session unchanged. The prescribed clean-tree gate remains the authoritative terminal artifact above; no ledger, source-copy, deployment or delegation changes.

## Exact owning-runtime blockers

1. **R22 — XF310 header DELETE operation absent.** Retained detail deletion through REMOVE_ROW followed by SAVE is available and returns20; it is not an owning-runtime blocker. Only header DELETE→30 (`headerRecordDeleted`, `XF310.java:1074–1075`) remains blocked on its absent operation.
2. **R21 native ADD_SELECTED evidence absent.** Web candidate additions exist, but `rowAdditionProblems` still exposes the missing native exchange-attribute evidence. This does not block mapped CALL_TO_ADD, which is tested on the retained frame. No new owner dependencies are invented.
3. **R15/R16 and R23/R24 — XF290/XF390 output invocation runtimes absent.** Cannot produce FILE_NAME with00, cancellation01/error99, or validate nested argument/return mutation in real PDF executions.
4. **R02 — XF000 timer/console runtime absent.** Ordinary XF000 is complete here. The visible-console-only runScript branch that consumes nonempty RETURN_MESSAGE and its repeated-execution/reinitialization contract require that owning runtime.

## Batch 4/4 retained-owner resumption

Read-only inspection: sibling worktree root `.orchestration/sources/XF110.java`, `XF310.java` and the pinned source tree; prior report `docs/review/reports/R30-074115da.md`. The initial resumption preserved shared Map internals; the RV-05 follow-up below connects Map content equality. No ledger, original source, deployment or delegation changes.

- XF110's message consumption is conditional on an editable filter, accepts null/empty, retains its initial return copy and does not reuse XF100's later nonempty-list consumption. The no-editable-filter path preserves even non-String values as ordinary arguments. INITIAL_MESSAGE introduced by a read script stays in the argument Map.
- XF310 consumes the current argument message after header/detail rules by reading/removing only that key inside the guest VM, without serializing unrelated Map accessors or rebuilding held references. It leaves the initial return copy unless rules replaced/deleted it. Ordinary close preserves adopted codes (including numeric zero) and diagnoses missing/null/object codes; no repair or automatic close commit. Native cancellation displays/logs its diagnostic without manufacturing a RETURN_MESSAGE in either retained owner.
- CALL_TO_ADD uses a fresh mapped argument Map with self RETURN_TO after mapping; child argument changes and returned Map/code/message are not adopted. Only String00/10 add rows. Exact Long and zero are supported; empty scalar outputs are omitted for defaults, missing/null outputs diagnose. Existing literal separator and malformed-vector validation policy remains explicit in the source matrix; the native StringTokenizer character-set difference is not hidden or treated as an absent runtime.
- Tests cover nested shared Map/held-object identity, returnMap replacement/deletion, zero/empty/null, source-specific message consumption, mode/disabled-list retention, invalid message/code diagnostics, UPDATE20, CALL_TO_ADD00/10/cancel99, durable rows/revisions, unchanged session attributes, retained parent drafts, reload and reply replay. Prior Map/view regressions remain unchanged. R29 frame routing and R31 keyboard/enforcement remain separately owned.

Criteria 1–2: implemented (preserved adapter + extended checked source matrix). Criteria 3–4: all available owners implemented/tested; only the concrete absent paths above remain dependency-blocked. Criterion 5: completed dependency enumeration; item is not promoted here. Self-check artifact is the clean-tree task gate `.scratch/gate/<fixed-sha-prefix>.json`, reported with the worker SHA; no independent-review claim.

## R30-RV-04/05/06 repair self-check

All three blocking findings were reproduced with failing regressions before behavior changes (`.scratch/r30-rv040506-before.log`); these are implementation self-checks, not an independent reviewer verdict.

- **RV-04:** `XF110_SubList.java:973–982` displays the cancellation diagnostic and returns EXIT without changing the current returnMap. SubList cancellation now preserves assigned/adopted numeric0 and String99, and preserves missing/null codes for visible close diagnostics. XF110 main still sets01. Storage tests check conditional caller checkpoints against all business rows, versions, audit and session state plus exact reply replay. Browser tests cover reload before NEXT/cancellation, parent writes/revisions/session and replay.
- **RV-05:** shared equality now invokes content equality only for ScriptMap pairs. Nested Maps, Map values/keys, conditional remove/replace, entry/value live views and hash consistency use this comparison. Plain objects remain reference-only (no arbitrary equals duck-typing); Long/Double, signed zero/NaN and distinct Map/held-object identity survive suspension. RV-01/02/03 regressions are retained.
- **RV-06:** `XF200.java:916–930` separates diagnostic display from returnMap. `requestClose` changes the mode-specific code only; cancellation logs the diagnostic without manufacturing or overwriting RETURN_MESSAGE. Storage tests cover DISPLAY/EDIT/ADD/COPY and absent/empty/null/existing messages. Browser rule waits/reload/replay cover both absent and existing messages with unchanged durable rows.

Regression suite: `packages/storage/src/application-argument-resume-review.test.ts`; browser cases in `tests/e2e/argument-contracts.spec.ts`. Commit then run the clean-tree prescribed task gate; the terminal SHA and `.scratch/gate/<sha-prefix>.json` are returned by the worker. No fixable findings parked, ledger edits or delegation.

Original 1.3.36 comparison of newly added cases, Windows/Mac recovery evidence and full product compatibility remain verification work, **not implementation blockers**. ADR0006 floating-text differences are unchanged. No ledger, original source, deployment or routing-policy changes.

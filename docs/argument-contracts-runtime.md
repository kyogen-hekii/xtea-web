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
| 3. Missing contracts on available types | Implemented for XF000/XF100/XF200/XF300; blocked for absent owning runtimes | Shared script calls, XF200 button CALL, header HEADER/CALL/ADD, type-specific consumption, return replacement/deletion and messages |
| 4. Storage/browser tests and invariants | Implemented for available types; blocked for absent owning runtimes | `packages/storage/src/application-argument-contracts.test.ts`, `packages/storage/src/application-argument-review.test.ts`, existing execution/header/record/routing/Long/transaction suites, `tests/e2e/argument-contracts.spec.ts` |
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

1. **R20/R21/R22 — retained XF310 execution runtime absent.** Existing aggregate CRUD is not a suspendable XF310 invocation. Cannot execute INITIAL_MESSAGE argument-only consumption, initial21/closed20/header-delete30, disabled-button retention, CALL_TO_ADD self RETURN_TO with00/10 and mapped/ListSeparator rows, or nested map/code/message returns on an editable detail frame. Shared adapters are ready; do not claim aggregate CRUD proves these contracts.
2. **R09/R10/R11 — XF110 bulk-update invocation runtime absent.** Cannot exercise initial21, argument-only INITIAL_MESSAGE consumption, update20/SubList RETURN_MESSAGE, batch argument propagation or nested returns on its selection/editing frame.
3. **R15/R16 and R23/R24 — XF290/XF390 output invocation runtimes absent.** Cannot produce FILE_NAME with00, cancellation01/error99, or validate nested argument/return mutation in real PDF executions.
4. **R02 — XF000 timer/console runtime absent.** Ordinary XF000 is complete here. The visible-console-only runScript branch that consumes nonempty RETURN_MESSAGE and its repeated-execution/reinitialization contract require that owning runtime.

Original 1.3.36 comparison of newly added cases, Windows/Mac recovery evidence and full product compatibility remain verification work, **not implementation blockers**. ADR0006 floating-text differences are unchanged. No ledger, original source, deployment or routing-policy changes.

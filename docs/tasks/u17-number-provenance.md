# U17 — 共有数値由来の実装調査

## 終了（2026-11-04、D12(c)）

ユーザーの判断で、仕様を変えた。Webの数値は整数・小数（JavaのInteger/Double）を区別せず、原版との差は意図的な仕様差として合わせない。

- このタスクの実装（エンジンの改造版、スクリプト全体の変換）は行わない。
- 以下の調査記録は、差の根拠として残す。
- 規則と許容しない差: [ADR 0007](../adr/0007-web-numbers-without-java-boxing.md)。
- 決定: [M1の判断待ち事項](../milestones/m1-decisions.md) D12。
- R17の条件6は、ADR 0007の規則で実装する作業として選定できる。

## Batch 1027b1 resumption

Own the whole unresolved provenance prerequisite, not the parked R17 key UI. Investigate a semantics-preserving Java-free engine/provider or whole-script provenance implementation. Do not change ordinary ECMAScript values or leak tags into public values/user keys; no literal/value/script-name heuristics. Coordinate with S03 binary worker by keeping this investigation in dedicated research/probe modules unless a complete shared contract is demonstrated.

1. Cover literals/conversions/operators, functions/branches/local joins, arrays/maps, executeScript/dynamic eval, host exact Long, DB/native values and external JSON unknown provenance. Source XF000.java:280–292,471–497; XF300.java:1260–1301,3489–3538,5293–5338; XFUtility.java:360–371.
2. Extend the existing 110 observations/39 fixed assertions with candidate verification; preserve Integer(0)/Double(0.0), NULL and precision without altering typeof/arithmetic/comparison/stringification or Map identity.
3. Cover retained waits/nested calls/map copy/rollback/reload and shared RuleExecution. A partial sidecar does not resolve U17. If an engine/provider choice needs a concrete product decision, document tested feasibility and recommended option; do not pretend lack of implementation is an external blocker.
4. Record exact source/behavior evidence, criteria disposition and remaining work. No ledger edits, recursive delegation, original-source edits or R17 candidate cherry-pick.

Impact planning: shared execution and field/evaluator consumers require application-execution/field/evaluator units, execution.spec.ts and header-read-count.spec.ts if production bridge changes. Before focused selection, search direct callers and write exact change/consumer/test table including existing operations; research-only browser exclusions need evidence. Commit cleanly and run focused gate for changed executable tooling/production with exact relevant specs, or docs tier for docs-only. Return SHA and gate JSON; full integration remains coordinator-owned.

## U17-RV-01 follow-up — reject read-only global declarations in the research compiler

Independent report `../.orchestration/1027b1-u17-review1.md` identified one blocking research-tool issue at `7996a7c`. Reproduced with the actual `runPlainSubset` and `runShadowSubset`: for `var Infinity=0; capture('value',Infinity)` the original global script returns numeric Infinity but the IIFE emits Integer 0. `NaN` and `undefined` likewise become 0. Top-level **function** declarations with each of these names throw `TypeError` in the original global script but produce an ordinary local function under the wrapper. All six prior results are in `../.orchestration/1027b1-u17-rv01-reproduction.json`; the targeted pre-fix test exited 1 with six failures in `../.orchestration/1027b1-u17-rv01-red.log`.

The shared `compileShadowSubset` guard now rejects top-level `var` and function declarations for `Infinity`, `NaN` and `undefined` before either `runPlainSubset` or `runShadowSubset` allocates a VM. The existing recursive statement check also rejects branch/hoisted declarations; this restriction is **research-only**, not a platform-level reserved-name rule. Function-local variables and parameters with these names remain valid and produce identical plain/shadow values. A pristine QuickJS descriptor survey independently finds exactly these three non-configurable, non-writable global properties; prior harness names (`capture`, `Number`, `String`, `Object`, `globalThis`) remain guarded. Existing 47 native comparisons and prior assertions are preserved. The fix does not solve general global/eval semantics or U17 itself.

### Review-fix change → direct consumer → test impact

Before focused selection, searched all callers of `compileShadowSubset`, `runPlainSubset`, `runShadowSubset` and the affected shadow compiler; only the two research execution helpers and `packages/storage/src/number-shadow-experiment.test.ts` consume it. No production or browser code imports this module. The review-fix diff changes only the experiment, its unit tests, and this task record. The continuation and original impact tables below also cover the rest of the branch's diff against main.

| Changed surface | Direct consumer / analogous path | Exact evidence and selection | Exclusion / remaining risk |
| --- | --- | --- | --- |
| Shared compiler top-level declaration guard | `compileShadowSubset` directly; `runPlainSubset` and `runShadowSubset` both compile before VM allocation. Existing literal/function and 29/18 fixture consumers remain accepted. | `number-shadow-experiment.test.ts`: `RV-01 rejects a top-level var...` and `RV-01 rejects top-level function...` for each of the three read-only globals; both helpers and compiler must reject. Original QuickJS global script is independently executed to assert actual value/type or `TypeError`; focused affected units. | No product runtime/UI is changed. The tool remains a restricted research prototype, not a general semantics-preserving compiler. |
| Analogous hoisting and legal shadowing | Top-level declarations within `if` blocks; local variables and parameters with the same names; previously guarded `capture`, `Number`, `String`, `Object`, `globalThis`. | `RV-01 rejects hoisted...`, `RV-01 preserves function-local shadowing...`, descriptor survey, and `existing wrapper-global guard...` for var/function forms in `number-shadow-experiment.test.ts`. Existing 47 fixture comparisons and unsupported-syntax cases still run. | Local bindings are intentionally **not** blanket-reserved; native/original fixture inputs did not change. |
| Unchanged existing XF000 / XF300 lifecycle paths in the full branch diff | Earlier research tests exercise retained rules, Map copy, waits, rollback and recovery; `execution.spec.ts` and `header-read-count.spec.ts` are existing browser consumers. | Existing `number-provenance-provider-probe.test.ts`; focused `execution.spec.ts` cases `launcher resumes nested dialogs...` and `cancelling a launcher dialog...`, plus `header-read-count.spec.ts` `ordinary XF300 key selection...`. | These are baseline lifecycle smoke checks, not evidence that the research compiler carries production provenance; no bridge/control/label changed. |

Focused selection: `tests/e2e/execution.spec.ts` and `tests/e2e/header-read-count.spec.ts`, grep `launcher resumes nested dialogs|cancelling a launcher dialog|ordinary XF300 key selection`. The passing review-only JSON is `.scratch/gate/<12-char-commit>.focused.json`; full integration and independent re-review remain coordinator-owned.

## 1027b1 continuation — native oracle restored; bounded whole-script experiment

**Research only; U17 is not implemented.** The user supplied U04's checksum-verified Temurin `1.8.0_504-b01` JDK at `../.orchestration/analysis/u04-1027b1/jdk/jdk8u504-b01`; see `../u04-1027b1/docs/tasks/U04-evidence.md`. The original 110-observation/39-assertion probe was rerun with the distributed Driver/Derby and pinned source/help in a scratch lab: all 110 native observations compare deep-equal to the committed reference, with Driver JAR, source and help hashes equal. Results: `../.orchestration/analysis/u17-1027b1/native-baseline-rerun.json`. This supersedes the earlier statement that the JDK was unavailable.

### Native extension and concrete decision

`tools/verify-number-shadow-oracle.ts` compiles the isolated `NumberShadowOracle.java`, executes four ES5 fixture scripts in the **actual** checksum-pinned Nashorn JAR, and validates the exact 79-ID inventory and 28 independent fixed class/value/bit assertions. It separately reruns the 28 extended cases in a fresh engine and requires every observation to match. `docs/inventory/number-shadow-oracle.json` is the checked-in result, SHA-256 `207e7a3a19877e3f5f68e10b9e423186d42f8ed58381fef2898c8e4e4eb9c734`; an independent repeat is byte-for-byte/data-equal in `../.orchestration/analysis/u17-1027b1/shadow-oracle-repeat.json` and `oracle-repeat.log`. JDK `nashorn.jar` SHA-256 is `6cd59867860324c890ce0c3af4ed352be9987597068fdd87b9408c03a3c23d03` (U04 records the verified JDK ZIP). Java is research-only, not a Web dependency. Reproduce with `node --import tsx tools/verify-number-shadow-oracle.ts <jdk8-dir> <scratch-output.json>`; it hashes inputs before/after and uses fresh temporary classes.

The 79 include 47 scripts supported by the prototype and 32 additional native observations of direct/indirect eval, re-entrant `engine.eval` (**not** the original Driver `executeScript`), later independent eval in the same engine, shared values, arrays, real `HashMap`, exact host Long, JSON and caught exceptions. Besides the 28 fixed assertions, 51 are retained observations, not independently fixed assertions. Native `JSON.parse('0')` and `JSON.parse('0.0')` both yielded Integer in these cases; this is a *script JSON.parse* observation, not permission to infer class for external JSON sent to the Web. A real Java `HashMap` stores Integer(0) and Double(0.0) as **two** keys; ordinary JS `Map` has one numeric key. ScriptMap compatibility therefore needs private provenance-aware Java-map key handling without changing ordinary JS Map identity.

**Concrete conflict:** `var a=[1]; a[1]=-0; 1/a[1]` yields **positive Infinity** in both fresh native runs, and the captured element is `Integer(0)`; a direct scalar `1/-0` yields negative Infinity. The same script in the installed QuickJS yields **negative Infinity**, retaining `-0`. The pinned Adoptium JDK source at `1358e1b273e2` explains this: `runtime/arrays/IntArrayData.java:225–252` writes representable doubles into an int array, while `runtime/JSType.java:355–374` expressly includes negative zero in `isRepresentableAsInt`. The actual JDK JAR's `javap -c -p` (`../.orchestration/analysis/u17-1027b1/IntArrayData.javap.txt`) shows the matching representability check and `d2l/l2i` store. Thus exact original arithmetic for this input and an unchanged ECMAScript `-0`/arithmetic invariant cannot both hold in the same execution. Merely carrying a class sidecar cannot reconcile the observable reciprocal. This is a **specific product-contract decision**, not a missing-JDK or generic engineering blocker.

Recommended disposition under the user's current explicit no-value-change requirement: preserve ordinary ECMAScript behavior and keep this incompatible native corner and U17 visibly unresolved; do not silently normalize zero or ship an approximation. Options requiring explicit product authorization are (a) a narrowly documented native-compatibility mode that changes this JS result, or (b) a stated exception to exact native arithmetic for this edge. A private class-only tag preserves Web `-0` but still differs from native arithmetic; it is not full parity. No option is implemented or accepted here.

### Tested source-compiler route and remaining engineering

`tools/number-shadow-experiment.ts` is a **non-production**, fail-closed proof of concept: it parses a narrow ES5 subset with the existing project `acorn`, executes ordinary expressions once in QuickJS and emits separate lexical shadow state. It handles integer/Double literals, proven-safe direct arithmetic, globals and executed branches, pure function return widening and local joins, parameter subtraction, constant object properties and mixed numeric array literals. It matched native **class, value, `typeof` and signed-zero** in all 29 `number-shadow-cases.es5` and 18 separately varied `number-shadow-variant.es5` cases; the exact same 47 ordinary outputs match unmodified QuickJS execution, including equality/stringification/object identity. This is actual tested feasibility for that subset, **not** a general semantics guarantee or a candidate for enabling production.

A further exploratory sweep varied ten literal values across direct/variable/function/identity, mixed array and mixed-return contexts. All 240 generated supported programs matched the native class/value/`typeof` in that run; this is not a fixed acceptance suite or evidence for unsupported syntax. Reproducible generated input, per-program sources, native outputs and mismatch list are retained under `../.orchestration/analysis/u17-1027b1/generated-*`; SHA-256 of `generated-programs.es5` is `46c22d755f290ab80923d558631c1ac7969c38a958b1b13725d4a562901c543b`, `generated-native.json` is `e306b5f78b523c6970d0e546c94c9ae80af0fb8c186531afb4aa394a9f4fe0fd` and `generated-mismatches.json` (empty array) is `4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945`. Native ran the combined generated script in one engine; the candidate ran each program in its own fresh context.

The compiler rejects the entire script before VM execution for eval/host calls, effects/aliases, array or object mutation, arbitrary optimistic arithmetic, loops and other unsupported syntax. Its isolated IIFE, helper names and pristine builtins would change global scope/reflection/direct eval and therefore cannot be used for arbitrary scripts. The extended native script is explicitly rejected; the previous 110-case oracle is not claimed to pass this subset compiler. It does not implement full exception, transaction, wait/reload, map/Evaluator/TableOperator/field/DB or host Long/NULL provenance. No metadata is added to ordinary values, user keys or product code. There is no production import, no S03 binary-carrier overlap, and no R17 patch.

The source audit backs the prototype's type joins and also shows why broadening it is substantial: `LocalVariableTypesCalculator.java:96–104,437–470,816–829` describes control-flow local joins and return-type widening; `LiteralNode.java:616–646` computes a common array element type; `OptimisticTypesCalculator.java:59–61,218–236`, `BinaryNode.java:520–582` and `Compiler.java:113–144` describe program-point optimism, deoptimization and callsite types. These files were read from the exact Adoptium `jdk8u` source commit named in the JDK release, downloaded read-only to `../.orchestration/analysis/u17-1027b1/nashorn-source/`. SHA-256: `LocalVariableTypesCalculator.java` `17c9e0802ee6c64db69af1a6d77c941febe804ccaed36433dc48ef55af584375`; `LiteralNode.java` `5c5f9407cec60338cef78f20905bdc1fec1304627cfe32c2fdeafdb5e560ea81`; `IntArrayData.java` `ffda40659bd866285fdde0c2fd2e43cb603e6c8c81a4ae232b4fd9e8dab3a5b4`; `JSType.java` `f43899ecd6e46db7385190ea2766db03164b936715ad722d5293bbd291f40fc7`. Raw paths are `https://raw.githubusercontent.com/adoptium/jdk8u/1358e1b273e2/nashorn/src/jdk/nashorn/internal/{codegen,ir,runtime}/...`. JDK source/build correspondence beyond the checked JAR disassembly is not asserted.

Recommended next engineering route is to continue toward a Java-free provider with VM-internal source-backed slot/array/object provenance and matching sync/Asyncify builds, using this compiler as an executable subset benchmark rather than connecting it to production. The installed `quickjs-emscripten` documents that C/WASM rebuilding requires Emscripten/make; no fork has been built or proved here. The source compiler alternative must explicitly solve global and lexical binding preservation, dynamic/direct eval, shadow-stack recursion/reentrancy, actual Java Map key equality, exception/deopt call history, supported ECMAScript syntax, Asyncify suspension and identity-preserving typed transport. Both need a shared host/field/Evaluator/TableOperator/DB/native/JSON contract, rollback/retry/recovery, all 110+79 reference cases and broad Windows/Mac/distribution tests. These are unfinished engineering tasks, not claimed external blockers; the specific `-0` compatibility conflict above requires the product decision. No independent review or full integration gate is claimed.

### Continuation change → consumer → focused-test impact

Searches covered the unchanged `scriptHostEnvironment` imports in `application-execution.ts:51,4081`, `application-rule-execution.ts:29,285`, `application-map-transfer.ts`, shared `ScriptFunctions`/`executeScript`/`mapGraph`, Acorn's existing consumers `packages/model/src/script-bindings.ts` and `definition-diagnostics.ts`, and existing `execution.spec.ts` / `header-read-count.spec.ts` test titles. This continuation changes only dedicated research tools, ES5 oracle fixtures, research JSON, dedicated tests and this task record; no product dependency, public label, UI, bridge or data schema changed. The previous impact table below still covers the original checkpoint files in the diff against main.

| Changed surface | Direct consumer or operation | Exact selected test/evidence | Exclusion / remaining risk |
| --- | --- | --- | --- |
| `number-shadow-experiment.ts`, closed-subset parsing, control joins, private shadow metadata, QuickJS execution | Only `number-shadow-experiment.test.ts`; Acorn is the existing model dependency, neither model parser nor production runtime imports this tool. | `number-shadow-experiment.test.ts`: two 29/18 native comparisons and original-vs-transformed values; unsupported syntax/side-effects rejected before VM; focused affected units. | Wrapper/global scope, arbitrary ES5, eval, mutable aliases, optimizer history and host operations explicitly unsupported; no browser behavior changed. |
| `NumberShadowOracle.java`, four `.es5` inputs, `verify-number-shadow-oracle.ts`, inventory and `docs/inventory/number-shadow-oracle.json` | Research verifier and unit-only reference; original Driver/JDK inputs read-only. | `number-shadow-experiment.test.ts` exact 79 IDs, hash checks, 28 fixed assertions, malformed/duplicate/bit rejection and `-0`/Java Map counterexamples; native repeat `../.orchestration/analysis/u17-1027b1/oracle-repeat.log`. | Native engine is injected/headless, not the complete Driver GUI/transaction; 51 results remain observations. JDK is not needed by gate children. |
| Existing XF000/shared `RuleExecution` and XF300 consumers, unchanged | The prior checkpoint's actual lifecycle units, nested wait/reload/cancel, retained header key/read. | Existing changed `number-provenance-provider-probe.test.ts` cases and focused `execution.spec.ts` `launcher resumes nested dialogs...` / `cancelling a launcher dialog...`; `header-read-count.spec.ts` `ordinary XF300 key selection...`. | Existing product behavior only: no whole compiler is connected, so these cannot demonstrate end-to-end provenance. Full unit/E2E regression remains integration-owned. |

Focused selection remains `execution.spec.ts` and `header-read-count.spec.ts` with grep `launcher resumes nested dialogs|cancelling a launcher dialog|ordinary XF300 key selection`. The review-only gate for this commit is `.scratch/gate/<12-char-commit>.focused.json`; the coordinator owns independent review/full integration.

## 1027b1 disposition — Java-free storage-tag candidate rejected, U17 still open

This is a research checkpoint, **not a complete shared provenance contract or a product change**. `tools/number-provenance-provider-probe.ts` tests the concrete candidate “expose the installed QuickJS WASM `JSValue` storage tag at the host boundary and use that as the Nashorn class.” It reads the committed oracle's actual script text, runs it in the installed QuickJS 0.32.0, and compares to the separately pinned 110-case native inventory. It checks the oracle hash and private 8-byte layout signatures and aborts on mismatch. `node --import tsx tools/number-provenance-provider-probe.ts` writes all 110 results and a rejected verdict, and exits **1**, not a successful acceptance, when any fixed case is mismatched or untested. The integer-tag-to-Integer mapping is an **experimental hypothesis only**, not a proposed rule or a runtime heuristic. No wrapper or metadata is added to ordinary guest numbers and no platform file imports the probe.

| Compared scope | Fixed native assertions | Exploratory observations | Meaning |
| --- | ---: | ---: | --- |
| matching class | 15 | 28 | These cases alone do not establish general compatibility. |
| different class | 13 | 33 | Candidate rejects: e.g. literal `0.0`, `Number(0)`, parameter subtraction, mixed function return/array and Map copy have the *same raw words* `[0,0]` as literal `0`, despite different pinned Nashorn classes. |
| host object class unavailable | 4 | 4 | Opaque stand-ins preserve the host object's `typeof` and numeric coercion for the script, but the candidate does not implement Java interop or identify Long/BigDecimal. |
| not run by this candidate | 7 | 6 | The 13 `db-host` observations require JDBC/native conversion and are not copied into candidate results. |
| **total** | **39** | **71** | The 71 remain observations, not newly promoted assertions. |

For all candidate values actually comparable, the measured numeric/null/string value, script `typeof` and zero sign matched the recorded observations; this is **not** a full ECMAScript equivalence suite, and JSON output reports negative zero separately as `negativeZero`. A separate Asyncify experiment observed the same collapsed words through a wait/resume, ordinary Map copy/object and numeric key identity, nested functions, direct/indirect eval and external `JSON.parse('0')` / `JSON.parse('0.0')`. It checked ordinary `typeof`, equality, arithmetic, `String`, JSON, negative zero and an exact-host-object string/coercion example. It did **not** run the original Driver for these added dynamic/lifecycle cases or implement `executeScript`; external numbers remain provenance **unknown**, not Integer merely because of the candidate's storage tag.

The new unit also exercises the actual shared `RuleExecution` shared script, `executeScript`, `ScriptMap.clone`, graph export/replacement, and a real XF000 parent/child wait, state lookup, duplicate reply, Map alias, exact Long transfer, explicit rollback and DB readback. These are measurements of **current value/lifecycle behavior**, not proof the rejected candidate preserves provenance. State lookup models the server side of browser recovery, not process restart. The focused browser cases below exercise actual reload/rollback and ordinary XF300 key lifecycle, but cannot assert an unimplemented provenance carrier. `application-long-transfer.test.ts` already documents the existing exact Long envelope/host box, which must not be generalized into wrappers for ordinary numbers.

### Source, alternatives and exact remaining work

- Pinned Driver sources re-read from `../.orchestration/sources/XeadDriver/src/xeadDriver`: `XF000.java:280–292,471–497`, `XF300.java:1260–1301,3489–3538,5293–5338`, `XFUtility.java:360–371`. All four inspected source hashes (including `Session.java`) match `docs/inventory/number-provenance-reference.json`. The oracle Java probe SHA-256 is `017a8e217cdf274ced4ec2f8d77367b7791ba036859f4ecd203d823e8b2c540b`; the reference JSON is `90e828d1aaed201b4a006bb4a3d69632513b53cbf4417b2da4c3057a50e750d9`. This preserves the prior evidence's distinction between real Nashorn/HashMap/Derby, source-restated row conversions and call-forwarder, and interrupted original-method evidence; hashes do not establish 1.3.34/1.3.36 binary equivalence.
- Web call-site search: XF000 `application-execution.ts:4005–4117` and `application-rule-execution.ts:170–244,959–1125,1180–1316` use separate sync/Asyncify contexts and the common `scriptHostEnvironment`; `application-script-environment.ts` supplies dynamic evaluation, host JSON bridges and call graph transfer; `application-map-transfer.ts` tracks objects and exact Long but leaves scalar numbers unannotated. `application-runtime.ts:1414,2574,4158` and its `evaluate`/`evaluateAsync` callers own retained field/list frames. `application-field-environment.ts:85–162,311–325` owns row-origin conversions. `apps/server/src/app.ts:285,326` serves active-state/reply recovery. A complete solution must address all these paths and not just XF000 or Map copies.
- **Recommendation for the next engineering increment:** prototype a Java-free QuickJS-provider/fork with a private value/slot/array/object provenance representation *inside* the compiler/interpreter, so ordinary primitives and direct/indirect eval remain observable as primitives. Reproduce Nashorn's compiled join/return/array/operator/builtin behavior, not QuickJS's present representation. Implement the same provider for sync and Asyncify, plus a validated separate internal graph channel for source-typed DB/native/Long/NULL and explicit external-JSON unknown; no user keys. This is a research direction, not an implementation or a claim that such a fork is already feasible. A whole-script shadow compiler is the alternative, but must also preserve lexical scope, property descriptors/accessors, direct eval, dynamic code and APIs, and has not been implemented or measured here. A Java runtime is unsuitable for daily operation. No product decision is needed to identify the present engineering failure; actual fork/dependency, security maintenance and Windows/Mac distribution would require a concrete reviewed choice if the prototype succeeds.
- **Remaining blockers are engineering/evidence, not a request for unattended approval:** no candidate produces Nashorn boxing for arbitrary scripts; no internal provenance channel is integrated with the host/field/Evaluator/TableOperator, map graph, nested call, waits, rollback or reload; no solution covers all Map operations, local joins, builtins, shared rules and dynamic eval; no valid unknown-provenance policy at class-sensitive controls is implemented. Expand the native oracle for direct/indirect eval, shared script, async-equivalent ordering, exception/rollback/reload, aliases and both numeric/host Map keys; test the actual implementation against the 39 fixed assertions and the remaining 71 observations plus these additional cases, with exact Long and NULL and no observable JS regression. At this earlier checkpoint, the 1.8.0_504 JDK/JAR was not present (`java`/`javac` absent). The continuation above supplies and uses the verified JDK; this historical limitation no longer applies. Windows/Mac distribution/recovery and an independent implementation review remain outstanding.

### 1027b1 focused change → consumer → test impact table

Searches before choosing cases covered `RuleExecution`, `scriptHostEnvironment`, `executeScript`, `ScriptMap`, `mapGraph`, `replaceParameters`, `evaluate`/`evaluateAsync`, `newAsyncContext`, `selectionDetailParameters`, `columnReplyValue`, `activeApplication`/`replyExecution`, and the test titles in `execution.spec.ts` and `header-read-count.spec.ts` (paths above). The original checkpoint diff was this task document, the dedicated probe and its dedicated unit test; the continuation and final impact table are recorded above. No production/shared browser file or public label changed. The gate JSON for this commit is `.scratch/gate/<12-char-commit>.focused.json`.

| Changed surface or shared behavior | Affected existing consumers/operations found | Exact selected evidence | Exclusion reason / remaining risk |
| --- | --- | --- | --- |
| Research-only oracle-script extraction, WASM storage-tag reading and inventory comparison | Reads `NumberProvenanceProbe.java`, committed reference JSON and existing `number-provenance-inventory.ts`; no product caller. Fixed assertion/inventory checker is still used by `number-provenance-verifier.test.ts`. | `number-provenance-provider-probe.test.ts` cases `private QuickJS storage tags fail...` and `candidate CLI returns a failing verdict...` in focused gate units; separately `node node_modules/vite-plus/bin/vp test run packages/storage/src/number-provenance-verifier.test.ts` (`../.orchestration/1027b1-u17-inventory-unit.log`). | DB-only/opaque-host cases are marked untested/unknown, not fabricated; 71 native observations remain non-fixed. No original file is written. |
| Research-only Asyncify/dynamic/eval experiment | QuickJS sync and Asyncify layouts, primitive operations, Map identities, direct/indirect eval and external JSON. | `number-provenance-provider-probe.test.ts` case `the isolated Asyncify provider...`; focused gate affected units. | No product provider is connected; this experiment does not prove Java semantics, browser behavior or native dynamic-eval behavior. |
| Baseline lifecycle tests of unchanged `ScriptExecution` / `RuleExecution` and shared `ScriptMap` | XF000 shared environment, nested `callFunction`, wait/reply, map alias/clone, graph replacement, explicit rollback, DB state and retained rules; server state lookup used for recovery. | New unit cases `actual XF000 copy...` and `actual shared RuleExecution...`; `execution.spec.ts` cases `launcher resumes nested dialogs after reload...` and `cancelling a launcher dialog...`. | Browser selections demonstrate existing behavior only. Other execution/field/Evaluator tests need full gate at integration; no production bridge changed. |
| Unchanged XF300 read/call/field lifecycle discovered as a consumer | Header selection, supplied key, retained read and reload in `HeaderInvocation`/`RuleExecution`. | `header-read-count.spec.ts` case `ordinary XF300 key selection enters the retained read lifecycle and reload restores supplied keys`. | This is the existing non-provenance path, not the parked R17 key dialog or a zero/NULL class test. No new UI control, label, field or evaluator behavior is changed. |

Focused command: `npm run gate -- --focused --spec tests/e2e/execution.spec.ts --spec tests/e2e/header-read-count.spec.ts --grep "launcher resumes nested dialogs|cancelling a launcher dialog|ordinary XF300 key selection" --reason "U17 research: ordinary nested wait/reload/rollback and retained XF300 supplied-key lifecycle; candidate and shared execution units"`. Focused success is review-only and cannot authorize integration; full integration gate remains coordinator-owned.

2026-09-22。branch `task/u17-number-provenance`、BASE `c570b0ab41bb25f6dd16c2475ffc7131ca6677a8`。R17キー入力の前提として、XF000/RuleExecution/Map/call/DB・native rowをまたぐJava数値classの由来を調査した。

## 判定

**implementation blocked / U17未解決。** source-backed contract案と110 native observationsを固定したが、contractは未実装・未承認である。現行QuickJS/JSONからNashornのclassを汎用に生成できないため、production runtimeへ不完全なtag実装を接続していない。仕様差の承認は求めず、R17キー候補`21ab4a8`もcopy/cherry-pickしていない。

110件はexact family/id inventoryであり、そのうち39件だけが固定Java class/value assertion、残り71件は保持対象のobservationsである。

詳細なケース、contract案、反例、候補は [比較文書](../inventory/number-provenance-reference.md) と [機械可読結果](../inventory/number-provenance-reference.json)。

## 確認した範囲

| family | 確認内容 |
| --- | --- |
| literals/boundaries | `0`/`0.0`/`-0`/非zero、int32境界、unsafe integer literal |
| conversion/operator | Number/parseInt/parseFloat/Math、直接四則・剰余・bitwise・unary |
| variable/control | global代入/再代入、実行branch、mixed local/return |
| function/call order | direct return、identityのInteger/Double交互呼出、parameter arithmetic |
| storage | object、mixed array、HashMap put/get/putAll/replacement/clear |
| function boundary | variable/function/branch/operator/null/string/-0/exact LongのJava Map→call-equivalent forwarder遷移。original Driver Sessionは未実行 |
| DB/native | 実Derby INTEGER/BIGINT/DOUBLE/DECIMAL/NULLと、probe側でrestatementしたXF300 source上のLong/Double/null文字列変換。original XF300列変換methodは未実行 |
| Web negative | QuickJS/JSON collapse、external JSON 0/0.0、unsafe external number |

主な実測:

- `0`はInteger、`0.0`/Number/parseInt/parseFloatはDouble、direct `1-1`はInteger。
- 同じ`1-1`相当でもfunction parametersを引くとDouble。mixed returnはInteger枝でもDouble。
- global branchは実行した代入classを保つが、mixed localとmixed arrayはDoubleへjoinする。
- Java Map copyはclassを保つ。replace/clearも値とclassのstorage操作として観測した。
- JDBC INTEGER/Long/Double/BigDecimal/nullは区別され、exact Long `9007199254740993`はidentity/Mapで保持される。JS `+0`後はDouble `9007199254740992`となる。

新probeは実Nashorn、Java Map、一時Derbyを実行するが、callはequivalent forwarderで、XF300 native row変換の一部はsource restatementである。既存U17証拠はGUI計測ではなく、実Nashorn/XF300/Session methodを明示的injection/headless interruption下で実行したもの。raw `00`/exceptionは観測済みだが、interrupt後の`01`/`99` continuationとtransaction effectはunknown/source-derivedである。JAR/source hashは入力不変だけを示し、binary 1.3.36とpinned source 1.3.34の同値を示さない。

## 現行コードを変更しなかった箇所

割当内の次のproduction filesは読んだが変更していない。

- `packages/storage/src/application-script-environment.ts`
- `packages/storage/src/application-rule-execution.ts`
- `packages/storage/src/application-execution.ts`
- `packages/storage/src/application-runtime.ts`
- `packages/model/src/execution.ts`

理由は、known host provenanceだけを先にsidecar化してもscript式のclassを作れず、型依存分岐で推測または不均一な拒否が残るため。現行`ScriptParameters`/ScriptValue相当はJSON値だけで、RuleExecution、ScriptMap、XF000 call/completion、DB rowの一部だけへtagを足してもend-to-end contractにならない。literal AST patch、integer-looking判定、all-zero変換、wrapper、user key metadataはいずれも今回の反例または不変条件に違反する。

## 成果物

- `tools/reference-probe/NumberProvenanceProbe.java`: Java 8 Nashorn + HashMap + temporary Derbyの独立probe。
- `tools/number-provenance-inventory.ts`: 94c5fe1から独立に固定したexact 110 family/id、schema、duplicate/extra/missing、39 class/valueを検査するpure checker/no-Java CLI。
- `tools/verify-number-provenance.ts`: compile/run、exact inventoryと39固定assertion、QuickJS counterexample、source/JAR/help hash不変確認。
- `packages/storage/src/number-provenance-verifier.test.ts`: positiveと100/109/empty/missing/duplicate/unexpected/malformed/wrong class/valueのnonzero終了を検査。
- `docs/inventory/number-provenance-reference.json`: 110 native observationsとraw結果、contract案/blocker。
- `docs/inventory/number-provenance-reference.md`: source位置、contract案、rejectした案、次の設計option。

原本JAR/source/help、original DB/projects、4317/4318、production distは変更していない。

## 次の入口

調整担当が次のどちらかを別allocationとして決める必要がある。

1. Nashorn slot/return/join/storageを扱うsemantics-preserving whole-script shadow compiler。
2. ordinary ECMAScript挙動を変えず、必要なprovenanceを保持するJava-free engine/provider境界。

実装taskの受入には、今回の全case familyに加え、共有script、`executeScript`/dynamic eval、field/Evaluator/TableOperator値、async wait、Map全操作、nested call/return、DB/native caller、external JSON unknown、取引/再送/復元を含める。metadataは公開値やuser keyへ漏らさず、`typeof`/算術/比較/stringification/Map identity/値/精度を変えない。

その基盤が通るまで、XF300 key dialog側でWeb number 0をIntegerに推測しない。U17、R17、S09、R18、M1のstatusは変更しない。

## 実行・未実行

実行した最終commandとexit/logはworker statusへ記録する。Java compile/run、verifier、focused format/check/tscを対象とする。

未実行:

- 全unit/build/Edge/server 4318（coordinator所有）。
- 新規browser/E2E（production実装がないため作成・実行していない）。
- native GUI、original projects/DB、Mac、配布。
- 独立review（coordinatorが固定SHAへ別担当を割り当てる）。

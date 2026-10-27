# U17 — 共有数値由来の実装調査

## Batch 1027b1 resumption

Own the whole unresolved provenance prerequisite, not the parked R17 key UI. Investigate a semantics-preserving Java-free engine/provider or whole-script provenance implementation. Do not change ordinary ECMAScript values or leak tags into public values/user keys; no literal/value/script-name heuristics. Coordinate with S03 binary worker by keeping this investigation in dedicated research/probe modules unless a complete shared contract is demonstrated.

1. Cover literals/conversions/operators, functions/branches/local joins, arrays/maps, executeScript/dynamic eval, host exact Long, DB/native values and external JSON unknown provenance. Source XF000.java:280–292,471–497; XF300.java:1260–1301,3489–3538,5293–5338; XFUtility.java:360–371.
2. Extend the existing 110 observations/39 fixed assertions with candidate verification; preserve Integer(0)/Double(0.0), NULL and precision without altering typeof/arithmetic/comparison/stringification or Map identity.
3. Cover retained waits/nested calls/map copy/rollback/reload and shared RuleExecution. A partial sidecar does not resolve U17. If an engine/provider choice needs a concrete product decision, document tested feasibility and recommended option; do not pretend lack of implementation is an external blocker.
4. Record exact source/behavior evidence, criteria disposition and remaining work. No ledger edits, recursive delegation, original-source edits or R17 candidate cherry-pick.

Impact planning: shared execution and field/evaluator consumers require application-execution/field/evaluator units, execution.spec.ts and header-read-count.spec.ts if production bridge changes. Before focused selection, search direct callers and write exact change/consumer/test table including existing operations; research-only browser exclusions need evidence. Commit cleanly and run focused gate for changed executable tooling/production with exact relevant specs, or docs tier for docs-only. Return SHA and gate JSON; full integration remains coordinator-owned.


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

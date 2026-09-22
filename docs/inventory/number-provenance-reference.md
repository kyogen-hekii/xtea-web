# Nashorn数値由来とWeb境界の比較

2026-09-22。U17の共有数値由来について、XTeaLab同梱Temurin 1.8.0_504のNashorn、Java `HashMap<String,Object>`、一時Derby、現行WebのQuickJS/JSON境界を比較した。機械可読結果は [number-provenance-reference.json](number-provenance-reference.json) に保持する。family/idを固定した110 observationsのうち、Java class/valueを固定assertionするのは39件であり、残り71件は消失を防ぐinventory observationsであってsemantic assertionへ昇格させていない。

**結論は実装blockerの具体化であり、互換差の承認やU17完了ではない。** 現行QuickJS/JSONで既に同じprimitiveになった値からJava classを復元する汎用規則はない。値の形を使う規則は誤るため、今回production runtimeへ部分patchを入れていない。R17キー候補`21ab4a8`もparkedのままである。

## 原典と実行環境

| 対象 | 根拠 |
| --- | --- |
| 配布Driver | 1.3.36 `xteadrv.jar`。sha256はJSONへ固定 |
| 固定ソース | pinned 1.3.34 source tree、XeadDriver `6c077773b74c6d7dbcc253835cf8d347e4ffb1ef` の `XF000.java`、`XF300.java`、`XFUtility.java`、`Session.java` |
| ヘルプ | 配布1.3.36 `Function000.HTML`、`Function300.HTML`、`Instance.HTML`（各hashをJSONへ固定） |
| Java oracle | Temurin 1.8.0_504 / Oracle Nashorn ECMA 5.1 |
| DB | 新規の一時Derbyだけ。原本DB/GUI/プロジェクトは開いていない |
| Web反例 | repositoryの`quickjs-emscripten` 0.32.0。公開JSON契約は変更していない |

hashは調査中にこれら入力が変化しなかったことだけを証明する。110ケースで全original methodを実行した証明でも、binary 1.3.36とpinned source 1.3.34が同じ挙動である証明でもない。

ソース上の境界は次のとおり。

- `XF000.execute`は受信`HashMap`をそのまま`parmMap_`にし、`returnMap_.putAll(parmMap_)`する（L280–292）。`callFunction`は同じ`parmMap_`を`Session.executeFunction`へ渡す（L471–497）。
- `XF300.fetchHeaderRecord`は受信値と型別null sentinelをJava `equals`で比較する（L1260–1282）。INTEGER/FLOAT双方のsentinelは`Integer.valueOf(0)`になる（`XFUtility.getNullValueOfBasicType` L360–371）。したがって`Integer 0`と`Double 0.0`は同値の数ではあっても同じ分岐ではない。
- `XF300_DetailColumn.setValueOfResultSet`はINTEGERを`Long`、FLOATを`Double`、NULL数値を文字列`"0"`/`"0.0"`へ変換する（L5293–5338）。`processRow`のCOLUMNS/KEYSはこれらを`putAll`して子へ渡す（L3489–3538）。
- `Instance.HTML`は`parmMap`/`returnMap`を`HashMap<String,Object>`として公開し、`Function300.HTML`は見出しキーMapを呼出引数とする。Java classは文書上の別フィールドではなく、Map値自身の実行時型である。

## native probeの実測とsource restatement

### 同じ値でもclassが異なる

| family / 式 | Nashorn→Java class | 値 | 補足 |
| --- | --- | --- | --- |
| literal `0` | `Integer` | `0` | XF300 INTEGER sentinelとequals成立 |
| literal `0.0` | `Double` | `0.0` | sentinelとequals不成立 |
| `Number(0)` | `Double` | `0.0` | literal `0`への復元不可 |
| `parseInt('0',10)` | `Double` | `0.0` | 名称からIntegerとはならない |
| `parseFloat('0')` | `Double` | `0.0` |  |
| direct `1-1` | `Integer` | `0` | 演算結果が常にDoubleでもない |
| parameter function `subtract(1,1)` | `Double` | `0.0` | 同じ減算でもcompiled contextで異なる |
| `-0` | `Double` | `-0.0` | sign bitも記録 |
| `2147483647` | `Integer` | 最大int |  |
| `2147483648` | `Double` | 同じ整数値 | integer-looking判定が誤る境界 |
| literal `9007199254740993` | `Double` | `9007199254740992` | literal時点で丸め済み |
| host/JDBC `Long(9007199254740993)` identity | `Long` | exact | JS算術前だけexact class/valueを保持 |
| 上記Long `+ 0` | `Double` | `9007199254740992` | 通常演算が行った変換。sidecarで値を戻してはいけない |

### 変数・関数・分岐

- global変数は`0`代入時にInteger、`0.0`代入時にDoubleとなり、global `if`の実行枝もそれぞれのclassを保った。
- `return 0`だけの関数はInteger、`return 0.0`だけならDoubleだった。一方、Integer/Doubleのreturn枝を持つ同じ関数は、Integer枝を実行してもDoubleだった。mixed localも両枝Doubleだった。
- identity関数をInteger→Double→Double→Integerの順に呼ぶと各引数classを保った。この順序ではcall historyによる固定化を観測していない。ただし、parameter arithmeticとmixed returnの結果から、式lexemeだけでも実行値だけでも決められず、Nashornのcompiled contextを互換性提案で扱う必要がある。列挙外を言語全体の保証にはしない。
- object propertyはInteger/Doubleを別々に保持したが、`[0,0.0]`のmixed arrayは両slotがDoubleになった。literalだけをtag付けする変換ではこの反例を扱えない。

### Map・copy・call

Java `HashMap`で次を連続確認した。

- `put`→`get`はInteger/Doubleを保持する。
- `putAll`はclassを保持する。
- replacementは新しいclassへ置換し、`clear`後の`get`はJava nullになる。
- variable、function return、mixed return、direct subtraction、`-0`、string `"0"`、null、exact host/DB Longを`put`/`putAll`→call境界へ通し、値とclassを記録した。

この新probeで実行するのは実Nashornと実Java `HashMap`である。`CallBoundary.callFunction`はMap値をcaptureへ転送する**callFunction-equivalent forwarder**であり、original Driverの`Session.executeFunction`やXF000/XF300 `callFunction`を実行していない。

既存U17 probeはoriginal GUI計測ではない。実Nashorn、実XF300 `getParmMap`/`callFunction`、実`Session.executeFunction` methodを、明示的injectionとheadless interruptionの下で実行した。記録上、Integer callerはraw `RETURN_CODE:"00"`でreturnし、String/Double/null callerはexceptionに入り、capture済みreturn mapはraw `"00"`のままだった。interrupt後の最終`01`/`99` continuationとtransaction effectは連続観測されず、unknown/source-derivedのままである。新probeはこの既存証拠をGUI証拠へ読み替えず、独立した式family・Java Map・一時Derbyの観測を追加する。

### DB/native row

一時Derbyで実行した`getObject`はINTEGER=`Integer`、BIGINT=`Long`、DOUBLE=`Double`、DECIMAL=`BigDecimal`、SQL NULL=Java nullだった。一方、`NATIVE_INTEGER_LONG`、`NATIVE_DOUBLE`、`NATIVE_DECIMAL_DOUBLE`、`NATIVE_NULL_INTEGER`、`NATIVE_NULL_DOUBLE`はpinned XF300 sourceの列変換をprobe側でrestatementした値である。original `XF300_DetailColumn.setValueOfResultSet`自体をこの新probeで実行した結果ではない。

由来の提案は値の見た目ではなく、JDBC列型と原版の変換箇所から決める。WebのDB値は現在、多くの経路でexact文字列へwireされ、XF300行返信時だけ定義型からnumber/stringへ変換される。将来のsidecarは同じfield definition/adapterから付与し、整数らしい文字列から推測してはいけない。

## 共有contract案（未実装）

以下は実装・承認済みcontractではなく、blocker解消後に検証すべき提案である。実装が成立する場合、内部carrierは概念上`{ ordinaryValue, provenance }`を持つ。ただし、これは利用者のobjectへ追加するpropertyや公開JSONの値wrapperを意味しない。

### provenance kind

少なくとも次を区別する。

- `java-integer`
- `java-double`（`-0`の値bitはordinary value側で保持）
- `java-long`（safe range外を含み、既存exact文字列を維持）
- `java-big-decimal`
- `java-null`
- non-numeric String等
- `external-json-number-unknown`

### 遷移規則

1. **DB/native入口:** JDBC/定義済みfield conversionを出典にする。値の桁や小数点の有無では決めない。
2. **Nashorn互換script:** 実行された式のNashorn boxing結果を保持する。literalだけでなく、変数slot、関数return、分岐のjoin、演算、配列/物件storage、built-in変換を含む。
3. **ScriptMap:** `put`は値と由来を一緒に置換、`get`は双方を返し、`putAll`は双方をcopy、`remove`/`clear`は双方を削除する。parmMap→call→child parameters→returnMapのcopyでも維持する。
4. **通常JS演算:** Nashornで演算によりDouble化・丸めが起きた場合だけ同じ結果へ進む。sidecarを理由にexact Longへ巻き戻さない。
5. **public JSON:** 現在の値だけのJSON contractを変更しない。JSON number単独は由来不明とする。`JSON.parse`後のlexical `0.0`を推測しない。将来、型依存の入口にmetadataを導入するなら、予約済みの別transport channelとしてschema/所有者/改ざんを検証し、利用者key/nested valueへ混入させない。
6. **型依存分岐:** provenance不明時に`0`、整数らしい値、文字列表現でclassを復元しない。必要な型依存処理では明示的に未解決として拒否し、別classを選んで進まない。

### ordinary JavaScriptへ要求する不変条件

metadataの導入は、数値、丸め、精度、`typeof`、算術、比較/strict equality、`String`/JSON文字列化、Map key identity、nested object、`-0`を変えてはならない。Number object wrapperは`typeof`/identityを壊すため不可。ユーザーkeyへsentinelを入れる方法も衝突・漏出するため不可。

## 現行architectureの反例

現行には`ScriptValue`という内部carrier型はなく、相当する公開値は`scriptParametersSchema`の`z.json()`で検証する`Record<string, unknown>`である。共有contractを実装するなら公開schemaはそのままに、次の全箇所が同じ内部carrier/sidecarを扱う必要がある。

| 境界 | 現状 | 必要な内部動作 |
| --- | --- | --- |
| ScriptValue相当 | JSON-compatible `unknown`だけ | ordinary valueと非公開provenanceを分離して運ぶ |
| RuleExecution | host callbackの入出力を毎回JSON parse/stringify | VM内由来とhost由来を同じcarrierへmarshalし、parameter/return replacementでも保持 |
| ScriptMap | `data` objectだけ | put/get/putAll/remove/clear/copyを値とtagへ原子的に適用 |
| XF000 completion/call | `JSON.stringify({parameters,returnMap})`をschema parse | child parameter/returnと最終replyまでtagを内部transportし、公開replyでは値だけを出す |
| DB/native row | fieldごとのnumber/string化 | schema/JDBC/定義済みadapterだけを出典にtagを付ける |

`application-script-environment.ts`は次の全境界をJSON文字列で通す。

- 初期parameters: `JSON.parse(...)`
- `ScriptMap.toJSON()`→`__control(JSON.stringify(...))`
- session/table/evaluator request/response
- RuleExecutionの`parameterMap()`/`returnMap()`
- XF000完了時のparameters/returnMap

`ScriptMap`自身も`data`だけで由来を持たない。QuickJS/JSONでは`0`、`0.0`、`Number(0)`、`parseInt('0')`、`parseFloat('0')`、`1-1`がすべてordinary number 0で、型・文字列・JSON結果も同じである。`{"value":0}`と`{"value":0.0}`はparse後どちらも`{"value":0}`になる。untagged JSON `9007199254740993`は`9007199254740992`になる。

したがってhost sidecarだけなら既知のDB/native/input tagのcopyには使えるが、QuickJS内で既に潰れたscript式のNashorn classは復元できない。

## 今回production patchを入れない理由

次はprobe反例に失敗するため採用しない。

- numeric literalだけをASTでtag付けする（variable/function/mixed branch/array/operatorを扱えない）。
- integer-looking/safe-integer/all-zeroをIntegerにする（`0.0`、Number/parse、2147483648、function arithmeticを誤る）。
- numberの文字列化やJSONの元lexemeを使う（parse後は情報がなく、ordinary stringificationも変わる）。
- Number wrapper/hidden user property/予約user keyを使う（typeof、identity、nested object、JSONを壊す）。
- `-0`や微小差を内部tagとして流用する（値・`Object.is`・算術を変える）。

現所有範囲で汎用に実装できるのは「既知のhost tagをsidecarで運ぶ部分」だけだが、それをXF300の判定へ接続するとscript由来を誤分類または拒否し、U17を解いたことにならない。そのためspeculativeな部分product patchを入れていない。

## 解消に必要な別途の設計判断

次のどちらかを独立taskで設計・原版比較する必要がある。

1. **whole-script shadow compiler:** Nashornの数値slot/return/join/storage規則を再現しつつ、利用者へはprimitiveだけを見せるsource compiler。変数、関数、branch、array/object、direct/dynamic eval、共有script、`executeScript`、全host APIを扱い、110ケースだけでなく実定義構文を監査する。literal置換だけでは不可。
2. **engine/provider境界の変更:** Java不要の日常運用を維持し、Nashorn互換provenanceをECMAScript-visible semanticsを変えずに提供できるengine/QuickJS build/provider。依存・配布・Windows/Mac・復旧を別途承認/検証する。

いずれも今回の「狭い共有plumbing」の範囲を越える。片方を実装してscript classを生成できてから、host sidecar、ScriptMap copy、DB/native tags、typed internal call transportを一つの共有adapterへ接続する。外部JSONのunknown規則はどちらでも必要である。

## 再実行

```powershell
node --import tsx tools/verify-number-provenance.ts `
  "$env:LOCALAPPDATA/XTeaLab" `
  ".scratch/inventory-sources/XeadDriver-6c077773b74c6d7dbcc253835cf8d347e4ffb1ef" `
  "docs/inventory/number-provenance-reference.json"
```

verifierはJava probeを新規compileし、94c5fe1から独立に固定したfamily/idのexact 110 inventory、39固定class/value、case schema、重複なしを検査する。残り71件は存在を固定するobservationsである。さらにQuickJS反例を採取し、JAR/source/help/probe hashが実行中に変わっていないことを確認する。Javaはこの調査だけに使う。

## 証拠限界

- 新native probeが実行するのはNashorn Object変換、Java Map、temporary Derbyである。call境界はequivalent forwarder、XF300型変換は一部source restatementであり、original Driver methodの実行ではない。
- 既存[U17 blocker evidence](xf300-key-boxing-blocker.json)は実Nashorn/XF300/Session methodをinjection/headless interruption下で実行した証拠であり、GUI計測ではない。raw `00`/exceptionを保持し、interruption後の`01`/`99` continuationとtransaction effectはunknown/source-derivedのままである。
- hash不変確認は入力同一性だけを示す。binary 1.3.36とpinned source 1.3.34の110ケース同値、または全original method実行を示さない。
- 配布GUI、原本project、Mac、ブラウザー、全script構文は未実行。
- 110ケース外のNashorn挙動を推測していない。特にcompiler option、dynamic eval、callsite最適化の全履歴は未確定。
- contractとarchitecture optionは提案であり、実装・承認・U17解決を意味しない。
- ADR 0006は同じ浮動小数点値のJava 8文字列表現だけを許容する。本件のclass依存control flow、Long exactness、NULL、値/精度は許容対象外。

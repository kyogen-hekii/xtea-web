# Driver DB APIの配布版比較

2026-09-19。G00の部分証拠。[採取結果](driver-db-reference.json)にJAR・ソース・ハーネスのSHA-256、版、入力に対する戻り値・全DB行・イベント順を保存した。

配布版Driver **1.3.36**と、固定コミット `6c077773b74c6d7dbcc253835cf8d347e4ffb1ef` をコンパイルした **1.3.34**で、以下の結果は一致した。全画面・全APIの一致を意味しない。

## 再実行

```powershell
node --import tsx tools/verify-driver-reference.ts "$env:LOCALAPPDATA/XTeaLab" .scratch/inventory-sources/XeadDriver-6c077773b74c6d7dbcc253835cf8d347e4ffb1ef .scratch/m1-reference/result.json
```

[検証ランナー](../../tools/verify-driver-reference.ts)は専用一時フォルダーで[独立したハーネス](../../tools/reference-probe/DriverProbe.java)をコンパイルする。公開ソースはUTF-8とCP932が混在するため、各ファイルを厳密に復号した一時コピーをUTF-8でコンパイルする。原本バイト列は変更せず、JARとソースのハッシュを実行前後で照合する。実行環境はWindows x64、既設のポータブルJDK 8（詳細はJSON）。Webアプリの通常起動・テストにはJavaは不要。

SwingのSessionコンストラクターとログインだけを省略し、専用XML・新規Derby DB・自動確定/手動確定の2接続を注入する。採番は配布版Session、Evaluatorは配布版XFTableEvaluatorとXFTableOperatorを実際に呼ぶ。アルゴリズムの写しを期待値にしていない。GUI・ログイン・実アプリDBはこの試験の対象外。DBとログはOS一時フォルダーに残し、原本のDBを開かない。

## 確認結果

| 操作 | 戻り値とDB効果 | イベント順（参照なし） |
| --- | --- | --- |
| insert(true) | 0、行なし | BC/BR() → BC/AR() |
| insert(false) | 1、行を挿入、カウンタ0 | BC/BR() → BC/AR() → AC/空 |
| select(); next() | 1; true、整数値のJava型はInteger | BR/空 → AR/BR() → AR/AR() |
| update(true) | 0、値・カウンタとも不変 | BU/BR() → BU/AR() |
| update(false) | 1、値更新、カウンタ+1 | BU/BR() → BU/AR() → AU/空 |
| delete(false) | **0、削除されない** | BD/BR() → BD/AR() |
| delete(true) | **1、削除される** | BD/BR() → BD/AR() → AD/空 |

更新カウンタの省略（UPDCOUNTER）、明示（VERSION）、`*NONE`の3定義で確認した。各イベントに`Hold='T'`の例外を投げるスクリプトも設置し、停止中のスクリプトが一度も実行されないことを確認した。共有関数/ログインは原版ではSystem属性であり、そこでのHoldの証拠ではない。

`clear()`は値・並べ替え・取得カーソルを初期化するが、検索条件は残る。ID=Aの条件追加後にclearしID=Bを追加すると、SQLは `ID=A AND ID=B` となり0件。Webで検索条件を消すAPIを用意する場合、この互換APIと区別する。

### 採番

- 現在値9・幅1・接頭辞PはP9を返し、次はP1。採番値は「更新前の現在値」。
- 現在値0・幅3・接頭辞C・チェック文字ありは **C00010**。チェック文字は奇数**位置**でなく奇数**値**の数字を3倍して加算し、`10 - 合計 % 10`を付加する。剰余0で10となる仕様も保持対象。
- 業務側のINSERTをrollbackしても、上記採番のNRCURRENTとUPDCOUNTERは保持される。
- `setNextNumber('PLAIN', 27)`も業務rollback後に保持され、次はP27。幅1を超えても切り捨てない。
- 幅0はゼロ埋めなし。負数・幅3は`N-009`。幅3の999は`R999`→`R001`。
- 32ビット整数の最大値は`X2147483647`→`X-2147483648`。UPDCOUNTERも符号付き32ビットで繰り上がる。
- 負数にチェック文字を要求すると原版は例外を内部で捕捉して空文字を返し、制御行は変更しない。Webは入力エラーを返す。この戻り方の差は未一致として残す。
- 原版への並列要求・プロセス障害はこの比較では未試験。Web側の3プロセス同時要求・強制終了・反映失敗後の復旧は[採番の試験](../../packages/storage/src/application-numbering.test.ts)で別に検証している。

### AUTO_NUMBER

IDに`AUTO_NUMBER(PLAIN)`を指定した別の表を実際のEvaluatorへ渡した。検査前のPLAINは現在値28・幅1・接頭辞P・カウンタ4。

| 操作 | 戻り値・イベント | 業務行・採番制御行 |
| --- | --- | --- |
| insert(true) | 0、BC/BR() → BC/AR() | 業務行なし、現在値28・カウンタ4のまま |
| insert(false) | 1、BC/BR() → BC/AR() → AC/空 | ID=P28、数量3、名称auto、現在値29・カウンタ5 |
| 業務rollback | — | 業務行なし、現在値29・カウンタ5を保持 |

CHAR(8)の保存値は`P28`に空白5文字を付加した値。Web試験はIDの異なる表でこの戻り値・全行・イベント・rollback後の制御行を照合する。

## 原典と差異の扱い

固定ソースの `Session.java:1980` 付近（getNextNumber/setNextNumber/書式/繰上り）、`XFTableEvaluator.java:199`（clear）、`:434`以降（select/next）、`:511`・`:580`・`:640`（CRUD）、`XFUtility.java`のXFScript（Hold）を照合した。ソースの正確なハッシュはJSONと[原典台帳](sources.json)を参照。

**deleteのcheckOnly反転は配布版と公開ソースの双方にある不具合として記録する。** WebではM1の「検査のみで業務行を変更しない」を守り、`delete(true)`を検査、`delete(false)`/引数省略を削除とする。この差を互換一致として数えず、比較試験で明示する。WebのcheckOnlyはルールからの明示的な採番も仮実行し、DB・採番・監査を変更しない。原版のcheckOnly内の明示API呼出は今回の比較には含まない。

G00全体では、参照前後のイベント・6画面型・明示取引/取消/終了・帳票・ER関係判定が未確認。今回の証拠だけでG00の条件をverifiedにはしない。

項目コンポーネントへ比較を拡張した結果は[別の記録](driver-field-reference.md)を参照。採番/Evaluatorの結果は変わらないが、動的setValueListには配布版と固定ソースの差が見つかった。

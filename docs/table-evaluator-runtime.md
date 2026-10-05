# TableEvaluatorの実装範囲

2026-09-19。`instance.createTableEvaluator(tableID)`を通常の表/機能ルールとXF000の実行VMに接続した。アプリのIDによる本体分岐はない。全APIの完成ではない。

## 利用できる操作

```javascript
var table = instance.createTableEvaluator('任意のテーブルID');
table.addKeyValue('ID', '対象のID');
if (table.next()) {
  table.setValueOf('任意のテーブルID_QUANTITY', 3);
  if (table.update() !== 1) {
    instance.cancelWithMessage(table.getFieldOf('任意のテーブルID_QUANTITY').getError());
  }
}
// XF000の呼出元で、関連する更新をまとめてinstance.commit()する。
```

`addKeyValue`の2/4引数（比較・括弧による条件式。これは **RangeKey属性ではない**）、複数条件、`setOrderBy`、`select/next`、`clear`、`getTableID/getTableName`、`setValueOf/addValue/getValueOf`、`getFieldOf/getFieldAt/getFieldCount`、`insert/update/delete`とbooleanのcheckOnly引数を実装。フィールド名は原版どおり `テーブルまたは参照別名_項目ID`。`clear`は原版と同じく検索条件を残すため、条件を作り直すときは新しいEvaluatorを作成する。

表ルールをHold込みで解釈し、BR/AR/BC/AC/BU/AU/BD/ADと参照前後を実行する。Evaluatorのルールは呼出元のinstance/variant/共有関数を使い、表のフィールド変数だけを一時的に差し替える。入れ子のEvaluatorから戻ると呼出元のフィールドを復元する。呼出元の機能ルールをEvaluatorの各行に再適用しない。

フィールドの値/旧値/変更判定、エラー、警告、編集可、有効、色、候補のアクセサーをEvaluator内で保持する。この保持だけで画面の色・編集可などの全反映を実装済みとはしない。DB読取の安全な整数と原典 `XFTableEvaluator.java:1427–1445` の **すべての** FLOAT (`Float.parseFloat`, binary32) はスクリプト上のnumberとして読み出す。`123456.75` や高精度値でも `+` は数値演算となる。DBから読んだ元の10進文字列は別に保持し、スクリプトがそのフィールドに代入しない限り、検査・書戻しにそのまま使う。`0.10` を読み別フィールドだけ更新/checkOnly/再読込しても `0.10` の精度・桁を保存する。意図的な代入後は代入値で検査・保存する（元の文字列を使い回さない）。CHARの末尾パディングは除去し、DBのNULLと先頭空白、文字列の引用符は書戻しで維持する。Java 8の `Float.toString` とJS文字列表現だけの差は [ADR 0006](adr/0006-java8-floating-point-text.md) の範囲とし、数値結果や保存値の差まで許容しない。

## 検査と取引

- 必須・型・桁・主キー/副キーの重複・参照先・親削除の検査を画面更新と共有する。入力や参照の拒否は0件とフィールドエラーを返す。未対応API・例外・競合はエラーとする。
- 親の取引が必須。TableOperatorとEvaluator、子XF000の更新は同じ接続を使う。明示した親のcommit/rollbackまで確定しない。
- 各Evaluator更新をSAVEPOINTで囲む。checkOnlyは業務行を保存せず、検査ルールが別表へ書いた変更も戻す。ルール中のフィールドエラー、後処理例外、呼出元で捕捉した失敗も行・履歴・セッション属性を戻す。
- AUTO_NUMBERは実保存時に割り当て、ACにも生成値を渡す。checkOnly内の明示採番は仮実行して破棄する。実保存で独立確定済みの番号は業務rollback後も保持する。[採番の対応範囲](numbering-runtime.md)。`DetailRowNumberAuto=T` は別の仕組みで、主キー中最後のINTEGER項目を行番号とし、その他の主キーを親スコープとして実保存時に `MAX+1` を同一SAVEPOINTで採番する。checkOnlyでは番号を予約せず、rollbackで行番号も戻る。親キーを欠く/上限超過は失敗する。
- 省略時UPDCOUNTER、明示名、`*NONE`に対応。更新でカウンタを加算する。取得時の全値と更新トークンを保持し、取得後の変更を検出する。更新/削除前のselect/nextを必須にしている。
- 更新ルール内でのcommit/rollback・対話呼出は現在拒否する。単票UIなど全実行フレームへの接続は引き続き実装する。

## 原版との比較と残件

[配布版の実行結果](inventory/driver-db-reference.md)をテストから読み、参照なしのCRUD件数・イベント順を照合する。更新カウンタ3形式と異なるテーブルIDで、全DB行も確認した。**原版deleteのcheckOnly反転は修正している**。Webの `delete(true)` は検査、`delete(false)`/引数省略は削除。原版との差を比較結果に明記し、完全一致扱いにしない。

[単体/統合テスト](../packages/storage/src/application-table-evaluator.test.ts)では基本CRUD、検査中/後処理失敗時の副作用取消、重複、古い行、参照イベント・欠損・親削除、入力エラー、先頭空白・引用符を確認。[対話実行テスト](../packages/storage/src/application-execution.test.ts)では親TableOperator→子Evaluatorのcommit/rollback、入れ子ルールの取消と呼出元フィールド復元を確認する。参照イベントの全組合せは原版との実行比較前。

全Vitestは105件成功。TypeScript/lint/format、ビルド、機能台帳検査も成功。Edgeの既存15件成功後、[対話E2E](../tests/e2e/execution.spec.ts)の子更新をEvaluatorへ切り替え、入力待ちの再読込・不正入力の保持・更新保存を再検証して成功した。[読み込み用の動作例](../examples/interactive-flow.json)も同じAPIを使うよう更新し、起動中の版へ新しい検証プロジェクトとしてUIから取り込み、繰返し更新と取消を確認した。既存の58テーブル・744件は更新前後で全値ハッシュが一致し、下書き/適用版も2を維持した。

明細自動連番、ActiveWhere（一次表のselectと参照先）、参照のFixedWhere、キー条件の比較演算子は定義からパラメータ化して実行する。**RangeKey属性は未実装**であり、一次表・参照先に設定があれば実行前に拒否する。RangeKeyは比較キーではない。公開 `XFUtility.calculateExpireValue`（公開masterの1208–1282行、固定原典ではない）ではセミコロン区切りRangeKeyの**先頭項目**を開始値とし、同じPKの他の値と開始値より大きい値、ActiveWhereを満たす最初の行の開始値を期限値として返す。次の行がなければnull（[調査](fixed-where-runtime.md)）。ピン留めされた `XFTableEvaluator.java` はRangeKey属性もこの関数も呼ばず、公開XF100/200/300/310にも呼出箇所を見つけられない。配布版での適用時点・期限終端・参照との結合順序は [U04](inventory/open-questions.md) として未確定。黙って通常の等価/範囲比較として扱わない。未対応のSQL構文は固定条件の検証で明示的に拒否する。原版XFTableEvaluator.java:750の `fixedWhere` は空文字のままで、原版のselectはActiveWhereを参照しない。Web版はActiveWhereを有効にする意図的な追加であり、原版バイナリとの比較では未検証。原版の参照検索はFixedWhereを使わないが、Web版は有効にする。フィールドの基本型・型オプション・キー/仮想/一次表/NoUpdate/長さなどの公開照会を実装。`getFieldAt/getFieldOf` の存在しない項目は原版同様null。NoUpdateは更新のチェック中にフィールドエラーを返す。

原典マッピング: `driver/help/Instance.HTML:158–195` は作成、値/キー2・4引数、順序、検索、CRUD(checkOnly)、フィールド、clear、名称を列挙する。`XFTableEvaluator.java:77–169,183–817,1067–1698` はPK中最後のINTEGERの詳細行番号、イベントとHold、参照のOptional/nullable、基本型・TypeOptions・警告、SQL採番、重複チェックを定義する。`getFieldAt/getFieldOf` は範囲外でnull。`clear` はキー条件を保持し順序と現在行を破棄する。`select` はBR、`next` はARの前後と参照フェーズ、書き込みはBC/AC、BU/AU、BD/AD。参照の宣言済みFieldsだけをスクリプトへ公開する。定義順の複数参照とルールを実行し、Hold=Tを除外する。フィールドエラーはcount=0、競合・未検証機能は例外で返す。原典のdelete(checkOnly)逆転は**意図的修正**（true=検査のみ、false/省略=削除）。

## 公開APIの原典対応（Instance.HTML:158–195、XFTableEvaluator.java:77–1698）

| 原典 | Web | 意味・制限 |
|---|---|---|
| `createTableEvaluator`, `getTableID/getTableName/getDetailRowNoID`, `getInstance/getSession` | 同名 | 呼出元のVM・sessionを共有。 |
| `addKeyValue` 2/4引数、`setOrderBy`, `select/next/clear` | 同名 | WHERE述語をバインド、条件を残すclear、BR/AR順。4引数は括弧/AND/ORを明示。 |
| `setValueOf/addValue/getValueOf`, `getFieldOf/getFieldAt/getFieldCount/getFieldList`, `getKeyFieldList/getUniqueKeyList` | 同名 | 不在項目はnull、設定は無視。フィールド順は主表定義と参照の宣言済みFields。 |
| `insert/update/delete`（無引数/boolean） | 同名 | 取引必須、checkOnlyは保存しない。delete(true)は原典の逆転不具合を修正。 |
| Field `getValue/setValue/getOldValue/setOldValue`, `getNullValue/isNull/isValueChanged/isTooLong` (`:1448–1464,1616–1627,1647`) | 同名 | 読込FLOATの値/旧値はbinary32の数値。スクリプトによる代入だけが元DB値を変更する。変更判定はスクリプト値を比較。 |
| Field `getDataSourceID/getFieldID/getName/getTableAlias/getTableID`, `isAutoDetailRowNumber/isNullable/isVirtualField/getBasicType/getTypeOptionList/isFieldOnPrimaryTable/isKey/isNoUpdate/isAutoNumberField` (`:1359–1403,1419,1639`) | 同名 | 主表・宣言済み参照フィールドから作成し型・項目属性を公開。 |
| Field `checkError/getAutoNumber` (`:1468,1631`), `setError(boolean|string)/isError/getError`, `setWarning/getWarning`, `setEditable/isEditable`, `setColor/getColor`, `setEnabled/isEnabled`, `setValueList/getValueList` (`:1407–1419,1643–1698`) | 同名 | `checkError`は共通型・選択肢検証とYMONTH/FYEAR/MSEQを利用、`getAutoNumber`はS16制御表予約。原典どおりEvaluatorのenabledは常時trueで候補配列は空、色/編集状態/警告は保持するが全画面反映は別。Java色名変換の完全一致は未検証。 |
| `getReferTableList` (`:430`; 参照先の全公開メソッドは`:1155–1276`) | 同名、参照オブジェクトの全公開照会/操作 | `getSelectSQL/getTableID/getTableAlias/isOptional/isKeyNullable/isKeyNull/setErrorOnRelatedFields/getKeyFieldIDList/getFieldIDList/getFieldList/getWithKeyFieldIDList` を定義順・現在のフィールド状態から返す。Java DOM/可変ArrayListではなくWebオブジェクト/配列。参照SQLは接続中の物理表の安全なSQLite診断SQL。 |
| `evalScript(name,text)` (`:173`) / `runScript(event,phase)` (`:1067`) | 同名 | 手動実行も定義ルールも呼出元と同じVM/instance/共有関数・一時的なEvaluator項目バインドで実行。Hold/phaseも通常イベントと同じ。無制限のホストJS実行ではない。 |
| `getExceptionStream` (`:414`) / `setErrorAndCloseFunction` (`:418`) | 同名の安全な等価アダプタ | `print/println/write/flush`を提供し、書込みをホストエラーログへ記録。Java `PrintStream` は公開しない。終了要求は共有実行の閉鎖フラグを設定し、以降の更新・Session・確定操作を拒否する。スクリプトが例外を捕捉しても呼出元のルール終了時に失敗として伝搬し、保存点/親取引の取消を要求する。Javaの終了ウィンドウは公開しない。 |
| `getSQLToSelect` (`:768`), `getSQLToGetLastDetailRowNumberValue` (`:817`), `getSQLToCheckSKDuplication(keys,isToUpdate)` (`:919`) | 同名、検証済みSQLite診断文字列 | 原典のDB方言・ModuleIDの生SQLではなく、現在の接続の物理表・引用済みの値/識別子・ActiveWhereに写像する。選択、親別末尾行、指定項目の重複確認のSQLは実行可能。`isToUpdate=true` は原典どおり現在行を複合主キー各項目の不一致OR条件で除外し、`false` のAUTO_NUMBER副キーは空文字を返す。未対応のSQL式は無加工で通さず拒否する。診断文字列を任意SQL実行APIに渡せるという意味ではない。 |
| Field `setValueOfResultSet(operator)` (`:1427`) | 同名 | Web TableOperatorの取得済み現在行を型別に読み込み、未読/仮想項目は原典と同じく取得前エラー/無操作とする。Javaの外部JDBCカーソルそのものは公開しない。 |

## 呼出元の取引境界（根拠: application-execution.ts、application-rule-execution.ts）

| 呼出元 | 経路と確認 |
|---|---|
| XF000起動/子 | 非同期 `Execution.invoke` + `TableEvaluators`。`application-execution.test.ts`で子更新、入れ子復元、取消/commit。`table-evaluator.spec.ts`で定義からブラウザ実行、重複/プレビュー/更新/明示commit。 |
| XF100一覧/選択 | 同期 `RuleExecution` + 同じEvaluator。`application-rule-execution.test.ts`でAR行ルールのpreview・書込・後続失敗・呼出元rollback、履歴。対話選択中の一覧は`RuleExecution.enableAsync`を使う。 |
| XF200単票 | `RecordInvocation.rules`（対話中は非同期）+ 同じEvaluator。`application-rule-execution.test.ts`でAUルールの更新・後処理失敗の行/履歴取消。`application-execution.ts`で単票保存の確定/取消。 |
| XF300見出し/明細 | `HeaderInvocation.rules`（非同期）+ 同じEvaluator。`application-header-execution.test.ts`でAR preview・更新・通常closeの確定、RETURN_CODE=99の取消、履歴/版を区別。 |
| LoginScript等同期ルール | `RuleExecution`。対話/commit/rollbackのInstance APIは拒否され、所有者の取引が境界。`application-table-evaluator.test.ts`で保存点/競合/履歴/版。 |
| XF310一括編集 | `applicationAggregate/writeApplicationAggregate` + 同期 `withRules/RuleExecution`。`header-detail.test.ts`で見出し/明細の保存後のAUからEvaluatorを書き、後続例外で見出し・明細・副作用・履歴・版が一緒に戻ることを検証。`Execution.invoke` の対話型XF310起動と未対応のXF310操作は [R20](handoff/issues/R20.md)・[R21](handoff/remaining-tasks.md)・[R22](handoff/issues/R22.md) の機能型/呼出経路依存であり、実装済み一括編集経路の取引未対応とは区別する。 |

各Evaluator更新中のcommit/rollback/対話呼出はどちらのVM経路でも拒否する。同期経路はそれ以外のInstance制御も未対応（非同期経路と同一ではない）。正常終了の確定ルールは呼出元に従い、特にXF300通常closeはcommit、RETURN_CODE=99は取消。全機能型の完成を示す表ではない。

## 外部依存

サブDB接続（DB属性）は単一SQLiteの接続・取引に統合されておらず明示的に拒否する（RV-04）。推奨: ローカルSQLiteにマップできるサブDBはATTACHを使う接続解決/スキーママッピングを設計し、同一所有者の保存点・rollback・障害回復を検証する。リモート異種DBは一つのSQLite取引と原子的に確定できないため、分散確定/補償と復旧ログの契約を別途定義するまで拒否を維持する。原版Windowsバイナリ・Mac実行比較およびRangeKey U04の配布版適用時点は未検証。RangeKeyで期限導出を自動適用する変更は、呼出箇所と対象フィールドが原典で確認できるまで行わない。選択上限1000行・作成1000個・更新の入れ子16段とVMの制限がある。

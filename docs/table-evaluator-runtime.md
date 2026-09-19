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

`addKeyValue`の2/4引数、複数条件、`setOrderBy`、`select/next`、`clear`、`getTableID/getTableName`、`setValueOf/addValue/getValueOf`、`getFieldOf/getFieldAt/getFieldCount`、`insert/update/delete`とbooleanのcheckOnly引数を実装。フィールド名は原版どおり `テーブルまたは参照別名_項目ID`。`clear`は原版と同じく検索条件を残すため、条件を作り直すときは新しいEvaluatorを作成する。

表ルールをHold込みで解釈し、BR/AR/BC/AC/BU/AU/BD/ADと参照前後を実行する。Evaluatorのルールは呼出元のinstance/variant/共有関数を使い、表のフィールド変数だけを一時的に差し替える。入れ子のEvaluatorから戻ると呼出元のフィールドを復元する。呼出元の機能ルールをEvaluatorの各行に再適用しない。

フィールドの値/旧値/変更判定、エラー、警告、編集可、有効、色、候補のアクセサーをEvaluator内で保持する。この保持だけで画面の色・編集可などの全反映を実装済みとはしない。DB読取の安全な整数はJavaScriptのnumber、CHARの末尾パディングは除去する。大きな整数と小数は精度を失わない文字列で保持する。原版の全Float変換とは未一致で、型別の比較が残る。DBのNULLと先頭空白、文字列の引用符は書戻しで維持する。

## 検査と取引

- 必須・型・桁・主キー/副キーの重複・参照先・親削除の検査を画面更新と共有する。入力や参照の拒否は0件とフィールドエラーを返す。未対応API・例外・競合はエラーとする。
- 親の取引が必須。TableOperatorとEvaluator、子XF000の更新は同じ接続を使う。明示した親のcommit/rollbackまで確定しない。
- 各Evaluator更新をSAVEPOINTで囲む。checkOnlyは業務行を保存せず、検査ルールが別表へ書いた変更も戻す。ルール中のフィールドエラー、後処理例外、呼出元で捕捉した失敗も行・履歴・セッション属性を戻す。
- AUTO_NUMBERは実保存時に割り当て、ACにも生成値を渡す。checkOnly内の明示採番は仮実行して破棄する。実保存で独立確定済みの番号は業務rollback後も保持する。[採番の対応範囲](numbering-runtime.md)。
- 省略時UPDCOUNTER、明示名、`*NONE`に対応。更新でカウンタを加算する。取得時の全値と更新トークンを保持し、取得後の変更を検出する。更新/削除前のselect/nextを必須にしている。
- 更新ルール内でのcommit/rollback・対話呼出は現在拒否する。単票UIなど全実行フレームへの接続は引き続き実装する。

## 原版との比較と残件

[配布版の実行結果](inventory/driver-db-reference.md)をテストから読み、参照なしのCRUD件数・イベント順を照合する。更新カウンタ3形式と異なるテーブルIDで、全DB行も確認した。**原版deleteのcheckOnly反転は修正している**。Webの `delete(true)` は検査、`delete(false)`/引数省略は削除。原版との差を比較結果に明記し、完全一致扱いにしない。

[単体/統合テスト](../packages/storage/src/application-table-evaluator.test.ts)では基本CRUD、検査中/後処理失敗時の副作用取消、重複、古い行、参照イベント・欠損・親削除、入力エラー、先頭空白・引用符を確認。[対話実行テスト](../packages/storage/src/application-execution.test.ts)では親TableOperator→子Evaluatorのcommit/rollback、入れ子ルールの取消と呼出元フィールド復元を確認する。参照イベントの全組合せは原版との実行比較前。

全Vitestは105件成功。TypeScript/lint/format、ビルド、機能台帳検査も成功。Edgeの既存15件成功後、[対話E2E](../tests/e2e/execution.spec.ts)の子更新をEvaluatorへ切り替え、入力待ちの再読込・不正入力の保持・更新保存を再検証して成功した。[読み込み用の動作例](../examples/interactive-flow.json)も同じAPIを使うよう更新し、起動中の版へ新しい検証プロジェクトとしてUIから取り込み、繰返し更新と取消を確認した。既存の58テーブル・744件は更新前後で全値ハッシュが一致し、下書き/適用版も2を維持した。

明細自動連番、全フィールドAPI・型/オプション、全参照条件/順序、全画面との取引境界、原版の全エラー時戻り値、Evaluator内の対話・外部DBは残件。未対応の明細自動連番・サブDB・ActiveWhere・範囲キーは明示的に停止する。選択上限1000行・作成1000個・更新の入れ子16段とVMの制限がある。M1 G01.1/G01.3は部分実装段階。

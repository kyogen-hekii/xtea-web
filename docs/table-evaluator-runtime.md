# TableEvaluatorの実装範囲

更新: 2026-10-16（S08 batch-1/4再開）。`instance.createTableEvaluator(tableID)`を通常の表/機能ルールとXF000の実行VMに接続し、統合済みXF290の全読取フェーズから同じアダプターを使うことも確認した。アプリのIDによる本体分岐はない。公開APIのローカル対応は下表の範囲。RangeKey、サブDB、未実装のXF390帳票呼出元は残件として保持する。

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

`addKeyValue`の2/4引数（比較・括弧による条件式。これは **RangeKey属性ではない**）、複数条件、`setOrderBy`、`select/next`、`clear`、`getTableID/getTableName`、`setValueOf/addValue/getValueOf`、`getFieldOf/getFieldAt/getFieldCount`、`insert/update/delete`とbooleanのcheckOnly引数を実装。フィールド名は原版どおり `テーブルまたは参照別名_項目ID`。`clear`は原版と同じく検索条件を残すため、条件を作り直すときは新しいEvaluatorを作成する。両方の`addKeyValue`は原典`:284,369`のように既存の検索カーソルと更新対象を破棄し、次の`next`で追加後の条件を再検索する。

表ルールをHold込みで解釈し、BR/AR/BC/AC/BU/AU/BD/ADと参照前後を実行する。Evaluatorのルールは呼出元のinstance/variant/共有関数を使い、表のフィールド変数だけを一時的に差し替える。入れ子のEvaluatorから戻ると呼出元のフィールドを復元する。呼出元の機能ルールをEvaluatorの各行に再適用しない。

フィールドの値/旧値/変更判定、エラー、警告、編集可、有効、色、候補のアクセサーをEvaluator内で保持する。この保持だけで画面の色・編集可などの全反映を実装済みとはしない。DB読取の安全な整数と原典 `XFTableEvaluator.java:1427–1445` の **すべての** FLOAT (`Float.parseFloat`, binary32) はスクリプト上のnumberとして読み出す。`123456.75` や高精度値でも `+` は数値演算となる。DBから読んだ元の10進文字列は別に保持し、スクリプトがそのフィールドに代入しない限り、検査・書戻しにそのまま使う。`0.10` を読み別フィールドだけ更新/checkOnly/再読込しても `0.10` の精度・桁を保存する。意図的な代入後は代入値で検査・保存する（元の文字列を使い回さない）。CHARの末尾パディングは除去し、DBのNULLと先頭空白、文字列の引用符は書戻しで維持する。Java 8の `Float.toString` とJS文字列表現だけの差は [ADR 0006](adr/0006-java8-floating-point-text.md) の範囲とし、数値結果や保存値の差まで許容しない。

## 検査と取引

- 必須・型・桁・主キー/副キーの重複・参照先・親削除の検査を画面更新と共有する。入力や参照の拒否は0件とフィールドエラーを返す。未対応API・例外・競合はエラーとする。
- 親の取引が必須。TableOperatorとEvaluator、子XF000の更新は同じ接続を使う。明示した親のcommit/rollbackまで確定しない。
- 各Evaluator更新をSAVEPOINTで囲む。checkOnlyは業務行を保存せず、検査ルールが別表へ書いた変更も戻す。ルール中のフィールドエラー、後処理例外、呼出元で捕捉した失敗も行・履歴・セッション属性を戻す。
- AUTO_NUMBERは実保存時に割り当て、ACにも生成値を渡す。checkOnly内の明示採番は仮実行して破棄する。実保存で独立確定済みの番号は業務rollback後も保持する。[採番の対応範囲](numbering-runtime.md)。`DetailRowNumberAuto=T` は別の仕組みで、主キー中最後の基本型INTEGER項目（物理型INTEGER/SMALLINT/BIGINT）を行番号とし、その他の主キーを親スコープとして実保存時に `MAX+1` を同一SAVEPOINTで採番する。checkOnlyでは番号を予約せず、rollbackで行番号も戻る。親キーを欠く/上限超過は失敗する。
- 省略時UPDCOUNTER、明示名、`*NONE`に対応。更新でカウンタを加算する。取得時の全値と更新トークンを保持し、取得後の変更を検出する。更新/削除前のselect/nextを必須にしている。
- 更新ルールは対話待ち・子機能呼出中も同じSAVEPOINTを保持する。接続単位のEvaluatorスタックで子VMのTableOperator/Evaluator/Session書込を外側の原子操作に帰属させる。子画面の通常closeによる自動commitは外側のEvaluator終了まで抑止し、明示commit/rollbackは子VMでも拒否する（原子性を守る意図的な制限）。checkOnly/失敗/取消は子の業務行・履歴・版・Session属性も戻す。待機中に接続/取引をpark/rebaseしない。

## 原版との比較と残件

[配布版の実行結果](inventory/driver-db-reference.md)をテストから読み、参照なしのCRUD件数・イベント順を照合する。更新カウンタ3形式と異なるテーブルIDで、全DB行も確認した。**原版deleteのcheckOnly反転は修正している**。Webの `delete(true)` は検査、`delete(false)`/引数省略は削除。原版との差を比較結果に明記し、完全一致扱いにしない。

[単体/統合テスト](../packages/storage/src/application-table-evaluator.test.ts)では基本CRUD、検査中/後処理失敗時の副作用取消、重複、古い行、参照イベント・欠損・親削除、入力エラー、先頭空白・引用符を確認。[対話実行テスト](../packages/storage/src/application-execution.test.ts)では親TableOperator→子Evaluatorのcommit/rollback、入れ子ルールの取消と呼出元フィールド復元を確認する。参照イベントの全組合せは原版との実行比較前。

現行の自己検査はコミット後の `.scratch/gate/<sha>.json` を正とする。過去の配布版比較と今回の実装自己検査・独立レビューは別の証拠であり、この文書だけで互換性検証済みとはしない。[対話E2E](../tests/e2e/execution.spec.ts)と[専用E2E](../tests/e2e/table-evaluator.spec.ts)は定義から実行し、入力待ちの再読込と保存/検査/後処理失敗を確認する。この作業で稼働中インスタンスへの適用は行わない。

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
| XF110一覧一括編集 | `Execution.batch` + retained `RuleExecution`。`application-evaluator-callers.test.ts`で通常/共通子からのBU→Evaluator→子XF000→入れ子Evaluator→対話待ち、CHECK、後続AU失敗の行/履歴/版取消と新しい呼出での修正保存を検証。原典XF110`:1987–1989`は同じInstanceをEvaluatorへ渡し、`:802–808,859–865,2033–2047`はSession呼出/共有取引/呼出元bindings。R09–R11は統合済みであり、R20–R22をXF110のブロッカーにしない。 |
| XF310一括編集 | 同期 `applicationAggregate/writeApplicationAggregate` と対話型 `Execution.aggregate` は共通 `RuleExecution` + Evaluator。`header-detail.test.ts`のAU後処理失敗に加え、`application-evaluator-callers.test.ts`で通常/共通子からのBU→Evaluator→子XF000→入れ子Evaluator→対話待ち、CHECK、後続明細AU失敗、held VM修正保存、業務行/履歴/版を検証。原典XF310`:1109–1115,1155–1161,3650–3657,3721–3723`。R20の呼出元は統合済み。 |
| XF290単票PDF | 統合済み `Execution.invokeFrame(XF290)` → `readReportRecord` → 非同期 `RuleExecution` + 同じEvaluator。原典XF290`:764–766`はこのInstanceを渡し、`:634–710`はBR/ARと参照フェーズ、`:315–389`は正常closeのcommit・異常closeのrollback・共有子呼出を定義する。`application-evaluator-report.test.ts`は直接/共通呼出、全読取フェーズ、CRUD/checkOnly/参照/入力検証/競合、同表と入れ子項目の復元、子VM対話待ち、例外/上限/割込/取消の解放、履歴/版、親との相互可視性、明示commit/rollbackを検証する。 |

非同期経路はEvaluator更新中の対話/子機能を許可する。同時に`TableEvaluators.inOperation(db)`と`noteWrite(db, publish)`が接続内の全VMで原子的な親を共有する。`Execution.commitReturn`はEvaluator動作中の子自動commitを抑止し、明示commit/rollbackは全VMで拒否する。`parkAggregate`は原子操作中の接続破棄を禁止する。同期経路に対話を追加したわけではなく、同期ルールのInstance制御は引き続き所有者の取引に従う。通常の非Evaluatorフレームの境界はS09の所有範囲。この変更はその確定規則を置き換えない。特にXF300通常closeはEvaluator外ではcommit、RETURN_CODE=99は取消。全機能型の完成を示す表ではない。

## 外部依存

サブDB接続（DB属性）は単一SQLiteの接続・取引に統合されておらず明示的に拒否する（RV-04）。推奨: ローカルSQLiteにマップできるサブDBはATTACHを使う接続解決/スキーママッピングを設計し、同一所有者の保存点・rollback・障害回復を検証する。リモート異種DBは一つのSQLite取引と原子的に確定できないため、分散確定/補償と復旧ログの契約を別途定義するまで拒否を維持する。XF290（R15/R16）は統合済みで、Evaluator実行証拠を追加した。XF390（R23/R24）の帳票呼出元は未実装のため、その呼出元証拠だけを所有者実装後に追加する。原版Windowsバイナリ・Mac実行比較およびRangeKey U04の配布版適用時点は未検証。RangeKeyで期限導出を自動適用する変更は、呼出箇所と対象フィールドが原典で確認できるまで行わない。選択上限1000行・作成1000個・更新の入れ子16段（子VMを含む接続全体）とVMの制限がある。

## S08 batch-3 criteria checklist

Original source is the read-only pinned Driver `6c077773b74c6d7dbcc253835cf8d347e4ffb1ef` copy, not modified by this work. Prior independent review: [S08-851d4c08](review/reports/S08-851d4c08.md). This resumption preserves those integrated implementations and adds caller evidence; it does not constitute another independent review or ledger promotion.

| Criterion | Source / implementation evidence | Disposition |
|---|---|---|
| 1 — public API / overloads / context | `XFTableEvaluator:183–817,1067–1276`; API table above; `application-table-evaluator.test.ts` CRUD, diagnostic/manual scripts/reference API and both cursor-invalidation overloads; shared Instance/Session and field restoration in caller tests. | Available criteria implemented. |
| 2 — parent-scoped detail sequence | `:103–113,550–560,817 onward`; existing detail-scope/rollback/duplicate/missing-parent/overflow/stale tests. Uses same savepoint; no S16 policy change. | Implemented, retained. |
| 3 — reference/events/conditions | `:437–705,1067–1276`; existing reference phase, nullable/optional, post-BR keys, Hold, ActiveWhere/FixedWhere/comparison/order tests. | Available criteria implemented; only U04 RangeKey is blocked. ActiveWhere/FixedWhere additions remain intentionally documented. |
| 4 — types/options/fields | `:1279–1698`; existing exact raw vs binary32 reads, metadata/virtual/reference fields, choices and YMONTH/FYEAR/MSEQ, NoUpdate/errors/warnings tests. | Implemented locally, retained; `delete(true)` inversion correction remains intentional. Java color/text differences remain compatibility-unverified, not hidden. |
| 5 — all available callers / atomic waits | XF110/XF310 source ranges in caller table; `application-evaluator-callers.test.ts`: ordinary/common XF110/XF310, nested child VM, dialogs without replay, CHECK, failures, audit/revisions, column/header/Evaluator binding restoration, cancellation; XF200 child normal close cannot destroy the outer savepoint; explicit child commit/rollback rejected. Existing XF000/XF100/XF200/XF300 and conflict tests remain. XF290 source and new caller tests are listed above and below. Connection-scoped `TableEvaluators` and minimal VM/Execution glue own atomic suspension; S09 owns ordinary frame boundaries. | Available criteria implemented, including XF290. External sub-DB contract and absent XF390 report owner remain blocked. |
| 6 — unit/browser evidence | Dedicated unit file plus existing suite; `tests/e2e/table-evaluator.spec.ts` arbitrary definition IDs, positive/duplicate/preview/update/commit, nested Evaluator child wait after browser reload, preview and caught late failure. | Clean-commit gate artifact `.scratch/gate/<sha>.json` is the verification record; no deployment/push. |

Exact implementation blockers retained: **U04 RangeKey application/expiry/reference ordering contract**; **external sub-DB connection, atomic transaction and crash-recovery contract**; **XF390 owners R23/R24 absent**. XF290 R15/R16 are integrated, tested callers, not blockers. No XF110 or retained XF310 invocation blocker remains. Original binary behavior comparison for the new combinations and Windows/Mac operation remain **unverified** and must not be represented as compatibility verification.

## S08 2026-10-16 resumption — XF290 criteria evidence

R15/R16 already wired XF290 through the shared `RuleExecution`/`TableEvaluators` environment. No new report-specific Evaluator adapter, duplicate transaction owner, ID dispatch or S09 checkpoint change was needed. This resumption adds definition-driven regression evidence for that real owner, rather than a synthetic VM labeled as a report.

- [Dedicated unit tests](../packages/storage/src/application-evaluator-report.test.ts) use [an arbitrary-ID fixture](../tests/fixtures/evaluator-report.ts). Direct XF290 and XF000 → XF290 paths run required/reference/duplicate validation, select/next, numeric oldValue, insert/update/delete and every checkOnly form, stale-snapshot rejection, reference values, virtual-field metadata and warning isolation. Same-table `evalScript` bindings and recursive Evaluator/child-VM bindings restore the original report field objects, including after async suspension and caught failure.
- Every native report read phase (`BR/empty`, `AR/BR()`, `AR/BR(party)`, `AR/AR(party)`, `AR/AR()`) invokes the same Evaluator. Native source: `XF290.java:634–710,764–766`; Evaluator CRUD/checkOnly/events: `XFTableEvaluator.java:437–705`; shared instance bindings: `:1067` onward. The original `delete(true)` inversion is still an intentional Web correction, not an identical-behavior claim.
- Nested checkOnly, caught AC exception, external cancellation, uncaught exception, API quota, interrupt and fatal Evaluator close assert rows, exact history/revision membership and Session state. A fresh invocation succeeds after every terminal cleanup path. History `function_id` remains the real report or child owner. Parent pending writes are visible to the report; the common parent sees successful Evaluator changes after return. Explicit report rollback removes completed Evaluator work; explicit commit followed by exception retains only its committed work (source `XF290.java:315–389`). S09 continues to own the shared checkpoint implementation.
- [Dedicated browser spec](../tests/e2e/table-evaluator-report.spec.ts) invokes common → XF290 → Evaluator → child XF000, reloads during the actual child option dialog, resumes once and downloads/inspects the real PDF. Save, full CRUD, preview, caught late failure and uncaught failure distinguish committed work, unpublished pending rows, reverted rows and missing output. Existing [Evaluator browser spec](../tests/e2e/table-evaluator.spec.ts) is retained.

| Whole-item criterion | Current state |
|---|---|
| 1 — public API / overloads / caller context | Available scope implemented; retained API inventory plus real XF290 shared-instance/binding evidence. |
| 2 — parent-scoped detail sequence | Implemented, retained existing allocation/checkOnly/rollback/conflict tests; unrelated S16 reservation policy untouched. |
| 3 — reference conditions/events | Available scope implemented; reference validation/read also covered from XF290. **Blocked only on U04** RangeKey application/expiry/reference-order contract. |
| 4 — types/options/field API | Implemented local supported scope; existing type suite retained plus report numeric oldValue/virtual/reference/warning tests. Intentional delete correction remains visible. |
| 5 — all caller transaction/failure semantics | All implemented caller types, now including XF290, have evidence. **Blocked only on I04/I05 external sub-DB connection/atomic transaction/recovery design and absent XF390 R23/R24 owner.** |
| 6 — unit/browser / clean commit gate | New dedicated tests plus retained suites; the commit's `.scratch/gate/<sha>.json` is the verdict. Command includes `--spec tests/e2e/table-evaluator.spec.ts --spec tests/e2e/table-evaluator-report.spec.ts`. No independent review claimed. |

Original Windows binary/Mac comparison and the new event combinations' original-binary behavior remain unverified, not implementation blockers or compatibility claims. No ledger edits, deployment or remote push.

### S08 2026-10-16 review corrections (RV-S08-1016-01 / RV-S08-1016-02)

Both findings were reproduced before the shared adapter changes: `application-table-evaluator.test.ts` plus `application-evaluator-boundaries.test.ts -t RV-S08-1016` produced ten failures against the prior `c4bacfb61db8` implementation. These were implementation self-checks, not reviewer-run tests.

- **RV-S08-1016-01:** remove the extra all-`isNull()` lookup bypass. Native `XFTableEvaluator.java:475–493` always queries references in AR (including nullable numeric-zero keys); writes `:521–523,580 onward,650 onward` skip only when **any** component is nullable and **any** component is null, before BR(alias). Zero remains the field API's numeric null sentinel but is a valid SQL key for a nonnullable reference (`XFUtility.java:902–917`). The pre-event composite predicate is unchanged; the lookup still uses post-BR(alias) values. Shared regressions assert nullable/nonnullable zero reads, reference events, checkOnly and real insertion, alongside the retained independent-component BC/BU/BD composite tests.
- **RV-S08-1016-02:** `application-evaluator-definition.ts` makes the host select the last PK field of INTEGER basic type once for public API/field metadata, persistence and diagnostic SQL. `XFTableEvaluator.java:103–113` and `XFUtility.java:843–849` include physical SMALLINT and BIGINT. Shared regressions cover both types' metadata, executable parent-filtered diagnostic SQL, parent-scoped sequences, checkOnly and first insertion after rollback. Existing INTEGER edge/conflict/overflow tests remain. The transactional row sequence and its existing integer cap/type validation are unchanged; S16 independent control-table reservation is untouched.

The [new real XF290 regressions](../packages/storage/src/application-evaluator-boundaries.test.ts) use [a definition-driven fixture](../tests/fixtures/evaluator-report-boundaries.ts) for INTEGER, SMALLINT and BIGINT: required reference key 0, BC and AR reference values/events, preview/real inserts across two parents, metadata and diagnostic SQL, exact rows/history/revisions, full shared rollback followed by fresh numbering. The [dedicated report browser spec](../tests/e2e/table-evaluator-report.spec.ts) invokes these definitions and inspects the resulting PDF. INTEGER isolates the zero-key failure from the SMALLINT/BIGINT metadata failure. After explicit business rollback, normal report close checkpoints only its rendered output; no business rows/history/revisions survive.

The correction commit's clean `.scratch/gate/<sha>.json` is the verdict; the command includes `--spec tests/e2e/table-evaluator.spec.ts --spec tests/e2e/table-evaluator-report.spec.ts`. U04, I04/I05 and absent XF390 R23/R24 remain separate blockers. These local findings are fixed, not reclassified as external dependencies. Original-binary/Mac comparison remains unverified; no independent re-review is claimed here.

### S08 2026-10-16 review-2 correction (RV-S08-1016-03)

Resumed `18a8ef423122` without replacing the prior zero-key or INTEGER-basic numbering fixes. The new shared CHAR/INTEGER and real XF290 regressions reproduced **three failures** before the fix (`ID: NULLにできない項目です。`), then passed with the same assertions after it. Command: `npm test -- packages/storage/src/application-table-evaluator.test.ts packages/storage/src/application-evaluator-boundaries.test.ts -t RV-S08-1016-03`; raw red/green logs are local under `.orchestration/rv03-{red,green}.log`. This is implementation self-check evidence, not independent review.

- Reference lookup now binds an actual raw SQL NULL directly instead of applying the referenced PK's write-time NOT NULL constraint. The existing equality predicate produces no reference row, so `next()` continues through `AR/AR()` without firing row-found `AR(alias)`. Field/API null sentinels and persisted NULL remain separate. Non-NULL values still use the existing typed/padded binding, including numeric zero. Storage/write validation is unchanged.
- Native basis: `XFTableEvaluator.java:475–493` runs `BR(alias)` before lookup and `AR(alias)` only when found; `:1155–1201` builds reference predicates without target write validation. `XFTableOperator.java:1079–1097` and Evaluator `:1427–1445` expose CHAR SQL NULL as empty text. The Web keeps raw SQL NULL for lossless persistence and safely treats its reference equality as no-match, rather than coercing it to zero/empty or changing the global field API. No original-binary equivalence for these new combinations is claimed.
- Shared tests read matching → actual NULL → matching rows with CHAR and INTEGER keys, asserting empty reference values, complete event order, continued iteration, oldValue, executable NULL diagnostic SQL, unchanged rows and no audit writes. Existing numeric-zero, `BR(alias)` fill and independent-component nullable BC/BU/BD regressions are retained unchanged.
- The definition-driven XF290 fixture reads a found reference, a real NULL with no fill, and a real NULL filled by `BR(alias)`. Unit and browser tests assert exact read values/phases and real PDF output; the unit also checks that both stored NULLs remain NULL and only the parent's six seed rows/history/revisions are committed. There is no report-specific production adapter.

The correction commit's clean `.scratch/gate/<sha>.json` is the verdict, using `npm run gate -- --spec tests/e2e/table-evaluator.spec.ts --spec tests/e2e/table-evaluator-report.spec.ts`. Remaining external blockers are unchanged: U04 RangeKey, I04/I05 sub-DB, absent XF390 R23/R24. Original Windows binary/Mac comparison remains unverified. No ledger edit, deployment or remote push.

### S08 review-1 corrections (RV-S08-01 / RV-S08-02)

Both findings were reproduced against `6f6c5bae93f3` before changing implementation, using `application-evaluator-callers.test.ts -t RV-S08`: post-insert read-only/write cases failed on the Evaluator rollback guard; post-insert exceptions could not offer recovery; quota/interruption left XF310 waiting with a failed VM. These were five failing regression cases, not reviewer-run tests.

- **RV-S08-01:** `FunctionAfterInsert` inside an Evaluator owns a child-only savepoint. Parent dirtiness is not a child failure; successful child writes remain with the Evaluator. A post-insert exception cancels only that child's pending rows/history/revisions, offers the existing warning, and leaves parent/XF200/Evaluator writes pending until their actual owner commits or rolls back. The original `XF200.java:1638–1653` ignores the post-insert return map and closes with code 10. Outside an Evaluator the existing already-committed-insertion/explicit-child-commit behavior is unchanged. Added tests assert the exact surviving row, history and revision keys for read-only, writing and throwing children with prior parent writes.
- **RV-S08-02:** validated guest `abort` requests are exempt from API quotas and cancellation guards; data/control calls are not. Host `abortPending()` unwinds an interrupted VM's local Evaluator stack before ancestor frame rollback, independent of guest catch/finally. SQL cleanup failures still propagate, while connection ownership and numbering-preview resources retire in `finally`; a cleanup-failed registry cannot be reused. Quota exhaustion/interruption marks `RuleExecution` irrecoverably failed (`RuleVMError`), even if guest JS catches the error, so XF310 cannot reuse that VM as a recoverable 422 input attempt. Ordinary field validation/fully unwound rule errors retain their existing recovery semantics. VM disposal runs even if host cleanup throws.

Regressions: retained XF310 quota and interruption terminate cleanly, then a fresh invocation saves once; child XF000 quota/interruption unwind both nested registries without stale-savepoint/order errors; direct quota tests observe the actual guest abort reaching the host, unchanged rows/history/revisions/Session, and refusal to reuse the failed VM; host tests cover nested ownership and deliberately missing SQL savepoints with visible errors, drained ownership and subsequent clean operations. Tests are in `application-evaluator-callers.test.ts` and `application-evaluator-cleanup.test.ts`; unchanged `application-record-continuation.test.ts` checks the non-atomic post-insert contract. The clean correction commit's `.scratch/gate/<sha>.json` is the self-check verdict. Independent re-review is separate and not claimed here.

# XF300の見出しキー入力の原典参照

2026-09-22。R17-keys（キー不足時の入力・訂正再試行・取消）の原典確認記録。版・ハッシュは [sources.json](sources.json) 台帳に基づく。以前の [72ケースの共通呼出比較](driver-header-execution-reference.md) と [69ケースの制御比較](driver-header-reference.md) はキー入力を含まない。

## 原典

| 対象 | 版 / 固定 | 位置 |
| --- | --- | --- |
| `driver/help/Function300.HTML` | 配布 1.3.36 / sha256 `db88db3207faa2148066052acdd9de5f17a5e691eadc76a2db1ae33b67021a94` | 冒頭の説明（空のキー値マップでダイアログ）と「アルゴリズム・パターン」の `If パラメータに見出しテーブルのKey値が不足していれば・Key値の入力用ダイアログの表示` |
| `src/xeadDriver/XF300.java` | 固定 1.3.34 / `6c077773b74c6d7dbcc253835cf8d347e4ffb1ef` | `fetchHeaderRecord` L1250〜1400、`XF300_KeyInputDialog` L8762〜8900 |
| `src/xeadDriver/XFUtility.java` | 同上 | `getNullValueOfBasicType` L360、`isNullValue` L378 |
| `src/xeadDriver/Res.java` / `Res_ja.java` | 同上 | `FunctionMessage29`、`FunctionError23`、`FunctionError37`、`FunctionError38` |

行位置は固定 1.3.34 のもの。ヘルプ（配布 1.3.36）は「起動時に空のキー値マップが渡された場合、キー値入力のためのダイアログが表示されます」およびアルゴリズム図で固定ソースの実装と一致する。

## fetchHeaderRecord の契約（固定 1.3.34）

1. **不足判定**（`keyInputRequired`、ループの前で1回だけ計算）。見出しテーブル主キー各項目について:
   - parmMap に修飾名 `表ID.項目ID` があれば、その値を無条件に `項目ID` へコピーする。値が nullValue と等しければ required。
   - 修飾名が無く `項目ID` があり、その値が nullValue と等しければ required。
   - どちらも無ければ required。
   - nullValue は `getNullValueOfBasicType`: INTEGER/FLOAT系は `0`、STRING/DATE/TIME系は `""`。`isNullValue` は数値の `"0"` / `"0.0"` も null 扱いする。
2. **検索ループ**（`while (recordNotFound)`）:
   - required なら `XF300_KeyInputDialog.requestKeyValues(message)` を呼ぶ。メッセージが空なら `FunctionMessage29`（`＊キー値を入力して「OK」を押してください。`）を表示する。
   - ダイアログが空のMapを返した場合（Cancel・閉じるボタン）: `isClosing=true`、`returnMap_.put("RETURN_CODE","01")`、`closeFunction()`。`closeFunction` は RETURN_CODE が 99 でなければ `session_.commit(true)` で**共有commit**する。
   - OK は全キー項目の内部値が nullValue でないときのみ通る。1つでも null なら `FunctionError23`（`正しい値を指定してください。`）を表示してダイアログは開いたまま。通ると `parmMap_ = ダイアログのkeyMap` で**無条件に置き換え**、`returnMap_.putAll(parmMap_)` でキーを戻りMapへも入れる。置き換えのため、呼出元が渡したキー以外の引数（INITIAL_MESSAGE、DISABLED_*、INSTANCE_MODE 等）はフレームの parmMap から失われる。returnMap は開始時に parmMap のコピーを持つため、呼出元の引数はそちら経由で残る。
   - `BR`（見出し読取前スクリプト）を実行してから SELECT。見つかればループを抜ける。
   - 見つからなければ: required なら `FunctionError37`（`＊指定されたキー値を持つデータが存在しません。`）を次のダイアログのメッセージにして再試行（**BRは再試行ごとに再実行される**。失敗試行のBR副作用も取り消されない）。required でなければ `FunctionError38`（`選択されたデータは現時点で処理できません。`）を表示して（`cancelWithoutMessage=false` のとき）`RETURN_CODE=01` で閉じる。この閉じも 99 以外なので commit する。
3. **ダイアログの実体**（`XF300_KeyInputDialog`）:
   - 項目は見出しテーブル主キー全部。`XF300_HeaderField` を `DataSource=表ID.項目ID` で生成し編集可。初回は空（呼出元から一部キーが来てもプレフィルしない）。ダイアログと項目はフレームで1回だけ生成し再利用するため、**再表示では前回入力が残り、その場で訂正できる**。
   - キャプションは項目名（無ければ項目ID）。OK は `getInternalValue()` の型（INTEGER系=整数、FLOAT系=実数、文字/日付=文字列）でMapへ入れる。
4. **再読取**（子コード10/20/30後、構成ツリー選択）は `fetchHeaderRecord(true)`: parmMap に現行キーが残っている限り required にならず再入力は起きない。このとき見つからなければメッセージ無しで `RETURN_CODE=01` で閉じる。

## Web実装との対応（2026-09-22 実装）

| 原版 | 実装先 |
| --- | --- |
| keyInputRequired 判定 | `HeaderInvocation` constructor（qualified名優先・nullValue=0/''）。`application-header-key-input.ts` の `isNullKeyValue` |
| キー入力ダイアログ | `HeaderInvocation.keyDialog` → 既存の入力ダイアログ契約（`kind:'input'` + fields + 確定/キャンセル）。型は `keyDialogFields` が NUMERIC/DATE/ALPHA へ対応付け、型・桁の検証は既存 `reply()` の共通項目検証を再利用 |
| FunctionError23 の継続表示 | `acceptKeys` がメッセージを返し、実行ループが同じダイアログを再提示（値は保持） |
| parmMap 置換＋returnMap へのキー追加 | `acceptKeys` 内の `replaceParameters(entered)` / `replaceReturnMap({...returnMap(), ...entered})`。数値キーは `Number`（原版の内部値型）、文字/日付は文字列 |
| 検索ループ・FunctionError37 再試行 | `application-execution.ts` `header()` のループ。`read()` を再実行し BR も再実行される。失敗試行の副作用を取り消さないのも原版どおり |
| Cancel / 全キー指定で未存在の 01 閉じ | `closeWithCancelCode()`（`RETURN_CODE=01`）→ 既存の閉じ契約（99以外は共有commit）。FunctionError38 は `state.logs` に記録 |
| 再読取での再入力回避 | 初回読取のみ `initialReadMiss` を受理。再読取の読取失敗は既存のフレーム失敗契約を維持（原版は01閉じ。既知差として残す） |

## 検証の範囲と未検証

- **実装比較（このworktree）**: 専用単体9ケース＋既存回帰。値・型・メッセージ・戻りコード・commitの有無は上の表のとおり原版ソースに対応づけた。
- **probe（未検証）**: JVMがこの環境に無く（`java` 無し）、キー入力のprobe比較は実行できていない。実施する場合の注入範囲: `XF300_KeyInputDialog` の項目 prefill と OK/Cancel ハンドラの直接呼出（Swingモーダルの表示待ちを注入で排除）。実処理の範囲: `fetchHeaderRecord` の while ループ、BR/SELECT/returnMap、`closeFunction` の commit、`Session.executeFunction` の親復帰。メッセージ文面とダイアログの見た目（座標・サイズ）は比較対象外。
- **配布 1.3.36 の実GUI動作（未検証）**: ヘルプ記述とは一致するが、配布版でのダイアログ実動作照合は未実施。
- **未検証の細部**: BIGINT主キーの2^53超（JSON数値の精度限界）、BOOLEAN主キー、TIME/TIMESTAMP主キーのダイアログ編集は原版との実比較が無い。

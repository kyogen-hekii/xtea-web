# XF300の見出しキー入力の原典参照

2026-09-22。R17-keys（キー不足時の入力・訂正再試行・取消）の原典確認と、実比較（probe）の記録。版・ハッシュは [sources.json](sources.json) 台帳に基づく。既存の [72+20ケースの比較](driver-header-execution-reference.md) と [69ケースの制御比較](driver-header-reference.md) はキー入力を含まず、本書が補完する。

## 原典

| 対象 | 版 / 固定 | 位置 |
| --- | --- | --- |
| `driver/help/Function300.HTML` | 配布 1.3.36 / sha256 `db88db3207faa2148066052acdd9de5f17a5e691eadc76a2db1ae33b67021a94` | 空のキー値マップでダイアログ表示の記述と「アルゴリズム・パターン」 |
| `src/xeadDriver/XF300.java` | 固定 1.3.34 / `6c077773b74c6d7dbcc253835cf8d347e4ffb1ef` | `fetchHeaderRecord` L1250-1400、`XF300_KeyInputDialog` L8762-8900、`cancelWithException` L1200、`setErrorAndCloseFunction` L1147 |
| `src/xeadDriver/XFUtility.java` | 同上 | `getNullValueOfBasicType` L360、`getBasicTypeOf` L843、`XFTextField.getStringNumber` L5054、`XFTextField.getInternalValue` L5098 |
| `src/xeadDriver/Res.java` / `Res_ja.java` | 同上 | `FunctionMessage29`、`FunctionError5`、`FunctionError23`、`FunctionError37`、`FunctionError38` |
| 配布バイナリ | 1.3.36（`%LOCALAPPDATA%/XTeaLab/driver/xteadrv.jar`、javapで確認） | `fetchHeaderRecord` のループ構造は固定ソースと一致 |

## 実比較（probe）の方法と結果

[DriverProbe.java](../../tools/reference-probe/DriverProbe.java) に `xf300KeyInputs` 10ケースを追加し、配布1.3.36バイナリと固定1.3.34ソースの両方で実行した。隔離した一時Derby、複合主キー `(TENANT INT, CODE CHAR(8))` の fixture 表、実在の `XF300_KeyInputDialog`（unsafe構築＋`initComponentsAndVariants`、OK/Cancelは実ボタンハンドラ、拒否されたOKはダイアログが開いたままになる）を使用。`requestKeyValues` は原メソッドのまま。

結果: **`xf300KeyInputs` は binary==pinned（10ケース完全一致）**。既存の全配列（xf300Controls/xf300Actions/xf300RowActions等23配列）も前回出力から一切変わらない。`comparedBehaviorEqual: false` の4パス（fieldControls×3、checkLists）は本件以前から既知の差分であり、キー入力には無関係。

- 出力: `.scratch/key-probe/driver-key-reference.json`（このworktree、Git外）
- ログ: `.scratch/worker-logs/probe-key-verify-01/02.log`、javap出力 `.scratch/key-probe/keydialog-bytecode.txt`
- 実行: `node --import tsx tools/verify-driver-reference.ts "%LOCALAPPDATA%/XTeaLab" <固定ソースルート> .scratch/key-probe/driver-key-reference.json`

## 確定した契約（実測。以前のソースだけの記述を修正）

| # | ケース | 観測された原版の動作（1.3.36==1.3.34） |
| --- | --- | --- |
| 1 | 空マップで起動 | ダイアログ表示。メッセージは `＊キー値を入力して「OK」を押してください。`。項目内部値は TENANT(整数)=`"0"`、CODE(文字)=`""`。Cancel → keyMap空 → `RETURN_CODE=01`、isClosing、`close:01`、**共有commitで外来の先行書込が確定する** |
| 2 | 複合キーの一部のみ供給 | ダイアログ表示（項目は空。供給済み値もプレフィルしない）。OK → keyMapは**文字列**（`{"TENANT":"2026","CODE":"A"}`）でparmMapを**置換**（呼出元の他引数はparmMapから消える）、returnMapは呼出元引数のコピー＋キー文字列＋`RETURN_CODE=00`。BRは入力キーで1回実行 |
| 3 | 呼出元が `Integer 0` | `0.equals(Integer 0)` → **required、ダイアログ表示** |
| 4 | 呼出元が `文字列 "0"` | equals不成立 → **ダイアログ無し**、BRが `TENANT="0"` で実行され検索 → 未存在なら FunctionError38 のポイントへ（probeではヘッドレス制限でメッセージダイアログ生成時にNPE、RETURN_CODE代入前） |
| 5 | 呼出元が `Double 0.0` | 4と同じ（`Double(0.0).equals(Integer 0)` は不成立） |
| 6 | 呼出元が明示 `null` | nullチェックの `value.equals(...)` が **NPE**（BRもダイアログも前）→ `cancelWithException` = FunctionError5表示＋**rollback**＋`setErrorAndCloseFunction` → **RETURN_CODE=99**、commit無し |
| 7 | 修飾名 `表.項目` と項目IDの両方 | 修飾名が優先され項目IDへコピーされる（平名2026でも修飾名0ならrequired）。returnMapには平名の値が開始コピーとして残る |
| 8 | ダイアログで文字キーが空のままOK | `"".equals("")` → FunctionError23 `正しい値を指定してください。` を表示し**ダイアログは開いたまま**、打った値は項目に残る。訂正OKで閉じる |
| 9 | 数値キー未入力のままOK | 内部値 `"0"` は `Integer 0` と**等しくないため受理**され、TENANT=0で検索 → 未存在 → FunctionError37 `＊指定されたキー値を持つデータが存在しません。` で**再入力**（値は保持、BRは試行ごとに再実行=2回）→ 訂正OKで読取成功 |
| 10 | 全キー指定＋該当無し | ダイアログ無し → 4/5と同じ FunctionError38 のポイント |

`fetchHeaderRecord` の `keyInputRequired` はループの前で一度だけ計算され、ダイアログ応答後の未存在では FunctionError37 で再入力になる（bytecodeで確認: 299-512のループ、`iload 6`）。ダイアログOKは内部値（常に文字列）を `Integer 0` と `equals` 比較するため、**数値キーの0/空はOKを通過し検索に進む**。文字列型（CHAR/VARCHAR/DATE等、getBasicTypeOfのSTRING）のみ空文字が FunctionError23 で拒否される。

## Web実装との対応（2026-09-22 probe後に整合させた）

| 原版 | Web実装 |
| --- | --- |
| keyInputRequired（Integer 0 / ""のみ、修飾名優先） | `HeaderInvocation` constructor＋`isNullKeyValue`。JSON数値0をInteger 0対応、JSON文字列"0"は供給扱い |
| 明示null → NPE → 99＋rollback | その場で `KEY_CANCELLED`（FunctionError5文言）＋キー名でfail → フレーム失敗＝未確定取消。probe `caller-explicit-null` と対応 |
| ダイアログ（項目・メッセージ・OK/Cancel・保持） | 既存の入力ダイアログ契約（`kind:'input'`）。`acceptKeys` は数値0/空を受理して'0'で検索へ、文字キーの空のみFunctionError23で再提示。キーは**すべて文字列**でparmMap/returnMapへ（大きな整数も精度を損なわない） |
| parmMap置換＋returnMapコピー | `acceptKeys` 内の `replaceParameters` / `replaceReturnMap` |
| FunctionError37再試行・BR再実行 | `header()` のfetchループが `read()` を再実行 |
| Cancel／全キー指定の未存在 → 01＋commit | `closeWithCancelCode()` → 既存の閉じ契約（99以外commit）。38文言は `state.logs` へ |

## 注入と実処理の範囲

- **注入**: ウィンドウ操作（pack/表示/位置/タイトル）、画面矩形（`getMenuRectangle`）、BR/ARスクリプトの評価（呼び出し事実とその時点のparmMapを記録、既存probeのHeaderProbeTableと同じ）、cancel系の例外表面化（HeaderProbeは `cancelWithException` をthrowに変更）、OK/Cancel前の項目値設定（利用者の打鍵相当）。
- **実処理**: fetchHeaderRecordの不足判定と検索ループ全体、ダイアログの項目構築とOK/Cancelハンドラ、keyMap→parmMap置換とreturnMapコピー、BR呼び出し点、Derbyでの実SELECT、FunctionError37/23/38の分岐点、RETURN_CODE、closeFunctionのcommit、DISABLED_*消費。
- **未計測**: メッセージダイアログの実際の表示（ヘッドレスのため FunctionError38/5 のポイントで例外として表面化。文言はリソースとソース位置で確認）、パネル表示ループ、明細読取、フォント・レイアウト、FunctionError5/38表示後の残り処理（ソース上は01代入・close・commitの順）。

## 既知差・未検証として残すもの

| 項目 | 状態 |
| --- | --- |
| JSONの数値型対応 | Javaの `Integer 0`（required）と `Double 0.0`（供給）の違いはJSONでは表現できない。Webは「数値0＝required／文字列"0"＝供給」を採用。Double 0.0相当（供給扱い）を意図する呼出しはWebでは表現不可 — **名指し済みの未解決差** |
| 再読取（子コード10/20/30後）でレコードが消えた場合 | 原版はメッセージ無しで01閉じ（`fetchHeaderRecord(true)`）。Webは既存のフレーム失敗契約を維持（変更外として残す） |
| FunctionError38/5の表示方法 | 原版はモーダル。Webはログ記録（38）または実行失敗（5） |
| BOOLEAN/TIME主キー、WebのDATE入力の空値 | 原版実比較なし。DATEはSTRING基本型（空はFunctionError23）として実装 |
| 数値キー未入力時のWebクライアント | 原版は項目テキスト空でOK→内部"0"。Webの共有NUMERIC検証は空文字を422で拒むため、既定値0が送られる。実質同じ検索結果（0で検索→37）だがエラーメッセージ経路が異なる |

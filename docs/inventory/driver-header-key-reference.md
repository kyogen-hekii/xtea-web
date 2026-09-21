# XF300の見出しキー入力の原典参照

2026-09-22。R17-keys（キー不足時の入力・訂正再試行・取消）の原典確認と、実比較（probe）の記録。版・ハッシュは [sources.json](sources.json) 台帳に基づく。既存の [72+20ケースの比較](driver-header-execution-reference.md) と [69ケースの制御比較](driver-header-reference.md) はキー入力を含まず、本書が補完する。

## 原典

| 対象 | 版 / 固定 | 位置 |
| --- | --- | --- |
| `driver/help/Function300.HTML` | 配布 1.3.36 / sha256 `db88db3207faa2148066052acdd9de5f17a5e691eadc76a2db1ae33b67021a94` | 空のキー値マップでダイアログ表示の記述と「アルゴリズム・パターン」 |
| `src/xeadDriver/XF300.java` | 固定 1.3.34 / `6c077773b74c6d7dbcc253835cf8d347e4ffb1ef` | `fetchHeaderRecord` L1260-1387、`closeFunction` L1169-1182、`cancelWithException` L1200-1205、`XF300_KeyInputDialog` L8762-8935 |
| `src/xeadDriver/XFUtility.java` | 同上 | `getNullValueOfBasicType` L360、`getBasicTypeOf` L843、`XFTextField.getStringNumber` L5054、`XFTextField.getInternalValue` L5098 |
| `src/xeadDriver/Res.java` / `Res_ja.java` | 同上 | `FunctionMessage29`、`FunctionError5`、`FunctionError23`、`FunctionError37`、`FunctionError38` |
| 配布バイナリ | 1.3.36（`%LOCALAPPDATA%/XTeaLab/driver/xteadrv.jar`、javapで確認） | `fetchHeaderRecord` のループ構造は固定ソースと一致 |

## 実比較の方法

[DriverProbe.java](../../tools/reference-probe/DriverProbe.java) の `xf300KeyInputs` 10ケースを、XTeaLab同梱Temurin 1.8.0_504で配布1.3.36バイナリと固定1.3.34ソースの両方に対して実行した。隔離した一時Derby、複合主キー `(TENANT INT, CODE CHAR(8))` のfixture表、実在の `XF300_KeyInputDialog`（unsafe構築＋`initComponentsAndVariants`、OK/Cancelは実ボタンハンドラ）を使用した。

呼出値の型を任意のJavaオブジェクトだけで決めないため、Integer/String/Double/null/修飾名/全指定の各callerケースは、**実Nashornスクリプトが実XF300の`getParmMap().put`を呼び、その実`callFunction`が`Session.executeFunction`へ渡したHashMap**から作る。JSONでは失われるクラス名を各ケースの`parameterTypes`へ記録する。これにより、`0`は`java.lang.Integer`、`0.0`は`java.lang.Double`、`"0"`は`java.lang.String`として実到達することを確認した。

結果は `xf300KeyInputs` が **binary==pinned（10ケース完全一致）**。既存の他23出力キーは前回出力から不変。全体の`comparedBehaviorEqual:false`は本件以前から既知のfieldControls×3/checkLists差分だけである。

- 出力: `.scratch/key-probe/driver-key-reference.json`（このworktree、Git外）
- 完全ログ: `.scratch/worker-logs/sol-probe-key-final.log`、厳密比較: `.scratch/worker-logs/sol-probe-key-compare-final.log`
- 実行: `node --import tsx tools/verify-driver-reference.ts "%LOCALAPPDATA%/XTeaLab" <固定ソースルート> .scratch/key-probe/driver-key-reference.json`

## ケース別の結果と証拠の強さ

「観測」はそのケースのprobeが最後まで通した範囲。「ソース継続」は固定ソースとbytecodeで確認したが、そのケースではGUIスタブにより連続実測していない範囲である。

| # | ケース | 観測した範囲 | ソース継続 / 未計測 |
| --- | --- | --- | --- |
| 1 | 空マップ→Cancel | 案内文、TENANT内部値`"0"`/CODE`""`、実Cancelハンドラ、keyMap空、RETURN_CODE=01、実`closeFunction`、隔離DBの先行書込commitを連続観測 | メッセージの実画面描画は未計測 |
| 2 | 複合キーの一部のみ供給 | 全キー欄は空で開始。OK後は文字列`{"TENANT":"2026","CODE":"A"}`でparmMapを置換、returnMapは開始コピー＋キー＋00。BR/SELECT/ARを実行 | BRの中身は呼出時点のMapを記録するスタブ |
| 3 | script literal `0` | Nashorn→`Integer`、null値`Integer 0`とequals成立、ダイアログ表示、その後の訂正読取成功 | なし（画面描画を除く） |
| 4 | script string `"0"` | Nashorn→`String`、ダイアログ無し、BRと未存在SELECTの後にFunctionError38表示点へ到達 | probeではヘッドレス表示が例外となり、後続のRETURN_CODE=01/close/commitは**このケースでは未観測** |
| 5 | script decimal literal `0.0` | Nashorn→`Double`、4と同じく供給扱いでFunctionError38表示点へ到達 | 4と同じ |
| 6 | script `null` | HashMap値はJava null。`value.equals`でNPEとなり、catchから注入した`cancelWithException`入口へ到達 | probeのoverrideはそこでthrowする。FunctionError5表示、rollback、RETURN_CODE=99、closeは**このケースでは未観測**。その順序はL1200-1205/L1147-1151からのソース導出 |
| 7 | 修飾名と項目IDの両方 | 両方ともNashorn Integer。修飾名が優先され項目IDへコピーされ、修飾値0によりダイアログ表示。returnMapの開始コピーには平名値が残る | なし（画面描画を除く） |
| 8 | ダイアログで文字キー空 | FunctionError23文言、ダイアログを閉じない、打鍵値保持、同じインスタンスで訂正OK | メッセージの実画面描画は未計測 |
| 9 | ダイアログで数値キー空 | OKが内部文字列`"0"`を返し、BR/0検索、FunctionError37で同じダイアログへ戻る。値保持、訂正、2回目BR、読取成功 | メッセージの実画面描画は未計測 |
| 10 | scriptで全キー指定＋該当無し | Nashorn Integer/Stringの型、ダイアログ無し、BRと未存在SELECT、FunctionError38表示点まで | 4と同じ |

`fetchHeaderRecord`の`keyInputRequired`はループ前に一度だけ計算される。ダイアログ応答後の未存在はFunctionError37で再入力となり、BRは試行ごとに再実行される。ダイアログOKの内部値は文字列なので、数値キーの空欄は`"0"`として受理される。STRING基本型の空文字だけがFunctionError23で拒否される。

## 注入した範囲と実処理

- **注入**: ウィンドウ操作（pack/表示/位置/タイトル）、画面矩形、利用者の打鍵、BR/ARスクリプト本体（呼出事実とその時点のparmMapだけを記録）、`cancelWithException`（throwして停止）。
- **実処理**: Nashornによるcaller値のJava boxing、実XF300 `getParmMap`/`callFunction`、`fetchHeaderRecord`の不足判定とループ、実キー入力項目、実OK/Cancelハンドラ、keyMap→parmMap置換とreturnMapコピー、BR呼出点、Derby SELECT、FunctionError23/37/38の分岐点、CancelケースのRETURN_CODE=01・`closeFunction`・commit。
- **別ケースで観測**: 既存`xf300Actions`は実`closeFunction`をRETURN_CODE 00/20/30/99で呼び、99だけcommitしないことを隔離DBで比較している。ただし、FunctionError38やnull例外からその処理へ進む一続きのGUIケースを測ったものではない。
- **未計測**: モーダルメッセージの実表示、FunctionError38後の01/close/commitの連続経路、FunctionError5後のrollback/99/closeの連続経路、パネル表示・明細読取・フォント・配置。

## Web実装との対応

| 原版 | Web実装 |
| --- | --- |
| Integer 0 / 文字空 / 欠落と、修飾名優先 | `HeaderInvocation`＋`isNullKeyValue`。Web number 0は、実到達するNashorn integer literal/JDBC INTEGERに対応するInteger 0として扱う。文字列`"0"`は供給扱い |
| 明示null例外 | `KEY_CANCELLED`でフレーム失敗とし、共有取引をrollback。原版の最終99はソース導出で、probeのnullケースでは連続未計測であることを上表に残す |
| キーダイアログの空数値 | 共通返信検証にこの待機ステップ専用の`header-key`モードを付け、空文字を422にせず`acceptKeyValues`へ渡す。そこで正確な文字列`"0"`へ変換。通常ScriptDialogのNUMERIC空文字は従来どおり422 |
| parmMap置換＋returnMapコピー | `acceptKeys`の`replaceParameters` / `replaceReturnMap` |
| FunctionError37再試行・BR再実行 | `header()`のfetchループが`read()`を再実行 |
| Cancel / 全指定未存在 | Cancelは`closeWithCancelCode()`で01＋共有commit。全指定未存在もWebは同契約だが、原版probeで38からの連続commitは未計測 |

## Java数値boxingの残る前提条件

`Web number 0 = Java Integer 0`は任意の推測ではなく、今回の実caller probeで最も一般的な`instance.getParmMap().put('TENANT', 0)`がIntegerになることに対応する。HTTP JSONの整数`0`も同じ規則に置く。文字列`"0"`なら供給値を明示できる。

ただし、原版で実到達する`put(..., 0.0)`と`put(..., Number(0))`はNashornの`java.lang.Double 0.0`となり、ダイアログを開かない。一方WebのQuickJS→JSON制御境界では`0`と`0.0`が同じJSON number 0になり、現在はInteger対応としてダイアログを開く。これは**到達可能な未解決互換差**であり、「Doubleは表現不能だから許容」とはしない。ADR0006の同一浮動小数点値のJava 8文字列表現差にも含まれない。

最小前提は、サンプル別分岐ではなく、`application-script-environment.ts`を使うXF000とRuleExecutionの両方でNashorn相当のJava boxing provenance（少なくともInteger対Double/Long）を`ScriptMap.put`から`callFunction`まで保持する共有adapterである。式`0`/`0.0`/`Number(0)`/DB列値を区別するには、値比較や近似比較ではなく、スクリプト変換または明示的な型付きbridgeが必要になる。この共有boxing層は今回の割当外なので変更していない。

原版のnative callerにも、結果セットのキー値（INTEGER等）と画面列内部値（Long/Double/文字列）がある。既存`xf300RowActions`はその型を記録しているが、数値0を次のXF300キーへ渡す全組合せは未比較であり、同じboxing prerequisiteへ含める。

## その他の既知差・未検証

| 項目 | 状態 |
| --- | --- |
| 再読取（子コード10/20/30後）でレコードが消えた場合 | 原版はメッセージ無しで01閉じ。Webは既存のフレーム失敗契約を維持（変更外） |
| FunctionError38/5の表示方法 | 原版はモーダル。Webはログ（38）または実行失敗（5） |
| BOOLEAN/TIME/BINARY/CLOB/BYTEA主キー | 原版実比較なし。DATEはSTRING基本型として実装 |
| R17/R18全体 | 全20タブ、InitialReadCount、通常起動統合、全caller型等が残るためpartialのまま |

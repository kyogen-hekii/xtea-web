# R17-keys — 共通実行XF300の見出しキー入力

2026-09-22。branch `task/r17-keys`、BASE `494a086`。対象はR17/R18・G02.1/G02.2/G02.4のうち「**キー不足時の入力待ち・存在しない行の訂正再試行・取消**」。R17の全20タブ・InitialReadCount・通常起動統合など広い受入は**この区切りでは完了していない**。

## 原典確認と実比較

[driver-header-key-reference.md](../inventory/driver-header-key-reference.md) に版、ソース位置、10ケース、注入範囲と証拠限界を記録した。XTeaLab同梱Temurin 1.8.0_504を使い、配布1.3.36バイナリと固定1.3.34ソースを隔離Derbyで比較した。

- `xf300KeyInputs` 10ケースはbinary==pinned。他23出力キーは前回から不変。全体の4差分は既知のfieldControls×3/checkListsだけ。
- Integer/String/Double/null/修飾名/全指定callerは、実Nashorn→実XF300 `getParmMap`/`callFunction`→`Session.executeFunction`を通して採取。任意のJavaオブジェクトを渡しただけではない。`parameterTypes`にJavaクラスを保持した。
- `put(...,0)`はIntegerで入力required、`put(...,0.0)`はDoubleで供給、`put(...,"0")`はStringで供給。明示nullは`value.equals`でNPE入口へ進む。
- 数値キーのダイアログ空欄は内部文字列`"0"`で受理され、0検索→FunctionError37→訂正となる。文字キー空だけがFunctionError23。
- ダイアログOK後は文字列キーでparmMapを置換し、returnMapは開始コピー＋キー＋00。BRは検索試行ごとに実行。Cancelは01＋実`closeFunction`＋共有commitまで連続観測した。

### 証拠限界の訂正

probeの`HeaderProbe.cancelWithException`はthrowへ差し替えており、ヘッドレスのFunctionError38/5表示点で止まる。このため次を「そのケースで実測」とはしない。

- 全指定未存在 / String 0 / Double 0の **38表示後の01・close・commit**: 分岐点まで観測、後続はソース導出。実`closeFunction`の01 commit自体はCancelケースと既存`xf300Actions`で別に観測。
- 明示nullの **FunctionError5表示・rollback・RETURN_CODE=99・close**: NPEとcancelWithException入口まで観測、後続はソース導出。probe raw outputはRETURN_CODE 00のまま例外で止まる。
- BR/ARは本体スクリプト評価を注入し、呼出点・回数・その時点のparmMapを記録した。任意のBR業務ロジックを実行した証拠ではない。

## Web実装

| ファイル | 内容 |
| --- | --- |
| `packages/storage/src/application-header-key-input.ts` | キー順、Java equals対応、型別ダイアログ、入力値の文字列保持、FunctionMessage29/Error23/37/38/5文言 |
| `packages/storage/src/application-runtime.ts` | 修飾名優先、欠落待機、明示null失敗、`keyDialog`/`acceptKeys`、parmMap置換・returnMap反映、01終了、初回miss判定 |
| `packages/storage/src/application-execution.ts` | 既存共有実行内のfetch再試行。キー待機ステップだけ数値空文字を受理する`header-key`検証モード。通常ScriptDialogは変更なし |
| `tests/e2e/header-key-input.spec.ts` | 未存在訂正、文字空/型エラー/再読込、**ブラウザーで数値欄をclear→0検索**、キー入力Cancel＋親先行書込commit |
| `tools/reference-probe/DriverProbe.java` | 10ケースと実caller boxing型を配布/固定ソースで比較 |

キー入力の空数値はreplyに空文字のまま残し、専用helperが原版の内部値と同じ文字列`"0"`へ変換する。未存在時の再提示では利用者がclearした表示値を保持する。通常の`session.getInputDialog()` NUMERIC空文字は引き続き422で、専用単体に回帰を置いた。

## 数値boxingの対応と残件

Web number 0をInteger 0へ対応させる根拠は、実callerのNashorn integer literal `0`とnative JDBC INTEGERキーである。文字列`"0"`は供給扱いを維持する。Qualified keyはplain keyより優先する。

一方、原版で到達可能なscript decimal literal `0.0` / `Number(0)`はDouble 0.0で供給扱いだが、WebのQuickJS→JSON境界ではinteger literal 0と同じnumber 0になる。現実装はrequiredとなるため、これは未解決の制御フロー差である。ADR0006の許容対象ではない。native COLUMNS等のLong/Double 0を次のXF300キーへ渡す組合せも同じ前提を持つ。

最小の前提作業は、XF000とRuleExecutionの双方が使う共有script adapterでNashorn相当のInteger/Double/Long provenanceを`ScriptMap.put`から`callFunction`まで保持すること。式の種類を値比較から復元したり近似比較したり、サンプルIDで分岐したりはしない。共有`application-script-environment.ts`等は今回の所有外なので変更していない。

## 専用試験

`application-header-key-input.test.ts`は15件。主な観測:

- 欠落/複合/修飾名優先、actual Web script literal 0、String `"0"`、明示null。
- 未存在37→値保持→訂正、文字空23、数値clear→正確な`string:0`でBR/検索、通常ScriptDialogの空数値422維持。
- parmMap置換、returnMap、BR回数、2^53超BIGINTのincoming/entered/read値、取消01 commit、例外rollback。
- 同一reply再送の冪等性。所有者・古いstepId・ブラウザー復元は既存共通契約とE2Eを維持。

この是正担当が実行した範囲:

| コマンド | 結果 / ログ |
| --- | --- |
| 専用単体（1ファイル） | 15/15 pass、`.scratch/worker-logs/sol-targeted-key-final2.log`（先行試行も保存） |
| original probe | exit 0、10ケースbinary==pinned、`.scratch/worker-logs/sol-probe-key-final.log` |
| probe厳密差分確認 | exit 0、対象以外23キー不変・原本不変、`.scratch/worker-logs/sol-probe-key-compare-final.log` |
| Nashorn boxing補助実験 | exit 0、`.scratch/worker-logs/nashorn-boxing.log` |
| `tsc --noEmit` | exit 0、`.scratch/worker-logs/sol-tsc-final2.log` |
| `vp check` | 初回finalは試験1ファイルのformatでexit 1（`sol-check-final.log`）、`--fix`後の最終再確認exit 0・179 files pass・0 errors・BASE由来警告1（`sol-check-final2.log`） |

全単体と更新後E2Eは統括が実行するため、この担当は実行しない。前checkpoint `ebf8c9a`は全単体262/32および統括E2E 3/3成功だったが、今回追加したclearケースの成功証拠へ流用しない。

## 残す差・未検証

| 項目 | 状態 |
| --- | --- |
| Double/Long boxing provenance | 上記の到達可能な共有script/native caller前提。未解決、未承認差 |
| FunctionError38/5のGUIと後続の連続原版計測 | probeの正確な停止点を原典文書に記載。ソース導出と別ケースのclose計測を混同しない |
| 再読取でレコード消滅 | 原版01閉じ vs Web既存フレーム失敗。変更外 |
| BOOLEAN/TIME/BINARY/CLOB/BYTEA主キー | 原版実比較なし |
| R17/R18の広い受入 | 全20タブ、InitialReadCount、通常起動統合、全caller型等を残しpartial維持 |

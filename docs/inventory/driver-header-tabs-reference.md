# XF300 明細タブの読取・再一覧タイミング

2026-09-22（JST）。R17/R18の「全20タブ」「どのタブをいつ読むか」を調べるため、配布Driver **1.3.36** と固定ソース **1.3.34** を隔離したJava 8で実行した。結果は [driver-header-tabs-reference.json](driver-header-tabs-reference.json)。JSONの`generated`はUTCのISO時刻（最終実行 `2026-09-21T22:04:22Z` = JST 2026-09-22 07:04）。生成は `tools/verify-driver-tabs.ts`、全probe出力・gate・完全なsymbolic javapは作業ツリーの `.scratch/driver-header-tabs-full*` に保存する。歴史的な [driver-header-execution-reference.json](driver-header-execution-reference.json) は変更しない。54件版の直前証拠は `.scratch/sol-review-fixes/pre-native-extension-a5220da/` に保存した。

## 比較結果と証拠の境界

| 対象 | 結果 | ここから言えること |
| --- | ---: | --- |
| `xf300TabReads` | 55件、配布版と固定ソース版が一致 | 元の `fetchHeaderRecord` / `doButtonAction` / `processRow` / `jTabbedPane_stateChanged` 等から、注入した一覧・消去メソッドへ入る**呼出順と引数**が一致。55件目は後述の限定的な起動選択trace |
| 既存 `xf300Controls` / `xf300Actions` / `xf300RowActions` | 45 / 27 / 20件、今回の配布版と固定ソース版が一致 | 従来probeの観測範囲を維持。`xf300TabReads`の証明へ読み替えない |
| 既存の全24結果セクション | 名称・JSON構造が歴史的JSONと一致 | 結果値の歴史的な深い同一性・バイト同一性はgateに使っていない |
| 全体差分 | 既知4件のまま | `fieldControls` 3件と `checkLists` 1件。新規55タブケースの不一致ではない |
| symbolic javap | 11メソッド中3一致、8不一致 | 意味同一とは判定しない。配布jarのcompiler provenanceは未確認なので、8差をjavac更新差だけに帰属しない |

`selectDetailRecordsAndSetupTableRows` と `clearTableRows` は `TabProbe` のcall-recording overrideであり、`select:<index>:quiet/msg` / `clear:<index>`を記録するだけである。したがって、元メソッドの**呼出元の分岐とタイミング**は観測するが、一覧・消去本体、SQL、行モデル変更、GUI描画は実行していない。特にoverrideが `clearTableRows` 本体を証明したとは扱わない。

不正トークンでは元の `fetchHeaderRecord` が例外を捕捉して `TabProbe.cancelWithException` へ入るところまでを観測した。overrideはライフサイクルを記録して `IllegalStateException` を投げるため、raw結果は元例外型と `probeLifecycle` を保持した地点で停止する。**rollback、`RETURN_CODE=99`、closeはこのprobeの連続した実測ではない。** 固定ソース1.3.34の実 `cancelWithException` → `rollback` → `setErrorAndCloseFunction` と、その先の処理はソース由来の説明としてのみ区別する。配布1.3.36のその経路は本probeでは未計測である。

`execute()`全体もGUIなしでは実行していない。起動時ループ（固定ソース `XF300.java` L537付近）、タブ0だけの一覧呼出（L544）、他タブの消去（L546）は**固定ソース1.3.34から導いた形**であり、配布1.3.36で同じ初期ループを実行観測したという主張ではない。

独立レビューで指摘された限定条件だけは、初期ループ終了後の状態を注入して追加実行した。タブ0を無効、選択位置を0、タブ1を`InitialListing=T`かつ0行とし、実Swing `XF300_jTabbedPane_changeAdapter`を登録したうえでタブ1を選択し、その後に元の`jTabbedPane_stateChanged(null)`を明示呼出した。両版ともSwingイベント後は`select:1:msg` 1回、明示呼出後は累計2回だった。これは**実adapterと元stateChangedへの入口trace**だが、初期ループ、一覧本体、実GUIを実行したものではない。この境界を`initialLoopExecuted:false`としてJSONにも残す。

## 呼出トレースで両版一致した規則

**読取可能条件**: タブが有効かつ（検索条件が無い、編集可能な検索条件が無い、または `InitialListing=T`）。HIDDEN条件だけなら「編集可能な検索条件が無い」ため読取可能になる。

| 局面 | 観測・根拠 |
| --- | --- |
| 起動時 | 初期ループ自体は固定ソース1.3.34のみ。追加した限定traceでは、タブ0無効・最初の有効nonzeroタブが`InitialListing=T`かつ0行なら、選択変更listenerと明示`stateChanged`の双方が一覧入口を呼び、計2回になった |
| タブ切替 | 両版の元`stateChanged`からのcall trace: 行0件、タブ0以外、`InitialListing=T`のときだけ一覧呼出。行あり、タブ0、InitialListingなしは一覧呼出なし |
| HEADER-20 / CALL-10,20 | 両版の元ボタン処理からのcall trace: 見出し再読取後、全タブを順に判定し、読取可能なら一覧入口、そうでなければ消去入口 |
| ADD-10 | 両版の元ボタン処理からのcall trace: 選択タブだけを同じ条件で一覧または消去 |
| 明細行10/20/30 | 両版の元`processRow`: 見出し再読取後、選択タブだけを条件判定なしで一覧入口。他タブへの一覧・消去呼出なし |
| その他のコード | 対象一覧・消去入口への呼出なし |
| 20タブ | 0/5/19の無効化、19番タブの切替、HEADER-20の20タブ分call traceが両版一致。21個目は`cancelWithException:IndexOutOfBoundsException`入口でprobe停止 |
| 不正トークン | `19` / `,,19,,` は受理。`20`、` 19`、`-1`、`x`はraw例外型とcancel入口を記録して停止 |

`fetchHeaderRecord`が読取ごとに全タブを有効化してから `DISABLED_TAB_LIST` を適用し、指定を消費することも元メソッドへの実行で確認した。2回目に呼出元・ルールが再設定しなければ無効化が解ける。

## verifierのgateとjavap

- 新規タブ配列が欠落・空・55件以外・配布/固定ソースで不一致なら非0終了する。限定`startupSelection`が1件だけ存在し、上記2回traceと境界属性を持つことも検査する。
- 歴史的JSONの全24結果セクションは名称と構造だけを検査し、値の深い同一性とは呼ばない。
- 全体差分pathは歴史的な既知4件から増減していないことを別gateで確認する。
- negative regressionは原本を変更せず一時コピーの55件目を変え、配布/固定不一致では`--gate-only`の非0終了、両側同値だが不正な起動traceではgate errorを確認する。
- javapは完全なsymbolic出力とSHA-256を `.scratch` に残す。要約では命令offsetとconstant-poolのslot番号だけを除き、解決済みsymbol commentを残す。この要約はgateではなく、semantic equalityやcompiler原因の証明にも使わない。

Web側の実DB・ルール継続・行消去・検索状態は [application-header-tabs.test.ts](../../packages/storage/src/application-header-tabs.test.ts) と画面シナリオで別に検証する。実Driverの一覧本体、GUI、メッセージ文面、例外後の実rollback/close、配布版`execute()`初期ループ、Derby以外のDBは未計測のままである。Web実装の区切りは [R17-tabs作業記録](../tasks/r17-tabs.md) を参照する。

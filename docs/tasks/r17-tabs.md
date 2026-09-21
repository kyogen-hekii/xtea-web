# R17-tabs — 全20タブとタブ読取・再一覧タイミング

2026-09-22（JST）。R17/R18のタブ関連の部分実装と証拠訂正。対象は全20タブのWeb動作と、原版のタブ別読取・再一覧タイミング（G02.1/G02.2/G03.4の一部）。**XF300、R17/R18、M1全36条件の完了ではない。第1回独立レビューはneeds-fixesで、指摘2件を訂正したが再レビューは未実施。**

- 作業場所: `task/r17-tabs`（BASE `01daaa8`）
- 実装履歴: `da6fce0`（原版probe）/ `35f6d64`（共通呼出）/ `b930217`（E2E）/ `dadc728`（初版記録）/ `0c5d4a2`・`a5220da`（証拠/E2E訂正）/ 本文書と同じレビュー指摘訂正コミット
- 原典: 配布Driver 1.3.36（`xteadrv.jar`）と固定ソース1.3.34（`XeadDriver-6c077773b74c6d7dbcc253835cf8d347e4ffb1ef`）

## 原版根拠を区別した結果

詳細は [driver-header-tabs-reference.md](../inventory/driver-header-tabs-reference.md)。新規 `xf300TabReads` 55ケースは配布版と固定ソース版で一致した。ただし、probeが直接示すもの、固定ソースから導いたもの、注入したものを次のように分ける。

| 区分 | 根拠と範囲 |
| --- | --- |
| 実行観測 | 元の `fetchHeaderRecord` / `doButtonAction` / `processRow` / `jTabbedPane_stateChanged` 等から、一覧・消去overrideへ入る順序と引数。55ケースは両版一致 |
| 注入 | `selectDetailRecordsAndSetupTableRows` / `clearTableRows` はcall-recording override。実SQL、行データ、消去本体、GUIは実行していない |
| 起動限定trace | 初期ループ後の状態を注入し、実Swing adapterによる選択変更と元`stateChanged`明示呼出を測定。タブ0無効・タブ1 `InitialListing=T`・0行では一覧入口が累計2回。`execute()`や初期ループ自体の実行ではない |
| ソース由来 | `execute()`初期ループは固定ソース1.3.34 L537付近を読んだ結果。配布版1.3.36で同じループを実行観測したものではない |
| 例外境界 | 不正トークンは元`fetchHeaderRecord`から`TabProbe.cancelWithException`へ入った事実とraw例外型を観測。overrideがそこでthrowするため、実rollback・99設定・closeは連続観測していない。固定ソース上の後続経路とは区別する |
| javap | 完全なsymbolic出力を`.scratch`に保存。11メソッド中3要約一致・8不一致。compiler provenanceを示せないため「javac更新差だけ」「semantic equality」とは主張しない |

今回のgateは、新規55件の欠落・空・件数違い・配布/固定ソース不一致に加え、起動限定traceの欠落・改変を非0終了にする。歴史的 [driver-header-execution-reference.json](../inventory/driver-header-execution-reference.json) は変更せず、既存24結果セクションは名称とJSON構造だけを照合した。歴史的な結果値の深い同一性・バイト同一性とは呼ばない。全体の既知差4件（`fieldControls` 3件、`checkLists` 1件）は新規55件とは別に維持・検査する。原本を変えず、一時コピーの配布/固定不一致はgate-onlyを非0終了させ、両側同値の不正起動traceもgate判定で拒否する。

## 採用した動作

| 局面 | Webで採用した規則 | 原版根拠 |
| --- | --- | --- |
| 起動時 | タブ0だけを読取可能条件に従って一覧。他は空。タブ0無効で最初の有効nonzeroタブが`InitialListing=T`なら、選択変更と明示通知を再現し、0行のとき2回一覧 | 固定ソース1.3.34の`execute()`初期ループ + 両版の限定Swing-listener/`stateChanged` call trace |
| タブ切替 | 行0件・タブ0以外・`InitialListing=T`だけ一覧。0件なら入るたび再一覧。タブ0は切替で再一覧しない | 両版の元`stateChanged`からのcall trace |
| HEADER-20 / CALL-10,20 | 見出し再読取後に全タブを順に処理。読取可能なら一覧、そうでなければ行状態を消してLIST待ち | 両版の元ボタン処理からの一覧・消去入口trace。実消去本体は未計測 |
| ADD-10 | 選択タブだけを一覧または消去 | 同上 |
| 行呼出10/20/30 | 見出し再読取後、選択タブだけを条件なしで一覧。他タブは保持 | 両版の元`processRow`からのcall trace |
| その他のコード | 読取・一覧・消去なし | 対象入口への呼出なし |
| 20タブ | Webは20個まで明示的に受理し、21個以上を拒否。原版20タブtraceは正常、21個目はcancel入口で`IndexOutOfBoundsException` | 両版probe。ただし原版21個目の実close/rollbackは未計測 |
| 無効トークン | `19` / `,,19,,`を受理し、`20` / ` 19` / `x` / `-1`を拒否 | 両版のraw例外型とcancel入口。Web側は明示エラー |

読取可能条件は「有効かつ（検索条件なし、編集可能条件なし、または`InitialListing=T`）」。HIDDEN / NON_EDITABLE条件だけなら編集可能条件なしとして読める。再見出し読取では全タブを一旦有効に戻し、再設定された`DISABLED_TAB_LIST`を適用する。指定は読取時に消費する。

## Web実装

- [application-runtime.ts](../../packages/storage/src/application-runtime.ts) `HeaderInvocation`
  - `open` / `selectTab` / `afterTabChange` / `afterChild` / `afterRowChild`を上の行列へ合わせた。
  - `listTab`はactive tabを変えず、同じinvocation・VM・DB取引で非選択タブを一覧する。内部native flowは無効化された選択タブも一覧できる一方、外部`query`/tab/row APIの無効タブ拒否は維持する。
  - `afterChild`は再読取・一覧後の最新VM returnMapを正とする。内側の`callFunction`による置換や`remove`/`clear`で消えたキーを再読取前snapshotから復活させず、外側の必要なRETURN_CODE/routingだけを適用する。
  - `clearTab`はpageとcheckbox選択を消し、タブ別query/filterを保持する。
  - >20タブを実行時にも拒否。`InitialReadCount`の明示拒否は維持。
- [header-controls.ts](../../packages/model/src/header-controls.ts)
  - `headerDetailDeferred` / `headerDetailAutoList`で読取可能条件と選択時規則を共有。
- [tests/fixtures/header-execution.ts](../../tests/fixtures/header-execution.ts)
  - 既存notesタブに`InitialListing=T`だけを追加。既存`header-execution.spec.ts`のassertionは変更していない。

業務名・fixture ID・スクリプトfingerprintで本体を分岐せず、既存のHeaderInvocation / RuleSteps / reply APIを使用する。通常起動の`HeaderDetailRunner`は再設計していない。後述の追跡でも余分なqueryやクライアントによるpage置換はなく、今回そこへ変更を入れる根拠はなかった。

## 第1回独立レビューの指摘訂正

main側のimmutable report `docs/review/reports/R17-tabs-a5220da-report-1.md`（対象`a5220da`）はneeds-fixesで、実装編集なしに次の2件を報告した。本branchへreview report自体はコピー・編集していない。

| ID | 確認した原因 | 訂正と回帰 |
| --- | --- | --- |
| R17T-RV-01 P2 | `afterRowChild`の原版必須一覧が外部利用者向け`validateTab`を通り、再読取で選択タブが無効になると親全体を失敗させた | 内部`listTab`をpermission検査済み外部`query`から分離。10/20/30全コードで無効化後も選択タブを一覧し、親・他タブ・同一取引を保持する。無効タブへの外部queryは引き続き拒否し、実ルール例外は親を失敗させてpending writeをrollbackする |
| R17T-RV-02 P2 | `afterChild`が再読取前snapshotへ最新returnMapをassignしたため、内側childのmap置換または`remove`/`clear`で消えた旧keyを復活させた | 再読取・一覧後のVM mapをauthoritativeにし、外側childの必要なcode/routingだけを適用。内側置換、remove、clear、RETURN_CODE/RETURN_TO/RETURN_MESSAGEを回帰化 |

修正前の専用単体は21件中7件失敗し、RV-01の3コード、RV-02の置換/remove/clear、追加リスクの二重起動一覧をそれぞれ再現した（`.scratch/sol-review-fixes/pre-fix-header-tabs.*`）。訂正後の同ファイルは21/21成功した。両review IDは実装修正済みだが、別reviewerによる再確認前なので独立承認済みとはしない。

## ブラウザー失敗の訂正

`dadc728`に対するコーディネータの専用Edge実行は2/3だった。最初の原因は、deferred-tabシナリオがHEADER-20を期待しながらrootから`CHILD_CODE=20`を渡さず、childの既定`00`を実行していたことだった。`0c5d4a2`で20を明示し、HEADER-00の製品動作は変えなかった。

その`0c5d4a2`に対するFull Edge実行は44/45で、同じシナリオのタイトル再読取までは成功したが、`memorized`行が残った。保存traceの`/reply`をrequest/response順に照合した結果は次のとおり。

1. `headerTab: memo`の応答はpageなし。
2. 明示的な`headerQuery`の応答はpage 1件。
3. 続くHEADER-20の`headerButton`応答そのものがmemoのpage 1件を返した。
4. button後に追加の`headerQuery`はなかった。

したがって、サーバーが消したpageを`DetailTable`が戻した、またはeffectが自動queryしたという仮説は該当しない。適用済み定義も調べるとmemo detailは`filters: []`だった。これは「非選択タブかつ`InitialListing`なし」なので初回切替時にはLIST待ちに見える一方、原版の全タブ再読取可否では「検索条件なし」の読取可能タブであり、HEADER-20が正しく再一覧していた。専用単体だけがeditableなMEMO filterを足しており、ブラウザーfixtureとの前提がずれていた。

訂正はfixture共通helper `deferDetailListing`で「editable filterあり、`InitialListing`なし」を明示し、単体とE2Eの双方に同じdeferred条件を使わせた。E2Eの強いassertion、すなわち(1) 見出し再読取後のタイトル、(2) 行消去、(3) LIST待ち、(4) 明示検索による行復帰は維持した。単体では消去後もtab別queryが保持されることも確認する。製品本体や自動一覧動作は変更していない。

コーディネータの`a5220da` Full Edgeでは新規tabs 3件すべてが成功した。全体の初回は別のprompt最終API GETが`ECONNRESET`となり44/45、その後コード・試験・設定を変えず限定isolate 1/1、全体再確認45/45だった。原因は未特定であり、retry/timeout緩和/force/sleepも追加していないため、通信resetを修正済みとは扱わない。本レビュー指摘で製品SHAが変わるため、現候補のブラウザー確認は再びコーディネータへ残す。

## 検証

初回候補、E2E追補、review訂正ではstdout/stderrをpipeで切らず、直後の実exitをそれぞれ `.scratch/sol-verification/`、`.scratch/sol-followup-verification/`、`.scratch/sol-review-fixes/`へ保存した。初版作業中の`| head/tail`後のstatusは探索ログとしてのみ残し、compiler/test/verifierの合格根拠には使わない。

| 確認 | 最終結果 |
| --- | --- |
| 原版verifier | review訂正後exit 0。55件一致（追加起動traceを含む）、旧54件は追加caseを除いてdeep equal、既存24セクション構造一致、既知全体差4件、完全javap保存。歴史JSON hash不変。ログ/exit `.scratch/sol-review-fixes/{verify-driver-tabs-final,native-54-preservation}.*` |
| verifier negative gate | 一時コピーの配布/固定不一致を非0終了で拒否し、その入力hashは不変。両側同値だが不正な起動traceも直接gateで拒否。専用単体5件に収録 |
| `application-header-tabs.test.ts` | 修正前21件中7件失敗を保存。訂正後21件成功。初期二重通知、行子10/20/30、無効tab外部拒否、他tab/commit/rollback、returnMap置換/remove/clearを追加 |
| 関連単体 | review訂正後8ファイル125件成功（`--maxWorkers=1 --testTimeout=30000`）、exit 0。ログ/exit `.scratch/sol-review-fixes/related-units-final.*` |
| TypeScript / `vp check` | review訂正後もともにexit 0。checkは0 errors / BASEからある`ScriptLauncher.tsx`未使用型importの1 warning。ログ/exit `.scratch/sol-review-fixes/{tsc-final,check-final}.*` |
| ブラウザー | `a5220da`は新規tabs 3件成功、最終全体確認45/45。ただし一度のprompt `ECONNRESET`原因は不明。review訂正後の製品SHAは本担当の禁止範囲のため未実行 |

review訂正で実行した検証・整形コマンドと保存先は次のとおり（いずれもstdout/stderr全体と直後のexitを同名`.log` / `.exit`へ保存）。

- `npm exec -- vp test run packages/storage/src/application-header-tabs.test.ts --maxWorkers=1 --testTimeout=30000`: 修正前exit 1（期待した7 failure、`pre-fix-header-tabs.*`）、修正後exit 0（21/21、`post-fix-header-tabs-1.*`）。
- `npm exec -- tsx tools/verify-driver-tabs.ts C:/Users/me/AppData/Local/XTeaLab C:/Users/me/Documents/obsidian/jobsidilife/09_Captures/hirokaji/workspace/xtea-web/.scratch/inventory-sources/XeadDriver-6c077773b74c6d7dbcc253835cf8d347e4ffb1ef .scratch/driver-header-tabs-full.json docs/inventory/driver-header-tabs-reference.json`: 拡張直後と最終gate追加後の2回ともexit 0（`verify-driver-tabs.*` / `verify-driver-tabs-final.*`）。
- `npm exec -- vp test run packages/storage/src/driver-tabs-verifier.test.ts --maxWorkers=1 --testTimeout=30000`: exit 0（当時4件、`driver-tabs-verifier.*`）。その後追加した同値不正trace gateを含む最終5件は下記関連単体にも含む。
- `npm exec -- vp test run packages/storage/src/application-header-tabs.test.ts packages/storage/src/application-header-execution.test.ts packages/storage/src/application-execution.test.ts packages/storage/src/application-return-routing.test.ts packages/storage/src/application-rule-execution.test.ts packages/storage/src/application-record-rule-call.test.ts packages/storage/src/header-detail.test.ts packages/storage/src/driver-tabs-verifier.test.ts --maxWorkers=1 --testTimeout=30000`: 2回ともexit 0、最終125/125（`related-units-1.*` / `related-units-final.*`）。
- `npm exec -- tsc --noEmit`: 2回ともexit 0（`tsc-1.*` / `tsc-final.*`）。
- `npm exec -- vp check`: 初回は追加試験1ファイルのformat指摘だけでexit 1（`check-1.*`）。`npm exec -- vp fmt packages/storage/src/application-header-tabs.test.ts`はexit 0（`format-header-tabs.*`）、最終checkはexit 0（`check-final.*`）。
- 旧54件と新55件から追加caseを除いた配列のNode `deepStrictEqual`確認: exit 0（`native-54-preservation.*`）。

初版の「関連8ファイル 112+29件」と「最終12ファイル148件」という不一致は、最終の明示的な対象リストによる一回の集計へ置き換える。コマンド表記も `./node_modules/.bin/vp.cmd check` に訂正した。

## 残件・未計測

- キー不足時入力（S09/R17-KEYS）と数値boxingは別件。parked実装を取り込んでいない。ADR 0006は同じ浮動小数点値のJava 8文字列表現差だけに適用する。
- `InitialReadCount`は明示拒否のまま。
- 通常起動統合、リンク列呼出、原版メッセージ文面、構成ツリー、全GUI比較は未実施。
- 原版の一覧/消去本体、SQL/GUI、配布版`execute()`初期ループ、不正トークン後の実rollback/99/closeはこのprobeでは未計測。
- Mac、production build、全単体、ブラウザー、配信、原本データは本担当の実行範囲外。コーディネータのwhole-unit/buildログは別証拠であり、訂正コミットの結果へ流用しない。
- 第1回独立レビューは`a5220da`をneeds-fixesとした。指摘2件は本候補で訂正したが、再レビュー未実施のため独立承認済みとはしない。

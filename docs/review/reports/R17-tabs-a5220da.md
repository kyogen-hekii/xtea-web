# R17-tabs — 独立レビューと統括処置

BASE `01daaa82fece1803ec7e7d94d25237c9b84b4163`。20タブと共通呼出のタブ別読取時点だけの区切り。R17/R18全体、通常起動、InitialReadCount、キー入力/U17等は未完了。`27eb631`でmainへ統合済み・未配信。

| 回 | HEAD | 実開始–終了 (JST) | 結論 | 原文 / 来歴 |
| --- | --- | --- | --- | --- |
| 1 | `a5220dad3d7589f8b69203d63588276122cdf68b` | 2026-09-22 06:31:25–06:38:20 | 要修正 | [原文](R17-tabs-a5220da-report-1.md) / [provenance](R17-tabs-a5220da-provenance.json) |
| 2 | `377d6760f55e2856ea08083ecd350c8c5ca9d88f` | 2026-09-22 07:21:50–07:25:00 | 対象内指摘なし・RV-01/02解消 | [原文](R17-tabs-a5220da-report-2.md) / [provenance](R17-tabs-a5220da-provenance-2.json) |

reviewerは独立Astra xhigh、session `01a0c5e1-84f0-711f-a760-67b19806d262`、read/grep/find/lsのみ。通常実装session `01a0c530-514b-74da-ba73-fc45ded8a0eb`とSol `01a0c58f-3175-75ad-8b58-1a723126e73b`とは別。stdout全文=source final text+改行のbyte一致、session/hash/実時刻/モデル/対象版/exit0を統括確認。各exit0は実行の正常終了であり、本文で第1回は要修正、第2回は対象内指摘なしと区別する。第2回は第1回session850731 bytesを同一prefixとしてコピー継続、元のhash不変。両回のreviewerはコード・原典・提出ログを読み、試験を実行していない。

## 指摘と処置

| ID | 優先度 | 問題 | 状態 |
| --- | --- | --- | --- |
| R17T-RV-01 | P2 | 行子10/20/30からの再読取が選択タブを無効化すると、内部の無条件再一覧が外部queryのvalidateTabを通り親全体を例外終了させる | 377d676で内部一覧とAPI操作許可を分離。外部拒否/親継続/他タブ/取引を回帰、第2回で解消 |
| R17T-RV-02 | P2 | 読取前returnMap snapshotへのObject.assignが、内側callFunction置換やremove/clearで消したキーを復活させる | 377d676で最新VM mapを基準とし、消失と戻りcode/経路を回帰、第2回で解消 |

別の起動時リスクも377d676で限定調査・是正した。タブ0無効、最初の有効nonzero InitialListingが0行のとき、実Swing adapterの選択変更→原版stateChangedで1回、明示呼出後は累計2回を両版で測定。Webは同じasync経路で2通知目も行数/InitialListingを判定し、非空なら再一覧しない。新startupSelection 1件を加え55件。execute/初期ループ自体や注入一覧本体は未実行のままで、測定を拡張解釈しない。第2回はこの限定条件の懸念も解消と判定。06:44:32に終了0/cleanなSol前sessionをbyte-identicalに`sol-followup-2/`へコピーし同identityで再開。旧session/原文は不変。M09はModeler/schema/importer/store領域を所有し、R17はruntime/driver領域だけを扱う。

## レビュー前の統括証拠（レビュー回数ではない）

- `dadc728`: 型/check・全275単体/33file・scratch builds成功、専用Edge2/3。HEADER20と記したfixtureがCHILD_CODE未指定で00を返し、title期待が失敗。
- `0c5d4a2`: Solが20指定と原版証拠/検査器を訂正。統括native-2はscratch隣の歴史JSON不足でJava実行前にexit1、byte-identicalコピー後native-3は成功。型/check・全279単体/34file・build成功、全Edge44/45。titleは更新したが行が残った。trace上、HEADER20 reply自体に行があり、後続headerQueryは無し。fixtureに編集可能filterがなく、原版上は再読取可能だった。
- `a5220da`: TEST/FIXTURE/DOCのみで真のdeferred条件を単体/Edge共通helper化。統括の型/check・新規全279単体/34file・fresh builds成功。全Edge44/45では新規3件成功、既存prompt最終API GETがread ECONNRESETで失敗。原因未確定のまま保存。
- コード/試験/config変更なしで、1回の単独診断1/1、続く1回限定の全体確認45/45が成功。retry/force/sleep/timeout緩和は追加していない。成功は元のresetを修正済み/無害と断定する根拠ではない。`transport-intake.md`と全失敗trace/DOM/画像を保持。
- native54件は0c5での実行結果。a522ではprobe/verifier不変を確認した再利用。統括のNode deep equalityで歴史24結果セクションの両側全値が同一、既知4差も不変と確認した。検査器自体は名称/構造gateであり、この別の値比較と混同しない。

完全ログ/exit/start/endと失敗保存先はR17-tabs worktree `.scratch/coordinator-verification/`。最新の全体確認は`e2e-full-4`、元の通信失敗は`e2e-full-3`と`e2e-full-failure-3`。maskされた通常担当の探索用pipe終了値は受入証拠に使わない。

## 承認377d676の新規統括検証

Solの修正前21件中7 failureと修正後21/21、関連125/8の完全ログは`.scratch/sol-review-fixes/`。統括はexact377でnative-4（55件一致）、旧54件/歴史24セクション両側全値deep equality、型/check・新規全287単体/34file・fresh builds・全Edge45/45を実行し成功した（`.scratch/coordinator-verification/{native-4,native-value-comparison-377d676,tsc-4,check-4,unit-full-4,build-web-4,build-server-4,e2e-full-5}.*`）。完了07:19:50。過去a522のreset原因は依然未確定で、377の成功で修正済みとはしない。

第2回は製品全差分と指摘周辺を再確認し新規要修正なし。最新main e103d80（M08/E11含む）へのsquashで12 reviewed blobs一致。統合側は新規全308単体/37file・型/check/fresh builds・全Edge50/50成功（tested tree `5427ca9e98c15aaae1fc439bf090ae2734c3830b`）。これは候補287/45の再利用ではない。記録整合と9負例拒否、全19回（11+4+2+2）の元session照合、R18/E11/M08履歴の値完全保持を確認。後続はdocs/記録検査器のみで、製品/単体/config不変と12 blobs一致を再照合した最終tree `b6731f051ce043500b893e02c3779ddb84820cfc`を通常commit `27eb63137f065764276f1e9016b115be361ef996`とし、08:04:49までにmainへff-only統合した。[統合証拠](../../inventory/r17-tabs-verification.json)。配信許可ではない。

## 原版と残件の境界

旧54件と追加の起動入口1件はoriginal caller→注入select/clear入口の順序/引数の比較で、元のSQL/行消去/GUI本体の同一性ではない。cancel入口からoverrideがthrowするので実rollback/99/closeを連続観測していない。execute初期ループは固定1.3.34 source由来。symbolic javapの3一致/8不一致から意味同一やcompiler原因を断定しない。Mac、native GUI、原本監査は未実施。142項目・36条件と広い状態を維持する。

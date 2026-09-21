# R17-tabs — 独立レビューと統括処置

BASE `01daaa82fece1803ec7e7d94d25237c9b84b4163`。20タブと共通呼出のタブ別読取時点だけの区切り。R17/R18全体、通常起動、InitialReadCount、キー入力/U17等は未完了。main未統合・未配信。

| 回 | HEAD | 実開始–終了 (JST) | 結論 | 原文 / 来歴 |
| --- | --- | --- | --- | --- |
| 1 | `a5220dad3d7589f8b69203d63588276122cdf68b` | 2026-09-22 06:31:25–06:38:20 | 要修正 | [原文](R17-tabs-a5220da-report-1.md) / [provenance](R17-tabs-a5220da-provenance.json) |

reviewerは独立Astra xhigh、session `01a0c5e1-84f0-711f-a760-67b19806d262`、read/grep/find/lsのみ。通常実装session `01a0c530-514b-74da-ba73-fc45ded8a0eb`とSol `01a0c58f-3175-75ad-8b58-1a723126e73b`とは別。stdout全文=source final text+改行のbyte一致、session/hash/実時刻/モデル/対象版/exit0を統括確認。exit0は承認ではなく要修正。reviewerはコード・原典・提出ログを読み、試験を実行していない。

## 指摘と処置

| ID | 優先度 | 問題 | 状態 |
| --- | --- | --- | --- |
| R17T-RV-01 | P2 | 行子10/20/30からの再読取が選択タブを無効化すると、内部の無条件再一覧が外部queryのvalidateTabを通り親全体を例外終了させる | Sol是正依頼。内部一覧とAPI操作許可を分離し、外部拒否/親継続/他タブ/取引を回帰 |
| R17T-RV-02 | P2 | 読取前returnMap snapshotへのObject.assignが、内側callFunction置換やremove/clearで消したキーを復活させる | Sol是正依頼。最新VM mapを基準とし、消失と戻りcode/経路を回帰 |

別の未確認リスク: タブ0無効、最初の有効nonzero InitialListingが0行の起動では、原版listenerと明示stateChangedの双方による呼出回数が未計測。確定指摘2件とは区別し、限定調査を依頼した。06:44:32に終了0/cleanなSol前sessionをbyte-identicalに`sol-followup-2/`へコピーし同identityで再開。旧session/原文は不変。M09はModeler/schema/importer/store領域を所有し、R17はruntime/driver領域だけを扱う。

## レビュー前の統括証拠（レビュー回数ではない）

- `dadc728`: 型/check・全275単体/33file・scratch builds成功、専用Edge2/3。HEADER20と記したfixtureがCHILD_CODE未指定で00を返し、title期待が失敗。
- `0c5d4a2`: Solが20指定と原版証拠/検査器を訂正。統括native-2はscratch隣の歴史JSON不足でJava実行前にexit1、byte-identicalコピー後native-3は成功。型/check・全279単体/34file・build成功、全Edge44/45。titleは更新したが行が残った。trace上、HEADER20 reply自体に行があり、後続headerQueryは無し。fixtureに編集可能filterがなく、原版上は再読取可能だった。
- `a5220da`: TEST/FIXTURE/DOCのみで真のdeferred条件を単体/Edge共通helper化。統括の型/check・新規全279単体/34file・fresh builds成功。全Edge44/45では新規3件成功、既存prompt最終API GETがread ECONNRESETで失敗。原因未確定のまま保存。
- コード/試験/config変更なしで、1回の単独診断1/1、続く1回限定の全体確認45/45が成功。retry/force/sleep/timeout緩和は追加していない。成功は元のresetを修正済み/無害と断定する根拠ではない。`transport-intake.md`と全失敗trace/DOM/画像を保持。
- native54件は0c5での実行結果。a522ではprobe/verifier不変を確認した再利用。統括のNode deep equalityで歴史24結果セクションの両側全値が同一、既知4差も不変と確認した。検査器自体は名称/構造gateであり、この別の値比較と混同しない。

完全ログ/exit/start/endと失敗保存先はR17-tabs worktree `.scratch/coordinator-verification/`。最新の全体確認は`e2e-full-4`、元の通信失敗は`e2e-full-3`と`e2e-full-failure-3`。maskされた通常担当の探索用pipe終了値は受入証拠に使わない。

## 原版と残件の境界

54件はoriginal caller→注入select/clear入口の順序/引数の比較で、元のSQL/行消去/GUI本体の同一性ではない。cancel入口からoverrideがthrowするので実rollback/99/closeを連続観測していない。execute初期ループは固定1.3.34 source由来。symbolic javapの3一致/8不一致から意味同一やcompiler原因を断定しない。Mac、native GUI、原本監査は未実施。142項目・36条件と広い状態を維持する。

# XF300 共通呼出の追加比較

2026-09-20。配布Driver **1.3.36** と固定ソース **1.3.34** を、隔離したJava 8・一時Derbyで再実行した。結果は [driver-header-execution-reference.json](driver-header-execution-reference.json)。以前の [69ケースの比較](driver-header-reference.md) は履歴として保持する。

| 配列 | 件数 | 2版の結果 |
| --- | ---: | --- |
| `xf300Controls` | 45 | 一致 |
| `xf300Actions` | 27 | 一致 |

追加した3ケースでは、子の `executeFunction` が受け取ったMapへ `CHILD_CHANGED` を追加し、`REMOVE_ME` を削除する。**ADDだけ親のparmMapにも両方の変更が反映され、HEADER/CALLでは親に影響しない。** 親のreturnMapは開始時のコピーを維持する。子の返却Mapと、呼出引数Mapの変更を混同しない。

[DriverProbe.java](../../tools/reference-probe/DriverProbe.java) の `headerActions` / `PromptSession.executeFunction` が入口。[比較コマンド](../../tools/verify-driver-reference.ts) はヘッダー用以外の比較も実行するため、JSON全体の `comparedBehaviorEqual: false` は既存の動的候補・CheckList差分を含む。この72ケースの不一致を示さない。

観測は元のfetchHeaderRecord、タブのsetup、doButtonAction、closeFunction、Session.commitを通る。周辺の窓、見出しイベント、子の実装、明細読取は注入しており、GUI全体・全イベント・明細行呼出の比較ではない。子が例外を投げた場合のDB全履歴は、今回の原版比較には追加していない。Webの子例外後のSAVEPOINT回復は [実装記録](../header-execution-runtime.md) に明示する。

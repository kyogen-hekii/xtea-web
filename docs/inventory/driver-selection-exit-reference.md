# XF100単一選択と終了の原版比較

2026-09-20。配布Driver 1.3.36と固定ソース1.3.34を一時Derbyで比較した。追加12ケースは両版一致。証拠は `driver-selection-exit-reference.json` の `xf100SingleSelectionExits`。既知の他APIの版差はJSONの differences に残してある。

## 実行した経路

ParmTypeのKEYS/COLUMNSそれぞれに、行選択・未選択での行確定・EXIT・closeFunction・cancelWithMessage後の終了・エラー終了を実行した。実XF100.processRow、doButtonAction、closeFunctionとSession.commitを使用し、終了Mapと親の未確定行が後のrollbackで消えるかを記録する。

| 操作 | コード | 一覧終了 | 親の先行DB変更 |
| --- | --- | --- | --- |
| 行選択 | 00 | 終了 | 確定済みとして残る |
| 未選択で行確定 | 00 | 継続 | rollbackで消える |
| EXIT / closeFunction | 00 | 終了 | 確定済みとして残る |
| cancelWithMessage後の終了 | 01 | 終了 | 確定済みとして残る |
| エラー終了 | 99 | 終了 | rollbackで消える |

KEYSは読取時のキーMapを返す。COLUMNSは読取ルールで変更した列Mapを返し、明示的なnullも残す。RETURN_TOと返信対象外の引数は保持する。通常の閉じる操作を一律に01と解釈してはならない。

## 比較の限界

Swingコンストラクターを省略し、キー/列Map・JTableモデル・列ヘッダー・背景表示とログを注入した。テーブル読込ループやネイティブ窓操作全体を実行した試験ではない。窓のcloseイベントがcloseFunctionを呼ぶこと、キーMapを主表のTableOperatorから作ることは固定ソースでも確認した。コード01/99のケースは元メソッドの直接実行であり、Webの全読取イベントの互換性を示さない。数値キーのJavaオブジェクト型と精度、全型、詳細機能呼出は未完了。

DISABLED_BUTTON_LISTはXF100/XF110の固定ソースに処理がなく、配布クラスにも同名定数がない。XF200/XF300/XF310には処理がある。XF100でこの引数を理由に拒否する処理を削除するが、ボタン初期化全体のGUI比較を済ませた意味ではない。

原本JAR/固定ソースのハッシュは比較前後で不変。DBは新規の一時DBのみ。Webの検証と残件は [単一選択と終了](../selection-exit-runtime.md) に記録する。

# 差異・未確定事項

機能範囲からの除外リストではない。仕様が一致していない箇所や、現実装に合わせて縮めてはいけない箇所を、解消条件付きで残す。いずれも今回、配布版の全操作を実行して確定したものではない。

| ID | 確認すべき差・問題 | 根拠・担当 | 解消条件 |
| --- | --- | --- | --- |
| U01 | 公開ソースが配布版より古い | sources.jsonの固定版、P01 | 配布版Readmeの変更履歴とJARの公開メソッド/属性を比較し、追加・変更・内部処理に分類。差がある操作は配布版で比較 |
| U02 | PDFとヘルプの版・説明に不一致 | XeadFileFormat/XeafFileFormat、P01/P10 | FormatVersion表記、BoundaryPosition/Sizeの説明、フロー記号の種類を定義実体・ソース・配布版で照合 |
| U03 | PDF外・ヘルプ外の属性やAPI | details.jsonのsource/public候補、P01 | 公開スクリプト契約、UI/内部実装、廃止互換、後発追加へ分類。真の追加機能なら台帳へ加える。候補をすべて必須機能とはしない |
| U04 | RangeKey/ActiveWhere等の旧仕様 | 公開ソースとReadme、P01/P04 | 基準版で使える属性か、移行対象の旧形式かを確定。現実装が拒否するから不要とはしない。1027b1: 配布版1.3.36では属性は残るが動作せず、Evaluator読取は属性の有無で同じ（[証拠](../tasks/U04-evidence.md)）。範囲参照が動作した版は未特定。Webの扱いは[M1判断](../milestones/m1-decisions.md) D3で決定（2026-10-28、(a): 属性を保持し実行時の効果なし）。実装はE08/S08/O02 |
| U05 | 更新カウンタの既定名称 | PDF注記と公開ソースのUPDCOUNTER、P01/P04 | 省略・明示・なしの3ケースで配布版の列選択と競合検査を確定 |
| U06 | APIオーバーロード・Javaオブジェクト | Session/Instance/Scriptable、P01/P03/P05 | Map、配列、バイト列、日付、XML/JSON戻り値とRhino/Nashorn表記差を、実際のコードで比較。内部Swing APIは再現範囲へ混入させない |
| U07 | 同期スクリプトとWeb対話の対応 | instance.callFunction、3種Dialog、P05 | 親スクリプトの継続、入れ子、取消、リロード、中断時の取引を成立させる方式を決定。別画面を開くだけでは合格にしない |
| U08 | ローカルSQLiteと旧主/副DBの意味 | System/Table/Server、P13 | 読取専用副DB・外部接続・SQL方言を共通アダプターで扱う範囲と検証環境を決定。Oracle導入を通常利用の前提にしない。M1の範囲は[M1判断](../milestones/m1-decisions.md) D2で決定（2026-10-28、(a): SQLiteと読取専用SQLite副DB、外部DBサーバーはM1後） |
| U09 | ローカルファイル・外部実行・資格情報 | Session/System、P09/P12/P13 | Webのファイル選択と作業領域、起動ヘルパー、秘密値の取扱いを設計。旧弱いハッシュを新規認証方式にそのまま採用せず既存資産の移行経路を用意。方針は[M1判断](../milestones/m1-decisions.md) D1（認証・移行）とD5（外部実行・HTTP・ファイル）で決定（2026-10-28） |
| U10 | 出力ファイルの互換判定 | 各印刷機能・EditCodes、P08/P12 | 元PDF/Excelの内容、計算、書式、ページ境界を比較。ファイルの時刻や内部IDによるバイト差は業務差と分ける |
| U11 | 制限値・性能 | 現実装の候補上限1000、QuickJS 750ms等、P14 | 大量データ用定義で正しさと操作応答を確認。既存87テストの全体実行で2件が時間制限に当たり単独再実行で通った事実を残し、安定性を解決 |
| U12 | Mac・配布・復元の実機証拠 | O03/O06、P14 | Macで起動・保存・更新・復元を実行。Windowsのパス実装や単体試験だけでは代用しない |
| U13 | Evaluatorのdelete checkOnlyが配布版で逆に動く | [実行比較](driver-db-reference.md)、P04 | 配布版1.3.36/公開ソース1.3.34の双方で確認。Webは検査のみで削除しない修正を採用。差を記録し、全互換一致には数えない |
| U14 | 採番は業務rollbackと独立して確定する | [実行比較](driver-db-reference.md)、P04 | 採番/再設定/AUTO_NUMBERと境界を配布版で比較。独立SQLite記録・業務rollback・プロセス強制終了復旧・3プロセス同時要求はWebで実装/試験済み。負数チェック文字の異常系の差、完全な移送/復元・Mac実機は残る。周期/明示再設定による再使用は通常競合とは区別 |
| U15 | 配布版と固定ソースで動的候補APIが異なる | [項目の実行比較](driver-field-reference.md)、P01/P03 | 配布版1.3.36ではsetValueListで旧値が空になりgetValueListはnull、null解除は例外。1.3.34は旧値/候補を保持し解除可。通常画面の機能寿命と統合する際に差を明示し、静的候補の一致で全API一致としない |
| U16 | **承認済みの仕様差**: 同じ浮動小数点値に対するJava 8固有の桁選択・文字列表現 | [ADR 0006](../adr/0006-java8-floating-point-text.md)、[XF300行の実行比較](driver-header-execution-reference.md)、P04/P06 | 2026-09-21ユーザー承認。例: Java 8の`9.999999999999999E22`とWebの`1.0E23`。文字列の完全一致に依存する定義への影響を明記し、この差だけを実装の停止理由にしない。値・計算結果・業務上の丸め・保存精度の不一致は許容せず、数値比較の一律近似化や他の互換要件の緩和は行わない。R18は他の残件によりpartialを維持 |
| U17 | **未解決・未承認**: Java数値boxingの由来喪失がXF300キー入力要否を変える | [保留と再開条件](../handoff/r17-key-boxing-blocker.md)、[実測抜粋](xf300-key-boxing-blocker.json)、[110観測の研究](number-provenance-reference.md)・[研究検証](number-provenance-verification.json)、S09/R17/R18 | 実Nashornの`0`はInteger、`0.0`/`Number(0)`はDouble。INTEGERキーでは入力要否が異なるがWebのQuickJS/JSONでは同じnumber0になる。値を変えずXF000/RuleExecutionとnative callerの型由来を共通bridgeで保持し、正常/0/NULL/取引を比較する。literal形や値の近似で偽装しない。U16の文字列表現許容へ混ぜず、キー候補21ab4a8は未受入で保持。9842の研究を独立1回で対象内指摘なしとしたが、39固定assert＋71観測であり製品未実装。compiled context/関数/配列の由来生成はhost sidecarだけでは足りず、shadow compiler/Java-free provider案は未実装・別設計課題。1027b1: 限定ES5 subsetのshadow compilerがnative 47ケースと一致（研究用、[task](../tasks/u17-number-provenance.md)）。製品経路は工学課題として未解決。整数配列の-0は[M1判断](../milestones/m1-decisions.md) D4で決定（2026-10-28、(a): -0を保ち差として記録） |

誤記の修正やJava/Swing/Tomcatの置換は、利用者にとっての意味が同じかを判断して記録する。独自に機能を削って互換達成扱いにはしない。

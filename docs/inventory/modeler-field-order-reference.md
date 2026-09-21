# Modeler 1.4.50 項目並替の原典参照（M08 / G05.3 一部）

作成: 2026-09-22。M08の bounded slice（フィールドの上下移動と保存・適用の維持）で確認した原典事実の記録。行位置は記録時の原本のもの。

## 原典の所在と版

| 対象 | 版 / commit | 所在 |
| --- | --- | --- |
| TableField.HTML | Modeler 1.4.50 | `%LOCALAPPDATA%/XTeaLab/modeler/help/TableField.HTML`（CP932） |
| 公開固定ソース | Modeler 1.4.49 / `68f1535b1c5dd80a327dfced37be401ecd3093c9` | `.scratch/inventory-sources/XeadModeler-…`（xtea-web側の読取専用ツリー。本worktreeでは同内容を参照） |
| 配布版バイナリ | xteamdl.jar（2024-07-06） | `%LOCALAPPDATA%/XTeaLab/modeler/xteamdl.jar` |
| 実データ | MfgOrder.xead / MfgOrder.xeaf, Skeleton.xead | `%LOCALAPPDATA%/XTeaLab/samples/MfgOrder/`, `%LOCALAPPDATA%/XTeaLab/modeler/` |

## ヘルプ（TableField.HTML）の事実

- L17「フィールド構成」: テーブルに含まれるフィールドを管理するノード群。
- L36: 「**一覧上で行を上下にドラッグすることで並び順を変更できます。**」行上の右クリックで追加・削除・ジャンプ等のポップアップ。
- L43: 「ＩＤ（alias,エイリアス）」は実装用フィールドＩＤ。並替とは無関係に不変。
- L45: 「モデル表示」を外すとデータモデル上で隠れる。ただし**一次識別子に含まれるフィールドは強制的に表示**。
- L47: 「説明」には継承属性（親・参照先と連動する項目）・作出属性（算出ロジック）の内容も入れる。属性区分の設定に関係なく全項目のフィールド定義ステートメントが生成される。
- L51: 「更新不可」はPKに含まれる場合**強制的に更新不可とみなされる**（同ソース `activateContentsPaneForTableField` でisPrimaryKeyField()ならチェックボックスを無効化して選択）。

## 並び順の実装（固定ソース Modeler.java）

- 項目の順序は各`TableField`要素の**`SortKey`属性**で表現される。表示・ツリーは`XeadNode.compareTo`＝`getAttribute("SortKey")`の**文字列比較**（コード単位）で昇順（L19691-19693、`sortChildNodes`、`activateContentsPaneForTableField` L23963付近で`this.sortChildNodes()`）。
- SortKeyは4桁ゼロ埋めで10刻み（`getFormatted4ByteString`＝`getFormattedNumberString(n,4)` L30332、`getNextSortKeyOfTableField` L20729 は既存最大の整数部+10）。
- **一覧上のドラッグ＆ドロップ**（`jTableTableFieldList_mouseReleased` L38444付近）:
  - ドロップ先が自分自身、または直上の行（`targetRow == selectedRow || targetRow == selectedRow - 1`）なら不変。ドロップは「対象行の後ろへ挿入」を意味する。
  - 対象が最終行なら `新SortKey = 対象行のSortKey + 10`（末尾へ）。
  - それ以外は対象行とその次の行のSortKeyを「4桁整数+6桁小数」の10桁longとみなした**中間値**（(target+following)/2）を設定する。衝突の深さに応じて下6桁が使われる。
  - 移動後、当該テーブルのフィールド一覧を再採番対象に登録する（`addNodeToTheArrayOfFieldListNodeToBeRenumbered` L9048）。
- **保存時の正規化**（`updateFieldSortKey` L8747、保存処理 L8685 から呼ばれる）: 対象一覧の項目を表示順に `0010,0020,0030,…` と振り直す。1表あたり9990を超えると`getFormattedNumberString`は下4桁へ**折り返す**（例: 10000→"0000"）。
- 要素の物理的なDOM順は並び替えられない（`arrangeOrderOfDomElement` L8828 はSystem直下の種類並びのみ）。したがって**保存済みファイルでは物理順≠SortKey順が起こり得る**。

## 実データでの確認

- `Skeleton.xead`: SortKey "0010,0020,0040,0050,0060"（0030が欠落＝削除・移動の痕跡。原典は欠番のまま保持する）。
- `MfgOrder.xead`（設計）: あるテーブルで `ID=8`（メニュー区分, SortKey="0030"）が**物理順では末尾**にあり、SortKey順では3番目に表示される。物理順≠表示順の実例。
- `MfgOrder.xeaf`（実行）: テーブルの`Field`要素は `Order="0010"` 形式の属性を持つ。Editor/Driver側も `XFUtility.getSortedListModel(list, "Order")` → `XeadElement.compareTo` の属性文字列昇順で並べる（XeadDriver XFUtility.java L2613, L6830付近）。

## 配布版バイナリの確認と限界

- 同梱JVM（`%LOCALAPPDATA%/XTeaLab/runtime/bin/javap.exe`, 1.8.0_504）で `xeadModeler/Modeler.class` を逆アセンブルした（作業logs: 本worktree `.scratch/binary-probe/modeler-bytecode.txt`）。
- `jTableTableFieldList_mouseReleased` に `getAttribute("SortKey")` / `Integer.parseInt` / `setAttribute("SortKey")` / `Long.parseLong`×2（中間値計算）、`updateFieldSortKey` に `TableFieldList` 判定と `setAttribute("SortKey", getFormatted4ByteString(...))` が存在し、固定ソース1.4.49と同じ論理が1.4.50バイナリにも入っていることを**静的に**確認した。
- **限界の明示**: GUIを実際に操作しての計測（ドラッグの見た目、Undo、保存後のファイル差分）は行っていない。ヘルプ・ソース・バイトコードの静的照合までであり、実測値ではない。原本のプロジェクトを開いての試験は、本sliceの指示（原本を試験に使わない）に従って実施していない。

## Web実装への採用（このsliceの解釈）

1. 並び順の一意の情報源は `table.fields` 配列順。旧式由来のテーブルは `field.attributes.SortKey`（設計） / `field.attributes.Order`（実行）をネイティブ順序として**配列順と一致させ続ける**。
2. 取込時は原典の表示順（属性文字列昇順・安定）を配列順へ投影する（物理順ではない）。
3. 並替のたびに、原典の保存時採番と同じ `0010,0020,…` を当該テーブル全項目へ振り直す。ドラッグ直後の中間値方式は編集中の一時表現であり、Webの文書は常に「保存済み相当」を表すため採用しない。
4. **桁幅の表現方針と限界**: 1回の採番では1表内で同じ桁幅を使い、幅 = max(4, 項目数×10 の十進桁数)。999項目（最大値9990）までは原典と同じ4桁、1000項目以上（10000〜20000）は5桁に統一する。表内で幅が統一されているため、スキーマ上限2000項目まで辞書順＝数値順が崩れない。**既知の限界**: 原典のgetFormattedNumberStringは9990超で下4桁へ折り返すため、1000項目以上の表では原典が書くバイト列と一致しない。ただし原典の文字列比較でも昇順に読める（折り返しの非互換は意図的な修正）。移動のたびに全項目を振り直すため、取込時に幅が混在する元ファイルでも最初の並替以降は統一幅になる。
5. **形式の判定は属性の有無から推測しない**: 文書種別（design→SortKey / runtime→Order。`nativeFieldOrderAttributeFor`）だけを根拠にする。取込で保存された相手形式の属性（.xeafのFieldに残った未知SortKey等）や未知属性は、値がどのようであっても並替では1つも書き換えない。指定形式の属性を1項目も持たないWeb作成テーブルには属性を新設しない（配列順のみ）。
6. PKの扱い（強制表示・強制更新不可・キー構成順）は並替で変更しない。キー・参照・関数の列参照はIDで結び付くため並替は触れない。

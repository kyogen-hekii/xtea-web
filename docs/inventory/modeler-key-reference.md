# Modeler 1.4.50 キーID・一覧順・構成順・昇降の原典参照（M09一部）

作成: 2026-09-22。M09の bounded slice（キーの内部IDと構成メタデータの編集・取込・保存・適用の維持）で確認した原典事実の記録。行位置は記録時の原本のもの。機械可読版は [modeler-key-reference.json](modeler-key-reference.json)。

## 原典の所在と版

| 対象 | 版 / commit | 所在 |
| --- | --- | --- |
| TableKey.HTML | Modeler 1.4.50 | `%LOCALAPPDATA%/XTeaLab/modeler/help/TableKey.HTML`（CP932、sha256は原典台帳と一致）。本worktreeでは `.scratch/m09/native/TableKey.utf8.html` へ厳格デコードした複製で読んだ |
| 公開固定ソース | Modeler 1.4.49 / `68f1535b1c5dd80a327dfced37be401ecd3093c9` | `xtea-web`側 `.scratch/inventory-sources/XeadModeler-…`（読取専用に参照） |
| 配布版バイナリ | xteamdl.jar（2024-07-06, sha1 `58b38271e52b0cdf76787eafb04749776778c148`） | `%LOCALAPPDATA%/XTeaLab/modeler/xteamdl.jar` |
| 実データ | MfgOrder.xead / MfgOrder.xeaf | `%LOCALAPPDATA%/XTeaLab/samples/MfgOrder/`（読取専用） |
| javap | 同梱JVM 1.8.0_504 | `.scratch/m09/native/modeler-javap-full.txt`（81869行、Modeler.class） |

## ヘルプ（TableKey.HTML）の事実

- 「ＫＥＹタイプ」はKEY定義の**新規追加時にだけ**指定可能で、追加後は変更できない。新規テーブルには最初のKEYが「一次識別子(PK)」として自動追加され、これ以外にPKは追加できない（*1/*2）。自動追加直後の空のKEYは名称 **"\*none"** で示される。
- 「一覧順」は**2つ目以降**のKEY（PK以外）でのみ指定可能。一覧のトップは常にPK。
- 「フィールド構成」: 同一テーブルの項目をドラッグ＆ドロップで追加。組み込み済み項目は右クリックで外す。**テーブル関連をともなうKEY定義はフィールド構成を変更できない**（関連を削除してから）。**インデックスキー(XK)では項目の右クリックで昇順・降順を切り替えられる**。
- 関係の組合せ規則（PK/SK↔PK/SK=派生・親子、PK/SK↔FK=参照、**XKはテーブル関連を構成できない**）、存在条件、同一データタイプ警告は本sliceでは実装しない（M10/関係側の残件）。

## 実装（固定ソース Modeler.java 1.4.49）

- **TableKey要素**: `ID`（テーブル内一意。新規追加はテーブル内の数値ID最大+1。L20504-20536）、`Type`（追加時に確定、以後変更なし。L4978で編集不可フィールド）、`SortKey`（一覧順。新規追加はSK/FK=`010`、XK=`900`。L20537-20544）。新規テーブルには自動PK（`ID="1" SortKey="" Type="PK"`、L20404-20410）。
- **一覧順の並び**: `XeadTreeNode.compareTo`＝`SortKey`属性文字列の**コード単位比較**（L19737）＋`Collections.sort`（安定、L21901）。PKは`SortKey=""`なので常に先頭。一覧表示ではPKの値を`*TOP`と出し、一覧順フィールドを`setEditable(false)`（L24282-24297）。`updateFieldsForTableKey`はPK以外だけSortKeyを書く（L28636-28644）。
- **TableKeyField要素**: `FieldID`、`SortKey`（構成順。追加時に既存整数最大+10を`getFormatted4ByteString`＝4桁ゼロ埋めで採番、L25804-25846）、`AscDesc`（`A`/`D`。**XKに項目を追加するときだけ`A`を書く**、同L25831-25839。貼付けも同様、L21408-21421）。
- **構成の表示順**: `XeadElement.compareTo`＝TableKeyFieldの`SortKey`属性文字列昇順（L19682-19696）＋安定ソート（L11604-11642）。物理DOM順は並び替えられないため、**保存済みファイルでは物理順≠構成順が起こり得る**。属性が無い構成要素は`getAttribute`が`""`を返すのと同じ扱いで先頭に来る。
- **昇降切替**: `jMenuItemComponentToSetAscDesc_actionPerformed`（L35197-35221）は`A`→`D`、`D`→`A`。**属性が無い場合やA/D以外の値は何もしない**。メニューへの追加（L7726-7734）も処理本体も**キー種別の条件を持たない**（どのキー種別の構成要素でも、既存のA/D値は切替対象になる。原典が新規に書くのはXK追加時の`A`だけ。一覧のA/D列の表示はXK以外`-`）。メニュー名称はRes_ja S884「昇降切替」。キー名ではXKの降順項目に`(D)`を付け、XKは` > `、他は` + `で連結、空キーは`*none`（`getNameOfTableKey` L25434-25478）。
- **構成の並替（初回記録の訂正・RV-05）**: 原典には構成行の**ドラッグ並替が存在する**。`jTableTableKeyFieldList_mouseReleased`（L38625-38667）は移動先行のSortKey+1を設定した後、
  全構成要素を並替えて10刻みで**再採番**する。`jTableTableKeyFieldList_mousePressed`/
  `mouseDragged`/`mouseReleased`には関係使用中かを調べる分岐がなく、リスナーもL5026-5028で
  無条件に登録されている。ソース全体の静的検索では、関係を理由に当該tableを`setEnabled`
  または`setDragEnabled`する処理も見つからない。配布版1.4.50の逆アセンブル
  （modeler-javap.utf8 77108-77271）にも同じmouseReleased処理がある。したがって、原典の
  S5586/S2536は項目の追加・除去を禁じる根拠だが、**同じ構成項目の順序だけの変更を禁じる
  根拠ではない**。「除去して追加し直す」は構成属性を失い得るため並替と同等でもない。
  これは静的ソース/バイナリ確認であり、関係使用中の原版GUI操作は未実測。
- **関係使用中の保護**: 構成への追加（L25778-25849）・除去（L35828-35846）は、当該キーがRelationshipの`Table1ID/TableKey1ID`または`Table2ID/TableKey2ID`で参照されていると拒否（S5586「テーブル関連をともなうため、キー定義は変更できません。」/ S2536「関連定義ともなうキーであるため、データ項目を除去できません。」）。同じ項目の2重組込みはS5595で拒否。
- **CreateTable文生成**: PK/SKは列の構成順どおり`PRIMARY KEY`/`UNIQUE`制約（L10266-10290）。XKは`CREATE INDEX … (列 …)`で`AscDesc="D"`の列に`DESC`を付ける（L10332-10358）。PK/SK制約に昇降は現れない。

## 実データでの確認（読取専用）

- `MfgOrder.xead`: `TableKey`は`ID/SortKey/Type`の3属性（PK 56件は`SortKey=""`、SK/FKは`010`）。`TableKeyField`は`FieldID/SortKey`、XKは無く`AscDesc`はファイル内に0件。`Relationship`は`ID, Type(FAMILY/REFFER/SUBTYPE), Table1ID, Table2ID, TableKey1ID, TableKey2ID, ExistWhen1, ExistWhen2`。
- `MfgOrder.xeaf`: `<Key Type="PK" Fields="CDBUMON;DTHAKKOUNENGETSU"/>` 等72件。**実行形式のKeyに昇降・一覧順の属性は存在しない**（構成順は`Fields`のトークン順）。

## 配布版バイナリの確認と限界

- 同梱javapで`xeadModeler/Modeler.class`を逆アセンブル（`.scratch/m09/native/modeler-javap-full.txt`）。`AscDesc`の定数プール参照5件、`jMenuItemComponentToSetAscDesc_actionPerformed`のバイトコードが1.4.49ソースと同一のA↔D論理（TableKeyFieldList判定、`A`→`setAttribute("AscDesc","D")`、`D`→`A`、それ以外は不変）であることを**静的に**確認した。`TableKey`/`TableKeyField`/`SortKey`の各文字列定数も1.4.50に存在する。
- **限界の明示**: javapの一致は「1.4.50が同じ属性名と同じ切替論理を参照する」ことまでで、1.4.49と1.4.50の全バイトコードの意味的等価やコンパイラ差の証明ではない。GUIを実際に操作しての計測（一覧順変更の見た目、Undo、保存後のファイル差分）は未実施。原本のプロジェクト・DB・GUIは本sliceでは操作していない。

## Web実装への採用（このsliceの解釈）

1. 保存形式は`keys[].fields`（構成順の安定した項目ID列）を不変のまま、`id`（TableKey@ID）、`sortKey`（TableKey@SortKey）、`components[]`（`field`＝`fields[i]`と整列、`sortKey`＝TableKeyField@SortKey、`ascDesc`＝TableKeyField@AscDesc、`attributes`＝未知属性）を**任意**で追加。メタデータを持たないキーは`{type, fields}`のまま。
2. 取込は文脈（文書種別）で決める: 設計.xeadは`TableKey`/`TableKeyField`からid/sortKey/componentsを投影し（構成順はSortKey属性の昇順・安定）、実行.xeafはType/Fieldsだけ（メタデータは作らない）。属性の有無からの推測はしない。
3. 編集は原典の操作だけをUIに持つ: キー追加（SK/FK/XK、原典の既定値）、構成の追加・除去（関係使用中は理由付きで無効）、既存A/D値を持つ構成要素の昇降切替（原典と同じく種別条件なし。新規追加の既定AはXKのみ）、一覧順の編集（PKは`*TOP`表示で無効）。KEYタイプの変更は作らない。**構成の並替UIは本sliceでは未実装**（原典には存在する。上記の構成の並替の項を参照。GUI未確認の残件として明示的に保持する。不存在扱いは訂正済み）。表示は原典と違い、XK以外でも既存の昇降値を見せる（切替対象であるため）。
4. 実行適用では、索引の同一性を`{type, fields}`＋XKの降順署名だけで計算し、メタデータだけの変更で索引を作り直さない。XKの`D`は原典のCreateTable生成と同じく索引列の`DESC`になり、SK一意制約・既存データ・監査・版は変更しない。
5. **キー構成メタを持つキーへの迂回路は塞ぐ**: PKチェックボックスと項目削除も、キー側の
   編集と同じ拒否規則をモデル変換とUIの双方で共有する（fix-1）。項目削除は原典と同じく
   「いずれかのキーに含まれる」ことだけで拒否（S3858、deleteNodeのTableField枝）し、
   関係の意味には踏み込まない。
6. **保存境界は構成項目の所属/存在だけを保護する**: 保存済み文書ID＋関係ID＋各側の
   `(table ID, key ID)`が同じ最終定義で維持され、旧端点のキーを一意に解決できる場合、
   `fields`を順不同の多重集合として比較する。A→B、追加/除去、重複数変更、キー削除/同ID
   重複化は422で拒否するが、同じ項目の並替、fieldsと整列したcomponentsの並替、SortKey/
   AscDesc/未知属性は入力どおり保存する。関係を削除/付替する同一PUTでは旧キーを解放する。
   旧端点のキーが欠落または同ID重複で一意に解決できない不正下書きには凍結対象の既存構成が
   ないため、キー追加/一意化による修復を許す。Webの「定義JSONを読み込む」は既存projectの
   PUTとしてこの境界を通る。旧XMLから新しいprojectを作る取込や新規文書には同じIDの保存済み
   関係がなく、この履歴ガードはかからない。これはM10の関係種別/有効性判定の代用ではない。

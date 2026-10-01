# M09-key-metadata 作業記録（bounded slice）

作成: 2026-09-22。担当: M09実装worker（zai/glm-5.3-flash）。BASE `65113ad`、branch `task/m09-key-metadata`。

## このsliceで扱った範囲

M09（PK・SK・FK・XKと昇降順）のうち、**キーの内部ID・一覧順・構成順・昇降を、汎用のModeler編集・取込・保存・再読込・実行適用で保存し、関係使用中のキー保護を理由付きで効かせる**ことだけを実装した。関係の生成・判定・DDL生成全体（M10/G05.2/G05.4）とM09台帳行の全受入は扱わない。142機能/36基準・全台帳の状態は本sliceでは変更しない（coordinatorが正本管理）。

## 実装

| ファイル | 内容 |
| --- | --- |
| `packages/model/src/application.ts` | `modelKeySchema`/`modelKeyComponentSchema`を追加（type/fieldsは不変、`id`/`sortKey`/`components`/`attributes`は任意）。`validateApplication`にキー診断を追加: PK複数（原典は1つだけ）、キーID重複、components↔fields整列崩れ、構成内項目重複、XK以外のAscDescは警告付きで保持 |
| `packages/model/src/modeler-key.ts`（新規） | `addTableKey`（原典の既定値: ID=数値最大+1、SortKey 010/900）、`addKeyComponent`/`removeKeyComponent`（S5586/S5595検査、4桁・10刻み採番、欠番保持、9990超でのみ桁拡張）、`toggleKeyComponentDirection`（A↔D、属性無しは不変＝原典どおり）、`nativeKeyListOrder`/`keyComponentOrder`/`isTopKey`/`keyRelationships`/`keyCompositionBlock`/`fieldDeleteBlock`（S3858、fix-1）/`setPrimaryKeyFields`（関係使用中PKは不変、fix-1）。すべて純粋変換で入力不変、不能時は同一オブジェクト |
| `packages/model/src/index.ts` | 上記export追加のみ |
| `packages/model/src/legacy.ts` | 取込バンドルのキーに`id`/`sortKey`/`components`（設計のみ）を追加 |
| `packages/legacy-import/src/index.ts` | 設計キーの投影にTableKey@ID/@SortKey、TableKeyField@SortKey/@AscDescを読む。構成順はSortKey属性文字列の昇順・安定（XeadElement.compareToと同じ）。実行キーはType/Fieldsのみ（従来どおり） |
| `packages/legacy-import/src/application.ts` | キーを出自（nodeId）で元ノードと対応付け、投影しなかった未知属性をキー／構成要素に保持。実行形式はメタデータを作らない（文書種別が文脈） |
| `packages/storage/src/application-store.ts` | 索引の同一性を`{type, fields}`＋XKの降順署名のみで計算するように変更（メタデータだけの変更で索引を作り直さない。旧`JSON.stringify(key)`とメタデータ無しキーで完全一致）。XKの`AscDesc="D"`は原典のCreateTable生成と同じく索引列の`DESC`へ反映。SK一意・PK制約・適用の既存経路は不変 |
| `apps/web/src/Modeler.tsx` | KeyEditor追加: キー一覧（一覧順の安定ソート、PKは先頭で`*TOP`無効）、KEYタイプは追加時のみ（SK/FK/XK選択）、一覧順入力（PKは無効＋理由）、構成の追加（候補 select）・除去・A/D切替（XKのみ、理由title付き）、関係使用中は理由表示＋追加/除去無効。既存のPKチェックボックス・項目削除は`setPrimaryKeyFields`/`removeFieldFromAllKeys`経由でメタデータを保持。新規テーブルのPKは原典と同じ`id="1", sortKey=""` |
| `apps/web/src/studio.css` | `.key-editor`/`.key-definition`等の追加のみ |
| テスト（新規） | `packages/model/src/modeler-key.test.ts`（9件）、`packages/legacy-import/src/key-projection.test.ts`（5件）、`packages/storage/src/application-modeler-key.test.ts`（3件） |
| `tests/e2e/modeler-key-metadata.spec.ts`（新規） | 4件: 新規モデルでXK複合キー＋昇降＋一覧順をUI作成→保存→再読込→保存JSON検証、設計取込（物理順≠構成順・降順・未知属性・欠落項目の診断）→保存→再読込、関係使用中キーの無効化と理由（関係は公式API更新で用意）、保存待機中のキー操作の無効化（M08のroute.fulfill方式）。**本workerは実行せずcoordinatorがステージで実行する想定** |

## 原典確認の要約

詳細は `docs/inventory/modeler-key-reference.md` / `.json`。要点:

- TableKey=`ID/Type/SortKey`、TableKeyField=`FieldID/SortKey/AscDesc`。一覧順・構成順とも属性文字列の昇順・安定。PKは`SortKey=""`で常に先頭・表示`*TOP`・編集不可。
- 追加時の採番は構成SortKey最大+10を4桁ゼロ埋め。XKだけ`AscDesc="A"`を付き、昇降切替はA↔D（属性が無ければ不変）。9990超の原典の下4桁折返しは順序を壊すため、Webは桁を広げる（M08と同じ意図的な差。通常の4桁範囲は原典と同じバイト列）。
- 関係使用中（RelationshipのTableKey1ID/TableKey2ID）の構成変更は拒否（S5586/S2536）。XKは関係の根拠にならない（ヘルプL52。本sliceではXKから関係を作る経路自体が無いことを確認）。
- 配布版1.4.50 jarをjavapで静的照合（A/D切替のバイトコードが1.4.49と同一の論理）。**GUI実測・probe実行は未実施**。原本・ユーザーデータは読取専用で維持。

## 意味の決定（原典との差を含む）

1. **構成順の一意の情報源は`fields`配列順**。componentsはそれに必ず整列し、崩れは実行適用を阻塞ぐ診断になる。取込では原典の構成順（属性昇順・安定）へ投影するため、物理順≠構成順の原本も正しく読める。
2. **メタデータの閾値**: キーも構成要素も、1つもメタデータを持たないときは任意項目を省略し`{type, fields}`の旧形を保つ。既存定義・既存テストの期待形を無駄に変えない。
3. **実行形式にメタデータを作らない**: .xeafのKeyはType/Fieldsだけで表現されるため、id/sortKey/componentsは設計取込にしか現れない。属性の有無からの推測はしない。
4. **索引の同一性**: メタデータ（id/sortKey/構成のSortKey・未知属性）はSQLite索引の意味を変えないため同一性に入れない。XKの`D`だけは原典のDDL生成と同じく意味を持つため、降順署名を含むときだけ別名の索引を作る（全構成要素が昇順なら旧来と同じ名前）。SK一意制約・既存データ・監査・版競合の扱いは変更しない。
5. **キー構成の並替UIは未実装（初回記録の訂正・RV-05）**: 原典には構成行のドラッグ並替が存在する
   （Modeler.java L38625-38667：移動先行SortKey+1→全再採番10刻み。L38683-38710：ドラッグ追跡。
   1.4.50 jarのjavapにも同じ処理）。本sliceでは並替UIを実装せず、**未実装かつGUI未確認の残件**
   として明示的に保持する。「存在しない」という初回の記述は誤りであり訂正した。除去・再追加は
   構成属性を失い得るため同等操作ではない。
6. XKey（XK）を関係の根拠とする経路は本sliceでは存在しないまま（関係生成は既存のFAMILY接続のみ）。M10側でのXK不受理は未実装のまま明示的に残す。

## fix-2（2026-09-22, 初回独立レビュー M09-255b491-report-1 への対応）

初回の独立レビュー（Astra、NEEDS-FIXES、6指摘）への対応。実行はレビュアーではなく本workerが
行い、反例は回帰試験として固定した。

| 指摘 | 内容 | 対応 |
| --- | --- | --- |
| RV-01 P2 | 関係使用中キーの構成変更が保存APIで迂回できる | `saveApplication`に保存境界の保護を追加（`referencedKeyCompositionChanges`）。**fix-3で過剰保護を訂正**: 同じ文書ID/関係ID/側のtable+key IDが維持され、旧キーを一意に解決できるときだけ、`fields`の所属（順不同の多重集合）とキー存在を保護する。A→B、追加/除去、重複数変更、削除/同ID重複化は422。原典に存在する同一項目の並替、components整列並替、記述メタデータは許可し入力を改変しない。関係の削除/付替は同一最終PUTで旧キーを解放。旧キー欠落/同ID重複の不正下書きは凍結せず修復可能。Webの定義JSON取込は既存projectのPUTなのでguard対象、新規projectの旧XML取込/新規文書は保存済み同一関係がなく対象外。拒否はtransaction内で版・有効定義・データ・監査・行版不変 |
| RV-02 P2 | PK補完が既存キーIDと衝突 | `setPrimaryKeyFields`のPK新設は`nextNativeKeyId`（テーブル内の数値ID最大+1）で未使用IDを割り当てる。キーの無い新規テーブルは従来どおりid="1"。既存ID・関係参照の書き換えはしない |
| RV-03 P2 | XKの未知昇降値（Z等）が警告なしで隠れる | 値は原値のまま保持。`validateApplication`がA/D以外の昇降値（キー種別を問わず）を警告として可視化（切替不能・適用は昇順扱いである旨を明記）。UIのA/D列は欠落「-」・既知値（昇順(A)/降順(D)）・未知値（未知値(Z)）を区別表示し、切替ボタンは既存A/Dのみ有効で理由をtitleに持つ |
| RV-04 P2 | 混在桁幅で構成順とSortKey順が矛盾 | `addKeyComponent`は追加後のSortKey値列（欠落は""扱い）が非減少でない場合、追加の機に全構成要素を配列順・一様桁幅へ振り直す。混在4/5桁、999/1000境界、減少列、欠番列の単体試験を追加。乖離が生じる状態は検証側でも警告（保持はする）。原典とのバイト一致は主張しない |
| RV-05 P2 | 原典の構成並替を「不存在」と誤記 | 原典参照MD/JSONを訂正（並替は存在: L38625-38667/38683-38710/javap 77108-77271）。並替UIは本sliceで未実装の残件として明示。除去・再追加は同等ではない旨も記録 |
| RV-06 P3 | 旧形式キーでPKが一覧先頭にならない | `nativeKeyListOrder`はPKを常に表示順の先頭へ置き、非PK間はSortKey属性の昇順・安定。保存データの配列順・メタデータは書き換えない。旧Web形（PK無一覧順・配列末尾）の試験を追加 |

追加の閉じ込み（レビューの追加限界）:

- **昇降切替の種別条件**: 原典のメニュー追加（L7726-7734）も処理本体（L35197-35221）もキー種別条件が無いため、Webも既存A/D値を持つ構成要素なら種別を問わず切替できるよう変更。欠落・未知値は原典と同じく不変（正規化しない）。新規追加の既定Aは従来どおりXKのみ。**PK/SKの昇降はSQLite制約・索引の同一性に影響しない**（原典DDLはXKの降順だけが意味を持つ）ことを実測で確認。
- **索引無再生成の実測**: `DatabaseSync.prototype.exec`を計装し、適用中に実行された索引DDL文を全接続で記録。記述メタデータのみの変更ではDROPがなく、既存名への`CREATE ... IF NOT EXISTS`がno-opとなって`sqlite_schema`が完全一致する。XKのD変更では旧XK索引のDROPとDESC付き新XK索引のCREATEだけが物理差分となり、PK/SK索引・表定義・全行・監査・行版・バインドの物理対応は不変。重複SKによる適用失敗もロールバックして何も変えない。旧記録の「DROP/CREATEが一切走らない」は実行SQLと物理再生成を混同した表現なので訂正した。

## fix-3（2026-09-22, dc840保存境界の過剰保護を訂正）

coordinatorが`dc840cd`の実ProjectStore保存境界で、(1)関係/キーID/構成項目を保った
`fields=[A,B]→[B,A]`と、(2)旧関係が参照するキー自体が欠けた不正下書きへ同IDキーを追加する
修復が、どちらも422になることを再現した（`.scratch/coordinator-verification/
repro-save-guard-overreach.*`、隔離project、HTTP/GUI/原本操作なし）。原因は旧helperが
`JSON.stringify(fields)`を比較し、順序をmembershipと誤認するとともに、旧キー欠落を`null`構成として
凍結していたこと。

訂正後の契約:

- 原典の構成ドラッグ並替（Modeler.java L38612-38710）は、mouse pressed/dragged/releasedの
  いずれにも関係使用中検査がなく、リスナーもL5026-5028で無条件登録。S5586/S2536の追加/除去
  禁止を順序だけの変更へ拡張しない（静的ソース/1.4.50 javap確認、原版GUIは未実測）。
- 保存済み文書ID＋関係ID＋各側のtable/key IDが維持され、旧端点を一意に解決できるとき、
  `fields`を順不同の**多重集合**として比較する。重複数/要素数を落とすSet比較は使わない。
  旧キーが既知なら次定義の削除/同ID重複化も拒否する。片側だけ付替えた場合、残る側だけ保護する。
- 旧キー欠落または同ID重複で端点が未知なら、凍結できる既存構成がないため追加/一意化の修復を
  許す。既知キーのmembershipを変える修復は、原典の明示手順どおり関係削除/付替を同じ最終定義に
  含めれば可能。一般のM10有効性判定を保存guardへ持ち込まない。
- components無し旧形と、fields/componentsを整列して並べ替えるmetadata-rich形（ID 1/11、未知属性）
  の双方を保存→再読込で検査。guardは定義を正規化/書換えしない。元のA→B/追加/削除拒否、409優先、
  active revision/definition、業務値、監査、行版、schema不変を維持する。
- JSON定義取込は既存projectの下書きを置換して通常PUTするためguardを通る。「外部置換だから免除」
  ではない。旧XMLを新規projectとして取り込む経路と、新規文書は保存済み同一関係がないため履歴
  guardの比較対象外。

E2Eは、metadata-richな関係中PKをAPIで並替→200→GET/reloadで完全一致、続けてmembership除去→
422/版・定義不変、関係解除との同時保存→200を確認する形へ訂正した。workerは指示どおりブラウザを
実行せず、coordinator実行待ち。旧「純粋な並替も422」の期待は削除し、元の保護assertionは維持した。

fix-3の実行（完全リダイレクト＋即時終端コード、`.scratch/m09/logs/sol-*`）:

| 内容 | ログ | 結果 / 終端コード |
| --- | --- | --- |
| dc840製品＋新回帰（修正前） | `sol-prefixed-dc840-save-guard.log` | order-only、次定義の同ID重複、旧キー欠落修復の3反例を検出、6 pass / 3 fail、exit 1（期待した負の証拠） |
| coordinator 2反例の訂正版 | `sol-repro-save-guard-corrected.log` | 実ProjectStoreでorder-only/repair-missing-keyともguard理由なし、保存200相当・revision 2・入力定義完全保持、exit 0 |
| M09/M08/model/import/storage focused | `sol-focused-final.log` | 8 files / 71 passed、exit 0 |
| storage全関連 | `sol-storage-final.log` | 28 files / 237 passed、exit 0 |
| 型 | `sol-tsc-final.log` | 0 errors、exit 0 |
| format/lint | `sol-check-final.log` | 190 files format pass、0 errors / BASE由来のwarning 1、exit 0 |
| 原典静的照合 | `sol-native-order-static-check-final.log` | 派生3ファイルhash一致、並替handlerのtarget+1/sort/10刻み、関係guardなし、無条件listener、setEnabled/setDragEnabledなしを確認、exit 0 |

静的照合scriptの初回は次handlerのJavadocに含まれる`Relationship`をhandler本文と誤って拾いexit 1
（`sol-native-order-static-check.log`）。境界を次Javadocの直前へ直して上記exit 0。失敗ログは保持した。
worker未実施: 全unit一括、build/pack、ブラウザ/E2E/4318、原版GUI、Mac、原本/本番データ監査。

## 実行した確認

### 記録の訂正（fix-1）

初回報告（10f4ed4時点）で「～passed」と記した実行結果は、**セッション内で `2>&1 | tail` / `| head` で
combined 出力を切り落としており、完全なstdout/stderrと実際のコマンド終端コードは保存していなかった**。
したがってそれらの数値は結果の目視 indication であって、終端コードの証拠として扱えない。過去の試行を
後付けで証拠化するのはしない。以下のfix-1の実行から、単体・型検査・静的検査は**完全な出力の
リダイレクトと終端コードの即時記録**（`command > log 2>&1; code=$?`）に統一した。ログは
`.scratch/m09/logs/` に保存する（git外。coordinatorへは本書の数値と終端コードを報告）。

### fix-1（2026-09-22, coordinator intake対応）

coordinator intake（10f4ed4、独立レビューではない）で2件のE2Eフィクスチャ不備と1件の
製品境界問題が判明。対応:

- **E2E fix（fixtures）**:
  - 関係中のキーケース: 2つ目のテーブルは追加時に自動選択されるため、存在しない`.table-selector`
    の操作を削除（自動選択後にそのまま名前を変える。項目も追加し、SKが実在項目を指すようにした）。
  - 保存待機ケース: キーの概要表示は表示名で結ばれるため、`FIELD_2`の表示名を改名してから
    構成に加え、表示名（品名）とID（aria-labelの`FIELD_2`、保存済みJSONの`fields`/
    `components[].field`）の双方を検査。応答保留の検査はこの後ろにそのまま残す（**本workerは
    ブラウザを実行しない。busy応答を実測したとは主張しない**）。
- **製品境界の修正（関係使用中キーへの迂回路）**:
  - `setPrimaryKeyFields`は関係使用中のPKに対して何もせず同一テーブルを返すように変更
    （S5586と同じ規則。`keyCompositionBlock`で判定）。UIの主キーチェックボックスは
    同一理由で無効化。
  - 項目削除は、**原典の項目削除規則（deleteNodeのTableField枝、Modeler.java 20934付近、
    Res_ja S3858「この項目はこのテーブルのいずれかのキーに含まれているため、削除できません。」）**
    に従い、キー構成に含まれる項目の削除を拒否する（`fieldDeleteBlock`）。関係の使用とは
    無関係に構成の所属だけで決まる原典の規則であり、M10の関係意味を導入しない。UIの
    削除ボタンを同一理由で無効化し、押下不能時にモデルを一切変えない。
    旧来の「削除時に全キーから外す」変換（`removeFieldFromAllKeys`）は検査なしで
    関係使用中キーの構成を変え得るため、削除した（未リリースの本slice内の関数）。
- **取込の対応破綻を明示化**: キー／構成要素の元ノードがnodeIdで解決できない場合、未知属性を
  黙って空にするのではなく、項目と同じ`LegacyImportError`（元定義との対応が壊れています）を投げる。
- テスト追加: PKガード（同一オブジェクト返却）、S3858拒否、取込対応破綻の例外、
  E2Eへの無効化とtitle理由の検証。

### fix-1時点の実行（完全ログと終端コード付き）

実装場所リポジトリルート。ログは `.scratch/m09/logs/`（git外）。いずれも `--maxWorkers=1 --testTimeout=30000`。

| コマンド | ログ | 結果 | 終端コード |
| --- | --- | --- | --- |
| `vp.cmd test run packages/model/src/modeler-key.test.ts packages/legacy-import/src/key-projection.test.ts` | fix1-model-import.log | 2 files / 15 passed | 0 |
| `vp.cmd test run packages/model packages/legacy-import packages/storage/src/application-modeler-key.test.ts packages/storage/src/application-modeler-field-order.test.ts packages/storage/src/application.test.ts` | fix1-focused.log | 8 files / 61 passed | 0 |
| `vp.cmd test run packages/storage` | fix1-storage-full.log | 28 files / 231 passed | 0 |
| `tsc.cmd --noEmit` | fix1-tsc.log | 0 errors | 0 |
| `vp.cmd check --fix` → `vp.cmd check` | fix1-check-fix.log | format pass, 0 errors / 1 warning（BASE由来のScriptLauncher.tsx未使用import。本slice外） | 0 |

未実施（coordinatorの権限）: 全unit一括・build・ブラウザ/E2E（`tests/e2e/modeler-key-metadata.spec.ts`
を含む。fix-1で2件を修正したが、ブラウザでの成功はcoordinatorの実行を待つ）・4318ステージ検証・
グローバル台帳更新。

## 残件と次の入口

- 原典GUIでのキー操作実測（一覧順変更・昇降切替の見た目と保存差分）は未実施。静的照合まで。
- 関係の意味（派生・親子・参照・存在条件、XK不受理）はM10/G05.2。判定器とDB生成でのキー定義共有は次の入口。
- CreateTable文生成（G05.4）の全体（REFERENCES、存在条件の除外等）は未実装のまま。
- 昇降はXK索引にのみ反映。SK/PK制約への昇降反映は原典も制約に昇降を持たないため、そもそも対象外。

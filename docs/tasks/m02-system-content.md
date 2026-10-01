# M02 — システム説明・版・用語とルール・外部資料（System節のWeb編集）

2026-09-28。担当: M02実装ワーカー。作業場所 `worktrees/xtea-web/m02-system-content`、branch `task/m02-system-content`、BASE `779d85e`。対象コミット `8cadb95`（model+import）＋ `6672f77`（UI+E2E）、レビュー指摘修正 `b7a2e3c`（RV-01〜RV-03）。さらに独立再レビュー（fixed `c87ebfc`、試験は未実施）の記録指摘RV-04/05を、本書とissue記録の訂正および`system-content.ts`のコメント1か所の修正（docs-only、動作変更なし）で対応。

## この区切りの位置づけ

1文書（コンテンツファイル）に1個のSystemノードが持つ「システムの説明」「バージョン」「参照元ファイル」「外部資料Path様式」「用語とルール」を、**新規設計・取込済み定義の両方で同じ編集・保存・再読込経路**に載せた区切り。M02行（システム説明・版・用語とルール・外部資料）の全受入ではない。部門一覧・業務タイプ等の残り6タブと資料ファイルの配信は本件の外。

## 原典の確認結果（仕様の根拠）

配布版 `modeler/help/System.HTML`（1.4.50、CP932）と固定ソース `XeadModeler-68f1535…/src/xeadModeler/Modeler.java`（1.4.49）で確認。行位置は原本のもの。

| 項目 | 原典の位置と内容 | Webでの扱い |
| --- | --- | --- |
| 入力項目 | System.HTML L23: 「システム名」「バージョン番号」「参照元ファイル」＋8タブ | 文書名（System@Name対応）・System@Version・System@RefFilesを編集可能に |
| システムの説明 | L27-28「必要に応じて入力」。保存は`concatLinesWithTokenOfEOL`で`#EOL#` token化（Modeler.java L27711-27719） | `system.description`は実改行で保存。`#EOL#`からの復号は取込の一点だけ（二重正規化しない） |
| 参照元ファイル | L30-31: このファイルを参照するコンテンツファイル名を`;`区切りで。空は`*None`表示（Modeler.java L22152-22156） | System@RefFilesの原文を保持。空欄のプレースホルダは`*None`。`*NONE`入力の空への変換はしない（原文保持優先） |
| 外部資料Path様式 | L33-34: `<CURRENT>\&ID&NAME.xlsx`等。`<CURRENT>`はコンテンツファイルの場所（L30952で実パス置換）。機能ID＋機能名で探索 | System@DocFileFormatの原文を保持。`<CURRENT>`はプロジェクト相対の目印として表示のみ。**ファイル探索は未対応**（診断に出す） |
| 用語とルール | L51-52: 用語・ルールを定義。テキストの代わりにHTMLファイル名やURLで内容表示。パス無しはコンテンツファイルと同じ場所を探索 | `System/Terms`を`system.terms`へ投影。ID/Header/Descriptions/HtmlFileName/SortKey対応 |
| 一覧順 | XeadElement.compareTo（Modeler.java L19691-19694）: SortKeyのString.compareTo（UTF-16コード単位昇順）。`Collections.sort`は安定 | `sortSystemTerms`: 同一比較・安定（同値・欠落は元の並び）。保存配列を常に正規化 |
| 用語のID | Terms@IDは連番だが、取込元次第で重複・欠落があり得る | 内部識別は元ツリーのノードID（一意・決定的）。原文のID文字列は`attributes.ID`に残す（RV-02） |
| 用語の保存 | Modeler.java L27916-27948: SortKey/HtmlFileName/Header/Descriptionsを属性へ書戻し、一覧を再整列 | 同属性対応。並替えはSortKey変更時に即座に反映 |
| 用語のリンク | L30942-30965: `;`区切り。`<CURRENT>`を親フォルダへ置換し、http:/https:/file:はブラウザ、それ以外はOSでオープン | `;`区切りは同じ（空トークン飛ばし・空白保持）。**http/httpsのみアンカー**。file:とローカルパスは原文表示＋診断（サーバからのOS読み・file:開示はしない） |
| 新規用語 | L34953-34984: ID=max+1、SortKey空、Header=`新規用語定義`（Res_ja S2236） | 新規Headerは同じ既定値。IDはWeb要素と同じUUID（Web作成分のID意味は原典と異なるため記録） |
| 保守履歴 | L27952-27982: 属性は`Headder`（**旧い綴り**）/Descriptions/SortKey | 編集UIは本次切りに無い。sourceTreeと文書attributesで原文のまま保持（綴りも変わらない）ことを単体・E2Eで確認 |

## 実装

| ファイル | 内容 |
| --- | --- |
| `packages/model/src/system-content.ts`（新規） | `systemTermSchema`/`systemContentSchema`（版`format: 1`付き）。`systemContentOf`（旧形式の節欠落を空扱い）、`decodeLegacyEol`、`sortSystemTerms`、`semicolonTokens`、`systemSourceLink(s)`（url/file-path/file-uri分類、linkableはurlのみ） |
| `packages/model/src/application.ts` | `modelDocumentSchema`に`system: systemContentSchema.optional()`（旧保存形式はそのまま通り、既存文書を黙って書き換えない）。`newDocument`は空の節を初期値に持つ |
| `packages/legacy-import/src/application.ts` | `.xead`/`.xeaf`双方のSystem属性と`System/Terms`子要素を`system`節へ投影。#EOL#復号・SortKey整列・用語ごとの未知属性保持。既存の`attributes`と`sourceTree`は無触 |
| `apps/web/src/Modeler.tsx` | 「システム定義」ボタン＋モーダル（`SystemEditor`）。システム名・バージョン・説明・参照元ファイル・外部資料Path様式の入力、用語一覧（SortKey順）と選択編集、リンク分類表示、診断一覧 |
| `apps/web/src/studio.css` | `.system-editor`/`.system-terms`等の最小スタイル |
| `packages/model/src/system-content.test.ts`（新規） | 復号・整列・`;`分解・リンク分類・旧形式互換・往復（日本語/改行/URL/空欄/全角）・strict検証（7ケース） |
| `packages/legacy-import/src/system-content.test.ts`（新規） | 設計取込の投影（順序・復号・未知属性・Headder維持・JSON往復）と実行取込・ID無し用語の代替ID（2ケース） |
| `tests/e2e/modeler-system-content.spec.ts`（新規） | 新規＋取込のUI保存→再読込、負系（パス様式・ftp・file:・欠損）、版競合409、設計専用で適用なし（2ケース） |

保存経路の変更は不要（`saveApplication`が`applicationSchema.parse`で通すため、既存のPUT/下書き保存・版競合チェックをそのまま流用）。ストレージ・サーバーの専用修正は無し。

## 意思決定と差の記録

- **リンクはhttp/httpsのみ開く。** 原典は`file:`もブラウザで開き、それ以外をOSの既定アプリで開くが、Webサーバーからの任意ローカル読み・file:開示は安全でないため分類`file-uri`/`file-path`として開かない。大文字小文字を問わずhttp/https判定（原典はcase-sensitive startsWith。意味は同等で堅牢化のため、差として記録）。
- **資料ファイルの配信は未対応。** 管理資産としての配信契約（プロジェクト相対の添付保存・取得API）が別途必要。現状は原文表示＋「リンク未解決／資料ファイルの配信は未対応」の診断。実ファイルの存在確認は一切しない（偽の動作リンクにしない）。
- **`*NONE`の空欄への変換をしない。** 原典は書込み時に`*NONE`を空へ正規化するが、Webは入力原文を保持する（損失のある変換を避ける）。空欄表示の目印として`*None`プレースホルダのみ。
- **新規用語のIDはUUID。** 原典は数値max+1。Web内で他要素（関連線等）と同じ生成規則。取込分は元ツリーのノードID（`n1`,`n2`,…の一意連番）を内部識別に使い、原文のTerms@ID（重複・欠落・ノードID風の文字列を含む）は`attributes.ID`にそのまま残す。UIの編集・削除は内部識別だけで対象を決める（RV-02）。

## 修正1（2026-09-28）: AstraレビューRV-01〜RV-03への対応（`b7a2e3c`）

独立レビュー（fixed `11c0d0e`、レビュー担当は試験未実施）の指摘3件を `b7a2e3c` で修正した。その後の独立再レビュー（fixed `c87ebfc`、レビュー担当は試験未実施）は、**コード側のRV-01〜RV-03の解消と本区切りの受容を確認**し、記録の訂正（下記RV-04/05）を条件として付けた。

| 指摘 | 修正 |
| --- | --- |
| RV-01 (P1): 保存中（busy）にSystemEditorの変更操作と再オープンが可能で、PUT応答が下書きを置き換えるため編集が静かに失われる | **busyゲートを選択した**（応答での編集保持ではなく）。「システム定義」開くボタンを`disabled={busy}`にし、モーダル内の全変更操作（システム名・バージョン・説明・参照元ファイル・外部資料Path様式・用語の追加/編集/削除）も無効化。行選択は下書きを変えないため許可 |
| RV-02 (P2): Terms@IDの重複でfind/map/filterが両方に効き、ID無し用語の代替IDが明示IDと衝突し得た | 取込の内部識別を`attributes.ID \|\| ノードID`から**ノードIDのみ**へ変更。原文のIDは`attributes.ID`に保持（sourceTreeも無触） |
| RV-03 (P2): 新schemaの上限（20k/240/2k等）が旧属性（最大2M）を拒否していた | System節の文字値の上限を**Web側の既存の属性天井（2,000,000文字）に合わせて**拡張（説明・タイトル・リンク・一覧順・版・参照元・様式の全て）。この天井はWeb側の制約であって原典の仕様ではない。2,000,001文字以上の値は本文サイズに関係なく保存時の検証で拒否（PUT応答は422）であり、別途15MiBを超えるPUT本文は413で拒否される。#EOL#復号は縮約のみなので復号後も天井内。用語件数上限2000もWeb側上限（既存のテーブル上限と同じ）で、2001件以上の取込は投影（`applicationFromLegacy`）が**毎回全体として失敗し**、取込済みモデルのsourceTreeから超過分を得ることはできない。投入元ファイルは取込機構が`sources/`へ別途保持するが、これは部分的な成功ではない |

追加した再現試験:

- `tests/e2e/modeler-system-content.spec.ts` 3つ目のケース（RV-01）: PUT応答を`page.route`で保留し、応答待ちに「システム定義」ボタンが無効であることと、強制クリックでもモーダルが開かないことを確認する。これは**入口1か所（開くボタン）を2つの方法で確かめたもの**で、独立した2種類の編集の試行ではない。モーダル内の各入力・追加・削除のbusy無効化は実装（`disabled={busy}`）と型検査で担保され、個別にはブラウザ試験していない。応答解放・保存完了後に承認済みの値だけが残ることを再読込で確認。旧実装（ゲート無し、`6672f77`のModeler.tsx）では同じ試験が`toBeDisabled`（Received: enabled）で失敗することを確認した（再現手順と証拠の位置づけは下記）。**
- 同2つ目のケースを拡張（RV-02・RV-03）: 明示ID「7」の重複用語を2件含む原本で片方だけUI編集し、保存後にAPIで「甲だけ変わり乙は元のまま」「内部IDは重複なし」「`attributes.ID`に原文の7が2件」を確認。システム説明に20,001文字超・タイトルに241文字超を含め、UI保存→再読込→APIまで保持。
- `packages/legacy-import/src/system-content.test.ts`: 重複ID・ID無し・`n2`風明示IDの混在で内部識別の一意性と原文保持を検証するケース、20,001文字超の説明と241文字超のタイトルが取込（`applicationSchema.parse`済み＝保存検証と同一）を通るケースを追加。
- `packages/model/src/system-content.test.ts`: 旧上限20,001を拒否していた期待を削除し、20,001文字・241文字の受理と2,000,001文字の拒否へ更新。

## 試験（対象コミット `b7a2e3c`。初回区切りは `6672f77`）

単体（全緑、リポジトリルートPowerShell）:

```powershell
.\node_modules\.bin\tsc.cmd --noEmit                       # エラー0
.\node_modules\.bin\vp.cmd check                            # 0 errors / 1 warning（既存のScriptLauncher.tsxの未使用import。本件外）
.\node_modules\.bin\vp.cmd test run --maxWorkers=1 --testTimeout=30000
# Test Files 40 passed / Tests 331 passed（うち本件追加: model 7 + legacy-import 4）
```

ブラウザ（msedge、ステージWeb+サーバーを4318で再構成、データ先 `.scratch/m02-system-content-e2e`。実施後に4318のリスナーは残っていないことを確認済み）:

```powershell
.\node_modules\.bin\vp.cmd build --outDir ../../.scratch/issues-build/web   # 成功
.\node_modules\.bin\vp.cmd pack --out-dir .scratch/issues-build/server      # 成功
$env:XTEA_BROWSER_CHANNEL = 'msedge'
.\node_modules\.bin\playwright.cmd test --config .scratch/issues-playwright.config.ts tests/e2e/modeler-system-content.spec.ts   # 3 passed
.\node_modules\.bin\playwright.cmd test --config .scratch/issues-playwright.config.ts                                           # 53 passed（既存50含む回帰）
```

RV-01の旧実装再現（ゲート無しの `6672f77` の Modeler.tsx だけを使い捨てワークツリーで再現する。現行ツリーは汚さない）:

```powershell
# 1) 使い捨てワークツリーに固定済みSHA 6672f77 を展開（node_modulesは追跡されないためリンクする）
git worktree add ..\m02-rv01-oldui 6672f77
New-Item -ItemType Junction -Path ..\m02-rv01-oldui\node_modules -Target (Resolve-Path .\node_modules).Path
# 2) 旧UIでステージのwebだけを作り直す（outDirは既存ステージ領域の絶対パス）
$stage = (Resolve-Path .\.scratch\issues-build).Path
Push-Location ..\m02-rv01-oldui
..\m02-system-content\node_modules\.bin\vp.cmd build --outDir "$stage\web"
Pop-Location
# 3) 遅延PUTの1件だけを実行（サーバーは既存のステージserverのまま）
$env:XTEA_BROWSER_CHANNEL = 'msedge'
.\node_modules\.bin\playwright.cmd test --config .scratch/issues-playwright.config.ts tests/e2e/modeler-system-content.spec.ts:278
# 旧実装: 1 failed — expect(locator).toBeDisabled() … Received: enabled
# 4) 修正版 b7a2e3c に戻してステージを再作成し、通ることを確認する
git -C ..\m02-rv01-oldui restore --source=b7a2e3c -- apps/web/src/Modeler.tsx
Push-Location ..\m02-rv01-oldui
..\m02-system-content\node_modules\.bin\vp.cmd build --outDir "$stage\web"
Pop-Location
.\node_modules\.bin\playwright.cmd test --config .scratch/issues-playwright.config.ts tests/e2e/modeler-system-content.spec.ts:278   # 1 passed
# 5) 後片付け（戻し済みでもダーティになるため --force が要る。ジャンクションはリンクだけ外す）
Remove-Item ..\m02-rv01-oldui\node_modules
git worktree remove ..\m02-rv01-oldui --force
```

**証拠の位置づけ（RV-04訂正）:** 実装ワーカーは上記に相当する確認を作業ツリー内の一時退戻で実行し、旧実装で `1 failed — toBeDisabled … Received: enabled`、修正版で `3 passed` を観測した。ただし生ログを保存していないため、この旧実装失敗の観測は**実装ワーカーの報告であり、独立に検証された証拠ではない**。独立検証には上記の pinned SHA の手順で再実行し、`--output` 等でログを保存すること。

**試験で覆っていない範囲（RV-05訂正）:**

- 2,000,000ちょうどの受理は未試験。スキーマ単体が覆うのは2,000,001文字の拒否と約20,001文字・241文字の受理のみで、ブラウザ試験が使うのも20,001文字超・241文字超である。2M規模の値のUI往復も未試験。
- 用語の削除操作はUI実装のみで、ブラウザ試験で未カバー。
- 修正前の内部識別（`attributes.ID`由来）で保存された文書の移行処理は実装・試験ともに対象外（本ブランチ外にそうした文書は存在しないが、移行は用意していない）。

E2Eの確認点: 日本語・改行・URL・空行・空欄の保存→再読込一致、SortKeyコード単位順（物理順と不一致の取込も）、URLだけが`href`付きアンカー、`<CURRENT>`/`ftp:`/`file:`は原文＋診断、欠損用語は他の説明を消さない、未知属性（`KeepUnknown`）・`Headder`綴り・`#EOL#`付きsourceTreeの保存後維持、明示ID重複用語の片側だけの編集、20,001文字超説明・241文字超タイトルの保存→再読込、同じrevisionの2回目PUTが409で内容不変、保存中に入口（開くボタン）の編集試みがブロックされ承認済み値だけが残ること、設計専用モデルで`実行に適用`無効かつ`activeRevision: null`。

## 残件（M02行の残り）

- 部門一覧・業務タイプ一覧・テーブルタイプ一覧・データタイプ一覧・機能タイプ一覧（`System/Department`等の編集UI）。取込投影は既存（attributes/sourceTree）のまま未編集。
- 保守履歴（`System/MaintenanceLog`）の編集UIと新規履歴の初期設定（原典は版変更時の概要初期化あり）。
- 資料ファイル配信の契約（プロジェクト相対アセットの保存・取得・存在確認）と、`<CURRENT>`/`&ID`/`&NAME`の解決提示。解決できるまでの診断表示は実装済み。
- `System/Terms`の外部参照HTML内容の表示（原典は内容をペイン表示。Webはリンク提示のみ）。

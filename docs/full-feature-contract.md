# X-TEA本体の全機能再現と互換性の完了基準

更新日: 2026-09-19。ユーザーの明示要件。この文書は、従来の部門向け試作を拡張する解釈に優先する。

## 作る対象

X-TEA Modeler・Editor・Driverの本体機能を一通り再現する。UI/UXはWeb向けに作り直し、設計・編集・実行の意味、入出力、制約、計算、データ更新を再現する。SQLiteを使う個人用の起動方式やJavaを不要にする方針を理由に、旧本体の機能を調査対象から除外しない。

CONCEPTWAREは本体に読み込むコンテンツ。本体の対応が揃えば、定義・必要なDB/添付を取り込むことで使用できることを目標にする。新しいサンプルごとに画面やSQLや業務ルールのTypeScriptを追加する方式は要件を満たさない。基本設計のみのモデルはModelerで、実行用定義を含むモデルはEditor/Driverでも扱う。

## 固定実装の禁止

- 本体の挙動を業務名、テーブル/項目/機能ID、特定スクリプトのハッシュ、既知のデータ値で分岐しない。
- 本体が持つのは機能タイプの共通処理、型・参照・式・イベントの評価、汎用の保存/DB/入出力API。アプリ固有の値・構造・ルールは定義や業務DBに持つ。
- Java依存、SQL方言、ファイル形式の違いは、共有の互換層・一般的な変換規則で扱う。サンプルごとに人が手書き移植して「importできた」とは数えない。
- 調査用に個別ルールを解析・比較することはできる。その結果は共通の仕様・テストへ反映し、本体にサンプル専用処理として組み込まない。
- 既存の部門専用コードは置き換え対象。保存済みデータと比較結果を維持して移行するまでの試作であり、最終製品の構成として認めたものではない。

## 棚卸しの根拠と現在の状態

基準は手元の配布版Modeler 1.4.50、Editor/Driver 1.3.36。公開ソースとの版差は既存の[調査記録](migration-plan.md)のとおりであり、差異がある部分は配布版の挙動でも照合する。対象をこれらの版から変更する場合は、差分と追加機能を記録する。

配布版のヘルプを直接読み、[原典索引](xtea-help-source-index.json)を作成した。Modeler 20ページ、Editor/Driver 21ページのHTMLについて、相対パス・ハッシュ・見出し候補の行位置・リンクを保持する。形式仕様PDF等6ファイルは所在とハッシュのみ記録した。

抽出した1,036件は太字などの**見出し候補**であり、機能数ではない。説明中の強調やAPI名、重複する説明も含む。メニュー・属性・API・オプション単位の精査、PDF、ソース、配布版の操作比較は未完了。したがって現時点で「全機能を把握済み」とはしない。

再取得は次のコマンド。原典のディレクトリは変更せず、出力先に絶対パスや接続情報を記録しない。

```powershell
python tools/inventory-xtea-help.py "$env:LOCALAPPDATA\XTeaLab" docs/xtea-help-source-index.json
```

## 共通基盤への置き換え状況

2026-09-19に部門専用の本体コードを撤去し、共通のモデル編集・定義保存・XF100/XF200基本実行へ置き換えた。原本の全58テーブルの移行も照合済み。以下は原典監査の分類表であり、最新の実装と検証範囲は[実装状況](implementation-status.md)を正とする。全機能監査・互換性完了とはしない。

## 機能領域ごとの監査表

以下は原典からの初期分類。細分化前の一覧であり、全機能の確定リストではない。「要精査」は対象外という意味ではなく、原典を読み、個別要件・実装・テストへ分解する必要があるという状態。

| ID | 本体の機能領域 | 配布版の主な根拠（XTeaLab配下） | 現状 |
| --- | --- | --- | --- |
| M01 | プロジェクト、ファイル操作、基本設定、保守履歴 | modeler/help/Index.html、MainMenu.HTML、System.HTML | 原本取り込み・保存の一部のみ。要精査 |
| M02 | アプリケーション/DB構成、テーブル、項目、キー、データ型、データ例、内部/外部利用 | modeler/help/Subsystem.HTML、Table.HTML、TableField.HTML、TableKey.HTML | 定義閲覧の一部のみ。要精査 |
| M03 | 渡辺式ER図、関係、インスタンス、配置、表示と図の操作 | modeler/help/Table.HTML | 横長のモデル図・基本編集を実装。記法/全操作は要精査 |
| M04 | 業務フロー、職種・担当業務、手順、利用機能、スライド | modeler/help/SubjectArea.HTML、Role.HTML | 未実装、要精査 |
| M05 | 機能モデル、機能間参照、フォーム/Web/帳票/テーブル入出力の定義 | modeler/help/Function.HTML、FunctionIO.HTML | 閲覧の一部のみ。要精査 |
| M06 | 検索・編集補助、要素間の追跡、マトリックス、各種一覧 | modeler/help/MainMenu.HTML、AddList.HTML、Table.HTML | 閲覧・検索の一部のみ。要精査 |
| M07 | モデル/SQLのインポート、設計書・DDL等の出力 | modeler/help/ImportXead.HTML、ImportSQL.HTML、MainMenu.HTML | 旧XML閲覧取り込みの一部のみ。要精査 |
| M08 | 業務マニュアルのブラウザ公開 | modeler/help/Index.html、modeler/manualServer/README.txt | 未実装、同梱機能として要精査 |
| E01 | 実行定義のファイル操作、xead/xeaf取り込み、追加/置換/マージ | driver/help/Index.html、MainMenu.HTML | 原本取り込み・閲覧の一部のみ。要精査 |
| E02 | テーブル、項目・型・キー・参照・仮想項目・スクリプトの定義編集 | driver/help/Table.HTML | 閲覧の一部のみ。要精査 |
| E03 | 機能・メニュー・サブシステムの定義編集、レイアウト確認、呼出関係 | driver/help/FunctionList.HTML、Function*.HTML、Menu.HTML、Subsystem.HTML | 部門一覧の表示設定試作のみ。要精査 |
| E04 | 走査/置換、しおり、関連性検査、DB接続・モジュール作成・SQLコンソール・データ保守 | driver/help/MainMenu.HTML、Table.HTML | 未実装、要精査 |
| E05 | システム設定、主/副DB、ログイン、共通関数、起動方法 | driver/help/System.HTML、Index.html、driver/Readme.txt | LoginScript・共有関数と実行セッションを部分実装。利用者認証、終了処理等は未完了。session-runtime.md参照 |
| D000 | XF000の処理起動・スクリプト実行 | driver/help/Function000.HTML | 汎用実行は未実装 |
| D100 | XF100の一覧表示・検索・選択・呼出 | driver/help/Function100.HTML | 汎用基本処理を実装。全オプション・互換性検証は未完了 |
| D110 | XF110の一覧更新 | driver/help/Function110.HTML | 汎用実行は未実装 |
| D200 | XF200の単票表示・追加・更新・削除 | driver/help/Function200.HTML | 汎用基本処理を実装。全オプション・互換性検証は未完了 |
| D290 | XF290の単票帳票 | driver/help/Function290.HTML | 汎用実行は未実装 |
| D300 | XF300の見出し・明細表示 | driver/help/Function300.HTML | 見出しキー選択、複数タブ、親キーによる検索、明細機能呼出を共通実装。全互換は未完了。詳細はheader-detail-runtime.md |
| D310 | XF310の見出し・明細更新 | driver/help/Function310.HTML | 1明細テーブルの一括保存、更新前/後ルール、全取消、明細集合の競合を実装。採番・選択支援等は未完了 |
| D390 | XF390の見出し・明細帳票 | driver/help/Function390.HTML | 汎用実行は未実装 |
| D01 | 各機能タイプの属性・オプション・イベント順・引数/戻り値・連続呼出 | driver/help/Function*.HTML、Instance.HTML | 要精査。タイプ名への対応だけでは完了にしない |
| D02 | TableOperator、TableEvaluator、トランザクション、検証・導出・競合 | driver/help/Instance.HTML、Table.HTML | 共通CRUD・競合・一部ルールを実装。全APIは未完了 |
| D03 | session/instance/フィールドAPI、採番・区分値・日付・ダイアログ・進捗・状態 | driver/help/Session.HTML、Instance.HTML | 属性、日付・休日・会計期間、システム変数読取、税額計算を部分実装。API別の範囲と差はsession-runtime.md。採番等は未完了 |
| D04 | ファイル・画像・表計算・帳票・書式・外部呼出などの入出力 | driver/help/Session.HTML、EditCodes.HTML、Function*.HTML | 未実装、要精査 |
| X01 | XML仕様・文字コード・型・旧形式の入出力/マージと出自保持 | modeler/help/XeadFileFormat.pdf、driver/help/XeafFileFormat.pdf、DataTypeTable.pdf、両Index.html | 原本保持の一部のみ。形式全体は未精査 |
| X02 | DB接続/共有/配布、X-TEA Server、Webサービス利用・公開 | driver/help/System.HTML、Server.HTML、WebService.HTML | 未実装、周辺/同梱機能も一覧に残して要精査 |
| X03 | 日本語・数値精度・日付・添付の保持、保存・復元・設定・OS間の利用 | 両Readme.txt、両Index.html、型仕様、実際の入出力 | Windowsの土台のみ。全体・Macは未検証 |

外部DBやサーバー連携など、現在のローカルSQLite構成と差がある機能も一覧から落とさない。元の機能と利用上の意味を確定し、共通アダプターやWebでの対応方法を設計する。差が解決していなければ未完了として残す。難しいことを理由とした無断の機能削減はしない。

## 個別機能の記録方法

領域ごとの精査で、個別機能ID、原典の版/位置、入力・設定、期待する表示/出力/DB変更、異常時の結果、依存機能、実装先、検証ケースと結果、未解決の差を記録する。

状態は「未調査→仕様確認済み→実装済み→互換性検証済み」を区別する。未知の設定、未対応のAPI、未検証の組み合わせを原典保持だけで完了扱いにしない。ソースとヘルプで差が出た項目も独立した未解決事項として記録する。

## 完了の判断

1. 原典のメニュー・定義項目・属性・API・イベント・出力・周辺機能を個別要件へ対応付け、未調査を残さない。
2. 各要件の実装と検証結果があり、正常系だけでなく、制約・失敗・取消・競合・復旧で元と同じ業務結果になる。
3. 旧形式からのインポートとWebでの新規作成が同じ本体を使う。複数の異なるモデルと、ID/構造を変えた定義を読み込み、本体コードの変更・再ビルドなしに使える。
4. CONCEPTWARE等の実際のコンテンツで、定義・データ・ルール・出力を照合する。サンプルに現れない本体機能は個別の定義/データで検証する。
5. Windows/Macの利用、保存形式の更新、バックアップ・復元まで確認する。未対応・未検証・未解決の差が残る間は全機能再現完了としない。

異なる2アプリが動く検証は、汎用性を確かめる途中の関門にすぎない。全8種類の機能タイプへの対応も、他の編集機能や共通APIを含む全機能再現の代わりにはならない。

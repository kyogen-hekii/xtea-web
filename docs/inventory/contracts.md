# 画面型を横断する仕様と検証

以下は原典から整理した検証の分母。受入条件の詳細化に使い、オプション文字列を保存できるだけで対応済みにしない。属性名の全索引は [details.md](details.md)、原典位置は [manual-coverage.json](manual-coverage.json) にある。

## メニューと設計操作

| 対象 | 棚卸しした操作群 | 台帳 |
| --- | --- | --- |
| Modelerファイル | 新規・開く・保存・別名保存、xead/xeaf/SQL取込、用紙・印刷 | M01/M34/M36/M37 |
| Modeler編集 | ノード追加・複写・貼付・削除・並替・一覧追加、ノード単位の取消/復帰、全文走査置換、しおり、外部資料 | M02/M07〜M09/M15〜M17 |
| Modelerツール | データ型一括変更、DDL、各一覧CSV、5種の関連マトリックス、表/機能の設計書Excel | M04/M32〜M36 |
| Modeler図と参照 | 関係意味と型検査、配置/端点/幅/複数移動、例データ/スライド、使途の追跡、外部同期 | M10〜M14/M38 |
| Modeler業務設計 | フロー境界・プロセス・保管場所・矢印、職種・業務・手順、機能の呼出、4種の入出力、業務マニュアル | M18〜M31/M39 |
| Editorファイル | 新規・開く・保存、選択インポート、Modeler変換、関連Modelerを開く | E01〜E03/E22 |
| Editor編集/ツール | 定義編集・複写・取消・検索置換・項目検索・しおり・使途、DB接続/モジュール検査、SQLコンソール、未使用/壊れた呼出検査 | E04〜E18 |
| Editor保守 | データ閲覧・編集・登録・削除・ソート・再採番・圧縮・TSV/Excel、操作ログ | E19〜E21 |
| Driver共通 | メニュー表示/権限/ヘルプ/歓迎ページ、先読み、機能直接起動、戻る/終了、パスワード変更/回復 | E05/E22/S12/S13/P09 |

根拠: 両MainMenu、Modelerの各ノードヘルプ、Driver Menu/System/Table。旧ショートカットや画面配置はWebに適した操作へ置換できるが、保存・取消・出力などの能力をなくさない。

## 定義オプションを検証する組合せ

| 契約 | 対象 | 検証する内容 |
| --- | --- | --- |
| TypeOptionsと物理型 | E06/E07/S03 | VIRTUAL、文字種、負数、ゼロ/時刻編集、区分(KUBUN)・VALUES・BOOLEAN、AUTO_NUMBER、画像・URL・郵便番号、BYTEAとタイプ項目、NULL、桁・小数。原版のBLOB読取除外とBYTEA入力を区別 |
| FieldOptionsと配置 | E12/R14/R31 | CAPTION/NO_CAPTION、CAPTION_WIDTH、WIDTH、ROWS、HORIZONTAL/VERTICAL、HIDDEN、ALIGNMENT、COMMENT、書式。表示されないキーも引数契約から失わない |
| 検索 | R25/R26 | EQ/SCAN/GENERIC/LE/LT/GE/GT/REFLECT、連続する同一条件のORと異なる条件のAND、IGNORE_IF_ZERO、VALUE、USER_ATTRIBUTE、SESSION_ATTRIBUTE、NON_EDITABLE、HIDDEN |
| 入力候補 | R27/R28 | PROMPT_LIST0/1/2の前方一致・省略可・強制選択。PROMPT_CALLとTO_PUT/TO_PUT_TO/TO_GET/TO_GET_TO、動的prompter、NULL・取消・未知項目・キー保護 |
| 機能型固有 | R01〜R24 | InitialListing/InitialReadCount/ProcessRowIfOnlyOne、処理キー、追加パラメータ、連続追加、BatchField、AddRowList、構成ツリー、明細タブ、印刷ブロックなど。全属性名はPDF索引を参照 |
| 機能キー | R08/R18/R21/R31 | EXIT/ADD/OUTPUT/CALL/RETURN_ROWS/NULL、PREV/NEXT/UPDATE、COPY/EDIT/DELETE、HEADER、ADD_SELECTED/ADD_BLANK等を型別に割当てる。無効な組合せを診断 |
| 予約引数 | R30/R31 | キー/データソース名、INITIAL_MESSAGE、INSTANCE_MODE、DISABLED_BUTTON_LIST、DISABLED_TAB_LIST、FOCUS_TAB、RETURN_TO等。型ごとの有効範囲を配布版で確定 |
| 戻り値 | R06/R07/R30 | RETURN_CODE/RETURN_MESSAGE/FILE_NAME、KEYS/COLUMNS、複数行、取消、値が存在しない場合。Map API、数値/文字/NULLと返すタイミング |
| SQL条件 | S06〜S09/S30 | 固定条件、参照条件、引数束縛、SQL方言、仮想項目・結合先項目の読取後評価、並替/件数/ページ送り |

根拠: Driver Table/Function*.HTML/Instance.HTML、XeafFileFormat.pdf注記、公開XF*ソース。候補索引内の大文字文字列を、そのままこの一覧の確定オプションとして扱わない。

## イベントと取引

テーブル操作の前後はBR/AR（読取）、BC/AC（追加）、BU/AU（更新）、BD/AD（削除）。EventRには結合全体の前後、個別別名の前後、明細の処理後がある。すべての組合せが全画面型で有効とは限らない。Hold、実行順、同名スクリプト、参照順、仮想値、oldValueを同時に確認する。

XF110とXF310は、行を表示できるだけでは対応にならない。選択/編集/検査のみ/保存、行別の結合・必須検査、見出し集計、削除行、バッチ生成、後続機能を含む処理順を比較する。検査のみで永続変更が発生したら不合格。

| 検証系列 | 正常系 | 必須の失敗・取消系 |
| --- | --- | --- |
| 単票 | 追加/複写/編集/削除、参照値と導出値 | 必須・重複・桁・参照欠落・競合・ルール例外でデータ不変 |
| 一覧更新 | 選択→検査→全行保存、グループ別バッチ | 後半の1行エラーで前半を残さない、PREVと取消で保存しない |
| 見出し明細 | 見出し・追加/更新/削除行を同時保存、集計 | 明細集合の競合、親不一致、削除拒否、途中例外で全取消 |
| 呼出 | A→B→C、引数交換、子を閉じて親を再開 | 子の取消・例外・戻りコード、親の入力維持、二重送信 |
| API更新 | TableOperatorとEvaluatorを親取引内で実行 | 生SQL失敗、checkOnly、explicit commit/rollbackの境界 |
| セッション | 開始/正常終了、共有関数、利用者属性 | 異常終了、ログイン禁止、別タブ/別プロジェクトとの分離 |

根拠: Table.HTML、Function000/110/310.HTML内の処理アルゴリズム、Instance.HTML。現在は一部のイベント・原子的CRUDを実装済み。呼出を跨ぐ全取引契約は未実装。

## APIの受入

APIは名前だけ合わせず、引数数・オーバーロード、型変換、戻り値のオブジェクト、状態の寿命、副作用、例外まで合わせる。

| API群 | 必要な比較 | 台帳 |
| --- | --- | --- |
| field / column | value・oldValue・valueChanged・色・有効/編集可・候補・prompter・error/warning、getter/setter | S03/S04 |
| instance | フィールド取得、variant、コード実行、呼出、parmMap/returnMap、cancel、commit/rollback、ログ/状態 | S05/S09/R29/R30/S25 |
| TableOperator | 2種コンストラクタ、キー2/4引数、値・SQL・射影・distinct・order、execute、next/previous/reset、件数 | S06/S07 |
| TableEvaluator | 値/キー、select/next、insert/update/delete(checkOnly)、フィールド取得・clear・表名 | S08 |
| session | 利用者/属性/メタデータ、制御表、採番、税・通貨、休日/会計期間、ファイル、外部呼出、ダイアログ、進捗、HTTP/XML/JSON | S10〜S29 |
| 補助オブジェクト | Excel/Textの行・シート・セル、InputDialogFieldの入力型・候補・プロンプト、HttpRequestのヘッダ/パラメータ/execute | S20〜S24/S27 |

Session.HTML以外のSystem.HTMLに現れる `getStatus` / `setUserAttribute` なども対象。details.jsonのヘルプAPI見出し197件だけをAPIの総数とはしない。公開インターフェイスと他ページ本文を併せて、U03/U06で追加・版差を解消する。

## 入出力とモデルの往復

設計の可視ID（SortKey/alias）と内部IDを区別する。選択インポートは、テーブル・項目・キー・関係・職務・フロー・機能・入出力ごとの照合規則を使い、宛先独自の追加要素を消さない。参照先がない場合の警告・除外・取消を、種類別に照合する。

単票帳票の句はText/DataSource/DataSourceImage/Line/Rect/SystemVariant/Date/DateTime/Image/Barcode等。見出し明細帳票では複数ブロック・集計・ページ境界・旧単一明細形式も検証する。日付16様式、数値6様式、バーコード6種を独立したデータセットにする。印刷画像の比較だけでなく、抽出文字・数値とDBに副作用がないことも確認する。

最終受入では、サンプルに存在しない機能の小さな専用定義、IDと構造を変えた自作定義、複数の実コンテンツを使う。定義・業務データ・添付・出力をWindowsからMacへ移して復元する。サンプルの初期表示件数は、この受入の代用にしない。

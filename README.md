# X-TEA Web

個人用の業務システム設計・実行ツールとして、X-TEA Modeler・Editor・Driverの機能と既存資産をWebへ移す。WindowsとMacで利用し、日常利用からJavaへの依存をなくす。UI・UXは新たに設計する。

作る対象はModeler・Editor・Driver相当の汎用本体。CONCEPTWAREや自作アプリは、その本体に読み込む定義・データです。サンプル専用の画面・API・SQL・スクリプト指紋による判定は撤去しました。現在は共通の設計・保存・基本実行を実装しています。**全機能互換はまだ未完成**です。

[全機能の棚卸し・残件](docs/inventory/README.md)、[実装順序](docs/inventory/roadmap.md)、[実装状況](docs/implementation-status.md)、[全機能再現基準](docs/full-feature-contract.md)を参照。

次の継続ゴールは[M1：設計・実行・出力・復元を一巡できる段階](docs/milestones/m1-midpoint.md)。50%弱を狙う範囲と36の受入条件を定め、[進捗台帳](docs/milestones/progress.json)で追跡します。

2026-09-20の停止時点の[作業引継ぎ](docs/handoff/README.md)に、進め方・検証済みの版・未コミット変更・残件・再開手順をまとめています。途中変更の復元用パッチも同梱しています。

## 今できること

- 空のプロジェクトからテーブル、項目、主キー、参照関係を設計
- 横長のテーブル・キー・関連線によるモデル図、移動・検索・配置保存。旧モデルのアプリケーション別配置を取り込み
- 共通定義から一覧・単票・見出し明細画面を作成。表示項目・明細タブ・キー対応・順序・検索条件・メニュー登録・ルールを編集
- 設計の版管理、保存と実行への適用の分離、差分確認と適用前のSQLiteバックアップ
- 任意のテーブルID・項目・複合主キーによる基本CRUD、参照選択、競合検知、更新履歴
- 定義されたXF100検索機能をプロンプトとして呼び出し、検索引数と複数項目の返却値を交換。単票・検索条件・一括編集から共通に利用
- 見出しと明細の一括編集・行追加/削除・原子的な保存。途中の失敗は全取消、競合時は入力を保持
- 条件の初期値、AND/OR検索、仮想項目・結合先での検索と並べ替え、計算後の件数・ページ送り、小数の精度を保った比較
- 固定検索条件の編集と適用。見出し・明細それぞれの条件、セッション属性、NULL/範囲/集合の判定、条件外レコードへの直接更新の拒否
- 隔離したJavaScript環境による一部イベント・TableOperatorのCount/Select/Insert/Update/Delete、列指定・重複除去・比較条件・複数ソート。更新は呼出元の取引に参加し、監査履歴と競合検知も反映
- XF000の起動、子XF000への引数/戻り値、XF100の検索・行選択、選択肢・入力ダイアログ。入力待ちから同じスクリプトの続きを再開し、明示的な確定・取消、ブラウザー再読み込みからの復帰に対応。[対応範囲](docs/execution-runtime.md)
- XF000/保持するXF200から子一覧を開く3段呼出、RETURN_TOの型別伝播・MENU復帰、定義したNULLボタンによる空値返信。[対応範囲と残件](docs/return-routing-runtime.md)
- 原本のログインスクリプト実行、セッション属性による検索初期値、日付・休日・年度、システム変数の読取と日付/区分別の税額計算。ブラウザー/プロジェクト間で状態を分離
- `.xead` / `.xeaf` の原本保持・閲覧・共通形式への変換、Web定義JSONの入出力
- 定義に含まれる任意のDerbyテーブルを型付きJSONへ取り出し、SQLiteへ取り込み・全値照合
- 原本受注生産の58テーブル・744件を移行検証。これは全203機能の動作保証ではありません

明細の全オプション・採番・帳票・業務フロー・全イベント/API互換・旧形式への編集結果の書き戻し・復元UI・Mac配布等は残作業です。検証範囲と未対応事項は[実装状況](docs/implementation-status.md)に記録しています。

[対話処理の動作例](examples/README.md)をインポートすると、検索で対象を選び、数量を入力し、2つのテーブルをまとめて更新する流れを試せます。動作はJSONの定義とスクリプトで指定します。

## 起動

開発時はNode.js 24.19.0以上の24系とnpmが必要。Windowsで24.19.0を検証済み。既存のmise等で管理してよい。Java、DBサーバー、グローバル版Vite+の追加インストールは不要。

プロジェクト直下で実行する。PowerShellでnpmの実行ポリシーに阻まれる場合は `npm` を `npm.cmd` と読み替える。

```sh
npm ci
npm run dev
```

開発画面: <http://127.0.0.1:5173>。画面の変更はHMR、APIの変更はwatchで反映。停止は起動したターミナルでCtrl+C。

ビルドしたアプリの起動:

```sh
npm run build
npm start
```

利用画面: <http://127.0.0.1:4317>。Honoが画面とAPIを同じ接続先で配信する。サーバーは127.0.0.1だけで待ち受ける。ポート使用中の場合は理由を表示して終了する。

### 所有者のローカル設定（開発中）

所有者の認証情報はサーバーのPC上のコマンドでのみ作成・再設定します。先に `npm run build` を実行し、**サーバーと同じ** `XTEA_DATA_DIR` を指定して次を実行します。

```sh
node dist/server/index.mjs owner setup
# パスワードを失った場合:
node dist/server/index.mjs owner recover
```

作成時は所有者ID、パスワードと確認用パスワード、再設定時は新パスワードと確認用パスワードを入力します。端末上には入力内容を表示しません。パスワードをコマンド引数や環境変数に含めないでください。開発時は `npx tsx apps/server/src/index.ts owner setup`（再設定は `owner recover`）も利用できます。

認証情報はプロジェクトDBとは別の保存ルート内 `.xtea-auth.sqlite3` に格納され、再設定はプロジェクトや業務データを変更しません。保存先のアクセス権をサーバーの利用者だけに制限してください。Unixでは新規ファイルを `0600` で作成し、Windowsでは保存先の継承ACLを確認してください。Mac実機での検証は未了です。

画面とプロジェクトAPIは所有者ログインが必要です。セッションは30分の無操作または12時間の経過で失効し、再設定・サーバー再起動後も再ログインが必要です。現在は所有者のみ利用でき、一般ユーザー・メニュー権限と旧パスワードの移行は開発中です。サーバーは引き続きこのPCのループバックにのみ接続します。

所有者は各プロジェクトで利用者情報とパスワードを管理できます。利用者は所有者ログイン画面から「利用者としてログイン」を選び、共有されたプロジェクトID（プロジェクトURL内のID）と認証情報を入力できます。現段階では利用者はログインとパスワード変更のみ可能で、実行機能・業務データ・所有者操作にはアクセスできません。利用者による変更および所有者による再設定では、新しいパスワードに5文字以上が必要です。既存の短いパスワードでもログインし、変更できます。旧形式のログイン制御テーブルを指定した場合、利用者IDは定義された長さの半角英数字が必要です。制御テーブルが不完全な場合は利用者のログインを拒否します（所有者ログインは対象外）。旧定義の `IDUSER` の `Size` が不正な場合は、モデル設計で正しい長さを入力するか現在値を確認して確定し、保存して実行に適用してください。取込元の原本は変更されません。制御を指定しない場合は所有者が設定した有効期間を使います。利用者の認証情報は保存ルート内の `.xtea-project-users.sqlite3` にあり、プロジェクトのバックアップには含まれません。復元先が新しいプロジェクトになる場合は利用者の再設定が必要です。保存ルートの権限を制限し、サーバーを停止してから安全な場所に別途バックアップしてください。

APIの読取でもログインスクリプトや採番が実行されるため、GETを含めて同一オリジンを確認します。ブラウザー以外のAPIクライアントは、所有者セッションに加え、接続先と完全一致する `Origin` または `X-Xtea-Request: 1` を読取に付けてください。更新は完全一致する `Origin` が必要です。別ポートを含む同一サイト・クロスサイトのブラウザー要求は拒否します。このヘッダーは認証の代わりではありません。

### 開発時だけログインを省略

このPCでの開発・動作確認に限り、明示的に次を実行するとログイン画面を省略できます。何も指定しない通常の `npm run dev` / `npm start` では無効です。

```sh
npm run dev:nologin
# ビルド済みアプリの場合:
node dist/server/index.mjs --dev-skip-login
```

環境変数 `XTEA_DEV_SKIP_LOGIN=1` でも有効になります。ループバック接続専用で、起動時に警告し、画面に開発モードの表示が残ります。同一オリジンの検査は継続しますが、所有者の認証情報は読み書きせず、このPCの他のプロセスも所有者として操作できます。このモードは保存先を隔離しないため、必要に応じて `XTEA_DATA_DIR` を開発用ディレクトリに指定し、共有・本番環境では使わないでください。通常モードとこのモードを切り替えてサーバーを再起動したときは、開いているブラウザーのページを再読み込みしてください（開発モードの表示とログアウト表示が更新されます）。

「新規プロジェクト」→「モデルを設計」でテーブルと項目を追加し、「画面・ルールを設計」で一覧・入力画面を作成します。「実行に適用」でバックアップとDB反映の内容を確認すると、「アプリを実行」から使えます。編集を保存するだけでは、稼働中の定義は変更されません。

旧版の定義は「旧X-TEAを取り込む」から選びます。`.xead`と`.xeaf`を各1ファイル・5MiBまで選択でき、片方だけでも利用できます。「編集中の定義」で設計モデルと実行定義を切り替えます。[取り込み仕様](docs/legacy-import.md)も参照してください。

旧DBのデータは「移行データ」から型付きJSONを選び、その後、実行定義を保存して適用します。[取り出し手順](docs/legacy-data.md)を参照。Javaが必要なのはDerbyの一度限りの取り出し・比較検証で、通常のWeb利用には不要です。

## 保存先

- Windows: `%LOCALAPPDATA%/XTeaWeb/projects`
- Mac: `~/Library/Application Support/XTeaWeb/projects`（実機未検証）
- Linux: `$XDG_DATA_HOME/xtea-web/projects`、未指定時は `~/.local/share/xtea-web/projects`

各プロジェクトに `project.json`、旧形式互換用の `definition.json`、`data.sqlite3` を保存する。共通定義の履歴・適用版・データはSQLite内に保存し、適用前のDBは `backups/` に保存する。アプリのソースやブラウザの保存領域から独立している。ブラウザを閉じてもサーバーは停止しない。

`XTEA_DATA_DIR` で保存ルート、`XTEA_PORT` でAPI/本番配信ポートを変更できる。開発画面のポートは5173。

```powershell
$env:XTEA_DATA_DIR = "$PWD/.data/projects"
$env:XTEA_PORT = "4320"
npm.cmd run dev
```

## 検証

```sh
npm run check
npm test
npm run build
npm exec playwright install chromium
npm run test:e2e
```

`check` はTypeScript strict・Vite+のlint/format、`test` はVitestによる保存/API/起動の検証。E2Eはビルド済みアプリを4318で起動し、Playwright起動ごとに `.scratch/e2e-runs/` 内へ新しい空の保存先を作る。`XTEA_E2E_DATA_DIR` を明示した場合のみその使い捨てディレクトリを使うため、実データを指定しない。旧 `.scratch/e2e-projects` は自動削除せず、必要なら手動で退避する。詳細は [gateの説明](docs/gate.md#browser-data-roots) を参照。

Windowsのインストール済みEdgeを使う場合はChromiumの追加導入を省き、以下でE2Eを実行できる。

```powershell
$env:XTEA_BROWSER_CHANNEL = "msedge"
npm.cmd run test:e2e
```

## 構成・計画

- `apps/web`: Reactの画面
- `apps/server`: Hono API、ローカル起動・静的配信
- `packages/model`: 共通型とZod検証、定義形式
- `packages/legacy-import`: XML解析、出自、未変換設定、閲覧用モデル
- `packages/storage`: プロジェクトの保存、SQLite、更新制約
- [完成像・現在地・これからの成果物](docs/product-roadmap.md)
- [実装計画・着手順・完了条件](docs/implementation-plan.md)
- [現在の実装状況と残作業](docs/implementation-status.md)
- [技術選定とアプリ構成](docs/architecture.md)
- [移行順序と完了の確認方法](docs/migration-plan.md)
- [受注生産サンプルの棚卸し](docs/sample-inventory.json)
- [ADR 0001: 業務データにSQLiteを採用](docs/adr/0001-sqlite-for-local-business-data.md)
- [ADR 0002: 初期実装のSQLite接続](docs/adr/0002-node-sqlite-for-initial-runtime.md)
- [ADR 0003: 本体と読み込むアプリ定義の分離](docs/adr/0003-platform-and-application-definitions.md)

モデル図の編集にはReact Flowを使用する。Nodeを同梱した配布パッケージとMac実機の検証は未実施。

旧版の調査環境は、このWindowsの `C:\Users\me\AppData\Local\XTeaLab` にある。Web版の保存先とは別であり、既存データや設定は変更しない。

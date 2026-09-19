# X-TEA Web

個人用の業務システム設計・実行ツールとして、X-TEA Modeler・Editor・Driverの機能と既存資産をWebへ移す。WindowsとMacで利用し、日常利用からJavaへの依存をなくす。UI・UXは新たに設計する。

作る対象はModeler・Editor・Driver相当の汎用本体。CONCEPTWAREや自作アプリの定義・DBを読み込み、設計・編集・実行できることを目指す。現在はReact・TypeScript・Vite+・Hono・SQLiteの土台と、旧定義の閲覧、**部門専用の実行・表示編集の試作**まで。汎用本体への置き換え方針は[ADR 0003](docs/adr/0003-platform-and-application-definitions.md)、実装済みの範囲は[実装状況](docs/implementation-status.md)を参照。

**本体の全機能再現が必須要件。業務名・テーブル名・機能ID・スクリプト指紋に依存する固定実装は採らない。** [全機能再現基準と原典に基づく機能監査](docs/full-feature-contract.md)を参照。

## 今できること

- プロジェクトの作成・一覧・検索・再読込
- `.xead` / `.xeaf` の取り込み、テーブル・画面・メニュー・スクリプトの閲覧と検索
- 関連定義への移動、原本保存・ダウンロード、未変換設定と対応候補の確認
- 旧DBから部門・従業員関連4テーブルを型付きJSONへ取り出し、SQLiteへ取り込み・照合・検索
- 取り込んだ部門定義から一覧・入力項目を作成し、追加・更新・複製・削除、管理者の検索選択、関連履歴の参照
- 原本の削除制約、更新カウンター、複数タブの競合検出、変更履歴
- 一覧の画面名・列の見出し・表示/非表示・順序・初期ソートを変更し、実データでプレビューして保存
- 自作の部門サンプルの作成、部門の検索・追加・編集・削除
- 必須・文字数・重複コードの検証、上位部門の参照と循環チェック、更新競合の検出
- 部門のデータ定義を閲覧
- 定義JSONとSQLiteへの保存。終了・起動後もデータを維持

実行対応は受注生産の部門一覧・編集（AF010/AF012）。従業員・所属・階層は参照のみ。空のプロジェクトからの任意業務作成、テーブル構造の編集、旧DB全体の移行、帳票、バックアップ/復元UIは未実装。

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

ホームの「サンプルを試す」→「部門を追加」から操作できる。「データ定義を見る」で項目と制約を確認する。サンプルを試すたびに、独立したプロジェクトを作成する。

旧版の定義は「旧X-TEAを取り込む」から選ぶ。`.xead`と`.xeaf`を各1ファイル・5MiBまで選択でき、片方だけでも利用できる。[取り込みの使い方と対応範囲](docs/legacy-import.md)を参照。

旧DBのデータはプロジェクト内「移行データ」から移行用JSONを選ぶ。取り込み後は「業務を使う」で部門管理、「画面をつくる」で一覧の表示設定を編集する。[部門管理の使い方と対応範囲](docs/department-runtime.md)、[データの取り出し・移行手順](docs/legacy-data.md)を参照。Javaが必要なのはDerbyの取り出し・比較検証だけで、Webの通常利用には不要。

## 保存先

- Windows: `%LOCALAPPDATA%/XTeaWeb/projects`
- Mac: `~/Library/Application Support/XTeaWeb/projects`（実機未検証）
- Linux: `$XDG_DATA_HOME/xtea-web/projects`、未指定時は `~/.local/share/xtea-web/projects`

各プロジェクトに `project.json`、`definition.json`、`data.sqlite3` を保存する。アプリのソースやブラウザの保存領域から独立している。ブラウザを閉じてもサーバーは停止しない。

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

`check` はTypeScript strict・Vite+のlint/format、`test` はVitestによる保存/API/起動の検証。E2Eはビルド済みアプリを4318で起動し、`.scratch/e2e-projects` を使う。普段の保存データには触れない。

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

React Flowは図の編集を実装する段階で追加する。Nodeを同梱した配布パッケージとMac実機の検証は未実施。

旧版の調査環境は、このWindowsの `C:\Users\me\AppData\Local\XTeaLab` にある。Web版の保存先とは別であり、既存データや設定は変更しない。

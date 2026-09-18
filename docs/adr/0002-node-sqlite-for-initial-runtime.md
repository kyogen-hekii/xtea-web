# ADR 0002: 初期実装のSQLite接続にnode:sqliteを使う

- 日付: 2026-09-18
- 状態: 初期実装で採用。Mac配布の検証は未完了

## 決定

Node.js 24.19.0に同梱される `node:sqlite` をstorageパッケージ内で使用する。別のDBサーバーやSQLiteのインストール、ネイティブ拡張のビルドを不要にする。Node実行環境の同梱配布はP6までに実装する。現時点は既存Nodeでの開発・起動に対応する。

[Node 24.19.0の公式資料](https://github.com/nodejs/node/blob/v24.19.0/doc/api/sqlite.md)ではSQLite APIはStability 1.2（Release candidate）。利用箇所をstorageに閉じ込め、Nodeの更新時に保存・制約・バックアップのテストを通す。Mac実機の確認で問題が出た場合はこの選択を再評価する。

## 接続と更新

- すべての接続で外部キー制約を有効にする。
- 短い処理ごとに開き、必ずfinallyで閉じる。現段階では長時間の接続プールやWALは導入しない。
- 複数のSQLを含む処理は `BEGIN IMMEDIATE` / `COMMIT` / `ROLLBACK` で扱う。
- 値はプレースホルダーに束縛する。テーブル名は初期サンプルの固定値のみ。
- 部門更新・削除では、同じトランザクション内で更新カウンターを確認する。
- DB単体のバックアップは `node:sqlite.backup` を使う。定義・添付を含むプロジェクト全体のバックアップ/復元UIは未実装。

## 保存構造

既定の保存先はWindowsの `%LOCALAPPDATA%/XTeaWeb/projects`、Macの `~/Library/Application Support/XTeaWeb/projects`。開発時は `XTEA_DATA_DIR` で変更できる。

```text
projects/
  <UUID>/
    project.json       プロジェクト情報、formatVersion: 1
    definition.json    定義、formatVersion: 1
    data.sqlite3       業務データ、PRAGMA user_version: 1
```

新規作成は非公開の一時ディレクトリで定義とDBを完成させてからrenameする。作成途中で失敗したディレクトリは一覧へ公開せず、自動削除もしない。既存定義の編集・改版は次工程。

## 検証範囲

Windows x64 / Node 24.19.0 / SQLite 3.53.3で、親子制約、途中失敗時のロールバック、子から親の順での一括削除、接続の再開、更新競合、DBバックアップの整合性を確認した。サーバー終了後のポート解放・再起動もテストする。

これは自作の部門サンプルに対する確認。旧版のテーブル構成、スクリプト、削除判定、金額・数量型、大量データへの適合性はまだ検証していない。同期APIによる待ち時間が問題になる場合、ワーカーへの分離を検討する。

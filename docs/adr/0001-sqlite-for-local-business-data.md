# ADR 0001: 業務データにSQLiteを採用する

- 日付: 2026-09-18
- 状態: 承認済み（ユーザー決定）

## 背景

個人用のX-TEA Web版では、登録・更新・削除、参照整合性、複数テーブルをまとめた更新、WindowsとMac間の持ち運びが必要になる。SQLiteとDuckDBを主DB候補として比較した。

## 決定

業務データにはSQLiteを採用する。設計定義はバージョン付きJSONで保持する。分析専用DBや二種類のDBの同期は導入しない。SQLiteへのアクセスをstorageパッケージへ集約し、接続ごとに外部キー制約を有効にする。

## 判断の根拠

Windows x64、Node.js 24.19.0、DuckDBのNode API 1.5.5-r.5で独立した小さなデータを検証した。通常のCRUD、ロールバック、参照中の親行の削除拒否、ファイル保存・再読込は成功した。一方、子を削除してから同じトランザクションで親を削除する例は外部キーエラーになり、`ON DELETE CASCADE`も非対応だった。

これはDuckDBにトランザクションがないという意味ではなく、旧X-TEAの特定の画面で障害を再現したものでもない。全体移行で必要になる親子更新と参照制約を実装しやすいことを重視し、SQLiteを選んだ。精度が必要な金額・数量は別途型と丸め規則を設計する。

## 結果と範囲

2026-09-18のユーザー指示により、DuckDBの検証コード、依存パッケージ、検証DB、詳細レポート、結果JSONはごみ箱へ移動し、プロジェクトから除去した。このADRだけを意思決定の記録として残す。Macでの配布と実際の業務シナリオの確認は、SQLiteの実装工程で行う。

## 参考

- [DuckDBの外部キーに関する制限](https://duckdb.org/docs/current/sql/statements/create_table#limitations)
- [DuckDBのインデックスに関する制約評価の制限](https://duckdb.org/docs/current/sql/indexes#limitations-of-art-indexes)
- [SQLiteの外部キー](https://www.sqlite.org/foreignkeys.html)
- [SQLiteのバックアップ](https://www.sqlite.org/backup.html)

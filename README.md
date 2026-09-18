# X-TEA Web 再実装

個人用の業務システム設計・実行ツールとして、X-TEA Modeler・Editor・Driverの機能と既存資産をWebへ移す。WindowsとMacで利用し、日常利用からJavaへの依存をなくす。UI・UXは新たに設計する。

React・TypeScript・Vite+・Hono・SQLiteを中心とした技術選定が承認済み。実装計画を作成済みで、Webアプリ本体は未実装。移行対象には定義編集・アプリ実行・業務ルール・帳票まで含める。

- [実装計画・着手順・完了条件](docs/implementation-plan.md)
- [技術選定とアプリ構成](docs/architecture.md)
- [移行順序と完了の確認方法](docs/migration-plan.md)
- [受注生産サンプルの棚卸し](docs/sample-inventory.json)
- [ADR 0001: 業務データにSQLiteを採用](docs/adr/0001-sqlite-for-local-business-data.md)

旧版を動かす調査環境は、このWindowsの `C:\Users\me\AppData\Local\XTeaLab` にある。ここにある既存データや設定は、Web版開発のために上書きしない。

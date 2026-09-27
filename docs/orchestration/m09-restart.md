# M09再開タスク — 実装担当

あなたは実装担当。再委任しない。この依頼は受入準備までの1区切りで終了し、最後に短い結果を返す。

- 作業場所: `C:/Users/me/Documents/obsidian/jobsidilife/09_Captures/hirokaji/worktrees/xtea-web/m09-key-metadata`
- branch: `task/m09-key-metadata`、開始時HEAD: `f1218298d9ca385b84aa16dc9deda0ff2fc44a1f`、BASE: `65113ad`
- main: `C:/Users/me/Documents/obsidian/jobsidilife/09_Captures/hirokaji/workspace/xtea-web`
- 維持する指示: 作業場所のAGENTS.md、`docs/tasks/m09-key-metadata.md`、mainの`docs/review/reports/M09-255b491.md`。

前Sol担当はf121829で過剰なキー保存拒否を修正し、終了コード0・最終結果を保存済み。関連71単体/storage237件、型/check成功という過去の証拠がある。ブラウザ・再レビュー・統合は未実施。実装を最初からやり直さず、残る検証を整える。

目的はキー定義metadataの編集と保持。参照中のキーは構成項目の所属・存在を守る一方、順序だけの変更や不正下書きの修復を過剰拒否しない。過去の全6指摘への対応・回帰保護を維持する。

所有範囲は既存M09差分: Modeler/KeyEditorと専用CSS/helper、modelのキー関連schema、legacy-importのキー投影、application-storeの限定保存guard/索引境界、専用単体・E2E・fixture・docs。E09のScriptEditor/API構文検査、共有実行runtime/U17、main、全体台帳、配信は変更しない。

作業:

1. レビュー指摘とf121829の修正を実コードで照合する。単なるキー順序変更を拒否する古い期待値に戻さない。
2. 型/lint、関連単体を`--maxWorkers=1`で確認する。必要なら自分のworktreeのbuildを行う。失敗の再現・一次調査・修正は自分で行う。
3. この最初の区切りではブラウザ/4318を起動しない。E2Eの実行準備・期待値・fixtureを点検し、実行枠取得後に使う正確なコマンドを返す。原本/4317/他worktreeは触らない。
4. 原版参照はmainの`.scratch/inventory-sources/`の絶対パスを使い、移動前の隣接worktree配置を仮定しない。過去の証拠は再実行と区別する。
5. 必要な修正だけタスクbranchへコミットする。同じ原因への修正2回で進展がなければ試行結果を返して終了する。

最終結果は1500文字程度まで。HEAD、変更範囲、実行コマンド・終了コード・ログの場所、未実行の検証、次に必要な判断を返す。詳細は自分の`.scratch/restart-20260927/`に保存する。自己検証を独立レビュー合格とは呼ばない。

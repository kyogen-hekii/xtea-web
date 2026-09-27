# E09再開タスク — 実装担当

あなたは実装担当。再委任しない。この依頼は受入準備までの1区切りで終了し、最後に短い結果を返す。

- 作業場所: `C:/Users/me/Documents/obsidian/jobsidilife/09_Captures/hirokaji/worktrees/xtea-web/e09-script-syntax`
- branch: `task/e09-script-syntax`、開始時HEAD: `474b84f22bc845d43dae83dd4623b08292f3181a`、BASE: `8d01aa3`
- main: `C:/Users/me/Documents/obsidian/jobsidilife/09_Captures/hirokaji/workspace/xtea-web`
- 維持する指示: 作業場所のAGENTS.md、`docs/tasks/e09-script-syntax.md`、mainの`docs/adr/0006-java8-floating-point-text.md`。

前担当は実装と資料をコミットしたが、最終応答とプロセス終了記録がなく中断した。成功とは扱わない。変更と既存試験を読んで、未確認事項を確認し、具体的な不具合だけ修正する。

目的はEditorスクリプトの非実行構文検査、位置への移動、古い非同期結果の破棄。検査で利用者スクリプトを実行しない。Modeler/M09の領域、共有runtime/数値boxing/U17、main、全体台帳、配信は変更しない。

所有範囲は既存E09差分: `application-script-syntax`、APIの該当route、ScriptEditor/ScriptSyntaxCheck、DefinitionEditor/ApplicationStudioの最小接続、専用単体・E2E・fixture、EditorSyntaxProbe/verify-editor-syntax、専用docs。範囲を越える必要があれば具体的な依存を返す。

作業:

1. git差分・専用issue・実際のテストを確認する。`<details>`の展開を含むE2Eの実操作前提、文字位置、compile-only、保存中・文書差替え時の非同期競合を点検する。
2. 型/lint、関連単体を`--maxWorkers=1`で実行する。必要なら自分のworktreeのbuildを行う。テスト失敗の再現・一次調査・修正は自分で行い、統括へ丸投げしない。
3. この最初の区切りではブラウザ/4318を起動しない。E2E実行枠が必要な段階まで整え、正確なコマンドと対象ケースを返す。原本/4317/他worktreeでは一切実行しない。
4. 原版資料が必要ならmainの`.scratch/inventory-sources/`を絶対パスで読む。移動前の`../xtea-web`相対パスを仮定しない。古い観測結果を新しい実行結果として扱わない。
5. 変更があればタスクbranchにコミットする。同じ原因への修正2回で進展がなければ、再現と試行結果を残して終了する。

最終結果は1500文字程度まで。HEAD、変更範囲、実行コマンド・終了コード・ログの場所、未実行の検証、次に必要な判断を返す。詳細は自分の`.scratch/restart-20260927/`に保存する。自己検証を独立レビュー合格とは呼ばない。

# Orchestrator作業表（2026-09-21）

統括: `openai-codex/gpt-6-astra / xhigh`。session `01a0c469-4211-72a2-a2fe-8152e93534b0`。開始23:41 JST頃。mainと全体台帳は統括のみが更新する。36条件・142項目を維持する。

## 開始確認

- HEAD `b1ff5c645f8f2bcd62eb997e1665add116224fc9`、main worktreeのみ。未コミット分は起動プロンプトとREADMEの案内のみで、`73c75b8`にそのまま保存。
- 既存実装session `01a0bebb-4918-748c-afca-688bd173565d`の最後のモデルは`zai/glm-5.3-flash`、thinking `max`。最終assistantは2026-09-20T17:32:08Zで終了。稼働piの旧対話プロセスは残るが、新しい実装書込み・worker worktreeは観測されない。旧セッションを再開しない。
- グローバル既定値は`zai/glm-5.3`で、旧実装モデルとは異なる。通常担当には`zai/glm-5.3-flash / max`を明示指定する。
- 稼働Web PID 31764、4317は変更しない。原本データや稼働`dist`を検証に使わない。
- ログ基点: `.scratch/orchestrator-20260921/`（main worktree内）。各workerは専用worktreeの`.scratch`へDB/成果物/試験ログを分離。4318のE2E実行枠は統括のみ。

## 作業表

| 担当・task | 段階 | 開始 JST | 最新の進展 | 次の行動 | 障害 |
| --- | --- | --- | --- | --- | --- |
| 統括 / RV-11・記録整合 | 完了 | 23:43 | `494a086`。11回の原文/呼出/返信の照合、台帳142項目・36条件・97issue/3456リンク検査成功 | worker監視・検証・レビュー準備 | なし |
| worker A / R17-keys | 実装（原典調査） | 23:52:01 | キー不足・未存在の再入力と取消の原典を調査 | 共通実行へ接続・試験・コミット | なし |
| worker B / E11-detail-call | 実装（原典調査） | 23:52:10 | 実装済み行呼出契約とEditorを確認 | 設定UI・試験・コミット | なし |

## 依存と変更所有権

- R17-keys（R17/R18、G02.1/G02.2/G02.4）: `packages/storage/src/application-runtime.ts`、`application-execution.ts`、必要なら`packages/model/src/execution.ts`、`apps/web/src/ScriptLauncher.tsx`および専用入力UI。専用単体/E2E・原版比較・task文書。キー入力契約以外の既存行呼出を再実装しない。
- E11-detail-call（E11、G04.1/G04.2）: `apps/web/src/DefinitionEditor.tsx`、専用Editorコンポーネント、モデルの編集補助と専用試験、専用E2E・task文書。既存`DetailFunction`/`ParmType`/`ParmAdditional`の契約を使い、実行基盤・共通実行型を変更しない。
- どちらも`progress.json`、`capabilities.json`、全体引継ぎ、レビュー報告、mainへ書かない。追加ファイルの必要性で所有権が重なる場合は止めて統括へ返す。
- 通常担当が根拠ある修正/検証を同原因で2回失敗、または原典解釈で停止したら、旧担当終了とcheckpointを確認して同じ枠をSol xhighへ移管する。

## 起動記録

両workerのBASEは`494a0866a40f28c5666ff310d81eed9defafe116`。worktreeはリポジトリの兄弟ディレクトリ。各`node_modules`は独立した`npm ci --ignore-scripts --no-audit --no-fund`で準備し、mainへ解決されるworkspaceリンクを共有しない。

| task | branch / worktree | session ID | 実pi PID / supervisor PID | ログ基点からの保存先 |
| --- | --- | --- | --- | --- |
| R17-keys | `task/r17-keys` / `../xtea-web-r17-keys` | `01a0c473-d804-7489-aadd-cc3cc3c17501` | 31012 / 31936 | `r17-keys/` |
| E11-detail-call | `task/e11-detail-call` / `../xtea-web-e11-detail-call` | `01a0c473-fad4-70ae-bcc2-1a83a923a6c2` | 8244 / 24248 | `e11-detail-call/` |

各保存先の`request.md`は受入条件/原典/変更所有権、`launch.json`はBASE・モデル・worktree・PID、`worker.jsonl`は明示セッション、`stdout.log`/`stderr.log`は受信時からの全文。`start.txt`/`end.txt`/`exit-code.txt`で時刻・実終了コードを記録する。終了コード0は実装/レビュー合格を意味しない。最初のlauncher作成はGit Bashの既定パス不在で失敗（pi呼出前）、実インストールパスを確認して起動した。Git Bashログイン初期化の既存`/etc`ファイル警告はlauncherログに保存、workerのstderrとは分離。

記録整合: 整理・実装約5分、整合検証1分未満、独立レビュー0分、待機0分。workerの実装/検証/レビュー/待機時間と固定HEAD・統合SHAは終了時に追記する。レビュー対象worktreeは終了まで固定し、合格後は専用統合worktreeでsquash→検証→通常コミット→mainへff-onlyする。

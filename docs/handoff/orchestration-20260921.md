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
| 統括 / RV-11・記録整合 | 検証 | 23:43 | ADR 0006、11回の呼出と報告原文を照合、9〜11の原文を別ファイルへ復元 | 整合検査・コミット | なし |
| worker A / R17-keys | 割当準備 | 未起動 | キー不足・未存在の再入力と取消を共通実行へ接続 | 最新mainから専用worktreeを作る | なし |
| worker B / E11-detail-call | 割当準備 | 未起動 | 実装済みの明細行呼出契約をEditorから設定できるようにする | Aとファイル所有権を分離して起動 | なし |

## 依存と変更所有権

- R17-keys（R17/R18、G02.1/G02.2/G02.4）: `packages/storage/src/application-runtime.ts`、`application-execution.ts`、必要なら`packages/model/src/execution.ts`、`apps/web/src/ScriptLauncher.tsx`および専用入力UI。専用単体/E2E・原版比較・task文書。キー入力契約以外の既存行呼出を再実装しない。
- E11-detail-call（E11、G04.1/G04.2）: `apps/web/src/DefinitionEditor.tsx`、専用Editorコンポーネント、モデルの編集補助と専用試験、専用E2E・task文書。既存`DetailFunction`/`ParmType`/`ParmAdditional`の契約を使い、実行基盤・共通実行型を変更しない。
- どちらも`progress.json`、`capabilities.json`、全体引継ぎ、レビュー報告、mainへ書かない。追加ファイルの必要性で所有権が重なる場合は止めて統括へ返す。
- 通常担当が根拠ある修正/検証を同原因で2回失敗、または原典解釈で停止したら、旧担当終了とcheckpointを確認して同じ枠をSol xhighへ移管する。

開始/終了・PID・branch・BASE/HEAD・session・ログ、実装/検証/レビュー/待機時間は起動後に追記する。レビュー対象worktreeは終了まで固定し、合格後は専用統合worktreeでsquash→検証→通常コミット→mainへff-onlyする。

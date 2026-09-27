# ORCH-b3cb763 運用再編レビュー

対象: f126281 → b3cb763。独立担当: openai-codex/gpt-6-astra / low。
session: 01a0e1b7-1e56-746e-b028-1d19f7c8f19e。exit 0、正常な終端応答と保存内容を照合済み。
生ログ: worktrees/xtea-web/.orchestration/bootstrap-review/turns/2026-09-27T07-14-26-193Z-591e8c0e-865b-4f85-b693-cc3ceaae0961/（親workspaceと同階層のworktrees）。

## 独立レビュー原文
## 結論
**対象範囲で確定した不具合の指摘なし。**  
BASE `f126281` → HEAD `b3cb763` の運用再編を独立・読取レビューしました。製品機能の合格判定ではありません。

## 確認した範囲
| 対象 | 確認内容 |
|---|---|
| `delegate-pi.mjs`・テスト | 終端回答・agent_end・保存内容・終了コードを照合。toolUseのみ、異常終了、モデル不一致等を成功扱いしない |
| 同上 | UUID/canonical cwdの照合、履歴の追記検査、state-dirを跨ぐcwd/sessionロック、依頼単位のログ・usage集計 |
| `tools/xtea-agents.mjs` | モデル/effortの明示、同一jobのUUID再利用、実装2枠、失敗時の状態記録、pairの両担当終了待ち |
| 現行handoff文書 | Sol統括、GLM実装、Astra読取レビューの責務、長時間待機、旧統括へ戻さない指示、強制終了後の手動回復 |

**提出ログを確認:** 19/19成功、型・format・lint成功（既存warning 1件）。  
**実機保存証拠を確認:** 独立した2つのsessionで、以前のマーカーを再開後に正確に回答。UUID、履歴追記、GLM/max、依頼分usageも整合しています。

## 確認不足・残件
- **RV-01／確認不足（不具合とは未判定）**  
  **位置:** `tools/xtea-agents.mjs` の `run()`／`pair`、提出smoke証拠。  
  **条件:** 実際のwrite担当2件を起動し、ツール実行を経て同じ会話を再開する運用。  
  **影響:** 今回の実機証拠はread・ツール不使用の会話再開であり、実装2並列の一連の本番動作までは証明しません。レビュー後に予定されたE09/M09再開時、各UUID・最終結果・終了コード・保存ログを確認すれば閉じられます。

コード編集・コマンド実行・再委任はしていません。Windows強制終了時の子プロセス残存は、明示された手動回復運用の制約として扱い、今回の不具合には数えていません。

## 追加した実機証拠と受入判断

レビュー後、project launcherから2つのGLM/max write担当を同時に起動。各担当がPowerShellで自身のcwd/branchを確認し、一時ファイルを保存してreadで照合した。別プロセスで同じ各UUIDを再開し、以前のマーカーの回答、一行追記、read照合、正常終了まで確認した。

| 担当 | 同一UUID | 初回/継続 |
| --- | --- | --- |
| E09 | `01a0e1b9-fbf8-70d9-8a6a-9d636551ddba` | 両方result・exit 0、GLM/max |
| M09 | `01a0e1b9-fb79-7634-94d6-2d6de74b29f2` | 両方result・exit 0、GLM/max |

各sessionと依頼別stdout/stderr/resultは `worktrees/xtea-web/.orchestration/delegations/turns/`、検査時のstateはmainの `.scratch/rebuild-20260927/write-resume-evidence.json`。各worktreeの `.scratch/restart-20260927/delegation-preflight.txt` を直接照合し、tracked差分なしも確認した。

2枠占有時の追加拒否は、生存PIDを持つlockを固定した試験で確認済み。実担当の実行中を狙った追加試行は担当終了後になりSol highが入枠したため、拒否の証拠には使わない。この試行も一時ファイルのpreflightだけで、製品の実装修正は行っていない。

RV-01のwrite起動・ツール利用・同じ会話の再開に関する不足を、この実機証拠で解消した。運用基盤を受け入れ、E09/M09本来の実装・機能検証はSol統括へ委任する。製品機能の合格や新たな独立レビュー実施とは扱わない。

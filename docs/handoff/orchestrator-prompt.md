# 対話型 pi の統括skill

リポジトリルートで統括の既定設定（GPT-6 Astra low）を指定してpiを起動します。独立レビューの既定はGPT-6.1 Sol xhighです。

```powershell
pi --model openai-codex/gpt-6-astra --thinking low
```

piの入力欄で `/skill:xtea-orchestrator` を実行します。統括はこの対話中のpiです。別プロセスの統括を起動する `node tools/xtea-agents.mjs coordinator` は使用しません。

作業対象を個別指定しない場合、skillは機能台帳とissue資料から次のreadyな作業を選び、最大2件のbounded batchとして進めます。各batchの完了後はそこで止まります。完了済みの過去run-planは次の起動を妨げません。ユーザーに「次はどのissueか、どこまでか」を聞き返しません。

## 開始時の確認と今回の意思決定

統括skillの正本は [`../../.agents/skills/xtea-orchestrator/SKILL.md`](../../.agents/skills/xtea-orchestrator/SKILL.md)、子担当のセッション・ログ手順は [`../../.agents/skills/delegate-pi/SKILL.md`](../../.agents/skills/delegate-pi/SKILL.md) です。モデル役割・worktree配置・製品要件は [`../../AGENTS.md`](../../AGENTS.md) と現在のユーザー指示に従います。

2026-09-27のE09/M09バッチは17:34 JSTにレビュー指摘修正・検証・結果記録まで終えて停止しました。次issueの実装や製品コードの統合は含まれていません。詳細は[再編・完了記録](orchestration-20260927.md)を参照してください。

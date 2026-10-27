# Terra max 一時試用設定

開始: 2026-10-27、ユーザー指示。終了期限は設けず、ユーザーが戻すまで次の新規セッションへ適用する。

## 役割

| 役割 | 試用中 | 通常設定・復帰先 |
| --- | --- | --- |
| 開発・テスト作成/調査 worker | `openai-codex/gpt-6.1-terra:max` | `openai-codex/gpt-6.1-sol:high` |
| 不具合修正 escalation | `openai-codex/gpt-6.1-terra:max` | `openai-codex/gpt-6.1-sol:xhigh` |
| 独立reviewer | `openai-codex/gpt-6.1-sol:xhigh` | 同じ |
| 新規バッチcoordinator | `openai-codex/gpt-6-astra:low` | 同じ。launcherの`--model`で指定可能 |

最大4 workers、focused/fullの証拠、独立レビュー、Node 24.19.0、main反映条件は従来どおり。既存セッションのmodelは書き換えない。修正作業とは別にfeature batchを自動起動する設定ではない。

モデルが変わるのは実装・テスト作成・失敗調査・修正を行うエージェント。Vitest/Playwrightの実行自体は同じプログラム・並列数であり、テストのCPU/browser時間が同じ比率で短縮する保証はない。本リポジトリでの速度・品質差は未測定。

## ローカルpiでのmax対応

公式[Terraモデル仕様](https://developers.openai.com/api/docs/models/gpt-6.1-terra)は`max`、Responses tool calling、1,050,000 context / 128,000 outputを記載している。[提供案内](https://learn.chatgpt.com/docs/whats-new/october-26-30-2026)はWork/Codexへの提供を記載する。モデルの公式説明は高速・効率的なvisual/computer-use/writingモデルであり、このコードベースでの開発速度の比較結果ではない。

この端末のpi 0.86.0ではcatalog更新後もTerraが一覧に出ず、未知モデルとしての呼出しは成功したが、`max`が`xhigh`へclampされた。wrapperのmismatch検査がこれを失敗として検出した。検査を緩めず、未作成だった`C:/Users/minnie/.pi/agent/models.json`に[model定義](terra-max-models.example.json)を登録した。

- 既存`openai-codex` providerのAPI経路と認証を継承する。定義にはcredential・endpointの上書き・既存モデルの変更を含めない。
- `thinkingLevelMap.max = "max"`を明示し、公式にないminimalは無効にする。
- contextは既存Solのローカル500K枠を維持する運用上の上限。公式モデルの最大contextに拡大しない。output上限128Kも既存Solと同じ。
- costは公式APIの参考単価・272K超のtierを記載した見積用metadata。Codexプランの実請求/creditsの照合値ではない。
- このmodel登録は他プロジェクトの既定モデルを切り替えない。試用役割の選択はこのリポジトリのskill/AGENTSで行う。

実通信probe: session `01a17bb8-55be-7057-bff4-e512dcf555a6`、`openai-codex/gpt-6.1-terra` / effective `max`、exit 0。簡単な定型応答による接続・設定確認で、実装能力や速度のbenchmarkではない。初回clamp失敗も、worktree root `.orchestration/analysis/terra-max-availability-1027*.jsonl`とdelegationsのraw結果に保持する。

## 起動と復帰

新規の通常起動はactive skill設定を読む。明示して起動する場合:

```powershell
node tools/orchestrate-batches.mjs --batches 4 -- worker=openai-codex/gpt-6.1-terra:max escalation=openai-codex/gpt-6.1-terra:max
```

1回の起動だけ通常設定へ戻す場合:

```powershell
node tools/orchestrate-batches.mjs --batches 4 -- worker=openai-codex/gpt-6.1-sol:high escalation=openai-codex/gpt-6.1-sol:xhigh
```

試用を終了する場合は、試用設定commitを通常のrevertで戻すか、active skillのworker/escalationを表の通常値へ戻し、AGENTS/delegate-piの一時overrideも解除する。coordinator/reviewer、検証条件を一緒に変更しない。

モデル登録だけを残しても既定選択は戻せる。登録ファイルを削除する場合は、ユーザーが他の定義を追記していないことを確認し、この試用で作成した内容だけを対象にする。既存認証やsecretファイルの読取・移動・変更は不要。

# Terra max 一時試用設定（終了）

開始: 2026-10-27、ユーザー指示。終了: 2026-10-30、ユーザー指示。ユーザーは、Terra max はコーディングにはあまり向かないと判断した。worker と escalation は通常設定に戻した。

## 役割

| 役割 | 試用時 | 通常設定（現在） |
| --- | --- | --- |
| 開発・テスト作成/調査 worker | `openai-codex/gpt-6.1-terra:max` | `openai-codex/gpt-6.1-sol:high` |
| 不具合修正 escalation | `openai-codex/gpt-6.1-terra:max` | `openai-codex/gpt-6.1-sol:xhigh` |
| 独立reviewer | `openai-codex/gpt-6.1-sol:xhigh` | 同じ |
| 新規バッチcoordinator | `openai-codex/gpt-6-astra:low` | 同じ。launcherの`--model`で指定可能 |

最大4 workers、focused/fullの証拠、独立レビュー、Node 24.19.0、main反映条件は試用中も変えていない。

モデルが変わったのは実装・テスト作成・失敗調査・修正を行うエージェントだけ。Vitest/Playwrightの実行自体は同じプログラム・並列数だった。

## 終了

- 戻したもの: xtea-orchestrator skill の`worker`/`escalation`既定値、AGENTS.md と delegate-pi skill の一時override。reviewer、coordinator、検証条件は変えていない。
- 試用中に始めた worker セッションは Terra max のまま保存されている。新しい作業は通常設定の新規セッションで始める。文脈が必要で再開する場合は、`--model`/`--effort`を通常設定で明示する。
- 終了の判断はユーザーの使用感による。このリポジトリで Sol と比べた速度・品質の測定はしていない。
- 試用中の各レポートにある「Terra max」の記載は、その時点の記録として残す。
- 下記のローカルmodel定義はそのまま残した。既定の選択には影響しない。

## ローカルpiでのmax対応（試用時の記録）

公式[Terraモデル仕様](https://developers.openai.com/api/docs/models/gpt-6.1-terra)は`max`、Responses tool calling、1,050,000 context / 128,000 outputを記載している。[提供案内](https://learn.chatgpt.com/docs/whats-new/october-26-30-2026)はWork/Codexへの提供を記載する。モデルの公式説明は高速・効率的なvisual/computer-use/writingモデルであり、このコードベースでの開発速度の比較結果ではない。

この端末のpi 0.86.0ではcatalog更新後もTerraが一覧に出ず、未知モデルとしての呼出しは成功したが、`max`が`xhigh`へclampされた。wrapperのmismatch検査がこれを失敗として検出した。検査を緩めず、未作成だった`C:/Users/minnie/.pi/agent/models.json`に[model定義](terra-max-models.example.json)を登録した。

- 既存`openai-codex` providerのAPI経路と認証を継承する。定義にはcredential・endpointの上書き・既存モデルの変更を含めない。
- `thinkingLevelMap.max = "max"`を明示し、公式にないminimalは無効にする。
- contextは既存Solのローカル500K枠を維持する運用上の上限。公式モデルの最大contextに拡大しない。output上限128Kも既存Solと同じ。
- costは公式APIの参考単価・272K超のtierを記載した見積用metadata。Codexプランの実請求/creditsの照合値ではない。
- このmodel登録は他プロジェクトの既定モデルを切り替えない。

実通信probe: session `01a17bb8-55be-7057-bff4-e512dcf555a6`、`openai-codex/gpt-6.1-terra` / effective `max`、exit 0。簡単な定型応答による接続・設定確認で、実装能力や速度のbenchmarkではない。初回clamp失敗も、worktree root `.orchestration/analysis/terra-max-availability-1027*.jsonl`とdelegationsのraw結果に保持する。

## 再び試す場合

ユーザーの指示があるときだけ、起動引数で1回分だけ指定する。既定値は変えない。

```powershell
node tools/orchestrate-batches.mjs --batches 1 -- worker=openai-codex/gpt-6.1-terra:max escalation=openai-codex/gpt-6.1-terra:max
```

model登録ファイルを削除する場合は、ユーザーが他の定義を追記していないことを確認し、この試用で作成した内容だけを対象にする。既存認証やsecretファイルの読取・移動・変更は不要。

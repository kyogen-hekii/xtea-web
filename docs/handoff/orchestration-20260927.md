# 2026-09-27 再編・E09/M09完了記録

**現在の起動方法:** 対話中のpiが統括です。[統括skill](../../.agents/skills/xtea-orchestrator/SKILL.md)を `/skill:xtea-orchestrator` で読み込みます。この文書の以下にある旧 `coordinator` / `pair` 起動例と、実施前のE09/M09再開手順は履歴です。現在の実行指示として使わないでください。

9/27のE09/M09は修正・検証・独立再レビュー・記録まで17:34 JSTに完了し、統括・実装・レビュー担当は終了しました。実装候補は各worktreeに保持し、mainへ製品コードを統合していません。最終記録は[E09](../review/reports/E09-6437ee5.md)と[M09](../review/reports/M09-9e2ae68.md)です。

以下はそのバッチ開始時の配置・判断・実行履歴です。進行中作業の再開指示ではありません。

**17:16 JSTのユーザー変更:** 既定を有限バッチへ変更。今回はE09/M09のレビュー指摘修正・試験・再レビュー・記録を終えたら停止する。次issue、新しい統合、配信は開始しない。現在の対象と停止条件は `worktrees/xtea-web/.orchestration/run-plan.json`。常時継続はユーザーの明示選択時だけ。実行中のprint-mode統括には次の委任前の確認ゲートで変更を通知し、統括自身の`acknowledge-plan`実行を受領証拠にする。

## 役割と配置

統括はGPT-6 Sol xhigh、実装はGLM-5.3-flash maxを最大2並列、独立レビューはAstra low、難航時だけGPT-6 Sol high。pi 0.86.0でGLMのxhigh指定がmaxに変換されたため、実際の設定を明記している。

mainは `workspace/xtea-web`。以下は同じ親ディレクトリを基準とした配置。

```text
worktrees/xtea-web/
  e09-script-syntax/         task/e09-script-syntax
  m09-key-metadata/          task/m09-key-metadata
  parked/r17-keys/           U17解決待ち
  archive/                  統合済み・研究用の旧worktree 8件
  integration/<task>/       今後のsquash統合用
  .orchestration/           session、状態、依頼ごとの生ログ（Git管理外）
```

非mainの11 worktreeは `git worktree move` で移動し、HEADと内容を保持した。移動証拠はmainの `.scratch/rebuild-20260927/worktree-moves.json`。途中コードを削除していない。E09/M09の依存は移動先で再インストール済み。archive/parkedを再利用するときは絶対パスを持つnode_modulesの再インストールが必要。

## 引き継ぐ2件と保留

再編開始時のmainは `f126281`。このSHAは現在HEADの固定値ではない。

| task | 保持したHEAD | 状態 | 次の作業 |
| --- | --- | --- | --- |
| E09 構文検査 | `474b84f22bc845d43dae83dd4623b08292f3181a` | コミット済み。旧pi最終応答はtoolUseで、正常終了記録なし | [再開依頼](../orchestration/e09-restart.md)。構文検査・非実行・UI非同期とE2Eのdetails展開を確認 |
| M09 キー定義 | `f1218298d9ca385b84aa16dc9deda0ff2fc44a1f` | Sol引継ぎ1回目はexit 0。membership/order過剰制限を修正。未統合でE2E/追加レビューが残る | [再開依頼](../orchestration/m09-restart.md)。6指摘の修正確認、必要な試験、ブラウザー試験を準備 |
| R17-keys | `21ab4a8` | U17数値型由来/boxingの問題で保留 | 再開しない。ADR 0006の文字列表現差とは別問題 |

M08、E11、R17-tabsはmainへ統合済み。旧履歴から再適用しない。U17研究記録は保持しているが製品課題は未解決。

移動前のpi会話はcwdが異なる。新しい短い引継ぎから開始し、その後は同じsessionを使う。原典はmainの `.scratch/inventory-sources` 等の実在する絶対パスで参照し、旧`../xtea-web`や旧Playwright設定を使い回さない。

## 操作と証拠

リポジトリルートから:

```powershell
node tools/xtea-agents.mjs coordinator
node tools/xtea-agents.mjs status
```

統括が動いていない場合の直接実行は `node tools/xtea-agents.mjs pair`。両方を重複起動しない。追加依頼には `worker e09 --task-file C:/absolute/request.md`、読取レビューには `review e09 --task-file ...` を使う。M09も同様。

[delegate-pi](../../.agents/skills/delegate-pi/SKILL.md) は新規・継続のどちらでも正確なsessionファイルを指定する。新プロセスでも会話は保持される。受付と最終結果を区別し、UUID/cwdの不一致や欠落を新規会話へすり替えない。同じcwd/sessionの二重利用を拒否する。

`worktrees/xtea-web/.orchestration/<役割-task>.json`に状態とsession、`delegations/turns/<日時-UUID>/`にrequest、invocation、stdout、stderr、最終結果を保存する。usageは当該依頼の追記分をassistant・compaction等に分けて集計する。費用はpi報告値で実請求額の保証ではない。

待ちはNodeとpiに任せる。300秒heartbeatはモデル呼出を増やさない。統括は大量ログの再読込や秒単位の確認を繰り返さない。4318のブラウザー試験は1担当だけに割り当て、原本・4317を操作しない。

強制終了後にlockが残った場合、親PIDが死んだだけで削除しない。記録されたログ・プロセス親子関係からpiと実行中ツールも終了済みと確認して、そのlockだけ除去する。自動で別会話を起動して穴埋めしない。

製品台帳の142機能/36条件の状態は、この運用再編で昇格しない。wrapper試験・再開成功はE09/M09の機能合格とは別。

## 再開前に確認済みのこと

- wrapperの19試験、型/format/lint、skill検証は成功。既存AppRecord未使用importのwarning 1件を保持。
- [Astra lowの独立レビューと追加実機証拠](../review/reports/ORCH-b3cb763.md)で、運用基盤を確認した。
- E09/M09のwrite担当は別UUIDで同時起動し、それぞれ同じUUIDでの継続・ファイル追記・正常終了を確認。Sol xhighのモデル指定も実測成功。
- `worker-e09`/`worker-m09`、および`assist-e09`に保存済みの最初のcompleted結果は、一時ファイルによる委任試験。製品タスクの終了を意味しない。統括の最初の`pair`で本来の再開依頼を既存GLM会話に送る。

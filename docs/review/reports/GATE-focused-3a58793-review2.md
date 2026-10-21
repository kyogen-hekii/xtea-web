## 結論
`3a58793ab416a10a37cd5a8ef36a877c1c21f1f4` の再レビュー：**RV-01解消、新たな実質的指摘なし**。全件回帰合格・統合承認ではありません。

## 指摘の処置
- **RV-01：解消。** `tools/gate-browser-inputs.mjs` が、拡張子補完／`.js→.ts`候補にも、contents参照前に除外判定を適用しています。
- `tools/gate-browser-inputs.test.mjs` では、両specifier形式についてsupport編集前後のfingerprint不適格、lookup／save拒否を確認する回帰が追加されています。

## 移行差分
`tests/e2e/support/runtime-test.ts` の実体と76specのimport限定差分を確認しました。既存assertion・productionコードの変更はありません。元 `dd2b4ce` とのbyte一致は提出説明に依存し、独自hash比較は実施していません。

## 提出ログ確認
`.scratch/gate/3a58793ab416.focused.json`、全stageログ、参照先unit証拠・ログを確認しました。

- toolingの追加回帰を含む成功、preflight→指定browserケース→unitsの順序を確認。
- grep後も両指定specの実行が記録されています。
- `integrationEligible=false`。0 affected unitsは広範unit再利用の証明ではありません。

私自身によるテスト実行・編集・commit・委任はありません。

## 残る証拠義務
1. 受入コードSHA **C** でfresh full。
2. 同一worktreeのhelperコメントのみ変更した **B** で、Cの**実際の広範unit実行証拠**からのcache hitを確認。
3. Cへ戻し、候補コードを維持してdocs-only記録を追加。
4. 将来O05と統合する際の旧helperパス整合。

コード変更が入る場合は、その差分を再確認してください。

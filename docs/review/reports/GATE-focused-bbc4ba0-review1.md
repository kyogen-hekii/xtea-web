## 結論
**要修正**。対象 `bbc4ba01f74f57a73fe600289b553a561cc7c1ec` の独立・読取専用実装レビューです。統合承認ではありません。

## 指摘

### RV-01 — P2：拡張子解決後の除外specを検出できず、古いunit成功を再利用できる
**位置:** `tools/gate-browser-inputs.mjs:91–113`、`tools/gate-unit-cache.mjs:189`

除外判定は元の文字列にだけ適用されています。その後生成する `.ts` 候補や `.js→.ts` 候補は、既に除外済みの `contents` に存在しないため、検査されず終了します。

**再現案（コード追跡、未実行）:**
1. unitから `../../tests/e2e/bridge.spec` をimportする。
2. `bridge.spec.ts` が `./support/value` を再exportし、unit成功証拠を作る。
3. `support/value.ts` だけ変更・commitする。

現在の経路では、入力hashと変更coverageが一致し、変更前の成功を再利用できます。`.spec.js` 指定でも同様です。期待は **reuse／証拠作成の不適格化**です。これは任意の動的I/Oではなく、実装が対応を明記しているliteral module解決の欠落です。

**修正・再確認:** 解決候補にも除外判定を適用し、extensionless／`.js`経由のspec→support参照について、lookup・save双方が拒否される回帰テストを追加してください。

## 確認範囲

| 方法 | 確認内容 |
|---|---|
| コード読解 | focused選択、実行結果検査、fail-fast順序、限定verdict、fullのfresh経路、入力境界・coverage・immutable provenance |
| 提出ログ確認 | `.scratch/gate/bbc4ba01f74f.focused.json` と全stageログ、参照先unit証拠・ログ。限定PASSであり、`integrationEligible=false` |
| 自分で実行 | なし。編集・テスト・commit・委任なし |

focused／fullの分離について、追加の実装指摘はありません。

## 未確認・残件
以下は提出時点で明示された未完了義務であり、今回完了とは扱いません。

- O05統合後の実helper移動と、その移行差分レビュー
- support-only変更後の**実際の広範unitキャッシュhit**
- レビュー済み統合tipでのfresh full

RV-01修正周辺と追加回帰証拠を再確認すれば、今回のコード指摘を閉じられます。

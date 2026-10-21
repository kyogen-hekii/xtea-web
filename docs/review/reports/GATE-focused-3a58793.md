# GATE-focused: レビュー前確認とブラウザ専用入力の分離

依頼された最適化は `task/gate-focused-review` 上で実装・独立レビュー・実測を完了した。main への統合は今回の作業に含めていない。

| 対象 | 固定版 |
| --- | --- |
| 比較元 | `60ab3cad0c8b3da12f56122f51053b9af0054520` |
| レビュー・全件検証済みコード C | `3a58793ab416a10a37cd5a8ef36a877c1c21f1f4` |
| 再利用実測専用 B | `e410f939b1f1418ceb3fb9c68c74b00adfbf693c` / `test/gate-focused-support-reuse-1020` |
| 作業場所 | `worktrees/xtea-web/gate-focused-review` |

最終ブランチは C に戻してから記録だけを追加した。B の計測用コメントは最終コードに含まれない。

## 変えたこと

1. `--focused --spec ... --reason ... [--grep ...]` をレビュー前の明示的な検証として追加した。tooling/check/build/固定 preflight の後、指定したブラウザ契約を単体より先に実行する。対象漏れ・skip・retry・setup error は失敗になる。LLM 選択やインフラ差分による全 E2E 展開をこの限定モードには適用しない。
2. Playwright 専用コードを `tests/e2e/support/**` に分離した。入力境界を検査できる場合に限り、このディレクトリを単体の内容 hash と変更 coverage から除外する。共有 `tests/fixtures/**` は引き続き hash 対象。schema 3 により旧 cache は無効になる。
3. O05 の固定済み `dd2b4ceec5ccf65c2a5dc96b899dcac0d6f91ba2` から補助コードの本体だけを byte 一致で採用し、76 spec の import だけを変更した。既存 assertion と production source は変更していない。

focused verdict は `.focused.json` に分離し、`scope.integrationEligible=false` を保持する。通常 quick の保守的な選択と、統合 tip で fresh units / 全 E2E を行う full の条件は維持した。単体から除外コードへの literal import / filesystem 参照、未追跡・ignored・link・不明な入力などは再利用を不適格にする。任意の計算による filesystem access を証明する sandbox ではない。

## 独立レビュー

調整担当と別の pi セッション `01a157ae-eb01-742f-9d57-a977d89a329e` が、固定した隔離 checkout を読取専用でレビューした。モデルは `openai-codex/gpt-6.1-sol` x-high。レビュー担当自身のテスト実行・編集・commit・再委任はない。以下のテスト実行と hash 照合は調整担当が行った。

- [初回報告](GATE-focused-bbc4ba0-review1.md): `bbc4ba0` に RV-01 / P2。拡張子補完や `.js` → `.ts` 解決で除外 spec を経由すると、古い単体証拠を再利用できる可能性を指摘した。
- `62bc700` で、すべての解決候補を contents 検索より先に除外判定するよう修正した。両形式について fingerprint 不適格・lookup/save 拒否の回帰を追加した。実装担当の修正前実行では両回帰が失敗し、修正後は offline 26 件が通過した。
- [再確認報告](GATE-focused-3a58793-review2.md): C の実装、76 spec の移行、提出 focused ログを確認し、RV-01 解消・新たな実質的指摘なし。全件検証と広範単体の再利用実測は、その後に調整担当が完了した。

## 実行証拠

判定の根拠は gate JSON とその stage log。コピーは worktree 共通の `.orchestration/gate-focused-review-3a58793/` に保存した。元の単体実行証拠と log は、同じ共通 root の `.orchestration/gate-unit/` に immutable artifact として残る。

| 検証 | 判定 JSON | 結果 / wall time |
| --- | --- | --- |
| C の限定確認 | [3a58793ab416.focused.json](../../../.scratch/gate/3a58793ab416.focused.json) | PASS / 89.57 秒。指定ブラウザ 3 件、preflight 2 件。affected units は 0 件で、広範単体の再利用証明には用いない |
| C の fresh full | [3a58793ab416.json](../../../.scratch/gate/3a58793ab416.json) | PASS / 3098.99 秒。単体 4563 passed・1 skipped、E2E 921 passed。単体 `reused=false`、638 秒。E2E 2388 秒。clean / integrationEligible=true |
| B の広範単体再利用 | [e410f939b1f1.focused.json](../../../.scratch/gate/e410f939b1f1.focused.json) | PASS / 65.95 秒。tooling/check/build/preflight/指定 E2E は fresh。単体 `reused=true`、元 SHA は C。限定判定のため integrationEligible=false |

full の 1 skipped は既存の単体実行結果に明示された件数である。ブラウザの skip / retry を許可する変更はしていない。full の tooling stage には入力境界と focused の追加回帰も含まれる。

### 再利用実測の範囲と限界

同じ worktree・Node・依存内容・実行環境で、C から B へブラウザ補助ファイルのコメント 1 行と空行だけを追加した。Git blob 比較でそれ以外の変更がないことを確認した。

計測用に過去の実 product base `ad8adace113d6eb73946598a7717b3ecf6e7b7d2` を指定した。Vitest の `list --changed ... --filesOnly --json` により、C/B とも同じ **267 ファイル / 4034 ケース（うち既存 skip 1）** が対象になることを確認した。件数はそのファイル一覧を fresh full の各ファイル結果に照合して求めた。0 件の request で再利用の効果を主張していない。

B は C の fresh full-unit 証拠（4563 passed・1 skipped / 元の実行 638 秒）を再利用した。schema / executed / coverage / fingerprint / 元 SHA / 元コマンド / 元結果、および immutable JSON と元 log の SHA-256 一致を検証した。独立した assertion の結果は共通 artifact の `gate-focused-review-benchmark-audit.json` に保存した。

再現コマンド（B の保持ブランチを同じ検証環境で使用）:

~~~sh
npm run gate -- --focused --base ad8adace113d6eb73946598a7717b3ecf6e7b7d2 --spec tests/e2e/workspace.spec.ts --spec tests/e2e/argument-contracts.spec.ts --grep 'workspace\.spec\.ts|XF290 Maps instance/zero' --reason 'Measured broad-unit reuse after browser-support-only change; workspace persistence and XF290 Maps compatibility'
~~~

これは意図的に広い対象を作った計測であり、通常の今回差分の対象件数ではない。affected units を別途 fresh 実行する対照計測や token 消費の比較は行っていない。65.95 秒と full の 3098.99 秒はブラウザ範囲が異なるため、その比率を高速化率として扱わない。確認できた効果は、広い単体 request でもブラウザ専用変更だけなら再実行を省略できることと、レビュー前確認を明示した範囲に限定できることである。最終 full の所要時間自体は削減していない。

## 将来の統合と未確認事項

- このブランチは O05 の production 変更を含まない。O05 側の旧 `tests/fixtures/runtime-test.ts` と import パスは、将来 main へ統合する際に新 support パスへ整合させ、実際の統合 tip で fresh full を行う。
- 今回動作を確認した OS は Windows。Mac 実機確認はしていない。
- main、進行中の O05 セッション、run plan、capability ledger、model / worker 設定、ユーザーの `mise.toml` にこの作業から変更を加えていない。push・deploy・4317 操作も行っていない。
- これにより X-TEA 全機能が完成したという判定にはならない。対象は gate とレビュー前検証の効率改善である。

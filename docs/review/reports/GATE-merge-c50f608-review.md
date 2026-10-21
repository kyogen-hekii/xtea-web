# Gate integration: independent fixed-revision review reports

Final source target: `c50f608b708f6da41297cd83dde6549a9e58d373`. Reviewer: separate persistent pi session `01a15f18-ad11-7525-8b18-d2ae30a4ed31`, `openai-codex/gpt-6.1-sol`, xhigh, read-only. No implementation, tests or recursive delegation were performed by the reviewer. Raw requests, transcripts, results and usage remain outside Git under the worktree root’s `.orchestration/delegations`.

The text below preserves each terminal report at its original evidence cutoff. Statements that focused/full were pending describe that snapshot. The coordinator subsequently completed [focused and fresh full verification](GATE-merge-c50f608.md); those later results are coordinator evidence, not reviewer-executed tests. RV-01 closed before the combined review, RV-02 closed in round 3, RV-03 closed in round 9. Round 11 reviews the final source delta without new findings.

## Round 1

## 結論
`e1b8cf676046` の独立実装レビュー：**対象範囲で実質的な指摘なし**。新規RV-IDなし。統合承認ではありません。

## 確認した範囲
| 方法 | 確認内容 |
|---|---|
| コード読解 | `tools/gate.mjs:261–278,319–418,436–502`：検証後のPASS表示、focusedのbrowser→unit順序、通常経路との分離 |
| コード読解 | `tools/gate-browser-phases.mjs:163–318`：通常4 workers→backup 1 workerの逐次実行、inventory identity・件数の完全照合、異常時停止 |
| コード読解 | unit入力境界、共有fixturesの保持、fullのfresh実行。既報RV-01の拡張子解決修正も維持 |
| 固定差分・提出監査 | helperの100%一致移動、76 import変更のみ。133 browserファイル保持は監査JSONとも整合。product／ledger変更なし |
| 提出ログ確認 | combined SHAのtooling 131件、check、build、preflight 2件の成功を確認 |

初回focusedはgrepによる指定spec欠落を正しく拒否し、unitsを停止しています。これはoperator選択ミスで、コード不具合ではありません。修正版の生ログでは指定3 spec各1件の成功を確認しました。

## 未確認・再確認条件
- 採取時点では、修正版focusedのunits／最終verdictは未確認。
- main統合前に、対象tipのclean fresh fullで全unit・全E2E、4→1 workers、非重複・inventory完全一致を確認してください。
- 過去ブランチのfull成功はcombined SHAの証拠として扱っていません。

自身による試験実行・編集・commit・委任はありません。

## Round 2

## 結論
`3777ac7bbfc6` の追加実装レビュー：**要修正**。readinessガード自体に新たな確定不具合は見つかりませんでしたが、checkが失敗しています。

### RV-02／P2：追加テストが型検査を通らない
- **位置:** `apps/web/src/FunctionPrompt.test.tsx:68,72`
- **条件・実際:** Testing Libraryの`getByRole`へ未対応の`exact: true`を渡し、TS2353が発生。
- **証拠:** 提出された`3777ac7bbfc6.focused.json`とcheckログ。check終了コード1、build以降は未実行。単体8件の成功とは別問題です。
- **修正:** 両方の`exact`指定を削除するなど、対応する名前マッチ指定へ修正し、新SHAでgateを再確認してください。

## 確認範囲
- **コード読解:** debounce中のclose／Escape／機能ボタン抑止、検索入力維持、成功・reject時の解除、`ScriptLauncher`のstep更新・子ダイアログ遷移、Modal呼出経路。
- **提出ログ確認:** 旧版で追加2件失敗、修正版で8件成功。ネットワーク記録もclose要求欠落という原因説明と整合。

## 残件
型修正後のfocused成功と、統合tipのfresh fullは未確認です。full待ち自体は追加指摘ではありません。

自身による実行・編集・委任はありません。

## Round 3

**RV-02：解消。追加指摘なし。**  
最終レビュー対象：`4914b3fba3dec7633a92cb5ad1800ef42048496b`。

- 差分・現行コードで未対応の`exact`指定2箇所の削除を確認。production変更なし。
- 提出focused JSONと関連ログでcheck成功、指定3 spec・13件成功、affected units 17件のfresh成功を確認。
- `integrationEligible=false`を維持。統合前のfresh fullは引き続き未確認です。

自身による実行・編集・委任なし。

## Round 4

**対象差分に指摘なし。**
最終対象：`4e6e9fe5d78b235af1786370aae6943ee05b88aa`

`header-prompt.spec.ts:74–76`は、停止時計を進めて子の180ms debounceを実行可能にする妥当な同期です。close操作、親draftの厳密一致、既存行保持、`queries===0`は維持されており、取消契約の緩和や不具合隠蔽とは判断しません。

コード・提出失敗ログを確認。今回SHAのfocused／fresh full成功は未確認。自身による実行・編集なし。

## Round 5

## 結論
`0136f23b886b1749d478b3c90879821b4677068f`：**対象差分に指摘なし。新規RV-IDなし。**

- **コード確認:** 省略は「required・候補0件・値が空文字」に限定。raw draft、NULL・未知値・非空値・optional空文字は保持。サーバーの候補検証と`0=1`も維持されています。
- metadataによって省略結果が変われば`filterKey`へ反映され、通常検索・継続読取で同じ送信条件を使用。field choices、offset／sortの変更なし。
- E2E追加は応答後のwaiting／selection／0件確認であり、既存のclose・不正値422検証を弱めていません。
- **提出証拠確認:** red／greenログ、focused PASS（5 spec・22件、fresh units 19件）。自身による実行なし。

**残件:** fresh full未確認。診断実行は統合証拠ではありません。download取消は原因未確定のままで、stress成功を修正済みの証明とは扱いません。

## Round 6

**対象差分に指摘なし。新規RV-IDなし。**  
最終対象：`69673e4a4b846695eba6f088a45d3fb05537a6e1`

- `tests/e2e/support/runtime-test.ts:13–16`：HTTP/1 loopback向けの接続寿命変更。既存ヘッダー、`X-Xtea-Tab`、タブ識別処理を保持。assertion緩和・retry追加なし。
- コード・提出ログでfocused PASS（4 spec・8件）を確認。unitsは0136の実行証拠からの再利用で、freshではありません。
- probeはsocket再利用時resetへの対策を裏付けますが、元のECONNRESET原因の確定ではありません。XLSX取消も未解明・未修正扱いを維持してください。

対象SHAのfresh fullは未確認。自身による実行・編集なし。

## Round 7

**対象差分に指摘なし。**  
最終対象：`1e3c2eefd51381aa4834613997ae67a65409b3f8`

共通`use.extraHTTPHeaders`への移動により、design-onlyの標準page／page.requestにも適用されます。runtime helperは継承ヘッダーを保持してタブ識別を追加し、元の実体へ復帰。workers・assertion・retryの変更なしを確認しました。

focused／最終fresh fullは未確認。元のreset原因・XLSX取消は引き続き未確定です。自身による実行・編集なし。

## Round 8

## 結論
`1e3c2eefd513` の読み取り調査では、**親の復元不具合より、直前のタブ返信とテスト操作の競合が最有力**です。製品コードの変更は現時点では勧めません。

### RV-03 / P2：既存テストの操作前提が未同期
**位置:** `tests/e2e/keyboard-controls.spec.ts:144–152`

- `runtime-controls.tsx:175–193` は、有効タブが一つでも同じタブをクリックします。
- これが `headerTab` を送信し、`ScriptLauncher.tsx:233–240` → `ExecutionHeader.tsx:142` で返信中の操作群を無効化します。
- `aria-selected="true"` は操作前から成立しており、返信完了の待機にはなりません。
- 元traceでは `edit.focus()` 開始時の `514884` にも、祖先fieldsetが無効です。`514898` の `__playwright_target__` は操作対象の印であり、実フォーカスの証明ではありません。

**提出診断との整合:** `keyboard-diagnostic.json:711–746` の失敗ケースには、子を開く前の「見出しを編集」への `focusin` がなく、子から戻った後は「作業」タブにフォーカスしています。記憶されたタブへ正常に戻った可能性を支持します。ただし、元fullの内部状態まで直接証明するものではありません。

## 最小修正案
テストでタブ返信後の有効化を待ち、子を開く前の実フォーカスも確認します。

```ts
await expect(tab).toHaveAttribute('aria-selected', 'true');
await expect(tab).toBeEnabled(); // F3より前

// 既存処理
await edit.focus();
await expect(edit).toBeFocused();
await page.keyboard.press('F2');
```

帰還後の既存 `expect(edit).toBeFocused()` は維持します。これならF3も、全体busyではなく定義による無効化を検査できます。

## 確認範囲・残件
指定4ファイルと関連呼出、元trace、提出診断を読みました。`Modal` の記憶復元経路は上記説明と整合し、再マウントした `ExecutionHeader` の `queryFocus` は初期値nullです。

編集・実行・委任はしていません。修正後の限定確認と最終SHAでのfresh fullは別途必要で、元の失敗記録は保持してください。

## Round 9

## 結論
対象 `941065c2d5efe4e9c9e4cd50a4537f46c676c3c2`：**RV-03はコード上解消。追加指摘なし。**

`tests/e2e/keyboard-controls.spec.ts:146–154` の3行追加により、
- タブ返信後の有効化を待ってF3を検査
- 編集ボタンの有効化と実フォーカスを確認してF2を操作

する順序になっています。既存の帰還フォーカス・無効操作・reloadの検査は維持され、製品変更や検査緩和はありません。

## 証拠と限界
- 提出 `357fc5c7d037.focused.json`：21ブラウザケースPASSを確認。4897単体／1skipは過去証拠の再利用であり、新規実行ではありません。
- `941` のfocused JSONは確認時点で未生成。最終SHAのfocused／fresh full成功は未確認です。
- 中止された357のfullは成功証拠に含めません。

読み取りのみ実施。統合可否は941のfresh full待ちです。

## Round 10

## 結論
**短い `use.launchOptions.downloadsPath` の指定は、テスト保存先だけを変える妥当な対策候補です。ただし取消原因の確定には至りません。**

### ソースで確認した保存先
インストール済みPlaywrightでは次の経路です。

- `playwright/lib/index.js:196–201`：ワーカーのartifactディレクトリを指定
- `playwright/lib/runner/index.js:5466`：`<outputDir>/.playwright-artifacts-<workerIndex>`
- `coreBundle.js:39724,38582`：未指定のdownloadsPathにはartifactディレクトリを使い、Chromiumへ `allowAndName` を設定
- `coreBundle.js:52131`：保存名はsuggestedFilenameではなくGUID

このcheckoutでの文字数（終端NUL除外、1桁workerIndex）は以下です。

| パス | 文字数 |
|---|---:|
| 指定された長いoutputDir | 189 |
| ワーカーartifactディレクトリ | 213 |
| その下の36文字GUID | 250 |
| 仮に `.crdownload` が付く場合 | **261** |
| `.scratch/dl/<GUID>` | **151** |

`.crdownload` の実使用とWindows側の制限適用は未確認です。同条件で先行31件が成功しているため、単純な固定上限モデルだけで原因確定とはできません。

### 短い保存先の安全性
```ts
launchOptions: { downloadsPath: resolve('.scratch/dl') }
```

- worktree内・Git対象外で、製品処理や検査内容には影響しません。
- 4ワーカーでディレクトリは共有しますが、保存名はGUID。context終了時は**そのcontextのファイルだけ**を削除します（`coreBundle.js:51894,15491`）。
- 指定ディレクトリ自体は自動削除されません。強制終了時の残骸も保証対象外です。
- 各context／workerの終了時に共有ルートを再帰削除する処理は追加しないでください。残骸清掃は全ブラウザ停止後に限定すべきです。

### その他・限界
`canceled` はChromiumの取消通知を転送した汎用エラーで、保存失敗理由を示しません。context終了も取消経路ですが、該当テストは `.path()` 完了を待つ構造です。報告された約100msの取消は、1000msのURL revokeとも時系列が合いません。

読み取りのみ実施。短い保存先での対照試験と最終fresh fullが必要です。

## Round 11

## 結論
`c50f608b708f` の2行変更：**指摘なし**。前回評価に沿った、テスト用ダウンロード保存先の短縮です。

- `playwright.config.ts:19–20`：worktree内の `.scratch/e2e-downloads` を指定。artifact／trace保存先、worker数、assertion、retryは変更しません。
- 4ワーカーでディレクトリを共有しますが、既存のGUID別保存・context単位削除を維持します。他ワーカーの保存先を再帰削除する処理はありません。
- ディレクトリ自体や強制終了時の残骸は自動清掃保証外です。清掃する場合は全ブラウザ停止後に限定してください。

## 残る証拠
長い保存先でも再試験が成功しており、**元の取消原因は未確定**です。今回の変更を原因解明・確実な解決の証明とは扱いません。

c50の120ケースstress、focused、最終fresh fullは未確認で、成功扱いしていません。読み取りのみ実施。RV-01／02／03の判定変更はありません。

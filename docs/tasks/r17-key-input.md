# R17-keys — 共通実行XF300の見出しキー入力

2026-09-22。実装担当Aの区切り。branch `task/r17-keys`、BASE `494a086`。対象は R17/R18・G02.1/G02.2/G02.4 のうち「**キー不足時の入力待ち・存在しない行の訂正再試行・取消**」。R17の全20タブ・InitialReadCount・通常起動統合など広い受入は**この区切りでは完了していない**。

## 原典確認

[driver-header-key-reference.md](../inventory/driver-header-key-reference.md) に全記録。要約:

- `Function300.HTML`（配布1.3.36、ハッシュ台帳一致）: キー値マップが不足していればキー値入力ダイアログを表示するアルゴリズムが明記。
- `XF300.java`（固定1.3.34）`fetchHeaderRecord`: 不足判定（修飾名優先、nullValue=0/''）→ ダイアログ（CancelでRETURN_CODE=01・99以外はcommit）→ OKでparmMapを入力キーで置換しreturnMapへもコピー → BR→SELECT。未存在なら FunctionError37 で再入力（前回値を訂正できる）、全キー指定の未存在は FunctionError38 で01閉じ。BRは試行ごとに再実行、失敗試行の副作用は取り消されない。
- メッセージ原文は Res_ja で確認（FunctionMessage29 / FunctionError23 / 37 / 38）。

## 実装

| ファイル | 内容 |
| --- | --- |
| `packages/storage/src/application-header-key-input.ts`（新規） | キー項目列・null値判定（数値は0もnull）・ダイアログfields（NUMERIC/DATE/ALPHA対応付け・前回試行のプレフィル）・受理変換（数値キーはNumber）。原版メッセージ4種の定数 |
| `packages/storage/src/application-runtime.ts` | `HeaderInvocation`: キー不足をfailせず `keysRequired` として保持。`keyDialog` / `acceptKeys`（parmMap置換＋returnMapコピー）/ `closeWithCancelCode`（01）/ `initialReadMiss`（初回読取のみ再ダイアログ・01閉じを許可）。`read()` と `begin()` を分離 |
| `packages/storage/src/application-execution.ts` | `header()` 冒頭に原版 `fetchHeaderRecord` のループを実装。既存のパネルループ（タブ・検索・行呼出・RETURN_ROWS・ボタン・取引）は変更せず |
| `apps/web/src/*` | 専用UIは追加せず既存の入力ダイアログ契約（`kind:'input'` の汎用モーダル）を再利用。ScriptLauncher/ExecutionHeaderは無変更 |

意図的な既存仕様の変更（回帰更新1件）:

- キー不足の `startExecution` は従来 `見出しキーを呼出引数に指定してください` の422で失敗していた。原版はダイアログ待ちなので、application-header-execution.test.ts の当該assertionを「待機＋取消で01」へ更新した。
- キー値 `0` は従来受理されていた。原版の nullValue（INTEGER/FLOATは0）に従い不足扱いとする。

## 試験と証拠

| 試験 | 結果 |
| --- | --- |
| `packages/storage/src/application-header-key-input.test.ts`（新規10件） | 複合キー不足→ダイアログ（案内メッセージ・既定値0/''）、取消で01＋commit、未存在→FunctionError37＋前回値保持→訂正で復帰、null/0/空はFunctionError23で再提示、型・桁違反は既存422契約、入力キーによるparmMap置換（親引数はparmMapから消えreturnMapには残る）＋returnMapへのキー copying、全キー指定の未存在→01＋FunctionError38ログ、同じ返信の再送べき等（読取は1回）、親先行書込がキー入力取消でcommitされる、2^53超の整数キーは精度維持のため文字列のまま |
| `packages/storage/src/application-header-execution.test.ts` | 36件全パス（回帰更新はキー不足1箇所のみ） |
| 全単体 | 260件 / 32ファイルパス（最終: `.scratch/worker-logs/unit-full-final2.log`、2026-09-22 00:49） |
| `tsc --noEmit` / `vp check` | 通過。checkはBASE段階から存在する `apps/web/src/ScriptLauncher.tsx` の未使用import警告1件のみ（今回の変更外、触っていない） |
| `inventory-xtea-features.py --check` / `check-handoff-issues.py` | 両方OK。handoff checkerの「Evidence changed」警告はapplication-runtime/execution等のハッシュが記録位置から動いたためで、issue側の記録欄・manifestは今回更新していない（統括の判断範囲） |

コマンドは worktree ルートで:

```powershell
.\node_modules\.bin\vp.cmd test run packages/storage/src/application-header-key-input.test.ts --maxWorkers=1 --testTimeout=30000
.\node_modules\.bin\vp.cmd test run --maxWorkers=1 --testTimeout=30000
.\node_modules\.bin\tsc.cmd --noEmit
.\node_modules\.bin\vp.cmd check
```

## E2E（作成のみ・実行は統括）

`tests/e2e/header-key-input.spec.ts`（2件）+ `tests/fixtures/header-key-input.ts`。既存の `issues-playwright.config.ts`（ポート4318）での実行を想定:

```powershell
$env:XTEA_BROWSER_CHANNEL = 'msedge'
.\node_modules\.bin\playwright.cmd test --config .scratch/issues-playwright.config.ts tests/e2e/header-key-input.spec.ts
```

1件目: キー不足→案内ダイアログ→未存在で訂正再試行（FunctionError37文・値保持）→パネル表示→閉じて戻る。2件目: null拒否の再提示・型違反の422で入力保持・未存在再試行ダイアログの**ブラウザー再読込後の復元**（サーバー待機画面から値ごと復帰）・パネルへ復帰。

## 注入と実処理の範囲（probe計画・未実行）

この環境にJVMが無いためprobe比較は未検証。実施時の範囲は [driver-header-key-reference.md](../inventory/driver-header-key-reference.md) の「検証の範囲と未検証」に記載（注入: ダイアログのprefillとOK/Cancelハンドラ呼出。実処理: fetchHeaderRecordループ・BR/SELECT・returnMap・closeFunctionのcommit・親復帰）。

## 残した差・未検証

| 項目 | 状態 |
| --- | --- |
| probe原版比較 | 未検証（JVM不在）。上の注入計画のみ |
| 配布1.3.36の実GUI動作照合 | 未検証（ヘルプ記述とは一致） |
| 再読取（子コード10/20/30後）でレコードが消えた場合 | 原版はメッセージ無しで01閉じ。Webは既存のフレーム失敗契約を維持（今回の変更外。回帰を壊さないため残す） |
| BIGINT 2^53超・BOOLEAN・TIME/TIMESTAMP主キー | 原版実比較なし。2^53超の整数キーはWeb側で精度維持のため文字列のまま受け渡す防御を実装（原版はlongのまま。実比較未実施） |
| BIGINT数値キーの戻りMap精度 | JSON数値の限界内。検索は文字列キーで行うため検索精度は影響なし |
| FunctionError38の表示方法 | 原版はモーダル表示後に閉じる。Webは `state.logs` に記録して閉じる（表示文言は同じ） |
| R17の広い受入（全20タブ・InitialReadCount・通常起動統合・XF310等） | 従来残件のまま。この区切りでは扱わない |

## コミット

- `30d7944` feat(runtime): XF300 key input dialog for missing header keys in the common execution
- `166d525` style: format the new key input helper and test

docs（本書・原典参照）は次のコミットに含める。

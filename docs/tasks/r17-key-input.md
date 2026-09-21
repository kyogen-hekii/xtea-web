# R17-keys — 共通実行XF300の見出しキー入力

2026-09-22。実装担当A。branch `task/r17-keys`、BASE `494a086`。対象は R17/R18・G02.1/G02.2/G02.4 のうち「**キー不足時の入力待ち・存在しない行の訂正再試行・取消**」。R17の全20タブ・InitialReadCount・通常起動統合など広い受入は**この区切りでは完了していない**。

## 原典確認と実比較

[driver-header-key-reference.md](../inventory/driver-header-key-reference.md) に全記録。統括triage 1でJVM不在という前回記述が誤りと判明し（XTeaLab同梱のTemurin 1.8.0_504、verify-driver-reference.tsはこのパスを直接呼ぶ）、`tools/reference-probe/DriverProbe.java` に `xf300KeyInputs` 10ケースを追加して**配布1.3.36バイナリと固定1.3.34ソースの両方で実比較した**:

- **10ケース完全一致（binary==pinned）**。既存23配列は前回出力から不変（preserved）。`comparedBehaviorEqual:false` の4パスは本件以前から既知の fieldControls/checkLists 差分。
- 確定した契約の要点（ソースだけの記述から修正された点を含む）:
  - required判定はJavaの `value.equals(getNullValue())`: **Integer 0のみ**数値null値と等しい。文字列 `"0"` や `Double 0.0` は**供給扱い**（ダイアログ無しで検索→未存在なら FunctionError38 → 01閉じ＋commit）。
  - 明示 `null` はnullチェックでNPE → `cancelWithException` = FunctionError5＋**rollback**＋`RETURN_CODE=99`（commit無し）。
  - ダイアログOKの内部値は常に文字列: **数値キーの未入力/0は受理**されてTENANT=0で検索→未存在なら FunctionError37 で再入力（値保持、BRは試行ごとに再実行）。文字キーの空のみ FunctionError23 で拒否（ダイアログは開いたまま、打った値は保持）。
  - Cancel → keyMap空 → `RETURN_CODE=01` ＋ closeFunction の**共有commit**（親の先行書込が確定する）。
  - ダイアログ応答後、parmMapは入力キー（文字列）で**置換**され、キー以外の呼出引数はparmMapから消える。returnMapは開始コピー＋入力キー＋`RETURN_CODE=00`。
  - 修飾名 `表.項目` が項目IDに優先し、項目IDへコピーされる。
- 注入と実処理の範囲は同文書に明記（ウィンドウ操作・画面矩形・BRスクリプト評価・cancel例外の表面化が注入、判定/ループ/ハンドラ/SELECT/commitが実処理。メッセージダイアログの表示自体はヘッドレスで未計測）。

## 実装（probeの結果に整合）

| ファイル | 内容 |
| --- | --- |
| `packages/storage/src/application-header-key-input.ts`（新規） | キー項目列・`isNullKeyValue`（Java equals対応: 数値0のみnull、文字列"0"は供給）・ダイアログfields（型対応・前回試行のプレフィル）・`acceptKeyValues`（数値0/空は'0'で受理、文字キーの空のみFunctionError23、キーは文字列）・原典メッセージ定数 |
| `packages/storage/src/application-runtime.ts` | `HeaderInvocation`: キー不足を `keysRequired` として保持。明示null（と非プリミティブ）は `KEY_CANCELLED` でfail＝99相当の取消。`keyDialog` / `acceptKeys`（拒否時も打鍵値を保持）/ `closeWithCancelCode`（01）/ `initialReadMiss`。`read()`/`begin()` 分離 |
| `packages/storage/src/application-execution.ts` | `header()` 冒頭に原版fetchループ。既存のパネルループは無変更 |
| `apps/web/src/*` | 無変更。既存の入力ダイアログ契約（`kind:'input'`）を再利用 |

意図的な既存仕様の変更（回帰更新）:

- キー不足のstart: 422失敗 → **入力待ち**（原版どおり）。application-header-execution.test.ts の該当assertionを更新。
- キー値 `0`（JSON数値）: 旧実装は受理 → **required（ダイアログ）**へ（Integer 0対応）。
- キー値の明示 `null`: 旧実装はfail → 維持（ただし文言をFunctionError5相当へ）。`undefined` は欠落扱い。

## 試験と証拠

| 試験 | 結果 |
| --- | --- |
| `application-header-key-input.test.ts`（新規12件） | 複合キー不足→ダイアログ（案内文・既定値0/''）、取消01＋共有commit、明示null→99相当の失敗＋親先行書込のrollback、文字列"0"は供給扱いで01閉じ、未存在→FunctionError37＋値保持→訂正復帰、文字キーの空→FunctionError23、数値0は受理して0検索→37、型/桁422、入力キーによるparmMap置換＋returnMap、再送べき等、キーは文字列（大きな整数も精度維持）、equals対応表 |
| `application-header-execution.test.ts` | 36件全パス（回帰更新1箇所） |
| 全単体 | 262件 / 32ファイル パス（最終: `.scratch/worker-logs/unit-full-final4.log`、format後再実行） |
| `tsc --noEmit` / `vp check` | 通過（checkの警告1件はBASE由来のScriptLauncher未使用import、変更外） |
| probe実比較 | `xf300KeyInputs` 10ケース binary==pinned、既存配列不変（`.scratch/key-probe/driver-key-reference.json`、`.scratch/worker-logs/probe-key-verify-02.log`） |

## E2E（作成のみ・実行は統括）

`tests/e2e/header-key-input.spec.ts`（3件）+ `tests/fixtures/header-key-input.ts`。

1. キー不足→案内→未存在でFunctionError37＋値保持→訂正→パネル（`definition` roleは `filter({hasText})` で特定。統括指摘のstrict違反を修正）→閉じて戻る。
2. 文字キーの空→FunctionError23、`abc`→422で入力保持、未存在→再読込でサーバー待機画面から値ごと復元→訂正→パネル。
3. **キー入力ダイアログ自体のキャンセル**（パネルの閉じではなく）: 親が先行書込→キャンセル→完了→records APIで親書込が確定していること（01共有commit）を確認。

実行:

```powershell
$env:XTEA_BROWSER_CHANNEL = 'msedge'
.\node_modules\.bin\playwright.cmd test --config .scratch/issues-playwright.config.ts tests/e2e/header-key-input.spec.ts
```

統括の初回実行（`.scratch/coordinator-verification/e2e.log`）では2件とも最終のdefinition assertionのみ失敗し、パネル到達・訂正再試行・再読込復元は成功していた。

## 残した差・未検証

| 項目 | 状態 |
| --- | --- |
| JSON数値型の対応 | `Integer 0`（required）と `Double 0.0`（供給）の違いはJSONで表現不可。Webは「数値0＝required／文字列"0"＝供給」。**名指し済みの未解決差**（probe `caller-double-zero` が根拠） |
| メッセージダイアログの表示自体 | ヘッドレスのため未計測（38/5の文言と分岐点はリソース・bytecode・例外位置で確認） |
| 再読取でレコード消滅 | 原版01閉じ vs Web既存のフレーム失敗契約。変更外として維持 |
| BOOLEAN/TIME主キー | 原版実比較なし |
| 数値キー未入力時のエラー経路 | 原版は受理して0検索。Webは共有NUMERIC検証が空文字を422で拒むため既定値0が送られる（検索結果は同じ） |
| R17の広い受入 | 従来残件のまま |

## コミット

- `30d7944` feat(runtime): XF300 key input dialog for missing header keys in the common execution
- `166d525` style: format the new key input helper and test
- `6490c38` docs: record the XF300 key input reference and task evidence
- `97a8af6` fix(runtime): keep exact text for integer header keys beyond double precision（**後のprobeで数値→Number変換自体が原版不一致と判明し、文字列受け渡しへ再修正済み**）
- 以降: E2E修正（definition絞込み＋KeyCancel追加）、probe拡張と実比較、equals整合、文書更新を別コミットで。最終HEADは終了報告と `.scratch/worker-status.md` に併記。

# X-TEA Web 作業引継ぎ

piでX-TEA Webを進めるときは、対話中のpiを統括にし、[`xtea-orchestrator` skill](../../.agents/skills/xtea-orchestrator/SKILL.md)を `/skill:xtea-orchestrator` で読み込む。別の統括プロセスは起動しない。役割分担と worktree の来歴は[運用引継ぎ](orchestration-20260927.md)、起動方法は[統括skillの案内](orchestrator-prompt.md)を参照。

別の担当へ実装・レビューを引き継ぐときは [レビュー運用と依頼文](../review/README.md) を使う。実装の自己検証と独立レビューを分け、対象SHAと指摘への対応を記録する。

**2026-09-22 R17-tabs統合済み:** 承認377d676の12 blobsを最新main e103d80（M08/E11含む）へのsquashと一致確認し、新規全308単体/37file・型/check/fresh builds・全Edge50/50成功。独立レビュー実2回でR17T-RV-01/02と限定起動2通知の懸念を解消。[証拠](../inventory/r17-tabs-verification.json)・[レビュー](../review/reports/R17-tabs-a5220da.md)。原版55件は入口/限定Swing通知の測定で、execute/一覧SQL/GUI本体等は未計測。a522のECONNRESET原因未確定を保持。M08の直前検証を`verificationHistory.M08-d5692ff`へ値完全保持し、R18/E11履歴も不変。R17/G02.1/G02.2/G03.4の広い状態と142/36は昇格せず、記録整合・source照合と9負例拒否を確認し通常commit `27eb631`でmainへff-only統合済み。配信しない。

**2026-09-22 M08統合済み:** [項目並替](issues/M08.md)は独立レビュー実2回でRV-01/02解消。承認454b2a5の12 file blobsを最新main39990b4へのsquashと一致確認し、統合側の型/check/build・全282単体/35file・全Edge47件が成功。記録整合と6負例検査を通し、通常commit `d5692ff`からmainへff-onlyで取り込んだ。[証拠](../inventory/m08-field-order-verification.json)・[レビュー](../review/reports/M08-776d76c.md)。E11の検証は`verificationHistory.E11-3152c0e`へ内容を変えず保存し、R18履歴も不変。M08/G05.3の広い状態・142/36は昇格せず、配信しない。その後R17-tabsも27eb631で統合済み。M09は255b491で統括300単体38files/Edge51/51後、第1回独立レビューが6指摘・要修正。通常修正版dc840の保存guardが順序変更/未解決key修復まで拒む反例を確認し、同枠を新Solへ移管。U17は9842の研究成果物を独立1回で対象内指摘なしとしたが製品未解決・旧キー入力は保留。空いた枠でE09の無実行構文検査をnormal/maxへ割当てた。

**2026-09-22 E11区切り:** XF300の明細呼出/行返信/NONE・交換方法・追加引数をEditorへ接続し、独立レビュー実4回を終了。`9f2ed89`を最新main79a414dへ再squashした統合側で型/check/build・全Edge42件が成功し、`3152c0e`としてmainへff-onlyで取り込んだ。単体261件は製品/単体/config同一性を確認した初回統合の結果として区別した。[証拠](../inventory/e11-detail-call-verification.json)・[レビュー](../review/reports/E11-71a45b0.md)。原本監査/旧R18の11回はM1台帳の`verificationHistory.R18-e839366`へ内容を変えずに保持。142項目/36条件の広い状態は不変、4317へ配信しない。R17は別worktreeのSol checkpointで数値型由来の未解決差を保留し、合格扱いにしない。

**2026-09-21 追記:** 実装を再開し、R18の明細行呼出・行返信・RETURN_ROWSを実装した(`e839366`、台帳更新`bf772c7`)。独立レビューは計11回(RV-01〜10解消、11回目でRV-12解消、RV-13表記訂正済み)。RV-11はユーザー承認済みの仕様差として[ADR 0006](../adr/0006-java8-floating-point-text.md)へ記録し、R18は他の残件によりpartialを維持する。単体250件/Edge 33件/原本不変、4317へ反映済み(PID 31764)。現在の範囲・残件は [共通呼出の実装記録](../header-execution-runtime.md) と [レビュー記録](../review/reports/R18-294ed76.md)、最終状態は [M1台帳](../milestones/progress.json)。以下の表・PID・テスト件数は2026-09-20停止時の履歴。今回のOrchestrator起動指示で作業を再開した。下記のpaused・サブエージェント不使用・未コミットXF300という記述は当時のものであり、今回の作業指示ではない。最新の担当・段階は[作業表](orchestration-20260921.md)を参照。


確認日: 2026-09-20（Windows / 日本時間）。ユーザーの停止指示により、実装ゴールは **paused**。この文書の作成は引継ぎ整理であり、実装の再開ではない。再開指示を受けたら、現在の作業ツリーとゴール状態を再確認する。

## 最初に把握すること

作っているのは **X-TEA Modeler・Editor・Driver全体の汎用Web版**。CONCEPTWARE・受注生産等は取り込むコンテンツで、サンプル専用アプリを完成させる仕事ではない。React / TypeScript / Vite+ / Hono / SQLiteの選定は承認済み。日常利用にJava・Oracleを要求せず、Macでも使えることが最終目標。Mac実機確認は未実施。

| 対象 | 引継ぎ時点の状態 |
| --- | --- |
| 起動中Web | `http://127.0.0.1:4317`。最後に反映した実装は `b17535d`。healthを再確認して正常 |
| 直前の検証済み実装 | ボタン番号・配置・XF200操作制限、再読込時の入力消失修正。単体214件、Edge30件成功。型/lint/format/build成功 |
| 最新の実装・検証記録 | `cfff1f3`。`docs/milestones/progress.json` に保存 |
| 引継ぎ整理前のHEAD | `a3518df`。XF300原版比較45+24=69ケースを追加したテスト・資料コミット |
| 未コミット変更 | XF300の共通呼出接続。変更8ファイル＋新規2ファイル。型チェックのみ今回成功。機能試験・本番ビルド・配信は未実施 |
| 全機能台帳 | 142項目: 一部実装81、未実装61、全条件実装/互換検証完了0 |
| M1 | 36受入条件: 作業中16、未着手20、合格確定0。目標範囲は維持 |
| 原本データ | 58表・744件、編集中/実行中の定義版とも2。ハッシュ不変を今回も確認 |
| 稼働DB | 14プロジェクトで書込ロックを取得して即rollbackできることを確認。これはその瞬間の観測 |

**214件/30件成功は検証済み実装の結果であり、途中のXF300変更の合格証拠ではない。** また、81/142や16/36を製品完成率へ換算しない。M1は全体50%弱を狙う中間範囲で、現時点の達成率を保証するものではない。

## この引継ぎの読み順

着手済みの各項目を再開する場合は、[個別issue一覧](issues/README.md)から始める。本体81項目とM1の16条件について、修正設計、原典の位置、現行コード、既存テストの維持・移行、追加ケースを1件ずつ記載している。

1. [作業中XF300の詳細と最初の確認](xf300-work-in-progress.md): どこまで書いたか、明らかな穴、原版比較の限界、次のテスト。
2. [残りタスク](remaining-tasks.md): M1の全36条件、優先順、M1後の範囲、142項目の残件一覧。
3. [状態スナップショット](snapshot.json): コミット・ファイルハッシュ・稼働ファイル・検証結果の採取時点の記録。
4. [途中変更のパッチ](xf300-work-in-progress.patch): 別チェックアウトへ引き継ぐ場合の退避。**今の作業ツリーには既に適用されているため、再適用しない。**

要件の正本は [AGENTS.md](../../AGENTS.md)、[全機能再現基準](../full-feature-contract.md)、[M1受入条件](../milestones/m1-midpoint.md)。状態・証拠の正本は [M1台帳](../milestones/progress.json)、[全機能台帳](../inventory/capabilities.json)。本書は採取時点の案内であり、その後のコード・台帳に優先しない。

古い説明文には開始時の77/65や過去のテスト件数が残る。`progress.json.latestVerification.goalControl` のactiveも最後の検証時の履歴であり、現在のgoalはpaused。数字や稼働状態は文書中の最新らしい一文だけで判断しない。

## これまでの進め方

1. **受入IDと原典を選ぶ。** G00〜G08の条件と、142項目の機能IDを結ぶ。先に具体的な入力・表示・返却値・DB効果・失敗時の期待値を決める。
2. **原版で確かめる。** ヘルプ・固定ソース・配布JARを照合し、必要な元メソッドを隔離したJava環境と一時Derbyで実行する。公開ソース1.3.34は配布Driver1.3.36より古い。ソースを読むだけで配布版の互換を断定しない。
3. **汎用定義で実装する。** 実装の分岐は機能型、型、定義属性、イベント等に基づく。業務名・表ID・機能ID・スクリプト指紋を本体の分岐条件にしない。
4. **小さな専用定義で失敗系まで検証する。** IDだけでなく構造が異なる定義、複合キー、NULL/空文字、20桁小数、子の取消・例外・再送・競合・明示commit後の失敗を扱う。
5. **EditorとDriverを一緒につなぐ。** JSONを手で直すことだけを通常操作にしない。保存、再読込、適用、実行までブラウザーで確かめる。
6. **原本コピーを再監査する。** 新規の一時プロジェクトへ取り込んで試す。実データは読み取り監査に限る。読取ルールでも更新・採番できるため、稼働原本の機能を「表示だけ」と考えて起動しない。
7. **検証済みのまとまりでコミット・反映・台帳更新する。** 原版比較、共通実装、UI、検証記録はレビューできる単位に分ける。新しい失敗や変更がなければ、同じ試験を無制限に繰り返さない。

ユーザーは、再開後の通常実装・修正・テスト・ローカルコミット・安全なローカル更新を承認済み。まとまりごとに続行確認を求めない。停止指示中は実装を進めない。サブエージェントの利用は今回の進め方には含めていない。

## 実装の見取り図

| 場所 | 役割・読む理由 |
| --- | --- |
| `packages/model/src/application.ts` / `execution.ts` | Web共通定義、Zod、実行ダイアログ・返信契約 |
| `packages/legacy-import/src/application.ts` | 旧XMLから共通定義への投影。未知属性・元XMLの保持 |
| `packages/storage/src/application-store.ts` | 編集版/実行版、定義履歴、SQLite反映。保存と適用を分ける |
| `packages/storage/src/application-execution.ts` | 共通呼出の寿命、入力待ち、再送、取引、commit/rollback、実行フレーム |
| `packages/storage/src/application-runtime.ts` | 一覧/単票/見出し明細の定義解釈とDB操作。検証済みRecordInvocation、途中のHeaderInvocation |
| `packages/storage/src/application-rule-execution.ts` | QuickJSの項目・oldValue・variant・parmMap/returnMapとルール実行 |
| `packages/storage/src/application-rule-steps.ts` | 同期/非同期で共用するルールの処理段階 |
| `application-table-operator.ts` / `application-table-evaluator.ts` / `application-numbering.ts` | DB API、検査、取引への参加、業務rollbackと独立する採番 |
| `apps/web/src/ScriptLauncher.tsx` | 共通実行の表示・返信・再読込からの復帰 |
| `ExecutionRecord.tsx` / `ExecutionHeader.tsx` | 保持する実行画面。後者は途中変更 |
| `HeaderDetailRunner.tsx` / `AggregateEditor.tsx` | 既存の通常起動・見出し明細・一括編集。共通フレームへの接続完了とは別 |
| `DefinitionEditor.tsx` / `ButtonEditor.tsx` / `Modeler.tsx` | 設計UI。設定を保存できることと、実行可能なことを区別する |
| `tests/fixtures` / `examples` | 比較用の専用定義と、利用者が取り込める動作例 |

**通常画面のAPI経路と、入力待ちを保持する共通呼出経路はまだ完全統合されていない。** 通常のHeaderDetailRunnerで表示・編集できても、スクリプトからXF300を呼べることや、親の取引を保持できることの証拠にはならない。

## 保持するべき技術上の約束

- 親・子で同じSQLite取引を使い、明示commitや子の確定後には全フレームのSAVEPOINTを張り直す。子の保存が確定した後、親の取消でその保存を消さない。
- 画面の「閉じる」がrollbackとは限らない。XF100の選択/通常終了は共有commit。XF200の保存と取消、XF300の終了は、それぞれ原版の戻りコード・データ効果に合わせる。
- ブラウザーのstepId、再送、改ざん、古い定義版をサーバーで検査する。無効ボタンを隠すだけで、APIから実行できる状態にしない。
- DBのNULL、表示/スクリプトの空値、返却用の列値と読取時のキーを区別する。大きい小数をJS numberへ一括変換しない。
- 入力待ちからは同じ処理の続きを再開する。親スクリプトの最初からの再実行で代用しない。未保存値・oldValue・variantの寿命を維持する。
- 再読込時は状態復元GET完了まで入力させない。以前、遅延応答が入力済み値を消す競合を修正した（`5aa899c`）。
- 旧定義の不足メタデータを補う際は元XMLの対応を確認する。`buttonDefinitions`は保存版を書き換えずに復元する。曖昧な対応を推測で埋めない。
- 原版の不具合と意図的なWeb差は明示する。[ADR 0004](../adr/0004-independent-number-reservations.md)、[ADR 0005](../adr/0005-deterministic-button-restrictions.md)、[未確定事項](../inventory/open-questions.md)を読む。差を隠して互換検証済みにしない。
- 未対応属性/APIは保持し、未対応を表示または明確に拒否する。黙って無視して成功扱いしない。

## 検証・ビルドの手順

以下は **再開後** に使う。作業ディレクトリはリポジトリ直下。WindowsはPowerShellで`.cmd`を使う。NodeはこのPCでは `%LOCALAPPDATA%\mise\installs\node\24.19.0\node.exe`。依存関係はlockfileを維持し、不要な更新を混ぜない。

```powershell
.\node_modules\.bin\tsc.cmd --noEmit
.\node_modules\.bin\vp.cmd check
.\node_modules\.bin\vp.cmd test run --maxWorkers=1 --testTimeout=30000
python tools/inventory-xtea-features.py --check
```

先に対象の単体試験を実行し、取引・共有型・共通UIを変えた区切りで全体を実行する。Windows上の多数のSQLite書込を伴う試験は重いため、ブラウザーと単体全体を同時実行しない。時間超過を見て直ちに制限値を上げず、該当試験・実行負荷・エラーを調べる。前回の全214件は上記の1 worker設定で成功。

4317が起動している間に通常の`npm run build`で`dist/web`だけを先に更新すると、旧サーバーと新UIが混在する。まず兄弟ディレクトリのweb/serverへステージする。

```powershell
.\node_modules\.bin\vp.cmd build --outDir ../../.scratch/handoff-build/web
.\node_modules\.bin\vp.cmd pack --out-dir .scratch/handoff-build/server
```

ViteのoutDirは`apps/web`基準、packはリポジトリ基準。サーバーは`../web/`を参照するので、この兄弟関係を保つ。`.scratch/buttons-playwright.config.ts`が手元の参考。別PCでは次の設定を`.scratch/handoff-playwright.config.ts`へ作ればよい。

```ts
import { defineConfig } from '@playwright/test';
import { resolve } from 'node:path';
import base from '../playwright.config';

export default defineConfig({
  ...base,
  testDir: resolve('tests/e2e'),
  globalSetup: resolve('tests/e2e/support/owner-auth-setup.ts'),
  webServer: {
    ...base.webServer,
    cwd: resolve('.'),
    command: 'node .scratch/handoff-build/server/index.mjs',
  },
});
```

```powershell
$env:XTEA_BROWSER_CHANNEL = 'msedge'
.\node_modules\.bin\playwright.cmd test --config .scratch/handoff-playwright.config.ts
```

4318と、Playwright起動ごとに `.scratch/e2e-runs/` 内へ作られる新しい空の保存先を使う。`XTEA_E2E_DATA_DIR` を明示する場合は使い捨ての保存先だけを指定する。旧 `.scratch/e2e-projects` は自動削除しないので、必要なら手動で退避する。詳細は [gateの説明](../gate.md#browser-data-roots)。desktopと390px、キーボード、エラー時の入力保持、再送、再読込を確認する。ステージした本番ビルドを実際に使っているかを確かめる。既存のバンドルサイズ警告は残る。

## 原版比較と原本コピーの監査

```powershell
$taskNode = Join-Path $env:LOCALAPPDATA 'mise/installs/node/24.19.0/node.exe'
& $taskNode --import tsx tools/verify-driver-reference.ts `
  "$env:LOCALAPPDATA/XTeaLab" `
  '.scratch/inventory-sources/XeadDriver-6c077773b74c6d7dbcc253835cf8d347e4ffb1ef' `
  '.scratch/driver-reference-next.json'

& $taskNode --import tsx tools/verify-record-frames.ts `
  '.scratch/legacy-baseline/MfgOrder160627/MfgOrder/MfgOrder.xeaf' `
  '.scratch/all-application-data.json' `
  '.scratch/record-frames-next.json'
```

比較器は元メソッドを呼ぶが、窓・子処理・一部フィールド等を注入している。どこが実処理でどこが注入かを記録する。最新の原版比較JSON全体には既知の版差があり、`comparedBehaviorEqual: false`だけで今回追加したXF300の差と判断しない。対象配列と差分パスを読む。

比較器のLF改行を確定してから実行し、JSON記録の比較器ハッシュとコミットしたJavaファイルを一致させる。元ファイルや固定ソースの文字コードを直接書き換えない。生成結果をレビューしてから`docs/inventory`へ保存する。

原本単票監査は47件中46起動/取消・1停止（既知のJavaImporter依存）、DB変化0。保存・業務シナリオ・帳票の互換完了とは区別する。

## 稼働環境とデータの保護

| 項目 | 場所・識別子 |
| --- | --- |
| リポジトリ | `C:\Users\me\Documents\obsidian\jobsidilife\09_Captures\hirokaji\workspace\xtea-web` |
| Webデータ | `%LOCALAPPDATA%\XTeaWeb\projects`。Gitの管理外 |
| 原版調査環境 | `%LOCALAPPDATA%\XTeaLab`。Webデータとは別 |
| 現在のサーバー | PID 30392、Node 24.19.0、絶対パス`dist/server/index.mjs`、作業ディレクトリTEMPで起動したもの |
| PID記録 | `.scratch/app.pid`。停止前に必ず実プロセスと照合し、記録値だけで停止しない |
| ログ | `.scratch/buttons-server.stdout.log` / `.scratch/buttons-server.stderr.log` |
| 保存版の受注生産 | `a76db0c8-905d-42b5-8775-b4d54d1b420c`。原本不変の確認対象 |
| ボタン動作例 | `6b403649-c572-445c-bac8-ed8dd9da9499`、`examples/buttons.json`から作成 |
| 3段復帰の動作例 | `f8189a55-8ff3-48c0-9945-861949d14708`、`examples/return-routing.json` |
| 単票/候補の動作例 | `6b687b78-bc15-4ac5-a8f0-2203ad123797`、`examples/record-prompt.json` |

原本58表744件の比較用SHA256は `e7665e05ba7f08ab7657a36d829f8339bbd1672151e7dbebe20f4bea135c5269`。これは`.scratch/check-full-app-data.ts`の表・行を正規化した算出値で、SQLiteファイルそのもののハッシュではない。定義版はdraft=2 / active=2。ボタンメタデータの読取監査では47機能210ボタンを復元でき、保存済み定義も不変。

再反映時は、(1)稼働中の実行/書込がないことを確認、(2)実PID・実行パスを照合、(3)対象サーバーを停止、(4)検証したweb/serverを両方コピー、(5)Node・entry・DATA_DIRの絶対パスを指定し隠しウィンドウで起動、(6)health・専用動作例・原本不変を確認する。停止と起動を巨大な複合コマンドへまとめない。PIDの再利用や別Java/Nodeプロセスを巻き込まない。

## 別PC・別担当へ渡すとき

- Gitのコミットだけでは途中変更10ファイルは渡らない。付属パッチは`a3518df`をコード基準として作成してある。現在のツリーへ重ねず、清浄な対応チェックアウトで`git apply --check`後に適用する。元の作業ツリーをreset/cleanする必要はない。
- `.scratch`、`dist`、`node_modules`、業務データはGit管理外。パッチには業務DB・元XML・秘密値を含めていない。別PCでは`npm ci`とビルド、必要な比較用資産の別途受渡しが必要。
- `.scratch`のPID、動作例ID、ログ、補助検証スクリプトを永久に存在する前提にしない。引継ぎ先で確認・再作成する。原典の版とハッシュは`docs/inventory/sources.json`、各比較JSONを参照する。
- 本体の包括的なバックアップ/復元機能は未完成。稼働中SQLiteを単にコピーして「復元検証済み」と扱わない。データを移す作業はG07の整合性条件に従う。
- 新しいスレッドにはこのスレッドのgoalが自動で引き継がれる保証はない。ユーザーが再開を指示した時点で、M1全36条件を保ったゴールを確認・設定する。`snapshot.json`の停止時の目的文を参照し、範囲を縮めない。

## 再開担当への短い指示

> AGENTS.md、本書、xf300-work-in-progress.md、M1の36受入条件を読んでから再開する。検証済みの起動版はb17535d、原版比較のコード基準はa3518df。途中のXF300変更は型チェックだけ成功しており、まず終了コード99のcommit、ルールの非同期継続、検索・タブ・子呼出の保持を試験で詰める。原本を実行しない。専用定義とコピーで検証し、まとまりごとにコミット・台帳更新・安全なローカル反映を行う。全M1条件と統合受入が揃うまでゴールをcompleteにしない。

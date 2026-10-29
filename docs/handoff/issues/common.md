# 個別issueの進め方と検証手順

**2026-09-20 XF300仕上げ後:** 現在の検証コマンド・仕様は [実装記録](../../header-execution-runtime.md) と [M1台帳](../../milestones/progress.json)。本書の214単体/30Edgeや停止時WIPの説明は過去の基準。現在のコードに旧パッチを重ねない。共通の進め方・原本保護方針は引き続き適用する。


このファイルは、着手済み81機能と作業中16受入条件の共通手順。各issueには、その項目の仕様参照・現在のコード・修正案・実際のテスト名・追加ケースを記載した。実装ゴールは停止中であり、今回の成果は引継ぎ文書の整備。テストコマンドの記載は実行成功の証拠ではない。

## 最初に固定する状態

1. [引継ぎの入口](../README.md)で稼働版・コミット・未コミットを確認する。稼働版は記録時点で `b17535d`、個別issueの調査基準HEADは `0c782c4`。
2. `git status --short` と [manifest.json](manifest.json) の `evidenceHashes` を照合する。XF300の10ファイルは手元にある途中変更。別チェックアウトでは [退避パッチ](../xf300-work-in-progress.patch)が必要だが、今の作業ツリーへ再適用しない。
3. 対象issueの「現在の実装」「仕様を確認する場所」「既存テスト」を読む。先行実装と共同検証の相手を確認し、同じ処理を別々のエンジンとして作らない。
4. まず関連する既存試験の現在の結果を記録する。既知の問題には変更前に失敗するケースを追加する。未対応の新機能は、原版/要件で期待値を定めてから追加する。

停止後に別の担当者が変更したコードがあれば、その差分が新しい出発点になる。本書の古い行番号へ合わせるために変更を巻き戻さない。

## 原典とあるべき姿

優先順は、ユーザー要件を反映した [AGENTS.md](../../../AGENTS.md) / [全機能要件](../../full-feature-contract.md)、配布版の原典・実行結果、固定した公開ソース、Webの現実装。個別issueの修正案は将来の設計案であり、原版で確認した事実と区別する。

原典は `%LOCALAPPDATA%/XTeaLab` 配下の `modeler/help` / `driver/help` / Readme / Licence。各issueのパスと行番号で読む。35の参照原本は今回 [sources.json](../../inventory/sources.json) のSHA256と一致を確認した。HTMLは同台帳のencoding（多くはCP932）で開く。PDFの属性位置は [details.md](../../inventory/details.md) / [details.json](../../inventory/details.json) の source・page・scope を使う。属性の存在だけで動作の意味が確定したとは扱わない。

別PCにはこのローカル原典や `.scratch` がないことがある。[原典台帳と再取得手順](../../inventory/README.md)の配布物・固定アーカイブを用意し、ハッシュを照合してから行番号を使う。公開ソースは配布版より古い。

| 対象 | 基準配布版 | 固定ソース / コミット |
| --- | --- | --- |
| Modeler | 1.4.50 | 1.4.49 / `68f1535b1c5dd80a327dfced37be401ecd3093c9` |
| Editor | 1.3.36 | 1.3.34 / `ee19a27609b2749110ec39b62d4540693347fe09` |
| Driver | 1.3.36 | 1.3.34 / `6c077773b74c6d7dbcc253835cf8d347e4ffb1ef` |

公開Javaは `.scratch/inventory-sources/XeadDriver-<commit>/src/xeadDriver` 等へ展開している。原版probeには実GUIの代わりに注入する値があるため、比較JSONの全体一致/不一致と、対象配列の一致を区別する。

既知差の扱い:

- Evaluatorのdelete checkOnly反転: [原版DB比較](../../inventory/driver-db-reference.md)。Webで検査のみが削除する挙動へ戻さない。
- 採番の独立確定: [ADR 0004](../../adr/0004-independent-number-reservations.md)。業務rollbackと独立journalの確定を区別する。
- 動的候補の版差: [項目比較](../../inventory/driver-field-reference.md)。旧値やnull解除の違いを静的候補の成功で隠さない。
- XF200ボタンの初回初期化差: [ADR 0005](../../adr/0005-deterministic-button-restrictions.md)。NumberとPositionを別々に扱う。
- XF300の制限/子結果: [69ケース](../../inventory/driver-header-reference.md)。FOCUS_TABはこの型ではCtrl+Tの操作名。未コミットコードの99での確定は修正対象。

## テストを移行する単位

| 対象 | 残す既存試験 | 追加・移行する内容 |
| --- | --- | --- |
| Modeler/Editor | 保存版分離、未知XML保持、既存の画面作成 | 純粋なモデル編集結果と、UI編集→保存→再読込。DBの試験だけで図や検索置換を合格にしない |
| XF100 | query/selection/multi-rowの型・集合・取引 | 同じfixtureを通常起動/子呼出/プロンプトへ接続し、検索位置・親条件・提示集合を維持 |
| XF200 | RecordInvocation/record-rule-call/record-prompt | 既に保持実行へ統合済み。旧RecordFormの独立読取/保存を復活させない |
| XF300 | header-detailの読取・複合対応キー・ページ・タブ | 同じfixtureを共通実行へ移し、親未確定書込・非同期ルール・子結果・復帰を追加 |
| XF310 | aggregateの原子的保存・集合競合・後半失敗の取消 | 共通実行のcheckOnly/入力待ち/子呼出でも同じ全値・監査・版を比較 |
| Operator/Evaluator | API単体の型・件数・カーソル・SAVEPOINT | 6型の呼出経路から同じAPIを使って確定・取消・例外を照合 |
| 運用/移行 | 再起動・退避・旧値/精度・公開前検査 | 資産/journal込みのバックアップ・別保存先復元・異常系を専用一時プロジェクトへ追加 |

未対応を拒否する既存試験は、対象機能の実装時に成功ケースへ更新できる。ただし、元の試験が守っていた「知らない設定を無視しない」「部分保存しない」「別親を更新しない」などの検査は、未対応/不正ケースとして残す。期待値を現コードへ合わせるだけの更新をしない。

## 検証コマンド

すべてリポジトリルートのPowerShellで実行する。単体の対象ファイルは各issueに記載したものへ絞り、必要な変更・失敗がなければ同じ試験を繰り返さない。以下は最終の関連/統合確認用。

```powershell
.\node_modules\.bin\tsc.cmd --noEmit
.\node_modules\.bin\vp.cmd check
.\node_modules\.bin\vp.cmd test run --maxWorkers=1 --testTimeout=30000
python tools/inventory-xtea-features.py --check
python tools/check-handoff-issues.py
```

稼働中の `dist` へ直接ビルドすると、新しいフロントだけが古いサーバーと混在する。以下の同じステージを作り直し、そのビルドを専用の4318番ポートで検証する。

```powershell
.\node_modules\.bin\vp.cmd build --outDir ../../.scratch/issues-build/web
.\node_modules\.bin\vp.cmd pack --out-dir .scratch/issues-build/server
```

次の内容を `.scratch/issues-playwright.config.ts` へ保存する。これは既存の `playwright.config.ts` を継承し、Playwright起動ごとに `.scratch/e2e-runs/` の新しい空のデータ保存先とポート4318を使う。`XTEA_E2E_DATA_DIR` を明示する場合も使い捨てデータだけを指定し、実データの保存先を指定しない。旧 `.scratch/e2e-projects` は自動削除せず、必要なら手動で退避する。削除条件は [gateの説明](../../gate.md#browser-data-roots) を参照。

```typescript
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
    command: 'node .scratch/issues-build/server/index.mjs',
  },
});
```

```powershell
$env:XTEA_BROWSER_CHANNEL = 'msedge'
.\node_modules\.bin\playwright.cmd test --config .scratch/issues-playwright.config.ts
```

重い単体/原版比較をEdgeと同時実行しない。既存の214単体/30Edgeは `b17535d` の結果。現在のXF300差分、新しいissueの受入ケース、将来のビルドの成功へ流用しない。Macは実機操作を記録するまで未検証。

原版比較の既存入口:

```powershell
node --import tsx tools/verify-driver-reference.ts "$env:LOCALAPPDATA/XTeaLab" .scratch/inventory-sources/XeadDriver-6c077773b74c6d7dbcc253835cf8d347e4ffb1ef .scratch/issues-driver-reference.json
```

既存の原本コピー単票監査:

```powershell
node --import tsx tools/verify-record-frames.ts .scratch/legacy-baseline/MfgOrder160627/MfgOrder/MfgOrder.xeaf .scratch/all-application-data.json .scratch/issues-record-frames.json
```

これらの引数は [verify-driver-reference.ts](../../../tools/verify-driver-reference.ts) / [verify-record-frames.ts](../../../tools/verify-record-frames.ts) が現在使う形式。各issueで必要な比較範囲を追加する場合、元の結果ファイルを上書きする前に差分を確認する。コピー監査の入力資産はGit外にあるので、別環境への移送は [引継ぎガイド](../README.md) を参照する。

## 原本・稼働版の保護

実データは記録時点で受注生産58表744件、下書き/有効版とも2。行の正規化ハッシュは [snapshot.json](../snapshot.json) に保存した。読取ルールでも書込・採番が起きるため、原本の機能を「表示だけ」と考えて検証に使わない。専用fixtureかコピーを使用する。

稼働更新は関連試験が通った段階で行う。PIDは毎回実際の実行ファイル/引数を確認し、入力待ちと書込がないことを確認する。検証したステージのWebとサーバーを一緒に反映し、絶対Nodeパス/entryと隠しウィンドウで起動する。具体的な保存先・記録時点のPID・確認方法は [引継ぎガイド](../README.md)。古いPIDをそのまま停止しない。

## issueの区切りと台帳更新

「作業単位を確定できた」と「広い機能台帳の全受入が完了した」を分けて記録する。部分実装でも、以下が揃えば、その区切りの意図と残りを追跡して次の担当者へ渡せる。

- 変更した契約/コード/対象版と、原版で確認した期待結果が結び付いている。
- 正常・失敗・取消・競合・復帰のどこまで確認したか、テスト名と結果がある。
- 残した未対応/未確定差に次の修正先と確認ケースがある。
- 再現できるコミットと検証コマンドがあり、未コミット差分が別に明示されている。

各issue末尾の記録欄を埋め、該当する本体/M1台帳へ証拠とコミットを追記する。新しい未着手機能は既存台帳へ残したまま、必要になったときに同じ形式で個別化する。今回の個別化で完了基準やステータスは変更していない。

`check-handoff-issues.py` は対象ID・ファイル・リンク・コード/テスト位置・記録hashの整合を確認する。コード変更後のhash差は参照を見直す合図。実装や原版互換の合格を代行するものではない。

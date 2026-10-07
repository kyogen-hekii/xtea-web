# XF300を共通呼出に接続した区切り

以下は2026-09-20の区切りの履歴。R18の通常起動統合・リンク列呼出・20タブの呼出/返信の追加は [header-calls-runtime.md](header-calls-runtime.md) を参照（キー入力/U17等の別残件は維持）。

2026-09-20。「作業中の未コミット分を終わらせる」の対象は、停止時点のXF300変更10ファイル。見出し・明細を共通実行の一つの画面として保持し、子を開いて戻れるところまで仕上げた。**X-TEA全機能やM1全体の完了ではない。** 長期ゴールの残りをこの区切りにまとめない。

実装コミットは `53d37be`、原版比較は `e93dd07`。単体233件/31ファイル成功、Edge32ケースを確認（全体実行で31成功、旧importの応答待ち1件は変更せず再実行して成功）。型/lint/format・隔離ビルド・台帳/リンク検査も成功。コピー監査は47件中46件open/cancel・既存JavaImporter依存1件未対応・データ変更0。原本58表744件と版/ハッシュは不変。

検証したビルドを4317へ反映済み。[稼働中の専用動作例](http://127.0.0.1:4317/#/projects/b186b53f-4592-45f1-b650-de12b1f6227b/run)で子保存・復元・390px表示を確認した。原本の機能は実行していない。

## できるようにしたこと

- XF000および保持中のXF200ルールからXF300を開き、同じ接続・取引でHEADER/ADD/CALL/EXITを扱う。直接start APIでもXF300を受理する。
- 見出し、タブごとの検索・並び順・ページ、読取ルールのVMとvariantを子の表示中も保持する。ブラウザーの再読込ではサーバーが保持する待機画面を復元する。
- 見出しBR/AR・明細BR/ARのルールでInputDialog・子機能呼出を待ち、同じルールへ戻る。明細行のoldValueと見出しの項目束縛も検証する。
- DISABLED_TAB_LIST / DISABLED_BUTTON_LISTの消費、ボタンNumberとPosition、INITIAL_MESSAGE、編集可能フィルターがある場合の初期読込抑制を扱う。
- Editorで明細ボタンの番号・位置を変更し、保存・再読込・適用後の実行へ反映する。

動作例は [header-execution.json](../examples/header-execution.json)。取り込み・適用後、「見出し・明細の呼出」を開始する。初回だけ例の行を作成し、見出しの編集・タブ変更・検索・子からの復帰を試せる。例の名前・IDによる本体側の分岐はない。

## 契約と修正内容

| 対象 | 実装した振る舞い・確認した境界 |
| --- | --- |
| 終了コード99 | 閉じる/EXIT/子から終了のいずれでも99は共有commitを行わない。読取ルールが先に書いた値を別接続で確認し、取消されることを試験する |
| HEADER/CALL | 引数をコピーしINSTANCE_MODEを除去。HEADER子20、CALL子10/20で見出しを再読取。子30で親を閉じる。ボタンの制限は原版のタブsetupのタイミングで再構成 |
| ADD | 子が変更したparmMapを親へ戻す。親のreturnMapへ無条件コピーしない。子10で親コード更新・明細再読取。99を親99へ自動転記しない |
| 子例外/99 | ボタン呼出ごとにSAVEPOINTを作り、子の未確定変更を取り消して親とエラー表示を残す。明示commit済みの変更は残す。これはWebで検証した回復契約であり、原版例外時のDB全履歴の一致は未検証 |
| 明細検索 | `headerQuery`返信として実行する。検索途中のルールが対話を開くと、次の待機状態を同じreply APIで返す。通常の候補query APIへ迂回しない。再送・古いstepIdは既存の共通返信契約を使う |
| 読取ルール失敗 | 親自身の見出し/明細読取に失敗した場合はフレームを終了し、未確定分を取り消す。途中まで変わったVMを使って再検索しない。既に明示commitした分は保持する |
| ブラウザー | 復元GETが終わるまで入力を無効化。検索完了時にフォーカスを戻す。子から戻った際に検索を勝手に再実行しない。390pxでは表の内側を横スクロールする |

同期APIと保持画面でルール順序を二重実装しない。[application-runtime.ts](../packages/storage/src/application-runtime.ts) の `loadHeaderSteps` / `listRecordSteps` を既存のRuleStepsで同期/非同期に駆動する。同期の計算検索は従来の10秒制限を維持し、対話経路は入力待ちをCPU時間に数えず、ルールごとの実行時間・API回数制限を使う。

## 原版とテストへの対応

原版の根拠は [72ケースの比較](inventory/driver-header-execution-reference.md)。配布1.3.36と固定ソース1.3.34の該当配列が一致する。HEADER/ADD/CALLのMap変更3ケースは今回追加した。

| 試験 | 確認するもの |
| --- | --- |
| [application-header-execution.test.ts](../packages/storage/src/application-header-execution.test.ts) | 45制御ケース、3操作×5終了コード、99の未確定書込取消、ADDのMap追加/削除、異なるIDの複合キー、子確定後の例外、親XF200への復帰、読取ルール対話、再送/偽造、RETURN_TO、初期抑制 |
| [header-detail.test.ts](../packages/storage/src/header-detail.test.ts) | 既存の見出し・明細読取、異名複合キー、参照・検索、一括保存、競合・後半失敗の取消を維持 |
| [header-execution.spec.ts](../tests/e2e/header-execution.spec.ts) | 検索のフォーカス、タブ変更、子保存、復元GETを遅らせた入力制御、再読込、390px、Editor保存/適用、明細読取中のInputDialog |
| [header-detail.spec.ts](../tests/e2e/header-detail.spec.ts) | 通常起動の2ケースを維持。新しい共通経路が既存の通常画面を置き換えたとは扱わない |

コマンド・最終件数・対象コミット・コピー監査・稼働反映は [M1台帳のlatestVerification](milestones/progress.json) に記録する。全台帳の状態は変更せず、今回通った部分の証拠を追加する。

## この区切りの後に残ること

| 残件 | 次に直す箇所と判定 |
| --- | --- |
| キー不足時の入力・再試行 | HeaderInvocationのconstructorからキー取得を分離し、キー入力ダイアログ→存在しない行の再試行→取消を共通実行で試験する。今は不足を明示エラーにする |
| 明細行呼出・行返信 | `e839366`で取込済み。独立レビューは計11回、RV-01〜10/RV-12解消・RV-13表記訂正済み。RV-11は[ADR 0006](adr/0006-java8-floating-point-text.md)の承認済み仕様差。原版20ケース(processRow/RETURN_ROWS)を両版で比較し、KEYS/COLUMNS+ParmAdditional、行返信00+close、RETURN_ROWSの連結とRETURN_TO、NONE拒否を実装。残件: リンク列呼出(callLinkedFunction)、原版メッセージ文面、全タブのRETURN_ROWS組合せ |
| 全20タブ・タブ別再読取タイミング | [R17-tabs区切り](inventory/r17-tabs-verification.json)。377d676を独立2回で承認、M08との統合候補で全308単体/37file・全Edge50件成功。原版55入口ケース比較（list/clear本体とexecute初期ループ等は未計測）。内部行子再一覧の無効tab許可と最新returnMapも回帰。原版全GUI/全組合せの一致を意味しない |
| InitialReadCount・通常起動の全統合 | [R17](handoff/issues/R17.md)。InitialReadCountの明示拒否を維持。通常起動/リンク列呼出等は残件。キー入力はU17の共有boxing前提待ち。a522のprompt通信ECONNRESET原因も未確定 |
| フィルター内プロンプト | [G02.3](handoff/issues/G02.3.md)。同じ実行スタックへ接続するまで、この画面内の候補ボタンは無効化し理由を表示。直接入力は可能 |
| 通常起動の統合 | ApplicationRunnerのHeaderDetailRunner経路は既存機能を維持して残した。行編集・キー選択・XF310等を落とさず共通化してから一本化する |
| 構成ツリー、OUTPUT等 | 元の残件を維持。構成ツリーは拒否し、未対応ボタンは無効表示する |
| 全型/全イベント/全引数、Mac | [G02.1](handoff/issues/G02.1.md)、[S02](handoff/issues/S02.md)、[R30](handoff/issues/R30.md)、M1残件へ進む。今回の成功を全型・Macの互換へ換算しない |

停止時の [WIP記録](handoff/xf300-work-in-progress.md)、パッチ、snapshotは当時の証拠として残す。**仕上げ後のチェックアウトへ旧パッチを適用しない。** 各issueに追記したこの記録から、新しい修正箇所と既存テストを引き継ぐ。

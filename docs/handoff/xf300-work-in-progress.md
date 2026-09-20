# 停止中のXF300変更と、再開時の確認

**仕上げ後の案内:** この文書は停止時の差分と課題の記録。終了99、ADDのMap共有、子例外の回復、読取ルールの非同期継続を修正し、共通呼出の区切りを完成させた。[現在の実装・検証・残件](../header-execution-runtime.md) を先に読む。以下の「未検証」「途中」は停止時点を表す。旧パッチを現在のコードへ適用しない。


2026-09-20。基準コミット `a3518df`。ユーザーが「ちょうどいいところで一回止めて」と指示したため、以下の変更を作業ツリーに残して停止した。**機能完成としてのコミット・ビルド・配信はしていない。** 引継ぎ整理時の `tsc --noEmit` は成功。単体/E2E/原本コピーの再監査は、この変更に対して未実施。

## この変更で達成しようとしていること

G02.1/G02.2/G02.4を進めるため、XF000や保持するXF200からXF300を子として開き、同じ取引・実行スタックに参加させる。タブ、検索位置、ボタン制限を保持し、HEADER/ADD/CALLから子画面を開いて親へ戻れるようにする。既存の通常起動用HeaderDetailRunnerを表示できるだけでは、この条件を満たさない。

この区切りができても、明細行の呼出/返信、全イベント、XF110/XF310、全予約引数等は続く。現在の途中コードをM1の最終仕様として固定しない。

## 先に得られた原版の証拠

`a3518df`で [driver-header-reference.md](../inventory/driver-header-reference.md)、[JSON](../inventory/driver-header-reference.json)、[比較器](../../tools/reference-probe/DriverProbe.java)をコミット済み。

| 対象配列 | 件数 | 結果 |
| --- | ---: | --- |
| `binary.xf300Controls` / `pinned.xf300Controls` | 45 | 配布Driver1.3.36と固定ソース1.3.34で一致 |
| `binary.xf300Actions` / `pinned.xf300Actions` | 24 | 同上 |

元のfetchHeaderRecord、タブ別ボタンsetup、doButtonAction、closeFunctionとSession.commitを実行。一時Derbyと実Swingコンポーネントを使う。窓・カーソル・メッセージ表示、見出しの表/フィールド/イベント、子の返却値、明細の実読取は注入している。GUI全体や全ルールの比較ではない。

重要な観測結果:

- タブ指定は0始まり。`+1`/`01`/数値1を受理、空白付き・小数・非数値・範囲外は失敗。
- DISABLED_TAB_LIST/DISABLED_BUTTON_LISTは見出し読取後にparmMapから消費する。呼出開始時のreturnMapには残る。次の読取でルールが再設定しなければ制限は解除される。
- ボタンは選択DetailのButton定義を使う。番号Numberと位置Positionを分け、番号の空白を勝手にtrimしない。
- 見出しの再読取だけでは表示中のボタンを再設定しない。タブのsetup時に制限リストが反映される。状態の更新時点を混同しない。
- HEADER/CALLはparmMapのコピーからINSTANCE_MODEを除去し追加引数を設定。ADDはparmMapをそのまま子へ渡す。
- HEADER子20、CALL子10/20は再読取して親コードも更新。HEADER/CALL子30は親30で終了。ADD子10は親10と明細再読込。それ以外のADDのコードを親へ自動転記しない。
- EXITはRETURN_TOを空文字にする。closeFunctionは99以外で共有commit、99ではcommitしない。
- XF300の`FOCUS_TAB`はCtrl+Tのアクション名。予約引数として読む証拠はなく、比較で同名引数は残った。M1の予約引数一覧をこの型へ機械的に実装しない。

RETURN_TOの全宛先、行ダブルクリック、複数行返信、全タブ無効時のexecute全体、XF310はこの69ケースに含まれない。JSON全体の既知差分は動的候補3パスとCheckListにもあるため、全体のfalseと今回の配列一致を区別する。

## 途中変更のファイル

| ファイル | 書いた内容 | 現在の扱い |
| --- | --- | --- |
| [execution.ts](../../packages/model/src/execution.ts) | HeaderDialog、headerTab/headerButtonの返信種別 | 型チェック成功、意味の検証は未実施 |
| [header-controls.ts](../../packages/model/src/header-controls.ts)（新規） | タブ引数の消費、明細ボタンの番号/位置、呼出文字列の解析 | 原版JSONに対応する試験をまだ追加していない |
| [index.ts](../../packages/model/src/index.ts) | 上記の公開 | 同上 |
| [application-rule-execution.ts](../../packages/storage/src/application-rule-execution.ts) | parmMap/returnMap置換用メソッド | 寿命と親子呼出への影響を確認する |
| [application-runtime.ts](../../packages/storage/src/application-runtime.ts) | HeaderInvocation。見出し、タブ、ボタン、検索条件、子の戻りを保持 | 同期ルールのまま。機能試験なし |
| [application-execution.ts](../../packages/storage/src/application-execution.ts) | XF300のinvoke分岐、待機ループ、返信検査、検索用SAVEPOINT | 終了時のcommit等に修正すべき差がある |
| [HeaderDetailRunner.tsx](../../apps/web/src/HeaderDetailRunner.tsx) | DetailTableをexport、外部loadPageと初期検索条件を受理 | 既存の通常画面にも影響するため回帰確認必須 |
| [ExecutionHeader.tsx](../../apps/web/src/ExecutionHeader.tsx)（新規） | 共通呼出内の見出し/明細モーダル、タブ/ボタン、検索 | 行呼出/行返信は未対応表示。未実行 |
| [ScriptLauncher.tsx](../../apps/web/src/ScriptLauncher.tsx) | 新ダイアログの描画・返信 | 復元中の入力制御と組み合わせて確認する |
| [studio.css](../../apps/web/src/studio.css) | 見出し画面の幅・fieldset・タブの表示 | desktop/390pxの目視は未実施 |

通常起動側のApplicationRunnerは変更していない。現時点では新旧2経路が残る。共通呼出の仕上げ後、既存機能を失わない形で統合する作業が必要。

## 再開時に優先して直す・検証する箇所

以下の「コード上の差」は原版比較と途中コードを読んで確認したもの。Web側の再現テストが通ったことを意味しない。「要検証」は仮説であり、失敗と断定しない。

| 優先度 | 項目 | 根拠と次の作業 |
| --- | --- | --- |
| 最優先 | **コード上の差: 99でもcommitする終了分岐** | `ApplicationExecution.header`のcancel/EXIT/子からの終了は無条件commit。原版closeFunctionは99でcommitしない。先行書込＋returnMap99＋終了→別接続の値で、修正前に失敗する試験を作る |
| 最優先 | **明確な未実装: 読取ルールの非同期継続** | HeaderInvocationは通常のRuleExecution＋同期loadHeader/listRecords。原版ルールのcallFunctionやInputDialog待機には接続していない。安易にルールを飛ばさず、RuleSteps/Asyncと実行フレームの設計を詰める |
| 最優先 | **要検証: ADDによるparmMap変更の伝播** | 原版ADDは同じMapを渡す。途中コードはコピーし、子の返却parametersを親へ反映していない。比較器の子で引数Mapを実際に変更するケースを追加し、期待する共有範囲を固定する |
| 最優先 | **要検証: 子例外/99後の親の状態** | 途中コードの子invoke例外は外側へ抜ける。原版ボタンには例外を表示して親を残す経路がある。failedChild、既に確定した変更、未確定変更の扱いを同時に検証する |
| 高 | **明確な未実装: キー不足時のキー入力** | 現constructorは引数にキーがなければ即失敗。原版にはキー入力/再試行/取消がある。修飾キー、0/空文字、存在しない行、複合キーを含める |
| 高 | **明確な未実装: INITIAL_MESSAGEと明細初期読込条件** | 初期メッセージの消費、InitialListing/InitialReadCount等の条件をまだ共通経路へ移していない。表示直後の自動読込で未対応指定を無言に無視しない |
| 高 | **明確な未実装: 明細行からの呼出/返信** | ExecutionHeaderは未対応と表示し、onOpenを渡していない。KEYS/COLUMNS、追加引数、RETURN_ROWS、親の見出し値、返却値の型と順序を比較して接続する |
| 高 | **要検証: 子から戻った後のタブとボタン** | readは制限を再取得するがボタンのsnapshotをすぐ再構成しない。原版のタイミングを意識した途中実装。再読取で現在タブが無効になる場合、全タブ無効、再選択も確認する |
| 高 | **要検証: 検索条件/ページと読取副作用** | queryでSAVEPOINT・session退避・dirty判定を追加。失敗時のDB、採番、監査、VM/variant/field状態、古いstepIdの遅延応答を確かめる。UI再mountが不要な再読取を起こしていないかも確認 |
| 高 | **要検証: HEADER/ADD/CALLの引数の意味** | 原版通りのMapを渡すことと、Webの親子キー対応による入力補完を混同しない。異なる親子キー名を本体で推測して追加しない。空トークン、追加引数、INSTANCE_MODEを検証 |
| 中 | **要検証: フィルター内プロンプトの経路** | 再利用したDetailTable/MetadataFiltersが通常APIを使う経路を確認。未確定親データが必要な検索を別接続へ逃がして「共通取引対応」としない |
| 中 | **未完了: 通常起動への統合** | ApplicationRunner→HeaderDetailRunnerと共通フレームは別経路。元の行編集・見出し選択・XF310・検索機能を落とさずに統合する |
| 中 | **未検証: 操作・表示・診断** | Ctrl+T、ESC、無効タブ/ボタン、全タブ無効時の説明、390px、編集中の再読込。無効操作のAPI偽造も拒否する |

構成ツリーは途中コードで明示拒否。OUTPUT/RETURN_ROWS等の未対応ボタンも無効表示。これは最終的な対象外指定ではなく、後続残件として維持する。

## 次の作業順

1. `git status`と[パッチ](xf300-work-in-progress.patch)・[スナップショット](snapshot.json)を照合する。既に存在する変更を消さない。引継ぎ後に他者が触った部分があれば先に差分を読む。
2. 原版69ケースを読み、上表の最優先項目をテストへ落とす。必要な原版ケースを追加する。特に終了99とADDのMap共有を、Webの都合で期待値変更しない。
3. `header-controls.ts`を原版45ケースに照合するテストを作る。番号と位置、空要素、空白、範囲外、旧XMLからの番号復元、未対応ボタンを含める。
4. `application-header-execution.test.ts`等の専用試験を追加する。任意ID、異なるキー構造でXF000→XF300→XF200/XF000を操作し、親の未確定書込、子確定、親取消、再送、改ざんを検証する。
5. 必要な修正と非同期継続を実装する。既存XF200のRuleSteps・境界管理を再利用し、似た別エンジンを作らない。現在のHeaderInvocationを維持すること自体を目的にしない。
6. ブラウザーで検索→タブ変更→子入力→親復帰→再読込→終了を操作する。専用動作例を作り、Editorでボタン番号/タブを編集・保存・適用して結果を確かめる。
7. 関連単体、型/lint/format、全体試験、隔離ビルド、Edgeを順に確認する。HeaderDetailRunnerを再利用する既存2ケースも回帰対象。
8. 原本コピーを監査し、適用範囲・未対応・業務上の拒否を分ける。**稼働中原本の機能は実行しない。**
9. 実装・UI・検証をレビュー可能なコミットに分ける。G00/G02/G04/G08と該当機能IDの証拠を更新。69ケースの追加は停止時点のprogress.jsonにはまだ追記していないため、その記録も行う。
10. 検証したビルドを安全に反映し、専用動作例と原本不変を確認する。次にXF310/XF110等へ接続を広げる。M1全体をここで完了扱いしない。

## 最低限そろえるテスト表

| 軸 | ケース |
| --- | --- |
| 入力・制限 | 修飾/非修飾の複合キー、キー不足、0/空値、無効タブ番号、空白、全タブ無効、同じNumberの別Position、重複Position |
| 呼出 | HEADER/ADD/CALL、子00/10/20/30/99、追加引数、INSTANCE_MODE、RETURN_TO自己/祖先/MENU、子例外 |
| データ | 親の先行書込が子保存/正常closeで確定、99 closeで未確定分を確定しない、子確定後の親rollback、後続例外でも確定済み履歴/版が一致 |
| 寿命 | Header/Detailルールのvariant/oldValue、対話待ち、同一VMの継続、タブ・検索・ページの復帰、更新後の再読取と制限再設定 |
| API | 無効ボタン/タブの偽造、別run/古いstepId、同一返信再送、異なる再送内容、定義版競合、非表示値の改ざん |
| UI | 1440px/390px、Ctrl+T/ESC、復元GETを遅延させた入力制御、失敗時の入力保持、通常HeaderDetailRunnerの回帰 |

この表は次の区切りの検証入口で、原版全互換の受入表の代わりではない。

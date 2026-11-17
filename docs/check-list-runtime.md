# 複数チェック選択

S24 の実装範囲（batch 1020b3 全5条件の実装完了）: 保持する XF000 / XF100 / XF110 / XF200 / XF290 / XF300（見出し・明細）/ XF310 / XF390 のルールから `session.getCheckListDialog()` を開く。定義内のスクリプトで動作し、アプリケーションの名前や ID による本体分岐はない。`examples/check-list.json` はインポート用の例。

## 公開 API と寿命

`clear`、`addRow(key,text)` / `addRow(key,text,isSelected)`、`sortList()` / `sortList(isAscent)`、`setWidth`、`request`、`getRowCount`、`setListSelected`、`getListSelected`、`isSelected` を扱う。

- 初期選択、昇降順、表示順の `;` 連結、空選択/取消/ウィンドウを閉じる操作の -1、空でない結果の 0 を保持する。
- 同じキーは無視。同じ表示名に別キーを追加すると置換。キーのみ Java String.trim（U+0000〜U+0020）を適用し、表示名の空白は保持する。置換で外れたキーは後から再追加できる。
- 空キー/キー内 `;` も原版の文字列契約に従う。`isSelected` は結果を `;` でトークン化するので、キー内 `;` をエスケープしない。
- request 開始時に結果を空にし、確定/取消で候補と初期選択を消す。clear は選択結果、整列方向、幅を消さない。
- 配布 Driver 1.3.36 の getRowCount は直前の表示件数を返す。初回表示前は 0、clear/確定/取消後も直前の表示件数。固定ソース1.3.34との測定済みの版差は[原版比較](inventory/driver-checklist-reference.md)を参照。
- 未ソートの Java HashMap 列挙順は仕様上未定義。Web は明示的に追加順（同名置換は同じ位置）とし、勝手な整列はしない。明示 sortList は Java と同じ UTF-16 比較で整列する。HashMap のバケット順そのものの再現は主張しない。

状態はクライアント/プロジェクトの実行セッションに所属し、親子 VM と次回実行で共有する。DB/属性の rollback で UI 状態を巻き戻さない。セッション終了・定義版変更では新しい状態にする。他クライアントへ混線しない。サーバー再起動を跨ぐ VM/対話状態の保存はない。

## ブラウザーと検証境界

setWidth は既定 300px の要求幅として DTO に保存し、ブラウザーではビューポート幅 - 32px を上限にする。正の Java int 範囲の整数だけを受理し、不正値はルールのエラーとして表示する（原版の無検査 setter を安全な入力検査へ置換）。

検索、ネイティブチェックボックス（Tab/Space）、選択件数、確定/取消、Escape/閉じるボタンを提供する。検索で隠れたチェックも保持し、結果はサーバーで元の表示順に戻す。

ブラウザーの未送信チェックは sessionStorage に project/run/step 単位で保存する。再読込時は提示したキーとの積集合に戻し、不正・重複キーを除く。空選択も復元する。成功した回答で step が変わるとドラフトを消す。保存が拒否された環境ではサーバーの初期選択へ戻す（任意のブラウザー記憶領域は対話の権威ではない）。別タブ/別端末へのドラフト同期や再起動復元ではない。

サーバーは所有者、定義版、stepId、提示キー、重複、余分な action/values、および別画面用の choice/source/query/selection/selections（取消時も含む）を検査する。同じ stepId の同じ回答は以前の結果へ再送でき、異なる回答は拒否する。全体中止・期限切れは待機を解除し候補を消し、共通取引の規則で未確定 DB 変更を戻す。

候補/回答の 200 件制限は撤去した。260 件の全選択を境界 schema / VM / ブラウザーで試験する。キー128文字、表示名1000文字、タイトル1000文字、および共通 VM のメモリー/実行時間/API 回数制限は継続する。候補件数そのものの新たな制限は追加しない。

## 保持する runtime と共通取引

共通 `ExecutionRun.control('checklist')` は保持 XF000/100/200/300 で使用する。XF100 の非対話 records GET はルールの待機を提供する経路ではない。UI/保持実行の selectionQuery は待機できる。

R09–R11 XF110 と R20 XF310 の保持実行は統合済み。`Execution.batch/aggregate` の非同期 `RuleExecution` は同じ RuleControl に接続する。XF110 の BU/AU、バッチ表 BC/AC、生成レコードの子機能、XF310 の見出し BU/AU と明細 AU からチェックリスト待機・回答・復元できる。従来の XF110 待機→PREV→NEXT の提示行・選択・draft 保持も維持する。同期 records GET / aggregate API に人の入力待ちを追加したわけではない。

S08 の接続単位 `TableEvaluators` が原子更新の SAVEPOINT を保持し、Evaluator の BC/AC → 子 XF000 → 入れ子 Evaluator → チェックリストの待機も同じ共通制御を使う。子 VM の明示 commit/rollback は原子更新内では拒否する。CHECK / insert(true)、失敗、全体中止、親の明示 rollback は行・履歴・版を戻す。共有Session属性は実行済みスクリプトのメモリ効果として残す（FIX-1113b）。待機中の未公開属性・独立HTTP初期化の境界は別に維持する。通常の共有取引境界は S09 の契約に従う。AUTO_NUMBER の独立確定済み予約は失敗後も保持する（S16 の既存契約）。チェックリスト自身の session 状態は業務 rollback と分離する。

`application-check-list-retained.test.ts` と `application-check-list-grouped.test.ts` は普通/共通子、前後の待機、候補、選択順、CHECK、取消、例外、共有確定/取消、restore/replay、履歴/版の不変性と一回だけの保存を試験する。専用 E2E は両保持 owner と入れ子の各待機で再読込し、未送信選択と編集 draft を維持する。

R22 のネイティブ XF310 見出し DELETE owner も統合済み。削除確認後のキュー済み明細 BD/AD、見出し BD/AD と共通子のチェックリストは同じ保持 VM / RuleControl を使う。`application-check-list-delete.test.ts` は2つのキー構成で普通/共通子の CHECK・確認取消・選択順・restore/replay・一度だけの保存、全7待機地点の取消/全体中止/例外、明示 commit/rollback の境界を試験する。業務行・履歴・版トークンは未確定変更だけを戻す。共有Session属性は戻さず、明示 commit 済みの明細削除/副作用は後続 AD 失敗や親 rollback でも保持する。専用 E2E は両定義で各待機を再読込し、選択と削除 draft を維持して保存/取消/例外/commit/rollback を試験する。見出し DELETE は全表示行の自動 cascade ではなく削除キューを使う（R22 の source 契約）。

XF290（R15/R16）も統合済み。`readReportRecord` の BR/空、AR/BR()、AR/BR(party)、AR/AR(party)、AR/AR() と共通子のチェックリスト待機を同じ RuleControl で継続する。`application-check-list-report.test.ts` は直接/共通呼出、Web単一キー/インポート後編集した複合キーの2定義で、提示行・表示順・選択/取消・VM項目/variant保持・restore/replay・不正回答拒否・各待機地点の例外/全体中止、CHECK、共有commit/rollbackと正常report closeの確定を試験する。ブラウザーは各待機で未送信Alpha/Betaの選択を再読込し、行・履歴・版・Session属性の境界を観測する。チェックリスト自身の結果は業務rollback/CHECKでも巻き戻さない。

タスク再開文の「AS」はXF290のネイティブ段階ではない。原典XF290.java:645,675–706はBRとARの参照前後のみで、現在のruntimeもAR/AS()を明示拒否する。専用回帰試験で拒否を確認し、架空のAS待機を実装/網羅扱いにしない。

XF390（R23/R24）も統合済みで、チェックリストの未接続ownerは残らない。見出しBR/AR・参照前後、各独立明細の行BR/AR・参照前後、共通子、繰返しrequest、出力途中の待機は同じRuleControlを使う。FILE_NAMEは明細読取前に付くが、待機中のPDF公開を意味しない。原典XF390.java:818–1017,1143–1214にASや追加の出力イベントはない。AR/AS()は明示拒否を試験し、架空のイベントを作らない。

`application-check-list-header-detail-report.test.ts`の123件と専用E2Eの22件は、Web単一キー/ネイティブインポート後編集した複合キーの2定義で、全17待機地点の提示・選択/取消・項目/oldValue/variant/Map保持・restore/replay・不正回答拒否、例外/全体中止、CHECK、明示commit/rollbackとreport closeを検査する。別SQLite接続から業務行・履歴・版とSession属性の未確定/確定境界を確認する。report close後の親待機中はPDF非公開で、親の失敗/中止はPDFを破棄するがcloseで確定済みの業務変更は戻さない。実PDFのヘッダー/2明細/末尾footerの選択値もダウンロードして確認する。

ネイティブcancelWithMessageは外部の全体中止とは異なる。見出しBR内の取消は残る見出し段階を終えてPDFなしの01、明細BR内の取消は後続行/ブロック/footerまで完成したPDF付きの01となる（原典XF390.java:179–185,493–565,835–1017）。チェックリストrequestの取消自体は-1で、ルールが継続/失敗を決める。UIの選択結果/件数は業務rollback/CHECKと独立して保持する。新しい専用取引エンジンやサンプル固有分岐はない。

## 証拠

[S24 条件マッピング](tasks/S24-evidence.md)を参照。原版 request/確定/取消の7ケースは保存済み測定 JSON と2つの異なる定義で照合する。実 Swing GUI の全操作、配布版の全呼出スタック、Mac 操作は未検証。独立レビューはこの実装作業の範囲外。

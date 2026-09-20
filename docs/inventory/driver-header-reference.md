# XF300のタブ・ボタンと子呼出

2026-09-20。配布Driver 1.3.36と固定ソース1.3.34を、同じ比較器と一時Derbyで実行した。[採取結果](driver-header-reference.json)の `xf300Controls` 45ケース、`xf300Actions` 24ケースは2版一致。全体の差分欄には以前からの動的候補・チェックリストの版差も含まれる。

## 観測した契約

- `fetchHeaderRecord`は読取後に全タブを有効に戻し、`DISABLED_TAB_LIST`の0始まり添字を無効にする。Javaの整数解析で、+1/01/数値1は受理、空白付き・小数・非数値は失敗、範囲外は失敗。カンマの空要素は飛ばす。
- タブ指定と`DISABLED_BUTTON_LIST`はparmMapから消費する。returnMapは呼出開始時のコピーで、これらの引数が残る。次の見出し読取時にルールが再設定しなければ制限リストが解除される。
- `setupFunctionKeysAndButtonsForTabIndex`は選択したDetailのButtonだけを使い、Positionに配置しNumberで無効化する。Numberの空白を削らない。同じ定義が3タブにあっても各タブで適用される。
- 見出しを再読込しても表示中ボタンの再設定はその場では行わない。タブの再設定時には新しい制限リストを反映する。全タブ無効でもsetupメソッド単体はボタンを構成する。全タブ無効時のexecute/GUI全体は今回の比較範囲外。
- HEADER/CALLはparmMapのコピーからINSTANCE_MODEを除き、定義内の追加引数を入れて子を呼ぶ。ADDはparmMapを渡す。消費済み無効指定は子へ渡らない。
- HEADERの子20、CALLの子10/20で見出しを再読込し親のコードを更新する。HEADER/CALLの子30は親30で閉じる。ADDは子10で親10と明細再読込、それ以外では親コードを維持する。99を親コードへ自動転記しない。
- EXITはRETURN_TOを空文字にして閉じる。`closeFunction`は99以外で共有commitし、親の先行書込も後からのrollbackでは消えない。99のcloseではcommitしない。

## 観測範囲と制約

比較器は元のfetchHeaderRecord、タブ別setup、doButtonAction、closeFunctionを呼び、Swingのタブ/ボタンとSession.commitを使う。窓の表示・カーソル・メッセージ表示、ヘッダー読取の表/項目/イベント、子処理の返却値、明細の実読取は注入する。子呼出の引数・戻り値・再読取後の状態と別接続からのDB値を採取した。

execute全体、GUIイベント順、実ルール、行ダブルクリック、RETURN_ROWS、構成ツリー、全明細再読込、XF310は未比較。これだけでXF300の互換完了にしない。

固定ソースXF300.javaのexecuteでは最初の有効タブを選ぶ。`FOCUS_TAB`の出現はCtrl+T用のInputMap/ActionMap名であり、parmMap読取ではない。比較でも同名引数2は消費されず残る。M1の「FOCUS_TABを予約引数として実装」という前提は、この型では訂正し、タブへのキーボードフォーカス操作と他型の調査を残す。

再実行は `tools/verify-driver-reference.ts`。入力ファイル、ライブラリ、比較器のSHA256はJSONに収録。Javaは調査用の隔離環境だけで使い、Web実行へ追加しない。

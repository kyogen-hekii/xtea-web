# XF200ボタン番号・無効指定の原版比較

2026-09-20。配布Driver 1.3.36と固定ソース1.3.34の35ケースが一致。証拠は `driver-button-reference.json` の `xf200Buttons`。元のXF200.fetchTableRecord / setupFunctionKeysAndButtonsとButtonActionを実行した。

## 条件と結果

DISPLAY/EDIT/ADD/COPY/INQの5指定 × 無効指定なし、空文字、2、2,3、2, 3、,,2,,99、整数2の7値を比較した。ボタン番号2/3/5/8/10を配置位置4/1/2/3/6へ割り当て、番号と位置を区別する。

- DISABLED_BUTTON_LISTはNumberに対応し、PositionやXMLの行番号ではない。カンマの空要素は飛ばすが、前後空白は削らない。2, 3では2だけが該当し、未知番号は無視する。
- 引数はMapに残る。数値の整数2もtoStringにより2として扱われる。
- ADDはCOPY/DELETEを出さず、INQはEDIT/COPY/DELETEを出さない。EDITはCOPY/DELETEを隠す。
- DISPLAYから実doButtonActionSetEditMode / SetCopyModeも呼び、変更・複写への移行後にCOPY/DELETEが隠れ、無効状態が維持されることを確認した。COPYをsetupメソッドへ直接渡すケースと区別する。
- CHECK/Enterは番号付きEDITボタンとは別のActionMapに登録される（固定ソース確認）。ButtonActionの実行はJButton.doClickを経るため、無効ボタンのリスナーは呼ばれない。試験では可視ボタンだけを操作した。

## 初回相当の順序差

番号配列が空の状態でfetchTableRecord→setupFunctionKeysAndButtonsを実行すると、無効指定があってもボタンが有効なままになる。番号設定後のfetchTableRecordでは指定どおり無効になる。原版executeの固定ソースでも前者の呼出順を確認した。Webの扱いは [ADR 0005](../adr/0005-deterministic-button-restrictions.md) に分けて記録する。初回相当の結果を全体の完全なGUI起動試験とみなさない。

## 比較の限界

Swingコンストラクター/ネイティブ窓を省略し、JPanel/JButtonとButtonActionを用意した。項目群は空、主表SELECTは一時Derbyの既存行へ固定、参照読取/イベント/入力検査/フォーカス/タイトル表示はアダプター。原版のボタン設定・番号比較・有効状態・モード移行メソッド自体を実行し、処理をコピーして期待値を作っていない。実execute全体、再利用プール全体、実キーボードイベント、XF300/310、ボタンCALL/帳票は未比較。原本JAR/ソースは比較前後で不変。

# RETURN_TOとNULLボタンの原版比較

2026-09-20。配布Driver 1.3.36と固定ソース1.3.34を一時DerbyとNashornで比較した。追加16ケースは両版一致。証拠は`driver-return-routing-reference.json`の`returnRouting`と`xf100NullReturns`、比較器は`tools/reference-probe/DriverProbe.java`。

## 子呼出からの復帰：10ケース

ROOT(XF000)→MIDDLE(XF000またはXF200)→LEAFの戻り値を段階的に渡し、空・MIDDLE・ROOT・MENU・UNKNOWNの5指定を比較した。実`callFunction`をNashornから呼び、後続スクリプトの実行とMap、元のcloseFunctionによる終了ログ、未確定DB行の取消を観察した。

- XF000は子のRETURN_TOを処理する。自分のIDは削除し、別の非空IDなら終了処理を呼ぶ。空はそのまま保持する。
- 終了処理を呼んでも、`callFunction`の後に書かれたスクリプトは実行される。RETURN_TOは例外によるスクリプトの即時中断ではない。
- XF200のスクリプトAPI`callFunction`は子のMapを受け取るだけで、RETURN_TOを処理しない。元メソッドにはreturnTo呼出がない。スクリプトは継続し、親画面はユーザー操作を待てる。
- ROOTまで届いた自分宛IDは消える。MENU/UNKNOWNは残る。原版は戻り先IDが呼出スタックに実在するかを検査しない。
- XF000の終了処理で共有取引は自動確定されず、親が置いた未確定行はrollbackで消える。

子の実行は固定した返信Mapで置換し、MIDDLEとROOTは順に実行する。完全な入れ子GUIや原版フレームの同時保持試験ではない。Swingコンストラクターを省略し、背景メッセージ/終了ログのSessionメソッドを記録アダプターに置換した。XF000のcallFunction/returnTo/closeFunction自体は原版を実行している。XF200のボタンCALLやPROMPT_CALLのreturnTo処理は別経路であり、本比較のスクリプト呼出と混同しない。

## NULLボタン：6ケース

実`XF100.doButtonAction("NULL")`、`closeFunction`、`Session.commit`を実行した。ParmTypeのKEYS/COLUMNS×事前RETURN_CODEの00/10/99を比較する。

- KEYSは非修飾のキー、COLUMNSは修飾した全列へ型の空値を返す。数値は整数0、文字列/日付/時間は空文字。実DBのNULLそのものとは異なる。
- RETURN_CODEを変更しない。RETURN_ROWSで10になった後のNULLも10のままであり、KEYSなら既存の非キー返信値は残る。
- RETURN_TOの有無/宛先判定を経ずに一覧を閉じる。MapにあるMENUは保持する。
- コード99以外は共有取引を確定する。親が置いた未確定行も後のrollbackで消えない。99なら確定しない。

列の型・キー・Mapを注入し、ネイティブ窓操作と描画/終了ログだけを置換した。データは新規一時DBのみ。原版のボタン配置・無効指定・全型・全イベントは対象外。99からのNULLはメソッドを直接呼ぶ比較で、Webの通常操作で到達できることの証拠ではない。原本JAR/ソースのハッシュは比較前後で不変。

Web適用範囲と残件は[戻り先と空値返信](../return-routing-runtime.md)を参照。

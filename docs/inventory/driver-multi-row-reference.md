# XF100 RETURN_ROWSの原版比較

配布Driver 1.3.36と固定ソース1.3.34の`XF100.doButtonAction("RETURN_ROWS")`を6ケース実行。結果は両版一致。
証拠は`driver-multi-row-reference.json`、`tools/reference-probe/DriverProbe.java`。
列定義・行データ・チェック状態を注入し、実TableModelReadOnly/XF100_RowNumberを使う。画面の作成・SQL読取は対象外。
メッセージ描画とカーソル操作を置換し、closeFunctionは呼出履歴だけを記録する。共有取引の原版確定はこの比較に含めず、XF100.closeFunctionのソース根拠と既存Session確定比較を使う。

## 結果

- 複数行は列ごとに表示行の順序で`<ListSeparator>`連結し、RETURN_CODE=10になる。ParmTypeのKEYS/COLUMNS切替とは別。
- 各返信の冒頭で全列を空にする。2回目の返信は前回結果を置き換える。
- 先頭の空値には区切り文字が付かない。列ごとに空判定するため、空値を含む列とID列で項目数が一致しないことがある。この癖も元メソッドで確認した。
- RETURN_TOなしは閉じない。自画面IDはRETURN_TOを消して画面を保持する。別画面IDはcloseFunctionを呼ぶ。直後のEXITは保持した返信値を変更しない。
- 選択0件でメソッドを直接呼ぶと空列と10を返すが、通常UIは返信ボタンを無効にする。Web APIも0件は拒否する。

選択2件、空文字、自画面、呼出元、選択0件、返信のやり直しを比較した。
プローブの列値は文字列（小数は`999999999999999999.99`と`0.00`）を注入する。列の型変換/NULL正規化は別の[63ケース比較](driver-column-value-reference.md)で記録した。実DBドライバーからの読取は引き続き未比較。
隠れたキー・OrderBy列の追加は公開XF100.setFunctionSpecificationsのソースで確認した。
全体JSONには既存の項目API3点とgetRowCountの版差も含まれるため、comparedBehaviorEqualはfalse。

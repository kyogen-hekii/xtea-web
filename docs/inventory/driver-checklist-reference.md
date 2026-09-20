# CheckListDialogの原版比較

配布Driver 1.3.36と固定ソース1.3.34の実メソッドを、専用プローブで比較した。
証拠: `driver-checklist-reference.json`、`tools/reference-probe/DriverProbe.java`。
原本JAR・ソースのハッシュ、Java環境、プローブのハッシュをJSONに保存し、原本が不変であることも検査する。

## 比較範囲

`XFCheckListDialog.addRow` / `clear` / `sortList` / `setListSelected` / `request` / 確定・取消 / `getListSelected` / `isSelected` / `getRowCount`を呼ぶ。
Swingコンストラクターは迂回し、実JList/DefaultListModel/JCheckBoxを注入する。requestの候補生成と初期選択は原メソッドを実行する。
ウィンドウ位置・サイズ・表示だけを置換し、表示時に選択操作を注入して原版の確定・取消ハンドラーを呼ぶ。
GUIの実キーボード/マウス、ウィンドウ終了イベント、画面全体の呼出スタックの比較ではない。業務原本DBは開かない。

7ケース: 初期選択と昇順、明示初期選択と降順、clear後の再使用と順序維持、空選択、取消、重複キー/同名候補/空白、空キー。

## 結果と版差

選択候補・順序・初期チェック・戻り値・選択キーは両版一致。選択キーは画面の順序で`;`連結する。
確定・取消で候補と初期選択を消す。clearは選択結果と並べ替え方向を消さない。request開始時に選択結果を空にする。
空選択と空キーだけの確定は-1、取消も-1。通常の選択は0。
同じキーの再追加は無視し、同じ表示名に別キーを追加すると置き換わる。キーだけJava String.trimを適用し、表示名の空白は保持する。

`getRowCount`に版差がある。配布版1.3.36は最後に表示したlistModelの件数を返し、初回表示前は0、確定後やclear後も直前の件数を返す。
固定ソース1.3.34は次に表示する候補Mapの件数を返す。javapでも配布版がDefaultListModel.sizeを呼ぶことを確認した。
Webは配布版1.3.36を互換対象とする。新規ルールで件数が必要な場合は候補生成時の件数を保持できる。

未ソートのHashMap列挙順は互換対象として固定しない。Webは追加順で表示し、sortList指定時はJavaと同じUTF-16文字列比較で整列する。
既存の項目API差3点も総合プローブに含まれるため、全体のcomparedBehaviorEqualはfalse。

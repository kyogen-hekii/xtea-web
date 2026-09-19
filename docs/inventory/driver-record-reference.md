# XF200の更新処理と共有取引の原版比較

2026-09-20。G00/G02の部分証拠。[実行結果](driver-record-reference.json)に配布Driver 1.3.36、固定ソース1.3.34、JAR/ソース/比較ハーネスのハッシュと結果を保存した。

## 比較方法と範囲

[比較ランナー](../../tools/verify-driver-reference.ts)と[ハーネス](../../tools/reference-probe/DriverProbe.java)で、元の`XF200.doButtonActionUpdate`を実行する。GUIコンストラクターは省略し、専用SQL、検査結果、イベント、画面終了、commit/rollbackのアダプターを注入する。書込は実際のXFTableOperatorと新規一時Derbyを通す。更新前に呼出元の未確定行も追加し、単票終了後に呼出元からrollbackして残る値を確認する。

元の更新ボタン処理の分岐と呼出順を検証している。実画面の全初期化、項目検査・スクリプトエンジン・Session内部・入力操作を一括して検証したものではない。原本JAR/ソースを変更せず、既存の業務DBを開かない。調査用の隔離Temurin JDK 8を使い、Webの通常実行・テストにはJavaを要求しない。

```powershell
node --import tsx tools/verify-driver-reference.ts "$env:LOCALAPPDATA\XTeaLab" .scratch/inventory-sources/XeadDriver-6c077773b74c6d7dbcc253835cf8d347e4ffb1ef .scratch/m1-reference/record-actions.json
```

## 更新処理で両版が一致した結果

| ケース | 元の処理が呼ぶ順序 | RETURN_CODE | 呼出元rollback後 |
| --- | --- | --- | --- |
| 保存 | エラー解除→BU→キー検査→書込→AU→commit→終了 | 20 | 単票の更新と呼出元の先行書込がともに残る |
| 検査のみ | エラー解除→BU→キー検査 | 21 | 単票の更新なし、呼出元の先行書込は戻る |
| 検査で拒否 | エラー解除→BU | 21 | 同上 |
| AUで終了状態 | エラー解除→BU→キー検査→書込→AU→rollback→終了 | 21 | 単票と呼出元の先行書込がともに戻る |

保存は単票だけの部分確定ではなく、共有する取引を確定する。その後の呼出元の失敗で確定済みの変更まで消してはならない。Webの[単票呼出](../record-execution-runtime.md)も保存時に共有取引を確定し、その後の処理用に新しい取引を開始する。

JSON全体の`comparedBehaviorEqual`はfalse。以前の[動的候補APIの版差3点](driver-field-reference.md)が含まれているためで、今回の`xf200Actions`の4ケースは両版で一致する。

## 固定ソースから確認した別の規則

固定ソースの`XF200.java`では、起動モードと初期検査は350〜433行付近、参照読込は1320〜1390行付近、追加は1568行付近、更新は1674行付近、削除は1772行付近。

- EDITは主表読込・AR後に初期BU、ADDは初期BCを実行する。キー付きADDは元行を読み込むため、単純な新規追加と同一扱いできない。
- 参照項目はBR(alias)の後で初期化し、物理項目を読み込んでAR(alias)へ進む。したがってBR(alias)で設定した参照先の仮想値も消える。主表のBRで計算した仮想項目とは順序が異なる。原版PROMPT_LIST項目の初期化除外は別途対応が必要。
- 追加成功10・削除成功30、照会終了01・編集取消21・追加取消11を返す経路がある。これらは今回の更新処理4ケースのバイナリ比較には含めていない。

## 未検証・Web側で保護している動作

子画面の取消で子の開始後だけを巻き戻すこと、および検査のみでルールのDB/採番/セッション変更を残さないことは、Web側の契約としてテストしている。原版の取消全経路や、検査ルールが副作用を持つ場合との一致は未確認。六画面型のイベント全組合せ、連続追加、登録後機能、予約引数、参照選択・GUI操作、明示commit/rollbackとの組合せは引き続き比較する。G00/G02の条件全体を合格にはしない。

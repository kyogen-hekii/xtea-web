# XF200の保存・プロンプトと共有取引の原版比較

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

## プロンプト項目の追加比較

`XF200_PromptCallField`を実際に生成し、元のボタン処理を実行した。親の項目を注入し、Session.executeFunctionだけを専用の返却値へ置き換える。比較対象は項目値の送信・受信であり、子画面の検索・取引・六型の呼出全体ではない。

| 戻り値 | 親の現在値 | 親の旧値 |
| --- | --- | --- |
| RETURN_CODE=00・文字列あり | 選択値へ変更 | 元の値を保持 |
| RETURN_CODE=01 | 未保存値を保持 | 元の値を保持 |
| RETURN_CODE=00・NULL | 未保存値を保持 | 元の値を保持 |

両版の`xf200Prompts`の4ケースが一致した。送信には交換リストに加えて`RETURN_TO=親機能ID`が入り、戻り値にRETURN_TOがあれば親のreturnToを呼んでから値を反映する。Webの単票プロンプトは待機した親へ直接復帰するが、汎用RETURN_TOによる任意の階層への復帰はまだ対応していない。

配布版のコンストラクターは固定ソースの4引数に交換オプション上書き用のStringを加えた5引数だった。比較器はリフレクションで引数を分け、追加引数は空文字とし、共通の定義内オプションを検証している。初回の比較器コンパイルはこの差で失敗したが、調整後に両版の実行を完了した。動的上書き自体は今回の証拠に含めない。

固定ソース2375行付近では、参照項目もPROMPT_CALLを持つ場合は候補を選択できる。入力欄自体の編集可否とは別である。また1737行付近のCOPYは元のキーを残し、項目の編集可否を初期化してBCを実行する。Webでも非自動キーを残すよう修正した。これら二点は固定ソース確認であり、今回のプロンプトボタン比較の範囲とは分ける。

## 未検証・Web側で保護している動作

子画面の取消で子の開始後だけを巻き戻すこと、および検査のみでルールのDB/採番/セッション変更を残さないことは、Web側の契約としてテストしている。原版の取消全経路や、検査ルールが副作用を持つ場合との一致は未確認。六画面型のイベント全組合せ、連続追加の選択操作、登録後機能の例外経路、予約引数、参照選択・GUI操作、明示commit/rollbackとの組合せは引き続き比較する。G00/G02の条件全体を合格にはしない。

## 登録処理と登録後機能の追加比較

元の`doButtonActionInsert`も一時Derby上で実行した。更新比較と同じ注入方式に加え、キー項目と呼出先Sessionを注入している。`xf200InsertActions`の6ケースは両版で一致した。原本JAR/ソースのハッシュも不変。

| ケース | 元の処理が呼ぶ順序 | RETURN_CODE | 呼出元rollback後 |
| --- | --- | --- | --- |
| 登録 | エラー解除→BC→キー検査→書込→AC→commit→終了 | 10 | 登録と親の先行変更が残る |
| 検査のみ | エラー解除→BC→キー検査 | 11 | 登録なし、親の先行変更は戻る |
| 検査で拒否 | エラー解除→BC | 11 | 同上 |
| ACで終了状態 | エラー解除→BC→キー検査→書込→AC→rollback | 11 | 登録と親の先行変更が戻る |
| 登録後機能の成功 | 登録→AC→commit→子呼出→終了 | 10 | 登録と親の先行変更が残る |
| 登録後機能が99を返す | 同上 | 10 | 同上、子のキー/戻り値は親に反映しない |

登録後機能へ渡す引数は保存したキーだけ。`ContinueAdd=T`と`FunctionAfterInsert`を同時に設定した比較では後者が優先され、連続追加の選択には進まなかった。後続呼出が共有確定の後であることもトレースで確認した。子の実画面と子内部の取引は注入対象なので、この比較では検証していない。

連続追加の選択部分は固定ソース1615〜1641行付近を確認した。続行なら自動採番/明細内連番項目だけを`*AUTO`へ戻し、その他の入力・画面インスタンスを保持する。BCの再初期化は行わない。終了/選択を閉じる場合は10、続行後に追加画面を取り消す場合は11。登録後機能の例外は表示/ログ後に親を10で終了する（1648〜1661行付近）。これらの選択・例外表示を原版GUIで操作した証拠はまだない。Web側のテストとソース確認を分けて記録する。

## 単票ルールからのcallFunction

`xf200RuleCalls`は元のXF200.callFunctionをNashornスクリプトから呼び、成功00・取消01・子の確定10・失敗コード99の4ケースを比較した。子処理と親項目は注入し、確定は元のSession.commitと一時Derbyで行う。配布版/固定ソースで以下が一致した。

- 親の引数Mapを子へ渡し、戻り値Mapは子のMapへ置き換わる。親だけの古い戻り値を併合しない。
- 呼出前の項目オブジェクト、入力値、旧値、variantを保持し、呼出の次の文へ戻る。
- 子が確定した場合、親の先行書込と子の書込の両方が、後の親rollbackでも残る。
- 99を返すだけの子でもcallFunctionの次の文は実行する。原版が最終的にどの経路で終了するかは本プローブの対象外。

Webも同じ実行環境を中断/再開する。既存の失敗伝播契約として子の99を記録し、その後の確定/正常終了は許可しない。この最終終了の規則は本比較で原版互換が証明されたものではない。入力ダイアログのGUI、原版スクリプトから実際の子画面を開く全操作、画面型別の全引数は未比較。

## 2026-11-13 W14 retained readers / W14b fresh prompt reference

W14 (`4c6c0385`) actually consumes all nine cumulative `xf200RuleCalls` arrays and compares all four complete maps, exact guarded arguments, current/old/strictly retained field and pending7/committed8/rollback rows on both Web definition routes. The historical VALUE-only reader and complete original child/GUI/event execution remain distinct; see [W14 boundaries](driver-interactive-1113a-reference.md).

W14b adds a genuine same-input `xf200Prompts` reader (`application-o09-prompt-call.test.ts`, `tests/fixtures/o09-prompt-call.ts`), both saved/applied authored/imported routes. All nine original arrays/both versions are actually read, alongside a [fresh known-command capture](driver-prompt-call-1113a-reference.md) under producer `4b4c4ce9`. Fresh evidence does not repair historical unknown invocations. A real Web XF000 child reports its actual function/parameters, then returns the exact injected native input (00/string,01/string,00/explicit map NULL,00/self RETURN_TO). Actual public parent prompt uses the same send/get mapping and source key, preserving current/old values as captured. This is not a physical database NULL substitute.

An explicit CHECK getter-observation wrapper uses a **Web-only virtual MEASURE trigger**, so setup BU cannot masquerade as the post-prompt observation. The script reads actual current/old getters and strict held-field identity; public offered value before/after CHECK and the complete physical row before/after parent cancellation are guarded. CHECK is not claimed to be an automatic original prompt event, and its broader preview semantics are not native-certified. The native probe injects child execution/fields and intercepts `returnTo`; its callback target is **not** compared to real window closure/routing. Actual Web self-return retains the owner, but complete original dispatch/admission/returnTo lifecycle stays unverified. No original bytes or historical unknown provenance changed, no product fix or capability promotion. Exact selected evidence is in `docs/tasks/O09.md`.

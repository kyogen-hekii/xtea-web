# E11 — XF300明細行呼出のEditor設定（R18契約の編集受入）

2026-09-22。担当: 実装B。作業場所 `xtea-web-e11-detail-call`、branch `task/e11-detail-call`、BASE `494a086`。

## この区切りの位置づけ

`e839366`で実装済みのR18行呼出契約（`packages/model/src/header-controls.ts` の `headerRowCall` / `headerRowMode` / `headerRowReturn`、`packages/storage/src/application-runtime.ts` の行返信・NONE拒否・RETURN_ROWS）を、**JSON手修正なしでEditorから設定できる**ようにした区切りである。E11全体（帳票句・一括固有属性等）の完了ではない。型・実行契約は変えていない。

## 原典の確認結果（仕様の根拠）

| 項目 | 原典の位置と内容 | Webでの扱い |
| --- | --- | --- |
| 明細選択時 (DetailFunction) | `driver/help/Function300.HTML` 明細タブ: 「機能を起動」（機能ID＋固定パラメータ）／「起動元に返す」（空）。固定ソース `XF300.java` L945-955: `NONE` は行選択無効化、`""` は行返信。XeadEditor `Editor.java` L24490-24542: 呼出側のID入力が空または`*NONE`なら`NONE`を書込む。新規明細の既定値は`NONE`（`DialogAddDetailTable.java` L367） | 3値ラジオ（機能を起動／起動元に返す／行を選択できない(NONE)）。ID入力が空・`*NONE`のときは`NONE`を書込む（原典の書込み規則） |
| 交換値 (ParmType) | 同HTML: KEYS＝一次識別子をフィールドIDで、COLUMNS＝全明細フィールドをデータソース名で渡す。返す側では実行に無関係（Driverは行返信でParmTypeを読まない）。原典Editorは呼出側でKEYS/COLUMNSのラジオ、返す側はCOLUMNSを強制表示 | 呼出側のみ編集可能。返す側・選択禁止では入力を無効化するが、**保存済みの値は書き換えない**（原典EditorはCOLUMNSに強制上書きするが、実行意味が同等なためデータ保持を優先。差として記録） |
| 追加パラメータ (ParmAdditional) | 同HTML: `name:value` を`;`で区切る。`*NONE`は空扱い（Editor.java L24542-24546） | フリーテキスト。空・`*NONE`は空文字として保存 |
| XF310 | `XF310.java` にDetailFunctionの利用なし。原典EditorもXF310明細に行呼出UIを持たない | 既存のselectはXF310でそのまま維持（縮小しない）。新UIはXF300明細のみ |

未知の既存値の扱い: `ParmType`がKEYS/KEYS既定(空)/COLUMNS以外（例: `FOO`）の場合、どちらのラジオも選択せず値を保持して警告する。`DetailFunction`に`,`を含む値（例: `ID,EXTRA:1`）は原典Editorが発生させない形だが、実行は`headerRowCall`の既存契約（最初のID）で通るため、生値を保持して警告する。存在しない機能IDは原典と同じく実行時エラー対象で、Editorでは無効化せず警告のみ（`DialogCheckFunctionsCalled`と同じ立場）。

## 実装

| ファイル | 内容 |
| --- | --- |
| `apps/web/src/detail-call.ts` | 純粋関数: `detailCallEdit`（属性→編集モデル）、`detailCallAttributes`（編集モデル→属性。無関係属性は保持）、`detailCallWarnings`、`isNoneToken` |
| `apps/web/src/DetailCallEditor.tsx` | XF300明細パネルの編集UI。datalist候補＋自由入力の機能ID、KEYS/COLUMNSラジオ、追加パラメータ、警告表示 |
| `apps/web/src/DefinitionEditor.tsx` | XF300明細で既存selectを新UIへ置換。XF310は既存selectのまま |
| `apps/web/src/studio.css` | `.detail-call-editor` / `.detail-call-modes`（390pxで折返し） |
| `packages/model/src/application.ts` | `validateApplication` にXF300明細の警告診断のみ追加（存在しない呼出先・未対応の交換値）。型・実行契約の変更なし |
| `apps/web/src/detail-call.test.ts` | 編集モデルの専用単体（8ケース） |
| `tests/fixtures/detail-call-editor.ts` | 既存共通呼出fixtureの上に、子の受取引数と親の返信値を過程ログへ出すfixture |
| `tests/e2e/detail-call-editor.spec.ts` | UI編集→保存→再読込→適用→共通実行のE2E（3ケース） |

## 試験

- 単体: `apps/web/src/detail-call.test.ts`。3値の読み書き、`*NONE`規則、KEYS既定の空を書き換えない、未知値の保持、警告。
- 実行は既存契約を流用（変更なし）: `packages/storage/src/application-header-execution.test.ts` のKEYS/COLUMNS/行返信/NONE拒否・`validateRow` の拒否が既存契約。E2Eはその上のEditor設定→実行透過を確認する。
- E2E（統括が4318ステージで実行）: `.\node_modules\.bin\playwright.cmd test --config .scratch/issues-playwright.config.ts tests/e2e/detail-call-editor.spec.ts`
  1. 既定(KEYS)での実行 → EditorでCOLUMNS＋`INSTANCE_MODE:INQ;FROM:EDITOR`へ編集 → 保存 → 再読込 → 適用 → 実行で行カラム（データソース名）・見出し（エイリアス_項目ID）・追加引数を子の過程ログで確認。未適用の編集（`FROM:DRAFT`）が実行へ漏れないことを同一E2Eで確認。
  2. 起動元に返す → 保存 → 適用 → 実行で行返信（`RETURN_CODE=00`、列値・見出し値の返信）を確認。返す側の入力無効化も原典どおり確認。
  3. 未知の`ParmType`/`,`付き`DetailFunction`が保存・再読込で無言に書き換わらないこと、警告表示、NONE化とNONE明細の表示（行操作・選択列なし）と390px。

## 明示した差と残件

- 原典Editorは「起動元に返す」選択時に`ParmType`をCOLUMNSへ強制上書きするが、Webは保存値を保持する（実行意味は同等。上記のとおり記録）。
- E11本体の残件（帳票句、XF390、InitialReadCount、リンク列呼出、構成ツリー等）は本件では触れていない。`InitialListing`等の他の明細属性も既存の保持表示のまま。
- 診断は警告のみで、既存テストの期待する診断件数は変わらないことを全単体で確認する。

## 修正1（2026-09-22）: E2Eのlocator不一致と編集状態ライフサイクルの退行修正

統括が`1a156b8`で実行した3件のE2Eが全件失敗。原因は2つ。

### 原因1: datalist入力のアクセシブルロール（E2E側の誤り）

`<input list>`の暗黙ロールはcomboboxであり、specは`getByRole('textbox')`で探していた。失敗時DOM（`e2e-failure-1/*/error-context.md`）でも値自体は正しく描画されていた（`combobox "明細から開く機能ID": CallE11_CHILD`）。テスト1の実行・KEYSログ断言まで到達しており、製品の実行側は動いていた。specを`combobox`ロケーター（`callTarget`ヘルパー）へ修正し、断言・タイムアウトは弱めていない。

### 原因2: 編集状態を毎render永続属性から再導出していた（実装の確定不具合）

旧`DetailCallEditor`は`edit = detailCallEdit(detail)`を描画ごとに計算していたため、NONE/空（起動元に返す）の明細で「機能を起動」を選ぶと`functionId:''`が書込み正規化で`NONE`になり、次のrenderでラジオがNONEへ戻り入力欄が再び無効化された。NONE→call・return→callの設定、既存ターゲットのクリア再入力が不可能。修正:

- 編集中の値はコンポーネントのローカル状態に置く。UIはローカル状態を描画し、変更のたびに`detailCallAttributes`（元の正規化規則を維持）で永続ドラフトへ書込む。空のまま保存するとNONEになるのは原典と同じ書込み規則で、その間の入力は可能。空ターゲットのときは「NONEになります」警告を出す。
- 属性シグネチャ（detail.id＋明細選択時3属性）が自分の最後の書込みと一致しない場合は外部変更（明細・機能の切替、定義の読込・取込）として保存値を読み直す。親からも`key={fn.id + ':' + detail.id}`を渡して明細切替時に確実に初期化する。
- 既存機能の暗黙選択は行わない（call選択直後の入力は空のまま）。

### 追加試験

- 単体: `detailCallAttributes`のNONE→call・return→call・クリア時の書込み（正規化は保存境界のみ）、空ターゲット警告。10ケース。
- E2E（作成のみ・統括が実行）: NONE→call（空入力確認→値入力→保存→再読込→適用→実行でnotes行KEYS`"DAY":"2026-09-20"`＋`"FROM":"SWITCH"`）と、return→call（クリア再入力中もラジオが戻らない、警告表示、保存→適用→実行）。明細1/2の状態が混線しないこと、機能切替後も編集中定義の値が出ることも確認する。storage実行による同等検証は`.scratch/verify-detail-call-fixture.ts`で実施済み。
- 試験限界: Reactコンポーネント単体の状態リセット（同一detail.idのままの取込差し替え）はE2Eから直接は検査できず、echoシグネチャ設計とコードで担保する。E2E実行は統括の4318ステージ待ち。

## 修正2（2026-09-22）: 独立レビュー第1回（71a45b0、要修正 RV-01 P2 / RV-02 P3）

### RV-01（P2）同一ID再取込で破棄済み一時入力が復活

原因: モード切替は`{...edit, mode}`で`functionId`をローカル保持し、NONEへ戻した時点で保存属性は元のNONEと同一になるため、3属性signature（echo）は再取込後も一致し続ける。IDも同一なので親のkeyでも再マウントされず、破棄した呼出先が次の「機能を起動」で書き戻る。

修正: `ApplicationStudio`（共同修正承認済み）に外部取替境界`externalRevision`を追加し、初期読込・Web定義取込・文書追加・編集中定義の切替でのみincrementする（`save`/`update`/適用では不変。保存後も編集を続けられる）。`DefinitionEditor`→`DetailEditor`→`DetailCallEditor`へ伝搬し、token変化を検出したら同一ID・同一内容でもローカル一時状態を取込済みの保存値で初期化する。通常のキー入力はtokenを変えないため、リセット/ revertは起きない。

### RV-02（P3）有効なカンマ付き呼出先を未定義と誤診断

修正: `detailCallWarnings`の存在確認と`DetailCallEditor`のhelper text判定を実行契約（`headerRowCall`）と同じ有効ターゲット（最初のID）で行う。生値・カンマ以降の警告は維持。`packages/model/src/application.ts`の診断は既に最初のIDで判定しており変更なし。

### 追加試験（作成のみ・統括が実行）

- 同一定義再取込: NONE保存→callでID入力→NONEへ戻す→同一定義をファイル取込（confirm承認）→再びcallでIDが空（旧コードは入力値が復活）→入力・保存・再読込で意図した値だけが残る。
- 同一NONE定義再取込: 値を入れない呼出編集中に取込→NONE表示に戻り呼出編集は破棄→再設定・保存・再読込は通常どおり。
- カンマ付き呼出先（有効ID）: 生値保持・カンマ警告のみ（未定義警告なし）・model診断も未定義扱いしない・保存→再読込→適用→実行で最初のIDが呼ばれる。
- 単体: 有効/未定義のカンマ付きターゲットの警告判定（11ケース、全体261）。
- 限界: 取込E2Eは`setInputFiles`＋confirm自動承認で行う。実ブラウザ実行は統括が4318で実施する。

## 修正3（2026-09-22）: カンマ付き呼出先E2Eのテスト設定修正（製品変更なし）

統括の実行（e2e-3.log、7/8成功）で残った1件の失敗はテスト設定の誤りだった: 既に保存済みのカンマ付き呼出先を読むだけで無編集のため`dirty=false`が正しく「設計を保存」を無効化し、クリックがタイムアウトしていた。製品の保存意味は変更せず、テストが先に追加パラメータ`FROM:PRESERVE`を編集してから保存・再読込・適用・実行へ進むように修正。生値の保持（保存後JSON・再読込後UI）に加え、編集した追加パラメータが再読込後UIと実行時の子引数（`"FROM":"PRESERVE"`）まで保持される断言を追加し、保持検証を強化した。

## 修正4（2026-09-22）: 独立レビュー第2回（1ee266e、要修正 RV-03 P2）

RV-03は、同じ明細パネルで明細テーブルを変更すると`newDetail(detail.id, header, target)`が内容を置換する一方、ローカル編集状態の同一性が機能ID＋明細IDだけだったため、旧テーブルで一時保持した呼出先が新しい明細へ復活する問題だった。とくに旧状態が行返信、置換後が属性未設定の場合は、監視していた3属性がどちらも空となり差を検出できなかった。

一時状態の寿命を属性値の偶然の一致ではなく、`外部置換世代＋文書ID＋機能ID＋明細ID＋明細テーブルID`で表すReact keyへ統一した。これにより、同一ID import/loadは外部世代、文書・機能・明細の切替は各ID、`newDetail`による明細テーブル置換はテーブルIDで同期的に再初期化する。通常の明細名・属性編集、機能パネル往復、保存はkeyを変えないため、同じ論理対象の一時入力を維持する。属性シグネチャは同じ論理対象に対する保存属性の外部変更検出だけに限定した。

追加E2Eは、`ParmType`/`ParmAdditional`未設定の行返信明細で、呼出先入力→行返信→明細名編集→保存後には一時呼出先が維持される対照ケースと、その後の明細テーブル変更→呼出で空から始まり、保存JSONにも旧IDが入らないRV-03再現を1件で確認する。前回の同一ID再取込2件（RV-01）とカンマ付き対象（RV-02）の実装・試験は維持した。ローカルでは全単体32ファイル/261件、`tsc --noEmit`、`vp check`（既存warning 1件のみ）が成功。ブラウザ試験は4318枠を所有する統括が実行するため、本修正担当は作成のみで未実行。

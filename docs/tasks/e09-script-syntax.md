# E09 — Editorスクリプトの構文検査（非実行・位置付き診断）

2026-09-22。担当: 実装E09。作業場所 `xtea-web-e09-script-syntax`、branch `task/e09-script-syntax`、BASE `8d01aa3`。

## この区切りの位置づけ

原版Editorの「構文を検査」（`Editor.java` L43050-43069 `checkSyntaxError`、呼出元L511/568/869/991）を、WebのEditor（機能・明細の`ScriptEditor`呼出箇所）に追加した区切りである。**コンパイルのみ**で、保存・適用・実行・整形・名称置換は一切行わない。E09本体（名称モード・全文編集補助）とG04.2は部分のまま。Modeler側のスクリプト欄（`Modeler.tsx`）は割当て外で触れていない。

## 原典の確認結果（仕様の根拠）

| 項目 | 原典の位置と内容 | Webでの扱い |
| --- | --- | --- |
| 検査の本体 | `checkSyntaxError(script, isShowResult)`: `ScriptEngineManager.getEngineByName("js")` を`Compilable`として`compile(script)`し、`ScriptException`を捕捉して接頭辞を除去して返す。`compile`のみで`CompiledScript.eval()`は存在しない | QuickJSの`evalCode(text, 'script.js', {type:'global', compileOnly:true})`のみ。バイトコードハンドルは評価せず破棄 |
| 結果の提示 | `isShowResult=true`でダイアログ（L511/568/869/991はすべて`true`） | ダイアログでなくスクリプト欄の下に結果をインライン表示。原典のGUI様式は再現しない（現UI/UX維持） |
| 位置情報 | エンジン依存。測定の詳細は[editor-script-syntax-reference.md](../inventory/editor-script-syntax-reference.md) | QuickJSの1始まりコードポイント桁＋行を表示し、テキストエリア用のUTF-16オフセットをサーバ側で同一テキストから算出 |

### 原典オラクルの測定（実行と測定の区別）

`tools/verify-editor-syntax.ts`（exit 0、15ケース）が、インストール済み`xteaedt.jar`の**実メソッド**`checkSyntaxError(script, false)`を`Unsafe.allocateInstance`のインスタンスで呼んだ（コンストラクタ不動・GUI不構築・`isShowResult=false`で`JOptionPane`に到達しない）。別ブロックのNashorn標準API（`Compilable.compile`の行・桁）は原版メソッドとは明示的に区別して記録した。

| 原版（Oracle Nashorn 1.8.0_504） | Web（QuickJS 0.32、ES2020） |
| --- | --- |
| 桁は0始まり。メッセージは`<eval>:行:桁 種別 + 該当行 + キャレット + at line number/column number`の複合形式 | 桁は1始まりの**コードポイント**（サロゲートペア1桁）。メッセージは`SyntaxError: ...`短形式 |
| `const`/`let`はES5.1として構文エラー（`Expected an operand but found const`） | `const`は有効。**方言差として明示し、どちらを正ともしない** |
| 原版の`replaceAll`はRhino時代の`sun.org.mozilla...EvaluatorException:`・`<Unknown Source>`を狙う。Nashornでは`<eval>`が残る（原典由来の文字列処理として記録） | 独自のメッセージ。原版文字列との一致は主張しない |

共通して確認できたこと: 有効コード・空文字はエラーなし、BOM/タブは1桁、CRLFは1つの改行、深い入れ子（括弧1000）も通常の構文エラーとして返る。`for(;;){}`・DB/ホスト呼出・`throw`本体が**即時にコンパイル成功**で通りprobeプロセスが即終了することが、両エンジンでcompile-onlyの動の証拠。

## 実装

| ファイル | 内容 |
| --- | --- |
| `packages/storage/src/application-script-syntax.ts` | 検査ごとにVMを作り（メモリ64MB・スタック256KB・割込みハンドル）、compile-onlyで検査。ホスト関数を公開しない。エラーオブジェクトの`lineNumber`/`columnNumber`は非列挙のため`getProp`で読む。`syntaxSelection`がコードポイント桁→UTF-16オフセットへ変換（行末・EOF・範囲外はキャレットにクランプ）。VMは検査ごとに破棄 |
| `apps/server/src/app.ts` | `POST /api/script-syntax`（ステートレス）。store・DB・実行フレーム・採番・コミット・監査に触れない。専用ボディ上限（13MB=スキーマ最大2,000,000文字の最悪エスケープ分）と413、不当入力は422、検査器自体の故障は`StorageError(503)`で「妥当/通常の構文エラー」とは断言しない |
| `apps/web/src/ScriptSyntaxCheck.tsx` | 『構文を検査』ボタンと結果表示。検査対象のID・名称を結果に明示。UI copyはWebランタイム(QuickJS)であること、実行・Java版互換を保証しないことを述べる |
| `apps/web/src/script-syntax.ts` / `.css` | クライアント呼出とクランプ、専用CSS（`studio.css`は触れない） |
| `apps/web/src/ScriptEditor.tsx` | 任意props `syntax`（`disabled`＋`contextKey`）。省略時は検査UIを出さないので`Modeler.tsx`の既存呼出は不変 |
| `apps/web/src/DefinitionEditor.tsx` | 機能欄・明細欄に`contextKey = [externalRevision, document.id, fn.id(, detail.id, detail.table)]`を渡す。明細テーブル差替え（同一明細IDの内容置換）も論理交代 |
| `apps/web/src/ApplicationStudio.tsx` | `busy`を1プロップで伝搬のみ |

### 非同期結果の帰属規則

結果は「検査したテキストのスナップショット＋論理スロット」にのみ付く。テキスト編集・`externalRevision`が動く置換（読込・取込・文書追加・切替）で即時に破棄し、応答が遅れて届いても現在のテキスト/スロットと一致しなければ採用しない。保存・適用・通常編集は`externalRevision`を動かさないので、保存後も同じ論理対象の結果は残る（E11の契約と同じ）。ナビゲーションはテキストエリアの`selectionStart/End`設定とfocusのみで、値は書き換えない。

## 試験

- 単体: `packages/storage/src/application-script-syntax.test.ts`（14ケース）。compile-onlyの証明は「実行すればReferenceError/停止/例外になる本体が全て妥当判定」で示す。位置は統括のviability測定（絵文字1桁、CRLF+タブ、BOM、EOF）と一致。
- サーバ: `apps/server/src/script-syntax.test.ts`（4ケース）。危険本体のcompile-only、検査前後で業務レコード・定義リビジョン・プロジェクト一覧不変、Cookie発行なし、422/415/413/404。
- Web: `apps/web/src/script-syntax.test.ts`（クランプ。応答マッピングはサーバ試験とE2Eで担保）。
- E2E: `tests/e2e/script-syntax.spec.ts`（4ケース）＋`tests/fixtures/script-syntax.ts`。**本worktreeでは未実行**（4318ステージとdistは統括専用のため）。統括が `playwright test tests/e2e/script-syntax.spec.ts` で実施すること。
  1. 検査→識別表示→行1 列26へ移動→UTF-16選択[26,27]→修正→結果クリア→再検査→保存→再読込→未知属性`LegacyNote`保持。検査中に`/execute/`呼出ゼロ・レコードとリビジョン不変。
  2. 同名異IDの2本＋明細欄: 結果とナビゲーションが自分のパネル/テキストエリアに閉じる。
  3. `route.fetch`後にfulfillを留め置く本物の応答保留: 編集・再取込で結果が破棄され、再検査では新しいテキストの新しい誤り（EOF位置）が出る。
  4. 保存PUTの保留中は『構文を検査』が無効、完了で再有効。

## 明示した差と残件

- **方言差**: Web検査はQuickJS(ES2020)。Nashorn(Java8)が拒否する`const`/`let`等を妥当と判定し、逆は起きない。メッセージ文言・桁の基準（0/1始まり）も違う。実行成功・Nashorn互換とは主張しない（UIにも明記）。
- **検査できる最大文字数**は定義スキーマと同じ2,000,000。それ超はUI入力自体が保存不可（既存契約）で、APIも422。ボディ上限超過は413。
- 検査器自体の故障（ホスト側VM障害）は503で「検査不可」と返し、妥当/エラー判定と混同しない。
- 残件: E09本体の名称モード・全文編集補助、Modeler/テーブル/システム/ログイン欄など他のスクリプト呼出箇所への展開、入力補完。歴史的baranceとしてのNashorn完全互換レイヤは本件の範囲外。
- 独立レビューは未実施。実装担当の自己確認のみ。

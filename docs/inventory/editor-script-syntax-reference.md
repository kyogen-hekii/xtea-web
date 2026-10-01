# Editorスクリプト構文検査の原典参照（E09）

2026-09-27更新。`tools/verify-editor-syntax.ts` が生成。原典の実メソッド呼出と標準API測定を区別する。

| 区分 | 内容 |
| --- | --- |
| 実行観測（原版メソッド） | インストール済み `xteaedt.jar` の `xeadEditor.Editor.checkSyntaxError(script, false)` をUnsafe割当てのインスタンスで実行。コンストラクタは動かず、GUIは構築されず、`isShowResult=false` でダイアログには到達しない。15ケース |
| 注入・別測定 | Nashorn標準API（`Compilable.compile`）の行・桁。Editorメソッドの結果ではなく、位置の規約を測るための別ブロック |
| 実行しない証拠 | どちらのブロックも `CompiledScript.eval()` を呼ばない。`for(;;){}` やDB/ホスト呼出・throw本体が即時にコンパイル成功（空メッセージ）で通り、probeプロセスが即座に終了 |

## 原版の動作（Nashorn 1.8.0_504、pinned jar）

- 有効なコード・空文字列: `checkSyntaxError` は空文字を返す（エラーなし）。
- 位置付きエラー: メッセージは `<eval>:行:桁 種別\r\n<該当行>\r\n<キャレット> in <eval> at line number L at column number C` の形。
- 桁は**0始まり**（Nashorn）。WebのQuickJSは1始まりのコードポイント桁。位置の規約が違うため、WebはQuickJSの値をそのまま返し、原版の文字列とは一致させない。
- `const` はNashorn(ES5.1)では構文エラー（`Expected an operand but found const`）。QuickJS(ES2020)では有効。**方言差**であり、どちらかを「正」とはしない。
- 原版の`replaceAll`はRhino時代の接頭辞（`sun.org.mozilla...EvaluatorException:`、`<Unknown Source>`）を狙したもので、Nashornの`<eval>`接頭辞は残る。原典由来の文字列処理として記録。
- BOMは1桁、タブは1桁、CRLFは1つの改行。サロゲートペアの桁は**原版2桁**（UTF-16単位。`var 名 = "😀"; var x = ;`で2026-09-27に実測。旧記録の「1文字扱い」は`const`が先にエラーになり測れていなかったため訂正）。WebのQuickJSはコードポイント桁（絵文字=1桁）で、ここも方言差。
- 深い入れ子（括弧1000）は通常の構文エラーとして返る。Web(QuickJS, 256KBスタック)も同様にエラー判定で返る。

## Web実装（`packages/storage/src/application-script-syntax.ts`）との対応

| 項目 | 原版（Nashorn） | Web（QuickJS） |
| --- | --- | --- |
| 検査の種類 | `Compilable.compile()` のみ。実行なし | `evalCode(..., {type:"global", compileOnly:true})` のみ。実行なし |
| 桁 | 0始まり（UTF-16単位。サロゲートペアは2桁） | 1始まりの**コードポイント**桁（サロゲートペア1桁）。UTF-16選択オフセットへは別変換 |
| メッセージ | Nashorn固有の複合形式 | `SyntaxError: ...` 短形式。原版文字列との一致は主張しない |
| `const`/`let` | ES5.1として構文エラー | ES2020として有効。**方言差として明示** |
| 副作用 | なし（コンパイルのみ） | なし。ホスト関数を公開せず、VMは検査ごとに破棄 |

ゲート: 全件一致。詳細は [editor-script-syntax-reference.json](editor-script-syntax-reference.json) 。

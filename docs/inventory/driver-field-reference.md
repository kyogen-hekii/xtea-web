# Driverの項目・候補の配布版比較

2026-09-19。G00/G01.4の部分証拠。[実行結果](driver-field-reference.json)に配布JAR・固定ソース・ハーネスのハッシュ、両版の結果と差の位置を保存した。

## 方法

[比較ランナー](../../tools/verify-driver-reference.ts)と[ハーネス](../../tools/reference-probe/DriverProbe.java)でDriver 1.3.36と固定ソース1.3.34を実行する。再現コマンドは[DB API比較](driver-db-reference.md)と同じで、出力先を別名にする。ポータブルJDK 8と新規一時Derbyだけを使い、元の業務DBを開かない。原本JAR/ソースは実行前後で照合する。

XFCheckBox・XF200_ComboBox・XFTextFieldは実クラスを生成する。Session・XF200・XF200_Fieldの全画面コンストラクターは省略し、XML・区分DB・実入力コンポーネント・ラベル/パネル・必要な初期状態を注入する。setter/getter自体は元の実装。可視ウィンドウ、フォーカス・ユーザー操作・6画面のイベント寿命の試験ではない。

## 一致した結果

- VALUESはセミコロン区切りで、連続/末尾の空要素を除く。表示名と内部値は同じ。nullableなコンボボックスは先頭に空の候補を持つ。
- KUBUNは定義のUserVariantsTableを読み、IDUSERKUBUNで絞り、SQLIST順に並べる。内部値はKBUSERKUBUN、表示名はTXUSERKUBUN。それぞれ前後空白を除く。異なる区分の同じコードを混同しない。
- getUserVariantDescriptionは前後空白を除いた名称、未登録コードは空文字。
- BOOLEAN(T;F)、BOOLEAN(Y)、BOOLEAN(1;0)の真/偽はT/F・Y/空文字・1/0。元のチェックボックスは未定義値`?`を渡すと未選択表示のまま内部値`?`を保持する。Webの保存検査では未定義値をエラーとする。
- 編集可/有効のfalse、色redを設定して取得できる。エラー/警告は異なるメッセージを空白で連結し、同じメッセージの重複を加えない。setError(false)はエラーと警告を消す。
- この拡張試験に含めた既存の採番・Evaluatorケースには新たな版差は出ていない。

## 発見した版差

値after・旧値beforeの文字項目に `setValueList(['after','other'])` を適用すると結果が異なる。

| 項目 | 配布版1.3.36 | 固定ソース1.3.34 |
| --- | --- | --- |
| value | after | after |
| oldValue | 空文字 | before |
| getValueList | null | 指定した配列 |
| setValueList(null) | NullPointerException | 候補を解除 |

配布版をjavapで確認すると、setterがXF200_ComboBoxへコンポーネントを交換する一方、getterはXFTextFieldを判定する。公開ソースは既存XFTextFieldに候補を設定する。このためJSONのcomparedBehaviorEqualは**false**であり、差を無視して両版一致とは報告しない。

Webの動的候補・旧値の寿命・編集制御は通常画面への統合前。[区分と固定候補の実装](../field-options-runtime.md)は一致した値/名称の規則を使用する。未定義値・例外時の表示、候補初期選択、全フィールド型、機能寿命は別の比較が必要。getter比較を画面全体の互換証拠に広げない。

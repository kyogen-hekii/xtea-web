# スクリプトから見える項目値

共通QuickJSアダプターで、文字列・日付・時刻項目のNULLをスクリプトの `value` / `oldValue` からは空文字として読む。主テーブル、参照別名、明細から見える見出し項目に同じ変換を使う。`getValue()` / `setValue(value)` も共通アダプターで扱う。

読み取っただけで保存値のNULLを空文字へ書き換えない。ルールが明示的に代入した値は従来どおり型検証の対象になる。数値は既存の精度を保つ文字列表現を継続し、Javaの数値オブジェクトやNULL数値のゼロ表現との完全互換は未実装。BYTEA等もこの空文字変換には含めない。

根拠は配布版 `driver/help/Table.HTML` と公開ソース [XF100.java](https://github.com/xead/XeadDriver/blob/master/src/xeadDriver/XF100.java) の結果項目初期化、[XF200.java](https://github.com/xead/XeadDriver/blob/master/src/xeadDriver/XF200.java) の `getValue` / `getOldValue`。公開ソースと配布版の同一性は未確定。

テストでは任意IDの定義で、未入力の日付に対する文字列操作、参照別名、更新前の値、参照と更新後のNULL保存、20桁DECIMALの不変を確認する。`oldValue` の仮想項目保持、参照項目の変更前スナップショット、`valueChanged`、動的な編集可否や色などの全項目APIは未完了。

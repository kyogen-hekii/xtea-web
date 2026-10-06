# XF100の列値・NULLの原版比較

2026-09-20。配布Driver 1.3.36と固定ソース1.3.34の実`XF100_Column.initialize`、`setValueOfResultSet`、`setValue`、`getInternalValue`を実行した。9型×7操作の63ケースは両版一致。

証拠は`driver-column-value-reference.json`の`binary/pinned.xf100ColumnValues`と`tools/reference-probe/DriverProbe.java`。原版JAR・固定ソースのSHA256を比較前後で確認し、不変だった。

| 対象 | DBのNULL/空文字を読取 | ルールからNULLを代入 | 初期化 |
| --- | --- | --- | --- |
| INTEGER / BIGINT | 文字列`0` | 空文字 | 整数0 |
| DECIMAL / DOUBLE | 文字列`0.0` | 空文字 | 整数0 |
| CHAR / VARCHAR / TIME / TIMESTAMP | 空文字 | Java null | 空文字 |
| DATE | 空文字 | 空文字 | 空文字 |

Java nullの列はRETURN_ROWSの`toString()`を実行できない。文字列の前後のASCII空白は取り除く。非NULL数値はJava Long/Doubleへ変換されるため、小数`999999999999999999.99`は`1.0E18`になる。

比較器はSwingコンストラクターを省略し、型・テーブル別名・項目IDを注入する。DB演算子の`getValueOf`を置換し、戻す値を固定している。実DBドライバーの型変換、SQLからの取得、画面全体、全データ型、例外の全組合せを比較したものではない。JSON全体には既存の項目APIとCheckListDialogの版差が含まれるため、`comparedBehaviorEqual`はfalseのまま。

## Web側の適用範囲

XF100の読取値・ルール代入・初期化を区別し、RETURN_ROWS用の値とスクリプトのgetterに適用した。DBのNULLと表示用の生値は置き換えない。数値列のNULL/空文字は読取なら`0`/`0.0`、ルール代入なら空文字になる。

Web試験はSQLiteで扱う8型（上表からDOUBLEを除く）を対象にする。INTEGER/BIGINTの空文字はSQLite STRICTに格納できないため、当該Web試験の格納値はNULLである。原版の空文字を直接渡す試験とは区別する。

参照先があるNULL行と、参照先がない場合の初期値を区別する。原版`XF100.selectRecordsAndSetupTableRows`の参照行ループは、行が見つかった場合だけ列を更新する。そのソース根拠に従い、参照先がない場合はBR(alias)で代入した値も維持する。参照行ループ全体の原版実行比較は未実施。

Webは従来の小数精度保持契約に従って入力された小数文字列を保ち、Java Doubleの精度落ちは再現していない。この差を全機能互換の残件として残す。数値型/指数表記の完全一致、DOUBLEの物理DDL、BYTEA/CLOB、列API全体の寿命、単一行返信への適用も別の残件。

検証箇所: `packages/storage/src/application-column-values.test.ts`、`application-multi-row.test.ts`、`tests/e2e/multi-row.spec.ts`。

2026-10-05補足: この節の小数値差と「単一行返信への適用は残件」は記載当時の状態。現在は単一行/複数行共通の返信アダプターで、非NULLの数値列をJava Long/Double相当の値に箱詰めし、元のDB十進数と一覧表示文字列を変更しない。元比較器のRETURN_ROWS試験は行Mapへ**文字列を直接注入**したもので、実DB列読取を通すときのDouble変換の証拠とは別。詳細と残る安全整数外のLong制限は[単一選択](../single-selection-runtime.md)。

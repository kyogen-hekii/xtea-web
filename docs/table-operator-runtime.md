# TableOperatorの読取アダプター

2026-09-19。スクリプトからのDB読取を共通定義に対して実行する。アプリやサンプルのテーブルIDによる分岐はない。

## 対応範囲

- `instance.createTableOperator` / `session.createTableOperator` の操作名＋テーブルID形式でSelect / Countを実行する。
- `setSelectFields` で取得列を指定し、`setDistinctFields` で取得列の組み合わせの重複を除く。列名のコンマ区切りと、後から呼んだ指定による上書きを扱う。
- `setOrderBy` の複数列とASC / DESCを解釈する。セミコロン区切りと(A)/(D)表記も受け付ける。同順位は主キー順。DISTINCTでは取得列で順序を安定させ、主キーを取得結果へ混ぜない。
- `addKeyValue` の2引数形式はAND条件。4引数形式は前後のAND / OR / 括弧を解析し、式が完結することを検査する。
- 項目名の後ろの `= != <> > >= < <= LIKE` を解釈する。DATE / TIME / TIMESTAMPと空文字の等号・不等号はNULL判定にする。
- DECIMAL / NUMERICはUI検索と同じ精度を保つ比較・並べ替えを使う。JavaScriptのNumberへの変換を経由しない。DISTINCTでは負のゼロとゼロも同じ値として扱う。
- LIKEは大小文字を区別し、%と_をワイルドカードとする。SQLiteのGLOBへ変換する際はGLOB独自の特殊文字をエスケープする。
- 引用符で囲んだ旧形式の値は、文字列リテラルとして復号してからバインドする。識別子・比較演算子・接続語は許可した構文だけを使い、入力値や任意式をSQLへ直結しない。
- `execute`、暗黙の初回実行を伴う `next`、`previous`、`resetCursor`、`getRowCount`、`getValueOf`。executeの再実行は先頭の前に戻る。未取得列のgetValueOfはエラー。
- 定義上の項目と、実際に存在する更新カウンター列を読み取る。カウンター名はUpdateCounter属性（省略時はDriver共通契約のUPDCOUNTER）、*NONEなら補完しない。

Selectが1000件を超えると実行を止め、部分結果を返さない。Countは結果セットの読取上限を受けず全件数を返す。スクリプト自体のQuickJSメモリ・実行時間・呼出回数制限も適用する。

## 原典と差分

根拠は配布版 `driver/help/Instance.HTML` と[公開XFTableOperator.java](https://github.com/xead/XeadDriver/blob/master/src/xeadDriver/XFTableOperator.java)。ヘルプにはCHARの空白が残る旨がある一方、公開ソースのgetValueOfはStringをtrimしNULLを空文字にする。現在は取得済みの値について公開ソースの意味を採用している。これはスクリプト向けアダプター内の変換で、保存済みの値や一般のレコードAPIのNULLは変更しない。カーソルが行を指していない場合はnull、実行前のgetRowCountは0を返す。配布版との全ケース比較は未完了。

TableOperatorはテーブルの参照結合やテーブルルールを自動実行しない。公開仕様に従い、生のDB操作として扱う。Insert / Update / Deleteは未対応として失敗する。setValueOf / addValueは値を受け取れるが、未対応のexecuteを成功扱いしない。単一SQL文字列、addWhere、setSqlText、任意SQL式、getSqlText、全API、サブDBは実装待ち。DISTINCTの取得列にない列による並べ替えは、曖昧な結果を返さず拒否する。

## 検証

`application-table-operator.test.ts` でQuickJSから実際に呼び出し、異なるテーブルID、取得列、重複除去、複数ソート、20桁小数、複合条件、引用符/SQL注入文字列、NULL、大小文字と日本語のLIKE、カーソル、カウンター、上限超過を確認する。テスト用の一時プロジェクトだけを変更する。原本の受注生産は別途 `tools/verify-application.ts` で新規の検証用プロジェクトへ取り込んで確認する。

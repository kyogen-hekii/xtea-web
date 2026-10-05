# TableOperatorの読取・更新アダプター

2026-09-19。スクリプトからのDB読取を共通定義に対して実行する。アプリやサンプルのテーブルIDによる分岐はない。

## 対応範囲

- `instance.createTableOperator` / `session.createTableOperator` の操作名＋テーブルID形式でSelect / Countを実行する。
- `setSelectFields` で取得列を指定し、`setDistinctFields` で取得列の組み合わせの重複を除く。列名のコンマ区切りと、後から呼んだ指定による上書きを扱う。
- `setOrderBy` の複数列とASC / DESCを解釈する。セミコロン区切りと(A)/(D)表記も受け付ける。同順位は主キー順。DISTINCTでは取得列で順序を安定させ、主キーを取得結果へ混ぜない。
- `addKeyValue` の2引数形式はAND条件。4引数形式は前後のAND / OR / 括弧を解析し、式が完結することを検査する。
- 項目名の後ろの `= != <> > >= < <= LIKE` を解釈する。DATE / TIME / TIMESTAMPと空文字の等号・不等号はNULL判定にする。
- DECIMAL / NUMERICはUI検索と同じ精度を保つ比較・並べ替えを使う。JavaScriptのNumberへの変換を経由しない。DISTINCTでは負のゼロとゼロも同じ値として扱う。
- LIKEは大小文字を区別し、%と_をワイルドカードとする。SQLiteのGLOBへ変換する際はGLOB独自の特殊文字をエスケープする。検索パターンは保存値ではないためCHAR桁埋め・項目長検査を適用せず、生成書込みSQLにも変換済みパターンをそのまま引用する。
- 引用符で囲んだ旧形式の値は、文字列リテラルとして復号してからバインドする。識別子・比較演算子・接続語は許可した構文だけを使い、入力値や任意式をSQLへ直結しない。
- `execute`、暗黙の初回実行を伴う `next`、`previous`、`resetCursor`、`setCursorAt`（0始まり）、`getRowCount`、`getValueOf`、`hasValueOf(tableID,fieldID)`。executeの再実行は先頭の前に戻る。未取得列のgetValueOfはエラー。
- 定義上の項目と、実際に存在する更新カウンター列を読み取る。カウンター名はUpdateCounter属性（省略時はDriver共通契約のUPDCOUNTER）、*NONEなら補完しない。

Selectは1000件で打ち切らず全件を返す。VMへの転送前に10万行または約1600万文字を超えたときは明示的に失敗し、部分結果は返さない。操作名Countと、原典と同じ先頭の`SELECT COUNT(*)`で作ったSQLコンストラクターは最初の数値を返す。`COUNT(ID)`・GROUP BY付きSELECTなどは複数行を含む通常のSelect結果セットで、next/getValueOfから値を得る。`setSqlText`は原典同様にコンストラクターの操作種別を変更しない。読取SQLは呼出元の未コミット変更を含むSQLiteスナップショットを別プロセスで実行し、DBサイズ（1.28億バイト）と同期SQLite実行時間（2秒）の上限を適用する。NodeのSQLite同期APIには進捗ハンドラーがなく、JSワーカーのterminateもSQLite実行中は中断できないため、OSプロセス境界が必要となる。スクリプト自体のQuickJSメモリ・実行時間・呼出回数制限も適用する。

`createTableOperator(sql)` / `setSqlText` はアプリ定義にある複数の表に対する読取SQLを扱う。共通変換器はFROM/JOIN/副問合せ/CTEにある表IDと、別名・CTEによる遮蔽を保持した相関副問合せ中の表修飾子を物理表へ置換する。SQLiteが列・式・結合・集約・IN/BETWEEN/NOT/EXISTS・NULLの三値論理と優先順位を解析し、authorizerが読み取った表と列を定義と照合する。定義外表・列・SQL関数、外部DB、複数文、コメント、外部パラメータ、SQL更新は拒否する。許可済み関数はコード中に明示した読取専用ホワイトリストに限定する。SQL文字列はSQLite構文のASTを作り、定義表・別名・CTE・相関副問合せのスコープで列型を解決する。DECIMAL/NUMERICを含む比較、負数・列同士の比較、BETWEEN/IN、複数列や位置指定のORDER BY、集合演算、DISTINCT/GROUP BY、JOIN USINGのDECIMAL比較、窓関数のPARTITION/ORDER/ROWSフレームとDECIMAL順序の数値RANGE境界（集約ごとの全パーティションから十進数距離を厳密評価）、および加減乗除・剰余・SUM/AVG/TOTAL/MIN/MAXには任意精度の十進数関数を使用し、SQL数値リテラルをNumberへ変換しない。異なる表の同名CHAR項目をDECIMALとして扱わない。NULL-safeなDECIMALのIS/IS NOTも両辺NULLを一致として扱う。桁数2048、小数桁256、非終端の循環小数や精度を失うCAST、解析できないDECIMAL関数には明示的診断を返す。数値RANGEのNULL群はASC/DESCと明示的なNULLS FIRST/LASTの順序に従い、有限境界ではNULL同値群を境に、無限境界ではその前後も含める。CURRENT ROW/GROUP/TIES除外も同じ窓順序のROW_NUMBERで同値行を区別する。RANGE集約の桁数・実行時間・パーティション転送上限超過は明示的に失敗し、距離を浮動小数点へ丸めない。ASTパーサー未対応のSQLite構文は元のSQLite読取アダプターへ渡す前にauthorizerが参照列を確認し、DECIMAL列を読む場合は精度を失う実行を拒否する。DB製品独自関数・方言と原版バイナリとの全ケース比較は未検証である。`addWhere` は構文検査後、操作名形式のキー条件と括弧でAND結合する。非空の `setSqlText` は以前のキー・addWhereを上書きし、`getSqlText` はその原文を返す。読取操作名形式のgetSqlTextは診断用表現を返す（書込み操作のgetSqlTextは以下の型付き往復SQL）。

## 原典と差分

根拠は配布版 `driver/help/Instance.HTML` と[公開XFTableOperator.java](https://github.com/xead/XeadDriver/blob/master/src/xeadDriver/XFTableOperator.java)。ヘルプにはCHARの空白が残る旨がある一方、公開ソースのgetValueOfはStringをtrimしNULLを空文字にする。現在は取得済みの値について公開ソースの意味を採用している。これはスクリプト向けアダプター内の変換で、保存済みの値や一般のレコードAPIのNULLは変更しない。未実行のgetValueOfは原典と同じ空文字を返す。実行後、カーソルが行を指していない場合はnull、実行前のgetRowCountは0を返す。空の結果でnextを繰り返すと再読込し、最初の行を発見した後はexecuteを呼ばない限り再読込しない。配布版との全ケース比較は未完了。

TableOperatorはテーブルの参照結合やテーブルルールを自動実行しない。公開仕様に従い、生のDB操作として扱う。操作名形式のInsert / Update / DeleteはsetValueOf / addValueと型付き条件を使い、影響件数を返す。親の実行取引に参加し、独自にコミットしない。更新履歴・競合トークンも同じ取引で更新する。文の失敗をスクリプト側で捕捉した場合も、その文の履歴や変更を残さない。更新カウンターは通常の値として明示設定する。TableOperatorでは自動加算しない。

取引外の更新は拒否する。Insert / Update / Delete は操作名＋表IDおよびSQL文コンストラクターを受け付ける。`setSqlText` は元の操作種別を変更せず、操作名形式の条件・値を上書きする。`addWhere` は操作名形式のキー条件とANDで結合し、定義項目・型を検査する。SQL文形式は単一の定義済み主DBテーブルのみで、INSERTの複数VALUES、UPDATEの型付き式・条件、DELETEの条件を扱う。複数文、任意関数・副問合せ、外部パラメータ、DDL、外部テーブル/列、RETURNINGと更新のORDER/LIMITは拒否する。DECIMAL条件と加減乗除は読取と同じ厳密十進変換を使用し、代入先がDECIMALの場合はDECIMAL列参照がなくても右辺の整数列/定数算術へ型を伝播する。同一表の論理名による修飾列は定義項目検査の後、物理表の非修飾列へ変換する。SQLコンストラクターの対象表はゲスト側の文字列推定ではなく検証済みASTから構築時に解決して保持し、後続のaddKeyValue/setValueOfでSQL原文を消しても引用符と大小文字の違いを扱う。操作名形式の書込みgetSqlTextは直接実行と同じ型付き値の引用復号・NULL/日付空値条件を用いて再実行できるSQLを返す。更新前の行とrowidを逐次取得し、単一SAVEPOINT内で各行／INSERTの各VALUES組を1行ずつ更新してRETURNINGを逐次検査する。SQLiteのRETURNINGは最初のiterate結果を返す前に文全体の変更と結果を蓄積するため、単に一括文をiterateするだけでは上限にならない。全行の事前像・事後像・履歴・競合トークンは同じSAVEPOINTで確定／失敗時に取消する。物理テーブルはアプリが生成するrowidテーブルであり、独自のstatement triggerや複数行同時変更を要する制約を持つ外部スキーマは対象外とする。1000件を超える更新も件数を返すが、取得中に各像が10万行または約1600万文字を超えたらロールバックして明示的に拒否する。更新対象DBのサイズ上限は1.28億バイト、更新文は100万文字、式ノード256個・文字連結2回、連結式の入力像は1項目400万文字、実行の逐次期限は5秒。SQLite同期APIには進捗ハンドラーがなく、単一のSQLite stepは中断できないため、文・DB・行・文字の上限で個々のstepの負荷も制約する。サブDB書込みはS08の接続・共有取引・復旧設計が未確定のためブロックし、読み取り専用のまま維持する。DISTINCTの取得列にない列による並べ替えは、曖昧な結果を返さず拒否する。バイナリとの比較は別途未検証。

## 原典API・読取SQL対応表

| 原典（XFTableOperator.java） | Web実装と検証 |
|---|---|
| 82–199 操作名/テーブルID・SQL文字列コンストラクター、setSelectFields、setDistinctFields | 操作名/SQL、射影・DISTINCT、異名アプリ単体試験 |
| 250–448 addKeyValue 2/4引数、setOrderBy、addWhere、setSqlText、getSqlText | 型付き比較、SQL式、明示SQL優先・NULL意味論の単体試験 |
| 450–629 getSqlText / SQL組立 | 定義ベースのFROM/JOIN置換、SQL文/関数/列 authorizer；単一SQL原文保持 |
| 200–249 setValueOf / addValue と80–199の書込みSQLコンストラクター | application-script-environment.ts → application-table-operator.ts / application-operator-write-sql.ts；操作名・SQL文字列、異名定義、NULL・引用符・桁数のwrite単体/E2E試験 |
| 250–629 書込み用addKeyValue / addWhere / setSqlText / SQL組立 | 同じ型付き条件、単一表AST検査、上書き優先・式の厳密十進変換；write単体試験 |
| 630–748 execute / Select / Count / Insert / Update / Delete | 1000件超、集約/CTE/結合/副問合せ/条件と計数、書込み件数・SAVEPOINT原子性・親取引の単体試験 |
| 1039–1108 resetCursor / next / setCursorAt / previous / getRowCount / getValueOf / hasValueOf | 空結果の再検索・未実行空文字・境界/再実行のゲスト試験 |

原典は任意の接続先SQLを渡せるが、Webではプロジェクト内の定義済み表の読取に限定し、DB間参照やアプリ外メタデータへのアクセスは認めない。書込みSQLは単一表の安全なSQLite部分集合として実装した。原典のJDBC固有の方言・接続先/自動コミットoverloadは任意SQL実行ではなく、主DB親取引に制限する。原典バイナリのWindows/Macでの全ケース比較・方言差は未検証。サブDB接続/共有取引/復旧はS08依存で未対応。

## 検証

更新検証 `application-table-operator-write.test.ts` / `application-table-operator-write-review.test.ts` / `application-table-operator-import.test.ts` / `tests/e2e/table-operator-write.spec.ts` は操作名/SQLコンストラクター、Web作成/旧定義取込、異名テーブル、0件・1000件超・複数VALUES、20桁小数・日本語・NULL・引用符、条件式とaddWhere、一意制約失敗のSAVEPOINTによる履歴/版の原子性、親取消、禁止された副問合せ/不一致操作種別、DECIMAL定数・整数列の正確な代入、同一表の修飾列/引用表名/小文字表名、事前・事後像、10万行および逐次実行期限の上限失敗での行・履歴・版の不変性、SQLコンストラクター後の変更APIでの表保持、引用済み値/NULL/日付空値とVARCHAR短桁のLIKE特殊文字・CHAR LIKEパターンのgetSqlText往復、複数行の文字列拡大をRETURNINGの一括展開前に停止する試験、ブラウザ実行を確認する。既存のルール実行試験はネスト呼出し・明示commit/rollback・競合トークンを検証する。

`application-table-operator.test.ts` でQuickJSから実際に呼び出し、異なるテーブルID、取得列、重複除去、複数ソート、20桁小数、負の条件、異表同名項目、十進集約・演算、循環小数の明示エラー、CTE・集合演算、複合条件、引用符/SQL注入文字列、NULL、大小文字と日本語のLIKE、カーソル、カウンター、上限超過を確認する。テスト用の一時プロジェクトだけを変更する。原本の受注生産は別途 `tools/verify-application.ts` で新規の検証用プロジェクトへ取り込んで確認する。

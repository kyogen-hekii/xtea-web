# 固定検索条件

機能の `FixedWhere` を一覧・単票・見出しの読取に、明細の `FixedWhere` を明細読取に適用する。元のXF310の `HeaderFixedWhere` / `DetailFixedWhere` は、それぞれ見出しと明細の条件として扱う。明細側は取り込み時に共通定義へ投影済み。見出し側は明示的なWebの `FixedWhere` があればそれを使い、未指定なら元属性を読む。原本XMLや既存保存版を書き換えない。

## 対応する条件式

FROMのカンマリストはJOINより低い優先順位とし、`A, B RIGHT JOIN C`は`A CROSS JOIN (B RIGHT JOIN C)`として評価する。ONはその結合の両側（および外側問合せの相関scope）だけを参照できる。カンマで別れたUSING列は同一列へ統合せず、未修飾名の曖昧さを保持する。投影文字列内の`(` / `)`は構文の括弧として数えない。

TIMESTAMPは保存文字列を書き換えず、日付・時刻・ナノ秒の共通keyで比較する（`.1`と`.10`、小数部なしと`.0`は同値）。相関条件の外側FROMは明示的な別名を共有し、sub-DB viewの投影式そのものを項目修飾子には使わない。

RV-S30-1106B-02はO02統合で修正済み。LIKE/ESCAPEと文字の大小比較はDEFAULTと同じ`sql-native-functions.ts`のadapterを使い、main・persistent/one-shot子プロセスで共有する。`_`はUTF-16の1単位（`😀`には2個必要）、ESCAPEはUTF-16で1単位。NULL ESCAPEと幅エラーはNULL値より先に拒否し、不正なエスケープ列は原本の照合経路で到達した場合だけエラーになる。末尾を先に全検証する実装やSQLite GLOB/LIKEには置換しない。

- 型付き数値式の単項`+`/`-`、`+`/`-`/`*`/`/`、`ABS`/`ABSVAL`/`SQRT`/`MOD`、`LENGTH`。O02と同じ型・桁・除算scaleと唯一の実行providerを使い、値は束縛する。各DECIMAL二項演算結果は親の演算へ渡す前に束縛されたprecision/scaleへ正規化し、DOUBLEのSQL境界は負のゼロを保持しない。INTEGER系の桁あふれやゼロ除算は拒否し、LENGTHは固定型の格納長と可変文字のUTF-16長を区別する。バイナリのLENGTH/連結はC7のO02共有raw-byte catalog統合まで述語で操作名付き拒否とし、UTF-16として解釈しない（DEFAULT定数のLENGTHは実際のbyte数を使う）。数値の定数・式の投影、`SELECT DISTINCT/ALL`にも対応する。未提供の接続identity/schema/roleとlocale日時はD15を明示して拒否する。

- 一次テーブルの物理項目（未修飾、または同じテーブルIDで修飾）。英数字・アンダースコア・日本語の項目名。項目名の大小文字は区別しないが、同一視すると複数項目になる場合は拒否。
- `=`, `<>`, `!=`, `<`, `<=`, `>`, `>=`、`AND` / `OR` / `NOT`、括弧。
- `IS NULL` / `IS NOT NULL`、`IN` / `NOT IN`、`BETWEEN` / `NOT BETWEEN`。
- 文字項目の `LIKE` / `NOT LIKE`。`%` と `_`、1文字の `ESCAPE`。大小文字を区別する。
- 文字列・整数・小数・NULL・TRUE/FALSEのリテラル。単引用符の二重化で引用符を表す。原本に合わせ二重引用符も文字値として解釈する（識別子の引用には使わない）。
- 同じ型の項目間比較、および整数/小数の混合比較。小数は共通の小数桁数で精度を保って比較する。
- 固定条件の `'SESSION_ATTRIBUTE:名前'` / `'USER_ATTRIBUTE:名前'`（数値等では引用符なしも可）は、どちらも `session.getAttribute(名前)` 相当のセッション属性を参照する（`XFUtility.java` 774–838）。検索フィルタの `VALUE(USER_ATTRIBUTE:ID/Name/EmployeeNo)` がログイン利用者の属性を参照するのとは異なる。未設定属性を利用者の同名属性で補わずエラーにする。SQLを組み立てた後の文字列置換は行わず、単一の値としてバインドする。見出し・明細のBRで属性を設定した場合も、その後の読取で解決する。この属性だけでは認証・認可にはならない。

- `IN` / `NOT IN (SELECT ...)`、`EXISTS` / `NOT EXISTS`、右辺のスカラー副問合せ。値の副問合せは同じ実行定義に宣言された表の物理項目、型付き定数・catalogの式、TRUE/FALSE（または入れ子のスカラー副問合せ）を1列選択し、検証済みの結合・集約・集合演算・VALUES・pagingと任意の`WHERE`/SQL別名（`AS`は省略可）を指定できる。相関・入れ子も同じスコープ解決を使う。`EXISTS`だけは`SELECT *`と型未確定の定数・属性の投影も指定できる。TRUE/FALSEの型は比較先から借りず、既存のBOOLEAN binderを使う。値の副問合せで定数の型を比較先から推測しない（型付き式adapterが必要なものは明示拒否）。スカラー0行はNULL、複数行は明示エラーであり、SQLiteの先頭1行を採用しない。プロジェクト・実行文書の外、物理内部表、schema名で指定した表、保護対象の資格情報項目は拒否する。宣言済み副DBは既存の読取専用resolverを使う。

EditorのE14・通常編集の確認事項・実行時は同じ`parseSqlPredicate`の構文木を使う。無効な下書きは保持して修正できるが、適用対象の全機能・見出し・明細・参照・候補の条件にエラーがあれば、DB差分検査・バックアップ・適用の前に停止する。物理項目名・演算子を検証してからSQLを生成する。元のSQL文字列をSQLiteへ渡さない。固定条件は親キー条件、ユーザー検索条件と括弧付きのANDで結合し、件数・ページ送りより前に適用する。CHARの比較値はフィールド幅へ空白埋めする。文字比較そのものはDerbyと同じく短い側をU+0020で補い、JavaのUTF-16単位で比較する（末尾空白の除去だけでは制御文字との大小関係が変わるため、順序比較には使わない）。NULLと空文字を同一視せず、通常のNULL比較はSQLのUNKNOWNとして扱う。20桁DECIMALを浮動小数へ変換しない。

固定条件は読取対象を決める設定であり、DBのCHECK制約や利用者認証ではない。既存レコードの更新・削除では、変更前の行を固定条件付きで読み、条件外のキーの直接指定を拒否する。条件内の行を更新して条件外へ移す（未処理→処理済み等）ことは可能。新規行を条件内に強制したり、条件から値を自動補完したりはしない。XF310は固定条件に一致する明細集合を一括編集し、隠れた行の混入・省略による更新を拒否する。

## D16(a): 内部cache・評価回数・実行計画と希少機能（1111a）

2026-11-11の [D16(a)](milestones/m1-decisions.md) / [ADR 0008](adr/0008-engine-internals-and-rare-features.md) により、Derbyの値の使い回し/再生成、volatile関数の評価回数・順序、実行計画依存の結果は**区分1の仕様差**とする。正確なactivation-cache modelingは残件ではない。ただし原本と結果が変わりうる形を黙って通すことは許容せず、位置と理由を示して、定義の検査・fold・SQL実行/子プロセス起動前に拒否する。拒否した定義も保存・再読込・編集・書出しでき、有効版・データ・backupは変更しない。

共有modelの同じ検査をEditor/E14・公開前検査・FixedWhere・DEFAULT binderとmain/persistent/one-shotで使う。NOTの奇偶やDe Morgan変形、元のNOT IN/NOT BETWEEN表記を推測せず、cache-sensitiveなoperandを両極性で保守的に検査する。例えば `NOT ((CASE ID WHEN ID THEN 2 ELSE 3 END) IN (0,1))`、NOT NOT、AND/OR越しのNOTも拒否し、単一値INの比較への変換やANY/SOME/ALLの反転も例外にしない。NULLIFが保持する左cacheで保護された形は維持する。

1106c round 7で通常のCASEとして実行していた計画依存のbound/listも、今回のD16により**推測した結果を返さず拒否する**。例: 複合索引 `(K,ID)` の `K>=0 AND ID BETWEEN (CASE 2 WHEN 2 THEN 1 ELSE 2 END) AND 3`。索引の有無・選択や自己参照性を推定するheuristicは置かない。`<>` 自体はkeyではないが外側NOTで `=` に反転できるので、fieldと比較するcache-sensitiveなboundは演算子によらず保守的に拒否する。

根拠（固定Derby 10.12.1.1）: `NotNode.java:69`、`InListOperatorNode.java:128–145,400–465,678–728`、`BetweenOperatorNode.java:79–140,178–238,254–298`、`PredicateList.java:789–887,3486–3492`、`ConditionalNode.java:570–575`。これは原本の構文拒否という主張ではない。RV07の非nullable CASE/ALLと外側比較配下のNOT INの過剰拒否も、D16で許容する**仕様差**であって未完の工学課題ではない（`ConditionalNode:259–261`、`SubqueryNode:1389–1423`、`BinaryComparisonOperatorNode:314–324`）。

SQLのXMLPARSE/XMLSERIALIZE/XMLQUERY/XMLEXISTSと、catalogue/signature/bodyがない非標準Java SQL関数は**区分3の仕様差**として拒否する。ただしヘルプ・同梱sample・取り込んだprojectで使用が分かれば、新しい判断なしに実装対象へ戻す。SQL XMLと.xeaf/.xeadのXML形式、またはS01が扱う標準Java script APIは別物である。確認したDriver help HTML・Skeleton・取込fixtureではSQL XML名/Java SQL catalogue定義markerに一致がなく、使用がないという世界全体の証明ではない。PDF本文・未提供Modeler原本等の未検索範囲も残す。

RV-O02-1111A-01では、この検査をVALUES・scalar/IN/ANY/ALL/EXISTS副問合せ・派生列・集合演算の両operand・全query body（投影、WHERE/ON、GROUP/HAVING、ORDER/paging）へ伝播した。queryの包み、correlation、DISTINCT、materializationやflatten不可という推測は安全の根拠にしない。例えば `K>=0 AND ID=(VALUES(CASE 2 WHEN 2 THEN 1 ELSE 2 END))` もSQL実行前に拒否する。computed input slotも追跡し、実際に保持される局所NULLIF左cacheだけは維持する。35経路の構文・公開・main/両子プロセスの成功/拒否対照とsource別一覧は [O02のquery-graph audit](tasks/O02.md#one-flattening--regenerable-position-audit-table) に記録した。

**拒否する全形と区分・使用調査・制限・全経路の証拠は、一つの正準表 [O02作業記録「One D16 refused-form table」](tasks/O02.md#one-d16-refused-form-table-authoritative-current-inventory) にまとめる。** 通常の値・型・丸め・NULLや標準SQL関数/CAST/日時の残り、binary LENGTH/CONCATを希少機能として隠さない。D11(c)/D15(b)の実装は後続作業で、この変更に含めない。

## 根拠・制限

配布版 `Function100.HTML` / `Function200.HTML` / `Function300.HTML` / `Function310.HTML` の固定Where仕様、および公開 [XFUtility.java](https://github.com/xead/XeadDriver/blob/master/src/xeadDriver/XFUtility.java)、[XF200.java](https://github.com/xead/XeadDriver/blob/master/src/xeadDriver/XF200.java)、[XF310.java](https://github.com/xead/XeadDriver/blob/master/src/xeadDriver/XF310.java) のSELECT生成を確認した。公開ソースと配布版の同一性は未確定。

1106cでは、述語の型付き式をO02と同じbinder・lowering・`sql-native-functions.ts`のcatalogへ接続した。実装済みの文字列・日時・型変換・CASE/NULLIF/COALESCE・SYSFUN/JDBC関数は、行の型とNULL/エラー順序を保ってmainと両SQL子プロセスで共用する。catalogにない関数は名前と理由を表示して拒否し、SQLite組込み関数で代用しない。文字数値の暗黙算術も同じbinderを使う。副問合せには、宣言済み表のINNER/CROSS/LEFT/RIGHT・NATURAL/USING結合、COUNT/SUM/AVG/MIN/MAXとDISTINCT、GROUP BY/HAVING、UNION/INTERSECT/EXCEPTのALL/DISTINCT、1列VALUES、ORDER BY/NULLS FIRST/LASTと整数OFFSET/FETCH、ANY/SOME/ALLを追加した。数値集約と文字・日時の順序は共通の正確数値・UTF-16 helperを使う。FULL JOINはDerby 10.12の構文にないため拒否する。

1106c継続でREALのbinary32演算・昇格・比較・範囲/ゼロ検査、文字数値の暗黙変換とMOD、型付き派生FROM、ON結合の括弧、集合演算の出力名ORDER BY/括弧内paging/共通型への変換、未型付けNULLの1列VALUES、BIGINTのOFFSET/FETCH（programmatic parameterとセッション値を含む）を追加した。Derby 10.12はOFFSET/FETCHの算術式を許可しないため、それらは拒否する。JDBC LIMIT 0は残り全件を意味する。原本はDBMS固有のSQLも組み込めるが、Web版は検証済みprofileに限定する。catalog未実装の関数/CAST系列（REALのgetString依存CHAR/DECIMAL変換を含む）、括弧付きjoinの別名・複合USING/NATURAL scope、派生表の複数列集合演算/VALUESなどの未検証profile、コメント、複数文、指数表記、空白を含む引用識別子、文字列内の部分的な属性展開は未対応。外部DB方言はD2によりM1後であり、Derbyの残る式は別途実装が必要である。値は既存の項目型・桁数の検証を通すため、列の型や桁数から外れる比較定数も拒否する。条件式は16000文字・512要素・32段の入れ子まで。未対応の構文や未知の項目を、読取時に条件から落とさない。

テーブルの `ActiveWhere` と `RangeKey` は[D3(a)](milestones/m1-decisions.md)により、不透明な文字列として保持・編集し、画面・参照・TableEvaluator・帳票・公開時検証では解釈しない。配布版1.3.36のEvaluator観測は[U04証拠](tasks/U04-evidence.md)。一方、配布ヘルプ `Table.HTML:169` は範囲参照の複数行検索と順序を説明しており、古い実動版の範囲・終端仕様は未確認である。`Refer.Order`（参照定義順）は行検索順ではない。これらの属性を `FixedWhere` に自動移行しない。

既存Webプロジェクトが非空ActiveWhereによる絞り込みに頼っていた場合、この変更後は表示行が増え、以前は除外されていた参照先を受け入れることがある。新バイナリの起動だけでも適用済み定義の振る舞いが変わり得る。業務データは自動変更しない。機能・参照の `FixedWhere` は独立して引き続き有効であり、必要な変更は範囲を確認した利用者が明示的に行う。

参照定義の属性を使う固定条件は、非強制で、下流にも強制する参照がない場合はセッション値を解決せずに構文だけ検査して公開できる。直接・間接に整合性を強制する場合は、D11(c)の方針は決定済みだが公開契約の実装は後続作業のため、現時点では適用を拒否する。認証済み利用者を推測して検証を通すことはしない。原本で確認できた固定条件は機能・見出し・明細用であり、`Refer.FixedWhere` のWeb側の解釈を原本互換とは主張しない。配布help `Function100.HTML:39`、`Function300.HTML:35,67` は固定Whereを一次表の物理項目に限定し、Driverの一次SELECTも参照表をJOINしない（`XF100.java:5740–5748`）。従ってDriverの参照別名を固定Where内の暗黙のSQL JOINとして解釈しない。参照先を指定するSQL副問合せでは、そこで宣言したSQL別名を使う。詳しくは `docs/tasks/S12.md`。任意SQL全般や固定条件の全互換を実装済みとはしない。

TableEvaluatorの診断SQLに埋め込まれた固定条件も同じ翻訳を使い、bounded TableOperator子プロセスには同じ比較・スカラー件数検査関数を登録する。これは一般的なraw SQL/投影文法全体（S06）の完成を意味しない。実装チェックポイントと未完の関数・式は[作業記録](tasks/S30.md)を参照。

テストでは演算子の優先順位、SQLのNULL論理、CHAR空白、20桁小数、LIKEのエスケープ、属性値に含まれるSQL文字、未対応構文の拒否、51件のページ送り、親の分離、条件外キーによる更新/削除の拒否、条件から外れる更新、XF310の対象集合・取消を検証する。

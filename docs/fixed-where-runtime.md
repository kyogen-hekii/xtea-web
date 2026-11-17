# 固定検索条件

機能の `FixedWhere` を一覧・単票・見出しの読取に、明細の `FixedWhere` を明細読取に適用する。元のXF310の `HeaderFixedWhere` / `DetailFixedWhere` は、それぞれ見出しと明細の条件として扱う。明細側は取り込み時に共通定義へ投影済み。見出し側は明示的なWebの `FixedWhere` があればそれを使い、未指定なら元属性を読む。原本XMLや既存保存版を書き換えない。

## 対応する条件式

以下の一般的な演算一覧はD16の型別制限を受ける。binaryの最終allow-listはNULL/COUNT ALL/equality/IN/plain selectionだけであり、固定幅でも順序・重複削減やbyte LENGTH/連結を公開対応としない。

FROMのカンマリストはJOINより低い優先順位とし、`A, B RIGHT JOIN C`は`A CROSS JOIN (B RIGHT JOIN C)`として評価する。ONはその結合の両側（および外側問合せの相関scope）だけを参照できる。カンマで別れたUSING列は同一列へ統合せず、未修飾名の曖昧さを保持する。投影文字列内の`(` / `)`は構文の括弧として数えない。

TIMESTAMPは保存文字列を書き換えず、日付・時刻・ナノ秒の共通keyで比較する（`.1`と`.10`、小数部なしと`.0`は同値）。相関条件の外側FROMは明示的な別名を共有し、sub-DB viewの投影式そのものを項目修飾子には使わない。

RV-S30-1106B-02はO02統合で修正済み。LIKE/ESCAPEと文字の大小比較はDEFAULTと同じ`sql-native-functions.ts`のadapterを使い、main・persistent/one-shot子プロセスで共有する。`_`はUTF-16の1単位（`😀`には2個必要）、ESCAPEはUTF-16で1単位。NULL ESCAPEと幅エラーはNULL値より先に拒否し、不正なエスケープ列は原本の照合経路で到達した場合だけエラーになる。末尾を先に全検証する実装やSQLite GLOB/LIKEには置換しない。

- 型付き数値式の単項`+`/`-`、`+`/`-`/`*`/`/`、`ABS`/`ABSVAL`/`SQRT`/`MOD`、`LENGTH`。O02と同じ型・桁・除算scaleと唯一の実行providerを使い、値は束縛する。各DECIMAL二項演算結果は親の演算へ渡す前に束縛されたprecision/scaleへ正規化し、DOUBLEのSQL境界は負のゼロを保持しない。INTEGER系の桁あふれやゼロ除算は拒否し、LENGTHは固定型の格納長と可変文字のUTF-16長を区別する。バイナリのLENGTH/連結は低level catalogの存在を公開対応と数えず、最終D16規則で可視拒否する。保持するbyte equality/COUNT/NULL/selectionは空・奇数長・high byteもUTF-16へ変換しない。CLOBのLENGTH/SUBSTR/TRIM/LOCATE/連結も型の系譜を保つ。LOCATEの第3引数は原本どおりINTEGERだけ（他の数値型は明示CASTが必要）。TRIM/LTRIM/RTRIMのBOOLEAN/DATE/TIME等の暗黙VARCHAR変換も共有CASTを使う。SUBSTRINGはJDBC `{fn SUBSTRING(...)}`だけを組込みとして扱い、裸のSUBSTRINGで代用しない。数値の定数・式の投影、`SELECT DISTINCT/ALL`にも対応する。未提供の接続identity/schema/roleとlocale日時はD15を明示して拒否する。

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

2026-11-11の [D16(a)](milestones/m1-decisions.md) / [ADR 0008](adr/0008-engine-internals-and-rare-features.md) により、Derbyの値の使い回し/再生成、volatile関数の評価回数・順序、実行計画依存の結果は**区分1の仕様差**とする。正確なactivation-cache modelingは残件ではない。ただし原本と結果が変わりうる形を黙って通すことは許容せず、静的に識別できる形は位置と理由を示して、定義の検査・fold・SQL実行/子プロセス起動前に拒否する。RV-S30-1111A-07/08の最終規則では、固定/可変/LONG/BLOBの全binary familyについて順序・代表byte選択・重複削減を静的拒否する。宣言幅も保存carrier幅も安全性の証拠にせず、データをpad/修復して通さない。拒否した定義も保存・再読込・編集・書出しでき、有効版・データ・backupは変更しない。

共有modelの同じ検査をEditor/E14・公開前検査・FixedWhere・DEFAULT binderとmain/persistent/one-shotで使う。NOTの奇偶やDe Morgan変形、元のNOT IN/NOT BETWEEN表記を推測せず、cache-sensitiveなoperandを両極性で保守的に検査する。例えば `NOT ((CASE ID WHEN ID THEN 2 ELSE 3 END) IN (0,1))`、NOT NOT、AND/OR越しのNOTも拒否し、単一値INの比較への変換やANY/SOME/ALLの反転も例外にしない。NULLIFが保持する左cacheで保護された形は維持する。

1106c round 7で通常のCASEとして実行していた計画依存のbound/listも、今回のD16により**推測した結果を返さず拒否する**。例: 複合索引 `(K,ID)` の `K>=0 AND ID BETWEEN (CASE 2 WHEN 2 THEN 1 ELSE 2 END) AND 3`。索引の有無・選択や自己参照性を推定するheuristicは置かない。`<>` 自体はkeyではないが外側NOTで `=` に反転できるので、fieldと比較するcache-sensitiveなboundは演算子によらず保守的に拒否する。

根拠（固定Derby 10.12.1.1）: `NotNode.java:69`、`InListOperatorNode.java:128–145,400–465,678–728`、`BetweenOperatorNode.java:79–140,178–238,254–298`、`PredicateList.java:789–887,3486–3492`、`ConditionalNode.java:570–575`。これは原本の構文拒否という主張ではない。RV07の非nullable CASE/ALLと外側比較配下のNOT INの過剰拒否も、D16で許容する**仕様差**であって未完の工学課題ではない（`ConditionalNode:259–261`、`SubqueryNode:1389–1423`、`BinaryComparisonOperatorNode:314–324`）。

SQLのXMLPARSE/XMLSERIALIZE/XMLQUERY/XMLEXISTSと、catalogue/signature/bodyがない非標準Java SQL関数は**区分3の仕様差**として拒否する。ただしヘルプ・同梱sample・取り込んだprojectで使用が分かれば、新しい判断なしに実装対象へ戻す。SQL XMLと.xeaf/.xeadのXML形式、またはS01が扱う標準Java script APIは別物である。確認したDriver help HTML・Skeleton・取込fixtureではSQL XML名/Java SQL catalogue定義markerに一致がなく、使用がないという世界全体の証明ではない。PDF本文・未提供Modeler原本等の未検索範囲も残す。

RV-O02-1111A-01では、この検査をVALUES・scalar/IN/ANY/ALL/EXISTS副問合せ・派生列・集合演算の両operand・全query body（投影、WHERE/ON、GROUP/HAVING、ORDER/paging）へ伝播した。queryの包み、correlation、DISTINCT、materializationやflatten不可という推測は安全の根拠にしない。例えば `K>=0 AND ID=(VALUES(CASE 2 WHEN 2 THEN 1 ELSE 2 END))` もSQL実行前に拒否する。computed input slotも追跡し、実際に保持される局所NULLIF左cacheだけは維持する。35経路の構文・公開・main/両子プロセスの成功/拒否対照とsource別一覧は [O02のquery-graph audit](tasks/O02.md#one-flattening--regenerable-position-audit-table) に記録した。

**拒否する全形と区分・使用調査・制限・全経路の証拠は、一つの正準表 [O02作業記録「One D16 refused-form table」](tasks/O02.md#one-d16-refused-form-table-authoritative-current-inventory) にまとめる。** 通常の値・型・丸め・NULLや標準SQL関数/日時を希少機能として隠さない。ただしRV-S30-1111A-07/08の明示的なbinary allow-listは下表の区分1/3であり、byte LENGTHもkeep-only規則の外として可視拒否する。D11(c)に加え、D15(b)のproject contextは `22ad11b2` / `4eb13024` でS30へ統合済み。未設定contextの拒否は維持する。

### S30がD16で拒否する全形（1111a）

次表は共有O02 policyのS30側の一覧である。SQLとして原本が不正な形、D15の未設定context、通常の未実装adapterはD16と混同しない。区分2（エラー文面・stack・細かなSQLSTATE・検査時点）は追加の関数拒否を作らず、成功/失敗・例外の種類・取消/rollback/DB効果は引き続き合わせる。

| 区分 | 拒否する形 | 理由 |
| --- | --- | --- |
| 1 | RAND/RANDOM（固定seed・dead arm・伝播inputを含む）をNULLIFの両operand、COALESCE/VALUEの引数、BETWEENの各operand、simple CASE selector、IN/NOT INの左・list/query、quantified operand/queryに置く形 | activation cache・呼出し回数/順序への依存。 |
| 1 | DEFAULT/valueまたは述語/query全体のgraphにvolatile呼出しを2個以上含む形（排他的/dead arm、文字/byte連結、入れ子seedも含む） | `BinaryOperatorNode:536–583`のreceiver/operand評価順。別statementやstatement-stable CURRENTは別扱い。 |
| 1 | COALESCE/VALUEのreceiver再生成が、保護されていないsimple CASE selectorへ到達する形 | `ConditionalNode:570–575` / `CachedValueNode:99–113`のselector clear。実際に保持されるNULLIF左cacheだけはbarrier。 |
| 1 | BETWEEN/NOT BETWEENとIN/NOT INの各operand/listに保護されていないsimple CASEを含む形（単一値list、DEFAULTも含む） | plan bound / IN正規化。NOTの極性・索引の有無で推測しない。 |
| 1 | ANY/SOME/ALL左operandの保護されていないsimple CASE/volatile、またはvolatileなquery | quantified null guard/回数。RV07の非nullable CASEの保守的拒否も含む。 |
| 1 | fieldとvolatile/保護されていないsimple CASEを比較する形（左右・全比較演算子、scalar/query/derivedの包みも含む） | plan依存のkey再生成。<>も外側NOTで反転できる。RV07の外側比較内NOT INの保守的拒否も含む。 |
| 1 | JDBC ADDがnanos==1000000000またはNULL-TIME encoded -1の非normal DVDを作り、通常TIMESTAMPへlosslessに運べない場合 | 内部DVDを別の正常値へ勝手に正規化しない。利用時に拒否する。 |
| 1 | 全binary family（固定/可変 FOR BIT DATA、LONG、BLOB、alias）の `< <= > >=`、BETWEEN、ORDER key、MIN/MAX、DISTINCT、GROUP key、ALLなし集合、派生/副問合せdedup。保守的にINTERSECT/EXCEPT ALLも拒否 | 宣言BINARY(2)でもordinary save/DEFAULT/migrationは01/0120/0100をpadせず保持する。位置・理由付きで静的拒否し、width/common-width padding/window sort/rank例外は削除。保持するのはplain raw selection/UNION ALL、IS [NOT] NULL、COUNT(*)/COUNT ALL、pad-semantic =/<>/IN/NOT IN（column/literal/raw parameter）。 |
| 3 | CHAR/VARCHAR/LONG FOR BIT DATA・BLOB（内部aliasを含む）のcomputed binary: byte連結/CONCAT、binary target CAST/変換、binary結果CASE/COALESCE/VALUE/NULLIF、およびそれらを公開するscalar/derived/query | RV-S30-1111A-04/05の条件付き承認。幅のLONG昇格・内部carrier再利用を推測しない。NULL/dead/空入力、中間式でも位置・理由付き静的拒否。最終keep-only規則によりbinary LENGTH等のscalarも拒否する。column/binary literal/NULL/raw parameter自体と上記のNULL/COUNT/equality/selectionだけを維持する。使用調査で原本利用が判明すれば実装対象へ戻す。 |
| 3 | XMLPARSE/XMLSERIALIZE/XMLQUERY/XMLEXISTS、XML_DOC_ANY/sequence/XPath/JAXP | 調査済みusage corpusに現れない条件付きの希少機能。発見した使用は新しい判断なしに実装対象へ戻す。定義XMLとは別。 |
| 3 | signature/body/classpath/type mappingがなく、提供help/sample/importに使用がないqualified Java SQL routine/UDT | 推測したroutineを作らない。既知SYSFUN・標準集約・標準Java script APIは除外対象ではない。 |
| 3 | 実際のreceiver/folding DVDが未確定のinferred LONG連結で32700を超える場合、およびfamily不明の旧2引数CONCATで32700を超える場合 | O02 R11で承認されたprovenance fallback。明示LONGの境界やCLOBの通常動作は実装済みで、原本が全inferred LONGを拒否するという主張ではない。 |

SQL XML/Java SQLの使用調査は、SHA256 `514e55bb98b1ed06862ce52994e1370a11091c989ee7544488f9b7d9f45aeb66`のinstaller内21 help HTML（Shift_JIS）・2 support text・2 Skeleton project、提供3 native取込fixture、3 manual/source-indexを再検索した（`.scratch/s30-d16-corpus.json`）。検索可能な本文でSQL XML名とJava SQL catalogue markerは0件、help/supportの25 artifact hashは全一致。**2 PDF本文はextractor不在で未検索**、未提供のModeler/tutorial全体や追加利用者projectまで使用がないとは主張しない。詳細と各source pinは[今回のS30記録](tasks/S30.md#batch-1111a--review-sized-checkpoint--current-disposition)。

RV-S30-1111A-04/05のcomputed-binary使用調査は、同じ固定installerの21 help HTML・2 support text・2 Skeleton、提供3 native取込fixtureに加え、2 PDF本文（全6頁、local pdfjs-distで抽出）を確認した。該当SQL利用とbinary fieldは見つからず、synthetic regressionは原本利用証拠から除外した。未提供Modeler/tutorial全体・追加利用者projectは未確認であり、世界全体の不存在証明ではない。[S30の事前監査・影響表](tasks/S30.md#rv-s30-1111a-0405--computed-binary-boundary-auditchecklist-before-code)を参照。上のXML/Java SQL調査のPDF未検索は当時の別scopeである。

### LOB・formatter・残件の区別

canonicalな `LONG VARCHAR FOR BIT DATA` と内部alias `LONGVARBINARY`（および通常bit型/long文字列の対応する綴り）は、共有family resolverで同じ型へ解決してから合法性を調べる。直接/派生/computed/NULL、集合演算と解決後のdescriptorでも綴りによる抜け道を作らない。`COUNT(ALL)`はraw bytesをUTF-16へ変換しない。RV-S30-1111A-01の修正・検査範囲は[S30記録](tasks/S30.md#rv-s30-1111a-01-disposition--2059d029)。

CLOB/long文字列の原本comparability制限は維持する。binaryはcoordinatorの最終allow-listに従い、BLOB/LONGも含めてNULL/COUNT ALL/raw selectionとpad-semantic equality/INだけを保持し、順序・代表byte選択・dedupは固定幅でも拒否する。COUNTはbyte値の有無だけを数えてUTF-16へdecodeしない。普通の保存・DEFAULT・migrationはraw bytesを変更しない。SQL SUBSTRのreceiverは文字/CLOBだけであり、JavaのSQLBinary.substringが存在することをSQLの合法性とは取り違えない。統計集約は原本のDOUBLE二つのsumによる式を使い、安定化した別の分散へ変えない。空/NULLのみとsample単一行はNULL、非有限の最終結果は失敗であり、wireのJSON NULLで隠さない。

CHAR/VARCHAR datatype関数の第2引数は整数の長さで、DB2のformat名ではない（G:6965–6973）。原本にないformat名構文をD15 localeへ読み替えない。UPPER/LOWER/UCASE/LCASE、locale文字列やcalendar依存の変換はD15の明示context未設定時に理由付き拒否を続ける。`IDENTITY_VAL_LOCAL()`と`CURRENT ISOLATION`は1111a continuationで共有ownerに実装した（binary ORDER BYはRV07/08で退役）。両接続値はD16除外ではなく、監査済みの到達可能profileに対応する通常組込みである（下記）。**case 6のD15統合は完了し、S30全体の独立review/full gate・未検証profileの扱いは引き続き可視化する**。外部DBだけはD2でM1後。

### EXISTS wildcard: 型・列数の検査前に `*` を消さない

RV-S30-1111A-10 (`2d0aff63`) では `*` / `alias.*` を現在のFROM scopeの物理列へ展開し、列数・型・binding・派生query provenanceを共有comparability/cache検査まで保つ。`EXISTS(SELECT DISTINCT * FROM F)` のbinary列を隠さず、F(ID,B)のwildcard EXCEPTは既存の複数列tuple adapter拒否になる。単列の派生wildcardでもbinary DISTINCT/集合削減は位置付きの同じD16区分1拒否であり、NULL・空表・wrapperは例外にしない。

検査後にだけ、DISTINCT・集合・GROUP/HAVING・ORDER/pagingのないplain physical FROMのEXISTS単独wildcardを1へ縮約できる。集合operandや派生/括弧付きrelationの出力は保持し、原本の行差を `{1} EXCEPT {1}` に変えない。plain/qualified/wrapped/derived EXISTSと非binary単列EXCEPTはmain/persistent/one-shotで成功を確認した。scalar/INの値wildcardと、USING/NATURAL派生unqualified wildcardの列順adapterは未対応のまま可視拒否する。最終self-checkは73 complete files / 6,981通常pass + 20既存expected-native alarm（独立review/gateではない）。[S30 RV10記録](tasks/S30.md#rv-s30-1111a-10--preserve-wildcard-families-through-validation-plan-before-code) と `.scratch/s30-rv10-verification.json` を参照。

RV-S30-1111A-12/13 (`02ef2bd8`) でJOINのwildcard順序とORDER名の解決も共有modelへ修正した。USING/NATURALのunqualified `*` は **join keyを先頭、左の非key列、右の非key列**の順で展開する。USINGは宣言順、NATURALは左側の既に展開された出力順を使い、RIGHTのkey値は論理outer側から選ぶ。qualified `alias.*` は共有join keyを除く（Derby JoinNode:366–453）。FROMのcomma/group/chain境界も維持し、列順が不明なままORDER ordinalの型を推定しない。既存の未対応derived unqualified/grouped USING形は可視拒否を保つ。

unqualified ORDER名は一致する全出力を調べ、異なるbinding/非等価式が重複すれば位置付きの曖昧名エラーにする。同じ列を複数回選ぶ形や同一の正規化式は維持し、qualified ORDERは通常のfield解決を使う。F(B BINARY,ID INTEGER)/G(ID INTEGER)のレビュー2例を含むparser/main/persistent/one-shotとauthored/imported六公開scopeを確認した。最終self-checkは **86 complete files / 7,352通常pass + 20既存expected-native alarm**。独立review/build/browser/gateではない。[S30 RV12/13記録](tasks/S30.md#rv-s30-1111a-1213--wildcard-join-order-and-order-name-ambiguity-plan-before-code) と `.scratch/s30-rv1213-verification.json` を参照。

### D15(b): 確認済み接続値とen_US/ja_JP LONG fixed-UTC profile

`104d7198` をmergeした `22ad11b2` と、case 6の `4eb13024` で、DEFAULTと同じ共有adapterへ述語を接続した。project ownerが確認・版管理したSQL互換contextからUSER/CURRENT_USER/SESSION_USER、CURRENT SCHEMA/CURRENT SQLID、CURRENT_ROLEと合法JDBC USERを評価する。Webログイン名やSQLiteのmainを接続identityとして代用しない。role未選択はSQL NULL、SQL authorization無効時のCURRENT_ROLEはエラーであり、不正なJDBC CURRENT_ROLE escapeも拒否する。取込候補は確認済みcontextにならない。

明示profile `java8-en-US-long-utc-v1` / `java8-ja-JP-long-utc-v1` では、Java 8のcase mappingとLONG日時解析、fixed UTCのCalendarを共有する。UPPER/LOWER/UCASE/LCASE、locale DATE/TIME/TIMESTAMPのconstructor/CAST/typed・JDBC literal/比較/日時extractor/JDBC ADD・DIFFが、行・NULL・派生/副問合せでも同じproviderを使う。host Intl/OS/JVM localeへfallbackしない。DB2のformat名など原本不正の構文は新しく合法化しない。

TRIMの暗黙VARCHAR CASTもSQL contextを保持し、述語loweringはDEFAULTと同じ閉じた依存collector/guardを使う。RV-S30-1111A-06 (`5e952783`) では、暗黙DATE/TIME/TIMESTAMP比較・IN/BETWEENのliteral/positional・named parameter/SESSION・USER属性を、ISOへ束縛する**前**の文字列・型・変換種別で収集する。明示literal/constructor/CAST、二引数TIMESTAMP、文字列EXTRACT、合成CASE変換、case mapping、JDBC Calendar/CHAR/TRIM、identity/schema/role registerも同じcollectorへ接続する。未解決の行入力は元の式・演算種別を保持し、実値の解析は共有native adapterに残す。

context依存のcompiled predicateはコンパイル時のcontext値signatureを保持する。context/profileの解除**または変更**で、main/persistent/forced-one-shotの古いSQL/parameter再実行をD15として可視拒否し、再コンパイルを要求する。RV09ではWHERE内のCASEに検査を任せず、共有execution boundaryがstatement評価前にsignatureを検査する（空表・外側`0=1`・COUNTも対象）。版番号やobject key順には依存せず、同一contextを復元すれば再実行できる。これはpredicateの束縛契約であり、DEFAULTのINSERT時に最新contextを使う従来の意味を凍結しない。既知のISO/NULL bind、型付き日時copy、immutable identity NULL/isolation CSはcontext依存にしない。静的に依存が分かる形は未設定時に空表・dead arm等でも検査し、条件を落とさず、定義は保持する。行文字列のlocale fallbackが必要になる場合も共有adapterが実行時に理由付き拒否する。通常のISO等のcontext不要形式、identity NULL/isolation CSと明示compiler profileの既存契約は変えない。

RV-S30-1111A-09 (`9ee2c030`) は `bindSqlNativeFunctions` と同じconnectionへ共有adapterを設置し、`prepare().all/get/run/iterate` と `exec` の**実行ごとに一度**、閉じたliteral/bind metadataを検証する。prepare時の一度きりやrowの走査有無には依存せず、コメント・引用文字列をSQLとして実行しない。新carrierのrow callbackは検証済みframe内のmetadata membershipだけを確認し、contextの再読込・依存の再検証は行わない。legacy pinned CASEもboundaryで検証し、unpinned DEFAULTは従来のINSERT時contextを使う。mainは検証と本体を同じread snapshotに置く。RV11で所有する明示BEGIN DEFERREDを廃止し、open read cursorによるimplicit snapshotを使う。既存business transactionを借りた場合は終わらせない。所有cursorのsnapshot leaseは最後のcursorの終了まで保持し、各stepのframeを分離する。persistent/one-shotは同じadapterをserializeし、各requestの不変DB image内で検証する（live DB読込やtransaction-control SQLを追加しない）。private preflight中だけ必要なhost管理読込を許し、guest SQLの権限は広げない。

RV-S30-1111A-11 (`2e4ac295`) の所有read leaseは `SELECT name FROM main.sqlite_schema UNION ALL SELECT NULL` cursorを保持し、空catalogでもSQLiteの同一implicit read snapshotを検証/本体へ提供する。**BEGIN/COMMIT/ROLLBACKを発行せず、native `db.isTransaction` はfalseのまま**なので、standalone XF100 AR等の更新許可に化けない。終了・例外・iterator returnはcursorをfinalizeするだけでbusiness workをcommitしない。既存の明示business transactionはそのまま借り、更新・numbering・認可・non-SQL effectsの最終処理は所有者の`endTransaction`に任せる。

所有read中はnative authorizer actionによるDML/DDL/control/write-PRAGMA拒否を既存policyへ合成し、事前prepare済みstatementのAPIにも同じ拒否を置く。読み取りからwriterへ暗黙昇格せず、writerは読み取り開始前にbusiness transactionを所有する。catalog bindingは各connectionでpolicy設置より先に行う。子readerは同じadapterと既存readonly policyを不変DB imageへ使い、親のAR/business transactionを所有しない。追加ownership **21 cases**（実XF100 + 全3readerのnormal/exception/return/borrow）とboundary **27 cases**（empty-schema/WAL、cached writes、権限/cleanupを含む）がpass。最終self-checkは **85 complete files / 7,193通常pass + 20既存expected-native alarm**。独立review/browser/build/gate/Windows・Mac acceptanceは別途未実施。[S30 RV11記録](tasks/S30.md#rv-s30-1111a-11--read-ownership-must-not-grant-business-transactions-plan-before-code) と `.scratch/s30-rv11-verification.json` を参照。

RV-S30-1111A-14 (`47738ca8`) では、standaloneのpinned SQL行は **SQL完了後にだけARへ渡す**。`listReadRows` が全raw tupleを同一snapshot内で読み終え、owned lease/SQLite cursorを閉じてからyieldする（Driverの`Relation(result)`と同じ境界）。ARのgetNextNumber/setSystemVariantはそこで既存ADR0004の独立確定を実行できる。cached-write barrierを弱めたり、read leaseをbusiness transactionへ昇格させたりしない。既存business ownerのstream/borrow、D13 key snapshotのlive-value読込、既にmaterialize済みの子readerは従来の経路を保つ。

raw行bufferは既存list snapshotの200000件・32 MiB/owner・128 MiB/process保持枠をkeyと共有する。値の型を保ち、途中失敗/overflowではARに一行も渡さず、通常・例外・cancel/iterator returnで全枠を解放する。38-case独立API行消費とbudget/memory/persistence対照を含む **90 complete files / 7,456通常pass + 20既存expected-native alarm** がpassした。vp checkは一度成功。**RV14当時はtsc launchが外側command期限で中断しexit verdict不明だったが、RV15の別commandによる一度のfresh typecheckがexit 0となり、この検証gapは解消した**。独立review/browser/build/gateとは別証拠である。[S30 RV14記録](tasks/S30.md#rv-s30-1111a-14--finish-read-owned-sql-before-ar-independent-apis-plan-before-code) と `.scratch/s30-rv14-verification.json` を参照。

RV-S30-1111A-15 (`feb006be`) は全raw行にもSQL側のguarded projectionを適用する。元のSELECTを同一statement/snapshot内のMATERIALIZED source fenceで一度だけ評価し、byte chargeとlive残余予算のscalar判定をCASEの条件に使う。巨大/予算超過payloadは**SQLite→Node転送前にNULLへ抑止**し、hostはchargeから可視拒否してARを実行しない。private判定callbackが受け取るのはサイズだけで、payloadではない。直前行が消費したowner/process予算も次行へ反映し、上限自体は増やさない。SQLite内部のsource materializationまで無割当とは主張しない。

64 MiB BLOB/text、残余owner/process budget、Native境界でNULLだった証拠、無AR・cursor/retention解放を追加した。最終self-checkは **90 complete files / 7,464通常pass + 20既存expected-native alarm**、budget/transport **19**・independent-read **41**。tsc/vp checkは最終code/test後に各一度別commandで成功（6既存warning）、独立review/build/browser/gateは未実施。[S30 RV15記録](tasks/S30.md#rv-s30-1111a-15--guard-full-row-payloads-before-node-transfer-plan-before-code) と `.scratch/s30-rv15-verification.json` を参照。

RV-S30-1111A-16 (`8dc75c5e`) でrow chargeは一度だけ現れるbalanced sum（深さO(log列数)）となり、一要素のscalar JSON table sourceから全CASEへ共有する。生成SQLはO(列数)で、SQLiteのlimitは上げない。chargeの余分なresult列も加えず、全**2000 payload列**を維持する。scalar WHERE admissionがNULL-only行でもchargeを記録し、列評価順を仮定せず従来のpre-transfer拒否/host reserveを保つ。600/1000/2000列の全3reader、線形成長・正確なresult幅・oversized対照を含む **91 complete files / 7,470通常pass + 20既存expected-native alarm** がpass。tsc/vp checkは最終code/test後に各一度別commandで成功（6既存warning）。[S30 RV16記録](tasks/S30.md#rv-s30-1111a-16--bounded-depth-linear-size-charge-sql-plan-before-code) と `.scratch/s30-rv16-verification.json` を参照。独立review/build/browser/gateは未実施。

RV09当時の追加は **21 boundary + 19 context-replay cases**。en_US/ja_JP、空/該当行あり、`0=1`の前後、SELECT/COUNT、解除・profile/USER変更、prepared reuseを全3readerで検査し、実際の`compileQuery` parent/required PROMPT_LIST2の外側条件も覆う。WAL raceでcontextとbusiness dataが同じsnapshotに属すること、cursor/transaction/policy cleanupとISO/NULL/DEFAULT対照を確認した。最終self-checkは **73 complete files / 6,806通常pass + 20既存expected-native alarm**。証拠は `.scratch/s30-rv09-verification.json` と [S30 RV09記録](tasks/S30.md#rv-s30-1111a-09--execution-boundary-context-preflight-plan-before-code)。独立review・browser/build・focused/full gate・Windows/Mac acceptanceは別途未実施である。

初期82-case profile/register matrixをRV06で**220 cases**へ拡張し、各列挙kindの解除・別profile・context変更・同一context復元を全3readerで検査した。別に6-case collector unit、authored/imported × profileの6公開scope、TRIM DEFAULTの3取込経路と解除/回復を維持する。最終RV06 self-checkは70 complete files / 6,371通常pass + 20既存expected-native alarmである（独立review/gateではない）。全consultationのfile/lineとscopeは[S30 RV06記録](tasks/S30.md#rv-s30-1111a-06--dependency-enumeration-and-implementation-plan)を参照。post-mergeの **69 complete files: 6096通常pass + 20既存expected-native alarm** は実装self-checkであり、独立review・Windows/Macの最終受入れ・canonical full gateではない。全O09 capture/原本alarmを保持し、42 artifactのbytes/hashがintegrationと一致する。詳細・正確なscopeと制限は[S30 case 6記録](tasks/S30.md#case-6-completion-and-post-merge-evidence--4eb13024)。

### 1111a continuation: binary順序と接続値

**旧binary順序実装は退役。** `e3117ce4` / `272d8812` の固定幅例外・window sort/rank/memo・共通幅paddingは、RV07/08 (`bf1867ca`, `df9fadff`) で削除した。全binary familyで順序/代表byte選択を位置付き拒否する。NULL-first set/VALUES/derivedは全入力のfamilyを解決してからcomputed guardを適用し、仮VARCHARを安全性の根拠にしない。共有byte比較は許可されたequalityだけに使い、保存値をpadしない。旧3900件sort測定は現在の公開対応の証拠ではない。

- **IDENTITY_VAL_LOCAL(): nullable DECIMAL(31,0)**。原本は `SpecialFunctionNode:198–203`、LCC:2308–2321、`InsertResultSet:1066–1074` の生成identity接続stateを読む。CREATE TABLE取込のGENERATED ALWAYS/BY DEFAULT AS IDENTITY、Modeler domain SQLExpression/追加DDL、runtime field type/domain経由のidentity宣言を可視・atomicに拒否し、元定義は編集・書出し可能なまま保持する。認められた作成経路には生成identityがないため、到達する原本stateはNULLのみであり、そのNULLを共通catalogで返す。SQLite rowid、通常のPK insert、Web採番を代用しない。`Session.java:1980–2010`の採番はcontrol tableのSELECT/UPDATEであり、identity生成ではない。非NULL trackingは宣言を実装する時に同時に追加する必要がある。
- **CURRENT ISOLATION: CHAR(2) 'CS'**。Driver `Session.java:697–702` はauto/manual接続を開き、isolationを変更せずREAD_COMMITTEDと明記する。Derby LCC:234–235,2964–2972と `TransactionControl:66–85` がその値をCSへ対応付ける。[Derby 10.12 guide](https://db.apache.org/derby/docs/10.12/devguide/cdevconcepts15366.html)もREAD_COMMITTEDを既定と記す。SQLite pragmaやOSから推測した値ではない。未知のSET [CURRENT] ISOLATIONやJava setter経路は可視に拒否し、変更されたはずのstateをCSとして返すことはしない。新しく認めるsetterには共通stateと子readerへの伝播が必要である。

共有ASTは操作種別とSQL表記を分離し、identityの再出力では必ず `()` を保持する。両組込みはmain/persistent/forced-one-shot、述語とINSERT時DEFAULTで同じproviderを使う。ただし原本で不正な直接DEFAULT rootを新しく合法にはしない。authored/importedの6公開scope、authored/SQL/native DEFAULT、insert/rollback/reopen/両子readerと宣言拒否時の定義・有効版・schema/binding/全行/backup保持を単体検査した。

使用調査は47 Java source、21 Driver help HTML・2 support text・2 Skeleton・3取込fixture・3 manual/indexで、identity getter/宣言、CURRENT ISOLATION、SQL/JDBC setter markerが0件。help/support 25 hashは固定installer manifestと一致する。**2 PDF本文は未検索**、Modeler/tutorial全体・追加利用者projectは未提供で、世界全体に使用がないとは主張しない。両getterを希少機能扱いする根拠ではない。新しい宣言/setter使用は通常の実装作業へ戻す。source URL/hash・監査制限・正確な全検査pathは[S30 continuation記録](tasks/S30.md#case-2-continuation-disposition--e3117ce4-2026-11-13-0124)。最新のpost-merge self-checkでは全3165 DEFAULTを含む69ファイルを完走した（上記case 6記録）。独立review・canonical gate・Mac/JVM観測の代わりではない。

## 根拠・制限

配布版 `Function100.HTML` / `Function200.HTML` / `Function300.HTML` / `Function310.HTML` の固定Where仕様、および公開 [XFUtility.java](https://github.com/xead/XeadDriver/blob/master/src/xeadDriver/XFUtility.java)、[XF200.java](https://github.com/xead/XeadDriver/blob/master/src/xeadDriver/XF200.java)、[XF310.java](https://github.com/xead/XeadDriver/blob/master/src/xeadDriver/XF310.java) のSELECT生成を確認した。公開ソースと配布版の同一性は未確定。

1106cでは、述語の型付き式をO02と同じbinder・lowering・`sql-native-functions.ts`のcatalogへ接続した。実装済みの文字列・日時・型変換・CASE/NULLIF/COALESCE・SYSFUN/JDBC関数は、行の型とNULL/エラー順序を保ってmainと両SQL子プロセスで共用する。catalogにない関数は名前と理由を表示して拒否し、SQLite組込み関数で代用しない。文字数値の暗黙算術も同じbinderを使う。副問合せには、宣言済み表のINNER/CROSS/LEFT/RIGHT・NATURAL/USING結合、COUNT/SUM/AVG/MIN/MAXとDISTINCT、VAR_POP/VAR_SAMP/STDDEV_POP/STDDEV_SAMP（原本はDISTINCT不可）、GROUP BY/HAVING、UNION/INTERSECT/EXCEPTのALL/DISTINCT、1列VALUES、ORDER BY/NULLS FIRST/LASTと整数OFFSET/FETCH、ANY/SOME/ALLを追加した。数値集約と文字・日時の順序は共通の正確数値・UTF-16 helperを使う。FULL JOINはDerby 10.12の構文にないため拒否する。

1106c継続でREALのbinary32演算・昇格・比較・範囲/ゼロ検査、文字数値の暗黙変換とMOD、型付き派生FROM、ON結合の括弧、集合演算の出力名ORDER BY/括弧内paging/共通型への変換、未型付けNULLの1列VALUES、BIGINTのOFFSET/FETCH（programmatic parameterとセッション値を含む）を追加した。Derby 10.12はOFFSET/FETCHの算術式を許可しないため、それらは拒否する。JDBC LIMIT 0は残り全件を意味する。原本はDBMS固有のSQLも組み込めるが、Web版は検証済みprofileに限定する。当時残件だった`IDENTITY_VAL_LOCAL()`と`CURRENT ISOLATION`は上記1111a continuationで実装した（binary ORDER BYは最終D16規則で退役）（生成identity宣言/未知のsetterは可視拒否し、到達可能な接続profileを明記する）。REAL→CHAR/DECIMALと通常の長大文字/CLOB CASTは共有catalogで実装済みである。binary target CASTを含むcomputed binaryはRV04/05の明示的な区分3拒否であり、低level adapterの存在を公開対応と数えない。括弧付きjoinの別名・複合USING/NATURAL scope、派生表の複数列集合演算/VALUESなどの未検証profile、コメント、複数文、指数表記、空白を含む引用識別子、文字列内の部分的な属性展開は未対応。外部DB方言はD2によりM1後であり、Derbyの残る式は別途実装が必要である。値は既存の項目型・桁数の検証を通すため、列の型や桁数から外れる比較定数も拒否する。条件式は16000文字・512要素・32段の入れ子まで。未対応の構文や未知の項目を、読取時に条件から落とさない。

テーブルの `ActiveWhere` と `RangeKey` は[D3(a)](milestones/m1-decisions.md)により、不透明な文字列として保持・編集し、画面・参照・TableEvaluator・帳票・公開時検証では解釈しない。配布版1.3.36のEvaluator観測は[U04証拠](tasks/U04-evidence.md)。一方、配布ヘルプ `Table.HTML:169` は範囲参照の複数行検索と順序を説明しており、古い実動版の範囲・終端仕様は未確認である。`Refer.Order`（参照定義順）は行検索順ではない。これらの属性を `FixedWhere` に自動移行しない。

既存Webプロジェクトが非空ActiveWhereによる絞り込みに頼っていた場合、この変更後は表示行が増え、以前は除外されていた参照先を受け入れることがある。新バイナリの起動だけでも適用済み定義の振る舞いが変わり得る。業務データは自動変更しない。機能・参照の `FixedWhere` は独立して引き続き有効であり、必要な変更は範囲を確認した利用者が明示的に行う。

参照定義の属性を使う固定条件は、非強制で、下流にも強制する参照がない場合はセッション値を解決せずに構文だけ検査して公開できる。直接・間接に整合性を強制する場合は、D11(c)に従い、公開時はキーの形を検査し、利用時に現在のsession値で整合性を検査する。認証済み利用者を推測して検証を通すことはしない。原本で確認できた固定条件は機能・見出し・明細用であり、`Refer.FixedWhere` のWeb側の解釈を原本互換とは主張しない。配布help `Function100.HTML:39`、`Function300.HTML:35,67` は固定Whereを一次表の物理項目に限定し、Driverの一次SELECTも参照表をJOINしない（`XF100.java:5740–5748`）。従ってDriverの参照別名を固定Where内の暗黙のSQL JOINとして解釈しない。参照先を指定するSQL副問合せでは、そこで宣言したSQL別名を使う。詳しくは `docs/tasks/S12.md`。任意SQL全般や固定条件の全互換を実装済みとはしない。

TableEvaluatorの診断SQLに埋め込まれた固定条件も同じ翻訳を使い、bounded TableOperator子プロセスには同じ比較・スカラー件数検査関数を登録する。これは一般的なraw SQL/投影文法全体（S06）の完成を意味しない。実装チェックポイントと未完の関数・式は[作業記録](tasks/S30.md)を参照。

テストでは演算子の優先順位、SQLのNULL論理、CHAR空白、20桁小数、LIKEのエスケープ、属性値に含まれるSQL文字、未対応構文の拒否、51件のページ送り、親の分離、条件外キーによる更新/削除の拒否、条件から外れる更新、XF310の対象集合・取消を検証する。

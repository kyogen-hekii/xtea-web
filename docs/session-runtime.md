# 実行セッションとSession API

2026-09-19。認証機能の完成ではなく、Driverの実行セッションと共通APIの部分実装。

## 起動・分離・取消

最初の実行APIで、認証セッション・ブラウザー・タブ・プロジェクト・適用済み定義の版に対応する実行セッションを作る。ブラウザー識別子はHttpOnly / SameSite=StrictのCookieで、認証情報ではない。Driver UIはタブ識別子を送り、同じ認証Cookieを使うタブ間でも実行状態を分離する。タブ識別子なしのAPI呼出は従来どおりブラウザー単位。原本またはWeb定義の `LoginScript` をQuickJSで実行する。`ScriptFunctions` は機能/表のスクリプト本文に連結する。固定公開ソースのSession.java:801–807,2563–2565に従い、LoginScriptには暗黙に連結しない。

初期化は一度だけ。通常の画面切替・読取・更新では属性を保持し、下書き保存でも初期化しない。新しい定義の適用、明示的な「セッションを終了」後の再開、Cookieの消去、サーバー再起動で新規になる。セッションはサーバーのメモリに保持し、最大1000件。新しい版で起動に失敗しても、旧版の状態や初期化途中の属性は公開しない。認証側の期限切れ、資格情報・認証主体の変更は既存S12の取消経路を通る。ブラウザーを閉じた瞬間の回収と原版のSessionTable/SessionDetailTableログは未実装。

HTTPの独立したリクエスト・ログイン初期化は作業用属性を複製し、成功後に公開する。実行中の共有Sessionでは、Session.java:4289–4298のattributeMapをJDBC書込と区別する。FIX-1113b: Evaluator CHECKのBC属性、通常のBC/AC/BU/AU属性はSQL保存点・呼出元の例外・取消・明示rollbackで巻き戻さない（原版3297–3328はJDBCのみを戻す）。業務更新・監査・版・未公開出力は従来どおり全取消する。ログインからのTableOperatorは現時点ではSelect / Countのみで、外部副作用は許可していない。QuickJSのメモリ・時間制限、API呼出1000回、属性1000件・キー200文字・値16384文字の制限を設ける。

利用者の公開属性（ID・氏名・社員番号・メールアドレス）はS12の信頼済み主体から取得する。未認証の利用者番号等を補って実行することはしない。認証属性のスクリプトからの変更は拒否する。存在しないSession API・プロパティは名前を示して失敗する。

## 対応API

| 領域 | メソッドと意味 |
| --- | --- |
| セッション | getSessionID / sessionID、getStatus / status、getAttribute、setAttribute、getFunctionName。setAttributeはJava String.trim相当でキー・値を処理する。未設定getAttributeはnull、未知の機能IDの名称は空文字 |
| メタデータ | databaseName、fileFolder、fileName、imageFileFolder、logFileFolder、outputFolder、adminEmail、subDBListSizeと対応getter、getSubDBName。DBや定義の名前は仮想識別子で、接続文字列・ホストパス・ファイルアクセスの許可ではない。ネイティブの絶対ディレクトリ指定と資格情報、任意のJVMシステムプロパティの読取は拒否する |
| システム変数 | getSystemVariantString / Integer / Float、setSystemVariant。定義のVariantsTableを参照し、IDVARIANT・TXTYPE・TXVALUE（更新時はTXNAME・UPDCOUNTER）を解釈する。テーブルIDは固定しない。未登録は空文字/0。無効な数値・重複IDは失敗。FloatはJava float相当の精度 |
| 税額 | getTaxAmount(date, amount[, category])。定義のTaxTableのDTSTART / VLTAXRATE、区分指定時はKBKAZEIを参照。指定日以下で最新の開始日の率を選ぶ。開始日より前/該当区分なし/空日付は0。テーブル名や現在の税率を本体に埋め込まない |
| 現在日時 | getToday / today、getThisMonth / thisMonth、getTimeStamp / timeStamp。サーバーOSのローカル日時。セッション開始日に固定せず呼出時点の値 |
| 日付・休日 | getOffsetDate、getDaysBetweenDates、isOffDate。countType=0は日数、1は定義のCalendarTableの休日のみ除外。KBCALENDAR・DTOFFを開始時に読み、途中のDB変更は次のセッションで反映。既定のカレンダー区分は00。未設定時も空の休日リストで計算し、週末を自動で休日にしない |
| 年月 | getOffsetYearMonth、getMonthsBetweenYearMonths、getLastDateOfTheYearMonth |
| 検証・時刻 | isValidDate、isValidDateFormat、isValidTime、formatTime、getMinutesBetweenTimes。formatTimeの数値はHHMM表現であり経過分数ではない |
| 会計期間 | getFYearOfDate、getMSeqOfDate、getYearMonthOfFYearMSeq、getErrorOfAccountDate。FIRST_MONTH / LAST_DAY / ALLOWED_FISCAL_MONTHをシステム変数から読む。開始月・締日は未指定または0なら1月・31日。締日翌日から次の月度 |
| DB読取 | session.createTableOperator。共通のSelect / Countアダプター |
| 採番 | getNextNumber / setNextNumber。定義のNumberingTableを参照し、業務取引から独立して確定。[対応範囲と異常系の差](numbering-runtime.md) |
| 為替 | getAnnualExchangeRate(currency, fYear, type)、getMonthlyExchangeRate(currency, fYear, mSeq, type) / (currency, date, type)。定義のExchangeRateAnnualTable / ExchangeRateMonthlyTableを生参照。SYSTEM_CURRENCYなら1、それ以外はTTB買 / TTS売 / その他中値。月度はFIRST_MONTH・LAST_DAYによる会計期間で、該当月の欠損または選択した率が0なら年率にフォールバック |
| 区分 | getUserVariantDescription(id, value)。UserVariantsTableのコードに対応する名称を生参照し、名称をtrimして返す。未登録・空/null引数は空文字。[候補と保存検査](field-options-runtime.md) |

日付だけの演算はUTC上の暦日を用い、夏時間の23/25時間日で日数を失わない。開始月が1月で12月締日を過ぎる場合も、会計期間は翌年の第1月とする。年月は6桁を返す。公開旧ソースには第13月、年月のゼロ埋め不足、夏時間の日数切捨てにつながる箇所があるため、ここは文書の暦日・年月の意味を採用している。配布版との全境界比較は未完了として残す。異常値の扱いも完全互換ではなく、Webでは数値・日付・設定の不整合を処理失敗として明示する。

税額APIは元の署名に合わせて金額を32ビット整数に限定し、Javaのint→float、float同士の乗算、正数のfloor/負数のceil、intへの変換を再現する。正の税率に対する負の金額はゼロ方向に端数を除き、返す値に負のゼロを残さない。負の率は原本の金額符号によるfloor/ceilを適用する。これは元のAPIとの互換処理であり、一般のDECIMAL保存・検索の精度とは別。大きな金額では元のfloatの丸めを含み、結果のオーバーフローはJava intの上下限になる。率は呼出時に読む。FIX-1113bでは測定済みの未設定表・壊れた率について原版の0/部分代入値を返す。順序未指定の重複・同一開始日の複数候補とint範囲外の暗黙変換はD16(a)区分1の仕様差として理由を示して拒否する。これらはホスト由来の終了拒否であり、スクリプトのcatch・内部スクリプト・後続commitで隠せない。未確定SQL・履歴・版・出力は戻し、実行済みSession属性はメモリ契約に従い保つ。値を任意に選んで互換とはしない。

### 読取用formatDateの限定互換

FIX-1113bは配布版の公開formatDateについて、XFUtility.java:2483–2529のCalendar.setによる日付正規化（非うるう年2月29日、日時末尾、8桁表記、9999年13月→10000年1月）と、未対応表示コードの空文字を再現する。DATE保存時の検査は緩めない。年10000は投影専用の明示範囲であり、通常の型検査は1..9999のまま。日本暦の明治元年は1868-09-07も明治01年として表示する（1544–1680、W12実測）。null日付は失敗。[ADR 0009](adr/0009-original-defects-and-resource-limits.md) / D18(a)により、undefined・年0・解析できない日付は空文字を返す（今日の日付を作らず、拒否もしない）。区切りは原版同様に同種の2個が必要で、ハイフン探索をスラッシュより先に行う。各部分は原版の符号付き32ビット整数として読む（Java8のBMP十進数字を共有変換）。+2028-02-29は値を保ち、2147483648年は整数解析失敗のため空となる。日の2文字切出しができない入力は原版同様に見える例外であり、今日の経路にすり替えない。スラッシュ側のCalendar.set補正順序も保つ。原版の今日への置換は独立に確認し、比較表には意図した差として残す。これらの有限ケースは全暦/全GUIの同等性を意味しない。

## S15: 為替・税・区分の契約と証拠

原典 Driver help `Session.HTML:173–175,185–187` の6署名（年1、月2、税2、区分1）、公開 `Session.java:595–602,2176–2189,2252–2370` の設定と読取を参照。旧ファイル形式PDFにある `CurrencyTable` / `CurrencyDetailTable` と、固定した公開Session.javaが実際に読む `ExchangeRateAnnualTable` / `ExchangeRateMonthlyTable` は異なる属性名である。後者が実行のキー。前者は未知の旧メタデータとして保存し、勝手に別名扱い・同一テーブル推定しない。配布物と公開ソースが同一かは未検証。

年表の列: `KBCURRENCY, DTNEND, VLRATEM, VLRATEB, VLRATES`。月表にはさらに `DTMSEQ`。年・月とも現在のDBを呼出時に読み、共有Java Float32アダプターで丸める。年度は数値文字列を受け付け、月度0/13も表検索し、該当なしなら年率へ進む。空通貨は未登録なら0。型はTTB/TTS以外すべて中値。原版2253–2320同様、中値を先に代入しTTB/TTSを次に読む。途中の解析失敗は直前の値を残し、月の解析失敗後には年率へ進まない。暗黙の行は共通の安全な射影で認証列を除外し、中値・指定率・検索キーの明示的な読取権限は検査する。UserTable兼用の表でも無関係なTXPASSWORD列で為替読取を止めず、認証列やそれに由来する生成列の直接読取は引き続き拒否する。月の未設定IDは0、設定済み誤列表/該当なし・正常な選択率0は年率へ進む。年の該当なし/未設定は0。非有限率・重複選択・権限/接続/実行上限の失敗は理由を示して拒否する。SYSTEM_CURRENCYはVariantsTableの`IDVARIANT/TXVALUE`で判定し1を返す。年度・月度の表のレコードは自動初期化せず、利用者のデータを変更しない。

DBからTableOperator.getValueOf相当で読む文字列は、解析の前にJava String.trim（U+0000–U+0020のみ）を適用する。税の保存開始日・率、年/月率、型/値のシステム変数、休日の区分/日付、スカラー区分名称も同じ読取境界である。CHARの右詰め空白と先頭/末尾のASCII空白は除去するがNBSPは残す。呼出引数や共通整数パーサーにはこの読取変換を入れず、税日付の引数空白・範囲外は従来どおり拒否する。

税表は `DTSTART, VLTAXRATE`、区分指定時 `KBKAZEI`。原版2328–2370同様、SQLの開始日降順で訪問し、ハイフン除去後のJava intを比較する（符号・32ビット範囲・Java8 BMP数字）。対象引数の整数解析失敗は例外、訪問した保存日付の整数解析失敗は原版の初期値0となり、より古い行に進まない。暦日として不正な2028-02-30も数値比較であり、保存時の日付検査は緩めない。引数の`YYYYMMDD`, `YYYY-MM-DD`, `YYYY/MM/DD`を受け付ける。混入文字を数字抽出で日付に直さない。未設定表・訪問した開始日/率の解析失敗・null/空入力・開始日前/該当区分なしは0。未訪問の行を先に暦日検査しない。int→float、率float、乗算float、金額が非負ならfloor・負ならceil、Java int上下限飽和を再現する（負の率ではゼロ方向とは限らない）。同日同区分/区分省略時の同日複数候補はD16(a)区分1として拒否し、原版の実行計画依存の選択を推測しない。

区分表は `IDUSERKUBUN, KBUSERKUBUN, TXUSERKUBUN, SQLIST`（候補表示との共通初期化契約）。ID/コードは末尾空白を無視して照合し、説明の前後をtrim。該当なしと空/null引数、設定済み誤列表のスカラー説明検索は空文字。未設定・重複コード・NULL説明はエラー。候補リスト生成は別の厳格な定義検査を維持する。区分リストが空でも一覧アダプターは空配列を返す；必須選択項目として表示/保存するときのみ「候補が登録されていません」。

| 基準 | 証拠 |
| --- | --- |
| 1 API/設定、汎用IDと名称差 | `tests/fixtures/session-rates.ts`, `application-session-rates.test.ts`, `tests/e2e/session-rates.spec.ts`、上記の原典対照 |
| 2 年/月、会計期間、欠損/0/異常値 | `application-session-rates.test.ts` と `application-session-rates-review.test.ts`（非有限率・重複・設定欠落を含む直呼出・QuickJS対照）、E2EのLoginScript |
| 3 税額2署名、暦日・金額境界 | `application-session.test.ts` の既存精度/上下限/負数試験、`application-session-rates.test.ts` と `application-session-rates-review.test.ts` の制御表日付/境界値/異常系の直呼出・QuickJS対照 |
| 4 区分、候補初期化と回帰 | `application-field-options.test.ts`, `application-session-rates.test.ts`, `application-session-rates-review.test.ts`（NULL説明/空値/重複・誤設定の直呼出・QuickJS対照）, `tests/e2e/field-options.spec.ts` |
| 5 Web作成→適用/再読込→ゲスト出力 | `tests/e2e/session-rates.spec.ts`。Java実行不要。配布版との実機比較・Windows/Mac回復確認は別作業 |

## InputDialog / OptionDialogのgetter境界（FIX-1113b）

W14の実メソッド観測に合わせ、Optionの公開`getOptionAt`はJava int引数変換を行う（0.5・非数値文字列はindex0）。RPCの選択回答は別の厳格な整数・範囲・所有者検査を維持する。Input LISTBOXの`getValue`は空/未選択なら理由を示して例外とし、NULLを返して成功扱いにしない（`XFInputDialogField.java:352–353`）。実際に選択された候補値がNULLの場合はNULLを返す。`getItem`の空のNULL結果、空欄UIの表示・取消は別の正常操作である。共有モデルgetterを使うプロンプトPUTも同じ境界となる。ZEROFILL setterは値12を0012として保ち、原版0000との差をADR 0009 / D18(a)として明記する。空LISTBOXのプロンプトPUTは子を起動せず見えるエラーを出し、元の入力待機・下書き・未確定SQLを保つ。元データ・probeは変更せず、原版の`values()`がこの例外を越えて続行したとは主張しない。

## S14: システム変数の読取・更新

根拠は配布Driver help `Session.HTML:178–180,184`、固定公開ソース `Session.java:594,2095–2174`。任意の `VariantsTable` のIDVARIANTで検索し、文字列は前後をtrimして返す。`<CURRENT>` だけを読取時に `xtea://project`（プロジェクト専用の**仮想**ルートURI）に置換する。これをホストのファイルパスやファイル操作許可と解釈しない。`<OTHER>` 等はそのまま返し、格納値も書き換えない。公開ソースが実際に置換するのは `<CURRENT>` のみである。Webの仮想URIはJava側のローカルディレクトリとは意図的に異なる。

Integer/FloatはTXTYPEをtrimした値が厳密に`NUMBER`のときのみ解析する。未登録は0。Integer.parseIntと同様、整数は符号付き**十進整数表記だけ**（`1.0`/`1e2`/`0x1`は不可）かつJava int範囲。Float.parseFloatと同様、Floatは十進指数、`0x1.0p0`のような十六進二進指数、末尾の`f/F/d/D`を受け付け、十進/十六進の全桁から正確に32ビットへ一度だけ最近接偶数丸めする（二重丸めや末尾切捨てをしない）。空、非数値、範囲外、未設定/壊れた定義、重複IDは明示的な実行エラー。有効な定義が残り物理表だけが欠落した場合は、原版の測定済みgetter既定値（空/0/0）を返す。Javaのダイアログ後の0継続や任意の重複先頭行採用、非有限Floatは安全上再現しない。

更新は原本同様、呼出元の業務取引から**独立して即時確定**する。固定ソース `Session.java:2152–2174` はSELECT/UPDATE/INSERTに `isAutoCommit=true` を渡し、`XFTableOperator.java:671–680` は自動確定接続を使う。呼出後の同じ実行から新しい値を読め、呼出元の例外・取消・明示rollback・SAVEPOINT取消でも戻らない。存在するIDのTXVALUEを更新してUPDCOUNTERを1増やす。新規IDはIDVARIANT, TXNAME, TXTYPE=`STRING`, TXVALUEを登録（名前はIDの先頭10文字）。原本の`substring(0,10)`に対応し、新規の10文字未満IDは独立記録/INSERT前に理由を示して拒否する。既存の短いIDの更新は許可する。値はバインドして引用符を保持し、型/長さ・必須制約を検査（TXVALUEは原本同様、空文字への更新を許す）。SQLiteの同じDBへの書込ロックを避けるため、[ADR 0004](adr/0004-independent-number-reservations.md)の採番と**同じ** `.numbers` 独立記録・識別子・連番・反映位置を使う。制約・履歴・版トークンの事前検査が失敗した更新は独立記録に載せない。記録のFULL同期commit後は、反映の失敗や呼出元の取消があっても更新は確定済みであり、起動時・commit/rollback・SAVEPOINT取消後に値・counter・履歴・版を一度だけ反映する。採番と同様、未確定の制御行編集を独立更新の基準にすることは拒否する。書込は直列化し、UPDCOUNTER条件と版トークンで古い画面からの上書きを防ぐ。setterには原本にcheckOnly分岐がないため、Evaluatorの検査中も独立確定する（採番APIの検査用仮実行とは異なる）。キー/必須列に独自の制約がある表での新規挿入が失敗した場合は勝手なキーを補わない。明示的なUPDCOUNTER項目がある定義では、挿入時に原本同様DB既定値に委ねる（既定値なしなら挿入失敗）。Webが自動生成するUPDCOUNTER列なら既定値0。既存型は変更しない。

根拠と回帰: `application-system-variants.test.ts`（任意表・ゲスト読取・数値/トークン境界・更新/取消/履歴）、`tests/e2e/system-variants.spec.ts`（Web作成・ブラウザーでの機能選択/実行と画面上の格納値表示・再読込）。単体試験はさらにImported XEAFのVariantsTable設定、XF000の未commit正常終了/取消/スクリプト例外/明示rollback後も独立した値・counter・履歴・版が残ること、RuleExecutionで呼出元の未確定業務更新としてdirty通知しないことを確認する。`application-system-variant-recovery.test.ts` はSAVEPOINT取消、checkOnly、別クライアントの古い版との競合、初回反映障害、DBと記録を対にしたバックアップ、プロジェクト移送/復元、実プロセスの強制終了と二重反映のない再起動を確認する。既存のvariant専用DBは呼出元取引の開始前に独立記録の識別子を付ける。既に関連付け済みの記録の欠落・入替えは採番と同様に停止する。原本の実機/配布バイナリとの全境界比較およびWindows/Mac回復検証は未完了。

## 検索条件

`VALUE(SESSION_ATTRIBUTE:名前)` を初期検索条件に解決する。検索に実際に使った初期値をAPIが返し、画面に表示する。リセットもサーバー上の現在の属性を使う。変更不可/非表示条件の改変はサーバーで拒否する。未設定属性を空文字にして条件を外さない。編集可能な条件は明示的な入力で置換できる。`USER_ATTRIBUTE` はS12の認証済み属性を参照する。

## 根拠と検証

配布版 `driver/help/Session.HTML`（索引とハッシュはxtea-help-source-index.json）および[公開Session.java](https://github.com/xead/XeadDriver/blob/master/src/xeadDriver/Session.java)のAPI・制御表読取を参照。公開ソースと配布版の同一性は未確定。

`application-session.test.ts` はログイン一回、ブラウザー/プロジェクト/適用版の分離、下書き分離、開始失敗の再試行、読取/保存失敗時の属性取消、検索条件、うるう日、負のオフセット、休日区分、締日と年度、任意の制御表IDを検証する。サーバーテストでCookieの継続と分離、E2Eで日付初期条件の表示・変更・リセット・終了と再開を確認する。

税額テストでは任意のテーブルIDと課税区分、率の開始日境界、ゼロ/負数、32ビット浮動小数の丸めとint範囲、QuickJS経由の実行を確認する。

明示終了は確定後に同じLoginScriptを `END` で評価する。ネイティブの機能終了コード99を記録した場合は `ERR`。競合時は確定も終了時評価もしない。終了スクリプトが失敗しても確定は取り消さず、画面に通知する。取消・権限失効・サーバー停止は破棄で、終了スクリプトは実行しない。

所有者は「プロジェクト利用者」で再設定・有効期間/無効化・プロジェクト単位のログイン停止を管理できる。Webの停止は旧定義の `LOGIN_PERMITTED` と独立した追加条件で、既存の利用者セッションも終了する。旧 `LOGIN_PERMITTED` は従来どおり新規ログインの条件。パスワードを生成して表示・送信せず、確認入力された新しい値を強いハッシュに置換する。詳細・残件は [M2-SESSION](tasks/M2-SESSION.md)。Session APIを一括して互換済みとはしない。

# 実行セッションとSession API

2026-09-19。認証機能の完成ではなく、Driverの実行セッションと共通APIの部分実装。

## 起動・分離・取消

最初の実行APIで、そのブラウザー・プロジェクト・適用済み定義の版に対応するセッションを作る。共有関数をロードし、原本またはWeb定義の `LoginScript` をQuickJSで実行する。ブラウザー識別子はHttpOnly / SameSite=StrictのCookie。ユーザーの認証情報ではない。同じブラウザープロファイルのタブは共有し、別ブラウザーと別プロジェクトは分離する。

初期化は一度だけ。通常の画面切替・読取・更新では属性を保持し、下書き保存でも初期化しない。新しい定義の適用、明示的な「セッションを終了」後の再開、Cookieの消去、サーバー再起動で新規になる。セッションはサーバーのメモリに保持し、最大1000件。ブラウザーを閉じた通知による回収、期限管理、原本の終了時スクリプト・セッションログは未実装。

リクエストごとに作業用属性を複製し、全処理が成功してから公開する。ログイン・読取・更新途中で失敗した属性は破棄する。業務更新は従来のSQLiteトランザクションで全取消する。ログインからのTableOperatorは現時点ではSelect / Countのみで、外部副作用は許可していない。QuickJSのメモリ・時間制限、API呼出1000回、属性1000件・キー200文字・値16384文字の制限を設ける。

利用者テーブルが指定された定義では、認証・ユーザー属性が未対応であることを画面に表示する。存在しないSession API・プロパティの参照は名前を示して失敗させる。未認証の利用者番号等を補って実行することはしない。

## 対応API

| 領域 | メソッドと意味 |
| --- | --- |
| セッション | getSessionID / sessionID、getAttribute、setAttribute、getFunctionName。setAttributeはキー・値をtrimする。未設定getAttributeはnull |
| システム変数 | getSystemVariantString / Integer / Float。定義のVariantsTableを参照し、IDVARIANT・TXTYPE・TXVALUEというDriverの制御表の列契約を解釈する。テーブルIDは固定しない。未登録は空文字/0。無効な数値・重複IDは失敗。FloatはJava float相当の精度 |
| 現在日時 | getToday / today、getThisMonth / thisMonth、getTimeStamp / timeStamp。サーバーOSのローカル日時。セッション開始日に固定せず呼出時点の値 |
| 日付・休日 | getOffsetDate、getDaysBetweenDates、isOffDate。countType=0は日数、1は定義のCalendarTableの休日のみ除外。KBCALENDAR・DTOFFを開始時に読み、途中のDB変更は次のセッションで反映。既定のカレンダー区分は00。週末を自動で休日にしない |
| 年月 | getOffsetYearMonth、getMonthsBetweenYearMonths、getLastDateOfTheYearMonth |
| 検証・時刻 | isValidDate、isValidDateFormat、isValidTime、formatTime、getMinutesBetweenTimes。formatTimeの数値はHHMM表現であり経過分数ではない |
| 会計期間 | getFYearOfDate、getMSeqOfDate、getYearMonthOfFYearMSeq、getErrorOfAccountDate。FIRST_MONTH / LAST_DAY / ALLOWED_FISCAL_MONTHをシステム変数から読む。開始月・締日は未指定または0なら1月・31日。締日翌日から次の月度 |
| DB読取 | session.createTableOperator。共通のSelect / Countアダプター |

日付だけの演算はUTC上の暦日を用い、夏時間の23/25時間日で日数を失わない。開始月が1月で12月締日を過ぎる場合も、会計期間は翌年の第1月とする。年月は6桁を返す。公開旧ソースには第13月、年月のゼロ埋め不足、夏時間の日数切捨てにつながる箇所があるため、ここは文書の暦日・年月の意味を採用している。配布版との全境界比較は未完了として残す。異常値の扱いも完全互換ではなく、Webでは数値・日付・設定の不整合を処理失敗として明示する。

## 検索条件

`VALUE(SESSION_ATTRIBUTE:名前)` を初期検索条件に解決する。検索に実際に使った初期値をAPIが返し、画面に表示する。リセットもサーバー上の現在の属性を使う。変更不可/非表示条件の改変はサーバーで拒否する。未設定属性を空文字にして条件を外さない。編集可能な条件は明示的な入力で置換できる。`USER_ATTRIBUTE` は利用者選択・認証の実装待ち。

## 根拠と検証

配布版 `driver/help/Session.HTML`（索引とハッシュはxtea-help-source-index.json）および[公開Session.java](https://github.com/xead/XeadDriver/blob/master/src/xeadDriver/Session.java)のAPI・制御表読取を参照。公開ソースと配布版の同一性は未確定。

`application-session.test.ts` はログイン一回、ブラウザー/プロジェクト/適用版の分離、下書き分離、開始失敗の再試行、読取/保存失敗時の属性取消、検索条件、うるう日、負のオフセット、休日区分、締日と年度、任意の制御表IDを検証する。サーバーテストでCookieの継続と分離、E2Eで日付初期条件の表示・変更・リセット・終了と再開を確認する。

認証、終了時処理、採番と別接続コミット、システム変数更新、税・為替・区分、日付書式、日時オフセット、ダイアログ、進捗、外部I/O、全Java互換は未完了。Session APIを一括して互換済みとはしない。

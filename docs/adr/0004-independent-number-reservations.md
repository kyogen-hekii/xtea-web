# ADR 0004: 採番を業務更新とは独立して確定する

- 日付: 2026-09-19
- 状態: 採用、基本実装とWindowsの障害・並列試験済み
- 対象: M1 G01.2。全バックアップ復元はG07で統合する

## 根拠

Driver 1.3.36と固定ソース1.3.34は、NumberingTableへの採番・再設定を自動確定する接続で実行する。業務行のrollback後も番号を戻さない。[配布版の比較](../inventory/driver-db-reference.md)ではAUTO_NUMBERも同じ結果だった。

Webは業務処理の入力待ち中もSQLiteの書込取引を保持する。同じDBへ別接続で書き込む方式では自分の書込ロックと衝突する。業務取引を先にcommitすると、未保存の行まで確定してしまう。

## 決定

業務DBに隣接する別のSQLiteファイル`data.sqlite3.numbers`へ、採番対象・変更前後・ID・時刻を記録する。採番定義の適用前に記録を初期化し、記録の識別子を適用の業務DB取引で保存する。初回予約の反映位置が未確定のまま落ちても、DB単体または別の記録との復元を停止する。識別子/反映位置のない旧採番定義は記録の真正性を推定できないため停止する。業務DBの`BEGIN IMMEDIATE`で要求を直列化し、記録側は`PRAGMA synchronous=FULL`で先にcommitする。その後、業務DBの制御行・競合トークン・監査履歴・反映位置を更新する。

業務取引を戻すときとDBを開くときに未反映の記録を再適用する。各記録は一意なIDと連番を持ち、反映位置も制御行と同じ取引で確定する。クラッシュ後の再実行で同じ監査を二重登録しない。記録の欠落・表対応の不一致・変更前の制御値との矛盾は、記録を残したままエラーとする。読み取り専用接続で未反映記録を発見した場合は、書込接続による復旧を要求する。

採番の基準は確定済みの制御行と独立確定した記録だけ。呼出元が制御行を未確定のまま編集・作成した場合、その値を採番の基準にすることは拒否する。制御行の編集は先に確定する。

checkOnly内の明示getNextNumber/setNextNumberは仮状態へ適用し、業務SAVEPOINTとともに破棄する。AUTO_NUMBERは検査後の実保存時にだけ割り当てる。ルールの検査で採番記録・監査を残さないというM1の条件に対応する。

## 効果と制約

- 業務rollback、処理取消、commit後の後続失敗で、独立確定済み番号を戻さない。番号だけを消費する検索ルールを未確定の業務更新として扱わない。
- 番号が利用者へ返る前に反映が失敗した場合も、その番号は消費済みとなる。復旧後に同じ番号を再発行しない。欠番は発生し得る。
- 定義した周期や明示的な再設定では番号が再び現れる。既存業務行と重複した場合は重複エラーとし、無言で別番号を探索しない。
- `backupDatabase` は書込ロックの下でDBと記録を対で取得し、両宛先を排他確保する。丸ごとのプロジェクト転送UIはG07の対象。DBだけを古い時点へ戻したり、記録だけを削除したりする操作をバックアップ復元機能として提供しない。
- 長い対話処理はDBの書込ロックを保持する。別プロセスは5秒の待機後に競合エラーになることがある。全ユーザー数・大量採番の性能保証は未検証。
- 日常利用にJava・Oracleは不要。Windowsのプロセス終了・再起動・3プロセス同時要求を試験した。Mac実機とOS/電源障害は未検証。

実装は[numbering-journal.ts](../../packages/storage/src/numbering-journal.ts)、検証は[application-numbering.test.ts](../../packages/storage/src/application-numbering.test.ts)。

## 2026-11-06: システム変数の自動確定にも共用

`Session.java:2152–2174` / `XFTableOperator.java:671–680` のsetterも自動確定接続を使うため、`setSystemVariant` は同じ `.numbers` ファイル・identity・events連番・checkpoint・commit/rollback/SAVEPOINT/起動時再生・対のバックアップを共有する。第二のjournalや呼出元の先行commitは導入しない。既存の採番イベント形式は変更しない。システム変数イベントはtargetの `kind=system-variant` で区別し、制御行の変更前後・正規レコードキーを検査し、履歴・版トークンを同じ一意IDで再生する。イベント公開/独立commitの処理も共通。新形式を知らない旧実装の読取はfail-closedとなり、旧版への巻戻し移送は対応しない。

setterの制約・監査書込をSAVEPOINT内で事前検査してから取消し、独立記録を確定して業務DBへ反映する。独立commit後の反映失敗は値を取り消す理由にならず、次の復旧で反映する。既存variant専用DBには新しい独立更新の履歴がまだないため、呼出元取引より前の起動時にjournalとの関連付けを作れる。一方、既存採番DBの関連付け不明は引き続き推測せず停止する。

システム変数の新規イベントはtargetの `valueEncoding=sqlite-v1` を持ち、SQLiteの実際の格納型を保存する。TEXT/DECIMAL/日時は文字列、NULLはnull、INTEGERは符号付き64bit整数の十進文字列タグ、REALは有限doubleの往復可能な文字列タグ、BLOBは共有 `wire` / `applicationSqlValue` のcanonical Base64タグとする。空BLOBと空TEXTとNULLを区別する。INTEGERは `setReadBigInts(true)` で読み、Numberを経由させない。再生後も格納型/値が記録と一致することを確認する。履歴の値は従来の文字列/null・Base64表現のまま。旧scalarイベントは項目型を使って読み、新形式と同じ取引内で復旧できる。未知の符号化や壊れた型タグは拒否する。旧不正バイナリ記録の失われた型/値を推測して修復しない。

生成列がある場合も変更前後・監査には全列を保持するが、再生INSERTには書込可能列だけを束縛する。生成列の名称は `PRAGMA table_xinfo` に基づくtargetの `generatedColumns` に記録し、再生時に実スキーマと照合する。更新ではTXVALUE/counterと生成列以外の変更を認めない。独立commit前のSAVEPOINT検査では実際の再生SQLと全列の結果照合まで行う。旧targetの生成列INSERTも、実スキーマから書込列を判定して復旧する。採番は従来どおり固定した制御列のUPDATEだけを行い、生成列を束縛しない。

採番と異なり、原典のsetSystemVariantには検査用分岐がないので、Evaluator checkOnlyでも独立確定する。採番のpreview規約をsetterには広げない。検証: [application-system-variant-recovery.test.ts](../../packages/storage/src/application-system-variant-recovery.test.ts)。これは原典のデータ効果をSQLiteへ適応する設計であり、Java/Mac/電源断の実機比較ではない。

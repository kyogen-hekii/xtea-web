# 旧DBの部門データを移行する

> 2026-09-19更新: 取り出しツールは `ExportXteaData.java` に一般化しました。実行定義にある全テーブルを対象に `xtea-data` 形式で出力します。旧 `xtea-department-data` ファイルも入力互換を保持しています。以下の4テーブルは初期検証例であり、対応テーブルの固定制限ではありません。原本58テーブル・744件を照合済みです。


更新日: 2026-09-18

P1-02/03の最初の対象として、受注生産サンプルのAT010（部門）、AT011（部門階層）、AT020（従業員）、AT021（従業員所属部門）をSQLiteへ移し、Webで閲覧できるようにした。後続で追加した部門の編集・削除・画面設定は[部門管理の仕様](department-runtime.md)を参照。

## 利用手順

1. プロジェクトへ、取り出すDBに対応する実行仕様 `.xeaf` を取り込む。
2. 下記の取り出しツールで、停止済みDBのスナップショットから移行用JSONを作る。
3. Webでプロジェクトを開き、「移行データ」→「データを取り込む」からJSONを選ぶ。
4. 4テーブルの件数、一覧、検索、「移行結果・元のデータを確認」を確認する。

Webの起動・取り込み・閲覧はNodeとSQLiteだけで動作する。JavaはDerbyから一度取り出す際に使う。元DBのフォルダをブラウザから直接読む構成にはしていない。

## 取り出しツール

Nodeのラッパーが新しい一時フォルダへDBを複製し、そのコピーだけをJavaで開く。元DBの全ファイルの相対パスとSHA-256をまとめたハッシュを、コピー前、コピー直後、出力前に照合する。実行仕様のハッシュも前後で確認する。出力済みファイルへの上書き、元DB内への出力は拒否する。

入力は**停止済みの整合したスナップショット**に限る。原本ZIPの展開先、正常停止後のコピー、またはDBの正規バックアップから準備する。ハッシュ照合は稼働中DBのトランザクション整合性を保証しないため、稼働中フォルダのコピーやオンライン移行は未対応。

このWindowsで準備済みのポータブルJDKを使う例。JavaやOracle製品をシステムへインストールする必要はない。

```powershell
$env:XTEA_JAVA_HOME = "$env:LOCALAPPDATA/XTeaLab/runtime"
$env:XTEA_DERBY_JAR = "$env:LOCALAPPDATA/XTeaLab/driver/derby.jar"
$env:XTEA_DB_SCHEMA = 'XEAD'
# 認証が必要なら XTEA_DB_USER / XTEA_DB_PASSWORD を環境変数で指定する。
npm.cmd run legacy:export -- <停止済みDBフォルダ> <対応する.xeaf> <出力.json>
```

`javac`を含むJDKが必要。検証はTemurin 8u504、配布物のDerby 10.4.2.0で実施した。JDBC接続はコピーへのembedded接続、readOnly、SERIALIZABLE、1トランザクションで行う。ユーザー名・パスワードは出力JSONへ入れない。

ロックファイルがある入力は通常拒否する。ただし原本 `MfgOrder160627.zip` 自体に2009年の `db.lck` が残っている。この**アーカイブから展開した未起動のコピー**には末尾へ `--archived-locks` を指定した。稼働中DBへの指定はしない。元のロックファイルも変更せず保持する。

一時作業コピーの場所はコマンドの `workCopy` に表示される。調査・再確認用に残すため、機密性は元DBと同じ。現在のエクスポートは4テーブル固定、1ファイル10MiB・各テーブル50,000行まで。

## 保持する型と値

JSONの各列に元の型、桁数、小数桁数、NULL可否を持たせ、主キー順を記録する。セルは文字列またはJSONのnull。数値をJavaScriptのNumberへ変換しない。

| 元の型 | 取り出し・SQLite保存 |
| --- | --- |
| CHAR / VARCHAR / LONG VARCHAR | 末尾空白・先頭ゼロ・空文字を保持してTEXTへ保存 |
| SMALLINT / INTEGER / BIGINT | 文字列表現からBigIntで検証・バインドし、INTEGERへ保存。読み出しもBigInt |
| DECIMAL / NUMERIC | BigDecimal.toPlainStringで取り出し、桁数・scaleを検査してTEXTへ保存。計算・並べ替えの業務処理は未実装 |
| DATE / TIME / TIMESTAMP | タイムゾーン変換をせず文字列として保持。TEXTへ保存 |
| CHAR / VARCHAR / LONG VARCHAR FOR BIT DATA | JSONではBase64、SQLiteではBLOB |
| BOOLEAN | true/false文字列として保持。TEXTへ保存 |
| NULL | 空文字と区別しSQL NULLへ保存 |

浮動小数点・LOB・その他の型は推測変換せず拒否する。画像ファイルや他の54テーブルは対象外。DBの索引・デフォルト式・トリガー・すべてのCHECK/FKを移植する機能ではない。

## 定義と実DBの差

`.xeaf` のSHA-256がプロジェクトの原本と一致することを検査し、4テーブルの存在、主キー、物理項目の型・長さ・小数桁数・NULL可否を照合する。

- 4テーブルに定義XMLにはない `UPDCOUNTER` がある。追加列としてメタデータと値をそのまま保存する。
- AT021の `DTLASTNENGETSU` / `KBPRESENT` は `TypeOptions=VIRTUAL` の仮想項目で、実DB列はない。物理列の照合から除き、結果に名前を残す。スクリプトによる計算はまだ行わない。
- 古いWeb版で取り込んだプロジェクトも、保存済み `.xeaf` 原本から照合用モデルを再生成するため、定義の取り込み直しは不要。
- `Refer` を一律に外部キーへ変換しない。今回は部門管理者、階層の子・親、所属の従業員・部門の5種類を診断し、参照先がない行の件数を表示する。元の値は修正せず保持する。

VIRTUALの扱いは保存済み原本と公開[XF200実装](https://github.com/xead/XeadDriver/blob/master/src/xeadDriver/XF200.java)を照合。DB情報はJDBCの[DatabaseMetaData](https://db.apache.org/derby/docs/10.13/ref/rrefjdbc15905.html)から取得する。

## SQLite側の取り込みと検証

プロジェクトの `data.sqlite3` 内へ `legacy_AT010` などのSTRICTテーブルを作る。主キー・NOT NULLを設定し、全テーブルと照合結果、移行用JSONの原本バイト列を単一トランザクションで保存する。途中の重複キー、型不一致、照合失敗で全件ロールバックする。

各テーブルをSQLiteから読み返し、元の件数と、主キーを含む全行・全列の値のSHA-256を比較する。行順・DB間の照合順序の違いの影響を避けるため、セルをJSON化した行文字列をソートしてハッシュ化する。キーの一意性はSQLiteの主キー制約でも確認する。

同じ原本バイト列の再取り込みは何も変更しない。異なるファイルは409で拒否し、データを差し替えたい場合は別プロジェクトへ取り込む。移行時の検証結果であり、その後の外部ツールによるSQLite変更まで継続監視する機能ではない。

一覧は50行単位、主キー順。SQL識別子は対象テーブルと検証済み列から組み立て、値・検索語・ページはバインドする。検索は部分一致で `%` / `_` も文字として扱う。日本語文字列はそのまま、英字大小の区別はSQLiteのlowerが扱う範囲。APIはJSONのみ、localhostの既存制限を継承する。

## 原本サンプルでの結果

元ZIPのSHA-256: `2e2324ba6e7a2ec3e52f783011bfb655520589483d1f3f5890a932bd6a0e0aec`

| テーブル | 元の件数 | SQLite | 主キー・全値 |
| --- | ---: | ---: | --- |
| AT010 部門 | 2 | 2 | 一致 |
| AT011 部門階層 | 1 | 1 | 一致 |
| AT020 従業員 | 1 | 1 | 一致 |
| AT021 従業員所属部門 | 1 | 1 | 一致 |

5種類の参照に欠落なし。展開済み原本213ファイルのSHA-256が処理後も一致。原本ZIP、調査中の起動用DB、他のWebプロジェクトは変更していない。[照合結果](legacy-data-verification.json)には行データを含めず、型・件数・ハッシュを記録した。

```powershell
npx.cmd tsx tools/verify-legacy-data.ts <原本.xeaf> <出力.json>
```

自動検証では、64-bit整数、31桁DECIMAL、NULL/空文字、固定長空白、日付、バイナリ、複合主キーの重複によるロールバック、再取り込み、別プロジェクト隔離、検索とページングを確認。Java取り出しは原本DBで実行検証し、バイナリ・高精度数値のSQLite側テストは合成データを使った。部門の更新と削除判定の比較は[部門管理の検証](department-runtime.md)を参照。Mac実機、オンライン移行、旧Driverの全GUI操作との互換性は未検証。

# XF300 共通呼出の追加比較

2026-09-20。配布Driver **1.3.36** と固定ソース **1.3.34** を、隔離したJava 8・一時Derbyで再実行した。結果は [driver-header-execution-reference.json](driver-header-execution-reference.json)。以前の [69ケースの比較](driver-header-reference.md) は履歴として保持する。

| 配列 | 件数 | 2版の結果 |
| --- | ---: | --- |
| `xf300Controls` | 45 | 一致 |
| `xf300Actions` | 27 | 一致 |
| `xf300RowActions` | 20 | 一致 |

`xf300RowActions`は、各行を実在の`XF300_DetailColumn`列を通して構築し、値は`setValueOfResultSet`→`getInternalValue()`の元コード経路のみで決める(後からの手動上書きはしない)。結果の型: `INTEGER`系は`Long`、`DECIMAL`/`DOUBLE`/`FLOAT`/`NUMERIC`/`REAL`は`Double`、NULL数値は文字列`"0"`/`"0.0"`、`VARCHAR`はtrim済み文字列、欠落VARCHARは空文字。行返信・COLUMNS呼出・RETURN_ROWS連結のどこでも、呼出先はこの型を受け取る。DECIMAL列には`1.0`/`2.50`/`1e23`、DOUBLE列には`4.9E-324`/`2.5`/`1.0E7`を注入し、連結時に`Double.toString()`の桁表現(`"1.0<ListSeparator>9.999999999999999E22"`、`"4.9E-324<ListSeparator>1.0E7"`)へなることも観測した。`1e23`→`9.999999999999999E22`はJava 8の桁選択の既知挙動であり、Webの最短桁選択(`1.0E23`)とは一致しない。このJava 8固有の桁選択差は[意図的な差として台帳に記録](open-questions.md)しており、JavaScriptでの完全再現は未実施である。同一テーブル構成では見出しフィールドの追加が抑制されることも、行カラムに無い`PROBE_ROWS.UPDCOUNTER`を見出しフィールドに含めることで観測した。20ケースはbinary==pinned。

追加した3ケースでは、子の `executeFunction` が受け取ったMapへ `CHILD_CHANGED` を追加し、`REMOVE_ME` を削除する。**ADDだけ親のparmMapにも両方の変更が反映され、HEADER/CALLでは親に影響しない。** 親のreturnMapは開始時のコピーを維持する。子の返却Mapと、呼出引数Mapの変更を混同しない。

[DriverProbe.java](../../tools/reference-probe/DriverProbe.java) の `headerActions` / `headerRowActions` / `PromptSession.executeFunction` が入口。[比較コマンド](../../tools/verify-driver-reference.ts) はヘッダー用以外の比較も実行するため、JSON全体の `comparedBehaviorEqual: false` は既存の動的候補・CheckList差分を含む。この72+20ケースの不一致を示さない。

## xf300RowActions(2026-09-20 追加)で観測した明細行の契約

`processRow`(行ダブルクリック・Enter)と`doButtonAction("RETURN_ROWS")`を、実行中の行モデル・実Swingテーブル・実`fetchHeaderRecord`で実行した。両版の結果は完全一致する。

- **明細選択時(KEYS)**: 呼出引数は親parmMapのコピーに、明細テーブル主キー値(無修飾フィールドID)を上書きし、`ParmAdditional`の`name:value`を追加する。`INSTANCE_MODE`は除去されない(HEADER/CALLボタンとは異なる)。
- **明細選択時(COLUMNS)**: 行の全カラム(データソース名)に加え、見出しフィールド値を`getDataSourceID()`=**`テーブルエイリアス_フィールドID`(アンダースコア)**のキーで、行に存在しないキーだけ追加する。`ParmAdditional`も効く。
- **子の戻りコード10/20/30**: 見出しを再読取し、現在のタブだけ再一覧する。他タブの行は保持される。**親のreturnMapへ子のRETURN_CODEや戻り値を転記しない。** コード99も特別扱いしない(メッセージのみ)。
- **子のRETURN_TO**: 親のreturnMapへ子の戻りMapをputAllしてから`returnTo`する。自分自身宛ならRETURN_TOを取り除いて継続、MENU宛はMENUを保持して閉じる。
- **明細選択時が空(行返信)**: 見出しフィールドの非空値を`テーブルエイリアス.フィールドID`で返し、行の全カラムで上書きし、`RETURN_CODE=00`で`closeFunction`する(共有commit)。明細テーブルが見出しと同じ場合は見出しフィールドを追加しない。
- **チェックボックス**: 明細選択時が空で`RETURN_ROWS`ボタンがあるタブのみ有効。クリックは選択切替であり、`RETURN_ROWS`ボタンの有効・無効を選択有無に合わせて更新する。
- **RETURN_ROWS**: 全カラムを空文字で初期化したうえで、選択行の値を`<ListSeparator>`連結する。`RETURN_CODE=10`をreturnMapへ置き、**RETURN_TOが事前に設定されている場合のみ**閉じる。自分宛ならRETURN_TOを取り除いて継続。2回押すと前の値は捨てて再構築する。
- **DetailFunction=NONE**: GUIの行選択が無効になるだけで、processRow自体は関数呼出を試みて失敗する(`呼び出された機能は実行できませんでした。`)。無効化はイベント経路側で行う。

観測は元のfetchHeaderRecord、`processRow`、タブのsetup、`doButtonAction`、`closeFunction`、`Session.commit`を通る。窓、メッセージ表示、`selectDetailRecordsAndSetupTableRows`(再一覧の対象タブ選択)は注入しており、**再一覧時にどのタブが更新されるかはこの比較の対象外**。子の実装と明細読取も注入している。以前の`xf300Actions`の制限と併せ、GUI全体・全イベントの比較ではない。

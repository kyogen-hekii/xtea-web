# R17キー入力の保留 — U17 / S09の数値型由来

**2026-11-04 更新:** 保留は解除された。ユーザーの判断（D12(c)、[ADR 0007](../adr/0007-web-numbers-without-java-boxing.md)）により、Webは整数・小数を区別しない。R17のキー入力は、数値の0を未入力、文字列`"0"`を入力済みとして実装する。下の表の`0.0`の行（原版では入力済み）は、意図的な仕様差になる。以下は当時の記録として残す。

2026-09-22。**実装前提の不足**であり、JVM不足でも仕様差の承認待ちでもない。R17キー入力の候補はmainへ取り込まず、独立レビューもまだ実行していない。

- branch/worktree: `task/r17-keys` / `../xtea-web-r17-keys`
- BASE: `494a0866a40f28c5666ff310d81eed9defafe116`
- clean checkpoint: `21ab4a814ddf9ae19de90259f61b646809e784bd`
- Sol session: `01a0c4f5-027a-77f6-a786-e9e1d6d7eb04`、`openai-codex/gpt-5.6-sol xhigh`、終了0
- 元の通常担当とSolの書込みは終了済み。R17-tabsは`27eb631`でmainへ統合して所有権を解放した。08:18:54から新task `U17-number-provenance`へ共通基盤を再割当てした（BASE `c570b0a`、Sol新session `01a0c643-ea54-7160-93b8-66fb0442b46e`、別worktree `../xtea-web-u17-number-provenance`）。**この旧キー入力sessionは再開せず、未承認の製品コードを前提taskへ移植しない。**

## 具体的な相違

INTEGERを含む複合見出しキーを、実Nashorn→実XF300 `getParmMap().put` / `callFunction`→`Session.executeFunction`へ渡した。配布1.3.36と固定1.3.34で同じ結果だった。

| 入力式 | 原版のJava型 / キー不足判定 | Web候補 |
| --- | --- | --- |
| `0` | Integer、Integerのnull値0とequals成立、入力required | number0としてrequired |
| `0.0` | Double、Integer0とはequals不成立、供給済み | **0と同じnumber0になりrequired。誤フロー** |
| `"0"` | String、供給済み | 供給済み |
| `null` | Java null、equals呼出でNPE入口 | フレーム失敗/rollback |

補助Nashorn実験でも`Number(0)`、`parseInt('0')`、`parseFloat('0')`はDoubleだった。native行値のLong/Doubleも、次のキーへ渡す際に型由来を失う前提を持つ。数値が整数に見えるかでJava型を復元してはいけない。

[固定した比較抜粋と出典hash](../inventory/xf300-key-boxing-blocker.json)。全10キーケースはbinary/pinned一致。対象以外は**24 top-levelキー**（metadataを含む）が不変だった。worker文書の「他23キー/配列」という概数は採用しない。

## 必要な前提と閉じ方

`application-script-environment.ts`等を共有するXF000とRuleExecution、Map.put→callFunction、native行/DB値の境界で、値を変えずInteger/Double/Long等の由来を保持する共通設計が必要。元の割当を越えるため、Solはその層を変更せずcheckpointした。単なる数値比較、全0の一括変換、文字列化、サンプルIDや既知scriptによる特例では解消しない。

再開時は共有契約の所有権を先に確定し、literal/計算/Number/DB・native callerの正常値・0・NULL・大整数を比較する。INTEGER以外の数値キーと型に依存する分岐、取引、再送・復元、通常ScriptDialogへの影響も検査する。その後、最新mainへ適合させて全体試験・独立レビューへ進む。**R17-tabsと同時に同じ基盤を編集しない。**

これは[ADR 0006](../adr/0006-java8-floating-point-text.md)の同一浮動小数点値の文字列表現差ではなく、入力要否と実行経路の相違。未承認のまま残し、要件から除外しない。

## checkpointで実施したことと未実行

- Solは空の数値キー入力を、その待機段階だけ受理して正確な文字列`"0"`で検索するよう修正。通常ScriptDialogの空NUMERICは422を維持し、clear表示も保持した。
- Solの専用単体15件（ログを統括が確認）、型/check、native probeが成功。全単体と更新後のclear E2Eは実行していない。古い`ebf8c9a`の262単体/3 E2Eを新候補の証拠へ流用しない。
- 原版probeの38/5メッセージ後の処理はヘッドレス/注入で途切れる。そこでの最終01/99・取引効果はソース導出と別ケースの測定であり、連続実測とはしない。抜粋のraw RETURN_CODE00を「実測99」へ書き換えない。
- 詳細はcheckpoint内の`docs/tasks/r17-key-input.md`と`docs/inventory/driver-header-key-reference.md`。元比較JSON、全試行ログ、修正前JSONもworktreeの`.scratch`へ保持した。

この保留で全作業を止めず、M08項目並替とR17の20タブ/非選択タブ再読取を別枠で検証・レビューしmainへ統合した（いずれも未配信）。U17の新担当はMap/変換/演算/変数・関数/DB由来を実Nashornで確認し、値や通常JS意味を壊さない共通契約の成立性から進める。由来の無いJSON numberからJava型を推測しない。基盤全体の忠実な実装が困難なら反例と契約案をcheckpointし、部分probe合格だけでU17解消としない。M09のModeler/モデルスキーマ/import/storeは別所有者で変更禁止。

新担当は94c5fe1→9842fe3で調査成果物をcheckpointしたが、製品変更はせずU17未解決。110観測/39固定assertionを分離し、関数return/parameter演算/mixed local・array等のclass差を具体化した。exact110 inventory/負例検査・証拠表現を直した9842を統括が新規native/type/check/全320単体38filesで確認し、[研究成果物の独立レビュー1回](../review/reports/U17-9842fe3.md)は対象内指摘なし（09:24:13–09:28:00）。7 reviewed blobs同一の統合側でも新規native/type/check/全320単体38filesを通し、研究成果物だけを`d771c66`でmainへff-only統合した（未配信、build/Edge再実行なし）。最新製品検証R17と全履歴/台帳状態は値を変えていない。これは新たな製品実装・互換性例外・旧キー入力の承認ではない。compiler/provider案も未実装。Solでも現在の狭いplumbingだけでは解消しない実装前提として残し、担当終了後の枠を別task E09へ回した。142項目・M1全36条件を維持する。

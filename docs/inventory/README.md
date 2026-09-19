# X-TEA 全機能の棚卸し

2026-09-19。追加実装を止め、Modeler・Editor・Driverと同梱・連携機能を、**142の作業単位**に整理した。原典棚卸しの基準は `dc8dfea`。以下の実装状況はその後も更新する。CONCEPTWAREや受注生産の機能数ではなく、本体の機能を数える。

| 状態 | 作業単位数 | 意味 |
| --- | ---: | --- |
| 一部実装あり | 77 | 基本動作があるが、原版の全条件を満たしていない |
| 未実装 | 65 | 対応する機能がない。原本XMLの保持だけは実装に数えない |
| 全受入条件の実装済み | 0 | 台帳の広さで全条件を満たす証拠がまだない |
| 原版との互換検証完了 | 0 | 同じ入力・出力・DB変更・失敗系の照合まで終えた項目 |

「77件に着手済み」を件数で割って完成率とはしない。帳票エンジンと単一APIでは工数が違い、一部実装の深さも違う。20〜30%などの概算は測定値ではなく、ユーザーが求める場合も粗い見立てとして区別する。完成の根拠は作業単位・残件・互換検証の証拠とする。今回の「50%弱を目指す」範囲は[M1計画](../milestones/m1-midpoint.md)の36受入条件で具体化した。

| 領域 | 一部実装 | 未実装 |
| --- | ---: | ---: |
| Modeler | 12 | 27 |
| Editor | 17 | 5 |
| 実行画面・呼出 | 19 | 13 |
| スクリプト・共通API | 17 | 13 |
| 入出力・連携 | 2 | 7 |
| 運用・移行・品質 | 10 | 0 |

運用の10件もバックアップの一部などがあるという意味であり、復元やMac対応が終わった意味ではない。

## 読む順序

1. [機能台帳](features.md)：何を作るか、今どこまで動くか、何が残っているか。
2. [実装順序と完了条件](roadmap.md)：15作業群の依存関係と、次の実装から最終完成まで。
3. [横断仕様と検証ケース](contracts.md)：イベント・オプション・呼出・取消など、画面名だけでは分からない要件。
4. [差異・未確定事項](open-questions.md)：公開ソースの版差、仕様書の食い違い、実機で決める事項。
5. [属性・API明細](details.md)：533件のスコープ付きXML属性位置と、197件のAPI・プロパティ見出し。別の粒度なので142件に足さない。

## 今回の棚卸しで確定したことと限界

全領域を作業台帳へ載せた。特に、渡辺式ER図以外の業務フロー・業務手順・入出力設計、8種類のDriver、共通API、設計書・DDL・Excel・PDF、外部DB・Webサービス、復元・Mac利用を残件から落とさない。

これは**実装範囲の棚卸し**であり、配布版の全操作・全組合せを実行して確かめた互換性監査の完了ではない。ヘルプの例、PDF、公開ソースの差異は [未確定事項](open-questions.md) に残す。Javaから抽出した属性名・大文字文字列・publicメソッドには内部処理や旧形式も含むため、必要機能数として数えない。その意味の選別と配布版照合もP01の作業に含めた。

実装の各行には受入条件、具体的な残件、原典、実装・関連テストの所在を記録した。関連テストの存在は、行全体の合格を意味しない。コード上のトークン受理と利用者が実行できる機能も区別した。例えばPROMPT_LISTは現在、文字入力で受理されるだけで候補リスト機能は未実装。

## 調査対象

基準版は手元の配布版 **Modeler 1.4.50 / Editor・Driver 1.3.36**。取得済み原本を読み取り、データや定義を変更せず整理した。

| 原典 | 範囲 | 記録 |
| --- | --- | --- |
| 配布版HTMLヘルプ | Modeler 20、Editor/Driver 21の全41ファイル | ハッシュ・行位置・台帳の担当項目 |
| XML・型仕様PDF | 3ファイル、計10ページ | 全ページを文字抽出、XML属性を列位置で採取、先頭ページを画像でも確認 |
| Readme・manualServer説明 | 3ファイル | 版、起動・周辺機能の確認先 |
| ライセンスファイル | 2ファイル | 出自・配布時確認の根拠 |
| 公開Javaソース | 固定した3リポジトリ、82ファイル | ハッシュ・コミット・公開URL、属性・API候補の位置 |

合計131ファイルを [原典台帳](sources.json) に固定した。公開ソースはModeler 1.4.49、Editor/Driver 1.3.34で、配布版より古い。

| 公開ソース | 固定コミット |
| --- | --- |
| [XeadModeler](https://github.com/xead/XeadModeler/tree/68f1535b1c5dd80a327dfced37be401ecd3093c9) | `68f1535b1c5dd80a327dfced37be401ecd3093c9` |
| [XeadEditor](https://github.com/xead/XeadEditor/tree/ee19a27609b2749110ec39b62d4540693347fe09) | `ee19a27609b2749110ec39b62d4540693347fe09` |
| [XeadDriver](https://github.com/xead/XeadDriver/tree/6c077773b74c6d7dbcc253835cf8d347e4ffb1ef) | `6c077773b74c6d7dbcc253835cf8d347e4ffb1ef` |

既存の1,036件の太字等の見出し候補は、[manual-coverage.json](manual-coverage.json) で全41ページを作業先またはチュートリアルの照合先に対応づけた。見出し候補の全件を独立機能として認定したわけではない。

## 再生成・整合性確認

通常の確認はPython標準ライブラリだけで行える。原本・Java・DB・ネットワークは不要。

```powershell
python tools/inventory-xtea-features.py --check
```

正本 [capabilities.json](capabilities.json) を編集した後、`--check` を外して機能表を再生成する。ソース根拠があること、実装・試験ファイルが存在すること、重複ID、全ヘルプの対応、全8機能型のPDF属性、生成文書の一致を検査する。実装や互換性の合格を自動判定するコマンドではない。

今回の確認結果: 台帳の整合性、変更文書のローカルリンク、`git diff --check`、`npm run check` は成功。製品コードの変更はなく、業務操作のテストは再実行していない。

原典を再採取する場合だけ、隔離した環境に [調査用依存](../../tools/inventory-requirements.txt) を入れる。アプリの依存には加えない。`SOURCE_ROOT` は元配布物、`JAVA_ROOT` は上表のコミットを展開したディレクトリ。原典配下には書き込まない。

```powershell
python -m venv .scratch/inventory-venv
.scratch/inventory-venv/Scripts/python.exe -m pip install -r tools/inventory-requirements.txt
.scratch/inventory-venv/Scripts/python.exe tools/inventory-xtea-features.py --source-root "$env:LOCALAPPDATA\XTeaLab" --java-root .scratch/inventory-sources
```

Java展開先の名前は `XeadModeler-<コミット>`、`XeadEditor-<コミット>`、`XeadDriver-<コミット>`。各固定アーカイブは `https://codeload.github.com/xead/<リポジトリ名>/zip/<コミット>` で取得できる。再取得・抽出結果の差分を確認してから台帳を更新する。原本全文、利用者データ、資格情報はこの台帳に含めない。

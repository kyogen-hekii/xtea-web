# M08-field-order 作業記録（bounded slice）

作成: 2026-09-22。担当: M08実装worker（zai/glm-5.3-flash）。BASE `01daaa8`、branch `task/m08-field-order`。

## このsliceで扱った範囲

M08（フィールドの追加・並替・属性編集）のうち、**項目の上下移動（並替）とその保存・取込・適用の維持**だけを、汎用のモデル変換として実装した。M08台帳行の全受入（由来属性・共通ドメイン・PK強制表示の全規則）は満たさない。142機能/36基準の状態は本sliceでは変更しない。

## 実装

| ファイル | 内容 |
| --- | --- |
| `packages/model/src/modeler-field-order.ts`（新規） | `canMoveTableField` / `moveTableField` / `nativeFieldOrderAttributeOf`。配列順とネイティブ順序属性（設計`SortKey`・実行`Order`）を一致させる純粋変換。境界・未知IDでは同一オブジェクトを返す |
| `packages/model/src/index.ts` | 上記のexport追加のみ |
| `packages/legacy-import/src/application.ts` | テーブル項目の取込投影を、原典の表示順（TableField@SortKey / Field@Order の属性文字列昇順・安定）へ変更。`index.ts`（LegacyDocument/retained報告）は未変更 |
| `apps/web/src/Modeler.tsx` | TableEditorの項目summaryに「上へ/下へ」ボタン。aria-labelは`<項目ID> を上へ移動`。押下で`moveTableField`結果を既存の`onChange`契約へ渡すだけ（React内だけの状態を持たない） |
| `apps/web/src/studio.css` | `.field-order` / `.order-button` の追加のみ |
| `packages/model/src/modeler-field-order.test.ts`（新規） | 変換の単体: 移動・境界・連続移動・不変性・keys/referencesの同一性・SortKey/Order再採番・部分属性の補完・Web作成表に属性を導入しない |
| `packages/legacy-import/src/field-order.test.ts`（新規） | 取込投影: SortKey順（物理順≠SortKey順のフィクスチャ）、Order順、Order無しの安定順、原生属性の保持 |
| `packages/storage/src/application-modeler-field-order.test.ts`（新規） | 保存/適用: (1)Web作成の実行定義で並替→保存→適用し、既存値・複合キー・SK一意・参照・監査・物理バインドが不変でplanが`reuse`になること (2)設計専取込モデルを適用なしで保存・再読込し並替と原生属性・sourceTreeが生きること (3)実行取込モデルでOrderが並替後も整合し再開後も使えること |
| `tests/e2e/modeler-field-order.spec.ts`（新規） | 3ケース: 新規モデル（境界無効・連続移動・保存→再読込）、設計取込（SortKey順の表示・適用なしで保存→再読込）、実行定義（適用後の並替→再適用→既存レコードの編集が生きること） |
| `docs/inventory/modeler-field-order-reference.md`（新規） | 原典参照: TableField.HTML L17/L36/L47、Modeler.javaのSortKey機構、実データでの物理順≠SortKey順、バイナリのバイトコード照合と限界 |

## 原典確認の要約

詳細は `docs/inventory/modeler-field-order-reference.md`。要点:

- 原典の並び順は項目ごとの`SortKey`（設計）/`Order`（実行）属性の文字列昇順で、保存時に10刻みで採番し直される（Modeler.java `updateFieldSortKey`）。
- `MfgOrder.xead`では物理順とSortKey順が一致しない実例があり、取込はSortKey順へ投影するのが原典の意味に沿う。
- 配布版1.4.50バイナリ（xteamdl.jar）へjavapで静的照合し、1.4.49ソースと同じ`SortKey`論理を確認。**GUI実測は未実施**（原本を試験に使わない指示と、GUI自動操作の风险のため）。ヘルプ/ソース/バイトコードの照合までを実施した事実と、実測の未実施を区別して記録した。

## 意味の決定（原典との差を含む）

1. Web定義は「保存済み相当」を常に表すため、ドラッグ直後の中間値SortKey（原典の編集中表現）ではなく、移動のたびに保存時相当の10刻み再採番を行う。
2. **桁幅の表現方針**: 1回の採番で1表内は常に同一桁幅（幅 = max(4, 項目数×10の十進桁数)）とし、スキーマ上限2000項目まで属性文字列の辞書順＝配列順を保つ。999項目までは原典と同じ4桁、1000項目以上は5桁。**限界の明記**: 原典は9990超で下4桁へ折り返すため、1000項目以上の表では原典の書くバイト列と一致しない（原典の文字列比較では仍昇順に読める）。折り返しの非互換は順序破壊を避ける意図的な修正であり、統一幅による一貫性の保証である。詳細は `docs/inventory/modeler-field-order-reference.md`。
3. **形式の判定**: ネイティブ順序属性は属性の有無から推測しない。`moveTableField`は文書種別から導いた属性（design→SortKey / runtime→Order、`nativeFieldOrderAttributeFor`）を必須引数で受ける。取込で保存された相手形式の属性（.xeafのFieldに残った未知SortKey等）や未知属性は値を1つも書き換えない（実行取込でOrderを更新してもSortKey=KEEPxxは保持される）。指定形式の属性を1項目も持たないWeb作成テーブルには属性を新設しない。
4. 並替はID・別名・型・キー構成と構成順・参照・スクリプト・既知/未知属性・sourceTreeを変更しない。テストで同一性まで固定した。

## fix-1（2026-09-22, coordinator triage対応）

- **1000項目での順序破壊**（初版はpadStart(4)固定で4/5桁が混在し辞書順が崩れた。coordinatorのrepro-orderでfirstMismatch=100を再現）→ 統一幅方針へ変更し、999/1000/2000項目の境界テストを追加（純粋モデルの単体のみで、過大なSQL表や原典GUIは扱わない）。
- **属性有無による形式推測の誤り**（runtime取込で未知SortKeyが優先され、未知属性を上書きしOrderが不整合。coordinatorのrepro-order-importと同型）→ `nativeFieldOrderAttributeFor(document.kind)` を必須引数とし、指定属性以外は不変に。推測を行う `nativeFieldOrderAttributeOf` は廃止。xeaf Order+未知SortKey / xead SortKey+未知Order の両方を実取込 `importLegacyFiles` → `applicationFromLegacy` → move → save → reopen で検証（storage の設計専用・実行取込両test）。
- **E2Eの項目IDの誤り**（新規テーブルの初項目はFIELD_1でなくID）と、再読込後の境界アサーションの矛盾（末尾IDの上は有効・下は無効、先頭FIELD_3の上は無効）を修正。境界・連続移動・PK同一性・保存・pageerrorの検証は弱めていない。
- 原典GUIの実測は行っておらず、静的なヘルプ/ソース/バイトコード照合までであるという限定は `docs/inventory/modeler-field-order-reference.md` に維持。

## fix-2（2026-09-22, coverage completion / TEST-ONLY）

48a276cのE2Eは、実UI経由（TableEditor→onChange→保存）での永続化JSONを検査していなかったため、TableEditorが誤った形式文脈を渡してもunit/storage検査では検出できない穴があった。以下を `tests/e2e/modeler-field-order.spec.ts` に追加（本workerは実行せず、coordinatorがステージで実行する想定の準備）:

- 設計取込ケースを拡張: 各TableFieldに未知のOrder属性（90/80/70/60）と参照（Refer→検索先表）を併置。UIで移動→保存→再読込後、既存の取得API（GET /api/projects/:id/application）で、配列順とSortKeyの一致、未知Orderが元の項目IDに結付いたまま（配列順に引きずられない）こと、主キー・参照・相手テーブル・sourceTree（元ソース相当）が保持されることを検査。
- 実行取込ケースを追加: 実際のOrder属性と未知のSortKey（KEEP-1/KEEP-11/KEEP-2）が共存し、ID「1」と「11」が同時に存在する.xeafを取込。UIだけで並替（APIでは並替えない）→保存→再読込→取得APIで、Orderが配列順に追従、未知SortKeyが元IDに残ること、主キー構成順が不変なことを検査。TableEditorが誤文脈（design→Order / runtime→SortKey）を渡した場合、この検査は失敗する。
- 上下ボタンの役割検索を `exact: true` に変更（ID「1」と「11」のaccessible nameの部分一致冲突を排除）。既存の新規モデル・適用済み実行データ編集の各ケースと意味的アサーションは維持。force/sleep/retry/timeout変更なし。
- 本workerはE2Eを未実行。実行・記録はcoordinatorへ。

## fix-4（2026-09-22, 初回独立レビュー RV-01/RV-02 への対応）

初回独立レビュー（M08-776d76c-report-1）の指摘2件を修正。レビューBASE `01daaa8` / HEAD `776d76c`。

**RV-01（P1）保存待機中の上下移動の消失 — 対応: 待機状態の伝播（最小範囲）**

- 原因: 保存PUTの応答で `setDraft(result.definition)` が応答後の編集を無条件に置き換えるため、応答待ち中の並替が消失し「保存済み」と表示され得た。既存の `busy` 状態は保存/適用ボタンしか無効化していなかった。
- 修正: `ApplicationStudio` が既存の `busy` を `Modeler` へ伝播し、TableEditorの上下ボタンは `busy` 中は無効（通常編集・他エディタ・E11の一時状態は変更しない）。応答後に並替が即座に使え、次の保存で永続化される。
- 試験: PUTを `page.route` で保留・解放する決定論的E2E（sleep/forceなし）を追加。保留中は保存/上下ボタンが無効、解放後に完了表示と操作可能性、応答後の並替→再保存→GETで版2と配列順、再読込まで検査。旧製品では保留中のボタンが有効なため、この試験は旧不具合を検出する。

**RV-02（P2）重複テーブルIDの取込で項目の脱落・誤対応 — 対応: 出自（nodeId）対応付け**

- 原因: `applicationFromLegacy` が業務IDの `tableNodes.find(...)` で元ノードを引き、重複IDでは最初のノードへ誤対応。そのノードの項目数・添字を投影の基準にしたため、第2表で項目が脱落（先頭が空なら全項目）し、先頭の属性が付いていた。機能の `find` も同型。
- 修正: ツリーを `nodeId` で索引化し、テーブル・機能の元ノードを出自で解決。`fields` の index対応の不整合は黙って項目を落とさず `LegacyImportError`（元ツリーが無い場合・対応が壊れている場合の精密なメッセージ）として報告する。業務IDの正規化や広範な作り直しはしない。
- 試験（design+runtime、重複ID、異なる項目数/並び/未知属性、先頭が空、sourceTree、警告の保持）を `field-order.test.ts` に追加。旧実装では重複IDの試験が失败する（第2表の項目脱落・属性誤対応）。

fix-1〜fix-3の修正（文書種別による属性決定、統一桁幅、相手形式属性の保持、キー構成順、store再利用/データ/監査/物理バインド、UI完全一致ラベル/グループ選択）はすべて維持。

### 証拠の帰属と fix-5（2026-09-22, TEST-ONLY）

- **帰属の訂正**: 全体単体282件/35ファイル・tsc/check/新規ビルドの成功は **b52d365（fix-4当時）の結果**である。同SHAの全体Edgeは 46/47 で、**新規保存待機ケースが失敗した（表名未設定のまま「備品」で検索）** —— 成功証拠ではない。
- **RV-01の系統的証拠**: coordinatorが776d76cの保存済み静的バンドルで測した保存待機中の「ID を上へ移動 expected disabled / received enabled」は、**待機中の保護が存在しないことの実測**であり、「移動→消滅」の連鎖を実測したものではない。この区別を記録する。
- **fix-5修正（テストのみ、製品はb52のまま凍結）**: ①テーブル名をUIで「備品」と設定し、再読込後の検索と一致させた。②保留方式を実応答保留へ変更: `route.fetch` で最初のPUTをサーバーで実際に完了させ、応答のfulfillmentを解放まで保留する（応答本文は捏造しない）。保留中に独立API取得で**版1が永続化済み**であることを示し、ブラウザ側は無効状態を検査、`finally` で必ず解放しrouteを滞留させない。以降の応答後の操作可能性・応答後の並替→再保存→版2のGET・再読込・未知属性なし・pageerror検査は維持。

## fix-3（2026-09-22, TEST-ONLY / 新規ケースのフィルタと境界アサーション修正）

coordinatorの全Edge実行（57b4cfb）で新規実行取込ケースのみ失败: 取込元にサブシステム（基本管理）だけがあり対象表が未所属のため、Modelerのグループ絞り込み（既定=先頭のグループ）で表が隠れていた。実装・既定動作は変更せず、テスト側を修正:

- 取込後と再読込後の両方で、UIのプルダウン（「アプリケーションで絞り込む」）を「すべてのアプリケーション」へ明示的に切り替えてから表を選ぶ（既存の絞り込みUIを通る正直な経路。APIでのバイパスなし）。
- 同一ケースの境界アサーション修正: 移動後の配列 ['11','1','2'] でID=1は中間のため上下両方有効（誤って下無効と期待していた）、ID=11の上とID=2の下のみ無効。
- 1対11の完全一致ルックアップ、保存JSON/Order/未知SortKey/PK/原本メタデータ、pageerror検査は維持。

## 実行した確認

実行日時 2026-09-22（logs/exitファイルは `.scratch/worker-logs/` 配下。fix-1の結果は `fix1-*`）:

| 内容 | コマンド | 結果 |
| --- | --- | --- |
| 既存回帰のbaseline | `vp test run packages/storage/src/application.test.ts packages/legacy-import/src/import.test.ts --maxWorkers=1 --testTimeout=30000` | exit 0 / 22 passed（`baseline-tests.*`） |
| 変換の単体（fix-1後） | `vp test run packages/model/src/modeler-field-order.test.ts …` | exit 0 / 12 passed（`fix1-model-test3.*`, `fix1-model-afterfmt.*`） |
| 取込投影と既存回帰 | `vp test run packages/legacy-import/src/field-order.test.ts packages/legacy-import/src/import.test.ts …` | exit 0 / 18 passed（`import-test-1.*`） |
| 保存/適用（fix-1後） | `vp test run packages/storage/src/application-modeler-field-order.test.ts --maxWorkers=1 --testTimeout=30000` | exit 0 / 3 passed（`fix1-storage-test.*` は同時実行で6件） |
| focused全体（fix-1後） | 上記5ファイル一括実行 | exit 0 / 40 passed / 5 files（`fix1-tests.*`） |
| 型 | `tsc --noEmit` | exit 0（`fix1-tsc2.*`） |
| lint/format | `vp check` → 書式違反を`vp check --fix`で修正 | fix後 exit 0。既存warning 1件（`apps/web/src/ScriptLauncher.tsx` の未使用import、本slice変更外） |

途中失敗の記録は `model-test-1`（テスト側の添字ミス）、`storage-test-1..5`（テスト側の関数種別・監査件数・DECIMALの正規化値の期待ミス）、`fix1-model-test/test2`（テスト側の移動期待と元テーブル不変性の添字ミス）に残す。実装の仕様変更ではなくテスト期待の修正だった。初版コミット `1a572b1` のcoordinator検証（全体単体275/35件、Edge 2/3件、repro-order 2件）は `.scratch/coordinator-verification/`。

## 未実施（coordinatorへ引き継ぐ）

- **E2Eは未実行**（指示により本workerはブラウザ実行を担わない）。`tests/e2e/modeler-field-order.spec.ts` を `vp build` + `vp pack` + 4318のステージで `XTEA_BROWSER_CHANNEL` 指定の上、全Edge負荷と併せて実行して確認すること。待機は役割/状態/応答に対して書いてあり、sleep/force/retry/timeout緩和は使っていない。
- 全体の単体・Edge連続実行、`vp build`/`vp pack`、M08台帳・manifest.jsonのevidenceHashes・progress.jsonの更新（hash差は coordinator が記録）。

## 残る範囲（M08の残件として残す）

- 由来区分（NATIVE/INHERITED/DERIVABLE）の編集UI、共有ドメイン（M04）、PKの強制表示/更新不可の定義診断への共通反映（M09/M10）。
- 項目の複写・削除のUndo/Redo（G05.3の残り）、原本のドラッグ操作そのものの再現（本sliceは上下ボタンによる移動）。
- 取込投影は`applicationFromLegacy`（アプリ定義）のみ。`LegacyWorkspace`（原本を調べる）の一覧表示順は従来通り物理順。
- Modelerの図ノード内の項目表示は`table.fields`順に追従するが、ドラッグによる図上の並替は対象外。

## 記録欄

- 対象コミット: 本ドキュメント作成時点のHEADは後述の報告参照（coordinatorの統合前に `task/m08-field-order` へcommit）。
- 原版の入力・版・比較結果: `docs/inventory/modeler-field-order-reference.md`。
- 次の入口: E2Eのステージ実行と、M08残件（由来属性・ドメイン・PK規則）の個別化。

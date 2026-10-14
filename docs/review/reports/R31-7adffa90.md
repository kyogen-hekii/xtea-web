# R31 — batch 1013b4

- Reviewed SHA: `7adffa90681901abb6f3ad77032245e88c4b3fe2`; base `75fd161`.
- Integration commit: `0437fe9`; accepted code tip `7e246856f005f8827e47c2d7855519f1560431f8`.
- Worktree: `r31-1013b4`. Worker: `01a1378c-102f-72cd-8c98-ae6da7278561`; independent reviewer: `01a1379b-f93e-7557-ba2d-ed17c5eb4432`.
- Candidate gate: `.scratch/gate/7adffa906819.json` — PASS quick; 2426 passed | 1 skipped (2427); 30 passed.
- Integration gate: `.scratch/gate/7e246856f005.json` — PASS full; 2717 passed | 1 skipped (2718); 565 passed.

## Checklist
- 1 Number/Position — available controls complete, including REMOVE_ROW.
- 2 Disabled controls — UI and explicit DELETE slot enforcement complete.
- 3 Keyboard/focus — DELETE/numbering/removal confirmation and restoration covered.
- 4 Active scope — nested wait/reload and background shortcut guards covered.
- 5 Tests — storage/model/browser coverage integrated.
- 6 R22 completion — complete; report/output/help/native ADD_SELECTED dependencies remain blocked.

## Findings and disposition
RV-R31-04 found REMOVE_ROW incorrectly disabled as an external dependency. Fixed through existing shared staging/save path; ordinary/nested key/click, selected row, cancel/focus, slot restrictions and BD/AS veto regressions added. Round two closed the finding. Native immediate pre-confirmation validation remains a documented compatibility difference, not a missing control connection.

Status remains **partial**, compatibility **unverified**. 残る依存: XF290 R15–R16、XF390 R23–R24、R21 native ADD_SELECTED原典不足、Excel OUTPUT R32、許可済みローカル/相対help resolver S26/I07。R22見出しDELETE/BC前採番・REMOVE_ROW定義キー接続は統合済み。原版の確認前即時検査との差、キー操作/GUI/Mac比較は未検証。

## Independent report
## 結論

**対象範囲でblocking指摘なし — R31再レビュー**  
HEAD: `7adffa90681901abb6f3ad77032245e88c4b3fe2` / BASE: `75fd161`

### RV-R31-04：解消

記録変更だけでなく、実装接続を確認しました。

- `aggregateButtons`が最終slotのREMOVE_ROWを有効操作として公開。
- `AggregateEditor`がキー／新規行IDで対象行を保持し、F5/F6とクリックを同じ確認・削除ステージングへ接続。
- 取消時のopener復帰、削除後のundo／近隣行フォーカスを確認。
- 保存は既存の共通CHECK/save/DELETE経路を使用。別の書込エンジンは追加されていません。

新しいblocking指摘はありません。

## 確認した範囲

| 範囲 | 確認内容 |
|---|---|
| 原典 | `XF310.java:2161–2225,2265`の選択行・確認・削除キュー |
| UI／制限 | 最終Position alias、対象行、無効slot、確認中の背景キー抑止 |
| 保存／回帰 | forged返信のstep保持、detail BD／header BD-AS veto、DB・監査・版不変、単一行削除と別親の保存 |
| 既存機能 | DELETE slot検査、採番待機、reload、旧RV-R31-01–03の試験維持 |

コード・全差分・assertionと提出gateを読取確認しました。検証証拠は **`.scratch/gate/7adffa906819.json`（clean quick PASS）**。レビュー側の試験実行、編集、委任はありません。

## 未確認・残件

- nativeの即時pre-confirmation検査との差は明記されており、今回のcontrol接続判定を妨げません。完全互換を認定するものではありません。
- 配布版GUI／Mac比較、既存外部依存、統合tipのfull gateは別途必要です。
- blockingな記録・表現問題もありません。

## 再確認の条件

RV-R31-04の追加修正・再レビューは不要です。本判定は今回の実装範囲に限ります。

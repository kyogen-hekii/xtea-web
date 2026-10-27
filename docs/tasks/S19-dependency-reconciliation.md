# S19完了後の依存整理

更新日: 2026-10-27。対象: S19の完了範囲、依存元の残件、次回の作業選定。

## 完了範囲と残件の担当

S19はworkspace限定のC1–C6を実装済み。独立レビューとclean fresh fullの証拠は[統合記録](../review/reports/S19-8fdda229.md)、元の条件は[S19](S19.md)を参照する。原版互換性は未検証のまま。

| 範囲 | 現在の状態・担当 |
| --- | --- |
| project所有の論理パス、chooser、byte-preserving copy/rename/delete、独立した永続寿命、backup/restore | S19で実装済み。これを理由にS19を再選定しない |
| native BYTEA/BINARY/BLOBのfield value/oldValue、mutable identity、変換とsnapshot | S03の未実装adapter。共有bindingはS01/S05、定義の型・往復はI02、画面編集はR14/E07の担当条件へ接続する |
| native数値のboxing/provenance | U17の共有調査。S19では解消していない |
| byte-array/Base64/XML等の一般API | S28自身の未実装API。workspace bytesの実装を当該APIの完成に読み替えない |
| InputDialogのhost file/directory chooser、外部viewer/実行のgrant・host寿命 | S23/S26の条件と方針。workspace chooserはhost権限を付与しない |
| workbookのオブジェクト・保存/取消寿命、text stream/cursor/codec | S20/S21自身の実装。S19の未完了として保留しない |
| 一時ファイルhelper、出力/log保持・終了時cleanup | S10/I09自身の実装。S19の永続workspace領域と区別する |
| I07の登録済みproject資産 | implementedを維持。一般nativeファイル参照の未検証をS19の実装阻害にしない |

各行は担当範囲の整理であり、新しい完了宣言ではない。個別M1条件が他の台帳項目全体に実際に依存すると判断した場合は、orchestratorのM1追加ルールに従い、条件・理由とともに対象集合へ反映する。本修正では機能の追加・昇格やM1範囲の変更を行わない。

## 台帳・O01依存表・選定状態

- `capabilities.json`のS03/R14/O07/O01はS19で解消した範囲と未実装の担当条件を区別する。4項目ともpartialを維持する。
- `o01-evidence.json`の`S19-lifetimes`は既存の証拠を参照するための固定IDとして残す。現在のownerはS03で、native binary adapterの実装不足を指す。キーの接頭辞から担当や外部阻害を推測しない。
- S19行からS19自身とS26 host権限の依存を取り除く。S19のowner testsは所在情報として記録するが、未実行のO01ケースを成功扱いしない。`genericity: not-exercised`と`compatibility: unverified`を維持する。
- S20/S21/I09の個別API・寿命は各行のgapへ、S23/S26/R31のhost条件は既存`S26-host-path`へ整理する。未知の範囲を削除して完了扱いにはしない。
- 選定用dashboardではS03をpendingへ戻す。native field adapterはS03自身の実装不足であり、完了したS19を待つ外部阻害ではない。U17は別の未解決課題として残る。R14/O07等の未解決依存・製品判断は維持する。
- `.orchestration/run-plan.json`等の完了済みバッチ記録は採取時の履歴として保持する。現在の選定には最新台帳・依存表・dashboardを使う。

全体は60 implemented / 47 partial / 35 none、M1は48/78 implementedのまま。36受入条件やverified判定は変更しない。

## 本修正の影響範囲表

| 変更箇所 | 既存利用箇所・リスク | 検証 | ブラウザ検証の扱い |
| --- | --- | --- | --- |
| capability残件とO01 registry/rows | owner誤認、S19自己依存、registryとrowの対応、根拠なしのO01合格 | `packages/model/src/o01-evidence.test.ts`の既存5件、件数・status・依存の静的照合 | 実装・UI・fixtureは変更しないため対象外 |
| 選定用dashboard | 完了済みS19を再選定、S03の未実装を外部阻害と誤認、他セッションの更新を上書き | 既存JSONのhash一致を確認して反映し、4項目の残件とphaseを再読込 | 実行状態だけを更新し、バッチは起動しない |
| worker/reviewer指示と依頼票 | 任意の既存callerだけで直接影響の検証を省略、逆に全E2Eを毎回要求 | docs gate、独立レビューで3文書・skill・AGENTSの意味対応を確認 | focused/fullの実行コードと認可条件は変更しない |

検証JSONと独立レビュー結果は修正完了時のreview reportに記録する。この表のコマンド指定だけを実行成功の証拠とはしない。

## 次の担当へ渡す確認

1. S03のnative field adapterとU17の数値調査を、根拠のある別条件として扱う。実装可能なadapterを外部環境待ちにしない。
2. 下流のR14/O07を再評価するときは、必要な型・field object・変換・画面・復元経路を条件ごとに記録する。S19完了だけで未実装adapterを合格にしない。
3. workerのfocused選択は[gateの影響範囲表](../gate.md#focused-scope-and-existing-consumers)に従う。新機能だけでなく、変更画面の既存操作と共有部品の直接利用箇所を調べる。
4. reviewerはその対応表と実行証拠を照合する。広い全件回帰はintegration fullで新規実行する。

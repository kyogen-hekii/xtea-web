# Orchestrator作業表（2026-09-21）

統括: `openai-codex/gpt-6-astra / xhigh`。session `01a0c469-4211-72a2-a2fe-8152e93534b0`。開始23:41 JST頃。mainと全体台帳は統括のみが更新する。36条件・142項目を維持する。

## 開始確認

- HEAD `b1ff5c645f8f2bcd62eb997e1665add116224fc9`、main worktreeのみ。未コミット分は起動プロンプトとREADMEの案内のみで、`73c75b8`にそのまま保存。
- 既存実装session `01a0bebb-4918-748c-afca-688bd173565d`の最後のモデルは`zai/glm-5.3-flash`、thinking `max`。最終assistantは2026-09-20T17:32:08Zで終了。稼働piの旧対話プロセスは残るが、新しい実装書込み・worker worktreeは観測されない。旧セッションを再開しない。
- グローバル既定値は`zai/glm-5.3`で、旧実装モデルとは異なる。通常担当には`zai/glm-5.3-flash / max`を明示指定する。
- 稼働Web PID 31764、4317は変更しない。原本データや稼働`dist`を検証に使わない。
- ログ基点: `.scratch/orchestrator-20260921/`（main worktree内）。各workerは専用worktreeの`.scratch`へDB/成果物/試験ログを分離。4318のE2E実行枠は統括のみ。

## 作業表

| 担当・task | 段階 | 開始 JST | 最新の進展 | 次の行動 | 障害 |
| --- | --- | --- | --- | --- | --- |
| 統括 / RV-11・記録整合 | 完了 | 23:43 | `494a086`。11回の原文/呼出/返信の照合、台帳142項目・36条件・97issue/3456リンク検査成功 | worker監視・検証・レビュー準備 | なし |
| worker A / R17-keys | 終了・Solへ所有権移転 | 23:52:01 | `ebf8c9a` clean・終了0。原版10ケースのbinary/pinned一致、全単体262件、統括build/専用Edge3件成功。ただし数値型対応・空入力に未解決差を申告 | 旧sessionは再開しない | 未解決差は承認せず、独立レビューもまだ0回 |
| Sol / R17-keys | 終了・共通boxingの実装前提待ち | 02:13:04 | clean `21ab4a8`、専用単体15件/型/check/probe成功。空の数値入力と証拠の観測限界を是正し、Nashorn実呼出で0=Integer・0.0=Doubleを確認 | 共有XF000/RuleExecutionの値由来保持を別前提として扱う。旧差を承認して統合しない | 到達可能な0.0の誤フローが残る実装障害。独立レビュー0回 |
| worker B / E11-detail-call | 終了・Solへ所有権移転済み | 23:52:10 | checkpoint `1ee266e`でclean・終了0。以後の修正はSol | 旧sessionは再開しない | なし |
| Sol / E11-detail-call | 終了・main統合済み | 01:36:14 | `145ff93`でRV-03修正、専用Edge9件成功。既存試験の非同期待機をTEST-ONLY `9f2ed89`で修正。全Edge42件成功、clean・終了0 | `3152c0e`へ統合、配信せず次の独立単位へ | 初回の失敗と修正証拠を保持 |
| 統括 / E11統合 | 完了 | 03:01:02（ff） | 最新main上へ再squash、11 reviewed blobs一致、型/check/build/統合Edge42成功。単体261は製品/単体/config同一性を証明して再利用。通常commit3152c0eへmainをff-only | E11/G04はpartial/in_progressのまま。4317は変更しない | なし |
| reviewer / E11 第1〜4回 | 完了・対象範囲で指摘なし | 01:00:14 | 実4回。第3回でRV-01〜03解消、第4回はTEST-ONLY差分と解消判断維持を確認。各原文をsession最終応答とbyte一致確認 | 合格は配信/全体完了承認ではない | [報告](../review/reports/E11-71a45b0.md) |

## 後続の区切りと現在の枠（09:32更新）

E11統合後の最新main `01daaa82fece1803ec7e7d94d25237c9b84b4163`から新規branch/worktreeを作成した。通常モデルは前回と同じ **zai/glm-5.3-flash / max** を明示し、session内のmodel_change/thinking_level_changeでも一致を確認。両方の独立npm ciはexit0、Node24.19.0と`@xtea/model`の実体が各worktree自身へ解決することを確認した。

| task | 段階 | branch / worktree | session | supervisor PID / ログ |
| --- | --- | --- | --- | --- |
| M08-field-order | 終了・mainへd5692ffで統合済み。独立レビュー2回目で指摘なし | `task/m08-field-order` / `../xtea-web-m08-field-order` | `01a0c530-4168-73af-92b0-a966a2422a44` | 終了9596 / `m08-field-order/fix-5/` |
| R17-tabs | 終了・第2回独立レビュー指摘なし、27eb631でmainへ統合済み、未配信 | `task/r17-tabs` / `../xtea-web-r17-tabs` | 実装終了`01a0c58f-3175-75ad-8b58-1a723126e73b` | reviewer終了26392 / `reviews/r17-tabs-377d676-round2/` |
| M09-key-metadata | dc840の保存guard過剰拒否を再現、終了通常担当からSolへ同枠移管 | `task/m09-key-metadata` / `../xtea-web-m09-key-metadata` | `01a0c687-7dc5-73f0-a046-5a0ba08bcc1d` | 29436 / `m09-key-metadata/sol-handoff-1/` |
| U17-number-provenance | 研究のみd771c66でmainへ統合済み・独立1回指摘なし。製品は未解決 | `task/u17-number-provenance` / `../xtea-web-u17-number-provenance` | 実装終了`01a0c643-ea54-7160-93b8-66fb0442b46e` | reviewer終了28308 / `reviews/u17-9842fe3-round1/` |
| E09-script-syntax | 新規normal/max、Editorの無実行構文検査を限定実装中 | `task/e09-script-syntax` / `../xtea-web-e09-script-syntax` | `01a0c67c-bc09-733e-8bf3-c97e66dfffb1` | 26356 / `e09-script-syntax/` |

M08初回checkpointは`1a572b1dacf6793c043974bc52eaff92ad9bc6f5`、通常担当36関連単体。統括は同SHAで型/check・全275単体/35ファイル・scratch builds成功、専用Edge2/3成功を記録した（新規モデルの初期PKは`ID`なのに試験が`FIELD_1`を探した）。別に1000項目で4/5桁Orderが混在して辞書順を壊す問題、実際の`.xeaf`取込で未知SortKeyを上書きし本来のOrderを放置する問題を専用再現スクリプトで確認。いずれも統括triageで、独立レビューではない。失敗DOM/trace/screenshot/logを`e2e-failure-1`へ保存。初回writerの終了0/clean後、原sessionをbyte-identicalに`m08-field-order/fix-1/worker.jsonl`へコピーし、04:02:42・supervisor9360で同じ通常モデル/identityへ是正依頼した。旧session/outputは不変。

続くM08 `48a276c`は文書kindによる属性選択・統一桁幅を是正し、統括の全279単体/35file・専用Edge3/3が成功。TEST-ONLY `57b4cfb`のUI保存JSON追加では全Edge45/46（未所属表のgroupfilterのfixture不足）、`776d76c`で通常のfilter操作とmiddle/last境界期待を直し全Edge46/46が成功した。原失敗・paired再現と999/1000/2000の検証は保持。279単体は製品/単体/config同一性を証明した48aの再利用で、776で再実行したとはしない。

別Astra xhighは04:47:52–04:52:46に776の初回独立レビューを実行、**RV-01 P1（保存待機中の移動消失）/RV-02 P2（重複table IDの項目脱落/属性誤対応）**を指摘。コード読解/提出ログ確認でありreviewer自身の試験ではない。[原文・来歴・処置](../review/reports/M08-776d76c.md)。05:01:28、終了0/cleanのfix-3 sessionをbyte-identicalにfix-4へコピーして同通常identityへ是正依頼した。製品変更`b52d365`で統括の全282単体/35file・型/check/build成功、全Edge46/47（新fixtureのreload時に未設定の備品名を探した）。TEST-ONLY454でfixture名と実応答保留を整え、型/check/build・全Edge47/47成功。282はb52の再利用を同一性証明付きで区別した。第2回の独立Astraは05:35:31–05:42:46に454を確認し指摘なし・RV-01/02解消。原sessionを同一prefixで継続し、第1回原本を保持した。統合worktreeを最新main39990b4から独立npm ciで作成し454をsquash。12 reviewed blobs一致、型/check/build・新規全282単体/35file・全Edge47件成功。docs/統括検査器だけの後続差、全142/36と状態数不変、R18/E11履歴の値完全保持、実11+4+2レビューとsource照合、誤カウント/履歴欠損/誤HEADの6負例拒否を確認した。最終staged tree61aca000を通常commit `d5692ff0f3bac0a09c92f75272b359c796924060`とし、06:09:59までにmainへff-onlyで統合。配信しない。

R17-tabs通常担当は`dadc728ccaa265122020606203c7a0e28f4fd37e`で終了0/clean。統括の同SHA型/check・全275単体/33file・fresh buildsは成功、専用Edgeは2/3。失敗はHEADER20の期待に対しfixtureがCHILD_CODE未設定で00を返すことが疑われる（title更新が見えない、trace/DOM等はe2e-failure-1へ保存）。加えて、TabProbe.cancelWithExceptionのthrow注入後を実測rollback/closeとして扱う主張、定数pool参照を捨てたjavap比較からの「差はjavac更新版のみ」という未証明の断定、54ケース不一致でもexit0になる検査器を統括が指摘した。探索用javac/verifier/tsc等の`| head/tail; echo $?`は実終了を隠すため受入証拠に使わない。05:01:29、原典証拠と検査器の難所を**同じ枠のSol xhigh**へ移管した。旧通常session `01a0c530-514b-74da-ba73-fc45ded8a0eb`/supervisor16520は終了済み・再開しない。Solは新sessionで、キー入力の旧Sol sessionではない。

R17 Solは`0c5d4a2`で証拠の限界・不一致gate・完全symbolic javapを修正し終了0/clean。統括のnative-2はscratch出力隣の歴史JSON不足で実行前に失敗し保存、同一byteコピー後native-3は54一致で成功。型/check・全279単体/34file・fresh builds成功。全Edge44/45ではHEADER20のtitleは更新したがdeferred行memorizedが消えず、trace等をe2e-full-failure-2へ保存。05:47:36、終了済みSol原sessionのbyte-identicalコピーで継続し、backend page/queryとUI再検索の境界を調査する。`HeaderDetailRunner.tsx`内の共有DetailTableだけ必要最小限の追加所有を認め、通常runner再設計はしない。native成果物は0c5で固定する。

R17 Solのtrace解析ではHEADER20のreply自体に行が含まれ、後続headerQueryは無かった。fixtureに編集可能filterがなく、非先頭の初期空状態を再読取時もdeferredと誤認していた。`a5220dad3d7589f8b69203d63588276122cdf68b`はfixture helperを単体/Edgeで共有し、真にdeferredな定義へ訂正。製品/DetailTableは変更せず専用14/関連65・型/checkを確認、終了0/clean。新候補の全単体/Edgeはこれからで、0c5の44/45を成功扱いにしない。

a522の統括再検証は型/check・新規全279単体/34file・fresh builds成功。原版は0c5のnative-3を、probe/verifier不変と歴史24セクションの両側全値deep equalityを別に確認して再利用（a522のnative実行とはしない）。全Edge44/45では新規3件が成功した一方、既存promptの最終API GETがECONNRESET。原因を確定せず失敗を保存し、コード/試験を変えない単独診断1/1後、1回だけの全体確認で45/45成功。APIretry/force/sleep/timeout緩和は追加せず、未確定の原因も依頼に明記。初回独立Astraは実06:31:25–06:38:20、session `01a0c5e1-84f0-711f-a760-67b19806d262`、要修正で終了。行子復帰で選択タブが無効になると内部一覧が外部許可検査で例外終了するP2、最新returnMapから消えたキーを古いsnapshotが復活させるP2を指摘。[原文・来歴・処置](../review/reports/R17-tabs-a5220da.md)。起動時のlistener+明示stateChanged回数は別の未確認リスクとして保持。06:44:32に終了済みSol sessionをbyte-identicalにコピーして同identityへ製品是正を依頼し、原版追加比較も根拠ある範囲で許可。旧原本は保持する。

M09の新BASEは最新main `65113ad01c9d151530b638b2847fd43772b1362a`。独立npm ci/Node24.19.0/local workspace実体を確認後、06:37:51に明示zai/glm-5.3-flash maxで開始。キー自身のID・構成順/昇降順・未知metadataのimport/UI/save/reloadと既存参照の安全な保護を限定対象にし、全M09/G05.2/M10/DDLを一度に完了とはしない。所有はModeler/studio.css、ModelKeyの最小後方互換schemaと専用helper、legacy key投影、必要最小限store/専用試験/文書。R17はこのModeler schema領域を解放し、runtime/header/execution/probeファイルはM09へ渡さない。M08の既存assertionは新しい正当なmetadataの期待形だけ整合し、保持検査を削らない。07:00以降の読取intakeで、source projectionに必要な`packages/model/src/legacy.ts`の最小optional key/component origin schemaを追加割当。storeはmetadataだけで既存索引identityを変えず、原典XKのAscDesc=Dを反映する狭いkey-index境界までを明示許可した。一般DDL/移行/関係生成への拡大ではなく、旧キー/SK・PK/全値・監査・版/失敗rollback/成分整合の証拠を要求する。所有明細は`m09-key-metadata/allocation-2.md`、元のrequest/launch hashは不変。

R17 Solは終了0/cleanな`377d6760f55e2856ea08083ecd350c8c5ca9d88f`を提出。内部一覧の許可検査分離・最新returnMap採用に加え、実Swing adapter+明示stateChangedによる限定起動2回一覧を両版で測定し反映。execute/初期ループ自体と一覧本体は未計測。追加1件で55一致、旧54と歴史24セクションの両側全値不変を統括も別に確認。新規全287単体/34file・型/check/build・全Edge45/45成功、07:19:50終了。第2回独立Astraは実07:21:50–07:25:00、前session850731bytesを同一prefixとして継続、指摘なし/RV-01/02と限定起動懸念解消。ECONNRESETの原因不明は残す。未統合・未配信。

M09の10f4ed4は16ファイルの限定実装。統括の型/check・全299単体/38file・fresh builds成功、全Edge49/51は新fixtureのテーブル名locatorと項目ID/表示名混同で失敗（既存47件成功）。別のpureモデル反例で、known relation-used PKが新KeyEditorでは制限されるのに旧PK checkbox→新setPrimaryKeyFields経路で構成変更でき、同じkey ID/関係のままvalidateが空と確認。field-delete経路も制限を迂回するが、その例は空PKのため成功保存とは主張しない。完全失敗log/DOM/traceとreproを保持し、07:39:34に同normal sessionをbyte-identicalにコピー継続して是正依頼。初回workerのtail pipe/完全ログ欠如は探索証拠に限定し、過去worker報告の合格数を実exit確定済みとは扱わず、新候補は完全log/即時exitを要求した。独立レビューではない。

現在の実装writerはM09の新SolとE09通常担当の2名。U17担当は終了・研究成果物レビュー済み。R17 Sol/reviewer2、E11担当/reviewer4・M08担当/reviewer2・R17キー入力Solは終了確認済み。キー入力の[U17保留](r17-key-boxing-blocker.md)は実装前提不足として残し、旧sessionを再開しない。新タブ担当はキー候補をコピーせず、InitialReadCountの明示拒否も維持する。実装/検証/レビュー時間は各taskのstart/end/exitで分離。M08は実2回（第2回で対象内指摘なし）、R17-tabsは実2回（第2回で対象内指摘なし）、M09は実1回（要修正）。

R17-tabs統合候補: 最新main e103d80から`integrate/r17-tabs` / `../xtea-web-integration-r17-tabs`を独立npm ciで作成。承認377をsquashし12 reviewed blobs一致、tested tree5427ca9eで新規全308単体/37file・型/check/fresh builds・全Edge50/50成功（07:50:57終了）。M08/E11との組合せを実行した別証拠で、候補287/45の再利用ではない。native55はprobe/verifierのblob同一性を確認して377実行の証拠を使い、統合側Java再実行とはしない。M08直前latestを値完全保持してhistoryへ移し、R18/E11履歴も維持。記録整合・全19回のsource照合・9負例拒否を確認。final staged tree `b6731f051ce043500b893e02c3779ddb84820cfc`で12 reviewed blobs一致、後続差はdocs/統括検査器だけ。通常commit `27eb63137f065764276f1e9016b115be361ef996`を作り08:04:49までにmainへff-only統合した。配信・原本再監査なし。R17実装/レビューの共有runtime/probe所有権を解放し、新U17前提へ再割当てした。M08はd5692ff、R17-tabsは27eb631でmainへ統合済み。どちらも未配信。

M09通常担当は`255b491c7fc402ef7d0709eec7162cc76a9052c5`でclean/終了0。PK checkboxの既知関連ガードを共通化し、項目削除は原版S3858（関連有無を問わず自表キー構成中なら拒否）に合わせた。未解決の元key/component node対はLegacyImportError。2件のfixture誤りを修正し、保存中の実応答hold/ID等のassertを保持。旧head/tail型runの実終了不明を明記し、是正回は完全ログ/実exitを保存。統括の新規実行は同255b491で型/check/300単体38files/新規build/全Edge51/51（08:12:13まで、scratch4318、未配信）。旧10fの49/51とガード反例は保持。

固定BASE `65113ad` / HEAD `255b491`の第1回独立Astra xhighを08:15:39に開始、session `01a0c640-f5f0-7178-9a7d-549b12dd26ba`、supervisor15832。read/grep/find/lsのみ。16 blob/full・correction diff/原典UTF8派生+hash/全失敗とnative静的証拠の限界を渡した。実08:15:39–08:23:14、要修正で終了。保存APIの既知参照guard迂回、PK補完ID衝突、未知XK昇降値の非表示、混在SortKey幅、原典構成並替の不存在という誤記、旧PK一覧順の6指摘（5 P2/1 P3）。[原文・来歴・処置](../review/reports/M09-255b491.md)を保存した。非XK既存A/Dの原版toggleとmetadata-only索引/値/監査/行版の直接証拠も課題。08:46:11にfix-1元sessionをbyte-identicalにコピーし同normal/maxへ是正依頼（supervisor13596、fix-2）。統括是正依頼はレビュー回数に含めない。

R17-tabs統合後の共有runtime/probeを新task `U17-number-provenance`へ08:18:54に再割当て。新worktree `../xtea-web-u17-number-provenance`、branch `task/u17-number-provenance`、BASE `c570b0ab41bb25f6dd16c2475ffc7131ca6677a8`、独立npm ci/local workspace確認済み。難しい前提としてSol xhigh新session `01a0c643-ea54-7160-93b8-66fb0442b46e`、supervisor37436を起動した。正常なNashorn数値由来/変換/Map/DB境界の根拠と共通契約を先に固め、推測復元・数値変更・Java常用は不可。M09所有ファイル・main台帳・他worktreeは禁止。成立しなければ反例/契約案/残blockerをcheckpointし、U17を閉じない。旧key-input21ab4a8の製品コードは移植/再開せず、前提が別途レビュー統合されるまで保留。全体/build/browserは統括専有を継続。

U17新Solはclean/終了0の`94c5fe1d44dd7777a781fc6c2ae6062e51fc937e`を提出した。production変更は無し、Nashorn/HashMap/一時Derbyの110観測と39固定assertion、QuickJS/JSONの情報消失反例を新probe/検査器/文書へ固定した調査checkpoint。関数のreturn/parameter演算、mixed local/arrayで同じ数値のclassが変わり、literal tagging/host sidecarだけでは共有由来を生成できないと報告。U17未解決、次のwhole-script shadow compilerまたはJava-free providerは未実装の案。workerのnative/type/check等ログは保持、全体/build/Edge・独立レビューは未実行。

統括の静的intakeで、旧probeを「原版GUI計測」と呼ぶ誤記と、新検査器のcaseCount>=100/ID重複無検査（110観測の欠落を許す）を是正依頼。08:53:14、終了session1547414bytesを同一prefixで`fix-1`へ継続し同Solへ戻した。実Map/Nashorn/Derby、call相当forwarder、source再記述の列変換、既存の注入付き実Driver入口を区別し、固定110ID inventory/形/欠損重複検査と負例単体を追加する。39以外の71観測を固定assert済みと誇張しない。これは独立レビューではない。

08:56:23、main1366a36に対する追加のID別status map照合で、e103d80との全142機能/全36条件の各ID状態一致、M08旧latestの値完全保持、既存R18/E11履歴不変、R17 reviewed12 blobs一致を再確認した。元staged tree時点の新規実行とはしない。証拠`.scratch/orchestrator-20260921/records/r17-post-integration-map-proof.json`、SHA256 `4666e05d0f8fd1f4adb1d349cfa7cc4aab74574e9be37b6e0b07cd9e803aea9a`。

U17は`9842fe376bf460fa9fa0ffcbb05279121efded97`でclean/終了0。統括の新規native/type/check/全320単体38filesが成功（09:18:56まで）。全native object/110観測・Web反例の94/追跡結果とのstrict deep equality、製品/build/E2E設定不変を確認。新build/Edgeは実行せず、過去のR17の308/50を新HEADへ付け替えない。別Astra session `01a0c67f-b8e9-70cc-bf34-0f62f9af8598`は実09:24:13–09:28:00、研究成果物の範囲で指摘なし、実1回。[原文/来歴/範囲](../review/reports/U17-9842fe3.md)。調査成果物として最新main fc7a549へ7 reviewed blobs同一でsquashし、tested research tree b01a3351で新規native/type/check/全320単体38filesが成功（09:41:23まで）。全native object/110観測・原典/製品/旧key証拠hashの94/候補との一致、記録整合と12負例拒否、全progress/台帳の値完全保持を確認。後続はdocs/統括検査器のみのfinal tree d9482f30を通常commit `d771c662dbf62a8dadd6608a3cf4f12c0719304c`とし、09:50:16までにmainへff-only統合した。研究のみ・未配信、build/Edge再実行はなく過去結果も付け替えない。U17解決・製品実装・旧keyの承認とはしない。

U17 writerの終了0/clean確認後、09:20:57に新normal/maxでE09構文検査を開始。BASE `8d01aa399f3f529a5633933f0f6aa88c4a003045`、独立npm ci/local依存確認済み。既存QuickJS compileOnlyと非列挙columnNumberを使う成立性を統括が小さい診断で確認したが、日本語/emoji/CRLF等の位置対応と原版比較は新担当の検証対象。Editorのfunction/detail scriptの未保存textを実行せず検査・位置移動し、外部置換/遅延応答/保存中制御・DB/監査/採番の非実行を守る。名前モード/全IDE/全Nashorn方言は残件。ScriptEditor/DefinitionEditor/ApplicationStudioの狭い伝達、api/serverapp、新規syntax helper/試験/原版probeのみ。M09のModeler/schema/import/storeを除外し、runtime/ScriptMapは変更しない。

M09通常担当は`dc840cd56283e6e69f5d428887834176df68ff97`で終了0/cleanし6指摘の修正を報告したが、全体/build/browserは未実行。統括が同SHAの隔離ProjectStoreで、(1)参照SKの[A,B]→[B,A]という順序だけの変更、(2)既存の未解決参照へ欠けていたkeyを加える修復、がどちらもvalidate空なのに422となることを再現（revision/定義は不変）。`.scratch/coordinator-verification/repro-save-guard-overreach.*`のexit0はこの拒否反例の成立。原版の構成drag handler38625–38667には関係使用guardがなく、追加/除去制限を順序へ一律拡張できない（GUI実測ではない）。修復と既知の解決済みキーの保護も区別する。2回のguard是正後に残る原典/API境界として、09:32:42に通常担当を退役し同worktreeの新Solへ移管、旧writerと重複しない。第2回独立レビューではなく統括intake。元RV-01の構成置換/除去拒否・原子性等は弱めず、全6項目と追加証拠を新固定SHAで再検証する。

- M08はModeler、専用modeler-field-order helper/単体、model/index.ts、studio.css、必要最小限のlegacy modeler Order投影とstore保存/適用・専用試験、task/reference文書を所有。05:01、RV-01に必要なbusy/save伝達だけ`ApplicationStudio.tsx`を追加割当て。E11の外部置換/通常編集契約は保持し、無関係な非同期状態の再設計はしない。キー構成順や参照ID、未知/原本情報を保持する。
- R17-tabsはHeaderInvocation/common execution、header-controlsとexecution型、必要なXF300 tab-limit検査、ExecutionHeader/ScriptLauncher・共有表示の必要最小限、専用単体/E2E、DriverProbe/verifierを所有。05:01のintakeで`tools/verify-driver-tabs.ts`と専用検査器試験、`tests/fixtures/header-execution.ts`のnotesへのInitialListing=Tだけを明示追加割当て（他writerなし）。既存header-execution.spec.tsのassertionは保護する。20タブ/非選択タブの初期/選択/子復帰時点、既存取引/待機/再送を守る。studio.css、model/index.ts、importer/store、ApplicationStudioは変更しない。
- 正確な許可/禁止path・受入・原典・BASEは各`request.md`、モデル/時刻/PID/hashは`launch.json`。全単体とブラウザは**統括のみが直列実行**し、workerは専用/関連単体・型/checkを行う。4317/本番data/distは触らない。以下の旧割当は履歴であり、現在の所有権はこの節を優先する。

## 依存と変更所有権

- R17-keys（R17/R18、G02.1/G02.2/G02.4）: `packages/storage/src/application-runtime.ts`、`application-execution.ts`、必要なら`packages/model/src/execution.ts`、`apps/web/src/ScriptLauncher.tsx`および専用入力UI。専用単体/E2E・原版比較・task文書。キー入力契約以外の既存行呼出を再実装しない。
- E11-detail-call（E11、G04.1/G04.2）: `apps/web/src/DefinitionEditor.tsx`、専用Editorコンポーネント、モデルの編集補助と専用試験、専用E2E・task文書。既存`DetailFunction`/`ParmType`/`ParmAdditional`の契約を使い、実行基盤・共通実行型を変更しない。`studio.css`の専用クラス追加は担当の申告を確認し所有範囲に含めた（Aの変更と重ならない）。01:07、RV-01の外部import/load境界の伝達に限って`ApplicationStudio.tsx`もBへ割当て（Aとの重複なし）。
- E11の統合試験是正に限り`tests/e2e/header-execution.spec.ts`をSolへ追加割当て。R17は同名に見えるstorage単体`application-header-execution.test.ts`と専用header-key-input E2Eを所有し、この既存E2Eを変更しない。R17の共通入力変更はキー入力の契約に限定する。
- どちらも`progress.json`、`capabilities.json`、全体引継ぎ、レビュー報告、mainへ書かない。追加ファイルの必要性で所有権が重なる場合は止めて統括へ返す。
- 通常担当が根拠ある修正/検証を同原因で2回失敗、または原典解釈で停止したら、旧担当終了とcheckpointを確認して同じ枠をSol xhighへ移管する。

## 起動記録

両workerのBASEは`494a0866a40f28c5666ff310d81eed9defafe116`。worktreeはリポジトリの兄弟ディレクトリ。各`node_modules`は独立した`npm ci --ignore-scripts --no-audit --no-fund`で準備し、mainへ解決されるworkspaceリンクを共有しない。

| task | branch / worktree | session ID | 実pi PID / supervisor PID | ログ基点からの保存先 |
| --- | --- | --- | --- | --- |
| R17-keys | `task/r17-keys` / `../xtea-web-r17-keys` | `01a0c473-d804-7489-aadd-cc3cc3c17501` | 31012 / 31936 | `r17-keys/` |
| E11-detail-call | `task/e11-detail-call` / `../xtea-web-e11-detail-call` | `01a0c473-fad4-70ae-bcc2-1a83a923a6c2` | 8244 / 24248 | `e11-detail-call/` |

01:36時点のE11実装所有者はSol xhigh。`sol-handoff-1/`、session `01a0c4d3-486d-74d7-ba54-653d26618273`、supervisor PID 32256、01:36:14開始、checkpoint `1ee266ee0638f4aead99b02486366da9f555b279`。旧glm担当の書込みは終了済みで、以後再開しない。当時の最大2並列はA＋Solの2枠を維持した。局所状態＋echo signature、続くexternalRevisionで置換境界の同種の不足が残ったため、3度目の局所的対応を同じ担当で繰り返さず交代した。

02:13:04、R17も旧担当の終了0・clean `ebf8c9a70d4bbf5b478788c58c99313e39dc02e2`確認後、原典解釈/型対応の行詰まりを別Solへ移管した。session `01a0c4f5-027a-77f6-a786-e9e1d6d7eb04`、supervisor30900、`r17-keys/sol-handoff-1/`。JVM不在の誤認は解消し実probe10件を得たが、JSON数値の型対応を未解決のまま承認せず、実際のスクリプト/呼出元による対応、空の数値入力、実測とsource推論の区別を修正対象にした。旧glm sessionは再開しない。

E11 Solは`145ff93`でRV-03修正後いったん終了。統合側の全E2Eは41/42、無変更の単独確認も失敗したが、保存DOMでは非同期選択が成立していた。02:07:56に同じSol sessionを`sol-followup-1/`の依頼で再開し、TEST-ONLY `9f2ed89efc76ce7c99d6c21b6c418b24559300b4`で終了0・clean。統括は正確なHEADでbuildと全Edge42/42（1.7分）を確認した。製品コードはレビュー済み145ff93と同一。第4回の別Astraは02:19:13〜02:24:12に検証コード差分を確認し指摘なし。Sol初回修正・第3回レビュー・統合失敗・追加修正・第4回レビューの原本は各別フォルダへ保持した。

初回統合worktree `../xtea-web-integration-e11`ではmain4e14b17上へ145ff93を未commitでsquashした。10変更ファイルのblob一致、型/check/単体261/build/各台帳検査は成功したが、全Edge失敗のため取り込まなかった。この**統括所有の未commit squashだけ**をpatchへ保存して撤回し、最新main79a414dへff後、最終承認9f2ed89を再squashした。原文/出典、`.scratch`の旧失敗は保持。11変更ファイルのreviewed HEAD/index blob一致、型/check/buildと再統合側の全Edge42/42（1.7分）を確認した。製品/単体/configは145ff93と同一で、初回統合の単体261件を再利用し、9f2ed89で再実行したとはしない。[検証証拠](../inventory/e11-detail-call-verification.json)。記録整合・142項目/36条件・歴史R18データのJSON完全一致を確認し、03:00:34に通常commit `3152c0e9c0c43b3406fe63ebcd76ec7235aef961`、03:01:02にmainへff-onlyで取り込んだ。旧R18の11回はhistoryから、今回E11の4回はlatestから別に検査する。検査器の誤カウント/履歴消失3負例も拒否した。配信しない。

各保存先の`request.md`は受入条件/原典/変更所有権、`launch.json`はBASE・モデル・worktree・PID、`worker.jsonl`は明示セッション、`stdout.log`/`stderr.log`は受信時からの全文。`start.txt`/`end.txt`/`exit-code.txt`で時刻・実終了コードを記録する。終了コード0は実装/レビュー合格を意味しない。最初のlauncher作成はGit Bashの既定パス不在で失敗（pi呼出前）、実インストールパスを確認して起動した。Git Bashログイン初期化の既存`/etc`ファイル警告はlauncherログに保存、workerのstderrとは分離。

E11初回は00:32終了。`83df5e1`＋`1a156b837dd5d64a8d39f42a44858073610c74de`（BASE `494a086`）。実装/自己検証約40分。統括のbuild・専用E2Eは約1分、3件ともdatalist付き入力のrole不一致で失敗。原ログ/画面/traceは同worktreeの`.scratch/coordinator-verification/e2e.log`および`e2e-failure-1/`に保存。加えて一時編集中の空IDを直ちにNONE保存値へ正規化するため、NONE/行返信から呼出への遷移が戻される疑いを固定コードから特定し、実UIの回帰を依頼。合格扱いにせず、独立レビューは未呼出。初回担当の実終了を確認後、同session/同worktreeを再開（supervisor PID 26236）。続きの依頼/起動/出力は`e11-detail-call/fix-1/`、session原本は既存`worker.jsonl`への追記。根拠ある修正の第1回であり、同原因の失敗2回とはまだ数えない。

E11初回修正は`71a45b0191870ded85414654f18f670f666efff5`、00:53終了（修正/自己検証約15分、全単体260件）。統括が同じSHAでbuildと専用Edge E2E5件（16秒）を確認。`e2e-2.log`へ第2回の結果を分離保存し、初回失敗は保持した。独立レビュー第1回は01:00:14開始、session `01a0c4b2-509a-7686-bb5e-200201ef4bd1`、supervisor PID 5256、`reviews/e11-71a45b0-round1/`に依頼・diff・原典変換/hash・起動記録・stdout/stderr・専用sessionを保存。01:04:46に要修正で終了。原文と出典は`docs/review/reports/E11-71a45b0-report-1.md`/`E11-71a45b0-provenance.json`、処置は[集約](../review/reports/E11-71a45b0.md)。実装担当を01:07に再開（supervisor PID 37656、`e11-detail-call/fix-2/`）。

R17初回は`97a8af6697985fe4e140fda0f461d273347b5be9`、00:52終了（調査/実装/自己検証約60分、全単体260件）。統括buildは成功、専用Edge E2E2件は訂正/復元の操作後、複数のddに対する単一要素assertionで失敗。`.scratch/coordinator-verification/e2e.log`/`e2e-failure-1/`へ保存。workerの「JVM不在」はPATH確認に基づく誤認で、統括はXTeaLab/runtime/binのJava・javac 1.8.0_504を実行確認した。原版比較の不足をその理由で閉じず、同sessionで00:54再開（supervisor PID 6264）。依頼/起動/出力は`r17-keys/fix-1/`。既存probe/verifierの所有権はAのみ。キーnull/0/文字列0の型別の意味を実測し、推測だけの互換宣言を避ける。

時間は実装と自己試験が交互のため上記では区間合計。自己試験の実コマンド時間は各workerログ、統括の検証はstart/endと試験Duration、レビューは専用start/endに分離。候補固定を待つ間は統括が監視・証拠整備・失敗triageを実施した。これら初期段階では製品コードをmainへ入れず、上記の全ゲートを満たしたE11だけを3152c0eで統合した。R17は未統合。

記録整合: 整理・実装約5分、整合検証1分未満、独立レビュー0分、待機0分。workerの実装/検証/レビュー/待機時間と固定HEAD・統合SHAは終了時に追記する。レビュー対象worktreeは終了まで固定し、合格後は専用統合worktreeでsquash→検証→通常コミット→mainへff-onlyする。

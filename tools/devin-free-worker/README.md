# Devin Free Worker

既存の Devin Teams Free セッションを探して作業を1件送る、外部エージェント用の CLI。Windows で Node.js 24.19.0 と Devin CLI 3000.14.30821 を使用。Node.js の組み込みモジュールだけで動作する。認証は公式 CLI の `devin auth login` を使う。別の場所に CLI をインストールした場合は `DEVIN_FREE_EXECUTABLE` にその実行ファイルのパスを指定できる。

## PowerShell から使う

最短の入口は同梱の Windows 用ランチャー。通常の PowerShell と、Windows 標準環境変数や PATH が省略されたこの端末のエージェント用シェルの両方で利用できる。

```powershell
# X-TEA Web のリポジトリ直下で実行
$dw = '.\tools\devin-free-worker\devin-free.ps1'
& $dw list
& $dw run review-001 --file .\task.txt --resume-free
```

Node が PATH にある環境では、次のように直接実行できる。

```powershell
$worker = '.\tools\devin-free-worker\devin-free.mjs'
node $worker list
```

一覧は現在の組織で自分が作成した Free セッションだけを返す。`ready` は起動中の割り当て候補、`readyWithResume` はスリープからの再開を許した場合の候補を表す。いずれも照会時点の値。

調査依頼を UTF-8 の `task.txt` に書いて実行する。プロジェクトを調査させる場合は本文にリポジトリ、対象リビジョン、必要な成果物を明記する。作業 ID はオーケストレーターが依頼ごとに与え、リトライ時には同じ値を使う。

```powershell
node $worker run review-001 --file .\task.txt --resume-free
node $worker result review-001
```

`run` は候補を1件選び、応答を待って JSON を返す。`--resume-free` を省略するとスリープ中のセッションは起こさない。枠がない場合、依頼はキューに残る。特定の会話だけを使いたい場合は `run` または `enqueue` に `--session devin-...` を付ける。この指定はキューに保存される。

```powershell
node $worker enqueue review-002 --file .\next-task.txt
node $worker next --resume-free --timeout-minutes 30
```

`next` はキューから割り当て可能な1件を処理する。外部エージェントからは UTF-8 の標準入力でも本文を渡せる。定期実行に組み込むなら、同じマシン・OSユーザーのスケジューラーから `next` を呼ぶ。導入時にスケジュールや Devin Bot は作成しない。

## 判定と費用の境界

- 公式の `devin acp --cloud` に接続し、カーソルをたどって一覧を取得する。履歴の文面やモデル名で Free を推定せず、一覧の `devinVersionOverride` と、対象を開いた際の `devin_version` がともに `devin-free-for-teams` の場合だけ送る。新規作成、モデル変更、有料候補の選択を行う処理はない。
- 所有者・組織・アーカイブ・書き込み可否・入力禁止・承認待ち・実行状態を検査する。スリープは無操作による中断で再開期限内のものだけが対象。起動中の入力待ちセッションには別件の会話が残っていることもあるので、用途を分ける場合は専用の既存セッションを指定する。
- セッションを開く前に対象を予約し、送信直前に一覧を再取得する。対象メンバーの稼働中セッション（モード不明や有料も保守的に含む）とローカル予約の ID の和集合を数え、割り当て後に2件を超える場合は送らない。別プロセスの同時実行には SQLite のトランザクションを使う。
- 公式の請求枠予約 API や請求明細を使う方式ではない。別端末や Web からの同時操作とサーバー側の状態変更を、照会と送信の間で原子的に排除する保証はない。スリープからの自動再開を許す運用ではこの点を考慮する。子セッションや有料サービスを開始しない指示を本文に付けるが、これはリモート環境の権限制限ではない。
- 追加の OK メッセージは使わない。送信後は履歴を読み直し、その依頼のマーカー以降の回答を取得する。ローカルファイル操作や権限要求を ACP クライアント経由で自動承認しない。

## 結果・復旧

各コマンドは標準出力に JSON を返す。`done` の `answer` に報告が入る。`empty` は処理待ちなし。`run/next` の終了コード 2 は `queued`、3 は送信後の結果が不確かな `uncertain`、1 は引数・接続等のエラー。別プロセスが同じ依頼を実行中なら、その `loading` または `sent` を返すので、終了コードだけで完了を判断しない。

```powershell
node $worker result review-001
node $worker recover review-001
```

`result` はローカル記録を読む。`recover` は対象が起動済みで落ち着いている場合のみ、該当する応答を再取得する。元のターンの正常終了を記録できなかった場合は、履歴が取れても `uncertain` のまま返す。

プロセスが落ちた場合や送信後に通信が切れた場合は、同じ依頼の自動再送を行わず、予約を保持する。タイムアウトはローカルの待機期限で、クラウド作業は続き得る。対象の実行結果を照合し、もう予約が不要なときだけ `node $worker release review-001` を使う。依頼 ID の履歴は残り、同じ ID を再投入しても作業を繰り返さない。

記録は Windows では `%LOCALAPPDATA%\devin-free-worker\jobs.sqlite`、そのほかの環境では `$XDG_STATE_HOME/devin-free-worker`（既定 `~/.local/state/devin-free-worker`）に保存する。依頼本文と回答を含む。CLI の認証情報は記録しない。同じ SQLite ファイルを共有するプロセス間で重複と並列数を制御する。

## テスト

このディレクトリで `node --test` を実行する。テスト用の ACP サーバーを子プロセスにして一覧取得から結果回収までを確認する。実セッションへの送信は行わない。

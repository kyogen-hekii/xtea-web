import { useState } from 'react';
import type { ActivityOutcome, OperationalHistory, OperationalPolicy } from '@xtea/model';
import { trackedFetch } from './activity';
import { errorMessage } from './api';
import { Notice } from './components';

const outcomes: Record<ActivityOutcome, string> = {
  running: '開始（終了は別記録）',
  completed: '完了',
  cancelled: '取消',
  rejected: '拒否',
  failed: '例外',
  unsupported: '未対応',
};
const settings = [
  { key: 'logDays', label: '履歴の保持日数', min: 1, max: 365 },
  { key: 'segmentKiB', label: 'ログ分割サイズ (KiB)', min: 8, max: 1024 },
  { key: 'outputSeconds', label: '完了した出力の保持秒数', min: 10, max: 600 },
] as const;

export function ProjectOperations({ id }: { id: string }) {
  const path = '/api/projects/' + encodeURIComponent(id) + '/operation-history';
  const [history, setHistory] = useState<OperationalHistory>();
  const [policy, setPolicy] = useState<OperationalPolicy>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  async function load(before?: string) {
    setBusy(true);
    setError('');
    try {
      const response = await trackedFetch(
        path + (before ? '?before=' + encodeURIComponent(before) : ''),
      );
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? '履歴を取得できませんでした。');
      const next = result as OperationalHistory;
      setHistory(next);
      setPolicy(next.policy);
    } catch (error) {
      setError(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }
  async function save() {
    if (!policy) return;
    setBusy(true);
    setMessage('');
    setError('');
    try {
      const response = await trackedFetch(path + '/retention', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(policy),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? '保持設定を保存できませんでした。');
      setPolicy(result.policy);
      setMessage('保持設定を保存しました。');
    } catch (error) {
      setError(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section aria-label="実行履歴と保持設定">
      <h2>実行履歴と保持設定</h2>
      {error && <Notice>{error}</Notice>}
      <button
        type="button"
        className="button secondary"
        disabled={busy}
        onClick={() => void load()}
      >
        {history ? '最新の実行履歴を表示' : '実行履歴を表示'}
      </button>
      {history && (
        <>
          <p>プロジェクト: {id}</p>
          {!history.entries.length && <p>このページに実行履歴はありません。</p>}
          <ul>
            {history.entries.map(({ segment, record }) => (
              <li key={segment}>
                <details>
                  <summary>
                    {record.functionId} — {outcomes[record.outcome]} —{' '}
                    {record.endedAt ?? record.startedAt}
                  </summary>
                  <dl>
                    <dt>実行者</dt>
                    <dd>{record.actor}</dd>
                    <dt>セッション</dt>
                    <dd>{record.sessionId}</dd>
                    <dt>実行 ID</dt>
                    <dd>{record.executionId}</dd>
                    <dt>機能 / 定義 / 実行版</dt>
                    <dd>
                      {record.functionId} / {record.documentId} / {record.revision}
                    </dd>
                    <dt>呼出 / 親呼出 ID</dt>
                    <dd>
                      {record.frameId ?? '—'} / {record.parentFrameId ?? '—'}
                    </dd>
                    <dt>開始 / 終了</dt>
                    <dd>
                      {record.startedAt} / {record.endedAt ?? '—'}
                    </dd>
                    <dt>結果コード / 確定回数</dt>
                    <dd>
                      {record.returnCode ?? '—'} / {record.commits ?? '—'}
                    </dd>
                  </dl>
                  {record.error && <p>{record.error}</p>}
                  {record.lines && (
                    <ol start={1}>
                      {record.lines.map((line, index) => (
                        <li key={index}>
                          {line.kind === 'status' ? '状態' : '処理'}: {line.text}
                        </li>
                      ))}
                    </ol>
                  )}
                  {!!record.omitted && <p>{record.omitted} 行省略</p>}
                </details>
              </li>
            ))}
          </ul>
          {history.next && (
            <button
              type="button"
              className="button secondary"
              disabled={busy}
              onClick={() => void load(history.next)}
            >
              過去の実行履歴
            </button>
          )}
        </>
      )}
      {policy && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <h3>保持設定</h3>
          <p>
            完了済みのダウンロードだけに出力の期限を適用します。ログの期限は起動・終了時に確認します。
            旧定義の OutputFolder、LogFileFolder、LoggingSize
            はこの保存先・分割設定には使用しません。
          </p>
          {settings.map(({ key, label, min, max }) => (
            <label key={key}>
              {label}{' '}
              <input
                type="number"
                min={min}
                max={max}
                step={1}
                required
                disabled={busy}
                value={policy[key] || ''}
                onChange={(event) => setPolicy({ ...policy, [key]: Number(event.target.value) })}
              />
            </label>
          ))}
          <button className="button secondary" disabled={busy}>
            保持設定を保存
          </button>
          {message && <p role="status">{message}</p>}
        </form>
      )}
    </section>
  );
}

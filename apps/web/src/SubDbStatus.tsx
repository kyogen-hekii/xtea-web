import { useEffect, useState } from 'react';
import { api, errorMessage, readResponse } from './api';
import { LiveStatus } from './components';

type Entry = {
  document: string;
  id: string;
  status: 'bound' | 'missing' | 'unsupported' | 'postgresql' | 'postgresql-unconfigured';
  file?: string;
  size?: number;
};

/** Local administration changes bindings; the browser only displays their state. */
export function SubDbStatus({ id }: { id: string }) {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [refresh, setRefresh] = useState(0);
  const [recoveryPending, setRecoveryPending] = useState(false);
  const [recovering, setRecovering] = useState(false);
  async function recover() {
    setRecovering(true);
    setError('');
    try {
      await readResponse(await api.api.projects[':id'].subdb.recover.$post({ param: { id } }));
      setRefresh((value) => value + 1);
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setRecovering(false);
    }
  }
  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    void api.api.projects[':id'].subdb
      .$get({ param: { id } })
      .then(readResponse)
      .then((data) => {
        if (active) {
          setEntries(data.entries);
          setRecoveryPending(!!data.recoveryPending);
          setLoading(false);
        }
      })
      .catch((failure) => {
        if (active) {
          setError(errorMessage(failure));
          setLoading(false);
        }
      });
    return () => {
      active = false;
    };
  }, [id, refresh]);
  return (
    <details className="project-assets">
      <summary>サブDB接続状態</summary>
      <p>
        SQLiteの割当は読取専用です。PostgreSQLはサーバー割当を使用し、定義に記載された接続先や認証情報は使用しません。その他のJDBC方言は未対応です。
      </p>
      <p>
        サーバーと同じデータ保存先で <code>npm run subdb -- list {id}</code>{' '}
        を実行して確認できます。 割当は{' '}
        <code>npm run subdb -- bind {id} SUBDB SQLiteファイル --document SYSTEM</code>、 解除は{' '}
        <code>npm run subdb -- unbind {id} SUBDB --document SYSTEM</code> です。 SYSTEM
        は下記のシステムIDです（IDが一意なら省略可）。解除・再割当後も旧スナップショットは復旧用に保存されます。
      </p>
      <button
        type="button"
        aria-disabled={loading || undefined}
        onClick={() => {
          if (!loading) setRefresh((value) => value + 1);
        }}
      >
        サブDB状態を再読込
      </button>
      {error && <p role="alert">{error}</p>}
      <LiveStatus
        message={
          loading
            ? '接続状態を確認中です。'
            : error
              ? ''
              : entries.length
                ? `サブDBの状態: ${entries.length} 件を表示しています。`
                : 'サブDBの定義はありません。'
        }
      />
      <ul aria-label="サブDB状態一覧" aria-busy={loading}>
        {!loading &&
          !error &&
          entries.map((entry, index) => (
            <li key={`${entry.document}:${entry.id}:${index}`}>
              {entry.document} / {entry.id}:{' '}
              {entry.status === 'bound'
                ? `割当済み ${entry.file} (${entry.size} bytes)`
                : entry.status === 'unsupported'
                  ? '未対応の接続設定'
                  : entry.status === 'postgresql'
                    ? 'PostgreSQL サーバー割当済み（疎通未確認）'
                    : entry.status === 'postgresql-unconfigured'
                      ? 'PostgreSQL サーバー未割当または設定不正'
                      : 'ファイル未割当または欠損'}
            </li>
          ))}
      </ul>
      {recoveryPending && (
        <div>
          <p role="alert">未解決の外部DB取引があります。</p>
          <button type="button" disabled={recovering} onClick={() => void recover()}>
            外部DB取引を復旧
          </button>
        </div>
      )}
    </details>
  );
}

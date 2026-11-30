import { useState } from 'react';
import { trackedFetch } from './activity';
import { errorMessage, readResponse } from './api';
import { LiveStatus } from './components';

export function ModelerManual({
  projectId,
  documentId,
  revision,
  disabled,
}: {
  projectId: string;
  documentId: string;
  revision: number;
  disabled: boolean;
}) {
  const [result, setResult] = useState<{ href: string; path: string; revision: number }>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [catalog, setCatalog] = useState<{
    revision: number;
    editions: { digest: string; path: string }[];
  }>();
  const [revoke, setRevoke] = useState('');
  const [historical, setHistorical] = useState('');
  const endpoint = `/api/projects/${encodeURIComponent(projectId)}/modeler/manual`;
  async function list(digest?: string) {
    if (pending) return;
    setPending(true);
    setError('');
    try {
      setCatalog(
        await readResponse(
          digest
            ? await trackedFetch(`${endpoint}/${digest}`, {
                method: 'DELETE',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ revision: catalog?.revision }),
              })
            : await trackedFetch(endpoint),
        ),
      );
      setRevoke('');
      if (digest && result?.href.endsWith('/' + digest)) setResult(undefined);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setPending(false);
    }
  }
  async function publish(previous?: number) {
    if (pending || disabled) return;
    setPending(true);
    setResult(undefined);
    setCatalog(undefined);
    setRevoke('');
    setError('');
    try {
      setResult(
        await readResponse(
          await trackedFetch(previous === undefined ? endpoint : `${endpoint}/rebuild`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(
              previous === undefined
                ? { documentId, revision }
                : { documentId, revision: previous, expected: revision },
            ),
          }),
        ),
      );
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setPending(false);
    }
  }
  return (
    <div>
      <button
        className="button secondary"
        type="button"
        disabled={disabled}
        aria-disabled={pending || undefined}
        title="現在の保存版を作業領域に公開"
        onClick={() => void publish()}
      >
        業務マニュアルを公開
      </button>{' '}
      {result && (
        <>
          <a href={result.href} target="_blank" rel="noopener noreferrer" title={result.path}>
            公開したマニュアルを開く
          </a>{' '}
          <a href={`${result.href}?download=1`} title="外部の静的サイトにも配置できます">
            マニュアルHTMLを保存
          </a>
        </>
      )}
      <LiveStatus
        message={
          pending
            ? 'マニュアルを公開しています…'
            : result
              ? `設計の保存版 ${result.revision} のマニュアルを公開しました（別タブで開きます）。`
              : ''
        }
      />
      <details>
        <summary>以前の設計版からマニュアルを再生成</summary>
        <p>添付画像を使わない設計版です。添付Webページが必要な版は再生成できません。</p>
        <label>
          以前の保存版番号{' '}
          <input
            type="number"
            min={1}
            max={Math.max(1, revision - 1)}
            value={historical}
            onChange={(event) => setHistorical(event.target.value)}
          />
        </label>{' '}
        <button
          type="button"
          className="button secondary"
          disabled={
            disabled ||
            pending ||
            !Number.isSafeInteger(Number(historical)) ||
            Number(historical) < 1 ||
            Number(historical) >= revision
          }
          onClick={() => void publish(Number(historical))}
        >
          以前の設計版を再生成・公開
        </button>
      </details>
      <details>
        <summary>公開済みマニュアル</summary>
        <button
          type="button"
          className="button secondary"
          disabled={pending}
          onClick={() => void list()}
        >
          公開一覧を取得
        </button>
        {catalog &&
          (!catalog.editions.length ? (
            <p>公開済みの版はありません。</p>
          ) : (
            <ul>
              {catalog.editions.map(({ digest, path }) => (
                <li key={digest}>
                  <a
                    href={`${endpoint}/${digest}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    title={path}
                  >
                    公開版 {digest.slice(0, 12)} を開く
                  </a>{' '}
                  <button
                    type="button"
                    className="button secondary small"
                    disabled={pending}
                    onClick={() => setRevoke(revoke === digest ? '' : digest)}
                  >
                    公開取消
                  </button>{' '}
                  {revoke === digest && (
                    <button
                      type="button"
                      className="button secondary small"
                      disabled={pending}
                      onClick={() => void list(digest)}
                    >
                      この版の公開を取り消す
                    </button>
                  )}
                </li>
              ))}
            </ul>
          ))}
      </details>
      {error && <small role="alert">{error}</small>}
    </div>
  );
}

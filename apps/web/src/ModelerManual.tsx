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
  const [result, setResult] = useState<{ href: string; path: string }>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  async function publish() {
    if (pending || disabled) return;
    setPending(true);
    setResult(undefined);
    setError('');
    try {
      setResult(
        await readResponse(
          await trackedFetch(`/api/projects/${encodeURIComponent(projectId)}/modeler/manual`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ documentId, revision }),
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
              ? 'マニュアルを公開しました（別タブで開きます）。'
              : ''
        }
      />
      {error && <small role="alert">{error}</small>}
    </div>
  );
}

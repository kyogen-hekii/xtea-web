import { useState } from 'react';
import type { AssetResolution } from '@xtea/model';
import { errorMessage, readResponse } from './api';
import { trackedFetch } from './activity';

/** Same owner-only resolver/download pair used by project assets and menu help.
 * Query only on demand; a model may contain thousands of document references. */
export function ModelerResourceLink({
  projectId,
  reference,
  label = reference,
}: {
  projectId: string;
  reference: string;
  label?: string;
}) {
  const [state, setState] = useState<{ path?: string; error?: string }>({});
  const [pending, setPending] = useState(false);
  const base = `/api/projects/${encodeURIComponent(projectId)}/assets`;
  async function resolve() {
    setPending(true);
    setState({});
    try {
      const result: AssetResolution = await readResponse(
        await trackedFetch(`${base}/resolve?reference=${encodeURIComponent(reference)}`),
      );
      setState(result.status === 'resolved' ? { path: result.path } : { error: result.reason });
    } catch (error) {
      setState({ error: errorMessage(error) });
    } finally {
      setPending(false);
    }
  }
  return (
    <span>
      <button
        type="button"
        className="text-button"
        disabled={pending}
        onClick={() => void resolve()}
      >
        資料を確認: {label}
      </button>{' '}
      {state.path && (
        <a href={`${base}/download?path=${encodeURIComponent(state.path)}`}>資料を取得: {label}</a>
      )}
      {state.error && <small role="status">{state.error}</small>}
    </span>
  );
}

import { useState } from 'react';
import { hc } from 'hono/client';
import type { xf000ServiceRoutes } from '../../server/src/xf000-service';
import { trackedFetch } from './activity';
import { errorMessage, readResponse } from './api';
import { Notice } from './components';

const route = hc<ReturnType<typeof xf000ServiceRoutes>>('/', { fetch: trackedFetch }).api.projects[
  ':id'
]['xf000-service'];
type Policy = {
  revision: number;
  appliedRevision: number;
  functions: string[];
  available: { id: string; name: string }[];
};

export function Xf000ServiceSettings({ id }: { id: string }) {
  const [state, setState] = useState<Policy>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  async function load(save: boolean) {
    setBusy(true);
    setError('');
    setSaved(false);
    try {
      setState(
        await (
          save && state
            ? route.$put({
                param: { id },
                json: {
                  revision: state.revision,
                  appliedRevision: state.appliedRevision,
                  functions: state.functions,
                },
              })
            : route.$get({ param: { id } })
        ).then(readResponse),
      );
      setSaved(save);
    } catch (error) {
      setError(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <details
      className="host-access-panel"
      onToggle={(event) => {
        if (event.currentTarget.open && !state && !busy) void load(false);
      }}
    >
      <summary>XF000 Webサービス公開（所有者のみ）</summary>
      <p>既定は非公開です。実行定義の変更・サーバーの再起動後は再設定してください。</p>
      <p>所有者として認証したクライアントのみ呼び出せます。対話・外部アクセスは使用できません。</p>
      <p>
        POST <code>{`/api/projects/${id}/xf000-service`}</code> · JSON{' '}
        <code>{'{"FUNCTION":"機能ID","arguments":{"キー":"値"}}'}</code>
      </p>
      {error && <Notice>{error}</Notice>}
      {state && (
        <fieldset disabled={busy}>
          <legend>公開する非対話XF000</legend>
          {state.available.length === 0 && <p>公開できる機能がありません。</p>}
          {state.available.map((fn) => (
            <label key={fn.id} style={{ display: 'block' }}>
              <input
                type="checkbox"
                checked={state.functions.includes(fn.id)}
                onChange={(event) => {
                  setState({
                    ...state,
                    functions: event.target.checked
                      ? [...state.functions, fn.id]
                      : state.functions.filter((id) => id !== fn.id),
                  });
                  setSaved(false);
                }}
              />{' '}
              {fn.name} ({fn.id})
            </label>
          ))}
          <button type="button" onClick={() => void load(true)}>
            Webサービス公開設定を保存
          </button>
        </fieldset>
      )}
      <button type="button" disabled={busy} onClick={() => void load(false)}>
        Webサービス公開設定を再読込
      </button>
      {saved && <p role="status">Webサービス公開設定を保存しました。</p>}
    </details>
  );
}

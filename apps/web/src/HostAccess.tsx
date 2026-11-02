import { useState } from 'react';
import { readResponse, errorMessage } from './api';
import { hc } from 'hono/client';
import type { hostAccessRoutes } from '../../server/src/host-access';
import { trackedFetch } from './activity';
import { Notice } from './components';

type Policy = { programs: string[]; destinations: string[]; folders: string[] };
const route = hc<ReturnType<typeof hostAccessRoutes>>('/', { fetch: trackedFetch }).api.projects[
  ':id'
]['host-access'];
const labels = {
  programs: '起動プログラム（絶対パス・1行1件）',
  destinations: '接続先（HTTP(S) origin / smtp://host:port・1行1件）',
  folders: '外部ファイルの許可フォルダ（絶対パス・1行1件）',
};
export function HostAccess({ id }: { id: string }) {
  const [revision, setRevision] = useState<number>();
  const [fields, setFields] = useState({ programs: '', destinations: '', folders: '' });
  const [audit, setAudit] = useState<unknown[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  async function work(save: boolean) {
    setBusy(true);
    setError('');
    setSaved(false);
    try {
      const policy = Object.fromEntries(
        Object.entries(fields).map(([key, value]) => [
          key,
          value
            .split('\n')
            .map((line) => line.trim())
            .filter(Boolean),
        ]),
      ) as Policy;
      const state = await (
        save
          ? route.$put({ param: { id }, json: { revision: revision!, policy } })
          : route.$get({ param: { id } })
      ).then(readResponse);
      setRevision(state.revision);
      setFields({
        programs: state.policy.programs.join('\n'),
        destinations: state.policy.destinations.join('\n'),
        folders: state.policy.folders.join('\n'),
      });
      setAudit(state.audit);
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
        if (event.currentTarget.open && revision === undefined && !busy) void work(false);
      }}
    >
      <summary>外部アクセス許可（所有者のみ）</summary>
      <p>
        既定はすべて拒否。プログラムには任意の引数を渡せます。信頼できる定義だけに許可してください。許可はバックアップや定義の取込では移りません。
      </p>
      <p>
        起動プログラムは絶対パス、または「コマンド名 =&gt;
        絶対パス」を1行1件で指定します。別名は定義のコマンドを変更せずに利用するための所有者設定です。PATHやシェルでは解決しません。
      </p>
      <p>
        閲覧・編集はブラウザへのリンク／ダウンロードです。サーバーでアプリを起動せず、編集内容を自動で書き戻しません。メールはSMTP（暗号化なし）の明示許可です。
      </p>
      {error && <Notice>{error}</Notice>}
      <fieldset disabled={busy || revision === undefined}>
        {(Object.keys(labels) as (keyof Policy)[]).map((key) => (
          <label key={key} style={{ display: 'block' }}>
            {labels[key]}
            <textarea
              style={{ display: 'block', width: '100%' }}
              rows={3}
              value={fields[key]}
              onChange={(event) => setFields({ ...fields, [key]: event.target.value })}
            />
          </label>
        ))}
        <button type="button" onClick={() => void work(true)}>
          外部アクセス許可を保存
        </button>
      </fieldset>
      <button type="button" disabled={busy} onClick={() => void work(false)}>
        外部アクセス許可を再読込
      </button>
      {saved && <p role="status">外部アクセス許可を保存しました。</p>}
      <pre
        aria-label="外部アクセス監査（最新100件）"
        style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}
      >
        {JSON.stringify(audit, null, 2)}
      </pre>
    </details>
  );
}

import { useEffect, useState } from 'react';
import { hc } from 'hono/client';
import type { projectAssetRoutes } from '../../server/src/project-assets';
import { ASSET_MAX_BYTES } from '@xtea/model';
import { trackedFetch } from './activity';
import { errorMessage, readResponse } from './api';
import { Notice } from './components';

const route = hc<ReturnType<typeof projectAssetRoutes>>('/', { fetch: trackedFetch }).api.projects[
  ':id'
].workspace;
const load = async (id: string) => readResponse(await route.$get({ param: { id } }));
export function ProjectWorkspaceFiles({ id }: { id: string }) {
  const [state, setState] = useState<Awaited<ReturnType<typeof load>>>();
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [path, setPath] = useState(''),
    [file, setFile] = useState<File>();
  useEffect(() => {
    let active = true;
    void load(id)
      .then((data) => {
        if (active) setState(data);
      })
      .catch((cause) => {
        if (active) setError(errorMessage(cause));
      });
    return () => {
      active = false;
    };
  }, [id]);
  async function operation(work: () => Promise<unknown>) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await work();
      setState(await load(id));
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }
  return (
    <details className="project-assets">
      <summary>作業領域のファイル（Session API）</summary>
      <p>
        プロジェクト内の論理パスです。画像・フォント・添付とは別領域です。ファイル操作は業務データの取消・実行中止でも取り消されません。
      </p>
      {error && <Notice>{error}</Notice>}
      <button disabled={busy} onClick={() => void operation(async () => {})}>
        作業領域を再読込
      </button>
      <fieldset disabled={busy || !state}>
        <legend>作業ファイルを追加・置換</legend>
        <label>
          作業ファイル相対パス
          <input value={path} onChange={(event) => setPath(event.target.value)} />
        </label>
        <label>
          作業ファイル
          <input
            type="file"
            onChange={(event) => {
              const next = event.target.files?.[0];
              setFile(next);
              if (!path && next) setPath(next.name);
            }}
          />
        </label>
        <button
          disabled={!file || !path}
          onClick={() =>
            void operation(async () => {
              if (!file || !state) return;
              if (file.size > ASSET_MAX_BYTES) throw Error('ファイルは8MB以内です。');
              if (
                state.files.some((f) => f.path === path) &&
                !window.confirm('作業ファイルを置換しますか？')
              )
                return;
              let binary = '';
              for (const byte of new Uint8Array(await file.arrayBuffer()))
                binary += String.fromCharCode(byte);
              await readResponse(
                await route.$put({
                  param: { id },
                  json: { revision: state.revision, path, base64: btoa(binary) },
                }),
              );
            })
          }
        >
          作業ファイルを保存
        </button>
        <ul>
          {state?.files.map((entry) => (
            <li key={entry.path}>
              {entry.path} ({entry.size} bytes)
              <a
                href={
                  '/api/projects/' +
                  id +
                  '/workspace/download?path=' +
                  encodeURIComponent(entry.path)
                }
                download
              >
                ダウンロード
              </a>
              <button
                onClick={() =>
                  void operation(async () => {
                    if (window.confirm('作業ファイルを削除しますか？'))
                      await readResponse(
                        await route.$delete({
                          param: { id },
                          json: { revision: state.revision, path: entry.path },
                        }),
                      );
                  })
                }
              >
                削除: {entry.path}
              </button>
            </li>
          ))}
        </ul>
      </fieldset>
    </details>
  );
}

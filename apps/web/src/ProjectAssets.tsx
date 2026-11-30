import { useEffect, useRef, useState } from 'react';
import { hc } from 'hono/client';
import type { projectAssetRoutes } from '../../server/src/project-assets';
import { ASSET_MAX_BYTES, type ProjectAsset } from '@xtea/model';
import { trackedFetch } from './activity';
import { errorMessage, readResponse } from './api';
import { Notice } from './components';
import './project-assets.css';

type Inventory = Awaited<ReturnType<typeof load>>;
const route = hc<ReturnType<typeof projectAssetRoutes>>('/', { fetch: trackedFetch }).api.projects[
  ':id'
].assets;
async function load(id: string) {
  return readResponse(await route.$get({ param: { id } }));
}
const mimeFor = (file: File, kind: ProjectAsset['kind']) => {
  const ext = file.name.split('.').at(-1)?.toLowerCase() ?? '';
  const types: Record<string, string> = {
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    gif: 'image/gif',
    webp: 'image/webp',
    ttf: 'font/ttf',
    otf: 'font/otf',
    ttc: 'font/collection',
    woff: 'font/woff',
    woff2: 'font/woff2',
  };
  return kind === 'attachment'
    ? file.type || 'application/octet-stream'
    : types[ext] || file.type || 'application/octet-stream';
};
async function encodeAssetFile(file: File) {
  if (!file.size || file.size > ASSET_MAX_BYTES) throw new Error('ファイルは空でない8MB以内です');
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}
export function ProjectAssets({ id }: { id: string }) {
  const [state, setState] = useState<Inventory>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [path, setPath] = useState('');
  const [kind, setKind] = useState<ProjectAsset['kind']>('image');
  const [file, setFile] = useState<File>();
  const [metadata, setMetadata] = useState('{}');
  const [reference, setReference] = useState('');
  const [folder, setFolder] = useState('');
  const [diagnostic, setDiagnostic] = useState('');
  const [copy, setCopy] = useState<{ path: string; revision: number; file?: File }>();
  const epoch = useRef(0);
  const pending = useRef(false);
  useEffect(() => {
    const token = ++epoch.current;
    pending.current = false;
    setBusy(false);
    setState(undefined);
    setCopy(undefined);
    void load(id)
      .then((data) => {
        if (token === epoch.current) setState(data);
      })
      .catch((err) => {
        if (token === epoch.current) setError(errorMessage(err));
      });
    return () => {
      epoch.current++;
    };
  }, [id]);
  async function operation(action: () => Promise<void>) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError('');
    const token = epoch.current;
    try {
      await action();
      if (token === epoch.current) {
        const next = await load(id);
        if (token === epoch.current) setState(next);
      }
    } catch (err) {
      if (token === epoch.current) setError(errorMessage(err));
    } finally {
      if (token === epoch.current) {
        setBusy(false);
        pending.current = false;
      }
    }
  }
  function download(data: BlobPart, name: string) {
    const url = URL.createObjectURL(new Blob([data], { type: 'application/octet-stream' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return (
    <details className="project-assets">
      <summary>プロジェクトのファイル（画像・フォント・添付）</summary>
      <p>
        ファイルはプロジェクトに保存します。CURRENTは定義フォルダです。PCのパスやURLは開きません。PDF描画・旧フォント／エンコーディング実行は未対応です。
      </p>
      <p>
        各8MB、合計32MB、100個まで。画像: PNG/JPEG/GIF/WebP、フォント:
        TTF/OTF/TTC/WOFF/WOFF2。その他は添付として保存し、すべて安全なダウンロードとして提供します。
      </p>
      {state?.overQuota && (
        <Notice>
          旧データまたは復元データが通常の個数・容量制限を超えています。書出し・復元・削除・置換は可能ですが、超過している個数や容量を増やすことはできません。
        </Notice>
      )}
      {error && <Notice>{error}</Notice>}
      <button type="button" disabled={busy} onClick={() => void operation(async () => {})}>
        ファイルを再読込
      </button>
      <fieldset disabled={busy || !state}>
        <legend>ファイルを追加・置換</legend>
        <label>
          ファイル相対パス
          <input
            value={path}
            onChange={(e) => setPath(e.target.value)}
            placeholder="images/logo.png"
          />
        </label>
        <label>
          ファイル種別
          <select
            aria-label="ファイル種別"
            value={kind}
            onChange={(e) => setKind(e.target.value as ProjectAsset['kind'])}
          >
            <option value="image">画像</option>
            <option value="font">フォント</option>
            <option value="attachment">添付</option>
          </select>
        </label>
        <label>
          プロジェクトファイル
          <input
            type="file"
            onChange={(e) => {
              const next = e.target.files?.[0];
              setFile(next);
              if (!path && next) setPath(next.name);
            }}
          />
        </label>
        <label>
          ファイルメタデータ JSON
          <textarea value={metadata} onChange={(e) => setMetadata(e.target.value)} />
        </label>
        <button
          type="button"
          disabled={!file || !path}
          onClick={() =>
            void operation(async () => {
              if (!file || !state) return;
              const existing = state.assets.find((asset) => asset.path === path);
              if (
                existing &&
                !window.confirm('同じパスのファイルを置換しますか？参照は保持されます。')
              )
                return;
              const base64 = await encodeAssetFile(file);
              await readResponse(
                await route.$put({
                  param: { id },
                  json: {
                    revision: state.revision,
                    asset: {
                      path,
                      name: file.name,
                      kind,
                      mime: mimeFor(file, kind),
                      metadata: JSON.parse(metadata),
                      base64,
                    },
                  },
                }),
              );
            })
          }
        >
          ファイルを保存
        </button>
        <button
          type="button"
          disabled={!state?.assets.some((asset) => asset.path === path)}
          onClick={() =>
            void operation(async () => {
              await readResponse(
                await route.$patch({
                  param: { id },
                  json: { revision: state!.revision, path, metadata: JSON.parse(metadata) },
                }),
              );
            })
          }
        >
          メタデータを保存
        </button>
      </fieldset>
      <ul aria-label="プロジェクトファイル一覧">
        {state?.assets.map((asset) => (
          <li key={asset.path}>
            <strong>{asset.path}</strong> — {asset.name} / {asset.kind} / {asset.mime} /{' '}
            {asset.size} bytes
            <details>
              <summary>メタデータ・SHA256</summary>
              <pre>
                {JSON.stringify(asset.metadata, null, 2)}
                {'\n'}
                {asset.sha256}
              </pre>
            </details>
            <a
              href={`/api/projects/${id}/assets/download?path=${encodeURIComponent(asset.path)}`}
              download
            >
              ダウンロード
            </a>{' '}
            <button
              disabled={busy}
              onClick={() => {
                setPath(asset.path);
                setKind(asset.kind);
                setMetadata(JSON.stringify(asset.metadata, null, 2));
              }}
            >
              属性を編集
            </button>{' '}
            {asset.kind !== 'font' && (
              <button
                type="button"
                disabled={busy}
                onClick={() => setCopy({ path: asset.path, revision: state.revision })}
              >
                編集済みの内容を戻す
              </button>
            )}{' '}
            {copy?.path === asset.path && (
              <fieldset disabled={busy}>
                <legend>編集済みファイルの反映: {asset.path}</legend>
                <small>
                  同じ形式のファイルで内容だけを置換します。パス・ファイル名・参照・メタデータは維持します。
                </small>
                <label>
                  編集済みファイル
                  <input
                    type="file"
                    accept={asset.kind === 'image' ? asset.mime : undefined}
                    onChange={(event) => setCopy({ ...copy, file: event.target.files?.[0] })}
                  />
                </label>
                <button
                  type="button"
                  disabled={!copy.file}
                  onClick={() =>
                    void operation(async () => {
                      if (copy.revision !== state.revision)
                        throw new Error('ファイル一覧の版が変更されています。選び直してください。');
                      const { path, name, kind, mime, metadata } = asset;
                      const token = epoch.current;
                      const base64 = await encodeAssetFile(copy.file!);
                      if (token !== epoch.current) return;
                      await readResponse(
                        await route.$put({
                          param: { id },
                          json: {
                            revision: copy.revision,
                            asset: { path, name, kind, mime, metadata, base64 },
                          },
                        }),
                      );
                      if (token === epoch.current) setCopy(undefined);
                    })
                  }
                >
                  内容の置換を確定
                </button>
                <button type="button" onClick={() => setCopy(undefined)}>
                  内容の置換を取消
                </button>
              </fieldset>
            )}
            <button
              disabled={busy}
              onClick={() => {
                if (
                  window.confirm(
                    'このファイルを削除しますか？定義の参照は残り、不足として診断されます。',
                  )
                )
                  void operation(async () => {
                    await readResponse(
                      await route.$delete({
                        param: { id },
                        json: { revision: state!.revision, path: asset.path },
                      }),
                    );
                  });
              }}
            >
              削除
            </button>
          </li>
        ))}
      </ul>
      <fieldset disabled={busy || !state}>
        <legend>参照を検査</legend>
        <label>
          画像フォルダ（検査用）
          <input
            value={folder}
            onChange={(e) => setFolder(e.target.value)}
            placeholder="<CURRENT>/images"
          />
        </label>
        <label>
          参照パス
          <input value={reference} onChange={(e) => setReference(e.target.value)} />
        </label>
        <button
          onClick={() =>
            void operation(async () => {
              const result = await readResponse(
                await route.resolve.$get({ param: { id }, query: { reference, folder } }),
              );
              setDiagnostic(JSON.stringify(result));
            })
          }
        >
          参照を検査
        </button>
        <output>{diagnostic}</output>
      </fieldset>
      <h3>保存済み定義の参照診断</h3>
      <p>
        レコード値・スクリプトで動的に作る参照は、利用時に共有リゾルバで検査する必要があります。
      </p>
      <ul aria-label="ファイル参照診断">
        {state?.diagnostics.map((entry, index) => (
          <li key={index}>
            {entry.location}: {entry.reference} — {entry.status}: {entry.message}
          </li>
        ))}
      </ul>
      <fieldset disabled={busy || !state}>
        <legend>可搬パッケージ（定義・全ファイル）</legend>
        <p>
          保存済み定義・未知の属性・ファイルのバイトを保持します。業務データは含みません。取込は1MBずつ転送し、全体の検証後に保存済み定義とファイルを一括置換します。旧データの制限超過も復元できます。Studioの未保存変更を先に保存してください。パスワード等の定義も含まれるため共有に注意してください。
        </p>
        <button
          onClick={() =>
            void operation(async () => {
              const data = await readResponse(await route.portable.$get({ param: { id } }));
              download(JSON.stringify(data), 'project-assets.json');
            })
          }
        >
          定義・ファイルを書き出す
        </button>
        <label>
          可搬パッケージを取り込む
          <input
            type="file"
            accept="application/json,.json"
            onChange={(event) => {
              const input = event.target.files?.[0];
              event.target.value = '';
              if (
                !input ||
                !window.confirm(
                  '保存済み定義と全ファイルを置換し、画面を再読込します。未保存変更は破棄されます。続けますか？',
                )
              )
                return;
              void operation(async () => {
                const token = epoch.current;
                const transfer = await readResponse(
                  await route.portable.transfers.$post({
                    param: { id },
                    json: {
                      size: input.size,
                      revision: state!.revision,
                      definitionRevision: state!.definitionRevision,
                    },
                  }),
                );
                const param = { id, transfer: transfer.id };
                const current = () => {
                  if (token !== epoch.current) throw new Error('取込画面を離れたため中止しました');
                };
                try {
                  for (let offset = 0; offset < input.size; offset += transfer.chunkBytes) {
                    current();
                    const bytes = new Uint8Array(
                      await input.slice(offset, offset + transfer.chunkBytes).arrayBuffer(),
                    );
                    let binary = '';
                    for (const byte of bytes) binary += String.fromCharCode(byte);
                    current();
                    await readResponse(
                      await route.portable.transfers[':transfer'].$put({
                        param,
                        json: { offset, base64: btoa(binary) },
                      }),
                    );
                  }
                  current();
                  await readResponse(
                    await route.portable.transfers[':transfer'].finish.$post({ param, json: {} }),
                  );
                  if (token === epoch.current) window.location.reload();
                } catch (error) {
                  // Best effort cancellation; expiry/restart cleanup is the fallback.
                  await route.portable.transfers[':transfer']
                    .$delete({ param, json: {} })
                    .catch(() => {});
                  throw error;
                }
              });
            }}
          />
        </label>
      </fieldset>
    </details>
  );
}

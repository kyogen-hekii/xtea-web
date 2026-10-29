import { useContext, useEffect, useState, type InputHTMLAttributes } from 'react';
import { hc } from 'hono/client';
import { assetReference, resolveAsset } from '@xtea/model';
import type { projectAssetRoutes } from '../../server/src/project-assets';
import { trackedFetch } from './activity';
import { errorMessage, readResponse } from './api';
import { RuntimeRenderScopeContext } from './RuntimeRenderScope';
import { ScopedRecordImageInput } from './ScopedRecordImageInput';

const route = hc<ReturnType<typeof projectAssetRoutes>>('/', { fetch: trackedFetch }).api.projects[
  ':id'
].assets;
type Inventory = Awaited<ReturnType<typeof load>>;
async function load(id: string) {
  return readResponse(await route.$get({ param: { id } }));
}
const imageTypes = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

/** IMAGE is a scalar filename, not a binary upload. Bytes stay in the I07 project
 * namespace. Only raster images are decoded in an img; never navigate to a user URL
 * or display active content from the download endpoint in the application origin. */
type ImageInputProps = {
  projectId?: string;
  folder: string;
  rows: number;
  value: string | null;
  props: InputHTMLAttributes<HTMLInputElement>;
  onChange: (value: string) => void;
};
export function RecordImageInput(props: ImageInputProps) {
  const scope = useContext(RuntimeRenderScopeContext);
  return scope.role === 'runtime' ? (
    <ScopedRecordImageInput {...props} runId={scope.runId} />
  ) : (
    <OwnerRecordImageInput {...props} />
  );
}

function OwnerRecordImageInput({
  projectId,
  folder,
  rows,
  value,
  props,
  onChange,
}: ImageInputProps) {
  const [loaded, setLoaded] = useState<{ projectId: string; data: Inventory }>();
  const inventory = loaded?.projectId === projectId ? loaded?.data : undefined;
  const [preview, setPreview] = useState<{ key: string; url: string }>();
  const [message, setMessage] = useState('');
  const [retry, setRetry] = useState(0);
  const [selecting, setSelecting] = useState(false);
  const [candidate, setCandidate] = useState('');
  const caption = String(props['aria-label'] ?? '画像');
  const previewKey = JSON.stringify([projectId, folder, value, retry]);
  const previewUrl = preview?.key === previewKey ? preview.url : '';
  useEffect(() => {
    let current = true;
    let url = '';
    setPreview(undefined);
    setLoaded(undefined);
    setMessage('画像を読込中…');
    void (async () => {
      if (!projectId) throw new Error('画像のプロジェクトが指定されていません。');
      const data = await load(projectId);
      if (!current) return;
      setLoaded({ projectId, data });
      if (value == null || value === '') {
        setMessage('画像ファイルが指定されていません。');
        return;
      }
      const resolved = resolveAsset(value, data.assets, folder);
      if (resolved.status !== 'resolved') throw new Error(resolved.reason);
      const asset = data.assets.find((asset) => asset.path === resolved.path)!;
      if (asset.kind !== 'image' || !imageTypes.has(asset.mime))
        throw new Error('プレビュー対応画像ではありません（PNG/JPEG/GIF/WebP）。');
      const response = await trackedFetch(
        `/api/projects/${encodeURIComponent(projectId)}/assets/download?path=${encodeURIComponent(resolved.path)}`,
      );
      if (!response.ok) {
        await readResponse(response);
        return;
      }
      // Force the inventory's allow-listed raster MIME. Even a concurrent replacement
      // cannot turn this img/object URL into an active document or external URL.
      const blob = new Blob([await response.arrayBuffer()], { type: asset.mime });
      if (!current) return;
      url = URL.createObjectURL(blob);
      setPreview({ key: JSON.stringify([projectId, folder, value, retry]), url });
      setMessage('');
    })().catch((error) => {
      if (current) setMessage(errorMessage(error));
    });
    return () => {
      current = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [projectId, folder, value, retry]);

  const candidates =
    inventory?.assets.flatMap((asset) => {
      if (asset.kind !== 'image' || !imageTypes.has(asset.mime)) return [];
      const reference = assetReference(asset.path, inventory.assets, folder);
      return reference === undefined ? [] : [reference];
    }) ?? [];
  return (
    <span className="record-image">
      {previewUrl && (
        <>
          <img
            src={previewUrl}
            alt={caption + 'のプレビュー'}
            style={{ maxHeight: `min(60vh, ${rows * 1.6}rem)` }}
            onError={() => {
              setPreview(undefined);
              setMessage('画像をデコードできません。ファイルを確認して再読込してください。');
            }}
          />
          <a
            href={previewUrl}
            download={value?.split(/[\\/]/).at(-1) || 'image'}
            aria-label={caption + 'の画像をダウンロード'}
          >
            画像をダウンロード
          </a>
        </>
      )}
      {message && <small role="status">{message}</small>}
      <input
        {...props}
        type="text"
        value={value ?? ''}
        onChange={(event) => onChange(event.target.value)}
      />
      <span className="record-image-actions">
        <button
          type="button"
          className="button secondary small"
          aria-label={caption + 'の画像を再読込'}
          onClick={() => setRetry((value) => value + 1)}
        >
          画像を再読込
        </button>
        <button
          type="button"
          className="button secondary small"
          disabled={props.disabled || !inventory}
          aria-label={caption + 'の画像を選択'}
          onClick={() => {
            setCandidate(value ?? '');
            setSelecting(true);
          }}
        >
          画像を選択
        </button>
      </span>
      {selecting && (
        <span role="group" aria-label={caption + 'の画像選択'}>
          <select
            aria-label={caption + 'のプロジェクト画像'}
            disabled={props.disabled}
            value={candidate}
            onChange={(event) => setCandidate(event.target.value)}
          >
            <option value="">選択してください</option>
            {!candidates.includes(candidate) && candidate && (
              <option value={candidate} disabled>
                {candidate}
              </option>
            )}
            {candidates.map((reference) => (
              <option key={reference} value={reference}>
                {reference}
              </option>
            ))}
          </select>
          <button
            type="button"
            disabled={props.disabled || !candidates.includes(candidate)}
            onClick={() => {
              if (!props.disabled && candidates.includes(candidate)) {
                onChange(candidate);
                setSelecting(false);
              }
            }}
          >
            画像選択を確定
          </button>
          <button type="button" onClick={() => setSelecting(false)}>
            画像選択を取消
          </button>
          <small>画像の追加・置換はプロジェクトのファイル管理で行います。</small>
        </span>
      )}
    </span>
  );
}

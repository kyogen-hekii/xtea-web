import { useEffect, useState, type InputHTMLAttributes } from 'react';
import { errorMessage, readResponse } from './api';
import { useRuntimeFetch } from './RuntimeRenderScope';
import {
  assertRuntimeFetchActive,
  awaitRuntimeOperation,
  runtimeFetchSignal,
} from './runtime-fetch';

const raster = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
type ImageItem = { name: string; preview: string };

/** Never navigate to a URL or token outside this exact project/run endpoint,
 * even if malformed server data or stale component state is returned. */
function previewPath(value: unknown, project: string, run: string) {
  if (typeof value !== 'string') throw Error('画像の参照を確認できません。');
  const url = new URL(value, location.origin);
  const path = `/api/projects/${encodeURIComponent(project)}/execute/presentation/images/download`;
  const entries = [...url.searchParams.entries()];
  if (
    url.origin !== location.origin ||
    url.pathname !== path ||
    url.hash ||
    entries.length !== 2 ||
    url.searchParams.getAll('run').length !== 1 ||
    url.searchParams.get('run') !== run ||
    url.searchParams.getAll('token').length !== 1 ||
    !/^[A-Za-z0-9_-]{43}$/.test(url.searchParams.get('token') ?? '')
  )
    throw Error('画像の参照を確認できません。');
  return url.pathname + url.search;
}

export function ScopedRecordImageInput({
  projectId,
  runId,
  rows,
  value,
  props,
  onChange,
}: {
  projectId?: string;
  runId?: string;
  rows: number;
  value: string | null;
  props: InputHTMLAttributes<HTMLInputElement>;
  onChange: (value: string) => void;
}) {
  const fetcher = useRuntimeFetch();
  const scopeKey = JSON.stringify([projectId, runId]);
  const previewKey = JSON.stringify([scopeKey, value]);
  const [loaded, setLoaded] = useState<{ key: string; images: ImageItem[] }>();
  const [preview, setPreview] = useState<{ key: string; url: string }>();
  const [message, setMessage] = useState('');
  const [retry, setRetry] = useState(0);
  const [selecting, setSelecting] = useState(false);
  const [candidate, setCandidate] = useState('');
  const images = loaded?.key === scopeKey ? loaded.images : undefined;
  const imageUrl = preview?.key === previewKey ? preview.url : undefined;
  const caption = String(props['aria-label'] ?? '画像');

  useEffect(() => {
    let current = true,
      objectUrl = '';
    const controller = new AbortController();
    setLoaded(undefined);
    setPreview(undefined);
    setMessage('画像を読込中…');
    void (async () => {
      if (!projectId || !runId) throw Error('現在の実行画面で画像を確認できません。');
      const base = `/api/projects/${encodeURIComponent(projectId)}/execute/presentation/images`;
      const scope = `run=${encodeURIComponent(runId)}`;
      const result: unknown = await readResponse(
        await fetcher(`${base}?${scope}`, { signal: controller.signal }),
      );
      assertRuntimeFetchActive(fetcher);
      if (controller.signal.aborted) return;
      if (
        !result ||
        typeof result !== 'object' ||
        !('images' in result) ||
        !Array.isArray(result.images)
      )
        throw Error('画像一覧を確認できません。');
      const images = result.images.map((item: unknown) => {
        if (
          !item ||
          typeof item !== 'object' ||
          !('name' in item) ||
          typeof item.name !== 'string' ||
          !('preview' in item)
        )
          throw Error('画像一覧を確認できません。');
        return { name: item.name, preview: previewPath(item.preview, projectId, runId) };
      });
      if (new Set(images.map((item: ImageItem) => item.name)).size !== images.length)
        throw Error('画像一覧を確認できません。');
      if (!current) return;
      setLoaded({ key: scopeKey, images });
      if (value == null || value === '') {
        setMessage('画像ファイルが指定されていません。');
        return;
      }
      const resolution: unknown = await readResponse(
        await fetcher(`${base}/resolve?${scope}&reference=${encodeURIComponent(value)}`, {
          signal: controller.signal,
        }),
      );
      assertRuntimeFetchActive(fetcher);
      if (controller.signal.aborted) return;
      if (!resolution || typeof resolution !== 'object' || !('preview' in resolution))
        throw Error('画像の参照を確認できません。');
      const path = previewPath(resolution.preview, projectId, runId);
      const response = await fetcher(path, { signal: controller.signal });
      assertRuntimeFetchActive(fetcher);
      if (controller.signal.aborted) return;
      if (!response.ok) {
        await readResponse(response);
        return;
      }
      const mime = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() ?? '';
      if (!raster.has(mime)) throw Error('プレビュー対応画像ではありません（PNG/JPEG/GIF/WebP）。');
      const lifetime = runtimeFetchSignal(fetcher);
      const signal = lifetime ? AbortSignal.any([lifetime, controller.signal]) : controller.signal;
      const body = response.arrayBuffer();
      const bytes = lifetime ? await awaitRuntimeOperation(body, signal) : await body;
      assertRuntimeFetchActive(fetcher);
      if (!current || signal.aborted) return;
      objectUrl = URL.createObjectURL(new Blob([bytes], { type: mime }));
      setPreview({ key: previewKey, url: objectUrl });
      setMessage('');
    })().catch((error) => {
      if (current && !controller.signal.aborted) setMessage(errorMessage(error));
    });
    return () => {
      current = false;
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [projectId, runId, scopeKey, previewKey, value, retry, fetcher]);

  const names = images?.map((image) => image.name) ?? [];
  return (
    <span className="record-image">
      {imageUrl && (
        <>
          <img
            src={imageUrl}
            alt={caption + 'のプレビュー'}
            style={{ maxHeight: `min(60vh, ${rows * 1.6}rem)` }}
            onError={() => {
              setPreview(undefined);
              setMessage('画像をデコードできません。ファイルを確認して再読込してください。');
            }}
          />
          <a
            href={imageUrl}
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
          disabled={props.disabled || !images}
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
            disabled={props.disabled || !images}
            value={candidate}
            onChange={(event) => setCandidate(event.target.value)}
          >
            <option value="">選択してください</option>
            {!names.includes(candidate) && candidate && (
              <option value={candidate} disabled>
                {candidate}
              </option>
            )}
            {names.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
          <button
            type="button"
            disabled={props.disabled || !names.includes(candidate)}
            onClick={() => {
              if (!props.disabled && names.includes(candidate)) {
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
        </span>
      )}
    </span>
  );
}

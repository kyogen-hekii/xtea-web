import { useEffect, useState, type ReactNode } from 'react';
import {
  ioDescription,
  procedureIOName,
  ioImageKeys,
  ioImagePaths,
  type ModelDocument,
  type ModelFunction,
  type ProcedureIO,
} from '@xtea/model';
import { errorMessage, readResponse } from './api';
import { trackedFetch } from './activity';
import { ioMockup } from './modeler-io-mockup';

export type ModelerRaster = { path: string; mime: string; base64: string };
export const rasterURL = (image: ModelerRaster) => `data:${image.mime};base64,${image.base64}`;

function imagePreference(projectId: string): { folder: string; search: boolean } {
  try {
    const value = JSON.parse(sessionStorage.getItem(`xtea:modeler-io:${projectId}`) ?? 'null');
    if (typeof value?.folder === 'string' && typeof value.search === 'boolean') return value;
  } catch {
    // A browser may disable storage; preview itself must still work.
  }
  return { folder: '', search: true };
}

export function ModelerIOPresentation(props: Parameters<typeof IOPresentation>[0]) {
  return <IOPresentation key={props.projectId} {...props} />;
}

function IOPresentation({
  fn,
  io,
  document,
  projectId,
  design = false,
  print,
}: {
  fn: ModelFunction;
  io: ProcedureIO;
  document: ModelDocument;
  projectId: string;
  design?: boolean;
  print?: (image: ModelerRaster | null) => ReactNode;
}) {
  const keys = ioImageKeys(fn, io);
  const [{ folder, search }, setPreference] = useState(() => imagePreference(projectId));
  const [folderInput, setFolderInput] = useState(folder);
  function prefer(next: { folder: string; search: boolean }) {
    setPreference(next);
    try {
      sessionStorage.setItem(`xtea:modeler-io:${projectId}`, JSON.stringify(next));
    } catch {
      // This mounted preview retains its selection even without browser storage.
    }
  }
  const [refresh, setRefresh] = useState(0);
  const [result, setResult] = useState<{
    input: string;
    image?: ModelerRaster | null;
    error?: string;
  }>();
  const input = keys && search ? JSON.stringify({ ...keys, folder }) : '';
  const identity = JSON.stringify([projectId, input, refresh]);
  useEffect(() => {
    if (!input) return;
    const controller = new AbortController();
    (async () => {
      try {
        const response = await trackedFetch(
          `/api/projects/${encodeURIComponent(projectId)}/modeler/io-image`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: input,
            signal: controller.signal,
          },
        );
        const image = (await readResponse(response)) as ModelerRaster | null;
        if (image) {
          const probe = new Image();
          probe.src = rasterURL(image);
          try {
            await probe.decode();
          } catch {
            throw new Error('入出力画像をデコードできません: ' + image.path);
          }
        }
        if (!controller.signal.aborted) setResult({ input: identity, image });
      } catch (cause) {
        if (!controller.signal.aborted) setResult({ input: identity, error: errorMessage(cause) });
      }
    })();
    return () => controller.abort();
  }, [projectId, input, identity]);
  const current = result?.input === identity ? result : undefined;
  const ready = !input || current?.image !== undefined;
  const description = ioDescription(io.attributes.Descriptions ?? '');
  let mockup: ReturnType<typeof ioMockup> | undefined,
    mockupError = '';
  if (ready && keys && !current?.image) {
    try {
      mockup = ioMockup(document, io);
    } catch (cause) {
      mockupError = errorMessage(cause);
    }
  }
  let candidate = '';
  if (keys) {
    try {
      candidate = ioImagePaths(keys, folder)[0] ?? '';
    } catch {
      /* the input error is shown by the lookup response */
    }
  }
  return (
    <section aria-label="入出力の表示" className="system-editor">
      <p className="procedure-description">{description.description || '説明なし'}</p>
      {design && description.technical !== undefined && (
        <details open>
          <summary>技術説明</summary>
          <p className="procedure-description">{description.technical}</p>
        </details>
      )}
      {keys && (
        <>
          <details open={design}>
            <summary>添付画像の設定</summary>
            <div className="studio-toolbar">
              <label>
                プロジェクト画像フォルダー{' '}
                <input
                  value={folderInput}
                  placeholder="<CURRENT>"
                  onChange={(e) => setFolderInput(e.target.value)}
                />
              </label>
              <button
                type="button"
                className="button secondary"
                disabled={folderInput === folder}
                onClick={() => prefer({ folder: folderInput, search })}
              >
                画像フォルダーを適用
              </button>
              <label>
                <input
                  type="checkbox"
                  checked={search}
                  onChange={(e) => prefer({ folder, search: e.target.checked })}
                />{' '}
                添付画像を優先
              </label>
              <button
                className="button secondary"
                onClick={() => setRefresh((value) => value + 1)}
                disabled={!search}
              >
                画像を再読込
              </button>
            </div>
          </details>
          {search && candidate && design && <small>候補: {candidate}（PNG/GIF/JPEG）</small>}
          {!ready &&
            (current?.error ? (
              <p role="alert">{current.error}</p>
            ) : (
              <p role="status">画像を検索中…</p>
            ))}
          {ready &&
            (search && current?.image ? (
              <figure>
                <img
                  src={rasterURL(current.image)}
                  alt={procedureIOName(io)}
                  style={{ maxWidth: '100%' }}
                />
                <figcaption>{current.image.path}</figcaption>
              </figure>
            ) : mockupError ? (
              <p role="alert">{mockupError}</p>
            ) : (
              <pre
                role="region"
                aria-label="入出力のレイアウト"
                tabIndex={0}
                style={{
                  overflow: 'auto',
                  color: mockup?.foreground,
                  backgroundColor: mockup?.background,
                }}
              >
                {mockup?.lines.some((runs) => runs.length)
                  ? mockup.lines.map((runs, i) => (
                      <span key={i}>
                        {i > 0 && '\n'}
                        {runs.map(({ value, style }, j) => (
                          <span
                            key={j}
                            style={{
                              color: style.foreground,
                              backgroundColor: style.background,
                              textDecoration: style.underline ? 'underline' : undefined,
                            }}
                          >
                            {value}
                          </span>
                        ))}
                      </span>
                    ))
                  : '画像・レイアウトなし'}
              </pre>
            ))}
          {ready && !mockupError && print?.((search && current?.image) || null)}
        </>
      )}
    </section>
  );
}

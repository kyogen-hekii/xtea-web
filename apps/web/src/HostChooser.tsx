import { useEffect, useRef, useState } from 'react';

type Entry = { name: string; path: string; directory: boolean; token: string };
export type HostChooserResult =
  | { selected: string }
  | {
      directory: string;
      parent?: string;
      entries: Entry[];
      token?: string;
      filters?: string[];
      filter?: number;
    };
export type HostChooserRequest = (
  input: { path?: string; select?: string; filter?: number },
  signal: AbortSignal,
) => Promise<HostChooserResult>;
/** A server-host browser, not an upload control or a browser-local path proxy. */
export function HostChooser({
  title,
  kind,
  size,
  request,
  onSelect,
  onCancel,
}: {
  title: string;
  kind: 'file' | 'directory';
  size: number;
  request: HostChooserRequest;
  onSelect: (path: string) => void;
  onCancel: () => void;
}) {
  const [listing, setListing] = useState<Exclude<HostChooserResult, { selected: string }>>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const pending = useRef<AbortController | undefined>(undefined);
  const region = useRef<HTMLElement | null>(null);
  const load = async (input: { path?: string; select?: string; filter?: number }) => {
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setError('');
    try {
      const result = await request(input, controller.signal);
      if (controller.signal.aborted || pending.current !== controller) return;
      if ('selected' in result) {
        if (result.selected.length > size)
          throw new Error('選択したホストパスが項目の桁数を超えています。');
        onSelect(result.selected);
      } else setListing(result);
    } catch (reason) {
      if (!controller.signal.aborted && pending.current === controller)
        setError(reason instanceof Error ? reason.message : 'Host chooser failed.');
    } finally {
      if (!controller.signal.aborted && pending.current === controller) setBusy(false);
    }
  };
  useEffect(() => {
    region.current?.focus();
    void load({});
    return () => {
      pending.current?.abort();
    };
    // The parent keys this component by retained step and field.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- request identity is render-local, not a new chooser lifetime.
  }, []);
  return (
    <section
      ref={region}
      tabIndex={-1}
      aria-label={title || 'ホストの選択'}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          pending.current?.abort();
          onCancel();
        }
      }}
    >
      <h3>{title || 'ホストの選択'}</h3>
      <p>サーバー上の許可されたフォルダから選択</p>
      {error && <p role="alert">{error}</p>}
      {busy && <p role="status">読み込んでいます…</p>}
      <p style={{ overflowWrap: 'anywhere' }}>{listing?.directory}</p>
      {kind === 'file' && listing && (
        <label>
          ファイルの種類
          <select
            aria-label="ファイルの種類"
            disabled={busy}
            value={listing.filter ?? -1}
            onChange={(event) =>
              void load({ path: listing.directory, filter: Number(event.target.value) })
            }
          >
            <option value={-1}>すべてのファイル</option>
            {listing.filters?.map((extension, index) => (
              <option key={index} value={index}>
                {extension}
              </option>
            ))}
          </select>
        </label>
      )}
      <button type="button" disabled={busy} onClick={() => void load({ path: '' })}>
        許可フォルダ
      </button>
      {listing?.parent && (
        <button type="button" disabled={busy} onClick={() => void load({ path: listing.parent })}>
          上のフォルダ
        </button>
      )}
      <ul style={{ maxHeight: 240, overflow: 'auto', overflowWrap: 'anywhere' }}>
        {listing?.entries.map((entry) => (
          <li key={entry.path + ':' + entry.name}>
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void load(entry.directory ? { path: entry.path } : { select: entry.token })
              }
            >
              {entry.directory ? '📁 ' : ''}
              {entry.name}
            </button>
          </li>
        ))}
      </ul>
      {kind === 'directory' && listing?.token && (
        <button type="button" disabled={busy} onClick={() => void load({ select: listing.token })}>
          このフォルダを選択
        </button>
      )}
      <button
        type="button"
        onClick={() => {
          pending.current?.abort();
          onCancel();
        }}
      >
        選択をキャンセル
      </button>
    </section>
  );
}

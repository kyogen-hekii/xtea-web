import { useState } from 'react';
import {
  modelerNativeStructure,
  nativeDefinitionsOf,
  nativeIOKinds,
  type ModelDocument,
} from '@xtea/model';

export function ModelerNativeStructure({
  document,
  busy,
  onChange,
}: {
  document: ModelDocument;
  busy: boolean;
  onChange: (next: ModelDocument) => void;
}) {
  const [id, select] = useState('');
  const [functionId, setFunction] = useState('');
  const [error, setError] = useState('');
  const entries = nativeDefinitionsOf(document).entries;
  const entryById = new Map(entries.map((entry) => [entry.id, entry]));
  const functionByAnchor = new Map(
    document.functions.map((fn) => [
      fn.sourceNodeId ? `source-function:${fn.sourceNodeId}` : `function:${fn.id}`,
      fn,
    ]),
  );
  const item = entryById.get(id);
  const io = item && nativeIOKinds.some((kind) => kind === item.kind);
  function apply(operation: Parameters<typeof modelerNativeStructure>[2]) {
    try {
      const next = modelerNativeStructure(document, id, operation);
      if (next !== document) onChange(next);
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }
  return (
    <details>
      <summary>ネイティブ定義の配置</summary>
      <fieldset disabled={busy}>
        <label>
          配置する要素{' '}
          <select
            value={item?.id ?? ''}
            onChange={(e) => {
              select(e.target.value);
              setError('');
            }}
          >
            <option value="">選択なし</option>
            {entries.map((entry) => {
              const parent = entryById.get(entry.parentId);
              const fn = functionByAnchor.get(entry.parentId);
              const attributes = entry.attributes as Record<string, string | undefined>;
              return (
                <option key={entry.id} value={entry.id}>
                  {entry.kind} {attributes.Name || attributes.Label || attributes.ID || ''} /{' '}
                  {fn?.name || parent?.kind || 'System'} [{entry.id}]
                </option>
              );
            })}
          </select>
        </label>{' '}
        {item && !io && (
          <>
            <button type="button" onClick={() => apply({ direction: -1 })}>
              要素を前へ
            </button>{' '}
            <button type="button" onClick={() => apply({ direction: 1 })}>
              要素を後ろへ
            </button>
          </>
        )}
        {io && (
          <>
            <label>
              移動先の機能{' '}
              <select value={functionId} onChange={(e) => setFunction(e.target.value)}>
                <option value="">選択なし</option>
                {document.functions.map((fn, index) => (
                  <option key={index} value={fn.id}>
                    {fn.id} — {fn.name}
                  </option>
                ))}
              </select>
            </label>{' '}
            <button type="button" disabled={!functionId} onClick={() => apply({ functionId })}>
              機能間で入出力を移動
            </button>
            <p>定義と子要素を移動します。添付ファイル名は変更しません。</p>
          </>
        )}
      </fieldset>
      {error && <p role="alert">{error}</p>}
    </details>
  );
}

import { useState } from 'react';
import { copyTableFields, fieldIdentity, type ModelDocument, type ModelTable } from '@xtea/model';

/** Uses the same document-change/history boundary as add/delete, never a series of field edits. */
export function ModelerFieldCopy({
  document,
  table,
  busy,
  onChange,
}: {
  document: ModelDocument;
  table: ModelTable;
  busy?: boolean;
  onChange: (document: ModelDocument) => void;
}) {
  const [selected, setSelected] = useState<string[]>([]);
  const [targetId, setTargetId] = useState(table.id);
  const [position, setPosition] = useState('auto');
  const [error, setError] = useState('');
  const target = document.tables.find((item) => item.id === targetId);
  return (
    <details className="field-copy">
      <summary>項目をコピー</summary>
      <fieldset disabled={busy}>
        <legend>コピーする項目（複数選択可）</legend>
        {table.fields.map((field) => (
          <label key={fieldIdentity(field)} className="check-label">
            <input
              type="checkbox"
              aria-label={`${field.id} をコピー対象にする`}
              checked={selected.includes(fieldIdentity(field))}
              onChange={(event) =>
                setSelected((current) =>
                  event.target.checked
                    ? [...current, fieldIdentity(field)]
                    : current.filter((id) => id !== fieldIdentity(field)),
                )
              }
            />
            {field.name} ({field.id})
          </label>
        ))}
        <label>
          項目のコピー先テーブル
          <select
            value={targetId}
            onChange={(event) => {
              setTargetId(event.target.value);
              setPosition('auto');
            }}
          >
            {document.tables.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name} ({item.id})
              </option>
            ))}
          </select>
        </label>
        <label>
          項目のコピー挿入位置
          <select value={position} onChange={(event) => setPosition(event.target.value)}>
            <option value="auto">同じ表: 選択項目の後 / 別の表: 末尾</option>
            {target?.fields.map((field, index) => (
              <option key={fieldIdentity(field)} value={index}>
                {field.name} ({field.id}) の前
              </option>
            ))}
            <option value={target?.fields.length ?? 0}>末尾</option>
          </select>
        </label>
        <button
          className="button secondary small"
          disabled={!selected.length || !target}
          onClick={() => {
            try {
              onChange(
                copyTableFields(
                  document,
                  table.id,
                  selected,
                  targetId,
                  position === 'auto' ? undefined : Number(position),
                ),
              );
              setSelected([]);
              setError('');
            } catch (cause) {
              setError(String(cause));
            }
          }}
        >
          選択した項目をコピー
        </button>
        {error && <p role="alert">{error}</p>}
      </fieldset>
    </details>
  );
}

import { useState } from 'react';
import {
  addModelRelation,
  classifyModelRelation,
  KEY_TYPE_LABELS,
  relationLabel,
  type ModelDocument,
} from '@xtea/model';
import { Modal } from './components';

export function ModelerRelationship({
  document,
  from,
  to,
  busy,
  onChange,
  onClose,
}: {
  document: ModelDocument;
  from: string;
  to: string;
  busy: boolean;
  onChange: (next: ModelDocument) => void;
  onClose: () => void;
}) {
  const source = document.tables.find((table) => table.id === from);
  const target = document.tables.find((table) => table.id === to);
  const [fromKey, setFromKey] = useState('');
  const [toKey, setToKey] = useState('');
  const [error, setError] = useState('');
  const result = classifyModelRelation(document, from, fromKey, to, toKey);
  const options = (table: typeof source, types: string[]) =>
    table?.keys.filter((key) => key.id && types.includes(key.type)) ?? [];
  return (
    <Modal title="テーブルの関連を追加" onClose={onClose}>
      <div className="modeler-relation-form">
        <p>
          既存のキーを選び、共有データタイプIDで項目を対応付けます。項目・キーは追加されません。
        </p>
        <label>
          起点キー（{source?.name ?? from}）
          <select
            aria-label="起点キー"
            value={fromKey}
            disabled={busy}
            onChange={(event) => setFromKey(event.target.value)}
          >
            <option value="">選択してください</option>
            {options(source, ['PK', 'SK']).map((key) => (
              <option key={key.id} value={key.id}>
                {KEY_TYPE_LABELS[key.type] ?? key.type} #{key.id} ({key.fields.join(', ')})
              </option>
            ))}
          </select>
        </label>
        <label>
          関連先キー（{target?.name ?? to}）
          <select
            aria-label="関連先キー"
            value={toKey}
            disabled={busy}
            onChange={(event) => setToKey(event.target.value)}
          >
            <option value="">選択してください</option>
            {options(target, ['PK', 'SK', 'FK']).map((key) => (
              <option key={key.id} value={key.id}>
                {KEY_TYPE_LABELS[key.type] ?? key.type} #{key.id} ({key.fields.join(', ')})
              </option>
            ))}
          </select>
        </label>
        {fromKey && toKey && (
          <p role={result.type ? 'status' : 'alert'}>
            {result.type
              ? `${relationLabel(result.type)} (${result.type}): ${result.pairs.map((pair) => `${pair.from} → ${pair.to}`).join(', ')}`
              : result.diagnostics.join(' ')}
          </p>
        )}
        {error && <p role="alert">{error}</p>}
        <div className="form-actions">
          <button className="button secondary" onClick={onClose}>
            キャンセル
          </button>
          <button
            className="button primary"
            disabled={busy || !result.type}
            onClick={() => {
              if (busy) return;
              try {
                onChange(addModelRelation(document, from, fromKey, to, toKey, crypto.randomUUID()));
                onClose();
              } catch (cause) {
                setError(cause instanceof Error ? cause.message : String(cause));
              }
            }}
          >
            関連を追加
          </button>
        </div>
      </div>
    </Modal>
  );
}

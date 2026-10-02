import { useState } from 'react';
import { addRuntimeModelReference, primaryKey, type ModelDocument } from '@xtea/model';
import { Modal } from './components';

/** Existing runtime-reference creation, separate from the design relationship classifier. */
export function ModelerRuntimeReference({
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
  const [error, setError] = useState('');
  const parent = document.tables.find((table) => table.id === from);
  const child = document.tables.find((table) => table.id === to);
  return (
    <Modal title="テーブルの参照を追加" onClose={onClose} busy={busy}>
      <p>
        参照元の主キーに対応する項目を関連先へ追加します。項目名・必須条件は追加後に編集できます。
      </p>
      <p>
        <strong>{parent?.name ?? from}</strong> → <strong>{child?.name ?? to}</strong>
      </p>
      {parent && !primaryKey(parent).length && <p role="alert">参照元に主キーがありません。</p>}
      {error && <p role="alert">{error}</p>}
      <div className="form-actions">
        <button className="button secondary" disabled={busy} onClick={onClose}>
          キャンセル
        </button>
        <button
          className="button primary"
          disabled={busy || !parent || !child || !primaryKey(parent).length}
          onClick={() => {
            if (busy) return;
            try {
              onChange(addRuntimeModelReference(document, from, to, crypto.randomUUID()));
              onClose();
            } catch (cause) {
              setError(cause instanceof Error ? cause.message : String(cause));
            }
          }}
        >
          参照と項目を追加
        </button>
      </div>
    </Modal>
  );
}

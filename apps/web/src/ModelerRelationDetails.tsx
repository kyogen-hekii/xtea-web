import { useState } from 'react';
import {
  modelRelationDiagnostics,
  modelRelationTerminals,
  relationLabel,
  removeModelRelation,
  type ModelDocument,
  type ModelRelation,
} from '@xtea/model';

export function ModelerRelationDetails({
  document,
  relation,
  busy,
  onChange,
  onEdit,
}: {
  document: ModelDocument;
  relation: ModelRelation;
  busy: boolean;
  onChange: (next: ModelDocument) => void;
  onEdit: (relation: ModelRelation) => void;
}) {
  const [error, setError] = useState('');
  const diagnostics = modelRelationDiagnostics(document, relation);
  const terminals = modelRelationTerminals(document, relation);
  return (
    <section className="diagram-relation-editor" aria-label="選択した関連">
      <h3>
        {relationLabel(relation.type)} ({relation.type}) · {relation.id}
      </h3>
      <p>
        {relation.from} #{relation.attributes.TableKey1ID ?? '?'} → {relation.to} #
        {relation.attributes.TableKey2ID ?? '?'}
      </p>
      <p>
        始点 {terminals.source.cardinality} / 終点 {terminals.target.cardinality}
      </p>
      {relation.mapping && (
        <p>
          保存済み項目対応:{' '}
          {relation.mapping.pairs
            .map((pair) => `${pair.from} → ${pair.to} [${pair.domainId}]`)
            .join(', ')}
        </p>
      )}
      {diagnostics.length > 0 && (
        <div role="alert">
          {diagnostics.map((message) => (
            <p key={message}>{message}</p>
          ))}
        </div>
      )}
      {error && <p role="alert">{error}</p>}
      <div className="form-actions">
        <button className="button secondary" disabled={busy} onClick={() => onEdit(relation)}>
          関連の端点を編集
        </button>
        <button
          className="button secondary danger"
          disabled={busy}
          onClick={() => {
            if (
              busy ||
              !window.confirm(
                '関連定義とすべての図の関連表示を削除しますか？ 項目・キー・業務データは削除されません。',
              )
            )
              return;
            try {
              onChange(removeModelRelation(document, relation));
              setError('');
            } catch (cause) {
              setError(cause instanceof Error ? cause.message : String(cause));
            }
          }}
        >
          関連を削除
        </button>
      </div>
    </section>
  );
}

import { useState } from 'react';
import {
  relationLabel,
  relationshipConstraintEligibility,
  relationshipDefinitionProblems,
  relationshipExistence,
  setRelationshipConditions,
  type ModelDocument,
  type ModelRelationship,
} from '@xtea/model';
import { Modal } from './components';

export function RelationshipConditionFields({
  type,
  from,
  to,
  values,
  onChange,
  busy,
}: {
  type: string;
  from: string;
  to: string;
  values: [string, string];
  onChange: (values: [string, string]) => void;
  busy: boolean;
}) {
  return (
    <>
      <p>
        存在条件は説明文です。式・スクリプトとして実行しません。空白だけでも条件ありになります。
      </p>
      {([0, 1] as const).map((index) => (
        <label key={index}>
          {`ExistWhen${index + 1} — 端点${index + 1} (${index === 0 ? from : to}) の存在条件`}
          <textarea
            aria-label={`ExistWhen${index + 1}`}
            value={values[index]}
            disabled={busy}
            onChange={(event) =>
              onChange(
                index === 0 ? [event.target.value, values[1]] : [values[0], event.target.value],
              )
            }
          />
        </label>
      ))}
      <small>
        端点1の任意性は相手キー2のNULL可、端点2は相手キー1のNULL可も反映します。
        {type === 'FAMILY'
          ? ' 原版のキー画面では親子の条件を編集しません。ここでは両方のネイティブ属性を明示的に編集できます。'
          : type === 'REFFER'
            ? ' 原版のキー画面はExistWhen1だけを編集します。ExistWhen2もメタデータとして保持・編集できます。'
            : ''}{' '}
        NULL可と制約生成の可否は別です。
      </small>
    </>
  );
}

function ConditionDraft({
  document,
  relation,
  busy,
  onChange,
  onClose,
}: {
  document: ModelDocument;
  relation: ModelRelationship;
  busy: boolean;
  onChange: (next: ModelDocument) => void;
  onClose: () => void;
}) {
  const [values, setValues] = useState<[string, string]>([
    relation.attributes.ExistWhen1 ?? '',
    relation.attributes.ExistWhen2 ?? '',
  ]);
  const [error, setError] = useState('');
  const previewRelation = {
    ...relation,
    attributes: { ...relation.attributes, ExistWhen1: values[0], ExistWhen2: values[1] },
  };
  const eligibility = relationshipConstraintEligibility(previewRelation);
  const problems = relationshipDefinitionProblems(document).filter(
    (issue) => issue.target === relation.id,
  );
  const supported = ['FAMILY', 'REFFER', 'SUBTYPE'].includes(relation.type);
  return (
    <div className="modeler-relation-form">
      <strong>
        {relationLabel(relation.type)} ({relation.type}) — {relation.from} → {relation.to}
      </strong>
      <p>
        キー1: {relation.from} #{relation.attributes.TableKey1ID ?? '未設定'} / キー2: {relation.to}{' '}
        #{relation.attributes.TableKey2ID ?? '未設定'}
      </p>
      {problems.map((problem, index) => (
        <p role="alert" key={index}>
          {problem.message}
        </p>
      ))}
      <RelationshipConditionFields
        type={relation.type}
        from={relation.from}
        to={relation.to}
        values={values}
        onChange={setValues}
        busy={busy || !supported}
      />
      <ul aria-label="端点の存在状態">
        {relationshipExistence(document, previewRelation).map((end) => (
          <li key={end.side}>
            端点{end.side} ({end.table}):{' '}
            {end.optional === undefined ? '未解決' : end.optional ? '任意' : '必須'}
            {end.condition !== '' ? '・条件あり' : '・条件なし'} / 相手キーNULL可:{' '}
            {end.oppositeKeyNullable === undefined
              ? '未解決'
              : end.oppositeKeyNullable
                ? 'はい'
                : 'いいえ'}
          </li>
        ))}
      </ul>
      <p>
        制約候補（端点検証は別途必要）: 順方向 2→1 {eligibility.forward ? '対象' : '除外'} / 逆方向
        1→2 {eligibility.reverse ? '対象' : '除外'}
      </p>
      {error && <p role="alert">{error}</p>}
      <div className="form-actions">
        <button className="button secondary" onClick={onClose}>
          キャンセル
        </button>
        <button
          className="button primary"
          disabled={busy || !supported}
          onClick={() => {
            if (busy) return;
            try {
              onChange(setRelationshipConditions(document, relation.id, ...values));
              onClose();
            } catch (cause) {
              setError(cause instanceof Error ? cause.message : String(cause));
            }
          }}
        >
          条件を適用
        </button>
      </div>
    </div>
  );
}

export function ModelerRelationshipConditions({
  document,
  initialId,
  busy,
  onChange,
  onClose,
}: {
  document: ModelDocument;
  initialId?: string;
  busy: boolean;
  onChange: (next: ModelDocument) => void;
  onClose: () => void;
}) {
  const [index, setIndex] = useState(() =>
    Math.max(
      0,
      document.relationships.findIndex((relation) => relation.id === initialId),
    ),
  );
  const relation = document.relationships[index];
  return (
    <Modal title="関連の存在条件" onClose={onClose}>
      <div className="modeler-relation-form">
        <label>
          関連
          <select
            aria-label="条件を編集する関連"
            value={index}
            disabled={busy}
            onChange={(event) => setIndex(Number(event.target.value))}
          >
            {document.relationships.map((item, i) => (
              <option key={i} value={i}>
                {item.id}: {item.from} → {item.to} ({item.type})
              </option>
            ))}
          </select>
        </label>
        {relation ? (
          <ConditionDraft
            key={`${index}:${document.id}`}
            document={document}
            relation={relation}
            busy={busy}
            onChange={onChange}
            onClose={onClose}
          />
        ) : (
          <p>関連がありません。</p>
        )}
      </div>
    </Modal>
  );
}

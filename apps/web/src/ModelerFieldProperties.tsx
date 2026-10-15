import { useEffect, useRef, useState } from 'react';
import './modeler-fields.css';
import {
  fieldAttributeTypes,
  fieldIdentity,
  saveTableField,
  tableFieldProperties,
  type ModelDocument,
  type ModelField,
  type ModelTable,
} from '@xtea/model';

/** Local metadata draft: confirm/cancel does not save the project or apply business DDL. */
export function ModelerFieldProperties({
  document,
  table,
  field,
  busy,
  onChange,
}: {
  document: ModelDocument;
  table: ModelTable;
  field: ModelField;
  busy: boolean;
  onChange: (document: ModelDocument) => void;
}) {
  const [draft, setDraft] = useState(field);
  const [error, setError] = useState('');
  const baseline = useRef(field);
  useEffect(() => {
    const previous = baseline.current;
    baseline.current = field;
    // Reorder/name/type/domain edits must not erase pending metadata in this field form.
    setDraft((current) => ({
      ...field,
      id: current.id !== previous.id ? current.id : field.id,
      description:
        current.description !== previous.description ? current.description : field.description,
      attributes: {
        ...field.attributes,
        ...Object.fromEntries(
          Object.entries(current.attributes).filter(
            ([key, value]) => value !== previous.attributes[key],
          ),
        ),
      },
    }));
    setError('');
  }, [field]);
  const values = tableFieldProperties(table, draft);
  const setAttribute = (key: string, value: string) =>
    setDraft({ ...draft, attributes: { ...draft.attributes, [key]: value } });
  return (
    <fieldset disabled={busy} className="native-field-properties">
      <legend>フィールド属性</legend>
      <p className="muted">
        この枠の入力は「項目属性を確定」で編集モデルに反映します。設計の保存・実行への適用は別操作です。
      </p>
      <label>
        項目ID
        <input
          aria-label={field.id + ' の項目ID'}
          value={draft.id}
          onChange={(e) => setDraft({ ...draft, id: e.target.value })}
        />
      </label>
      <label>
        エイリアス
        <input
          aria-label={field.id + ' のエイリアス'}
          value={values.alias}
          onChange={(e) => setAttribute('Alias', e.target.value)}
        />
      </label>
      <label>
        属性区分
        <select
          aria-label={field.id + ' の属性区分'}
          value={values.attributeType}
          onChange={(e) => setAttribute('AttributeType', e.target.value)}
        >
          {!fieldAttributeTypes.some((type) => type === values.attributeType) && (
            <option value={values.attributeType}>不明: {values.attributeType}</option>
          )}
          {fieldAttributeTypes.map((type) => (
            <option key={type}>{type}</option>
          ))}
        </select>
      </label>
      <label>
        既定値
        <input
          aria-label={field.id + ' の既定値'}
          value={values.defaultValue}
          onChange={(e) => setAttribute('Default', e.target.value)}
        />
      </label>
      <label className="check-label">
        <input
          aria-label={field.id + ' の更新不可'}
          type="checkbox"
          checked={values.noUpdate}
          disabled={busy || values.pk}
          onChange={(e) => setAttribute('NoUpdate', String(e.target.checked))}
        />
        更新不可{values.pk && '（PKは強制）'}
      </label>
      <label className="check-label">
        <input
          aria-label={field.id + ' のモデル表示'}
          type="checkbox"
          checked={values.configuredShowOnModel}
          onChange={(e) => setAttribute('ShowOnModel', String(e.target.checked))}
        />
        モデル表示{values.pk && '（PKは設定によらず表示）'}
      </label>
      <label>
        項目説明
        <textarea
          aria-label={field.id + ' の項目説明'}
          data-modeler-search-key={
            JSON.stringify({ kind: 'field', tableId: table.id, id: field.id }) + ':description'
          }
          value={draft.description}
          onChange={(e) => setDraft({ ...draft, description: e.target.value })}
        />
      </label>
      {error && <p role="alert">{error}</p>}
      <div className="modeler-tools">
        <button
          type="button"
          className="button secondary small"
          onClick={() => {
            try {
              onChange(saveTableField(document, table.id, fieldIdentity(field), draft));
              setError('');
            } catch (e) {
              setError(String(e));
            }
          }}
        >
          項目属性を確定
        </button>
        <button
          type="button"
          className="text-button"
          onClick={() => {
            setDraft(field);
            setError('');
          }}
        >
          項目属性を取消
        </button>
      </div>
    </fieldset>
  );
}

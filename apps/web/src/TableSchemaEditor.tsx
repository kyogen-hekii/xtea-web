import { useState } from 'react';
import {
  applicationFieldTypes,
  applicationTypeProblem,
  byteaTypeFields,
  fieldWithDefinitionDimensions,
  fieldWithTypeOptions,
  optionTokens,
  primaryKey,
  recordInput,
  setTableFieldOption,
  sqliteFieldTypeConversion,
  sqliteJdbcFieldConversion,
  tableFieldOptionArguments,
  tableFieldOptionFlags,
  tableFieldOptionsBalanced,
  tableFieldOptionWarnings,
  type ModelField,
  type ModelTable,
} from '@xtea/model';

export function TableSchemaEditor({
  table,
  busy,
  onChange,
}: {
  table: ModelTable;
  busy: boolean;
  onChange: (table: ModelTable) => void;
}) {
  const [selected, setSelected] = useState(0);
  const [declaration, setDeclaration] = useState({ owner: '', type: '' });
  const index = selected < table.fields.length ? selected : 0;
  const field = table.fields[index];
  const attrs = field?.attributes;
  const optionText = attrs?.TypeOptions ?? '';
  const tokens = optionTokens(optionText);
  const malformedOptions = !tableFieldOptionsBalanced(optionText);
  const replace = (value: ModelField) =>
    onChange({
      ...table,
      fields: table.fields.map((item, ordinal) => (ordinal === index ? value : item)),
    });
  const problems = field
    ? [
        !field.virtual && applicationTypeProblem(field),
        ...tableFieldOptionWarnings(table, field),
      ].filter(Boolean)
    : [];
  const owner = JSON.stringify([table.id, field?.id]);
  const declarationText = declaration.owner === owner ? declaration.type : '';
  const mappedType =
    field && !field.domainId && (declarationText || applicationTypeProblem(field))
      ? declarationText.trimStart().startsWith('{')
        ? sqliteJdbcFieldConversion(declarationText, field)
        : sqliteFieldTypeConversion({ ...field, type: declarationText || field.type })
      : undefined;
  const companions = field ? byteaTypeFields(table, field) : [];
  const isKey = field !== undefined && primaryKey(table).includes(field.id);
  const hasDb = !!table.attributes.DB;
  const setTableAttribute = (key: string, value: string) => {
    const attributes = { ...table.attributes };
    if (value) attributes[key] = value;
    else delete attributes[key];
    onChange({ ...table, attributes });
  };
  const setFieldAttribute = (key: string, value: string) => {
    if (!field) return;
    const attributes = { ...field.attributes };
    if (value) attributes[key] = value;
    else delete attributes[key];
    replace({ ...field, attributes });
  };
  return (
    <fieldset className="field-definition-body" disabled={busy}>
      <legend>テーブル・項目の属性</legend>
      <p className="muted">
        DB実体と既存値は「未保存の変更をDBと照合」または保存後の適用画面で確認できます。
      </p>
      {hasDb && (
        <label>
          物理テーブル名（ModuleID）
          <input
            aria-label="物理テーブル名"
            value={table.attributes.ModuleID ?? ''}
            placeholder={table.id}
            onChange={(event) => setTableAttribute('ModuleID', event.target.value)}
          />
        </label>
      )}
      <label>
        更新番号項目
        <input
          value={table.attributes.UpdateCounter ?? ''}
          placeholder="UPDCOUNTER / *NONE"
          onChange={(event) => setTableAttribute('UpdateCounter', event.target.value)}
        />
      </label>
      <label className="check-label">
        <input
          type="checkbox"
          checked={table.attributes.DetailRowNumberAuto === 'T'}
          onChange={(event) =>
            setTableAttribute('DetailRowNumberAuto', event.target.checked ? 'T' : 'F')
          }
        />
        明細内連番（複合主キー末尾）
      </label>
      <label>
        編集する項目
        <select
          value={field ? String(index) : ''}
          onChange={(event) => setSelected(Number(event.target.value))}
        >
          {!field && <option value="">項目なし</option>}
          {table.fields.map((item, ordinal) => (
            <option key={ordinal} value={ordinal}>
              {item.name} ({item.id})
            </option>
          ))}
        </select>
      </label>
      {field && attrs && (
        <>
          <label>
            データ型
            <select
              value={field.type}
              disabled={!!field.domainId}
              onChange={(event) =>
                replace(fieldWithDefinitionDimensions(field, { type: event.target.value }))
              }
            >
              {[...new Set([...applicationFieldTypes, field.type])].map((type) => (
                <option key={type}>{type}</option>
              ))}
            </select>
          </label>
          {!field.domainId && (
            <label>
              DB型宣言から変換（任意）
              <input
                maxLength={512}
                value={declarationText}
                placeholder="DECIMAL(24,4)"
                onChange={(event) => setDeclaration({ owner, type: event.target.value })}
              />
              <small>JDBCのJSONも可: DATA_TYPE, TYPE_NAME, COLUMN_SIZE, DECIMAL_DIGITS</small>
            </label>
          )}
          {declarationText && !mappedType && (
            <p className="field-error">未対応の型宣言、または定義済みの桁数と一致しません。</p>
          )}
          {mappedType && (
            <button
              type="button"
              className="button secondary small"
              onClick={() => {
                replace(fieldWithDefinitionDimensions(field, mappedType));
                setDeclaration({ owner, type: '' });
              }}
            >
              {mappedType.type} に変換（
              {mappedType.size === undefined
                ? '桁数・制約を維持'
                : `${mappedType.size},${mappedType.scale}・制約を維持`}
              ）
            </button>
          )}
          <div className="two-inputs">
            {(['size', 'scale'] as const).map((dimension) => (
              <label key={dimension}>
                {dimension === 'size' ? '桁数' : '小数桁数'}
                <input
                  type="number"
                  min="0"
                  max={dimension === 'size' ? 1000000 : 100}
                  step="1"
                  disabled={!!field.domainId}
                  value={field[dimension]}
                  onChange={(event) => {
                    const value = event.target.valueAsNumber;
                    if (Number.isInteger(value) && value >= 0 && value <= Number(event.target.max))
                      replace(fieldWithDefinitionDimensions(field, { [dimension]: value }));
                  }}
                />
              </label>
            ))}
          </div>
          <label className="check-label">
            <input
              type="checkbox"
              checked={!field.nullable}
              onChange={(event) =>
                replace(fieldWithDefinitionDimensions(field, { nullable: !event.target.checked }))
              }
            />
            必須（NULL不可）
          </label>
          <label className="check-label">
            <input
              type="checkbox"
              checked={attrs.NoUpdate === 'T'}
              onChange={(event) => setFieldAttribute('NoUpdate', event.target.checked ? 'T' : 'F')}
            />
            更新不可（NoUpdate）
          </label>
          {isKey && (
            <p className="muted">主キーは更新できません。物理項目として定義してください。</p>
          )}
          <label>
            列の表示名（ColumnName）
            <input
              value={attrs.ColumnName ?? ''}
              onChange={(event) => setFieldAttribute('ColumnName', event.target.value)}
            />
          </label>
          {hasDb && (
            <label>
              物理項目名（PhysicalID）
              <input
                aria-label="物理項目名"
                value={attrs.PhysicalID ?? ''}
                placeholder={field.id}
                onChange={(event) => setFieldAttribute('PhysicalID', event.target.value)}
              />
            </label>
          )}
          {field.type === 'BYTEA' && (
            <label>
              BYTEA型項目
              <select
                aria-label="BYTEA型項目"
                value={attrs.ByteaTypeField ?? ''}
                onChange={(event) => setFieldAttribute('ByteaTypeField', event.target.value)}
              >
                <option value="">指定なし</option>
                {attrs.ByteaTypeField &&
                  !companions.some((item) => item.id === attrs.ByteaTypeField) && (
                    <option disabled value={attrs.ByteaTypeField}>
                      {attrs.ByteaTypeField}（無効・保持中）
                    </option>
                  )}
                {companions.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name} ({item.id})
                  </option>
                ))}
              </select>
              <small>ファイル拡張子を保持する同一テーブルの文字項目です。</small>
            </label>
          )}
          <details className="field-definition">
            <summary>型オプション（TypeOptions）</summary>
            <div className="field-definition-body">
              {tableFieldOptionFlags.map((flag) => (
                <label key={flag} className="check-label">
                  <input
                    type="checkbox"
                    disabled={malformedOptions}
                    checked={flag === 'VIRTUAL' ? field.virtual : tokens.includes(flag)}
                    onChange={(event) =>
                      replace(setTableFieldOption(field, flag, event.target.checked))
                    }
                  />
                  {flag}
                </label>
              ))}
              {tableFieldOptionArguments.map((name) => (
                <label key={name}>
                  {name}
                  <input
                    disabled={malformedOptions}
                    value={
                      tokens
                        .find((token) => token.startsWith(name + '(') && token.endsWith(')'))
                        ?.slice(name.length + 1, -1) ?? ''
                    }
                    onChange={(event) =>
                      replace(setTableFieldOption(field, name, event.target.value))
                    }
                  />
                </label>
              ))}
              <label>
                型オプションの原文
                <input
                  value={attrs.TypeOptions ?? ''}
                  onChange={(event) => replace(fieldWithTypeOptions(field, event.target.value))}
                />
              </label>
              <small>
                認識されない指定も保有します。原文入力では VIRTUAL 指定と仮想状態が連動します。
              </small>
            </div>
          </details>
          <p className="muted">
            {field.virtual
              ? '仮想項目: DB列を作らず、スクリプト等で値を設定します。'
              : '物理項目: DB列と照合します。'}
            {' 単票での既定入力: ' +
              recordInput(field, { source: field.id, caption: '', options: '', visible: true })
                .kind}
          </p>
          {problems.length > 0 && (
            <ul aria-label="項目の診断">
              {problems.map((message, ordinal) => (
                <li key={ordinal}>{message}</li>
              ))}
            </ul>
          )}
        </>
      )}
    </fieldset>
  );
}

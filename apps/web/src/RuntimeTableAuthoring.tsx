import { useLayoutEffect, useRef, useState } from 'react';
import {
  addTableField,
  canMoveTableField,
  deleteTableField,
  fieldIdentity,
  moveTableField,
  newField,
  newTable,
  primaryKey,
  type ModelDocument,
  type ModelTable,
} from '@xtea/model';
import { errorMessage } from './api';
import { LiveStatus } from './components';

export function RuntimeTableAuthoring({
  document,
  selected,
  disabled,
  onSelect,
  onChange,
}: {
  document: ModelDocument;
  selected: string;
  disabled: boolean;
  onSelect: (id: string) => void;
  onChange: (next: ModelDocument) => void;
}) {
  const [error, setError] = useState('');
  const [announcement, setAnnouncement] = useState('');
  const newTableName = useRef<HTMLInputElement>(null);
  const focusNew = useRef(false);
  const addField = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (focusNew.current && newTableName.current) {
      focusNew.current = false;
      newTableName.current.focus();
    }
  }, [selected]);
  const matches = document.tables.filter((table) => table.id === selected);
  const table = matches.length === 1 ? matches[0] : undefined;
  function update(value: ModelTable) {
    onChange({
      ...document,
      tables: document.tables.map((item) => (item === table ? value : item)),
    });
  }
  function add() {
    if (document.tables.length >= 2000) {
      setError('テーブル数の上限（2000）です。');
      return;
    }
    let n = document.tables.length + 1;
    while (document.tables.some((item) => item.id === 'TABLE_' + n)) n++;
    const value = newTable('TABLE_' + n, '新しいテーブル', document.tables.length);
    value.fields = [{ ...newField('ID', '識別子'), nullable: false }];
    value.keys = [{ type: 'PK', fields: ['ID'] }];
    focusNew.current = true;
    setAnnouncement(`${value.id} を下書きに追加しました。`);
    onChange({ ...document, tables: [...document.tables, value] });
    onSelect(value.id);
    setError('');
  }
  function action(operation: () => ModelDocument) {
    try {
      onChange(operation());
      setError('');
      return true;
    } catch (cause) {
      setError(errorMessage(cause));
      return false;
    }
  }
  const withAttribute = (attributes: Record<string, string>, name: string, value: string) => {
    const next = { ...attributes };
    if (value) next[name] = value;
    else delete next[name];
    return next;
  };
  return (
    <details className="field-definition">
      <summary>実行テーブルと物理項目を編集</summary>
      <fieldset disabled={disabled}>
        <LiveStatus message={announcement} />
        <button type="button" className="button secondary" onClick={add}>
          実行テーブルを追加
        </button>
        {error && (
          <p className="field-error" role="alert">
            {error}
          </p>
        )}
        {document.tables.length > 0 && (
          <label>
            実行テーブル
            <select
              value={selected}
              onChange={(event) => {
                onSelect(event.target.value);
                setError('');
              }}
            >
              {document.tables.map((item, index) => (
                <option key={index} value={item.id}>
                  {item.id} / {item.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {!table && matches.length > 1 && (
          <p className="field-error">IDが重複しているため編集できません。</p>
        )}
        {table && (
          <>
            <label>
              実行テーブル名
              <input
                ref={newTableName}
                value={table.name}
                maxLength={240}
                onChange={(event) => update({ ...table, name: event.target.value })}
              />
            </label>
            <label>
              実行テーブルの説明
              <textarea
                value={table.description}
                maxLength={20000}
                onChange={(event) => update({ ...table, description: event.target.value })}
              />
            </label>
            <label>
              実行テーブルの所属
              <select
                value={table.group}
                onChange={(event) => update({ ...table, group: event.target.value })}
              >
                <option value="">（所属なし）</option>
                {table.group && !document.groups.some((group) => group.id === table.group) && (
                  <option value={table.group}>{table.group}（未定義）</option>
                )}
                {document.groups.map((group, index) => (
                  <option key={index} value={group.id}>
                    {group.id} / {group.name}
                  </option>
                ))}
              </select>
            </label>
            {!table.attributes.DB && (
              <label>
                ModuleID（旧形式出力）
                <input
                  value={table.attributes.ModuleID ?? ''}
                  maxLength={128}
                  onChange={(event) =>
                    update({
                      ...table,
                      attributes: withAttribute(table.attributes, 'ModuleID', event.target.value),
                    })
                  }
                />
                <small>
                  メインSQLiteの割当名はWebで管理します。この値は既存の物理表を選びません。
                </small>
              </label>
            )}
            <p>
              型・制約・キー・参照・DB接続先は「キー・参照を編集」、IDの変更と移行元指定はモデル設計・「DB移行の明示指定」で行います。
            </p>
            <button
              type="button"
              className="button secondary"
              ref={addField}
              onClick={() => {
                if (action(() => addTableField(document, table.id)))
                  setAnnouncement(`実行項目を追加しました（${table.fields.length + 1} 件）。`);
              }}
            >
              実行項目を追加
            </button>
            {table.fields.map((field, index) => {
              const change = (next: typeof field) =>
                update({
                  ...table,
                  fields: table.fields.map((item) => (item === field ? next : item)),
                });
              const unique = table.fields.filter((item) => item.id === field.id).length === 1;
              return (
                <details key={field.sourceNodeId ?? (unique ? field.id : index)}>
                  <summary>
                    {field.id} / {field.name}
                  </summary>
                  <label>
                    {field.id} 項目名
                    <input
                      value={field.name}
                      maxLength={240}
                      onChange={(event) => change({ ...field, name: event.target.value })}
                    />
                  </label>
                  <label>
                    {field.id} 項目説明
                    <textarea
                      value={field.description}
                      maxLength={20000}
                      onChange={(event) => change({ ...field, description: event.target.value })}
                    />
                  </label>
                  <label>
                    {field.id} Default
                    <input
                      value={field.attributes.Default ?? ''}
                      onChange={(event) =>
                        change({
                          ...field,
                          attributes: withAttribute(
                            field.attributes,
                            'Default',
                            event.target.value,
                          ),
                        })
                      }
                    />
                  </label>
                  {(['up', 'down'] as const).map((direction) => (
                    <button
                      key={direction}
                      type="button"
                      className="text-button"
                      disabled={!unique || !canMoveTableField(table, field.id, direction)}
                      onClick={() => update(moveTableField(table, field.id, direction, 'Order'))}
                    >
                      {field.id} を{direction === 'up' ? '上' : '下'}へ移動
                    </button>
                  ))}
                  <button
                    type="button"
                    className="text-button"
                    disabled={!unique || primaryKey(table).includes(field.id)}
                    onClick={() => {
                      if (
                        window.confirm(
                          field.id + ' を下書きから削除しますか？DBは次の適用まで変更しません。',
                        )
                      ) {
                        if (
                          action(() => deleteTableField(document, table.id, fieldIdentity(field)))
                        ) {
                          setAnnouncement(`${field.id} を下書きから削除しました。`);
                          addField.current?.focus();
                        }
                      }
                    }}
                  >
                    実行項目を削除: {field.id}
                  </button>
                </details>
              );
            })}
          </>
        )}
      </fieldset>
    </details>
  );
}

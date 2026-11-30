import { useState } from 'react';
import type { ModelDocument } from '@xtea/model';

function renameAttributes(attributes: Record<string, string>, from: string) {
  const next = { ...attributes };
  if (from) {
    next.WebRenameFrom = from;
    next.WebRenameOperation = crypto.randomUUID();
  } else {
    delete next.WebRenameFrom;
    delete next.WebRenameOperation;
  }
  return next;
}

/** Explicit source mappings, never guessed from similar names or record values. */
export function ApplicationMigrationOptions({
  document,
  disabled,
  onChange,
}: {
  document: ModelDocument;
  disabled: boolean;
  onChange: (next: ModelDocument) => void;
}) {
  const [selected, setSelected] = useState('');
  const table = document.tables.find((table) => table.id === selected) ?? document.tables[0];
  if (!table) return null;
  const changeTableAttributes = (attributes: Record<string, string>) =>
    onChange({
      ...document,
      tables: document.tables.map((item) => (item === table ? { ...table, attributes } : item)),
    });
  const changeFieldAttributes = (id: string, attributes: Record<string, string>) =>
    onChange({
      ...document,
      tables: document.tables.map((item) =>
        item === table
          ? {
              ...table,
              fields: table.fields.map((field) =>
                field.id === id ? { ...field, attributes } : field,
              ),
            }
          : item,
      ),
    });
  return (
    <details className="definition-issues">
      <summary>DB移行の明示指定（改名・追加項目の初期値）</summary>
      <p>
        改名前のIDを明示してください。似た名前から推測しません。適用済みの指定は再実行しません。同じ元IDを使う新たな入替は「新しい改名操作として再指定」で明示してください。初期値はSQL式ではなく型に合う文字列です。既存のNULL値は初期値で置換しません。保存・差分確認までDBは変更しません。
      </p>
      <label>
        移行対象テーブル
        <select
          aria-label="移行対象テーブル"
          value={table.id}
          disabled={disabled}
          onChange={(event) => setSelected(event.target.value)}
        >
          {document.tables.map((item) => (
            <option key={item.id} value={item.id}>
              {item.id} / {item.name}
            </option>
          ))}
        </select>
      </label>
      {table.attributes.DB &&
        /^jdbc:postgresql:/i.test(
          document.editorSystem?.subDBs.find(
            (entry) => (entry.attributes.ID ?? entry.id) === table.attributes.DB,
          )?.attributes.Name ?? '',
        ) && (
          <label>
            <input
              type="checkbox"
              disabled={disabled}
              checked={table.attributes.WebExternalAlter === 'true'}
              onChange={(event) => {
                const attributes = { ...table.attributes };
                if (event.target.checked) attributes.WebExternalAlter = 'true';
                else delete attributes.WebExternalAlter;
                changeTableAttributes(attributes);
              }}
            />
            PostgreSQLの既存物理列・副キーの変更を差分に含める
          </label>
        )}
      <label>
        改名前のテーブルID
        <input
          aria-label="改名前のテーブルID"
          disabled={disabled}
          value={table.attributes.WebRenameFrom ?? ''}
          onChange={(event) =>
            changeTableAttributes(renameAttributes(table.attributes, event.target.value))
          }
        />
      </label>
      {table.attributes.WebRenameFrom && (
        <button
          type="button"
          className="button"
          disabled={disabled}
          onClick={() =>
            changeTableAttributes(
              renameAttributes(table.attributes, table.attributes.WebRenameFrom!),
            )
          }
        >
          新しい改名操作として再指定: {table.id}
        </button>
      )}
      {table.fields
        .filter((field) => !field.virtual)
        .map((field) => (
          <fieldset key={field.id} disabled={disabled}>
            <legend>
              {field.id} / {field.name}
            </legend>
            <label>
              改名前の項目ID
              <input
                aria-label={field.id + ' 改名前の項目ID'}
                value={field.attributes.WebRenameFrom ?? ''}
                onChange={(event) =>
                  changeFieldAttributes(
                    field.id,
                    renameAttributes(field.attributes, event.target.value),
                  )
                }
              />
            </label>
            {field.attributes.WebRenameFrom && (
              <button
                type="button"
                className="button"
                onClick={() =>
                  changeFieldAttributes(
                    field.id,
                    renameAttributes(field.attributes, field.attributes.WebRenameFrom!),
                  )
                }
              >
                新しい改名操作として再指定: {field.id}
              </button>
            )}
            <label>
              <input
                type="checkbox"
                aria-label={field.id + ' 初期値を指定'}
                checked={field.attributes.WebDefault !== undefined}
                onChange={(event) => {
                  const attributes = { ...field.attributes };
                  if (event.target.checked) attributes.WebDefault = '';
                  else delete attributes.WebDefault;
                  onChange({
                    ...document,
                    tables: document.tables.map((item) =>
                      item === table
                        ? {
                            ...table,
                            fields: table.fields.map((item) =>
                              item === field ? { ...field, attributes } : item,
                            ),
                          }
                        : item,
                    ),
                  });
                }}
              />
              初期値を指定
            </label>
            {field.attributes.WebDefault !== undefined && (
              <label>
                初期値
                <input
                  aria-label={field.id + ' 初期値'}
                  value={field.attributes.WebDefault}
                  onChange={(event) =>
                    onChange({
                      ...document,
                      tables: document.tables.map((item) =>
                        item === table
                          ? {
                              ...table,
                              fields: table.fields.map((item) =>
                                item === field
                                  ? {
                                      ...field,
                                      attributes: {
                                        ...field.attributes,
                                        WebDefault: event.target.value,
                                      },
                                    }
                                  : item,
                              ),
                            }
                          : item,
                      ),
                    })
                  }
                />
              </label>
            )}
          </fieldset>
        ))}
    </details>
  );
}

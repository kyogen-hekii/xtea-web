import { useState } from 'react';
import { newFunction, type ModelDocument, type ModelFunction, type ScreenField } from '@xtea/model';
import { Icon } from './components';

export function DefinitionEditor({
  document,
  onChange,
}: {
  document: ModelDocument;
  onChange: (document: ModelDocument) => void;
}) {
  const [selected, setSelected] = useState(document.functions[0]?.id ?? '');
  const [tableId, setTableId] = useState(document.tables[0]?.id ?? '');
  const [query, setQuery] = useState('');
  const fn = document.functions.find((item) => item.id === selected);
  function replace(value: ModelFunction) {
    onChange({
      ...document,
      functions: document.functions.map((item) => (item.id === value.id ? value : item)),
    });
  }
  function add(type: string) {
    const table = document.tables.find((item) => item.id === tableId);
    if (!table) return;
    let index = document.functions.length + 1;
    while (document.functions.some((item) => item.id === 'FUNCTION_' + index)) index++;
    const created = newFunction('FUNCTION_' + index, table, type);
    onChange({ ...document, functions: [...document.functions, created] });
    setSelected(created.id);
  }
  return (
    <section>
      <div className="studio-toolbar">
        <div>
          <p className="eyebrow">EDITOR</p>
          <h2>実行する仕様をつくる</h2>
          <p className="muted">一覧や入力画面の定義を、共通の実行エンジンが読み取ります。</p>
        </div>
      </div>
      <div className="editor-create">
        <select
          aria-label="画面の使用テーブル"
          value={tableId}
          onChange={(event) => setTableId(event.target.value)}
        >
          <option value="">テーブルを選択</option>
          {document.tables.map((table) => (
            <option key={table.id} value={table.id}>
              {table.name}
            </option>
          ))}
        </select>
        <button className="button secondary" onClick={() => add('XF100')} disabled={!tableId}>
          <Icon name="plus" />
          一覧を作る
        </button>
        <button className="button secondary" onClick={() => add('XF200')} disabled={!tableId}>
          <Icon name="plus" />
          入力画面を作る
        </button>
      </div>
      <div className="editor-panels">
        <aside className="function-browser">
          <input
            aria-label="機能を検索"
            placeholder="機能名・IDで検索…"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          {document.functions
            .filter((item) =>
              (item.name + item.id + item.type).toLowerCase().includes(query.toLowerCase()),
            )
            .map((item) => (
              <button
                key={item.id}
                className={selected === item.id ? 'selected' : ''}
                onClick={() => setSelected(item.id)}
              >
                <strong>{item.name}</strong>
                <span>
                  <code>{item.id}</code>
                  <small>{item.type}</small>
                </span>
              </button>
            ))}
        </aside>
        {fn ? (
          <div className="function-editor">
            <div className="two-inputs">
              <label>
                機能名
                <input
                  aria-label="機能名"
                  value={fn.name}
                  onChange={(event) => replace({ ...fn, name: event.target.value })}
                />
              </label>
              <label>
                機能タイプ
                <select
                  value={fn.type}
                  onChange={(event) => replace({ ...fn, type: event.target.value })}
                >
                  {['XF000', 'XF100', 'XF110', 'XF200', 'XF290', 'XF300', 'XF310', 'XF390'].map(
                    (type) => (
                      <option key={type}>{type}</option>
                    ),
                  )}
                </select>
              </label>
            </div>
            <p className="muted">
              <code>{fn.id}</code> /{' '}
              {document.tables.find((table) => table.id === fn.table)?.name ?? fn.table}
            </p>
            <FieldList
              title="一覧の表示項目"
              document={document}
              fn={fn}
              fields={fn.columns}
              onChange={(columns) => replace({ ...fn, columns })}
            />
            <FieldList
              title="入力・詳細の項目"
              document={document}
              fn={fn}
              fields={fn.fields}
              onChange={(fields) => replace({ ...fn, fields })}
            />
            <FieldList
              title="検索項目"
              document={document}
              fn={fn}
              fields={fn.filters}
              onChange={(filters) => replace({ ...fn, filters })}
              search
            />
            <h3>操作と呼び出し</h3>
            {fn.buttons.map((button, index) => (
              <div className="two-inputs" key={index}>
                <label>
                  ボタン名
                  <input
                    value={button.caption}
                    onChange={(event) =>
                      replace({
                        ...fn,
                        buttons: fn.buttons.map((item, i) =>
                          i === index ? { ...button, caption: event.target.value } : item,
                        ),
                      })
                    }
                  />
                </label>
                <label>
                  動作
                  <input
                    value={button.action}
                    onChange={(event) =>
                      replace({
                        ...fn,
                        buttons: fn.buttons.map((item, i) =>
                          i === index ? { ...button, action: event.target.value } : item,
                        ),
                      })
                    }
                  />
                </label>
              </div>
            ))}
            <button
              className="button secondary small"
              onClick={() =>
                replace({ ...fn, buttons: [...fn.buttons, { caption: '開く', action: 'CALL()' }] })
              }
            >
              ボタンを追加
            </button>
            <h3>メニューへの登録</h3>
            {document.menus.map((menu) => (
              <label key={menu.id} className="check-label">
                <input
                  type="checkbox"
                  checked={menu.functions.includes(fn.id)}
                  onChange={(event) =>
                    onChange({
                      ...document,
                      menus: document.menus.map((item) =>
                        item.id === menu.id
                          ? {
                              ...menu,
                              functions: event.target.checked
                                ? [...menu.functions, fn.id]
                                : menu.functions.filter((id) => id !== fn.id),
                            }
                          : item,
                      ),
                    })
                  }
                />
                {menu.name}
              </label>
            ))}
            <button
              className="button secondary small"
              onClick={() =>
                onChange({
                  ...document,
                  menus: [
                    ...document.menus,
                    {
                      id: crypto.randomUUID(),
                      name: 'メニュー ' + (document.menus.length + 1),
                      functions: [fn.id],
                    },
                  ],
                })
              }
            >
              メニューを追加
            </button>
            <h3>機能のルール</h3>
            {fn.scripts.map((script) => (
              <label key={script.id}>
                {script.name || script.event}
                <textarea
                  className="code-editor"
                  value={script.text}
                  onChange={(event) =>
                    replace({
                      ...fn,
                      scripts: fn.scripts.map((item) =>
                        item.id === script.id ? { ...script, text: event.target.value } : item,
                      ),
                    })
                  }
                />
              </label>
            ))}
            <details>
              <summary>保持している元の設定</summary>
              <pre>{JSON.stringify(fn.attributes, null, 2)}</pre>
            </details>
            <button
              className="text-button danger"
              onClick={() => {
                if (window.confirm('この機能定義を削除しますか？'))
                  onChange({
                    ...document,
                    functions: document.functions.filter((item) => item.id !== fn.id),
                    menus: document.menus.map((menu) => ({
                      ...menu,
                      functions: menu.functions.filter((id) => id !== fn.id),
                    })),
                  });
              }}
            >
              機能を削除
            </button>
          </div>
        ) : (
          <div className="inspector-empty">
            <Icon name="monitor" size={32} />
            <h3>一覧・入力画面を作成</h3>
            <p>使用するテーブルを選んで、画面の定義を追加してください。</p>
          </div>
        )}
      </div>
    </section>
  );
}
function FieldList({
  title,
  document,
  fn,
  fields,
  onChange,
  search = false,
}: {
  title: string;
  document: ModelDocument;
  fn: ModelFunction;
  fields: ScreenField[];
  onChange: (fields: ScreenField[]) => void;
  search?: boolean;
}) {
  const table = document.tables.find((table) => table.id === fn.table);
  const options = table
    ? [
        ...table.fields.map((field) => ({ source: table.id + '.' + field.id, name: field.name })),
        ...table.references.flatMap(
          (ref) =>
            document.tables
              .find((item) => item.id === ref.target)
              ?.fields.map((field) => ({
                source: (ref.alias || ref.target) + '.' + field.id,
                name: field.name,
              })) ?? [],
        ),
      ]
    : [];
  function move(index: number, offset: number) {
    const next = [...fields];
    const value = next.splice(index, 1)[0]!;
    next.splice(index + offset, 0, value);
    onChange(next);
  }
  return (
    <div className="screen-fields" role="region" aria-label={title}>
      <h3>{title}</h3>
      {fields.map((field, index) => (
        <div className="screen-field-row" key={index}>
          <input
            type="checkbox"
            aria-label={field.source + ' を表示'}
            checked={field.visible}
            onChange={(event) =>
              onChange(
                fields.map((item, i) =>
                  i === index ? { ...field, visible: event.target.checked } : item,
                ),
              )
            }
          />
          <div>
            <strong>
              {options.find((item) => item.source === field.source)?.name ?? field.source}
            </strong>
            <code>{field.source}</code>
          </div>
          <input
            aria-label={field.source + ' の見出し'}
            placeholder="元の項目名"
            value={field.caption}
            onChange={(event) =>
              onChange(
                fields.map((item, i) =>
                  i === index ? { ...field, caption: event.target.value } : item,
                ),
              )
            }
          />
          <button
            className="icon-button"
            aria-label={field.source + ' を上へ'}
            disabled={!index}
            onClick={() => move(index, -1)}
          >
            <Icon name="up" />
          </button>
          <button
            className="icon-button"
            aria-label={field.source + ' を下へ'}
            disabled={index === fields.length - 1}
            onClick={() => move(index, 1)}
          >
            <Icon name="down" />
          </button>
          <button
            className="icon-button"
            aria-label={field.source + ' を削除'}
            onClick={() => onChange(fields.filter((_, i) => i !== index))}
          >
            <Icon name="close" />
          </button>
        </div>
      ))}
      <select
        aria-label={title + 'を追加'}
        value=""
        onChange={(event) => {
          if (event.target.value)
            onChange([
              ...fields,
              {
                source: event.target.value,
                caption: '',
                options: search ? 'SCAN' : '',
                visible: true,
              },
            ]);
        }}
      >
        <option value="">項目を追加…</option>
        {options
          .filter((item) => !fields.some((field) => field.source === item.source))
          .map((option) => (
            <option key={option.source} value={option.source}>
              {option.name} ({option.source})
            </option>
          ))}
      </select>
    </div>
  );
}

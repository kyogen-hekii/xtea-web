import { ButtonEditor } from './ButtonEditor';
import { useEffect, useState } from 'react';
import {
  newFunction,
  definitionSearchKey,
  resolveDefinitionSearchMatch,
  type DefinitionSearchMatch,
  buttonDefinitions,
  newDetail,
  primaryKey,
  functionFixedWhere,
  type ModelDocument,
  type ModelFunction,
  type ScreenField,
} from '@xtea/model';
import { Icon } from './components';
import { ScriptEditor } from './ScriptEditor';
import { DetailCallEditor } from './DetailCallEditor';
import { MenuEditor } from './MenuEditor';
import { DefinitionDiagnostics } from './DefinitionDiagnostics';
import { DefinitionBookmarks } from './DefinitionBookmarks';
import { DefinitionSearch } from './DefinitionSearch';
import { DefinitionNameReplace } from './DefinitionNameReplace';

export function DefinitionEditor({
  document,
  externalRevision,
  busy = false,
  onChange,
}: {
  document: ModelDocument;
  /** 読込・取込・文書切替など、編集以外で定義が置き換えられた回数。 */
  externalRevision: number;
  /** 保存・適用など、Studio全体の処理中。スクリプトの構文検査は待たせる。 */
  busy?: boolean;
  onChange: (document: ModelDocument) => void;
}) {
  const [selected, setSelected] = useState(document.functions[0]?.id ?? '');
  const [tableId, setTableId] = useState(document.tables[0]?.id ?? '');
  const [inspectedTableId, setInspectedTableId] = useState('');
  const [query, setQuery] = useState('');
  const [target, setTarget] = useState<{
    query: string;
    match: DefinitionSearchMatch;
    revision: number;
  }>();
  useEffect(() => {
    if (!target) return;
    // A click is a one-shot request, never a persistent focus binding to the draft.
    const consume = () => setTarget((current) => (current === target ? undefined : current));
    if (
      busy ||
      target.revision !== externalRevision ||
      !resolveDefinitionSearchMatch(document, target.query, target.match)
    ) {
      consume();
      return;
    }
    const timer = window.setTimeout(() => {
      if (
        !busy &&
        target.revision === externalRevision &&
        resolveDefinitionSearchMatch(document, target.query, target.match)
      ) {
        const key = definitionSearchKey(target.match.owner, target.match.attribute);
        const control = Array.from(
          window.document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
            '[data-definition-search-key]',
          ),
        ).find(
          (element) =>
            !element.disabled &&
            element.dataset.definitionSearchKey === key &&
            element.value === target.match.snapshot,
        );
        if (control) {
          control.closest('details')?.setAttribute('open', '');
          control.focus();
          control.setSelectionRange(target.match.start, target.match.end);
          control.scrollIntoView({ block: 'nearest' });
        }
      }
      consume();
    }, 30);
    return () => window.clearTimeout(timer);
  }, [document, target, busy, externalRevision]);
  function searchNavigate(searchQuery: string, match: DefinitionSearchMatch) {
    if (busy || !resolveDefinitionSearchMatch(document, searchQuery, match)) return;
    setTarget({ query: searchQuery, match, revision: externalRevision });
    const owner = match.owner;
    setQuery('');
    setSelected(
      owner.kind === 'menu'
        ? ''
        : owner.kind === 'function'
          ? owner.id
          : owner.kind === 'detail'
            ? owner.functionId
            : owner.parent === 'table'
              ? ''
              : (owner.functionId ?? owner.parentId),
    );
  }
  const fn = document.functions.find((item) => item.id === selected);
  const menus = document.menus;
  const inspectedTable = document.tables.find((table) => table.id === inspectedTableId);
  function navigate(location: { kind: 'function' | 'menu' | 'table'; id: string }) {
    if (location.kind === 'function') {
      setQuery('');
      setSelected(location.id);
      requestAnimationFrame(() =>
        globalThis.document
          .getElementById('definition-function-editor')
          ?.scrollIntoView({ block: 'nearest' }),
      );
    } else if (location.kind === 'table') {
      if (!document.tables.some((table) => table.id === location.id)) return;
      setInspectedTableId(location.id);
      requestAnimationFrame(() =>
        globalThis.document.getElementById('definition-table-inspector')?.focus(),
      );
    } else {
      const card = [...globalThis.document.querySelectorAll<HTMLElement>('.menu-editor-card')].find(
        (item) => item.dataset.menuId === location.id,
      );
      const input = card?.querySelector<HTMLInputElement>('input[data-menu-name]');
      input?.scrollIntoView({ block: 'nearest' });
      input?.focus();
    }
  }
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
      <details className="field-definition">
        <summary>採番の設定</summary>
        <div className="field-definition-body">
          <label>
            採番制御テーブル
            <select
              aria-label="採番制御テーブル"
              value={document.attributes.NumberingTable ?? ''}
              onChange={(event) =>
                onChange({
                  ...document,
                  attributes: { ...document.attributes, NumberingTable: event.target.value },
                })
              }
            >
              <option value="">使用しない</option>
              {document.tables.map((table) => (
                <option key={table.id} value={table.id}>
                  {table.name}（{table.id}）
                </option>
              ))}
            </select>
          </label>
          <p className="muted">
            接頭辞・次の番号・桁数は、このテーブルの各採番IDに設定します。自動で番号を付ける項目には「モデルを設計」で採番IDを指定してください。
          </p>
        </div>
      </details>
      <details className="field-definition">
        <summary>区分の設定</summary>
        <div className="field-definition-body">
          <label>
            区分テーブル
            <select
              aria-label="区分テーブル"
              value={document.attributes.UserVariantsTable ?? ''}
              onChange={(event) =>
                onChange({
                  ...document,
                  attributes: { ...document.attributes, UserVariantsTable: event.target.value },
                })
              }
            >
              <option value="">使用しない</option>
              {document.tables.map((table) => (
                <option key={table.id} value={table.id}>
                  {table.name}（{table.id}）
                </option>
              ))}
            </select>
          </label>
          <p className="muted">
            区分ID・コード・表示名・並び順をこのテーブルで管理します。各項目の区分IDは「モデルを設計」で設定します。
          </p>
        </div>
      </details>
      <DefinitionBookmarks
        key={externalRevision}
        documentId={document.id}
        ownerIds={document.functions.map((item) => item.id)}
        selectedId={selected}
        busy={busy}
        kind="実行定義の機能"
        onSelect={(id) => {
          setQuery('');
          setSelected(id);
        }}
        focusEditor={() =>
          window.document.querySelector('#definition-function-editor input[aria-label="機能名"]')
        }
      />
      <DefinitionSearch
        document={document}
        onNavigate={searchNavigate}
        onQueryChange={() => setTarget(undefined)}
      />
      <DefinitionNameReplace
        document={document}
        externalRevision={externalRevision}
        busy={busy}
        onChange={onChange}
      />
      <DefinitionDiagnostics document={document} onNavigate={navigate} />
      {inspectedTable && (
        <section
          id="definition-table-inspector"
          className="definition-table-inspector"
          aria-label={`${inspectedTable.id} テーブル定義（読み取り専用）`}
          tabIndex={-1}
        >
          <h3>
            {inspectedTable.name}（{inspectedTable.id}）
          </h3>
          <p className="muted">
            編集中の下書きにあるテーブル定義とスクリプトです。ここでは変更・保存・適用できません。
          </p>
          <pre>{JSON.stringify(inspectedTable, null, 2)}</pre>
        </section>
      )}
      <MenuEditor document={document} busy={busy} onChange={onChange} />
      <div className="editor-create">
        <select
          id="definition-table-select"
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
        <button className="button secondary" onClick={() => add('XF300')} disabled={!tableId}>
          見出し・明細を作る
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
          <div className="function-editor" id="definition-function-editor">
            <div className="two-inputs">
              <label>
                機能名
                <input
                  aria-label="機能名"
                  data-definition-search-key={definitionSearchKey(
                    { kind: 'function', id: fn.id },
                    'name',
                  )}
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
            <label>
              固定検索条件
              <textarea
                aria-label="固定検索条件"
                data-definition-search-key={definitionSearchKey(
                  { kind: 'function', id: fn.id },
                  'FixedWhere',
                )}
                rows={3}
                placeholder="項目ID = '値' AND 別の項目ID >= 10"
                value={functionFixedWhere(fn)}
                onChange={(event) =>
                  replace({
                    ...fn,
                    attributes: { ...fn.attributes, FixedWhere: event.target.value },
                  })
                }
              />
              <small className="muted">
                検索欄では解除されない条件です。使用テーブルの物理項目を指定します。
                見出し・明細画面では見出しに適用します。空欄なら制限しません。
              </small>
            </label>
            {fn.type === 'XF200' && (
              <section aria-label="登録後の動作">
                <h3>登録後の動作</h3>
                <label className="check-label">
                  <input
                    type="checkbox"
                    checked={fn.attributes.ContinueAdd === 'T'}
                    onChange={(event) =>
                      replace({
                        ...fn,
                        attributes: {
                          ...fn.attributes,
                          ContinueAdd: event.target.checked ? 'T' : 'F',
                        },
                      })
                    }
                  />
                  登録後に続けて入力する
                </label>
                <label>
                  登録後に開く機能
                  <select
                    aria-label="登録後に開く機能"
                    value={fn.attributes.FunctionAfterInsert ?? ''}
                    onChange={(event) =>
                      replace({
                        ...fn,
                        attributes: { ...fn.attributes, FunctionAfterInsert: event.target.value },
                      })
                    }
                  >
                    <option value="">指定なし</option>
                    {fn.attributes.FunctionAfterInsert &&
                      !document.functions.some(
                        (item) => item.id === fn.attributes.FunctionAfterInsert,
                      ) && (
                        <option value={fn.attributes.FunctionAfterInsert}>
                          {fn.attributes.FunctionAfterInsert}（定義なし）
                        </option>
                      )}
                    {document.functions.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.name} ({item.id})
                      </option>
                    ))}
                  </select>
                  <small className="muted">
                    指定した場合は連続入力より優先し、登録を保存してから開きます。
                  </small>
                </label>
                <label>
                  入力時の案内
                  <textarea
                    aria-label="入力時の案内"
                    data-definition-search-key={definitionSearchKey(
                      { kind: 'function', id: fn.id },
                      'InitialMsg',
                    )}
                    rows={2}
                    value={fn.attributes.InitialMsg ?? ''}
                    onChange={(event) =>
                      replace({
                        ...fn,
                        attributes: { ...fn.attributes, InitialMsg: event.target.value },
                      })
                    }
                  />
                </label>
              </section>
            )}
            {!['XF300', 'XF310'].includes(fn.type) && (
              <FieldList
                title="一覧の表示項目"
                document={document}
                fn={fn}
                fields={fn.columns}
                onChange={(columns) => replace({ ...fn, columns })}
              />
            )}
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
            {['XF300', 'XF310'].includes(fn.type) && (
              <DetailEditor
                document={document}
                fn={fn}
                externalRevision={externalRevision}
                busy={busy}
                onChange={replace}
              />
            )}
            {fn.type === 'XF100' && (
              <label>
                一覧から開く機能
                <select
                  aria-label="一覧から開く機能"
                  value={fn.attributes.DetailFunction ?? ''}
                  onChange={(event) =>
                    replace({
                      ...fn,
                      attributes: { ...fn.attributes, DetailFunction: event.target.value },
                    })
                  }
                >
                  <option value="">指定なし</option>
                  {document.functions
                    .filter((item) => item.id !== fn.id)
                    .map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.name} ({item.id})
                      </option>
                    ))}
                </select>
              </label>
            )}
            <ButtonEditor
              title="操作と呼び出し"
              buttons={buttonDefinitions(document, fn)}
              onChange={(buttons) => replace({ ...fn, buttons })}
            />
            <h3>メニューへの登録</h3>
            {menus.map((menu) => (
              <label key={menu.id} className="check-label">
                <input
                  type="checkbox"
                  checked={menu.functions.includes(fn.id)}
                  onChange={(event) =>
                    onChange({
                      ...document,
                      menus: menus.map((item) =>
                        item.id === menu.id
                          ? {
                              ...menu,
                              functions: event.target.checked
                                ? [...menu.functions, fn.id]
                                : menu.functions.filter((id) => id !== fn.id),
                              ...(menu.options
                                ? {
                                    options: event.target.checked
                                      ? [
                                          ...menu.options,
                                          { functionId: fn.id, index: String(menu.options.length) },
                                        ]
                                      : menu.options.filter((entry) => entry.functionId !== fn.id),
                                  }
                                : {}),
                            }
                          : item,
                      ),
                    })
                  }
                />
                {menu.name}
              </label>
            ))}
            <h3>機能のルール</h3>
            <ScriptEditor
              scripts={fn.scripts}
              searchOwner={{ parent: 'function', parentId: fn.id }}
              launcher={fn.type === 'XF000'}
              syntax={{
                disabled: busy,
                contextKey: [externalRevision, document.id, fn.id].join(':'),
              }}
              onChange={(scripts) => replace({ ...fn, scripts })}
            />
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
                    // Keep dangling menu references visible for diagnosis rather than erasing them.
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
function DetailEditor({
  document,
  fn,
  externalRevision,
  busy,
  onChange,
}: {
  document: ModelDocument;
  fn: ModelFunction;
  externalRevision: number;
  busy?: boolean;
  onChange: (fn: ModelFunction) => void;
}) {
  const header = document.tables.find((table) => table.id === fn.table);
  if (!header) return null;
  const list = (text: string) =>
    text
      .split(/[;,]/)
      .map((part) => part.trim())
      .filter(Boolean);
  return (
    <div className="detail-editor">
      <h3>見出しと明細の設定</h3>
      <label>
        見出しを検索するキー（; 区切り）
        <input
          aria-label="見出しの検索キー"
          placeholder={primaryKey(header).join(';')}
          value={fn.headerKeys.join(';')}
          onChange={(event) => onChange({ ...fn, headerKeys: list(event.target.value) })}
        />
      </label>
      <label>
        見出しの編集機能
        <select
          aria-label="見出しの編集機能"
          value={fn.attributes.HeaderFunction ?? ''}
          onChange={(event) =>
            onChange({
              ...fn,
              attributes: { ...fn.attributes, HeaderFunction: event.target.value },
            })
          }
        >
          <option value="">指定なし</option>
          {document.functions
            .filter((item) => item.id !== fn.id)
            .map((item) => (
              <option key={item.id} value={item.id}>
                {item.name} ({item.id})
              </option>
            ))}
        </select>
      </label>
      {fn.details.map((detail, index) => {
        const table = document.tables.find((table) => table.id === detail.table);
        const change = (next: typeof detail) =>
          onChange({ ...fn, details: fn.details.map((item, i) => (i === index ? next : item)) });
        // Transient call edits belong to this exact logical target. The external generation
        // separates same-ID imports/loads; changing the detail table calls newDetail with the
        // same detail ID, so the table must also participate in the identity.
        const detailCallIdentity = JSON.stringify([
          externalRevision,
          document.id,
          fn.id,
          detail.id,
          detail.table,
        ]);
        return (
          <section
            className="detail-editor-panel"
            key={detail.id}
            aria-label={'明細定義 ' + (index + 1)}
          >
            <div className="two-inputs">
              <label>
                明細名
                <input
                  aria-label="明細名"
                  data-definition-search-key={definitionSearchKey(
                    { kind: 'detail', functionId: fn.id, id: detail.id },
                    'name',
                  )}
                  value={detail.name}
                  onChange={(event) => change({ ...detail, name: event.target.value })}
                />
              </label>
              <label>
                明細テーブル
                <select
                  value={detail.table}
                  onChange={(event) => {
                    const target = document.tables.find((table) => table.id === event.target.value);
                    if (target) change(newDetail(detail.id, header, target));
                  }}
                >
                  {document.tables.map((table) => (
                    <option key={table.id} value={table.id}>
                      {table.name} ({table.id})
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <p className="muted">
              見出しの項目と、明細キーの先頭の項目を同じ順番で対応させます。省略時は主キーを使います。
            </p>
            <div className="two-inputs">
              <label>
                対応元の見出し項目
                <input
                  aria-label="対応元の見出し項目"
                  placeholder={primaryKey(header).join(';')}
                  value={detail.headerFields.join(';')}
                  onChange={(event) =>
                    change({ ...detail, headerFields: list(event.target.value) })
                  }
                />
              </label>
              <label>
                対応先を先頭に並べた明細キー
                <input
                  aria-label="明細キー"
                  placeholder={table ? primaryKey(table).join(';') : ''}
                  value={detail.keyFields.join(';')}
                  onChange={(event) => change({ ...detail, keyFields: list(event.target.value) })}
                />
              </label>
            </div>
            {fn.type === 'XF300' ? (
              <DetailCallEditor
                key={detailCallIdentity}
                document={document}
                fn={fn}
                detail={detail}
                onChange={change}
              />
            ) : (
              <label>
                明細から開く機能
                <select
                  value={detail.attributes.DetailFunction ?? ''}
                  onChange={(event) =>
                    change({
                      ...detail,
                      attributes: { ...detail.attributes, DetailFunction: event.target.value },
                    })
                  }
                >
                  <option value="">指定なし</option>
                  {document.functions
                    .filter((item) => item.id !== fn.id)
                    .map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.name} ({item.id})
                      </option>
                    ))}
                </select>
              </label>
            )}
            <label>
              明細の並び順
              <input
                data-definition-search-key={definitionSearchKey(
                  { kind: 'detail', functionId: fn.id, id: detail.id },
                  'OrderBy',
                )}
                placeholder="テーブル.項目(A);テーブル.項目(D)"
                value={detail.attributes.OrderBy ?? ''}
                onChange={(event) =>
                  change({
                    ...detail,
                    attributes: { ...detail.attributes, OrderBy: event.target.value },
                  })
                }
              />
            </label>
            <label>
              明細の固定検索条件
              <textarea
                aria-label="明細の固定検索条件"
                data-definition-search-key={definitionSearchKey(
                  { kind: 'detail', functionId: fn.id, id: detail.id },
                  'FixedWhere',
                )}
                rows={3}
                placeholder="項目ID = '値'"
                value={detail.attributes.FixedWhere ?? ''}
                onChange={(event) =>
                  change({
                    ...detail,
                    attributes: { ...detail.attributes, FixedWhere: event.target.value },
                  })
                }
              />
              <small className="muted">
                見出しに対応する明細を、さらにこの条件で絞り込みます。
              </small>
            </label>
            <FieldList
              title="明細の表示項目"
              document={document}
              fn={{ ...fn, table: detail.table }}
              fields={detail.columns}
              onChange={(columns) => change({ ...detail, columns })}
            />
            <FieldList
              title="明細の検索項目"
              document={document}
              fn={{ ...fn, table: detail.table }}
              fields={detail.filters}
              onChange={(filters) => change({ ...detail, filters })}
              search
            />
            <ButtonEditor
              title="明細の操作と呼び出し"
              buttons={buttonDefinitions(document, fn, index)}
              onChange={(buttons) => change({ ...detail, buttons })}
            />
            <ScriptEditor
              scripts={detail.scripts}
              searchOwner={{ parent: 'detail', parentId: detail.id, functionId: fn.id }}
              syntax={{
                disabled: busy,
                // 明細テーブルの差し替え（同一明細IDのままの内容置換）も論理対象の交代とする。
                contextKey: [externalRevision, document.id, fn.id, detail.id, detail.table].join(
                  ':',
                ),
              }}
              onChange={(scripts) => change({ ...detail, scripts })}
            />
            <div className="definition-tools">
              <button
                className="button secondary small"
                disabled={!index}
                onClick={() => {
                  const details = [...fn.details];
                  [details[index - 1], details[index]] = [details[index]!, details[index - 1]!];
                  onChange({ ...fn, details });
                }}
              >
                タブを前へ
              </button>
              <button
                className="text-button danger"
                onClick={() =>
                  onChange({ ...fn, details: fn.details.filter((_, i) => i !== index) })
                }
              >
                明細を削除
              </button>
            </div>
            <details>
              <summary>保持している明細の設定</summary>
              <pre>{JSON.stringify(detail.attributes, null, 2)}</pre>
            </details>
          </section>
        );
      })}
      <select
        aria-label="明細テーブルを追加"
        value=""
        disabled={fn.details.length >= (fn.type === 'XF310' ? 1 : 20)}
        onChange={(event) => {
          const table = document.tables.find((table) => table.id === event.target.value);
          if (table)
            onChange({
              ...fn,
              details: [...fn.details, newDetail(crypto.randomUUID(), header, table)],
            });
        }}
      >
        <option value="">明細テーブルを追加…</option>
        {document.tables.map((table) => (
          <option key={table.id} value={table.id}>
            {table.name} ({table.id})
          </option>
        ))}
      </select>
    </div>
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
            <input
              aria-label={field.source + ' のオプション'}
              placeholder={search ? '例: EQ,VALUE(T)' : '表示・入力オプション'}
              value={field.options}
              onChange={(event) =>
                onChange(
                  fields.map((item, i) =>
                    i === index ? { ...field, options: event.target.value } : item,
                  ),
                )
              }
            />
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
          .filter((item) => search || !fields.some((field) => field.source === item.source))
          .map((option) => (
            <option key={option.source} value={option.source}>
              {option.name} ({option.source})
            </option>
          ))}
      </select>
    </div>
  );
}

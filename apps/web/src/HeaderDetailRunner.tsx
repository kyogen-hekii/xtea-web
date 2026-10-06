import { useEffect, useRef, useState } from 'react';
import {
  fieldChoiceLabel,
  primaryKey,
  sourceField,
  detailKeyMapping,
  type AppRecord,
  type AppPage,
  type ModelDocument,
  type ModelFunction,
  type ModelDetail,
  type RecordValues,
  type ExecuteQuery,
} from '@xtea/model';
import { api, readResponse, errorMessage } from './api';
import { Loading, Notice } from './components';
import { RecordForm } from './RecordForm';
import { AggregateEditor } from './AggregateEditor';
import { MetadataFilters } from './MetadataFilters';
import { FieldPresentation, fieldColor } from './FieldPresentation';

export function HeaderDetailRunner({
  id,
  document,
  fn,
  definitionRevision,
  initialKey,
  onNavigate,
  onBack,
}: {
  id: string;
  document: ModelDocument;
  fn: ModelFunction;
  definitionRevision: number;
  initialKey?: RecordValues;
  onNavigate: (id: string, key?: RecordValues) => void;
  onBack: () => void;
}) {
  const table = document.tables.find((item) => item.id === fn.table);
  const keys = fn.headerKeys.length ? fn.headerKeys : table ? primaryKey(table) : [];
  const initial = Object.fromEntries(keys.map((key) => [key, initialKey?.[key] ?? '']));
  const [inputs, setInputs] = useState<RecordValues>(initial);
  const [selected, setSelected] = useState<RecordValues | undefined>(
    keys.length && keys.every((key) => initial[key]) ? initial : undefined,
  );
  const [header, setHeader] = useState<AppRecord>();
  const [tab, setTab] = useState(fn.details[0]?.id ?? '');
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [editing, setEditing] = useState<{
    fn: ModelFunction;
    key?: RecordValues;
    values?: RecordValues;
  }>();
  const route = api.api.projects[':id'].execute[':functionId'];
  useEffect(() => {
    if (!selected) {
      setHeader(undefined);
      return;
    }
    let live = true;
    setHeader(undefined);
    setError('');
    void route.record
      .$post({ param: { id, functionId: fn.id }, json: selected })
      .then(readResponse)
      .then((value) => {
        if (live) setHeader(value);
      })
      .catch((error) => {
        if (live) setError(errorMessage(error));
      });
    return () => {
      live = false;
    };
  }, [id, fn.id, selected, refresh]);
  if (!table) return <Notice>見出しテーブルが見つかりません。</Notice>;
  const detail = fn.details.find((item) => item.id === tab);
  function open(targetId: string, record?: AppRecord, values?: RecordValues) {
    const target = document.functions.find((item) => item.id === targetId);
    if (!target) {
      setError('呼び出し先の機能が見つかりません: ' + targetId);
      return;
    }
    if (target.type === 'XF200') setEditing({ fn: target, key: record?.key, values });
    else onNavigate(target.id, record?.key);
  }
  function action(action: string) {
    if (action === 'EXIT') {
      onBack();
      setSelected(undefined);
      return;
    }
    if (action === 'HEADER' && header) {
      open(fn.attributes.HeaderFunction ?? '', header);
      return;
    }
    if (action === 'ADD' && detail && header) {
      const child = document.tables.find((item) => item.id === detail.table)!;
      const values = Object.fromEntries(
        detailKeyMapping(table!, child, detail).map((pair) => [
          pair.detail,
          header.values[table!.id + '.' + pair.header] ?? null,
        ]),
      );
      open(detail.attributes.DetailFunction ?? '', undefined, values);
      return;
    }
    const target = /^CALL\(([^;,()]+)\)$/.exec(action)?.[1];
    if (target) open(target, header);
  }
  return (
    <div className="function-runtime">
      <div className="section-heading">
        <div>
          <h2>{fn.name}</h2>
          <p className="muted">{table.name}と関連する明細</p>
        </div>
        {selected && (
          <button className="button secondary" onClick={() => setSelected(undefined)}>
            見出しを選び直す
          </button>
        )}
      </div>
      {!selected && (
        <>
          <form
            className="header-key-form"
            onSubmit={(event) => {
              event.preventDefault();
              setSelected({ ...inputs });
            }}
          >
            {keys.map((key) => (
              <label key={key}>
                {table.fields.find((field) => field.id === key)?.name ?? key}
                <input
                  aria-label={'見出しキー ' + key}
                  value={inputs[key] ?? ''}
                  required
                  onChange={(event) => setInputs({ ...inputs, [key]: event.target.value })}
                />
              </label>
            ))}
            <button className="button primary">見出しを開く</button>
          </form>
          <HeaderPicker id={id} fn={fn} keys={keys} onSelect={setSelected} />
        </>
      )}
      {error && <Notice>{error}</Notice>}
      {selected && !header && !error && <Loading />}
      {header && fn.type === 'XF310' && (
        <AggregateEditor id={id} document={document} fn={fn} headerKey={selected!} />
      )}
      {header && fn.type !== 'XF310' && (
        <>
          <dl className="record-summary">
            {fn.fields
              .filter((field) => field.visible)
              .map((field, index) => (
                <div key={index}>
                  <dt>
                    {field.caption ||
                      sourceField(document, table, field.source)?.field.name ||
                      field.source}
                  </dt>
                  <dd style={{ color: fieldColor(header.fieldStates?.[field.source]?.color) }}>
                    {fieldChoiceLabel(
                      header.fieldChoices?.[field.source],
                      header.values[field.source] ?? null,
                    ) ?? '—'}
                    <FieldPresentation record={header} source={field.source} />
                  </dd>
                </div>
              ))}
          </dl>
          {fn.attributes.StructureTable && (
            <Notice>構成ツリーの表示は未実装です。定義は保持しています。</Notice>
          )}
          <div className="detail-tabs" role="tablist" aria-label="明細">
            {fn.details.map((item) => (
              <button
                key={item.id}
                role="tab"
                aria-selected={tab === item.id}
                onClick={() => setTab(item.id)}
              >
                {item.name || item.table}
              </button>
            ))}
          </div>
          {detail ? (
            <div role="tabpanel" aria-label={detail.name}>
              {detail.attributes.InitialMsg && (
                <p className="muted">{detail.attributes.InitialMsg}</p>
              )}
              <div className="definition-tools">
                {[...fn.buttons, ...detail.buttons].map((button, index) => {
                  const enabled =
                    ['EXIT', 'HEADER', 'ADD'].includes(button.action) ||
                    /^CALL\(([^;,()]+)\)$/.test(button.action);
                  return (
                    <button
                      className="button secondary small"
                      key={index}
                      disabled={!enabled}
                      title={enabled ? undefined : '未対応の操作: ' + button.action}
                      onClick={() => action(button.action)}
                    >
                      {button.caption}
                      {!enabled && '（未対応）'}
                    </button>
                  );
                })}
              </div>
              <DetailTable
                key={detail.id + refresh}
                id={id}
                document={document}
                fn={fn}
                detail={detail}
                headerKey={selected!}
                onOpen={(record) => open(detail.attributes.DetailFunction ?? '', record)}
              />
            </div>
          ) : (
            <Notice>明細タブがありません。「画面・ルールを設計」で明細を追加してください。</Notice>
          )}
        </>
      )}
      {editing && (
        <RecordForm
          id={id}
          document={document}
          fn={editing.fn}
          definitionRevision={definitionRevision}
          recordKey={editing.key}
          initialValues={editing.values}
          onClose={() => setEditing(undefined)}
          onSaved={() => {
            setEditing(undefined);
            setRefresh((value) => value + 1);
          }}
        />
      )}
    </div>
  );
}

function HeaderPicker({
  id,
  fn,
  keys,
  onSelect,
}: {
  id: string;
  fn: ModelFunction;
  keys: string[];
  onSelect: (key: RecordValues) => void;
}) {
  const [page, setPage] = useState<AppPage>();
  const [search, setSearch] = useState('');
  const [offset, setOffset] = useState(0);
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    setError('');
    setPage(undefined);
    const timer = setTimeout(() => {
      void api.api.projects[':id'].execute[':functionId'].records
        .$get({ param: { id, functionId: fn.id }, query: { search, offset: String(offset) } })
        .then(readResponse)
        .then((value) => {
          if (live) setPage(value);
        })
        .catch((error) => {
          if (live) setError(errorMessage(error));
        });
    }, 180);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [id, fn.id, search, offset]);
  return (
    <div className="header-picker">
      <label>
        見出しを検索
        <input
          aria-label="見出しを検索"
          value={search}
          onChange={(event) => {
            setSearch(event.target.value);
            setOffset(0);
          }}
        />
      </label>
      {error && <Notice>{error}</Notice>}
      {!page && !error && <Loading />}
      {page && (
        <>
          <div className="reference-results">
            {page.records.map((record) => (
              <button
                className="reference-option"
                key={JSON.stringify(record.key)}
                onClick={() =>
                  onSelect(
                    Object.fromEntries(
                      keys.map((key) => [key, record.values[fn.table + '.' + key] ?? null]),
                    ),
                  )
                }
              >
                {fn.fields
                  .filter((field) => field.visible)
                  .slice(0, 4)
                  .map((field) => record.values[field.source])
                  .filter(Boolean)
                  .join(' / ') || Object.values(record.key).join(' / ')}
              </button>
            ))}
          </div>
          <Pagination page={page} onChange={setOffset} />
        </>
      )}
    </div>
  );
}
const emptyDetailQuery: ExecuteQuery = {};
export function DetailTable({
  id,
  document,
  fn,
  detail,
  headerKey,
  onOpen,
  openWhen,
  openLabel = '詳細を開く',
  selectable,
  checked,
  onToggle,
  executionPage,
  onQuery,
  onPrompt,
  initialQuery = emptyDetailQuery,
}: {
  id: string;
  document: ModelDocument;
  fn: ModelFunction;
  detail: ModelDetail;
  headerKey: RecordValues;
  onOpen?: (record: AppRecord) => void;
  /** Row activation override for the shared execution path; defaults to the definition's DetailFunction. */
  openWhen?: boolean;
  openLabel?: string;
  selectable?: boolean;
  checked?: Set<string>;
  onToggle?: (record: AppRecord) => void;
  executionPage?: AppPage;
  onQuery?: (query: ExecuteQuery) => void;
  onPrompt?: (source: string, values: RecordValues) => void;
  initialQuery?: ExecuteQuery;
}) {
  const [localPage, setPage] = useState<AppPage>();
  const page = onQuery ? executionPage : localPage;
  const [search, setSearch] = useState(initialQuery.search ?? '');
  const [offset, setOffset] = useState(Number(initialQuery.offset ?? 0));
  const [sort, setSort] = useState(initialQuery.sort ?? '');
  const [filterValues, setFilterValues] = useState<RecordValues>(() =>
    JSON.parse(initialQuery.filters ?? '{}'),
  );
  const [direction, setDirection] = useState<'asc' | 'desc'>(initialQuery.direction ?? 'asc');
  const [error, setError] = useState('');
  const restoredFilters = useRef(initialQuery.filters);
  // A child prompt changes the retained header query while this detail input stays mounted.
  // Synchronize just its filters, rather than remounting and losing search focus/drafts.
  useEffect(() => {
    if (!onQuery || restoredFilters.current === initialQuery.filters) return;
    restoredFilters.current = initialQuery.filters;
    setFilterValues(JSON.parse(initialQuery.filters ?? '{}'));
    setOffset(Number(initialQuery.offset ?? 0));
  }, [initialQuery.filters, initialQuery.offset, onQuery]);
  const table = document.tables.find((item) => item.id === detail.table);
  useEffect(() => {
    let live = true;
    setPage(undefined);
    setError('');
    const timer = setTimeout(() => {
      const query = {
        search,
        offset,
        direction,
        ...(sort ? { sort } : {}),
        filters: JSON.stringify(filterValues),
      };
      if (onQuery) {
        if (
          search !== (initialQuery.search ?? '') ||
          offset !== Number(initialQuery.offset ?? 0) ||
          sort !== (initialQuery.sort ?? '') ||
          direction !== (initialQuery.direction ?? 'asc') ||
          JSON.stringify(filterValues) !== (initialQuery.filters ?? '{}')
        )
          onQuery(query);
        return;
      }
      const request = api.api.projects[':id'].execute[':functionId'].details[':detailId']
        .$post({
          param: { id, functionId: fn.id, detailId: detail.id },
          json: {
            key: headerKey,
            query,
          },
        })
        .then(readResponse);
      void request
        .then((value) => {
          if (live) setPage(value);
        })
        .catch((error) => {
          if (live) setError(errorMessage(error));
        });
    }, 180);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [
    id,
    fn.id,
    detail.id,
    headerKey,
    search,
    offset,
    sort,
    direction,
    filterValues,
    onQuery,
    initialQuery,
  ]);
  if (!table) return <Notice>明細テーブルが見つかりません。</Notice>;
  const columns = detail.columns.filter((column) => column.visible);
  const canOpen =
    !!onOpen &&
    (openWhen != null
      ? openWhen
      : !!detail.attributes.DetailFunction &&
        document.functions.some((item) => item.id === detail.attributes.DetailFunction));
  const rowMark = (record: AppRecord) => JSON.stringify(record.key);
  return (
    <>
      <MetadataFilters
        id={id}
        document={document}
        table={table}
        callerFunctionId={fn.id}
        promptReturnMode="non99"
        fields={detail.filters}
        values={filterValues}
        defaults={page?.filterDefaults}
        choices={page?.fieldChoices}
        onPrompt={onPrompt}
        onChange={(values) => {
          setFilterValues(values);
          setOffset(0);
        }}
      />
      <label className="detail-search">
        明細を検索
        <input
          aria-label="明細を検索"
          value={search}
          onChange={(event) => {
            setSearch(event.target.value);
            setOffset(0);
          }}
        />
      </label>
      {error && <Notice>{error}</Notice>}
      {onQuery && (
        <button
          className="button secondary small"
          type="button"
          onClick={() =>
            onQuery({
              search,
              offset,
              direction,
              ...(sort ? { sort } : {}),
              filters: JSON.stringify(filterValues),
            })
          }
        >
          明細を再検索
        </button>
      )}
      {!page &&
        !error &&
        (onQuery ? (
          <p className="muted">検索条件を指定して「明細を再検索」を押してください。</p>
        ) : (
          <Loading />
        ))}
      {page && (
        <>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  {columns.map((column, index) => (
                    <th key={index}>
                      <button
                        className="text-button"
                        onClick={() => {
                          setSort(column.source);
                          setDirection(
                            sort === column.source && direction === 'asc' ? 'desc' : 'asc',
                          );
                          setOffset(0);
                        }}
                      >
                        {column.caption ||
                          sourceField(document, table, column.source)?.field.name ||
                          column.source}
                        {sort === column.source ? (direction === 'asc' ? ' ↑' : ' ↓') : ''}
                      </button>
                    </th>
                  ))}
                  {canOpen && <th>操作</th>}
                  {selectable && <th>選択</th>}
                </tr>
              </thead>
              <tbody>
                {page.records.map((record) => (
                  <tr
                    key={JSON.stringify(record.key)}
                    onDoubleClick={() => {
                      if (canOpen && !selectable) onOpen?.(record);
                    }}
                  >
                    {columns.map((column, index) => (
                      <td
                        key={index}
                        style={{ color: fieldColor(record.fieldStates?.[column.source]?.color) }}
                      >
                        {fieldChoiceLabel(
                          page.fieldChoices?.[column.source],
                          record.values[column.source] ?? null,
                        ) ?? '—'}
                        <FieldPresentation record={record} source={column.source} />
                      </td>
                    ))}
                    {canOpen && (
                      <td>
                        <button className="text-button" onClick={() => onOpen?.(record)}>
                          {openLabel}
                        </button>
                      </td>
                    )}
                    {selectable && (
                      <td>
                        <input
                          type="checkbox"
                          aria-label={
                            '行を選択: ' +
                            columns.map((column) => record.values[column.source] ?? '').join(' ')
                          }
                          checked={checked?.has(rowMark(record)) ?? false}
                          onChange={() => onToggle?.(record)}
                        />
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
            {!page.records.length && (
              <div className="table-empty">この見出しに対応する明細はありません。</div>
            )}
          </div>
          <Pagination page={page} onChange={setOffset} />
        </>
      )}
    </>
  );
}
function Pagination({ page, onChange }: { page: AppPage; onChange: (offset: number) => void }) {
  return (
    <div className="pagination">
      <span>
        {page.total}件中 {page.total ? page.offset + 1 : 0}–{page.offset + page.records.length}件
      </span>
      <button
        className="button secondary small"
        disabled={!page.offset}
        onClick={() => onChange(Math.max(0, page.offset - page.limit))}
      >
        前へ
      </button>
      <button
        className="button secondary small"
        disabled={page.offset + page.limit >= page.total}
        onClick={() => onChange(page.offset + page.limit)}
      >
        次へ
      </button>
    </div>
  );
}

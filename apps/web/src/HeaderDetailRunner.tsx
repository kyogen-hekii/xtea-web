import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  screenItemLayout,
  primaryKey,
  sourceField,
  headerLinkedDefinition,
  optionTokens,
  safeHeaderColumnUrl,
  type AppRecord,
  type AppPage,
  type ModelDocument,
  type ModelFunction,
  type ModelDetail,
  type RecordValues,
  type ExecuteQuery,
} from '@xtea/model';
import { activityTimeout } from './activity';
import { api, directListRequest, readResponse, errorMessage } from './api';
import { workspaceAttemptHeaders } from './workspace-requests';
import { useWorkspaceReadRecovery } from './WorkspaceReadRecovery';
import { Loading, Notice } from './components';
import { AggregateEditor } from './AggregateEditor';
import { ScreenTable } from './ScreenLayout';
import { MetadataFilters } from './MetadataFilters';
import { FieldDisplay, FieldPresentation, fieldColor } from './FieldPresentation';
import { runtimeRowKeyDown } from './runtime-controls';

export function HeaderDetailRunner({
  id,
  document,
  fn,
  initialKey,
}: {
  id: string;
  document: ModelDocument;
  fn: ModelFunction;
  initialKey?: RecordValues;
}) {
  const table = document.tables.find((item) => item.id === fn.table);
  const keys = fn.headerKeys.length ? fn.headerKeys : table ? primaryKey(table) : [];
  const initial = Object.fromEntries(keys.map((key) => [key, initialKey?.[key] ?? '']));
  const [inputs, setInputs] = useState<RecordValues>(initial);
  const [selected, setSelected] = useState<RecordValues | undefined>(
    keys.length && keys.every((key) => initial[key]) ? initial : undefined,
  );
  const [header, setHeader] = useState<AppRecord>();
  const [error, setError] = useState('');
  const route = api.api.projects[':id'].execute[':functionId'];
  const workspaceRead = useWorkspaceReadRecovery();
  useEffect(() => {
    if (!selected) {
      setHeader(undefined);
      return;
    }
    let live = true;
    setHeader(undefined);
    setError('');
    const attempt = crypto.randomUUID();
    const request = { param: { id, functionId: fn.id }, json: selected };
    void workspaceRead.run(
      (retry) =>
        route.record
          .$post(request, {
            headers: workspaceAttemptHeaders('Record', attempt, retry),
          })
          .then(readResponse),
      (value) => {
        if ('kind' in value) throw new Error('レコードの読取が終了しました。');
        setError('');
        setHeader(value);
      },
      (error) => setError(errorMessage(error)),
      () => live,
    );
    return () => {
      live = false;
    };
  }, [id, fn.id, selected]);
  if (!table) return <Notice>見出しテーブルが見つかりません。</Notice>;
  // XF300 has no stateless action engine here: ordinary launches use OrdinaryHeaderLauncher.
  if (fn.type !== 'XF310') return <Notice>一括編集の機能を指定してください。</Notice>;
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
      {workspaceRead.button}
      {selected && !header && !error && <Loading />}
      {header && <AggregateEditor id={id} document={document} fn={fn} headerKey={selected!} />}
    </div>
  );
}

export function HeaderPicker({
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
  const workspaceRead = useWorkspaceReadRecovery();
  useEffect(() => {
    let live = true;
    setError('');
    setPage(undefined);
    const cancel = activityTimeout(() => {
      void workspaceRead.run(
        directListRequest({
          param: { id, functionId: fn.id },
          query: { search, offset: String(offset) },
        }),
        (value) => {
          setError('');
          setPage(value);
        },
        (error) => setError(errorMessage(error)),
        () => live,
      );
    }, 180);
    return () => {
      live = false;
      cancel();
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
      {workspaceRead.button}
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
  onLink,
  openWhen,
  openLabel = '詳細を開く',
  selectable,
  checked,
  onToggle,
  executionPage,
  onQuery,
  onPrompt,
  initialQuery = emptyDetailQuery,
  'aria-describedby': describedBy,
}: {
  id: string;
  document: ModelDocument;
  fn: ModelFunction;
  detail: ModelDetail;
  headerKey: RecordValues;
  onOpen?: (record: AppRecord) => void;
  onLink?: (record: AppRecord, source: string) => void;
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
  'aria-describedby'?: string;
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
  useEffect(() => {
    if (onQuery && executionPage) setOffset(executionPage.offset);
  }, [onQuery, executionPage?.offset]);
  const table = document.tables.find((item) => item.id === detail.table);
  useEffect(() => {
    let live = true;
    setPage(undefined);
    setError('');
    const cancel = activityTimeout(() => {
      const searchChanged =
        search !== (initialQuery.search ?? '') ||
        JSON.stringify(filterValues) !== (initialQuery.filters ?? '{}');
      const conditionsChanged =
        searchChanged ||
        sort !== (initialQuery.sort ?? '') ||
        direction !== (initialQuery.direction ?? 'asc');
      const query = {
        search,
        offset: onQuery && conditionsChanged ? 0 : offset,
        direction,
        ...(sort ? { sort } : {}),
        filters: JSON.stringify(filterValues),
        // A complete native tab resorts its cached read set without BR/AR/AS.
        refresh: searchChanged ? crypto.randomUUID() : initialQuery.refresh,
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
      cancel();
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
  const columns = detail.columns.filter(
    (column) => screenItemLayout(document, table.id, column, true).visible,
  );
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
        promptLists={page?.filterPromptLists}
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
              offset: 0,
              more: undefined,
              readAll: undefined,
              refresh: crypto.randomUUID(),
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
          <ScreenTable
            document={document}
            table={table.id}
            columns={columns}
            trailing={Number(canOpen) + Number(!!selectable)}
            className="table-wrap"
          >
            <table onKeyDown={runtimeRowKeyDown} aria-describedby={describedBy}>
              <thead>
                <tr>
                  {columns.map((column, index) => (
                    <th
                      key={index}
                      style={{ width: screenItemLayout(document, table.id, column, true).width }}
                    >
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
                        {screenItemLayout(document, table.id, column, true).caption}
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
                        style={{
                          color: fieldColor(record.fieldStates?.[column.source]?.color),
                          whiteSpace:
                            screenItemLayout(document, table.id, column, true).rows > 1
                              ? 'pre-wrap'
                              : undefined,
                        }}
                      >
                        <DetailCell
                          document={document}
                          detail={detail}
                          record={record}
                          columnIndex={detail.columns.indexOf(column)}
                          label={
                            <FieldDisplay
                              field={sourceField(document, table, column.source)?.field}
                              value={
                                record.displayValues?.[column.source] ??
                                record.values[column.source] ??
                                null
                              }
                              choices={page.fieldChoices?.[column.source]}
                              dateFormat={document.attributes.DateFormat}
                            />
                          }
                          onLink={onLink}
                        />
                        <FieldPresentation record={record} source={column.source} />
                      </td>
                    ))}
                    {canOpen && (
                      <td>
                        <button
                          data-row-control
                          className="text-button"
                          onClick={() => onOpen?.(record)}
                        >
                          {openLabel}
                        </button>
                      </td>
                    )}
                    {selectable && (
                      <td>
                        <input
                          type="checkbox"
                          data-row-control
                          aria-label={
                            '行を選択: ' +
                            columns
                              .map(
                                (column) =>
                                  record.displayValues?.[column.source] ??
                                  record.values[column.source] ??
                                  '',
                              )
                              .join(' ')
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
          </ScreenTable>
          <Pagination
            page={page}
            onChange={setOffset}
            onNextRead={
              onQuery
                ? () =>
                    onQuery({
                      ...initialQuery,
                      search,
                      sort: sort || undefined,
                      direction,
                      filters: JSON.stringify(filterValues),
                      offset: page.readCount,
                      more: true,
                      readAll: false,
                    })
                : undefined
            }
          />
        </>
      )}
    </>
  );
}
function DetailCell({
  document,
  detail,
  record,
  columnIndex,
  label,
  onLink,
}: {
  document: ModelDocument;
  detail: ModelDetail;
  record: AppRecord;
  columnIndex: number;
  label: ReactNode;
  onLink?: (record: AppRecord, source: string) => void;
}) {
  const column = detail.columns[columnIndex]!;
  let linked;
  try {
    linked = headerLinkedDefinition(column);
  } catch (error) {
    return <span title={errorMessage(error)}>{label}（リンク定義が不正です）</span>;
  }
  if (linked)
    return (
      <button
        type="button"
        className="text-button"
        disabled={!onLink}
        title={!onLink ? 'この画面でのリンク呼出は未対応です。' : undefined}
        onDoubleClick={(event) => event.stopPropagation()}
        onClick={(event) => {
          event.stopPropagation();
          onLink?.(record, JSON.stringify([detail.id, columnIndex]));
        }}
      >
        {label}
      </button>
    );
  const table = document.tables.find((item) => item.id === detail.table)!;
  if (
    optionTokens(
      sourceField(document, table, column.source)?.field.attributes.TypeOptions ?? '',
    ).includes('URL')
  ) {
    const url = safeHeaderColumnUrl(record.values[column.source] ?? null);
    return url ? (
      <a
        href={url}
        target="_blank"
        rel="noopener noreferrer"
        onDoubleClick={(event) => event.stopPropagation()}
        onClick={(event) => event.stopPropagation()}
      >
        {label}
      </a>
    ) : (
      <span title="ローカルファイルやこのURL方式はWebでは開けません。">{label}（URL未対応）</span>
    );
  }
  return <>{label}</>;
}

function Pagination({
  page,
  onChange,
  onNextRead,
}: {
  page: AppPage;
  onChange: (offset: number) => void;
  onNextRead?: () => void;
}) {
  return (
    <div className="pagination">
      <span>
        {page.pagedRead && page.hasMore ? '元データ候補 ' : ''}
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
        disabled={
          !(page.pagedRead && page.hasMore && onNextRead) &&
          page.offset + page.limit >= (page.pagedRead ? (page.loadedCount ?? 0) : page.total)
        }
        onClick={() => {
          if (
            page.pagedRead &&
            page.hasMore &&
            page.offset + page.limit >= (page.loadedCount ?? 0) &&
            onNextRead
          )
            onNextRead();
          else onChange(page.offset + page.limit);
        }}
      >
        次へ
      </button>
    </div>
  );
}

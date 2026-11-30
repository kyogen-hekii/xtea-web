import {
  createContext,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import {
  sourceField,
  screenDialogSize,
  screenItemLayout,
  promptCall,
  promptTarget,
  recordPromptFunction,
  promptParameters,
  promptResult,
  selectionReturn,
  xf100ListsOnOpen,
  xf100SelectionMode,
  listButtons,
  listButtonKeys,
  listLinkedCall,
  type HeaderDialog,
  nullSelectionReturn,
  type AppPage,
  type AppRecord,
  type ExecuteQuery,
  type ModelDocument,
  type ModelFunction,
  type ModelTable,
  type PromptCall,
  type RecordValues,
  type ExecutionReply,
  type ScriptParameters,
} from '@xtea/model';
import { activityTimeout } from './activity';
import {
  directListRequest,
  useApi,
  readResponse,
  errorMessage,
  ListClosedError,
  useWorkspaceReadRecovery,
} from './api';
import { Loading, Modal, Notice } from './components';
import { ExecutionMessage } from './ExecutionMessage';
import { MetadataFilters } from './MetadataFilters';
import { ScreenTable } from './ScreenLayout';
import { useFieldChoices } from './FieldChoices';
import { ScriptLauncher } from './ScriptLauncher';
import { FieldDisplay } from './FieldPresentation';
import { runtimeRowKeyDown, RuntimeHelp } from './runtime-controls';
import { RuntimeOutputMenu } from './RuntimeOutputMenu';
import { RuntimeRenderScopeContext } from './RuntimeRenderScope';

const PromptDepth = createContext(0);

export function PromptButton({
  id,
  document,
  options,
  caption,
  disabled,
  callerFunctionId,
  exchangeMode = '00',
  read,
  onApply,
  onInvoke,
}: {
  id: string;
  document: ModelDocument;
  options: string;
  caption: string;
  disabled?: boolean;
  callerFunctionId?: string;
  exchangeMode?: '00' | 'non99';
  read: (source: string) => string | null | undefined;
  onApply: (values: RecordValues) => void;
  /** A retained owning runtime invokes through its existing common stack. */
  onInvoke?: () => void;
}) {
  const api = useApi();
  const depth = useContext(PromptDepth);
  const runtime = useContext(RuntimeRenderScopeContext).role === 'runtime';
  const [opened, setOpened] = useState<{
    call: PromptCall;
    fn: ModelFunction;
    table: ModelTable;
    parameters: RecordValues;
    revision: number;
  }>();
  const [error, setError] = useState('');
  let call: PromptCall | undefined;
  let unavailable = '';
  try {
    call = promptCall(options);
    if (call) {
      if (runtime && !onInvoke)
        unavailable = 'このプロンプトの実行画面を確認できません。画面を読み直してください。';
      else if (!runtime) {
        if (onInvoke) recordPromptFunction(document, call);
        else promptTarget(document, call);
      }
      // Runtime prompts dispatch the source/step to the owning VM or aggregate frame;
      // only the server resolves and authorizes the actual child definition.
    }
    if (call && depth >= 8) unavailable = 'プロンプトを同時に開ける上限（8画面）です。';
  } catch (error) {
    unavailable = errorMessage(error);
  }
  if (!call && !unavailable) return null;
  return (
    <>
      <button
        type="button"
        className="button secondary small"
        data-prompt-button
        aria-label={caption + 'を検索して選択'}
        disabled={disabled || !!unavailable}
        title={unavailable || undefined}
        onClick={() => {
          setError('');
          try {
            if (onInvoke) {
              onInvoke();
              return;
            }
            const target = promptTarget(document, call!);
            const parameters = {
              ...promptParameters(call!, read),
              ...(callerFunctionId ? { RETURN_TO: callerFunctionId } : {}),
            };
            // Fetch the active revision at the moment of invocation, not the design revision.
            // The server also verifies ownership and the supplied revision on start.
            void api.api.projects[':id'].execute
              .$get({ param: { id } })
              .then(readResponse)
              .then(({ revision }) => setOpened({ call: call!, ...target, parameters, revision }))
              .catch((cause) => setError(errorMessage(cause)));
          } catch (cause) {
            setError(errorMessage(cause));
          }
        }}
      >
        検索して選択
      </button>
      {unavailable && <small className="field-error">{unavailable}</small>}
      {error && (
        <small className="field-error" role="alert">
          {error}
        </small>
      )}
      {opened &&
        createPortal(
          <PromptDepth value={depth + 1}>
            <ScriptLauncher
              id={id}
              document={document}
              fn={opened.fn}
              definitionRevision={opened.revision}
              parameters={opened.parameters}
              autoStart
              embedded
              onClose={() => setOpened(undefined)}
              onFinished={(state) => {
                try {
                  if (state.status === 'completed' && state.result) {
                    const mapped = promptResult(
                      opened.call,
                      state.result,
                      document,
                      opened.fn,
                      exchangeMode,
                    );
                    if (Object.keys(mapped).length) onApply(mapped);
                  }
                  setOpened(undefined);
                } catch (cause) {
                  setError(errorMessage(cause));
                  setOpened(undefined);
                }
              }}
            />
          </PromptDepth>,
          window.document.body,
        )}
    </>
  );
}

export function FunctionPrompt({
  id,
  document,
  fn,
  table,
  parameters,
  onClose,
  onReturn,
  loadPage,
  initialPage,
  initialQuery,
  continuationUsesSubmittedFilters,
  initialFilters,
  initialMetadata,
  onSelect,
  onSelectRows,
  onReturnNull,
  onFilterPrompt,
  buttons,
  onButton,
  onLink,
  selected = [],
  message,
  messageSeverity,
  busy = false,
  externalError,
  outputNotice,
}: {
  id: string;
  document: ModelDocument;
  fn: ModelFunction;
  table: ModelTable;
  parameters: RecordValues;
  onClose: () => void;
  onReturn: (returned: ScriptParameters) => void;
  loadPage?: (
    query: ExecuteQuery,
    selections?: NonNullable<ExecutionReply['selections']>,
  ) => Promise<AppPage>;
  initialPage?: AppPage;
  initialQuery?: ExecuteQuery;
  continuationUsesSubmittedFilters?: boolean;
  initialFilters?: RecordValues;
  initialMetadata?: Pick<AppPage, 'filterDefaults' | 'fieldChoices' | 'filterPromptLists'> & {
    diagnostic?: string;
  };
  onSelect?: (record: AppRecord) => Promise<void>;
  onSelectRows?: (records: NonNullable<ExecutionReply['selections']>) => Promise<void>;
  onReturnNull?: () => void;
  onFilterPrompt?: (source: string, values: RecordValues) => void;
  buttons?: HeaderDialog['buttons'];
  onButton?: (
    source: string,
    selections: NonNullable<ExecutionReply['selections']>,
    filters: RecordValues,
  ) => void;
  onLink?: (
    source: string,
    row: AppRecord,
    filters: RecordValues,
    selections: NonNullable<ExecutionReply['selections']>,
  ) => void;
  selected?: NonNullable<ExecutionReply['selections']>;
  message?: string;
  messageSeverity?: 'error';
  busy?: boolean;
  externalError?: string;
  outputNotice?: ReactNode;
}) {
  const api = useApi();
  const readStateId = useId();
  const parameterKey = JSON.stringify(parameters);
  const rowMode = xf100SelectionMode(fn);
  const multiple = rowMode === 'multiple';
  const prepared = useFieldChoices(id, fn.id, 0, !loadPage, parameters);
  const metadata = initialMetadata ?? prepared.value?.filterMetadata;
  const [page, setPage] = useState<AppPage | undefined>(initialPage);
  const [searched, setSearched] = useState(!!initialPage || !!initialQuery || xf100ListsOnOpen(fn));
  const [searchRequest, setSearchRequest] = useState(initialQuery?.refresh ?? crypto.randomUUID());
  const [remember, setRemember] = useState(
    initialQuery?.remember === true || initialQuery?.remember === 'true',
  );
  const moreButton = useRef<HTMLButtonElement>(null);
  const restored = useRef(!!initialPage);
  const cancelQuery = useRef<(() => void) | undefined>(undefined);
  const [search, setSearch] = useState(initialQuery?.search ?? '');
  const [filters, setFilters] = useState<RecordValues>(() => {
    if (initialFilters) return { ...initialMetadata?.filterDefaults, ...initialFilters };
    try {
      const value: unknown = JSON.parse(initialQuery?.filters ?? '{}');
      return value && typeof value === 'object' && !Array.isArray(value)
        ? { ...initialMetadata?.filterDefaults, ...(value as RecordValues) }
        : { ...initialMetadata?.filterDefaults };
    } catch {
      return {};
    }
  });
  // A continuation query carries a source cursor; its displayed page may have
  // a different accepted-row offset. Remounted steps restore the page position.
  const [offset, setOffset] = useState(Number(initialPage?.offset ?? initialQuery?.offset ?? 0));
  const [sort, setSort] = useState(initialQuery?.sort ?? '');
  const [direction, setDirection] = useState<'asc' | 'desc'>(initialQuery?.direction ?? 'asc');
  const [error, setError] = useState('');
  const [selectedRows, setSelectedRows] = useState(selected);
  const delivery = useRef(0);
  const workspaceRead = useWorkspaceReadRecovery();
  const continuation = useRef<number | undefined>(undefined);
  const [continuing, setContinuing] = useState(false);
  const beginContinuation = () => {
    if (continuation.current !== undefined) return;
    const generation = delivery.current;
    continuation.current = generation;
    setContinuing(true);
    return generation;
  };
  const endContinuation = (generation: number) => {
    if (continuation.current !== generation) return;
    continuation.current = undefined;
    setContinuing(false);
  };
  const listError = (cause: unknown, generation: number) => {
    if (generation !== delivery.current) return;
    if (cause instanceof ListClosedError) {
      delivery.current++;
      setPage(undefined);
      setSelectedRows([]);
    }
    setError(errorMessage(cause));
  };
  const [declinedMore, setDeclinedMore] = useState(false);
  // An empty required candidate control is disabled, not an explicit blank
  // selection. Omit only that UI placeholder; forged values still reach the
  // server's candidate validation, and its unavailable-list predicate stays 0=1.
  const submittedFilters = Object.fromEntries(
    Object.entries(filters).filter(([key, value]) => {
      const list = metadata?.filterPromptLists?.[key];
      return !(value === '' && list?.mode === 'required' && list.items.length === 0);
    }),
  );
  const filterKey = JSON.stringify(submittedFilters);
  const continuationFilterKey =
    continuationUsesSubmittedFilters && initialQuery ? initialQuery.filters : filterKey;
  const rowKey = (key: RecordValues) =>
    JSON.stringify(Object.entries(key).sort(([a], [b]) => a.localeCompare(b)));
  useEffect(() => {
    if (restored.current) {
      restored.current = false;
      return;
    }
    if (!searched) return;
    let live = true;
    setPage(undefined);
    setDeclinedMore(false);
    setError('');
    const generation = ++delivery.current;
    continuation.current = undefined;
    setContinuing(false);
    const cancel = activityTimeout(() => {
      const query = {
        search,
        refresh: searchRequest,
        remember: remember ? ('true' as const) : ('false' as const),
        offset: String(offset),
        ...(sort ? { sort } : {}),
        direction,
        filters: filterKey,
        parameters: parameterKey,
      };
      const active = () => live && generation === delivery.current;
      const accept = (value: AppPage) => {
        if (!active()) return;
        setError('');
        setPage(value);
        if (
          multiple &&
          onSelectRows &&
          fn.attributes.ProcessRowIfOnlyOne === 'T' &&
          !value.hasMore &&
          value.records.length === 1
        )
          setSelectedRows([{ key: value.records[0]!.key, revision: value.records[0]!.revision }]);
      };
      const refuse = (error: unknown) => {
        if (active()) listError(error, generation);
      };
      if (loadPage) void loadPage(query, multiple ? selectedRows : undefined).then(accept, refuse);
      else
        void workspaceRead.run(
          directListRequest({ param: { id, functionId: fn.id }, query }, api),
          accept,
          refuse,
          active,
        );
    }, 180);
    cancelQuery.current = cancel;
    return () => {
      live = false;
      delivery.current++;
      cancel();
    };
  }, [
    id,
    fn.id,
    search,
    filterKey,
    offset,
    sort,
    direction,
    parameterKey,
    loadPage,
    searched,
    searchRequest,
    remember,
  ]);
  const columns = fn.columns.filter(
    (column) => screenItemLayout(document, table.id, column, true).visible,
  );
  // A retained query advances the server step. Its debounce interval is already
  // pending work: an enabled close can otherwise lose its click as the query
  // starts and disables/replaces the control. Keep search typing available.
  const actionsBusy =
    busy || continuing || workspaceRead.retrying || (!!loadPage && searched && !page && !error);
  const actions = buttons ?? listButtons(document, fn);
  const buttonKeys = listButtonKeys(document, fn);
  const actionDisabled = (button: HeaderDialog['buttons'][number]) =>
    actionsBusy ||
    !button.enabled ||
    (button.action === 'OUTPUT' && searched && !page) ||
    (button.action === 'RETURN_ROWS' &&
      (!onSelectRows || !page || !selectedRows.length || selectedRows.length > 200)) ||
    (!onButton && !['EXIT', 'NULL', 'RETURN_ROWS'].includes(button.action));
  const activate = (button: HeaderDialog['buttons'][number]) => {
    if (continuation.current !== undefined || actionDisabled(button)) return;
    // Keep R06/R07's NULL/RETURN_ROWS wire actions; availability is still server-validated.
    if (button.action === 'RETURN_ROWS') void onSelectRows?.(selectedRows);
    else if (button.action === 'NULL') {
      if (onReturnNull) onReturnNull();
      else
        onReturn({ ...parameters, RETURN_CODE: '00', ...nullSelectionReturn(document, fn, table) });
    } else if (onButton) onButton(button.id, multiple ? selectedRows : [], submittedFilters);
    else if (button.action === 'EXIT') close();
  };
  const linked = (options: string) => {
    try {
      return { call: listLinkedCall(options), error: '' };
    } catch (error) {
      return { call: undefined, error: errorMessage(error) };
    }
  };
  const close = () => {
    if (actionsBusy) return;
    if (loadPage) onClose();
    else {
      try {
        onReturn({ ...parameters, RETURN_CODE: '00' });
      } catch (error) {
        setError(errorMessage(error));
      }
    }
  };
  return (
    <Modal
      title={fn.name}
      width={screenDialogSize(fn).width}
      height={screenDialogSize(fn).height}
      focusKey={'selection:' + fn.id}
      onClose={close}
      busy={actionsBusy}
      buttonKeys={Object.fromEntries(
        Object.entries(buttonKeys).map(([number, id]) => ['F' + number, id]),
      )}
    >
      <RuntimeHelp />
      {outputNotice}
      <fieldset
        className="function-prompt"
        disabled={busy}
        style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}
        data-runtime-prompt
      >
        <p className="muted">
          {multiple
            ? '返信する行にチェックを付けてください。検索条件や並び順を変えると選択を解除します。'
            : rowMode === 'detail'
              ? '行を選ぶと、詳細処理を開きます。'
              : rowMode === 'none'
                ? 'この一覧では行選択が無効です。'
                : '行を選ぶと、呼び出し元の処理に戻ります。'}
        </p>
        {loadPage && (
          <p className="muted">この一覧を閉じると、この処理でそれまでに行った変更が確定します。</p>
        )}
        <ExecutionMessage dialog={{ message: message ?? '', messageSeverity }} fallback="status" />
        <label>
          候補を検索
          <input
            aria-label="候補を検索"
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
              setSearchRequest(crypto.randomUUID());
              setRemember(true);
              setOffset(0);
              setSelectedRows([]);
            }}
          />
        </label>
        {!searched && (
          <button
            type="button"
            className="button secondary"
            onClick={() => {
              setFilters((values) => ({ ...metadata?.filterDefaults, ...values }));
              setSearched(true);
              setSearchRequest(crypto.randomUUID());
              setRemember(true);
            }}
          >
            検索
          </button>
        )}
        {searched && (
          <button
            type="button"
            className="button secondary small"
            onClick={() => {
              setFilters((values) => ({
                ...page?.filterDefaults,
                ...metadata?.filterDefaults,
                ...values,
              }));
              setOffset(0);
              setSelectedRows([]);
              setSearchRequest(crypto.randomUUID());
              setRemember(true);
            }}
          >
            再検索
          </button>
        )}
        <MetadataFilters
          id={id}
          document={document}
          table={table}
          callerFunctionId={fn.id}
          fields={fn.filters}
          values={filters}
          defaults={page?.filterDefaults ?? metadata?.filterDefaults}
          choices={page?.fieldChoices ?? metadata?.fieldChoices}
          promptLists={page?.filterPromptLists ?? metadata?.filterPromptLists}
          promptReturnMode="non99"
          onPrompt={
            onFilterPrompt
              ? (source, values) => {
                  // This prompt claims the retained step immediately, but its
                  // reply may leave this parent mounted beyond the debounce.
                  cancelQuery.current?.();
                  onFilterPrompt(source, values);
                }
              : undefined
          }
          onChange={(values) => {
            setFilters(values);
            setSearchRequest(crypto.randomUUID());
            setRemember(true);
            setOffset(0);
            setSelectedRows([]);
          }}
        />
        {error && <Notice>{error}</Notice>}
        {workspaceRead.button}
        {prepared.error && <Notice>{prepared.error}</Notice>}
        {metadata?.diagnostic && !page && <Notice>{metadata.diagnostic}</Notice>}
        {externalError && <Notice>{externalError}</Notice>}
        {!page && !error && searched && <Loading />}
        {!searched && <p role="status">検索を押すまで一覧は読み込みません。</p>}
        {page && (
          <>
            {sort && (
              <button
                type="button"
                className="button subtle"
                disabled={actionsBusy}
                onClick={() => {
                  setSort('');
                  setDirection('asc');
                  setSearchRequest(crypto.randomUUID());
                  setOffset(0);
                  setSelectedRows([]);
                }}
              >
                定義順に戻す
              </button>
            )}
            <RuntimeOutputMenu
              actions={actions
                .filter((action) => action.action === 'OUTPUT')
                .map((action) => ({ ...action, enabled: !actionDisabled(action) }))}
              busy={actionsBusy}
              onOutput={(source) => {
                const action = actions.find((action) => action.id === source);
                if (action) activate(action);
              }}
            >
              <ScreenTable
                document={document}
                table={table.id}
                columns={columns}
                trailing={1}
                className="table-wrap"
              >
                <table
                  onKeyDown={runtimeRowKeyDown}
                  aria-describedby={page.pagedRead ? readStateId : undefined}
                >
                  <thead>
                    <tr>
                      {columns.map((column, index) => (
                        <th
                          key={index}
                          aria-sort={
                            sort === column.source
                              ? direction === 'asc'
                                ? 'ascending'
                                : 'descending'
                              : undefined
                          }
                          style={{
                            width: screenItemLayout(document, table.id, column, true).width,
                          }}
                        >
                          <button
                            type="button"
                            className="text-button"
                            onClick={() => {
                              setSort(column.source);
                              setSearchRequest(crypto.randomUUID());
                              setDirection(
                                sort === column.source && direction === 'asc' ? 'desc' : 'asc',
                              );
                              setOffset(0);
                              setSelectedRows([]);
                            }}
                          >
                            {screenItemLayout(document, table.id, column, true).caption}
                            {sort === column.source ? (direction === 'asc' ? ' ↑' : ' ↓') : ''}
                          </button>
                        </th>
                      ))}
                      <th className="prompt-selection">選択</th>
                    </tr>
                  </thead>
                  <tbody>
                    {page.records.map((record) => (
                      <tr key={JSON.stringify(record.key)}>
                        {columns.map((column, index) => (
                          <td
                            key={index}
                            style={{
                              whiteSpace:
                                screenItemLayout(document, table.id, column, true).rows > 1
                                  ? 'pre-wrap'
                                  : undefined,
                            }}
                          >
                            {linked(column.options).call || linked(column.options).error ? (
                              <button
                                type="button"
                                className="text-button"
                                aria-label={
                                  'リンク ' +
                                  (column.caption || column.source) +
                                  ' ' +
                                  Object.values(record.key).join(' / ')
                                }
                                disabled={actionsBusy || !onLink || !!linked(column.options).error}
                                title={linked(column.options).error || undefined}
                                onClick={() =>
                                  onLink?.(
                                    column.source,
                                    record,
                                    submittedFilters,
                                    multiple ? selectedRows : [],
                                  )
                                }
                              >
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
                              </button>
                            ) : (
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
                            )}
                          </td>
                        ))}
                        <td className="prompt-selection">
                          {multiple ? (
                            <input
                              type="checkbox"
                              data-row-control
                              aria-label={'行を選択 ' + Object.values(record.key).join(' / ')}
                              disabled={actionsBusy || !onSelectRows}
                              checked={selectedRows.some(
                                (row) => rowKey(row.key) === rowKey(record.key),
                              )}
                              onChange={(event) =>
                                setSelectedRows((previous) =>
                                  event.target.checked
                                    ? [
                                        ...previous.filter(
                                          (row) => rowKey(row.key) !== rowKey(record.key),
                                        ),
                                        { key: record.key, revision: record.revision },
                                      ]
                                    : previous.filter(
                                        (row) => rowKey(row.key) !== rowKey(record.key),
                                      ),
                                )
                              }
                            />
                          ) : (
                            <button
                              type="button"
                              data-row-control
                              aria-label="この行を選択"
                              className="button secondary small"
                              disabled={
                                actionsBusy ||
                                rowMode === 'none' ||
                                (rowMode === 'detail' && !onSelect)
                              }
                              onClick={async () => {
                                if (continuation.current !== undefined) return;
                                try {
                                  if (onSelect) await onSelect(record);
                                  else
                                    onReturn(
                                      selectionReturn(fn, table, record, parameters, document),
                                    );
                                } catch (error) {
                                  setError(errorMessage(error));
                                }
                              }}
                            >
                              選択
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {!page.records.length && <p className="table-empty">候補がありません。</p>}
              </ScreenTable>
            </RuntimeOutputMenu>
            {page.pagedRead && (
              <p id={readStateId} className="runtime-list-read-state">
                読込済み {page.loadedCount}件（走査 {page.readCount}
                行）。選択は表示中の行、出力は読込済みの行が対象です。
                {page.hasMore
                  ? ' 未読の行があります。次のページまたは全件読取を選べます。'
                  : ' 読取完了。'}
                {' 初回検索時の対象を読みます。追加行・順序変更は再検索で反映します。'}
                {!!page.missingCount &&
                  ` 読取時にキーが見つからなかった${page.missingCount}件を除外しました（削除・キー変更など）。`}
              </p>
            )}
            {page.pagedRead && page.hasMore && (
              <button
                type="button"
                className="button secondary"
                disabled={actionsBusy}
                onClick={async () => {
                  const generation = beginContinuation();
                  if (generation === undefined) return;
                  try {
                    const query = {
                      search,
                      sort,
                      direction,
                      refresh: searchRequest,
                      remember,
                      filters: continuationFilterKey,
                      parameters: parameterKey,
                      offset: page.readCount ?? 0,
                      more: true,
                      readAll: true,
                    };
                    const active = () => generation === delivery.current;
                    const accept = (next: AppPage) => {
                      if (!active()) return;
                      setError('');
                      setPage(next);
                      setOffset(next.offset);
                    };
                    if (loadPage)
                      accept(await loadPage(query, multiple ? selectedRows : undefined));
                    else
                      await workspaceRead.run(
                        directListRequest(
                          {
                            param: { id, functionId: fn.id },
                            query: {
                              ...query,
                              offset: String(query.offset),
                              more: 'true',
                              readAll: 'true',
                            },
                          },
                          api,
                        ),
                        accept,
                        (cause) => listError(cause, generation),
                        active,
                      );
                  } catch (error) {
                    listError(error, generation);
                  } finally {
                    endContinuation(generation);
                  }
                }}
              >
                全件を読む
              </button>
            )}
            {page.hasMore && !declinedMore && (
              <button
                ref={moreButton}
                type="button"
                className="button secondary"
                disabled={actionsBusy}
                onClick={async () => {
                  if (continuation.current !== undefined) return;
                  const more =
                    page.pagedRead || window.confirm('続きを読む（現在の行を保持）しますか？');
                  if (!more) {
                    setDeclinedMore(true);
                    if (!loadPage) return;
                  }
                  const generation = beginContinuation();
                  if (generation === undefined) return;
                  try {
                    const query = {
                      search,
                      sort,
                      direction,
                      refresh: searchRequest,
                      remember,
                      filters: continuationFilterKey,
                      parameters: parameterKey,
                      offset: page.readCount ?? 0,
                      more,
                    };
                    const active = () => generation === delivery.current;
                    const accept = (next: AppPage) => {
                      if (!active()) return;
                      setError('');
                      if (
                        multiple &&
                        onSelectRows &&
                        fn.attributes.ProcessRowIfOnlyOne === 'T' &&
                        !next.hasMore &&
                        next.records.length === 1
                      )
                        setSelectedRows([
                          { key: next.records[0]!.key, revision: next.records[0]!.revision },
                        ]);
                      if (next.pagedRead) setOffset(next.offset);
                      setPage(
                        loadPage || next.pagedRead
                          ? next
                          : more
                            ? {
                                ...next,
                                records: [...page.records, ...next.records],
                                readCount: (page.readCount ?? 0) + (next.readCount ?? 0),
                                offset: 0,
                              }
                            : { ...page, hasMore: false },
                      );
                    };
                    if (loadPage)
                      accept(await loadPage(query, multiple ? selectedRows : undefined));
                    else
                      await workspaceRead.run(
                        directListRequest(
                          {
                            param: { id, functionId: fn.id },
                            query: {
                              ...query,
                              offset: String(query.offset),
                              more: more ? 'true' : 'false',
                            },
                          },
                          api,
                        ),
                        accept,
                        (cause) => listError(cause, generation),
                        active,
                      );
                  } catch (error) {
                    listError(error, generation);
                  } finally {
                    endContinuation(generation);
                  }
                }}
              >
                続きを読む
              </button>
            )}
            <div className="pagination">
              <span>
                {page.pagedRead && page.hasMore ? '元データ候補 ' : ''}
                {page.total}件中 {page.total ? page.offset + 1 : 0}–
                {page.offset + page.records.length}件
              </span>
              <button
                type="button"
                className="button secondary small"
                disabled={!offset}
                onClick={() => setOffset(Math.max(0, offset - page.limit))}
              >
                前へ
              </button>
              <button
                type="button"
                className="button secondary small"
                disabled={
                  page.pagedRead
                    ? !page.hasMore && offset + page.limit >= (page.loadedCount ?? 0)
                    : page.hasMore !== undefined || offset + page.limit >= page.total
                }
                onClick={() => {
                  if (
                    page.pagedRead &&
                    page.hasMore &&
                    offset + page.limit >= (page.loadedCount ?? 0)
                  )
                    moreButton.current?.click();
                  else setOffset(offset + page.limit);
                }}
              >
                次へ
              </button>
            </div>
          </>
        )}
        <div className="modal-actions">
          {multiple && <span className="muted">{selectedRows.length}件を選択</span>}
          {actions.map((button) => (
            <button
              key={button.id}
              data-function-button={button.id}
              type="button"
              className="button secondary"
              disabled={actionDisabled(button)}
              title={button.reason}
              aria-keyshortcuts={
                Object.entries(buttonKeys)
                  .filter(([, id]) => id === button.id)
                  .map(([number]) => 'F' + number)
                  .join(' ') || undefined
              }
              onClick={() => {
                try {
                  activate(button);
                } catch (error) {
                  setError(errorMessage(error));
                }
              }}
            >
              {button.caption}
              {!button.enabled && button.action !== 'RETURN_ROWS' ? '（未対応）' : ''}
            </button>
          ))}
          <button type="button" className="button secondary" disabled={actionsBusy} onClick={close}>
            閉じて戻る
          </button>
        </div>
      </fieldset>
    </Modal>
  );
}

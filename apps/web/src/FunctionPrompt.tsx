import { createContext, useContext, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  fieldChoiceLabel,
  promptCall,
  promptTarget,
  promptParameters,
  promptResult,
  selectionReturn,
  nullSelectionReturn,
  sourceField,
  type AppPage,
  type AppRecord,
  type ExecuteQuery,
  type ModelDocument,
  type ModelFunction,
  type ModelTable,
  type PromptCall,
  type RecordValues,
  type ExecutionReply,
} from '@xtea/model';
import { api, readResponse, errorMessage } from './api';
import { Loading, Modal, Notice } from './components';
import { MetadataFilters } from './MetadataFilters';

const PromptDepth = createContext(0);

export function PromptButton({
  id,
  document,
  options,
  caption,
  disabled,
  read,
  onApply,
}: {
  id: string;
  document: ModelDocument;
  options: string;
  caption: string;
  disabled?: boolean;
  read: (source: string) => string | null | undefined;
  onApply: (values: RecordValues) => void;
}) {
  const depth = useContext(PromptDepth);
  const [opened, setOpened] = useState<{
    call: PromptCall;
    fn: ModelFunction;
    table: ModelTable;
    parameters: RecordValues;
  }>();
  const [error, setError] = useState('');
  let call: PromptCall | undefined;
  let unavailable = '';
  try {
    call = promptCall(options);
    if (call) promptTarget(document, call);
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
        aria-label={caption + 'を検索して選択'}
        disabled={disabled || !!unavailable}
        title={unavailable || undefined}
        onClick={() => {
          setError('');
          try {
            setOpened({
              call: call!,
              ...promptTarget(document, call!),
              parameters: promptParameters(call!, read),
            });
          } catch (error) {
            setError(errorMessage(error));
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
            <FunctionPrompt
              id={id}
              document={document}
              fn={opened.fn}
              table={opened.table}
              parameters={opened.parameters}
              onClose={() => setOpened(undefined)}
              onReturn={(returned) => {
                onApply(promptResult(opened.call, returned));
                setOpened(undefined);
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
  onSelect,
  onSelectRows,
  onReturnNull,
  selected = [],
  message,
  busy = false,
  externalError,
}: {
  id: string;
  document: ModelDocument;
  fn: ModelFunction;
  table: ModelTable;
  parameters: RecordValues;
  onClose: () => void;
  onReturn: (returned: RecordValues) => void;
  loadPage?: (query: ExecuteQuery) => Promise<AppPage>;
  onSelect?: (record: AppRecord) => Promise<void>;
  onSelectRows?: (records: NonNullable<ExecutionReply['selections']>) => Promise<void>;
  onReturnNull?: () => void;
  selected?: NonNullable<ExecutionReply['selections']>;
  message?: string;
  busy?: boolean;
  externalError?: string;
}) {
  const [page, setPage] = useState<AppPage>();
  const [search, setSearch] = useState('');
  const [filters, setFilters] = useState<RecordValues>({});
  const [offset, setOffset] = useState(0);
  const [sort, setSort] = useState('');
  const [direction, setDirection] = useState<'asc' | 'desc'>('asc');
  const [error, setError] = useState('');
  const [selectedRows, setSelectedRows] = useState(selected);
  const rowKey = (key: RecordValues) =>
    JSON.stringify(Object.entries(key).sort(([a], [b]) => a.localeCompare(b)));
  useEffect(() => {
    let live = true;
    setPage(undefined);
    setError('');
    const timer = setTimeout(() => {
      const query = {
        search,
        offset: String(offset),
        ...(sort ? { sort } : {}),
        direction,
        filters: JSON.stringify(filters),
        parameters: JSON.stringify(parameters),
      };
      void (
        loadPage
          ? loadPage(query)
          : api.api.projects[':id'].execute[':functionId'].records
              .$get({
                param: { id, functionId: fn.id },
                query,
              })
              .then(readResponse)
      )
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
  }, [id, fn.id, search, filters, offset, sort, direction, parameters, loadPage]);
  const columns = fn.columns.filter((column) => column.visible);
  const close = () => {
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
    <Modal title={fn.name} onClose={close} busy={busy}>
      <div className="function-prompt" data-runtime-prompt>
        <p className="muted">
          {onSelectRows
            ? '返信する行にチェックを付けてください。検索条件や並び順を変えると選択を解除します。'
            : '行を選ぶと、呼び出し元の処理に戻ります。'}
        </p>
        {loadPage && (
          <p className="muted">この一覧を閉じると、この処理でそれまでに行った変更が確定します。</p>
        )}
        {message && <p role="status">{message}</p>}
        <label>
          候補を検索
          <input
            aria-label="候補を検索"
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
              setOffset(0);
              setSelectedRows([]);
            }}
          />
        </label>
        <MetadataFilters
          id={id}
          document={document}
          table={table}
          fields={fn.filters}
          values={filters}
          defaults={page?.filterDefaults}
          choices={page?.fieldChoices}
          onChange={(values) => {
            setFilters(values);
            setOffset(0);
            setSelectedRows([]);
          }}
        />
        {error && <Notice>{error}</Notice>}
        {externalError && <Notice>{externalError}</Notice>}
        {!page && !error && <Loading />}
        {page && (
          <>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    {columns.map((column, index) => (
                      <th key={index}>
                        <button
                          type="button"
                          className="text-button"
                          onClick={() => {
                            setSort(column.source);
                            setDirection(
                              sort === column.source && direction === 'asc' ? 'desc' : 'asc',
                            );
                            setOffset(0);
                            setSelectedRows([]);
                          }}
                        >
                          {column.caption ||
                            sourceField(document, table, column.source)?.field.name ||
                            column.source}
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
                        <td key={index}>
                          {fieldChoiceLabel(
                            page.fieldChoices?.[column.source],
                            record.values[column.source] ?? null,
                          ) ?? '—'}
                        </td>
                      ))}
                      <td className="prompt-selection">
                        {onSelectRows ? (
                          <input
                            type="checkbox"
                            aria-label={'行を選択 ' + Object.values(record.key).join(' / ')}
                            disabled={busy}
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
                            aria-label="この行を選択"
                            className="button secondary small"
                            disabled={busy}
                            onClick={async () => {
                              try {
                                if (onSelect) await onSelect(record);
                                else onReturn(selectionReturn(fn, table, record, parameters));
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
            </div>
            <div className="pagination">
              <span>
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
                disabled={offset + page.limit >= page.total}
                onClick={() => setOffset(offset + page.limit)}
              >
                次へ
              </button>
            </div>
          </>
        )}
        <div className="modal-actions">
          {(onReturnNull || !loadPage) && fn.buttons.some((button) => button.action === 'NULL') && (
            <button
              type="button"
              className="button secondary"
              disabled={busy}
              onClick={() => {
                try {
                  if (onReturnNull) onReturnNull();
                  else
                    onReturn({
                      ...parameters,
                      RETURN_CODE: '00',
                      ...Object.fromEntries(
                        Object.entries(nullSelectionReturn(document, fn, table)).map(
                          ([key, value]) => [key, value == null ? null : String(value)],
                        ),
                      ),
                    });
                } catch (error) {
                  setError(errorMessage(error));
                }
              }}
            >
              {fn.buttons.find((button) => button.action === 'NULL')?.caption || '空値を返信'}
            </button>
          )}
          {onSelectRows && (
            <>
              <span className="muted">{selectedRows.length}件を選択</span>
              <button
                type="button"
                className="button primary"
                disabled={busy || !page || !selectedRows.length || selectedRows.length > 200}
                onClick={() => void onSelectRows(selectedRows)}
              >
                {fn.buttons.find((button) => button.action === 'RETURN_ROWS')?.caption ||
                  '選択した行を返信'}
              </button>
            </>
          )}
          {fn.buttons
            .filter(
              (button) =>
                button.action !== 'EXIT' &&
                !(onSelectRows && button.action === 'RETURN_ROWS') &&
                !((onReturnNull || !loadPage) && button.action === 'NULL'),
            )
            .map((button, index) => (
              <button
                key={index}
                type="button"
                className="button secondary small"
                disabled
                title={'未対応: ' + button.action}
              >
                {button.caption}（未対応）
              </button>
            ))}
          <button type="button" className="button secondary" disabled={busy} onClick={close}>
            閉じて戻る
          </button>
        </div>
      </div>
    </Modal>
  );
}

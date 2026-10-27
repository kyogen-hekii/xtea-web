import './AggregateRowAdditions.css';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type {
  AggregateAdditionDraft,
  AggregateAdditionInput,
  AggregateAdditionState,
  AppAggregate,
  ModelDocument,
  ModelFunction,
  RecordValues,
  HeaderDialog,
} from '@xtea/model';
import {
  listChildMessage,
  aggregateButtons,
  additionListControls,
  buttonDefinitions,
  recordFieldVisible,
  screenColumnGrid,
  screenItemLayout,
} from '@xtea/model';
import { api, errorMessage, readResponse } from './api';
import { Modal, Notice } from './components';
import { ScriptLauncher } from './ScriptLauncher';
import { MetadataFilters } from './MetadataFilters';
import { ExecutionReturnContext } from './ExecutionReturnContext';

export function AggregateRowAdditions({
  id,
  document,
  fn,
  snapshot,
  headerKey,
  draft,
  disabled,
  onApply,
  onPending,
  retainedRequest,
  buttons,
  buttonKeys = {},
}: {
  id: string;
  document: ModelDocument;
  fn: ModelFunction;
  snapshot?: AppAggregate;
  headerKey: RecordValues;
  draft: AggregateAdditionDraft;
  disabled: boolean;
  onApply: (state: AggregateAdditionState) => void;
  onPending: (pending: boolean) => void;
  retainedRequest?: (input: AggregateAdditionInput) => Promise<AggregateAdditionState | undefined>;
  buttons?: HeaderDialog['buttons'];
  buttonKeys?: Record<string, string>;
}) {
  const [state, setState] = useState<AggregateAdditionState>({});
  const [selected, setSelected] = useState<string[]>([]);
  const [search, setSearch] = useState('');
  const [filters, setFilters] = useState<RecordValues>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const finishing = useRef(false);
  const opener = useRef<HTMLElement | undefined>(undefined);
  useEffect(() => {
    setState(snapshot?.rowAddition ?? {});
    if (!snapshot?.rowAddition?.draft) setError('');
  }, [snapshot?.revision, snapshot?.rowAddition]);
  useEffect(() => {
    setSelected([]);
    setError('');
  }, [snapshot?.revision, snapshot?.rowAddition?.offerId]);
  useEffect(() => {
    const pending = busy || !!state.offerId || !!state.child;
    onPending(pending);
    if (!pending && opener.current && !opener.current.matches(':disabled')) {
      opener.current.focus();
      opener.current = undefined;
    }
  }, [busy, state.offerId, state.child?.id]);
  const route = api.api.projects[':id'].execute[':functionId'].aggregate.add;
  type Operation = {
    [A in AggregateAdditionInput['action']]: Omit<
      Extract<AggregateAdditionInput, { action: A }>,
      'key' | 'revision'
    >;
  }[AggregateAdditionInput['action']];
  async function request(operation: Operation) {
    if (!snapshot) return;
    if (
      (operation.action === 'call' || (operation.action === 'list' && !state.offerId)) &&
      window.document.activeElement instanceof HTMLElement
    )
      opener.current = window.document.activeElement;
    setBusy(true);
    setError('');
    try {
      const input = {
        ...operation,
        key: headerKey,
        revision: snapshot.revision,
      } as AggregateAdditionInput;
      const next = retainedRequest
        ? await retainedRequest(input)
        : await readResponse(
            await route.$post({
              param: { id, functionId: fn.id },
              json: {
                ...operation,
                key: headerKey,
                revision: snapshot.revision,
              } as AggregateAdditionInput,
            }),
          );
      if (!next) return;
      setState(next);
      if (next.added?.length) onApply(next);
      return next;
    } catch (cause) {
      setError(errorMessage(cause));
      if (operation.action === 'cancel') setState({ draft: state.draft });
    } finally {
      setBusy(false);
    }
  }
  const send = request;
  async function finish(message?: string) {
    if (!state.child || finishing.current) return;
    finishing.current = true;
    const next = await send({ action: 'finish', executionId: state.child.id });
    if (next && message) setError(message);
    setState((previous) => ({ ...previous, child: undefined }));
    finishing.current = false;
  }
  const list = fn.addRowList;
  const candidateControls = additionListControls(list?.buttons ?? []);
  const columns = list?.columns.filter(recordFieldVisible) ?? [];
  const grid = screenColumnGrid(document, list?.table ?? '', columns);
  const calls = fn.buttons
    .map((button, index) => ({ ...button, index }))
    .filter(
      (button) =>
        button.action.startsWith('CALL_TO_ADD') &&
        (!buttons || buttons.some((slot) => slot.id === String(button.index))),
    );
  const listButtons = (buttons ?? aggregateButtons(document, fn)).filter(
    (button) => button.action === 'ADD_SELECTED',
  );
  // An unnumbered Web fallback exists only when no ADD_SELECTED definition was supplied.
  const listEntries = listButtons.length
    ? listButtons
    : buttonDefinitions(document, fn).some((button) => button.action === 'ADD_SELECTED')
      ? []
      : [{ id: '', caption: '候補から行を追加', enabled: true, reason: undefined }];
  const shortcuts = (id: string) =>
    Object.entries(buttonKeys)
      .filter(([, target]) => target === id)
      .map(([key]) => key)
      .join(' ') || undefined;
  if (!list && !calls.length) return null;
  return (
    <>
      <div className="definition-tools" aria-label="明細行の追加操作">
        {list &&
          listEntries.map((button) => (
            <span key={button.id}>
              <button
                type="button"
                className="button secondary"
                data-function-button={button.id ? 'definition-' + button.id : undefined}
                aria-keyshortcuts={button.id ? shortcuts('definition-' + button.id) : undefined}
                disabled={disabled || busy || !!state.child || !!state.offerId || !button.enabled}
                title={button.reason}
                onClick={() => {
                  setSearch('');
                  setFilters({});
                  setSelected([]);
                  void send({
                    action: 'list',
                    ...(button.id ? { button: Number(button.id) } : {}),
                    draft,
                    query: { search: '', offset: 0, direction: 'asc' },
                  });
                }}
              >
                {button.caption}
              </button>
              {button.reason && <small>{button.reason}</small>}
            </span>
          ))}
        {calls.map((button) => (
          <button
            type="button"
            className="button secondary"
            key={button.index}
            data-function-button={'definition-' + button.index}
            aria-keyshortcuts={shortcuts('definition-' + button.index)}
            title={buttons?.find((slot) => slot.id === String(button.index))?.reason}
            disabled={
              disabled ||
              busy ||
              !!state.child ||
              !!state.offerId ||
              (!!buttons && !buttons.find((slot) => slot.id === String(button.index))?.enabled)
            }
            onClick={() => void send({ action: 'call', button: button.index, draft })}
          >
            {button.caption || '外部から行を追加'}
          </button>
        ))}
      </div>
      {error && !state.offerId && <Notice>{error}</Notice>}
      {state.offerId &&
        createPortal(
          <div data-aggregate-row-add>
            <Modal
              title="行追加候補"
              busy={busy}
              buttonKeys={candidateControls.keys}
              onClose={() => void send({ action: 'cancel', offerId: state.offerId! })}
            >
              {error && <Notice>{error}</Notice>}
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  setSelected([]);
                  void send({
                    action: 'list',
                    draft: state.draft!,
                    query: {
                      search,
                      filters: JSON.stringify(filters),
                      offset: 0,
                      direction: 'asc',
                    },
                  });
                }}
              >
                {list && (
                  <MetadataFilters
                    id={id}
                    document={document}
                    table={document.tables.find((t) => t.id === list.table)!}
                    fields={list.filters}
                    values={filters}
                    defaults={state.page?.filterDefaults}
                    choices={state.page?.fieldChoices}
                    promptLists={state.page?.filterPromptLists}
                    promptsDisabled
                    onChange={setFilters}
                  />
                )}
                <label>
                  候補を検索
                  <input
                    aria-label="候補を検索"
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                    disabled={busy}
                  />
                </label>
                <button className="button secondary" disabled={busy}>
                  検索
                </button>
              </form>
              <p role="status">
                {selected.length}行を選択・{state.candidates?.length ?? 0}
                件の候補（一度に200行まで）
              </p>
              <div className="aggregate-candidates">
                {state.candidates?.map((row) => {
                  const key = JSON.stringify(row.key);
                  return (
                    <label key={key} className="aggregate-candidate">
                      <input
                        type="checkbox"
                        aria-label={'候補 ' + Object.values(row.key).join(' / ')}
                        checked={selected.includes(key)}
                        disabled={busy}
                        onChange={(event) =>
                          setSelected((previous) =>
                            event.target.checked
                              ? [...previous, key]
                              : previous.filter((item) => item !== key),
                          )
                        }
                      />
                      <span
                        className="aggregate-candidate-values"
                        style={{
                          gridTemplateColumns: grid.tracks,
                          gridTemplateRows: `repeat(${grid.rows}, minmax(2.5rem, auto))`,
                        }}
                      >
                        {columns.map((column, index) => (
                          <span
                            key={column.source}
                            data-candidate-source={column.source}
                            style={grid.cells[index]}
                          >
                            <strong>
                              {screenItemLayout(document, list!.table, column, 'columns').caption}
                            </strong>
                            <span>
                              {row.displayValues?.[column.source] ??
                                row.values[column.source] ??
                                '（空値）'}
                            </span>
                          </span>
                        ))}
                      </span>
                    </label>
                  );
                })}
              </div>
              {!state.candidates?.length && <p>条件に合う候補はありません。</p>}
              <div className="aggregate-actions">
                {candidateControls.buttons.map((button) => (
                  <span key={button.id}>
                    <button
                      type="button"
                      className={
                        'button ' + (button.action === 'ADD_SELECTED' ? 'primary' : 'secondary')
                      }
                      data-function-button={button.id}
                      data-button-position={button.position}
                      aria-keyshortcuts={
                        Object.entries(candidateControls.keys)
                          .filter(([, id]) => id === button.id)
                          .map(([key]) => key)
                          .join(' ') || undefined
                      }
                      disabled={
                        busy ||
                        !button.enabled ||
                        (button.action === 'ADD_SELECTED' &&
                          (!selected.length || selected.length > 200))
                      }
                      title={button.reason}
                      onClick={() => {
                        if (button.action === 'EXIT')
                          void send({ action: 'cancel', offerId: state.offerId! });
                        else if (button.action === 'ADD_SELECTED')
                          void send({
                            action: 'select',
                            offerId: state.offerId!,
                            selections: state
                              .candidates!.filter((row) =>
                                selected.includes(JSON.stringify(row.key)),
                              )
                              .map((row) => ({ key: row.key, revision: row.revision })),
                          });
                      }}
                    >
                      {button.caption}
                    </button>
                    {button.reason && <small>{button.reason}</small>}
                  </span>
                ))}
              </div>
            </Modal>
          </div>,
          window.document.body,
        )}
      {state.child &&
        createPortal(
          <div data-aggregate-row-add>
            <ExecutionReturnContext.Provider value={() => false}>
              <ScriptLauncher
                id={id}
                document={document}
                fn={document.functions.find((fn) => fn.id === state.child!.functionId)!}
                definitionRevision={snapshot!.definitionRevision}
                initialState={state.child}
                embedded
                onFinished={(next) =>
                  void finish(
                    next.status === 'cancelled'
                      ? next.error
                      : next.result?.RETURN_MESSAGE != null &&
                          !['00', '10'].includes(String(next.result.RETURN_CODE))
                        ? listChildMessage(next.result)
                        : undefined,
                  )
                }
                onClose={() => void finish()}
              />
            </ExecutionReturnContext.Provider>
          </div>,
          window.document.body,
        )}
    </>
  );
}

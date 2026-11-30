import './AggregateRowAdditions.css';
import {
  useContext,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type Ref,
} from 'react';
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
  sourceField,
  screenColumnGrid,
  screenItemLayout,
} from '@xtea/model';
import {
  aggregateFrameHeaders,
  checkpointConflict,
  workspaceAttemptHeaders,
  useApi,
  errorMessage,
  readResponse,
} from './api';
import { Modal, Notice, ScrollRegion } from './components';
import { ScriptLauncher } from './ScriptLauncher';
import { MetadataFilters } from './MetadataFilters';
import { ExecutionReturnContext, useRuntimeDetachedAggregate } from './ExecutionReturnContext';
import { RuntimeRenderScopeContext } from './RuntimeRenderScope';
import { validRuntimeStartResponse } from './runtime-fetch';

export function childOutcomeMessage(
  child: NonNullable<AggregateAdditionState['child']>,
): string | undefined {
  if (child.status === 'cancelled' || child.status === 'failed') return child.error;
  // A detached child may complete without another dialog. Preserve the same
  // host-classified error when its retained parent consumes the result.
  if (child.errorDiagnostics?.length) return child.errorDiagnostics.join('\n');
  return child.result?.RETURN_MESSAGE != null &&
    !['00', '10'].includes(String(child.result.RETURN_CODE))
    ? listChildMessage(child.result)
    : undefined;
}

export type AggregatePromptHandle = { invoke: (source: string, row?: number) => void };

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
  onChildStarting,
  onChildStarted,
  onChildFinished,
  onChildRecover,
  onOfferAdvance,
  retainedRequest,
  buttons,
  buttonKeys = {},
  promptRef,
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
  onChildStarting?: () => void;
  onChildStarted?: () => void;
  onChildFinished?: (message?: string) => void;
  onChildRecover?: () => Promise<AggregateAdditionState>;
  onOfferAdvance?: () => Promise<void>;
  retainedRequest?: (input: AggregateAdditionInput) => Promise<AggregateAdditionState | undefined>;
  buttons?: HeaderDialog['buttons'];
  buttonKeys?: Record<string, string>;
  promptRef?: Ref<AggregatePromptHandle>;
}) {
  const api = useApi();
  const renderScope = useContext(RuntimeRenderScopeContext);
  const returnExecution = useContext(ExecutionReturnContext);
  const detached = useRuntimeDetachedAggregate({
    enabled: renderScope.role === 'runtime' && !retainedRequest,
    project: id,
    functionId: fn.id,
    key: headerKey,
    onChildStarting,
    onChildStarted,
  });
  const [state, setState] = useState<AggregateAdditionState>(() => snapshot?.rowAddition ?? {});
  const restoreIdentity =
    snapshot?.directWrite && snapshot.frameId ? snapshot.frameId : snapshot?.revision;
  const [childMetadata, setChildMetadata] = useState<{ key: string; error?: string }>();
  const [childRetry, setChildRetry] = useState(0);
  const [finishRetry, setFinishRetry] = useState(false);
  const [finishVerified, setFinishVerified] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [search, setSearch] = useState(() => snapshot?.rowAddition?.candidateSearch ?? '');
  const [filters, setFilters] = useState<RecordValues>(
    () => snapshot?.rowAddition?.filterDraft ?? {},
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const finishing = useRef(false);
  const requesting = useRef(false);
  type Delivery = {
    input: AggregateAdditionInput;
    headers: Record<string, string>;
    result?: AggregateAdditionState;
  };
  const [delivery, setDelivery] = useState<Delivery>();
  const pending = busy || !!delivery || !!state.child || !!state.offerId;
  const launchDisabled = disabled || pending;
  const freshChild = useRef<string | undefined>(undefined);
  const opener = useRef<HTMLElement | undefined>(undefined);
  useEffect(() => {
    detached.observe(snapshot?.rowAddition?.child);
    setState(snapshot?.rowAddition ?? {});
    if (snapshot?.rowAddition?.offerId) {
      setSearch(snapshot.rowAddition.candidateSearch ?? '');
      setFilters(snapshot.rowAddition.filterDraft ?? {});
    }
    if (!snapshot?.rowAddition?.draft) setError('');
  }, [restoreIdentity, snapshot?.rowAddition]);
  useEffect(() => {
    setSelected([]);
    setError('');
  }, [restoreIdentity, snapshot?.rowAddition?.offerId]);
  const childId = state.child?.id;
  const childStatus = state.child?.status;
  const childStep = state.child?.pending?.stepId;
  const childKey = JSON.stringify([childId, childStep]);
  const childLive = childStatus === 'running' || childStatus === 'waiting';
  const refreshChild = renderScope.role === 'runtime' ? renderScope.refresh : undefined;
  useEffect(() => {
    if (!childId || !childLive || renderScope.role !== 'runtime') return;
    let active = true;
    if (!refreshChild) {
      setChildMetadata({ key: childKey, error: '実行画面の権限を確認できません。' });
      return;
    }
    void refreshChild({ runId: childId, ...(childStep ? { stepId: childStep } : {}) }).then(
      () => {
        if (active) setChildMetadata({ key: childKey });
      },
      (error) => {
        if (active) setChildMetadata({ key: childKey, error: errorMessage(error) });
      },
    );
    return () => {
      active = false;
    };
  }, [childId, childKey, childLive, childStep, renderScope.role, refreshChild, childRetry]);
  useEffect(() => {
    if (renderScope.role !== 'runtime' || !state.child || !childId || childLive || finishRetry)
      return;
    // Only a terminal child returned directly by this new call is safe to finish
    // automatically. A restored child may follow a lost response; verify it
    // read-only and require an explicit action rather than replaying finish.
    if (freshChild.current === childId) void finish(childOutcomeMessage(state.child));
    else {
      setFinishRetry(true);
      setFinishVerified(false);
    }
    // finish is scoped to the current child and protected by finishing.current.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [childId, childLive, finishRetry, renderScope.role]);
  // Lock the owner's draft before paint; restore focus only after its own
  // follow-up loading (notably choices) has also released the opener.
  useLayoutEffect(() => onPending(pending), [pending, onPending]);
  useEffect(() => {
    if (!pending && !disabled && opener.current && !opener.current.matches(':disabled')) {
      opener.current.focus();
      opener.current = undefined;
    }
  }, [pending, disabled]);
  const route = api.api.projects[':id'].execute[':functionId'].aggregate.add;
  type Operation = {
    [A in AggregateAdditionInput['action']]: Omit<
      Extract<AggregateAdditionInput, { action: A }>,
      'key' | 'revision'
    >;
  }[AggregateAdditionInput['action']];
  async function request(operation: Operation, retry?: Delivery) {
    if (!snapshot || requesting.current || (delivery && retry !== delivery)) return;
    requesting.current = true;
    if (
      (['call', 'prompt'].includes(operation.action) ||
        (operation.action === 'list' && !state.offerId)) &&
      window.document.activeElement instanceof HTMLElement
    )
      opener.current = window.document.activeElement;
    setBusy(true);
    setError('');
    let unresolved: Delivery | undefined;
    try {
      const input =
        retry?.input ??
        structuredClone({
          ...operation,
          ...(operation.action === 'prompt' ? { frameId: snapshot.frameId } : {}),
          key: headerKey,
          revision: snapshot.revision,
        } as AggregateAdditionInput);
      const guardedCall =
        renderScope.role === 'runtime' &&
        !retainedRequest &&
        ['call', 'prompt'].includes(operation.action);
      const frameId = snapshot.directWrite ? snapshot.frameId : undefined;
      const headers =
        retry?.headers ??
        (frameId
          ? {
              ...aggregateFrameHeaders(frameId),
              ...workspaceAttemptHeaders('Aggregate', crypto.randomUUID()),
            }
          : {});
      if (frameId && !guardedCall && !retainedRequest) unresolved = retry ?? { input, headers };
      async function send(
        signal?: AbortSignal,
        detachedAttempt?: string,
      ): Promise<AggregateAdditionState> {
        const response = await route.$post(
          { param: { id, functionId: fn.id }, json: input },
          {
            headers,
            ...(signal && {
              init: {
                signal,
                headers: {
                  'Content-Type': 'application/json',
                  ...headers,
                  'X-Xtea-Detached-Request': detachedAttempt!,
                },
              },
            }),
          },
        );
        if (frameId && response.status === 409) {
          const data = await response.clone().json();
          const child = (data as AggregateAdditionState | undefined)?.child;
          if (
            validRuntimeStartResponse(child, child?.functionId ?? '') &&
            child.aggregateOwner?.functionId === fn.id &&
            checkpointConflict(child.checkpointConflict)
          )
            return { child };
        }
        try {
          const delivery = await readResponse(response);
          if ('execution' in delivery) throw Error('保持された実行画面で行追加を続けてください。');
          return delivery;
        } catch (error) {
          if (
            response.status >= 400 &&
            response.status < 500 &&
            error instanceof Error &&
            error.name !== 'SyntaxError'
          ) {
            unresolved = undefined;
            setDelivery(undefined);
          }
          throw error;
        }
      }
      const next =
        retry?.result ??
        (retainedRequest
          ? await retainedRequest(input)
          : guardedCall
            ? await detached.start(send)
            : await send());
      if (next && unresolved) unresolved = { ...unresolved, result: next };
      if (!next || (renderScope.role === 'runtime' && !retainedRequest && !detached.isMounted()))
        return;
      if (!next.child && !next.returnTo && ['finish', 'select'].includes(operation.action))
        await onOfferAdvance?.();
      if (renderScope.role === 'runtime' && !retainedRequest && !detached.isMounted()) return;
      if (next.child && renderScope.role === 'runtime') {
        if (['call', 'prompt'].includes(operation.action)) freshChild.current = next.child.id;
        if (!guardedCall) onChildStarted?.();
        setChildMetadata(undefined);
      }
      if (renderScope.role === 'runtime' && !retainedRequest) detached.observe(next.child);
      setState(next);
      setDelivery(undefined);
      if (next.filterDraft) setFilters(next.filterDraft);
      if (operation.action === 'list') {
        setSelected([]);
        setSearch(next.candidateSearch ?? '');
      }
      if (
        next.added?.length ||
        (next.draft && !next.child && ['finish', 'prompt'].includes(operation.action))
      )
        onApply(next);
      return next;
    } catch (cause) {
      if (renderScope.role !== 'runtime' || retainedRequest || detached.isMounted()) {
        setError(errorMessage(cause));
        if (unresolved) setDelivery(unresolved);
        // A rejected/undelivered close does not release the server-owned offer.
      }
    } finally {
      requesting.current = false;
      if (renderScope.role !== 'runtime' || retainedRequest || detached.isMounted()) setBusy(false);
    }
  }
  const send = request;
  useImperativeHandle(promptRef, () => ({
    invoke: (source, row) => {
      if (!launchDisabled) void send({ action: 'prompt', source, row, draft });
    },
  }));
  async function finish(message?: string, retry?: Delivery) {
    if (!state.child || finishing.current) return;
    finishing.current = true;
    const next = await send({ action: 'finish', executionId: state.child.id }, retry);
    if (renderScope.role === 'runtime' && !retainedRequest && !detached.isMounted()) {
      finishing.current = false;
      return;
    }
    if (!next && (renderScope.role === 'runtime' || (snapshot?.directWrite && snapshot.frameId))) {
      setFinishRetry(true);
      setFinishVerified(false);
      finishing.current = false;
      return;
    }
    setFinishRetry(false);
    setFinishVerified(false);
    if (next && message) setError(message);
    setState((previous) => ({ ...previous, child: undefined }));
    freshChild.current = undefined;
    if (next) onChildFinished?.(message);
    if (next?.returnTo && state.child)
      returnExecution({
        ...state.child,
        status: 'completed',
        result: { RETURN_CODE: '21', RETURN_TO: next.returnTo },
      });
    finishing.current = false;
  }
  async function recoverChild() {
    if (!onChildRecover) {
      setError('子処理の結果を確認できません。画面を再読み込みしてください。');
      return;
    }
    setBusy(true);
    setError('');
    try {
      // This is a read-only owner-frame restore, not another finish/replay.
      const recovered = await onChildRecover();
      if (renderScope.role === 'runtime' && !retainedRequest && !detached.isMounted()) return;
      if (renderScope.role === 'runtime' && !retainedRequest) detached.observe(recovered.child);
      setState(recovered);
      if (recovered.added?.length) onApply(recovered);
      if (!recovered.child) {
        freshChild.current = undefined;
        setFinishRetry(false);
        setFinishVerified(false);
        onChildFinished?.();
      } else {
        setFinishVerified(['completed', 'failed', 'cancelled'].includes(recovered.child.status));
      }
    } catch (cause) {
      if (renderScope.role !== 'runtime' || retainedRequest || detached.isMounted())
        setError(errorMessage(cause));
    } finally {
      if (renderScope.role !== 'runtime' || retainedRequest || detached.isMounted()) setBusy(false);
    }
  }
  function searchPage(offset: number, paging = false) {
    if (busy || delivery || state.child || !state.draft) return;
    void send({
      action: 'list',
      draft: state.draft,
      ...(paging ? { offerId: state.offerId } : {}),
      query: paging
        ? { search: '', offset, direction: 'asc' }
        : { search, filters: JSON.stringify(filters), offset, direction: 'asc' },
    });
  }
  function retryDelivery(value: Delivery) {
    if (value.input.action === 'finish')
      void finish(state.child ? childOutcomeMessage(state.child) : undefined, value);
    else void request(value.input, value);
  }
  const list = fn.addRowList;
  const candidateControls = additionListControls(list?.buttons ?? []);
  const candidateLocked = busy || !!delivery || !!state.child;
  const canPrompt =
    !!retainedRequest ||
    renderScope.role === 'runtime' ||
    !!(snapshot?.directWrite && snapshot.frameId);
  const table = document.tables.find((item) => item.id === list?.table);
  const columns = (list?.columns.filter(recordFieldVisible) ?? []).map((column) => {
    const resolved = table && sourceField(document, table, column.source);
    if (!resolved) return column;
    const qualifier = resolved.reference
      ? resolved.reference.alias || resolved.reference.target
      : resolved.table.id;
    return { ...column, source: qualifier + '.' + resolved.field.id };
  });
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
  if (
    !list &&
    !calls.length &&
    !promptRef &&
    !state.child &&
    !delivery &&
    renderScope.role !== 'runtime'
  )
    return null;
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
                disabled={launchDisabled || !button.enabled}
                title={button.reason}
                onClick={() => {
                  if (launchDisabled || !button.enabled) return;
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
              launchDisabled ||
              (!!buttons && !buttons.find((slot) => slot.id === String(button.index))?.enabled)
            }
            onClick={() => {
              if (launchDisabled) return;
              void send({ action: 'call', button: button.index, draft });
            }}
          >
            {button.caption || '外部から行を追加'}
          </button>
        ))}
      </div>
      {error && !state.offerId && <Notice>{error}</Notice>}
      {delivery && !state.offerId && (
        <button
          className="button secondary"
          disabled={busy}
          onClick={() => retryDelivery(delivery)}
        >
          行追加の結果を再確認
        </button>
      )}
      {detached.uncertain && (
        <div role="alert">
          <p>
            子処理の起動結果を確認できません。保存状況を確認し、画面を再読み込みして「前のセッションを確認」を押してください。自動再実行はしません。
          </p>
          <button
            className="button secondary"
            disabled={busy}
            onClick={() => {
              setBusy(true);
              void detached
                .acknowledge()
                .catch((cause: unknown) => setError(errorMessage(cause)))
                .finally(() => setBusy(false));
            }}
          >
            保存状況を確認して新規実行を許可
          </button>
        </div>
      )}
      {finishRetry && state.child && !delivery && (
        <span>
          <button className="button secondary" disabled={busy} onClick={() => void recoverChild()}>
            子処理の結果を再確認
          </button>
          {finishVerified && (
            <button
              className="button secondary"
              disabled={busy}
              onClick={() =>
                void finish(state.child ? childOutcomeMessage(state.child) : undefined)
              }
            >
              子処理の結果を反映
            </button>
          )}
        </span>
      )}
      {state.offerId &&
        createPortal(
          <div data-aggregate-row-add>
            <Modal
              title="行追加候補"
              busy={candidateLocked}
              buttonKeys={candidateControls.keys}
              focusKey={fn.id + ':add-row-candidates'}
              onClose={() => void send({ action: 'cancel', offerId: state.offerId! })}
            >
              {error && <Notice>{error}</Notice>}
              {delivery && (
                <button
                  className="button secondary"
                  disabled={busy}
                  onClick={() => retryDelivery(delivery)}
                >
                  行追加の結果を再確認
                </button>
              )}
              <form
                onKeyDownCapture={(event) => {
                  // Modified Enter is not a candidate search shortcut. Cancel the
                  // browser's implicit form submit without consuming child shortcuts.
                  if (
                    event.key === 'Enter' &&
                    (event.shiftKey || event.ctrlKey || event.altKey || event.metaKey)
                  )
                    event.preventDefault();
                }}
                onSubmit={(event) => {
                  event.preventDefault();
                  searchPage(0);
                }}
              >
                <fieldset
                  disabled={candidateLocked}
                  style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}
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
                      promptsDisabled={!canPrompt || candidateLocked}
                      onPrompt={
                        canPrompt
                          ? (source, values) => {
                              void send({
                                action: 'prompt',
                                source,
                                draft: state.draft!,
                                filter: { offerId: state.offerId!, values },
                              });
                            }
                          : undefined
                      }
                      onChange={setFilters}
                    />
                  )}
                  <label>
                    候補を検索
                    <input
                      aria-label="候補を検索"
                      data-modal-initial-focus
                      data-modal-keep-focus
                      value={search}
                      onChange={(event) => setSearch(event.target.value)}
                    />
                  </label>
                </fieldset>
                <button
                  className="button secondary"
                  disabled={!!delivery || !!state.child}
                  aria-disabled={busy || undefined}
                  data-modal-keep-focus
                >
                  検索
                </button>
              </form>
              <p role="status" aria-atomic="true">
                {selected.length}行を選択・{state.candidates?.length ?? 0}
                件を表示（候補 全{state.page?.total ?? state.candidates?.length ?? 0}件）
                {!state.candidates?.length && '。表示する候補はありません。'}
              </p>
              {!!state.page && (state.page.hasMore || state.page.offset > 0) && (
                <div className="aggregate-actions" aria-label="候補ページ">
                  <button
                    type="button"
                    className="button secondary"
                    aria-disabled={candidateLocked || state.page.offset === 0 || undefined}
                    data-modal-keep-focus
                    onClick={() => {
                      if (!candidateLocked && state.page!.offset > 0)
                        searchPage(Math.max(0, state.page!.offset - state.page!.limit), true);
                    }}
                  >
                    前の候補ページ
                  </button>
                  <button
                    type="button"
                    className="button secondary"
                    aria-disabled={candidateLocked || !state.page.hasMore || undefined}
                    data-modal-keep-focus
                    onClick={() => {
                      if (!candidateLocked && state.page!.hasMore)
                        searchPage(state.page!.offset + state.page!.limit, true);
                    }}
                  >
                    次の候補ページ
                  </button>
                </div>
              )}
              {!!state.candidates?.length && (
                <ScrollRegion className="aggregate-candidates" label="行追加候補をスクロール">
                  {state.candidates?.map((row) => {
                    const key = JSON.stringify(row.key);
                    return (
                      <label key={key} className="aggregate-candidate">
                        <input
                          type="checkbox"
                          aria-label={'候補 ' + Object.values(row.key).join(' / ')}
                          checked={selected.includes(key)}
                          disabled={busy || !!delivery || !!state.child}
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
                </ScrollRegion>
              )}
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
                        candidateLocked ||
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
                            button: button.id,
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
        renderScope.role === 'runtime' &&
        childLive &&
        childMetadata?.key !== childKey && <p role="status">実行中の子機能を確認しています…</p>}
      {state.child &&
        (renderScope.role !== 'runtime' || childLive) &&
        ((renderScope.role === 'runtime' &&
          childMetadata?.key === childKey &&
          childMetadata.error) ||
          ((renderScope.role !== 'runtime' || childMetadata?.key === childKey) &&
            !document.functions.some((item) => item.id === state.child!.functionId))) && (
          <div role="alert">
            <p>{childMetadata?.error ?? '実行中の子機能を安全に表示できません。'}</p>
            {renderScope.role === 'runtime' && (
              <button
                className="button secondary"
                onClick={() => setChildRetry((value) => value + 1)}
              >
                実行画面を再確認
              </button>
            )}
          </div>
        )}
      {state.child &&
        (renderScope.role !== 'runtime' || childLive) &&
        (renderScope.role !== 'runtime' ||
          (childMetadata?.key === childKey && !childMetadata.error)) &&
        document.functions.some((item) => item.id === state.child!.functionId) &&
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
                runtimeRetirementOwnedByParent={renderScope.role === 'runtime' && !retainedRequest}
                onFinished={(next) => {
                  if (renderScope.role === 'runtime' && !retainedRequest) detached.observe(next);
                  void finish(childOutcomeMessage(next));
                }}
                onClose={() => void finish()}
              />
            </ExecutionReturnContext.Provider>
          </div>,
          window.document.body,
        )}
    </>
  );
}

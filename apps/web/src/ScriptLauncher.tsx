import { useCallback, useContext, useEffect, useRef, useState } from 'react';
import type {
  AppPage,
  ExecuteQuery,
  ExecutionState,
  ModelDocument,
  ModelFunction,
  RecordValues,
  ExecutionReply,
  ScriptParameters,
} from '@xtea/model';
import { listChildMessage, xf100SelectionMode } from '@xtea/model';
import { Modal, Notice } from './components';
import { errorMessage } from './api';
import { FunctionPrompt } from './FunctionPrompt';
import { ExecutionRecord } from './ExecutionRecord';
import { ExecutionHeader } from './ExecutionHeader';
import { ReferencePicker } from './ReferencePicker';
import { ExecutionCheckList } from './ExecutionCheckList';
import { ExecutionReturnContext } from './ExecutionReturnContext';
import { RuntimeFocusProvider, RuntimeHelp } from './runtime-controls';

export function ScriptLauncher({
  id,
  fn,
  document,
  definitionRevision,
  parameters = {},
  initialState,
  autoStart = false,
  embedded = false,
  initialAction,
  onFinished,
  onClose,
}: {
  id: string;
  fn: ModelFunction;
  document: ModelDocument;
  definitionRevision: number;
  parameters?: RecordValues;
  initialState?: ExecutionState;
  autoStart?: boolean;
  embedded?: boolean;
  initialAction?: 'copy';
  onFinished?: (state: ExecutionState) => void;
  onClose?: () => void;
}) {
  const [state, setState] = useState<ExecutionState | undefined>(initialState);
  const [busy, setBusy] = useState(!!initialState || autoStart);
  const [error, setError] = useState('');
  const [values, setValues] = useState<ScriptParameters>({});
  const mounted = useRef(false);
  const current = useRef<ExecutionState | undefined>(initialState);
  const started = useRef<Promise<ExecutionState> | undefined>(undefined);
  const finished = useRef('');
  const handleReturn = useContext(ExecutionReturnContext);
  const base = '/api/projects/' + encodeURIComponent(id) + '/execute';
  async function request(path: string, method: string, body?: unknown): Promise<ExecutionState> {
    const response = await fetch(base + path, {
      method,
      headers: { 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error ?? '処理を実行できませんでした。');
    return data;
  }
  function receive(next: ExecutionState) {
    current.current = next;
    if (!mounted.current) {
      if (['waiting', 'running'].includes(next.status))
        void fetch(base + '/runs/' + next.id, {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: '{}',
          keepalive: true,
        }).catch(() => undefined);
      return;
    }
    setState(next);
    setValues(
      next.pending?.dialog.kind === 'record'
        ? next.pending.dialog.values
        : Object.fromEntries(
            next.pending?.dialog.fields.map((field) => [field.key, field.value]) ?? [],
          ),
    );
    if (['completed', 'cancelled'].includes(next.status) && finished.current !== next.id) {
      finished.current = next.id;
      if (!handleReturn(next)) onFinished?.(next);
    }
  }
  useEffect(() => {
    mounted.current = true;
    // A browser reload can recover the suspended run via the authenticated session.
    if (initialState) started.current ??= request('/runs/' + initialState.id, 'GET');
    else if (autoStart) {
      started.current ??= request('/' + encodeURIComponent(fn.id) + '/start', 'POST', {
        requestId: crypto.randomUUID(),
        definitionRevision,
        parameters,
      }).then(async (state) => {
        current.current = state;
        if (initialAction && state.pending?.dialog.kind === 'record')
          return request('/runs/' + state.id + '/reply', 'POST', {
            stepId: state.pending.stepId,
            action: initialAction,
            values: {},
          });
        return state;
      });
    }
    // Do not accept edits until recovery finishes: receive replaces the draft.
    // Share the request across StrictMode mounts so a late duplicate cannot reset it.
    void started.current
      ?.then(receive)
      .catch((error) => {
        if (mounted.current) setError(errorMessage(error));
      })
      .finally(() => {
        if (mounted.current) setBusy(false);
      });
    return () => {
      mounted.current = false;
      const run = current.current;
      // React StrictMode immediately mounts again; only a real departure cancels the run.
      setTimeout(() => {
        if (!mounted.current && run && ['waiting', 'running'].includes(run.status))
          void fetch(base + '/runs/' + run.id, {
            method: 'DELETE',
            headers: { 'Content-Type': 'application/json' },
            body: '{}',
            keepalive: true,
          }).catch(() => undefined);
      }, 0);
    };
    // One mounted launcher owns this run. Switching functions ends it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, fn.id]);
  async function act(path: string, method: string, body: unknown) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      receive(await request(path, method, body));
    } catch (error) {
      if (mounted.current) setError(errorMessage(error));
    } finally {
      if (mounted.current) setBusy(false);
    }
  }
  const pending = state?.pending;
  const loadSelection = useCallback(
    async (
      query: ExecuteQuery,
      selections?: NonNullable<ExecutionReply['selections']>,
    ): Promise<AppPage> => {
      if (pending?.dialog.kind === 'selection' && !pending.dialog.referenceId) {
        const selectionDialog = pending.dialog;
        setBusy(true);
        setError('');
        try {
          let next = await request('/runs/' + state!.id + '/reply', 'POST', {
            stepId: pending.stepId,
            action: 'selectionQuery',
            query,
            selections,
            values: {},
          });
          const page =
            next.pending?.dialog.kind === 'selection' ? next.pending.dialog.page : undefined;
          const fn = document.functions.find((item) => item.id === selectionDialog.functionId);
          if (
            page &&
            fn?.attributes.ProcessRowIfOnlyOne === 'T' &&
            !page.hasMore &&
            page.records.length === 1 &&
            ['single', 'detail'].includes(xf100SelectionMode(fn))
          )
            next = await request('/runs/' + state!.id, 'GET');
          receive(next);
          // A read rule may have suspended into a child/dialog instead of producing a page.
          // The old picker is unmounted by receive; its load promise still has a valid result.
          return page ?? { records: [], total: 0, offset: 0, limit: 50 };
        } finally {
          if (mounted.current) setBusy(false);
        }
      }
      const response = await fetch(base + '/runs/' + state?.id + '/query', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ stepId: pending?.stepId, query }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? '候補を読み込めませんでした。');
      const queriedSelection = pending?.dialog.kind === 'selection' ? pending.dialog : undefined;
      const queriedFunction = document.functions.find(
        (item) => item.id === queriedSelection?.functionId,
      );
      if (
        queriedSelection &&
        !queriedSelection.referenceId &&
        queriedFunction &&
        queriedFunction.attributes.ProcessRowIfOnlyOne === 'T' &&
        !data.hasMore &&
        data.records?.length === 1 &&
        ['single', 'detail'].includes(xf100SelectionMode(queriedFunction))
      ) {
        // The server consumed this step during the read; retrieve the next dialog/result.
        const next = await request('/runs/' + state?.id, 'GET');
        receive(next);
      }
      return data;
    },
    // receive is stable for the life of this mounted launcher; the selection step gates replay.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [base, state?.id, pending?.stepId],
  );
  const queryHeader = useCallback(
    (query: ExecuteQuery) => {
      if (busy || !state || !pending) return;
      void act('/runs/' + state.id + '/reply', 'POST', {
        stepId: pending.stepId,
        action: 'headerQuery',
        query,
        values: {},
      });
      // act uses the same authenticated run and reply/replay contract as every screen action.
      // eslint-disable-next-line react-hooks/exhaustive-deps
    },
    [busy, state?.id, pending?.stepId],
  );
  const selection = pending?.dialog.kind === 'selection' ? pending.dialog : undefined;
  const record = pending?.dialog.kind === 'record' ? pending.dialog : undefined;
  const header = pending?.dialog.kind === 'header' ? pending.dialog : undefined;
  const selectionFunction =
    selection && document.functions.find((item) => item.id === selection.functionId);
  const selectionTable =
    selectionFunction && document.tables.find((item) => item.id === selectionFunction.table);
  const running = state && ['running', 'waiting'].includes(state.status);
  const reply = (
    cancel: boolean,
    choice?: number,
    action?: ExecutionReply['action'],
    source?: string,
  ) => {
    if (state && pending)
      void act('/runs/' + state.id + '/reply', 'POST', {
        stepId: pending.stepId,
        cancel,
        choice,
        action,
        source,
        values,
      });
  };
  const select = async (row: AppPage['records'][number]) => {
    if (state && pending)
      await act('/runs/' + state.id + '/reply', 'POST', {
        stepId: pending.stepId,
        cancel: false,
        values: {},
        selection: { key: row.key, revision: row.revision },
      });
  };
  const content = (
    <div className="function-runtime script-launcher">
      {!embedded && (
        <>
          <div className="section-heading">
            <div>
              <h2>{fn.name}</h2>
              <p className="muted">
                {fn.description || '処理を開始し、表示される案内に沿って入力してください。'}
              </p>
            </div>
          </div>
          {error && <Notice>{error}</Notice>}
          {state?.error && <Notice>{state.error}</Notice>}
          {!!state?.commits && (
            <p className="muted">{state.commits}回の変更確定が完了しています。</p>
          )}
          {state?.status === 'completed' && (
            <p className="success-notice" role="status">
              {state.result ? listChildMessage(state.result) : '処理が完了しました。'}
            </p>
          )}
          {state?.status === 'cancelled' && <p role="status">処理を中止しました。</p>}
          {!!state?.logs.length && (
            <div className="execution-log" role="log">
              {state.logs.map((line, index) => (
                <p key={index}>{line}</p>
              ))}
            </div>
          )}
          {!running && (
            <button
              className="button primary"
              disabled={busy}
              onClick={() =>
                void act('/' + encodeURIComponent(fn.id) + '/start', 'POST', {
                  requestId: crypto.randomUUID(),
                  definitionRevision,
                  parameters,
                })
              }
            >
              {busy ? '実行しています…' : '処理を開始'}
            </button>
          )}
          {running && (
            <button
              className="button secondary"
              disabled={busy}
              onClick={() => void act('/runs/' + state.id, 'DELETE', {})}
            >
              処理を中止
            </button>
          )}
        </>
      )}
      {embedded && !pending && (error || state?.status === 'failed') && (
        <Modal title={fn.name} onClose={onClose!}>
          <Notice>{error || state?.error}</Notice>
        </Modal>
      )}
      {pending && selection?.referenceId && (
        <ReferencePicker
          key={pending.stepId}
          title={selection.title}
          loadPage={loadSelection}
          onSelect={select}
          onClose={() => {
            if (!busy) reply(true);
          }}
          busy={busy}
          error={error}
        />
      )}
      {pending && selection && !selection.referenceId && selectionFunction && selectionTable && (
        <FunctionPrompt
          key={pending.stepId}
          id={id}
          document={document}
          fn={selectionFunction}
          table={selectionTable}
          parameters={selection.parameters}
          loadPage={loadSelection}
          initialPage={selection.page}
          initialQuery={selection.lastQuery}
          initialFilters={selection.filterDraft}
          initialMetadata={selection.metadata}
          buttons={selection.buttons}
          onButton={(source, selections, filters) => {
            if (!busy)
              void act('/runs/' + state!.id + '/reply', 'POST', {
                stepId: pending.stepId,
                action: 'selectionButton',
                source,
                selections,
                cancel: false,
                values: filters,
              });
          }}
          onLink={(source, row, filters, selections) => {
            if (!busy)
              void act('/runs/' + state!.id + '/reply', 'POST', {
                stepId: pending.stepId,
                action: 'selectionLink',
                source,
                selections,
                selection: { key: row.key, revision: row.revision },
                cancel: false,
                values: filters,
              });
          }}
          busy={busy}
          externalError={error || selection.actionError}
          onClose={() => {
            if (!busy) reply(true);
          }}
          onReturn={() => undefined}
          onFilterPrompt={(source, values) => {
            if (!busy)
              void act('/runs/' + state!.id + '/reply', 'POST', {
                stepId: pending.stepId,
                action: 'selectionPrompt',
                source,
                values,
              });
          }}
          onSelect={
            ['single', 'detail'].includes(
              selection.rowMode ?? xf100SelectionMode(selectionFunction),
            )
              ? select
              : undefined
          }
          onReturnNull={
            selection.allowNull ? () => reply(false, undefined, 'returnNull') : undefined
          }
          selected={selection.selected}
          message={selection.message}
          onSelectRows={
            (selection.rowMode ?? xf100SelectionMode(selectionFunction)) === 'multiple'
              ? async (selections) => {
                  await act('/runs/' + state!.id + '/reply', 'POST', {
                    stepId: pending.stepId,
                    action: 'returnRows',
                    selections,
                    cancel: false,
                    values: {},
                  });
                }
              : undefined
          }
        />
      )}
      {pending && record && (
        <ExecutionRecord
          dialog={record}
          title={
            embedded && record.functionId === fn.id
              ? fn.name +
                { DISPLAY: 'を照会', EDIT: 'を編集', ADD: 'を登録', COPY: 'を複写' }[record.mode]
              : undefined
          }
          document={document}
          values={values}
          busy={busy}
          error={error}
          onChange={setValues}
          onAction={(action, source) => reply(false, undefined, action, source)}
          onSelect={(action, source) => reply(false, undefined, action, source)}
          onControl={(action, source, choice) => reply(false, choice, action, source)}
          onClose={() => {
            if (!busy) reply(true);
          }}
        />
      )}
      {pending && header && (
        <ExecutionHeader
          key={header.functionId + ':' + header.tab}
          id={id}
          document={document}
          dialog={header}
          busy={busy}
          error={error}
          onQuery={queryHeader}
          onPrompt={(source, values) => {
            if (!busy)
              void act('/runs/' + state!.id + '/reply', 'POST', {
                stepId: pending.stepId,
                action: 'headerPrompt',
                source,
                values,
              });
          }}
          onTab={(tab) => reply(false, undefined, 'headerTab', tab)}
          onButton={(button) => reply(false, undefined, 'headerButton', button)}
          onRow={(row) =>
            void act('/runs/' + state!.id + '/reply', 'POST', {
              stepId: pending!.stepId,
              cancel: false,
              action: 'headerRow',
              selection: { key: row.key, revision: row.revision },
              values,
            })
          }
          onLink={(row, source) =>
            void act('/runs/' + state!.id + '/reply', 'POST', {
              stepId: pending!.stepId,
              action: 'headerLink',
              source,
              selection: { key: row.key, revision: row.revision },
              values: {},
            })
          }
          onRows={(rows) =>
            void act('/runs/' + state!.id + '/reply', 'POST', {
              stepId: pending!.stepId,
              cancel: false,
              action: 'headerRows',
              selections: rows.map((row) => ({ key: row.key, revision: row.revision })),
              values,
            })
          }
          onCheck={(row) =>
            void act('/runs/' + state!.id + '/reply', 'POST', {
              stepId: pending!.stepId,
              cancel: false,
              action: 'headerCheck',
              selection: { key: row.key, revision: row.revision },
              values,
            })
          }
          onClose={() => {
            if (!busy) reply(true);
          }}
        />
      )}
      {pending?.dialog.kind === 'checklist' && (
        <ExecutionCheckList
          key={pending.stepId}
          dialog={pending.dialog}
          busy={busy}
          error={error}
          onReply={(cancel, checked) =>
            void act('/runs/' + state!.id + '/reply', 'POST', {
              stepId: pending.stepId,
              cancel,
              checked,
              values: {},
            })
          }
        />
      )}
      {pending && !selection && !record && !header && pending.dialog.kind !== 'checklist' && (
        <Modal
          title={pending.dialog.title}
          busy={busy}
          onClose={() => {
            if (!busy) reply(true);
          }}
        >
          <RuntimeHelp />
          <div className="script-dialog">
            {pending.dialog.message && <p>{pending.dialog.message}</p>}
            {error && <Notice>{error}</Notice>}
            {pending.dialog.kind === 'option' ? (
              <div className="dialog-options">
                {pending.dialog.options.map((option, index) => (
                  <button
                    key={index}
                    className="button secondary"
                    disabled={busy}
                    onClick={() => reply(false, index)}
                  >
                    {option}
                  </button>
                ))}
              </div>
            ) : (
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  reply(false);
                }}
              >
                {pending.dialog.fields
                  .filter((field) => field.area !== -1)
                  .map((field) => {
                    const value = values[field.key] ?? field.value;
                    const change = (value: unknown) =>
                      setValues((previous) => ({ ...previous, [field.key]: value }));
                    const props = {
                      disabled: busy || !field.editable,
                      'aria-label': field.caption,
                    };
                    return (
                      <label key={field.key}>
                        {field.caption}
                        {field.type === 'CHECKBOX' ? (
                          <input
                            {...props}
                            type="checkbox"
                            checked={value === true}
                            onChange={(event) => change(event.target.checked)}
                          />
                        ) : field.type === 'LISTBOX' ? (
                          <select
                            {...props}
                            value={field.items.findIndex(
                              (item) => JSON.stringify(item.value) === JSON.stringify(value),
                            )}
                            onChange={(event) =>
                              change(field.items[Number(event.target.value)]?.value)
                            }
                          >
                            {field.items.map((item, index) => (
                              <option key={index} value={index}>
                                {item.label}
                              </option>
                            ))}
                          </select>
                        ) : field.type === 'TEXTAREA' ? (
                          <textarea
                            {...props}
                            value={String(value ?? '')}
                            maxLength={field.size || undefined}
                            onChange={(event) => change(event.target.value)}
                          />
                        ) : (
                          <input
                            {...props}
                            type={field.type === 'DATE' ? 'date' : 'text'}
                            inputMode={field.type === 'NUMERIC' ? 'decimal' : undefined}
                            value={String(value ?? '')}
                            maxLength={field.size || undefined}
                            onChange={(event) => change(event.target.value)}
                          />
                        )}
                        {field.prompt && (
                          <button
                            type="button"
                            className="button secondary small"
                            aria-label={field.caption + 'を検索して選択'}
                            disabled={busy || !field.editable || !!field.promptDiagnostic}
                            title={field.promptDiagnostic}
                            onClick={() => reply(false, undefined, 'inputPrompt', field.key)}
                          >
                            検索して選択
                          </button>
                        )}
                        {field.promptDiagnostic && (
                          <small className="field-error">{field.promptDiagnostic}</small>
                        )}
                        {field.comment && <small className="muted">{field.comment}</small>}
                      </label>
                    );
                  })}
                <button className="button primary" disabled={busy} type="submit">
                  {busy ? '処理しています…' : '確定'}
                </button>
              </form>
            )}
            <button className="button subtle" disabled={busy} onClick={() => reply(true)}>
              キャンセル
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
  return <RuntimeFocusProvider>{content}</RuntimeFocusProvider>;
}

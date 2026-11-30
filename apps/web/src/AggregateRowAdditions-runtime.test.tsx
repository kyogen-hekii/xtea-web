// @vitest-environment jsdom
import { useCallback, useState } from 'react';
import { cleanup, fireEvent, render, waitFor, within } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import type { AppAggregate, ExecutionState, ModelDocument } from '@xtea/model';
import { rowAdditionFixture } from '../../../tests/fixtures/detail-row-add';
import { AggregateRowAdditions } from './AggregateRowAdditions';
import { RuntimeRenderScopeContext } from './RuntimeRenderScope';
import { bindRuntimeFetch, setRuntimeLifetime } from './runtime-fetch';

vi.mock('./ScriptLauncher', () => ({
  ScriptLauncher: ({
    initialState,
    onFinished,
  }: {
    initialState: ExecutionState;
    onFinished: (state: ExecutionState) => void;
  }) => (
    <button
      data-testid="child-launcher"
      onClick={() => onFinished({ ...initialState, status: 'completed' })}
    >
      finish child
    </button>
  ),
}));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  setRuntimeLifetime(undefined);
});

test('a waiting candidate child suppresses modal edits, Escape and function keys', async () => {
  const f = rowAdditionFixture('ModalKeys');
  f.edit.addRowList!.buttons.push({ action: 'EXIT', caption: '終了', number: '2', position: 1 });
  const draft = { header: f.key, rows: [] };
  const snapshot: AppAggregate = {
    header: { key: f.key, revision: 'header', values: {} },
    detailId: f.edit.details[0]!.id,
    rows: [],
    revision: 'a'.repeat(64),
    definitionRevision: 1,
    rowAddition: {
      offerId: '11111111-1111-4111-8111-111111111111',
      draft,
      candidates: [],
      child: { id: 'child', functionId: f.child.id, status: 'waiting', commits: 0, logs: [] },
    },
  };
  const originalShow = HTMLDialogElement.prototype.showModal;
  const originalClose = HTMLDialogElement.prototype.close;
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute('open');
  };
  const request = vi.fn(async () => ({ draft }));
  try {
    const component = (offered: AppAggregate) => (
      <AggregateRowAdditions
        id="project"
        document={f.document}
        fn={f.edit}
        snapshot={offered}
        headerKey={f.key}
        draft={draft}
        disabled={false}
        onApply={() => {}}
        onPending={() => {}}
        retainedRequest={request}
      />
    );
    const view = render(component(snapshot));
    const modal = view.getByRole('dialog', { name: '行追加候補' });
    const search = within(modal).getByLabelText('候補を検索');
    expect(modal.getAttribute('aria-busy')).toBe('true');
    expect(search.closest('fieldset')?.disabled).toBe(true);
    expect(
      within(modal)
        .getByRole('button', { name: /^終了$/ })
        .getAttribute('aria-keyshortcuts'),
    ).toBe('F2');
    fireEvent.keyDown(search, { key: 'F2' });
    fireEvent.keyDown(search, { key: 'Escape' });
    expect(request).not.toHaveBeenCalled();
    view.rerender(
      component({ ...snapshot, rowAddition: { ...snapshot.rowAddition, child: undefined } }),
    );
    expect(search.closest('fieldset')?.disabled).toBe(false);
    fireEvent.keyDown(search, { key: 'Escape' });
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'cancel', offerId: snapshot.rowAddition!.offerId }),
      ),
    );
    view.unmount();
  } finally {
    cleanup();
    HTMLDialogElement.prototype.showModal = originalShow;
    HTMLDialogElement.prototype.close = originalClose;
  }
});

test.each(['owner', 'new runtime'] as const)(
  'detached aggregate operations cannot use %s after their originating runtime lifetime ends',
  async (next) => {
    const f = rowAdditionFixture('BoundAggregate');
    const snapshot: AppAggregate = {
      header: { key: f.key, revision: 'header', values: {} },
      detailId: f.edit.details[0]!.id,
      rows: [],
      revision: 'a'.repeat(64),
      definitionRevision: 1,
    };
    const network = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', network);
    setRuntimeLifetime('A'.repeat(22));
    const scoped = bindRuntimeFetch('A'.repeat(22));
    const view = render(
      <RuntimeRenderScopeContext.Provider value={{ role: 'runtime', fetch: scoped }}>
        <AggregateRowAdditions
          id="project"
          document={f.document}
          fn={f.edit}
          snapshot={snapshot}
          headerKey={f.key}
          draft={{ header: f.key, rows: [] }}
          disabled={false}
          onApply={() => {}}
          onPending={() => {}}
        />
      </RuntimeRenderScopeContext.Provider>,
    );
    setRuntimeLifetime(undefined);
    if (next === 'new runtime') setRuntimeLifetime('B'.repeat(22));
    fireEvent.click(view.getByRole('button', { name: '外部から行を追加' }));
    await view.findByRole('alert');
    expect(network).not.toHaveBeenCalled();
  },
);

test('borrowed child stays blocked until live metadata arrives and a failed finish cannot discard it', async () => {
  const f = rowAdditionFixture('ScopedAdd');
  const child: ExecutionState = {
    id: '11111111-1111-4111-8111-111111111111',
    functionId: f.child.id,
    status: 'waiting',
    commits: 0,
    logs: [],
    pending: {
      stepId: '22222222-2222-4222-8222-222222222222',
      dialog: { kind: 'input', title: 'child', message: '', options: [], fields: [] },
    },
    aggregateOwner: { functionId: f.edit.id, key: f.key },
  };
  const snapshot: AppAggregate = {
    header: { key: f.key, revision: 'header', values: {} },
    detailId: f.edit.details[0]!.id,
    rows: [],
    revision: 'a'.repeat(64),
    definitionRevision: 1,
  };
  const draft = { header: { ...f.key, TITLE: 'draft' }, rows: [] };
  let finishCount = 0;
  const operation = vi.fn(async (input: { action: string }) => {
    if (input.action === 'call') return { child };
    if (++finishCount === 1) return undefined;
    return { draft };
  });
  const started = vi.fn(),
    finished = vi.fn(),
    recover = vi.fn().mockResolvedValue({ draft });
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const checked = vi.fn();
  function Harness() {
    const [document, setDocument] = useState<ModelDocument>({ ...f.document, functions: [f.edit] });
    const refresh = useCallback(async (expected?: { runId: string; stepId?: string }) => {
      checked(expected);
      await gate;
      setDocument(f.document);
    }, []);
    return (
      <RuntimeRenderScopeContext.Provider value={{ role: 'runtime', refresh }}>
        <AggregateRowAdditions
          id="p"
          document={document}
          fn={f.edit}
          snapshot={snapshot}
          headerKey={f.key}
          draft={draft}
          disabled={false}
          onApply={() => {}}
          onPending={() => {}}
          onChildStarted={started}
          onChildFinished={finished}
          onChildRecover={recover}
          retainedRequest={operation}
        />
      </RuntimeRenderScopeContext.Provider>
    );
  }
  const view = render(<Harness />);
  fireEvent.click(view.getByRole('button', { name: '外部から行を追加' }));
  await waitFor(() => expect(started).toHaveBeenCalledOnce());
  await waitFor(() =>
    expect(checked).toHaveBeenCalledWith({ runId: child.id, stepId: child.pending!.stepId }),
  );
  expect(view.getByRole('status').textContent).toContain('子機能を確認');
  expect(view.queryByTestId('child-launcher')).toBeNull();
  release();
  fireEvent.click(await view.findByTestId('child-launcher'));
  await waitFor(() => expect(operation).toHaveBeenCalledTimes(2));
  expect(view.getByTestId('child-launcher')).toBeTruthy();
  expect(finished).not.toHaveBeenCalled();
  fireEvent.click(view.getByRole('button', { name: '子処理の結果を再確認' }));
  await waitFor(() => expect(finished).toHaveBeenCalledOnce());
  expect(recover).toHaveBeenCalledOnce();
  expect(operation).toHaveBeenCalledTimes(2); // no replay of finish after a lost response
  expect(view.queryByTestId('child-launcher')).toBeNull();
});

test('an immediately completed detached child finishes once without pretending it has a live frame', async () => {
  const f = rowAdditionFixture('ImmediateAdd');
  const child: ExecutionState = {
    id: '11111111-1111-4111-8111-111111111111',
    functionId: f.child.id,
    status: 'completed',
    commits: 0,
    logs: [],
    result: { RETURN_CODE: '01' },
    aggregateOwner: { functionId: f.edit.id, key: f.key },
  };
  const snapshot: AppAggregate = {
    header: { key: f.key, revision: 'header', values: {} },
    detailId: f.edit.details[0]!.id,
    rows: [],
    revision: 'a'.repeat(64),
    definitionRevision: 1,
  };
  const operation = vi
    .fn()
    .mockResolvedValueOnce({ child })
    .mockResolvedValueOnce({ draft: { header: f.key, rows: [] } });
  const refresh = vi.fn().mockResolvedValue(undefined),
    finished = vi.fn();
  const view = render(
    <RuntimeRenderScopeContext.Provider value={{ role: 'runtime', refresh }}>
      <AggregateRowAdditions
        id="p"
        document={{ ...f.document, functions: [f.edit] }}
        fn={f.edit}
        snapshot={snapshot}
        headerKey={f.key}
        draft={{ header: f.key, rows: [] }}
        disabled={false}
        onApply={() => {}}
        onPending={() => {}}
        retainedRequest={operation}
        onChildFinished={finished}
      />
    </RuntimeRenderScopeContext.Provider>,
  );
  fireEvent.click(view.getByRole('button', { name: '外部から行を追加' }));
  await waitFor(() => expect(finished).toHaveBeenCalledOnce());
  expect(operation).toHaveBeenCalledTimes(2);
  expect(operation.mock.calls[1]![0]).toMatchObject({ action: 'finish', executionId: child.id });
  expect(refresh).not.toHaveBeenCalled();
  expect(view.queryByTestId('child-launcher')).toBeNull();
});

test('an immediately failed child returns its safe failure message to the parent', async () => {
  const f = rowAdditionFixture('FailedAdd');
  const child: ExecutionState = {
    id: '11111111-1111-4111-8111-111111111111',
    functionId: f.child.id,
    status: 'failed',
    commits: 0,
    logs: [],
    error: 'Safe child error',
    aggregateOwner: { functionId: f.edit.id, key: f.key },
  };
  const snapshot: AppAggregate = {
    header: { key: f.key, revision: 'header', values: {} },
    detailId: f.edit.details[0]!.id,
    rows: [],
    revision: 'a'.repeat(64),
    definitionRevision: 1,
  };
  const operation = vi
    .fn()
    .mockResolvedValueOnce({ child })
    .mockResolvedValueOnce({ draft: { header: f.key, rows: [] } });
  const finished = vi.fn();
  const view = render(
    <RuntimeRenderScopeContext.Provider value={{ role: 'runtime', refresh: vi.fn() }}>
      <AggregateRowAdditions
        id="p"
        document={{ ...f.document, functions: [f.edit] }}
        fn={f.edit}
        snapshot={snapshot}
        headerKey={f.key}
        draft={{ header: f.key, rows: [] }}
        disabled={false}
        onApply={() => {}}
        onPending={() => {}}
        retainedRequest={operation}
        onChildFinished={finished}
      />
    </RuntimeRenderScopeContext.Provider>,
  );
  fireEvent.click(view.getByRole('button', { name: '外部から行を追加' }));
  await waitFor(() => expect(finished).toHaveBeenCalledOnce());
  expect(view.getByText('Safe child error')).toBeTruthy();
  expect(finished).toHaveBeenCalledWith('Safe child error');
  expect(operation).toHaveBeenCalledTimes(2);
});

test('a restored terminal child never replays a possibly lost finish after reload', async () => {
  const f = rowAdditionFixture('ReloadTerminal');
  const child: ExecutionState = {
    id: '11111111-1111-4111-8111-111111111111',
    functionId: f.child.id,
    status: 'completed',
    commits: 0,
    logs: [],
    aggregateOwner: { functionId: f.edit.id, key: f.key },
  };
  const snapshot: AppAggregate = {
    header: { key: f.key, revision: 'header', values: {} },
    detailId: f.edit.details[0]!.id,
    rows: [],
    revision: 'a'.repeat(64),
    definitionRevision: 1,
    rowAddition: { child },
  };
  const operation = vi.fn().mockResolvedValue({ draft: { header: f.key, rows: [] } });
  const recover = vi.fn().mockResolvedValue({ child });
  const view = render(
    <RuntimeRenderScopeContext.Provider value={{ role: 'runtime', refresh: vi.fn() }}>
      <AggregateRowAdditions
        id="p"
        document={f.document}
        fn={f.edit}
        snapshot={snapshot}
        headerKey={f.key}
        draft={{ header: f.key, rows: [] }}
        disabled={false}
        onApply={() => {}}
        onPending={() => {}}
        retainedRequest={operation}
        onChildRecover={recover}
      />
    </RuntimeRenderScopeContext.Provider>,
  );
  const confirm = await view.findByRole('button', { name: '子処理の結果を再確認' });
  expect(operation).not.toHaveBeenCalled();
  expect(view.queryByRole('button', { name: '子処理の結果を反映' })).toBeNull();
  fireEvent.click(confirm);
  fireEvent.click(await view.findByRole('button', { name: '子処理の結果を反映' }));
  await waitFor(() => expect(operation).toHaveBeenCalledOnce());
  expect(recover).toHaveBeenCalledOnce();
  expect(operation.mock.calls[0]![0]).toMatchObject({ action: 'finish', executionId: child.id });
});

test('an unconsumed terminal child is not finished again until the user explicitly applies it', async () => {
  const f = rowAdditionFixture('UnconsumedAdd');
  const child: ExecutionState = {
    id: '11111111-1111-4111-8111-111111111111',
    functionId: f.child.id,
    status: 'waiting',
    commits: 0,
    logs: [],
    aggregateOwner: { functionId: f.edit.id, key: f.key },
  };
  const snapshot: AppAggregate = {
    header: { key: f.key, revision: 'header', values: {} },
    detailId: f.edit.details[0]!.id,
    rows: [],
    revision: 'a'.repeat(64),
    definitionRevision: 1,
    rowAddition: { child },
  };
  const draft = { header: { ...f.key, TITLE: 'draft' }, rows: [] };
  const operation = vi.fn().mockResolvedValueOnce(undefined).mockResolvedValueOnce({ draft });
  const recover = vi.fn().mockResolvedValue({ child: { ...child, status: 'completed' } });
  const finished = vi.fn();
  const view = render(
    <RuntimeRenderScopeContext.Provider value={{ role: 'runtime', refresh: async () => {} }}>
      <AggregateRowAdditions
        id="p"
        document={f.document}
        fn={f.edit}
        snapshot={snapshot}
        headerKey={f.key}
        draft={draft}
        disabled={false}
        onApply={() => {}}
        onPending={() => {}}
        retainedRequest={operation}
        onChildRecover={recover}
        onChildFinished={finished}
      />
    </RuntimeRenderScopeContext.Provider>,
  );
  fireEvent.click(await view.findByTestId('child-launcher'));
  await view.findByRole('button', { name: '子処理の結果を再確認' });
  fireEvent.click(view.getByRole('button', { name: '子処理の結果を再確認' }));
  const apply = await view.findByRole('button', { name: '子処理の結果を反映' });
  expect(operation).toHaveBeenCalledTimes(1);
  fireEvent.click(apply);
  await waitFor(() => expect(finished).toHaveBeenCalledOnce());
  expect(operation).toHaveBeenCalledTimes(2);
});

test('missing metadata leaves the borrowed child visible as a retryable denial rather than executing it', async () => {
  const f = rowAdditionFixture('MissingAdd');
  const child: ExecutionState = {
    id: '11111111-1111-4111-8111-111111111111',
    functionId: f.child.id,
    status: 'waiting',
    commits: 0,
    logs: [],
    aggregateOwner: { functionId: f.edit.id, key: f.key },
  };
  const snapshot: AppAggregate = {
    header: { key: f.key, revision: 'header', values: {} },
    detailId: f.edit.details[0]!.id,
    rows: [],
    revision: 'a'.repeat(64),
    definitionRevision: 1,
    rowAddition: { child },
  };
  const refresh = vi.fn().mockRejectedValue(Error('not authorized'));
  const view = render(
    <RuntimeRenderScopeContext.Provider value={{ role: 'runtime', refresh }}>
      <AggregateRowAdditions
        id="p"
        document={{ ...f.document, functions: [f.edit] }}
        fn={f.edit}
        snapshot={snapshot}
        headerKey={f.key}
        draft={{ header: f.key, rows: [] }}
        disabled={false}
        onApply={() => {}}
        onPending={() => {}}
      />
    </RuntimeRenderScopeContext.Provider>,
  );
  await waitFor(() => expect(view.getByRole('alert').textContent).toContain('not authorized'));
  expect(view.queryByTestId('child-launcher')).toBeNull();
  fireEvent.click(view.getByRole('button', { name: '実行画面を再確認' }));
  await waitFor(() => expect(refresh).toHaveBeenCalledTimes(2));
  expect(view.queryByTestId('child-launcher')).toBeNull();
});

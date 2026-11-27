// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import type {
  AggregateAdditionState,
  AggregateDialog,
  AggregateWrite,
  AppAggregate,
  ExecutionState,
} from '@xtea/model';
import { runtimeRestoredPromptFixture } from '../../../tests/fixtures/runtime-restored-prompts';
import { AggregateEditor } from './AggregateEditor';
import { RuntimeRenderScopeContext } from './RuntimeRenderScope';

// Only the child execution/transport boundary is simulated. The parent, additions,
// choice requests and their effects all run together, including after cancellation.
vi.mock('./ScriptLauncher', () => ({
  ScriptLauncher: ({
    initialState,
    onFinished,
  }: {
    initialState: ExecutionState;
    onFinished: (state: ExecutionState) => void;
  }) => (
    <button onClick={() => onFinished({ ...initialState, status: 'cancelled' })}>
      cancel child
    </button>
  ),
}));
vi.mock('./runtime-fetch', async (original) => ({
  ...(await original<typeof import('./runtime-fetch')>()),
  runtimeFetch: (input: RequestInfo | URL, init?: RequestInit) => fetch(input, init),
}));
vi.mock('./ExecutionReturnContext', async (original) => ({
  ...(await original<typeof import('./ExecutionReturnContext')>()),
  useRuntimeDetachedAggregate: () => ({
    observe: () => {},
    isMounted: () => true,
    start: (send: (signal: AbortSignal, attempt: string) => Promise<unknown>) =>
      send(new AbortController().signal, 'attempt'),
  }),
}));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
test('owner prompt without any row-add definition projects its child and applies the result', async () => {
  const f = runtimeRestoredPromptFixture();
  f.edit.addRowList = undefined;
  f.edit.buttons = f.edit.buttons.filter(({ action }) => !action.startsWith('CALL_TO_ADD'));
  const child: ExecutionState = {
    id: 'child',
    functionId: f.child.id,
    status: 'waiting',
    commits: 0,
    logs: [],
    aggregateOwner: { functionId: f.edit.id, key: f.key },
  };
  const snapshot: AppAggregate = {
    header: { key: f.key, revision: 'header', values: { [f.header.id + '.TITLE']: 'before' } },
    detailId: f.edit.details[0]!.id,
    rows: [],
    revision: 'a'.repeat(64),
    definitionRevision: 1,
    frameId: 'frame',
    directWrite: true,
  };
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (url, init) => {
      const path = String(url);
      if (path.endsWith('/field-options'))
        return Response.json({ revision: 1, header: {}, details: {} });
      if (path.endsWith('/aggregate')) return Response.json(snapshot);
      if (path.endsWith('/aggregate/add')) {
        const { action } = JSON.parse(String(init?.body));
        if (action === 'prompt') return Response.json({ child });
        if (action === 'finish')
          return Response.json({ draft: { header: { TITLE: 'returned by child' }, rows: [] } });
      }
      throw Error('unexpected request ' + path);
    }),
  );
  const view = render(
    <AggregateEditor id="project" document={f.document} fn={f.edit} headerKey={f.key} />,
  );
  const prompt = await view.findByRole('button', { name: '見出し名を検索して選択' });
  await waitFor(() => expect(prompt.matches(':disabled')).toBe(false));
  fireEvent.click(prompt);
  fireEvent.click(await view.findByRole('button', { name: 'cancel child' }));
  await waitFor(() =>
    expect((view.getByLabelText('見出し名') as HTMLInputElement).value).toBe('returned by child'),
  );
});

test('lost switched removal approval can only resend the same answer', async () => {
  const prototype = HTMLDialogElement.prototype;
  for (const [name, open] of [
    ['showModal', true],
    ['close', false],
  ] as const)
    if (!prototype[name])
      Object.defineProperty(prototype, name, {
        configurable: true,
        value(this: HTMLDialogElement) {
          this.open = open;
        },
      });
  const f = runtimeRestoredPromptFixture();
  const row = { key: { ...f.key, SKU: 'A', EDITION: '1' }, revision: 'row', values: {} };
  const snapshot: AppAggregate = {
    header: { key: f.key, revision: 'header', values: {} },
    detailId: f.edit.details[0]!.id,
    rows: [row],
    revision: 'a'.repeat(64),
    definitionRevision: 1,
    frameId: 'frame',
    directWrite: true,
  };
  f.edit.buttons.push(
    { action: 'CHECK', caption: 'Check' },
    { action: 'REMOVE_ROW', caption: 'Remove' },
  );
  const approval = {
    kind: 'removal-approval',
    stepId: crypto.randomUUID(),
    approvalId: crypto.randomUUID(),
    revision: 'b'.repeat(64),
    rowNumber: 1,
  };
  const answers: unknown[] = [];
  let checks = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (url, init) => {
      const path = String(url);
      if (path.endsWith('/field-options'))
        return Response.json({ revision: 1, header: {}, details: {} });
      if (path.endsWith('/aggregate')) return Response.json(snapshot);
      if (path.endsWith('/aggregate/check')) {
        checks++;
        return Response.json(approval);
      }
      if (path.endsWith('/aggregate/check/approval')) {
        expect(new Headers(init?.headers).get('X-Xtea-Aggregate-Owner')).toBe('frame');
        answers.push(JSON.parse(String(init?.body)));
        if (answers.length === 1) throw Error('lost approval response');
        return Response.json({ kind: 'closed', result: { RETURN_CODE: '21' }, diagnostics: [] });
      }
      throw Error('unexpected request ' + path);
    }),
  );
  const view = render(
    <AggregateEditor id="project" document={f.document} fn={f.edit} headerKey={f.key} />,
  );
  const check = await view.findByRole('button', { name: '入力を確認' });
  await waitFor(() => expect(check.matches(':disabled')).toBe(false));
  fireEvent.click(check);
  const dialog = await view.findByRole('dialog', { name: '明細行削除の確認' });
  fireEvent.click(view.getByRole('button', { name: /^行を削除する$/ }));
  const retry = await view.findByRole('button', { name: '明細削除の回答を再送' });
  expect(view.queryByRole('button', { name: /^削除しない$/ })).toBeNull();
  expect(dialog.isConnected).toBe(true);
  fireEvent.click(retry);
  await view.findByText('一括編集を終了しました（21）。');
  expect(checks).toBe(1);
  expect(answers).toEqual(
    Array(2).fill({
      stepId: approval.stepId,
      approvalId: approval.approvalId,
      revision: approval.revision,
      approve: true,
    }),
  );
});

test.each(['legacy', 'restored legacy draft', 'approval unavailable', 'approved'] as const)(
  'retained REMOVE_ROW %s: only approved removals disappear',
  async (mode) => {
    const f = runtimeRestoredPromptFixture();
    f.edit.buttons.push({ action: 'REMOVE_ROW', caption: 'Remove' });
    const key = { ...f.key, SKU: 'A', EDITION: '1' };
    const row = {
      key,
      revision: 'row',
      values: { [f.detail.id + '.LABEL']: 'staged row' },
    };
    const snapshot: AppAggregate = {
      header: { key: f.key, revision: 'header', values: { [f.header.id + '.TITLE']: 'before' } },
      detailId: f.edit.details[0]!.id,
      rows: [row],
      revision: 'a'.repeat(64),
      definitionRevision: 1,
      frameId: 'frame',
      directWrite: true,
    };
    const dialog = {
      kind: 'aggregate',
      functionId: f.edit.id,
      title: f.edit.name,
      message: '',
      options: [],
      fields: [],
      snapshot,
      buttons: [{ id: 'remove', action: 'REMOVE_ROW', caption: 'Remove', enabled: true }],
      removalApproval: mode === 'approval unavailable' || mode === 'approved' ? true : undefined,
      input: {
        definitionRevision: 1,
        key: f.key,
        revision: snapshot.revision,
        header: { TITLE: 'before' },
        rows: [
          {
            operation:
              mode === 'approved' || mode === 'restored legacy draft' ? 'delete' : 'update',
            values: { LABEL: 'staged row' },
            key,
            revision: 'row',
          },
        ],
      } satisfies AggregateWrite,
      previews: {},
      choices: { header: {}, details: {} },
    } satisfies AggregateDialog;
    const remove = vi.fn();
    const retained = {
      dialog,
      busy: false,
      submit: vi.fn(),
      delete: vi.fn(),
      remove: mode === 'approved' || mode === 'restored legacy draft' ? remove : undefined,
      removeAfterVeto: vi.fn(),
      reload: vi.fn(),
      close: vi.fn(),
      addition: vi.fn(async () => undefined),
      prompt: vi.fn(),
      preview: vi.fn(async () => undefined),
    };
    const view = render(
      <AggregateEditor
        id="project"
        document={f.document}
        fn={f.edit}
        headerKey={f.key}
        retained={retained}
      />,
    );
    if (mode === 'approved') {
      expect(view.queryByRole('region', { name: '明細行 1' })).toBeNull();
    } else {
      if (mode !== 'restored legacy draft')
        fireEvent.click(await view.findByRole('button', { name: '行を削除' }));
      expect(view.getByRole('region', { name: '明細行 1' }).textContent).toContain('削除予定');
      fireEvent.click(view.getByRole('button', { name: '削除を取り消す' }));
      await view.findByRole('button', { name: '行を削除' });
      fireEvent.click(view.getByRole('button', { name: /^まとめて保存$/ }));
      expect(retained.submit).toHaveBeenCalledOnce();
      expect(retained.submit).toHaveBeenCalledWith(
        expect.objectContaining({
          rows: [expect.objectContaining({ operation: 'update', key })],
        }),
        false,
      );
    }
    expect(remove).not.toHaveBeenCalled();
  },
);

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
}

test.each([
  'finish',
  'field-options',
  'failed field-options',
  'switched finish',
  'switched restore',
  'switched lost finish',
  'switched lost offer refresh',
] as const)(
  'post-cancel %s holds every aggregate action until the draft is ready',
  async (held) => {
    const failure = held === 'failed field-options';
    const switched = held.startsWith('switched');
    const restored = held === 'switched restore';
    const lostFinish = held === 'switched lost finish';
    const lostOffer = held === 'switched lost offer refresh';
    let offerReads = 0;
    let finishCalls = 0;
    let firstFinishBody: string | undefined;
    const attemptHeaders: string[] = [];
    const f = runtimeRestoredPromptFixture();
    const row = {
      key: { ...f.key, SKU: 'A', EDITION: '1' },
      revision: 'row',
      values: { [f.detail.id + '.LABEL']: 'keep this row' },
    };
    const snapshot: AppAggregate = {
      header: { key: f.key, revision: 'header', values: {} },
      detailId: f.edit.details[0]!.id,
      rows: [row],
      revision: 'a'.repeat(64),
      definitionRevision: 1,
      frameId: 'frame',
      ...(switched && { directWrite: true }),
    };
    let draft = {
      header: { ...f.key, TITLE: 'keep this header' },
      rows: [
        {
          operation: 'update' as const,
          key: row.key,
          revision: row.revision,
          values: { LABEL: 'keep this row' },
        },
      ],
    };
    const child: ExecutionState = {
      id: 'child',
      functionId: f.child.id,
      status: 'waiting',
      commits: 0,
      logs: [],
      aggregateOwner: { functionId: f.edit.id, key: f.key },
    };
    const finish = deferred<AggregateAdditionState>();
    const choices = deferred<Response>();
    const retryChoices = deferred<Response>();
    let retrying = false;
    let finishing = false;
    let refreshing = false;
    const options = () => Response.json({ revision: 1, header: {}, details: {} });
    const fetcher = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (url.includes('/field-options')) {
        if (!finishing) return options();
        if (!refreshing) {
          refreshing = true;
          return choices.promise;
        }
        retrying = true;
        return retryChoices.promise;
      }
      if (url.endsWith('/aggregate')) {
        if (finishing && ++offerReads === 1 && lostOffer) throw Error('lost offer refresh');
        return Response.json(
          restored && !finishing ? { ...snapshot, rowAddition: { child, draft } } : snapshot,
        );
      }
      if (url.endsWith('/aggregate/add')) {
        const operation = JSON.parse(String(init?.body));
        if (switched) {
          const headers = new Headers(init?.headers);
          expect(headers.get('X-Xtea-Aggregate-Owner')).toBe(snapshot.frameId);
          const attempt = headers.get('X-Xtea-Aggregate-Attempt');
          expect(attempt).toMatch(/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i);
          if (operation.action === 'finish' && finishCalls && lostFinish)
            expect(attempt).toBe(attemptHeaders.at(-1));
          else expect(attemptHeaders).not.toContain(attempt);
          attemptHeaders.push(attempt!);
          if (operation.action === 'prompt') {
            expect(headers.get('X-Xtea-Detached-Request')).toBe('attempt');
            expect(operation.frameId).toBe(snapshot.frameId);
          }
        }
        if (operation.action === 'prompt') {
          draft = operation.draft;
          return Response.json({ child, draft });
        }
        if (operation.action === 'finish') {
          finishing = true;
          finishCalls++;
          if (firstFinishBody === undefined) firstFinishBody = String(init?.body);
          else expect(String(init?.body)).toBe(firstFinishBody);
          const result = await finish.promise;
          if (lostFinish && finishCalls === 1) throw Error('lost finish response');
          return Response.json(result);
        }
      }
      if (url.endsWith('/aggregate/row')) {
        const { values } = JSON.parse(String(init?.body));
        return Response.json({
          ...row,
          values: Object.fromEntries(
            Object.entries(values).map(([key, value]) => [f.detail.id + '.' + key, value]),
          ),
        });
      }
      throw Error('unexpected request ' + url);
    });
    const view = render(
      <RuntimeRenderScopeContext.Provider
        value={{ role: 'runtime', fetch: fetcher, refresh: async () => {} }}
      >
        <AggregateEditor id="project" document={f.document} fn={f.edit} headerKey={f.key} />
      </RuntimeRenderScopeContext.Provider>,
    );
    const add = await view.findByRole('button', { name: '行を追加' });
    await waitFor(() => expect(add.matches(':disabled')).toBe(restored));
    if (failure) {
      fireEvent.change(view.getByLabelText('見出し名'), { target: { value: 'unsaved header' } });
      fireEvent.change(view.getByLabelText('内容'), { target: { value: 'unsaved row' } });
    }
    const prompt = view.getByRole('button', {
      name: held === 'finish' ? '内容を検索して選択' : '見出し名を検索して選択',
    });
    prompt.focus();
    if (!restored) fireEvent.click(prompt);
    const cancel = await view.findByRole('button', { name: 'cancel child' });
    if (restored) expect(attemptHeaders).toHaveLength(0);
    fireEvent.click(cancel);
    await waitFor(() => expect(finishing).toBe(true));
    const actions = [
      '行を追加',
      '行を削除',
      '候補から行を追加',
      '外部から行を追加',
      '内容を検索して選択',
      '見出し名を検索して選択',
      '入力を確認',
      'まとめて保存',
      '最新版を読み込む',
    ];
    const expectBlocked = () => {
      for (const name of actions)
        expect(view.getByRole('button', { name }).matches(':disabled'), name).toBe(true);
    };
    expectBlocked();
    if (held === 'finish') {
      // fireEvent also exercises the guard, not just inherited fieldset disabling.
      fireEvent.click(add);
      expect(view.queryByRole('region', { name: '明細行 2' })).toBeNull();
    }
    await act(async () => finish.resolve({ draft }));
    if (lostFinish || lostOffer) {
      const retry = await view.findByRole('button', { name: '行追加の結果を再確認' });
      expectBlocked();
      fireEvent.click(retry);
      await waitFor(() => expect(finishCalls).toBe(lostFinish ? 2 : 1));
    }
    await waitFor(() => expect(refreshing).toBe(true));
    // This fails before the fix: out-of-fieldset candidate/external actions unlock
    // before choices arrive. The fieldset also has an enabled -> disabled pulse.
    expectBlocked();
    fireEvent.click(add);
    expect(view.queryByRole('region', { name: '明細行 2' })).toBeNull();
    if (failure) {
      await act(async () =>
        choices.resolve(
          Response.json({ error: 'Choices temporarily unavailable' }, { status: 503 }),
        ),
      );
      await view.findByText('Choices temporarily unavailable');
      const reload = view.getByRole('button', { name: '最新版を読み込む' });
      expect(reload.matches(':disabled')).toBe(false);
      for (const name of actions.filter((name) => name !== '最新版を読み込む'))
        expect(view.getByRole('button', { name }).matches(':disabled'), name).toBe(true);
      expect(view.getByLabelText('見出し名').matches(':disabled')).toBe(true);
      expect(view.getByLabelText('内容').matches(':disabled')).toBe(true);
      const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
      fireEvent.click(reload); // Cancelling intentional reload must keep all draft input.
      expect(confirm).toHaveBeenCalledOnce();
      expect(fetcher.mock.calls.filter(([url]) => String(url).endsWith('/aggregate'))).toHaveLength(
        1,
      );
      const retry = view.getByRole('button', { name: '候補の読み込みを再試行' });
      expect(retry.matches(':disabled')).toBe(false);
      fireEvent.click(retry);
      await waitFor(() => expect(retrying).toBe(true));
      expectBlocked();
      expect((view.getByLabelText('見出し名') as HTMLInputElement).value).toBe('unsaved header');
      expect((view.getByLabelText('内容') as HTMLInputElement).value).toBe('unsaved row');
      await act(async () => retryChoices.resolve(options()));
    } else await act(async () => choices.resolve(options()));
    await waitFor(() => expect(add.matches(':disabled')).toBe(false));
    if (failure) {
      expect(view.queryByText('Choices temporarily unavailable')).toBeNull();
      expect((view.getByLabelText('見出し名') as HTMLInputElement).value).toBe('unsaved header');
      expect(fetcher.mock.calls.filter(([url]) => String(url).endsWith('/aggregate'))).toHaveLength(
        1,
      );
      for (const name of actions)
        expect(view.getByRole('button', { name }).matches(':disabled'), name).toBe(false);
    }
    // Existing rows are replaced from the finished draft; the stable header
    // opener, like candidate/external controls, must regain focus after choices.
    if (held === 'field-options') expect(window.document.activeElement).toBe(prompt);
    fireEvent.click(add);
    const added = await view.findByRole('region', { name: '明細行 2' });
    await waitFor(() => expect(add.matches(':disabled')).toBe(false));
    expect(added).toBeTruthy();
    if (switched) expect(attemptHeaders).toHaveLength(restored ? 1 : lostFinish ? 3 : 2);
    expect(
      (
        view
          .getByRole('region', { name: '明細行 1' })
          .querySelector('[aria-label="内容"]') as HTMLInputElement
      ).value,
    ).toBe(failure ? 'unsaved row' : 'keep this row');
  },
);

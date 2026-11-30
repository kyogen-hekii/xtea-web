// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { newDocument, newFunction, newTable, type ExecutionState } from '@xtea/model';
import { RuntimeRenderScopeContext } from './RuntimeRenderScope';
import { ExecutionStartGuardContext, type ExecutionStartGuard } from './ExecutionReturnContext';
import { runtimeFetch } from './runtime-fetch';
import { ScriptLauncher } from './ScriptLauncher';

vi.mock('./runtime-fetch', async (original) => ({
  ...(await original<typeof import('./runtime-fetch')>()),
  runtimeFetch: vi.fn(),
}));
const fetcher = vi.mocked(runtimeFetch);
beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute('open');
  };
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  sessionStorage.clear();
});
function fixture() {
  const document = newDocument('runtime', 'd', 'Application');
  const table = newTable('T', 'Table');
  const fn = newFunction('root', table, 'XF000');
  fn.table = '';
  document.functions = [fn];
  const state: ExecutionState = {
    id: '11111111-1111-4111-8111-111111111111',
    functionId: fn.id,
    status: 'waiting',
    commits: 0,
    logs: [],
    pending: {
      stepId: '22222222-2222-4222-8222-222222222222',
      dialog: {
        kind: 'input',
        title: 'Child input',
        message: '',
        options: [],
        fields: [],
      },
    },
  };
  return { fn, document, state };
}

test('runtime shows a pending command without inventing counts, then displays the polled meter', async () => {
  const f = fixture();
  let finish!: (value: Response) => void;
  fetcher.mockImplementation(async (input) => {
    if (String(input).endsWith('/start')) return new Promise((resolve) => (finish = resolve));
    if (String(input).includes('/progress/request/'))
      return Response.json({
        progress: [{ frameId: 'frame', functionId: '', text: '', value: 1, max: 4 }],
      });
    return Response.json({});
  });
  const view = render(
    <RuntimeRenderScopeContext.Provider value={{ role: 'runtime', refresh: async () => {} }}>
      <ScriptLauncher
        id="project"
        fn={f.fn}
        document={f.document}
        definitionRevision={1}
        autoStart
      />
    </RuntimeRenderScopeContext.Provider>,
  );
  const pending = await view.findByRole('progressbar', { name: '処理の応答待ち' });
  expect(pending.hasAttribute('value')).toBe(false);
  const progress = await view.findByRole('progressbar', { name: '処理の進捗' });
  expect(progress.getAttribute('value')).toBe('1');
  await act(async () =>
    finish(Response.json({ ...f.state, status: 'completed', pending: undefined })),
  );
  expect(view.queryByRole('progressbar')).toBeNull();
});

test('runtime waits for fresh live-frame presentation before displaying a retained child', async () => {
  const f = fixture();
  fetcher.mockResolvedValue(Response.json(f.state));
  let release!: () => void;
  const refresh = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
  );
  const view = render(
    <RuntimeRenderScopeContext.Provider value={{ role: 'runtime', refresh }}>
      <ScriptLauncher
        id="project"
        fn={f.fn}
        document={f.document}
        definitionRevision={1}
        autoStart
      />
    </RuntimeRenderScopeContext.Provider>,
  );
  await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
  expect(refresh).toHaveBeenCalledWith({ runId: f.state.id, stepId: f.state.pending!.stepId });
  expect(view.getByRole('status').textContent).toContain('実行画面を確認');
  expect(view.queryByRole('dialog')).toBeNull();
  release();
  await view.findByRole('dialog', { name: 'Child input' });
});

test('lost runtime start never silently retries and requires explicit acknowledgement before a new launch', async () => {
  const f = fixture();
  let starts = 0;
  fetcher.mockImplementation(async (input) => {
    if (String(input).endsWith('/start')) {
      if (++starts === 1) throw Error('network lost');
      return Response.json({ ...f.state, status: 'completed', pending: undefined });
    }
    return Response.json({});
  });
  const refresh = vi.fn().mockResolvedValue(undefined);
  const view = render(
    <RuntimeRenderScopeContext.Provider value={{ role: 'runtime', refresh }}>
      <ScriptLauncher
        id="project"
        fn={f.fn}
        document={f.document}
        definitionRevision={1}
        autoStart
      />
    </RuntimeRenderScopeContext.Provider>,
  );
  const acknowledgment = await view.findByRole('button', {
    name: '保存状況を確認して新規実行を許可',
  });
  const start = view.getByRole('button', { name: '処理を開始' }) as HTMLButtonElement;
  expect(start.disabled).toBe(true);
  fireEvent.click(start);
  expect(starts).toBe(1);
  fireEvent.click(acknowledgment);
  expect(start.disabled).toBe(false);
  fireEvent.click(start);
  await waitFor(() => expect(starts).toBe(2));
});

test('owner ignores an inherited runtime guard and retries a lost start without acknowledgement', async () => {
  const f = fixture();
  let starts = 0;
  fetcher.mockImplementation(async (input) => {
    if (String(input).endsWith('/start')) {
      starts++;
      throw Error('network lost');
    }
    return Response.json({});
  });
  const guard: ExecutionStartGuard = {
    phase: 'uncertain',
    owner: {},
    begin: vi.fn(() => false),
    complete: vi.fn(),
    uncertain: vi.fn(),
    detach: vi.fn(),
    acknowledge: vi.fn(),
  };
  const view = render(
    <ExecutionStartGuardContext.Provider value={guard}>
      <ScriptLauncher
        id="project"
        fn={f.fn}
        document={f.document}
        definitionRevision={1}
        autoStart
      />
    </ExecutionStartGuardContext.Provider>,
  );
  await view.findByText('network lost');
  const start = view.getByRole('button', { name: '処理を開始' }) as HTMLButtonElement;
  expect(start.disabled).toBe(false);
  expect(view.queryByRole('button', { name: '保存状況を確認して新規実行を許可' })).toBeNull();
  fireEvent.click(start);
  await waitFor(() => expect(starts).toBe(2));
  view.unmount();
  await act(async () => {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  });
  expect(guard.begin).not.toHaveBeenCalled();
  expect(guard.uncertain).not.toHaveBeenCalled();
  expect(guard.complete).not.toHaveBeenCalled();
  expect(guard.detach).not.toHaveBeenCalled();
});

test.each(['runtime', 'owner'] as const)(
  '%s console reopen handles a lost start according to its scope',
  async (role) => {
    const f = fixture();
    const completed: ExecutionState = {
      ...f.state,
      status: 'completed',
      pending: undefined,
      console: {
        title: 'Console',
        mode: 'console',
        timeZone: 'UTC',
        lines: [],
        omitted: 0,
        executed: true,
      },
    };
    let starts = 0;
    fetcher.mockImplementation(async (input) => {
      if (String(input).endsWith('/start')) {
        starts++;
        throw Error('lost console response');
      }
      return Response.json(completed);
    });
    const launcher = (
      <ScriptLauncher
        id="project"
        fn={f.fn}
        document={f.document}
        definitionRevision={1}
        initialState={completed}
      />
    );
    const view = render(
      role === 'runtime' ? (
        <RuntimeRenderScopeContext.Provider
          value={{ role: 'runtime', refresh: vi.fn().mockResolvedValue(undefined) }}
        >
          {launcher}
        </RuntimeRenderScopeContext.Provider>
      ) : (
        launcher
      ),
    );
    const reopen = (await view.findByRole('button', {
      name: '新しいコンソールを開く',
    })) as HTMLButtonElement;
    await waitFor(() => expect(reopen.disabled).toBe(false));
    fireEvent.click(reopen);
    await view.findByText('lost console response');
    if (role === 'runtime') {
      const acknowledgement = await view.findByRole('button', {
        name: '保存状況を確認して新規実行を許可',
      });
      expect(reopen.disabled).toBe(true);
      fireEvent.click(reopen);
      expect(starts).toBe(1);
      fireEvent.click(acknowledgement);
    } else {
      expect(reopen.disabled).toBe(false);
      expect(view.queryByRole('button', { name: '保存状況を確認して新規実行を許可' })).toBeNull();
    }
    fireEvent.click(reopen);
    await waitFor(() => expect(starts).toBe(2));
  },
);

test.each(['runtime', 'owner'] as const)(
  '%s handles a malformed successful start response according to its scope',
  async (role) => {
    const f = fixture();
    let starts = 0;
    fetcher.mockImplementation(async (input) => {
      if (String(input).endsWith('/start')) {
        starts++;
        return Response.json({
          id: 'incorrect-run',
          functionId: 'different-function',
          status: 'completed',
          commits: 0,
          logs: [],
        });
      }
      return Response.json({});
    });
    const launcher = (
      <ScriptLauncher
        id="project"
        fn={f.fn}
        document={f.document}
        definitionRevision={1}
        autoStart
      />
    );
    const view = render(
      role === 'runtime' ? (
        <RuntimeRenderScopeContext.Provider value={{ role: 'runtime' }}>
          {launcher}
        </RuntimeRenderScopeContext.Provider>
      ) : (
        launcher
      ),
    );
    if (role === 'runtime') {
      await view.findByRole('button', { name: '保存状況を確認して新規実行を許可' });
      expect((view.getByRole('button', { name: '処理を開始' }) as HTMLButtonElement).disabled).toBe(
        true,
      );
    } else {
      await view.findByText('処理が完了しました。');
      expect(view.queryByRole('button', { name: '保存状況を確認して新規実行を許可' })).toBeNull();
      expect((view.getByRole('button', { name: '処理を開始' }) as HTMLButtonElement).disabled).toBe(
        false,
      );
    }
    expect(starts).toBe(1);
  },
);

test.each([401, 403, 409, 422])(
  'runtime keeps HTTP %s start errors uncertain because execution may already have committed',
  async (status) => {
    const f = fixture();
    let starts = 0;
    fetcher.mockImplementation(async (input) => {
      if (String(input).endsWith('/start')) {
        starts++;
        return Response.json({ error: 'projection or authorization failed' }, { status });
      }
      return Response.json({});
    });
    const view = render(
      <RuntimeRenderScopeContext.Provider value={{ role: 'runtime' }}>
        <ScriptLauncher
          id="project"
          fn={f.fn}
          document={f.document}
          definitionRevision={1}
          autoStart
        />
      </RuntimeRenderScopeContext.Provider>,
    );
    const acknowledgement = await view.findByRole('button', {
      name: '保存状況を確認して新規実行を許可',
    });
    const start = view.getByRole('button', { name: '処理を開始' }) as HTMLButtonElement;
    expect(start.disabled).toBe(true);
    expect(starts).toBe(1);
    fireEvent.click(acknowledgement);
    expect(start.disabled).toBe(false);
    expect(starts).toBe(1);
  },
);

test.each(['matching refusal', 'wrong request', 'unmarked projection'])(
  'runtime treats only a request-matched pre-dispatch refusal as definite (%s)',
  async (kind) => {
    const f = fixture();
    let starts = 0;
    let requestId = '';
    fetcher.mockImplementation(async (input, init) => {
      if (!String(input).endsWith('/start')) return Response.json({});
      starts++;
      requestId = JSON.parse(String(init?.body)).requestId;
      if (kind !== 'matching refusal')
        sessionStorage.setItem('xtea-live-run:project', 'pending:' + requestId);
      return Response.json(
        kind === 'unmarked projection'
          ? { error: 'projection failed after dispatch' }
          : {
              error: 'definition changed',
              start: {
                requestId: kind === 'wrong request' ? crypto.randomUUID() : requestId,
                disposition: 'not-dispatched',
              },
            },
        { status: 409 },
      );
    });
    const view = render(
      <RuntimeRenderScopeContext.Provider value={{ role: 'runtime' }}>
        <ScriptLauncher
          id="project"
          fn={f.fn}
          document={f.document}
          definitionRevision={1}
          autoStart
        />
      </RuntimeRenderScopeContext.Provider>,
    );
    await view.findByText(
      kind === 'unmarked projection' ? 'projection failed after dispatch' : 'definition changed',
    );
    const start = view.getByRole('button', { name: '処理を開始' }) as HTMLButtonElement;
    if (kind === 'matching refusal') {
      expect(start.disabled).toBe(false);
      expect(view.queryByRole('button', { name: '保存状況を確認して新規実行を許可' })).toBeNull();
    } else {
      const acknowledge = view.getByRole('button', { name: '保存状況を確認して新規実行を許可' });
      expect(start.disabled).toBe(true);
      sessionStorage.setItem('xtea-live-run:project', 'pending:newer');
      fireEvent.click(acknowledge);
      expect(start.disabled).toBe(true);
      expect(sessionStorage.getItem('xtea-live-run:project')).toBe('pending:newer');
      sessionStorage.setItem('xtea-live-run:project', 'pending:' + requestId);
      fireEvent.click(acknowledge);
      expect(start.disabled).toBe(false);
      expect(sessionStorage.getItem('xtea-live-run:project')).toBeNull();
    }
    expect(starts).toBe(1);
  },
);

test.each(['earlier', 'newer'] as const)(
  'a matching refusal cannot erase a separate %s unresolved marker',
  async (marker) => {
    const f = fixture();
    if (marker === 'earlier') sessionStorage.setItem('xtea-live-run:project', 'pending:earlier');
    fetcher.mockImplementation(async (_input, init) => {
      const requestId = JSON.parse(String(init?.body)).requestId;
      if (marker === 'newer') sessionStorage.setItem('xtea-live-run:project', 'pending:newer');
      return Response.json(
        { error: 'definition changed', start: { requestId, disposition: 'not-dispatched' } },
        { status: 409 },
      );
    });
    const view = render(
      <RuntimeRenderScopeContext.Provider value={{ role: 'runtime' }}>
        <ScriptLauncher
          id="project"
          fn={f.fn}
          document={f.document}
          definitionRevision={1}
          autoStart
        />
      </RuntimeRenderScopeContext.Provider>,
    );
    const acknowledge = await view.findByRole('button', {
      name: '保存状況を確認して新規実行を許可',
    });
    const start = view.getByRole('button', { name: '処理を開始' }) as HTMLButtonElement;
    fireEvent.click(acknowledge);
    if (marker === 'earlier') {
      expect(sessionStorage.getItem('xtea-live-run:project')).toBeNull();
      expect(start.disabled).toBe(false);
    } else {
      expect(sessionStorage.getItem('xtea-live-run:project')).toBe('pending:newer');
      expect(start.disabled).toBe(true);
    }
  },
);

test('an embedded runtime lost start cannot be dismissed until acknowledgement', async () => {
  const f = fixture();
  fetcher.mockRejectedValue(Error('lost embedded response'));
  const close = vi.fn();
  const view = render(
    <RuntimeRenderScopeContext.Provider value={{ role: 'runtime' }}>
      <ScriptLauncher
        id="project"
        fn={f.fn}
        document={f.document}
        definitionRevision={1}
        autoStart
        embedded
        onClose={close}
      />
    </RuntimeRenderScopeContext.Provider>,
  );
  const acknowledgment = await view.findByRole('button', {
    name: '保存状況を確認して新規実行を許可',
  });
  const dialog = view.getByRole('dialog');
  const closeButton = view.getByRole('button', { name: '閉じる' }) as HTMLButtonElement;
  expect(closeButton.disabled).toBe(true);
  fireEvent.keyDown(dialog, { key: 'Escape' });
  expect(close).not.toHaveBeenCalled();
  fireEvent.click(acknowledgment);
  expect(closeButton.disabled).toBe(false);
  fireEvent.click(closeButton);
  expect(close).toHaveBeenCalledOnce();
});

test('owner embedded start error is dismissible without acknowledgement', async () => {
  const f = fixture();
  fetcher.mockRejectedValue(Error('owner error'));
  const close = vi.fn();
  const view = render(
    <ScriptLauncher
      id="project"
      fn={f.fn}
      document={f.document}
      definitionRevision={1}
      autoStart
      embedded
      onClose={close}
    />,
  );
  await view.findByText('owner error');
  expect(view.queryByRole('button', { name: '保存状況を確認して新規実行を許可' })).toBeNull();
  const closeButton = view.getByRole('button', { name: '閉じる' }) as HTMLButtonElement;
  expect(closeButton.disabled).toBe(false);
  fireEvent.click(closeButton);
  expect(close).toHaveBeenCalledOnce();
});

test('failed runtime metadata refresh keeps the child blocked and offers retry', async () => {
  const f = fixture();
  fetcher.mockResolvedValue(Response.json(f.state));
  const refresh = vi
    .fn()
    .mockRejectedValueOnce(Error('metadata denied'))
    .mockResolvedValueOnce(undefined);
  const view = render(
    <RuntimeRenderScopeContext.Provider value={{ role: 'runtime', refresh }}>
      <ScriptLauncher
        id="project"
        fn={f.fn}
        document={f.document}
        definitionRevision={1}
        autoStart
      />
    </RuntimeRenderScopeContext.Provider>,
  );
  await waitFor(() => expect(view.getByRole('alert').textContent).toContain('metadata denied'));
  expect(view.queryByRole('dialog')).toBeNull();
  fireEvent.click(view.getByRole('button', { name: '実行画面を再確認' }));
  await view.findByRole('dialog', { name: 'Child input' });
  expect(refresh).toHaveBeenCalledTimes(2);
});

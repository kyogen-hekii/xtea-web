// @vitest-environment jsdom
import { StrictMode, useState } from 'react';
import { act, cleanup, configure, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { newDocument, newFunction, newTable, type ExecutionState } from '@xtea/model';
import { ExecutionStartGuardContext, useExecutionStartGuard } from './ExecutionReturnContext';
import { RuntimeRenderScopeContext } from './RuntimeRenderScope';
import { RuntimeRetirementBarrier, runtimeFetch } from './runtime-fetch';
import { ScriptLauncher } from './ScriptLauncher';

// Real runtime work (QuickJS, SQLite) can exceed testing-library's 1 s wait under suite load.
configure({ asyncUtilTimeout: 15_000 });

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
  sessionStorage.clear();
  vi.clearAllMocks();
});
function fixture() {
  const document = newDocument('runtime', 'd', 'Application');
  const table = newTable('T', 'Table');
  const first = newFunction('first', table, 'XF000');
  const second = newFunction('second', table, 'XF000');
  first.table = '';
  second.table = '';
  document.functions = [first, second];
  const waiting: ExecutionState = {
    id: '11111111-1111-4111-8111-111111111111',
    functionId: first.id,
    status: 'waiting',
    commits: 0,
    logs: [],
    pending: {
      stepId: '22222222-2222-4222-8222-222222222222',
      dialog: { kind: 'input', title: 'First running', message: '', options: [], fields: [] },
    },
  };
  return { document, first, second, waiting };
}
function Harness({
  f,
  barrier,
}: {
  f: ReturnType<typeof fixture>;
  barrier?: RuntimeRetirementBarrier;
}) {
  const guard = useExecutionStartGuard(true);
  const [selected, setSelected] = useState(f.first);
  return (
    <ExecutionStartGuardContext.Provider
      value={{ ...guard, retirement: barrier ?? guard.retirement }}
    >
      <RuntimeRenderScopeContext.Provider value={{ role: 'runtime', refresh: async () => {} }}>
        <button onClick={() => setSelected(f.second)}>switch function</button>
        {guard.phase === 'uncertain' && guard.detached && (
          <button onClick={() => guard.owner && guard.acknowledge(guard.owner)}>
            acknowledge detached
          </button>
        )}
        <ScriptLauncher
          key={selected.id}
          id="project"
          fn={selected}
          document={f.document}
          definitionRevision={1}
          autoStart
        />
      </RuntimeRenderScopeContext.Provider>
    </ExecutionStartGuardContext.Provider>
  );
}
function completed(f: ReturnType<typeof fixture>) {
  return {
    ...f.waiting,
    id: '33333333-3333-4333-8333-333333333333',
    functionId: f.second.id,
    status: 'completed',
    pending: undefined,
  };
}

test('a real StrictMode launcher waits for confirmed predecessor disposal before switching', async () => {
  const f = fixture();
  const order: string[] = [];
  let confirm!: (response: Response) => void;
  fetcher.mockImplementation(async (input, init) => {
    const path = String(input);
    if (path.endsWith('/first/start')) {
      order.push('first start');
      return Response.json(f.waiting);
    }
    if (init?.method === 'DELETE') {
      order.push('dispose');
      return new Promise<Response>((resolve) => (confirm = resolve));
    }
    if (path.endsWith('/second/start')) {
      order.push('second start');
      return Response.json(completed(f));
    }
    throw Error('unexpected ' + path);
  });
  const view = render(
    <StrictMode>
      <Harness f={f} />
    </StrictMode>,
  );
  await view.findByRole('dialog', { name: 'First running' });
  expect(order).toEqual(['first start']);
  fireEvent.click(view.getByRole('button', { name: 'switch function' }));
  await waitFor(() => expect(order).toEqual(['first start', 'dispose']));
  await act(async () =>
    confirm(Response.json({ ...f.waiting, status: 'cancelled', pending: undefined })),
  );
  await waitFor(() => expect(order).toEqual(['first start', 'dispose', 'second start']));
});

test.each(['missing', 'wrong run'] as const)(
  'unconfirmed %s disposal rejects the successor and only an explicit retry may start it',
  async (kind) => {
    const f = fixture();
    let deletes = 0;
    let starts = 0;
    fetcher.mockImplementation(async (input, init) => {
      const path = String(input);
      if (path.endsWith('/first/start')) return Response.json(f.waiting);
      if (init?.method === 'DELETE') {
        deletes++;
        if (deletes === 1)
          return kind === 'missing'
            ? Response.json({ error: 'not found' }, { status: 404 })
            : Response.json({ id: 'different-run', status: 'cancelled' });
        return Response.json({ id: f.waiting.id, status: 'cancelled' });
      }
      if (path.endsWith('/second/start')) {
        starts++;
        return Response.json(completed(f));
      }
      throw Error('unexpected ' + path);
    });
    const view = render(<Harness f={f} />);
    await view.findByRole('dialog', { name: 'First running' });
    fireEvent.click(view.getByRole('button', { name: 'switch function' }));
    await view.findByText('前の処理の終了を確認できませんでした。');
    expect(deletes).toBe(1);
    expect(starts).toBe(0);
    fireEvent.click(view.getByRole('button', { name: '処理を開始' }));
    await waitFor(() => expect(starts).toBe(1));
    expect(deletes).toBe(2);
  },
);

test('a timed-out DELETE cannot deliver a hidden successor; the next explicit start retries', async () => {
  const f = fixture();
  const barrier = new RuntimeRetirementBarrier(40);
  let release!: (response: Response) => void;
  let signal: AbortSignal | undefined;
  let deletes = 0;
  let starts = 0;
  fetcher.mockImplementation(async (input, init) => {
    const path = String(input);
    if (path.endsWith('/first/start')) return Response.json(f.waiting);
    if (init?.method === 'DELETE') {
      deletes++;
      if (deletes === 1) {
        signal = init.signal ?? undefined;
        return new Promise<Response>((resolve) => (release = resolve));
      }
      return Response.json({ id: f.waiting.id, status: 'cancelled' });
    }
    if (path.endsWith('/second/start')) {
      starts++;
      return Response.json(completed(f));
    }
    throw Error('unexpected ' + path);
  });
  try {
    const view = render(<Harness f={f} barrier={barrier} />);
    await view.findByRole('dialog', { name: 'First running' });
    fireEvent.click(view.getByRole('button', { name: 'switch function' }));
    await view.findByText(/前の処理を終了できませんでした/);
    expect(signal?.aborted).toBe(true);
    expect(starts).toBe(0);
    await act(async () => release(Response.json({ id: f.waiting.id, status: 'cancelled' })));
    expect(starts).toBe(0);
    expect(deletes).toBe(1);
    fireEvent.click(view.getByRole('button', { name: '処理を開始' }));
    await waitFor(() => expect(starts).toBe(1));
    expect(deletes).toBe(2);
  } finally {
    barrier.close();
  }
});

test('a timed-out unknown predecessor cannot be treated as disposed, even after acknowledgement', async () => {
  const f = fixture();
  const barrier = new RuntimeRetirementBarrier(40);
  let release!: (response: Response) => void;
  let signal: AbortSignal | undefined;
  let starts = 0;
  fetcher.mockImplementation(async (input, init) => {
    const path = String(input);
    if (path.endsWith('/first/start')) {
      signal = init?.signal ?? undefined;
      return new Promise<Response>((resolve) => (release = resolve));
    }
    if (path.endsWith('/second/start')) {
      starts++;
      return Response.json(completed(f));
    }
    throw Error('unexpected ' + path);
  });
  try {
    const view = render(<Harness f={f} barrier={barrier} />);
    await waitFor(() => expect(release).toBeTypeOf('function'));
    fireEvent.click(view.getByRole('button', { name: 'switch function' }));
    const acknowledge = await view.findByRole('button', { name: 'acknowledge detached' });
    expect(signal?.aborted).toBe(true);
    expect(starts).toBe(0);
    fireEvent.click(acknowledge);
    fireEvent.click(view.getByRole('button', { name: '処理を開始' }));
    await view.findByText('前の起動結果を復元して終了してください。');
    await act(async () => release(Response.json(f.waiting)));
    expect(starts).toBe(0);
  } finally {
    barrier.close();
  }
});

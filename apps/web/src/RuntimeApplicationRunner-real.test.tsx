// @vitest-environment jsdom
import { StrictMode } from 'react';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ProjectStore } from '@xtea/storage';
import { reportGraphicsFixture } from '../../../tests/fixtures/report-graphics';
import { inspectPdf } from '../../../tests/fixtures/pdf-inspection';
import { reportWarningOriginFixture } from '../../../tests/fixtures/report-warning-origin';
import { act, cleanup, configure, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { executionFixture } from '../../../tests/fixtures/execution';
import { headerDetailFixture } from '../../../tests/fixtures/header-detail';
import { runtimePresentation } from '../../server/src/runtime-presentation';
import { RuntimeApplicationRunner } from './RuntimeApplicationRunner';
import { ApplicationRunner } from './ApplicationRunner';
import { lostRuntime, runtimeFetch } from './runtime-fetch';
import { ExecutionStartGuardContext, useExecutionStartGuard } from './ExecutionReturnContext';
import { authenticationChanged, currentAuthenticationRevision } from './activity';
import { notifyHostFeedback } from './host-feedback-events';

// Real runtime work (QuickJS, SQLite) can exceed testing-library's 1 s wait under suite load.
configure({ asyncUtilTimeout: 15_000 });

vi.mock('./runtime-fetch', async (original) => ({
  ...(await original<typeof import('./runtime-fetch')>()),
  runtimeFetch: vi.fn(),
  lostRuntime: vi.fn().mockResolvedValue(false),
}));
const fetcher = vi.mocked(runtimeFetch);
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  authenticationChanged();
  vi.mocked(lostRuntime).mockReset().mockResolvedValue(false);
  sessionStorage.clear();
});

test('runtime recovery checks, explicitly ends and releases only the matching detached barrier', async () => {
  const f = executionFixture('RecoveryRunner');
  f.document.menus = [{ id: 'MAIN', name: 'Granted', functions: [f.root.id] }];
  const projection = runtimePresentation(
    f.document,
    1,
    { role: 'runtime', menuGrant: 'MAIN' },
    { skipped: false, requested: [], prepared: [], diagnostics: [] },
  );
  const intent = {
    attemptId: crypto.randomUUID(),
    lifetime: 'A'.repeat(22),
    requestId: crypto.randomUUID(),
    functionId: f.root.id,
    instance: crypto.randomUUID(),
    processId: 1,
    startedAt: Date.now(),
  };
  sessionStorage.setItem('xtea-detached-start:project', JSON.stringify(intent));
  let finish!: (response: Response) => void;
  let starts = 0;
  fetcher.mockImplementation(async (input) => {
    const path = String(input);
    if (path.endsWith('/presentation')) return Response.json(projection);
    if (path.endsWith('/session-recovery/check'))
      return Response.json({ status: 'alive', ...intent });
    if (path.endsWith('/session-recovery/end'))
      return new Promise<Response>((resolve) => (finish = resolve));
    if (path.endsWith('/start')) {
      starts++;
      return Response.json({
        id: 'new',
        functionId: f.root.id,
        status: 'completed',
        commits: 0,
        logs: [],
      });
    }
    throw Error('unexpected ' + path);
  });
  function Persistent({ version }: { version: number }) {
    const guard = useExecutionStartGuard(true);
    return (
      <ExecutionStartGuardContext.Provider value={guard}>
        <RuntimeApplicationRunner key={version} id="project" />
      </ExecutionStartGuardContext.Provider>
    );
  }
  const view = render(<Persistent version={1} />);
  await view.findByRole('button', { name: '前のセッションを確認' });
  view.rerender(<Persistent version={2} />); // The same marker must not duplicate an unreleasable blocker.
  await view.findByRole('button', { name: new RegExp(f.root.name) });
  const check = await view.findByRole('button', { name: '前のセッションを確認' });
  await waitFor(() => expect((check as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(check);
  await waitFor(() =>
    expect(
      fetcher.mock.calls.some(([input]) => String(input).endsWith('/session-recovery/check')),
    ).toBe(true),
  );
  fireEvent.click(await view.findByRole('button', { name: '前のセッションを終了' }));
  await waitFor(() => expect(finish).toBeTypeOf('function'));
  expect(starts).toBe(0);
  expect(
    (view.getByRole('button', { name: new RegExp(f.root.name) }) as HTMLButtonElement).disabled,
  ).toBe(true);
  await act(async () => finish(Response.json({ status: 'ended', attemptId: intent.attemptId })));
  await waitFor(() =>
    expect(view.queryByRole('button', { name: '前のセッションを確認' })).toBeNull(),
  );
  fireEvent.click(view.getByRole('button', { name: new RegExp(f.root.name) }));
  await waitFor(() => expect(starts).toBe(1));
  expect(sessionStorage.getItem('xtea-detached-start:project')).toBeNull();
});

test('a damaged local marker is repaired from the authenticated registry before check and start', async () => {
  const f = executionFixture('RecoveryMalformed');
  f.document.menus = [{ id: 'MAIN', name: 'Granted', functions: [f.root.id] }];
  const projection = runtimePresentation(
    f.document,
    1,
    { role: 'runtime', menuGrant: 'MAIN' },
    { skipped: false, requested: [], prepared: [], diagnostics: [] },
  );
  const intent = {
    attemptId: crypto.randomUUID(),
    lifetime: 'A'.repeat(22),
    requestId: crypto.randomUUID(),
    functionId: f.root.id,
    instance: crypto.randomUUID(),
    processId: 1,
    startedAt: Date.now(),
  };
  const key = 'xtea-detached-start:project:alice';
  sessionStorage.setItem(key, 'malformed');
  let saved = true,
    starts = 0;
  const scoped = Object.assign(
    vi.fn<typeof fetch>(async (input) => {
      const path = String(input);
      if (path.endsWith('/session-recovery/marker'))
        return Response.json({ marker: saved ? intent : null, acknowledged: false });
      if (path.endsWith('/session-recovery/check'))
        return Response.json({ status: 'alive', attemptId: intent.attemptId });
      if (path.endsWith('/session-recovery/end')) {
        saved = false;
        return Response.json({ status: 'ended', attemptId: intent.attemptId });
      }
      if (path.endsWith('/presentation')) return Response.json(projection);
      if (path.endsWith('/start')) {
        starts++;
        return Response.json({
          id: 'new',
          functionId: f.root.id,
          status: 'completed',
          commits: 0,
          logs: [],
        });
      }
      throw Error('unexpected ' + path);
    }),
    { runtimeIdentity: { id: 'alice', project: 'project' } },
  );
  function Persistent() {
    const guard = useExecutionStartGuard(true);
    return (
      <ExecutionStartGuardContext.Provider value={{ ...guard, fetch: scoped }}>
        <RuntimeApplicationRunner id="project" />
      </ExecutionStartGuardContext.Provider>
    );
  }
  const view = render(<Persistent />);
  await view.findByRole('button', { name: '前のセッションを確認' });
  await waitFor(() => expect(sessionStorage.getItem(key)).toBe(JSON.stringify(intent)));
  await view.findByRole('button', { name: new RegExp(f.root.name) });
  const check = view.getByRole('button', { name: '前のセッションを確認' });
  await waitFor(() => expect((check as HTMLButtonElement).disabled).toBe(false));
  expect(starts).toBe(0);
  fireEvent.click(check);
  fireEvent.click(await view.findByRole('button', { name: '前のセッションを終了' }));
  await waitFor(() =>
    expect(view.queryByRole('button', { name: '前のセッションを確認' })).toBeNull(),
  );
  fireEvent.click(view.getByRole('button', { name: new RegExp(f.root.name) }));
  await waitFor(() => expect(starts).toBe(1));
});

test('a damaged marker remains blocked during a registry error and provides a retry after restart', async () => {
  const f = executionFixture('RecoveryRestartPrompt');
  f.document.menus = [{ id: 'MAIN', name: 'Granted', functions: [f.root.id] }];
  const projection = runtimePresentation(
    f.document,
    1,
    { role: 'runtime', menuGrant: 'MAIN' },
    { skipped: false, requested: [], prepared: [], diagnostics: [] },
  );
  const intent = {
    attemptId: crypto.randomUUID(),
    lifetime: 'A'.repeat(22),
    requestId: crypto.randomUUID(),
    functionId: f.root.id,
    instance: crypto.randomUUID(),
    processId: 1,
    startedAt: Date.now(),
  };
  const key = 'xtea-detached-start:project:alice';
  sessionStorage.setItem(key, 'damaged');
  let repaired = false;
  const scoped = Object.assign(
    vi.fn<typeof fetch>(async (input) => {
      const path = String(input);
      if (path.endsWith('/session-recovery/marker'))
        return repaired
          ? Response.json({ marker: intent, acknowledged: false })
          : Response.json({}, { status: 503 });
      if (path.endsWith('/session-recovery/check'))
        return Response.json({ status: 'alive', attemptId: intent.attemptId });
      return Response.json(projection);
    }),
    { runtimeIdentity: { id: 'alice', project: 'project' } },
  );
  function Persistent() {
    const guard = useExecutionStartGuard(true);
    return (
      <ExecutionStartGuardContext.Provider value={{ ...guard, fetch: scoped }}>
        <RuntimeApplicationRunner id="project" />
      </ExecutionStartGuardContext.Provider>
    );
  }
  const view = render(<Persistent />);
  await view.findByText(/管理者がサーバーを再起動/);
  expect(sessionStorage.getItem(key)).toBe('damaged');
  const check = view.getByRole('button', { name: '前のセッションを確認' }) as HTMLButtonElement;
  await waitFor(() => expect(check.disabled).toBe(false));
  repaired = true;
  fireEvent.click(check);
  await view.findByText('前のセッションが実行中です。終了すると、その未保存の処理は破棄されます。');
  expect(JSON.parse(sessionStorage.getItem(key)!).attemptId).toBe(intent.attemptId);
});

test('an End click for an older attempt never ends a newly observed registry row', async () => {
  const f = executionFixture('RecoveryChangedAttempt');
  f.document.menus = [{ id: 'MAIN', name: 'Granted', functions: [f.root.id] }];
  const projection = runtimePresentation(
    f.document,
    1,
    { role: 'runtime', menuGrant: 'MAIN' },
    { skipped: false, requested: [], prepared: [], diagnostics: [] },
  );
  const first = {
    attemptId: crypto.randomUUID(),
    lifetime: 'A'.repeat(22),
    requestId: crypto.randomUUID(),
    functionId: f.root.id,
    instance: crypto.randomUUID(),
    processId: 1,
    startedAt: Date.now(),
  };
  const newer = { ...first, attemptId: crypto.randomUUID() };
  let current = first,
    ends = 0;
  const scoped = Object.assign(
    vi.fn<typeof fetch>(async (input) => {
      const path = String(input);
      if (path.endsWith('/session-recovery/marker'))
        return Response.json({ marker: current, acknowledged: false });
      if (path.endsWith('/session-recovery/check'))
        return Response.json({ status: 'alive', attemptId: current.attemptId });
      if (path.endsWith('/session-recovery/end')) {
        ends++;
        return Response.json({ status: 'ended', attemptId: current.attemptId });
      }
      return Response.json(projection);
    }),
    { runtimeIdentity: { id: 'alice', project: 'project' } },
  );
  function Persistent() {
    const guard = useExecutionStartGuard(true);
    return (
      <ExecutionStartGuardContext.Provider value={{ ...guard, fetch: scoped }}>
        <RuntimeApplicationRunner id="project" />
      </ExecutionStartGuardContext.Provider>
    );
  }
  const view = render(<Persistent />);
  await view.findByRole('button', { name: new RegExp(f.root.name) });
  fireEvent.click(view.getByRole('button', { name: '前のセッションを確認' }));
  const end = await view.findByRole('button', { name: '前のセッションを終了' });
  current = newer;
  fireEvent.click(end);
  await view.findByText('前の処理が変わりました。「前のセッションを確認」を押してください。');
  expect(ends).toBe(0);
  expect(JSON.parse(sessionStorage.getItem('xtea-detached-start:project:alice')!).attemptId).toBe(
    newer.attemptId,
  );
});

test('an intact empty registry clears a stale marker and displays a one-time nonblocking warning', async () => {
  const f = executionFixture('RecoveryEmpty');
  f.document.menus = [{ id: 'MAIN', name: 'Granted', functions: [f.root.id] }];
  const projection = runtimePresentation(
    f.document,
    1,
    { role: 'runtime', menuGrant: 'MAIN' },
    { skipped: false, requested: [], prepared: [], diagnostics: [] },
  );
  const key = 'xtea-detached-start:project:alice';
  sessionStorage.setItem(key, 'damaged or from a different root');
  const scoped = Object.assign(
    vi.fn<typeof fetch>(async (input) =>
      String(input).endsWith('/session-recovery/marker')
        ? Response.json({ marker: null, acknowledged: false })
        : Response.json(projection),
    ),
    { runtimeIdentity: { id: 'alice', project: 'project' } },
  );
  function Persistent() {
    const guard = useExecutionStartGuard(true);
    return (
      <ExecutionStartGuardContext.Provider value={{ ...guard, fetch: scoped }}>
        <RuntimeApplicationRunner id="project" />
      </ExecutionStartGuardContext.Provider>
    );
  }
  const view = render(<Persistent />);
  const warning = '前の子処理の結果は不明です。保存済みデータを確認してから実行してください。';
  await view.findByText(warning);
  expect(sessionStorage.getItem(key)).toBeNull();
  expect(
    ((await view.findByRole('button', { name: new RegExp(f.root.name) })) as HTMLButtonElement)
      .disabled,
  ).toBe(false);
  view.unmount();
  const fresh = render(<Persistent />);
  await fresh.findByRole('button', { name: new RegExp(f.root.name) });
  expect(fresh.queryByText(warning)).toBeNull();
});

test.each(['new intent', 'registry error'] as const)(
  'retrying presentation hides an old empty-registry notice during %s',
  async (outcome) => {
    const f = executionFixture('RecoveryEmptyThenIntent');
    f.document.menus = [{ id: 'MAIN', name: 'Granted', functions: [f.root.id] }];
    const projection = runtimePresentation(
      f.document,
      1,
      { role: 'runtime', menuGrant: 'MAIN' },
      { skipped: false, requested: [], prepared: [], diagnostics: [] },
    );
    const intent = {
      attemptId: crypto.randomUUID(),
      lifetime: 'A'.repeat(22),
      requestId: crypto.randomUUID(),
      functionId: f.root.id,
      instance: crypto.randomUUID(),
      processId: 1,
      startedAt: Date.now(),
    };
    const key = 'xtea-detached-start:project:alice';
    sessionStorage.setItem(key, 'old marker');
    let marker: typeof intent | null = null,
      presentations = 0;
    let releaseMarker!: (response: Response) => void;
    const scoped = Object.assign(
      vi.fn<typeof fetch>(async (input) => {
        const path = String(input);
        if (path.endsWith('/session-recovery/marker'))
          return marker
            ? new Promise<Response>((resolve) => (releaseMarker = resolve))
            : Response.json({ marker: null, acknowledged: false });
        if (path.endsWith('/presentation'))
          return ++presentations === 1
            ? Response.json({ error: 'presentation failed' }, { status: 409 })
            : Response.json(projection);
        throw Error('unexpected ' + path);
      }),
      { runtimeIdentity: { id: 'alice', project: 'project' } },
    );
    let barrier: ReturnType<typeof useExecutionStartGuard>['retirement'];
    function Persistent() {
      const guard = useExecutionStartGuard(true);
      barrier = guard.retirement;
      return (
        <ExecutionStartGuardContext.Provider value={{ ...guard, fetch: scoped }}>
          <RuntimeApplicationRunner id="project" />
        </ExecutionStartGuardContext.Provider>
      );
    }
    const view = render(<Persistent />);
    const warning = '前の子処理の結果は不明です。保存済みデータを確認してから実行してください。';
    await view.findByText('presentation failed');
    expect(view.getByText(warning)).toBeTruthy();
    expect(sessionStorage.getItem(key)).toBeNull();
    marker = intent; // Another tab created an unresolved row.
    fireEvent.click(view.getByRole('button', { name: '起動を再試行' }));
    await waitFor(() => expect(releaseMarker).toBeTypeOf('function'));
    expect(view.queryByText(warning)).toBeNull();
    await act(async () =>
      releaseMarker(
        outcome === 'new intent'
          ? Response.json({ marker: intent, acknowledged: false })
          : Response.json({}, { status: 503 }),
      ),
    );
    if (outcome === 'new intent') {
      await view.findByRole('button', { name: '前のセッションを確認' });
      await view.findByRole('button', { name: new RegExp(f.root.name) });
      expect(sessionStorage.getItem(key)).toBe(JSON.stringify(intent));
      await expect(barrier!.wait()).rejects.toThrow('前のセッションを確認して終了してください');
    } else {
      await view.findByText(/管理者がサーバーを再起動/);
      expect(sessionStorage.getItem(key)).toBeNull();
    }
    expect(view.queryByText(warning)).toBeNull();
  },
);

test.each([true, false])(
  'acknowledgement re-sync preserves unrelated notices while hiding the empty-registry notice (stale=%s)',
  async (stale) => {
    const f = executionFixture('RecoveryEmptyThenAck');
    f.document.menus = [{ id: 'MAIN', name: 'Granted', functions: [f.root.id] }];
    const projection = runtimePresentation(
      f.document,
      1,
      { role: 'runtime', menuGrant: 'MAIN' },
      { skipped: false, requested: [], prepared: [], diagnostics: [] },
    );
    const intent = {
      attemptId: crypto.randomUUID(),
      lifetime: 'A'.repeat(22),
      requestId: crypto.randomUUID(),
      functionId: f.root.id,
      instance: crypto.randomUUID(),
      processId: 1,
      startedAt: Date.now(),
    };
    if (stale) sessionStorage.setItem('xtea-detached-start:project:alice', 'old marker');
    let marker: typeof intent | null = null,
      acknowledgements = 0;
    vi.mocked(lostRuntime).mockResolvedValueOnce(true);
    const scoped = Object.assign(
      vi.fn<typeof fetch>(async (input) => {
        const path = String(input);
        if (path.endsWith('/session-recovery/marker'))
          return Response.json({ marker, acknowledged: false });
        if (path.endsWith('/session-recovery/acknowledge')) acknowledgements++;
        if (path.endsWith('/presentation')) return Response.json(projection);
        throw Error('unexpected ' + path);
      }),
      { runtimeIdentity: { id: 'alice', project: 'project' } },
    );
    function Persistent() {
      const guard = useExecutionStartGuard(true);
      return (
        <ExecutionStartGuardContext.Provider value={{ ...guard, fetch: scoped }}>
          <RuntimeApplicationRunner id="project" />
        </ExecutionStartGuardContext.Provider>
      );
    }
    const view = render(<Persistent />);
    const warning = stale
      ? '前の子処理の結果は不明です。保存済みデータを確認してから実行してください。'
      : '前の処理を復元できません。保存済みデータを確認してから再実行してください。';
    await view.findByText(warning);
    const acknowledge = await view.findByRole('button', {
      name: '保存状況を確認して新規実行を許可',
    });
    marker = intent;
    fireEvent.click(acknowledge);
    await view.findByRole('button', { name: '前のセッションを確認' });
    await view.findByText(/前の処理が変わりました/);
    if (stale) expect(view.queryByText(warning)).toBeNull();
    else expect(view.getByText(warning)).toBeTruthy();
    expect(acknowledgements).toBe(0);
  },
);

test('a lost end reply retains the empty-registry warning through the required presentation retry', async () => {
  const f = executionFixture('RecoveryLostEndNotice');
  f.document.menus = [{ id: 'MAIN', name: 'Granted', functions: [f.root.id] }];
  const intent = {
    attemptId: crypto.randomUUID(),
    lifetime: 'A'.repeat(22),
    requestId: crypto.randomUUID(),
    functionId: f.root.id,
    instance: crypto.randomUUID(),
    processId: 1,
    startedAt: Date.now(),
  };
  let marker: typeof intent | null = intent;
  sessionStorage.setItem('xtea-detached-start:project:alice', JSON.stringify(intent));
  const scoped = Object.assign(
    vi.fn<typeof fetch>(async (input) => {
      const path = String(input);
      if (path.endsWith('/session-recovery/marker'))
        return Response.json({ marker, acknowledged: false });
      if (path.endsWith('/session-recovery/check'))
        return Response.json({ status: 'alive', attemptId: intent.attemptId });
      if (path.endsWith('/session-recovery/end')) {
        marker = null;
        throw Error('lost end reply');
      }
      if (path.endsWith('/presentation'))
        return Response.json({ error: 'presentation failed' }, { status: 409 });
      throw Error('unexpected ' + path);
    }),
    { runtimeIdentity: { id: 'alice', project: 'project' } },
  );
  function Persistent() {
    const guard = useExecutionStartGuard(true);
    return (
      <ExecutionStartGuardContext.Provider value={{ ...guard, fetch: scoped }}>
        <RuntimeApplicationRunner id="project" />
      </ExecutionStartGuardContext.Provider>
    );
  }
  const view = render(<Persistent />);
  await view.findByText('presentation failed');
  const check = view.getByRole('button', { name: '前のセッションを確認' });
  await waitFor(() => expect((check as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(check);
  fireEvent.click(await view.findByRole('button', { name: '前のセッションを終了' }));
  await view.findByText('lost end reply');
  fireEvent.click(check);
  await waitFor(() =>
    expect(view.queryByRole('button', { name: '前のセッションを確認' })).toBeNull(),
  );
  await view.findByText(
    '前の子処理の結果は不明です。保存済みデータを確認してから実行してください。',
  );
  expect(sessionStorage.getItem('xtea-detached-start:project:alice')).toBeNull();
});

test('StrictMode discards a superseded empty-registry reply before clearing a stale marker', async () => {
  const f = executionFixture('RecoveryStrictMarker');
  f.document.menus = [{ id: 'MAIN', name: 'Granted', functions: [f.root.id] }];
  const projection = runtimePresentation(
    f.document,
    1,
    { role: 'runtime', menuGrant: 'MAIN' },
    { skipped: false, requested: [], prepared: [], diagnostics: [] },
  );
  const key = 'xtea-detached-start:project:alice';
  sessionStorage.setItem(key, 'stale');
  const pending: ((response: Response) => void)[] = [];
  const scoped = Object.assign(
    vi.fn<typeof fetch>(async (input) => {
      if (String(input).endsWith('/session-recovery/marker'))
        return new Promise<Response>((resolve) => pending.push(resolve));
      return Response.json(projection);
    }),
    { runtimeIdentity: { id: 'alice', project: 'project' } },
  );
  function Persistent() {
    const guard = useExecutionStartGuard(true);
    return (
      <ExecutionStartGuardContext.Provider value={{ ...guard, fetch: scoped }}>
        <RuntimeApplicationRunner id="project" />
      </ExecutionStartGuardContext.Provider>
    );
  }
  const view = render(
    <StrictMode>
      <Persistent />
    </StrictMode>,
  );
  await waitFor(() => expect(pending.length).toBe(2));
  await act(async () => pending[0]!(Response.json({ marker: null, acknowledged: false })));
  expect(sessionStorage.getItem(key)).toBe('stale');
  await act(async () => pending[1]!(Response.json({ marker: null, acknowledged: false })));
  await view.findByText(
    '前の子処理の結果は不明です。保存済みデータを確認してから実行してください。',
  );
  expect(sessionStorage.getItem(key)).toBeNull();
  expect(
    ((await view.findByRole('button', { name: new RegExp(f.root.name) })) as HTMLButtonElement)
      .disabled,
  ).toBe(false);
});

test('runtime recovery remains available when a live predecessor blocks presentation loading', async () => {
  const f = executionFixture('RecoveryWithoutPresentation');
  f.document.menus = [{ id: 'MAIN', name: 'Granted', functions: [f.root.id] }];
  const projection = runtimePresentation(
    f.document,
    1,
    { role: 'runtime', menuGrant: 'MAIN' },
    { skipped: false, requested: [], prepared: [], diagnostics: [] },
  );
  const intent = {
    attemptId: crypto.randomUUID(),
    lifetime: 'A'.repeat(22),
    requestId: crypto.randomUUID(),
    functionId: f.root.id,
    instance: crypto.randomUUID(),
    processId: 1,
    startedAt: Date.now(),
  };
  sessionStorage.setItem('xtea-detached-start:project', JSON.stringify(intent));
  let ended = false;
  fetcher.mockImplementation(async (input) => {
    const path = String(input);
    if (path.endsWith('/presentation'))
      return ended
        ? Response.json(projection)
        : Response.json({ error: 'old run active' }, { status: 409 });
    if (path.endsWith('/session-recovery/check'))
      return Response.json({ status: 'alive', ...intent });
    if (path.endsWith('/session-recovery/end')) {
      ended = true;
      return Response.json({
        status: 'ended',
        attemptId: intent.attemptId,
      });
    }
    throw Error('unexpected ' + path);
  });
  const view = render(<RuntimeApplicationRunner id="project" />);
  await view.findByText('old run active');
  fireEvent.click(view.getByRole('button', { name: '前のセッションを確認' }));
  fireEvent.click(await view.findByRole('button', { name: '前のセッションを終了' }));
  await view.findByRole('button', { name: new RegExp(f.root.name) });
  expect(sessionStorage.getItem('xtea-detached-start:project')).toBeNull();
});

test('runtime menu switching waits for the departing live run to be disposed', async () => {
  const f = executionFixture('RuntimeSwitch');
  const other = { ...structuredClone(f.root), id: 'second', name: 'Second function' };
  f.document.functions.push(other);
  f.document.menus = [{ id: 'MAIN', name: 'Granted', functions: [f.root.id, other.id] }];
  const projection = runtimePresentation(
    f.document,
    1,
    { role: 'runtime', menuGrant: 'MAIN' },
    { skipped: false, requested: [], prepared: [], diagnostics: [] },
  );
  const run = {
    id: '11111111-1111-4111-8111-111111111111',
    functionId: f.root.id,
    status: 'waiting',
    commits: 0,
    logs: [],
    pending: {
      stepId: '22222222-2222-4222-8222-222222222222',
      dialog: { kind: 'input', title: 'Waiting', message: '', options: [], fields: [] },
    },
  };
  let confirm!: (response: Response) => void;
  const order: string[] = [];
  fetcher.mockImplementation(async (input, init) => {
    const path = String(input);
    if (path.endsWith('/presentation')) return Response.json(projection);
    if (path.endsWith(`/${f.root.id}/start`)) {
      order.push('first start');
      return Response.json(run);
    }
    if (init?.method === 'DELETE') {
      order.push('dispose');
      return new Promise<Response>((resolve) => (confirm = resolve));
    }
    if (path.endsWith('/second/start')) {
      order.push('second start');
      return Response.json({
        ...run,
        id: 'next',
        functionId: other.id,
        status: 'completed',
        pending: undefined,
      });
    }
    throw Error('unexpected ' + path);
  });
  const view = render(<RuntimeApplicationRunner id="project" />);
  fireEvent.click(await view.findByRole('button', { name: new RegExp(f.root.name) }));
  fireEvent.click(await view.findByRole('button', { name: '処理を終了して機能を選択' }));
  fireEvent.click(view.getByRole('button', { name: /Second function/ }));
  await waitFor(() => expect(order).toEqual(['first start', 'dispose']));
  await act(async () => confirm(Response.json({ id: run.id, status: 'cancelled' })));
  await waitFor(() => expect(order).toEqual(['first start', 'dispose', 'second start']));
});

test('runtime XF200 picker does not install a stale response after another function is selected', async () => {
  const f = executionFixture('RuntimeRecordPickerRace');
  const edit = f.document.functions.find((fn) => fn.type === 'XF200')!;
  f.document.menus = [{ id: 'MAIN', name: 'Granted', functions: [edit.id, f.root.id] }];
  const projection = runtimePresentation(
    f.document,
    1,
    { role: 'runtime', menuGrant: 'MAIN' },
    { skipped: false, requested: [], prepared: [], diagnostics: [] },
  );
  let release!: (response: Response) => void;
  let pickerSignal: AbortSignal | undefined;
  let starts = 0;
  fetcher.mockImplementation(async (input, init) => {
    const path = input instanceof Request ? input.url : String(input);
    if (path.endsWith('/presentation')) return Response.json(projection);
    if (path.includes('/picker')) {
      pickerSignal = init?.signal ?? undefined;
      return new Promise<Response>((resolve) => {
        release = resolve;
      });
    }
    if (path.endsWith('/start')) {
      starts++;
      return Response.json({
        id: '11111111-1111-4111-8111-111111111111',
        functionId: f.root.id,
        status: 'completed',
        commits: 0,
        logs: [],
        result: {},
      });
    }
    throw Error('unexpected request ' + path);
  });
  const view = render(<RuntimeApplicationRunner id="project" />);
  fireEvent.click(await view.findByRole('button', { name: new RegExp(edit.name) }));
  await waitFor(() => expect(release).toBeTypeOf('function'));
  expect((view.getByRole('combobox', { name: '実行メニュー' }) as HTMLSelectElement).disabled).toBe(
    false,
  );
  fireEvent.click(view.getByRole('button', { name: new RegExp(f.root.name) }));
  await waitFor(() => expect(starts).toBe(1));
  expect(pickerSignal?.aborted).toBe(true);
  await act(async () =>
    release(
      Response.json({
        records: [
          { key: { ID: '7' }, revision: 'r', values: { [f.table.id + '.NOTE']: 'stale row' } },
        ],
        total: 1,
        offset: 0,
        limit: 50,
      }),
    ),
  );
  expect(view.queryByText('stale row')).toBeNull();
  expect(view.queryByRole('button', { name: '新規登録' })).toBeNull();
});

test.each(['XF200', 'XF300'] as const)(
  'runtime %s picker stops its request while the shell has an uncertain start',
  async (type) => {
    const definition = headerDetailFixture('RuntimePickerGuard');
    const document = definition.documents[0]!;
    const fn = document.functions.find((item) => item.type === type)!;
    document.menus = [{ id: 'MAIN', name: 'Granted', functions: [fn.id] }];
    const projection = runtimePresentation(
      document,
      1,
      { role: 'runtime', menuGrant: 'MAIN' },
      { skipped: false, requested: [], prepared: [], diagnostics: [] },
    );
    let signal: AbortSignal | undefined;
    let release!: (response: Response) => void;
    let picks = 0,
      starts = 0;
    fetcher.mockImplementation(async (input, init) => {
      const path = input instanceof Request ? input.url : String(input);
      if (path.endsWith('/presentation')) return Response.json(projection);
      if (path.includes('/picker')) {
        picks++;
        if (picks === 1) {
          signal = init?.signal ?? undefined;
          return new Promise<Response>((resolve) => {
            release = resolve;
          });
        }
        return Response.json({ records: [], total: 0, offset: 0, limit: 50 });
      }
      if (path.endsWith('/start')) starts++;
      throw Error('unexpected request ' + path);
    });
    const owner = {};
    function Harness() {
      const guard = useExecutionStartGuard();
      return (
        <ExecutionStartGuardContext.Provider value={guard}>
          <button
            onClick={() => {
              guard.begin(owner);
              guard.uncertain(owner);
            }}
          >
            reserve
          </button>
          <button onClick={() => guard.acknowledge(owner)}>acknowledge</button>
          <RuntimeApplicationRunner id="project" />
        </ExecutionStartGuardContext.Provider>
      );
    }
    const view = render(<Harness />);
    fireEvent.click(await view.findByRole('button', { name: new RegExp(fn.name) }));
    await waitFor(() => expect(picks).toBe(1));
    fireEvent.click(view.getByRole('button', { name: 'reserve' }));
    expect(signal?.aborted).toBe(true);
    expect(view.queryByLabelText(type === 'XF200' ? 'レコードを検索' : '見出しを検索')).toBeNull();
    await act(async () =>
      release(
        Response.json({
          records: [{ key: { ID: '7' }, revision: 'r', values: { ID: 'stale' } }],
          total: 1,
          offset: 0,
          limit: 50,
        }),
      ),
    );
    expect(view.queryByText('stale')).toBeNull();
    expect(picks).toBe(1);
    expect(starts).toBe(0);
    fireEvent.click(view.getByRole('button', { name: 'acknowledge' }));
    await waitFor(() => expect(picks).toBe(2));
    expect(starts).toBe(0);
  },
);

test.each(['XF200', 'XF300'] as const)(
  'runtime %s root launch failure remains visible after returning to its picker',
  async (type) => {
    const definition = headerDetailFixture('RuntimePickerFailure');
    const document = definition.documents[0]!;
    const fn = document.functions.find((item) => item.type === type)!;
    document.menus = [{ id: 'MAIN', name: 'Granted', functions: [fn.id] }];
    const projection = runtimePresentation(
      document,
      1,
      { role: 'runtime', menuGrant: 'MAIN' },
      { skipped: false, requested: [], prepared: [], diagnostics: [] },
    );
    fetcher.mockImplementation(async (input) => {
      const path = input instanceof Request ? input.url : String(input);
      if (path.endsWith('/presentation')) return Response.json(projection);
      if (path.includes('/picker') || path.includes('/records'))
        return Response.json({ records: [], total: 0, offset: 0, limit: 50 });
      if (path.endsWith('/start'))
        return Response.json({
          id: '11111111-1111-4111-8111-111111111111',
          functionId: fn.id,
          status: 'failed',
          commits: 0,
          logs: [],
          error: 'projected failure',
        });
      throw Error('unexpected request ' + path);
    });
    const view = render(<RuntimeApplicationRunner id="project" />);
    fireEvent.click(await view.findByRole('button', { name: new RegExp(fn.name) }));
    if (type === 'XF200') fireEvent.click(view.getByRole('button', { name: '新規登録' }));
    else {
      fireEvent.change(view.getByLabelText('見出しキー TENANT'), { target: { value: '2026' } });
      fireEvent.change(view.getByLabelText('見出しキー CODE'), { target: { value: 'A' } });
      fireEvent.click(view.getByRole('button', { name: '見出しを開く' }));
    }
    expect((await view.findByRole('alert')).textContent).toContain('projected failure');
    await view.findByRole('button', { name: type === 'XF200' ? '新規登録' : '見出しを開く' });
    expect(
      (view.getByRole('combobox', { name: '実行メニュー' }) as HTMLSelectElement).disabled,
    ).toBe(false);
  },
);

test('runtime XF300 picker holds an uncertain start until acknowledgement without replay', async () => {
  const definition = headerDetailFixture('RuntimeHeaderLost');
  const document = definition.documents[0]!;
  const header = document.functions[1]!;
  document.menus = [{ id: 'MAIN', name: 'Granted', functions: [header.id] }];
  const projection = runtimePresentation(
    document,
    1,
    { role: 'runtime', menuGrant: 'MAIN' },
    { skipped: false, requested: [], prepared: [], diagnostics: [] },
  );
  let lose!: (error: Error) => void;
  let starts = 0;
  const bodies: unknown[] = [];
  fetcher.mockImplementation(async (input, init) => {
    const path = input instanceof Request ? input.url : String(input);
    if (path.endsWith('/presentation')) return Response.json(projection);
    if (path.includes('/picker'))
      return Response.json({ records: [], total: 0, offset: 0, limit: 50 });
    if (path.endsWith('/start')) {
      bodies.push(JSON.parse(String(init?.body)));
      if (++starts === 1)
        return new Promise<Response>((_resolve, reject) => {
          lose = reject;
        });
      return Response.json({
        id: '11111111-1111-4111-8111-111111111111',
        functionId: header.id,
        status: 'completed',
        commits: 0,
        logs: [],
        result: {},
      });
    }
    throw Error('unexpected request ' + path);
  });
  const view = render(
    <StrictMode>
      <RuntimeApplicationRunner id="project" />
    </StrictMode>,
  );
  fireEvent.click(await view.findByRole('button', { name: new RegExp(header.name) }));
  fireEvent.change(view.getByLabelText('見出しキー TENANT'), { target: { value: '2026' } });
  fireEvent.change(view.getByLabelText('見出しキー CODE'), { target: { value: 'A' } });
  fireEvent.click(view.getByRole('button', { name: '見出しを開く' }));
  await waitFor(() => expect(starts).toBe(1));
  expect(bodies[0]).toMatchObject({ parameters: { TENANT: '2026', CODE: 'A' } });
  const menu = view.getByRole('combobox', { name: '実行メニュー' }) as HTMLSelectElement;
  const close = view.getByRole('button', { name: 'セッションを終了' }) as HTMLButtonElement;
  expect(menu.disabled).toBe(true);
  expect(close.disabled).toBe(true);
  await act(async () => lose(Error('response lost')));
  const acknowledge = await view.findByRole('button', { name: '保存状況を確認して新規実行を許可' });
  expect(menu.disabled).toBe(true);
  expect(close.disabled).toBe(true);
  fireEvent.click(acknowledge);
  expect(starts).toBe(1);
  fireEvent.click(view.getByRole('button', { name: '処理を開始' }));
  await waitFor(() => expect(starts).toBe(2));
  await view.findByRole('button', { name: '見出しを開く' });
  await waitFor(() => expect(menu.disabled).toBe(false));
  expect(close.disabled).toBe(false);
  expect(fetcher.mock.calls.every(([input]) => !String(input).includes('/application'))).toBe(true);
});

test('runtime reload keeps an uncertain prior start blocked until acknowledgement', async () => {
  const f = executionFixture('RuntimeReloadGuard');
  f.document.menus = [{ id: 'MAIN', name: 'Granted', functions: [f.root.id] }];
  const projection = runtimePresentation(
    f.document,
    1,
    { role: 'runtime', menuGrant: 'MAIN' },
    { skipped: false, requested: [], prepared: [], diagnostics: [] },
  );
  vi.mocked(lostRuntime).mockResolvedValueOnce(true);
  fetcher.mockResolvedValue(Response.json(projection));
  const view = render(<RuntimeApplicationRunner id="project" />);
  const acknowledge = await view.findByRole('button', { name: '保存状況を確認して新規実行を許可' });
  const menu = view.getByRole('button', { name: new RegExp(f.root.name) }) as HTMLButtonElement;
  expect(menu.disabled).toBe(true);
  expect(
    (view.getByRole('button', { name: 'セッションを終了' }) as HTMLButtonElement).disabled,
  ).toBe(true);
  fireEvent.click(menu);
  expect(fetcher.mock.calls.every(([path]) => !String(path).endsWith('/start'))).toBe(true);
  fireEvent.click(acknowledge);
  await waitFor(() => expect(menu.disabled).toBe(false));
});

function PersistentRuntime({ id, revision }: { id?: string; revision: number }) {
  const guard = useExecutionStartGuard(true);
  return (
    <ExecutionStartGuardContext.Provider value={guard}>
      {id && <RuntimeApplicationRunner key={`${id}:${revision}`} id={id} />}
    </ExecutionStartGuardContext.Provider>
  );
}

test.each(['project navigation', 'revision remount'] as const)(
  'runtime keeps a shell-owned recovery acknowledgement available across %s',
  async (departure) => {
    const f = executionFixture('RuntimeRecoveryRemount');
    f.document.menus = [{ id: 'MAIN', name: 'Granted', functions: [f.root.id] }];
    let revision = 1;
    let starts = 0;
    vi.mocked(lostRuntime)
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(departure === 'revision remount');
    if (departure === 'project navigation') vi.mocked(lostRuntime).mockResolvedValueOnce(true);
    fetcher.mockImplementation(async (input) => {
      const path = String(input);
      if (path.endsWith('/presentation'))
        return Response.json(
          runtimePresentation(
            f.document,
            revision,
            { role: 'runtime', menuGrant: 'MAIN' },
            { skipped: false, requested: [], prepared: [], diagnostics: [] },
          ),
        );
      if (path.endsWith('/start')) starts++;
      return Response.json({});
    });
    const view = render(<PersistentRuntime id="first" revision={1} />);
    const acknowledgement = { name: '保存状況を確認して新規実行を許可' };
    await view.findByRole('button', acknowledgement);
    const initialMenu = (await view.findByRole('button', {
      name: new RegExp(f.root.name),
    })) as HTMLButtonElement;
    expect(initialMenu.disabled).toBe(true);
    expect(
      (view.getByRole('button', { name: 'セッションを終了' }) as HTMLButtonElement).disabled,
    ).toBe(true);
    if (departure === 'project navigation') {
      view.rerender(<PersistentRuntime revision={1} />);
      view.rerender(<PersistentRuntime id="second" revision={1} />);
      await view.findByRole('button', acknowledgement);
      const otherMenu = (await view.findByRole('button', {
        name: new RegExp(f.root.name),
      })) as HTMLButtonElement;
      expect(otherMenu.disabled).toBe(true);
      view.rerender(<PersistentRuntime id="first" revision={1} />);
    } else {
      revision = 2;
      view.rerender(<PersistentRuntime id="first" revision={2} />);
    }
    const menu = (await view.findByRole('button', {
      name: new RegExp(f.root.name),
    })) as HTMLButtonElement;
    const acknowledge = await view.findByRole('button', acknowledgement);
    const close = view.getByRole('button', { name: 'セッションを終了' }) as HTMLButtonElement;
    expect(menu.disabled).toBe(true);
    expect(close.disabled).toBe(true);
    fireEvent.click(menu);
    expect(starts).toBe(0);
    fireEvent.click(acknowledge);
    await waitFor(() => expect(menu.disabled).toBe(false));
    expect(close.disabled).toBe(false);
    expect(starts).toBe(0);
  },
);

test.each([401, 409])(
  'runtime retains a detached HTTP %s start outcome until shell acknowledgement',
  async (status) => {
    const f = executionFixture('RuntimeDetachedRefusal');
    f.document.menus = [{ id: 'MAIN', name: 'Granted', functions: [f.root.id] }];
    const projection = runtimePresentation(
      f.document,
      1,
      { role: 'runtime', menuGrant: 'MAIN' },
      { skipped: false, requested: [], prepared: [], diagnostics: [] },
    );
    let deliver!: (response: Response) => void;
    let starts = 0;
    fetcher.mockImplementation(async (input) => {
      const path = String(input);
      if (path.endsWith('/presentation')) return Response.json(projection);
      if (path.endsWith('/start')) {
        starts++;
        return new Promise<Response>((resolve) => (deliver = resolve));
      }
      return Response.json({});
    });
    const view = render(<PersistentRuntime id="first" revision={1} />);
    fireEvent.click(await view.findByRole('button', { name: new RegExp(f.root.name) }));
    await waitFor(() => expect(starts).toBe(1));
    view.rerender(<PersistentRuntime id="second" revision={1} />);
    const menu = (await view.findByRole('button', {
      name: new RegExp(f.root.name),
    })) as HTMLButtonElement;
    expect(menu.disabled).toBe(true);
    await act(async () => deliver(Response.json({ error: 'projection failed' }, { status })));
    const acknowledgement = await view.findByRole('button', {
      name: '保存状況を確認して新規実行を許可',
    });
    expect(menu.disabled).toBe(true);
    expect(
      (view.getByRole('button', { name: 'セッションを終了' }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(starts).toBe(1);
    fireEvent.click(acknowledgement);
    await waitFor(() => expect(menu.disabled).toBe(false));
    expect(starts).toBe(1);
  },
);

test('runtime exposes the detached recovery owner when the next project fails to load', async () => {
  const f = executionFixture('RuntimeRecoveryFailedLoad');
  f.document.menus = [{ id: 'MAIN', name: 'Granted', functions: [f.root.id] }];
  vi.mocked(lostRuntime).mockResolvedValueOnce(true);
  let starts = 0;
  fetcher.mockImplementation(async (input) => {
    const path = String(input);
    if (path.includes('/second/') && path.endsWith('/presentation'))
      throw Error('new project unavailable');
    if (path.endsWith('/presentation'))
      return Response.json(
        runtimePresentation(
          f.document,
          1,
          { role: 'runtime', menuGrant: 'MAIN' },
          { skipped: false, requested: [], prepared: [], diagnostics: [] },
        ),
      );
    if (path.endsWith('/start')) starts++;
    return Response.json({});
  });
  const view = render(<PersistentRuntime id="first" revision={1} />);
  await view.findByRole('button', { name: '保存状況を確認して新規実行を許可' });
  view.rerender(<PersistentRuntime id="second" revision={1} />);
  await view.findByText('new project unavailable');
  const acknowledge = await view.findByRole('button', { name: '保存状況を確認して新規実行を許可' });
  fireEvent.click(acknowledge);
  expect(await view.findByRole('button', { name: '起動を再試行' })).toBeTruthy();
  expect(starts).toBe(0);
});

test('StrictMode retains one mounted runtime recovery acknowledgement', async () => {
  const f = executionFixture('RuntimeRecoveryStrict');
  f.document.menus = [{ id: 'MAIN', name: 'Granted', functions: [f.root.id] }];
  vi.mocked(lostRuntime).mockResolvedValueOnce(true).mockResolvedValueOnce(true);
  fetcher.mockImplementation(async () =>
    Response.json(
      runtimePresentation(
        f.document,
        1,
        { role: 'runtime', menuGrant: 'MAIN' },
        { skipped: false, requested: [], prepared: [], diagnostics: [] },
      ),
    ),
  );
  const view = render(
    <StrictMode>
      <PersistentRuntime id="first" revision={1} />
    </StrictMode>,
  );
  await view.findByRole('button', { name: '保存状況を確認して新規実行を許可' });
  await act(async () => {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  });
  expect(view.getAllByRole('button', { name: '保存状況を確認して新規実行を許可' })).toHaveLength(1);
  expect(view.queryByText(/起動の結果を確認できません/)).toBeNull();
  fireEvent.click(view.getByRole('button', { name: '保存状況を確認して新規実行を許可' }));
  await waitFor(() =>
    expect(
      (view.getByRole('button', { name: new RegExp(f.root.name) }) as HTMLButtonElement).disabled,
    ).toBe(false),
  );
});

test('owner reload warns about a prior start without blocking a manual launch', async () => {
  const f = executionFixture('OwnerReloadGuard');
  f.root.attributes.TimerOption = 'configured';
  f.document.menus = [{ id: 'MAIN', name: 'Main', functions: [f.root.id] }];
  vi.mocked(lostRuntime).mockResolvedValueOnce(true);
  fetcher.mockImplementation(async (input) => {
    const path = input instanceof Request ? input.url : String(input);
    if (path.endsWith('/application'))
      return Response.json({ activeRevision: 1, activeDocument: f.document.id });
    if (path.endsWith('/execute'))
      return Response.json({
        document: f.document,
        revision: 1,
        session: { id: 'session', startedAt: '' },
        preload: { skipped: false, requested: [], prepared: [], diagnostics: [] },
      });
    throw Error('unexpected start');
  });
  const view = render(<ApplicationRunner id="project" activeRevision={1} />);
  await view.findByText(/前の処理は終了または期限切れです/);
  const start = view.getByRole('button', { name: '処理を開始' }) as HTMLButtonElement;
  expect(start.disabled).toBe(false);
  expect((view.getByRole('combobox', { name: '実行メニュー' }) as HTMLSelectElement).disabled).toBe(
    false,
  );
  expect(view.queryByRole('button', { name: '保存状況を確認して新規実行を許可' })).toBeNull();
  expect(fetcher.mock.calls.every(([path]) => !String(path).endsWith('/start'))).toBe(true);
});

test('owner shell keeps menu and session close available during an ambiguous restart', async () => {
  const f = executionFixture('OwnerRunnerGuard');
  f.document.menus = [{ id: 'MAIN', name: 'Main', functions: [f.root.id] }];
  let starts = 0;
  let lose!: (error: Error) => void;
  fetcher.mockImplementation(async (input) => {
    const path = input instanceof Request ? input.url : String(input);
    if (path.endsWith('/application'))
      return Response.json({ activeRevision: 1, activeDocument: f.document.id });
    if (path.endsWith('/execute'))
      return Response.json({
        document: f.document,
        revision: 1,
        session: { id: 'session', startedAt: '' },
        preload: { skipped: false, requested: [], prepared: [], diagnostics: [] },
      });
    if (path.endsWith('/start')) {
      if (++starts === 2) return new Promise<Response>((_, reject) => (lose = reject));
      return Response.json({
        id: '11111111-1111-4111-8111-111111111111',
        functionId: f.root.id,
        status: 'completed',
        commits: 1,
        logs: [],
        result: { RETURN_CODE: '00' },
      });
    }
    return Response.json({});
  });
  const edit = vi.fn();
  const view = render(<ApplicationRunner id="project" activeRevision={1} onEdit={edit} />);
  const start = (await view.findByRole('button', { name: '処理を開始' })) as HTMLButtonElement;
  await waitFor(() => expect(start.disabled).toBe(false));
  fireEvent.click(start);
  await waitFor(() => expect(starts).toBe(1));
  await waitFor(() => expect(start.disabled).toBe(false));
  fireEvent.click(start);
  await waitFor(() => expect(starts).toBe(2));
  expect((view.getByRole('combobox', { name: '実行メニュー' }) as HTMLSelectElement).disabled).toBe(
    false,
  );
  expect(
    (view.getByRole('button', { name: 'セッションを終了' }) as HTMLButtonElement).disabled,
  ).toBe(false);
  const editButton = view.getByRole('button', {
    name: '入力を保持して編集へ',
  }) as HTMLButtonElement;
  expect(editButton.disabled).toBe(false);
  await act(async () => lose(Error('owner response lost')));
  await view.findByText('owner response lost');
  await waitFor(() => expect(start.disabled).toBe(false));
  expect(view.queryByRole('button', { name: '保存状況を確認して新規実行を許可' })).toBeNull();
  expect(edit).not.toHaveBeenCalled();
});

test('runtime navigation never adopts a late successful start from the departed project', async () => {
  const first = executionFixture('SharedFunction');
  const second = executionFixture('SharedFunction');
  first.root.name = 'First launcher';
  second.root.name = 'Second launcher';
  first.document.menus = [{ id: 'MAIN', name: 'First menu', functions: [first.root.id] }];
  second.document.menus = [{ id: 'MAIN', name: 'Second menu', functions: [second.root.id] }];
  const prep = { skipped: false, requested: [], prepared: [], diagnostics: [] };
  const projections = {
    first: runtimePresentation(first.document, 1, { role: 'runtime', menuGrant: 'MAIN' }, prep),
    second: runtimePresentation(second.document, 1, { role: 'runtime', menuGrant: 'MAIN' }, prep),
  };
  let deliver!: (response: Response) => void;
  let starts = 0,
    cancels = 0;
  fetcher.mockImplementation(async (input, init) => {
    const path = String(input);
    if (path.endsWith('/presentation'))
      return Response.json(path.includes('/first/') ? projections.first : projections.second);
    if (path.endsWith('/start')) {
      starts++;
      return new Promise<Response>((resolve) => {
        deliver = resolve;
      });
    }
    if (path.includes('/runs/') && init?.method === 'DELETE') {
      cancels++;
      return Response.json({});
    }
    return Response.json({});
  });
  const view = render(<RuntimeApplicationRunner id="first" />);
  fireEvent.click(await view.findByRole('button', { name: new RegExp(first.root.name) }));
  await waitFor(() => expect(starts).toBe(1));
  view.rerender(<RuntimeApplicationRunner id="second" />);
  const secondMenu = (await view.findByRole('button', {
    name: new RegExp(second.root.name),
  })) as HTMLButtonElement;
  expect(secondMenu.disabled).toBe(true);
  deliver(
    Response.json({
      id: '11111111-1111-4111-8111-111111111111',
      functionId: first.root.id,
      status: 'waiting',
      commits: 0,
      logs: [],
      pending: {
        stepId: '22222222-2222-4222-8222-222222222222',
        dialog: { kind: 'input', title: 'Late input', message: '', options: [], fields: [] },
      },
    }),
  );
  await waitFor(() => expect(cancels).toBe(1));
  await waitFor(() => expect(secondMenu.disabled).toBe(false));
  expect(view.queryByRole('button', { name: '保存状況を確認して新規実行を許可' })).toBeNull();
});

test('runtime failed project navigation still exposes the detached-start acknowledgement', async () => {
  const f = executionFixture('RuntimeNavigationFailure');
  f.document.menus = [{ id: 'MAIN', name: 'Granted', functions: [f.root.id] }];
  const projection = runtimePresentation(
    f.document,
    1,
    { role: 'runtime', menuGrant: 'MAIN' },
    { skipped: false, requested: [], prepared: [], diagnostics: [] },
  );
  let lose!: (error: Error) => void;
  fetcher.mockImplementation(async (input) => {
    const path = String(input);
    if (path.includes('/second/') && path.endsWith('/presentation'))
      throw Error('new project unavailable');
    if (path.endsWith('/presentation')) return Response.json(projection);
    if (path.endsWith('/start'))
      return new Promise<Response>((_, reject) => {
        lose = reject;
      });
    return Response.json({});
  });
  const view = render(<RuntimeApplicationRunner id="first" />);
  fireEvent.click(await view.findByRole('button', { name: new RegExp(f.root.name) }));
  await waitFor(() => expect(lose).toBeTypeOf('function'));
  view.rerender(<RuntimeApplicationRunner id="second" />);
  await view.findByText('new project unavailable');
  lose(Error('start response lost'));
  const acknowledgement = await view.findByRole('button', {
    name: '保存状況を確認して新規実行を許可',
  });
  fireEvent.click(acknowledgement);
  expect(await view.findByRole('button', { name: '起動を再試行' })).toBeTruthy();
});

test('runtime session-close reservation blocks concurrent starts until the end is confirmed', async () => {
  const f = executionFixture('RuntimeCloseRace');
  f.document.menus = [{ id: 'MAIN', name: 'Granted', functions: [f.root.id] }];
  const projection = runtimePresentation(
    f.document,
    1,
    { role: 'runtime', menuGrant: 'MAIN' },
    { skipped: false, requested: [], prepared: [], diagnostics: [] },
  );
  let finishSession!: (response: Response) => void;
  let starts = 0;
  fetcher.mockImplementation(async (input, init) => {
    const path = String(input);
    if (path.endsWith('/presentation')) return Response.json(projection);
    if (path.endsWith('/session') && init?.method === 'DELETE')
      return new Promise<Response>((resolve) => {
        finishSession = resolve;
      });
    if (path.endsWith('/start')) {
      starts++;
      return Response.json({
        id: 'new-run',
        functionId: f.root.id,
        status: 'completed',
        commits: 0,
        logs: [],
      });
    }
    return Response.json({});
  });
  const view = render(<RuntimeApplicationRunner id="project" />);
  const menu = (await view.findByRole('button', {
    name: new RegExp(f.root.name),
  })) as HTMLButtonElement;
  fireEvent.click(view.getByRole('button', { name: 'セッションを終了' }));
  await waitFor(() => expect(finishSession).toBeTypeOf('function'));
  expect(menu.disabled).toBe(true);
  fireEvent.click(menu);
  expect(starts).toBe(0);
  await act(async () => finishSession(Response.json({ ended: true })));
  await view.findByText('セッションを終了しました');
  fireEvent.click(view.getByRole('button', { name: 'アプリを開く' }));
  fireEvent.click(await view.findByRole('button', { name: new RegExp(f.root.name) }));
  await waitFor(() => expect(starts).toBe(1));
});

test.each([false, true])(
  'confirmed session end and reopen abort a held host file body without changing authentication; runtime=%s',
  async (runtime) => {
    const project = '11111111-1111-4111-8111-111111111111';
    const file = {
      id: '22222222-2222-4222-8222-222222222222',
      expires: Date.now() + 600000,
      kind: 'file',
      name: 'old.txt',
      size: 5,
    };
    const f = executionFixture('SessionBodyFence');
    const projection = runtimePresentation(
      f.document,
      1,
      { role: 'runtime', menuGrant: 'ALL' },
      { skipped: false, requested: [], prepared: [], diagnostics: [] },
    );
    let release!: () => void;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        release = () => {
          controller.enqueue(new TextEncoder().encode('bytes'));
          controller.close();
        };
      },
    });
    let oldSignal: AbortSignal | undefined;
    let ended = false;
    const response = new Response(body, {
      headers: { 'Content-Disposition': 'attachment; filename="old.txt"' },
    });
    const reading = vi.spyOn(response, 'blob');
    fetcher.mockImplementation(async (input, init) => {
      const path = String(input);
      if (path.endsWith('/download')) {
        oldSignal = init?.signal ?? undefined;
        return response;
      }
      if (path.endsWith('/host-feedback')) return Response.json({ entries: ended ? [] : [file] });
      if (path.endsWith('/session') && init?.method === 'DELETE') {
        ended = true;
        return Response.json({ ended: true });
      }
      if (path.endsWith('/presentation')) return Response.json(projection);
      if (path.endsWith('/execute'))
        return Response.json({
          document: f.document,
          revision: 1,
          session: { id: 'session', startedAt: '' },
          preload: projection.preload,
        });
      if (path.endsWith('/application'))
        return Response.json({ activeRevision: 1, activeDocument: f.document.id });
      return Response.json({});
    });
    const create = vi.fn(() => 'blob:test');
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: create, revokeObjectURL: vi.fn() }));
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const view = render(
      runtime ? (
        <RuntimeApplicationRunner id={project} />
      ) : (
        <ApplicationRunner id={project} activeRevision={1} />
      ),
    );
    await view.findByRole('button', { name: 'セッションを終了' });
    const revision = currentAuthenticationRevision();
    act(() =>
      notifyHostFeedback(
        new Response('', { headers: { 'X-Xtea-Host-Feedback': '1' } }),
        `/api/projects/${project}/execute`,
        revision,
      ),
    );
    fireEvent.click(
      await view.findByRole('button', { name: '外部ファイルをダウンロード: old.txt' }),
    );
    await waitFor(() => expect(reading).toHaveBeenCalledOnce());
    fireEvent.click(view.getByRole('button', { name: 'セッションを終了' }));
    await view.findByRole('heading', { name: 'セッションを終了しました' });
    expect(oldSignal?.aborted).toBe(true);
    fireEvent.click(view.getByRole('button', { name: 'アプリを開く' }));
    await view.findByRole('button', { name: 'セッションを終了' });
    await act(async () => release());
    expect(currentAuthenticationRevision()).toBe(revision);
    expect(view.queryByRole('button', { name: '外部ファイルをダウンロード: old.txt' })).toBeNull();
    expect(create).not.toHaveBeenCalled();
    expect(click).not.toHaveBeenCalled();
  },
);

test.each([
  { runtime: false, depart: false, failure: false },
  { runtime: true, depart: false, failure: false },
  { runtime: false, depart: true, failure: false },
  { runtime: true, depart: true, failure: false },
  { runtime: false, depart: true, failure: true },
  { runtime: true, depart: true, failure: true },
])(
  'session end reserves once and ignores a departed attempt while fresh delivery is held: $runtime / departure=$depart / failure=$failure',
  async ({ runtime, depart, failure }) => {
    const project = '11111111-1111-4111-8111-111111111111';
    const other = '33333333-3333-4333-8333-333333333333';
    const file = {
      id: '22222222-2222-4222-8222-222222222222',
      expires: Date.now() + 600000,
      kind: 'file',
      name: 'new.txt',
      size: 5,
    };
    const f = executionFixture('BoundSessionEnd');
    const projection = runtimePresentation(
      f.document,
      1,
      { role: 'runtime', menuGrant: 'ALL' },
      { skipped: false, requested: [], prepared: [], diagnostics: [] },
    );
    let releaseEnd!: () => void, releaseFile!: () => void;
    const end = new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          releaseEnd = () => {
            controller.enqueue(
              new TextEncoder().encode(
                failure ? '{"error":"late old end failure"}' : '{"ended":true}',
              ),
            );
            controller.close();
          };
        },
      }),
      { status: failure ? 503 : 200 },
    );
    const download = new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          releaseFile = () => {
            controller.enqueue(new TextEncoder().encode('bytes'));
            controller.close();
          };
        },
      }),
      { headers: { 'Content-Disposition': 'attachment; filename="new.txt"' } },
    );
    const endBody = vi.spyOn(end, 'json'),
      fileBody = vi.spyOn(download, 'blob');
    let deletes = 0,
      fileSignal: AbortSignal | undefined;
    fetcher.mockImplementation(async (input, init) => {
      const path = String(input);
      if (path.endsWith('/session') && init?.method === 'DELETE') {
        deletes++;
        return end;
      }
      if (path.endsWith('/download')) {
        fileSignal = init?.signal ?? undefined;
        return download;
      }
      if (path.endsWith('/host-feedback')) return Response.json({ entries: [file] });
      if (path.endsWith('/presentation')) return Response.json(projection);
      if (path.endsWith('/execute'))
        return Response.json({
          document: f.document,
          revision: 1,
          session: { id: crypto.randomUUID(), startedAt: '' },
          preload: projection.preload,
        });
      if (path.endsWith('/application'))
        return Response.json({ activeRevision: 1, activeDocument: f.document.id });
      return Response.json({});
    });
    const create = vi.fn(() => 'blob:test');
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: create, revokeObjectURL: vi.fn() }));
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const screen = (id: string) =>
      runtime ? (
        <RuntimeApplicationRunner id={id} />
      ) : (
        <ApplicationRunner id={id} activeRevision={1} />
      );
    const view = render(screen(project));
    const close = await view.findByRole('button', { name: 'セッションを終了' });
    act(() => {
      fireEvent.click(close);
      fireEvent.click(close);
    });
    await waitFor(() => expect(endBody).toHaveBeenCalledOnce());
    expect(deletes).toBe(1);
    expect((close as HTMLButtonElement).disabled).toBe(true);
    if (depart) {
      // A real route departure invalidates the requesting attempt, even if the
      // user reopens the same project before the old DELETE body arrives.
      view.rerender(screen(other));
      await view.findByRole('button', { name: 'セッションを終了' });
      view.rerender(screen(project));
      await view.findByRole('button', { name: 'セッションを終了' });
    } else {
      await act(async () => releaseEnd());
      await view.findByRole('heading', { name: 'セッションを終了しました' });
      fireEvent.click(view.getByRole('button', { name: 'アプリを開く' }));
      await view.findByRole('button', { name: 'セッションを終了' });
    }
    act(() =>
      notifyHostFeedback(
        new Response('', { headers: { 'X-Xtea-Host-Feedback': '1' } }),
        `/api/projects/${project}/execute`,
        currentAuthenticationRevision(),
      ),
    );
    fireEvent.click(
      await view.findByRole('button', { name: '外部ファイルをダウンロード: new.txt' }),
    );
    await waitFor(() => expect(fileBody).toHaveBeenCalledOnce());
    if (depart) await act(async () => releaseEnd());
    expect(fileSignal?.aborted).toBe(false);
    expect(view.queryByRole('heading', { name: 'セッションを終了しました' })).toBeNull();
    expect(view.queryByText('late old end failure')).toBeNull();
    await act(async () => releaseFile());
    await waitFor(() => expect(click).toHaveBeenCalledOnce());
    expect(create).toHaveBeenCalledOnce();
    expect(deletes).toBe(1);
  },
);

test.each([false, true])(
  'session-close requires an affirmative server end response; runtime=%s',
  async (runtime) => {
    const f = executionFixture('RuntimeCloseUnconfirmed');
    f.document.menus = [{ id: 'MAIN', name: 'Granted', functions: [f.root.id] }];
    const projection = runtimePresentation(
      f.document,
      1,
      { role: 'runtime', menuGrant: 'MAIN' },
      { skipped: false, requested: [], prepared: [], diagnostics: [] },
    );
    fetcher.mockImplementation(async (input) => {
      const path = String(input);
      if (path.endsWith('/presentation')) return Response.json(projection);
      if (path.endsWith('/execute'))
        return Response.json({
          document: f.document,
          revision: 1,
          session: { id: 'session', startedAt: '' },
          preload: projection.preload,
        });
      if (path.endsWith('/application'))
        return Response.json({ activeRevision: 1, activeDocument: f.document.id });
      return Response.json({});
    });
    const view = render(
      runtime ? (
        <RuntimeApplicationRunner id="project" />
      ) : (
        <ApplicationRunner id="project" activeRevision={1} />
      ),
    );
    fireEvent.click(await view.findByRole('button', { name: 'セッションを終了' }));
    await view.findByText('セッションの終了を確認できませんでした。');
    expect(view.queryByText('セッションを終了しました')).toBeNull();
  },
);

test('a completed runtime launcher cannot remount through the menu while restart is pending or uncertain', async () => {
  const f = executionFixture('RealRunnerGuard');
  f.document.menus = [{ id: 'MAIN', name: 'Granted', functions: [f.root.id] }];
  const projection = runtimePresentation(
    f.document,
    1,
    { role: 'runtime', menuGrant: 'MAIN' },
    { skipped: false, requested: [], prepared: [], diagnostics: [] },
  );
  let starts = 0;
  let lose!: (cause: Error) => void;
  fetcher.mockImplementation(async (input, init) => {
    const path = String(input);
    if (path.endsWith('/presentation')) return Response.json(projection);
    if (path.endsWith('/start') && init?.method === 'POST') {
      starts++;
      if (starts === 2)
        return new Promise<Response>((_, reject) => {
          lose = reject;
        });
      if (starts === 3)
        return Response.json({
          id: '22222222-2222-4222-8222-222222222222',
          functionId: f.root.id,
          status: 'running',
          commits: 0,
          logs: [],
        });
      return Response.json({
        id: '11111111-1111-4111-8111-111111111111',
        functionId: f.root.id,
        status: 'completed',
        commits: 1,
        logs: [],
        result: { RETURN_CODE: '00' },
      });
    }
    return Response.json({});
  });
  const view = render(<RuntimeApplicationRunner id="project" />);
  const menu = (await view.findByRole('button', {
    name: new RegExp(f.root.name),
  })) as HTMLButtonElement;
  fireEvent.click(menu);
  const restart = (await view.findByRole('button', { name: '処理を開始' })) as HTMLButtonElement;
  await waitFor(() => expect(restart.disabled).toBe(false));
  expect(starts).toBe(1);
  fireEvent.click(restart);
  await waitFor(() => expect(starts).toBe(2));
  expect(menu.disabled).toBe(true);
  expect(
    (view.getByRole('button', { name: 'セッションを終了' }) as HTMLButtonElement).disabled,
  ).toBe(true);
  fireEvent.click(menu);
  lose(Error('restart response lost'));
  const acknowledge = await view.findByRole('button', { name: '保存状況を確認して新規実行を許可' });
  expect(menu.disabled).toBe(true);
  fireEvent.click(menu);
  expect(starts).toBe(2);
  fireEvent.click(acknowledge);
  await waitFor(() => expect(menu.disabled).toBe(false));
  fireEvent.click(restart);
  await waitFor(() => expect(starts).toBe(3));
  await waitFor(() => expect(menu.disabled).toBe(true));
});

test.each([false, true])(
  'RV-R16-1111A-01 real PDF warnings disclose no URL or host-path data in either output panel or log; runtime=%s',
  async (runtime) => {
    const f = reportGraphicsFixture();
    const secretUrl =
      'https://r16-private-user:r16-private-password@r16-internal-host/photo.png?token=r16-query-secret#r16-fragment-secret';
    const hostPath = 'C:\\r16-private-directory\\r16-private-image.png';
    f.table.fields.find((field) => field.id === 'PHOTO')!.size = 1024;
    f.root.scripts[0]!.text = f.root.scripts[0]!.text.replace(
      "row.setValueOf('PHOTO','mark.png')",
      "row.setValueOf('PHOTO'," + JSON.stringify(secretUrl) + ')',
    );
    f.report.phrases = [f.report.phrases![4]!];
    // Codec/retained-image bytes are covered in the Node renderer matrix.
    // This jsdom consumer case exercises only refused images and publication.
    f.report.phrases[0]!.attributes.Value =
      f.report.phrases[0]!.attributes.Value!.replace('&Image(mark.png;4;-3;40;20)', '') +
      '&Image(' +
      hostPath +
      ')';
    f.document.menus = [{ id: 'MAIN', name: 'Granted', functions: [f.root.id] }];
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'r16-safe-warning-ui-')));
    const id = store.create({ name: 'Safe image diagnostics' }).id;
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    const state = await store.startExecution(
      id,
      f.root.id,
      { requestId: crypto.randomUUID(), definitionRevision: 1, parameters: {} },
      'owner',
    );
    expect(state.status, state.error).toBe('completed');
    expect(state.commits).toBe(1);
    expect(state.result?.RETURN_CODE).toBe('00');
    expect(store.applicationList(id, 'Graphics_List', {}, 'owner').total).toBe(1);
    const output = state.outputs![0]!;
    expect(output.warnings, JSON.stringify(output.warnings)).toHaveLength(2);
    expect(JSON.stringify({ metadata: output, logs: state.logs })).not.toContain('r16-');
    expect(JSON.stringify(state)).not.toContain('r16-');
    expect(output.name).toMatch(/^report-[\da-f-]+\.pdf$/);
    expect(output.name).not.toContain('r16-');
    const pdf = await inspectPdf(store.executionOutput(id, state.id, output.id, 'owner').bytes);
    expect(pdf.text).toContain('Anchor');
    expect(pdf.pdf.getPageCount()).toBe(1);
    const projection = runtimePresentation(
      f.document,
      1,
      { role: 'runtime', menuGrant: 'MAIN' },
      { skipped: false, requested: [], prepared: [], diagnostics: [] },
    );
    fetcher.mockImplementation(async (input) => {
      const path = String(input);
      if (path.endsWith('/presentation')) return Response.json({ ...projection, execution: state });
      if (path.endsWith('/execute'))
        return Response.json({
          document: f.document,
          revision: 1,
          session: { id: 'session', startedAt: '' },
          preload: projection.preload,
          execution: state,
        });
      if (path.endsWith('/application'))
        return Response.json({ activeRevision: 1, activeDocument: f.document.id });
      if (path.endsWith('/start') || path.includes('/runs/' + state.id))
        return Response.json(state);
      return Response.json({});
    });
    const view = render(
      runtime ? (
        <RuntimeApplicationRunner id={id} />
      ) : (
        <ApplicationRunner id={id} activeRevision={1} />
      ),
    );
    if (!runtime) fireEvent.click(await view.findByRole('button', { name: '処理を開始' }));
    const link = await view.findByRole('link', { name: 'PDFをダウンロード' });
    expect(link.getAttribute('href')).toContain(output.id);
    const outputs = view.getByRole('navigation', { name: '出力ファイル' });
    expect(outputs.textContent).toContain('DataSourceImage');
    const log = await view.findByRole('log');
    expect(log.textContent).toContain('安全でないパス');
    expect(outputs.textContent).not.toContain('r16-');
    expect(log.textContent).not.toContain('r16-');
    for (const warning of output.warnings!) {
      expect(outputs.textContent).toContain(warning);
      expect(log.textContent).toContain(warning);
    }
  },
);

test.each([false, true])(
  'RV-R16-1111A-03 both panels distinguish two child report definitions with identical failed positions; runtime=%s',
  async (runtime) => {
    const f = reportWarningOriginFixture();
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'r16-report-origin-ui-')));
    const id = store.create({ name: 'Two reports' }).id;
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    const state = await store.startExecution(
      id,
      f.root.id,
      { requestId: crypto.randomUUID(), definitionRevision: 1, parameters: {} },
      'owner',
    );
    expect(state.status, state.error).toBe('completed');
    expect(state.commits).toBe(2);
    expect(state.result?.RETURN_CODE).toBe('00');
    expect(state.outputs!.map((out) => out.reportFunction)).toEqual(f.origins);
    const projection = runtimePresentation(
      f.document,
      1,
      { role: 'runtime', menuGrant: 'MAIN' },
      { skipped: false, requested: [], prepared: [], diagnostics: [] },
    );
    fetcher.mockImplementation(async (input) => {
      const path = String(input);
      if (path.endsWith('/presentation')) return Response.json({ ...projection, execution: state });
      if (path.endsWith('/execute'))
        return Response.json({
          document: f.document,
          revision: 1,
          session: { id: 'session', startedAt: '' },
          preload: projection.preload,
          execution: state,
        });
      if (path.endsWith('/application'))
        return Response.json({ activeRevision: 1, activeDocument: f.document.id });
      if (path.endsWith('/start') || path.includes('/runs/' + state.id))
        return Response.json(state);
      return Response.json({});
    });
    const view = render(
      runtime ? (
        <RuntimeApplicationRunner id={id} />
      ) : (
        <ApplicationRunner id={id} activeRevision={1} />
      ),
    );
    if (!runtime) fireEvent.click(await view.findByRole('button', { name: '処理を開始' }));
    const nav = await view.findByRole('navigation', { name: '出力ファイル' });
    const log = await view.findByRole('log');
    for (const [index, origin] of f.origins.entries()) {
      const group = view.getByRole('group', { name: origin.name + ' (' + origin.id + ')' });
      expect(nav.contains(group)).toBe(true);
      expect(group.textContent).toContain(origin.name);
      expect(group.textContent).toContain(origin.id);
      expect(group.textContent).not.toContain(f.origins[1 - index]!.id);
      const link = view.getByRole('link', { name: 'PDFをダウンロード (' + (index + 1) + ')' });
      expect(group.contains(link)).toBe(true);
      expect(link.getAttribute('href')).toContain(state.outputs![index]!.id);
      expect(state.outputs![index]!.name).toMatch(/^report-[\da-f-]+\.pdf$/);
      expect(state.outputs![index]!.name).not.toContain('r16-');
      expect(group.textContent).not.toContain('r16-');
      expect(group.querySelector('[role=status]')!.textContent).toContain(
        '句 1 / DataSourceImage 1 — ',
      );
      expect(log.textContent).toContain(state.outputs![index]!.warnings![0]!);
      const pdf = await inspectPdf(
        store.executionOutput(id, state.id, state.outputs![index]!.id, 'owner').bytes,
      );
      expect(pdf.text).toContain(index ? 'Second output' : 'First output');
    }
    expect(nav.textContent).not.toContain('r16-');
    expect(log.textContent).not.toContain('r16-');
    expect(JSON.stringify({ outputs: state.outputs, logs: state.logs })).not.toContain('r16-');
    expect(JSON.stringify(state)).not.toContain('r16-');
  },
);

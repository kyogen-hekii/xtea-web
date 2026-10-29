// @vitest-environment jsdom
import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { executionFixture } from '../../../tests/fixtures/execution';
import { runtimePresentation } from '../../server/src/runtime-presentation';
import { RuntimeApplicationRunner } from './RuntimeApplicationRunner';
import { ApplicationRunner } from './ApplicationRunner';
import { lostRuntime, runtimeFetch } from './runtime-fetch';
import { ExecutionStartGuardContext, useExecutionStartGuard } from './ExecutionReturnContext';

vi.mock('./runtime-fetch', () => ({
  runtimeFetch: vi.fn(),
  lostRuntime: vi.fn().mockResolvedValue(false),
}));
const fetcher = vi.mocked(runtimeFetch);
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.mocked(lostRuntime).mockReset().mockResolvedValue(false);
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
  expect(menu.disabled).toBe(false);
});

function PersistentRuntime({ id, revision }: { id?: string; revision: number }) {
  const guard = useExecutionStartGuard();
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
  expect(
    (view.getByRole('button', { name: new RegExp(f.root.name) }) as HTMLButtonElement).disabled,
  ).toBe(false);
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

test('runtime session-close race leaves a visible acknowledgement for an orphaned start', async () => {
  const f = executionFixture('RuntimeCloseRace');
  f.document.menus = [{ id: 'MAIN', name: 'Granted', functions: [f.root.id] }];
  const projection = runtimePresentation(
    f.document,
    1,
    { role: 'runtime', menuGrant: 'MAIN' },
    { skipped: false, requested: [], prepared: [], diagnostics: [] },
  );
  let finishSession!: (response: Response) => void;
  let lose!: (error: Error) => void;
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
      return new Promise<Response>((_, reject) => {
        lose = reject;
      });
    }
    return Response.json({});
  });
  const view = render(<RuntimeApplicationRunner id="project" />);
  const menu = await view.findByRole('button', { name: new RegExp(f.root.name) });
  fireEvent.click(view.getByRole('button', { name: 'セッションを終了' }));
  await waitFor(() => expect(finishSession).toBeTypeOf('function'));
  fireEvent.click(menu);
  await waitFor(() => expect(starts).toBe(1));
  await act(async () => {
    finishSession(Response.json({}));
  });
  await view.findByText('セッションを終了しました');
  lose(Error('start response lost'));
  const acknowledge = await view.findByRole('button', { name: '保存状況を確認して新規実行を許可' });
  const reopen = view.getByRole('button', { name: 'アプリを開く' }) as HTMLButtonElement;
  expect(reopen.disabled).toBe(true);
  fireEvent.click(acknowledge);
  expect(reopen.disabled).toBe(false);
  expect(starts).toBe(1);
});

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

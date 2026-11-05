// @vitest-environment jsdom
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { ProjectStore } from '@xtea/storage';
import { act, cleanup, configure, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { headerDetailFixture } from '../../../tests/fixtures/header-detail';
import { App } from './App';
import { lostRuntime, runtimeFetch } from './runtime-fetch';

// Real runtime work (QuickJS, SQLite) can exceed testing-library's 1 s wait under suite load.
configure({ asyncUtilTimeout: 15_000 });

vi.mock('./runtime-fetch', async (original) => ({
  ...(await original<typeof import('./runtime-fetch')>()),
  runtimeFetch: vi.fn(),
  lostRuntime: vi.fn().mockResolvedValue(false),
}));
vi.mock('./Projects', () => ({ Projects: () => <h1>Project list</h1> }));
vi.mock('./ProjectWorkspace', async () => {
  const { ApplicationRunner } = await import('./ApplicationRunner');
  return {
    ProjectWorkspace: ({ id }: { id: string }) => (
      <ApplicationRunner id={id} activeRevision={1} onEdit={() => undefined} />
    ),
  };
});

const fetcher = vi.mocked(runtimeFetch);
const project = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const acknowledgement = { name: '保存状況を確認して新規実行を許可' };
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  vi.mocked(lostRuntime).mockReset().mockResolvedValue(false);
  window.history.replaceState(null, '', '/');
});

function authenticate() {
  window.history.replaceState(null, '', `/#/projects/${project}/run`);
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockResolvedValue(
        Response.json({ authenticated: true, user: { role: 'owner', id: 'owner' } }),
      ),
  );
}

test('owner menu and session remain usable during a pending or refused start', async () => {
  authenticate();
  const document = headerDetailFixture('OwnerNavigation').documents[0]!;
  const header = document.functions.find((item) => item.type === 'XF300')!;
  const other = document.functions.find((item) => item.type === 'XF200')!;
  document.functions = [header, ...document.functions.filter((item) => item.id !== header.id)];
  let starts = 0;
  let lose!: (error: Error) => void;
  fetcher.mockImplementation(async (input) => {
    const path = input instanceof Request ? input.url : String(input);
    if (path.endsWith('/application'))
      return Response.json({ activeRevision: 1, activeDocument: document.id });
    if (path.endsWith('/execute'))
      return Response.json({
        document,
        revision: 1,
        session: { id: 'session', startedAt: '' },
        preload: { skipped: false, requested: [], prepared: [], diagnostics: [] },
      });
    if (path.endsWith('/start')) {
      starts++;
      if (starts === 1) return new Promise<Response>((_, reject) => (lose = reject));
      return Response.json({ error: 'definite conflict' }, { status: 409 });
    }
    if (path.includes('/records'))
      return Response.json({ records: [], total: 0, offset: 0, limit: 50 });
    return Response.json({});
  });
  const view = render(<App />);
  fireEvent.change(await view.findByLabelText('見出しキー TENANT'), { target: { value: '2026' } });
  fireEvent.change(view.getByLabelText('見出しキー CODE'), { target: { value: 'A' } });
  fireEvent.click(view.getByRole('button', { name: '見出しを開く' }));
  await waitFor(() => expect(starts).toBe(1));
  const menu = view.getByRole('combobox', { name: '実行メニュー' }) as HTMLSelectElement;
  const close = view.getByRole('button', { name: 'セッションを終了' }) as HTMLButtonElement;
  const edit = view.getByRole('button', { name: '入力を保持して編集へ' }) as HTMLButtonElement;
  const switchFunction = view.getByRole('button', {
    name: new RegExp(other.id),
  }) as HTMLButtonElement;
  expect(menu.disabled).toBe(false);
  expect(close.disabled).toBe(false);
  expect(edit.disabled).toBe(false);
  expect(switchFunction.disabled).toBe(false);
  fireEvent.click(switchFunction);
  await act(async () => lose(Error('response lost after departure')));
  expect(view.queryByRole('button', acknowledgement)).toBeNull();
  fireEvent.click(view.getByRole('button', { name: new RegExp(header.id) }));
  fireEvent.change(await view.findByLabelText('見出しキー TENANT'), { target: { value: '2026' } });
  fireEvent.change(view.getByLabelText('見出しキー CODE'), { target: { value: 'A' } });
  fireEvent.click(view.getByRole('button', { name: '見出しを開く' }));
  await view.findByText('definite conflict');
  expect(starts).toBe(2);
  expect(menu.disabled).toBe(false);
  expect(close.disabled).toBe(false);
  expect(view.queryByRole('button', acknowledgement)).toBeNull();
  const retry = view.getByRole('button', { name: '処理を開始' }) as HTMLButtonElement;
  expect(retry.disabled).toBe(false);
});

test.each(['lost run 404', 'stalled DELETE'] as const)(
  'owner switch is not blocked by a departed run with %s',
  async (failure) => {
    authenticate();
    const definition = headerDetailFixture('OwnerDeparture');
    const document = definition.documents[0]!;
    const aggregate = document.functions.find((item) => item.type === 'XF310')!;
    const list = document.functions.find((item) => item.type === 'XF100')!;
    document.functions = [
      aggregate,
      ...document.functions.filter((item) => item.id !== aggregate.id),
    ];
    mkdirSync(resolve('.scratch'), { recursive: true });
    const root = mkdtempSync(join(resolve('.scratch'), 'owner-departure-'));
    const store = new ProjectStore(root);
    let aggregateState;
    try {
      const id = store.create({ name: 'owner departure fixture' }).id;
      store.saveApplication(id, 0, definition);
      store.applyApplication(id, 1, document.id);
      store.writeApplicationRecord(id, 'OwnerDeparture_PROJECT_EDIT', 'create', {
        definitionRevision: 1,
        values: { TENANT: '2026', CODE: 'A', TITLE: 'Original' },
      });
      aggregateState = await store.startExecution(
        id,
        aggregate.id,
        {
          requestId: randomUUID(),
          definitionRevision: 1,
          parameters: { TENANT: '2026', CODE: 'A' },
        },
        'owner',
      );
      expect(aggregateState.pending?.dialog.kind).toBe('aggregate');
    } finally {
      await store.closeExecutions();
      rmSync(root, { recursive: true, force: true });
    }
    let dispose!: (response: Response) => void;
    let starts = 0;
    let cancellations = 0;
    fetcher.mockImplementation(async (input, init) => {
      const path = input instanceof Request ? input.url : String(input);
      if (path.endsWith('/application'))
        return Response.json({ activeRevision: 1, activeDocument: document.id });
      if (path.endsWith('/execute'))
        return Response.json({
          document,
          revision: 1,
          session: { id: 'session', startedAt: '' },
          preload: { skipped: false, requested: [], prepared: [], diagnostics: [] },
        });
      if (path.endsWith('/' + aggregate.id + '/start')) return Response.json(aggregateState);
      if (path.endsWith('/runs/' + aggregateState.id) && init?.method === 'DELETE') {
        cancellations++;
        if (failure === 'lost run 404') return Response.json({ error: 'gone' }, { status: 404 });
        return new Promise<Response>((resolve) => (dispose = resolve));
      }
      if (path.endsWith('/' + list.id + '/start')) {
        starts++;
        return Response.json({ error: 'start conflict' }, { status: 409 });
      }
      if (path.includes('/records'))
        return Response.json({ records: [], total: 0, offset: 0, limit: 50 });
      return Response.json({});
    });
    const view = render(<App />);
    fireEvent.change(await view.findByLabelText('見出しキー TENANT'), {
      target: { value: '2026' },
    });
    fireEvent.change(view.getByLabelText('見出しキー CODE'), { target: { value: 'A' } });
    fireEvent.click(view.getByRole('button', { name: '見出しを開く' }));
    await view.findByLabelText('プロジェクト名');
    fireEvent.click(view.getByRole('button', { name: new RegExp(list.id) }));
    await view.findByText('start conflict');
    await waitFor(() => expect(cancellations).toBe(1));
    expect(starts).toBe(1);
    expect(
      (view.getByRole('combobox', { name: '実行メニュー' }) as HTMLSelectElement).disabled,
    ).toBe(false);
    expect(view.queryByRole('button', acknowledgement)).toBeNull();
    fireEvent.click(view.getByRole('button', { name: '処理を開始' }));
    await waitFor(() => expect(starts).toBe(2));
    expect(view.queryByRole('button', acknowledgement)).toBeNull();
    if (failure === 'stalled DELETE') dispose(Response.json({ status: 'cancelled' }));
  },
);

test('owner session close remains enabled while a start response is pending', async () => {
  authenticate();
  const document = headerDetailFixture('OwnerClose').documents[0]!;
  const header = document.functions.find((item) => item.type === 'XF300')!;
  document.functions = [header, ...document.functions.filter((item) => item.id !== header.id)];
  let lose!: (error: Error) => void;
  let starts = 0;
  let closes = 0;
  fetcher.mockImplementation(async (input, init) => {
    const path = input instanceof Request ? input.url : String(input);
    if (path.endsWith('/application'))
      return Response.json({ activeRevision: 1, activeDocument: document.id });
    if (path.endsWith('/execute'))
      return Response.json({
        document,
        revision: 1,
        session: { id: 'session', startedAt: '' },
        preload: { skipped: false, requested: [], prepared: [], diagnostics: [] },
      });
    if (path.endsWith('/execute/session') && init?.method === 'DELETE') {
      closes++;
      return Response.json({ ended: true });
    }
    if (path.endsWith('/start')) {
      starts++;
      return new Promise<Response>((_, reject) => (lose = reject));
    }
    if (path.includes('/records'))
      return Response.json({ records: [], total: 0, offset: 0, limit: 50 });
    return Response.json({});
  });
  const view = render(<App />);
  fireEvent.change(await view.findByLabelText('見出しキー TENANT'), { target: { value: '2026' } });
  fireEvent.change(view.getByLabelText('見出しキー CODE'), { target: { value: 'A' } });
  fireEvent.click(view.getByRole('button', { name: '見出しを開く' }));
  await waitFor(() => expect(starts).toBe(1));
  const close = view.getByRole('button', { name: 'セッションを終了' }) as HTMLButtonElement;
  expect(close.disabled).toBe(false);
  fireEvent.click(close);
  await view.findByText('セッションを終了しました');
  expect(closes).toBe(1);
  await act(async () => lose(Error('response lost after session close')));
  expect(view.queryByRole('button', acknowledgement)).toBeNull();
  const reopen = view.getByRole('button', { name: 'アプリを開く' }) as HTMLButtonElement;
  expect(reopen.disabled).toBe(false);
  fireEvent.click(reopen);
  await view.findByLabelText('見出しキー TENANT');
  expect(starts).toBe(1);
  expect(view.queryByRole('button', acknowledgement)).toBeNull();
});

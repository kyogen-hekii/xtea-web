// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { App } from './App';
import { setRuntimeLifetime } from './runtime-fetch';

vi.mock('./Projects', () => ({ Projects: () => <div>Owner projects</div> }));
vi.mock('./RuntimeApplicationRunner', async (original) => ({
  ...(await original<typeof import('./RuntimeApplicationRunner')>()),
  RuntimeApplicationRunner: ({ id }: { id: string }) => <div>Runtime project: {id}</div>,
}));
const owner = { authenticated: true, user: { role: 'owner', id: 'owner' }, protection: 'enforced' };
const blocked = {
  state: 'blocked',
  revision: '11111111-1111-4111-8111-111111111111',
  message:
    '以前のサーバー（PID 123、起動 10:00）が停止していることを確認してください。停止していないまま続けると、保存結果が重複するおそれがあります。',
};
afterEach(() => {
  cleanup();
  setRuntimeLifetime(undefined);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

test('normal owner workspace does not show the blocked-only action', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (input) => {
      if (String(input) === '/api/auth/session') return Response.json(owner);
      if (String(input) === '/api/owner/runtime-host') return Response.json({ state: 'ready' });
      throw Error('unexpected ' + input);
    }),
  );
  const view = render(<App />);
  await view.findByText('Owner projects');
  expect(view.queryByRole('button', { name: '以前のサーバーの停止を確認して続行' })).toBeNull();
});

test('an unavailable host explains the next step without offering an unsafe confirmation', async () => {
  const message = '別のサーバーを停止してからこのサーバーを再起動してください。';
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (input) => {
      if (String(input) === '/api/auth/session') return Response.json(owner);
      if (String(input) === '/api/owner/runtime-host')
        return Response.json({ state: 'unavailable', message });
      throw Error('unexpected ' + input);
    }),
  );
  const view = render(<App />);
  await view.findByText('Owner projects');
  expect((await view.findByRole('alert')).textContent).toBe(message);
  expect(view.queryByRole('button', { name: '以前のサーバーの停止を確認して続行' })).toBeNull();
  expect(view.getByText('所有者: owner')).toBeTruthy();
});

test('blocked owner explicitly confirms the warning and sends its exact revision', async () => {
  let posts = 0;
  const fetcher = vi.fn<typeof fetch>(async (input, init) => {
    if (String(input) === '/api/auth/session') return Response.json(owner);
    if (String(input) === '/api/owner/runtime-host') return Response.json(blocked);
    if (String(input) === '/api/owner/runtime-host/attest') {
      posts++;
      expect(JSON.parse(String(init?.body))).toEqual({ revision: blocked.revision, confirm: true });
      return Response.json({ confirmed: true });
    }
    throw Error('unexpected ' + input);
  });
  vi.stubGlobal('fetch', fetcher);
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
  const view = render(<App />);
  const button = await view.findByRole('button', { name: '以前のサーバーの停止を確認して続行' });
  expect(view.getByText(/保存結果が重複/)).toBeTruthy();
  fireEvent.click(button);
  expect(posts).toBe(0);
  confirm.mockReturnValue(true);
  fireEvent.click(button);
  await waitFor(() => expect(posts).toBe(1));
  await waitFor(() =>
    expect(view.queryByRole('button', { name: '以前のサーバーの停止を確認して続行' })).toBeNull(),
  );
});

test('a late owner-only 401 does not expire a subsequent runtime login', async () => {
  let release!: (response: Response) => void;
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (input) => {
      if (String(input) === '/api/auth/session') return Response.json(owner);
      if (String(input) === '/api/owner/runtime-host')
        return new Promise<Response>((resolve) => (release = resolve));
      if (String(input) === '/api/auth/logout') return Response.json({ authenticated: false });
      if (String(input) === '/api/auth/runtime/login')
        return Response.json({
          authenticated: true,
          user: { role: 'runtime', id: 'alice', project: 'project' },
          runtimeLifetime: 'A'.repeat(22),
        });
      throw Error('unexpected ' + input);
    }),
  );
  const view = render(<App />);
  await view.findByText('Owner projects');
  await waitFor(() => expect(release).toBeTypeOf('function'));
  fireEvent.click(view.getByRole('button', { name: 'ログアウト' }));
  fireEvent.click(await view.findByRole('button', { name: '利用者としてログイン' }));
  fireEvent.change(view.getByLabelText('プロジェクトID'), { target: { value: 'project' } });
  fireEvent.change(view.getByLabelText('利用者ID'), { target: { value: 'alice' } });
  fireEvent.change(view.getByLabelText('パスワード'), { target: { value: 'secret' } });
  fireEvent.click(view.getByRole('button', { name: 'ログイン' }));
  await view.findByRole('heading', { name: '利用者: alice' });
  await act(async () => release(Response.json({}, { status: 401 })));
  expect(view.getByRole('heading', { name: '利用者: alice' })).toBeTruthy();
});

test('a late owner attestation 401 does not expire a subsequent runtime login', async () => {
  let release!: (response: Response) => void;
  vi.spyOn(window, 'confirm').mockReturnValue(true);
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (input) => {
      if (String(input) === '/api/auth/session') return Response.json(owner);
      if (String(input) === '/api/owner/runtime-host') return Response.json(blocked);
      if (String(input) === '/api/owner/runtime-host/attest')
        return new Promise<Response>((resolve) => (release = resolve));
      if (String(input) === '/api/auth/logout') return Response.json({ authenticated: false });
      if (String(input) === '/api/auth/runtime/login')
        return Response.json({
          authenticated: true,
          user: { role: 'runtime', id: 'alice', project: 'project' },
          runtimeLifetime: 'A'.repeat(22),
        });
      throw Error('unexpected ' + input);
    }),
  );
  const view = render(<App />);
  fireEvent.click(await view.findByRole('button', { name: '以前のサーバーの停止を確認して続行' }));
  await waitFor(() => expect(release).toBeTypeOf('function'));
  fireEvent.click(view.getByRole('button', { name: 'ログアウト' }));
  fireEvent.click(await view.findByRole('button', { name: '利用者としてログイン' }));
  fireEvent.change(view.getByLabelText('プロジェクトID'), { target: { value: 'project' } });
  fireEvent.change(view.getByLabelText('利用者ID'), { target: { value: 'alice' } });
  fireEvent.change(view.getByLabelText('パスワード'), { target: { value: 'secret' } });
  fireEvent.click(view.getByRole('button', { name: 'ログイン' }));
  await view.findByRole('heading', { name: '利用者: alice' });
  await act(async () => release(Response.json({}, { status: 401 })));
  expect(view.getByRole('heading', { name: '利用者: alice' })).toBeTruthy();
});

test.each(['network', 'http', 'malformed'] as const)(
  'a failed initial host status read (%s) retries quietly and shows a later block',
  async (failure) => {
    let reads = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async (input) => {
        if (String(input) === '/api/auth/session') return Response.json(owner);
        if (String(input) === '/api/owner/runtime-host') {
          reads++;
          if (reads > 1) return Response.json(blocked);
          if (failure === 'network') throw Error('network failure');
          if (failure === 'http') return Response.json({}, { status: 503 });
          return Response.json({ state: 'blocked' });
        }
        throw Error('unexpected ' + input);
      }),
    );
    const view = render(<App />);
    await view.findByText('Owner projects');
    await waitFor(() => expect(reads).toBe(1));
    expect(view.queryByRole('alert')).toBeNull();
    expect(view.getByText('所有者: owner')).toBeTruthy();
    await waitFor(() => expect(view.getByText(blocked.message)).toBeTruthy(), { timeout: 2_500 });
    expect(reads).toBe(2);
    expect(view.getByRole('button', { name: '以前のサーバーの停止を確認して続行' })).toBeTruthy();
  },
);

test('a failed blocked-state poll retries and displays a subsequent updated block', async () => {
  let reads = 0;
  const updated = {
    ...blocked,
    revision: '22222222-2222-4222-8222-222222222222',
    message: '新しい停止確認が必要です。',
  };
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (input) => {
      if (String(input) === '/api/auth/session') return Response.json(owner);
      if (String(input) === '/api/owner/runtime-host') {
        reads++;
        return reads === 1
          ? Response.json(blocked)
          : reads === 2
            ? Response.json({}, { status: 503 })
            : Response.json(updated);
      }
      throw Error('unexpected ' + input);
    }),
  );
  const view = render(<App />);
  await view.findByText(blocked.message);
  await waitFor(() => expect(reads).toBe(2), { timeout: 2_500 });
  expect(view.getByText(blocked.message)).toBeTruthy();
  expect(view.getAllByRole('alert')).toHaveLength(1);
  await waitFor(() => expect(view.getByText(updated.message)).toBeTruthy(), { timeout: 2_500 });
  expect(reads).toBe(3);
  expect(view.getByText('所有者: owner')).toBeTruthy();
});

test.each(['failed', 'blocked', 'in-flight'] as const)(
  'host status polling stops after logout with %s read',
  async (state) => {
    let reads = 0;
    let release!: (response: Response) => void;
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async (input) => {
        if (String(input) === '/api/auth/session') return Response.json(owner);
        if (String(input) === '/api/auth/logout') return Response.json({ authenticated: false });
        if (String(input) === '/api/owner/runtime-host') {
          reads++;
          if (state === 'in-flight') return new Promise<Response>((resolve) => (release = resolve));
          return state === 'failed' ? Response.json({}, { status: 503 }) : Response.json(blocked);
        }
        throw Error('unexpected ' + input);
      }),
    );
    const view = render(<App />);
    await view.findByText('Owner projects');
    await waitFor(() => expect(reads).toBe(1));
    if (state === 'blocked') await view.findByText(blocked.message);
    await act(async () => {});
    fireEvent.click(view.getByRole('button', { name: 'ログアウト' }));
    await view.findByRole('heading', { name: '所有者ログイン' });
    if (state === 'in-flight') await act(async () => release(Response.json({}, { status: 503 })));
    await act(async () => new Promise<void>((resolve) => setTimeout(resolve, 1_200)));
    expect(reads).toBe(1);
  },
);

test('a blocked poll started during confirmation cannot restore the warning after success', async () => {
  let reads = 0;
  let releasePoll!: (response: Response) => void;
  let releasePost!: (response: Response) => void;
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (input) => {
      if (String(input) === '/api/auth/session') return Response.json(owner);
      if (String(input) === '/api/owner/runtime-host') {
        reads++;
        return reads === 1
          ? Response.json(blocked)
          : new Promise<Response>((resolve) => (releasePoll = resolve));
      }
      if (String(input) === '/api/owner/runtime-host/attest')
        return new Promise<Response>((resolve) => (releasePost = resolve));
      throw Error('unexpected ' + input);
    }),
  );
  vi.spyOn(window, 'confirm').mockReturnValue(true);
  const view = render(<App />);
  fireEvent.click(await view.findByRole('button', { name: '以前のサーバーの停止を確認して続行' }));
  await waitFor(() => expect(releasePost).toBeTypeOf('function'));
  await waitFor(() => expect(releasePoll).toBeTypeOf('function'), { timeout: 2_500 });
  expect(reads).toBe(2); // The poll really started while POST was pending.
  await act(async () => releasePost(Response.json({ confirmed: true })));
  await waitFor(() =>
    expect(view.queryByRole('button', { name: '以前のサーバーの停止を確認して続行' })).toBeNull(),
  );
  await act(async () => releasePoll(Response.json(blocked)));
  expect(view.queryByText(blocked.message)).toBeNull();
  expect(view.queryByRole('button', { name: '以前のサーバーの停止を確認して続行' })).toBeNull();
});

test('a late blocked-status reply cannot restore an action after owner confirmation', async () => {
  let calls = 0;
  let release!: (response: Response) => void;
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (input) => {
      if (String(input) === '/api/auth/session') return Response.json(owner);
      if (String(input) === '/api/owner/runtime-host') {
        calls++;
        return calls === 1
          ? Response.json(blocked)
          : new Promise<Response>((resolve) => (release = resolve));
      }
      if (String(input) === '/api/owner/runtime-host/attest')
        return Response.json({ confirmed: true });
      throw Error('unexpected ' + input);
    }),
  );
  vi.spyOn(window, 'confirm').mockReturnValue(true);
  const view = render(<App />);
  const button = await view.findByRole('button', { name: '以前のサーバーの停止を確認して続行' });
  await waitFor(() => expect(release).toBeTypeOf('function'), { timeout: 2_500 });
  fireEvent.click(button);
  await waitFor(() =>
    expect(view.queryByRole('button', { name: '以前のサーバーの停止を確認して続行' })).toBeNull(),
  );
  await act(async () => release(Response.json(blocked)));
  expect(view.queryByRole('button', { name: '以前のサーバーの停止を確認して続行' })).toBeNull();
});

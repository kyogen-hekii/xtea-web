// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { App } from './App';
import { runtimeLifetimeSignal, setRuntimeLifetime } from './runtime-fetch';

vi.mock('./RuntimeApplicationRunner', async (original) => ({
  ...(await original<typeof import('./RuntimeApplicationRunner')>()),
  RuntimeApplicationRunner: ({ id }: { id: string }) => <div>Runtime project: {id}</div>,
}));

const first = 'A'.repeat(22);
const second = 'B'.repeat(22);
const detachedKey = 'xtea-detached-start:project:alice';
const detachedMarker = () =>
  JSON.stringify({
    lifetime: first,
    requestId: crypto.randomUUID(),
    functionId: 'edit',
    instance: crypto.randomUUID(),
    processId: 1,
    startedAt: Date.now(),
    attemptId: crypto.randomUUID(),
  });
const runtime = (lifetime: string) => ({
  authenticated: true,
  user: { role: 'runtime', id: 'alice', project: 'project' },
  runtimeLifetime: lifetime,
});
afterEach(() => {
  cleanup();
  setRuntimeLifetime(undefined);
  vi.unstubAllGlobals();
  sessionStorage.clear();
  window.history.replaceState(null, '', '/');
});

test('runtime status, logout and same-user login install distinct lifetimes and abort the old shell first', async () => {
  let finishLogout!: (response: Response) => void;
  const fetcher = vi.fn<typeof fetch>(async (input) => {
    const path = String(input);
    if (path === '/api/auth/session') return Response.json(runtime(first));
    if (path === '/api/auth/logout')
      return new Promise<Response>((resolve) => (finishLogout = resolve));
    if (path === '/api/auth/runtime/login') return Response.json(runtime(second));
    throw Error('unexpected ' + path);
  });
  vi.stubGlobal('fetch', fetcher);
  const view = render(<App />);
  await view.findByRole('heading', { name: '利用者: alice' });
  const old = runtimeLifetimeSignal(first);
  sessionStorage.setItem(detachedKey, detachedMarker());
  expect(old.aborted).toBe(false);
  fireEvent.click(view.getByRole('button', { name: 'ログアウト' }));
  await waitFor(() => expect(finishLogout).toBeTypeOf('function'));
  expect(old.aborted).toBe(true); // Before the logout response can resolve.
  const logout = fetcher.mock.calls.find(([input]) => String(input) === '/api/auth/logout')!;
  expect(new Headers(logout[1]?.headers).get('X-Xtea-Runtime-Lifetime')).toBe(first);
  expect(sessionStorage.getItem(detachedKey)).not.toBeNull();
  await act(async () => finishLogout(Response.json({ authenticated: false })));
  await view.findByRole('heading', { name: '利用者ログイン' });
  expect(sessionStorage.getItem(detachedKey)).toBeNull();
  fireEvent.change(view.getByLabelText('プロジェクトID'), { target: { value: 'project' } });
  fireEvent.change(view.getByLabelText('利用者ID'), { target: { value: 'alice' } });
  fireEvent.change(view.getByLabelText('パスワード'), { target: { value: 'secret' } });
  fireEvent.click(view.getByRole('button', { name: 'ログイン' }));
  await view.findByRole('heading', { name: '利用者: alice' });
  expect(runtimeLifetimeSignal(second).aborted).toBe(false);
  expect(runtimeLifetimeSignal(first).aborted).toBe(true);
  expect(fetcher.mock.calls.map(([input]) => String(input))).toEqual([
    '/api/auth/session',
    '/api/auth/logout',
    '/api/auth/runtime/login',
  ]);
});

test.each(['refused', 'unconfirmed', 'damaged-registry'] as const)(
  'runtime logout %s does not clear an unknown detached child marker',
  async (status) => {
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async (input) => {
        if (String(input) === '/api/auth/session') return Response.json(runtime(first));
        if (status === 'refused') return Response.json({}, { status: 401 });
        if (status === 'damaged-registry') return Response.json({}, { status: 503 });
        return Response.json({});
      }),
    );
    sessionStorage.setItem(detachedKey, detachedMarker());
    const view = render(<App />);
    fireEvent.click(await view.findByRole('button', { name: 'ログアウト' }));
    if (status === 'damaged-registry') await view.findByText(/管理者がサーバーを再起動/);
    else await view.findByRole('heading', { name: '利用者ログイン' });
    expect(sessionStorage.getItem(detachedKey)).not.toBeNull();
  },
);

test('an authenticated runtime status without a valid lifetime fails closed', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async () => Response.json(runtime('bad'))),
  );
  const view = render(<App />);
  await view.findByText('認証状態を確認できません。サーバーを確認してください。');
  expect(view.queryByRole('heading', { name: '利用者: alice' })).toBeNull();
  expect(runtimeLifetimeSignal(first).aborted).toBe(true);
});

test('password change closes the current lifetime before returning to login', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (input) =>
      String(input) === '/api/auth/session'
        ? Response.json(runtime(first))
        : Response.json({ changed: true }),
    ),
  );
  const view = render(<App />);
  await view.findByRole('heading', { name: '利用者: alice' });
  const old = runtimeLifetimeSignal(first);
  fireEvent.click(view.getByText('アカウント設定'));
  fireEvent.change(view.getByLabelText('現在のパスワード'), { target: { value: 'old password' } });
  fireEvent.change(view.getByLabelText('新しいパスワード', { exact: true }), {
    target: { value: 'new password' },
  });
  fireEvent.change(view.getByLabelText('新しいパスワード（確認）'), {
    target: { value: 'new password' },
  });
  fireEvent.click(view.getByRole('button', { name: 'パスワードを変更' }));
  await view.findByRole('heading', { name: '利用者ログイン' });
  expect(old.aborted).toBe(true);
});

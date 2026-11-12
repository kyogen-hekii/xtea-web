// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { SqlCompatibilityContext } from './SqlCompatibilityContext';
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const context = {
  version: 1,
  connectionUser: 'OriginalDBUser',
  currentSchema: 'OriginalDBUser',
  sqlAuthorization: false,
  currentRole: null,
  territory: null,
  formatProfile: null,
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
function open(view: ReturnType<typeof render>) {
  const details = view.container.querySelector('details')!;
  details.open = true;
  fireEvent(details, new Event('toggle'));
}
test('imported values require owner confirmation, initial schema follows user, and saved values update diagnostics without replacing drafts', async () => {
  const writes: unknown[] = [];
  const changed = vi.fn();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'PUT') {
        const value = JSON.parse(String(init.body));
        writes.push(value);
        return json({ revision: 1, context: value.context });
      }
      return json({
        revision: 0,
        context: null,
        candidates: [
          {
            document: 'original',
            connectionUser: context.connectionUser,
            protocol: 'derby',
            territory: 'ja_JP',
            requiresConfirmation: true,
          },
        ],
        portableCandidate: null,
      });
    }),
  );
  const view = render(<SqlCompatibilityContext id="project" onChanged={changed} />);
  open(view);
  const copy = await view.findByRole('button', { name: '取込候補をSQL接続identityへ入力' });
  fireEvent.click(copy);
  expect((view.getByLabelText('SQL接続ユーザー') as HTMLInputElement).value).toBe(
    context.connectionUser,
  );
  expect((view.getByLabelText('SQL現在のスキーマ') as HTMLInputElement).value).toBe(
    context.currentSchema,
  );
  const save = view.getByRole('button', { name: 'SQL接続identityを保存' });
  expect((save as HTMLButtonElement).disabled).toBe(true);
  fireEvent.change(view.getByLabelText('SQL接続ユーザー'), {
    target: { value: 'ConfirmedDBUser' },
  });
  expect((view.getByLabelText('SQL現在のスキーマ') as HTMLInputElement).value).toBe(
    'ConfirmedDBUser',
  );
  fireEvent.click(view.getByLabelText('SQL接続identityの値と以後の評価への影響を確認した'));
  fireEvent.click(save);
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes).toEqual([
    {
      revision: 0,
      context: { ...context, connectionUser: 'ConfirmedDBUser', currentSchema: 'ConfirmedDBUser' },
      confirmed: true,
    },
  ]);
  await waitFor(() =>
    expect(changed).toHaveBeenLastCalledWith({
      ...context,
      connectionUser: 'ConfirmedDBUser',
      currentSchema: 'ConfirmedDBUser',
    }),
  );
  expect(
    (view.getByLabelText('SQL接続identityの値と以後の評価への影響を確認した') as HTMLInputElement)
      .checked,
  ).toBe(false);
  expect(view.getByText(/日時・case profileは未設定/)).toBeDefined();
});
test('portable profiles stay candidates until confirmation; changing the profile resets confirmation and previews its exact format', async () => {
  const candidate = { ...context, territory: 'ja_JP', formatProfile: 'java8-ja-JP-long-utc-v1' };
  const writes: unknown[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'PUT') {
        const body = JSON.parse(String(init.body));
        writes.push(body);
        return json({ revision: 1, context: body.context });
      }
      return json({ revision: 0, context: null, candidates: [], portableCandidate: candidate });
    }),
  );
  const view = render(<SqlCompatibilityContext id="profile-project" />);
  open(view);
  fireEvent.click(await view.findByRole('button', { name: '可搬候補をSQL接続identityへ入力' }));
  const profile = view.getByRole('combobox', {
    name: 'SQL日時・case互換profile',
  }) as HTMLSelectElement;
  expect(profile.value).toBe(candidate.formatProfile);
  expect(view.getByLabelText('SQL profileの書式例').textContent).toContain(
    '2000/02/29 13:02:03 UTC',
  );
  const confirm = view.getByLabelText(
    'SQL接続identityの値と以後の評価への影響を確認した',
  ) as HTMLInputElement;
  expect(confirm.checked).toBe(false);
  fireEvent.click(confirm);
  fireEvent.change(profile, { target: { value: 'java8-en-US-long-utc-v1' } });
  expect(confirm.checked).toBe(false);
  expect(view.getByLabelText('SQL profileの書式例').textContent).toContain(
    'February 29, 2000 1:02:03 PM UTC',
  );
  const save = view.getByRole('button', { name: 'SQL接続identityを保存' }) as HTMLButtonElement;
  expect(save.disabled).toBe(true);
  expect(writes).toEqual([]);
  fireEvent.click(confirm);
  fireEvent.click(save);
  await waitFor(() =>
    expect(writes).toEqual([
      {
        revision: 0,
        context: { ...candidate, territory: 'en_US', formatProfile: 'java8-en-US-long-utc-v1' },
        confirmed: true,
      },
    ]),
  );
});

test('a late profile read cannot publish context after its project panel unmounts', async () => {
  let release!: (response: Response) => void;
  vi.stubGlobal(
    'fetch',
    vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          release = resolve;
        }),
    ),
  );
  const changed = vi.fn(),
    view = render(<SqlCompatibilityContext id="old-project" onChanged={changed} />);
  open(view);
  await waitFor(() => expect(release).toBeDefined());
  view.unmount();
  await act(async () =>
    release(json({ revision: 1, context, candidates: [], portableCandidate: null })),
  );
  expect(changed).not.toHaveBeenCalled();
});

test('a committed save response cannot publish context into a replacement project panel', async () => {
  let release!: (response: Response) => void;
  vi.stubGlobal(
    'fetch',
    vi.fn((_input: RequestInfo | URL, init?: RequestInit) =>
      init?.method === 'PUT'
        ? new Promise<Response>((resolve) => {
            release = resolve;
          })
        : Promise.resolve(json({ revision: 1, context, candidates: [], portableCandidate: null })),
    ),
  );
  const changed = vi.fn(),
    view = render(<SqlCompatibilityContext id="old-project" onChanged={changed} />);
  open(view);
  await waitFor(() => expect(changed).toHaveBeenCalled());
  changed.mockClear();
  fireEvent.click(view.getByLabelText('SQL接続identityの値と以後の評価への影響を確認した'));
  fireEvent.click(view.getByRole('button', { name: 'SQL接続identityを保存' }));
  await waitFor(() => expect(release).toBeDefined());
  view.unmount();
  await act(async () =>
    release(
      json({
        revision: 2,
        context: { ...context, territory: 'en_US', formatProfile: 'java8-en-US-long-utc-v1' },
      }),
    ),
  );
  expect(changed).not.toHaveBeenCalled();
});

test('a revision conflict keeps the unsaved form visible and never claims success', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) =>
      init?.method === 'PUT'
        ? json({ error: 'SQL互換contextが変更されています。再読込してください。' }, 409)
        : json({ revision: 1, context, candidates: [], portableCandidate: null }),
    ),
  );
  const view = render(<SqlCompatibilityContext id="project" />);
  open(view);
  await waitFor(() =>
    expect((view.getByLabelText('SQL接続ユーザー') as HTMLInputElement).value).toBe(
      context.connectionUser,
    ),
  );
  fireEvent.change(view.getByLabelText('SQL現在のスキーマ'), {
    target: { value: 'Unsaved schema' },
  });
  fireEvent.click(view.getByLabelText('SQL接続identityの値と以後の評価への影響を確認した'));
  fireEvent.click(view.getByRole('button', { name: 'SQL接続identityを保存' }));
  await view.findByRole('alert');
  expect((view.getByLabelText('SQL現在のスキーマ') as HTMLInputElement).value).toBe(
    'Unsaved schema',
  );
  expect(view.queryByRole('status')).toBeNull();
});

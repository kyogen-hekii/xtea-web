// @vitest-environment jsdom
import { useContext, useState } from 'react';
import { cleanup, configure, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import type { ModelFunction } from '@xtea/model';
import { executionFixture } from '../../../tests/fixtures/execution';
import { rowAdditionFixture } from '../../../tests/fixtures/detail-row-add';
import { runtimePresentation } from '../../server/src/runtime-presentation';
import { RuntimeRenderScopeContext } from './RuntimeRenderScope';
import { runtimeFetch } from './runtime-fetch';
import { RuntimeApplicationRunner } from './RuntimeApplicationRunner';
import { ExecutionOutputContext } from './ExecutionReturnContext';

// Real runtime work (QuickJS, SQLite) can exceed testing-library's 1 s wait under suite load.
configure({ asyncUtilTimeout: 15_000 });

vi.mock('./runtime-fetch', async (original) => ({
  ...(await original<typeof import('./runtime-fetch')>()),
  runtimeFetch: vi.fn(),
  lostRuntime: vi.fn().mockResolvedValue(false),
}));
vi.mock('./AggregateEditor', () => ({
  AggregateEditor: ({
    fn,
    headerKey,
    onChildFinished,
  }: {
    fn: ModelFunction;
    headerKey: unknown;
    onChildFinished?: (message?: string) => void;
  }) => (
    <div data-testid="aggregate">
      {fn.id} {JSON.stringify(headerKey)}
      <button onClick={() => onChildFinished?.('Safe child message')}>finish child</button>
    </div>
  ),
}));
vi.mock('./ScriptLauncher', () => ({
  ScriptLauncher: ({ fn }: { fn: ModelFunction }) => {
    const scope = useContext(RuntimeRenderScopeContext);
    const publishOutputs = useContext(ExecutionOutputContext);
    const [error, setError] = useState('');
    return (
      <div data-testid="launcher">
        {fn.id} {scope.role}
        <button
          onClick={() => {
            if (scope.role === 'runtime') void scope.refresh?.();
          }}
        >
          refresh
        </button>
        <button
          onClick={() => {
            if (scope.role === 'runtime')
              void scope
                .refresh?.({ runId: '11111111-1111-4111-8111-111111111111', stepId: 'old-step' })
                .catch((cause) => setError(String(cause)));
          }}
        >
          verify step
        </button>
        <button
          onClick={() =>
            publishOutputs({
              id: '11111111-1111-4111-8111-111111111111',
              functionId: fn.id,
              status: 'completed',
              commits: 1,
              logs: ['PDF画像を省略: "missing.png" — missing asset'],
              outputs: [
                {
                  id: 'pdf',
                  name: 'report.pdf',
                  mime: 'application/pdf',
                  size: 100,
                  warnings: ['PDF画像を省略: "missing.png" — missing asset'],
                },
              ],
            })
          }
        >
          publish output warning
        </button>
        {error && <span role="alert">{error}</span>}
      </div>
    );
  },
}));
const fetcher = vi.mocked(runtimeFetch);
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});
function data(grant = 'MAIN', child = false) {
  const f = executionFixture('RunnerProjection');
  f.document.menus = [
    { id: 'MAIN', name: 'Granted menu', functions: [f.root.id] },
    { id: 'OTHER', name: 'Private menu', functions: [f.child.id] },
  ];
  return {
    f,
    view: runtimePresentation(
      f.document,
      1,
      { role: 'runtime', menuGrant: grant },
      {
        skipped: false,
        requested: [f.root.id],
        prepared: [{ functionId: f.root.id, type: 'XF000' }],
        diagnostics: [],
      },
      child ? [f.child.id] : [],
    ),
  };
}

test('runtime runner uses only safe presentation and shows granted menu options, not live child or owner fallback', async () => {
  const { f, view: projection } = data('MAIN', true);
  fetcher.mockResolvedValue(Response.json(projection));
  const view = render(<RuntimeApplicationRunner id="project-id" />);
  expect(await view.findByRole('option', { name: 'Granted menu' })).toBeTruthy();
  expect(view.queryByRole('option', { name: 'Private menu' })).toBeNull();
  expect(view.queryByText('すべての機能')).toBeNull();
  expect(view.queryByRole('button', { name: new RegExp(f.child.name) })).toBeNull();
  fireEvent.click(view.getByRole('button', { name: new RegExp(f.root.name) }));
  expect(view.getByTestId('launcher').textContent).toContain(f.root.id + ' runtime');
  expect((view.getByRole('combobox') as HTMLSelectElement).disabled).toBe(true);
  expect(
    fetcher.mock.calls.every(
      ([input]) => String(input) === '/api/projects/project-id/execute/presentation',
    ),
  ).toBe(true);
});

test('a refresh for a stale run or step cannot validate a different live frame', async () => {
  const { f, view: projection } = data('MAIN');
  fetcher.mockResolvedValueOnce(Response.json(projection));
  fetcher.mockResolvedValueOnce(
    Response.json({
      ...projection,
      execution: {
        id: '11111111-1111-4111-8111-111111111111',
        functionId: f.root.id,
        status: 'waiting',
        commits: 0,
        logs: [],
        pending: {
          stepId: 'new-step',
          dialog: { kind: 'input', title: '', message: '', options: [], fields: [] },
        },
      },
    }),
  );
  const view = render(<RuntimeApplicationRunner id="project-id" />);
  fireEvent.click(await view.findByRole('button', { name: new RegExp(f.root.name) }));
  fireEvent.click(view.getByRole('button', { name: 'verify step' }));
  await waitFor(() => expect(view.getByRole('alert').textContent).toContain('画面が変更'));
});

test('a superseded presentation request cannot silently validate a stale frame', async () => {
  const { f, view: projection } = data('MAIN');
  fetcher.mockResolvedValueOnce(Response.json(projection));
  let release!: (response: Response) => void;
  fetcher.mockImplementationOnce(
    () =>
      new Promise<Response>((resolve) => {
        release = resolve;
      }),
  );
  const current = {
    ...projection,
    execution: {
      id: '11111111-1111-4111-8111-111111111111',
      functionId: f.root.id,
      status: 'waiting',
      commits: 0,
      logs: [],
      pending: {
        stepId: 'old-step',
        dialog: { kind: 'input', title: '', message: '', options: [], fields: [] },
      },
    },
  };
  fetcher.mockResolvedValueOnce(Response.json(current));
  const view = render(<RuntimeApplicationRunner id="project-id" />);
  fireEvent.click(await view.findByRole('button', { name: new RegExp(f.root.name) }));
  fireEvent.click(view.getByRole('button', { name: 'verify step' }));
  fireEvent.click(view.getByRole('button', { name: 'verify step' }));
  await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(3));
  release(Response.json(current));
  await waitFor(() => expect(view.getByRole('alert').textContent).toContain('変更'));
});

test('restored direct execution selects its granted menu rather than an unrelated menu', async () => {
  const { f, view: projection } = data('ALL');
  fetcher.mockResolvedValueOnce(
    Response.json({
      ...projection,
      execution: {
        id: '11111111-1111-4111-8111-111111111111',
        functionId: f.child.id,
        status: 'waiting',
        commits: 0,
        logs: [],
      },
    }),
  );
  const view = render(<RuntimeApplicationRunner id="project-id" />);
  await view.findByTestId('launcher');
  expect((view.getByRole('combobox') as HTMLSelectElement).value).toBe('OTHER');
  expect(view.getByTestId('launcher').textContent).toContain(f.child.id);
});

test('borrowed aggregate recovery restores the real parent/key, then remains on the parent after child completion', async () => {
  const f = rowAdditionFixture('RecoverAggregate');
  f.document.menus = [{ id: 'MAIN', name: 'Granted menu', functions: [f.edit.id] }];
  const projection = runtimePresentation(
    f.document,
    1,
    { role: 'runtime', menuGrant: 'MAIN' },
    { skipped: false, requested: [], prepared: [], diagnostics: [] },
    [f.child.id],
  );
  fetcher.mockResolvedValueOnce(
    Response.json({
      ...projection,
      execution: {
        id: '11111111-1111-4111-8111-111111111111',
        functionId: f.child.id,
        status: 'waiting',
        commits: 0,
        logs: [],
        aggregateOwner: { functionId: f.edit.id, key: f.key },
      },
    }),
  );
  const view = render(<RuntimeApplicationRunner id="project-id" />);
  const aggregate = await view.findByTestId('aggregate');
  expect(aggregate.textContent).toContain(f.edit.id);
  expect(aggregate.textContent).toContain(JSON.stringify(f.key));
  expect(view.queryByTestId('launcher')).toBeNull();
  expect((view.getByRole('combobox') as HTMLSelectElement).disabled).toBe(true);
  fireEvent.click(view.getByRole('button', { name: 'finish child' }));
  expect(view.getByTestId('aggregate')).toBeTruthy();
  expect(view.getByText('Safe child message')).toBeTruthy();
  expect((view.getByRole('combobox') as HTMLSelectElement).disabled).toBe(false);
});

test('empty grant does not invent a launch; an owner DTO is explicitly refused', async () => {
  const { f, view: empty } = data('');
  fetcher.mockResolvedValueOnce(Response.json(empty));
  const view = render(<RuntimeApplicationRunner id="project-id" />);
  await view.findByText('利用可能な機能はありません');
  expect(view.queryByRole('button', { name: new RegExp(f.root.name) })).toBeNull();
  expect(view.queryByText('すべての機能')).toBeNull();
  view.unmount();
  fetcher.mockResolvedValueOnce(Response.json({ ...empty, developerLaunch: true }));
  const denied = render(<RuntimeApplicationRunner id="project-id" />);
  await waitFor(() => expect(denied.getByRole('alert')).toBeTruthy());
  expect(denied.queryByTestId('launcher')).toBeNull();
});

test('runtime-only output panel preserves the PDF download alongside visible acquisition warnings', async () => {
  const { f, view: projection } = data('MAIN');
  fetcher.mockResolvedValue(Response.json(projection));
  const view = render(<RuntimeApplicationRunner id="project-id" />);
  fireEvent.click(await view.findByRole('button', { name: new RegExp(f.root.name) }));
  fireEvent.click(view.getByRole('button', { name: 'publish output warning' }));
  expect(view.getByRole('navigation', { name: '出力ファイル' }).textContent).toContain(
    'missing.png',
  );
  expect(view.getByRole('status').textContent).toContain('missing asset');
  expect(view.getByRole('link', { name: 'PDFをダウンロード' }).getAttribute('href')).toContain(
    '/presentation/outputs/pdf',
  );
});

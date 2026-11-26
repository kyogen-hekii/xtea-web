// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest';
import {
  newDocument,
  newField,
  newFunction,
  newTable,
  type AppPage,
  type ExecuteQuery,
} from '@xtea/model';
import { retainedPromptFixture } from '../../../tests/fixtures/prompt-exchange';
import { FunctionPrompt, PromptButton } from './FunctionPrompt';

beforeAll(() => {
  Object.defineProperties(HTMLDialogElement.prototype, {
    showModal: {
      configurable: true,
      value() {
        this.open = true;
      },
    },
    close: {
      configurable: true,
      value() {
        this.open = false;
      },
    },
  });
});
afterAll(() => {
  Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal');
  Reflect.deleteProperty(HTMLDialogElement.prototype, 'close');
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

for (const outcome of ['page', 'error'] as const)
  test(`initial list query cannot consume a close click during debounce/loading; ${outcome} restores closing`, async () => {
    vi.useFakeTimers();
    const document = newDocument('runtime', 'Ready', 'Readiness');
    const table = newTable('Rows', 'Rows');
    table.fields = [{ ...newField('ID', 'ID'), nullable: false }];
    table.keys = [{ type: 'PK', fields: ['ID'] }];
    const fn = newFunction('List', table, 'XF100');
    fn.attributes.InitialListing = 'T';
    document.tables = [table];
    document.functions = [fn];
    let resolve!: (page: AppPage) => void;
    let reject!: (error: Error) => void;
    const loadPage = vi.fn(
      () =>
        new Promise<AppPage>((yes, no) => {
          resolve = yes;
          reject = no;
        }),
    );
    const onClose = vi.fn();
    const view = render(
      <FunctionPrompt
        id="project"
        document={document}
        fn={fn}
        table={table}
        parameters={{}}
        loadPage={loadPage}
        onClose={onClose}
        onReturn={() => {}}
      />,
    );
    const close = view.getByRole('button', {
      name: '閉じて戻る',
    }) as HTMLButtonElement;
    const headingClose = view.getByRole('button', {
      name: '閉じる',
    }) as HTMLButtonElement;
    expect(close.disabled).toBe(true);
    expect(headingClose.disabled).toBe(true);
    // Search typing remains available during debounce; only actions that compete
    // for the retained step must wait for its query result.
    const search = view.getByLabelText('候補を検索') as HTMLInputElement;
    fireEvent.change(search, { target: { value: 'draft' } });
    expect(search.value).toBe('draft');
    fireEvent.click(close);
    fireEvent.keyDown(view.getByRole('dialog'), { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
    expect(loadPage).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(180));
    expect(loadPage).toHaveBeenCalledOnce();
    expect(close.disabled).toBe(true);
    fireEvent.click(close);
    expect(onClose).not.toHaveBeenCalled();
    await act(async () => {
      if (outcome === 'page') resolve({ records: [], total: 0, offset: 0, limit: 50 });
      else reject(new Error('query failed'));
    });
    expect(close.disabled).toBe(false);
    expect(headingClose.disabled).toBe(false);
    if (outcome === 'error') expect(view.getByText('query failed')).toBeDefined();
    fireEvent.click(close);
    expect(onClose).toHaveBeenCalledOnce();
  });
test('a retained filter prompt cancels the draft debounce; successful GET still relists once', async () => {
  vi.useFakeTimers();
  const f = retainedPromptFixture('Debounce');
  const fn = f.doc.functions[0]!;
  const page: AppPage = { records: [], total: 0, offset: 0, limit: 50 };
  const loadPage = vi.fn<(query: ExecuteQuery) => Promise<AppPage>>().mockResolvedValue(page);
  const onFilterPrompt = vi.fn();
  const props = {
    id: 'project',
    document: f.doc,
    fn,
    table: f.header,
    parameters: {},
    loadPage,
    onFilterPrompt,
    onClose: vi.fn(),
    onReturn: vi.fn(),
  };
  const view = render(
    <FunctionPrompt {...props} initialPage={page} initialFilters={{ 0: '2026', 1: '' }} />,
  );
  fireEvent.change(view.getByLabelText('検索条件 選択コード'), { target: { value: 'draft' } });
  act(() => vi.advanceTimersByTime(100));
  fireEvent.click(view.getByRole('button', { name: '選択コードを検索して選択' }));
  expect(onFilterPrompt).toHaveBeenCalledExactlyOnceWith('Debounce_PROJECT.CODE', {
    0: '2026',
    1: 'draft',
  });
  // The parent stays mounted until the real prompt response replaces its step.
  view.rerender(
    <FunctionPrompt {...props} initialPage={page} initialFilters={{ 0: '2026', 1: '' }} busy />,
  );
  await act(async () => vi.advanceTimersByTime(220));
  expect(loadPage).not.toHaveBeenCalled();
  // ScriptLauncher keys the returned parent by its new retained step ID.
  view.rerender(
    <FunctionPrompt
      key="returned-step"
      {...props}
      initialQuery={{ filters: '{"0":"2026","1":"A"}', parameters: '{}' }}
    />,
  );
  await act(async () => vi.advanceTimersByTime(220));
  expect(loadPage).toHaveBeenCalledOnce();
  expect(loadPage.mock.calls[0]![0].filters).toBe('{"0":"2026","1":"A"}');
  await act(async () => vi.advanceTimersByTime(220));
  expect(loadPage).toHaveBeenCalledOnce();
});

test.each([
  {
    button: '続きを読む',
    readAll: undefined,
    continuationUsesSubmittedFilters: true,
    queryMode: 'last submitted',
  },
  {
    button: '全件を読む',
    readAll: true,
    continuationUsesSubmittedFilters: true,
    queryMode: 'last submitted',
  },
  {
    button: '続きを読む',
    readAll: undefined,
    continuationUsesSubmittedFilters: false,
    queryMode: 'visible draft',
  },
])(
  '$button uses $queryMode filters while preserving the visible prompt draft',
  async ({ button, readAll, continuationUsesSubmittedFilters }) => {
    const f = retainedPromptFixture('ContinueDraft');
    const fn = f.doc.functions[0]!;
    const submittedFilters = JSON.stringify({ '0': '2026', '1': 'A' });
    const draftFilters = JSON.stringify({ '0': '2026', '1': 'unsent draft' });
    const page: AppPage = {
      records: [],
      total: 2,
      offset: 0,
      limit: 1,
      hasMore: true,
      pagedRead: true,
      loadedCount: 1,
      readCount: 1,
    };
    const loadPage = vi.fn<(query: ExecuteQuery) => Promise<AppPage>>().mockResolvedValue(page);
    const view = render(
      <FunctionPrompt
        id="project"
        document={f.doc}
        fn={fn}
        table={f.header}
        parameters={{}}
        loadPage={loadPage}
        initialPage={page}
        initialQuery={{ filters: submittedFilters, parameters: '{}' }}
        continuationUsesSubmittedFilters={continuationUsesSubmittedFilters}
        initialFilters={{ 0: '2026', 1: 'unsent draft' }}
        onClose={() => {}}
        onReturn={() => {}}
      />,
    );

    const filterDraft = view.getByLabelText('検索条件 選択コード') as HTMLInputElement;
    expect(filterDraft.value).toBe('unsent draft');
    await act(async () => {
      fireEvent.click(view.getByRole('button', { name: button }));
    });

    expect(loadPage).toHaveBeenCalledOnce();
    expect(loadPage.mock.calls[0]![0].filters).toBe(
      continuationUsesSubmittedFilters ? submittedFilters : draftFilters,
    );
    expect(loadPage.mock.calls[0]![0].more).toBe(true);
    expect(loadPage.mock.calls[0]![0].readAll).toBe(readAll);
    expect(filterDraft.value).toBe('unsent draft');
  },
);

test.each([
  { button: '続きを読む', readAll: undefined },
  { button: '全件を読む', readAll: true },
])(
  '$button uses the latest submitted filters after a successful explicit search',
  async ({ button, readAll }) => {
    vi.useFakeTimers();
    const f = retainedPromptFixture('LatestContinuation');
    const fn = f.doc.functions[0]!;
    const initialFilters = JSON.stringify({ '0': '2026', '1': 'A' });
    const latestFilters = JSON.stringify({ '0': '2026', '1': 'B' });
    const page: AppPage = {
      records: [],
      total: 2,
      offset: 0,
      limit: 1,
      hasMore: true,
      pagedRead: true,
      loadedCount: 1,
      readCount: 1,
    };
    const loadPage = vi.fn<(query: ExecuteQuery) => Promise<AppPage>>().mockResolvedValue(page);
    const props = {
      id: 'project',
      document: f.doc,
      fn,
      table: f.header,
      parameters: {},
      loadPage,
      continuationUsesSubmittedFilters: true,
      onClose: () => {},
      onReturn: () => {},
    };
    const view = render(
      <FunctionPrompt
        key="submitted-a"
        {...props}
        initialPage={page}
        initialQuery={{ filters: initialFilters, parameters: '{}' }}
        initialFilters={{ 0: '2026', 1: 'A' }}
      />,
    );

    fireEvent.change(view.getByLabelText('検索条件 選択コード'), { target: { value: 'B' } });
    fireEvent.click(view.getByRole('button', { name: '再検索' }));
    await act(async () => vi.advanceTimersByTime(220));
    expect(loadPage).toHaveBeenCalledOnce();
    expect(loadPage.mock.calls[0]![0].filters).toBe(latestFilters);
    expect(loadPage.mock.calls[0]![0].more).toBeUndefined();

    view.rerender(
      <FunctionPrompt
        key="submitted-b"
        {...props}
        initialPage={page}
        initialQuery={{ filters: latestFilters, parameters: '{}' }}
      />,
    );
    expect((view.getByLabelText('検索条件 選択コード') as HTMLInputElement).value).toBe('B');
    await act(async () => {
      fireEvent.click(view.getByRole('button', { name: button }));
    });
    expect(loadPage).toHaveBeenCalledTimes(2);
    expect(loadPage.mock.calls[1]![0].filters).toBe(latestFilters);
    expect(loadPage.mock.calls[1]![0].more).toBe(true);
    expect(loadPage.mock.calls[1]![0].readAll).toBe(readAll);
  },
);

for (const value of ['', 'invented'])
  test(`empty required prompt metadata omits only its disabled blank, preserving ${value || 'other blanks'} for server validation`, async () => {
    vi.useFakeTimers();
    const document = newDocument('runtime', 'Empty', 'Empty candidates');
    const table = newTable('Rows', 'Rows');
    table.fields = [newField('ID', 'ID')];
    table.keys = [{ type: 'PK', fields: ['ID'] }];
    const fn = newFunction('List', table, 'XF100');
    fn.attributes.InitialListing = 'F';
    fn.filters = ['Required empty', 'Optional empty', 'Required choice'].map((caption, index) => ({
      source: 'Rows.ID',
      caption,
      visible: true,
      options: index === 1 ? 'PROMPT_LIST1' : 'PROMPT_LIST2',
    }));
    document.tables = [table];
    document.functions = [fn];
    const loadPage = vi
      .fn<(query: ExecuteQuery) => Promise<AppPage>>()
      .mockResolvedValue({ records: [], total: 0, offset: 0, limit: 50 });
    const onClose = vi.fn();
    const view = render(
      <FunctionPrompt
        id="project"
        document={document}
        fn={fn}
        table={table}
        parameters={{}}
        initialFilters={{ 0: value, 1: '', 2: 'known' }}
        initialMetadata={{
          filterPromptLists: {
            0: { mode: 'required', source: 'kubun', items: [] },
            1: { mode: 'optional', source: 'kubun', items: [] },
            2: { mode: 'required', source: 'values', items: [{ value: 'known', label: 'Known' }] },
          },
        }}
        loadPage={loadPage}
        onClose={onClose}
        onReturn={() => {}}
      />,
    );
    expect((view.getByLabelText('検索条件 Required empty') as HTMLSelectElement).disabled).toBe(
      true,
    );
    expect((view.getByLabelText('検索条件 Optional empty') as HTMLSelectElement).disabled).toBe(
      false,
    );
    fireEvent.click(view.getByRole('button', { name: '検索' }));
    await act(async () => vi.advanceTimersByTime(180));
    expect(loadPage).toHaveBeenCalledOnce();
    const query = loadPage.mock.calls[0]![0] as { filters: string };
    expect(JSON.parse(query.filters)).toEqual(
      value ? { 0: value, 1: '', 2: 'known' } : { 1: '', 2: 'known' },
    );
    expect(view.queryByRole('alert')).toBeNull();
    fireEvent.click(view.getByRole('button', { name: '閉じて戻る' }));
    expect(onClose).toHaveBeenCalledOnce();
  });

for (const type of ['XF000', 'XF110', 'XF290', 'XF310', 'XF390'])
  test(`owning-frame prompt button accepts ${type} without list-only client validation/exchange`, () => {
    const f = retainedPromptFixture('Button');
    const target = f.doc.functions.find(
      (fn) => fn.type === (['XF290', 'XF390'].includes(type) ? 'XF000' : type),
    )!;
    target.type = type;
    const onInvoke = vi.fn();
    const read = vi.fn(() => {
      throw Error('client exchange is forbidden');
    });
    const onApply = vi.fn();
    const view = render(
      <PromptButton
        id="project"
        document={f.doc}
        caption="Field"
        options={`PROMPT_CALL(${target.id}),PROMPT_CALL_TO_PUT(Button_PROJECT.TITLE),PROMPT_CALL_TO_PUT_TO(INPUT)`}
        read={read}
        onApply={onApply}
        onInvoke={onInvoke}
      />,
    );
    const button = view.getByRole('button', { name: 'Fieldを検索して選択' }) as HTMLButtonElement;
    expect(button.disabled).toBe(false);
    fireEvent.click(button);
    expect(onInvoke).toHaveBeenCalledOnce();
    expect(read).not.toHaveBeenCalled();
    expect(onApply).not.toHaveBeenCalled();
  });

test('retained unsupported output prompt remains visible and disabled', () => {
  const f = retainedPromptFixture('Unavailable');
  f.picker.type = 'XF_FUTURE';
  const view = render(
    <PromptButton
      id="project"
      document={f.doc}
      caption="Field"
      options={`PROMPT_CALL(${f.picker.id})`}
      read={() => ''}
      onApply={() => {}}
      onInvoke={() => {}}
    />,
  );
  expect((view.getByRole('button') as HTMLButtonElement).disabled).toBe(true);
  expect(view.getByText(/XF_FUTURE/)).toBeDefined();
});

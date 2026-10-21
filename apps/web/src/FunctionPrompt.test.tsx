// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest';
import { newDocument, newField, newFunction, newTable, type AppPage } from '@xtea/model';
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
      exact: true,
    }) as HTMLButtonElement;
    const headingClose = view.getByRole('button', {
      name: '閉じる',
      exact: true,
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

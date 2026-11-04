// @vitest-environment jsdom
import { act } from 'react';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { newDocument, newField, newFunction, newTable } from '@xtea/model';
import { DefinitionScan } from './DefinitionScan';
const mocks = vi.hoisted(() => ({ resolvers: [] as ((value: unknown) => void)[] }));
vi.mock('./script-syntax', () => ({
  requestScriptSyntax: () => new Promise((resolve) => mocks.resolvers.push(resolve)),
}));
afterEach(() => {
  cleanup();
  mocks.resolvers.length = 0;
});
function fixture() {
  const document = newDocument('runtime', 'D', 'Document');
  const table = newTable('T', 'Table');
  table.fields = [newField('LABEL', 'Label')];
  const fn = newFunction('F', table, 'XF100');
  fn.attributes.FixedWhere = "LABEL = 'old'";
  fn.scripts = [
    { id: 'S', name: 'Script', text: 'var old=1;', event: 'BR', phase: '', attributes: {} },
  ];
  document.tables = [table];
  document.functions = [fn];
  const props = { document, externalRevision: 0, busy: false, onChange: vi.fn() };
  const view = render(<DefinitionScan {...props} />);
  function select(query: string, attribute: string) {
    fireEvent.change(view.getByLabelText('定義走査の検索文字列'), { target: { value: query } });
    const list = view.getByRole('list', { name: '定義走査の結果' });
    const button = [...list.querySelectorAll('button')].find((node) =>
      node.textContent?.includes(attribute),
    )!;
    fireEvent.click(button);
  }
  return { view, props, select };
}
test('direct SQL editing is staged, shows positioned reference/syntax errors and confirms valid text without script requests', async () => {
  const { view, props, select } = fixture();
  select('old', 'FixedWhere');
  const text = view.getByLabelText('走査結果の本文');
  fireEvent.change(text, { target: { value: 'missing=1' } });
  expect(props.onChange).not.toHaveBeenCalled();
  fireEvent.click(view.getByRole('button', { name: '本文の編集を確認' }));
  await waitFor(() => expect(view.getByRole('alert').textContent).toContain('位置 1'));
  expect(props.onChange).not.toHaveBeenCalled();
  fireEvent.change(text, { target: { value: "LABEL='new'" } });
  fireEvent.click(view.getByRole('button', { name: '本文の編集を確認' }));
  await waitFor(() => expect(props.onChange).toHaveBeenCalledTimes(1));
  expect(props.onChange.mock.calls[0]![0].functions[0].attributes.FixedWhere).toBe("LABEL='new'");
  expect(mocks.resolvers).toHaveLength(0);
});

test.each(['cancel', 'draft', 'busy', 'selection'])(
  'direct script confirmation discards a held verdict after %s',
  async (change) => {
    const { view, props, select } = fixture();
    select('var old', 'script:S');
    fireEvent.change(view.getByLabelText('走査結果の本文'), { target: { value: 'var fresh=1;' } });
    fireEvent.click(view.getByRole('button', { name: '本文の編集を確認' }));
    await waitFor(() => expect(mocks.resolvers).toHaveLength(1));
    if (change === 'cancel')
      fireEvent.click(view.getByRole('button', { name: '本文の編集をキャンセル' }));
    if (change === 'draft')
      view.rerender(
        <DefinitionScan {...props} document={{ ...props.document, name: 'changed' }} />,
      );
    if (change === 'busy') view.rerender(<DefinitionScan {...props} busy />);
    if (change === 'selection')
      fireEvent.change(view.getByLabelText('定義走査の検索文字列'), { target: { value: '' } });
    await act(async () => {
      mocks.resolvers[0]!({ kind: 'valid' });
    });
    expect(props.onChange).not.toHaveBeenCalled();
  },
);

test('RV-01 Web-only direct edits confirm with a visible compatibility notice', async () => {
  const { view, props, select } = fixture();
  select('var old', 'script:S');
  fireEvent.change(view.getByLabelText('走査結果の本文'), { target: { value: 'const modern=1;' } });
  fireEvent.click(view.getByRole('button', { name: '本文の編集を確認' }));
  await act(async () => {
    mocks.resolvers[0]!({ kind: 'web-only', message: 'native difference', line: 1, column: 1 });
  });
  expect(props.onChange).toHaveBeenCalledTimes(1);
  const document = props.onChange.mock.calls[0]![0];
  view.rerender(<DefinitionScan {...props} document={document} />);
  expect(view.queryByRole('alert')).toBeNull();
  expect(
    view.getAllByRole('status').some((node) => node.textContent?.includes('互換性の注意')),
  ).toBe(true);
  expect(document.functions[0].scripts[0].text).toBe('const modern=1;');
  fireEvent.change(view.getByLabelText('走査結果の本文'), { target: { value: 'var pending=;' } });
  expect(
    view.getAllByRole('status').some((node) => node.textContent?.includes('互換性の注意')),
  ).toBe(false);
  expect(props.onChange).toHaveBeenCalledTimes(1);
});

test('direct script unsupported verdict is distinct, and a later valid check publishes exactly once', async () => {
  const { view, props, select } = fixture();
  select('var old', 'script:S');
  const text = view.getByLabelText('走査結果の本文');
  fireEvent.change(text, { target: { value: 'for each(var x in y) {}' } });
  fireEvent.click(view.getByRole('button', { name: '本文の編集を確認' }));
  await act(async () => {
    mocks.resolvers[0]!({ kind: 'unsupported', message: 'original-valid', line: 1, column: 5 });
  });
  expect(view.getByRole('alert').textContent).toContain('Web実行未対応');
  expect(props.onChange).not.toHaveBeenCalled();
  fireEvent.change(text, { target: { value: 'var fresh=1;' } });
  fireEvent.click(view.getByRole('button', { name: '本文の編集を確認' }));
  await act(async () => {
    mocks.resolvers[1]!({ kind: 'valid' });
  });
  expect(props.onChange).toHaveBeenCalledTimes(1);
  expect(props.onChange.mock.calls[0]![0].functions[0].scripts[0].text).toBe('var fresh=1;');
});

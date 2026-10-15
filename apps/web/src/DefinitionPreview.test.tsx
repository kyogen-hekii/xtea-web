// @vitest-environment jsdom
import { cleanup, fireEvent, render, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { definitionPreviewFixture } from '../../../tests/fixtures/definition-preview';
import { DefinitionPreview } from './DefinitionPreview';
import { nativePreviewFixture } from '../../../tests/fixtures/definition-preview-native';
import { MetadataFilters } from './MetadataFilters';
import { ScreenStructure, ScreenTable } from './ScreenLayout';
import { AggregateRowAdditions } from './AggregateRowAdditions';
import { ExecutionBatch } from './ExecutionBatch';
import { rowAdditionFixture } from '../../../tests/fixtures/detail-row-add';
import type { AppAggregate, BatchDialog } from '@xtea/model';

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute('open');
  };
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test('preview tabs, hidden inspection, button keys and navigation have no network/storage or definition effects', () => {
  const f = definitionPreviewFixture();
  const before = JSON.stringify(f.definition);
  const fetch = vi.fn(() => {
    throw Error('preview must not perform IO');
  });
  vi.stubGlobal('fetch', fetch);
  const onNavigate = vi.fn();
  const view = render(
    <DefinitionPreview
      document={f.document}
      fn={f.form}
      onNavigate={onNavigate}
      onClose={() => {}}
    />,
  );
  expect(view.container.querySelector('[data-preview-source$=".SECRET"]')).toBeNull();
  fireEvent.click(view.getByRole('tab', { name: '第二タブ' }));
  fireEvent.click(view.getByLabelText('非表示項目を検査'));
  expect(view.container.querySelector('[data-preview-source$=".SECRET"]')).not.toBeNull();
  fireEvent.keyDown(view.getByRole('dialog'), { key: 'F12' });
  expect(view.getByRole('status').textContent).toContain('CALL(Preview_LIST)');
  fireEvent.click(view.getByRole('button', { name: 'このタブを編集' }));
  expect(onNavigate).toHaveBeenCalledWith('tabs[2]');
  expect(fetch).not.toHaveBeenCalled();
  expect(JSON.stringify(f.definition)).toBe(before);
});

test('native XF310 has one detail projection, valid navigation, and no false missing-field diagnostic', () => {
  const f = nativePreviewFixture();
  const navigate = vi.fn();
  const view = render(
    <DefinitionPreview
      document={f.document}
      fn={f.aggregate}
      onNavigate={navigate}
      onClose={() => {}}
    />,
  );
  expect(view.container.querySelectorAll('[data-preview-source="D.ID"]')).toHaveLength(1);
  expect(view.container.querySelectorAll('[data-preview-source="D.NOTE"]')).toHaveLength(1);
  expect(view.queryByText(/参照先の項目がありません/)).toBeNull();
  fireEvent.click(view.container.querySelector('[data-preview-source="D.NOTE"] button')!);
  expect(navigate).toHaveBeenCalledWith('details[detail].columns[2]');
});

test('legacy batch recovery is rendered only on edit, explicit empty canonical fields override it', () => {
  const f = nativePreviewFixture();
  delete f.batch.batchFields;
  const view = render(
    <DefinitionPreview
      document={f.document}
      fn={f.batch}
      onNavigate={() => {}}
      onClose={() => {}}
    />,
  );
  expect(view.container.querySelector('[data-preview-source="B.NOTE"]')).toBeNull();
  fireEvent.change(view.getByLabelText('プレビュー段階'), { target: { value: 'edit' } });
  expect(view.container.querySelectorAll('[data-preview-source="B.NOTE"]')).toHaveLength(1);
  f.batch.batchFields = [];
  view.rerender(
    <DefinitionPreview
      document={f.document}
      fn={f.batch}
      onNavigate={() => {}}
      onClose={() => {}}
    />,
  );
  expect(view.container.querySelector('[data-preview-source="B.NOTE"]')).toBeNull();
});

test('filter margins and structure geometry are shared with runtime without fetching data', () => {
  const f = nativePreviewFixture();
  const view = render(
    <>
      <DefinitionPreview
        document={f.document}
        fn={f.batch}
        onNavigate={() => {}}
        onClose={() => {}}
      />
      <MetadataFilters
        id="unused"
        document={f.document}
        table={f.document.tables.find((t) => t.id === 'D')!}
        fields={f.batch.filters}
        values={{}}
        onChange={() => {}}
      />
    </>,
  );
  const preview = view.container.querySelector<HTMLElement>('[data-preview-path="filters[1]"]')!;
  const runtime = view.container.querySelector<HTMLElement>('.metadata-filters .record-field')!;
  expect(preview.style.marginInlineStart).toBe('40px');
  expect(runtime.style.marginInlineStart).toBe(preview.style.marginInlineStart);
  view.unmount();
  const frames = render(
    <>
      <ScreenStructure document={f.document} fn={f.tree} preview>
        draft
      </ScreenStructure>
      <ScreenStructure document={f.document} fn={f.tree}>
        runtime
      </ScreenStructure>
      <ScreenTable document={f.document} table="D" columns={f.batch.columns}>
        <table>
          <tbody>
            <tr>
              <td>one</td>
              <td>two</td>
            </tr>
          </tbody>
        </table>
      </ScreenTable>
    </>,
  );
  expect(
    [...frames.container.querySelectorAll<HTMLElement>('aside')].map((aside) => aside.style.width),
  ).toEqual(['240px', '240px']);
  expect(frames.container.querySelector('.screen-table style')?.textContent).toContain(
    'grid-template-columns: 400px',
  );
  expect(frames.container.querySelector('.screen-table style')?.textContent).toContain(
    'grid-row: 2 / span 2',
  );
});

test('RV05: candidate runtime shares preview grid, captions and visibility without changing selection/cancel', () => {
  const f = rowAdditionFixture('CandidateLayout');
  const list = f.edit.addRowList!;
  list.columns[0]!.options = 'WIDTH(400)';
  list.columns[0]!.caption = '';
  f.source.fields.find((field) => field.id === 'NAME')!.attributes.ColumnName = '候補列名';
  list.columns[1]!.options = 'VERTICAL,WIDTH(400),ROWS(2),CAPTION(候補分類)';
  list.columns[1]!.caption = '';
  list.columns.push(
    { source: f.source.id + '.STATE', caption: '秘匿列', options: 'HIDDEN', visible: true },
    { source: f.source.id + '.QTY', caption: '非表示列', options: '', visible: false },
  );
  const row = {
    key: { CODE: 'P0' },
    revision: 'candidate',
    values: { [list.columns[0]!.source]: '候補0', [list.columns[1]!.source]: '分類0' },
  };
  const snapshot: AppAggregate = {
    header: { key: f.key, revision: 'header', values: {} },
    detailId: 'lines',
    rows: [],
    revision: 'aggregate',
    definitionRevision: 1,
    rowAddition: { draft: { header: {}, rows: [] }, offerId: 'offer', candidates: [row] },
  };
  const request = vi.fn();
  const view = render(
    <>
      <DefinitionPreview
        document={f.document}
        fn={f.edit}
        onNavigate={() => {}}
        onClose={() => {}}
      />
      <AggregateRowAdditions
        id="unused"
        document={f.document}
        fn={f.edit}
        snapshot={snapshot}
        headerKey={f.key}
        draft={{ header: {}, rows: [] }}
        disabled={false}
        onApply={() => {}}
        onPending={() => {}}
        retainedRequest={request}
      />
    </>,
  );
  fireEvent.click(view.getByLabelText('行追加候補の画面を確認'));
  const preview = view.container.querySelector<HTMLElement>('.preview-columns')!;
  const candidate = view.baseElement.querySelector<HTMLElement>('.aggregate-candidate-values')!;
  expect(candidate).not.toBeNull();
  expect(candidate.style.gridTemplateColumns).toBe(preview.style.gridTemplateColumns);
  expect(candidate.style.gridTemplateColumns).toBe('400px');
  expect(candidate.style.gridTemplateRows).toBe(preview.style.gridTemplateRows);
  const cells = [...candidate.querySelectorAll<HTMLElement>(':scope > span')];
  const previewCells = [...preview.querySelectorAll<HTMLElement>(':scope > [data-preview-source]')];
  expect(cells.map((cell) => [cell.style.gridColumn, cell.style.gridRow])).toEqual(
    previewCells.map((cell) => [cell.style.gridColumn, cell.style.gridRow]),
  );
  expect(cells.map((cell) => cell.querySelector('strong')!.textContent)).toEqual([
    '候補列名',
    '候補分類',
  ]);
  expect(candidate.textContent).not.toMatch(/秘匿列|非表示列/);
  const runtime = within(view.getByRole('dialog', { name: '行追加候補' }));
  fireEvent.click(runtime.getByRole('checkbox', { name: '候補 P0' }));
  expect(runtime.getByRole('status').textContent).toContain('1行を選択');
  expect(request).not.toHaveBeenCalled();
  fireEvent.click(runtime.getByRole('button', { name: '追加を取り消す' }));
  expect(request).toHaveBeenCalledWith(
    expect.objectContaining({ action: 'cancel', offerId: 'offer' }),
  );
});

test('RV07: candidate preview and runtime share Position order, Number aliases and actions through enabled controls', async () => {
  const f = rowAdditionFixture('CandidateButtons');
  f.edit.addRowList!.buttons = [
    { caption: '旧選択', action: 'ADD_SELECTED', number: '6', position: 4 },
    { caption: '選択', action: 'ADD_SELECTED', number: '8', position: 4 },
    { caption: '取消', action: 'EXIT', number: '2', position: 1 },
    { caption: '未対応', action: 'OUTPUT', number: '9', position: 5 },
  ];
  const before = JSON.stringify(f.definition);
  const close = vi.fn();
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  const draft = render(
    <DefinitionPreview document={f.document} fn={f.edit} onNavigate={() => {}} onClose={close} />,
  );
  fireEvent.click(draft.getByLabelText('行追加候補の画面を確認'));
  const capture = (root: HTMLElement) =>
    [...root.querySelectorAll<HTMLElement>('[data-function-button]')].map((button) => ({
      id: button.dataset.functionButton,
      position: button.dataset.buttonPosition,
      keys: button.getAttribute('aria-keyshortcuts'),
    }));
  const expected = [
    { id: '2', position: '1', keys: 'F2' },
    { id: '1', position: '4', keys: 'F6 F8' },
    { id: '3', position: '5', keys: 'F9' },
  ];
  expect(capture(draft.getByRole('dialog'))).toEqual(expected);
  expect(draft.queryByRole('button', { name: '動作の説明: 旧選択' })).toBeNull();
  fireEvent.keyDown(draft.getByRole('dialog'), { key: 'F8' });
  expect(draft.getByRole('status').textContent).toContain('選択 / ADD_SELECTED');
  fireEvent.keyDown(draft.getByRole('dialog'), { key: 'F2' });
  expect(draft.getByRole('status').textContent).toContain('取消 / EXIT');
  fireEvent.keyDown(draft.getByRole('dialog'), { key: 'F9' });
  expect(draft.getByRole('status').textContent).toContain('未対応の候補操作です: OUTPUT');
  expect(
    draft.getByRole('button', { name: '動作の説明: 未対応' }).parentElement!.textContent,
  ).toContain('実行時は利用不可');
  expect(close).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
  expect(JSON.stringify(f.definition)).toBe(before);
  draft.unmount();
  const snapshot: AppAggregate = {
    header: { key: f.key, revision: 'header', values: {} },
    detailId: 'lines',
    rows: [],
    revision: 'aggregate',
    definitionRevision: 1,
    rowAddition: {
      draft: { header: {}, rows: [] },
      offerId: 'offer',
      candidates: [{ key: { CODE: 'P0' }, revision: 'candidate', values: {} }],
    },
  };
  const request = vi.fn(async () => undefined);
  const view = render(
    <AggregateRowAdditions
      id="unused"
      document={f.document}
      fn={f.edit}
      snapshot={snapshot}
      headerKey={f.key}
      draft={{ header: {}, rows: [] }}
      disabled={false}
      onApply={() => {}}
      onPending={() => {}}
      retainedRequest={request}
    />,
  );
  const dialog = view.getByRole('dialog', { name: '行追加候補' });
  const runtime = within(dialog);
  expect(capture(dialog)).toEqual(expected);
  expect(runtime.queryByRole('button', { name: '旧選択' })).toBeNull();
  expect(runtime.getByRole('button', { name: '未対応' }).hasAttribute('disabled')).toBe(true);
  fireEvent.keyDown(dialog, { key: 'F9' });
  fireEvent.keyDown(dialog, { key: 'F8' }); // no selected rows: same disabled control as pointer
  expect(request).not.toHaveBeenCalled();
  fireEvent.click(runtime.getByRole('checkbox'));
  for (const key of ['F8', 'F6']) {
    fireEvent.keyDown(dialog, { key });
    expect(request).toHaveBeenLastCalledWith(
      expect.objectContaining({
        action: 'select',
        offerId: 'offer',
        selections: [{ key: { CODE: 'P0' }, revision: 'candidate' }],
      }),
    );
    await waitFor(() =>
      expect(runtime.getByRole('button', { name: '選択' }).hasAttribute('disabled')).toBe(false),
    );
  }
  expect(request).toHaveBeenCalledTimes(2);
  fireEvent.keyDown(dialog, { key: 'F2' });
  expect(request).toHaveBeenLastCalledWith(
    expect.objectContaining({ action: 'cancel', offerId: 'offer' }),
  );
  await waitFor(() =>
    expect(runtime.getByRole('button', { name: '取消' }).hasAttribute('disabled')).toBe(false),
  );
});

test('RV06: XF110 select/edit headers and input labels share preview CAPTION, ColumnName and Name fallbacks', () => {
  const f = nativePreviewFixture();
  const detail = f.document.tables.find((table) => table.id === 'D')!;
  detail.fields.find((field) => field.id === 'ID')!.attributes.ColumnName = 'Detail column';
  detail.fields.find((field) => field.id === 'NOTE')!.attributes.ColumnName = 'Not the option';
  f.batch.columns[1]!.options += ',CAPTION(Option note)';
  f.batch.columns.push(
    { source: 'H.TEXT', caption: '', options: '', visible: true },
    { source: 'D.HID', caption: 'Authored link', options: 'CAPTION(Not canonical)', visible: true },
  );
  const row = {
    key: { HID: 'A', ID: '1' },
    revision: 'row',
    values: { 'D.ID': '1', 'D.NOTE': 'note', 'H.TEXT': 'header', 'D.HID': 'A' },
  };
  const dialog: BatchDialog = {
    kind: 'batch',
    functionId: f.batch.id,
    stage: 'main',
    title: 'Runtime batch',
    message: '',
    options: [],
    fields: [],
    parameters: {},
    filters: {},
    selected: [],
    rows: [row],
    editOffset: 0,
    editable: [{}],
    lists: [{}],
    choices: {},
    metadata: {},
    buttons: [],
    dependencies: [],
    page: { records: [row], total: 1, offset: 0, limit: 50 },
  };
  const reply = vi.fn();
  const content = () => (
    <>
      <DefinitionPreview
        document={f.document}
        fn={f.batch}
        onNavigate={() => {}}
        onClose={() => {}}
      />
      <ExecutionBatch
        id="unused"
        document={f.document}
        dialog={dialog}
        busy={false}
        error=""
        onReply={reply}
      />
    </>
  );
  const view = render(content());
  const expected = ['Detail column', 'Option note', 'Header text', 'Authored link'];
  for (const stage of ['main', 'edit'] as const) {
    dialog.stage = stage;
    view.rerender(content());
    fireEvent.change(view.getByLabelText('プレビュー段階'), { target: { value: stage } });
    const preview = within(view.getByRole('region', { name: '配置 一覧の表示項目' }));
    const runtime = within(view.getByRole('dialog', { name: 'Runtime batch' }));
    expect(
      preview.getAllByRole('button').map((button) => button.querySelector('span')!.textContent),
    ).toEqual(expected);
    expect(
      runtime
        .getAllByRole('columnheader')
        .slice(stage === 'main' ? 2 : 1)
        .map((header) => header.textContent),
    ).toEqual(expected);
    if (stage === 'main') {
      fireEvent.click(runtime.getByRole('button', { name: 'Option note' }));
      expect(reply).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'batchSort',
          query: expect.objectContaining({ sort: 'D.NOTE' }),
        }),
      );
    } else {
      expect(runtime.getByLabelText('1行 Option note')).toBeDefined();
      expect(runtime.getByLabelText('1行 Detail column')).toBeDefined();
    }
  }
  // Dynamic lists and prompt actions keep source-based dispatch, while exposing the same caption.
  dialog.lists = [{ 'D.NOTE': [{ label: 'note', key: { ID: 'choice' } }] }];
  dialog.editable = [{ 'D.NOTE': true }];
  f.batch.columns[1]!.options += ',PROMPT_CALL(AGG)';
  view.rerender(content());
  const runtime = within(view.getByRole('dialog', { name: 'Runtime batch' }));
  fireEvent.change(runtime.getByRole('combobox', { name: '1行 Option note' }), {
    target: { value: '0' },
  });
  expect(reply).toHaveBeenLastCalledWith(
    expect.objectContaining({ action: 'batchList', source: 'D.NOTE', choice: 0 }),
  );
  fireEvent.click(runtime.getByRole('button', { name: '1行 Option noteを検索して選択' }));
  expect(reply).toHaveBeenLastCalledWith(
    expect.objectContaining({ action: 'batchCellPrompt', source: 'D.NOTE' }),
  );
});

test('batch stages and aggregate buttons use runtime dispatch, not the list action interpreter', () => {
  const f = definitionPreviewFixture();
  f.form.type = 'XF110';
  f.form.filters = [f.form.fields[1]!];
  f.form.attributes.BatchTable = f.table.id;
  f.form.batchFields = [f.form.fields[0]!];
  f.form.buttons = [
    { action: 'NEXT', caption: '次へ', number: '6', position: 0 },
    { action: 'PREV', caption: '前へ', number: '6', position: 1 },
  ];
  const view = render(
    <DefinitionPreview
      document={f.document}
      fn={f.form}
      onNavigate={() => {}}
      onClose={() => {}}
    />,
  );
  expect(view.getByRole('region', { name: '配置 検索項目' })).toBeDefined();
  expect(view.queryByRole('region', { name: '配置 バッチ項目' })).toBeNull();
  expect(view.container.querySelector('[data-function-button="0"]')).not.toBeNull();
  fireEvent.change(view.getByLabelText('プレビュー段階'), { target: { value: 'edit' } });
  expect(view.queryByRole('region', { name: '配置 検索項目' })).toBeNull();
  expect(view.getByRole('region', { name: '配置 バッチ項目' })).toBeDefined();
  expect(view.container.querySelector('[data-function-button="0"]')).toBeNull();
  expect(view.container.querySelector('[data-function-button="1"]')).not.toBeNull();
});

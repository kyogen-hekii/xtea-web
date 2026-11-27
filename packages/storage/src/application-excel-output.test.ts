import { afterEach, expect, test } from 'vitest';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { excelOutputFixture } from '../../../tests/fixtures/excel-output';
import { readXlsx, readXlsxEntries, readXlsxStrings } from '../../../tests/fixtures/read-xlsx';
import { nativeExcelOutputFixture } from '../../../tests/fixtures/native-excel-output';
import batchDateReference from '../../../docs/inventory/driver-batch-date-export-1118-reference.json';
import {
  excelOutputSchema,
  newField,
  newFunction,
  newTable,
  type AggregateWrite,
  type ApplicationDefinition,
  type ProjectAsset,
} from '@xtea/model';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import { inspectO09Xlsx } from '../../../tests/fixtures/o09-output-inspection';
import { ProjectStore } from './index';
import { excelWorkbook } from './excel-workbook';
import { applicationExcelOutput } from './application-excel-output';
const stores: { store: ProjectStore; path: string; id?: string; execution?: string }[] = [];
afterEach(async () => {
  for (const entry of stores.splice(0)) {
    if (entry.id && entry.execution)
      await entry.store.cancelExecution(entry.id, entry.execution, 'owner');
    // The workspace Session keeps its SQLite handle after cancelling a run.
    await entry.store.closeExecutions();
    rmSync(entry.path, { recursive: true, force: true });
  }
});
type OutputFixture = Omit<ReturnType<typeof excelOutputFixture>, 'definition'> & {
  definition: ApplicationDefinition;
};
async function setup(
  type: string,
  prefix = 'Catalog',
  configure?: (model: OutputFixture) => void,
  assets: ProjectAsset[] = [],
  workspaceRoots = false,
) {
  const m: OutputFixture = excelOutputFixture(prefix, type),
    path = mkdtempSync(join(tmpdir(), 'xtea-excel-'));
  configure?.(m);
  const store = new ProjectStore(path);
  if (workspaceRoots) store.enableSessionWorkspaceRoots();
  const cleanup = { store, path, id: '', execution: '' };
  stores.push(cleanup);
  const id = store.create({ name: prefix }).id;
  store.saveApplication(id, 0, m.definition);
  store.applyApplication(id, 1, m.document.id);
  assets.forEach((asset, revision) => store.putAsset(id, revision, asset));
  for (const values of m.headers)
    store.writeApplicationRecord(id, m.form.id, 'create', { definitionRevision: 1, values });
  for (const values of m.lines)
    store.writeApplicationRecord(id, m.lineForm.id, 'create', { definitionRevision: 1, values });
  let state = await store.startExecution(
    id,
    m.root.id,
    { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
    'owner',
  );
  cleanup.id = id;
  cleanup.execution = state.id;
  if (type === 'XF100') store.queryExecution(id, state.id, state.pending!.stepId, {}, 'owner');
  const output = (input = {}) =>
    store.outputExecutionExcel(
      id,
      state.id,
      excelOutputSchema.parse({
        stepId: state.pending!.stepId,
        source: type === 'XF200' ? 'definition-0' : '0',
        values: {},
        ...input,
      }),
      'owner',
    );
  const reply = async (input = {}) => {
    state = await store.replyExecution(
      id,
      state.id,
      { stepId: state.pending!.stepId, values: {}, cancel: false, ...input },
      'owner',
    );
    return state;
  };
  return { ...m, id, store, output, reply, state: () => state };
}

test.each(['XF100', 'XF200', 'XF300', 'XF310', 'XF110'])(
  'real XLSX from retained %s: Unicode, structure, exact values, no formula, no commit, repeat and parent survival',
  async (type) => {
    const m = await setup(type);
    const state = structuredClone(m.state());
    const output = m.output();
    const files = readXlsx(output.bytes),
      sheet = files['xl/worksheets/sheet1.xml']!;
    expect(files['[Content_Types].xml']).toContain('spreadsheetml.sheet.main+xml');
    expect(files['xl/workbook.xml']).toContain(type + ' 出力確認');
    expect(sheet).not.toContain('hidden-one');
    expect(sheet).not.toContain('非表示');
    if (['XF300', 'XF310'].includes(type)) {
      expect(sheet).toContain('日本語\n二行目');
      expect(sheet).toContain('明細名');
      expect(sheet.indexOf('+CMD|unsafe')).toBeLessThan(sheet.indexOf('一番'));
      expect(sheet).toContain('mergeCell ref="A1:B1"');
    } else {
      // XF100:1877–1878 / XF200 numeric export: numeric double, not exact text.
      expect(sheet).toContain('t="n"><v>1000000000000000000</v>');
      expect(sheet).toContain('2026-10-01');
      if (type !== 'XF200') {
        expect(sheet).toContain('=HYPERLINK(&quot;https://evil.test&quot;,&quot;click&quot;)');
        expect(sheet.indexOf('002')).toBeLessThan(sheet.indexOf('001'));
        expect(sheet).toContain('t="n"><v>1234.5</v>');
        expect(sheet).toContain('width="30"');
      } else expect(sheet).toContain('mergeCell ref="C1:I1"');
    }
    expect(Object.values(files).join('')).not.toMatch(/<f[ >]|<hyperlink|TargetMode="External"/);
    if (type !== 'XF200') expect(files['xl/styles.xml']).toContain('#,##0.00');
    expect(m.output().bytes).toEqual(output.bytes);
    expect(m.state()).toEqual(state);
    expect(m.state().commits).toBe(0);
    const completed = await m.reply({ cancel: true });
    expect(completed.status, completed.error).toBe('completed');
    expect(completed.result?.SURVIVES).toBe('yes');
    expect(() =>
      m.store.outputExecutionExcel(
        m.id,
        completed.id,
        { stepId: state.pending!.stepId, source: '0', values: {} },
        'owner',
      ),
    ).toThrow('終了');
  },
);

test.each(['XF100', 'XF200', 'XF300', 'XF310', 'XF110'])(
  'label, heading, remarks and sequence cells keep the original number formats (%s)',
  async (type) => {
    const m = await setup(type);
    const cells = inspectO09Xlsx(m.output().bytes).cells;
    // Every owner's label/heading styles set no data format (XF100:1669/1681,
    // XF110:1509/1521/1532 and SubList:2229–2261, XF200:1881, XF300:2761,
    // XF310:3119), so those cells are General — not text (@) like data cells.
    if (type === 'XF200') {
      expect(cells.A1).toMatchObject({ type: 'string', format: 'General' });
      expect(cells.B1).toMatchObject({ type: 'blank', format: 'General' });
      // XF200:1965: the field data cell keeps the original's text (@) format.
      expect(cells.C1!.format).toBe('@');
      expect(Object.values(cells).some((c) => c.format === 'General')).toBe(true);
    } else {
      const heading = Object.entries(cells).find(([, c]) => c.value === 'No.')!;
      expect(heading[1]).toMatchObject({ type: 'string', format: 'General' });
      if (type === 'XF110') {
        // XF110:1532–1549: the check-box heading/marks cells are General too.
        const marks = 'B' + heading[0].slice(1);
        expect(cells[marks]!.format).toBe('General');
        expect(cells['B' + (Number(heading[0].slice(1)) + 1)]!.format).toBe('General');
      }
      // Sequence data cells: XF100:1761 and XF110 main-list :1635 use styleRowNumber
      // (###0); the XF110 SubList edit stage (:2370), XF300 (:2894) and XF310 (:3252)
      // use styleDataInteger (#,##0) — the SubList case is compared by the O09 reader.
      const sequence = cells['A' + (Number(heading[0].slice(1)) + 1)]!;
      expect(sequence).toMatchObject({
        type: 'number',
        format: type === 'XF110' ? '###0' : type === 'XF100' ? '###0' : '#,##0',
      });
      if (type === 'XF100' || type === 'XF110') {
        // XF100:1784–1786 / XF110:1668–1670: the remarks style sets only a font → General.
        const remarks = Object.values(cells).find((c) => c.value.startsWith('検索条件:'))!;
        expect(remarks.format).toBe('General');
      }
    }
    await m.reply({ cancel: true });
  },
);

test('RV-KUBUN-03 XLSX record output resolves NBSP-wrapped KUBUN codes and saves the selected value', async () => {
  const path = mkdtempSync(join(tmpdir(), 'xtea-excel-'));
  const store = new ProjectStore(path);
  const cleanup = { store, path, id: '', execution: '' };
  stores.push(cleanup);
  const model: OutputFixture = excelOutputFixture('KubunNbsp', 'XF200');
  const codes = newTable('KubunNbsp_Codes', '区分');
  codes.fields = [
    { ...newField('IDUSERKUBUN', '区分ID'), size: 16, nullable: false },
    { ...newField('KBUSERKUBUN', 'コード'), size: 8, nullable: false },
    { ...newField('TXUSERKUBUN', '名称'), size: 60, nullable: false },
    { ...newField('SQLIST', '並び順'), type: 'INTEGER', size: 8, nullable: false },
  ];
  codes.keys = [{ type: 'PK', fields: ['IDUSERKUBUN', 'KBUSERKUBUN'] }];
  model.document.tables.push(codes);
  model.document.attributes.UserVariantsTable = codes.id;
  model.header.fields.push({
    ...newField('STATUS', '状態'),
    size: 8,
    nullable: true,
    attributes: { TypeOptions: 'KUBUN(STAT)' },
  });
  model.target.fields.push({
    source: model.header.id + '.STATUS',
    caption: '状態',
    options: '',
    visible: true,
  });
  // An EDIT button gives the record dialog a save action for the selected value.
  model.target.buttons.push({ action: 'EDIT', caption: '保存', number: '8', position: 5 });
  const codesEdit = newFunction('KubunNbsp_CodesEdit', codes, 'XF200');
  model.document.functions.push(codesEdit);
  const id = store.create({ name: 'KubunNbsp' }).id;
  store.saveApplication(id, 0, model.definition);
  store.applyApplication(id, 1, model.document.id);
  cleanup.id = id;
  // Seed the candidates before the business records. The original reads them
  // through getValueOf + String.trim (XF100:3263): Java trim keeps the NBSPs, so
  // the two codes stay distinct; under the old JavaScript trim they collapsed
  // onto "A" and the record form was refused before it could open.
  for (const [code, label, order] of [
    ['A', 'Alpha', '10'],
    [' \t\u00a0A\u00a0 ', 'Nbsp Alpha', '20'],
  ] as const)
    store.writeApplicationRecord(id, codesEdit.id, 'create', {
      definitionRevision: 1,
      values: { IDUSERKUBUN: 'STAT', KBUSERKUBUN: code, TXUSERKUBUN: label, SQLIST: order },
    });
  for (const values of model.headers)
    store.writeApplicationRecord(id, model.form.id, 'create', { definitionRevision: 1, values });
  let state = await store.startExecution(
    id,
    model.root.id,
    { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
    'owner',
  );
  cleanup.execution = state.id;
  const output = (input = {}) =>
    store.outputExecutionExcel(
      id,
      state.id,
      excelOutputSchema.parse({
        stepId: state.pending!.stepId,
        source: 'definition-0',
        values: {},
        ...input,
      }),
      'owner',
    );
  const reply = async (input = {}) => {
    state = await store.replyExecution(
      id,
      state.id,
      { stepId: state.pending!.stepId, values: {}, cancel: false, ...input },
      'owner',
    );
    return state;
  };
  const source = model.header.id + '.STATUS';
  const dialog = state.pending!.dialog;
  if (dialog.kind !== 'record') throw Error('record expected');
  expect(dialog.choices[source]!.items).toEqual([
    { value: 'A', label: 'Alpha' },
    { value: '\u00a0A\u00a0', label: 'Nbsp Alpha' },
  ]);
  // The XLSX business cell shows the label of the NBSP-wrapped code, not of "A".
  // (The invisible SECRET field is skipped, so STATUS is the fifth output row.)
  const cells = inspectO09Xlsx(output({ values: { [source]: '\u00a0A\u00a0' } }).bytes).cells;
  expect(cells.C5).toMatchObject({ type: 'string', value: 'Nbsp Alpha', format: '@' });
  // The selected NBSP code is a saveable value and persists exactly.
  const saved = await reply({ action: 'save', values: { [source]: '\u00a0A\u00a0' } });
  expect(saved.status, saved.error).toBe('completed');
  expect(store.applicationRecord(id, model.form.id, { ID: '001' }, 'owner').values[source]).toBe(
    '\u00a0A\u00a0',
  );
});

test.each(['Stockroom', 'Volunteer'])(
  'unrelated definitions export unsaved XF200 input, dynamic presentation, not stale SQL: %s',
  async (prefix) => {
    const m = await setup('XF200', prefix),
      before = structuredClone(m.state());
    const dialog = m.state().pending!.dialog;
    if (dialog.kind !== 'record') throw new Error('record expected');
    // Rule presentation is part of the retained offer, not read from the database at OUTPUT time.
    dialog.controls[m.header.id + '.TITLE']!.color = 'red';
    dialog.captions = { [m.header.id + '.TITLE']: '現在の見出し' };
    const values = { [m.header.id + '.ID']: '00009', [m.header.id + '.TITLE']: '@SUM(1)\n未保存' };
    const result = m.output({ values });
    const files = readXlsx(result.bytes),
      xml = files['xl/worksheets/sheet1.xml']!;
    expect(xml).toContain('00009');
    expect(xml).toContain('@SUM(1)\n未保存');
    expect(xml).toContain('現在の見出し');
    expect(files['xl/styles.xml']).toContain('FFFF0000');
    expect(result.warnings).toHaveLength(1);
    expect(dialog.values).toEqual((before.pending!.dialog as typeof dialog).values);
    await m.reply({ cancel: true });
    expect(
      m.store.applicationRecord(m.id, m.form.id, { ID: '001' }, 'owner').values[
        m.header.id + '.TITLE'
      ],
    ).toBe('日本語\n二行目');
  },
);

test.each(['XF200', 'XF300', 'XF310'])(
  '%s OUTPUT rejects disabled/overwritten final slots without consuming the offer or writing data',
  async (type) => {
    const m = await setup(type, 'OutputControls' + type, (model) => {
      const buttons = type === 'XF300' ? model.target.details[0]!.buttons : model.target.buttons;
      buttons.splice(
        0,
        buttons.length,
        { caption: 'Old output', action: 'OUTPUT', number: '2', position: 4 },
        { caption: 'Blocked output', action: 'OUTPUT', number: '6', position: 4 },
        { caption: 'Allowed output', action: 'OUTPUT', number: '7', position: 1 },
      );
      model.root.scripts[0]!.text =
        "instance.parmMap.put('DISABLED_BUTTON_LIST','6');" + model.root.scripts[0]!.text;
      if (type === 'XF310')
        model.target.scripts = [
          {
            id: 'restrictions',
            name: '',
            event: 'BU',
            phase: 'AS()',
            attributes: {},
            text: `if(${model.header.id}_TITLE.value==='blocked') instance.parmMap.put('DISABLED_BUTTON_LIST','6,7');`,
          },
        ];
    });
    const state = structuredClone(m.state());
    const prefix = type === 'XF200' ? 'definition-' : '';
    const dialog = m.state().pending!.dialog;
    const buttons = 'buttons' in dialog ? dialog.buttons! : [];
    expect(buttons.find((b) => b.id === prefix + '0')).toBeUndefined();
    expect(buttons.find((b) => b.id === prefix + '1')!.enabled).toBe(false);
    expect(buttons.find((b) => b.id === prefix + '2')!.enabled).toBe(true);
    for (const source of [prefix + '0', prefix + '1', 'missing']) {
      expect(() => m.output({ source })).toThrow('OUTPUT');
      expect(m.state()).toEqual(state);
    }
    expect(
      m
        .output({ source: prefix + '2' })
        .bytes.subarray(0, 2)
        .toString(),
    ).toBe('PK');
    expect(m.state()).toEqual(state);
    if (dialog.kind === 'aggregate') {
      const s = dialog.snapshot;
      const checked = await m.reply({
        action: 'check',
        aggregate: {
          definitionRevision: s.definitionRevision,
          key: s.header.key,
          revision: s.revision,
          offerRevision: s.offerRevision,
          header: {
            ...Object.fromEntries(
              Object.entries(s.header.values).filter(([key]) =>
                m.header.fields.some((field) => field.id === key),
              ),
            ),
            TITLE: 'blocked',
          },
          rows: s.rows.map((r) => ({
            operation: 'update',
            key: r.key,
            revision: r.revision,
            values: Object.fromEntries(
              Object.entries(r.values).filter(([key]) =>
                m.detail.fields.some((field) => field.id === key),
              ),
            ),
          })),
        },
      });
      expect(checked.pending!.dialog.kind).toBe('aggregate');
      if (checked.pending!.dialog.kind === 'aggregate')
        expect(checked.pending!.dialog.message).toContain('まだ保存');
      const afterCheck = structuredClone(m.state());
      expect(() => m.output({ source: prefix + '2' })).toThrow('OUTPUT');
      expect(m.state()).toEqual(afterCheck);
    }
    await m.reply({ cancel: true });
    expect(
      m.store.applicationRecord(m.id, m.form.id, { ID: '001' }, 'owner').values[
        m.header.id + '.TITLE'
      ],
    ).toBe('日本語\n二行目');
  },
);

test('ownership, project, button and stale-step checks fail closed; serializer errors leave the frame intact', async () => {
  const m = await setup('XF200'),
    state = m.state(),
    input = { stepId: state.pending!.stepId, source: 'definition-0', values: {} };
  expect(() => m.store.outputExecutionExcel(m.id, state.id, input, 'foreign')).toThrow(
    '見つかりません',
  );
  const other = m.store.create({ name: 'other' }).id;
  expect(() => m.store.outputExecutionExcel(other, state.id, input, 'owner')).toThrow(
    '見つかりません',
  );
  expect(() => m.output({ stepId: randomUUID() })).toThrow('終了');
  expect(() => m.output({ source: 'forged' })).toThrow('OUTPUT');
  expect(() => m.output({ values: { [m.header.id + '.TITLE']: 'x'.repeat(32768) } })).toThrow(
    '文字数',
  );
  expect(() => m.output({ values: { [m.header.id + '.AMOUNT']: 'not numeric' } })).toThrow('数値');
  expect(m.state()).toBe(state);
  expect(m.output().bytes.subarray(0, 2).toString()).toBe('PK');
  await m.store.cancelExecution(m.id, state.id, 'owner');
  expect(() => m.output()).toThrow();
});

test('XF100 exports the currently offered page/order only and accepts only visible-column permutations', async () => {
  const m = await setup('XF100');
  m.store.queryExecution(
    m.id,
    m.state().id,
    m.state().pending!.stepId,
    { search: '日本語' },
    'owner',
  );
  const columns = m.target.columns
    .filter((c) => c.visible)
    .map((c) => c.source)
    .reverse();
  const sheet = readXlsx(m.output({ columns }).bytes)['xl/worksheets/sheet1.xml']!;
  expect(sheet).toContain('001');
  expect(sheet).not.toContain('002');
  expect(sheet.indexOf('日付')).toBeLessThan(sheet.indexOf('日本語の名前'));
  expect(() => m.output({ columns: [m.header.id + '.SECRET'] })).toThrow('表示列');
  await m.reply({ cancel: true });
});

test.each(['XF100', 'XF110'])(
  'RV-R08-03: %s filter remarks retain original indices, duplicate sources, nonempty values and explicit clearing',
  async (type) => {
    const m = await setup(type, 'IndexedRemarks' + type, (m) => {
      m.target.filters = [
        {
          source: m.header.id + '.ID',
          caption: 'Hidden filter',
          options: 'HIDDEN,VALUE(001)',
          visible: false,
        },
        {
          source: m.header.id + '.TITLE',
          caption: 'First condition',
          options: 'SCAN',
          visible: true,
        },
        {
          source: m.header.id + '.TITLE',
          caption: 'Second condition',
          options: 'SCAN',
          visible: true,
        },
      ];
      m.target.attributes.InitialListing = 'T';
    });
    if (type === 'XF100') {
      m.store.queryExecution(
        m.id,
        m.state().id,
        m.state().pending!.stepId,
        {
          filters: JSON.stringify({ '1': '日本語', '2': '二行目' }),
        },
        'owner',
      );
      const saved = readXlsx(m.output().bytes)['xl/worksheets/sheet1.xml']!;
      expect(saved).toContain('First condition: 日本語、Second condition: 二行目');
    }
    const before = structuredClone(m.state());
    const input = {
      values: {
        '0': 'never expose',
        '1': '現在<&>',
        '2': '',
        [m.header.id + '.TITLE']: 'wrong scoped fallback',
      },
    };
    const sheet = readXlsx(m.output(input).bytes)['xl/worksheets/sheet1.xml']!;
    expect(sheet).toContain('First condition: 現在&lt;&amp;&gt;、Second condition: ');
    expect(sheet).not.toContain('Hidden filter');
    expect(sheet).not.toContain('never expose');
    expect(sheet).not.toContain('wrong scoped fallback');
    expect(
      readXlsx(m.output({ values: { '1': null, '2': '0' } }).bytes)['xl/worksheets/sheet1.xml'],
    ).toContain('First condition: 、Second condition: 0');
    const dialog = m.state().pending!.dialog;
    if (dialog.kind === 'selection') {
      const previous = dialog.filterDraft;
      dialog.filterDraft = { '1': 'retained draft', '2': 'retained second' };
      expect(readXlsx(m.output().bytes)['xl/worksheets/sheet1.xml']).toContain(
        'First condition: retained draft、Second condition: retained second',
      );
      dialog.filterDraft = previous;
    }
    expect(m.state()).toEqual(before);
    expect(m.output(input).bytes).toEqual(m.output(input).bytes);
    await m.reply({ cancel: true });
  },
);

test('XF310 exports current unsaved header, edited and added details while omitting pending deletions', async () => {
  const m = await setup('XF310'),
    dialog = m.state().pending!.dialog;
  if (dialog.kind !== 'aggregate') throw new Error('aggregate expected');
  const s = dialog.snapshot;
  const aggregate: AggregateWrite = {
    definitionRevision: s.definitionRevision,
    key: s.header.key,
    revision: s.revision,
    offerRevision: s.offerRevision,
    header: { TITLE: '未保存の親' },
    rows: s.rows.map((r, i) => ({
      operation: i === 0 ? ('delete' as const) : ('update' as const),
      key: r.key,
      revision: r.revision,
      values: { TEXT: '未保存の明細' },
    })),
  };
  aggregate.rows.push({
    operation: 'create',
    rowId: randomUUID(),
    values: { OWNER: '001', SEQ: '3', TEXT: '=danger', PRICE: '3.45' },
  });
  const xml = readXlsx(m.output({ aggregate }).bytes)['xl/worksheets/sheet1.xml']!;
  expect(xml).toContain('未保存の親');
  expect(xml).toContain('未保存の明細');
  expect(xml).toContain('=danger');
  expect(xml).not.toContain('+CMD|unsafe');
  expect(() => m.output({ aggregate: { ...aggregate, revision: '0'.repeat(64) } })).toThrow(
    '入力版',
  );
  await m.reply({ cancel: true });
});

test('bounded serializer sanitizes names, rejects overlarge outputs and unknown colors, retains null/text/boolean without links', () => {
  const bytes = excelWorkbook({
    name: '../../unsafe:[name]',
    widths: [100, 120],
    rows: [
      [{ value: null }, { value: true }],
      [{ value: '=1+1' }, { value: 'https://evil.test' }],
    ],
  });
  const files = readXlsx(bytes);
  expect(files['xl/workbook.xml']).not.toContain('unsafe:[name]');
  expect(files['xl/worksheets/sheet1.xml']).toContain('t="b"><v>1</v>');
  expect(files['xl/worksheets/sheet1.xml']).toContain('t="inlineStr"');
  expect(() =>
    excelWorkbook({ name: 'a', widths: [], rows: [[{ value: 'x', color: 'url(evil)' }]] }),
  ).toThrow('文字色');
  expect(() =>
    excelWorkbook({ name: 'a', widths: [], rows: Array.from({ length: 100001 }, () => []) }),
  ).toThrow('上限');
  expect(() => excelWorkbook({ name: 'a', widths: [], rows: [[{ value: '\u0001' }]] })).toThrow(
    '制御文字',
  );
  expect(
    readXlsx(
      excelWorkbook({ name: 'Unicode 😀', widths: [], rows: [[{ value: '改行\r\n次行\t😀' }]] }),
    )['xl/worksheets/sheet1.xml'],
  ).toContain('改行&#13;\n次行\t😀');
});

test('O07 XLSX keeps 1001 Unicode rows and the full cell boundary; excess cells, columns, text and bytes refuse atomically', () => {
  const text = '日本e\u0301\u{2000b}\u{1f642}\r\n';
  const rows = Array.from({ length: 1001 }, (_, i) => [{ value: text + i }]);
  const xml = readXlsx(excelWorkbook({ name: 'Capacity', widths: [100], rows }))[
    'xl/worksheets/sheet1.xml'
  ]!;
  expect((xml.match(/<row /g) ?? []).length).toBe(1001);
  expect(xml).toContain('日本e\u0301\u{2000b}\u{1f642}&#13;\n1000');
  const cell = 'あ'.repeat(32767);
  expect(
    readXlsx(excelWorkbook({ name: 'Cell', widths: [100], rows: [[{ value: cell }]] }))[
      'xl/worksheets/sheet1.xml'
    ],
  ).toContain(cell);
  expect(() =>
    excelWorkbook({ name: 'Cell', widths: [100], rows: [[{ value: cell + 'x' }]] }),
  ).toThrow('32767');
  expect(() => excelWorkbook({ name: 'Columns', widths: Array(513).fill(100), rows: [] })).toThrow(
    '512列',
  );
  expect(() =>
    excelWorkbook({
      name: 'Cells',
      widths: [],
      rows: Array.from({ length: 1001 }, () => Array(500).fill({ value: null })),
    }),
  ).toThrow('50万セル');
  expect(() =>
    excelWorkbook({
      name: 'Bytes',
      widths: [100],
      rows: Array.from({ length: 200 }, () => [{ value: cell }]),
    }),
  ).toThrow('16MiB');
});

test('XF110 selected marks and edit-stage unsaved cells export without UPDATE or stage changes', async () => {
  const m = await setup('XF110', 'BatchOutput', (model) => {
    model.target.attributes.BatchTable = model.detail.id;
    model.target.batchFields = [
      { source: model.detail.id + '.TEXT', caption: 'バッチ見出し', options: '', visible: true },
    ];
  });
  const first = m.state().pending!.dialog;
  if (first.kind !== 'batch' || !first.page) throw new Error('batch expected');
  await m.reply({
    action: 'batchSelect',
    selectionDelta: {
      select: true,
      rows: first.page.records.map((r) => ({ key: r.key, revision: r.revision })),
    },
  });
  expect(readXlsx(m.output().bytes)['xl/worksheets/sheet1.xml']).toContain('>v</t>');
  await m.reply({ action: 'batchButton', source: '1' });
  const dialog = m.state().pending!.dialog;
  if (dialog.kind !== 'batch') throw new Error('batch expected');
  expect(dialog.stage).toBe('edit');
  const edits = [
    {
      key: dialog.rows[0]!.key,
      revision: dialog.rows[0]!.revision,
      values: { [m.header.id + '.TITLE']: '未保存の確認リスト' },
    },
  ];
  const state = structuredClone(m.state());
  const sheet = readXlsx(
    m.output({ edits, batchValues: { [m.detail.id + '.TEXT']: '未保存のバッチ値' } }).bytes,
  )['xl/worksheets/sheet1.xml']!;
  expect(sheet).toContain('未保存の確認リスト');
  expect(sheet).toContain('未保存のバッチ値');
  expect(sheet).toContain('mergeCell ref="C1:G1"');
  expect(() => m.output({ edits: [{ ...edits[0], revision: 'stale' }] })).toThrow('行');
  expect(m.state()).toEqual(state);
  expect(m.state().commits).toBe(0);
  await m.reply({ cancel: true });
});

test.each([false, true])(
  'RV-FIX-1113a-1111A-02 XF110 NULL DATE columns are strings but BatchFields retain blank under ADR 0009 imported=%s',
  async (imported) => {
    const m = await setup('XF110', 'DateWriterContext', (model) => {
      model.detail.fields.push({ ...newField('BATCH_DAY', 'Batch date'), type: 'DATE', size: 10 });
      model.target.attributes.BatchTable = model.detail.id;
      model.target.batchFields = [
        {
          source: model.detail.id + '.BATCH_DAY',
          caption: 'Batch date',
          options: '',
          visible: true,
        },
      ];
      if (imported) {
        const { bundle, sources } = importLegacyFiles({
          name: 'Date writer context',
          files: [
            {
              name: 'date-writers.xeaf',
              base64: Buffer.from(exportRuntimeFunctionsXml(model.document)).toString('base64'),
            },
          ],
        });
        model.definition = applicationFromLegacy(
          bundle,
          Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
        );
        model.document = model.definition.documents[0]!;
      }
    });
    const main = m.state().pending!.dialog;
    if (main.kind !== 'batch' || !main.page) throw Error('batch main expected');
    expect(inspectO09Xlsx(m.output().bytes).cells.F2).toMatchObject({
      type: 'string',
      value: '',
      format: '@',
    });
    await m.reply({
      action: 'batchSelect',
      selectionDelta: {
        select: true,
        rows: main.page.records.map((row) => ({ key: row.key, revision: row.revision })),
      },
    });
    await m.reply({ action: 'batchButton', source: '1' });
    const edit = m.state().pending!.dialog;
    if (edit.kind !== 'batch' || edit.stage !== 'edit' || !edit.batch)
      throw Error('batch edit expected');
    const before = structuredClone(m.state());
    const draft = { batchValues: { [m.detail.id + '.BATCH_DAY']: null } };
    const output = m.output(draft),
      sheet = inspectO09Xlsx(output.bytes);
    // These are two different native writer paths in the SAME retained workbook.
    // Column external NULL is string-empty; field internal NULL stays at the
    // correct Web blank, not the now-captured native clock-date bug (ADR 0009).
    expect(sheet.cells.C1).toMatchObject({ type: 'blank', value: '', format: '@' });
    const nativeCase = batchDateReference.binary.batchDateExports[0]!;
    const nativeAsset = batchDateReference.o09Provenance.artifacts.find(
      (a) => a.sha256 === nativeCase.artifact.sha256,
    )!;
    const nativeCells = inspectO09Xlsx(readFileSync(nativeAsset.file)).cells;
    expect(nativeCase.getters.internal).toBeNull();
    expect(nativeCase.beforeBatch[0]!.BATCH_DAY).toBeNull();
    expect(nativeCells.C1!.value).not.toBe(sheet.cells.C1!.value);
    expect(sheet.cells.E4).toMatchObject({ type: 'string', value: '', format: '@' });
    expect({
      type: sheet.cells.E4!.type,
      value: sheet.cells.E4!.value,
      format: sheet.cells.E4!.format,
    }).toEqual({
      type: nativeCells.D4!.type,
      value: nativeCells.D4!.value,
      format: nativeCells.D4!.format,
    });
    expect(sheet.cells.E5?.value).toBe('2026-10-01');
    expect(m.output(draft).bytes).toEqual(output.bytes);
    expect(m.state()).toEqual(before);
    expect(m.state().commits).toBe(0);
    await m.reply({ cancel: true });
    expect(
      m.store.applicationRecord(m.id, m.form.id, { ID: '002' }, 'owner').values[
        m.header.id + '.DAY'
      ],
    ).toBeNull();
  },
);

test.each([false, true])(
  'native imported OUTPUT preserves current order and per-column widths (repeated DataSource: %s)',
  async (repeatLabel) => {
    const definition = nativeExcelOutputFixture(repeatLabel);
    const path = mkdtempSync(join(tmpdir(), 'xtea-excel-native-')),
      store = new ProjectStore(path),
      id = store.create({ name: 'native' }).id;
    const cleanup = { path, store, id, execution: '' };
    stores.push(cleanup);
    store.saveApplication(id, 0, definition);
    store.applyApplication(id, 1, definition.documents[0]!.id);
    for (const CODE of ['0001', '0002'])
      store.writeApplicationRecord(id, 'Entry', 'create', {
        definitionRevision: 1,
        values: { CODE, LABEL: '日本語' },
      });
    const state = await store.startExecution(
      id,
      'Export',
      { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
      'owner',
    );
    cleanup.execution = state.id;
    store.queryExecution(id, state.id, state.pending!.stepId, {}, 'owner');
    const output = store.outputExecutionExcel(
      id,
      state.id,
      { stepId: state.pending!.stepId, source: '0', values: {} },
      'owner',
    );
    const sheet = readXlsx(output.bytes)['xl/worksheets/sheet1.xml']!;
    expect(sheet.indexOf('0002')).toBeLessThan(sheet.indexOf('0001'));
    const widths = [...sheet.matchAll(/<col\b[^>]*width="([^"]+)"/g)].map((match) =>
      Number(match[1]),
    );
    expect(widths).toEqual(
      repeatLabel ? [42 / 7, 210 / 7, 350 / 7, 192 / 7] : [42 / 7, 210 / 7, 192 / 7],
    );
    const strings = readXlsxStrings(output.bytes);
    expect(strings.B1).toBe('見出し');
    if (repeatLabel) {
      expect(strings.C1).toBe('別の見出し');
      expect(strings.B2).toBe('日本語');
      expect(strings.C2).toBe('日本語');
    }
    expect(sheet.indexOf('見出し')).toBeLessThan(sheet.indexOf('CODE'));
    expect(state.commits).toBe(0);
  },
);

const pixel =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGMAAQAABQABDQottAAAAABJRU5ErkJggg==';

test('retained OUTPUT embeds project images and logs rounding once without consuming the wait', async () => {
  const m = await setup(
    'XF200',
    'RetainedImages',
    ({ header, headers, document }) => {
      header.fields.find(({ id }) => id === 'TITLE')!.attributes.TypeOptions = 'IMAGE';
      for (const row of headers) row.TITLE = 'pixel.png';
      document.attributes.ImageFileFolder = '<CURRENT>/images';
    },
    [
      {
        path: 'images/pixel.png',
        name: 'pixel.png',
        kind: 'image',
        mime: 'image/png',
        metadata: {},
        base64: pixel,
      },
    ],
    true,
  );
  const before = m.store.executionState(m.id, m.state().id, 'owner');
  const output = m.output();
  expect(readXlsxEntries(output.bytes)['xl/media/image1.png']?.toString('base64')).toBe(pixel);
  expect(output.warnings).toEqual([expect.stringContaining('丸め')]);
  expect(m.output().bytes).toEqual(output.bytes);
  const after = m.store.executionState(m.id, m.state().id, 'owner');
  expect(after.logs).toEqual([...before.logs, ...output.warnings]);
  expect(after.pending).toEqual(before.pending);
  expect(after.commits).toBe(before.commits);
});

test.each(['XF100', 'XF200'])(
  'project-owned images embed as actual XLSX drawing/media with no local/network reads: %s',
  async (type) => {
    const m = await setup(
      type,
      'Images' + type,
      (model) => {
        model.header.fields.find((f) => f.id === 'TITLE')!.attributes.TypeOptions = 'IMAGE';
        model.headers.forEach((row) => {
          row.TITLE = 'pixel.png';
        });
        model.document.attributes.ImageFileFolder = '<CURRENT>/images';
      },
      [
        {
          path: 'images/pixel.png',
          name: 'pixel.png',
          kind: 'image',
          mime: 'image/png',
          metadata: {},
          base64: pixel,
        },
      ],
    );
    const files = readXlsxEntries(m.output().bytes);
    expect(files['xl/media/image1.png']!.toString('base64')).toBe(pixel);
    expect(files['xl/drawings/drawing1.xml']!.toString()).toContain('<a:blip r:embed="rId1"/>');
    expect(files['xl/worksheets/_rels/sheet1.xml.rels']!.toString()).toContain(
      '../drawings/drawing1.xml',
    );
    expect(files['[Content_Types].xml']!.toString()).toContain('image/png');
    expect(m.state().commits).toBe(0);
    if (type === 'XF200') {
      for (const name of ['../pixel.png', 'C:/secret.png', 'https://evil.test/x.png', 'absent.png'])
        expect(() => m.output({ values: { [m.header.id + '.TITLE']: name } })).toThrow('解決');
    }
  },
);

test('current form tab/dynamic visibility, type formatting, disabled actions and unsupported dependencies are explicit', async () => {
  const m = await setup('XF200', 'Presentation', (model) => {
    model.header.fields.find((f) => f.id === 'AMOUNT')!.attributes.TypeOptions = 'NO_EDIT';
    model.target.tabs = [{ id: 'other', caption: '別タブ', attributes: {} }];
    model.target.fields.find((f) => f.source.endsWith('.DAY'))!.tab = 'other';
  });
  const dialog = m.state().pending!.dialog;
  if (dialog.kind !== 'record') throw new Error('record expected');
  dialog.tab = undefined;
  const xml = readXlsx(m.output({ values: { [m.header.id + '.AMOUNT']: '12.30' } }).bytes)[
    'xl/worksheets/sheet1.xml'
  ]!;
  expect(xml).toContain('000000000000000000000012.30');
  expect(xml).not.toContain('2026-10-01');
  dialog.controls[m.header.id + '.TITLE']!.visible = false;
  expect(readXlsx(m.output().bytes)['xl/worksheets/sheet1.xml']).not.toContain('二行目');
  dialog.buttons.find((b) => b.action === 'output')!.enabled = false;
  expect(() => m.output()).toThrow('OUTPUT');
  dialog.buttons.find((b) => b.action === 'output')!.enabled = true;
  m.target.fields[0]!.options = 'BARCODE(128)';
  // The runtime uses its validated definition snapshot, not later editor mutations.
  expect(m.output().bytes.length).toBeGreaterThan(0);
  expect(() =>
    m.store.replyExecution(
      m.id,
      m.state().id,
      {
        stepId: m.state().pending!.stepId,
        values: {},
        action: 'recordButton',
        source: 'definition-0',
        cancel: false,
      },
      'owner',
    ),
  ).toThrow('/output/excel');
});

test.each([
  ['', '1,234.50', '1234.5'],
  ['PERCENT', '12.50%', '0.125'],
  ['HH_MM', '01:30', '01:30'],
  ['NO_EDIT', '000012.30', '000000000000000000000012.30'],
  ['', '999,999,999,999,999,999.99', '1000000000000000000'],
])(
  'OUTPUT converts current numeric input without blur or mutation: %s %s',
  async (options, input, expected) => {
    const m = await setup('XF200', 'FocusedNumeric', (model) => {
      model.header.fields.find((f) => f.id === 'AMOUNT')!.attributes.TypeOptions = options;
    });
    const state = structuredClone(m.state()),
      values = { [m.header.id + '.AMOUNT']: input };
    const file = m.output({ values }),
      xml = readXlsx(file.bytes)['xl/worksheets/sheet1.xml']!;
    expect(xml).toContain('>' + expected + '<');
    expect(values[m.header.id + '.AMOUNT']).toBe(input);
    expect(m.state()).toEqual(state);
    await m.reply({ cancel: true });
    expect(
      m.store.applicationRecord(m.id, m.form.id, { ID: '001' }, 'owner').values[
        m.header.id + '.AMOUNT'
      ],
    ).toBe('999999999999999999.99');
  },
);

test.each([
  ['9007199254740993', '9007199254740992', true],
  ['-9007199254740993', '-9007199254740992', true],
  ['9007199254740992', '9007199254740992', false],
  ['1234567890123456', '1234567890123456', false],
  ['1000000000000000000.00', '1000000000000000000', false],
  ['0000000000000012.3000', '12.3', false],
  ['0.10', '0.1', false],
  ['-0.00', '0', false],
  ['0.' + '0'.repeat(324) + '1', '0', true],
] as const)(
  'numeric OUTPUT warns only on changed serialized value: %s',
  async (input, expected, warning) => {
    const m = await setup('XF200', 'NumericLoss');
    const dialog = m.state().pending!.dialog;
    if (dialog.kind !== 'record') throw new Error('record expected');
    // Restrict to this ordinary numeric field so the stored large amount cannot
    // contribute an unrelated warning. The offer and submitted draft stay exact.
    const output = m.output({ values: { [m.header.id + '.AMOUNT']: input } });
    const xml = readXlsx(output.bytes)['xl/worksheets/sheet1.xml']!;
    expect(xml).toContain('t="n"><v>' + expected + '</v>');
    expect(output.warnings).toHaveLength(warning ? 1 : 0);
    expect(dialog.values[m.header.id + '.AMOUNT']).toBe('999999999999999999.99');
  },
);

test('nonfinite Excel conversion fails visibly without publishing a warning or changing the offer', async () => {
  const m = await setup('XF200', 'NumericOverflow');
  const before = structuredClone(m.store.executionState(m.id, m.state().id, 'owner'));
  expect(() => m.output({ values: { [m.header.id + '.AMOUNT']: '9'.repeat(400) } })).toThrow(
    'double',
  );
  expect(m.store.executionState(m.id, m.state().id, 'owner')).toEqual(before);
});

test('SpreadsheetML readback preserves literal escape tokens, overlap, Unicode and formula-like strings', () => {
  const values = [
    '_x0041_',
    '_x000D_',
    '_x0000_',
    '_xD800_',
    '&amp;_x0041_&#13;',
    '_x005F_',
    '_x005F_x0041_',
    '_x0041__x000D_',
    '_X0041_',
    '_xD83D__xDE00_',
    '😀\r\n<&>"',
    '=1+1',
    '+@unsafe',
    '_xGGGG_',
  ];
  const file = excelWorkbook({
    name: '_x0041_',
    widths: [192],
    rows: values.map((value) => [{ value }]),
  });
  expect(Object.values(readXlsxStrings(file))).toEqual(values);
  expect(Object.values(readXlsx(file)).join('')).not.toMatch(
    /<f[ >]|<hyperlink|TargetMode="External"/,
  );
});

test('unspecified and specified list widths match the shared live screen layout', async () => {
  const m = await setup('XF100');
  const xml = readXlsx(m.output().bytes)['xl/worksheets/sheet1.xml']!;
  const widths = [...xml.matchAll(/<col\b[^>]*width="([^"]+)"/g)].map((match) => Number(match[1]));
  expect(widths.slice(0, 4)).toEqual([42 / 7, 192 / 7, 210 / 7, 192 / 7]);
  const columns = m.target.columns
    .filter((c) => c.visible)
    .map((c) => c.source)
    .reverse();
  const permutedXml = readXlsx(m.output({ columns }).bytes)['xl/worksheets/sheet1.xml']!;
  const permutedWidths = [...permutedXml.matchAll(/<col\b[^>]*width="([^"]+)"/g)].map((match) =>
    Number(match[1]),
  );
  expect(permutedWidths).toEqual([42 / 7, ...widths.slice(1).reverse()]);
});

test('configured native date editing uses I08 by default and retains a deterministic formatter seam', async () => {
  const m = await setup('XF200', 'DateCodes', (model) => {
    model.document.attributes.DateFormat = 'jp21';
  });
  expect(readXlsx(m.output().bytes)['xl/worksheets/sheet1.xml']).toContain('2026年10月01日(木)');
  const calls: string[][] = [],
    state = structuredClone(m.state());
  const output = applicationExcelOutput(
    m.document,
    m.state().pending!.dialog,
    { stepId: m.state().pending!.stepId, source: 'definition-0', values: {} },
    undefined,
    undefined,
    (value, code) => {
      calls.push([value, code]);
      return 'shared date text';
    },
  );
  expect(calls).toEqual([['2026-10-01', 'jp21']]);
  expect(readXlsx(output.bytes)['xl/worksheets/sheet1.xml']).toContain('shared date text');
  expect(m.state()).toEqual(state);
});

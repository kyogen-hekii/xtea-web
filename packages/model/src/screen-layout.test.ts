import { expect, test } from 'vitest';
import { definitionPreviewFixture } from '../../../tests/fixtures/definition-preview';
import {
  screenItemLayout,
  screenItemRows,
  screenLayoutGroups,
  screenLayoutProblems,
  screenSize,
  screenColumnLayout,
  screenColumnGrid,
  screenStructureLayout,
} from './screen-layout';
import { applicationSchema } from './application';
import { recordFieldRows } from './record-controls';
import { definitionButtonKeys } from './function-keys';
import { nativePreviewFixture } from '../../../tests/fixtures/definition-preview-native';
import { batchFields } from './batch-grouping';

test('static canonical layout survives JSON persistence without mutating draft or unknown metadata', () => {
  const f = definitionPreviewFixture('Renamed');
  const before = JSON.stringify(f.definition);
  const roundTrip = applicationSchema.parse(JSON.parse(before));
  const fn = roundTrip.documents[0]!.functions[0]!;
  expect(screenLayoutGroups(f.document, fn)).toEqual(screenLayoutGroups(f.document, f.form));
  expect(screenSize(fn)).toEqual({ value: '760;700', width: 760, height: 700 });
  expect(screenItemLayout(f.document, f.table.id, fn.fields[1]!)).toMatchObject({
    width: 210,
    rows: 4,
    captionWidth: 150,
    visible: true,
    resolved: true,
    comment: '保存前の配置',
  });
  expect(screenItemLayout(f.document, f.table.id, fn.fields[2]!)).toMatchObject({ visible: false });
  expect(fn.fields[2]!.attributes).toEqual({ FutureField: 'keep' });
  expect(screenLayoutProblems(f.document, fn)).toEqual([
    { path: 'FutureLayout', message: '未解釈の配置属性（保持）: FutureLayout=keep-unknown' },
  ]);
  expect(JSON.stringify(f.definition)).toBe(before);
});

test('field rows reuse runtime direction/hidden interpretation, filter default is horizontal', () => {
  const f = definitionPreviewFixture();
  const fields = [
    { ...f.form.fields[0]!, options: 'VERTICAL(8)' },
    { ...f.form.fields[1]!, options: 'HORIZONTAL(12)' },
    { ...f.form.fields[2]!, options: 'HORIZONTAL,HIDDEN' },
  ];
  expect(screenItemRows(fields, 'fields')).toEqual(recordFieldRows(fields));
  expect(screenItemRows(fields, 'fields')).toEqual([[fields[0], fields[1]]]);
  expect(screenItemRows(fields, 'filters')).toEqual([[fields[0], fields[1]]]);
  expect(screenItemRows([fields[1]!, fields[0]!], 'filters')).toEqual([[fields[1]], [fields[0]]]);
});

test('invalid sizes, option conflicts, unknown settings, tabs and button collisions stay visible', () => {
  const f = definitionPreviewFixture();
  f.form.attributes.Size = '0;NaN';
  f.form.attributes.StructureViewWidth = '-5';
  f.form.fields[0]!.options =
    'HORIZONTAL(-8),VERTICAL(200),WIDTH(0),ROWS(x),ALIGNMENT(UPSIDE),FUTURE_INPUT,WIDTH(100),HIDDEN(yes)';
  f.form.fields[0]!.tab = 'missing';
  f.form.fields.push({ ...f.form.fields[0]!, source: 'missing.field', options: 'VERTICAL' });
  f.form.tabs!.push({ ...f.form.tabs![0]! });
  f.form.buttons.push(
    { action: 'EXIT', caption: 'collision', position: 6, number: '12' },
    { action: 'EXIT', caption: 'bad', number: '1', attributes: { Position: 'bad' } },
  );
  const messages = screenLayoutProblems(f.document, f.form)
    .map((problem) => problem.message)
    .join('\n');
  for (const pattern of [
    '幅;高さ',
    '構成ツリー',
    'タブIDが重複',
    '配置先タブ',
    '項目がありません',
    '競合',
    '無効なサイズ',
    '0〜100px',
    '無効な配置',
    'FUTURE_INPUT',
    'オプションが重複',
    '引数を取らない',
    '元のPosition',
    'ボタン位置が重複',
    '機能キーが重複',
    '機能キーは2〜12',
  ])
    expect(messages).toContain(pattern);
  expect(screenSize(f.form).width).toBeUndefined();
  expect(definitionButtonKeys(f.form.buttons)).toEqual({ F12: '1' });
});

test('RV01: native XF310 resolves only the detail projection; XF110 groups track real stages', () => {
  const f = nativePreviewFixture();
  expect(f.aggregate.columns.length).toBe(2); // native import duplicates; preview must not
  const groups = screenLayoutGroups(f.document, f.aggregate).filter((group) => group.items.length);
  expect(groups.map((group) => group.path)).toEqual(['fields', 'details[detail].columns']);
  expect(groups.at(-1)?.table).toBe('D');
  expect(screenLayoutProblems(f.document, f.aggregate)).toEqual([]);
  const paths = (stage: 'main' | 'edit') =>
    screenLayoutGroups(f.document, f.batch, stage)
      .filter((g) => g.items.length)
      .map((g) => g.path);
  expect(paths('main')).toEqual(['filters', 'columns']);
  expect(paths('edit')).toEqual(['columns', 'batchFields']);
});

test('RV04: legacy BatchField fallback and canonical empty list survive persistence', () => {
  const f = nativePreviewFixture();
  delete f.batch.batchFields;
  const recovered = batchFields(f.document, f.batch);
  expect(recovered[0]?.source).toBe('B.NOTE');
  const get = () =>
    screenLayoutGroups(f.document, f.batch, 'edit').find((g) => g.path === 'batchFields')!.items;
  expect(get()).toEqual(recovered);
  const saved = applicationSchema.parse(JSON.parse(JSON.stringify(f.definition)));
  expect(
    screenLayoutGroups(
      saved.documents[0]!,
      saved.documents[0]!.functions.find((fn) => fn.id === 'BATCH')!,
      'edit',
    ).find((g) => g.path === 'batchFields')!.items,
  ).toEqual(recovered);
  f.batch.batchFields = [];
  expect(get()).toEqual([]);
  const empty = applicationSchema.parse(JSON.parse(JSON.stringify(f.definition)));
  expect(
    batchFields(
      empty.documents[0]!,
      empty.documents[0]!.functions.find((fn) => fn.id === 'BATCH')!,
    ),
  ).toEqual([]);
  delete f.batch.batchFields;
  for (const sourceTree of ['{bad', 'null', '{}']) {
    f.document.sourceTree = sourceTree;
    expect(get()).toEqual([]);
    expect(screenLayoutProblems(f.document, f.batch).some((p) => p.path === 'sourceTree')).toBe(
      true,
    );
  }
});

test('stacked columns follow source backward placement, WIDTH and multi-row extents', () => {
  const f = nativePreviewFixture();
  const base = f.batch.columns[0]!;
  const items = [
    { ...base, options: 'WIDTH(400),ROWS(2)' },
    { ...base, options: 'VERTICAL,WIDTH(400)' },
    { ...base, options: 'WIDTH(200),ROWS(3)' },
    { ...base, options: 'HIDDEN,WIDTH(999)' },
  ];
  const layout = screenColumnLayout(f.document, 'D', items);
  expect(layout.cells.map(({ x, y, width, rows }) => ({ x, y, width, rows }))).toEqual([
    { x: 0, y: 0, width: 400, rows: 2 },
    { x: 0, y: 2, width: 400, rows: 1 },
    { x: 400, y: 0, width: 200, rows: 3 },
  ]);
  expect(layout).toMatchObject({ width: 600, rows: 3 });
  expect(screenColumnGrid(f.document, 'D', items, 1, 1)).toMatchObject({
    tracks: '4rem 400px 200px 8rem',
    cells: [
      { gridColumn: '1', gridRow: '1 / span 3' },
      { gridColumn: '2 / 3', gridRow: '1 / span 2' },
      { gridColumn: '2 / 3', gridRow: '3 / span 1' },
      { gridColumn: '3 / 4', gridRow: '1 / span 3' },
      { gridColumn: '4', gridRow: '1 / span 3' },
    ],
  });
  expect(screenItemLayout(f.document, 'D', base, 'columns').horizontal).toBe(true);
  expect(
    screenItemLayout(f.document, 'D', { ...base, options: 'HORIZONTAL(40)' }, 'filters'),
  ).toMatchObject({ horizontal: true, margin: 40 });
});

test('source-backed structure frame preserves templates, caption, width and validates key owners', () => {
  const f = nativePreviewFixture();
  expect(screenStructureLayout(f.document, f.tree)).toMatchObject({
    width: 240,
    caption: '構成見本',
    rootText: "'Root ';TEXT",
    nodeText: 'H.TEXT',
    upper: ['PARENT'],
    child: ['CHILD'],
    problems: [],
  });
  f.tree.attributes.StructureViewWidth = '501';
  f.tree.attributes.StructureChildKeys = 'missing';
  expect(screenStructureLayout(f.document, f.tree)?.problems.map((p) => p.path)).toEqual([
    'StructureViewWidth',
    'StructureChildKeys',
  ]);
  f.tree.attributes.StructureViewTitle = '';
  expect(screenStructureLayout(f.document, f.tree)?.caption).toBe('Structure');
});

for (const type of ['XF000', 'XF290', 'XF390', 'FUTURE'])
  test(`${type} cannot silently pretend to be a supported interactive layout`, () => {
    const f = definitionPreviewFixture();
    f.form.type = type;
    expect(
      screenLayoutProblems(f.document, f.form).some((problem) =>
        problem.message.includes('対話画面の配置プレビュー未対応'),
      ),
    ).toBe(true);
  });

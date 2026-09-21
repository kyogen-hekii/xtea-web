import { expect, test } from 'vitest';
import { newField, newTable, type ModelField, type ModelTable } from '@xtea/model';
import {
  canMoveTableField,
  moveTableField,
  nativeFieldOrderAttributeFor,
} from './modeler-field-order';

function orderTable(): ModelTable {
  const table = newTable('T1', '並替の表');
  table.fields = [newField('A', '第一'), newField('B', '第二'), newField('C', '第三')];
  table.keys = [
    { type: 'PK', fields: ['C', 'A'] },
    { type: 'SK', fields: ['B'] },
  ];
  return table;
}

function nativeTable(attribute: 'SortKey' | 'Order', unknown?: (i: number) => string) {
  const table = newTable('IMP', '取込表');
  table.fields = [1, 2, 3].map((i) => ({
    ...newField('F' + i, '項目' + i),
    attributes: {
      [attribute]: String(i * 10).padStart(4, '0'),
      ...(unknown ? { [attribute === 'SortKey' ? 'Order' : 'SortKey']: unknown(i) } : {}),
    },
  }));
  return table;
}

test('moves a field up and down without touching ids, keys, references or other fields', () => {
  const table = orderTable();
  const moved = moveTableField(table, 'C', 'up', 'SortKey');
  expect(moved.fields.map((field) => field.id)).toEqual(['A', 'C', 'B']);
  // 項目オブジェクトは作り直さず、配列の順序だけを入れ替える。
  expect(moved.fields[1]).toBe(table.fields[2]);
  expect(moved.fields[0]).toBe(table.fields[0]);
  // キーの構成と構成順、参照、スクリプト、属性、位置は元のオブジェクトのまま。
  expect(moved.keys).toBe(table.keys);
  expect(moved.keys.map((key) => key.fields)).toEqual([['C', 'A'], ['B']]);
  const referenced = orderTable();
  const reference = {
    id: 'owner',
    target: 'T2',
    alias: '',
    fields: ['B'],
    targetFields: ['ID'],
    displayFields: ['A'],
    enforce: true,
    attributes: {},
  };
  referenced.references = [reference];
  const movedReferenced = moveTableField(referenced, 'B', 'up', 'Order');
  expect(movedReferenced.references).toBe(referenced.references);
  expect(movedReferenced.references[0]?.fields).toEqual(['B']);
  expect(movedReferenced.position).toBe(referenced.position);
});

test('reports boundary and lookup states and returns the same table when a move is impossible', () => {
  const table = orderTable();
  expect(canMoveTableField(table, 'A', 'up')).toBe(false);
  expect(canMoveTableField(table, 'C', 'down')).toBe(false);
  expect(canMoveTableField(table, 'B', 'up')).toBe(true);
  expect(canMoveTableField(table, 'B', 'down')).toBe(true);
  expect(canMoveTableField(table, 'UNKNOWN', 'up')).toBe(false);
  const empty = newTable('EMPTY', '空');
  expect(canMoveTableField(empty, 'A', 'up')).toBe(false);
  const single = newTable('SINGLE', '一件');
  single.fields = [newField('ONLY', '唯一')];
  expect(canMoveTableField(single, 'ONLY', 'down')).toBe(false);
  // 境界・未知IDでは同一オブジェクトを返し、UIの無効化と矛盾する新オブジェクトを作らない。
  expect(moveTableField(table, 'A', 'up', 'SortKey')).toBe(table);
  expect(moveTableField(table, 'C', 'down', 'SortKey')).toBe(table);
  expect(moveTableField(table, 'UNKNOWN', 'down', 'SortKey')).toBe(table);
  expect(moveTableField(empty, 'A', 'up', 'Order')).toBe(empty);
  expect(moveTableField(single, 'ONLY', 'down', 'Order')).toBe(single);
});

test('consecutive moves reach every position without mutating the input table', () => {
  const table = orderTable();
  const once = moveTableField(table, 'C', 'up', 'Order');
  const twice = moveTableField(once, 'C', 'up', 'Order');
  expect(twice.fields.map((field) => field.id)).toEqual(['C', 'A', 'B']);
  expect(moveTableField(twice, 'C', 'up', 'Order')).toBe(twice);
  const backDown = moveTableField(twice, 'C', 'down', 'Order');
  const backDownAgain = moveTableField(backDown, 'C', 'down', 'Order');
  expect(backDownAgain.fields.map((field) => field.id)).toEqual(['A', 'B', 'C']);
  // 元のテーブルは常に不変。
  expect(table.fields.map((field) => field.id)).toEqual(['A', 'B', 'C']);
  expect(once.fields.map((field) => field.id)).toEqual(['A', 'C', 'B']);
});

test('renumbers the native design SortKey so it keeps describing the visible order', () => {
  const table = newTable('IMP', '取込表');
  table.fields = [
    {
      ...newField('F1', '行番'),
      attributes: { SortKey: '0010', Descriptions: '元の説明', DataTypeID: '01' },
    },
    { ...newField('F2', '名前'), attributes: { SortKey: '0020' } },
    { ...newField('F3', '区分'), attributes: { SortKey: '0030', Future: '保持' } },
  ];
  const moved = moveTableField(table, 'F3', 'up', 'SortKey');
  expect(moved.fields.map((field) => field.id)).toEqual(['F1', 'F3', 'F2']);
  expect(moved.fields.map((field) => field.attributes.SortKey)).toEqual(['0010', '0020', '0030']);
  // 並替で触れない属性と、未知の属性をそのまま保持する。
  expect(moved.fields[0]?.attributes).toEqual({
    SortKey: '0010',
    Descriptions: '元の説明',
    DataTypeID: '01',
  });
  expect(moved.fields[1]?.attributes.Future).toBe('保持');
  // 元テーブルの属性は書き換えない。
  expect(table.fields[2]?.attributes.SortKey).toBe('0030');
  expect(moveTableField(table, 'F3', 'down', 'SortKey')).toBe(table);
});

test('reflects the runtime Order attribute the same way for imported runnable definitions', () => {
  const table = newTable('RT', '実行取込表');
  table.fields = [
    { ...newField('C1', 'コード'), attributes: { Order: '0010', TypeOptions: 'KANJI' } },
    { ...newField('C2', '名称'), attributes: { Order: '0020' } },
    { ...newField('C3', '備考'), attributes: { Order: '0030' } },
  ];
  const moved = moveTableField(table, 'C2', 'down', 'Order');
  expect(moved.fields.map((field) => field.id)).toEqual(['C1', 'C3', 'C2']);
  expect(moved.fields.map((field) => field.attributes.Order)).toEqual(['0010', '0020', '0030']);
  expect(moved.fields[0]?.attributes.TypeOptions).toBe('KANJI');
});

test('the document kind decides the attribute; the opposite format attribute stays unknown metadata', () => {
  expect(nativeFieldOrderAttributeFor('design')).toBe('SortKey');
  expect(nativeFieldOrderAttributeFor('runtime')).toBe('Order');
  // 実行取込で未知のSortKey（相手形式・保存属性）があっても、Orderだけを更新する。
  const runtime = nativeTable('Order', (i) => 'custom-' + i);
  const movedRuntime = moveTableField(runtime, 'F1', 'down', 'Order');
  expect(movedRuntime.fields.map((field) => field.id)).toEqual(['F2', 'F1', 'F3']);
  expect(movedRuntime.fields.map((field) => field.attributes.Order)).toEqual([
    '0010',
    '0020',
    '0030',
  ]);
  expect(movedRuntime.fields.map((field) => field.attributes.SortKey)).toEqual([
    'custom-2',
    'custom-1',
    'custom-3',
  ]);
  // 設計取込でも同じ。SortKeyを更新し、未知のOrderは書き換えない。
  const design = nativeTable('SortKey', (i) => String(100 - i));
  const movedDesign = moveTableField(design, 'F3', 'up', 'SortKey');
  expect(movedDesign.fields.map((field) => field.id)).toEqual(['F1', 'F3', 'F2']);
  expect(movedDesign.fields.map((field) => field.attributes.SortKey)).toEqual([
    '0010',
    '0020',
    '0030',
  ]);
  expect(movedDesign.fields.map((field) => field.attributes.Order)).toEqual(['99', '97', '98']);
  // 元のテーブルは不変（F3の未知Orderは97のまま）。
  expect(design.fields[2]?.attributes.Order).toBe('97');
});

test('completes a partially attributed table instead of leaving an incoherent native order', () => {
  const table = newTable('MIX', '混在表');
  table.fields = [
    newField('A', '新規'),
    { ...newField('B', '取込'), attributes: { SortKey: '0090' } },
    newField('C', '新規2'),
  ];
  const moved = moveTableField(table, 'C', 'up', 'SortKey');
  expect(moved.fields.map((field) => field.id)).toEqual(['A', 'C', 'B']);
  expect(moved.fields.map((field) => field.attributes.SortKey)).toEqual(['0010', '0020', '0030']);
  expect(moved.fields.map((field) => field.attributes.Order)).toEqual([
    undefined,
    undefined,
    undefined,
  ]);
});

test('web-created tables keep array order as the only source of order', () => {
  const table = orderTable();
  const moved = moveTableField(table, 'B', 'down', 'Order');
  expect(moved.fields.map((field) => field.id)).toEqual(['A', 'C', 'B']);
  for (const field of moved.fields) {
    expect(field.attributes.SortKey).toBeUndefined();
    expect(field.attributes.Order).toBeUndefined();
  }
});

test('order changes never rename ids, detach key membership or reorder key components', () => {
  const table = newTable('KEYS', 'キー表');
  table.fields = [newField('K2', '鍵2'), newField('K1', '鍵1'), newField('K3', '通常')];
  table.keys = [{ type: 'PK', fields: ['K2', 'K1'] }];
  table.references = [
    {
      id: 'r1',
      target: 'P',
      alias: '',
      fields: ['K1'],
      targetFields: ['P1'],
      displayFields: [],
      enforce: false,
      attributes: { Unknown: 'x' },
    },
  ];
  const moved = moveTableField(table, 'K3', 'up', 'SortKey');
  expect(moved.fields.map((field) => field.id)).toEqual(['K2', 'K3', 'K1']);
  for (const field of moved.fields)
    expect(field.id).toBe(table.fields.find((item) => item.id === field.id)!.id);
  expect(moved.keys).toEqual([{ type: 'PK', fields: ['K2', 'K1'] }]);
  expect(moved.references[0]?.fields).toEqual(['K1']);
  expect(moved.references[0]?.targetFields).toEqual(['P1']);
  expect(moved.references[0]?.attributes).toEqual({ Unknown: 'x' });
});

/** スキーマ上限までの項目数で、ネイティブ属性の辞書順が配列順と一致するかを確かめる。 */
function expectNativeOrderCoherent(moved: ModelTable, attribute: 'SortKey' | 'Order') {
  const values = moved.fields.map((field) => String(field.attributes[attribute]));
  // 1表内で桁幅は統一され、辞書順がそのまま配列順になる。
  expect(new Set(values.map((value) => value.length)).size).toBe(1);
  const sorted = [...values].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  expect(sorted).toEqual(values);
}

function wideTable(count: number): ModelTable {
  const table = newTable('WIDE', '大幅表');
  const fields: ModelField[] = [];
  for (let i = 0; i < count; i++)
    fields.push({
      ...newField('F' + i, '項目' + i),
      attributes: { Order: String((i + 1) * 10).padStart(5, '0') },
    });
  table.fields = fields;
  table.keys = [{ type: 'PK', fields: ['F0'] }];
  return table;
}

test('native order stays coherent at the 999 field boundary with the original 4 digit width', () => {
  const table = wideTable(999);
  const moved = moveTableField(table, 'F997', 'down', 'Order');
  expect(moved.fields.map((field) => field.attributes.Order)[0]).toBe('0010');
  expect(moved.fields.map((field) => field.attributes.Order)[998]).toBe('9990');
  expectNativeOrderCoherent(moved, 'Order');
});

test('native order widens to a uniform 5 digit width at 1000 fields and stays coherent', () => {
  const table = wideTable(1000);
  const moved = moveTableField(table, 'F998', 'down', 'Order');
  // 最大値10000のため、表全体が5桁に統一される（4桁と5桁の混在で辞書順が壊れない）。
  const values = moved.fields.map((field) => field.attributes.Order);
  expect(values[0]).toBe('00010');
  expect(values[998]).toBe('09990');
  expect(values[999]).toBe('10000');
  expectNativeOrderCoherent(moved, 'Order');
  // 元テーブルは不変。
  expect(table.fields[0]?.attributes.Order).toBe('00010');
  expect(moveTableField(moved, 'F0', 'up', 'Order')).toBe(moved);
});

test('native order stays coherent at the schema limit of 2000 fields', () => {
  const table = wideTable(2000);
  const moved = moveTableField(table, 'F1000', 'down', 'Order');
  const values = moved.fields.map((field) => field.attributes.Order);
  expect(values[0]).toBe('00010');
  expect(values[1999]).toBe('20000');
  expectNativeOrderCoherent(moved, 'Order');
  const back = moveTableField(moved, 'F1001', 'up', 'Order');
  expectNativeOrderCoherent(back, 'Order');
});

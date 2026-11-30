import { test, expect } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  newDocument,
  newTable,
  newField,
  newFunction,
  type ApplicationDefinition,
  type XmlNode,
} from '@xtea/model';
import { moveTableField } from '@xtea/model';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';

/** Web作成の実行定義。複合主キー・参照・SKを持つ子テーブルで並替のデータ影響を試す。 */
function runnableFixture(prefix: string): ApplicationDefinition {
  const document = newDocument('runtime', prefix + '_APP', prefix + ' の業務');
  const parent = newTable(prefix + '_ORG', '組織');
  parent.fields = [
    { ...newField('ID', '識別子'), nullable: false, size: 10 },
    { ...newField('LABEL', '名称'), nullable: false },
  ];
  parent.keys = [{ type: 'PK', fields: ['ID'] }];
  const child = newTable(prefix + '_ITEM', '記録');
  child.fields = [
    { ...newField('REF', '所属'), nullable: false, size: 10 },
    { ...newField('SEQ', '番号'), type: 'INTEGER', size: 10, nullable: false },
    { ...newField('AMOUNT', '金額'), type: 'DECIMAL', size: 20, scale: 2 },
    { ...newField('MEMO', '摘要') },
  ];
  child.keys = [
    { type: 'PK', fields: ['REF', 'SEQ'] },
    { type: 'SK', fields: ['MEMO'] },
  ];
  child.references = [
    {
      id: 'owner',
      target: parent.id,
      alias: '',
      fields: ['REF'],
      targetFields: ['ID'],
      displayFields: ['LABEL'],
      enforce: true,
      attributes: {},
    },
  ];
  document.tables = [parent, child];
  document.functions = [
    newFunction(prefix + '_FORM', parent, 'XF200'),
    newFunction(prefix + '_LIST', parent, 'XF100'),
    newFunction(prefix + '_ITEM', child, 'XF200'),
  ];
  return { formatVersion: 2, documents: [document], mappings: [] };
}

const runtimeXeaf = (order: string) => ({
  name: 'order.xeaf',
  base64: Buffer.from(
    `<?xml version="1.0"?><System Name="並替の実行">
  <Subsystem ID="A" Name="基本管理"/>
  <Table ID="AT010" Name="部門">
    <Field ID="CDBUMON" Name="部門コード" Type="CHAR" Size="5" Nullable="F" Order="${order}10" SortKey="KEEP10"/>
    <Field ID="TXBUMON" Name="部門名" Type="VARCHAR" Size="30" Nullable="F" Order="${order}20" SortKey="KEEP20"/>
    <Field ID="NRKANRISYA" Name="管理者№" Type="CHAR" Size="5" Nullable="F" Order="${order}30" SortKey="KEEP30"/>
    <Key Type="PK" Fields="CDBUMON"/>
    <Key Type="SK" Fields="NRKANRISYA"/>
    <Script Name="削除の確認" EventP="BD" EventR="BR()" Text="check();"/>
  </Table>
  <Function ID="AF010" Name="部門を編集" Type="XF200" PrimaryTable="AT010">
    <Field DataSource="AT010.CDBUMON"/>
    <Field DataSource="AT010.TXBUMON"/>
    <Field DataSource="AT010.NRKANRISYA"/>
  </Function>
</System>`,
  ).toString('base64'),
});

const designXead = () => ({
  name: 'order.xead',
  base64: Buffer.from(
    `<?xml version="1.0"?><System Name="並替の設計">
  <DataType ID="01" Name="文字" BasicType="String" Length="005" Decimal="0"/>
  <Table ID="10" Name="部門" SortKey="AT010">
    <TableField ID="1" Name="先頭" Alias="CDBUMON" DataTypeID="01" NotNull="true" SortKey="0010" Order="1"/>
    <TableField ID="2" Name="中間" Alias="TXBUMON" DataTypeID="01" SortKey="0020" Order="2"/>
    <TableField ID="3" Name="最後" Alias="NRKANRISYA" DataTypeID="01" SortKey="0050" Order="3" FutureHint="残す"/>
    <TableField ID="4" Name="後から挿入" Alias="DTSTART" DataTypeID="01" SortKey="0030" Order="4"/>
    <TableKey Type="PK"><TableKeyField FieldID="1"/></TableKey>
  </Table>
</System>`,
  ).toString('base64'),
});

test('reordering fields of a runnable definition preserves records, keys, audit and applies as reuse', () => {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-field-order-')));
  const id = store.create({ name: '項目並替の適用' }).id;
  const definition = runnableFixture('Order');
  const doc = definition.documents[0]!;
  const child = doc.tables[1]!;
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, doc.id);
  store.writeApplicationRecord(id, 'Order_FORM', 'create', {
    definitionRevision: 1,
    values: { ID: 'S1', LABEL: '営業部' },
  });
  const first = store.writeApplicationRecord(id, 'Order_ITEM', 'create', {
    definitionRevision: 1,
    values: { REF: 'S1', SEQ: '1', AMOUNT: '1200.50', MEMO: '最初の記録' },
  })!;
  const second = store.writeApplicationRecord(id, 'Order_ITEM', 'create', {
    definitionRevision: 1,
    values: { REF: 'S1', SEQ: '2', AMOUNT: '900', MEMO: '二番目' },
  })!;
  store.writeApplicationRecord(id, 'Order_ITEM', 'update', {
    definitionRevision: 1,
    key: second.key,
    revision: second.revision,
    values: { AMOUNT: '950' },
  });
  const physicalBefore = (table: string) => {
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    try {
      const binding = db
        .prepare('SELECT physical FROM xtea_table_bindings WHERE table_id = ?')
        .get(table)! as { physical: string };
      const columns = db
        .prepare('SELECT name FROM pragma_table_info(?) ORDER BY cid')
        .all(binding.physical)
        .map((row) => String((row as { name: string }).name));
      return { physical: binding.physical, columns };
    } finally {
      db.close();
    }
  };
  const beforeChild = physicalBefore(child.id);
  // 純粋な並替: PK構成順（REF,SEQ）とSKはそのままに、AMOUNTを先頭へ、MEMOを1つ上へ。
  const reorderedFields = moveTableField(child, 'AMOUNT', 'up', 'Order');
  const reordered = moveTableField(reorderedFields, 'MEMO', 'up', 'Order');
  expect(reordered.fields.map((field) => field.id)).toEqual(['REF', 'AMOUNT', 'MEMO', 'SEQ']);
  expect(reordered.keys.map((key) => key.fields)).toEqual([['REF', 'SEQ'], ['MEMO']]);
  definition.documents[0]!.tables[1] = reordered;
  store.saveApplication(id, 1, definition);
  // 下書きの間は稼働側が変わらない。
  expect(store.application(id).activeRevision).toBe(1);
  expect(store.activeApplication(id).revision).toBe(1);
  store.applyApplication(id, 2, doc.id);
  expect(store.application(id).activeRevision).toBe(2);
  const plan = store.planApplication(id, doc.id).changes;
  expect(plan.map((change) => change.action)).toEqual(['reuse', 'reuse']);
  expect(plan.flatMap((change) => change.additions)).toEqual([]);
  // 列の並び順（物理ordinal）は変わらず、列名の集合も同じ。
  const afterChild = physicalBefore(child.id);
  expect(afterChild.physical).toBe(beforeChild.physical);
  expect(afterChild.columns).toEqual(beforeChild.columns);
  // 既存値・キー・監査は失われず、同名の列に正しく付いたまま。
  expect(store.applicationRecord(id, 'Order_ITEM', first.key).values).toMatchObject({
    'Order_ITEM.REF': 'S1',
    'Order_ITEM.SEQ': '1',
    'Order_ITEM.AMOUNT': '1200.50',
    'Order_ITEM.MEMO': '最初の記録',
  });
  expect(store.applicationRecord(id, 'Order_ITEM', second.key).values).toMatchObject({
    'Order_ITEM.AMOUNT': '950.00',
    'Order_ITEM.MEMO': '二番目',
  });
  expect(store.applicationList(id, 'Order_LIST', {}).total).toBe(1);
  const db = openDatabase(join(store.root, id, 'data.sqlite3'));
  try {
    expect(
      db
        .prepare('SELECT operation FROM xtea_app_history ORDER BY at')
        .all()
        .map((row) => String((row as { operation: string }).operation)),
    ).toEqual(['create', 'create', 'create', 'update']);
  } finally {
    db.close();
  }
  // 並替後もキーの意味は保たれる: SK重複は拒否され、複合キーの別行は書ける。
  expect(() =>
    store.writeApplicationRecord(id, 'Order_ITEM', 'create', {
      definitionRevision: 2,
      values: { REF: 'S1', SEQ: '3', AMOUNT: '1', MEMO: '最初の記録' },
    }),
  ).toThrow();
  const third = store.writeApplicationRecord(id, 'Order_ITEM', 'create', {
    definitionRevision: 2,
    values: { REF: 'S1', SEQ: '3', AMOUNT: '1', MEMO: '三番目' },
  })!;
  expect(third.key).toEqual({ REF: 'S1', SEQ: '3' });
  // 参照制約も並替の前後で意味が変わらない。
  expect(() =>
    store.writeApplicationRecord(id, 'Order_ITEM', 'create', {
      definitionRevision: 2,
      values: { REF: 'NONE', SEQ: '9', AMOUNT: '1', MEMO: '孤立' },
    }),
  ).toThrow();
});

test('imported design-only models persist a reorder without applying a runtime database', () => {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-field-order-design-')));
  const id = store.importLegacy({ name: '並替の設計取込', files: [designXead()] }).id;
  const initial = store.application(id);
  const document = initial.definition.documents[0]!;
  const table = document.tables[0]!;
  // 取込時点で原典のSortKey順（物理順ではない）へ投影されている。
  expect(table.fields.map((field) => field.id)).toEqual(['1', '2', '4', '3']);
  const reordered = moveTableField(table, '4', 'up', 'SortKey');
  expect(reordered.fields.map((field) => field.id)).toEqual(['1', '4', '2', '3']);
  expect(reordered.fields.map((field) => field.attributes.SortKey)).toEqual([
    '0010',
    '0020',
    '0030',
    '0040',
  ]);
  // 相手形式・未知のOrder属性は並替でも保存でも書き換えられない。
  expect(reordered.fields.map((field) => field.attributes.Order)).toEqual(['1', '4', '2', '3']);
  expect(reordered.fields.find((field) => field.id === '3')?.attributes.FutureHint).toBe('残す');
  const next = structuredClone(initial.definition);
  next.documents[0]!.tables[0] = reordered;
  store.saveApplication(id, 0, next);
  const reopened = new ProjectStore(store.root).application(id);
  const savedTable = reopened.definition.documents[0]!.tables[0]!;
  expect(savedTable.fields.map((field) => field.id)).toEqual(['1', '4', '2', '3']);
  expect(savedTable.fields.map((field) => field.attributes.SortKey)).toEqual([
    '0010',
    '0020',
    '0030',
    '0040',
  ]);
  // 保存・再読込の後も未知のOrder属性は元の値と項目の対応を保つ（保存済みJSONにも残る）。
  expect(savedTable.fields.map((field) => field.attributes.Order)).toEqual(['1', '4', '2', '3']);
  // ID のない TableKey にも M17 の原典ノード識別子が付き、並替・保存後も同じキーを指す。
  const source = JSON.parse(document.sourceTree) as XmlNode;
  const sourceKey = source.children
    .find((node) => node.name === 'Table')!
    .children.find((node) => node.name === 'TableKey')!;
  expect(savedTable.keys).toEqual([{ type: 'PK', fields: ['1'], sourceNodeId: sourceKey.id }]);
  // 設計専用モデルはDBへ適用せずに利用できる（保存のメタデータだけが存在する）。
  const db = openDatabase(join(store.root, id, 'data.sqlite3'));
  try {
    const tables = db
      .prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name LIKE 'app_%'")
      .all();
    expect(tables).toEqual([]);
  } finally {
    db.close();
  }
  const reopenedState = new ProjectStore(store.root).application(id);
  expect(reopenedState.activeRevision).toBeNull();
  expect(() => new ProjectStore(store.root).activeApplication(id)).toThrow('実行に適用');
  // 原本のsourceTreeは並替・保存の前後で保持される。
  expect(reopened.definition.documents[0]!.sourceTree).toContain('FutureHint');
});

test('imported runnable definitions keep native Order coherent across a reorder, apply and reopen', () => {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-field-order-runtime-')));
  const id = store.importLegacy({ name: '並替の実行取込', files: [runtimeXeaf('00')] }).id;
  const initial = store.application(id);
  const document = initial.definition.documents[0]!;
  expect(document.tables[0]!.fields.map((field) => field.id)).toEqual([
    'CDBUMON',
    'TXBUMON',
    'NRKANRISYA',
  ]);
  store.saveApplication(id, 0, initial.definition);
  store.applyApplication(id, 1, document.id);
  const created = store.writeApplicationRecord(id, 'AF010', 'create', {
    definitionRevision: 1,
    values: { CDBUMON: 'D1', TXBUMON: '開発部', NRKANRISYA: '0001' },
  })!;
  // 部門コード（PK項目）を下へ移動しても、キー構成と値の対応は変わらない。
  const reordered = moveTableField(document.tables[0]!, 'CDBUMON', 'down', 'Order');
  expect(reordered.fields.map((field) => field.id)).toEqual(['TXBUMON', 'CDBUMON', 'NRKANRISYA']);
  expect(reordered.keys).toEqual(document.tables[0]!.keys);
  expect(reordered.fields.map((field) => field.attributes.Order)).toEqual(['0010', '0020', '0030']);
  // 未知のSortKey（相手形式の保存属性）は並替で触れず、値と項目の対応も保つ。
  expect(reordered.fields.map((field) => field.attributes.SortKey)).toEqual([
    'KEEP20',
    'KEEP10',
    'KEEP30',
  ]);
  const next = structuredClone(initial.definition);
  next.documents[0]!.tables[0] = reordered;
  store.saveApplication(id, 1, next);
  store.applyApplication(id, 2, document.id);
  expect(store.applicationRecord(id, 'AF010', created.key).values).toMatchObject({
    'AT010.CDBUMON': 'D1',
    'AT010.TXBUMON': '開発部',
  });
  const reopened = new ProjectStore(store.root);
  const reopenedTable = reopened.application(id).definition.documents[0]!.tables[0]!;
  expect(reopenedTable.fields.map((f) => f.id)).toEqual(['TXBUMON', 'CDBUMON', 'NRKANRISYA']);
  // 再読込後もOrderは配列順と一致し、未知のSortKeyは保存済みJSONに残る。
  expect(reopenedTable.fields.map((f) => f.attributes.Order)).toEqual(['0010', '0020', '0030']);
  expect(reopenedTable.fields.map((f) => f.attributes.SortKey)).toEqual([
    'KEEP20',
    'KEEP10',
    'KEEP30',
  ]);
  reopened.writeApplicationRecord(id, 'AF010', 'create', {
    definitionRevision: 2,
    values: { CDBUMON: 'D2', TXBUMON: '検査部', NRKANRISYA: '0002' },
  });
  expect(reopened.applicationList(id, 'AF010', {}).total).toBe(2);
});

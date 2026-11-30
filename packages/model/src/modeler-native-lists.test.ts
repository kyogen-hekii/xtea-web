import { expect, test } from 'vitest';
import {
  newDocument,
  modelTableSchema,
  modelFieldSchema,
  modelFunctionSchema,
} from './application';
import { newNativeDefinition } from './native-definitions';
import { nativeListValues } from './modeler-native-lists';

function design() {
  const doc = newDocument('design', 'tool-lists', 'Shop');
  doc.groups = [
    { id: 's', name: 'Store', sortKey: '010' },
    { id: 'a', name: 'Office', sortKey: '002' },
  ];
  doc.system!.description = '@NOTE@ system';
  doc.domains!.entries = [
    {
      id: 'amount',
      name: '金額',
      type: 'SignedNumber',
      size: 9,
      scale: 2,
      sqlExpression: '',
      attributes: { Length: '9', Decimal: '2' },
    },
  ];
  const [dept, role, tt, task, action, tabType, fnType, tableIO, taskLink] = [
    newNativeDefinition('Department', '$system', { ID: 'd', Name: 'Retail' }),
    newNativeDefinition('Role', '$system', {
      ID: 'role',
      SortKey: '005',
      Name: 'Cashier',
      DepartmentID: 'd',
    }),
    newNativeDefinition('TaskType', '$system', { ID: 'tt', SortKey: '012', Name: 'Daily' }),
    newNativeDefinition('Task', '$system', {
      ID: 't',
      SortKey: '011',
      Name: 'Sale',
      RoleID: 'role',
      TaskTypeID: 'tt',
      Event: 'Customer arrives',
    }),
    newNativeDefinition('TaskAction', 'task-entry', { Label: 'Record' }),
    newNativeDefinition('TableType', '$system', { ID: 'table-type', Name: 'Record' }),
    newNativeDefinition('FunctionType', '$system', { ID: 'fn-type', Name: 'Form' }),
    newNativeDefinition('IOTable', 'function:f', {
      ID: '50',
      TableID: 'Table',
      OpR: '+',
      OpU: '+',
    }),
    newNativeDefinition('TaskFunctionIO', 'action-entry', { FunctionID: 'f', IOID: '0' }),
  ] as const;
  doc.nativeDefinitions!.entries = [
    dept,
    role,
    tt,
    { ...task, id: 'task-entry' },
    { ...action, id: 'action-entry' },
    tabType,
    fnType,
    tableIO,
    taskLink,
  ];
  doc.tables = [
    modelTableSchema.parse({
      id: 'Table',
      name: 'Register',
      code: 'REG',
      group: 's',
      description: '',
      position: { x: 0, y: 0 },
      attributes: { SortKey: '015', SynchFile: 'base.xead', TableTypeID: 'table-type' },
      fields: [
        modelFieldSchema.parse({
          id: 'payment',
          name: 'Payment',
          type: 'SignedNumber',
          size: 9,
          scale: 2,
          nullable: false,
          virtual: false,
          description: '支払額。@NOTE@ check',
          domainId: 'amount',
          attributes: { Alias: 'PAY', AttributeType: 'NATIVE', ShowOnModel: 'true' },
        }),
      ],
      keys: [{ type: 'PK', fields: ['payment'] }],
      references: [],
      scripts: [],
    }),
  ];
  doc.functions = [
    modelFunctionSchema.parse({
      id: 'f',
      name: 'Input sale',
      type: '',
      table: '',
      group: 'a',
      description: '',
      attributes: { SortKey: '003', FunctionTypeID: 'fn-type', Summary: 'Add a sale' },
      headerKeys: [],
      columns: [],
      fields: [],
      filters: [],
      buttons: [],
      scripts: [],
      details: [],
    }),
  ];
  return doc;
}

test('native Tools lists have fixed Japanese columns, visible codes and correct derived values', () => {
  const doc = design();
  const expected = {
    tasks: ['1', '005', 'Cashier', 'Retail', '011', 'Sale', 'Customer arrives', '012', 'Daily'],
    tables: [
      '1',
      '010',
      'Store',
      'base.xead',
      '015',
      'Register(REG)',
      '',
      '',
      '',
      '',
      'Record',
      'Payment',
      '1',
      '',
      '+',
      '+',
      '',
    ],
    fields: [
      '1',
      '010',
      'Store',
      '015',
      'Register',
      '*',
      'PAY',
      'Payment',
      '固有',
      '金額(9.2)',
      '×',
      '×',
      '',
      '表示',
      '支払額...',
    ],
    functions: [
      '1',
      '002',
      'Office',
      '003',
      'Input sale',
      'Form',
      'Add a sale',
      '「Sale (Cashier) 」',
    ],
    notes: ['1', 'システム記述', 'Shop'],
  };
  for (const kind of Object.keys(expected) as (keyof typeof expected)[]) {
    const [headers, first] = nativeListValues(doc, kind);
    expect(headers, kind).toHaveLength(expected[kind].length);
    expect(headers![0], kind).toBe('№');
    expect(first, kind).toEqual(expected[kind]);
  }
  expect(nativeListValues(doc, 'notes')[2]).toEqual([
    '2',
    'テーブル定義／フィールド',
    '015-PAY Payment',
  ]);
  expect(nativeListValues(doc, 'tables', 'a')).toHaveLength(1);
  expect(nativeListValues(doc, 'functions', 'a')).toHaveLength(2);
});

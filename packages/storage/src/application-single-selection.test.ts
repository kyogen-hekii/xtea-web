import { expect, test } from 'vitest';
import {
  selectionDetailParameters,
  selectionReturn,
  multipleSelectionReturn,
  xf100ReturnColumn,
  promptResult,
  newDocument,
  newFunction,
  newTable,
  newField,
} from '@xtea/model';
import type { AppRecord } from '@xtea/model';

test('XF100 detail arguments use read keys or rule columns, then additional, then caller', () => {
  const table = newTable('UNRELATED', 'any');
  table.fields = [{ ...newField('A', 'a'), type: 'DECIMAL' }, newField('B', 'b')];
  table.keys = [{ type: 'PK', fields: ['A', 'B'] }];
  const fn = newFunction('SOME_LIST', table, 'XF100');
  fn.attributes.ParmAdditional = 'A:additional;EXTRA:first;EXTRA:last;BAD:a:b;EMPTY:';
  const row = {
    key: { A: '1.000000000000000001', B: '' },
    revision: 'v1',
    values: { 'UNRELATED.A': 'changed', 'UNRELATED.B': null },
    replyValues: { 'UNRELATED.A': 'changed', 'UNRELATED.B': null },
    selectionKeys: { A: '1.000000000000000001', B: '' },
  } as AppRecord;
  expect(
    selectionDetailParameters(fn, table, row, { A: 'caller', RETURN_TO: 'ROOT' }),
  ).toMatchObject({
    A: 'caller',
    B: '',
    EXTRA: 'last',
    RETURN_TO: 'ROOT',
  });
  const keys = selectionDetailParameters(fn, table, row, {});
  expect(keys).not.toHaveProperty('BAD');
  expect(keys).not.toHaveProperty('EMPTY');
  expect(keys).not.toHaveProperty('RETURN_CODE');
  fn.attributes.ParmType = 'COLUMNS';
  expect(selectionDetailParameters(fn, table, row, { 'UNRELATED.A': 'caller' })).toMatchObject({
    'UNRELATED.A': 'caller',
    'UNRELATED.B': null,
    EXTRA: 'last',
  });
});

test('XF100 alternate key fallback ignores inherited slots', () => {
  const table = newTable('ROWS', 'Rows');
  table.fields = [newField('ID', 'ID'), newField('__proto__', 'Own key')];
  table.keys = [{ type: 'PK', fields: ['ID'] }];
  const list = newFunction('LOOKUP', table, 'XF100');
  list.attributes.KeyFields = '__proto__';
  const row: AppRecord = {
    key: { ID: '1' },
    revision: 'v1',
    values: { 'ROWS.__proto__': 'row value' },
  };
  expect(selectionReturn(list, table, row)).toEqual({
    ['__proto__']: 'row value',
    RETURN_CODE: '00',
  });
});

test('one XF100 numeric adapter boxes single and multiple replies without changing offered text', () => {
  const table = newTable('NUMBER_X', 'numeric row');
  table.fields = [
    { ...newField('ID', 'key'), type: 'INTEGER' },
    { ...newField('FLOAT_X', 'float'), type: 'DECIMAL', size: 20, scale: 2 },
  ];
  table.keys = [{ type: 'PK', fields: ['ID'] }];
  const fn = newFunction('LIST_X', table, 'XF100');
  fn.attributes.ParmType = 'COLUMNS';
  const row: AppRecord = {
    key: { ID: '1' },
    revision: 'v1',
    values: { 'NUMBER_X.ID': '1', 'NUMBER_X.FLOAT_X': '999999999999999999.99' },
    replyValues: { 'NUMBER_X.ID': '1', 'NUMBER_X.FLOAT_X': '999999999999999999.99' },
  };
  const zero: AppRecord = {
    key: { ID: '2' },
    revision: 'v2',
    values: { 'NUMBER_X.ID': '2', 'NUMBER_X.FLOAT_X': '0.00' },
    replyValues: { 'NUMBER_X.ID': '2', 'NUMBER_X.FLOAT_X': '0.00' },
  };
  expect(selectionReturn(fn, table, row)).toMatchObject({
    'NUMBER_X.FLOAT_X': 1e18,
    'NUMBER_X.ID': 1,
  });
  expect(multipleSelectionReturn(fn, table, [row, zero])).toMatchObject({
    'NUMBER_X.FLOAT_X': '1.0E18<ListSeparator>0.0',
    'NUMBER_X.ID': '1<ListSeparator>2',
  });
  const doc = newDocument('runtime', 'NUMBERS', 'numbers');
  doc.tables = [table];
  doc.functions = [fn];
  expect(
    promptResult(
      { functionId: fn.id, put: [], get: [{ from: 'NUMBER_X.FLOAT_X', to: 'AMOUNT' }] },
      { RETURN_CODE: '00', 'NUMBER_X.FLOAT_X': 1e18 },
      doc,
      fn,
    ),
  ).toEqual({ AMOUNT: '1.0E18' });
  expect(row.replyValues?.['NUMBER_X.FLOAT_X']).toBe('999999999999999999.99');
  expect(xf100ReturnColumn('DECIMAL', '0.0', true)).toBe('0.0');
  expect(xf100ReturnColumn('DECIMAL', '0.00')).toBe(0);
  expect(xf100ReturnColumn('DECIMAL', '')).toBe('');
  expect(xf100ReturnColumn('DECIMAL', null)).toBeNull();
  expect(xf100ReturnColumn('BIGINT', '9007199254740993')).toEqual({
    $xteaLong: '9007199254740993',
  });
});

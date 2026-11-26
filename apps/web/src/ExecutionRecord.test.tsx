import { expect, test } from 'vitest';
import { newDocument, newField, newFunction, newTable } from '@xtea/model';
import { recordByteaCompanionSource } from './ExecutionRecord';

function byteaDocument(withScriptReference: boolean, activateReference = false) {
  const document = newDocument('runtime', 'BYTEA', 'BYTEA');
  const table = newTable('TASKS', 'Tasks');
  const raw = { ...newField('FILE', 'File'), type: 'BYTEA' };
  raw.attributes.ByteaTypeField = 'EXT';
  table.fields = [
    raw,
    { ...newField('EXT', 'Primary extension'), type: 'VARCHAR' },
    newField('REF_ID', 'Reference ID'),
  ];
  const reference = newTable('FILE_TYPES', 'File types');
  reference.fields = [newField('ID', 'ID'), { ...newField('EXT', 'Reference extension') }];
  table.references = [
    {
      id: 'file-type',
      alias: 'R',
      target: reference.id,
      fields: ['REF_ID'],
      targetFields: ['ID'],
      displayFields: ['EXT'],
      enforce: false,
      attributes: {},
    },
  ];
  if (withScriptReference)
    table.scripts = [
      {
        id: 'update',
        name: 'Update',
        event: 'BU',
        phase: '',
        text: 'R_EXT.value = "";',
        attributes: {},
      },
    ];
  document.tables = [table, reference];
  const fn = newFunction('EDIT', table, 'XF200');
  fn.fields = [
    { source: 'TASKS.FILE', caption: 'File', options: '', visible: true },
    ...(activateReference
      ? [{ source: 'TASKS.REF_ID', caption: 'Reference ID', options: '', visible: true }]
      : []),
  ];
  document.functions = [fn];
  return { document, fn, table };
}

test('BYTEA draft selects a script-only reference field before the hidden primary fallback', () => {
  const { document, fn, table } = byteaDocument(true);
  expect(recordByteaCompanionSource(document, fn, table, 'EXT')).toBe('R.EXT');
});

test('BYTEA draft falls back to the primary-table companion when no earlier field matches', () => {
  const { document, fn, table } = byteaDocument(false);
  expect(recordByteaCompanionSource(document, fn, table, 'EXT')).toBe('TASKS.EXT');
});

test('BYTEA draft keeps the primary fallback ahead of later activated reference fields', () => {
  const { document, fn, table } = byteaDocument(false, true);
  expect(recordByteaCompanionSource(document, fn, table, 'EXT')).toBe('TASKS.EXT');
});

import { expect, test } from 'vitest';
import { newField, newTable } from './application';
import { recordInput } from './record-controls';
import {
  applicationFieldTypes,
  applicationTypeProblem,
  byteaTypeFields,
  fieldWithDefinitionDimensions,
  fieldWithTypeOptions,
  setTableFieldOption,
  sqliteFieldTypeAlias,
  tableFieldOptionWarnings,
} from './table-field-definition';

test('physical authoring uses the storage types and preserves native dimensions and unrelated metadata', () => {
  const field = { ...newField('RATE', 'Rate'), attributes: { Future: 'retain' } };
  for (const type of applicationFieldTypes) {
    const edited = fieldWithDefinitionDimensions(field, {
      type,
      size: 21,
      scale: 0,
      nullable: false,
    });
    expect(applicationTypeProblem(edited), type).toBeNull();
    expect(edited.attributes).toEqual({
      Future: 'retain',
      Type: type === 'TIMESTAMP' ? 'DATETIME' : type,
      Size: '21',
      Decimal: '0',
      Nullable: 'F',
    });
  }
  expect(applicationTypeProblem({ type: 'DECIMAL', size: 4, scale: 5 })).toContain('小数');
  expect(applicationTypeProblem({ type: 'IDENTITY', size: 4, scale: 0 })).toContain('未対応');
});

test('maps only named physical aliases; ambiguous or engine-specific declarations stay refused', () => {
  expect(sqliteFieldTypeAlias(' int8 ')).toBe('BIGINT');
  expect(sqliteFieldTypeAlias('DOUBLE   PRECISION')).toBe('DOUBLE');
  expect(sqliteFieldTypeAlias('character varying')).toBe('VARCHAR');
  for (const type of ['FLOAT', 'VARCHAR2', 'NUMBER', 'INT UNSIGNED', 'DECIMAL(20,2)', 'SQLXML']) {
    expect(sqliteFieldTypeAlias(type), type).toBeUndefined();
    expect(applicationTypeProblem({ type, size: 20, scale: 2 }), type).toContain('未対応');
  }
});

test('typed option edits preserve opaque arguments and keep canonical virtual state in sync', () => {
  let field = fieldWithTypeOptions(newField('CALC', 'Derived'), 'FUTURE(a,b),IMAGE,VALUES(a;b)');
  field = setTableFieldOption(field, 'VIRTUAL', true);
  field = setTableFieldOption(field, 'VALUES', 'x;y');
  expect(field.virtual).toBe(true);
  expect(field.attributes.TypeOptions).toBe('FUTURE(a,b),IMAGE,VALUES(x;y),VIRTUAL');
  field = setTableFieldOption(field, 'VIRTUAL', false);
  expect(field.virtual).toBe(false);
  expect(field.attributes.TypeOptions).toBe('FUTURE(a,b),IMAGE,VALUES(x;y)');
  expect(setTableFieldOption({ ...field, virtual: true }, 'NO_EDIT', true).virtual).toBe(true);
  const malformed = fieldWithTypeOptions({ ...field, virtual: true }, 'FUTURE(,VIRTUAL');
  expect(malformed.virtual).toBe(true);
  expect(setTableFieldOption(malformed, 'NO_EDIT', true)).toBe(malformed);
  expect(tableFieldOptionWarnings(newTable('T', 'Test'), malformed)).toContainEqual(
    expect.stringContaining('括弧'),
  );
});

test('diagnoses shadowed IMAGE and malformed BYTEA companions without removing imported metadata', () => {
  const screen = { source: 'PHOTO', caption: '', options: '', visible: true };
  const table = newTable('T', 'Test');
  const image = { ...fieldWithTypeOptions(newField('PHOTO', 'Photo'), 'IMAGE'), type: 'CHAR' };
  expect(recordInput(image, screen).kind).toBe('image');
  expect(tableFieldOptionWarnings(table, image)).toEqual([]);
  expect(tableFieldOptionWarnings(table, { ...image, type: 'VARCHAR' })).toEqual([
    expect.stringContaining('IMAGE は単票'),
  ]);
  const bytes = {
    ...newField('DATA', 'Binary'),
    type: 'BYTEA',
    attributes: { ByteaTypeField: 'ID' },
  };
  const type = { ...newField('EXT', 'Extension'), type: 'CHAR' };
  table.fields = [
    { ...newField('ID', 'ID'), type: 'INTEGER' },
    bytes,
    type,
    { ...type, id: 'OTHER', virtual: true },
  ];
  expect(byteaTypeFields(table, bytes)).toEqual([type]);
  expect(tableFieldOptionWarnings(table, bytes)).toEqual([expect.stringContaining('ID')]);
  expect(recordInput(bytes, { ...screen, source: 'DATA' }).kind).toBe('binary');
});

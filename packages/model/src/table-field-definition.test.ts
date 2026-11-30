import { expect, test } from 'vitest';
import { newDocument, newField, newTable, validateApplication } from './application';
import { recordInput } from './record-controls';
import {
  applicationFieldTypes,
  applicationTypeProblem,
  byteaTypeFields,
  fieldWithDefinitionDimensions,
  fieldWithTypeOptions,
  setTableFieldOption,
  sqliteFieldTypeAlias,
  sqliteFieldTypeConversion,
  sqliteJdbcFieldConversion,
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

test('explicit JDBC-style lengths and precision preserve dimensions and reject conflicts', () => {
  expect(sqliteFieldTypeConversion({ type: ' decimal (24, 4) ', size: 0, scale: 0 })).toEqual({
    type: 'DECIMAL',
    size: 24,
    scale: 4,
  });
  expect(
    sqliteFieldTypeConversion({ type: 'CHARACTER VARYING (100)', size: 100, scale: 0 }),
  ).toEqual({ type: 'VARCHAR', size: 100, scale: 0 });
  expect(sqliteFieldTypeConversion({ type: 'NUMBER(10,2)', size: 0, scale: 0 })).toEqual({
    type: 'DECIMAL',
    size: 10,
    scale: 2,
  });
  expect(
    sqliteFieldTypeConversion({ type: 'character varying(64) for bit data', size: 64, scale: 0 }),
  ).toEqual({ type: 'VARCHAR FOR BIT DATA', size: 64, scale: 0 });
  expect(sqliteFieldTypeConversion({ type: 'bpchar(36)', size: 0, scale: 0 })).toEqual({
    type: 'CHAR',
    size: 36,
    scale: 0,
  });
  expect(
    sqliteFieldTypeConversion({ type: 'CHARACTER LARGE OBJECT(2048)', size: 0, scale: 0 }),
  ).toEqual({
    type: 'CLOB',
    size: 2048,
    scale: 0,
  });
  expect(sqliteFieldTypeConversion({ type: 'BINARY VARYING(20)', size: 0, scale: 0 })).toEqual({
    type: 'VARBINARY',
    size: 20,
    scale: 0,
  });
  for (const [type, size, scale] of [
    ['DECIMAL(24,4)', 20, 4],
    ['DECIMAL(24,4)', 24, 3],
    ['DECIMAL(5,9)', 0, 0],
    ['VARCHAR(10,2)', 0, 0],
    ['VARCHAR2(100 BYTE)', 0, 0],
    ['bpchar', 0, 0],
    ['bpchar(36) FOR BIT DATA', 0, 0],
    ['BINARY LARGE OBJECT(2048)', 0, 0],
    ['NUMBER(10)', 0, 0],
    ['NUMBER(10,-2)', 0, 0],
    ['NUMBER(39,2)', 0, 0],
    ['DECIMAL(10,2) FOR BIT DATA', 0, 0],
    ['CHAR(12) FOR BIT DATA', 10, 0],
  ] as const)
    expect(sqliteFieldTypeConversion({ type, size, scale }), type).toBeUndefined();
});

test('offline JDBC metadata accepts only known type-code and name pairs with exact dimensions', () => {
  const jdbc = (shape: Record<string, unknown>, dimensions = { size: 0, scale: 0 }) =>
    sqliteJdbcFieldConversion(JSON.stringify(shape), dimensions);
  const number = { DATA_TYPE: 2, TYPE_NAME: 'NUMBER', COLUMN_SIZE: 24, DECIMAL_DIGITS: 4 };
  expect(jdbc(number)).toEqual({ type: 'DECIMAL', size: 24, scale: 4 });
  expect(jdbc({ DATA_TYPE: 1, TYPE_NAME: 'bpchar', COLUMN_SIZE: 5, DECIMAL_DIGITS: null })).toEqual(
    { type: 'CHAR', size: 5, scale: 0 },
  );
  expect(jdbc({ DATA_TYPE: -3, TYPE_NAME: 'VARCHAR FOR BIT DATA', COLUMN_SIZE: 64 })).toEqual({
    type: 'VARCHAR FOR BIT DATA',
    size: 64,
    scale: 0,
  });
  for (const input of [
    { ...number, DATA_TYPE: 8 },
    { ...number, DECIMAL_DIGITS: -1 },
    { ...number, COLUMN_SIZE: 39 },
    { ...number, TYPE_NAME: 'VARCHAR2' },
    { ...number, CHAR_OCTET_LENGTH: 40 },
  ])
    expect(jdbc(input)).toBeUndefined();
  expect(jdbc(number, { size: 23, scale: 4 })).toBeUndefined();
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
  const document = newDocument('runtime', 'Runtime', 'Workspace');
  table.keys = [{ type: 'PK', fields: ['ID'] }];
  document.tables = [table];
  const issues = () =>
    validateApplication({ formatVersion: 2, documents: [document], mappings: [] }).filter((item) =>
      item.message.includes('BYTEA型項目'),
    );
  expect(issues()).toEqual([expect.objectContaining({ severity: 'error' })]);
  bytes.attributes.ByteaTypeField = 'OTHER';
  expect(issues()).toHaveLength(1);
  bytes.virtual = true;
  expect(issues()).toEqual([]);
});

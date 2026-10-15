import { expect, test } from 'vitest';
import { nativeBasicTypes, toNativeDataType } from './native-data-types';

test.each([
  ['VARCHAR', 25, 0, 'String', 'VARCHAR(25)', 25],
  ['CHAR', 5, 0, 'String', 'CHAR(5)', 5],
  ['TEXT', 100, 0, 'String', 'TEXT', 100],
  ['LONG VARCHAR', 32700, 0, 'String', 'LONG VARCHAR', 32700],
  ['DECIMAL', 12, 3, 'SignedNumber', 'DECIMAL(12,3)', 12],
  ['NUMERIC', 9, 2, 'SignedNumber', 'NUMERIC(9,2)', 9],
  ['INTEGER', 9, 0, 'SignedNumber', 'INTEGER', 9],
  ['SMALLINT', 5, 0, 'SignedNumber', 'SMALLINT', 5],
  ['BIGINT', 19, 0, 'SignedNumber', 'BIGINT', 19],
  ['DATE', 10, 0, 'Date', 'DATE', 10],
  ['TIME', 8, 0, 'Date', 'TIME', 8],
  ['TIMESTAMP', 26, 0, 'Date', 'TIMESTAMP', 26],
  ['BOOLEAN', 100, 0, 'Boolean', 'BOOLEAN', 1],
] as const)(
  'converts %s to the documented native vocabulary, dimensions and separate SQLExpression',
  (type, size, scale, basicType, sqlExpression, nativeSize) => {
    const converted = toNativeDataType({ type, size, scale });
    expect(converted).toEqual({ basicType, size: nativeSize, scale, sqlExpression });
    expect(nativeBasicTypes).toContain(converted.basicType);
  },
);

test.each(nativeBasicTypes)('explicit native %s does not infer or replace user SQL', (type) => {
  const size = type === 'Boolean' ? 1 : 10;
  expect(toNativeDataType({ type, size, scale: 0 })).toEqual({ basicType: type, size, scale: 0 });
});

test.each(['DATETIME', 'FLOAT', 'REAL', 'DOUBLE', 'BLOB', 'JSON', 'FutureType'])(
  'unestablished conversion %s has an explicit diagnostic rather than foreign BasicType output',
  (type) => {
    expect(() => toNativeDataType({ type, size: 12, scale: 0 })).toThrow(
      /unsupported physical type/,
    );
  },
);

test.each([
  { type: 'DECIMAL', size: 0, scale: 0 },
  { type: 'NUMERIC', size: 2, scale: 3 },
  { type: 'INTEGER', size: 10, scale: 1 },
  { type: 'VARCHAR', size: 10, scale: 1 },
  { type: 'CHAR', size: 0, scale: 0 },
  { type: 'String', size: 10, scale: 1 },
  { type: 'Boolean', size: 100, scale: 0 },
])('invalid native representation is not silently truncated: $type($size,$scale)', (input) => {
  expect(() => toNativeDataType(input)).toThrow('Native DataType conversion');
});

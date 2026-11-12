import { expect, test } from 'vitest';
import { newDocument, newTable, newField, parseFiniteFloat32 } from '@xtea/model';
import { realDecimalCases } from '../../../tests/fixtures/sql-real-decimal';
import { sqlNativeNumberCast } from './sql-native-functions';
import { openDatabase } from './sqlite';
import { compileFixedWhere } from './application-fixed-where';
import { runBoundedOperatorRead } from './application-operator-isolate';
import { __sqliteHelperTest as helper } from './sqlite-helper';

function fixture(value: number | null) {
  helper.reset();
  const db = openDatabase(':memory:');
  db.exec('CREATE TABLE F(ID INTEGER PRIMARY KEY,R REAL)');
  db.prepare('INSERT INTO F VALUES(1,?)').run(value);
  const table = newTable('F', 'F');
  table.fields = [
    { ...newField('ID', 'ID'), type: 'INTEGER', size: 10 },
    { ...newField('R', 'R'), type: 'REAL', size: 7 },
  ];
  const document = newDocument('runtime', 'NumericReal', 'NumericReal');
  document.tables = [table];
  const snapshot = db.prepare('SELECT * FROM F').all();
  function replay(where: string, error = '') {
    const compiled = compileFixedWhere(db, table, where, 'r', undefined, document);
    const sql = 'SELECT ID FROM F r WHERE ' + compiled.sql;
    const main = () =>
      db
        .prepare(sql)
        .all(...compiled.params)
        .map((row) => ({ ID: String(row.ID) }));
    const child = () => runBoundedOperatorRead(db, sql, compiled.params);
    if (error) {
      expect(main).toThrow(error);
      expect(child).toThrow(error);
      helper.fallbackOnce();
      expect(child).toThrow(error);
    } else {
      expect(main()).toEqual([{ ID: '1' }]);
      const before = helper.counts();
      expect(child()).toEqual([{ ID: '1' }]);
      expect(helper.counts().fallbacks).toBe(before.fallbacks);
      helper.fallbackOnce();
      expect(child()).toEqual([{ ID: '1' }]);
      expect(helper.counts().fallbacks).toBe(before.fallbacks + 1);
    }
    expect(db.prepare('SELECT * FROM F').all()).toEqual(snapshot);
  }
  return {
    replay,
    close: () => {
      db.close();
      helper.reset();
    },
  };
}

test.each(realDecimalCases)(
  'REAL %s → DECIMAL(%s,%s) is exact legacy %s in catalog and all S30 routes',
  (input, precision, scale, expected) => {
    const value = parseFiniteFloat32(input);
    expect(
      sqlNativeNumberCast(String(value), {
        family: 'decimal',
        precision,
        scale,
        sourceFamily: 'real',
      }),
    ).toBe(expected);
    const f = fixture(value);
    try {
      f.replay(
        `CAST(R AS DECIMAL(${precision},${scale}))=CAST('${expected}' AS DECIMAL(${precision},${scale}))`,
      );
      f.replay(
        `CAST((R+CAST(0 AS REAL)) AS DECIMAL(${precision},${scale}))=CAST('${expected}' AS DECIMAL(${precision},${scale}))`,
      );
    } finally {
      f.close();
    }
  },
);

test('typed NULL and non-folded dead branches do not call the REAL numeric converter', () => {
  const f = fixture(null);
  try {
    f.replay('CAST(R AS DECIMAL(31,20)) IS NULL');
    f.replay(
      "CASE WHEN TRUE THEN 1 ELSE CAST(CAST(DOUBLE('3.4028234663852886E38') AS REAL) AS DECIMAL(10,2)) END=1",
    );
  } finally {
    f.close();
  }
});
test('REAL DECIMAL whole-digit overflow refuses on main/persistent/one-shot without changing rows', () => {
  const f = fixture(parseFiniteFloat32('3.4028234663852886e38'));
  try {
    f.replay('CAST(R AS DECIMAL(31,0)) IS NULL', 'DECIMAL');
  } finally {
    f.close();
  }
});
test('canonical REAL metadata does not round an invalid widened double into another value', () => {
  expect(() =>
    sqlNativeNumberCast('1.2', {
      family: 'decimal',
      precision: 10,
      scale: 2,
      sourceFamily: 'real',
    }),
  ).toThrow('binary32');
  expect(
    sqlNativeNumberCast('1.2000000476837158', {
      family: 'decimal',
      precision: 20,
      scale: 10,
      sourceFamily: 'double',
    }),
  ).toBe('1.2000000476');
  expect(
    sqlNativeNumberCast(null, { family: 'decimal', precision: 10, scale: 2, sourceFamily: 'real' }),
  ).toBeNull();
});

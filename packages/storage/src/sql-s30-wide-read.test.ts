import { expect, test, vi } from 'vitest';
import { newDocument, newTable, newField, type SqlCompatibilityContext } from '@xtea/model';
import { openDatabase } from './sqlite';
import { writeSqlContext } from './sql-compatibility-context';
import { compileFixedWhere } from './application-fixed-where';
import {
  ListReadSnapshot,
  listReadRows,
  listSnapshotRetention,
} from './application-list-read-snapshot';
import { runBoundedOperatorRead } from './application-operator-isolate';
import { __sqliteHelperTest as helper } from './sqlite-helper';
const context: SqlCompatibilityContext = {
  version: 1,
  connectionUser: 'Owner',
  currentSchema: 'Business',
  currentRole: null,
  sqlAuthorization: true,
  territory: null,
  formatProfile: null,
};
function fixture(count: number, payload = false) {
  helper.reset();
  const db = openDatabase(':memory:'),
    document = newDocument('runtime', 'WideRead', 'Wide read'),
    table = newTable('Wide', 'Wide');
  table.fields = Array.from({ length: count }, (_, i) => ({
    ...newField('C' + i, 'C' + i),
    type: payload && i === count - 1 ? 'BLOB' : 'INTEGER',
    size: 10,
  }));
  table.keys = [{ type: 'PK', fields: ['C0'] }];
  table.attributes.UpdateCounter = '*NONE';
  document.tables = [table];
  db.exec(
    'CREATE TABLE Wide(' +
      table.fields
        .map((field) => '"' + field.id + '" ' + (field.type === 'BLOB' ? 'BLOB' : 'INTEGER'))
        .join(',') +
      ')',
  );
  db.prepare('INSERT INTO Wide VALUES(' + table.fields.map(() => '?').join(',') + ')').run(
    ...table.fields.map((_, i) => i),
  );
  writeSqlContext(db, 0, context);
  const q = compileFixedWhere(db, table, "USER='Owner'", 'r', { logicalTables: true }, document),
    sql = 'SELECT r.* FROM Wide r WHERE ' + q.sql + ' ORDER BY C0';
  return {
    db,
    table,
    q,
    sql,
    close() {
      db.close();
      helper.reset();
      expect(listSnapshotRetention()).toEqual({ bytes: 0, keys: 0 });
    },
  };
}
for (const columns of [600, 1000, 2000])
  test(`RV16 ${columns} pinned columns prepare on standard SQLite and preserve all values in three readers`, () => {
    const f = fixture(columns);
    try {
      const statement = f.db.prepare(f.sql);
      statement.setReadBigInts(true);
      expect(statement.columns()).toHaveLength(columns);
      const rows = [...listReadRows(f.db, statement, f.q.params)];
      expect(rows).toHaveLength(1);
      expect(Object.keys(rows[0]!)).toHaveLength(columns);
      for (let i = 0; i < columns; i++) expect(rows[0]!['C' + i]).toBe(BigInt(i));
      const counts = helper.counts();
      for (const once of [false, true]) {
        if (once) helper.fallbackOnce();
        const child = runBoundedOperatorRead(f.db, f.sql, f.q.params);
        expect(child).toHaveLength(1);
        expect(Object.keys(child[0]!)).toHaveLength(columns);
        for (let i = 0; i < columns; i++) expect(child[0]!['C' + i]).toBe(String(i));
      }
      expect(helper.counts().fallbacks).toBe(counts.fallbacks + 1);
      expect(f.db.isTransaction).toBe(false);
    } finally {
      f.close();
    }
  });
test('RV16 a wide oversized row still refuses in main and both materialized children', () => {
  const f = fixture(600, true);
  try {
    f.db.exec('UPDATE Wide SET C599=zeroblob(33554432)');
    const statement = f.db.prepare(f.sql);
    statement.setReadBigInts(true);
    expect(() => [...listReadRows(f.db, statement, f.q.params)]).toThrow(/保持上限/);
    for (const once of [false, true]) {
      if (once) helper.fallbackOnce();
      expect(() => runBoundedOperatorRead(f.db, f.sql, f.q.params)).toThrow(
        /結果がVM転送のリソース制限/,
      );
    }
    expect(listSnapshotRetention()).toEqual({ bytes: 0, keys: 0 });
    expect(f.db.isTransaction).toBe(false);
  } finally {
    f.close();
  }
});

test('RV16 charge SQL is one shared balanced expression with linear growth and no extra result column', () => {
  const lengths: number[] = [];
  for (const count of [100, 600, 1000, 2000]) {
    const f = fixture(count),
      snapshot = new ListReadSnapshot(),
      prepare = vi.spyOn(f.db, 'prepare');
    try {
      const statement = f.db.prepare(f.sql);
      statement.setReadBigInts(true);
      expect(snapshot.captureRows(f.db, statement, f.q.params)).toHaveLength(count);
      const sql = prepare.mock.calls
        .map((call) => call[0])
        .find((sql) => sql.includes('AS MATERIALIZED'))!;
      expect(sql).toBeTruthy();
      lengths.push(sql.length);
      expect((sql.match(/CASE typeof/g) ?? []).length).toBe(count);
      expect((sql.match(/json_array\(/g) ?? []).length).toBe(1);
      expect(snapshot.state!.keys[0]).toHaveLength(count);
      expect(listSnapshotRetention()).toEqual({ keys: 1, bytes: 96 + 40 * count });
      const guarded = f.db.prepare(sql);
      expect(guarded.columns()).toHaveLength(count);
    } finally {
      snapshot.clear();
      prepare.mockRestore();
      f.close();
    }
  }
  for (let i = 1; i < lengths.length; i++)
    expect(lengths[i]!).toBeLessThan(lengths[0]! * [6, 10, 20][i - 1]! * 1.15);
});
test('RV16 scalar charge aliases do not shadow payload names and all-NULL rows still record their charge', () => {
  const f = fixture(4),
    snapshot = new ListReadSnapshot();
  try {
    const statement = f.db.prepare(
      'SELECT C0 AS value,C1 AS key,C2 AS type,C3 AS atom,NULL AS "__xtea_capture_charge",NULL AS "__xtea_capture_rows" FROM Wide',
    );
    expect(snapshot.captureRows(f.db, statement, [])).toEqual([
      'value',
      'key',
      'type',
      'atom',
      '__xtea_capture_charge',
      '__xtea_capture_rows',
    ]);
    expect(snapshot.state!.keys).toEqual([[0n, 1n, 2n, 3n, null, null]]);
    snapshot.clear();
    expect(
      snapshot.captureRows(f.db, f.db.prepare('SELECT NULL AS value,NULL AS key'), []),
    ).toEqual(['value', 'key']);
    expect(snapshot.state!.keys).toEqual([[null, null]]);
  } finally {
    snapshot.clear();
    f.close();
  }
});

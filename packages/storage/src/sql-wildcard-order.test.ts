import { expect, test } from 'vitest';
import { newDocument, newTable, newField, parseSqlPredicate, SqlParseError } from '@xtea/model';
import {
  wildcardOrderFields,
  wildcardOrderRefusals,
  wildcardOrderControls,
} from '../../../tests/fixtures/sql-wildcard-order';
import { compileFixedWhere } from './application-fixed-where';
import { openDatabase } from './sqlite';
import { runBoundedOperatorRead } from './application-operator-isolate';
import { __sqliteHelperTest as helper } from './sqlite-helper';
const families = [
  'BINARY',
  'VARBINARY',
  'BYTEA',
  'CHAR FOR BIT DATA',
  'VARCHAR FOR BIT DATA',
  'LONG VARCHAR FOR BIT DATA',
  'LONGVARBINARY',
  'BLOB',
];
function fixture(family: string, empty = false) {
  helper.reset();
  const db = openDatabase(':memory:'),
    document = newDocument('runtime', 'JoinOrder', 'Join order');
  document.tables = Object.entries(wildcardOrderFields).map(([name, fields]) => {
    const table = newTable(name, name);
    table.fields = fields.map(([id, type]) => ({
      ...newField(id, id),
      type: type === 'BINARY' ? family : type,
      size: 20,
    }));
    return table;
  });
  const table = document.tables[0]!;
  db.exec(
    'CREATE TABLE F(B BLOB,ID INTEGER,K INTEGER,A TEXT);CREATE TABLE G(K INTEGER,ID INTEGER,Z TEXT);CREATE TABLE H(K INTEGER,W TEXT)',
  );
  if (!empty)
    db.exec(
      "INSERT INTO F VALUES(X'01',1,10,'a'),(X'0120',2,20,'b');INSERT INTO G VALUES(10,1,'x'),(20,2,'y');INSERT INTO H VALUES(10,'p'),(20,'q')",
    );
  const before = () =>
    ['F', 'G', 'H'].map((name) => db.prepare('SELECT * FROM ' + name + ' ORDER BY rowid').all());
  const snapshot = before();
  const compile = (text: string) =>
    compileFixedWhere(db, table, text, 'r', { logicalTables: true }, document);
  return {
    db,
    document,
    table,
    compile,
    snapshot,
    before,
    close() {
      db.close();
      helper.reset();
    },
  };
}
test('RV12/13 exact two-column review schemas refuse before every reader dispatch', () => {
  for (const family of families) {
    const f = fixture(family);
    try {
      f.table.fields = f.table.fields.filter((field) => ['B', 'ID'].includes(field.id));
      f.document.tables[1]!.fields = f.document.tables[1]!.fields.filter(
        (field) => field.id === 'ID',
      );
      f.db.exec(
        "DROP TABLE F;DROP TABLE G;CREATE TABLE F(B BLOB,ID INTEGER);CREATE TABLE G(ID INTEGER);INSERT INTO F VALUES(X'01',1),(X'0120',2);INSERT INTO G VALUES(1),(2)",
      );
      const before = f.before();
      for (const { sql, reason } of [wildcardOrderRefusals[0]!, wildcardOrderRefusals[11]!])
        for (const route of ['main', 'persistent', 'one-shot']) {
          const counts = helper.counts();
          expect(() => {
            const q = f.compile(sql),
              text = 'SELECT (' + q.sql + ') AS HIT';
            if (route === 'main') return f.db.prepare(text).get(...q.params);
            if (route === 'one-shot') helper.fallbackOnce();
            return runBoundedOperatorRead(f.db, text, q.params);
          }).toThrow(reason === 'binary' ? /D16\(a\).*区分1.*位置/s : /ORDER BY.*曖昧.*位置/s);
          expect(helper.counts()).toEqual(counts);
        }
      expect(f.before()).toEqual(before);
    } finally {
      f.close();
    }
  }
});
for (const family of families) {
  test.each(wildcardOrderRefusals)(
    `RV12/13 ${family} $reason is positioned in every reader before dispatch: $sql`,
    ({ sql, reason }) => {
      for (const empty of [false, true]) {
        const f = fixture(family, empty);
        try {
          const message = reason === 'binary' ? /D16\(a\).*区分1.*位置/s : /ORDER BY.*曖昧.*位置/s;
          for (const route of ['main', 'persistent', 'one-shot']) {
            const counts = helper.counts();
            expect(() => {
              const q = f.compile(sql),
                text = 'SELECT (' + q.sql + ') AS HIT';
              if (route === 'main') return f.db.prepare(text).get(...q.params);
              if (route === 'one-shot') helper.fallbackOnce();
              return runBoundedOperatorRead(f.db, text, q.params);
            }).toThrow(message);
            expect(helper.counts()).toEqual(counts);
          }
          expect(() =>
            parseSqlPredicate(sql, { table: f.table, tables: f.document.tables }),
          ).toThrow(SqlParseError);
          expect(f.before()).toEqual(f.snapshot);
        } finally {
          f.close();
        }
      }
    },
  );
  test(`RV12/13 ${family} safe ordinals, qualified names and equivalent duplicate outputs work in all real readers`, () => {
    const f = fixture(family);
    try {
      for (const text of wildcardOrderControls) {
        const q = f.compile(text),
          sql = 'SELECT (' + q.sql + ') AS HIT';
        expect(f.db.prepare(sql).get(...q.params), text).toEqual({ HIT: 1 });
        const counts = helper.counts();
        expect(runBoundedOperatorRead(f.db, sql, q.params), text).toEqual([{ HIT: '1' }]);
        expect(helper.counts().fallbacks).toBe(counts.fallbacks);
        helper.fallbackOnce();
        expect(runBoundedOperatorRead(f.db, sql, q.params), text).toEqual([{ HIT: '1' }]);
        expect(helper.counts().fallbacks).toBe(counts.fallbacks + 1);
      }
      expect(f.before()).toEqual(f.snapshot);
    } finally {
      f.close();
    }
  });
}

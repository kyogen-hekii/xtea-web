import { expect, test } from 'vitest';
import { computedBinaryFixture } from '../../../tests/fixtures/sql-computed-binary';
import { newDocument, newField, newTable } from '@xtea/model';
import {
  multipleVolatilePredicates,
  singleVolatilePredicates,
} from '../../../tests/fixtures/sql-volatile-order';
import { openDatabase } from './sqlite';
import { compileFixedWhere } from './application-fixed-where';
import { runBoundedOperatorRead } from './application-operator-isolate';
import { __sqliteHelperTest as helper } from './sqlite-helper';

function fixture() {
  helper.reset();
  const db = openDatabase(':memory:');
  const table = newTable('F', 'F');
  table.fields = [{ ...newField('ID', 'ID'), type: 'INTEGER', size: 10 }];
  const document = newDocument('runtime', 'VOLATILE', 'Volatile');
  document.tables = [table];
  db.exec('CREATE TABLE F(ID INTEGER PRIMARY KEY);INSERT INTO F VALUES(1),(2)');
  let probes = 0;
  db.function('xtea_sql_sysfun', { deterministic: false, varargs: true }, () => {
    probes++;
    return '0.25';
  });
  const snapshot = () => ({
    schema: db.prepare('SELECT * FROM sqlite_schema ORDER BY type,name').all(),
    rows: db.prepare('SELECT * FROM F ORDER BY ID').all(),
  });
  const before = snapshot(),
    metadata = structuredClone(document);
  function read(text: string, mode: string) {
    const compiled = compileFixedWhere(db, table, text, 'r', {}, document);
    const sql = 'SELECT ID FROM F r WHERE ' + compiled.sql + ' ORDER BY ID';
    if (mode === 'main')
      return db
        .prepare(sql)
        .all(...compiled.params)
        .map((row) => ({ ID: String(row.ID) }));
    const counts = helper.counts();
    if (mode === 'one-shot') helper.fallbackOnce();
    const rows = runBoundedOperatorRead(db, sql, compiled.params);
    expect(helper.counts().fallbacks).toBe(counts.fallbacks + (mode === 'one-shot' ? 1 : 0));
    return rows;
  }
  return {
    db,
    read,
    snapshot,
    before,
    document,
    metadata,
    probes: () => probes,
    close: () => {
      db.close();
      helper.reset();
    },
  };
}
test.each(multipleVolatilePredicates)(
  'RV06 all routes refuse before any RNG probe/SQL dispatch: %s',
  (text) => {
    const f = fixture();
    try {
      for (const mode of ['main', 'persistent', 'one-shot']) {
        const counts = helper.counts();
        for (const candidate of [text, 'NOT (' + text + ')', 'NOT NOT (' + text + ')'])
          expect(() => f.read(candidate, mode)).toThrow(
            computedBinaryFixture(text)
              ? /D16\(a\).*区分3.*位置/s
              : /複数volatile呼出し.*D16\(a\).*位置/s,
          );
        expect(helper.counts()).toEqual(counts);
        expect(f.probes()).toBe(0);
      }
      expect(f.snapshot()).toEqual(f.before);
      expect(f.document).toEqual(f.metadata);
    } finally {
      f.close();
    }
  },
);
test.each(singleVolatilePredicates)(
  'RV06 accepted single/stable expression executes on main and both actual readers: %s',
  (text) => {
    const f = fixture();
    try {
      if (computedBinaryFixture(text)) {
        for (const mode of ['main', 'persistent', 'one-shot']) {
          const counts = helper.counts();
          expect(() => f.read(text, mode)).toThrow(/D16\(a\).*区分3.*位置/s);
          expect(helper.counts()).toEqual(counts);
        }
        expect(f.probes()).toBe(0);
        expect(f.snapshot()).toEqual(f.before);
        expect(f.document).toEqual(f.metadata);
        return;
      }
      for (const mode of ['main', 'persistent', 'one-shot'])
        expect(f.read(text, mode)).toEqual([{ ID: '1' }, { ID: '2' }]);
      // Separate statements do not share a counter, even after all three readers.
      expect(f.read(text, 'main')).toEqual([{ ID: '1' }, { ID: '2' }]);
      expect(f.snapshot()).toEqual(f.before);
      expect(f.document).toEqual(f.metadata);
    } finally {
      f.close();
    }
  },
);

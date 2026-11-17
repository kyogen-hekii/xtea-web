import { expect, test } from 'vitest';
import { DatabaseSync, constants } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SqlCompatibilityContext } from '@xtea/model';
import {
  bindSqlExecutionPreflight,
  assertSqlExecutionPreflight,
  sqlExecutionDependencyArguments,
  sqlPinnedExecutionDependencies,
} from './sql-execution-dependencies';
import { sqlDependencyCollector, validateSqlDefaultDependencies } from './sql-native-functions';
import { readSqlContext, writeSqlContext } from './sql-compatibility-context';
import { withSqlPolicy } from './connection-sql-policy';
const context: SqlCompatibilityContext = {
  version: 1,
  connectionUser: 'Owner',
  currentSchema: 'Business',
  sqlAuthorization: true,
  currentRole: null,
  territory: 'en_US',
  formatProfile: 'java8-en-US-long-utc-v1',
};
const collector = sqlDependencyCollector(context, true);
collector.add({ kind: 'case', value: "UPPER('O''Reilly')" });
const metadata = JSON.stringify(collector.values()),
  quoted = "'" + metadata.replaceAll("'", "''") + "'";
const carrier = (value = '1') => 'xtea_sql_execution_context(' + quoted + ',' + value + ')';
function fixture(rows = 3) {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE R(ID INTEGER);');
  for (let id = 1; id <= rows; id++) db.prepare('INSERT INTO R VALUES(?)').run(id);
  writeSqlContext(db, 0, context);
  let checks = 0,
    scanned = 0;
  db.function('xtea_sql_execution_context', (metadata, value) => {
    assertSqlExecutionPreflight(db, metadata);
    return value;
  });
  db.function('probe', () => {
    scanned++;
    return 1;
  });
  bindSqlExecutionPreflight(db, (dependencies) => {
    checks++;
    validateSqlDefaultDependencies(dependencies, readSqlContext(db).context);
  });
  return { db, checks: () => checks, scanned: () => scanned };
}
test('RV09 SQL metadata discovery ignores comments/quoted data and preserves literal escaping', () => {
  const sql =
    'SELECT \'xtea_sql_execution_context("not metadata",1)\', "xtea_sql_execution_context"(' +
    quoted +
    ',1) /* xtea_sql_execution_context(?,1) */ -- xtea_sql_execution_context(?,1)\n';
  const descriptor = sqlExecutionDependencyArguments(sql);
  expect(descriptor.arguments).toHaveLength(1);
  expect(sqlPinnedExecutionDependencies(descriptor, [])).toEqual(collector.values());
  expect(
    sqlExecutionDependencyArguments("SELECT 'xtea_sql_execution_context(?,1)' /* ignored */")
      .arguments,
  ).toEqual([]);
});
test.each([
  ['SELECT xtea_sql_execution_context(?,1)', [metadata]],
  ['SELECT ? AS unused,xtea_sql_execution_context(?,1)', [123, metadata]],
  ['SELECT xtea_sql_execution_context(?2,1)', [123, metadata]],
  ['SELECT :unused,xtea_sql_execution_context(?,1)', [{ ':unused': 123 }, metadata]],
  ['SELECT xtea_sql_execution_context(:meta,1)', [{ ':meta': metadata }]],
  ['SELECT xtea_sql_execution_context(@meta,1)', [{ meta: metadata }]],
  ['SELECT xtea_sql_execution_context($meta,1)', [{ $meta: metadata }]],
  ['SELECT :meta,xtea_sql_execution_context(:meta,1)', [{ meta: metadata }]],
] as [string, unknown[]][])(
  'RV09 resolves literal/anonymous/named dependency binding before execution: %s',
  (sql, args) => {
    expect(sqlPinnedExecutionDependencies(sqlExecutionDependencyArguments(sql), args)).toEqual(
      collector.values(),
    );
    const f = fixture();
    try {
      const statement = f.db.prepare(sql);
      expect(() => Reflect.apply(statement.all, statement, args)).not.toThrow();
      expect(f.checks()).toBe(1);
      expect(f.db.isTransaction).toBe(false);
    } finally {
      f.db.close();
    }
  },
);
test('RV09 malformed/dynamic metadata fails closed; unpinned DEFAULT metadata is not frozen', () => {
  const f = fixture(0);
  try {
    for (const sql of [
      "SELECT xtea_sql_execution_context('bad',1) WHERE 0=1",
      'SELECT xtea_sql_execution_context(NULL,1) WHERE 0=1',
      "SELECT xtea_sql_execution_context(upper('bad'),1) WHERE 0=1",
    ])
      expect(() => f.db.prepare(sql).all()).toThrow('D15');
    expect(
      sqlPinnedExecutionDependencies(
        sqlExecutionDependencyArguments(
          'SELECT xtea_sql_default_context(\'[{"kind":"register","name":"USER"}]\',NULL)',
        ),
        [],
      ),
    ).toEqual([]);
    expect(f.db.isTransaction).toBe(false);
  } finally {
    f.db.close();
  }
});
test.each(['all', 'get', 'run', 'iterate', 'exec'] as const)(
  'RV09 %s preflights once, even with empty/optimizer-skipped scans and prepared reuse',
  (method) => {
    const f = fixture(0);
    try {
      const sql = 'SELECT COUNT(*) AS N FROM R WHERE 0=1 AND ' + carrier('probe()'),
        statement = f.db.prepare(sql);
      const run = () =>
        method === 'exec'
          ? f.db.exec(sql)
          : method === 'iterate'
            ? [...statement.iterate()]
            : statement[method]();
      run();
      expect(f.checks()).toBe(1);
      expect(f.scanned()).toBe(0);
      expect(f.db.isTransaction).toBe(false);
      writeSqlContext(f.db, readSqlContext(f.db).revision, null);
      expect(run).toThrow('D15');
      expect(f.checks()).toBe(2);
      expect(f.scanned()).toBe(0);
      expect(f.db.isTransaction).toBe(false);
    } finally {
      f.db.close();
    }
  },
);
test('RV09 validation is once per execution, not once per row or prepare', () => {
  const f = fixture(50);
  try {
    const s = f.db.prepare('SELECT ID FROM R WHERE ' + carrier('probe()'));
    expect(f.checks()).toBe(0);
    expect(s.all()).toHaveLength(50);
    expect(f.checks()).toBe(1);
    expect(f.scanned()).toBe(50);
    s.all();
    expect(f.checks()).toBe(2);
    expect(f.scanned()).toBe(100);
  } finally {
    f.db.close();
  }
});
test('RV09 explicit transaction scripts cannot replace the pinned statement snapshot', () => {
  const f = fixture();
  try {
    expect(() => f.db.exec('BEGIN;SELECT ID FROM R WHERE ' + carrier() + ';COMMIT')).toThrow('D15');
    expect(f.db.isTransaction).toBe(false);
    expect(f.checks()).toBe(0);
  } finally {
    f.db.close();
  }
});

test('RV09 borrowed transactions are never ended; failures and iterator return release owned snapshots', () => {
  const f = fixture();
  try {
    const s = f.db.prepare('SELECT ID FROM R WHERE ' + carrier());
    const iterator = s.iterate();
    expect(f.db.isTransaction).toBe(false);
    expect(iterator.next().done).toBe(false);
    expect(f.db.isTransaction).toBe(false);
    iterator.return?.();
    expect(f.db.isTransaction).toBe(false);
    f.db.exec('BEGIN');
    s.all();
    expect(f.db.isTransaction).toBe(true);
    writeSqlContext(f.db, readSqlContext(f.db).revision, null);
    expect(() => s.all()).toThrow('D15');
    expect(f.db.isTransaction).toBe(true);
    f.db.exec('ROLLBACK');
    expect(f.db.isTransaction).toBe(false);
    f.db.function('broken', () => {
      throw Error('broken row');
    });
    expect(() => f.db.prepare('SELECT broken() FROM R WHERE ' + carrier()).all()).toThrow(
      'broken row',
    );
    expect(f.db.isTransaction).toBe(false);
  } finally {
    f.db.close();
  }
});
test('RV09 interleaved pinned iterators retain one owned snapshot until the last cursor closes', () => {
  const f = fixture();
  try {
    const a = f.db.prepare('SELECT ID FROM R WHERE ' + carrier()).iterate(),
      b = f.db.prepare('SELECT ID FROM R WHERE ' + carrier('probe()')).iterate();
    expect(a.next().done).toBe(false);
    expect(b.next().done).toBe(false);
    a.return?.();
    expect(f.db.isTransaction).toBe(false);
    expect(b.next().done).toBe(false);
    b.return?.();
    expect(f.db.isTransaction).toBe(false);
    expect(f.checks()).toBe(2);
  } finally {
    f.db.close();
  }
});

test.each(['normal', 'exception', 'return'] as const)(
  'RV11 read ownership %s denies DML/DDL/control and never becomes a native transaction',
  (exit) => {
    const f = fixture();
    try {
      const write = f.db.prepare('UPDATE R SET ID=ID+10'),
        ddl = f.db.prepare('CREATE TABLE escaped(ID INTEGER)'),
        control = f.db.prepare('COMMIT'),
        cursor = f.db.prepare('SELECT ID FROM R WHERE ' + carrier()).iterate();
      expect(cursor.next().done).toBe(false);
      expect(f.db.isTransaction).toBe(false);
      for (const statement of [write, ddl, control])
        for (const method of ['all', 'get', 'run', 'iterate'] as const)
          expect(() =>
            method === 'iterate' ? [...statement.iterate()] : statement[method](),
          ).toThrow('D15');
      for (const sql of [
        'UPDATE R SET ID=9',
        'CREATE TABLE escaped(ID INTEGER)',
        'BEGIN',
        'COMMIT',
        'ROLLBACK',
        'PRAGMA query_only=OFF',
      ])
        expect(() => f.db.exec(sql)).toThrow(/authorized/i);
      expect(() => f.db.prepare('UPDATE R SET ID=9')).toThrow(/authorized/i);
      expect(f.db.prepare('PRAGMA table_info(R)').all().length).toBe(1);
      f.db.setAuthorizer(null);
      expect(() => write.run()).toThrow('D15');
      if (exit === 'normal') expect([...cursor]).toHaveLength(2);
      else if (exit === 'exception')
        expect(() => cursor.throw?.(Error('consumer failed'))).toThrow('consumer failed');
      else cursor.return?.();
      expect(f.db.isTransaction).toBe(false);
      expect(f.db.prepare('SELECT ID FROM R ORDER BY ID').all()).toEqual([
        { ID: 1 },
        { ID: 2 },
        { ID: 3 },
      ]);
      f.db.exec('BEGIN IMMEDIATE;ROLLBACK');
    } finally {
      f.db.close();
    }
  },
);
test('RV11 a statement prepared before read ownership cannot write through a scalar callback', () => {
  const f = fixture();
  try {
    const write = f.db.prepare('UPDATE R SET ID=ID+10');
    f.db.function('attempt_write', () => {
      write.run();
      return 1;
    });
    expect(() => f.db.prepare('SELECT attempt_write() FROM R WHERE ' + carrier()).all()).toThrow(
      'D15',
    );
    expect(f.db.isTransaction).toBe(false);
    expect(f.db.prepare('SELECT ID FROM R ORDER BY ID').all()).toEqual([
      { ID: 1 },
      { ID: 2 },
      { ID: 3 },
    ]);
    f.db.exec('BEGIN;ROLLBACK');
  } finally {
    f.db.close();
  }
});
test('RV11 an active autocommit write cursor cannot be mistaken for read ownership', () => {
  const f = fixture();
  try {
    const writer = f.db.prepare('UPDATE R SET ID=ID+10 RETURNING ID').iterate();
    expect(writer.next().done).toBe(false);
    expect(f.db.isTransaction).toBe(false);
    expect(() => f.db.prepare('SELECT ID FROM R WHERE ' + carrier()).all()).toThrow(
      /実行中の更新cursor/,
    );
    writer.return?.();
    expect(f.db.prepare('SELECT ID FROM R WHERE ' + carrier()).all()).toHaveLength(3);
    const before = f.db.prepare('SELECT ID FROM R ORDER BY ID').all();
    f.db.function('read_from_write', () => {
      f.db.prepare('SELECT ID FROM R WHERE ' + carrier()).all();
      return 1;
    });
    expect(() => f.db.exec('UPDATE R SET ID=ID+read_from_write()')).toThrow(/実行中の更新cursor/);
    expect(f.db.prepare('SELECT ID FROM R ORDER BY ID').all()).toEqual(before);
  } finally {
    f.db.close();
  }
});
test('RV11 even an empty main schema retains one implicit snapshot across preflight and execution', () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-rv11-empty-')),
    path = join(root, 'data.sqlite3'),
    writer = new DatabaseSync(path),
    reader = new DatabaseSync(path);
  try {
    writer.exec('PRAGMA journal_mode=WAL');
    reader.function('xtea_sql_execution_context', (metadata, value) => {
      assertSqlExecutionPreflight(reader, metadata);
      return value;
    });
    bindSqlExecutionPreflight(reader, () => {
      expect(reader.isTransaction).toBe(false);
      writer.exec('CREATE TABLE after_validation(ID INTEGER)');
    });
    expect(
      reader.prepare('SELECT count(*) AS N FROM main.sqlite_schema WHERE ' + carrier()).get(),
    ).toEqual({ N: 0 });
    expect(reader.isTransaction).toBe(false);
    expect(reader.prepare('SELECT count(*) AS N FROM main.sqlite_schema').get()).toEqual({ N: 1 });
  } finally {
    reader.close();
    writer.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('RV09 preflight shares the main WAL read snapshot with execution and notices the next writer revision on reuse', () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-rv09-snapshot-')),
    path = join(root, 'data.sqlite3'),
    writer = new DatabaseSync(path),
    reader = new DatabaseSync(path);
  try {
    writer.exec('PRAGMA journal_mode=WAL;CREATE TABLE R(ID INTEGER);INSERT INTO R VALUES(1)');
    writeSqlContext(writer, 0, context);
    reader.function('xtea_sql_execution_context', (_metadata, value) => value);
    let changed = false;
    bindSqlExecutionPreflight(reader, (dependencies) => {
      validateSqlDefaultDependencies(dependencies, readSqlContext(reader).context);
      if (!changed) {
        writer.exec('UPDATE R SET ID=2');
        writeSqlContext(writer, 1, { ...context, connectionUser: 'Next' });
        changed = true;
      }
    });
    const s = reader.prepare('SELECT ID FROM R WHERE ' + carrier());
    expect(s.all()).toEqual([{ ID: 1 }]);
    expect(writer.prepare('SELECT ID FROM R').all()).toEqual([{ ID: 2 }]);
    expect(() => s.all()).toThrow('D15');
    expect(reader.isTransaction).toBe(false);
  } finally {
    reader.close();
    writer.close();
    rmSync(root, { recursive: true, force: true });
  }
});
test('RV09 host snapshot/metadata allowances compose with read policies without granting guest transaction or management reads', () => {
  const f = fixture();
  try {
    const policy = (code: number, a: string | null, _b: string | null, schema: string | null) =>
      [constants.SQLITE_SELECT, constants.SQLITE_FUNCTION].includes(code) ||
      (code === constants.SQLITE_READ && schema === 'main' && a === 'R')
        ? constants.SQLITE_OK
        : constants.SQLITE_DENY;
    withSqlPolicy(f.db, policy, () => {
      expect(f.db.prepare('SELECT ID FROM R WHERE ' + carrier()).all()).toHaveLength(3);
      expect(() => f.db.exec('BEGIN')).toThrow();
      expect(() => f.db.prepare('SELECT context FROM xtea_sql_context_versions').all()).toThrow();
    });
    expect(f.db.isTransaction).toBe(false);
    writeSqlContext(f.db, readSqlContext(f.db).revision, null);
    withSqlPolicy(f.db, policy, () => {
      expect(() => f.db.prepare('SELECT ID FROM R WHERE ' + carrier()).all()).toThrow('D15');
      expect(() => f.db.exec('BEGIN')).toThrow();
    });
    expect(f.db.isTransaction).toBe(false);
  } finally {
    f.db.close();
  }
});

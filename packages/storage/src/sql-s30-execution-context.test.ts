import { expect, test } from 'vitest';
import {
  newDocument,
  newTable,
  newField,
  newFunction,
  type SqlCompatibilityContext,
} from '@xtea/model';
import { openDatabase } from './sqlite';
import { compileFixedWhere } from './application-fixed-where';
import { runBoundedOperatorRead } from './application-operator-isolate';
import { readSqlContext, writeSqlContext } from './sql-compatibility-context';
import { __sqliteHelperTest as helper } from './sqlite-helper';
import { executeMigration } from './application-migration';
import { compileQuery } from './application-query';
const profiles = [
  { territory: 'en_US', formatProfile: 'java8-en-US-long-utc-v1', date: 'February 29, 2028' },
  { territory: 'ja_JP', formatProfile: 'java8-ja-JP-long-utc-v1', date: '2028/02/29' },
] as const;
function fixture(sample: (typeof profiles)[number], empty = false) {
  helper.reset();
  const db = openDatabase(':memory:'),
    table = newTable('R', 'R'),
    document = newDocument('runtime', 'Replay', 'Replay');
  table.fields = [
    { ...newField('ID', 'ID'), type: 'INTEGER', size: 10 },
    { ...newField('D', 'D'), type: 'DATE', size: 10 },
  ];
  document.tables = [table];
  db.exec('CREATE TABLE R(ID INTEGER PRIMARY KEY,D TEXT)');
  if (!empty) db.exec("INSERT INTO R VALUES(1,'2028-02-29'),(2,NULL)");
  const context: SqlCompatibilityContext = {
    version: 1,
    connectionUser: 'Owner',
    currentSchema: 'Business',
    currentRole: null,
    sqlAuthorization: true,
    territory: sample.territory,
    formatProfile: sample.formatProfile,
  };
  writeSqlContext(db, 0, context);
  const compile = (where: string, parameters?: readonly (string | null)[]) =>
    compileFixedWhere(db, table, where, 'r', { logicalTables: true, parameters }, document);
  return {
    db,
    table,
    document,
    context,
    compile,
    set(value: SqlCompatibilityContext | null) {
      writeSqlContext(db, readSqlContext(db).revision, value);
    },
    close() {
      db.close();
      helper.reset();
    },
  };
}
for (const sample of profiles)
  for (const empty of [false, true])
    for (const shape of ['predicate', 'skip-before', 'skip-after'] as const)
      test(`RV09 ${sample.territory} empty=${empty} ${shape}: every reader rejects withdrawn/changed pins before rows or COUNT`, () => {
        const f = fixture(sample, empty);
        try {
          const compiled = f.compile("D='" + sample.date + "'");
          expect(compiled.sql).toContain('xtea_sql_execution_context');
          const where =
            shape === 'predicate'
              ? compiled.sql
              : shape === 'skip-before'
                ? '0=1 AND (' + compiled.sql + ')'
                : '(' + compiled.sql + ') AND 0=1';
          const queries = [
            'SELECT r.ID FROM R r WHERE ' + where,
            'SELECT COUNT(*) AS N FROM R r WHERE ' + where,
          ];
          const prepared = queries.map((sql) => f.db.prepare(sql));
          // The optimizer may completely skip the scan; both still execute preflight.
          const expected = empty || shape !== 'predicate' ? [] : [{ ID: 1 }];
          expect(prepared[0]!.all(...compiled.params)).toEqual(expected);
          expect(prepared[1]!.get(...compiled.params)!.N).toBe(expected.length);
          const before = f.db.prepare('SELECT * FROM R ORDER BY ID').all();
          for (const context of [
            null,
            { ...f.context, territory: null, formatProfile: null },
            {
              ...f.context,
              territory: sample.territory === 'en_US' ? 'ja_JP' : 'en_US',
              formatProfile:
                sample.territory === 'en_US'
                  ? 'java8-ja-JP-long-utc-v1'
                  : 'java8-en-US-long-utc-v1',
            },
            { ...f.context, connectionUser: 'Other' },
          ] as (SqlCompatibilityContext | null)[]) {
            f.set(context);
            for (let index = 0; index < queries.length; index++) {
              expect(() => prepared[index]!.all(...compiled.params)).toThrow('D15');
              expect(() => prepared[index]!.get(...compiled.params)).toThrow('D15');
              expect(() => [...prepared[index]!.iterate(...compiled.params)]).toThrow('D15');
              expect(f.db.isTransaction).toBe(false);
              const counts = helper.counts();
              expect(() => runBoundedOperatorRead(f.db, queries[index]!, compiled.params)).toThrow(
                'D15',
              );
              expect(helper.counts().fallbacks).toBe(counts.fallbacks);
              helper.fallbackOnce();
              expect(() => runBoundedOperatorRead(f.db, queries[index]!, compiled.params)).toThrow(
                'D15',
              );
              expect(helper.counts().fallbacks).toBe(counts.fallbacks + 1);
            }
            expect(f.db.prepare('SELECT * FROM R ORDER BY ID').all()).toEqual(before);
          }
          f.set(f.context);
          expect(prepared[0]!.all(...compiled.params)).toEqual(expected);
          expect(f.db.isTransaction).toBe(false);
        } finally {
          f.close();
        }
      });
test('RV09 native metadata carriers assert the correct frame while iterators interleave', () => {
  const f = fixture(profiles[0]);
  try {
    const date = f.compile("D='February 29, 2028'"),
      user = f.compile("USER='Owner'"),
      a = f.db.prepare('SELECT ID FROM R r WHERE ' + date.sql).iterate(...date.params),
      b = f.db.prepare('SELECT ID FROM R r WHERE ' + user.sql).iterate(...user.params);
    expect(a.next().value).toEqual({ ID: 1 });
    expect(b.next().value).toEqual({ ID: 1 });
    a.return?.();
    expect(f.db.isTransaction).toBe(false);
    expect(b.next().value).toEqual({ ID: 2 });
    b.return?.();
    expect(f.db.isTransaction).toBe(false);
    f.set(null);
    expect(() => f.db.prepare('SELECT ID FROM R r WHERE ' + date.sql).all(...date.params)).toThrow(
      'D15',
    );
  } finally {
    f.close();
  }
});

test('RV09 legacy pinned WHERE CASE SQL also preflights on an empty scan in all readers', () => {
  const f = fixture(profiles[0], true);
  try {
    const q = f.compile("D='February 29, 2028'"),
      sql =
        'SELECT COUNT(*) AS N FROM R r WHERE 0=1 AND ' +
        q.sql.replaceAll('xtea_sql_execution_context', 'xtea_sql_default_context');
    f.set(null);
    expect(() => f.db.prepare(sql).get(...q.params)).toThrow('D15');
    const counts = helper.counts();
    expect(() => runBoundedOperatorRead(f.db, sql, q.params)).toThrow('D15');
    expect(helper.counts().fallbacks).toBe(counts.fallbacks);
    helper.fallbackOnce();
    expect(() => runBoundedOperatorRead(f.db, sql, q.params)).toThrow('D15');
    expect(helper.counts().fallbacks).toBe(counts.fallbacks + 1);
  } finally {
    f.close();
  }
});
test.each([false, true])(
  'RV09 ISO/NULL binds remain unpinned on skipped/empty scans: empty=%s',
  (empty) => {
    const f = fixture(profiles[0], empty);
    try {
      const compiled = [f.compile("D='2028-02-29'"), f.compile('D=?', [null])];
      for (const q of compiled) expect(q.sql).not.toContain('xtea_sql_execution_context');
      for (const context of [
        null,
        { ...f.context, territory: 'ja_JP', formatProfile: 'java8-ja-JP-long-utc-v1' },
      ] as (SqlCompatibilityContext | null)[]) {
        f.set(context);
        for (const q of compiled) {
          const sql = 'SELECT COUNT(*) AS N FROM R r WHERE 0=1 AND (' + q.sql + ')';
          expect(f.db.prepare(sql).get(...q.params)!.N).toBe(0);
          const counts = helper.counts();
          expect(runBoundedOperatorRead(f.db, sql, q.params)).toEqual([{ N: '0' }]);
          expect(helper.counts().fallbacks).toBe(counts.fallbacks);
          helper.fallbackOnce();
          expect(runBoundedOperatorRead(f.db, sql, q.params)).toEqual([{ N: '0' }]);
          expect(helper.counts().fallbacks).toBe(counts.fallbacks + 1);
        }
      }
    } finally {
      f.close();
    }
  },
);
test.each(['parent', 'required-list'] as const)(
  'RV09 shared compileQuery %s outer 0=1 cannot suppress execution preflight or COUNT refusal',
  (source) => {
    const f = fixture(profiles[0]);
    try {
      f.db.exec(
        'CREATE TABLE xtea_table_bindings(document TEXT,table_id TEXT,physical TEXT,definition TEXT)',
      );
      f.db
        .prepare('INSERT INTO xtea_table_bindings VALUES(?,?,?,?)')
        .run(f.document.id, f.table.id, 'R', JSON.stringify(f.table));
      const fn = newFunction('List', f.table, 'XF300');
      fn.attributes.FixedWhere = "D='February 29, 2028'";
      f.document.functions = [fn];
      if (source === 'required-list') {
        f.table.fields[1]!.attributes.TypeOptions = 'VALUES(;)';
        fn.filters = [{ source: 'R.D', caption: '', visible: true, options: 'PROMPT_LIST2' }];
      }
      const plan = compileQuery(
        f.db,
        f.document,
        f.table,
        fn,
        {},
        source === 'parent' ? { sql: '0=1', params: [] } : undefined,
      );
      if (source === 'required-list')
        expect(plan.filterPromptLists['0']).toMatchObject({ mode: 'required', items: [] });
      expect(plan.where).toContain('0=1');
      expect(plan.where).toContain('xtea_sql_execution_context');
      const sql = 'SELECT COUNT(*) AS N FROM ' + plan.from + plan.where,
        statement = f.db.prepare(sql);
      expect(statement.get(...plan.params)!.N).toBe(0);
      f.set(null);
      expect(() => statement.get(...plan.params)).toThrow('D15');
      const counts = helper.counts();
      expect(() => runBoundedOperatorRead(f.db, sql, plan.params)).toThrow('D15');
      expect(helper.counts().fallbacks).toBe(counts.fallbacks);
      helper.fallbackOnce();
      expect(() => runBoundedOperatorRead(f.db, sql, plan.params)).toThrow('D15');
      expect(helper.counts().fallbacks).toBe(counts.fallbacks + 1);
    } finally {
      f.close();
    }
  },
);

test('RV09 unpinned DEFAULT still reads the then-current context and preserves ordinary rollback behavior', () => {
  const f = fixture(profiles[0]);
  try {
    f.db.exec(
      'CREATE TABLE xtea_table_bindings(document TEXT NOT NULL,table_id TEXT NOT NULL,physical TEXT NOT NULL UNIQUE,definition TEXT NOT NULL,PRIMARY KEY(document,table_id)) STRICT',
    );
    const table = newTable('DEFAULT_ROW', 'Defaults');
    table.fields = [
      { ...newField('ID', 'ID'), type: 'INTEGER', nullable: false },
      { ...newField('V', 'V'), type: 'DATE', attributes: { Default: 'DATE(LENGTH(USER))' } },
    ];
    table.keys = [{ type: 'PK', fields: ['ID'] }];
    const document = newDocument('runtime', 'Defaults', 'Defaults');
    document.tables = [table];
    executeMigration(f.db, document, 1, () => '');
    const physical = String(
        f.db.prepare('SELECT physical FROM xtea_table_bindings').get()!.physical,
      ),
      insert = f.db.prepare('INSERT INTO "' + physical + '"(ID) VALUES(?)');
    insert.run(1);
    f.set({ ...f.context, connectionUser: 'Owners' });
    insert.run(2);
    expect(f.db.prepare('SELECT V FROM "' + physical + '" ORDER BY ID').all()).toEqual([
      { V: '1970-01-05' },
      { V: '1970-01-06' },
    ]);
    f.set(null);
    expect(() => insert.run(3)).toThrow('D15');
    expect(f.db.prepare('SELECT COUNT(*) AS N FROM "' + physical + '"').get()!.N).toBe(2);
    expect(f.db.isTransaction).toBe(false);
  } finally {
    f.close();
  }
});

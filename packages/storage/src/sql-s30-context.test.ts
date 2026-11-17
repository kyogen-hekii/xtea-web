import { expect, test } from 'vitest';
import type { SQLInputValue } from 'node:sqlite';
import { bindSession, newRuntimeSession } from './application-session';
import { newDocument, newField, newTable, type SqlCompatibilityContext } from '@xtea/model';
import { openDatabase } from './sqlite';
import { compileFixedWhere } from './application-fixed-where';
import { writeSqlContext, readSqlContext } from './sql-compatibility-context';
import { runBoundedOperatorRead } from './application-operator-isolate';
import { __sqliteHelperTest as helper } from './sqlite-helper';

const profiles = [
  {
    name: 'en_US',
    profile: 'java8-en-US-long-utc-v1',
    date: 'February 29, 2028',
    time: '1:02:03 PM UTC',
    stamp: 'February 29, 2028 1:02:03 PM UTC',
  },
  {
    name: 'ja_JP',
    profile: 'java8-ja-JP-long-utc-v1',
    date: '2028/02/29',
    time: '13:02:03 UTC',
    stamp: '2028/02/29 13:02:03 UTC',
  },
] as const;
function fixture(sample: (typeof profiles)[number]) {
  helper.reset();
  const db = openDatabase(':memory:');
  const table = newTable('R', 'Profile rows');
  table.fields = [
    { ...newField('ID', 'ID'), type: 'INTEGER', size: 10 },
    ...['S', 'DS', 'TS', 'SS'].map((id) => ({ ...newField(id, id), type: 'VARCHAR', size: 100 })),
    { ...newField('D', 'D'), type: 'DATE', size: 10 },
    { ...newField('T', 'T'), type: 'TIME', size: 8 },
    { ...newField('ST', 'ST'), type: 'TIMESTAMP', size: 29 },
  ];
  const doc = newDocument('runtime', 'ContextRows', 'Context rows');
  doc.tables = [table];
  const context: SqlCompatibilityContext = {
    version: 1,
    connectionUser: 'SQL_OWNER',
    currentSchema: 'Biz "A"',
    sqlAuthorization: true,
    currentRole: 'Sales "lead"',
    territory: sample.name,
    formatProfile: sample.profile,
  };
  db.exec(
    'CREATE TABLE R(ID INTEGER PRIMARY KEY,S TEXT,DS TEXT,TS TEXT,SS TEXT,D TEXT,T TEXT,ST TEXT)',
  );
  const rows = ['Straße', 'ΟΣ', 'İ', 'ﬃ', null].map((S, index) => ({
    ID: index + 1,
    S,
    DS: S === null ? null : sample.date,
    TS: S === null ? null : sample.time,
    SS: S === null ? null : sample.stamp,
    D: S === null ? null : '2028-02-29',
    T: S === null ? null : '13:02:03',
    ST: S === null ? null : '2028-02-29 13:02:03',
  }));
  for (const row of rows)
    db.prepare('INSERT INTO R VALUES(?,?,?,?,?,?,?,?)').run(...Object.values(row));
  writeSqlContext(db, 0, context);
  const session = newRuntimeSession(db, doc, 1);
  Object.assign(session.attributes, {
    LocaleDate: sample.date,
    LocaleTime: sample.time,
    LocaleStamp: sample.stamp,
  });
  bindSession(db, session, doc);
  const compile = (
    text: string,
    parameters?: readonly SQLInputValue[] | Readonly<Record<string, SQLInputValue>>,
  ) => {
    const result = compileFixedWhere(
      db,
      table,
      text,
      'r',
      { logicalTables: true, parameters },
      doc,
    );
    return {
      sql: 'SELECT r.* FROM R r WHERE ' + result.sql + ' ORDER BY ID',
      params: result.params,
    };
  };
  const run = (query: ReturnType<typeof compile>, ids: number[], failure?: string) => {
    const expected = rows.filter((row) => ids.includes(row.ID)),
      counts = helper.counts();
    if (failure) {
      expect(() => db.prepare(query.sql).all(...query.params)).toThrow(failure);
      expect(() => runBoundedOperatorRead(db, query.sql, query.params)).toThrow(failure);
    } else {
      expect(db.prepare(query.sql).all(...query.params)).toEqual(expected);
      expect(runBoundedOperatorRead(db, query.sql, query.params)).toEqual(
        expected.map((row) => ({ ...row, ID: String(row.ID) })),
      );
    }
    expect(helper.counts().fallbacks).toBe(counts.fallbacks);
    helper.fallbackOnce();
    if (failure) expect(() => runBoundedOperatorRead(db, query.sql, query.params)).toThrow(failure);
    else
      expect(runBoundedOperatorRead(db, query.sql, query.params)).toEqual(
        expected.map((row) => ({ ...row, ID: String(row.ID) })),
      );
    expect(helper.counts().fallbacks).toBe(counts.fallbacks + 1);
    expect(db.prepare('SELECT * FROM R ORDER BY ID').all()).toEqual(rows);
  };
  return {
    db,
    table,
    doc,
    context,
    session,
    compile,
    run,
    set(value: SqlCompatibilityContext | null) {
      writeSqlContext(db, readSqlContext(db).revision, value);
    },
    close() {
      db.close();
      helper.reset();
    },
  };
}
for (const sample of profiles) {
  const families = [
    ['D', sample.date, 'LocaleDate'],
    ['T', sample.time, 'LocaleTime'],
    ['ST', sample.stamp, 'LocaleStamp'],
  ] as const;
  for (const [field, original, attribute] of families)
    for (const form of ['literal', 'positional', 'named', 'session', 'user'] as const)
      test.each(['comparison', 'IN', 'BETWEEN'] as const)(
        `RV06 ${sample.name} ${field} ${form} %s retains locale source across every reader`,
        (shape) => {
          const f = fixture(sample);
          try {
            const token =
              form === 'literal'
                ? "'" + original + "'"
                : form === 'positional'
                  ? '?'
                  : form === 'named'
                    ? ':input'
                    : (form === 'session' ? 'SESSION_ATTRIBUTE:' : 'USER_ATTRIBUTE:') + attribute;
            const sql =
              shape === 'comparison'
                ? field + '=' + token
                : shape === 'IN'
                  ? field + ' IN(' + token + ')'
                  : field + ' BETWEEN ' + token + ' AND ' + token;
            const parameters =
              form === 'positional'
                ? Array(shape === 'BETWEEN' ? 2 : 1).fill(original)
                : form === 'named'
                  ? { ':input': original }
                  : undefined;
            const query = f.compile(sql, parameters);
            expect(query.sql).toContain(original);
            expect(query.sql).toContain('"source":"parse"');
            f.run(query, values);
            for (const context of [
              null,
              { ...f.context, territory: null, formatProfile: null },
              {
                ...f.context,
                territory: sample.name === 'en_US' ? 'ja_JP' : 'en_US',
                formatProfile:
                  sample.name === 'en_US' ? 'java8-ja-JP-long-utc-v1' : 'java8-en-US-long-utc-v1',
              },
              { ...f.context, currentSchema: 'OTHER_SCHEMA' },
            ] as (SqlCompatibilityContext | null)[]) {
              f.set(context);
              f.run(query, [], 'D15');
            }
            f.set(f.context);
            f.run(query, values);
          } finally {
            f.close();
          }
        },
      );
}

test.each(['D', 'T', 'ST'] as const)(
  'RV06 ISO %s literal/parameter/attribute and explicit forms stay context-independent',
  (field) => {
    const f = fixture(profiles[0]);
    try {
      const original =
        field === 'D' ? '2028-02-29' : field === 'T' ? '13:02:03' : '2028-02-29 13:02:03';
      const type = field === 'D' ? 'DATE' : field === 'T' ? 'TIME' : 'TIMESTAMP';
      f.session.attributes.ISO = original;
      const queries = [
        f.compile(field + "='" + original + "'"),
        f.compile(field + '=?', [original]),
        f.compile(field + '=:input', { ':input': original }),
        f.compile(field + '=SESSION_ATTRIBUTE:ISO'),
        f.compile(field + '=USER_ATTRIBUTE:ISO'),
        f.compile(field + ' IN(?)', [original]),
        f.compile(field + ' BETWEEN ? AND ?', [original, original]),
        f.compile(type + " '" + original + "'=" + field),
        f.compile(type + "('" + original + "')=" + field),
        f.compile("CAST('" + original + "' AS " + type + ')=' + field),
      ];
      for (const query of queries) expect(query.sql).not.toContain('bindingContext');
      for (const context of [
        f.context,
        { ...f.context, territory: null, formatProfile: null },
        null,
        {
          ...f.context,
          territory: 'ja_JP',
          formatProfile: 'java8-ja-JP-long-utc-v1',
          connectionUser: 'OTHER_OWNER',
        },
      ] as (SqlCompatibilityContext | null)[]) {
        f.set(context);
        for (const query of queries) f.run(query, values);
      }
    } finally {
      f.close();
    }
  },
);

test('RV06 retained immutable connection state and typed temporal copies have no D15 dependency', () => {
  const f = fixture(profiles[0]);
  try {
    const immutable = f.compile("IDENTITY_VAL_LOCAL() IS NULL AND CURRENT ISOLATION='CS'"),
      copy = f.compile('DATE(D)=D AND TIME(T)=T AND TIMESTAMP(ST)=ST');
    for (const query of [immutable, copy]) expect(query.sql).not.toContain('bindingContext');
    for (const context of [
      null,
      { ...f.context, territory: null, formatProfile: null },
      {
        ...f.context,
        connectionUser: 'Other',
        currentSchema: 'Other',
        currentRole: null,
        territory: 'ja_JP',
        formatProfile: 'java8-ja-JP-long-utc-v1',
      },
    ] as (SqlCompatibilityContext | null)[]) {
      f.set(context);
      f.run(immutable, all);
      f.run(copy, values);
    }
  } finally {
    f.close();
  }
});
test('RV06 unresolved ISO row input still compiles without a locale profile; the compiled assumption is explicit', () => {
  const f = fixture(profiles[0]);
  try {
    f.db.exec("UPDATE R SET DS='2028-02-29' WHERE DS IS NOT NULL");
    f.set(null);
    const query = f.compile('DATE(DS)=D');
    const before = f.db.prepare('SELECT * FROM R ORDER BY ID').all(),
      expected = before.filter((row) => row.ID !== 5);
    expect(f.db.prepare(query.sql).all(...query.params)).toEqual(expected);
    const counts = helper.counts();
    expect(runBoundedOperatorRead(f.db, query.sql, query.params)).toEqual(
      expected.map((row) => ({ ...row, ID: String(row.ID) })),
    );
    expect(helper.counts().fallbacks).toBe(counts.fallbacks);
    helper.fallbackOnce();
    expect(runBoundedOperatorRead(f.db, query.sql, query.params)).toEqual(
      expected.map((row) => ({ ...row, ID: String(row.ID) })),
    );
    expect(helper.counts().fallbacks).toBe(counts.fallbacks + 1);
    f.set(f.context);
    for (const mode of ['main', 'persistent', 'one-shot']) {
      const count = helper.counts();
      if (mode === 'one-shot') helper.fallbackOnce();
      expect(() =>
        mode === 'main'
          ? f.db.prepare(query.sql).all(...query.params)
          : runBoundedOperatorRead(f.db, query.sql, query.params),
      ).toThrow('D15');
      expect(helper.counts().fallbacks).toBe(count.fallbacks + (mode === 'one-shot' ? 1 : 0));
    }
    expect(f.db.prepare('SELECT * FROM R ORDER BY ID').all()).toEqual(before);
  } finally {
    f.close();
  }
});

test('RV06 NULL implicit binds need no context and retain SQL NULL truth', () => {
  const f = fixture(profiles[0]);
  try {
    f.session.attributes.Nil = null;
    const queries = ['D', 'T', 'ST'].flatMap((field) => [
      f.compile(field + '=?', [null]),
      f.compile(field + '=:input', { ':input': null }),
    ]);
    for (const query of queries) expect(query.sql).not.toContain('bindingContext');
    for (const prefix of ['SESSION_ATTRIBUTE:', 'USER_ATTRIBUTE:'])
      expect(() => f.compile('D=' + prefix + 'Nil')).toThrow('初期化されていません');
    for (const context of [
      null,
      { ...f.context, territory: 'ja_JP', formatProfile: 'java8-ja-JP-long-utc-v1' },
    ] as (SqlCompatibilityContext | null)[]) {
      f.set(context);
      for (const query of queries) f.run(query, []);
    }
  } finally {
    f.close();
  }
});

const all = [1, 2, 3, 4, 5],
  values = [1, 2, 3, 4];
for (const sample of profiles) {
  const cases: [string, number[]][] = [
    ["UPPER(S)='STRASSE'", [1]],
    ["UCASE(S)='STRASSE'", [1]],
    ["{fn UCASE(S)}='STRASSE'", [1]],
    ["LOWER(S)='ος'", [2]],
    ["LCASE(S)='ος'", [2]],
    ["{fn LCASE(S)}='ος'", [2]],
    ["UPPER(VARCHAR('ﬃ'))='FFI'", all],
    ["LOWER(VARCHAR('İ'))='i̇'", all],
    ['UPPER(CAST(NULL AS VARCHAR(10))) IS NULL', all],
    ["LENGTH(UPPER('ß'))=1 AND LENGTH(UPPER(VARCHAR('ß')))=2", all],
    ['DATE(DS)=D', values],
    ['TIME(TS)=T', values],
    ['TIMESTAMP(SS)=ST', values],
    ['CAST(DS AS DATE)=D', values],
    ['CAST(TS AS TIME)=T', values],
    ['CAST(SS AS TIMESTAMP)=ST', values],
    [`DATE('${sample.date}')=D`, values],
    [`TIME('${sample.time}')=T`, values],
    [`TIMESTAMP('${sample.stamp}')=ST`, values],
    [`CAST('${sample.date}' AS DATE)=D`, values],
    [`CAST('${sample.time}' AS TIME)=T`, values],
    [`CAST('${sample.stamp}' AS TIMESTAMP)=ST`, values],
    ['TIMESTAMP(DS,TS)=ST', values],
    [`ID IN(SELECT q.ID FROM R q WHERE q.D='${sample.date}')`, values],
    [`EXISTS(SELECT q.ID FROM R q WHERE q.T='${sample.time}' AND q.ID=R.ID)`, values],
    [
      `ID=(SELECT d.ID FROM (SELECT q.ID FROM R q WHERE q.ST='${sample.stamp}') d WHERE d.ID=1)`,
      [1],
    ],
    [`TIMESTAMP('${sample.date}','${sample.time}')=ST`, values],
    [`CASE WHEN ID=1 THEN D ELSE '${sample.date}' END=D`, values],
    [`COALESCE(D,DATE('${sample.date}'))=DATE('2028-02-29')`, all],
    [`NULLIF(D,DATE('${sample.date}')) IS NULL`, all],
    ["CAST(DATE '2028-02-29' AS CHAR(10))='2028-02-29'", all],
    ["CAST(TIME '13:02:03' AS CHAR(8))='13:02:03'", all],
    ["CAST(TIMESTAMP '2028-02-29 13:02:03' AS CHAR(29))='2028-02-29 13:02:03.0'", all],
    [`D='${sample.date}'`, values],
    [`DATE '${sample.date}'=D`, values],
    [`{d '${sample.date}'}=D`, values],
    [`TIME '${sample.time}'=T`, values],
    [`{t '${sample.time}'}=T`, values],
    [`TIMESTAMP '${sample.stamp}'=ST`, values],
    [`{ts '${sample.stamp}'}=ST`, values],
    ['YEAR(DS)=2028', values],
    ['MONTH(DS)=2', values],
    ['DAY(DS)=29', values],
    ['HOUR(TS)=13', values],
    ['MINUTE(TS)=2', values],
    ['SECOND(TS)=3', values],
    ["{fn TIMESTAMPADD(SQL_TSI_DAY,1,TIMESTAMP(SS))}=TIMESTAMP('2028-03-01 13:02:03')", values],
    ['{fn TIMESTAMPDIFF(SQL_TSI_SECOND,ST,TIMESTAMP(SS))}=0', values],
    ["TRIM(ST)='2028-02-29 13:02:03.0'", values],
    ["UPPER(ST)='2028-02-29 13:02:03.0'", values],
    ["LOWER(D)='2028-02-29'", values],
    ["D IN(SELECT DATE(q.DS) FROM R q WHERE UPPER(q.S)='STRASSE')", values],
  ];
  test.each(cases)(`S30 case 6 ${sample.name} shared profile: %s`, (text, ids) => {
    const f = fixture(sample);
    try {
      const query = f.compile(text);
      f.run(query, ids);
      for (const context of [
        null,
        { ...f.context, territory: null, formatProfile: null },
        {
          ...f.context,
          territory: sample.name === 'en_US' ? 'ja_JP' : 'en_US',
          formatProfile:
            sample.name === 'en_US' ? 'java8-ja-JP-long-utc-v1' : 'java8-en-US-long-utc-v1',
        },
        { ...f.context, connectionUser: 'OTHER_OWNER' },
      ] as (SqlCompatibilityContext | null)[]) {
        f.set(context);
        f.run(query, [], 'D15');
      }
      f.set(f.context);
      f.run(query, ids);
    } finally {
      f.close();
    }
  });
  test.each(['COALESCE', 'NULLIF'])(
    `RV06 ${sample.name} unsupported untyped mixed temporal %s stays explicit`,
    (name) => {
      const f = fixture(sample);
      try {
        const counts = helper.counts();
        expect(() => f.compile(name + "(D,'" + sample.date + "') IS NULL")).toThrow(
          '結果の型が互換',
        );
        expect(helper.counts()).toEqual(counts);
      } finally {
        f.close();
      }
    },
  );
  test.each([
    'USER',
    'CURRENT_USER',
    'SESSION_USER',
    '{fn USER()}',
    'CURRENT SCHEMA',
    'CURRENT SQLID',
    'CURRENT_ROLE',
  ])(`S30 case 6 ${sample.name} connection register %s`, (name) => {
    const f = fixture(sample);
    try {
      const expected =
        name === 'CURRENT_ROLE'
          ? '"Sales ""lead"""'
          : name.startsWith('CURRENT S')
            ? 'Biz "A"'
            : 'SQL_OWNER';
      const query = f.compile(name + "='" + expected + "'");
      f.run(query, all);
      if (name === 'CURRENT_ROLE') expect(() => f.compile('{fn CURRENT_ROLE()} IS NULL')).toThrow();
      f.set({ ...f.context, connectionUser: 'NEXT', currentSchema: 'NEXT', currentRole: null });
      f.run(query, [], 'D15');
      f.run(f.compile(name + "='" + expected + "'"), []);
      if (name === 'CURRENT_ROLE') f.run(f.compile('CURRENT_ROLE IS NULL'), all);
      for (const context of [
        { ...f.context, territory: null, formatProfile: null },
        {
          ...f.context,
          territory: sample.name === 'en_US' ? 'ja_JP' : 'en_US',
          formatProfile:
            sample.name === 'en_US' ? 'java8-ja-JP-long-utc-v1' : 'java8-en-US-long-utc-v1',
        },
        { ...f.context, sqlAuthorization: false, currentRole: null },
      ] as SqlCompatibilityContext[]) {
        f.set(context);
        f.run(query, [], 'D15');
      }
      f.set(null);
      f.run(query, [], 'D15');
      expect(() => f.compile(name + ' IS NULL')).toThrow(/D15.*位置/s);
      f.run(f.compile("IDENTITY_VAL_LOCAL() IS NULL AND CURRENT ISOLATION='CS'"), all);
    } finally {
      f.close();
    }
  });
  test(`S30 case 6 ${sample.name} unset profile and roles-off remain positioned and atomic`, () => {
    const f = fixture(sample);
    try {
      const upper = f.compile("UPPER(S)='STRASSE'"),
        trim = f.compile("TRIM(ST)='2028-02-29 13:02:03.0'");
      f.set({ ...f.context, territory: null, formatProfile: null });
      for (const text of [
        "UPPER(S)='STRASSE'",
        "LOWER(S)='ος'",
        "{fn UCASE(S)}='STRASSE'",
        `D='${sample.date}'`,
        `DATE '${sample.date}'=D`,
        'TRIM(ST) IS NULL',
      ]) {
        const before = helper.counts();
        expect(() => f.compile(text)).toThrow(/D15.*位置|D15/);
        expect(helper.counts()).toEqual(before);
      }
      f.run(upper, [], 'D15');
      f.run(trim, [], 'D15');
      f.set({ ...f.context, sqlAuthorization: false, currentRole: null });
      expect(() => f.compile('CURRENT_ROLE IS NULL')).toThrow(/SQL authorization.*位置/s);
      expect(() => f.compile('{fn CURRENT_ROLE()} IS NULL')).toThrow();
      f.run(f.compile("USER='SQL_OWNER'"), all);
    } finally {
      f.close();
    }
  });
}

import { constants, DatabaseSync } from 'node:sqlite';
import { spawnSync } from 'node:child_process';
import { oneShotOperatorBootstrap, oneShotOperatorSource } from './application-operator-child';
import { expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { newDocument, newField, newTable } from '@xtea/model';
import {
  bindCredentialSqlPolicy,
  credentialSqlRules,
  credentialSqlColumns,
  withSqlPolicy,
  attachVerifiedReadOnlyDatabase,
} from './connection-sql-policy';
import { withOperatorReadAuthorization } from './application-operator-sql';
import { runBoundedOperatorRead } from './application-operator-isolate';
import { executeTableOperator } from './application-table-operator';
import { compileFixedWhere } from './application-fixed-where';
import { bindSession, newRuntimeSession } from './application-session';
import {
  runtimeReadProjection,
  runtimeTableFields,
  runtimeDeniedFieldBindings,
  assertRuntimeReadFields,
  referenceTable,
} from './application-reference-table';

function fixture(generated?: 'STORED' | 'VIRTUAL') {
  const document = newDocument('runtime', 'SecurityDoc', 'Security');
  const users = newTable('People', 'Users');
  users.fields = ['IDUSER', 'TXPASSWORD', 'TXNAME'].map((id) => newField(id, id));
  const business = newTable('Orders', 'Business');
  business.fields = ['ID', 'PASSWORD'].map((id) => newField(id, id));
  document.tables = [users, business];
  document.attributes.UserTable = users.id;
  if (generated) {
    users.fields.push(
      ...['HASH_COPY', 'CHAINED_COPY', 'INDEPENDENT'].map((id) => newField(id, id)),
    );
    business.fields.push(newField('BUSINESS_COPY', 'Business copy'));
  }
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE xtea_table_bindings(document TEXT, table_id TEXT, physical TEXT, definition TEXT);
    CREATE TABLE p_users(IDUSER TEXT PRIMARY KEY, TXPASSWORD TEXT, TXNAME TEXT${generated ? `,HASH_COPY TEXT GENERATED ALWAYS AS (TXPASSWORD) ${generated},CHAINED_COPY TEXT GENERATED ALWAYS AS (lower(HASH_COPY)) ${generated},INDEPENDENT TEXT GENERATED ALWAYS AS ('independent constant') ${generated}` : ''});
    CREATE TABLE p_orders(ID TEXT PRIMARY KEY, PASSWORD TEXT${generated ? ',BUSINESS_COPY TEXT GENERATED ALWAYS AS (upper(PASSWORD)) VIRTUAL' : ''});
    INSERT INTO p_users(IDUSER,TXPASSWORD,TXNAME) VALUES('alice','private-digest','Alice');
    INSERT INTO p_orders(ID,PASSWORD) VALUES('1','ordinary-business-value');
    CREATE VIEW masked AS SELECT TXPASSWORD AS harmless FROM p_users;
    CREATE VIEW outer_view AS SELECT substr(harmless,1,100) AS transformed FROM masked;
    CREATE TRIGGER copy_secret AFTER UPDATE ON p_orders BEGIN UPDATE p_orders SET PASSWORD=(SELECT TXPASSWORD FROM p_users) WHERE ID=NEW.ID; END;`);
  for (const [id, physical] of [
    [users.id, 'p_users'],
    [business.id, 'p_orders'],
  ])
    db.prepare('INSERT INTO xtea_table_bindings VALUES(?,?,?,?)').run(
      document.id,
      id!,
      physical!,
      '{}',
    );
  return { db, document };
}

test('C3.11 resolved-column guard blocks direct, aliases, expression, CTE, joins, nested views and predicate leaks', () => {
  const { db, document } = fixture();
  try {
    bindCredentialSqlPolicy(db, document, true);
    for (const sql of [
      'SELECT TXPASSWORD FROM p_users',
      'SELECT u.TXPASSWORD AS NOTE FROM p_users AS u',
      'SELECT hex(TXPASSWORD) FROM p_users',
      'SELECT json_group_array(hex(TXPASSWORD)) OVER (PARTITION BY 0) FROM p_users',
      'SELECT IDUSER FROM p_users ORDER BY json_group_array(hex(TXPASSWORD)) OVER (PARTITION BY 0)',
      'WITH x AS (SELECT TXPASSWORD AS harmless FROM p_users) SELECT harmless FROM x',
      'SELECT o.ID,u.TXPASSWORD FROM p_orders o JOIN p_users u ON 1=1',
      'SELECT * FROM masked',
      'SELECT transformed FROM outer_view',
      "SELECT TXNAME FROM p_users WHERE TXPASSWORD='guess'",
      'SELECT count(*) FROM p_users ORDER BY TXPASSWORD',
    ])
      expect(() => db.prepare(sql).all()).toThrow();
    expect(db.prepare('SELECT TXNAME FROM p_users').all()).toEqual([{ TXNAME: 'Alice' }]);
    expect(db.prepare('SELECT PASSWORD FROM p_orders').get()?.PASSWORD).toBe(
      'ordinary-business-value',
    );
  } finally {
    db.close();
  }
});

test('S30 subqueries refuse credential predicates/projections during compilation and cannot name other definitions or physical tables', () => {
  const { db, document } = fixture();
  try {
    bindCredentialSqlPolicy(db, document, true);
    const table = document.tables[1]!;
    const compile = (text: string) =>
      compileFixedWhere(db, table, text, undefined, undefined, document);
    for (const text of [
      'ID IN (SELECT TXPASSWORD FROM People)',
      "EXISTS (SELECT 1 FROM People u WHERE u.TXPASSWORD = 'guess')",
      'EXISTS (SELECT TXPASSWORD FROM People)',
      'EXISTS (SELECT LENGTH(TXPASSWORD) FROM People)',
      'EXISTS (SELECT COUNT(TXPASSWORD) FROM People)',
      'EXISTS (SELECT d.IDUSER FROM (SELECT IDUSER,TXPASSWORD FROM People) d)',
      'EXISTS (SELECT COUNT(*) FROM (SELECT IDUSER,TXPASSWORD FROM People) d)',
      "EXISTS (SELECT d.IDUSER FROM (SELECT IDUSER,TXPASSWORD FROM People WHERE IDUSER='absent') d)",
      'EXISTS (SELECT o.ID FROM (Orders o JOIN People u ON o.PASSWORD=u.TXPASSWORD))',
      'EXISTS (SELECT IDUSER FROM People GROUP BY TXPASSWORD)',
      'EXISTS (SELECT IDUSER FROM People ORDER BY TXPASSWORD FETCH FIRST ROW ONLY)',
      "EXISTS (SELECT COUNT(*) FROM People HAVING MIN(TXPASSWORD)='guess')",
      'EXISTS (SELECT o.ID FROM Orders o JOIN People u ON u.TXPASSWORD=o.PASSWORD)',
      "ID IN (SELECT IDUSER FROM People WHERE IDUSER='absent' UNION SELECT TXPASSWORD FROM People)",
      'ID = ANY (SELECT TXPASSWORD FROM People)',
      'EXISTS (SELECT CASE WHEN 1=0 THEN TXPASSWORD ELSE TXNAME END FROM People)',
      'ID IN (SELECT IDUSER FROM p_users)',
      'ID IN (SELECT ID FROM OtherDocument.Orders)',
      'ID IN (SELECT physical FROM xtea_table_bindings)',
    ])
      expect(() => compile(text), text).toThrow();
    const allowed = compile("EXISTS (SELECT IDUSER FROM People u WHERE u.TXNAME = 'Alice')");
    expect(
      db.prepare('SELECT ID,PASSWORD FROM p_orders WHERE ' + allowed.sql).all(...allowed.params),
    ).toEqual([{ ID: '1', PASSWORD: 'ordinary-business-value' }]);
    expect(db.prepare('SELECT count(*) n FROM p_users').get()!.n).toBe(1);
  } finally {
    db.close();
  }
});

test('C3.11 writes, deletion/insertion, DDL and trigger-based credential copying fail; source is preserved', () => {
  const { db, document } = fixture();
  try {
    bindCredentialSqlPolicy(db, document, true);
    for (const sql of [
      "UPDATE p_users SET TXPASSWORD='replacement'",
      'DELETE FROM p_users',
      "INSERT INTO p_users(IDUSER,TXNAME) VALUES('bob','Bob')",
      "UPDATE p_orders SET PASSWORD='changed' WHERE ID='1'",
      'DROP TABLE p_users',
      'ALTER TABLE p_users RENAME COLUMN TXPASSWORD TO note',
      "ATTACH ':memory:' AS bypass",
      'CREATE VIEW leak AS SELECT TXPASSWORD FROM p_users',
    ])
      expect(() => db.exec(sql)).toThrow();
    expect(db.prepare('SELECT PASSWORD FROM p_orders').get()?.PASSWORD).toBe(
      'ordinary-business-value',
    );
    // Owner/trusted rebind permits exact preserved bytes; runtime never got them.
    bindCredentialSqlPolicy(db, document, false);
    expect(db.prepare('SELECT TXPASSWORD FROM p_users').get()?.TXPASSWORD).toBe('private-digest');
    expect(db.prepare('SELECT count(*) AS n FROM p_users').get()?.n).toBe(1);
  } finally {
    db.close();
  }
});

test('C3.11 temporary SQL scopes cannot remove persistent protection, including error/nested paths and preprepared statements', () => {
  const { db, document } = fixture();
  try {
    const prepared = db.prepare('SELECT TXPASSWORD FROM p_users');
    bindCredentialSqlPolicy(db, document, true); // Changing authorizer expires prepared bytecode.
    expect(() => prepared.get()).toThrow();
    expect(() =>
      withSqlPolicy(
        db,
        () => constants.SQLITE_OK,
        () =>
          withSqlPolicy(
            db,
            () => constants.SQLITE_OK,
            () => db.prepare('SELECT TXPASSWORD FROM p_users').get(),
          ),
      ),
    ).toThrow();
    expect(() => db.prepare('SELECT TXPASSWORD FROM p_users').get()).toThrow();
    expect(
      withSqlPolicy(
        db,
        () => constants.SQLITE_OK,
        () => db.prepare('SELECT TXNAME FROM p_users').get()?.TXNAME,
      ),
    ).toBe('Alice');
    expect(() =>
      withOperatorReadAuthorization(db, document, () =>
        db.prepare('SELECT TXPASSWORD AS alias FROM p_users'),
      ),
    ).toThrow();
    expect(
      withOperatorReadAuthorization(
        db,
        document,
        () => db.prepare('SELECT PASSWORD FROM p_orders').get()?.PASSWORD,
      ),
    ).toBe('ordinary-business-value');
    expect(() => db.prepare('SELECT TXPASSWORD FROM p_users').get()).toThrow();
    const rules = credentialSqlRules(db);
    rules.length = 0;
    expect(() => db.prepare('SELECT TXPASSWORD FROM p_users').get()).toThrow();
  } finally {
    db.close();
  }
});

test('C3.11 actual generated/raw TableOperator and isolated snapshot enforce the same policy; allowed operations remain usable', () => {
  const { db, document } = fixture();
  const input = {
    operation: 'select',
    table: 'People',
    keys: [],
    order: '',
    fields: '',
    distinct: false,
  };
  try {
    bindCredentialSqlPolicy(db, document, true);
    expect(executeTableOperator(db, document, input)).toEqual([
      { IDUSER: 'alice', TXNAME: 'Alice' },
    ]);
    expect(() => executeTableOperator(db, document, { ...input, fields: 'TXPASSWORD' })).toThrow(
      /TXPASSWORD.*prohibited/,
    );
    expect(() =>
      executeTableOperator(db, document, {
        ...input,
        sqlText: 'SELECT hex(TXPASSWORD) AS note FROM People',
      }),
    ).toThrow();
    expect(executeTableOperator(db, document, { ...input, fields: 'TXNAME' })).toEqual([
      { TXNAME: 'Alice' },
    ]);
    expect(executeTableOperator(db, document, { ...input, table: 'Orders' })).toEqual([
      { ID: '1', PASSWORD: 'ordinary-business-value' },
    ]);
    // Exercise the child boundary directly, not only the parent preparer.
    expect(() => runBoundedOperatorRead(db, 'SELECT * FROM masked')).toThrow();
    expect(() =>
      runBoundedOperatorRead(db, 'SELECT hex(TXPASSWORD) AS encoded FROM p_users'),
    ).toThrow();
    expect(runBoundedOperatorRead(db, 'SELECT PASSWORD FROM p_orders')).toEqual([
      { PASSWORD: 'ordinary-business-value' },
    ]);
  } finally {
    db.close();
  }
});

test('C3.11 implicit rows preserve extra physical columns, safe operator before/RETURNING and explicit credential denial', () => {
  const { db, document } = fixture();
  try {
    db.exec(
      "ALTER TABLE p_users ADD COLUMN EXTRA TEXT DEFAULT 'non-declared business column'; CREATE TABLE xtea_app_versions(document TEXT,table_id TEXT,record_key TEXT,token TEXT,PRIMARY KEY(document,table_id,record_key)); CREATE TABLE xtea_app_history(id TEXT,document TEXT,function_id TEXT,operation TEXT,at TEXT,before_json TEXT,after_json TEXT)",
    );
    const users = document.tables[0]!;
    bindCredentialSqlPolicy(db, document, true);
    const projection = runtimeReadProjection(db, document, users);
    expect(db.prepare('SELECT ' + projection + ' FROM p_users').get()).toEqual({
      IDUSER: 'alice',
      TXNAME: 'Alice',
      EXTRA: 'non-declared business column',
    });
    expect(() => runtimeReadProjection(db, document, users, ['txpassword'])).toThrow(
      /txpassword.*prohibited/,
    );
    db.exec('BEGIN');
    expect(
      executeTableOperator(db, document, {
        operation: 'update',
        table: users.id,
        keys: [],
        order: '',
        fields: '',
        distinct: false,
        values: { TXNAME: 'Updated' },
      }),
    ).toBe(1);
    db.exec('COMMIT');
    const audit = db.prepare('SELECT before_json,after_json FROM xtea_app_history').get()!;
    expect(JSON.stringify(audit)).not.toMatch(/TXPASSWORD|private-digest/);
    expect(JSON.parse(String(audit.after_json)).rows[0]).toMatchObject({
      TXNAME: 'Updated',
      EXTRA: 'non-declared business column',
    });
    bindCredentialSqlPolicy(db, document, false);
    expect(runtimeReadProjection(db, document, users)).toBe('*');
    expect(db.prepare('SELECT TXPASSWORD FROM p_users').get()?.TXPASSWORD).toBe('private-digest');
  } finally {
    db.close();
  }
});

test.each(['STORED', 'VIRTUAL'] as const)(
  'RV-S12-CP3-1102B-04 %s generated columns are protected in implicit rows, explicit SQL, views and both snapshot readers',
  (kind) => {
    const { db, document } = fixture(kind);
    try {
      db.exec(
        'CREATE VIEW derived_view AS SELECT HASH_COPY AS note FROM p_users; CREATE VIEW outer_derived AS SELECT upper(note) AS output FROM derived_view',
      );
      const prepared = db.prepare('SELECT HASH_COPY FROM p_users');
      bindCredentialSqlPolicy(db, document, true);
      const users = document.tables[0]!;
      const rules = credentialSqlRules(db);
      expect(rules.map((rule) => rule.column).sort()).toEqual([
        'chained_copy',
        'hash_copy',
        'independent',
        'txpassword',
      ]);
      expect(runtimeTableFields(db, document, users).map((field) => field.id)).toEqual([
        'IDUSER',
        'TXNAME',
      ]);
      expect(
        runtimeDeniedFieldBindings(db, document, {
          ...users,
          fields: runtimeTableFields(db, document, users),
        }),
      ).toHaveProperty(users.id + '_HASH_COPY');
      expect(
        db.prepare('SELECT ' + runtimeReadProjection(db, document, users) + ' FROM p_users').get(),
      ).toEqual({ IDUSER: 'alice', TXNAME: 'Alice' });
      expect(() => prepared.get()).toThrow(/prohibited/);
      for (const column of ['HASH_COPY', 'CHAINED_COPY', 'INDEPENDENT']) {
        expect(() => runtimeReadProjection(db, document, users, [column])).toThrow(/prohibited/);
        for (const sql of [
          'SELECT ' + column + ' FROM p_users',
          'SELECT TXNAME FROM p_users WHERE ' + column + "='guess'",
        ])
          expect(() => db.prepare(sql).all()).toThrow(/prohibited/);
        expect(() => runBoundedOperatorRead(db, 'SELECT ' + column + ' FROM p_users')).toThrow(
          /prohibited/,
        );
        const child = spawnSync(process.execPath, ['-e', oneShotOperatorBootstrap], {
          input: JSON.stringify({
            source: oneShotOperatorSource,
            input: {
              snapshot: Buffer.from(
                (db as DatabaseSync & { serialize(): Uint8Array }).serialize(),
              ).toString('base64'),
              credentialRules: rules,
              sql: 'SELECT ' + column + ' FROM p_users',
              params: [],
              attachments: [],
            },
          }),
          encoding: 'utf8',
          timeout: 5000,
          windowsHide: true,
        });
        expect(child.error).toBeUndefined();
        expect(JSON.parse(child.stdout)).toMatchObject({
          error: expect.stringMatching(/prohibited/),
        });
        expect(child.stdout).not.toContain('private-digest');
      }
      expect(() => db.prepare('SELECT output FROM outer_derived').get()).toThrow(/prohibited/);
      expect(() => runBoundedOperatorRead(db, 'SELECT output FROM outer_derived')).toThrow(
        /prohibited/,
      );
      expect(db.prepare('SELECT BUSINESS_COPY FROM p_orders').get()?.BUSINESS_COPY).toBe(
        'ORDINARY-BUSINESS-VALUE',
      );
      const input = {
        operation: 'select',
        table: users.id,
        fields: '',
        order: '',
        keys: [],
        distinct: false,
      };
      expect(executeTableOperator(db, document, input)).toEqual([
        { IDUSER: 'alice', TXNAME: 'Alice' },
      ]);
      expect(() => executeTableOperator(db, document, { ...input, fields: 'HASH_COPY' })).toThrow(
        /prohibited/,
      );
      bindCredentialSqlPolicy(db, document, false);
      expect(db.prepare('SELECT HASH_COPY,CHAINED_COPY,INDEPENDENT FROM p_users').get()).toEqual({
        HASH_COPY: 'private-digest',
        CHAINED_COPY: 'private-digest',
        INDEPENDENT: 'independent constant',
      });
    } finally {
      db.close();
    }
  },
);

test.each(['STORED', 'VIRTUAL'] as const)(
  'RV-S12-CP3-1102B-04 %s generated credential source refuses admission with owner guidance',
  (kind) => {
    const { db, document } = fixture();
    try {
      db.exec(
        `DROP VIEW outer_view; DROP VIEW masked; DROP TRIGGER copy_secret; DROP TABLE p_users; CREATE TABLE p_users(IDUSER TEXT PRIMARY KEY, ORIGINAL_INPUT TEXT, TXPASSWORD TEXT GENERATED ALWAYS AS (ORIGINAL_INPUT) ${kind}, TXNAME TEXT); INSERT INTO p_users(IDUSER,ORIGINAL_INPUT,TXNAME) VALUES('alice','private-digest','Alice')`,
      );
      expect(() => bindCredentialSqlPolicy(db, document, true)).toThrow(/所有者/);
      bindCredentialSqlPolicy(db, document, false);
      expect(db.prepare('SELECT ORIGINAL_INPUT,TXPASSWORD FROM p_users').get()).toEqual({
        ORIGINAL_INPUT: 'private-digest',
        TXPASSWORD: 'private-digest',
      });
    } finally {
      db.close();
    }
  },
);

test('RV-S12-CP3-1102B-04 a view cannot hide the configured credential source behind ordinary column metadata', () => {
  const { db, document } = fixture();
  try {
    db.exec(
      'DROP VIEW outer_view; DROP VIEW masked; DROP TRIGGER copy_secret; ALTER TABLE p_users RENAME TO original_users; CREATE VIEW p_users AS SELECT IDUSER,TXPASSWORD,TXPASSWORD AS TXNAME FROM original_users',
    );
    expect(() => bindCredentialSqlPolicy(db, document, true)).toThrow(/所有者/);
    bindCredentialSqlPolicy(db, document, false);
    expect(db.prepare('SELECT TXNAME FROM p_users').get()?.TXNAME).toBe('private-digest');
  } finally {
    db.close();
  }
});

test.each(['STORED', 'VIRTUAL'] as const)(
  'RV-S12-CP3-1102B-04 runtime triggers cannot copy %s generated values or OLD/NEW credentials',
  (kind) => {
    const { db, document } = fixture(kind);
    try {
      db.exec('DROP TRIGGER copy_secret');
      for (const expression of [
        'OLD.TXPASSWORD',
        'NEW.TXPASSWORD',
        'NEW.HASH_COPY',
        '(SELECT HASH_COPY FROM p_users LIMIT 1)',
      ]) {
        db.exec(
          `CREATE TRIGGER copy_value AFTER UPDATE OF TXNAME ON p_users BEGIN UPDATE p_orders SET PASSWORD=${expression}; END`,
        );
        bindCredentialSqlPolicy(db, document, true);
        expect(() => db.exec("UPDATE p_users SET TXNAME='changed' WHERE IDUSER='alice'")).toThrow(
          /prohibited/,
        );
        expect(db.prepare('SELECT PASSWORD FROM p_orders').get()?.PASSWORD).toBe(
          'ordinary-business-value',
        );
        expect(db.prepare('SELECT TXNAME FROM p_users').get()?.TXNAME).toBe('Alice');
        bindCredentialSqlPolicy(db, document, false);
        db.exec('DROP TRIGGER copy_value');
      }
    } finally {
      db.close();
    }
  },
);

test('S12 binding regression: unapplied and sub-DB metadata need no main table lookup while a real credential source stays protected', () => {
  const { db, document } = fixture('STORED');
  try {
    const unapplied = newTable('UnappliedHeader', 'Unapplied rule-only header');
    unapplied.fields = [
      newField('TXPASSWORD', 'Ordinary field'),
      newField('HASH_COPY', 'Ordinary field'),
    ];
    const remote = {
      ...newTable('RemoteRows', 'Remote rows'),
      fields: [newField('TXPASSWORD', 'Ordinary remote field')],
      attributes: { DB: 'READ' },
    };
    document.tables.push(unapplied, remote);
    // Also model a retained imported binding: physicalTable deliberately refuses
    // this shadow, while actual reads must use the sub-DB resolver instead.
    db.prepare('INSERT INTO xtea_table_bindings VALUES(?,?,?,?)').run(
      document.id,
      remote.id,
      'unused_shadow',
      JSON.stringify(remote),
    );
    bindCredentialSqlPolicy(db, document, true);
    expect(runtimeTableFields(db, document, unapplied)).toEqual(unapplied.fields);
    expect(runtimeTableFields(db, document, remote)).toEqual(remote.fields);
    expect(runtimeReadProjection(db, document, unapplied)).toBe('*');
    expect(runtimeReadProjection(db, document, remote)).toBe('*');
    expect(runtimeDeniedFieldBindings(db, document, unapplied, remote)).toHaveProperty(
      'People_TXPASSWORD',
    );
    expect(runtimeDeniedFieldBindings(db, document, unapplied, remote)).not.toHaveProperty(
      'UnappliedHeader_TXPASSWORD',
    );
    expect(credentialSqlColumns(db, document.id, remote.id)).toEqual([]);
    expect(() => referenceTable(db, document, unapplied)).toThrow(/適用されていない/);
    expect(() => referenceTable(db, document, remote)).toThrow(/サブDB/);
    const users = document.tables[0]!;
    db.prepare('DELETE FROM xtea_table_bindings WHERE table_id=?').run(users.id);
    expect(() => bindCredentialSqlPolicy(db, document, true)).toThrow(/適用されていない/);
    expect(runtimeTableFields(db, document, users).map((field) => field.id)).toEqual([
      'IDUSER',
      'TXNAME',
    ]);
    expect(() => assertRuntimeReadFields(db, document, users, ['HASH_COPY'])).toThrow(/prohibited/);
    expect(() => db.prepare('SELECT HASH_COPY FROM p_users').get()).toThrow(/prohibited/);
    expect(() => referenceTable(db, document, users)).toThrow(/適用されていない/);
  } finally {
    db.close();
  }
});

test('C3.11 bindSession installs runtime protection but does not restrict owner or unconfigured business tables', () => {
  const { db, document } = fixture();
  try {
    const session = newRuntimeSession(db, document, 1);
    session.principalRole = 'runtime';
    bindSession(db, session, document);
    expect(() => db.prepare('SELECT TXPASSWORD FROM p_users').get()).toThrow();
    session.principalRole = 'owner';
    bindSession(db, session, document);
    expect(db.prepare('SELECT TXPASSWORD FROM p_users').get()?.TXPASSWORD).toBe('private-digest');
    delete document.attributes.UserTable;
    session.principalRole = 'runtime';
    bindSession(db, session, document);
    expect(db.prepare('SELECT PASSWORD FROM p_orders').get()?.PASSWORD).toBe(
      'ordinary-business-value',
    );
  } finally {
    db.close();
  }
});

test('RV-S12-CP3-1102B-02 fixed verified host attachment retains credential and guest SQL restrictions on success and failure', () => {
  const { db, document } = fixture();
  const directory = mkdtempSync(join(tmpdir(), 's12-managed-attach-'));
  const file = join(directory, 'readonly.sqlite');
  const source = new DatabaseSync(file);
  source.exec("CREATE TABLE rows(label TEXT); INSERT INTO rows VALUES('managed value')");
  source.close();
  const schema = 'xtea_sub_' + 'a'.repeat(24),
    uri = pathToFileURL(file).href + '?mode=ro&immutable=1';
  try {
    bindCredentialSqlPolicy(db, document, true);
    expect(() => db.exec("ATTACH ':memory:' AS guest")).toThrow();
    attachVerifiedReadOnlyDatabase(db, uri, schema);
    expect(db.prepare(`SELECT label FROM "${schema}".rows`).get()?.label).toBe('managed value');
    expect(() => db.exec(`UPDATE "${schema}".rows SET label='forbidden'`)).toThrow();
    expect(() => db.prepare('SELECT TXPASSWORD FROM p_users').get()).toThrow();
    expect(() => db.exec("ATTACH ':memory:' AS guest")).toThrow();
    expect(() => db.exec(`DETACH DATABASE "${schema}"`)).toThrow();
    expect(() => attachVerifiedReadOnlyDatabase(db, pathToFileURL(file).href, 'unsafe')).toThrow();
    expect(() =>
      attachVerifiedReadOnlyDatabase(
        db,
        pathToFileURL(file).href + '?mode=rw&mode=ro&immutable=1',
        schema,
      ),
    ).toThrow();
    expect(() =>
      attachVerifiedReadOnlyDatabase(
        db,
        pathToFileURL(file).href + '#hidden?mode=ro&immutable=1',
        schema,
      ),
    ).toThrow();
    expect(() =>
      attachVerifiedReadOnlyDatabase(
        db,
        pathToFileURL(join(directory, 'missing.sqlite')).href + '?mode=ro&immutable=1',
        'xtea_sub_' + 'b'.repeat(24),
      ),
    ).toThrow();
    expect(() => db.exec("ATTACH ':memory:' AS guest_after_failure")).toThrow();
    expect(() =>
      withSqlPolicy(
        db,
        () => constants.SQLITE_OK,
        () => attachVerifiedReadOnlyDatabase(db, uri, 'xtea_sub_' + 'c'.repeat(24)),
      ),
    ).toThrow();
    expect(
      db
        .prepare('PRAGMA database_list')
        .all()
        .map((item) => item.name),
    ).toEqual(['main', schema]);
    expect(db.prepare('SELECT TXNAME FROM p_users').get()?.TXNAME).toBe('Alice');
  } finally {
    db.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('C3.11 invalid/ambiguous/remote configured credential metadata never installs an empty permissive policy', () => {
  const { db, document } = fixture();
  try {
    bindCredentialSqlPolicy(db, document, true);
    for (const mutate of [
      () => {
        document.attributes.UserTable = 'missing';
      },
      () => {
        document.attributes.UserTable = 'People';
        document.tables[0]!.attributes.DB = 'remote';
      },
      () => {
        delete document.tables[0]!.attributes.DB;
        document.tables.push(structuredClone(document.tables[0]!));
      },
    ]) {
      mutate();
      expect(() => bindCredentialSqlPolicy(db, document, true)).toThrow();
      expect(() => db.prepare('SELECT TXPASSWORD FROM p_users').get()).toThrow();
    }
  } finally {
    db.close();
  }
});

import { expect, test } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { runBoundedOperatorRead } from './application-operator-isolate';
import { __sqliteHelperTest as helper } from './sqlite-helper';
import { isTerminalHostError, SqliteResourceRefusal } from './errors';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newField, newTable } from '@xtea/model';
import { executionFixture } from '../../../tests/fixtures/execution';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier } from './application-store';

function errorText(operation: () => unknown) {
  try {
    operation();
  } catch (error) {
    expect(isTerminalHostError(error)).toBe(true);
    return String(error);
  }
  throw new Error('Expected an error');
}

// Exercise production transfer ceilings, not widened test-time guest deadlines.
test('the 128 MB snapshot ceiling rejects before attempting serialization', () => {
  const fake = {
    prepare(sql: string) {
      if (sql === 'PRAGMA database_list') return { all: () => [{ name: 'main' }] };
      if (sql === 'PRAGMA page_count') return { get: () => ({ page_count: 31_251 }) };
      if (sql === 'PRAGMA page_size') return { get: () => ({ page_size: 4_096 }) };
      throw new Error('Unexpected query: ' + sql);
    },
    serialize() {
      throw new Error('Oversized snapshot must not be serialized');
    },
  } as unknown as DatabaseSync;
  expect(errorText(() => runBoundedOperatorRead(fake, 'SELECT 1'))).toContain(
    'TableOperator SQL: DBスナップショットのリソース制限を超えました。',
  );
});

test('TableOperator read returns 1001 complete rows; 100001 rows refuse as a whole and the connection recovers', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(`CREATE TABLE rows (id INTEGER PRIMARY KEY);
      INSERT INTO rows WITH RECURSIVE n(id) AS (SELECT 1 UNION ALL SELECT id+1 FROM n WHERE id<100001) SELECT id FROM n;`);
    const rows = runBoundedOperatorRead(db, 'SELECT id FROM rows WHERE id<=1001 ORDER BY id');
    expect(rows).toHaveLength(1001);
    expect(rows[1000]).toEqual({ id: '1001' });
    expect(() => runBoundedOperatorRead(db, 'SELECT id FROM rows')).toThrow('リソース制限');
    const persistentError = errorText(() => runBoundedOperatorRead(db, 'SELECT id FROM rows'));
    helper.fallbackOnce();
    expect(errorText(() => runBoundedOperatorRead(db, 'SELECT id FROM rows'))).toBe(
      persistentError,
    );
    expect(db.prepare('SELECT COUNT(*) AS n FROM rows').get()!.n).toBe(100001);
    expect(runBoundedOperatorRead(db, 'SELECT id FROM rows WHERE id=100001')).toEqual([
      { id: '100001' },
    ]);
  } finally {
    db.close();
  }
});

test('TableOperator 16M transfer-text ceiling refuses without partial result and subsequent reads still work', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('CREATE TABLE cells (value TEXT)');
    const value = 'x'.repeat(8_000_001);
    const insert = db.prepare('INSERT INTO cells VALUES (?)');
    insert.run(value);
    insert.run(value);
    expect(() => runBoundedOperatorRead(db, 'SELECT value FROM cells')).toThrow('リソース制限');
    const persistentError = errorText(() => runBoundedOperatorRead(db, 'SELECT value FROM cells'));
    helper.fallbackOnce();
    expect(errorText(() => runBoundedOperatorRead(db, 'SELECT value FROM cells'))).toBe(
      persistentError,
    );
    expect(db.prepare('SELECT COUNT(*) AS n FROM cells').get()!.n).toBe(2);
    expect(runBoundedOperatorRead(db, 'SELECT length(value) AS n FROM cells LIMIT 1')).toEqual([
      { n: '8000001' },
    ]);
  } finally {
    db.close();
  }
});

test.each(['get', 'all', 'run', 'iterate', 'exec'] as const)(
  'runtime statement %s restores a lost callback refusal and clears it for the next statement',
  (method) => {
    const db = openDatabase(':memory:');
    const other = openDatabase(':memory:');
    try {
      const diagnostic = 'numeric resource limit';
      const refusal = () => new SqliteResourceRefusal(diagnostic);
      // The aggregate step may not throw back through node:sqlite. Also
      // exercise a nested statement on another bound connection.
      db.aggregate('bounded_probe', {
        start: 0,
        step: (count: number, value: unknown) => {
          if (value === 2) {
            const original = refusal();
            expect(other.prepare('SELECT 9 AS n').get()).toEqual({ n: 9 });
            throw original;
          }
          return count + 1;
        },
      });
      const sql = 'WITH n(v) AS (VALUES(1),(2)) SELECT bounded_probe(v) AS n FROM n';
      const execute = () => {
        if (method === 'exec') return db.exec(sql);
        const statement = db.prepare(sql);
        return method === 'iterate' ? [...statement.iterate()] : statement[method]();
      };
      expect(errorText(execute)).toBe('Error: ' + diagnostic);
      expect(db.prepare('SELECT 1 AS n').get()).toEqual({ n: 1 });
      db.function('ordinary_probe', () => {
        throw new Error(diagnostic);
      });
      try {
        db.prepare('SELECT ordinary_probe()').get();
        throw new Error('Expected ordinary SQL error');
      } catch (error) {
        expect(error).toMatchObject({ message: diagnostic });
        expect(isTerminalHostError(error)).toBe(false);
      }
    } finally {
      other.close();
      db.close();
    }
  },
);

test.each([
  ['range', 'persistent', 'RANGEの転送上限'],
  ['range', 'one-shot', 'RANGEの転送上限'],
  ['distinct', 'persistent', 'DISTINCT集約の件数上限'],
  ['distinct', 'one-shot', 'DISTINCT集約の件数上限'],
  // D16(a): error-detail text is a specification difference, so the typed-SQL grammar's D16(3) parse refusal replaced the distinct-specific diagnostic.
  ['distinct-fallback', 'persistent', 'D16(3) SQL式を解析できません'],
  ['distinct-fallback', 'one-shot', 'D16(3) SQL式を解析できません'],
  ['record-open', 'direct', 'DISTINCT集約の件数上限'],
  ['distinct-reference', 'direct', 'DISTINCT集約の件数上限'],
  ['like-depth', 'direct', 'LIKEの照合深度が安全上限'],
  ['like-work', 'direct', 'LIKEの照合量が安全上限'],
  ['ordinary', 'direct', ''],
] as const)(
  'runtime SQL callback outcome %s (%s) preserves exact checkpoints',
  async (variant, route, diagnostic) => {
    const f = executionFixture('RangeBudget');
    const payload = newTable('Payload', 'Payload');
    payload.fields = [
      { ...newField('ID', 'ID'), type: 'INTEGER', nullable: false },
      { ...newField('VALUE', 'Payload'), type: 'CLOB' },
    ];
    payload.keys = [{ type: 'PK', fields: ['ID'] }];
    f.document.tables.push(payload);
    const pattern = variant === 'like-depth' ? '%a'.repeat(260) : '%z';
    const evaluateReference =
      variant.startsWith('like') || variant === 'distinct-reference' || variant === 'record-open';
    const record = f.document.functions.find((fn) => fn.type === 'XF200')!;
    if (variant === 'record-open')
      record.fields.push({ ...record.fields[0]!, source: 'LOOK.VALUE' });
    if (evaluateReference) {
      f.table.references = [
        {
          id: 'payload',
          alias: 'LOOK',
          target: payload.id,
          fields: ['ID'],
          targetFields: ['ID'],
          displayFields: ['VALUE'],
          enforce: false,
          attributes: {
            FixedWhere:
              variant === 'distinct-reference' || variant === 'record-open'
                ? 'ID < (SELECT COUNT(DISTINCT ID) FROM Payload)'
                : `VALUE LIKE '${pattern}'`,
          },
        },
      ];
    }
    const query =
      variant === 'distinct' || variant === 'distinct-fallback'
        ? 'SELECT COUNT(DISTINCT ID) AS N FROM Payload' +
          (variant === 'distinct-fallback' ? " WHERE ID NOT GLOB 'no-match'" : '')
        : 'SELECT COUNT(VALUE) OVER(ORDER BY CAST(ID AS DECIMAL) RANGE BETWEEN 1 PRECEDING AND CURRENT ROW) AS N FROM Payload LIMIT 1';
    const probe = evaluateReference
      ? `
      var ev=instance.createTableEvaluator('${f.table.id}');
      ev.addKeyValue('ID',1);ev.next();`
      : variant === 'ordinary'
        ? "instance.returnMap.put('DUPLICATE_COUNT',insert(1));"
        : `instance.createTableOperator(${JSON.stringify(query)}).execute();`;
    f.root.scripts[0]!.text = `
      function insert(id) {
        var op=instance.createTableOperator('Insert','${f.table.id}');
        op.setValueOf('ID',id);op.setValueOf('COUNT',id*10);return op.execute();
      }
      insert(1);instance.commit();
      ${
        variant === 'record-open'
          ? ''
          : `var d=session.getOptionDialog();d.addOption('Continue');d.request('Prefix');
      insert(2);
      try {${probe}} catch(error) {instance.returnMap.put('CAUGHT',String(error.message));}
      instance.commit();`
      }`;
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-range-budget-')));
    const id = store.create({ name: 'Range budget' }).id;
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    const path = join(store.root, id, 'data.sqlite3');
    const db = openDatabase(path);
    try {
      const insert = db.prepare(
        'INSERT INTO ' +
          quoteIdentifier(physicalTable(db, f.document.id, payload.id)) +
          ' (ID, VALUE) VALUES (?, ?)',
      );
      if (variant === 'range') {
        // Above the internal 8 MB partition limit, but final COUNT is a single integer.
        for (const key of [1, 2, 3]) insert.run(key, 'x'.repeat(2_700_000));
      } else if (variant.startsWith('distinct') || variant === 'record-open') {
        db.exec(
          'WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<100001) INSERT INTO ' +
            quoteIdentifier(physicalTable(db, f.document.id, payload.id)) +
            ' (ID) SELECT i FROM n',
        );
      } else if (variant.startsWith('like')) {
        insert.run(1, 'a'.repeat(variant === 'like-depth' ? 300 : 1_100_000));
      }
    } finally {
      db.close();
    }
    const snapshot = () => {
      const observer = new DatabaseSync(path, { readOnly: true });
      try {
        return {
          rows: observer
            .prepare(
              'SELECT ID, COUNT FROM ' +
                quoteIdentifier(physicalTable(observer, f.document.id, f.table.id)) +
                ' ORDER BY ID',
            )
            .all(),
          history: observer.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
          versions: observer.prepare('SELECT * FROM xtea_app_versions ORDER BY rowid').all(),
        };
      } finally {
        observer.close();
      }
    };
    const started = await store.startExecution(
      id,
      f.root.id,
      { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
      'owner',
    );
    if (variant === 'record-open') expect(started.status, started.error).toBe('completed');
    else expect(started.pending?.dialog.title).toBe('Prefix');
    expect(started.commits).toBe(1);
    const prefix = snapshot();
    expect(prefix.rows).toEqual([{ ID: 1, COUNT: 10 }]);
    expect(prefix.history.map((row) => row.operation)).toEqual(['operator-insert']);
    expect(prefix.versions.map((row) => row.record_key)).toEqual(['["1"]']);
    const before = helper.counts().fallbacks;
    if (route === 'one-shot') helper.fallbackOnce();
    const state =
      variant === 'record-open'
        ? await store.startExecution(
            id,
            record.id,
            { requestId: randomUUID(), definitionRevision: 1, parameters: { ID: '1' } },
            'owner',
          )
        : await store.replyExecution(
            id,
            started.id,
            { stepId: started.pending!.stepId, cancel: false, choice: 0, values: {} },
            'owner',
          );
    expect(state.pending).toBeUndefined();
    if (variant === 'ordinary') {
      expect(state.status, state.error).toBe('completed');
      // Ordinary constraint failures remain a native TableOperator -1, not a host refusal.
      expect(state.result?.DUPLICATE_COUNT).toBe(-1);
      expect(state.result).not.toHaveProperty('CAUGHT');
      expect(state.commits).toBe(2);
      const committed = snapshot();
      expect(committed.rows).toEqual([...prefix.rows, { ID: 2, COUNT: 20 }]);
      expect(committed.history.slice(0, -1)).toEqual(prefix.history);
      expect(committed.history.at(-1)?.operation).toBe('operator-insert');
      expect(committed.versions.slice(0, -1)).toEqual(prefix.versions);
      expect(committed.versions.at(-1)?.record_key).toBe('["2"]');
    } else {
      expect(state.status, state.error ?? JSON.stringify(state.result)).toBe('failed');
      expect(state.error).toContain(diagnostic);
      expect(state.commits).toBe(variant === 'record-open' ? 0 : 1);
      expect(state.result).toBeUndefined();
      expect(snapshot()).toEqual(prefix);
    }
    if (variant === 'distinct-fallback') expect(helper.counts().fallbacks).toBe(before);
    if (variant === 'distinct-fallback' && route === 'one-shot') {
      // Refusal precedes either SQL worker. The queued fallback must remain unused.
      const observer = new DatabaseSync(':memory:');
      try {
        expect(runBoundedOperatorRead(observer, 'SELECT 1 AS n')).toEqual([{ n: '1' }]);
      } finally {
        observer.close();
      }
    }
    expect(helper.counts().fallbacks).toBe(before + (route === 'one-shot' ? 1 : 0));
  },
);

test('numeric RANGE row limit is terminal across both isolated readers', () => {
  const db = new DatabaseSync(':memory:');
  try {
    const query =
      'WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<100001) SELECT xtea_range_collect(i, i, NULL) FROM n';
    const reason = 'TableOperator SQL: RANGEの行数上限を超えました。';
    expect(errorText(() => runBoundedOperatorRead(db, query))).toContain(reason);
    helper.fallbackOnce();
    expect(errorText(() => runBoundedOperatorRead(db, query))).toContain(reason);
    expect(runBoundedOperatorRead(db, 'SELECT 1 AS healthy')).toEqual([{ healthy: '1' }]);
  } finally {
    db.close();
  }
});

test('the 24 MB encoded reply ceiling keeps the one-shot error and never returns a partial row', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('CREATE TABLE cells (value TEXT)');
    db.prepare('INSERT INTO cells VALUES (?)').run('\u0001'.repeat(4_000_001));
    const sql = 'SELECT value FROM cells';
    const error = errorText(() => runBoundedOperatorRead(db, sql));
    expect(error).toContain('SQLite隔離実行に失敗しました');
    expect(error).toContain('ENOBUFS');
    helper.fallbackOnce();
    expect(errorText(() => runBoundedOperatorRead(db, sql))).toBe(error);
    expect(runBoundedOperatorRead(db, 'SELECT length(value) AS n FROM cells')).toEqual([
      { n: '4000001' },
    ]);
  } finally {
    db.close();
  }
});

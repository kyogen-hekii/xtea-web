import { expect, test, vi } from 'vitest';
import { newField, newFunction } from '@xtea/model';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import { systemVariantsFixture } from '../../../tests/fixtures/system-variants';
import { ProjectStore } from './index';
import { openDatabase, endTransaction, backupDatabase, closeDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';
import { setSystemVariant, systemVariant } from './application-system-variants';
import { recoverNumbering, parsedIndependentEvent } from './numbering-journal';
import { persistentDataChange } from './connection-persistence';
import { bindSession, newRuntimeSession, sessionApi } from './application-session';
import { evaluateLoginScript } from './application-rules';

function setup(
  imported = false,
  configure?: (model: ReturnType<typeof systemVariantsFixture>) => void,
  generated?: 'VIRTUAL' | 'STORED',
) {
  const f = systemVariantsFixture(imported ? 'ForeignDurability' : 'AuthoredDurability');
  configure?.(f);
  const definition = imported
    ? (() => {
        const { bundle, sources } = importLegacyFiles({
          name: 'variants',
          files: [
            {
              name: 'variants.xeaf',
              base64: Buffer.from(exportRuntimeFunctionsXml(f.document)).toString('base64'),
            },
          ],
        });
        return applicationFromLegacy(
          bundle,
          Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
        );
      })()
    : f.definition;
  const document = definition.documents[0]!;
  const table = document.tables[0]!;
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-independent-variants-')));
  const id = store.create({ name: 'Independent variants' }).id;
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, document.id);
  const path = join(store.root, id, 'data.sqlite3');
  const db = openDatabase(path);
  bindSession(db, newRuntimeSession(db, document, 1), document);
  const api = sessionApi(db, document);
  const physical = quote(physicalTable(db, document.id, table.id));
  if (generated)
    db.exec(
      `ALTER TABLE ${physical} ADD COLUMN DERIVED TEXT AS (rtrim(TXVALUE) || '!') ${generated}`,
    );
  db.prepare(`INSERT INTO ${physical} (IDVARIANT,TXNAME,TXTYPE,TXVALUE) VALUES (?,?,?,?)`).run(
    'COUNT'.padEnd(40),
    'count'.padEnd(40),
    'NUMBER'.padEnd(40),
    '1'.padEnd(200),
  );
  const snapshot = (reader = db) => ({
    rows: reader.prepare(`SELECT * FROM ${physical} ORDER BY IDVARIANT`).all(),
    history: reader.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
    versions: reader.prepare('SELECT * FROM xtea_app_versions ORDER BY record_key').all(),
  });
  const set = (value: string, key = 'COUNT') => setSystemVariant(db, document, key, value);
  const value = () => String(systemVariant(db, document, 'COUNT')!.TXVALUE).trim();
  return { store, id, definition, document, path, db, physical, snapshot, set, value, api };
}

test.each([false, true])(
  'RV-FIX-1106C-01 typed defaults survive new set, execution cancel, restart and backups (imported=%s)',
  async (imported) => {
    const f = setup(imported, ({ table, document }) => {
      const defaults = [
        ['PAYLOAD', 'BLOB', "X'00ff80'"],
        ['EMPTY_BYTES', 'VARBINARY', "X''"],
        ['EXACT', 'DECIMAL', '123456789012345678.12'],
        ['HUGE', 'BIGINT', '9223372036854775807'],
        ['LOW', 'BIGINT', '-9223372036854775808'],
        ['DAY', 'DATE', "DATE '2028-02-29'"],
        ['CLOCK', 'TIME', "TIME '23:59:58'"],
        ['MOMENT', 'TIMESTAMP', "TIMESTAMP '2028-02-29 23:59:58.123456789'"],
        ['OFFSET', 'TIMESTAMPTZ', "'2028-02-29 23:59:58.123+09:00'"],
        ['REAL_VALUE', 'REAL', '0.1'],
        ['DOUBLE_VALUE', 'DOUBLE', '1.2345678901234567'],
        ['NOTHING', 'VARCHAR', 'NULL'],
        ['EMPTY_TEXT', 'VARCHAR', "''"],
        ['FLAG', 'BOOLEAN', 'TRUE'],
        ['PADDED', 'CHAR', "'A'"],
        ['LONG_TEXT', 'CLOB', "'quote''s 日本語'"],
      ];
      for (const [id, type, expression] of defaults)
        table.fields.push({
          ...newField(id!, id!),
          type: type!,
          size: type === 'DECIMAL' ? 20 : type === 'BIGINT' ? 19 : 100,
          scale: type === 'DECIMAL' ? 2 : 0,
          nullable: true,
          attributes: { Default: expression! },
        });
      const run = newFunction('TypedDefaultRun', table, 'XF000');
      run.scripts = [
        {
          id: 'run',
          name: '',
          event: 'execute',
          phase: '',
          attributes: {},
          text: "session.setSystemVariant('NEW_VARIANT','created');session.getInputDialog().request('hold after independent set');",
        },
      ];
      document.functions.push(run);
    });
    const snapshot = (db: DatabaseSync) => {
      const rows = db.prepare(`SELECT * FROM ${f.physical} WHERE rtrim(IDVARIANT)='NEW_VARIANT'`);
      rows.setReadBigInts(true);
      return {
        row: rows.get(),
        history: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
        versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY record_key').all(),
      };
    };
    try {
      const pending = await f.store.startExecution(f.id, 'TypedDefaultRun', {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: {},
      });
      expect(pending.status, pending.error).toBe('waiting');
      expect((await f.store.cancelExecution(f.id, pending.id)).status).toBe('cancelled');
      const inserted = snapshot(f.db);
      expect(inserted.row).toMatchObject({
        PAYLOAD: new Uint8Array([0, 255, 128]),
        EMPTY_BYTES: new Uint8Array(),
        EXACT: '123456789012345678.12',
        HUGE: 9223372036854775807n,
        LOW: -9223372036854775808n,
        DAY: '2028-02-29',
        CLOCK: '23:59:58',
        MOMENT: '2028-02-29 23:59:58.123456789',
        OFFSET: '2028-02-29 23:59:58.123+09:00',
        REAL_VALUE: Math.fround(0.1),
        DOUBLE_VALUE: 1.2345678901234567,
        NOTHING: null,
        EMPTY_TEXT: '',
        FLAG: 'true',
        PADDED: 'A'.padEnd(100),
        LONG_TEXT: "quote's 日本語",
        UPDCOUNTER: 0n,
      });
      expect(inserted.history).toHaveLength(1);
      const image = JSON.parse(String(inserted.history[0]!.after_json)).rows[0];
      expect(image).toMatchObject({
        PAYLOAD: 'AP+A',
        EMPTY_BYTES: '',
        HUGE: '9223372036854775807',
        EXACT: '123456789012345678.12',
        NOTHING: null,
      });
      expect(inserted.versions[0]!.token).toBe(inserted.history[0]!.id);
      f.set('changed', 'NEW_VARIANT');
      const durable = snapshot(f.db);
      expect({ ...durable.row, TXVALUE: inserted.row!.TXVALUE, UPDCOUNTER: 0n }).toEqual(
        inserted.row,
      );
      expect(durable.row!.UPDCOUNTER).toBe(1n);
      closeDatabase(f.db);
      const restarted = openDatabase(f.path);
      try {
        expect(snapshot(restarted)).toEqual(durable);
      } finally {
        restarted.close();
      }
      const copyPath = join(
        mkdtempSync(join(tmpdir(), 'xtea-typed-variant-copy-')),
        'data.sqlite3',
      );
      await backupDatabase(f.path, copyPath);
      const copy = openDatabase(copyPath);
      try {
        expect(snapshot(copy)).toEqual(durable);
      } finally {
        copy.close();
      }
      const target = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-typed-variant-restore-')));
      const restored = target.confirmRestore(
        target.previewBackup(Buffer.from(JSON.stringify(f.store.exportBackup(f.id)))).id,
      );
      const reader = openDatabase(join(target.root, restored.id, 'data.sqlite3'));
      try {
        expect(snapshot(reader)).toEqual(durable);
      } finally {
        reader.close();
      }
    } finally {
      if (f.db.isOpen) closeDatabase(f.db);
    }
  },
);

test.each(
  [false, true].flatMap((imported) =>
    (['VIRTUAL', 'STORED'] as const).map((generated) => ({ imported, generated })),
  ),
)(
  'RV-FIX-1106C-03 $generated snapshots survive new set, update, cancel and pending restart (imported=$imported)',
  async ({ imported, generated }) => {
    const f = setup(
      imported,
      ({ table, document }) => {
        const run = newFunction('GeneratedRun', table, 'XF000');
        run.scripts = [
          {
            id: 'run',
            name: '',
            event: 'execute',
            phase: '',
            attributes: {},
            text: "session.setSystemVariant('NEW_VARIANT','created');session.getInputDialog().request('hold');",
          },
        ];
        document.functions.push(run);
      },
      generated,
    );
    try {
      const pending = await f.store.startExecution(f.id, 'GeneratedRun', {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: {},
      });
      expect(pending.status, pending.error).toBe('waiting');
      expect((await f.store.cancelExecution(f.id, pending.id)).status).toBe('cancelled');
      const inserted = f.snapshot();
      const row = (reader: DatabaseSync, key: string) =>
        reader
          .prepare(`SELECT TXVALUE,DERIVED,UPDCOUNTER FROM ${f.physical} WHERE rtrim(IDVARIANT)=?`)
          .get(key);
      expect(row(f.db, 'NEW_VARIANT')).toEqual({
        TXVALUE: 'created'.padEnd(200),
        DERIVED: 'created!',
        UPDCOUNTER: 0,
      });
      expect(inserted.history).toHaveLength(1);
      expect(JSON.parse(String(inserted.history[0]!.after_json)).rows[0].DERIVED).toBe('created!');
      expect(inserted.versions[0]!.token).toBe(inserted.history[0]!.id);

      f.db.exec('BEGIN IMMEDIATE');
      f.set('changed', 'NEW_VARIANT');
      endTransaction(f.db, false);
      expect(row(f.db, 'NEW_VARIANT')).toEqual({
        TXVALUE: 'changed'.padEnd(200),
        DERIVED: 'changed!',
        UPDCOUNTER: 1,
      });
      const updated = f.snapshot();
      expect(updated.history).toHaveLength(2);
      expect(JSON.parse(String(updated.history[1]!.before_json)).rows[0].DERIVED).toBe('created!');
      expect(JSON.parse(String(updated.history[1]!.after_json)).rows[0].DERIVED).toBe('changed!');

      f.db.exec('BEGIN IMMEDIATE');
      f.set('restarted', 'NEW_VARIANT');
      f.set('new after restart', 'RESTART_VARIANT');
      const durable = f.snapshot();
      f.db.exec('ROLLBACK'); // leave the last INSERT and UPDATE pending in the durable journal
      f.db.close();
      const reopened = openDatabase(f.path);
      try {
        expect(f.snapshot(reopened)).toEqual(durable);
        expect(row(reopened, 'NEW_VARIANT')).toEqual({
          TXVALUE: 'restarted'.padEnd(200),
          DERIVED: 'restarted!',
          UPDCOUNTER: 2,
        });
        expect(row(reopened, 'RESTART_VARIANT')).toEqual({
          TXVALUE: 'new after restart'.padEnd(200),
          DERIVED: 'new after restart!',
          UPDCOUNTER: 0,
        });
        expect(durable.history).toHaveLength(4);
        expect(durable.versions).toHaveLength(2);
        recoverNumbering(reopened);
        expect(f.snapshot(reopened)).toEqual(durable); // exactly-once audit and version replay
      } finally {
        reopened.close();
      }
      const target = new ProjectStore(
        mkdtempSync(join(tmpdir(), 'xtea-generated-variant-restore-')),
      );
      const restored = target.confirmRestore(
        target.previewBackup(Buffer.from(JSON.stringify(f.store.exportBackup(f.id)))).id,
      );
      const restoredDb = openDatabase(join(target.root, restored.id, 'data.sqlite3'));
      try {
        expect(f.snapshot(restoredDb)).toEqual(durable);
      } finally {
        restoredDb.close();
      }
    } finally {
      if (f.db.isOpen) closeDatabase(f.db);
    }
  },
);

test('RV-FIX-1106C-03 old pending generated-column inserts recover without new target metadata', () => {
  const f = setup(false, undefined, 'VIRTUAL');
  try {
    f.db.exec('BEGIN IMMEDIATE');
    f.set('old pending insert', 'NEW_VARIANT');
    const expected = f.snapshot();
    const journal = new DatabaseSync(f.path + '.numbers');
    try {
      const event = journal.prepare('SELECT * FROM events').get()!;
      const target = JSON.parse(String(event.target));
      delete target.generatedColumns; // envelope emitted by the former implementation
      journal.prepare('UPDATE events SET target=?').run(JSON.stringify(target));
    } finally {
      journal.close();
    }
    f.db.exec('ROLLBACK');
    f.db.close();
    const recovered = openDatabase(f.path);
    try {
      expect(f.snapshot(recovered)).toEqual(expected);
      recoverNumbering(recovered);
      expect(f.snapshot(recovered)).toEqual(expected);
    } finally {
      recovered.close();
    }
  } finally {
    if (f.db.isOpen) closeDatabase(f.db);
  }
});

test('RV-FIX-1106C-03 replay SQL fails before publishing an unrecoverable insert', () => {
  const f = setup(false, undefined, 'VIRTUAL');
  const prepare = f.db.prepare;
  const spy = vi.spyOn(f.db, 'prepare').mockImplementation((sql) => {
    if (sql.startsWith(`INSERT INTO ${f.physical} (`) && sql.includes('UPDCOUNTER'))
      throw Error('invalid replay INSERT'); // the original four-column INSERT still succeeds
    return prepare.call(f.db, sql);
  });
  try {
    const before = f.snapshot();
    expect(() => f.set('must not publish', 'NEW_VARIANT')).toThrow('invalid replay INSERT');
    expect(f.snapshot()).toEqual(before);
    const journal = new DatabaseSync(f.path + '.numbers', { readOnly: true });
    try {
      expect(journal.prepare('SELECT count(*) AS n FROM events').get()!.n).toBe(0);
    } finally {
      journal.close();
    }
  } finally {
    spy.mockRestore();
    closeDatabase(f.db);
  }
});

test('typed independent event validation rejects malformed binary, integer and real encodings', () => {
  const f = setup();
  try {
    f.set('13');
    const journal = new DatabaseSync(f.path + '.numbers', { readOnly: true });
    try {
      const event = journal.prepare('SELECT * FROM events').get()!;
      for (const invalid of [
        { $sqlite: 'integer', value: '9223372036854775808' },
        { $sqlite: 'integer', value: '0'.repeat(10_000) },
        { $sqlite: 'integer', value: '1e2' },
        { $sqlite: 'real', value: 'NaN' },
        { $sqlite: 'blob', value: 'AA=' },
        { $sqlite: 'unknown', value: 'AA==' },
      ]) {
        const after = JSON.parse(String(event.after_state));
        after.TXVALUE = invalid;
        expect(() =>
          parsedIndependentEvent({ ...event, after_state: JSON.stringify(after) }),
        ).toThrow();
      }
    } finally {
      journal.close();
    }
  } finally {
    closeDatabase(f.db);
  }
});

test('setter reads its counter after replaying a prior durable but unmirrored reservation', () => {
  const f = setup();
  try {
    f.db.exec('BEGIN IMMEDIATE');
    f.set('17');
    f.db.exec('ROLLBACK'); // model a writer exiting before normal recovery
    f.db.exec('BEGIN IMMEDIATE');
    f.set('23'); // must first recover 17/counter1, not capture the old counter0
    endTransaction(f.db, false);
    expect(f.value()).toBe('23');
    expect(f.snapshot().rows[0]!.UPDCOUNTER).toBe(2);
    expect(f.snapshot().history).toHaveLength(2);
  } finally {
    closeDatabase(f.db);
  }
});

test('untagged scalar variant events still replay before a new typed reservation', () => {
  const f = setup();
  try {
    f.db.exec('BEGIN IMMEDIATE');
    f.set('17');
    const journal = new DatabaseSync(f.path + '.numbers');
    try {
      const event = journal.prepare('SELECT * FROM events').get()!;
      const target = JSON.parse(String(event.target));
      delete target.valueEncoding;
      const legacy = (json: unknown) =>
        JSON.stringify(
          Object.fromEntries(
            Object.entries(JSON.parse(String(json))).map(([key, value]) => [
              key,
              value && typeof value === 'object' ? (value as { value: string }).value : value,
            ]),
          ),
        );
      journal
        .prepare('UPDATE events SET target=?,before_state=?,after_state=?')
        .run(JSON.stringify(target), legacy(event.before_state), legacy(event.after_state));
    } finally {
      journal.close();
    }
    f.db.exec('ROLLBACK');
    f.db.exec('BEGIN IMMEDIATE');
    f.set('23'); // legacy pending event and new typed event share one caller turn
    endTransaction(f.db, false);
    f.db.close();
    const recovered = openDatabase(f.path);
    try {
      expect(String(systemVariant(recovered, f.document, 'COUNT')!.TXVALUE).trim()).toBe('23');
      expect(f.snapshot(recovered).history).toHaveLength(2);
      expect(f.snapshot(recovered).rows[0]!.UPDCOUNTER).toBe(2);
    } finally {
      recovered.close();
    }
  } finally {
    if (f.db.isOpen) closeDatabase(f.db);
  }
});

test('autonomous setter also owns its transaction when called without a caller transaction', () => {
  const f = setup();
  try {
    f.set('13');
    expect(f.db.isTransaction).toBe(false);
    expect(f.api.getSystemVariantInteger!('COUNT')).toBe(13);
    const before = f.snapshot();
    expect(before.history).toHaveLength(1);
    expect(before.versions[0]!.token).toBe(before.history[0]!.id);
    const observer = openDatabase(f.path);
    try {
      expect(f.snapshot(observer)).toEqual(before);
    } finally {
      observer.close();
    }
  } finally {
    closeDatabase(f.db);
  }
});

test.each([false, true])(
  'autonomous variants survive SAVEPOINT undo, rollback and connection disposal (imported=%s)',
  (imported) => {
    const f = setup(imported);
    try {
      f.db.exec('BEGIN IMMEDIATE');
      f.db
        .prepare(
          `INSERT INTO ${f.physical} (IDVARIANT,TXNAME,TXTYPE,TXVALUE) VALUES ('PENDING','pending','STRING','ordinary')`,
        )
        .run();
      f.db.exec('SAVEPOINT caller_input');
      f.set('17');
      expect(f.api.getSystemVariantInteger!('COUNT')).toBe(17);
      expect(f.api.getSystemVariantFloat!('COUNT')).toBe(17);
      f.set('23', 'COUNT '); // CHAR aliases must reconstruct the same durable row.
      expect(f.value()).toBe('23');
      f.db.exec('ROLLBACK TO caller_input; RELEASE caller_input');
      recoverNumbering(f.db);
      expect(f.value()).toBe('23');
      const pending = f.snapshot();
      expect(pending.history).toHaveLength(2);
      endTransaction(f.db, false);
      const durable = f.snapshot();
      expect(durable.rows).toHaveLength(1);
      expect(durable.rows[0]!.UPDCOUNTER).toBe(2);
      expect(durable.history).toEqual(pending.history);
      expect(durable.versions).toEqual(pending.versions);
      expect(durable.versions[0]!.token).toBe(durable.history[1]!.id);
      f.db.exec('BEGIN IMMEDIATE');
      f.set('inserted', 'NEW_VARIANT');
      closeDatabase(f.db); // teardown must not erase the independently committed insert.
      const reopened = openDatabase(f.path);
      try {
        expect(f.snapshot(reopened).rows).toHaveLength(2);
        expect(f.snapshot(reopened).history).toHaveLength(3);
        expect(f.snapshot(reopened).versions).toHaveLength(2);
        const once = f.snapshot(reopened);
        recoverNumbering(reopened);
        expect(f.snapshot(reopened)).toEqual(once);
      } finally {
        reopened.close();
      }
    } finally {
      if (f.db.isOpen) closeDatabase(f.db);
    }
  },
);

test('source-autonomous setter is not converted into a numbering preview during Evaluator checkOnly', () => {
  const f = setup(false, ({ table }) => {
    table.scripts = [
      {
        id: 'control',
        name: 'autonomous control',
        event: 'BC',
        phase: 'BR()',
        attributes: {},
        text: "session.setSystemVariant('COUNT','47');",
      },
    ];
  });
  try {
    f.db.exec('BEGIN IMMEDIATE');
    evaluateLoginScript(f.db, {
      ...f.document,
      scripts: [
        {
          id: 'check',
          name: '',
          event: 'LoginScript',
          phase: '',
          attributes: {},
          text: `var ev=instance.createTableEvaluator('${f.document.tables[0]!.id}');
        ev.setValueOf('${f.document.tables[0]!.id}_IDVARIANT','TEMP');
        ev.setValueOf('${f.document.tables[0]!.id}_TXNAME','temporary');
        ev.setValueOf('${f.document.tables[0]!.id}_TXTYPE','STRING');
        ev.setValueOf('${f.document.tables[0]!.id}_TXVALUE','ordinary');
        session.setAttribute('Checked',ev.insert(true));`,
        },
      ],
    });
    expect(f.api.getAttribute!('Checked')).toBe('0');
    expect(f.value()).toBe('47');
    endTransaction(f.db, false);
    expect(f.value()).toBe('47');
    expect(f.snapshot().rows).toHaveLength(1);
    expect(f.snapshot().history).toHaveLength(1);
  } finally {
    closeDatabase(f.db);
  }
});

test('variant autonomous baseline rejects pending edits and stale concurrent client offers without journal residue', () => {
  const f = setup();
  try {
    const editor = f.document.functions[0]!.id;
    const stale = f.store.applicationRecord(f.id, editor, { IDVARIANT: 'COUNT' });
    const otherClient = new ProjectStore(f.store.root);
    otherClient.writeApplicationRecord(f.id, editor, 'update', {
      definitionRevision: 1,
      key: stale.key,
      revision: stale.revision,
      values: { TXVALUE: 'winner' },
    });
    const winning = f.snapshot();
    expect(() =>
      f.store.writeApplicationRecord(f.id, editor, 'update', {
        definitionRevision: 1,
        key: stale.key,
        revision: stale.revision,
        values: { TXVALUE: 'stale' },
      }),
    ).toThrowError(expect.objectContaining({ status: 409 }));
    f.db.exec('BEGIN IMMEDIATE');
    f.db.prepare(`UPDATE ${f.physical} SET TXVALUE='pending',UPDCOUNTER=UPDCOUNTER+1`).run();
    expect(() => f.set('lost update')).toThrow(/先に確定|競合/);
    endTransaction(f.db, false);
    expect(f.snapshot()).toEqual(winning);
    const journal = new DatabaseSync(f.path + '.numbers', { readOnly: true });
    try {
      expect(journal.prepare('SELECT count(*) n FROM events').get()!.n).toBe(0);
    } finally {
      journal.close();
    }
    f.db.exec('BEGIN IMMEDIATE');
    f.set('independent winner');
    endTransaction(f.db, false);
    expect(f.value()).toBe('independent winner');
    expect(f.snapshot().rows[0]!.UPDCOUNTER).toBe(2);
    expect(() =>
      otherClient.writeApplicationRecord(f.id, editor, 'update', {
        definitionRevision: 1,
        key: stale.key,
        revision: stale.revision,
        values: { TXVALUE: 'stale again' },
      }),
    ).toThrowError(expect.objectContaining({ status: 409 }));
  } finally {
    closeDatabase(f.db);
  }
});

test('an independently committed variant survives first mirror failure and recovers its audit/version exactly once', () => {
  const f = setup();
  const prepare = f.db.prepare;
  let metadataWrites = 0;
  const spy = vi.spyOn(f.db, 'prepare').mockImplementation((sql) => {
    if (sql.startsWith('INSERT INTO xtea_app_versions') && ++metadataWrites === 2)
      throw Error('variant mirror failure'); // first write is pre-commit validation, second is the durable mirror.
    return prepare.call(f.db, sql);
  });
  try {
    f.db.exec('BEGIN IMMEDIATE');
    expect(() => f.set('29')).toThrow('variant mirror failure');
    expect(persistentDataChange(f.db)).toBeDefined();
    spy.mockRestore();
    endTransaction(f.db, false);
    expect(f.value()).toBe('29');
    const once = f.snapshot();
    expect(once.history).toHaveLength(1);
    expect(once.versions[0]!.token).toBe(once.history[0]!.id);
    recoverNumbering(f.db);
    expect(f.snapshot()).toEqual(once);
  } finally {
    spy.mockRestore();
    closeDatabase(f.db);
  }
});

test.each([false, true])(
  'paired database and portable project backups restore durable variants (imported=%s)',
  async (imported) => {
    const f = setup(imported);
    try {
      f.db.exec('BEGIN IMMEDIATE');
      f.set('37');
      endTransaction(f.db, false);
      const before = f.snapshot();
      const destination = join(mkdtempSync(join(tmpdir(), 'xtea-variant-copy-')), 'data.sqlite3');
      await backupDatabase(f.path, destination);
      const copy = openDatabase(destination);
      try {
        expect(f.snapshot(copy)).toEqual(before);
      } finally {
        copy.close();
      }
      const bundle = f.store.exportBackup(f.id);
      expect(bundle.files.map((file) => file.path)).toContain('data.sqlite3.numbers');
      const target = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-variant-restore-')));
      const restored = target.confirmRestore(
        target.previewBackup(Buffer.from(JSON.stringify(bundle))).id,
      );
      const reader = openDatabase(join(target.root, restored.id, 'data.sqlite3'));
      try {
        expect(f.snapshot(reader)).toEqual(before);
      } finally {
        reader.close();
      }
      rmSync(destination + '.numbers');
      expect(() => openDatabase(destination)).toThrow('確定記録ファイル');
    } finally {
      closeDatabase(f.db);
    }
  },
);

test('forced process stop preserves a variant and reopens without duplicate audit or version records', async () => {
  const f = setup();
  const definition = join(f.store.root, 'worker-definition.json');
  writeFileSync(definition, JSON.stringify(f.definition));
  closeDatabase(f.db);
  const child = spawn(
    process.execPath,
    ['--import', 'tsx', 'tests/fixtures/system-variant-worker.ts', f.path, definition],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );
  let stderr = '';
  child.stderr.on('data', (chunk) => {
    stderr += String(chunk);
  });
  try {
    const ready = once(child.stdout, 'data');
    const exit = once(child, 'exit');
    const output = await Promise.race([
      ready,
      exit.then(() => {
        throw Error('worker exited before durable signal: ' + stderr);
      }),
    ]);
    expect(String(output[0]), stderr).toContain('durable');
    expect(child.kill('SIGKILL')).toBe(true);
    await exit;
    const recovered = openDatabase(f.path);
    let before: ReturnType<typeof f.snapshot>;
    try {
      before = f.snapshot(recovered);
      expect(String(before.rows[0]!.TXVALUE).trim()).toBe('41');
      expect(before.rows[0]!.UPDCOUNTER).toBe(1);
      expect(before.history).toHaveLength(1);
      expect(before.versions[0]!.token).toBe(before.history[0]!.id);
    } finally {
      recovered.close();
    }
    const again = openDatabase(f.path);
    try {
      expect(f.snapshot(again)).toEqual(before);
    } finally {
      again.close();
    }
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  }
}, 30_000);

test('concurrent processes serialize independent variant counters and stale client writes conflict', async () => {
  const f = setup();
  const definition = join(f.store.root, 'concurrent-definition.json');
  writeFileSync(definition, JSON.stringify(f.definition));
  const editor = f.document.functions[0]!.id;
  const held = f.store.applicationRecord(f.id, editor, { IDVARIANT: 'COUNT' });
  const children: ReturnType<typeof spawn>[] = [];
  const write = (value: string) =>
    new Promise<void>((resolve, reject) => {
      const child = spawn(
        process.execPath,
        [
          '--import',
          'tsx',
          'tests/fixtures/system-variant-worker.ts',
          f.path,
          definition,
          value,
          'finish',
        ],
        { stdio: ['ignore', 'pipe', 'pipe'] },
      );
      children.push(child);
      let stderr = '';
      child.stderr!.on('data', (chunk) => {
        stderr += String(chunk);
      });
      child.once('error', reject);
      child.once('exit', (code) =>
        code === 0 ? resolve() : reject(Error(stderr || 'variant worker exited ' + code)),
      );
    });
  try {
    await Promise.all([write('51'), write('53')]);
    expect(['51', '53']).toContain(f.value());
    const after = f.snapshot();
    expect(after.rows[0]!.UPDCOUNTER).toBe(2);
    expect(after.history).toHaveLength(2);
    expect(new Set(after.history.map((row) => row.id)).size).toBe(2);
    expect(after.versions[0]!.token).toBe(after.history[1]!.id);
    expect(() =>
      f.store.writeApplicationRecord(f.id, editor, 'update', {
        definitionRevision: 1,
        key: held.key,
        revision: held.revision,
        values: { TXVALUE: 'stale counter' },
      }),
    ).toThrowError(expect.objectContaining({ status: 409 }));
    expect(f.snapshot()).toEqual(after);
  } finally {
    for (const child of children)
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    closeDatabase(f.db);
  }
}, 30_000);

test('legacy variant identity provisioning refuses a nonempty unassociated journal lineage', () => {
  const source = setup(),
    target = setup();
  try {
    source.set('59');
    target.db.exec('DROP TABLE xtea_numbering_identity');
    target.db.close();
    copyFileSync(source.path + '.numbers', target.path + '.numbers');
    expect(() => openDatabase(target.path)).toThrow('関連付け');
    const untouched = new DatabaseSync(target.path, { readOnly: true });
    try {
      expect(String(target.snapshot(untouched).rows[0]!.TXVALUE).trim()).toBe('1');
      expect(target.snapshot(untouched).history).toHaveLength(0);
    } finally {
      untouched.close();
    }
  } finally {
    closeDatabase(source.db);
    if (target.db.isOpen) closeDatabase(target.db);
  }
});

test('pre-autonomous variant-only databases acquire journal identity before entering caller transactions', () => {
  const f = setup();
  const original = f.snapshot();
  f.db.exec('DROP TABLE xtea_numbering_identity');
  f.db.close();
  rmSync(f.path + '.numbers');
  const reopened = openDatabase(f.path);
  try {
    expect(reopened.prepare('SELECT journal FROM xtea_numbering_identity').all()).toHaveLength(1);
    expect(f.snapshot(reopened)).toEqual(original);
    reopened.exec('BEGIN IMMEDIATE');
    setSystemVariant(reopened, f.document, 'COUNT', '43');
    endTransaction(reopened, false);
    expect(String(f.snapshot(reopened).rows[0]!.TXVALUE).trim()).toBe('43');
  } finally {
    reopened.close();
  }
});

import { expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { newFunction } from '@xtea/model';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { systemVariantsFixture } from '../../../tests/fixtures/system-variants';
import { ProjectStore } from './index';
import { openDatabase, endTransaction } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';
import { bindSession, newRuntimeSession, sessionApi } from './application-session';
import { evaluateLoginScript } from './application-rules';
import { RuleExecution } from './application-rule-execution';
import { webProjectRoot } from './application-system-variants';

function setup(prefix: string, duplicateIds = false) {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-variants-')));
  const project = store.create({ name: prefix }).id;
  const model = systemVariantsFixture(prefix);
  if (duplicateIds) model.table.keys = [{ type: 'PK', fields: ['TXNAME'] }];
  store.saveApplication(project, 0, model.definition);
  store.applyApplication(project, 1, model.document.id);
  const db = openDatabase(join(store.root, project, 'data.sqlite3'));
  const table = quote(physicalTable(db, model.document.id, model.table.id));
  bindSession(db, newRuntimeSession(db, model.document, 1), model.document);
  const api = sessionApi(db, model.document);
  return { db, table, model, api, store, project };
}

test('variant reads: missing, trims, float32, integer boundaries, errors and source token', () => {
  for (const prefix of ['A', 'Renamed']) {
    const { db, table, model, api } = setup(prefix);
    try {
      const put = db.prepare(
        `INSERT INTO ${table} (IDVARIANT, TXNAME, TXTYPE, TXVALUE) VALUES (?,?,?,?)`,
      );
      expect(api.getSystemVariantString!('absent')).toBe('');
      expect(api.getSystemVariantInteger!('absent')).toBe(0);
      expect(api.getSystemVariantFloat!('absent')).toBe(0);
      put.run('PATH', 'path', 'STRING', '  <CURRENT>/docs/<CURRENT>  ');
      expect(api.getSystemVariantString!('PATH')).toBe(`${webProjectRoot}/docs/${webProjectRoot}`);
      expect(db.prepare(`SELECT TXVALUE FROM ${table} WHERE IDVARIANT='PATH'`).get()!.TXVALUE).toBe(
        '  <CURRENT>/docs/<CURRENT>  ',
      );
      put.run('N', 'n', 'NUMBER', ' 3.125 ');
      expect(api.getSystemVariantFloat!('N')).toBe(Math.fround(3.125));
      expect(() => api.getSystemVariantInteger!('N')).toThrow('数値');
      db.prepare(`UPDATE ${table} SET TXVALUE='2147483647' WHERE IDVARIANT='N'`).run();
      expect(api.getSystemVariantInteger!('N')).toBe(2147483647);
      db.prepare(`UPDATE ${table} SET TXVALUE='2147483648' WHERE IDVARIANT='N'`).run();
      expect(() => api.getSystemVariantInteger!('N')).toThrow('数値');
      db.prepare(`UPDATE ${table} SET TXVALUE='Infinity' WHERE IDVARIANT='N'`).run();
      expect(() => api.getSystemVariantFloat!('N')).toThrow('数値');
      db.prepare(`UPDATE ${table} SET TXTYPE='STRING' WHERE IDVARIANT='N'`).run();
      expect(() => api.getSystemVariantFloat!('N')).toThrow('数値');
      expect(api.getSystemVariantString!('N')).toBe('Infinity');
      expect(() =>
        sessionApi(db, { ...model.document, attributes: {} }).getSystemVariantString!('N'),
      ).toThrow('VariantsTable');
      model.document.scripts = [
        {
          id: 'login',
          name: '',
          event: 'LoginScript',
          phase: '',
          attributes: {},
          text: `session.setAttribute('Path',session.getSystemVariantString('PATH')); session.setAttribute('Missing',session.getSystemVariantInteger('absent'));`,
        },
      ];
      evaluateLoginScript(db, model.document);
      expect(api.getAttribute!('Path')).toBe(`${webProjectRoot}/docs/${webProjectRoot}`);
      expect(api.getAttribute!('Missing')).toBe('0');
    } finally {
      db.close();
    }
  }
});

test('variant read and update distinguish trailing VARCHAR spaces while CHAR matches padding', () => {
  const { db, table, model, api } = setup('TypedKeys');
  try {
    const key = model.table.fields.find((field) => field.id === 'IDVARIANT')!;
    key.type = 'VARCHAR';
    const persistKeyType = () =>
      db
        .prepare('UPDATE xtea_table_bindings SET definition=? WHERE document=? AND table_id=?')
        .run(JSON.stringify(model.table), model.document.id, model.table.id);
    persistKeyType();
    const insert = db.prepare(
      `INSERT INTO ${table} (IDVARIANT,TXNAME,TXTYPE,TXVALUE) VALUES (?,?,?,?)`,
    );
    insert.run('KEY ', 'padded', 'STRING', 'wrong');
    expect(api.getSystemVariantString!('KEY')).toBe('');
    insert.run('KEY', 'exact', 'STRING', 'right');
    expect(api.getSystemVariantString!('KEY')).toBe('right');
    expect(api.getSystemVariantString!('KEY ')).toBe('wrong');
    db.exec('BEGIN IMMEDIATE');
    api.setSystemVariant!('KEY', 'updated');
    db.exec('COMMIT');
    expect(api.getSystemVariantString!('KEY')).toBe('updated');
    expect(api.getSystemVariantString!('KEY ')).toBe('wrong');
    db.prepare(`DELETE FROM ${table} WHERE IDVARIANT=?`).run('KEY');
    key.type = 'CHAR';
    persistKeyType();
    expect(api.getSystemVariantString!('KEY')).toBe('wrong');
    db.exec('BEGIN IMMEDIATE');
    api.setSystemVariant!('KEY', 'char update');
    db.exec('COMMIT');
    expect(api.getSystemVariantString!('KEY')).toBe('char update');
    expect(Number(db.prepare(`SELECT COUNT(*) n FROM ${table}`).get()!.n)).toBe(1);
  } finally {
    db.close();
  }
});

test('DB-tagged variant control refuses writes before counter, audit or version changes', () => {
  const { db, table, model, api } = setup('ReadOnlyVariants');
  try {
    db.prepare(`INSERT INTO ${table} (IDVARIANT,TXNAME,TXTYPE,TXVALUE) VALUES (?,?,?,?)`).run(
      'READY',
      'ready',
      'STRING',
      'before',
    );
    const snapshot = () => ({
      rows: db.prepare(`SELECT * FROM ${table}`).all(),
      history: db.prepare('SELECT * FROM xtea_app_history').all(),
      versions: db.prepare('SELECT * FROM xtea_app_versions').all(),
    });
    const before = snapshot();
    db.exec('BEGIN IMMEDIATE');
    model.table.attributes.DB = 'ControlDB';
    expect(() => api.setSystemVariant!('READY', 'after')).toThrow(/VariantsTable.*ControlDB/);
    delete model.table.attributes.DB;
    const stored = { ...model.table, attributes: { ...model.table.attributes, DB: 'LegacyDB' } };
    db.prepare('UPDATE xtea_table_bindings SET definition=? WHERE document=? AND table_id=?').run(
      JSON.stringify(stored),
      model.document.id,
      model.table.id,
    );
    expect(() => api.setSystemVariant!('READY', 'after')).toThrow(/VariantsTable.*LegacyDB/);
    db.exec('ROLLBACK');
    expect(snapshot()).toEqual(before);
    db.exec('BEGIN IMMEDIATE');
    api.setSystemVariant!('READY', 'after');
    db.exec('COMMIT');
    expect(String(db.prepare(`SELECT TXVALUE FROM ${table}`).get()!.TXVALUE).trimEnd()).toBe(
      'after',
    );
  } finally {
    if (db.isTransaction) db.exec('ROLLBACK');
    db.close();
  }
});

test('duplicate IDs never select arbitrary rows for read or write', () => {
  const { db, table, api } = setup('Duplicates', true);
  try {
    db.prepare(`INSERT INTO ${table} (IDVARIANT,TXNAME,TXTYPE,TXVALUE) VALUES (?,?,?,?)`).run(
      'DUP',
      'first',
      'NUMBER',
      '1',
    );
    db.prepare(`INSERT INTO ${table} (IDVARIANT,TXNAME,TXTYPE,TXVALUE) VALUES (?,?,?,?)`).run(
      'DUP',
      'second',
      'NUMBER',
      '2',
    );
    expect(() => api.getSystemVariantString!('DUP')).toThrow('重複');
    db.exec('BEGIN IMMEDIATE');
    expect(() => api.setSystemVariant!('DUP', 'changed')).toThrow('重複');
    db.exec('ROLLBACK');
    expect(db.prepare(`SELECT COUNT(*) n FROM ${table} WHERE TXVALUE='changed'`).get()!.n).toBe(0);
  } finally {
    db.close();
  }
});

test('set independently commits counter/history/version, rejects new short IDs, inserts long and quoted IDs and refuses invalid configuration', () => {
  const { db, table, model, api } = setup('Custom');
  try {
    const call = (id: string, value: string) => api.setSystemVariant!(id, value);
    db.exec('BEGIN IMMEDIATE');
    expect(() => call('short', "O'Brien")).toThrow('10文字');
    expect(db.prepare(`SELECT COUNT(*) n FROM ${table}`).get()!.n).toBe(0);
    expect(db.prepare('SELECT COUNT(*) n FROM xtea_app_history').get()!.n).toBe(0);
    expect(db.prepare('SELECT COUNT(*) n FROM xtea_app_versions').get()!.n).toBe(0);
    call('longer_name', "O'Brien");
    expect(api.getSystemVariantString!('longer_name')).toBe("O'Brien");
    expect(
      db.prepare(`SELECT rtrim(TXNAME) name,rtrim(TXTYPE) type,UPDCOUNTER FROM ${table}`).get(),
    ).toMatchObject({ name: 'longer_nam', type: 'STRING', UPDCOUNTER: 0 });
    call('longer_name', 'changed');
    expect(api.getSystemVariantString!('longer_name')).toBe('changed');
    expect(db.prepare(`SELECT UPDCOUNTER FROM ${table}`).get()!.UPDCOUNTER).toBe(1);
    call('longer_name', '');
    expect(api.getSystemVariantString!('longer_name')).toBe('');
    expect(db.prepare('SELECT COUNT(*) n FROM xtea_app_history').get()!.n).toBe(3);
    expect(db.prepare('SELECT COUNT(*) n FROM xtea_app_versions').get()!.n).toBe(1);
    endTransaction(db, false);
    expect(api.getSystemVariantString!('longer_name')).toBe('');
    expect(db.prepare(`SELECT UPDCOUNTER FROM ${table}`).get()!.UPDCOUNTER).toBe(2);
    expect(db.prepare('SELECT COUNT(*) n FROM xtea_app_history').get()!.n).toBe(3);
    db.exec('BEGIN IMMEDIATE');
    call("quoted'identifier", '<OTHER>');
    expect(api.getSystemVariantString!("quoted'identifier")).toBe('<OTHER>');
    expect(() => call('missing', 'x\0')).toThrow();
    expect(api.getSystemVariantString!('missing')).toBe('');
    db.exec('COMMIT');
    const previous = api.getSystemVariantString!("quoted'identifier");
    db.exec(
      "CREATE TRIGGER variant_history_fail BEFORE INSERT ON xtea_app_history BEGIN SELECT RAISE(ABORT, 'history failure'); END",
    );
    db.exec('BEGIN IMMEDIATE');
    expect(() => call("quoted'identifier", 'should rollback')).toThrow('history failure');
    expect(api.getSystemVariantString!("quoted'identifier")).toBe(previous);
    db.exec('ROLLBACK');
    db.exec('DROP TRIGGER variant_history_fail');
    const bad = { ...model.document, attributes: {} };
    db.exec('BEGIN IMMEDIATE');
    expect(() => sessionApi(db, bad).setSystemVariant!('x', 'y')).toThrow('VariantsTable');
    db.exec('ROLLBACK');
  } finally {
    db.close();
  }
});

test('RV01 variant inserts and updates keep Unicode CHAR version keys independent from bare K across restart', () => {
  const { db, model, api, store, project } = setup('UnicodeVersions');
  const codes = ['K', 'K\u3000', 'K\u00a0', 'K\u00a0\u3000'].map((code) => 'VARIANT_ID' + code);
  const editor = model.document.functions[0]!.id;
  const read = (code: string) => store.applicationRecord(project, editor, { IDVARIANT: code });
  const versions = () =>
    new Map(
      db
        .prepare('SELECT record_key,token FROM xtea_app_versions ORDER BY record_key')
        .all()
        .map((row) => [String(row.record_key), String(row.token)]),
    );
  try {
    for (const code of codes) {
      const before = codes.slice(0, codes.indexOf(code)).map(read);
      db.exec('BEGIN IMMEDIATE');
      api.setSystemVariant!(code, 'inserted');
      db.exec('COMMIT');
      expect([...versions().keys()].sort()).toEqual(
        codes
          .slice(0, codes.indexOf(code) + 1)
          .map((id) => JSON.stringify([id]))
          .sort(),
      );
      for (const held of before) expect(read(held.key.IDVARIANT!).revision).toBe(held.revision);
    }
    for (const code of codes) {
      const held = codes.map(read);
      const before = versions();
      db.exec('BEGIN IMMEDIATE');
      api.setSystemVariant!(code, 'changed by session');
      db.exec('COMMIT');
      const after = versions();
      for (const other of codes) {
        const key = JSON.stringify([other]);
        if (other === code) expect(after.get(key)).not.toBe(before.get(key));
        else expect(after.get(key)).toBe(before.get(key));
      }
      for (const snapshot of held.filter((row) => row.key.IDVARIANT !== code)) {
        expect(read(snapshot.key.IDVARIANT!).revision).toBe(snapshot.revision);
        // Saving an offer held before a DIFFERENT key's session write must not 409.
        expect(
          store.writeApplicationRecord(project, editor, 'update', {
            definitionRevision: 1,
            key: snapshot.key,
            revision: snapshot.revision,
            values: { TXVALUE: 'saved from held form' },
          })!.key,
        ).toEqual(snapshot.key);
      }
      const stale = held.find((row) => row.key.IDVARIANT === code)!;
      expect(() =>
        store.writeApplicationRecord(project, editor, 'update', {
          definitionRevision: 1,
          key: stale.key,
          revision: stale.revision,
          values: { TXVALUE: 'stale must not save' },
        }),
      ).toThrowError(expect.objectContaining({ status: 409 }));
    }
    const snapshots = codes.map(read);
    db.close();
    const reopened = new ProjectStore(store.root);
    for (const snapshot of snapshots) {
      const current = reopened.applicationRecord(project, editor, snapshot.key);
      expect(current.key).toEqual(snapshot.key);
      expect(current.revision).toBe(snapshot.revision);
      expect(current.values).toEqual(snapshot.values);
    }
  } finally {
    if (db.isOpen) {
      if (db.isTransaction) db.exec('ROLLBACK');
      db.close();
    }
  }
});

test('Java integer lexemes and finite Java float lexemes through direct and guest calls', () => {
  const { db, table, api, model } = setup('Lexemes');
  try {
    const put = db.prepare(
      `INSERT INTO ${table} (IDVARIANT,TXNAME,TXTYPE,TXVALUE) VALUES ('N','number','NUMBER',?)`,
    );
    const change = db.prepare(`UPDATE ${table} SET TXVALUE=? WHERE IDVARIANT='N'`);
    put.run('1');
    const direct = (kind: 'Integer' | 'Float') => api[`getSystemVariant${kind}`]!('N');
    const guest = (kind: 'Integer' | 'Float', accepted: boolean) => {
      model.document.scripts = [
        {
          id: 'read',
          name: '',
          phase: '',
          event: 'LoginScript',
          attributes: {},
          text: `session.setAttribute('Number', session.getSystemVariant${kind}('N'));`,
        },
      ];
      if (accepted) {
        evaluateLoginScript(db, model.document);
        expect(api.getAttribute!('Number')).toBe(String(direct(kind)));
      } else expect(() => evaluateLoginScript(db, model.document)).toThrow('数値');
    };
    for (const [lexeme, number] of [
      [' +001 ', 1],
      ['-2147483648', -2147483648],
      ['2147483647', 2147483647],
    ] as const) {
      change.run(lexeme);
      expect(direct('Integer')).toBe(number);
      guest('Integer', true);
    }
    for (const lexeme of ['1e2', '1.0', '0x1.0p0', '2147483648', '1f', '']) {
      change.run(lexeme);
      expect(() => direct('Integer')).toThrow('数値');
      guest('Integer', false);
    }
    for (const [lexeme, number] of [
      ['1e2', 100],
      ['1.0f', 1],
      ['0x1.0p0', 1],
      ['-0X.8P+3D', -4],
      ['0x1p-149', Math.fround(2 ** -149)],
      ['0x0p9999', 0],
    ] as const) {
      change.run(lexeme);
      expect(direct('Float')).toBe(number);
      guest('Float', true);
    }
    for (const lexeme of ['Infinity', 'NaN', '0x1p1024', '1e99', '0x1', '0x1p', '1f2']) {
      change.run(lexeme);
      expect(() => direct('Float')).toThrow('数値');
      guest('Float', false);
    }
  } finally {
    db.close();
  }
});

test('exact binary32 midpoint rounding for decimal and hex through direct and guest reads', () => {
  const { db, table, api, model } = setup('Midpoints');
  try {
    db.prepare(
      `INSERT INTO ${table} (IDVARIANT,TXNAME,TXTYPE,TXVALUE) VALUES ('N','number','NUMBER','1')`,
    ).run();
    const change = db.prepare(`UPDATE ${table} SET TXVALUE=? WHERE IDVARIANT='N'`);
    const above = 1 + 2 ** -23;
    const subnormalMidpoint = '0.' + (5n ** 150n).toString().padStart(150, '0'); // exactly 2^-150
    for (const [lexeme, expected] of [
      ['0x1.000000fffffffffp0', 1],
      ['0x1.000001p0', 1],
      ['0x1.00000100000001p0', above],
      ['1.000000059604644775390624', 1],
      ['1.000000059604644775390625', 1],
      ['1.000000059604644775390626', above],
      ['-0x1.00000100000001p0', -above],
      ['0x1p-150', 0],
      ['0x1.0000000000001p-150', 2 ** -149],
      [subnormalMidpoint, 0],
      [subnormalMidpoint + '1', 2 ** -149],
      ['0x1.fffffep127', (2 - 2 ** -23) * 2 ** 127],
    ] as const) {
      change.run(lexeme);
      expect(api.getSystemVariantFloat!('N')).toBe(expected);
      model.document.scripts = [
        {
          id: 'round',
          name: '',
          phase: '',
          event: 'LoginScript',
          attributes: {},
          text: `session.setAttribute('Rounded', session.getSystemVariantFloat('N'));`,
        },
      ];
      evaluateLoginScript(db, model.document);
      expect(api.getAttribute!('Rounded')).toBe(String(expected));
    }
  } finally {
    db.close();
  }
});

test('XF000 autonomous variants survive guest cancellation, script exception and exit without caller commit', async () => {
  const { db, table, model, store, project } = setup('GuestVariants');
  try {
    db.prepare(`INSERT INTO ${table} (IDVARIANT,TXNAME,TXTYPE,TXVALUE) VALUES (?,?,?,?)`).run(
      'EXIST'.padEnd(40),
      'EXIST'.padEnd(40),
      'STRING'.padEnd(40),
      'before'.padEnd(200),
    );
    const launch = newFunction('GuestVariants_launch', model.table, 'XF000');
    launch.scripts = [
      { id: 'script', name: '', phase: '', event: 'execute', attributes: {}, text: '' },
    ];
    model.document.functions.push(launch);
    const run = async (text: string, revision: number) => {
      launch.scripts[0]!.text = text;
      store.saveApplication(project, revision - 1, model.definition);
      store.applyApplication(project, revision, model.document.id);
      return store.startExecution(project, launch.id, {
        requestId: randomUUID(),
        definitionRevision: revision,
        parameters: {},
      });
    };
    const saved = () => ({
      rows: db
        .prepare(
          `SELECT rtrim(IDVARIANT) id,rtrim(TXVALUE) value,UPDCOUNTER counter FROM ${table} ORDER BY IDVARIANT`,
        )
        .all(),
      versions: db
        .prepare('SELECT table_id,record_key,token FROM xtea_app_versions ORDER BY record_key')
        .all(),
      history: db
        .prepare('SELECT operation,before_json,after_json FROM xtea_app_history ORDER BY at,id')
        .all(),
    });
    const change = `session.setSystemVariant('EXIST', 'changed'); session.setSystemVariant('NEW_VARIANT', "O'Brien");`;
    let result = await run(change, 2);
    expect(result.status, result.error).toBe('completed');
    expect(saved().rows).toMatchObject([
      { id: 'EXIST', value: 'changed', counter: 1 },
      { id: 'NEW_VARIANT', value: "O'Brien", counter: 0 },
    ]);
    expect(saved().history).toHaveLength(2);
    result = await run(change + `instance.cancelWithMessage('cancelled');`, 3);
    expect(result.status).toBe('completed');
    expect(result.result?.RETURN_CODE).toBe('99');
    expect(result.logs.join('\n')).toContain('cancelled');
    expect(saved().rows).toMatchObject([{ counter: 2 }, { counter: 1 }]);
    expect(saved().history).toHaveLength(4);
    result = await run(change + `throw new Error('rule failed');`, 4);
    expect(result.status).toBe('completed');
    expect(result.result?.RETURN_CODE).toBe('99');
    expect(result.logs.join('\n')).toContain('rule failed');
    expect(saved().rows).toMatchObject([{ counter: 3 }, { counter: 2 }]);
    expect(saved().history).toHaveLength(6);
    result = await run(change + `instance.commit();`, 5);
    expect(result.status, result.error).toBe('completed');
    const committed = saved();
    expect(committed.rows).toMatchObject([
      { id: 'EXIST', value: 'changed', counter: 4 },
      { id: 'NEW_VARIANT', value: "O'Brien", counter: 3 },
    ]);
    expect(committed.versions).toHaveLength(2);
    expect(committed.history).toHaveLength(8);
    result = await run(
      `session.setSystemVariant('EXIST','after'); instance.cancelWithMessage('cancelled');`,
      6,
    );
    expect(result.status).toBe('completed');
    expect(result.result?.RETURN_CODE).toBe('99');
    expect(saved().rows).toMatchObject([
      { id: 'EXIST', value: 'after', counter: 5 },
      { counter: 3 },
    ]);
    expect(saved().history).toHaveLength(9);
    expect(saved().versions).toHaveLength(2);
    result = await run(
      `session.setSystemVariant('EXIST','rollback survives'); instance.rollback();
      if(session.getSystemVariantString('EXIST')!=='rollback survives') throw Error('read after rollback');`,
      7,
    );
    expect(result.status, result.error).toBe('completed');
    expect(saved().rows[0]).toMatchObject({ value: 'rollback survives', counter: 6 });
    expect(saved().history).toHaveLength(10);
  } finally {
    db.close();
  }
});

test('interactive RuleExecution autonomous writes do not dirty the owner and survive rollback', async () => {
  const { db, table, model } = setup('RuleVariants');
  const rules = new RuleExecution(db, model.document);
  let writes = 0;
  try {
    await rules.enableAsync(
      async () => null,
      () => {
        writes++;
      },
    );
    db.exec('BEGIN IMMEDIATE');
    rules.run(
      [
        {
          id: 'rule',
          name: 'rule',
          phase: '',
          event: 'execute',
          attributes: {},
          text: `session.setSystemVariant('LONGER_NAME','text');`,
        },
      ],
      'execute',
    );
    expect(writes).toBe(0);
    expect(db.prepare(`SELECT COUNT(*) n FROM ${table}`).get()!.n).toBe(1);
    endTransaction(db, false);
    expect(db.prepare(`SELECT COUNT(*) n FROM ${table}`).get()!.n).toBe(1);
    expect(db.prepare('SELECT COUNT(*) n FROM xtea_app_history').get()!.n).toBe(1);
    expect(db.prepare('SELECT COUNT(*) n FROM xtea_app_versions').get()!.n).toBe(1);
  } finally {
    rules.close();
    if (db.isTransaction) db.exec('ROLLBACK');
    db.close();
  }
});

test('imported VariantsTable metadata follows the same guest reads and transactional updates', async () => {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-imported-variants-')));
  const xml = `<?xml version="1.0" encoding="UTF-8"?><System Name="Foreign system" VariantsTable="ForeignControl">
    <Table ID="ForeignControl" Name="foreign settings">
      <Field ID="IDVARIANT" Name="id" Type="CHAR" Size="40" Nullable="F"/>
      <Field ID="TXNAME" Name="name" Type="CHAR" Size="40" Nullable="F"/>
      <Field ID="TXTYPE" Name="kind" Type="CHAR" Size="40" Nullable="F"/>
      <Field ID="TXVALUE" Name="value" Type="CHAR" Size="200" Nullable="F"/>
      <Key Type="PK" Fields="IDVARIANT"/>
    </Table>
    <Function ID="ForeignEditor" Name="Edit settings" Type="XF200" PrimaryTable="ForeignControl"/>
  </System>`;
  const project = store.importLegacy({
    name: 'Imported settings',
    files: [{ name: 'foreign.xeaf', base64: Buffer.from(xml).toString('base64') }],
  }).id;
  const app = store.application(project);
  const model = app.definition;
  const doc = model.documents[0]!;
  expect(doc.attributes.VariantsTable).toBe('ForeignControl');
  const launch = newFunction('ForeignLaunch', doc.tables[0]!, 'XF000');
  launch.scripts = [
    {
      id: 'guest',
      name: '',
      phase: '',
      event: 'execute',
      attributes: {},
      text: `
    session.setSystemVariant('PATH_SETTING', '<CURRENT>/archive');
    if(session.getSystemVariantString('PATH_SETTING')!=='xtea://project/archive') throw new Error('read after write');
    session.setSystemVariant('PATH_SETTING', '7');
    instance.commit();
  `,
    },
  ];
  doc.functions.push(launch);
  store.saveApplication(project, app.revision, model);
  store.applyApplication(project, app.revision + 1, doc.id);
  const db = openDatabase(join(store.root, project, 'data.sqlite3'));
  try {
    const response = await store.startExecution(project, launch.id, {
      requestId: randomUUID(),
      definitionRevision: app.revision + 1,
      parameters: {},
    });
    expect(response.status, response.error).toBe('completed');
    bindSession(db, newRuntimeSession(db, doc, app.revision + 1), doc);
    const api = sessionApi(db, doc);
    expect(api.getSystemVariantString!('PATH_SETTING')).toBe('7');
    expect(api.getSystemVariantInteger!('missing')).toBe(0);
    const physical = quote(physicalTable(db, doc.id, 'ForeignControl'));
    expect(
      db.prepare(`SELECT rtrim(TXNAME) name,rtrim(TXTYPE) type,UPDCOUNTER FROM ${physical}`).get(),
    ).toMatchObject({ name: 'PATH_SETTI', type: 'STRING', UPDCOUNTER: 1 });
    expect(db.prepare('SELECT COUNT(*) n FROM xtea_app_history').get()!.n).toBe(2);
  } finally {
    db.close();
  }
});

import { expect, test } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newDocument, newField, newTable } from '@xtea/model';
import { executionFixture } from '../../../tests/fixtures/execution';
import { ProjectStore } from './index';
import { openDatabase, transaction } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';
import { bindSession, newRuntimeSession } from './application-session';
import { evaluateLoginScript } from './application-rules';

function setup(id: string) {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-write-')));
  const project = store.create({ name: id }).id;
  const document = newDocument('runtime', id, id);
  const table = newTable(id + '_T', id);
  table.fields = [
    { ...newField('ID', 'ID'), type: 'INTEGER', size: 9, nullable: false },
    { ...newField('AMOUNT', 'Amount'), type: 'DECIMAL', size: 22, scale: 2 },
    { ...newField('NOTE', 'Note'), size: 100 },
    { ...newField('DAY', 'Day'), type: 'DATE', size: 10 },
  ];
  table.keys = [{ type: 'PK', fields: ['ID'] }];
  document.tables = [table];
  store.saveApplication(project, 0, { formatVersion: 2, documents: [document], mappings: [] });
  store.applyApplication(project, 1, document.id);
  const db = openDatabase(join(store.root, project, 'data.sqlite3'));
  const physical = quote(physicalTable(db, document.id, table.id));
  const state = newRuntimeSession(db, document, 1);
  bindSession(db, state, document);
  function run(code: string) {
    evaluateLoginScript(db, {
      ...document,
      scripts: [
        { id: 'write', name: 'write', event: 'LoginScript', phase: '', attributes: {}, text: code },
      ],
    });
    return JSON.parse(state.attributes.Result ?? 'null') as unknown;
  }
  return { db, table, physical, run };
}

test.each(['ordinary-script', 'hostile-hook'])(
  'RV-29 %s: XF000 TableOperator renders, commits and later matches typed SQL values',
  async (kind) => {
    const f = executionFixture('OperatorAtoms');
    f.table.fields.push(
      { ...newField('STAMP', 'Stamp'), type: 'VARCHAR', size: 64 },
      { ...newField('LONG_TEXT', 'Exact Long'), type: 'VARCHAR', size: 32 },
      { ...newField('FLAG', 'Flag'), type: 'BOOLEAN', size: 5 },
      { ...newField('PAYLOAD', 'Bytes'), type: 'BYTEA' },
    );
    const hooks =
      kind === 'hostile-hook'
        ? `
      const unexpected=()=>{throw Error('guest Date conversion hook called');};
      Object.defineProperty(stamp,'toJSON',{get:unexpected,enumerable:true});
      Date.prototype.getTime=Date.prototype.toISOString=Date.prototype.valueOf=unexpected;
      Date.prototype[Symbol.toPrimitive]=unexpected;
    `
        : '';
    const atoms = `
      const stamp=new Date(0);
      ${hooks}
      const seed=instance.createTableOperator('Select','${f.table.id}');
      seed.addKeyValue('ID',2);
      if(!seed.next()) throw Error('Missing byte[] source');
      const long=instance.parmMap.get('LONG_INPUT');
      if(typeof long!=='object' || String(long)!=='9007199254740993') throw Error('Missing Long box');
      const values={STAMP:stamp,COUNT:42,LONG_TEXT:long,
        FLAG:true,NOTE:null,PAYLOAD:seed.getValueOf('PAYLOAD')};
    `;
    f.root.scripts[0]!.text = `
      ${atoms}
      const op=instance.createTableOperator('Insert','${f.table.id}');
      op.setValueOf('ID',1);
      for(const key of Object.keys(values)) op.setValueOf(key,values[key]);
      instance.returnMap.put('SQL',op.getSqlText());
      if(op.execute()!==1) throw Error('Insert did not affect one row');
      instance.commit();
    `;
    f.child.scripts[0]!.text = `
      ${atoms}
      for(const key of Object.keys(values)) {
        const op=instance.createTableOperator('Select','${f.table.id}');
        op.addKeyValue(key,values[key]);
        op.addKeyValue('ID',1);
        if(key==='STAMP') instance.returnMap.put('SQL',op.getSqlText());
        instance.returnMap.put(key,op.next()?op.getValueOf('ID'):null);
      }
    `;
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-operator-atoms-')));
    const project = store.create({ name: 'TableOperator scalar writes' }).id;
    store.saveApplication(project, 0, f.definition);
    store.applyApplication(project, 1, f.document.id);
    const seedDb = openDatabase(join(store.root, project, 'data.sqlite3'));
    try {
      const physical = quote(physicalTable(seedDb, f.document.id, f.table.id));
      seedDb.prepare(`INSERT INTO ${physical} (ID, COUNT, PAYLOAD) VALUES (2, 0, X'00ff80')`).run();
    } finally {
      seedDb.close();
    }
    const start = (functionId: string) =>
      store.startExecution(
        project,
        functionId,
        {
          requestId: functionId,
          definitionRevision: 1,
          parameters: { LONG_INPUT: { $xteaLong: '9007199254740993' } },
        },
        'owner',
      );
    try {
      const written = await start(f.root.id);
      expect(written, written.logs.join('\n')).toMatchObject({
        status: 'completed',
        commits: 1,
        result: { RETURN_CODE: '00' },
      });
      expect(written.result?.SQL).toContain("'1970-01-01T00:00:00.000Z'");
      expect(written.result?.SQL).toContain("X'00ff80'");
      const db = openDatabase(join(store.root, project, 'data.sqlite3'));
      try {
        const physical = quote(physicalTable(db, f.document.id, f.table.id));
        expect(
          db
            .prepare(
              `SELECT ID,STAMP,COUNT,LONG_TEXT,FLAG,NOTE,hex(PAYLOAD) AS HEX FROM ${physical} WHERE ID=1`,
            )
            .all(),
        ).toEqual([
          {
            ID: 1,
            STAMP: '1970-01-01T00:00:00.000Z',
            COUNT: 42,
            LONG_TEXT: '9007199254740993',
            FLAG: 'true',
            NOTE: null,
            HEX: '00FF80',
          },
        ]);
      } finally {
        db.close();
      }
      const found = await start(f.child.id);
      expect(found, found.logs.join('\n')).toMatchObject({
        status: 'completed',
        commits: 0,
        result: {
          RETURN_CODE: '00',
          STAMP: '1',
          COUNT: '1',
          LONG_TEXT: '1',
          FLAG: '1',
          NOTE: '1',
          PAYLOAD: '1',
        },
      });
      expect(found.result?.SQL).toContain("'1970-01-01T00:00:00.000Z'");
    } finally {
      await store.closeExecutions();
    }
  },
);

test('RV-30 ordinary-script: invalid Date compares as text and cannot update NULL stamp rows', async () => {
  const f = executionFixture('InvalidStamp');
  f.table.fields.push({ ...newField('STAMP', 'Stamp'), type: 'VARCHAR', size: 64 });
  f.root.scripts[0]!.text = `
    const invalid=new Date('');
    function count(key,value) {
      const op=instance.createTableOperator('Select','${f.table.id}');
      op.addKeyValue(key,value);
      const sql=op.getSqlText(), direct=op.execute();
      op.setSqlText(sql);
      return {sql,direct,generated:op.execute()};
    }
    instance.returnMap.put('INVALID_EQ',count('STAMP',invalid));
    instance.returnMap.put('INVALID_NE',count('STAMP <>',invalid));
    instance.returnMap.put('NULL_EQ',count('STAMP =',null));
    instance.returnMap.put('NULL_NE',count('STAMP !=',null));
    instance.returnMap.put('VALID_EQ',count('STAMP',new Date(0)));
    const update=instance.createTableOperator('Update','${f.table.id}');
    update.setValueOf('NOTE','wrong update');
    update.addKeyValue('STAMP',invalid);
    const sql=update.getSqlText(), direct=update.execute();
    update.setSqlText(sql);
    instance.returnMap.put('UPDATE',{sql,direct,generated:update.execute()});
    instance.commit();
  `;
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-invalid-stamp-')));
  const project = store.create({ name: 'TableOperator invalid Date' }).id;
  store.saveApplication(project, 0, f.definition);
  store.applyApplication(project, 1, f.document.id);
  const db = openDatabase(join(store.root, project, 'data.sqlite3'));
  try {
    const physical = quote(physicalTable(db, f.document.id, f.table.id));
    db.prepare(
      `INSERT INTO ${physical} (ID,COUNT,STAMP,NOTE) VALUES (1,0,NULL,'null stamp'),(2,0,?,'dated')`,
    ).run('1970-01-01T00:00:00.000Z');
    const snapshot = () => ({
      rows: db.prepare(`SELECT * FROM ${physical} ORDER BY ID`).all(),
      audit: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
      versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY rowid').all(),
    });
    const before = snapshot();
    const state = await store.startExecution(
      project,
      f.root.id,
      { requestId: 'invalid-stamp', definitionRevision: 1, parameters: {} },
      'owner',
    );
    expect(state, state.logs.join('\n')).toMatchObject({ status: 'completed', commits: 1 });
    expect(snapshot()).toEqual(before);
    expect(state.result).toMatchObject({
      RETURN_CODE: '00',
      INVALID_EQ: {
        sql: expect.stringMatching(/STAMP\s*= 'Invalid Date'/),
        direct: 0,
        generated: 0,
      },
      INVALID_NE: {
        sql: expect.stringMatching(/STAMP\s*<> 'Invalid Date'/),
        direct: 1,
        generated: 1,
      },
      NULL_EQ: { sql: expect.stringContaining('STAMP IS NULL'), direct: 1, generated: 1 },
      NULL_NE: { sql: expect.stringContaining('STAMP IS NOT NULL'), direct: 1, generated: 1 },
      VALID_EQ: {
        sql: expect.stringContaining("'1970-01-01T00:00:00.000Z'"),
        direct: 1,
        generated: 1,
      },
      UPDATE: { sql: expect.stringMatching(/"STAMP"\s*= 'Invalid Date'/), direct: 0, generated: 0 },
    });
  } finally {
    db.close();
    await store.closeExecutions();
  }
});

test('write overloads, SQL strings, typed expressions, addWhere and statement savepoints', () => {
  for (const id of ['Created', 'ImportedRenamed']) {
    const { db, table, physical, run } = setup(id);
    try {
      transaction(db, () => {
        expect(
          run(
            `const op=instance.createTableOperator('Insert','${table.id}'); op.addValue('ID',1); op.setValueOf('AMOUNT','999999999999999999.12'); op.addValue('NOTE',"O'Brien"); op.addValue('DAY',''); session.setAttribute('Result',JSON.stringify(op.execute()));`,
          ),
        ).toBe(1);
        expect(
          run(
            `const op=instance.createTableOperator("INSERT INTO ${table.id} (ID, AMOUNT, NOTE) VALUES (2, 999999999999999999.13, '二'), (3, -2.00, NULL)"); session.setAttribute('Result',JSON.stringify(op.execute()));`,
          ),
        ).toBe(2);
        expect(
          run(
            `const op=instance.createTableOperator('Update','${table.id}'); op.addValue('NOTE','changed'); op.addKeyValue('ID >=',2); op.addWhere('AMOUNT > 0'); session.setAttribute('Result',JSON.stringify(op.execute()));`,
          ),
        ).toBe(1);
        expect(
          run(
            `const op=instance.createTableOperator("UPDATE ${table.id} SET AMOUNT=AMOUNT+0.01 WHERE AMOUNT > 999999999999999999.12"); session.setAttribute('Result',JSON.stringify(op.execute()));`,
          ),
        ).toBe(1);
        expect(
          run(
            `const op=instance.createTableOperator('Delete','${table.id}'); op.addKeyValue('ID',999); session.setAttribute('Result',JSON.stringify(op.execute()));`,
          ),
        ).toBe(0);
        expect(
          run(
            `const op=instance.createTableOperator('Delete','${table.id}');op.addWhere('ID BETWEEN 900 AND 999 OR ID IN (998,999)');session.setAttribute('Result',JSON.stringify(op.execute()));`,
          ),
        ).toBe(0);
        expect(
          run(
            `const op=instance.createTableOperator('Update','${table.id}');op.addKeyValue('MISSING',9);op.setSqlText("UPDATE ${table.id} SET NOTE='changed' WHERE ID=999");session.setAttribute('Result',JSON.stringify(op.execute()));`,
          ),
        ).toBe(0);
        expect(
          run(
            `const op=instance.createTableOperator('Delete','${table.id}'); op.addWhere('ID=3'); session.setAttribute('Result',JSON.stringify(op.execute()));`,
          ),
        ).toBe(1);
        expect(
          run(
            `const op=instance.createTableOperator('Insert','${table.id}');op.addValue('ID',1);op.addValue('NOTE','duplicate'); session.setAttribute('Result',JSON.stringify(op.execute()));`,
          ),
        ).toBe(-1);
        expect(
          run(
            `const op=instance.createTableOperator(${JSON.stringify(`INSERT INTO ${table.id} (ID,NOTE) VALUES (99,'partial'),(1,'duplicate')`)});session.setAttribute('Result',JSON.stringify(op.execute()));`,
          ),
        ).toBe(-1);
        expect(db.prepare('SELECT COUNT(*) AS n FROM xtea_app_history').get()!.n).toBe(5);
        expect(db.prepare('SELECT COUNT(*) AS n FROM xtea_app_versions').get()!.n).toBe(3);
        expect(
          db.prepare(`SELECT ID, AMOUNT, NOTE, DAY FROM ${physical} ORDER BY ID`).all(),
        ).toMatchObject([
          { ID: 1, AMOUNT: '999999999999999999.12', NOTE: "O'Brien", DAY: null },
          { ID: 2, AMOUNT: '999999999999999999.14', NOTE: 'changed' },
        ]);
        expect(() =>
          run(
            `const op=instance.createTableOperator('Update','${table.id}'); op.setSqlText('UPDATE ${table.id} SET NOTE=(SELECT token FROM xtea_app_versions)');op.execute();`,
          ),
        ).toThrow();
        expect(() =>
          run(
            `instance.createTableOperator('UPDATE','${table.id}').setSqlText('DELETE FROM ${table.id}'); const op=instance.createTableOperator('Update','${table.id}');op.setSqlText('DELETE FROM ${table.id}');op.execute();`,
          ),
        ).toThrow('操作種別');
      });
      expect(db.prepare(`SELECT COUNT(*) AS n FROM ${physical}`).get()!.n).toBe(2);
      const insert = db.prepare(`INSERT INTO ${physical} (ID) VALUES (?)`);
      transaction(db, () => {
        for (let n = 4; n <= 1106; n++) insert.run(n);
      });
      transaction(db, () => {
        expect(
          run(
            `const op=instance.createTableOperator('Update','${table.id}');op.addValue('NOTE','bulk');op.addWhere('ID>=4'); session.setAttribute('Result', JSON.stringify(op.execute()));`,
          ),
        ).toBe(1103);
      });
      expect(db.prepare(`SELECT COUNT(*) AS n FROM ${physical} WHERE NOTE='bulk'`).get()!.n).toBe(
        1103,
      );
      expect(() =>
        transaction(db, () => {
          expect(
            run(
              `const op=instance.createTableOperator('Delete','${table.id}');op.addWhere('ID>=4');session.setAttribute('Result',JSON.stringify(op.execute()));`,
            ),
          ).toBe(1103);
          throw new Error('abort');
        }),
      ).toThrow('abort');
      expect(db.prepare(`SELECT COUNT(*) AS n FROM ${physical}`).get()!.n).toBe(1105);
      const tuples = Array.from({ length: 1001 }, (_, index) => `(${index + 2000})`).join(',');
      transaction(db, () => {
        expect(
          run(
            `const op=instance.createTableOperator(${JSON.stringify(`INSERT INTO ${table.id} (ID) VALUES ${tuples}`)});session.setAttribute('Result',JSON.stringify(op.execute()));`,
          ),
        ).toBe(1001);
      });
      expect(db.prepare(`SELECT COUNT(*) AS n FROM ${physical}`).get()!.n).toBe(2106);
    } finally {
      db.close();
    }
  }
});

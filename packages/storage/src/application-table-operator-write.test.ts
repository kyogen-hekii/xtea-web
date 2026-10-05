import { expect, test } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newDocument, newField, newTable } from '@xtea/model';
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
            `const op=instance.createTableOperator('Insert','${table.id}');op.addValue('ID',1);op.addValue('NOTE','duplicate'); try {op.execute()}catch(e){} session.setAttribute('Result',JSON.stringify(1));`,
          ),
        ).toBe(1);
        expect(
          run(
            `const op=instance.createTableOperator(${JSON.stringify(`INSERT INTO ${table.id} (ID,NOTE) VALUES (99,'partial'),(1,'duplicate')`)});try{op.execute()}catch(e){} session.setAttribute('Result',JSON.stringify(1));`,
          ),
        ).toBe(1);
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

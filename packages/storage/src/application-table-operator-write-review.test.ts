import { expect, test, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newDocument, newField, newTable } from '@xtea/model';
import { ProjectStore } from './index';
import { openDatabase, transaction } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';
import { bindSession, newRuntimeSession } from './application-session';
import { evaluateLoginScript } from './application-rules';
import { executeTableOperator, type OperatorRequest } from './application-table-operator';

function fixture(id: string) {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-review-write-')));
  const project = store.create({ name: id }).id;
  const document = newDocument('runtime', id, id);
  const table = newTable(id + '_ROW', id);
  table.fields = [
    { ...newField('ID', 'ID'), type: 'INTEGER', size: 9, nullable: false },
    { ...newField('AMOUNT', 'Amount'), type: 'DECIMAL', size: 22, scale: 2 },
    { ...newField('NOTE', 'Note'), size: 100 },
    { ...newField('DAY', 'Day'), type: 'DATE' },
    { ...newField('SHORT', 'Short'), type: 'VARCHAR', size: 1 },
    { ...newField('FIXED', 'Fixed'), type: 'CHAR', size: 5 },
  ];
  table.keys = [{ type: 'PK', fields: ['ID'] }];
  document.tables = [table];
  store.saveApplication(project, 0, { formatVersion: 2, documents: [document], mappings: [] });
  store.applyApplication(project, 1, document.id);
  const db = openDatabase(join(store.root, project, 'data.sqlite3'));
  const physical = quote(physicalTable(db, document.id, table.id));
  bindSession(db, newRuntimeSession(db, document, 1), document);
  const run = (script: string) =>
    evaluateLoginScript(db, {
      ...document,
      scripts: [
        {
          id: 'probe',
          name: 'probe',
          event: 'LoginScript',
          phase: '',
          attributes: {},
          text: script,
        },
      ],
    });
  const write = (operation: string, sqlText?: string, values?: OperatorRequest['values']) =>
    executeTableOperator(db, document, {
      operation,
      table: table.id,
      keys: [],
      order: '',
      fields: '',
      distinct: false,
      sqlText,
      values,
      sqlConstructor: Boolean(sqlText),
    });
  return { db, document, table, physical, run, write };
}

test('DECIMAL assignment context evaluates literal and INTEGER-derived expressions exactly', () => {
  for (const prefix of ['CashNorth', 'CashSouth']) {
    const f = fixture(prefix);
    try {
      transaction(f.db, () => {
        f.db.prepare(`INSERT INTO ${f.physical} (ID, AMOUNT) VALUES (1,'0.00')`).run();
        f.run(
          `var op=instance.createTableOperator('UPDATE ${f.table.id} SET AMOUNT=999999999999999999.12 + 0.01 WHERE ID=1');if(op.execute()!==1)throw new Error('update');`,
        );
        expect(f.db.prepare(`SELECT AMOUNT FROM ${f.physical} WHERE ID=1`).get()!.AMOUNT).toBe(
          '999999999999999999.13',
        );
        f.run(
          `var op=instance.createTableOperator('Update','${f.table.id}');op.setSqlText('UPDATE ${f.table.id} SET AMOUNT=ID + 999999999999999999.12 WHERE ID=1');if(op.execute()!==1)throw new Error('integer assignment');`,
        );
        expect(f.db.prepare(`SELECT AMOUNT FROM ${f.physical} WHERE ID=1`).get()!.AMOUNT).toBe(
          '1000000000000000000.12',
        );
      });
    } finally {
      f.db.close();
    }
  }
});

test('logical qualifiers, quoted and case-insensitive SQL table identifiers, and addWhere resolve to physical table', () => {
  const f = fixture('QuotedWrite');
  try {
    transaction(f.db, () => {
      f.db.prepare(`INSERT INTO ${f.physical} (ID,AMOUNT) VALUES (1,'1.00'),(2,'2.00')`).run();
      f.run(
        `var op=instance.createTableOperator(${JSON.stringify(`UPDATE "${f.table.id}" SET AMOUNT=${f.table.id}.AMOUNT+0.01 WHERE ${f.table.id}.ID=1`)});if(op.execute()!==1)throw new Error('quoted');`,
      );
      expect(f.db.prepare(`SELECT AMOUNT FROM ${f.physical} WHERE ID=1`).get()!.AMOUNT).toBe(
        '1.01',
      );
      f.run(
        `var op=instance.createTableOperator(${JSON.stringify(`update ${f.table.id.toLowerCase()} set NOTE='lower' where ${f.table.id.toLowerCase()}.ID=2`)});if(op.execute()!==1)throw new Error('lower');`,
      );
      f.run(
        `var op=instance.createTableOperator('Update','${f.table.id}');op.addValue('NOTE','qualified');op.addWhere('${f.table.id}.ID=1');if(op.execute()!==1)throw new Error('addWhere');`,
      );
      expect(f.db.prepare(`SELECT ID,NOTE FROM ${f.physical} ORDER BY ID`).all()).toMatchObject([
        { ID: 1, NOTE: 'qualified' },
        { ID: 2, NOTE: 'lower' },
      ]);
      f.run(
        `var op=instance.createTableOperator(${JSON.stringify(`DELETE FROM "${f.table.id}" WHERE ${f.table.id}.ID=2`)});if(op.execute()!==1)throw new Error('delete');`,
      );
      expect(f.db.prepare(`SELECT COUNT(*) AS n FROM ${f.physical}`).get()!.n).toBe(1);
      for (const sql of [
        'DELETE FROM xtea_app_versions',
        `UPDATE ${f.table.id} SET UNDEFINED_FIELD=1`,
        `UPDATE ${f.table.id} SET NOTE=randomblob(10)`,
        `DELETE FROM main.${f.table.id}`,
      ])
        expect(() =>
          f.run(`var op=instance.createTableOperator(${JSON.stringify(sql)});op.execute();`),
        ).toThrow();
    });
  } finally {
    f.db.close();
  }
});

test('quoted SQL constructor retains validated table when changed with values or keys', () => {
  const f = fixture('RetainedWrite');
  try {
    transaction(f.db, () => {
      f.db.prepare(`INSERT INTO ${f.physical} (ID, NOTE) VALUES (1, 'old')`).run();
      f.run(
        `var op=instance.createTableOperator(${JSON.stringify(`UPDATE "${f.table.id}" SET NOTE='ignored'`)});op.setValueOf('NOTE','new');op.addKeyValue('ID',1);if(op.execute()!==1)throw Error('count');`,
      );
      expect(f.db.prepare(`SELECT NOTE FROM ${f.physical} WHERE ID=1`).get()!.NOTE).toBe('new');
      f.run(
        `var op=instance.createTableOperator(${JSON.stringify(`update ${f.table.id.toLowerCase()} set NOTE='ignored'`)});op.addValue('NOTE','again');op.addKeyValue('ID',1);if(op.execute()!==1)throw Error('count');`,
      );
      expect(f.db.prepare(`SELECT NOTE FROM ${f.physical} WHERE ID=1`).get()!.NOTE).toBe('again');
    });
  } finally {
    f.db.close();
  }
});

test('generated write SQL round-trips quoted values and NULL predicates', () => {
  const f = fixture('RoundtripWrite');
  try {
    transaction(f.db, () => {
      f.db.prepare(`INSERT INTO ${f.physical} (ID, NOTE) VALUES (1, NULL), (2, 'unmatched')`).run();
      f.run(
        `var op=instance.createTableOperator('Update','${f.table.id}');op.addValue('NOTE',"'O''Brien'");op.addKeyValue('NOTE',null);var sql=op.getSqlText();if(op.execute()!==1)throw Error('direct');var reset=instance.createTableOperator('Update','${f.table.id}');reset.addValue('NOTE',null);reset.addKeyValue('ID',1);reset.execute();var copy=instance.createTableOperator(sql);if(copy.execute()!==1)throw Error('roundtrip count');`,
      );
      expect(f.db.prepare(`SELECT NOTE FROM ${f.physical} WHERE ID=1`).get()!.NOTE).toBe("O'Brien");
      f.run(
        `var op=instance.createTableOperator('Insert','${f.table.id}');op.addValue('ID',3);op.addValue('NOTE',"'O''Brien'");var sql=op.getSqlText();op.execute();var change=instance.createTableOperator('Delete','${f.table.id}');change.addKeyValue('ID',3);change.execute();if(instance.createTableOperator(sql).execute()!==1)throw Error('insert roundtrip');`,
      );
      expect(f.db.prepare(`SELECT NOTE FROM ${f.physical} WHERE ID=3`).get()!.NOTE).toBe("O'Brien");
      f.run(
        `var op=instance.createTableOperator('Update','${f.table.id}');op.setValueOf('DAY','');op.addKeyValue('ID',3);var sql=op.getSqlText();op.execute();if(instance.createTableOperator(sql).execute()!==1)throw Error('date roundtrip');var del=instance.createTableOperator('Delete','${f.table.id}');del.addKeyValue('DAY','');del.addKeyValue('ID',3);var text=del.getSqlText();if(del.execute()!==1)throw Error('date key');var insert=instance.createTableOperator('Insert','${f.table.id}');insert.addValue('ID',3);insert.execute();if(instance.createTableOperator(text).execute()!==1)throw Error('date key roundtrip');`,
      );
      expect(f.db.prepare(`SELECT COUNT(*) AS n FROM ${f.physical} WHERE ID=3`).get()!.n).toBe(0);
      f.run(
        `var op=instance.createTableOperator('Update','${f.table.id}');op.setValueOf('NOTE','changed');op.addKeyValue('NOTE',"'O''Brien'");var sql=op.getSqlText();if(op.execute()!==1)throw Error('quoted key');var reset=instance.createTableOperator('Update','${f.table.id}');reset.setValueOf('NOTE',"'O''Brien'");reset.addKeyValue('ID',1);reset.execute();if(instance.createTableOperator(sql).execute()!==1)throw Error('quoted key SQL');`,
      );
      f.run(
        `var op=instance.createTableOperator('Delete','${f.table.id}');op.addKeyValue('NOTE LIKE','ch%');var sql=op.getSqlText();if(instance.createTableOperator(sql).execute()!==1)throw Error('LIKE roundtrip');`,
      );
      expect(f.db.prepare(`SELECT ID FROM ${f.physical} ORDER BY ID`).all()).toMatchObject([
        { ID: 2 },
      ]);
    });
  } finally {
    f.db.close();
  }
});

test('large multi-row expression is interrupted between rows, not after bulk RETURNING materialization', () => {
  const f = fixture('ExpandingWrite');
  try {
    transaction(f.db, () =>
      f.db.exec(
        `INSERT INTO ${f.physical} (ID, NOTE) WITH RECURSIVE n(id) AS (SELECT 1 UNION ALL SELECT id+1 FROM n WHERE id<30) SELECT id, 'a' FROM n`,
      ),
    );
    let calls = 0;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => (++calls >= 45 ? 5_001 : 0));
    try {
      transaction(f.db, () => {
        expect(() =>
          f.write('Update', `UPDATE ${f.table.id} SET NOTE=NOTE || '${'b'.repeat(900_000)}'`),
        ).toThrow('実行時間');
        expect(
          f.db.prepare(`SELECT COUNT(*) AS n FROM ${f.physical} WHERE NOTE='a'`).get()!.n,
        ).toBe(30);
        expect(f.db.prepare('SELECT COUNT(*) AS n FROM xtea_app_history').get()!.n).toBe(0);
        expect(f.db.prepare('SELECT COUNT(*) AS n FROM xtea_app_versions').get()!.n).toBe(0);
      });
    } finally {
      clock.mockRestore();
    }
  } finally {
    f.db.close();
  }
});

test('LIKE patterns bypass storage size and CHAR padding in reads and generated write SQL', () => {
  const f = fixture('LikePatterns');
  try {
    transaction(f.db, () => {
      f.db
        .prepare(
          `INSERT INTO ${f.physical} (ID,SHORT,FIXED) VALUES (1,'*','ABCDE'),(2,'x','ALPHA')`,
        )
        .run();
      f.run(
        `for(const [pattern,count] of [['*',1],['?',0],['[',0],['%',2],['_',2]]) {for(const kind of ['Select','Count']) {const op=instance.createTableOperator(kind,'${f.table.id}');op.addKeyValue('SHORT LIKE',pattern);if(op.execute()!==count)throw Error(kind+' '+pattern)}}`,
      );
      f.run(
        `var del=instance.createTableOperator('Delete','${f.table.id}');del.addKeyValue('SHORT LIKE','*');var sql=del.getSqlText();if(!sql.includes('GLOB')||del.execute()!==1)throw Error('literal star');var re=instance.createTableOperator('Insert','${f.table.id}');re.addValue('ID',1);re.addValue('SHORT','*');re.addValue('FIXED','ABCDE');re.execute();if(instance.createTableOperator(sql).execute()!==1)throw Error('escaped GLOB SQL');`,
      );
      f.run(
        `var del=instance.createTableOperator('Delete','${f.table.id}');del.addKeyValue('FIXED LIKE','A%');var sql=del.getSqlText();if(!sql.includes("GLOB 'A*'"))throw Error('padded pattern '+sql);if(del.execute()!==1)throw Error('CHAR direct');var re=instance.createTableOperator('Insert','${f.table.id}');re.addValue('ID',2);re.addValue('FIXED','ALPHA');re.execute();if(instance.createTableOperator(sql).execute()!==1)throw Error('CHAR SQL');`,
      );
      expect(f.db.prepare(`SELECT COUNT(*) AS n FROM ${f.physical}`).get()!.n).toBe(0);
    });
  } finally {
    f.db.close();
  }
});

test('write deadline aborts and rolls back a statement already producing rows', () => {
  const f = fixture('DeadlineWrite');
  try {
    transaction(f.db, () => f.db.prepare(`INSERT INTO ${f.physical} (ID) VALUES (1)`).run());
    let calls = 0;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => (++calls >= 4 ? 5_001 : 0));
    try {
      transaction(f.db, () => {
        expect(() => f.write('Update', undefined, { AMOUNT: '2.00' })).toThrow('実行時間');
        expect(f.db.prepare(`SELECT AMOUNT FROM ${f.physical}`).get()!.AMOUNT).toBeNull();
        expect(f.db.prepare('SELECT COUNT(*) AS n FROM xtea_app_history').get()!.n).toBe(0);
        expect(f.db.prepare('SELECT COUNT(*) AS n FROM xtea_app_versions').get()!.n).toBe(0);
      });
    } finally {
      clock.mockRestore();
    }
  } finally {
    f.db.close();
  }
});

test('100000-row limit is checked during preimage iteration, before changing data or metadata', () => {
  const f = fixture('ManyWrites');
  try {
    transaction(f.db, () => {
      f.db.exec(`INSERT INTO ${f.physical} (ID) WITH RECURSIVE n(id) AS (
        SELECT 1 UNION ALL SELECT id+1 FROM n WHERE id<100001
      ) SELECT id FROM n`);
    });
    transaction(f.db, () => {
      expect(() => f.write('Delete')).toThrow('リソース制限');
      expect(f.db.prepare(`SELECT COUNT(*) AS n FROM ${f.physical}`).get()!.n).toBe(100001);
      expect(f.db.prepare('SELECT COUNT(*) AS n FROM xtea_app_history').get()!.n).toBe(0);
      expect(f.db.prepare('SELECT COUNT(*) AS n FROM xtea_app_versions').get()!.n).toBe(0);
    });
  } finally {
    f.db.close();
  }
});

test('row and byte limits stream before/after images and roll back without history or revision changes', () => {
  const f = fixture('BudgetWrite');
  try {
    const insert = f.db.prepare(`INSERT INTO ${f.physical} (ID, NOTE) VALUES (?, ?)`);
    // Model size is deliberately bypassed here: imported data can contain wide existing values.
    transaction(f.db, () => {
      insert.run(1, 'a'.repeat(9_000_000));
      insert.run(2, 'b'.repeat(9_000_000));
    });
    const counts = () => [
      f.db.prepare('SELECT COUNT(*) AS n FROM xtea_app_history').get()!.n,
      f.db.prepare('SELECT COUNT(*) AS n FROM xtea_app_versions').get()!.n,
    ];
    const initial = counts();
    transaction(f.db, () => {
      expect(() => f.write('Update', undefined, { AMOUNT: '1.00' })).toThrow('リソース制限');
      expect(counts()).toEqual(initial);
      expect(f.db.prepare(`SELECT AMOUNT FROM ${f.physical} WHERE ID=1`).get()!.AMOUNT).toBeNull();
    });
    transaction(f.db, () =>
      f.db.prepare(`UPDATE ${f.physical} SET NOTE=?`).run('x'.repeat(5_000_000)),
    );
    transaction(f.db, () => {
      expect(() =>
        f.write('Update', `UPDATE ${f.table.id} SET NOTE=NOTE || NOTE WHERE ID IN (1,2)`),
      ).toThrow('リソース制限');
      expect(counts()).toEqual(initial);
      expect(f.db.prepare(`SELECT length(NOTE) AS n FROM ${f.physical} WHERE ID=1`).get()!.n).toBe(
        5_000_000,
      );
    });
  } finally {
    f.db.close();
  }
});

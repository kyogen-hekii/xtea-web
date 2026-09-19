import { test, expect } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newDocument, newField, newTable } from '@xtea/model';
import { ProjectStore } from './index';
import { openDatabase, transaction } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';
import { bindSession, newRuntimeSession } from './application-session';
import { evaluateLoginScript } from './application-rules';

function fixture(prefix = 'LEDGER') {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-operator-')));
  const id = store.create({ name: '読取API' }).id;
  const document = newDocument('runtime', prefix, '任意の台帳');
  const table = newTable(prefix + '_ROW', '記録');
  table.fields = [
    { ...newField('ID', '番号'), type: 'INTEGER', size: 8, nullable: false },
    { ...newField('CATEGORY', '区分'), type: 'CHAR', size: 5, nullable: false },
    { ...newField('AMOUNT', '金額'), type: 'DECIMAL', size: 20, scale: 2, nullable: false },
    { ...newField('DAY', '日付'), type: 'DATE', size: 10 },
    { ...newField('NOTE', '記録'), size: 100 },
    { ...newField('LIKE', '予約語と同名の項目'), size: 100 },
    { ...newField('VIRTUAL', '仮想'), virtual: true },
  ];
  table.keys = [{ type: 'PK', fields: ['ID'] }];
  document.tables = [table];
  store.saveApplication(id, 0, { formatVersion: 2, documents: [document], mappings: [] });
  store.applyApplication(id, 1, document.id);
  const db = openDatabase(join(store.root, id, 'data.sqlite3'));
  const physical = quote(physicalTable(db, document.id, table.id));
  const insert = db.prepare(
    'INSERT INTO ' + physical + ' (ID,CATEGORY,AMOUNT,DAY,NOTE) VALUES (?,?,?,?,?)',
  );
  transaction(db, () => {
    insert.run(1, 'A    ', '999999999999999999.12', '2028-02-29', 'Ab大阪');
    insert.run(2, 'A    ', '999999999999999999.13', null, 'ab大阪');
    insert.run(3, 'B    ', '-999999999999999999.13', null, 'a[*?]');
    insert.run(4, 'B    ', '-2.00', '2028-03-01', "O'Brien");
    insert.run(5, 'C    ', '0.00', null, null);
  });
  const state = newRuntimeSession(db, document, 1);
  bindSession(db, state, document);
  const run = (script: string) => {
    evaluateLoginScript(db, {
      ...document,
      scripts: [
        {
          id: 'query',
          name: '読取API検証',
          event: 'LoginScript',
          phase: '',
          attributes: {},
          text: `const op = session.createTableOperator('Select', '${table.id}'); ${script}`,
        },
      ],
    });
    return JSON.parse(state.attributes.Result ?? 'null') as unknown;
  };
  return { db, run, insert, table, physical };
}

test('TableOperator projects columns, sorts by multiple fields, preserves decimal precision and resets cursors', () => {
  for (const prefix of ['LEDGER', 'Different']) {
    const { db, run } = fixture(prefix);
    try {
      expect(
        run(`
        const before = [op.getRowCount(), op.getValueOf('ID'), op.previous()];
        op.setSelectFields('ID,AMOUNT'); op.setOrderBy('CATEGORY asc, AMOUNT DESC');
        const count = op.execute(); const ids = []; const amounts = [];
        while (op.next()) { ids.push(op.getValueOf('ID')); amounts.push(op.getValueOf('AMOUNT')); }
        op.next(); op.previous(); const last = op.getValueOf('ID');
        op.resetCursor(); const reset = op.getValueOf('ID'); op.next();
        session.setAttribute('Result', JSON.stringify({ before, count, ids, amounts, last, reset, first: op.getValueOf('ID') }));
      `),
      ).toEqual({
        before: [0, null, false],
        count: 5,
        ids: ['2', '1', '4', '3', '5'],
        amounts: [
          '999999999999999999.13',
          '999999999999999999.12',
          '-2.00',
          '-999999999999999999.13',
          '0.00',
        ],
        last: '5',
        reset: null,
        first: '2',
      });
      expect(
        run(
          `op.next(); session.setAttribute('Result', JSON.stringify(op.getValueOf('UPDCOUNTER')));`,
        ),
      ).toBe('0');
      expect(() => run(`op.setSelectFields('ID'); op.next(); op.getValueOf('AMOUNT');`)).toThrow(
        '取得結果に項目がありません',
      );
      expect(() => run(`op.setSelectFields('VIRTUAL'); op.execute();`)).toThrow(
        '物理項目がありません',
      );
    } finally {
      db.close();
    }
  }
});

test('TableOperator typed comparisons and explicit AND/OR grouping use bound values without losing large decimals', () => {
  const { db, run, table } = fixture();
  try {
    expect(
      run(`
      op.addKeyValue('(', 'AMOUNT >', '999999999999999999.12', 'OR');
      op.addKeyValue('', 'AMOUNT <', '-2.00', ')');
      op.addKeyValue('CATEGORY !=', 'C');
      op.setOrderBy('AMOUNT ASC'); const ids=[];
      while (op.next()) ids.push(op.getValueOf('ID'));
      session.setAttribute('Result', JSON.stringify(ids));
    `),
    ).toEqual(['3', '2']);
    expect(
      run(
        `op.addKeyValue('CATEGORY', "'A'"); session.setAttribute('Result', JSON.stringify(op.execute()));`,
      ),
    ).toBe(2);
    expect(
      run(
        `const count=session.createTableOperator('Count','${table.id}'); count.addKeyValue('AMOUNT >=','0'); session.setAttribute('Result',JSON.stringify(count.execute()));`,
      ),
    ).toBe(3);
    expect(
      run(
        `op.addKeyValue('NOTE', "O'Brien"); session.setAttribute('Result',JSON.stringify(op.execute()));`,
      ),
    ).toBe(1);
    expect(
      run(
        `op.addKeyValue('NOTE', "' OR 1=1 --"); session.setAttribute('Result',JSON.stringify(op.execute()));`,
      ),
    ).toBe(0);
    expect(() => run(`op.addKeyValue('OR 1=1 --','ID',1,''); op.execute();`)).toThrow(
      'AND・OR・括弧',
    );
    expect(() => run(`op.addKeyValue('(', 'ID',1,''); op.execute();`)).toThrow('完結');
    expect(() => run(`op.setOrderBy('ID; DROP TABLE any'); op.execute();`)).toThrow('物理項目');
    expect(() => run(`op.setSelectFields('COUNT(*)'); op.execute();`)).toThrow('物理項目');
    expect(() => run(`op.addWhere('ID=1');`)).toThrow('addWhere');
    expect(
      run(
        `op.addKeyValue('LIKE',null); session.setAttribute('Result',JSON.stringify(op.execute()));`,
      ),
    ).toBe(5);
  } finally {
    db.close();
  }
});

test('TableOperator distinct, nullable dates and case-sensitive LIKE preserve their declared meaning', () => {
  const { db, run, insert } = fixture();
  try {
    expect(
      run(
        `op.setDistinctFields('CATEGORY'); op.setOrderBy('CATEGORY DESC'); const values=[]; while(op.next()) values.push(op.getValueOf('CATEGORY')); session.setAttribute('Result',JSON.stringify(values));`,
      ),
    ).toEqual(['C', 'B', 'A']);
    expect(
      run(
        `op.setDistinctFields('CATEGORY'); op.setSelectFields('ID'); session.setAttribute('Result',JSON.stringify(op.execute()));`,
      ),
    ).toBe(5);
    expect(() =>
      run(`op.setDistinctFields('CATEGORY'); op.setOrderBy('ID'); op.execute();`),
    ).toThrow('DISTINCT');
    expect(
      run(
        `op.addKeyValue('DAY',''); op.setOrderBy('ID'); op.next(); session.setAttribute('Result',JSON.stringify({count:op.getRowCount(),value:op.getValueOf('DAY')}));`,
      ),
    ).toEqual({ count: 3, value: '' });
    expect(
      run(
        `op.addKeyValue('DAY !=',''); session.setAttribute('Result',JSON.stringify(op.execute()));`,
      ),
    ).toBe(2);
    expect(
      run(
        `op.addKeyValue('NOTE LIKE','Ab%'); session.setAttribute('Result',JSON.stringify(op.execute()));`,
      ),
    ).toBe(1);
    expect(
      run(
        `op.addKeyValue('NOTE LIKE','_b大阪'); session.setAttribute('Result',JSON.stringify(op.execute()));`,
      ),
    ).toBe(2);
    expect(
      run(
        `op.addKeyValue('NOTE LIKE','a[*?]'); session.setAttribute('Result',JSON.stringify(op.execute()));`,
      ),
    ).toBe(1);
    insert.run(6, 'C    ', '-0.00', null, null);
    expect(
      run(
        `op.setDistinctFields('AMOUNT'); session.setAttribute('Result',JSON.stringify(op.execute()));`,
      ),
    ).toBe(5);
  } finally {
    db.close();
  }
});

test('TableOperator refuses result truncation and still supports full Count results', () => {
  const { db, run, insert, table } = fixture();
  try {
    transaction(db, () => {
      for (let id = 6; id <= 1001; id++) insert.run(id, 'A    ', '0.00', null, null);
    });
    expect(() => run(`op.execute();`)).toThrow('1000件');
    expect(
      run(
        `op.addKeyValue('ID <=',1000); session.setAttribute('Result',JSON.stringify(op.execute()));`,
      ),
    ).toBe(1000);
    expect(
      run(
        `const count=session.createTableOperator('Count','${table.id}'); session.setAttribute('Result',JSON.stringify(count.execute()));`,
      ),
    ).toBe(1001);
    expect(() =>
      run(
        `const update=session.createTableOperator('Update','${table.id}'); update.addValue('NOTE','変更'); update.execute();`,
      ),
    ).toThrow('トランザクション');
  } finally {
    db.close();
  }
});

test('typed TableOperator writes participate in the caller transaction and preserve exact values and history', () => {
  for (const prefix of ['LEDGER', 'OtherRows']) {
    const { db, run, table, physical } = fixture(prefix);
    try {
      const update = `const w=session.createTableOperator('Update','${table.id}');
        w.addKeyValue('ID',1); w.setValueOf('AMOUNT','999999999999999999.99');
        w.setValueOf('NOTE',"O'Brien"); w.setValueOf('DAY','');
        session.setAttribute('Result',JSON.stringify(w.execute()));`;
      expect(transaction(db, () => run(update))).toBe(1);
      expect(db.prepare('SELECT AMOUNT,NOTE,DAY FROM ' + physical + ' WHERE ID=1').get()).toEqual({
        AMOUNT: '999999999999999999.99',
        NOTE: "O'Brien",
        DAY: null,
      });
      const token = db
        .prepare('SELECT token FROM xtea_app_versions WHERE record_key=?')
        .get('["1"]')!.token;
      transaction(db, () => run(update));
      expect(
        db.prepare('SELECT token FROM xtea_app_versions WHERE record_key=?').get('["1"]')!.token,
      ).not.toBe(token);
      expect(() => transaction(db, () => run(update + `throw new Error('途中で失敗');`))).toThrow(
        '途中で失敗',
      );
      expect(db.prepare('SELECT COUNT(*) n FROM xtea_app_history').get()!.n).toBe(2);
      expect(
        transaction(db, () =>
          run(`const w=session.createTableOperator('Insert','${table.id}');
        w.setValueOf('ID',6); w.setValueOf('CATEGORY','新'); w.setValueOf('AMOUNT','0.10');
        w.setValueOf('NOTE',"' OR 1=1 --"); session.setAttribute('Result',JSON.stringify(w.execute()));`),
        ),
      ).toBe(1);
      expect(
        db.prepare('SELECT CATEGORY,AMOUNT,NOTE FROM ' + physical + ' WHERE ID=6').get(),
      ).toEqual({
        CATEGORY: '新    ',
        AMOUNT: '0.10',
        NOTE: "' OR 1=1 --",
      });
      expect(
        transaction(db, () =>
          run(`const w=session.createTableOperator('Delete','${table.id}');
        w.addKeyValue('ID',6); session.setAttribute('Result',JSON.stringify(w.execute()));`),
        ),
      ).toBe(1);
      expect(
        transaction(db, () =>
          run(`const w=session.createTableOperator('Delete','${table.id}');
        w.addKeyValue('ID',6); session.setAttribute('Result',JSON.stringify(w.execute()));`),
        ),
      ).toBe(0);
      expect(db.prepare('SELECT COUNT(*) n FROM ' + physical).get()!.n).toBe(5);
    } finally {
      db.close();
    }
  }
});

test('write failures do not leave modified rows or version history even when scripts catch errors', () => {
  const { db, run, table, physical } = fixture();
  try {
    transaction(db, () =>
      run(`const w=session.createTableOperator('Update','${table.id}');
      w.addKeyValue('ID',1); w.setValueOf('ID',2);
      try { w.execute(); } catch (e) { session.setAttribute('Result',JSON.stringify('caught')); }`),
    );
    expect(db.prepare('SELECT COUNT(*) n FROM ' + physical).get()!.n).toBe(5);
    expect(db.prepare('SELECT COUNT(*) n FROM xtea_app_history').get()!.n).toBe(0);
    expect(db.prepare('SELECT COUNT(*) n FROM xtea_app_versions').get()!.n).toBe(0);
    expect(() =>
      transaction(db, () =>
        run(`const w=session.createTableOperator('Update','${table.id}');
      w.setValueOf('VIRTUAL','x'); w.execute();`),
      ),
    ).toThrow('物理項目');
    expect(() =>
      transaction(db, () =>
        run(`const w=session.createTableOperator('Update','${table.id}');
      w.setValueOf('AMOUNT','0; DROP TABLE xtea_app_versions'); w.execute();`),
      ),
    ).toThrow();
  } finally {
    db.close();
  }
});

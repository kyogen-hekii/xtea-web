import { afterEach, test, expect } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fieldOptionsFixture } from '../../../tests/fixtures/field-options';
import { newField } from '@xtea/model';
import { ProjectStore } from './index';
import { openDatabase, endTransaction, transaction } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';
import {
  fieldChoices,
  userVariantChoices,
  userVariantDescription,
  validateFieldChoices,
} from './application-field-options';
import { bindSession, newRuntimeSession } from './application-session';
import { evaluateLoginScript } from './application-rules';
import { fieldChoiceLabel } from '@xtea/model';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function setup(prefix = 'Choices') {
  const root = mkdtempSync(join(tmpdir(), 'xtea-choices-'));
  roots.push(root);
  const store = new ProjectStore(root);
  const id = store.create({ name: '候補の検証' }).id;
  const model = fieldOptionsFixture(prefix);
  store.saveApplication(id, 0, model.definition);
  store.applyApplication(id, 1, model.document.id);
  const db = openDatabase(join(root, id, 'data.sqlite3'));
  const codes = quote(physicalTable(db, model.document.id, model.variants.id));
  const rows = quote(physicalTable(db, model.document.id, model.table.id));
  const insert = db.prepare(
    'INSERT INTO ' + codes + ' (IDUSERKUBUN,KBUSERKUBUN,TXUSERKUBUN,SQLIST) VALUES (?,?,?,?)',
  );
  transaction(db, () => {
    for (const [id, value, label, order] of [
      ['STATUS', 'Z', ' 最後 ', 20],
      ['STATUS', 'A', ' 受付 ', 10],
      ['OTHER', 'A', '別区分', 1],
    ] as const)
      insert.run(id.padEnd(16), value.padEnd(8), label, order);
  });
  const values = {
    ID: 'A',
    STATE: 'A',
    CHANNEL: 'email',
    CONFIRM: '',
    AMOUNT: '999999999999999999.99',
  };
  return { ...model, store, id, db, codes, rows, values };
}

test('user-variant category and code keys preserve VARCHAR spaces and accept CHAR padding', () => {
  const { db, codes, document, variants } = setup('TypedCodes');
  try {
    db.exec(`DELETE FROM ${codes}`);
    const category = variants.fields.find((field) => field.id === 'IDUSERKUBUN')!;
    const code = variants.fields.find((field) => field.id === 'KBUSERKUBUN')!;
    category.type = code.type = 'VARCHAR';
    db.prepare(
      `INSERT INTO ${codes} (IDUSERKUBUN,KBUSERKUBUN,TXUSERKUBUN,SQLIST) VALUES (?,?,?,?)`,
    ).run('STATUS ', 'A ', 'padded', 1);
    expect(userVariantChoices(db, document, 'STATUS')).toEqual([]);
    expect(userVariantDescription(db, document, 'STATUS ', 'A')).toBe('');
    expect(userVariantDescription(db, document, 'STATUS ', 'A ')).toBe('padded');
    db.prepare(
      `INSERT INTO ${codes} (IDUSERKUBUN,KBUSERKUBUN,TXUSERKUBUN,SQLIST) VALUES (?,?,?,?)`,
    ).run('STATUS', 'A', 'exact', 2);
    expect(userVariantChoices(db, document, 'STATUS')).toEqual([{ value: 'A', label: 'exact' }]);
    expect(userVariantDescription(db, document, 'STATUS', 'A')).toBe('exact');
    db.prepare(`DELETE FROM ${codes} WHERE IDUSERKUBUN=?`).run('STATUS');
    category.type = code.type = 'CHAR';
    expect(userVariantChoices(db, document, 'STATUS')).toEqual([{ value: 'A', label: 'padded' }]);
    expect(userVariantDescription(db, document, 'STATUS', 'A')).toBe('padded');
  } finally {
    db.close();
  }
});

test('record KUBUN refuses distinct source codes with the same typed choice value', () => {
  const { db, codes, document, table } = setup('VariantScale');
  try {
    db.exec(`DELETE FROM ${codes}`);
    const insert = db.prepare(
      `INSERT INTO ${codes} (IDUSERKUBUN,KBUSERKUBUN,TXUSERKUBUN,SQLIST) VALUES (?,?,?,?)`,
    );
    insert.run('STATUS', '1.0', 'first', 1);
    insert.run('STATUS', '1.00', 'second', 2);
    const field = {
      ...table.fields.find(({ id }) => id === 'STATE')!,
      type: 'DECIMAL',
      size: 8,
      scale: 2,
    };
    expect(() => fieldChoices(db, document, field, false, true)).toThrow(
      '変換した区分コードが重複',
    );
    expect(fieldChoices(db, document, field, true)?.items).toHaveLength(2);
    expect(userVariantDescription(db, document, 'STATUS', '1.00')).toBe('second');
  } finally {
    db.close();
  }
});

test('RV-KUBUN-01 NBSP-wrapped and plain codes stay distinct candidates with per-code selected and saved values', () => {
  const { db, codes, document, table, values } = setup('NbspCodes');
  try {
    // The original reads KBUSERKUBUN/TXUSERKUBUN through XFTableOperator.getValueOf
    // followed by String.trim() (XF100:3263/4637, XF110:2929, XF200:3329, XF290:1068),
    // i.e. Java trim: an NBSP-wrapped code stays distinct from the plain code.
    // Under the old JavaScript trim both candidates collapsed to "A" and the
    // record-form dedup refused the definition outright.
    db.exec(`DELETE FROM ${codes}`);
    const state = table.fields.find((field) => field.id === 'STATE')!;
    state.type = 'VARCHAR';
    state.size = 8;
    db.prepare(
      `INSERT INTO ${codes} (IDUSERKUBUN,KBUSERKUBUN,TXUSERKUBUN,SQLIST) VALUES (?,?,?,?)`,
    ).run('STATUS', 'A', 'Alpha', 10);
    db.prepare(
      `INSERT INTO ${codes} (IDUSERKUBUN,KBUSERKUBUN,TXUSERKUBUN,SQLIST) VALUES (?,?,?,?)`,
    ).run('STATUS', ' \t\u00a0A\u00a0 ', 'Nbsp Alpha', 20);
    const choices = fieldChoices(db, document, state)!;
    expect(choices.items).toEqual([
      { value: 'A', label: 'Alpha' },
      { value: '\u00a0A\u00a0', label: 'Nbsp Alpha' },
    ]);
    // Either code is a selectable, saveable value; the screen label follows the code.
    for (const code of ['A', '\u00a0A\u00a0'] as const) {
      expect(() =>
        validateFieldChoices(db, document, table, { ...values, STATE: code }),
      ).not.toThrow();
      expect(fieldChoiceLabel(choices, code)).toBe(code === 'A' ? 'Alpha' : 'Nbsp Alpha');
    }
    expect(() => validateFieldChoices(db, document, table, { ...values, STATE: 'B' })).toThrow(
      '定義された候補から選択してください。',
    );
  } finally {
    db.close();
  }
});

test('fixed choices, code descriptions and boolean values match both original Driver versions with renamed tables', () => {
  const reference = JSON.parse(
    readFileSync(
      new URL('../../../docs/inventory/driver-field-reference.json', import.meta.url),
      'utf8',
    ),
  );
  expect(reference.binary.fieldControls.choices).toEqual(reference.pinned.fieldControls.choices);
  for (const prefix of ['Choices', 'Unrelated']) {
    const { db, document } = setup(prefix);
    try {
      for (const row of reference.binary.fieldControls.choices) {
        const field = {
          ...newField('CHOICE', '選択'),
          size: 30,
          nullable: row.nullable,
          attributes: { TypeOptions: row.options },
        };
        const choices = fieldChoices(db, document, field)!;
        expect(row.nullable ? [{ value: '', label: '' }, ...choices.items] : choices.items).toEqual(
          row.items,
        );
      }
      for (const row of reference.binary.fieldControls.booleans) {
        const field = {
          ...newField('FLAG', '真偽'),
          type: 'CHAR',
          size: 1,
          nullable: false,
          attributes: { TypeOptions: row.options },
        };
        expect(fieldChoices(db, document, field)!.items.map((item) => item.value)).toEqual([
          row.trueValue,
          row.falseValue,
        ]);
      }
      expect(userVariantDescription(db, document, 'STATUS', 'A')).toBe(
        reference.binary.fieldControls.description,
      );
      expect(userVariantDescription(db, document, 'STATUS', 'missing')).toBe(
        reference.binary.fieldControls.unknownDescription,
      );
      expect(userVariantDescription(db, document, "' OR 1=1 --", 'A')).toBe('');
    } finally {
      db.close();
    }
  }
});

test('forms save codes and exact decimals; undefined choices and post-rule invalid codes leave rows and audit unchanged', () => {
  const { store, id, db, document, table, edit, definition, rows, values } = setup();
  try {
    const options = store.applicationFieldOptions(id, edit.id);
    expect(options.header[table.id + '.STATE']!.items).toEqual([
      { value: 'A', label: '受付' },
      { value: 'Z', label: '最後' },
    ]);
    expect(options.header[table.id + '.AMOUNT']!.items[1]).toEqual({ value: '1.50', label: '1.5' });
    const row = store.writeApplicationRecord(id, edit.id, 'create', {
      definitionRevision: 1,
      values,
    })!;
    expect(row.values).toMatchObject(values);
    const count = db.prepare('SELECT COUNT(*) AS n FROM xtea_app_history').get()!.n;
    for (const change of [
      { STATE: '?' },
      { CHANNEL: 'unknown' },
      { CONFIRM: '?' },
      { AMOUNT: '1.51' },
    ])
      expect(() =>
        store.writeApplicationRecord(id, edit.id, 'update', {
          definitionRevision: 1,
          key: row.key,
          revision: row.revision,
          values: { ...values, ...change },
        }),
      ).toThrow('候補');
    expect(db.prepare('SELECT COUNT(*) AS n FROM xtea_app_history').get()!.n).toBe(count);
    edit.scripts = [
      {
        id: 'bad-code',
        name: '',
        event: 'BU',
        phase: 'AR()',
        text: table.id + "_STATE.value='?';",
        attributes: {},
      },
    ];
    store.saveApplication(id, 1, definition);
    store.applyApplication(id, 2, document.id);
    expect(() =>
      store.writeApplicationRecord(id, edit.id, 'update', {
        definitionRevision: 2,
        key: row.key,
        revision: row.revision,
        values,
      }),
    ).toThrow('候補');
    expect(db.prepare('SELECT STATE,CONFIRM,AMOUNT FROM ' + rows).all()).toEqual([
      { STATE: 'A', CONFIRM: ' ', AMOUNT: values.AMOUNT },
    ]);
    expect(db.prepare('SELECT COUNT(*) AS n FROM xtea_app_history').get()!.n).toBe(count);
  } finally {
    db.close();
  }
});

test('the native false default and explicit empty-string false code filter separately from an explicit NULL search condition', () => {
  const { db, store, id, edit, list, values } = setup();
  try {
    store.writeApplicationRecord(id, edit.id, 'create', { definitionRevision: 1, values });
    store.writeApplicationRecord(id, edit.id, 'create', {
      definitionRevision: 1,
      values: { ...values, ID: 'B', CONFIRM: 'Y', STATE: 'Z', AMOUNT: '1.5' },
    });
    expect(store.applicationList(id, list.id, {}).total).toBe(1); // native BOOLEAN default is its false code
    expect(store.applicationList(id, list.id, { filters: JSON.stringify({ 1: null }) }).total).toBe(
      2,
    );
    expect(
      store
        .applicationList(id, list.id, { filters: JSON.stringify({ 1: '' }) })
        .records.map((row) => row.key),
    ).toEqual([{ ID: 'A' }]);
    expect(
      store
        .applicationList(id, list.id, { filters: JSON.stringify({ 0: 'Z', 1: null }) })
        .records.map((row) => row.key),
    ).toEqual([{ ID: 'B' }]);
  } finally {
    db.close();
  }
});

test('Evaluator checkOnly and actual writes enforce choice contracts and expose Session descriptions', () => {
  const { db, document, table, rows, values } = setup();
  const state = newRuntimeSession(db, document, 1);
  bindSession(db, state, document);
  document.scripts = [
    {
      id: 'probe',
      name: '',
      event: 'LoginScript',
      phase: '',
      attributes: {},
      text: `
    const ev=instance.createTableEvaluator('${table.id}');
    const values=${JSON.stringify(values)};
    for (const key in values) ev.setValueOf('${table.id}_'+key,values[key]);
    ev.setValueOf('${table.id}_STATE','?');
    if (ev.insert(true)!==0 || !ev.getFieldOf('${table.id}_STATE').isError()) throw new Error('unknown code accepted');
    ev.setValueOf('${table.id}_STATE','A');
    if (ev.insert(true)!==0 || ev.getFieldOf('${table.id}_STATE').isError()) throw new Error('check rejected');
    if (ev.insert()!==1) throw new Error('insert rejected');
    session.setAttribute('Label',session.getUserVariantDescription('STATUS','A'));
  `,
    },
  ];
  try {
    db.exec('BEGIN IMMEDIATE');
    evaluateLoginScript(db, document);
    expect(state.attributes.Label).toBe('受付');
    expect(db.prepare('SELECT COUNT(*) AS n FROM ' + rows).get()!.n).toBe(1);
    endTransaction(db, false);
    expect(db.prepare('SELECT * FROM ' + rows).all()).toEqual([]);
  } finally {
    db.close();
  }
});

test('missing, ambiguous or empty code definitions fail explicitly and remain isolated by document', () => {
  const { db, document, codes, table } = setup();
  try {
    const field = table.fields[1]!;
    expect(() => fieldChoices(db, { ...document, attributes: {} }, field)).toThrow(
      'UserVariantsTable',
    );
    expect(() =>
      fieldChoices(db, document, { ...field, attributes: { TypeOptions: 'KUBUN(ABSENT)' } }),
    ).toThrow('登録');
    db.prepare(
      'INSERT INTO ' + codes + ' (IDUSERKUBUN,KBUSERKUBUN,TXUSERKUBUN,SQLIST) VALUES (?,?,?,?)',
    ).run('STATUS'.padEnd(16), ' A'.padEnd(8), '曖昧', 30);
    expect(() => fieldChoices(db, document, field)).toThrow('重複');
  } finally {
    db.close();
  }
});

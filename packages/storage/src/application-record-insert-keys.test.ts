import { expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import {
  newDetail,
  newDocument,
  newField,
  newFunction,
  newTable,
  type ExecutionReply,
  type ExecutionState,
  type ModelDocument,
  type ModelField,
  type ModelFunction,
  type ModelScript,
  type ModelTable,
  type RecordDialog,
  type ScriptParameters,
} from '@xtea/model';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { recordListCandidates } from './application-record-controls';
import { bindCredentialSqlPolicy } from './connection-sql-policy';
import { physicalTable, quoteIdentifier, quoteIdentifier as quote } from './application-store';
import { RuleExecution } from './application-rule-execution';
import { bindSession, newRuntimeSession } from './application-session';

function script(id: string, event: string, text: string, phase = ''): ModelScript {
  return { id, name: id, event, phase, attributes: {}, text };
}

function makeField(
  id: string,
  name: string,
  type: string,
  size: number,
  nullable: boolean,
  scale = 0,
): ModelField {
  return { ...newField(id, name), type, size, scale, nullable };
}

function roundTripImported(document: ModelDocument): ModelDocument {
  const xml = exportRuntimeFunctionsXml(document);
  const { bundle, sources } = importLegacyFiles({
    name: document.name,
    files: [{ name: `${document.id}.xeaf`, base64: Buffer.from(xml).toString('base64') }],
  });
  return applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
  ).documents[0]!;
}

function createHarness(name: string, imported: boolean, build: (document: ModelDocument) => void) {
  const rootPath = mkdtempSync(join(tmpdir(), 'xtea-u4-insert-keys-'));
  const store = new ProjectStore(rootPath);
  const projectId = store.create({ name }).id;
  let document = newDocument('runtime', name, name);
  build(document);
  document.menus = [{ id: 'MAIN', name: 'Main', functions: document.functions.map((f) => f.id) }];
  if (imported) document = roundTripImported(document);
  store.saveApplication(projectId, 0, { formatVersion: 2, documents: [document], mappings: [] });
  store.applyApplication(projectId, 1, document.id);
  const start = (functionId: string, parameters: ScriptParameters = {}) =>
    store.startExecution(
      projectId,
      functionId,
      { requestId: randomUUID(), definitionRevision: 1, parameters },
      'owner',
    );
  const reply = (state: Awaited<ReturnType<typeof start>>, input: Partial<ExecutionReply>) => {
    expect(state.pending, state.error).toBeDefined();
    return store.replyExecution(
      projectId,
      state.id,
      { cancel: false, values: {}, ...input, stepId: state.pending!.stepId },
      'owner',
    );
  };
  const rows = (tableId: string) => {
    const db = openDatabase(join(rootPath, projectId, 'data.sqlite3'));
    try {
      const statement = db.prepare(
        'SELECT * FROM ' + quote(physicalTable(db, document.id, tableId)) + ' ORDER BY rowid',
      );
      statement.setReadBigInts(true);
      return statement.all();
    } finally {
      db.close();
    }
  };
  const insertDatabaseRow = (
    tableId: string,
    values: Record<string, string | null | Uint8Array>,
  ) => {
    const db = openDatabase(join(rootPath, projectId, 'data.sqlite3'));
    try {
      const fields = Object.keys(values);
      db.prepare(
        'INSERT INTO ' +
          quote(physicalTable(db, document.id, tableId)) +
          ' (' +
          fields.map(quote).join(', ') +
          ') VALUES (' +
          fields.map(() => '?').join(', ') +
          ')',
      ).run(...fields.map((field) => values[field]!));
    } finally {
      db.close();
    }
  };
  const close = async () => {
    await store.closeExecutions();
    rmSync(rootPath, { recursive: true, force: true });
  };
  const seedNumber = () =>
    store.writeApplicationRecord(projectId, 'NUMS_SEED', 'create', {
      definitionRevision: 1,
      values: {
        IDNUMBER: 'SEQ_INT',
        NRCURRENT: '9',
        NRNUMDIGIT: '0',
        TXPREFIX: '',
        FGWITHCD: 'F',
      },
    });
  return { store, projectId, document, start, reply, rows, insertDatabaseRow, close, seedNumber };
}

function addScreenField(fn: ModelFunction, table: ModelTable, fieldId: string, options = '') {
  const field = table.fields.find((f) => f.id === fieldId)!;
  fn.fields.push({
    source: `${table.id}.${field.id}`,
    caption: field.name,
    options,
    visible: true,
  });
}

function addNumberTable(document: ModelDocument, tableId: string) {
  const numbers = newTable(tableId, 'Numbers');
  numbers.fields = [
    makeField('IDNUMBER', 'ID', 'CHAR', 12, false),
    makeField('NRCURRENT', 'Current', 'INTEGER', 9, false),
    makeField('NRNUMDIGIT', 'Digits', 'INTEGER', 2, false),
    makeField('TXPREFIX', 'Prefix', 'VARCHAR', 10, true),
    makeField('FGWITHCD', 'Check', 'CHAR', 1, false),
  ];
  numbers.keys = [{ id: 'PK', type: 'PK', fields: ['IDNUMBER'] }];
  document.attributes.NumberingTable = numbers.id;
  const seed = newFunction(tableId + '_SEED', numbers, 'XF200');
  document.tables.push(numbers);
  document.functions.push(seed);
  return { numbers, seed };
}

const virtual = (field: ModelField, options = ''): ModelField => ({
  ...field,
  virtual: true,
  attributes: { TypeOptions: options ? `VIRTUAL,${options}` : 'VIRTUAL' },
});

function numberedForm(doc: ModelDocument, table: ModelTable) {
  addNumberTable(doc, 'NUMS');
  const id = makeField('ID', 'ID', 'INTEGER', 9, false);
  id.attributes.TypeOptions = 'AUTO_NUMBER(SEQ_INT)';
  table.fields.unshift(id);
  table.keys = [{ id: 'PK', type: 'PK', fields: ['ID'] }];
  const form = newFunction('ADD_ROW', table, 'XF200');
  form.attributes.KeyFields = table.fields.map((field) => field.id).join(';');
  doc.tables.push(table);
  doc.functions.push(form);
  return form;
}

test.each([false, true])(
  'U7 row 8: a native FYEAR setter miss returns the selected blank item (imported=%s; XFUtility.java:6010–6036,6062–6064,6083–6102)',
  async (imported) => {
    const h = createHarness('U7FYearSetterMiss' + imported, imported, (doc) => {
      const table = newTable('YEAR_ROW', 'Year');
      const fiscal = makeField('YEAR_KEY', 'Fiscal year', 'CHAR', 4, true);
      fiscal.attributes.TypeOptions = 'FYEAR';
      table.fields = [makeField('ID', 'ID', 'INTEGER', 9, false), fiscal];
      table.keys = [{ id: 'PK', type: 'PK', fields: ['ID'] }];
      table.scripts = [
        script('bc', 'BC', `YEAR_ROW_YEAR_KEY.setValue('1000');`),
        script('ac', 'AC', `instance.returnMap.put('AC_YEAR',YEAR_ROW_YEAR_KEY.getValue());`),
      ];
      const form = newFunction('YEAR_FORM', table, 'XF200');
      form.attributes.KeyFields = 'ID;YEAR_KEY';
      doc.tables.push(table);
      doc.functions.push(form);
    });
    try {
      const done = await h.reply(await h.start('YEAR_FORM'), {
        action: 'save',
        values: { 'YEAR_ROW.ID': '1', 'YEAR_ROW.YEAR_KEY': String(new Date().getFullYear()) },
      });
      expect(done.status, done.error ?? done.pending?.dialog.message).toBe('completed');
      expect(done.result).toMatchObject({ YEAR_KEY: '', AC_YEAR: '' });
    } finally {
      await h.close();
    }
  },
);

test.each([
  { imported: false, api: 'instance' as const },
  { imported: true, api: 'instance' as const },
  { imported: false, api: 'session' as const },
  { imported: true, api: 'session' as const },
])(
  'XF200 ADD and COPY publish numeric INTEGER keys (positive, zero, negative) to AC, $api caller and HTTP result (imported=$imported)',
  async ({ imported, api }) => {
    const h = createHarness('U4IntKeys', imported, (doc) => {
      const table = newTable('ITEMS', 'Items');
      table.fields = [
        makeField('ID', 'ID', 'INTEGER', 9, false),
        makeField('LABEL', 'Label', 'VARCHAR', 40, false),
      ];
      table.keys = [{ id: 'PK', type: 'PK', fields: ['ID'] }];
      table.scripts = [
        script(
          'ac-check',
          'AC',
          `
          var raw = instance.returnMap.get('ID');
          instance.returnMap.put('AC_TYPE', typeof raw);
          instance.returnMap.put('AC_IS_NEG_ZERO', Object.is(raw, -0));
          instance.returnMap.put('AC_STRICT_EQ', raw === Number(ITEMS_ID.value));
          `,
        ),
      ];
      const form = newFunction('ITEMS_FORM', table, 'XF200');
      form.fields = [];
      addScreenField(form, table, 'ID');
      addScreenField(form, table, 'LABEL');
      const caller = newFunction('ITEMS_CALLER', table, 'XF000');
      caller.table = '';
      caller.fields = [];
      caller.columns = [];
      caller.filters = [];
      caller.scripts = [
        script(
          'run',
          'execute',
          `
          ${
            api === 'instance'
              ? `instance.callFunction('ITEMS_FORM');`
              : `instance.returnMap = session.executeFunction('ITEMS_FORM', instance.parmMap);`
          }
          var id = instance.returnMap.get('ID');
          instance.returnMap.put('CALLER_TYPE', typeof id);
          instance.returnMap.put('CALLER_IS_NEG_ZERO', Object.is(id, -0));
          instance.returnMap.put('CALLER_PLUS_ONE', id + 1);
          `,
        ),
      ];
      doc.tables.push(table);
      doc.functions.push(form, caller);
    });
    try {
      for (const [input, expected] of [
        ['2', 2],
        ['0', 0],
        ['-5', -5],
      ] as const) {
        let state = await h.start('ITEMS_CALLER', {});
        expect((state.pending!.dialog as RecordDialog).mode).toBe('ADD');
        state = await h.reply(state, {
          action: 'save',
          values: { 'ITEMS.ID': input, 'ITEMS.LABEL': 'add-' + input },
        });
        expect(state.status, state.error).toBe('completed');
        expect(state.result).toMatchObject({
          RETURN_CODE: '10',
          ID: expected,
          AC_TYPE: 'number',
          AC_IS_NEG_ZERO: false,
          AC_STRICT_EQ: true,
          CALLER_TYPE: 'number',
          CALLER_IS_NEG_ZERO: false,
          CALLER_PLUS_ONE: expected + 1,
        });
        expect(typeof state.result!.ID).toBe('number');
        expect(Object.is(state.result!.ID, expected)).toBe(true);
      }

      // COPY mode from existing row ID=2 -> insert ID=10
      let copyState = await h.start('ITEMS_CALLER', { ID: 2 });
      expect((copyState.pending!.dialog as RecordDialog).mode).toBe('DISPLAY');
      copyState = await h.reply(copyState, { action: 'copy' });
      expect((copyState.pending!.dialog as RecordDialog).mode).toBe('COPY');
      copyState = await h.reply(copyState, {
        action: 'save',
        values: { 'ITEMS.ID': '10', 'ITEMS.LABEL': 'copied-10' },
      });
      expect(copyState.status, copyState.error).toBe('completed');
      expect(copyState.result).toMatchObject({
        RETURN_CODE: '10',
        ID: 10,
        AC_TYPE: 'number',
        AC_STRICT_EQ: true,
        CALLER_TYPE: 'number',
        CALLER_PLUS_ONE: 11,
      });
      expect(typeof copyState.result!.ID).toBe('number');
    } finally {
      await h.close();
    }
  },
);

test.each([
  { imported: false, api: 'instance' as const },
  { imported: true, api: 'instance' as const },
  { imported: false, api: 'session' as const },
  { imported: true, api: 'session' as const },
])(
  'XF200 INSERT normalizes integer -0 to +0 while preserving DOUBLE and DECIMAL -0 in AC and $api caller (imported=$imported)',
  async ({ imported, api }) => {
    const h = createHarness('U4NegZero', imported, (doc) => {
      const table = newTable('NZ', 'NegZero');
      const idField = makeField('ID', 'ID', 'INTEGER', 9, false);
      idField.attributes.TypeOptions = 'ACCEPT_MINUS';
      const dblField = makeField('DBL', 'Dbl', 'DOUBLE', 15, true, 2);
      dblField.attributes.TypeOptions = 'ACCEPT_MINUS';
      const decField = makeField('DEC', 'Dec', 'DECIMAL', 8, true, 2);
      decField.attributes.TypeOptions = 'ACCEPT_MINUS';
      table.fields = [
        idField,
        dblField,
        decField,
        makeField('LABEL', 'Label', 'VARCHAR', 20, false),
      ];
      table.keys = [{ id: 'PK', type: 'PK', fields: ['ID'] }];
      table.scripts = [
        script(
          'bc',
          'BC',
          `
          NZ_ID.value = -0;
          `,
        ),
        script(
          'ac',
          'AC',
          `
          var id = instance.returnMap.get('ID');
          var dbl = instance.returnMap.get('DBL');
          var dec = instance.returnMap.get('DEC');
          instance.returnMap.put('AC_ID_POS_ZERO', Object.is(id, 0));
          instance.returnMap.put('AC_ID_NEG_ZERO', Object.is(id, -0));
          instance.returnMap.put('AC_DBL_NEG_ZERO', Object.is(dbl, -0));
          instance.returnMap.put('AC_DBL_INV_NEG_INF', 1 / dbl === -Infinity);
          instance.returnMap.put('AC_DBL_MATCH_FIELD', Object.is(dbl, NZ_DBL.value));
          instance.returnMap.put('AC_DEC_NEG_ZERO', Object.is(dec, -0));
          instance.returnMap.put('AC_DEC_INV_NEG_INF', 1 / dec === -Infinity);
          instance.returnMap.put('AC_DEC_MATCH_FIELD', Object.is(dec, NZ_DEC.value));
          `,
        ),
      ];
      const form = newFunction('NZ_FORM', table, 'XF200');
      form.attributes.KeyFields = 'ID;DBL;DEC';
      form.fields = [];
      addScreenField(form, table, 'ID');
      addScreenField(form, table, 'DBL');
      addScreenField(form, table, 'DEC');
      addScreenField(form, table, 'LABEL');
      const caller = newFunction('NZ_CALLER', table, 'XF000');
      caller.table = '';
      caller.fields = [];
      caller.columns = [];
      caller.filters = [];
      caller.scripts = [
        script(
          'run',
          'execute',
          `
          ${
            api === 'instance'
              ? `instance.callFunction('NZ_FORM');`
              : `instance.returnMap = session.executeFunction('NZ_FORM', instance.parmMap);`
          }
          var id = instance.returnMap.get('ID');
          var dbl = instance.returnMap.get('DBL');
          var dec = instance.returnMap.get('DEC');
          instance.returnMap.put('CALLER_ID_POS_ZERO', Object.is(id, 0));
          instance.returnMap.put('CALLER_ID_NEG_ZERO', Object.is(id, -0));
          instance.returnMap.put('CALLER_DBL_NEG_ZERO', Object.is(dbl, -0));
          instance.returnMap.put('CALLER_DBL_INV_NEG_INF', 1 / dbl === -Infinity);
          instance.returnMap.put('CALLER_DEC_NEG_ZERO', Object.is(dec, -0));
          instance.returnMap.put('CALLER_DEC_INV_NEG_INF', 1 / dec === -Infinity);
          `,
        ),
      ];
      doc.tables.push(table);
      doc.functions.push(form, caller);
    });
    try {
      let state = await h.start('NZ_CALLER', {});
      state = await h.reply(state, {
        action: 'save',
        values: { 'NZ.ID': '0', 'NZ.DBL': '-0.0', 'NZ.DEC': '-0.0', 'NZ.LABEL': 'neg-zero' },
      });
      expect(state.status, state.error).toBe('completed');
      expect(state.result).toMatchObject({
        RETURN_CODE: '10',
        ID: 0,
        AC_ID_POS_ZERO: true,
        AC_ID_NEG_ZERO: false,
        AC_DBL_NEG_ZERO: true,
        AC_DBL_INV_NEG_INF: true,
        AC_DBL_MATCH_FIELD: true,
        AC_DEC_NEG_ZERO: true,
        AC_DEC_INV_NEG_INF: true,
        AC_DEC_MATCH_FIELD: true,
        CALLER_ID_POS_ZERO: true,
        CALLER_ID_NEG_ZERO: false,
        CALLER_DBL_NEG_ZERO: true,
        CALLER_DBL_INV_NEG_INF: true,
        CALLER_DEC_NEG_ZERO: true,
        CALLER_DEC_INV_NEG_INF: true,
      });
      // ExecutionState is public JSON, after the caller consumed the live values.
      expect(state.result!.ID).toBe(0);
      expect(state.result!.DBL).toBe(0);
      expect(state.result!.DEC).toBe(0);
    } finally {
      await h.close();
    }
  },
);

test.each([false, true])(
  'XF200 INSERT with AUTO_NUMBER INTEGER PK returns generated keys as JS numbers (imported=%s)',
  async (imported) => {
    const h = createHarness('U4AutoNum', imported, (doc) => {
      addNumberTable(doc, 'NUMS');
      const table = newTable('AUTO_ITEMS', 'AutoItems');
      const idField = makeField('ID', 'ID', 'INTEGER', 9, false);
      idField.attributes.TypeOptions = 'AUTO_NUMBER(SEQ_INT)';
      table.fields = [idField, makeField('LABEL', 'Label', 'VARCHAR', 40, false)];
      table.keys = [{ id: 'PK', type: 'PK', fields: ['ID'] }];
      table.scripts = [
        script(
          'ac',
          'AC',
          `
          var id = instance.returnMap.get('ID');
          instance.returnMap.put('AC_TYPE', typeof id);
          instance.returnMap.put('AC_VALUE', id);
          `,
        ),
      ];
      const form = newFunction('AUTO_FORM', table, 'XF200');
      form.fields = [];
      addScreenField(form, table, 'ID');
      addScreenField(form, table, 'LABEL');
      doc.tables.push(table);
      doc.functions.push(form);
    });
    try {
      h.seedNumber();
      let state = await h.start('AUTO_FORM', {});
      state = await h.reply(state, {
        action: 'save',
        values: { 'AUTO_ITEMS.LABEL': 'auto-row-1' },
      });
      expect(state.status, state.error).toBe('completed');
      expect(state.result).toMatchObject({
        RETURN_CODE: '10',
        ID: 9,
        AC_TYPE: 'number',
        AC_VALUE: 9,
      });
      expect(typeof state.result!.ID).toBe('number');

      state = await h.start('AUTO_FORM', {});
      state = await h.reply(state, {
        action: 'save',
        values: { 'AUTO_ITEMS.LABEL': 'auto-row-2' },
      });
      expect(state.status, state.error).toBe('completed');
      expect(state.result).toMatchObject({
        RETURN_CODE: '10',
        ID: 10,
        AC_TYPE: 'number',
        AC_VALUE: 10,
      });
      expect(typeof state.result!.ID).toBe('number');
    } finally {
      await h.close();
    }
  },
);

test.each([false, true])(
  'XF200 INSERT composite key preserves numeric, exact BIGINT $xteaLong, CHAR unpadding, DECIMAL/DOUBLE, VARCHAR and DATE types (imported=%s)',
  async (imported) => {
    const h = createHarness('U4Composite', imported, (doc) => {
      const table = newTable('COMP', 'Composite');
      table.fields = [
        makeField('K_INT', 'Int', 'INTEGER', 9, false),
        makeField('K_SMALL', 'Small', 'SMALLINT', 5, false),
        makeField('K_BIG_SAFE', 'BigSafe', 'BIGINT', 19, false),
        makeField('K_BIG_EXACT', 'BigExact', 'BIGINT', 19, false),
        makeField('K_DEC', 'Decimal', 'DECIMAL', 10, false, 2),
        makeField('K_DBL', 'Double', 'DOUBLE', 15, false, 2),
        makeField('K_CHAR', 'Char', 'CHAR', 6, false),
        makeField('K_VAR', 'Var', 'VARCHAR', 20, false),
        makeField('K_DATE', 'Date', 'DATE', 10, false),
        makeField('LABEL', 'Label', 'VARCHAR', 30, false),
      ];
      table.keys = [
        {
          id: 'PK',
          type: 'PK',
          fields: [
            'K_INT',
            'K_SMALL',
            'K_BIG_SAFE',
            'K_BIG_EXACT',
            'K_DEC',
            'K_DBL',
            'K_CHAR',
            'K_VAR',
            'K_DATE',
          ],
        },
      ];
      table.scripts = [
        script(
          'ac',
          'AC',
          `
          var r = instance.returnMap;
          r.put('AC_INT_OK', typeof r.get('K_INT') === 'number' && r.get('K_INT') === 42);
          r.put('AC_SMALL_OK', typeof r.get('K_SMALL') === 'number' && r.get('K_SMALL') === -12);
          r.put('AC_BIG_SAFE_OK', typeof r.get('K_BIG_SAFE') === 'number' && r.get('K_BIG_SAFE') === 9007199254740991);
          r.put('AC_BIG_EXACT_STR', String(r.get('K_BIG_EXACT')));
          r.put('AC_BIG_EXACT_JSON', JSON.stringify(r.get('K_BIG_EXACT')));
          r.put('AC_DEC_OK', typeof r.get('K_DEC') === 'number' && r.get('K_DEC') === 12.5);
          r.put('AC_DBL_OK', typeof r.get('K_DBL') === 'number' && r.get('K_DBL') === 1.25);
          r.put('AC_CHAR_OK', r.get('K_CHAR') === 'AB');
          r.put('AC_VAR_OK', r.get('K_VAR') === 'v1');
          r.put('AC_DATE_OK', r.get('K_DATE') === '2026-11-24');
          `,
        ),
      ];
      const form = newFunction('COMP_FORM', table, 'XF200');
      form.fields = [];
      for (const field of table.fields) addScreenField(form, table, field.id);
      const caller = newFunction('COMP_CALLER', table, 'XF000');
      caller.table = '';
      caller.fields = [];
      caller.columns = [];
      caller.filters = [];
      caller.scripts = [
        script(
          'run',
          'execute',
          `
          instance.callFunction('COMP_FORM');
          var r = instance.returnMap;
          r.put('CALLER_BIG_EXACT_JSON', JSON.stringify(r.get('K_BIG_EXACT')));
          r.put('CALLER_INT_TYPE', typeof r.get('K_INT'));
          r.put('CALLER_DEC_TYPE', typeof r.get('K_DEC'));
          `,
        ),
      ];
      doc.tables.push(table);
      doc.functions.push(form, caller);
    });
    try {
      let state = await h.start('COMP_CALLER', {});
      state = await h.reply(state, {
        action: 'save',
        values: {
          'COMP.K_INT': '42',
          'COMP.K_SMALL': '-12',
          'COMP.K_BIG_SAFE': '9007199254740991',
          'COMP.K_BIG_EXACT': '9007199254740993',
          'COMP.K_DEC': '12.50',
          'COMP.K_DBL': '1.25',
          'COMP.K_CHAR': 'AB',
          'COMP.K_VAR': 'v1',
          'COMP.K_DATE': '2026-11-24',
          'COMP.LABEL': 'composite',
        },
      });
      expect(state.status, state.error).toBe('completed');
      expect(state.result).toMatchObject({
        RETURN_CODE: '10',
        K_INT: 42,
        K_SMALL: -12,
        K_BIG_SAFE: 9007199254740991,
        K_BIG_EXACT: { $xteaLong: '9007199254740993' },
        K_DEC: 12.5,
        K_DBL: 1.25,
        K_CHAR: 'AB',
        K_VAR: 'v1',
        K_DATE: '2026-11-24',
        AC_INT_OK: true,
        AC_SMALL_OK: true,
        AC_BIG_SAFE_OK: true,
        AC_BIG_EXACT_STR: '9007199254740993',
        AC_BIG_EXACT_JSON: '9007199254740993',
        AC_DEC_OK: true,
        AC_DBL_OK: true,
        AC_CHAR_OK: true,
        AC_VAR_OK: true,
        AC_DATE_OK: true,
        CALLER_BIG_EXACT_JSON: '9007199254740993',
        CALLER_INT_TYPE: 'number',
        CALLER_DEC_TYPE: 'number',
      });
      expect(h.rows('COMP')[0]!.K_BIG_EXACT).toBe(9007199254740993n);
    } finally {
      await h.close();
    }
  },
);

test.each([false, true])(
  'XF200 INSERT publishes empty numeric/text components and genuine invalid internal values (imported=%s)',
  async (imported) => {
    const h = createHarness('U4EmptyKeys', imported, (doc) => {
      const table = newTable('ITEM', 'Item');
      table.fields = [
        makeField('OPT_INT', 'Integer', 'INTEGER', 9, true),
        makeField('OPT_DEC', 'Decimal', 'DECIMAL', 8, true, 2),
        makeField('OPT_TXT', 'Text', 'VARCHAR', 20, true),
        virtual(makeField('MARK', 'Marker', 'INTEGER', 9, true)),
        virtual(makeField('BAD', 'Invalid Double', 'DOUBLE', 15, true, 2), 'BOOLEAN(bad;1)'),
        virtual(
          makeField('OVER', 'Overflow Long', 'BIGINT', 19, true),
          'BOOLEAN(9223372036854775808;1)',
        ),
        virtual(makeField('WIDE', 'Wide digit', 'BIGINT', 19, true), 'BOOLEAN(１;０)'),
      ];
      numberedForm(doc, table);
      // The numbered physical PK bypasses the native PK duplicate query. None
      // of these virtual KeyFields are sent to Derby's INSERT or required checks.
      table.scripts = [script('marker', 'BC', `ITEM_MARK.setValue('*AUTO');`)];
    });
    try {
      h.seedNumber();
      const done = await h.reply(await h.start('ADD_ROW'), {
        action: 'save',
        values: { 'ITEM.BAD': 'bad', 'ITEM.OVER': '9223372036854775808', 'ITEM.WIDE': '１' },
      });
      expect(done.status, done.error ?? done.pending?.dialog.message).toBe('completed');
      // Ordinary blanks are already zero internally. The actual invalid marker,
      // checkbox code and out-of-range Long instead exercise getValue's catch.
      expect(done.result).toEqual({
        RETURN_CODE: '10',
        ID: 9,
        OPT_INT: 0,
        OPT_DEC: 0,
        OPT_TXT: '',
        MARK: 0,
        BAD: 0,
        OVER: 0,
        WIDE: 1,
      });
      // Persistence is a separate, pre-existing Web behavior, not a native match.
      expect(h.rows('ITEM')).toMatchObject([
        { ID: 9n, OPT_INT: null, OPT_DEC: null, OPT_TXT: null },
      ]);
    } finally {
      await h.close();
    }
  },
);

test.each([false, true])(
  'XF200 BC numbers go through scale-0 and scale-2 DECIMAL components before AC (imported=%s)',
  async (imported) => {
    const h = createHarness('U4DecimalScale', imported, (doc) => {
      const table = newTable('RATES', 'Rates');
      table.fields = [
        virtual(makeField('WHOLE', 'Whole', 'DECIMAL', 8, true, 0)),
        virtual(makeField('CENTS', 'Cents', 'DECIMAL', 8, true, 2)),
        makeField('RATE', 'Rate', 'DOUBLE', 15, true, 2),
      ];
      numberedForm(doc, table);
      table.scripts = [
        script(
          'values',
          'BC',
          `RATES_WHOLE.setValue(2.5); RATES_CENTS.setValue(1.125); RATES_RATE.setValue(1.2345);`,
        ),
        script(
          'check',
          'AC',
          `
          var map=instance.returnMap;
          if (map.get('WHOLE') !== 2 || map.get('CENTS') !== 1.12 || map.get('RATE') !== 1.23)
            throw Error('wrong numbers before AC');
          map.put('AC_OK', true);
        `,
        ),
      ];
    });
    try {
      h.seedNumber();
      const done = await h.reply(await h.start('ADD_ROW'), { action: 'save' });
      expect(done.status, done.error ?? done.pending?.dialog.message).toBe('completed');
      // Both decimal ties are exact binary fractions: DecimalFormat HALF_EVEN
      // gives 2 and 1.12, independently of the Web's editable-field getter.
      expect(done.result).toEqual({
        RETURN_CODE: '10',
        ID: 9,
        WHOLE: 2,
        CENTS: 1.12,
        RATE: 1.23,
        AC_OK: true,
      });
      expect(h.rows('RATES')).toMatchObject([{ ID: 9n, RATE: 1.2345 }]);
    } finally {
      await h.close();
    }
  },
);

test.each([false, true])(
  'XF200 Web transfer: REAL, NUMERIC, text Long.MIN/MAX exact $xteaLong and DECIMAL(31,2) exact storage (imported=%s)',
  async (imported) => {
    const h = createHarness('U4NumBounds', imported, (doc) => {
      const table = newTable('NBOUNDS', 'NumericBounds');
      const minField = makeField('K_MIN', 'MinLong', 'BIGINT', 19, false);
      minField.attributes.TypeOptions = 'ACCEPT_MINUS';
      const maxField = makeField('K_MAX', 'MaxLong', 'BIGINT', 19, false);
      const realField = makeField('K_REAL', 'Real', 'REAL', 15, false, 2);
      const numField = makeField('K_NUM', 'Numeric', 'NUMERIC', 10, false, 2);
      const hiDec = makeField('K_HIDEC', 'HighDec', 'DECIMAL', 31, false, 2);
      table.fields = [
        minField,
        maxField,
        realField,
        numField,
        hiDec,
        makeField('LABEL', 'Label', 'VARCHAR', 20, false),
      ];
      table.keys = [{ id: 'PK', type: 'PK', fields: ['K_MIN', 'K_MAX'] }];
      table.scripts = [
        script(
          'ac',
          'AC',
          `
          var r = instance.returnMap;
          r.put('AC_MIN_STR', String(r.get('K_MIN')));
          r.put('AC_MIN_JSON', JSON.stringify(r.get('K_MIN')));
          r.put('AC_MAX_STR', String(r.get('K_MAX')));
          r.put('AC_MAX_JSON', JSON.stringify(r.get('K_MAX')));
          r.put('AC_REAL_OK', typeof r.get('K_REAL') === 'number' && r.get('K_REAL') === 1.5);
          r.put('AC_NUM_OK', typeof r.get('K_NUM') === 'number' && r.get('K_NUM') === 3.25);
          r.put('AC_HIDEC_MATCH_GETTER', typeof r.get('K_HIDEC') === 'number' && r.get('K_HIDEC') === NBOUNDS_K_HIDEC.getValue());
          `,
        ),
      ];
      const form = newFunction('NBOUNDS_FORM', table, 'XF200');
      form.attributes.KeyFields = 'K_MIN;K_MAX;K_REAL;K_NUM;K_HIDEC';
      form.fields = [];
      for (const field of table.fields) addScreenField(form, table, field.id);
      const caller = newFunction('NBOUNDS_CALLER', table, 'XF000');
      caller.table = '';
      caller.fields = [];
      caller.columns = [];
      caller.filters = [];
      caller.scripts = [
        script(
          'run',
          'execute',
          `
          instance.callFunction('NBOUNDS_FORM');
          var r = instance.returnMap;
          r.put('CALLER_MIN_JSON', JSON.stringify(r.get('K_MIN')));
          r.put('CALLER_MAX_JSON', JSON.stringify(r.get('K_MAX')));
          `,
        ),
      ];
      doc.tables.push(table);
      doc.functions.push(form, caller);
    });
    try {
      let state = await h.start('NBOUNDS_CALLER', {});
      state = await h.reply(state, {
        action: 'save',
        values: {
          'NBOUNDS.K_MIN': '-9223372036854775808',
          'NBOUNDS.K_MAX': '9223372036854775807',
          'NBOUNDS.K_REAL': '1.5',
          'NBOUNDS.K_NUM': '3.25',
          'NBOUNDS.K_HIDEC': '999999999999999999.99',
          'NBOUNDS.LABEL': 'bounds',
        },
      });
      expect(state.status, state.error).toBe('completed');
      expect(state.result).toMatchObject({
        RETURN_CODE: '10',
        K_MIN: { $xteaLong: '-9223372036854775808' },
        K_MAX: { $xteaLong: '9223372036854775807' },
        K_REAL: 1.5,
        K_NUM: 3.25,
        K_HIDEC: 1e18,
        AC_MIN_STR: '-9223372036854775808',
        AC_MIN_JSON: '-9223372036854775808',
        AC_MAX_STR: '9223372036854775807',
        AC_MAX_JSON: '9223372036854775807',
        AC_REAL_OK: true,
        AC_NUM_OK: true,
        AC_HIDEC_MATCH_GETTER: true,
        CALLER_MIN_JSON: '-9223372036854775808',
        CALLER_MAX_JSON: '9223372036854775807',
      });
      expect(h.rows('NBOUNDS')[0]).toMatchObject({
        K_MIN: -9223372036854775808n,
        K_MAX: 9223372036854775807n,
        K_HIDEC: '999999999999999999.99',
      });
    } finally {
      await h.close();
    }
  },
);

test.each([false, true])(
  'XF200 INSERT publishes an own __proto__ key and its signed-zero root to AC and the caller (imported=%s)',
  async (imported) => {
    const h = createHarness('U4OwnKey', imported, (doc) => {
      const table = newTable('KEYS', 'Keys');
      table.fields = [
        makeField('ID', 'ID', 'INTEGER', 9, false),
        makeField('__proto__', 'Rate', 'DOUBLE', 15, true, 2),
      ];
      table.fields[1]!.attributes.TypeOptions = 'ACCEPT_MINUS';
      table.keys = [{ id: 'PK', type: 'PK', fields: ['ID'] }];
      const verify = `
        var r=instance.returnMap;
        if (!r.containsKey('__proto__') || !Object.is(r.get('__proto__'), -0))
          throw Error('missing own key or sign');
      `;
      table.scripts = [script('check', 'AC', verify + `r.put('AC_OK', true);`)];
      const form = newFunction('KEY_FORM', table, 'XF200');
      form.attributes.KeyFields = '__proto__';
      const caller = newFunction('KEY_CALLER', table, 'XF000');
      caller.table = '';
      caller.scripts = [
        script(
          'call',
          'execute',
          `instance.callFunction('KEY_FORM');` + verify + `r.put('CALLER_OK', true);`,
        ),
      ];
      doc.tables.push(table);
      doc.functions.push(form, caller);
    });
    try {
      const done = await h.reply(await h.start('KEY_CALLER'), {
        action: 'save',
        values: { 'KEYS.ID': '1', 'KEYS.__proto__': '-0.0' },
      });
      expect(done.status, done.error ?? done.pending?.dialog.message).toBe('completed');
      expect(done.result).toEqual({
        RETURN_CODE: '10',
        ['__proto__']: 0,
        AC_OK: true,
        CALLER_OK: true,
      });
      expect(Object.hasOwn(done.result!, '__proto__')).toBe(true);
    } finally {
      await h.close();
    }
  },
);

test.each(['Infinity', 'NaN', '-Infinity'] as const)(
  'XF200 publishes selected Double code %s as a number in AC and the script caller, not JSON',
  async (code) => {
    const h = createHarness('U4Nonfinite', false, (doc) => {
      const table = newTable('FLAGS', 'Flags');
      table.fields = [
        virtual(makeField('FLAG', 'Flag', 'DOUBLE', 15, true, 2), `BOOLEAN(${code};1)`),
      ];
      const form = numberedForm(doc, table);
      const verify = `
        var r=instance.returnMap, value=r.get('FLAG');
        if (typeof value !== 'number' || !Object.is(value, ${code})) throw Error('not ${code}');
      `;
      table.scripts = [script('check', 'AC', verify + `r.put('AC_OK', true);`)];
      const caller = newFunction('FLAG_CALLER', table, 'XF000');
      caller.table = '';
      caller.scripts = [
        script(
          'call',
          'execute',
          `
        instance.returnMap = session.executeFunction('${form.id}', instance.parmMap);
        ${verify} r.put('CALLER_OK', true);
      `,
        ),
      ];
      doc.functions.push(caller);
    });
    try {
      h.seedNumber();
      const done = await h.reply(await h.start('FLAG_CALLER'), {
        action: 'save',
        values: { 'FLAGS.FLAG': code },
      });
      expect(done.status, done.error ?? done.pending?.dialog.message).toBe('completed');
      expect(done.result).toEqual({
        RETURN_CODE: '10',
        ID: 9,
        FLAG: null,
        AC_OK: true,
        CALLER_OK: true,
      });
      expect(h.rows('FLAGS')).toHaveLength(1);
    } finally {
      await h.close();
    }
  },
);

test.each(['XF100', 'XF110', 'XF300'] as const)(
  '%s filter PROMPT_CALL exchanges the real XF200 10 with Long/Double text and sign intact',
  async (type) => {
    const h = createHarness('U4Filter' + type, false, (doc) => {
      const table = newTable('CHILD', 'Child');
      table.fields = [
        makeField('NEGZERO', 'Signed zero', 'DOUBLE', 15, true, 2),
        virtual(makeField('NAN', 'Not a number', 'DOUBLE', 15, true, 2), 'BOOLEAN(1;NaN)'),
        virtual(makeField('INF', 'Infinity', 'DOUBLE', 15, true, 2), 'BOOLEAN(Infinity;1)'),
      ];
      table.fields[0]!.attributes.TypeOptions = 'ACCEPT_MINUS';
      const form = numberedForm(doc, table);
      const lookup = newTable('LOOKUP', 'Lookup');
      lookup.fields = ['KEY', 'SIGNED', 'INVALID', 'LIMITED'].map((id) =>
        makeField(id, id, 'VARCHAR', 20, id !== 'KEY'),
      );
      lookup.keys = [{ id: 'PK', type: 'PK', fields: ['KEY'] }];
      const parent = newFunction('PARENT', lookup, type);
      const filters = lookup.fields.map(({ id }) => ({
        caption: id,
        source: 'LOOKUP.' + id,
        visible: true,
        options:
          id !== 'KEY'
            ? ''
            : [
                `PROMPT_CALL(${form.id})`,
                'PROMPT_CALL_TO_GET(ID;NEGZERO;NAN;INF)',
                'PROMPT_CALL_TO_GET_TO(LOOKUP.KEY;LOOKUP.SIGNED;LOOKUP.INVALID;LOOKUP.LIMITED)',
              ].join(','),
      }));
      if (type === 'XF300') parent.details = [{ ...newDetail('FIRST', lookup, lookup), filters }];
      else parent.filters = filters;
      doc.tables.push(lookup);
      doc.functions.push(parent, newFunction('LOOKUP_SEED', lookup, 'XF200'));
    });
    try {
      h.seedNumber();
      h.store.writeApplicationRecord(h.projectId, 'LOOKUP_SEED', 'create', {
        definitionRevision: 1,
        values: { KEY: 'A' },
      });
      let state = await h.start('PARENT', type === 'XF300' ? { KEY: 'A' } : {});
      state = await h.reply(state, {
        action:
          type === 'XF100' ? 'selectionPrompt' : type === 'XF110' ? 'batchPrompt' : 'headerPrompt',
        source: 'LOOKUP.KEY',
        values: { '0': 'draft' },
      });
      expect(state.pending?.dialog, state.pending?.dialog.message ?? state.error).toMatchObject({
        kind: 'record',
        functionId: 'ADD_ROW',
      });
      state = await h.reply(state, {
        action: 'save',
        // These are actual checkbox choices, not numeric setters (the latter
        // filter a declared NaN false code to empty text during initialization).
        values: { 'CHILD.NEGZERO': '-0.0', 'CHILD.NAN': 'NaN', 'CHILD.INF': 'Infinity' },
      });
      expect(state.status, state.error).toBe('waiting');
      expect(state.commits).toBe(1);
      const resumed = state.pending!.dialog;
      const filters =
        resumed.kind === 'batch'
          ? resumed.filters
          : JSON.parse(
              (resumed.kind === 'header'
                ? resumed.query.filters
                : resumed.kind === 'selection'
                  ? resumed.lastQuery?.filters
                  : undefined) ?? '{}',
            );
      // Original text setters use Long.toString / Double.toString, not a
      // numeric predicate or JS String(-0). In particular NaN isn't a missing key.
      expect(filters).toEqual({ '0': '9', '1': '-0.0', '2': 'NaN', '3': 'Infinity' });
      state = await h.reply(state, { cancel: true });
      expect(state.status, state.error).toBe('completed');
      expect(h.rows('CHILD')).toHaveLength(1);
    } finally {
      await h.close();
    }
  },
);

test.each([false, true])(
  'XF200 publishes retained FYEAR and static combo selections verbatim (imported=%s)',
  async (imported) => {
    const h = createHarness('U4Codes', imported, (doc) => {
      const variants = newTable('VARIANTS', 'Variants');
      variants.fields = [
        makeField('IDUSERKUBUN', 'Category', 'CHAR', 8, false),
        makeField('KBUSERKUBUN', 'Code', 'CHAR', 8, false),
        makeField('TXUSERKUBUN', 'Label', 'VARCHAR', 20, false),
        makeField('SQLIST', 'Order', 'INTEGER', 9, false),
      ];
      variants.keys = [{ id: 'PK', type: 'PK', fields: ['IDUSERKUBUN', 'KBUSERKUBUN'] }];
      doc.attributes.UserVariantsTable = variants.id;
      doc.tables.push(variants);
      doc.functions.push(newFunction('SEED_VARIANTS', variants, 'XF200'));
      const table = newTable('CODES', 'Codes');
      const fiscal = makeField('YR', 'Fiscal year', 'CHAR', 4, false);
      fiscal.attributes.TypeOptions = 'FYEAR';
      const promptList = makeField('PICK', 'Static prompt list', 'VARCHAR', 8, false);
      promptList.attributes.TypeOptions = 'VALUES(A;B)';
      const spaced = makeField('SPACE', 'Significant space', 'VARCHAR', 8, false);
      spaced.attributes.TypeOptions = 'VALUES(A;A )';
      const kubun = makeField('KU', 'Variant', 'VARCHAR', 8, false);
      kubun.attributes.TypeOptions = 'KUBUN(CATEGORY)';
      table.fields = [
        makeField('ID', 'ID', 'INTEGER', 9, false),
        fiscal,
        promptList,
        spaced,
        kubun,
      ];
      table.keys = [{ id: 'PK', type: 'PK', fields: ['ID'] }];
      table.scripts = [
        script('set-code', 'BC', `if(CODES_ID.getValue()===1) CODES_KU.setValue(' B\u00a0 ');`),
        script(
          'check',
          'AC',
          `
        var r=instance.returnMap;
        if(r.get('YR')!=='9999' || r.get('PICK')!=='B' || r.get('SPACE')!=='A ' || r.get('KU')!=='B\u00a0')
          throw Error('changed selected code');
      `,
        ),
      ];
      const form = newFunction('CODE_FORM', table, 'XF200');
      form.attributes.KeyFields = 'ID;YR;PICK;SPACE;KU';
      form.fields.find((item) => item.source === 'CODES.PICK')!.options = 'PROMPT_LIST';
      doc.tables.push(table);
      doc.functions.push(form);
    });
    try {
      for (const [code, label, order] of [
        ['A', 'First', '1'],
        ['B\u00a0', 'Second', '2'],
      ] as const)
        h.store.writeApplicationRecord(h.projectId, 'SEED_VARIANTS', 'create', {
          definitionRevision: 1,
          values: { IDUSERKUBUN: 'CATEGORY', KBUSERKUBUN: code, TXUSERKUBUN: label, SQLIST: order },
        });
      const state = await h.start('CODE_FORM');
      const offered = state.pending?.dialog as RecordDialog;
      expect(offered.choices['CODES.SPACE']?.items.map(({ value }) => value)).toEqual(['A', 'A ']);
      const done = await h.reply(state, {
        action: 'save',
        recordChoiceItems: { 'CODES.SPACE': 1 },
        values: {
          'CODES.ID': '1',
          'CODES.YR': '9999',
          'CODES.PICK': 'B',
          'CODES.SPACE': 'A ',
          'CODES.KU': 'A',
        },
      });
      expect(done.status, done.error ?? done.pending?.dialog.message).toBe('completed');
      expect(done.result).toEqual({
        RETURN_CODE: '10',
        ID: 1,
        YR: '9999',
        PICK: 'B',
        SPACE: 'A ',
        KU: 'B\u00a0',
      });
      expect(h.rows('CODES')[0]?.KU).toBe('B\u00a0');
    } finally {
      await h.close();
    }
  },
);

test.each([
  ['direct selection', 'A ', '', 'A ', false, false],
  ['BC setter trims before matching', 'A', "CODES_SPACE.setValue('A ');", 'A', true, false],
  [
    'BC setter even when the input has the same spelling',
    'A ',
    "CODES_SPACE.value='A ';",
    'A',
    false,
    false,
  ],
  [
    'BC miss retains the direct selection across CHECK',
    'A ',
    "CODES_SPACE.setValue('missing');",
    'A ',
    false,
    true,
  ],
  [
    'BC miss leaves the last successful assignment',
    'A ',
    "CODES_SPACE.setValue('A'); CODES_SPACE.setValue('missing');",
    'A',
    false,
    false,
  ],
  ['COPY without a new selection retains the loaded combo code', undefined, '', 'A', false, false],
] as const)(
  'XF200 INSERT %s returns the selected code to AC and its caller',
  async (_case, picked, bc, expected, imported, checkFirst) => {
    const h = createHarness('U4SelectionOrigin', imported, (doc) => {
      const table = newTable('CODES', 'Codes');
      const choice = makeField('SPACE', 'Choice', 'VARCHAR', 8, false);
      choice.attributes.TypeOptions = 'VALUES(A;A )';
      table.fields = [makeField('ID', 'ID', 'INTEGER', 9, false), choice];
      table.keys = [{ id: 'PK', type: 'PK', fields: ['ID'] }];
      table.scripts = [
        // Run only during CHECK/SAVE, not on entry (ID has not been set yet).
        script('set', 'BC', `if(CODES_ID.getValue()===1) {${bc}}`),
        script(
          'check',
          'AC',
          `
          instance.returnMap.put('AC_CODE', instance.returnMap.get('SPACE'));
          instance.returnMap.put('AC_FIELD', CODES_SPACE.getValue());
        `,
        ),
      ];
      const form = newFunction('CODE_FORM', table, 'XF200');
      form.attributes.KeyFields = 'ID;SPACE';
      const root = newFunction('CALLER', table, 'XF000');
      root.table = '';
      root.scripts = [
        script(
          'call',
          'execute',
          `
      instance.callFunction('CODE_FORM');
      instance.returnMap.put('CALLER_CODE', instance.returnMap.get('SPACE'));
    `,
        ),
      ];
      doc.tables.push(table);
      doc.functions.push(form, root);
    });
    try {
      let state;
      if (picked === undefined) {
        h.store.writeApplicationRecord(h.projectId, 'CODE_FORM', 'create', {
          definitionRevision: 1,
          values: { ID: '2', SPACE: 'A' },
        });
        state = await h.start('CALLER', { ID: 2, SPACE: 'A ' });
        state = await h.reply(state, { action: 'copy' });
        expect((state.pending?.dialog as RecordDialog | undefined)?.mode, state.error).toBe('COPY');
      } else state = await h.start('CALLER');
      const values = {
        'CODES.ID': '1',
        ...(picked === undefined ? {} : { 'CODES.SPACE': picked }),
      };
      const recordChoiceItems = picked === 'A ' ? { 'CODES.SPACE': 1 } : undefined;
      if (checkFirst) {
        state = await h.reply(state, {
          action: 'check',
          values,
          ...(recordChoiceItems ? { recordChoiceItems } : {}),
        });
        expect((state.pending?.dialog as RecordDialog)?.messageKind).toBe('success');
        expect(h.rows('CODES')).toEqual([]);
      }
      // When CHECK already submitted the item, SAVE uses the retained state.
      const done = await h.reply(state, {
        action: 'save',
        values: checkFirst ? {} : values,
        ...(!checkFirst && recordChoiceItems ? { recordChoiceItems } : {}),
      });
      expect(done.status, done.error ?? done.pending?.dialog.message).toBe('completed');
      expect(done.result).toEqual({
        RETURN_CODE: '10',
        ID: 1,
        SPACE: expected,
        AC_CODE: expected,
        AC_FIELD: expected,
        CALLER_CODE: expected,
      });
      expect(h.rows('CODES').find((row) => row.ID === 1n)).toMatchObject({ SPACE: expected });
    } finally {
      await h.close();
    }
  },
);

function keyComboDialog(state: ExecutionState): RecordDialog {
  const dialog = state.pending?.dialog;
  if (dialog?.kind !== 'record') throw new Error(state.error ?? 'Expected record dialog');
  return dialog;
}

const comboDraft = { 'T.ID': '1', 'T.CODE': ' A' };

function comboCaller(table: ModelTable) {
  const root = newFunction('CALLER', table, 'XF000');
  root.table = '';
  root.scripts = [
    script(
      'call',
      'execute',
      `
    instance.callFunction('FORM');
    instance.returnMap.put('CALLER_CODE', instance.returnMap.get('CODE'));
  `,
    ),
  ];
  return root;
}

test.each([
  {
    name: 'VALUES default keeps its leading blank',
    options: '',
    picked: undefined,
    expected: ' A',
  },
  {
    name: 'PROMPT_LIST initialization re-selects',
    options: 'PROMPT_LIST',
    picked: undefined,
    expected: 'A',
  },
  {
    name: 'a later direct selection is not reinitialized',
    options: 'PROMPT_LIST',
    picked: ' A',
    expected: ' A',
  },
  {
    name: 'NBSP survives the initialization setter',
    options: 'PROMPT_LIST',
    picked: undefined,
    expected: '\u00a0A',
    first: '\u00a0A',
  },
])('RV-u4-08: $name', async ({ options, picked, expected, first = ' A' }) => {
  const h = createHarness('U4InitCombo', true, (doc) => {
    const table = newTable('T', 'Record');
    const code = makeField('CODE', 'Code', 'CHAR', 8, false);
    code.attributes.TypeOptions = `VALUES(${first};A;A\u00a0)`;
    table.fields = [makeField('ID', 'ID', 'INTEGER', 9, false), code];
    table.keys = [{ id: 'PK', type: 'PK', fields: ['ID', 'CODE'] }];
    table.scripts = [
      script(
        'initial',
        'BC',
        `if(T_ID.getValue()===0) instance.returnMap.put('INITIAL_CODE', T_CODE.getValue());`,
        'BR()',
      ),
      script(
        'after',
        'AC',
        `
        instance.returnMap.put('PUBLISHED', instance.returnMap.get('CODE'));
        instance.returnMap.put('AC_CODE', T_CODE.getValue());
        instance.returnMap.put('CODE', T_CODE.getValue());
      `,
      ),
    ];
    const form = newFunction('FORM', table, 'XF200');
    form.fields.find(({ source }) => source === 'T.CODE')!.options = options;
    doc.tables.push(table);
    doc.functions.push(form, comboCaller(table));
  });
  try {
    const state = await h.start('CALLER');
    const initial = options && first === ' A' ? 'A' : first;
    expect(keyComboDialog(state).values['T.CODE']).toBe(initial);
    const done = await h.reply(state, {
      action: 'save',
      values: { 'T.ID': '1', ...(picked === undefined ? {} : { 'T.CODE': picked }) },
      ...(picked === ' A' ? { recordChoiceItems: { 'T.CODE': 0 } } : {}),
    });
    expect(done.status, done.error ?? done.pending?.dialog.message).toBe('completed');
    expect(done.result).toMatchObject({
      INITIAL_CODE: initial,
      CODE: expected,
      PUBLISHED: expected,
      AC_CODE: expected,
      CALLER_CODE: expected,
    });
    expect(h.rows('T')).toMatchObject([{ ID: 1n, CODE: expected.padEnd(8) }]);
  } finally {
    await h.close();
  }
});

test.each([
  { name: 'DISPLAY and COPY', args: { CODE: ' A' }, mode: 'copy', expected: 'A' },
  {
    name: 'qualified fetch wins over initial unqualified setter',
    args: { CODE: 'A', 'T.CODE': '\u00a0A' },
    mode: 'copy',
    expected: '\u00a0A',
  },
  {
    name: 'direct EDIT',
    args: { CODE: ' A', INSTANCE_MODE: 'EDIT' },
    mode: 'update',
    expected: 'A',
  },
  { name: 'DISPLAY and DELETE', args: { CODE: ' A' }, mode: 'delete', expected: 'A' },
] as const)(
  'RV-u4-09: $name looks up the component-selected row',
  async ({ args, mode, expected }) => {
    const h = createHarness('U4FetchCombo', false, (doc) => {
      const table = newTable('T', 'Record');
      const code = makeField('CODE', 'Code', 'CHAR', 8, false);
      code.attributes.TypeOptions = 'VALUES(A; A;\u00a0A)';
      table.fields = [makeField('ID', 'ID', 'INTEGER', 9, false), code, newField('NOTE', 'Note')];
      table.keys = [{ id: 'PK', type: 'PK', fields: ['ID', 'CODE'] }];
      table.scripts = [
        script('before', 'BR', `instance.returnMap.put('BR_CODE', T_CODE.getValue());`),
        script('read', 'AR', `instance.returnMap.put('AR_CODE', T_CODE.getValue());`, 'AR()'),
        ...['AC', 'AU', 'AD'].map((event) =>
          script(
            'end' + event,
            event,
            `
        instance.returnMap.put('END_CODE', T_CODE.getValue());
        instance.returnMap.put('END_NOTE', T_NOTE.getValue());
      `,
          ),
        ),
      ];
      doc.tables.push(table);
      doc.functions.push(newFunction('FORM', table, 'XF200'), comboCaller(table));
    });
    try {
      for (const code of ['A', ' A', '\u00a0A'])
        h.store.writeApplicationRecord(h.projectId, 'FORM', 'create', {
          definitionRevision: 1,
          values: { ID: '1', CODE: code, NOTE: JSON.stringify(code) },
        });
      let state = await h.start('CALLER', { ID: 1, ...args });
      expect(keyComboDialog(state).values).toMatchObject({
        'T.CODE': expected,
        'T.NOTE': JSON.stringify(expected),
      });
      if (mode === 'copy') {
        state = await h.reply(state, { action: 'copy' });
        expect(keyComboDialog(state).values['T.NOTE']).toBe(JSON.stringify(expected));
        state = await h.reply(state, { action: 'save', values: { 'T.ID': '2' } });
      } else if (mode === 'update') {
        state = await h.reply(state, { action: 'save', values: { 'T.NOTE': 'updated' } });
      } else {
        state = await h.reply(state, { action: 'delete' });
        expect(state.pending?.dialog.kind).toBe('option');
        state = await h.reply(state, { choice: 0 });
      }
      expect(state.status, state.error ?? state.pending?.dialog.message).toBe('completed');
      expect(state.result).toMatchObject({
        RETURN_CODE: mode === 'copy' ? '10' : mode === 'update' ? '20' : '30',
        BR_CODE: expected,
        AR_CODE: expected,
        END_CODE: expected,
        END_NOTE: mode === 'update' ? 'updated' : JSON.stringify(expected),
        CALLER_CODE: mode === 'copy' ? expected : args.CODE,
      });
      const rows = h.rows('T');
      expect(rows.find((row) => row.ID === 1n && row.CODE === ' A'.padEnd(8))?.NOTE).toBe(
        JSON.stringify(' A'),
      );
      if (mode === 'copy')
        expect(rows.find((row) => row.ID === 2n)).toMatchObject({
          CODE: expected.padEnd(8),
          NOTE: JSON.stringify(expected),
        });
      else if (mode === 'update')
        expect(rows.find((row) => row.CODE === 'A'.padEnd(8))?.NOTE).toBe('updated');
      else expect(rows.some((row) => row.CODE === 'A'.padEnd(8))).toBe(false);
    } finally {
      await h.close();
    }
  },
);

test.each([
  'INSERT and AC',
  'BC reference phases',
  'BC assignment',
  'CHECK and retained reply/resume',
  'AC suspension and map restore',
  'ContinueAdd snapshots and next SAVE',
  'FunctionAfterInsert',
  'BR/result-set load and COPY',
  'CALL 00 without a reread',
  'CALL 10 with a reread',
  'BU/AU in EDIT',
] as const)('RV-u4-07: %s respects the CHAR combo selection boundary', async (point) => {
  const h = createHarness('U4ComboLifetime', false, (doc) => {
    const table = newTable('T', 'Record');
    const code = makeField('CODE', 'Code', 'CHAR', 8, false);
    const copy = point === 'BR/result-set load and COPY' || point.startsWith('CALL ');
    code.attributes.TypeOptions = copy ? 'VALUES(A; A;B)' : 'VALUES(A; A)';
    table.fields = [makeField('ID', 'ID', 'INTEGER', 9, false), code, newField('NOTE', 'Note')];
    table.keys = [{ id: 'PK', type: 'PK', fields: ['ID'] }];
    table.scripts = [
      script(
        'ac',
        'AC',
        `
        instance.returnMap.put('PRE_AC', instance.returnMap.get('CODE'));
        ${point === 'AC suspension and map restore' ? "session.executeFunction('WAIT', new ScriptMap());" : ''}
        instance.returnMap.put('AC_FIELD', T_CODE.getValue());
        instance.returnMap.put('CODE', T_CODE.getValue());
      `,
      ),
    ];
    const form = newFunction('FORM', table, 'XF200');
    form.attributes.KeyFields = 'ID;CODE';
    const caller = newFunction('CALLER', table, 'XF000');
    caller.table = '';
    caller.scripts = [
      script(
        'call',
        'execute',
        `
      instance.callFunction('FORM');
      instance.returnMap.put('CALLER_CODE', instance.returnMap.get('CODE'));
    `,
      ),
    ];
    doc.tables.push(table);
    doc.functions.push(form, caller);
    if (point === 'BC reference phases' || point === 'BC assignment') {
      const ref = newTable('LOOKUP', 'Lookup');
      ref.fields = [makeField('ID', 'ID', 'INTEGER', 9, false), newField('LABEL', 'Label')];
      ref.keys = [{ id: 'PK', type: 'PK', fields: ['ID'] }];
      table.references = [
        {
          id: 'ref',
          alias: 'R',
          target: ref.id,
          fields: ['ID'],
          targetFields: ['ID'],
          displayFields: ['LABEL'],
          enforce: false,
          attributes: {},
        },
      ];
      form.fields.push({ source: 'R.LABEL', caption: '', options: '', visible: true });
      doc.tables.push(ref);
      doc.functions.push(newFunction('REF_SEED', ref, 'XF200'));
      for (const [i, phase] of ['BR()', 'BR(R)', 'AR(R)', 'AR()', ''].entries())
        table.scripts.push(
          script(
            'bc' + i,
            'BC',
            `
          if(T_ID.getValue()===1) {
            instance.returnMap.put('BC${i}', T_CODE.getValue());
            ${phase === 'AR(R)' && point === 'BC assignment' ? "T_CODE.setValue(' A');" : ''}
          }
        `,
            phase,
          ),
        );
    } else if (point === 'CHECK and retained reply/resume') {
      form.tabs = [{ id: 'OTHER', caption: 'Other', attributes: {} }];
    } else if (point === 'ContinueAdd snapshots and next SAVE') {
      form.attributes.ContinueAdd = 'T';
    } else if (point === 'AC suspension and map restore' || point === 'FunctionAfterInsert') {
      const successor = newFunction('WAIT', table, 'XF000');
      successor.table = '';
      successor.scripts = [
        script(
          'wait',
          'execute',
          point === 'FunctionAfterInsert'
            ? `
        instance.setProcessLog(JSON.stringify(['successor', instance.parmMap.get('CODE')]));
      `
            : `
        var options=session.getOptionDialog();options.addOption('continue');options.request('AC wait');
      `,
        ),
      ];
      if (point === 'FunctionAfterInsert') form.attributes.FunctionAfterInsert = successor.id;
      doc.functions.push(successor);
    } else if (copy) {
      // Loading B must not leave the constructor's default (A) in the combo.
      table.scripts.push(
        script(
          'br',
          'BR',
          `
        var held=instance.getVariant('combo');
        if(held && held!==T_CODE) throw Error('reread replaced the component');
        instance.setVariant('combo', T_CODE);
        instance.returnMap.put('BR_ID', T_ID.getValue());
      `,
        ),
      );
      table.scripts.push(
        script('ar', 'AR', `instance.returnMap.put('AR_CODE', T_CODE.getValue());`, 'AR()'),
      );
      if (point.startsWith('CALL ')) {
        const child = newFunction('CHILD', table, 'XF000');
        child.table = '';
        child.scripts = [
          script(
            'child',
            'execute',
            `instance.returnMap.put('RETURN_CODE', '${point === 'CALL 10 with a reread' ? '10' : '00'}');`,
          ),
        ];
        form.buttons = [
          { action: 'COPY', caption: 'Copy' },
          { action: 'EDIT', caption: 'Save' },
          { action: 'CALL(CHILD)', caption: 'Call' },
        ];
        // A real reread supplies/locks the lookup keys again. Let BC assign
        // the new physical ID on SAVE, without assigning the combo under test.
        if (point === 'CALL 10 with a reread')
          table.scripts.push(
            script(
              'copy-id',
              'BC',
              `if(instance.returnMap.get('RETURN_CODE')==='10') T_ID.setValue(1);`,
            ),
          );
        doc.functions.push(child);
      }
    } else if (point === 'BU/AU in EDIT') {
      table.scripts.push(
        script('au', 'AU', `instance.returnMap.put('AU_NOTE', T_NOTE.getValue());`),
      );
    }
  });
  try {
    const seed = (functionId: string, values: Record<string, string>) =>
      h.store.writeApplicationRecord(h.projectId, functionId, 'create', {
        definitionRevision: 1,
        values,
      });
    if (point === 'BC reference phases' || point === 'BC assignment')
      seed('REF_SEED', { ID: '1', LABEL: 'read during BC' });
    if (point === 'BU/AU in EDIT') {
      seed('FORM', { ID: '2', CODE: 'A' });
      let state = await h.start('CALLER', { ID: 2, CODE: ' A' });
      state = await h.reply(state, { action: 'edit' });
      expect(keyComboDialog(state).controls['T.CODE']?.editable).toBe(false);
      const done = await h.reply(state, { action: 'save', values: { 'T.NOTE': 'updated' } });
      expect(done.status, done.error).toBe('completed');
      expect(done.result).toMatchObject({
        RETURN_CODE: '20',
        CODE: ' A',
        CALLER_CODE: ' A',
        AU_NOTE: 'updated',
      });
      expect(done.result).not.toHaveProperty('AC_FIELD');
      return;
    }
    let state;
    let values: Record<string, string | null> = comboDraft;
    let expected = point === 'BC assignment' ? 'A' : ' A';
    if (point === 'BR/result-set load and COPY' || point.startsWith('CALL ')) {
      seed('FORM', { ID: '2', CODE: 'B' });
      state = await h.start('CALLER', { ID: 2, CODE: 'B' });
      state = await h.reply(state, { action: 'copy' });
      expect(keyComboDialog(state).values['T.CODE']).toBe('B');
      expected = point === 'CALL 00 without a reread' ? ' A' : 'B';
      if (point.startsWith('CALL ')) {
        state = await h.reply(state, {
          action: 'recordButton',
          source: 'definition-2',
          values: { 'T.CODE': ' A' },
          recordChoiceItems: { 'T.CODE': 1 },
        });
        expect(keyComboDialog(state).values['T.CODE']).toBe(expected);
      }
      values = point === 'CALL 10 with a reread' ? {} : { 'T.ID': '1' };
    } else {
      state = await h.start('CALLER');
      expect(keyComboDialog(state).choices['T.CODE']?.items.map(({ value }) => value)).toEqual([
        'A',
        ' A',
      ]);
    }
    if (point === 'CHECK and retained reply/resume') {
      state = await h.reply(state, {
        action: 'recordTab',
        source: 'OTHER',
        values,
        recordChoiceItems: { 'T.CODE': 1 },
      });
      const checkInput = { action: 'check' as const, values: {} };
      const checked = await h.reply(state, checkInput);
      expect(keyComboDialog(checked).messageKind).toBe('success');
      expect(await h.reply(state, checkInput)).toEqual(checked);
      expect(h.rows('T')).toEqual([]);
      const resumed = JSON.parse(
        JSON.stringify(h.store.executionState(h.projectId, checked.id, 'owner')),
      ) as ExecutionState;
      expect(resumed.pending?.stepId).toBe(checked.pending?.stepId);
      expect(keyComboDialog(resumed).values['T.CODE']).toBe(' A');
      state = resumed;
      // The Web sends the unchanged draft again after GET resume.
      values = keyComboDialog(resumed).values;
    }
    let done = await h.reply(state, {
      action: 'save',
      values,
      ...(point !== 'CHECK and retained reply/resume' && Object.hasOwn(values, 'T.CODE')
        ? { recordChoiceItems: { 'T.CODE': 1 } }
        : {}),
    });
    if (point === 'AC suspension and map restore') {
      expect(done.pending?.dialog.kind, done.error).toBe('option');
      expect(done.commits).toBe(0);
      done = await h.reply(done, { choice: 0 });
    }
    if (point === 'ContinueAdd snapshots and next SAVE') {
      expect(done.pending?.dialog.kind, done.error).toBe('option');
      expect(done.commits).toBe(1);
      state = await h.reply(done, { choice: 1 });
      expect(keyComboDialog(state).values['T.CODE']).toBe(' A');
      done = await h.reply(state, { action: 'save', values: { 'T.ID': '2' } });
      expect(done.pending?.dialog.kind, done.error).toBe('option');
      done = await h.reply(done, { choice: 0 });
      expect(done.commits).toBe(2);
    }
    expect(done.status, done.error ?? done.pending?.dialog.message).toBe('completed');
    expect(done.result).toMatchObject({
      RETURN_CODE: '10',
      CODE: expected,
      PRE_AC: expected,
      AC_FIELD: expected,
      CALLER_CODE: expected,
    });
    expect(h.rows('T').find(({ ID }) => ID === 1n)?.CODE).toBe(expected.padEnd(8));
    if (point === 'BC reference phases' || point === 'BC assignment')
      expect([0, 1, 2, 3, 4].map((i) => done.result?.['BC' + i])).toEqual([
        ' A',
        ' A',
        ' A',
        expected,
        expected,
      ]);
    if (point === 'BR/result-set load and COPY')
      expect(done.result).toMatchObject({ BR_ID: 2, AR_CODE: 'B' });
    if (point === 'FunctionAfterInsert') expect(done.logs).toContain('["successor"," A"]');
  } finally {
    await h.close();
  }
});

test('RV-u4-07: generated keys assign their combo before INSERT and reset explicitly on ContinueAdd', async () => {
  const h = createHarness('U4GeneratedCombo', true, (doc) => {
    addNumberTable(doc, 'NUMS');
    const table = newTable('T', 'Generated record');
    const code = makeField('CODE', 'Code', 'CHAR', 8, false);
    code.attributes.TypeOptions = 'AUTO_NUMBER(SEQ_INT),VALUES(*AUTO;9;10)';
    table.fields = [makeField('ID', 'ID', 'INTEGER', 9, false), code];
    table.keys = [{ id: 'PK', type: 'PK', fields: ['ID'] }];
    table.scripts = [
      script(
        'ac',
        'AC',
        `
      instance.returnMap.put('AC_CODE', T_CODE.getValue());
      if(T_CODE.getValue()!==instance.returnMap.get('CODE')) throw Error('AC changed generated selection');
    `,
      ),
    ];
    const form = newFunction('FORM', table, 'XF200');
    form.attributes.KeyFields = 'ID;CODE';
    form.attributes.ContinueAdd = 'T';
    doc.tables.push(table);
    doc.functions.push(form);
  });
  try {
    h.seedNumber();
    let state = await h.start('FORM');
    expect(keyComboDialog(state).values['T.CODE']).toBe('*AUTO');
    state = await h.reply(state, { action: 'save', values: { 'T.ID': '1' } });
    expect(state.pending?.dialog.kind, state.error).toBe('option');
    state = await h.reply(state, { choice: 1 });
    expect(keyComboDialog(state).values['T.CODE']).toBe('*AUTO');
    state = await h.reply(state, { action: 'save', values: { 'T.ID': '2' } });
    expect(state.pending?.dialog.kind, state.error).toBe('option');
    const done = await h.reply(state, { choice: 0 });
    expect(done.status, done.error).toBe('completed');
    expect(done.result).toMatchObject({ RETURN_CODE: '10', CODE: '10', AC_CODE: '10' });
    expect(h.rows('T').map((row) => row.CODE)).toEqual(['9'.padEnd(8), '10'.padEnd(8)]);
  } finally {
    await h.close();
  }
});

test('XF200 duplicate check reads the function-key combo, not the argument or physical PK', async () => {
  const h = createHarness('U4SelectorDuplicates', false, (doc) => {
    const table = newTable('T', 'Record');
    const code = makeField('CODE', 'Code', 'VARCHAR', 8, false);
    code.attributes.TypeOptions = 'VALUES(A; A;A ;A\u00a0)';
    table.fields = [makeField('ID', 'ID', 'INTEGER', 9, false), code];
    table.keys = [{ id: 'PK', type: 'PK', fields: ['ID'] }];
    table.scripts = [
      script('bc', 'BC', `if(T_ID.getValue()===2) T_CODE.setValue(' A');`),
      script('ac', 'AC', `instance.returnMap.put('AC_CODE', T_CODE.getValue());`),
    ];
    const form = newFunction('FORM', table, 'XF200');
    form.attributes.KeyFields = 'CODE';
    doc.tables.push(table);
    doc.functions.push(form, comboCaller(table));
  });
  try {
    h.store.writeApplicationRecord(h.projectId, 'FORM', 'create', {
      definitionRevision: 1,
      values: { ID: '1', CODE: 'A' },
    });
    let state = await h.start('CALLER');
    state = await h.reply(state, {
      action: 'check',
      values: { 'T.ID': '2', 'T.CODE': ' A' },
      recordChoiceItems: { 'T.CODE': 1 },
    });
    expect(keyComboDialog(state).message).toContain('重複');
    expect(keyComboDialog(state).values['T.CODE']).toBe('A');
    state = await h.reply(state, { action: 'save' });
    expect(keyComboDialog(state).message).toContain('重複');
    expect(h.rows('T')).toMatchObject([{ ID: 1n, CODE: 'A' }]);
    const done = await h.reply(state, {
      action: 'save',
      values: { 'T.ID': '3', 'T.CODE': 'A ' },
      recordChoiceItems: { 'T.CODE': 2 },
    });
    expect(done.status, done.error ?? done.pending?.dialog.message).toBe('completed');
    expect(done.result).toMatchObject({
      RETURN_CODE: '10',
      CODE: 'A ',
      AC_CODE: 'A ',
      CALLER_CODE: 'A ',
    });
    expect(h.rows('T')).toMatchObject([
      { ID: 1n, CODE: 'A' },
      { ID: 3n, CODE: 'A ' },
    ]);
  } finally {
    await h.close();
  }
});

test.each([false, true])(
  'RV-u4-10: blank function-key selection probes as a string without changing nullable writes (imported=%s; XF200.java:4196–4223, XFUtility.java:926–935)',
  async (imported) => {
    const h = createHarness('U7BlankSelectionDuplicate', imported, (doc) => {
      const table = newTable('T', 'Record');
      const code = makeField('CODE', 'Code', 'VARCHAR', 8, true);
      code.attributes.TypeOptions = 'VALUES(A)';
      table.fields = [makeField('ID', 'ID', 'INTEGER', 9, false), code];
      table.keys = [{ id: 'PK', type: 'PK', fields: ['ID'] }];
      const form = newFunction('FORM', table, 'XF200');
      form.attributes.KeyFields = 'CODE';
      doc.tables.push(table);
      doc.functions.push(form);
    });
    try {
      const inserted = await h.reply(await h.start('FORM'), {
        action: 'save',
        values: { 'T.ID': '1', 'T.CODE': null },
        recordChoiceItems: { 'T.CODE': -1 },
      });
      expect(inserted.status, inserted.error ?? inserted.pending?.dialog.message).toBe('completed');
      expect(h.rows('T')).toMatchObject([{ ID: 1n, CODE: null }]);

      h.insertDatabaseRow('T', { ID: '2', CODE: '' });
      const duplicate = await h.reply(await h.start('FORM'), {
        action: 'check',
        values: { 'T.ID': '3', 'T.CODE': null },
        recordChoiceItems: { 'T.CODE': -1 },
      });
      expect(keyComboDialog(duplicate).message).toContain('重複');
      expect(h.rows('T')).toMatchObject([
        { ID: 1n, CODE: null },
        { ID: 2n, CODE: '' },
      ]);
    } finally {
      await h.close();
    }
  },
);

test.each(['checkbox', 'text list'] as const)(
  'XF200 %s distinguishes the backing value from programmatic combo selection',
  async (kind) => {
    const h = createHarness('U4SelectorBackingText', false, (doc) => {
      const table = newTable('T', 'Record');
      const code = makeField('CODE', 'Code', 'CHAR', 8, false);
      if (kind === 'checkbox') code.attributes.TypeOptions = 'BOOLEAN(A; A)';
      table.fields = [makeField('ID', 'ID', 'INTEGER', 9, false), code];
      table.keys = [{ id: 'PK', type: 'PK', fields: ['ID'] }];
      table.scripts = [
        script(
          'bc',
          'BC',
          kind === 'checkbox'
            ? `if(T_ID.getValue()===1) { T_CODE.setValueList(['not an XFTextField']); T_CODE.setValue(' A '); }`
            : `if(T_ID.getValue()===0) T_CODE.setValueList([' A','A','A ','A\\u00a0']);
           if(T_ID.getValue()===2) {T_CODE.setValueList(null); T_CODE.setValue(' A ');}`,
        ),
        script('ac', 'AC', `instance.returnMap.put('AC_CODE', T_CODE.getValue());`),
      ];
      const form = newFunction('FORM', table, 'XF200');
      form.attributes.KeyFields = 'ID;CODE';
      doc.tables.push(table);
      doc.functions.push(form, comboCaller(table));
    });
    try {
      const state = await h.start('CALLER');
      expect(keyComboDialog(state).values['T.CODE']).toBe(' A');
      const done = await h.reply(state, {
        action: 'save',
        values: { 'T.ID': '1', ...(kind === 'text list' ? { 'T.CODE': 'A ' } : {}) },
      });
      const value = kind === 'checkbox' ? ' A ' : 'A ';
      expect(done.status, done.error ?? done.pending?.dialog.message).toBe('completed');
      expect(done.result).toMatchObject({
        RETURN_CODE: '10',
        CODE: value,
        AC_CODE: value,
        CALLER_CODE: value,
      });
      expect(h.rows('T')).toMatchObject([{ ID: 1n, CODE: value.padEnd(8) }]);
      if (kind === 'text list') {
        const reset = await h.reply(await h.start('CALLER'), {
          action: 'save',
          values: { 'T.ID': '2', 'T.CODE': 'A\u00a0' },
        });
        expect(reset.status, reset.error ?? reset.pending?.dialog.message).toBe('completed');
        expect(reset.result).toMatchObject({ CODE: 'A', AC_CODE: 'A', CALLER_CODE: 'A' });
      }
    } finally {
      await h.close();
    }
  },
);

test('XF200 calendar setters update the actual FYEAR/YMONTH/MSEQ key components', async () => {
  const h = createHarness('U4CalendarSelectors', false, (doc) => {
    const table = newTable('T', 'Record');
    const year = makeField('YR', 'Fiscal year', 'CHAR', 4, false);
    const month = makeField('YM', 'Year/month', 'CHAR', 6, false);
    const seq = makeField('SEQ', 'Month sequence', 'INTEGER', 4, false);
    year.attributes.TypeOptions = 'FYEAR';
    month.attributes.TypeOptions = 'YMONTH';
    seq.attributes.TypeOptions = 'MSEQ';
    table.fields = [makeField('ID', 'ID', 'INTEGER', 9, false), year, month, seq];
    table.keys = [{ id: 'PK', type: 'PK', fields: ['ID'] }];
    table.scripts = [
      script(
        'bc',
        'BC',
        `if(T_ID.getValue()===1) { T_YR.setValue(' 9999 '); T_YM.setValue(' ２０２６02 '); T_SEQ.setValue('02'); }`,
      ),
      script(
        'ac',
        'AC',
        `instance.returnMap.put('READS', [T_YR.getValue(),T_YM.getValue(),T_SEQ.getValue()]);`,
      ),
    ];
    const form = newFunction('FORM', table, 'XF200');
    form.attributes.KeyFields = 'ID;YR;YM;SEQ';
    doc.tables.push(table);
    doc.functions.push(form);
  });
  try {
    const done = await h.reply(await h.start('FORM'), { action: 'save', values: { 'T.ID': '1' } });
    expect(done.status, done.error ?? done.pending?.dialog.message).toBe('completed');
    expect(done.result).toMatchObject({
      YR: '9999',
      YM: '202602',
      SEQ: 2,
      READS: ['9999', '202602', 2],
    });
    expect(h.rows('T')).toMatchObject([{ ID: 1n, YR: '9999', YM: '202602', SEQ: 2n }]);
  } finally {
    await h.close();
  }
});

test.each([' A', 'A\u00a0', null])(
  'XF200 PROMPT_CALL setter passes %j to a distinct fixed key only on a present 00 reply',
  async (replyCode) => {
    const h = createHarness('U4PromptKeySetter', false, (doc) => {
      const table = newTable('T', 'Record');
      const code = makeField('CODE', 'Code', 'CHAR', 8, false);
      code.attributes.TypeOptions = 'VALUES(A; A;A\u00a0)';
      table.fields = [makeField('ID', 'ID', 'INTEGER', 9, false), code, newField('ASK', 'Ask')];
      table.keys = [{ id: 'PK', type: 'PK', fields: ['ID'] }];
      table.scripts = [script('ac', 'AC', `instance.returnMap.put('AC_CODE', T_CODE.getValue());`)];
      const form = newFunction('FORM', table, 'XF200');
      form.attributes.KeyFields = 'ID;CODE';
      form.fields.find(({ source }) => source === 'T.ASK')!.options =
        'PROMPT_CALL(ANSWER),PROMPT_CALL_TO_GET(CODE),PROMPT_CALL_TO_GET_TO(T.CODE)';
      const child = newFunction('ANSWER', table, 'XF000');
      child.table = '';
      child.scripts = [
        script(
          'answer',
          'execute',
          `instance.returnMap.put('CODE', ${JSON.stringify(replyCode)});instance.returnMap.put('RETURN_CODE','00');`,
        ),
      ];
      doc.tables.push(table);
      doc.functions.push(form, child, comboCaller(table));
    });
    try {
      const pending = await h.reply(await h.start('CALLER'), {
        action: 'prompt',
        source: 'T.ASK',
        values: comboDraft,
        recordChoiceItems: { 'T.CODE': 1 },
      });
      const value = replyCode === null ? ' A' : replyCode === ' A' ? 'A' : replyCode;
      expect(keyComboDialog(pending).values['T.CODE']).toBe(value);
      const done = await h.reply(pending, { action: 'save' });
      expect(done.status, done.error ?? done.pending?.dialog.message).toBe('completed');
      expect(done.result).toMatchObject({ CODE: value, AC_CODE: value, CALLER_CODE: value });
      expect(h.rows('T')).toMatchObject([{ ID: 1n, CODE: value.padEnd(8) }]);
    } finally {
      await h.close();
    }
  },
);

test.each([false, true])(
  'XF200 offered reference rows use linked setters; script-only labels keep Web links (scripted=%s)',
  async (scripted) => {
    const h = createHarness('U4SelectorListLink', false, (doc) => {
      const table = newTable('T', 'Record');
      const code = makeField('CODE', 'Code', 'CHAR', 8, false);
      code.attributes.TypeOptions = 'VALUES(A; A)';
      const link = makeField('LINK', 'Linked code', 'CHAR', 8, false);
      link.attributes.TypeOptions = 'VALUES(A; A;A\u00a0)';
      table.fields = [makeField('ID', 'ID', 'INTEGER', 9, false), code, link];
      table.keys = [{ id: 'PK', type: 'PK', fields: ['ID'] }];
      table.scripts = [
        script(
          'ac',
          'AC',
          `
      instance.returnMap.put('AC_CODE', T_CODE.getValue());
      instance.returnMap.put('AC_LINK', T_LINK.getValue());
    `,
        ),
      ];
      if (scripted)
        table.scripts.push(
          script(
            'set-list',
            'BC',
            `if(T_ID.getValue()===1) R_LABEL.setValue('row\u00a0');`,
            'AR(R)',
          ),
        );
      const ref = newTable('LOOKUP', 'Lookup');
      ref.fields = [makeField('ID', 'ID', 'CHAR', 8, false), newField('LABEL', 'Label')];
      ref.keys = [{ id: 'PK', type: 'PK', fields: ['ID'] }];
      table.references = [
        {
          id: 'ref',
          alias: 'R',
          target: ref.id,
          fields: ['LINK'],
          targetFields: ['ID'],
          displayFields: ['LABEL'],
          enforce: false,
          attributes: {},
        },
      ];
      const form = newFunction('FORM', table, 'XF200');
      form.attributes.KeyFields = scripted ? 'ID;CODE;LINK' : 'ID;CODE';
      form.fields.push({
        source: 'R.LABEL',
        caption: 'List',
        options: 'PROMPT_LIST',
        visible: true,
      });
      doc.tables.push(table, ref);
      doc.functions.push(form, comboCaller(table), newFunction('REF_SEED', ref, 'XF200'));
    });
    try {
      for (const [key, label] of [
        ['A', 'normal'],
        [' A', ' row\u00a0 '],
      ] as const)
        h.store.writeApplicationRecord(h.projectId, 'REF_SEED', 'create', {
          definitionRevision: 1,
          values: { ID: key, LABEL: label },
        });
      let state = await h.start('CALLER');
      if (scripted) {
        const done = await h.reply(state, {
          action: 'save',
          values: comboDraft,
          recordChoiceItems: { 'T.CODE': 1 },
        });
        expect(done.status, done.error ?? done.pending?.dialog.message).toBe('completed');
        expect(done.result).toMatchObject({
          RETURN_CODE: '10',
          CODE: ' A',
          LINK: 'A',
          AC_LINK: 'A',
        });
        expect(h.rows('T')).toMatchObject([{ ID: 1n, CODE: ' A'.padEnd(8), LINK: 'A'.padEnd(8) }]);
        return;
      }
      const items = keyComboDialog(state).recordLists?.['R.LABEL'] ?? [];
      const index = items.findIndex(({ label }) => label === 'row\u00a0');
      expect(index).toBeGreaterThan(0);
      expect(items[index]?.key['T.LINK']).toBe(' A');
      state = await h.reply(state, {
        action: 'recordList',
        source: 'R.LABEL',
        choice: index,
        values: { ...comboDraft, 'T.LINK': ' A' },
        recordChoiceItems: { 'T.CODE': 1 },
      });
      expect(keyComboDialog(state).values).toMatchObject({ 'T.CODE': ' A', 'T.LINK': 'A' });
      const done = await h.reply(state, { action: 'save' });
      expect(done.status, done.error ?? done.pending?.dialog.message).toBe('completed');
      expect(done.result).toMatchObject({
        RETURN_CODE: '10',
        CODE: ' A',
        AC_CODE: ' A',
        AC_LINK: 'A',
        CALLER_CODE: ' A',
      });
      expect(h.rows('T')).toMatchObject([{ ID: 1n, CODE: ' A'.padEnd(8), LINK: 'A'.padEnd(8) }]);
    } finally {
      await h.close();
    }
  },
);

test('a changed legacy scalar with no distinct combo item preserves the pre-U4 return carrier', async () => {
  const h = createHarness('U4UnrestorableCombo', false, (doc) => {
    const table = newTable('CODES', 'Codes');
    const choice = makeField('SPACE', 'Choice', 'CHAR', 8, false);
    choice.attributes.TypeOptions = 'VALUES(A;A ;B)';
    table.fields = [makeField('ID', 'ID', 'INTEGER', 9, false), choice];
    table.keys = [{ id: 'PK', type: 'PK', fields: ['ID'] }];
    table.scripts = [
      script('ac', 'AC', `instance.returnMap.put('AC_SPACE', CODES_SPACE.getValue());`),
    ];
    const form = newFunction('CODE_FORM', table, 'XF200');
    form.attributes.KeyFields = 'ID;SPACE';
    doc.tables.push(table);
    doc.functions.push(form);
  });
  try {
    const state = await h.reply(await h.start('CODE_FORM'), {
      action: 'check',
      values: { 'CODES.ID': '1', 'CODES.SPACE': 'B' },
    });
    expect(keyComboDialog(state).values['CODES.SPACE']).toBe('B');
    const done = await h.reply(state, { action: 'save', values: { 'CODES.SPACE': 'A' } });
    expect(done.status, done.error ?? done.pending?.dialog.message).toBe('completed');
    expect(done.result).toMatchObject({ RETURN_CODE: '10', ID: 1, SPACE: 'A', AC_SPACE: 'A' });
    expect(h.rows('CODES')).toMatchObject([{ ID: 1n, SPACE: 'A'.padEnd(8) }]);
  } finally {
    await h.close();
  }
});

test.each([false, true])(
  'U7 row 4 fixed-combo setters keep selected item identity and use Java-trimmed first matches (imported=%s; XF200.java:3302–3330,3453–3466,3493–3516)',
  async (imported) => {
    const h = createHarness('U7FixedComboSetter', imported, (doc) => {
      const table = newTable('T', 'Record');
      const code = makeField('CODE', 'Code', 'CHAR', 8, false);
      code.attributes.TypeOptions = 'VALUES(B;A;A )';
      table.fields = [makeField('ID', 'ID', 'INTEGER', 9, false), code];
      table.keys = [{ id: 'PK', type: 'PK', fields: ['ID'] }];
      table.scripts = [
        script(
          'bc',
          'BC',
          `if(T_ID.getValue()===1) T_CODE.setValue('Z');
           if(T_ID.getValue()===2) T_CODE.setValue(' A ');`,
        ),
        script('ac', 'AC', `instance.returnMap.put('AC_CODE', T_CODE.getValue());`),
      ];
      const form = newFunction('FORM', table, 'XF200');
      form.attributes.KeyFields = 'ID;CODE';
      doc.tables.push(table);
      doc.functions.push(form);
    });
    try {
      const first = await h.reply(await h.start('FORM'), {
        action: 'save',
        values: { 'T.ID': '1', 'T.CODE': 'A' },
        recordChoiceItems: { 'T.CODE': 2 },
      });
      expect(first.status, first.error ?? first.pending?.dialog.message).toBe('completed');
      expect(first.result).toMatchObject({ RETURN_CODE: '10', CODE: 'A ', AC_CODE: 'A ' });

      const second = await h.reply(await h.start('FORM'), {
        action: 'save',
        values: { 'T.ID': '2' },
      });
      expect(second.status, second.error ?? second.pending?.dialog.message).toBe('completed');
      expect(second.result).toMatchObject({ RETURN_CODE: '10', CODE: 'A', AC_CODE: 'A' });
      expect(h.rows('T')).toMatchObject([
        { ID: 1n, CODE: 'A'.padEnd(8) },
        { ID: 2n, CODE: 'A'.padEnd(8) },
      ]);
    } finally {
      await h.close();
    }
  },
);

test.each([false, true])(
  'U7 row 4: fixed-combo scalar setters use the first trimmed match while explicit selections survive passive echoes (imported=%s; XF200.java:3302–3315,3453–3466,3499–3508)',
  async (imported) => {
    const h = createHarness('U7FixedComboScalar' + imported, imported, (doc) => {
      const table = newTable('CODES', 'Codes');
      const choice = makeField('SPACE', 'Choice', 'CHAR', 8, false);
      choice.attributes.TypeOptions = 'VALUES( A;A;B)';
      table.fields = [makeField('ID', 'ID', 'INTEGER', 9, false), choice];
      table.keys = [{ id: 'PK', type: 'PK', fields: ['ID'] }];
      table.scripts = [
        script('ac', 'AC', `instance.returnMap.put('AC_SPACE', CODES_SPACE.getValue());`),
      ];
      const form = newFunction('CODE_FORM', table, 'XF200');
      form.attributes.KeyFields = 'ID;SPACE';
      doc.tables.push(table);
      doc.functions.push(form);
    });
    try {
      const explicit = await h.reply(await h.start('CODE_FORM'), {
        action: 'check',
        values: { 'CODES.ID': '1', 'CODES.SPACE': ' A' },
        recordChoiceItems: { 'CODES.SPACE': 0 },
      });
      expect(keyComboDialog(explicit).choiceItems).toMatchObject({ 'CODES.SPACE': 0 });
      const echoed = await h.reply(explicit, {
        action: 'save',
        values: keyComboDialog(explicit).values,
      });
      expect(echoed.status, echoed.error ?? echoed.pending?.dialog.message).toBe('completed');
      expect(echoed.result).toMatchObject({ SPACE: ' A', AC_SPACE: ' A' });

      const legacy = await h.reply(await h.start('CODE_FORM'), {
        action: 'check',
        values: { 'CODES.ID': '2', 'CODES.SPACE': 'B' },
      });
      const scalar = await h.reply(legacy, {
        action: 'save',
        values: { ...keyComboDialog(legacy).values, 'CODES.SPACE': ' A' },
      });
      expect(scalar.status, scalar.error ?? scalar.pending?.dialog.message).toBe('completed');
      expect(scalar.result).toMatchObject({ SPACE: 'A', AC_SPACE: 'A' });
      expect(h.rows('CODES')).toMatchObject([
        { ID: 1n, SPACE: ' A'.padEnd(8) },
        { ID: 2n, SPACE: 'A'.padEnd(8) },
      ]);
    } finally {
      await h.close();
    }
  },
);

test.each([false, true])(
  'U7 row 5: SELECT uses the MSEQ argument component code (imported=%s; XF200.java:1185–1212,4076–4123; XFUtility.java:6234–6261)',
  async (imported) => {
    const h = createHarness('U7MseqArgument' + imported, imported, (doc) => {
      const table = newTable('T', 'Record');
      const seq = makeField('SEQ', 'Sequence', 'INTEGER', 9, false);
      seq.attributes.TypeOptions = 'MSEQ';
      table.fields = [seq, newField('LABEL', 'Label')];
      table.keys = [{ id: 'PK', type: 'PK', fields: ['SEQ'] }];
      doc.tables.push(table);
      doc.functions.push(newFunction('FORM', table, 'XF200'));
    });
    try {
      for (const [SEQ, LABEL] of [
        ['1', 'selected by argument'],
        ['2', 'wrong'],
      ] as const)
        h.store.writeApplicationRecord(h.projectId, 'FORM', 'create', {
          definitionRevision: 1,
          values: { SEQ, LABEL },
        });
      const waiting = await h.start('FORM', { SEQ: '1' });
      expect(keyComboDialog(waiting)).toMatchObject({
        mode: 'DISPLAY',
        values: { 'T.SEQ': '1', 'T.LABEL': 'selected by argument' },
      });
    } finally {
      await h.close();
    }
  },
);

test.each([false, true])(
  'U7 row 5: MSEQ arguments convert by basic type before component selection (imported=%s; XF200.java:1185–1208; XFUtility.java:179–209,6254–6261)',
  async (imported) => {
    const h = createHarness('U7MseqUnicodeArgument' + imported, imported, (doc) => {
      const table = newTable('T', 'Record');
      const seq = makeField('SEQ', 'Sequence', 'INTEGER', 9, false);
      seq.attributes.TypeOptions = 'MSEQ';
      table.fields = [seq, newField('LABEL', 'Label')];
      table.keys = [{ id: 'PK', type: 'PK', fields: ['SEQ'] }];
      doc.tables.push(table);
      doc.functions.push(newFunction('FORM', table, 'XF200'));
    });
    try {
      for (const [SEQ, LABEL] of [
        ['0', 'selected by INTEGER conversion'],
        ['2', 'wrong'],
      ] as const)
        h.store.writeApplicationRecord(h.projectId, 'FORM', 'create', {
          definitionRevision: 1,
          values: { SEQ, LABEL },
        });
      const waiting = await h.start('FORM', { SEQ: '٢' });
      expect(keyComboDialog(waiting)).toMatchObject({
        mode: 'DISPLAY',
        values: {
          'T.SEQ': '0',
          'T.LABEL': 'selected by INTEGER conversion',
        },
      });
    } finally {
      await h.close();
    }
  },
);

test.each([false, true])(
  'U7 row 5: CHAR MSEQ arguments retain Java Unicode-digit parsing (imported=%s; XF200.java:1185–1208; XFUtility.java:179–209,6254–6261)',
  async (imported) => {
    const h = createHarness('U7MseqTextArgument' + imported, imported, (doc) => {
      const table = newTable('T', 'Record');
      const seq = makeField('SEQ', 'Sequence', 'CHAR', 4, false);
      seq.attributes.TypeOptions = 'MSEQ';
      table.fields = [seq, newField('LABEL', 'Label')];
      table.keys = [{ id: 'PK', type: 'PK', fields: ['SEQ'] }];
      doc.tables.push(table);
      doc.functions.push(newFunction('FORM', table, 'XF200'));
    });
    try {
      for (const [SEQ, LABEL] of [
        ['0', 'wrong'],
        ['2', 'selected by CHAR conversion'],
      ] as const)
        h.store.writeApplicationRecord(h.projectId, 'FORM', 'create', {
          definitionRevision: 1,
          values: { SEQ, LABEL },
        });
      const waiting = await h.start('FORM', { SEQ: '٢' });
      expect(keyComboDialog(waiting)).toMatchObject({
        mode: 'DISPLAY',
        values: { 'T.SEQ': '2', 'T.LABEL': 'selected by CHAR conversion' },
      });
    } finally {
      await h.close();
    }
  },
);

test.each([false, true])(
  'U7 row 5: SELECT rejects an out-of-range MSEQ index instead of reading the draft value (imported=%s; XF200.java:1185–1212,4076–4123; XFUtility.java:6234–6261)',
  async (imported) => {
    const h = createHarness('U7MseqSelectRange' + imported, imported, (doc) => {
      const table = newTable('T', 'Record');
      const seq = makeField('SEQ', 'Sequence', 'INTEGER', 9, false);
      seq.attributes.TypeOptions = 'MSEQ';
      table.fields = [seq, newField('LABEL', 'Label')];
      table.keys = [{ id: 'PK', type: 'PK', fields: ['SEQ'] }];
      doc.tables.push(table);
      doc.functions.push(newFunction('FORM', table, 'XF200'));
    });
    try {
      for (const [SEQ, LABEL] of [
        ['1', 'first'],
        ['42', 'out of range'],
      ] as const)
        h.store.writeApplicationRecord(h.projectId, 'FORM', 'create', {
          definitionRevision: 1,
          values: { SEQ, LABEL },
        });
      const failed = await h.start('FORM', { SEQ: '42' });
      expect(failed.status).toBe('failed');
      expect(failed.pending).toBeUndefined();
      expect(failed.error).toContain('out of range');
      expect(h.rows('T')).toHaveLength(2);
    } finally {
      await h.close();
    }
  },
);

test.each([false, true])(
  'U7 row 5: an out-of-range MSEQ BR setter aborts before SELECT (imported=%s; XF200.java:1185–1212; XFUtility.java:6234–6261)',
  async (imported) => {
    const h = createHarness('U7MseqBrRange' + imported, imported, (doc) => {
      const table = newTable('T', 'Record');
      const seq = makeField('SEQ', 'Sequence', 'INTEGER', 9, false);
      seq.attributes.TypeOptions = 'MSEQ';
      table.fields = [seq, newField('LABEL', 'Label')];
      table.keys = [{ id: 'PK', type: 'PK', fields: ['SEQ'] }];
      table.scripts = [script('br', 'BR', `T_SEQ.setValue('42');T_SEQ.setValue('2');`)];
      doc.tables.push(table);
      doc.functions.push(newFunction('FORM', table, 'XF200'));
    });
    try {
      for (const [SEQ, LABEL] of [
        ['1', 'first'],
        ['42', 'out of range'],
      ] as const)
        h.store.writeApplicationRecord(h.projectId, 'FORM', 'create', {
          definitionRevision: 1,
          values: { SEQ, LABEL },
        });
      const failed = await h.start('FORM', { SEQ: '1' });
      expect(failed.status).toBe('completed');
      expect(failed.pending).toBeUndefined();
      expect(
        failed.logs?.some((message) =>
          message.includes('MSEQ component selection index is out of range.'),
        ),
      ).toBe(true);
      expect(failed.result).toMatchObject({ SEQ: '1', RETURN_CODE: '99' });
      expect(h.rows('T')).toHaveLength(2);
    } finally {
      await h.close();
    }
  },
);

test.each([false, true])(
  'U7 row 5: SELECT reads the INTEGER MSEQ value converted from Unicode by BR (imported=%s; XF200.java:1185–1212,4076–4123; XFUtility.java:179–209,6234–6261)',
  async (imported) => {
    const h = createHarness('U7MseqSelectBr' + imported, imported, (doc) => {
      const table = newTable('T', 'Record');
      const seq = makeField('SEQ', 'Sequence', 'INTEGER', 9, false);
      seq.attributes.TypeOptions = 'MSEQ';
      table.fields = [seq, newField('LABEL', 'Label')];
      table.keys = [{ id: 'PK', type: 'PK', fields: ['SEQ'] }];
      table.scripts = [script('br', 'BR', `T_SEQ.setValue('٢');`)];
      doc.tables.push(table);
      doc.functions.push(newFunction('FORM', table, 'XF200'));
    });
    try {
      for (const [SEQ, LABEL] of [
        ['0', 'selected by BR basic conversion'],
        ['2', 'wrong'],
      ] as const)
        h.store.writeApplicationRecord(h.projectId, 'FORM', 'create', {
          definitionRevision: 1,
          values: { SEQ, LABEL },
        });
      const waiting = await h.start('FORM', { SEQ: '1' });
      expect(keyComboDialog(waiting)).toMatchObject({
        mode: 'DISPLAY',
        values: { 'T.SEQ': '0', 'T.LABEL': 'selected by BR basic conversion' },
      });
    } finally {
      await h.close();
    }
  },
);

test.each([false, true])(
  'U7 row 5: caught MSEQ range errors allow a later valid selection (imported=%s; XF200.java:4076–4123; XFUtility.java:6254–6261)',
  async (imported) => {
    const h = createHarness('U7MseqCaughtSetter' + imported, imported, (doc) => {
      const table = newTable('T', 'Record');
      const seq = makeField('SEQ', 'Sequence', 'INTEGER', 9, false);
      seq.attributes.TypeOptions = 'MSEQ';
      table.fields = [seq, newField('LABEL', 'Label')];
      table.keys = [{ id: 'PK', type: 'PK', fields: ['SEQ'] }];
      table.scripts = [
        script(
          'br',
          'BR',
          `var previous=T_SEQ.getValue();
var caught=false;
try{T_SEQ.setValue('42');}catch(error){caught=true;if(!String(error).includes('MSEQ component selection index is out of range.'))throw error;}
if(!caught)throw Error('MSEQ out-of-range setter did not throw');
if(T_SEQ.getValue()!==previous)throw Error('Positive MSEQ range error deselected the existing item.');
T_SEQ.setValue('2');`,
        ),
      ];
      doc.tables.push(table);
      doc.functions.push(newFunction('FORM', table, 'XF200'));
    });
    try {
      for (const [SEQ, LABEL] of [
        ['1', 'wrong'],
        ['2', 'selected after caught range error'],
      ] as const)
        h.store.writeApplicationRecord(h.projectId, 'FORM', 'create', {
          definitionRevision: 1,
          values: { SEQ, LABEL },
        });
      const waiting = await h.start('FORM', { SEQ: '1' });
      expect(keyComboDialog(waiting)).toMatchObject({
        mode: 'DISPLAY',
        values: { 'T.SEQ': '2', 'T.LABEL': 'selected after caught range error' },
      });
    } finally {
      await h.close();
    }
  },
);

test.each([false, true])(
  'U7 row 5: catching MSEQ -1 without reset does not reuse the prior key (imported=%s; XFUtility.java:6254–6261)',
  async (imported) => {
    const h = createHarness('U7MseqNegativeNoReset' + imported, imported, (doc) => {
      const table = newTable('T', 'Record');
      const seq = makeField('SEQ', 'Sequence', 'INTEGER', 9, false);
      seq.attributes.TypeOptions = 'MSEQ';
      table.fields = [seq, newField('LABEL', 'Label')];
      table.keys = [{ id: 'PK', type: 'PK', fields: ['SEQ'] }];
      table.scripts = [
        script(
          'br',
          'BR',
          `instance.returnMap.put('MSEQ_BR_RAN','Y');
var caught=false;
try{T_SEQ.setValue('-1');}catch(error){caught=true;if(!String(error).includes('MSEQ component selection index is out of range.'))throw error;}
if(!caught)throw Error('MSEQ -1 setter did not throw');
var getterCaught=false;
try{T_SEQ.getValue();}catch(error){getterCaught=true;if(!String(error).includes('MSEQ component has no selected item.'))throw error;}
if(!getterCaught)throw Error('MSEQ -1 getter reused the prior key');`,
        ),
      ];
      doc.tables.push(table);
      doc.functions.push(newFunction('FORM', table, 'XF200'));
    });
    try {
      for (const [SEQ, LABEL] of [
        ['1', 'prior record'],
        ['2', 'other record'],
      ] as const)
        h.store.writeApplicationRecord(h.projectId, 'FORM', 'create', {
          definitionRevision: 1,
          values: { SEQ, LABEL },
        });
      const state = await h.start('FORM', { SEQ: '1' });
      expect(state.status).toBe('completed');
      expect(state.pending).toBeUndefined();
      expect(state.result).toMatchObject({
        MSEQ_BR_RAN: 'Y',
        RETURN_CODE: '01',
        RETURN_MESSAGE: 'レコードが見つかりません。',
      });
      expect(state.result).not.toHaveProperty('LABEL');
    } finally {
      await h.close();
    }
  },
);

test.each([false, true])(
  'U7 row 5: a valid MSEQ setter resets a caught -1 deselection (imported=%s; XF200.java:4076–4123; XFUtility.java:6254–6261)',
  async (imported) => {
    const h = createHarness('U7MseqNegativeReset' + imported, imported, (doc) => {
      const table = newTable('T', 'Record');
      const seq = makeField('SEQ', 'Sequence', 'INTEGER', 9, false);
      seq.attributes.TypeOptions = 'MSEQ';
      table.fields = [seq, newField('LABEL', 'Label')];
      table.keys = [{ id: 'PK', type: 'PK', fields: ['SEQ'] }];
      table.scripts = [
        script(
          'br',
          'BR',
          `var caught=false;
try{T_SEQ.setValue('-1');}catch(error){caught=true;if(!String(error).includes('MSEQ component selection index is out of range.'))throw error;}
if(!caught)throw Error('MSEQ -1 setter did not throw');
T_SEQ.setValue('2');
if(T_SEQ.getValue()!==2)throw Error('MSEQ valid reset did not restore the selected item.');`,
        ),
      ];
      doc.tables.push(table);
      doc.functions.push(newFunction('FORM', table, 'XF200'));
    });
    try {
      for (const [SEQ, LABEL] of [
        ['1', 'prior record'],
        ['2', 'selected after negative reset'],
      ] as const)
        h.store.writeApplicationRecord(h.projectId, 'FORM', 'create', {
          definitionRevision: 1,
          values: { SEQ, LABEL },
        });
      const waiting = await h.start('FORM', { SEQ: '1' });
      expect(keyComboDialog(waiting)).toMatchObject({
        mode: 'DISPLAY',
        values: { 'T.SEQ': '2', 'T.LABEL': 'selected after negative reset' },
      });
    } finally {
      await h.close();
    }
  },
);

test.each([false, true])(
  'U7 row 6: INSERT returns BYTEA component bytes and native null/text values (imported=%s; XF200.java:1597–1598,2412–2448,3136–3163; XFUtility.java:843–876,4012–4044,6649–6673)',
  async (imported) => {
    const h = createHarness('U7BinaryKeyReturns' + imported, imported, (doc) => {
      const table = newTable('T', 'Record');
      const raw = makeField('RAW', 'Raw', 'BYTEA', 0, true);
      raw.attributes.ByteaTypeField = 'KIND';
      table.fields = [
        makeField('ID', 'Id', 'INTEGER', 9, false),
        raw,
        makeField('KIND', 'Kind', 'VARCHAR', 20, true),
        makeField('FIXED', 'Fixed', 'BINARY', 5, true),
        makeField('VARIABLE', 'Variable', 'VARBINARY', 5, true),
        makeField('BLOBVALUE', 'Blob', 'BLOB', 0, true),
        makeField('NOTE', 'Note', 'CLOB', 0, true),
        makeField('BITS', 'Bits', 'VARCHAR FOR BIT DATA', 20, true),
      ];
      table.keys = [{ id: 'PK', type: 'PK', fields: ['ID'] }];
      const form = newFunction('FORM', table, 'XF200');
      form.attributes.KeyFields = 'ID;RAW;FIXED;VARIABLE;BLOBVALUE;NOTE;BITS';
      form.fields.push(
        ...['RAW', 'KIND', 'FIXED', 'VARIABLE', 'BLOBVALUE', 'NOTE', 'BITS'].map((id) => ({
          source: 'T.' + id,
          caption: '',
          options: '',
          visible: true,
        })),
      );
      form.scripts.push(
        script(
          'verify-bytea',
          'AC',
          `var fieldBytes=T_RAW.getValue();
var mapBytes=instance.returnMap.get('RAW');
if(!(fieldBytes instanceof Int8Array)||fieldBytes!==mapBytes||fieldBytes.length!==3||fieldBytes[0]!==0||fieldBytes[1]!==-1||fieldBytes[2]!==-128)throw Error('AC did not receive the field BYTEA array by identity and content.');
instance.returnMap.put('AC_FIELD_MAP_IDENTICAL',fieldBytes===mapBytes);
instance.returnMap.put('AC_BYTES_NATIVE',fieldBytes instanceof Int8Array);
instance.returnMap.put('AC_BYTES_CONTENT',Array.from(fieldBytes).join(','));`,
        ),
      );
      const caller = newFunction('CALLER', table, 'XF000');
      caller.table = '';
      caller.scripts = [
        script(
          'call',
          'execute',
          `instance.callFunction('FORM');
var parentBytes=instance.returnMap.get('RAW');
if(!(parentBytes instanceof Int8Array)||parentBytes.length!==3||parentBytes[0]!==0||parentBytes[1]!==-1||parentBytes[2]!==-128)throw Error('Parent did not receive native BYTEA bytes.');
instance.returnMap.put('PARENT_BYTES_NATIVE',parentBytes instanceof Int8Array);
instance.returnMap.put('PARENT_BYTES_CONTENT',Array.from(parentBytes).join(','));`,
        ),
      ];
      doc.tables.push(table);
      doc.functions.push(form, caller);
    });
    try {
      const done = await h.reply(await h.start('CALLER'), {
        action: 'save',
        values: {
          'T.ID': '1',
          'T.RAW': 'AP+A',
          'T.KIND': 'bin',
          'T.FIXED': null,
          'T.VARIABLE': null,
          'T.BLOBVALUE': null,
          'T.NOTE': 'memo',
          'T.BITS': 'Yml0LWRhdGE=',
        },
        binaryInputs: ['T.RAW'],
      });
      expect(done.status, done.error ?? done.pending?.dialog.message).toBe('completed');
      expect(done.result).toMatchObject({
        RAW: { $xteaBytes: 'AP+A' },
        FIXED: '',
        VARIABLE: '',
        BLOBVALUE: '',
        NOTE: 'memo',
        BITS: 'Yml0LWRhdGE=',
        AC_FIELD_MAP_IDENTICAL: true,
        AC_BYTES_NATIVE: true,
        AC_BYTES_CONTENT: '0,-1,-128',
        PARENT_BYTES_NATIVE: true,
        PARENT_BYTES_CONTENT: '0,-1,-128',
      });
    } finally {
      await h.close();
    }
  },
);

test.each(
  ['BINARY', 'VARBINARY', 'BLOB'].flatMap((type) =>
    [false, true].map((imported) => ({ type, imported })),
  ),
)(
  'U7 row 6: non-null $type key preserves the native Blob/String getter failure (imported=$imported; XF200.java:3136–3163; XFUtility.java:6649–6673)',
  async ({ type, imported }) => {
    const h = createHarness('U7BinaryKeyCast' + type + imported, imported, (doc) => {
      const table = newTable('T', 'Record');
      table.fields = [
        makeField('ID', 'Id', 'INTEGER', 9, false),
        makeField('DATA', 'Data', type, type === 'BLOB' ? 0 : 5, true),
      ];
      table.keys = [{ id: 'PK', type: 'PK', fields: ['ID'] }];
      const form = newFunction('FORM', table, 'XF200');
      form.attributes.KeyFields = 'ID;DATA';
      form.fields.push({ source: 'T.DATA', caption: '', options: '', visible: true });
      doc.tables.push(table);
      doc.functions.push(form);
    });
    try {
      const failed = await h.reply(await h.start('FORM'), {
        action: 'save',
        values: { 'T.ID': '1', 'T.DATA': 'AQID' },
        binaryInputs: ['T.DATA'],
      });
      expect(failed.status).toBe('completed');
      expect(failed.result?.RETURN_CODE).toBe('99');
      expect(failed.pending).toBeUndefined();
      expect(h.rows('T')).toHaveLength(0);
    } finally {
      await h.close();
    }
  },
);

test.each([false, true])(
  'U7 row 7: a dynamic numeric list returns its XFTextField backing value after a setter (imported=%s; XF200.java:2790–2801; XFUtility.java:4975–5018,5067–5084,5144–5175)',
  async (imported) => {
    const h = createHarness('U7DynamicNumericList' + imported, imported, (doc) => {
      const table = newTable('T', 'Record');
      table.fields = [
        makeField('ID', 'Id', 'INTEGER', 9, false),
        makeField('AMOUNT', 'Amount', 'BIGINT', 19, false),
        makeField('FLOAT_AMOUNT', 'Float amount', 'DOUBLE', 18, false, 2),
      ];
      table.keys = [{ id: 'PK', type: 'PK', fields: ['ID'] }];
      table.scripts = [
        script(
          'bc',
          'BC',
          `T_AMOUNT.setValueList(['1','2','3']);T_AMOUNT.setValue('003');
T_FLOAT_AMOUNT.setValueList(['1.236','1','2']);T_FLOAT_AMOUNT.setValue('1.236');
if(T_FLOAT_AMOUNT.getValue()!==1.24)throw Error('FLOAT dynamic-list getter did not use scale-2 backing text');`,
        ),
        script(
          'ac',
          'AC',
          `instance.returnMap.put('AC_AMOUNT',T_AMOUNT.getValue());instance.returnMap.put('AC_FLOAT_AMOUNT',T_FLOAT_AMOUNT.getValue());`,
        ),
      ];
      const form = newFunction('FORM', table, 'XF200');
      form.attributes.KeyFields = 'ID;AMOUNT;FLOAT_AMOUNT';
      doc.tables.push(table);
      doc.functions.push(form);
    });
    try {
      const done = await h.reply(await h.start('FORM'), {
        action: 'save',
        values: { 'T.ID': '1', 'T.AMOUNT': '10', 'T.FLOAT_AMOUNT': '10' },
      });
      expect(done.status, done.error ?? done.pending?.dialog.message).toBe('completed');
      expect(done.result).toMatchObject({
        AMOUNT: 3,
        AC_AMOUNT: 3,
        FLOAT_AMOUNT: 1.24,
        AC_FLOAT_AMOUNT: 1.24,
      });
      expect(Number(h.rows('T')[0]!.FLOAT_AMOUNT)).toBe(1.236);
    } finally {
      await h.close();
    }
  },
);

test.each([false, true])(
  'U7 row 7 follow-up: dynamic FLOAT selection is rebound before save and keeps raw persistence (imported=%s; XFUtility.java:302–355,5067–5084,5144–5194)',
  async (imported) => {
    const h = createHarness('U7FloatRebindSelection' + imported, imported, (doc) => {
      const table = newTable('T', 'Record');
      table.fields = [
        makeField('ID', 'Id', 'INTEGER', 9, false),
        makeField('FLOAT_AMOUNT', 'Float amount', 'DOUBLE', 18, false, 2),
      ];
      table.keys = [{ id: 'PK', type: 'PK', fields: ['ID'] }];
      table.scripts = [
        script(
          'bc',
          'BC',
          `if(instance.returnMap.get('FLOAT_CANDIDATES_READY')==null){T_FLOAT_AMOUNT.setValueList(['1.236','2.345']);T_FLOAT_AMOUNT.setValue('1.236');instance.returnMap.put('FLOAT_CANDIDATES_READY',true);if(T_FLOAT_AMOUNT.getValue()!==1.24)throw Error('initial dynamic FLOAT getter mismatch');}
else {if(T_FLOAT_AMOUNT.getValue()!==2.35)throw Error('pre-save dynamic FLOAT getter mismatch: '+T_FLOAT_AMOUNT.getValue());instance.returnMap.put('PRE_SAVE_FLOAT_AMOUNT',T_FLOAT_AMOUNT.getValue());}`,
        ),
        script('ac', 'AC', `instance.returnMap.put('AC_FLOAT_AMOUNT',T_FLOAT_AMOUNT.getValue());`),
      ];
      const form = newFunction('FORM', table, 'XF200');
      form.attributes.KeyFields = 'ID;FLOAT_AMOUNT';
      doc.tables.push(table);
      doc.functions.push(form);
    });
    try {
      const initial = await h.start('FORM');
      expect(keyComboDialog(initial).values['T.FLOAT_AMOUNT']).toBe('1.236');
      const done = await h.reply(initial, {
        action: 'save',
        values: { ...keyComboDialog(initial).values, 'T.ID': '1', 'T.FLOAT_AMOUNT': '2.345' },
      });
      expect(done.status, done.error ?? done.pending?.dialog.message).toBe('completed');
      expect(done.result).toMatchObject({
        FLOAT_AMOUNT: 2.35,
        PRE_SAVE_FLOAT_AMOUNT: 2.35,
        AC_FLOAT_AMOUNT: 2.35,
      });
      expect(Number(h.rows('T')[0]!.FLOAT_AMOUNT)).toBe(2.345);
    } finally {
      await h.close();
    }
  },
);

test.each([false, true])(
  'U7 row 7 follow-up: public FLOAT setter conversion preserves DECIMAL/NUMERIC storage and negative zero (imported=%s; XFUtility.java:179–209,302–355,5067–5084,5144–5194)',
  async (imported) => {
    const h = createHarness('U7FloatComponentFormatting' + imported, imported, (doc) => {
      const table = newTable('T', 'Record');
      const exponent = makeField('FLOAT_EXPONENT', 'Float exponent', 'DOUBLE', 18, true, 2);
      exponent.virtual = true;
      exponent.attributes.TypeOptions = 'VIRTUAL';
      const upperExponent = makeField(
        'FLOAT_UPPER_EXPONENT',
        'Float upper exponent',
        'DOUBLE',
        18,
        true,
        2,
      );
      upperExponent.virtual = true;
      upperExponent.attributes.TypeOptions = 'VIRTUAL';
      const zipno = makeField('FLOAT_ZIPNO', 'Float ZIPNO', 'DOUBLE', 18, true, 2);
      zipno.virtual = true;
      zipno.attributes.TypeOptions = 'VIRTUAL,ZIPNO';
      const decimal = makeField('FLOAT_DECIMAL', 'Float decimal', 'DECIMAL', 31, true, 2);
      const numeric = makeField('FLOAT_NUMERIC', 'Float numeric', 'NUMERIC', 31, true, 2);
      const negativeZero = makeField(
        'FLOAT_NEGATIVE_ZERO',
        'Float negative zero',
        'DOUBLE',
        18,
        true,
        2,
      );
      negativeZero.virtual = true;
      negativeZero.attributes.TypeOptions = 'VIRTUAL';
      table.fields = [
        makeField('ID', 'Id', 'INTEGER', 9, false),
        exponent,
        upperExponent,
        zipno,
        decimal,
        numeric,
        negativeZero,
      ];
      table.keys = [{ id: 'PK', type: 'PK', fields: ['ID'] }];
      table.scripts = [
        script(
          'bc',
          'BC',
          `T_FLOAT_EXPONENT.setValueList(['1e3','0']);T_FLOAT_EXPONENT.setValue('1e3');
T_FLOAT_UPPER_EXPONENT.setValueList(['1E3','0']);T_FLOAT_UPPER_EXPONENT.setValue('1E3');
T_FLOAT_ZIPNO.setValueList(['1234567','0']);T_FLOAT_ZIPNO.setValue('1234567');
T_FLOAT_DECIMAL.setValueList(['9007199254740993.25','0']);T_FLOAT_DECIMAL.setValue('9007199254740993.25');
T_FLOAT_NUMERIC.setValueList(['9007199254740993.25','0']);T_FLOAT_NUMERIC.setValue('9007199254740993.25');
T_FLOAT_NEGATIVE_ZERO.setValueList(['-0.0','0.0']);T_FLOAT_NEGATIVE_ZERO.setValue(-0);
var rejected=false;try{T_FLOAT_EXPONENT.setValue('1e-4');}catch(e){rejected=true;}
if(!rejected)throw Error('FLOAT public setter accepted lowercase exponent after getStringNumber');
if(T_FLOAT_EXPONENT.getValue()!==13)throw Error('lowercase FLOAT exponent getter mismatch: '+T_FLOAT_EXPONENT.getValue());
if(T_FLOAT_UPPER_EXPONENT.getValue()!==1000)throw Error('uppercase FLOAT exponent getter mismatch: '+T_FLOAT_UPPER_EXPONENT.getValue());
if(T_FLOAT_ZIPNO.getValue()!==0)throw Error('FLOAT ZIPNO getter mismatch: '+T_FLOAT_ZIPNO.getValue());
if(!Object.is(T_FLOAT_NEGATIVE_ZERO.getValue(),-0))throw Error('numeric negative-zero setter lost its sign');`,
        ),
        script(
          'ac',
          'AC',
          `instance.returnMap.put('AC_FLOAT_EXPONENT',T_FLOAT_EXPONENT.getValue());
instance.returnMap.put('AC_FLOAT_UPPER_EXPONENT',T_FLOAT_UPPER_EXPONENT.getValue());
instance.returnMap.put('AC_FLOAT_ZIPNO',T_FLOAT_ZIPNO.getValue());
instance.returnMap.put('AC_FLOAT_DECIMAL',T_FLOAT_DECIMAL.getValue());
instance.returnMap.put('AC_FLOAT_NUMERIC',T_FLOAT_NUMERIC.getValue());
instance.returnMap.put('AC_FLOAT_NEGATIVE_ZERO',Object.is(T_FLOAT_NEGATIVE_ZERO.getValue(),-0));`,
        ),
      ];
      const form = newFunction('FORM', table, 'XF200');
      form.attributes.KeyFields =
        'ID;FLOAT_EXPONENT;FLOAT_UPPER_EXPONENT;FLOAT_ZIPNO;FLOAT_DECIMAL;FLOAT_NUMERIC;FLOAT_NEGATIVE_ZERO';
      doc.tables.push(table);
      doc.functions.push(form);
    });
    try {
      const initial = await h.start('FORM');
      const done = await h.reply(initial, {
        action: 'save',
        values: { ...keyComboDialog(initial).values, 'T.ID': '1' },
      });
      expect(done.status, done.error ?? done.pending?.dialog.message).toBe('completed');
      const exactDecimal = '9007199254740993.25';
      expect(done.result).toMatchObject({
        FLOAT_EXPONENT: 13,
        AC_FLOAT_EXPONENT: 13,
        FLOAT_UPPER_EXPONENT: 1000,
        AC_FLOAT_UPPER_EXPONENT: 1000,
        FLOAT_DECIMAL: Number(exactDecimal),
        AC_FLOAT_DECIMAL: Number(exactDecimal),
        FLOAT_NUMERIC: Number(exactDecimal),
        AC_FLOAT_NUMERIC: Number(exactDecimal),
        AC_FLOAT_NEGATIVE_ZERO: true,
      });
      expect(done.result?.FLOAT_ZIPNO).toBe(done.result?.AC_FLOAT_ZIPNO);
      expect(done.result?.FLOAT_ZIPNO).toBe(0);
      expect(h.rows('T')[0]).toMatchObject({
        FLOAT_DECIMAL: exactDecimal,
        FLOAT_NUMERIC: exactDecimal,
      });
    } finally {
      await h.close();
    }
  },
);

test.each([false, true])(
  'U7 row 7 follow-up: raw dynamic exponent candidate uses native getter text and persists unrounded (imported=%s; XFUtility.java:302–355,5067–5084,5144–5194)',
  async (imported) => {
    const h = createHarness('U7FloatExponentCandidate' + imported, imported, (doc) => {
      const table = newTable('T', 'Record');
      table.fields = [
        makeField('ID', 'Id', 'INTEGER', 9, false),
        makeField('FLOAT_AMOUNT', 'Float amount', 'DOUBLE', 18, false, 2),
      ];
      table.keys = [{ id: 'PK', type: 'PK', fields: ['ID'] }];
      table.scripts = [
        script(
          'bc',
          'BC',
          `if(instance.returnMap.get('FLOAT_CANDIDATES_READY')==null){T_FLOAT_AMOUNT.setValueList(['1.236','1e-4']);T_FLOAT_AMOUNT.setValue('1.236');instance.returnMap.put('FLOAT_CANDIDATES_READY',true);}
else {if(T_FLOAT_AMOUNT.getValue()!==0)throw Error('raw exponent candidate getter mismatch: '+T_FLOAT_AMOUNT.getValue());instance.returnMap.put('PRE_SAVE_FLOAT_AMOUNT',T_FLOAT_AMOUNT.getValue());}`,
        ),
        script('ac', 'AC', `instance.returnMap.put('AC_FLOAT_AMOUNT',T_FLOAT_AMOUNT.getValue());`),
      ];
      const form = newFunction('FORM', table, 'XF200');
      form.attributes.KeyFields = 'ID;FLOAT_AMOUNT';
      doc.tables.push(table);
      doc.functions.push(form);
    });
    try {
      const initial = await h.start('FORM');
      const done = await h.reply(initial, {
        action: 'save',
        values: { ...keyComboDialog(initial).values, 'T.ID': '1', 'T.FLOAT_AMOUNT': '1e-4' },
      });
      expect(done.status, done.error ?? done.pending?.dialog.message).toBe('completed');
      expect(done.result).toMatchObject({
        FLOAT_AMOUNT: 0,
        PRE_SAVE_FLOAT_AMOUNT: 0,
        AC_FLOAT_AMOUNT: 0,
      });
      expect(Number(h.rows('T')[0]!.FLOAT_AMOUNT)).toBe(0.0001);
    } finally {
      await h.close();
    }
  },
);

test.each([false, true])(
  'U7 row 7: numeric NBSP dynamic FLOAT candidate passes unchanged form validation (imported=%s; XFUtility.java:179–209,302–355,5067–5084,5144–5194)',
  async (imported) => {
    const nbsp = '\u00a01.236';
    const h = createHarness('U7VirtualNbspFloat' + imported, imported, (doc) => {
      const table = newTable('T', 'Record');
      const value = makeField('FLOAT_NBSP', 'Float NBSP', 'DOUBLE', 18, true, 2);
      value.virtual = true;
      value.attributes.TypeOptions = 'VIRTUAL';
      table.fields = [makeField('ID', 'Id', 'INTEGER', 9, false), value];
      table.keys = [{ id: 'PK', type: 'PK', fields: ['ID'] }];
      table.scripts = [
        script(
          'bc',
          'BC',
          `if(instance.returnMap.get('NBSP_CANDIDATES_READY')==null){T_FLOAT_NBSP.setValueList([${JSON.stringify(nbsp)},'2.345']);T_FLOAT_NBSP.setValue('2.345');instance.returnMap.put('NBSP_CANDIDATES_READY',true);}
else {if(T_FLOAT_NBSP.getValue()!==1.24)throw Error('Numeric NBSP FLOAT getter mismatch: '+T_FLOAT_NBSP.getValue());instance.returnMap.put('PRE_SAVE_FLOAT_NBSP',T_FLOAT_NBSP.getValue());}`,
        ),
        script('ac', 'AC', `instance.returnMap.put('AC_FLOAT_NBSP',T_FLOAT_NBSP.getValue());`),
      ];
      const form = newFunction('FORM', table, 'XF200');
      form.attributes.KeyFields = 'ID;FLOAT_NBSP';
      doc.tables.push(table);
      doc.functions.push(form);
    });
    try {
      const done = await h.reply(await h.start('FORM'), {
        action: 'save',
        values: { 'T.ID': '1', 'T.FLOAT_NBSP': nbsp },
      });
      expect(done.status, done.error ?? done.pending?.dialog.message).toBe('completed');
      expect(done.result).toMatchObject({
        FLOAT_NBSP: 1.24,
        PRE_SAVE_FLOAT_NBSP: 1.24,
        AC_FLOAT_NBSP: 1.24,
      });
      expect(h.rows('T')).toHaveLength(1);
    } finally {
      await h.close();
    }
  },
);

test.each([false, true])(
  '4704381258: fixed numeric selector getters parse their codes like the INSERT Map (imported=%s; XF200.java:2896,3136–3153)',
  async (imported) => {
    const h = createHarness('U7FixedSelectorNumericCodes' + imported, imported, (doc) => {
      const table = newTable('T', 'Record');
      const infinity = virtual(
        makeField('INF', 'Infinity', 'DOUBLE', 15, false, 2),
        'BOOLEAN(Infinity;1)',
      );
      const exponent = virtual(
        makeField('EXP', 'Exponent', 'DOUBLE', 15, false, 2),
        'BOOLEAN(1e3;1)',
      );
      table.fields = [makeField('ID', 'Id', 'INTEGER', 9, false), infinity, exponent];
      table.keys = [{ id: 'PK', type: 'PK', fields: ['ID'] }];
      table.scripts = [
        script(
          'ac',
          'AC',
          `const inf=T_INF.getValue(),exp=T_EXP.getValue();if(inf!==Infinity||exp!==1000)throw Error('fixed numeric selector getter mismatch');instance.returnMap.put('AC_INF',inf);instance.returnMap.put('AC_EXP',exp);`,
        ),
      ];
      const form = newFunction('FORM', table, 'XF200');
      form.attributes.KeyFields = 'ID;INF;EXP';
      addScreenField(form, table, 'INF');
      addScreenField(form, table, 'EXP');
      doc.tables.push(table);
      doc.functions.push(form);
    });
    try {
      const initial = await h.start('FORM');
      const choices = keyComboDialog(initial).choices;
      const infinity = choices['T.INF']!.items[0]!.value;
      const exponent = choices['T.EXP']!.items[0]!.value;
      expect(infinity).toBe('Infinity');
      expect(exponent).toBe('1e3');
      const done = await h.reply(initial, {
        action: 'save',
        values: { 'T.ID': '1', 'T.INF': infinity, 'T.EXP': exponent },
        recordChoiceItems: { 'T.INF': 0, 'T.EXP': 0 },
      });
      expect(done.status, done.error ?? done.pending?.dialog.message).toBe('completed');
      expect(done.result?.AC_INF).toBe(done.result?.INF);
      expect(done.result?.EXP).toBe(1000);
      expect(done.result?.AC_EXP).toBe(done.result?.EXP);
    } finally {
      await h.close();
    }
  },
);

test.each([false, true])(
  '4704381375: EDIT-loaded DOUBLE keeps its numeric origin when BU adds a dynamic list (imported=%s; XFUtility.java:179–209,302–355,1056–1098)',
  async (imported) => {
    const h = createHarness('U7LoadedDoubleValueList' + imported, imported, (doc) => {
      const table = newTable('T', 'Record');
      table.fields = [
        makeField('ID', 'Id', 'INTEGER', 9, false),
        makeField('AMOUNT', 'Amount', 'DOUBLE', 18, true, 7),
      ];
      table.keys = [{ id: 'PK', type: 'PK', fields: ['ID'] }];
      table.scripts = [
        script(
          'bu',
          'BU',
          `T_AMOUNT.setValueList(['1e-7','0']);instance.returnMap.put('BU_AMOUNT',T_AMOUNT.getValue());`,
        ),
      ];
      const form = newFunction('FORM', table, 'XF200');
      form.attributes.KeyFields = 'ID';
      addScreenField(form, table, 'AMOUNT');
      doc.tables.push(table);
      doc.functions.push(form);
    });
    try {
      h.insertDatabaseRow('T', { ID: '1', AMOUNT: '1e-7' });
      const original = h.rows('T')[0]!.AMOUNT;
      const edit = await h.start('FORM', { INSTANCE_MODE: 'EDIT', 'T.ID': '1' });
      const saved = await h.reply(edit, { action: 'save', values: { 'T.ID': '1' } });
      expect(saved.status, saved.error ?? saved.pending?.dialog.message).toBe('completed');
      expect(saved.result?.BU_AMOUNT).toBe(1e-7);
      expect(h.rows('T')[0]!.AMOUNT).toBe(original);
      expect(Number(h.rows('T')[0]!.AMOUNT)).toBe(1e-7);
    } finally {
      await h.close();
    }
  },
);

test.each([false, true])(
  '4704474345: ADD-prefilled dynamic DOUBLE keeps literal text conversion without a key (imported=%s; XFUtility.java:179–209,302–355,1056–1098)',
  async (imported) => {
    const h = createHarness('U7AddPrefilledDoubleValueList' + imported, imported, (doc) => {
      const table = newTable('T', 'Record');
      table.fields = [
        makeField('ID', 'Id', 'INTEGER', 9, false),
        makeField('AMOUNT', 'Amount', 'DOUBLE', 18, true, 7),
      ];
      table.keys = [{ id: 'PK', type: 'PK', fields: ['ID'] }];
      table.scripts = [
        script(
          'bc',
          'BC',
          `T_AMOUNT.setValueList(['1e3','13']);const value=T_AMOUNT.getValue();if(value!==13)throw Error('ADD prefill must keep text-field conversion');instance.returnMap.put('BC_AMOUNT',value);`,
        ),
        script('ac', 'AC', `instance.returnMap.put('AC_AMOUNT',T_AMOUNT.getValue());`),
      ];
      const form = newFunction('FORM', table, 'XF200');
      form.attributes.KeyFields = 'ID';
      addScreenField(form, table, 'AMOUNT');
      doc.tables.push(table);
      doc.functions.push(form);
    });
    try {
      const initial = await h.start('FORM', { 'T.AMOUNT': '1e3' });
      const dialog = initial.pending!.dialog as RecordDialog;
      expect(dialog.mode).toBe('ADD');
      expect(dialog.values['T.AMOUNT']).toBe('1e3');
      const saved = await h.reply(initial, { action: 'save', values: { 'T.ID': '1' } });
      expect(saved.status, saved.error ?? saved.pending?.dialog.message).toBe('completed');
      expect(saved.result?.BC_AMOUNT).toBe(13);
      expect(saved.result?.AC_AMOUNT).toBe(13);
    } finally {
      await h.close();
    }
  },
);

test.each([false, true])(
  '4704584975: synchronous applicationRecord marks the fetched row before AR dynamic-list getter copy (imported=%s)',
  async (imported) => {
    const h = createHarness('U7SyncReadDoubleValueList' + imported, imported, (doc) => {
      const table = newTable('T', 'Record');
      table.fields = [
        makeField('ID', 'Id', 'INTEGER', 9, false),
        makeField('AMOUNT', 'Amount', 'DOUBLE', 18, true, 7),
        makeField('COPY', 'Copy', 'DOUBLE', 18, true, 7),
      ];
      table.keys = [{ id: 'PK', type: 'PK', fields: ['ID'] }];
      const form = newFunction('FORM', table, 'XF200');
      form.attributes.KeyFields = 'ID';
      addScreenField(form, table, 'AMOUNT');
      addScreenField(form, table, 'COPY');
      form.scripts = [
        script(
          'ar',
          'AR',
          `T_AMOUNT.setValueList(['1e-7','0']);T_COPY.setValue(T_AMOUNT.getValue());`,
        ),
      ];
      doc.tables.push(table);
      doc.functions.push(form);
    });
    try {
      h.insertDatabaseRow('T', { ID: '1', AMOUNT: '1e-7', COPY: '0' });
      const result = h.store.applicationRecord(h.projectId, 'FORM', { ID: '1' });
      expect(result.values['T.COPY']).toBe('1.0E-7');
    } finally {
      await h.close();
    }
  },
);

test.each([false, true])(
  '4704584975: synchronous applicationRecord marks a fetched reference row before AR dynamic-list getter copy (imported=%s)',
  async (imported) => {
    const h = createHarness('U7SyncReadReferenceDoubleList' + imported, imported, (doc) => {
      const reference = newTable('R', 'Reference');
      reference.fields = [
        makeField('ID', 'Id', 'INTEGER', 9, false),
        makeField('AMOUNT', 'Amount', 'DOUBLE', 18, true, 7),
      ];
      reference.keys = [{ id: 'PK', type: 'PK', fields: ['ID'] }];
      const table = newTable('T', 'Record');
      table.fields = [
        makeField('ID', 'Id', 'INTEGER', 9, false),
        makeField('REF', 'Reference', 'INTEGER', 9, true),
        makeField('COPY', 'Copy', 'DOUBLE', 18, true, 7),
      ];
      table.keys = [{ id: 'PK', type: 'PK', fields: ['ID'] }];
      table.references = [
        {
          id: 'R_REF',
          target: reference.id,
          alias: 'R',
          fields: ['REF'],
          targetFields: ['ID'],
          displayFields: ['AMOUNT'],
          enforce: false,
          attributes: {},
        },
      ];
      const form = newFunction('FORM', table, 'XF200');
      form.attributes.KeyFields = 'ID';
      addScreenField(form, table, 'COPY');
      form.fields.push({ source: 'R.AMOUNT', caption: '', options: '', visible: true });
      form.scripts = [
        script('br-reference', 'AR', `R_AMOUNT.setValue('2');`, 'BR(R)'),
        script(
          'ar-reference',
          'AR',
          `R_AMOUNT.setValueList(['1e-7','0']);T_COPY.setValue(R_AMOUNT.getValue());`,
          'AR(R)',
        ),
      ];
      doc.tables.push(table, reference);
      doc.functions.push(form);
    });
    try {
      h.insertDatabaseRow('R', { ID: '1', AMOUNT: '1e-7' });
      h.insertDatabaseRow('T', { ID: '1', REF: '1', COPY: '0' });
      const result = h.store.applicationRecord(h.projectId, 'FORM', { ID: '1' });
      expect(result.values['T.COPY']).toBe('1.0E-7');
    } finally {
      await h.close();
    }
  },
);

test.each([false, true])(
  'U7 row 8: an out-of-window FYEAR browser value uses the native blank-item setter (imported=%s; XFUtility.java:6010–6036,6062–6064,6083–6102)',
  async (imported) => {
    const h = createHarness('U7FYearHttp' + imported, imported, (doc) => {
      const table = newTable('YEAR_ROW', 'Year');
      const fiscal = makeField('YEAR_KEY', 'Fiscal year', 'CHAR', 4, false);
      fiscal.attributes.TypeOptions = 'FYEAR';
      table.fields = [makeField('ID', 'ID', 'INTEGER', 9, false), fiscal];
      table.keys = [{ id: 'PK', type: 'PK', fields: ['ID'] }];
      table.scripts = [
        script('ac', 'AC', `instance.returnMap.put('AC_YEAR', YEAR_ROW_YEAR_KEY.getValue());`),
      ];
      const form = newFunction('YEAR_FORM', table, 'XF200');
      form.attributes.KeyFields = 'ID;YEAR_KEY';
      const caller = newFunction('YEAR_CALLER', table, 'XF000');
      caller.table = '';
      caller.scripts = [
        script(
          'call',
          'execute',
          `
      var op=instance.createTableOperator('Insert','YEAR_ROW');
      op.addValue('ID', 50);op.addValue('YEAR_KEY','2026');op.execute();
      instance.callFunction('YEAR_FORM');
      instance.returnMap.put('CALLER_YEAR', instance.returnMap.get('YEAR_KEY'));
    `,
        ),
      ];
      doc.tables.push(table);
      doc.functions.push(form, caller);
    });
    try {
      const done = await h.reply(await h.start('YEAR_CALLER'), {
        action: 'save',
        values: { 'YEAR_ROW.ID': '1', 'YEAR_ROW.YEAR_KEY': '1000' },
      });
      expect(done.status).toBe('waiting');
      expect(done.pending?.dialog.message).toBe('Fiscal yearを入力してください。');
      expect(done.commits).toBe(0);
    } finally {
      await h.close();
    }
  },
);

test.each([false, true])(
  'U7 row 9: DATE INSERT keys reflect the lenient XFDateField calendar state (imported=%s; XF200.java:2909–2911,3155–3161; XFUtility.java:2483–2529,2556–2564,3458–3464,3474–3497)',
  async (imported) => {
    const h = createHarness('U7VirtualDate' + imported, imported, (doc) => {
      const table = newTable('T', 'Record');
      const date = makeField('DATE_KEY', 'Date key', 'DATE', 10, false);
      date.virtual = true;
      date.attributes.TypeOptions = 'VIRTUAL';
      const emptyDate = makeField('EMPTY_DATE', 'Empty date', 'DATE', 10, true);
      emptyDate.virtual = true;
      emptyDate.attributes.TypeOptions = 'VIRTUAL';
      const slashDate = makeField('SLASH_DATE', 'Slash date', 'DATE', 10, false);
      slashDate.virtual = true;
      slashDate.attributes.TypeOptions = 'VIRTUAL';
      table.fields = [makeField('ID', 'ID', 'INTEGER', 9, false), date, emptyDate, slashDate];
      table.keys = [{ id: 'PK', type: 'PK', fields: ['ID'] }];
      table.scripts = [
        script(
          'ac',
          'AC',
          `instance.returnMap.put('AC_DATE',instance.returnMap.get('DATE_KEY'));instance.returnMap.put('AC_EMPTY_DATE',instance.returnMap.get('EMPTY_DATE'));instance.returnMap.put('AC_SLASH_DATE',instance.returnMap.get('SLASH_DATE'));`,
        ),
      ];
      const form = newFunction('FORM', table, 'XF200');
      form.attributes.KeyFields = 'ID;DATE_KEY;EMPTY_DATE;SLASH_DATE';
      doc.tables.push(table);
      doc.functions.push(form);
    });
    try {
      const done = await h.reply(await h.start('FORM'), {
        action: 'save',
        values: {
          'T.ID': '1',
          'T.DATE_KEY': '2026-02-30',
          'T.EMPTY_DATE': '',
          'T.SLASH_DATE': '2026/03/00',
        },
      });
      expect(done.status, done.error ?? done.pending?.dialog.message).toBe('completed');
      expect(done.result).toMatchObject({
        DATE_KEY: '2026-03-02',
        EMPTY_DATE: '',
        AC_DATE: '2026-03-02',
        AC_EMPTY_DATE: '',
        SLASH_DATE: '2026-02-28',
        AC_SLASH_DATE: '2026-02-28',
      });
    } finally {
      await h.close();
    }
  },
);

test.each([false, true])(
  'U7 row 9: impossible raw HTTP DATE remains rejected for a physical key (imported=%s; XF200.java:2909–2911; XFUtility.java:3458–3479)',
  async (imported) => {
    const h = createHarness('U7StrictHttpDate' + imported, imported, (doc) => {
      const table = newTable('T', 'Record');
      const date = makeField('DATE_KEY', 'Date key', 'DATE', 10, false);
      table.fields = [makeField('ID', 'ID', 'INTEGER', 9, false), date];
      table.keys = [{ id: 'PK', type: 'PK', fields: ['ID'] }];
      const form = newFunction('FORM', table, 'XF200');
      form.attributes.KeyFields = 'ID;DATE_KEY';
      doc.tables.push(table);
      doc.functions.push(form);
    });
    try {
      let state = await h.start('FORM');
      for (const date of ['2026-02-30', '2026/03/00']) {
        state = await h.reply(state, {
          action: 'save',
          values: { 'T.ID': '1', 'T.DATE_KEY': date },
        });
        expect(state.status).not.toBe('completed');
        expect(state.commits).toBe(0);
      }
      expect(h.rows('T')).toEqual([]);
    } finally {
      await h.close();
    }
  },
);

test.each([false, true])(
  'U7 row 12: NO_EDIT setter overflow refuses the INSERT before publication (imported=%s; XFUtility.java:212–246,1056–1072; XF200.java:3136–3144)',
  async (imported) => {
    const h = createHarness('U7MaskSetter' + imported, imported, (doc) => {
      const table = newTable('T', 'Record');
      const count = makeField('COUNT', 'Count', 'BIGINT', 19, true);
      count.attributes.TypeOptions = 'NO_EDIT';
      table.fields = [makeField('ID', 'ID', 'INTEGER', 9, false), count];
      table.keys = [{ id: 'PK', type: 'PK', fields: ['ID'] }];
      table.scripts = [script('bc', 'BC', `T_COUNT.setValue('2147483648');`)];
      const form = newFunction('FORM', table, 'XF200');
      form.attributes.KeyFields = 'ID;COUNT';
      doc.tables.push(table);
      doc.functions.push(form);
    });
    try {
      const done = await h.start('FORM');
      expect(done.status).toBe('completed');
      expect(done.result).toMatchObject({ RETURN_CODE: '99' });
      expect(done.commits).toBe(0);
      expect(h.rows('T')).toEqual([]);
    } finally {
      await h.close();
    }
  },
);

test.each([false, true])(
  'U7 row 12: NO_EDIT removes the sign before Java int parsing, so INT_MIN is refused (imported=%s; XFUtility.java:212–246)',
  async (imported) => {
    const h = createHarness('U7MaskIntMinimum' + imported, imported, (doc) => {
      const table = newTable('T', 'Record');
      const count = makeField('COUNT', 'Count', 'BIGINT', 19, true);
      count.attributes.TypeOptions = 'NO_EDIT';
      table.fields = [makeField('ID', 'ID', 'INTEGER', 9, false), count];
      table.keys = [{ id: 'PK', type: 'PK', fields: ['ID'] }];
      table.scripts = [script('bc', 'BC', `T_COUNT.setValue('-2147483648');`)];
      const form = newFunction('FORM', table, 'XF200');
      form.attributes.KeyFields = 'ID;COUNT';
      doc.tables.push(table);
      doc.functions.push(form);
    });
    try {
      const done = await h.start('FORM');
      expect(done.status).toBe('completed');
      expect(done.result).toMatchObject({ RETURN_CODE: '99' });
      expect(done.commits).toBe(0);
      expect(h.rows('T')).toEqual([]);
    } finally {
      await h.close();
    }
  },
);

test.each([false, true])(
  'U7 row 12: FLOAT without a DecimalFormat publishes the native getter zero (imported=%s; XFUtility.java:302–355,5054–5112; XF200.java:3136–3153)',
  async (imported) => {
    const h = createHarness('U7WideFloat' + imported, imported, (doc) => {
      const table = newTable('T', 'Record');
      const wide = makeField('WIDE', 'Wide float', 'DOUBLE', 20, true);
      wide.scale = 10;
      table.fields = [makeField('ID', 'ID', 'INTEGER', 9, false), wide];
      table.keys = [{ id: 'PK', type: 'PK', fields: ['ID'] }];
      table.scripts = [
        script('ac', 'AC', `instance.returnMap.put('AC_WIDE',instance.returnMap.get('WIDE'));`),
      ];
      const form = newFunction('FORM', table, 'XF200');
      form.attributes.KeyFields = 'ID;WIDE';
      doc.tables.push(table);
      doc.functions.push(form);
    });
    try {
      const done = await h.reply(await h.start('FORM'), {
        action: 'save',
        values: { 'T.ID': '1', 'T.WIDE': '123.4567890123' },
      });
      expect(done.status, done.error ?? done.pending?.dialog.message).toBe('completed');
      expect(done.result).toMatchObject({ WIDE: 0, AC_WIDE: 0 });
    } finally {
      await h.close();
    }
  },
);

test.each([false, true])(
  'U7 row 12: ZERO_SUPPRESS takes priority over HH_MM for large integer setters (imported=%s; XFUtility.java:212–284)',
  async (imported) => {
    const h = createHarness('U7ZeroSuppressHHMM' + imported, imported, (doc) => {
      const table = newTable('T', 'Record');
      const count = makeField('COUNT', 'Count', 'BIGINT', 19, true);
      count.attributes.TypeOptions = 'ZERO_SUPPRESS,HH_MM';
      table.fields = [makeField('ID', 'ID', 'INTEGER', 9, false), count];
      table.keys = [{ id: 'PK', type: 'PK', fields: ['ID'] }];
      table.scripts = [
        script(
          'bc',
          'BC',
          `T_COUNT.setValue('2147483648');if(T_COUNT.getValue()!==2147483648) throw Error('ZERO_SUPPRESS was not applied before HH_MM');`,
        ),
        script('ac', 'AC', `instance.returnMap.put('AC_COUNT',T_COUNT.getValue());`),
      ];
      const form = newFunction('FORM', table, 'XF200');
      form.attributes.KeyFields = 'ID';
      addScreenField(form, table, 'ID');
      addScreenField(form, table, 'COUNT');
      doc.tables.push(table);
      doc.functions.push(form);
    });
    try {
      const saved = await h.reply(await h.start('FORM'), {
        action: 'save',
        values: { 'T.ID': '1' },
      });
      expect(saved.status, saved.error ?? saved.pending?.dialog.message).toBe('completed');
      expect(saved.result).toMatchObject({ RETURN_CODE: '10', AC_COUNT: 2147483648 });
      expect(h.rows('T')).toHaveLength(1);
    } finally {
      await h.close();
    }
  },
);

test.each([false, true])(
  'U7 row 12: a standalone HH_MM integer setter retains its Java int range failure (imported=%s; XFUtility.java:212–284)',
  async (imported) => {
    const h = createHarness('U7HHMMIntRange' + imported, imported, (doc) => {
      const table = newTable('T', 'Record');
      const count = makeField('COUNT', 'Count', 'BIGINT', 19, true);
      count.attributes.TypeOptions = 'HH_MM';
      table.fields = [makeField('ID', 'ID', 'INTEGER', 9, false), count];
      table.keys = [{ id: 'PK', type: 'PK', fields: ['ID'] }];
      table.scripts = [script('bc', 'BC', `T_COUNT.setValue('2147483648');`)];
      const form = newFunction('FORM', table, 'XF200');
      form.attributes.KeyFields = 'ID;COUNT';
      doc.tables.push(table);
      doc.functions.push(form);
    });
    try {
      const failed = await h.start('FORM');
      expect(failed.status).toBe('completed');
      expect(failed.result).toMatchObject({ RETURN_CODE: '99' });
      expect(failed.commits).toBe(0);
      expect(h.rows('T')).toEqual([]);
    } finally {
      await h.close();
    }
  },
);

test.each([false, true])(
  'U7 row 11: public null KUBUN PROMPT_CALL setter clears its native code (imported=%s; XF200.java:2919–2921,3873–3923; XFUtility.java:1088–1098)',
  async (imported) => {
    const h = createHarness('U7PromptKubunNull' + imported, imported, (doc) => {
      const variants = newTable('VARIANTS', 'Variants');
      variants.fields = [
        makeField('IDUSERKUBUN', 'Category', 'CHAR', 8, false),
        makeField('KBUSERKUBUN', 'Code', 'CHAR', 8, false),
        makeField('TXUSERKUBUN', 'Label', 'VARCHAR', 20, false),
        makeField('SQLIST', 'Order', 'INTEGER', 9, false),
      ];
      variants.keys = [{ id: 'PK', type: 'PK', fields: ['IDUSERKUBUN', 'KBUSERKUBUN'] }];
      doc.attributes.UserVariantsTable = variants.id;
      const table = newTable('T', 'Record');
      const code = makeField('CODE', 'Code', 'VARCHAR', 8, true);
      code.attributes.TypeOptions = 'KUBUN(CATEGORY)';
      table.fields = [makeField('ID', 'ID', 'INTEGER', 9, false), code];
      table.keys = [{ id: 'PK', type: 'PK', fields: ['ID'] }];
      table.scripts = [
        script(
          'bc',
          'BC',
          `T_CODE.setValue('A');T_CODE.setValue(null);if(T_CODE.getValue()!=='') throw Error('KUBUN null setter did not clear value');`,
        ),
        script('ac', 'AC', `instance.returnMap.put('AC_CODE',instance.returnMap.get('CODE'));`),
      ];
      const form = newFunction('FORM', table, 'XF200');
      form.attributes.KeyFields = 'ID;CODE';
      form.fields.find((item) => item.source === 'T.CODE')!.options = 'PROMPT_CALL(LOOKUP)';
      const lookup = newFunction('LOOKUP', table, 'XF200');
      doc.tables.push(variants, table);
      doc.functions.push(newFunction('SEED_VARIANTS', variants, 'XF200'), form, lookup);
    });
    try {
      h.store.writeApplicationRecord(h.projectId, 'SEED_VARIANTS', 'create', {
        definitionRevision: 1,
        values: { IDUSERKUBUN: 'CATEGORY', KBUSERKUBUN: 'A', TXUSERKUBUN: 'Alpha', SQLIST: '1' },
      });
      const done = await h.reply(await h.start('FORM'), {
        action: 'save',
        values: { 'T.ID': '1' },
      });
      expect(done.status, done.error ?? done.pending?.dialog.message).toBe('completed');
      expect(done.result).toMatchObject({ CODE: '', AC_CODE: '' });
    } finally {
      await h.close();
    }
  },
);

test.each([false, true])(
  'U7 row 13: default text components return empty strings for null keys (imported=%s; XFUtility.java:843–876,1056–1122; XF200.java:2358–2440,3136–3163)',
  async (imported) => {
    const h = createHarness('U7DefaultTextKeys' + imported, imported, (doc) => {
      const table = newTable('T', 'Record');
      table.fields = [
        makeField('ID', 'ID', 'INTEGER', 9, false),
        makeField('FLAG', 'Flag', 'BOOLEAN', 1, true),
        makeField('NOTE', 'Note', 'CLOB', 0, true),
        makeField('BITS_CHAR', 'Fixed bits', 'CHAR FOR BIT DATA', 5, true),
        makeField('BITS_LONG', 'Long bits', 'LONG VARCHAR FOR BIT DATA', 0, true),
      ];
      table.keys = [{ id: 'PK', type: 'PK', fields: ['ID'] }];
      const form = newFunction('FORM', table, 'XF200');
      form.attributes.KeyFields = 'ID;FLAG;NOTE;BITS_CHAR;BITS_LONG';
      form.fields.push(
        ...table.fields.slice(1).map((field) => ({
          source: 'T.' + field.id,
          caption: '',
          options: '',
          visible: true,
        })),
      );
      doc.tables.push(table);
      doc.functions.push(form);
    });
    try {
      const done = await h.reply(await h.start('FORM'), {
        action: 'save',
        values: {
          'T.ID': '1',
          'T.FLAG': null,
          'T.NOTE': null,
          'T.BITS_CHAR': null,
          'T.BITS_LONG': null,
        },
      });
      expect(done.status, done.error ?? done.pending?.dialog.message).toBe('completed');
      expect(done.result).toMatchObject({ FLAG: '', NOTE: '', BITS_CHAR: '', BITS_LONG: '' });
    } finally {
      await h.close();
    }
  },
);

test.each([false, true])(
  'U7 row 10: YMONTH misses and MSEQ parse failures use native component values (imported=%s; XFUtility.java:179–209,5773–5922,6148–6262,1056–1072; XF200.java:3136–3144)',
  async (imported) => {
    const h = createHarness('U7CalendarComponents' + imported, imported, (doc) => {
      const table = newTable('T', 'Record');
      const yearMonth = makeField('YM', 'Year/month', 'CHAR', 6, true);
      yearMonth.attributes.TypeOptions = 'YMONTH';
      const numericYearMonth = makeField('YM_NUM', 'Numeric year/month', 'INTEGER', 6, true);
      numericYearMonth.attributes.TypeOptions = 'YMONTH';
      const seqBad = makeField('SEQ_BAD', 'Bad month sequence', 'INTEGER', 4, true);
      seqBad.attributes.TypeOptions = 'MSEQ';
      const seqEmpty = makeField('SEQ_EMPTY', 'Empty month sequence', 'INTEGER', 4, true);
      seqEmpty.attributes.TypeOptions = 'MSEQ';
      table.fields = [
        makeField('ID', 'ID', 'INTEGER', 9, false),
        yearMonth,
        numericYearMonth,
        seqBad,
        seqEmpty,
      ];
      table.keys = [{ id: 'PK', type: 'PK', fields: ['ID'] }];
      table.scripts = [
        script(
          'bc',
          'BC',
          `if(T_ID.getValue()===1){T_YM.setValue('202613');T_SEQ_BAD.setValue('abc');}`,
        ),
        script(
          'ac',
          'AC',
          `instance.returnMap.put('AC_YM',instance.returnMap.get('YM'));instance.returnMap.put('AC_YM_NUM',instance.returnMap.get('YM_NUM'));instance.returnMap.put('AC_SEQ_BAD',instance.returnMap.get('SEQ_BAD'));instance.returnMap.put('AC_SEQ_EMPTY',instance.returnMap.get('SEQ_EMPTY'));`,
        ),
      ];
      const form = newFunction('FORM', table, 'XF200');
      form.attributes.KeyFields = 'ID;YM;YM_NUM;SEQ_BAD;SEQ_EMPTY';
      doc.tables.push(table);
      doc.functions.push(form);
    });
    try {
      const done = await h.reply(await h.start('FORM'), {
        action: 'save',
        values: { 'T.ID': '1', 'T.YM_NUM': '202613', 'T.SEQ_EMPTY': '' },
      });
      expect(done.status, done.error ?? done.pending?.dialog.message).toBe('completed');
      expect(done.result).toMatchObject({
        YM: '',
        YM_NUM: 0,
        SEQ_BAD: 0,
        SEQ_EMPTY: 0,
        AC_YM: '',
        AC_YM_NUM: 0,
        AC_SEQ_BAD: 0,
        AC_SEQ_EMPTY: 0,
      });
    } finally {
      await h.close();
    }
  },
);

test.each([false, true])(
  'U7 row 10: out-of-range MSEQ index does not publish the raw carrier (imported=%s; XFUtility.java:6148–6262)',
  async (imported) => {
    const h = createHarness('U7MseqOutOfRange' + imported, imported, (doc) => {
      const table = newTable('T', 'Record');
      const seq = makeField('SEQ', 'Month sequence', 'INTEGER', 4, true);
      seq.attributes.TypeOptions = 'MSEQ';
      table.fields = [makeField('ID', 'ID', 'INTEGER', 9, false), seq];
      table.keys = [{ id: 'PK', type: 'PK', fields: ['ID'] }];
      const form = newFunction('FORM', table, 'XF200');
      form.attributes.KeyFields = 'ID;SEQ';
      doc.tables.push(table);
      doc.functions.push(form);
    });
    try {
      const done = await h.reply(await h.start('FORM'), {
        action: 'save',
        values: { 'T.ID': '1', 'T.SEQ': '13' },
      });
      expect(done.status, done.error ?? done.pending?.dialog.message).not.toBe('completed');
      expect(done.result).toBeUndefined();
      expect(h.rows('T')).toEqual([]);
    } finally {
      await h.close();
    }
  },
);

test.each([
  { visible: false, imported: false },
  { visible: true, imported: false },
  { visible: false, imported: true },
  { visible: true, imported: true },
])(
  'RV-u4-11: clearing a BYTEA attachment uses the extension setter (visible=$visible; imported=$imported; XF200.java:436–439,2868–2916,2924–2930; XFUtility.java:4000–4044,4076–4095)',
  async ({ visible, imported }) => {
    const h = createHarness(
      'U4AttachmentClear' + (imported ? 'Imported' : 'Authored') + (visible ? 'Visible' : 'Hidden'),
      imported,
      (doc) => {
        const table = newTable('ATTACHMENTS', 'Attachments');
        const file = makeField('FILE', 'File', 'BYTEA', 0, true);
        file.attributes.ByteaTypeField = 'EXT';
        const ext = makeField('EXT', 'Extension', 'CHAR', 8, false);
        ext.attributes.TypeOptions = 'VALUES(pdf;png)';
        table.fields = [makeField('ID', 'ID', 'INTEGER', 9, false), file, ext];
        table.keys = [{ id: 'PK', type: 'PK', fields: ['ID'] }];
        table.scripts = [
          script('ac', 'AC', `instance.returnMap.put('AC_EXT', ATTACHMENTS_EXT.getValue());`),
        ];
        const form = newFunction('ATTACH', table, 'XF200');
        form.attributes.KeyFields = 'ID;EXT';
        form.fields.find(({ source }) => source === 'ATTACHMENTS.EXT')!.visible = visible;
        doc.tables.push(table);
        doc.functions.push(form);
      },
    );
    try {
      const waiting = await h.start('ATTACH');
      const attached = await h.reply(waiting, {
        action: 'check',
        values: {
          ...keyComboDialog(waiting).values,
          'ATTACHMENTS.ID': '1',
          'ATTACHMENTS.FILE': 'QVE9PQ==',
        },
        binaryInputs: ['ATTACHMENTS.FILE'],
      });
      expect(keyComboDialog(attached).values).toMatchObject({
        'ATTACHMENTS.FILE': 'QVE9PQ==',
        'ATTACHMENTS.EXT': 'pdf',
      });
      const replaced = await h.reply(attached, {
        action: 'check',
        values: {
          ...keyComboDialog(attached).values,
          'ATTACHMENTS.FILE': 'QkI=',
          'ATTACHMENTS.EXT': 'png',
        },
        binaryInputs: ['ATTACHMENTS.FILE'],
      });
      expect(keyComboDialog(replaced).values).toMatchObject({
        'ATTACHMENTS.FILE': 'QkI=',
        'ATTACHMENTS.EXT': 'png',
      });
      const cleared = await h.reply(replaced, {
        action: 'check',
        values: {
          ...keyComboDialog(replaced).values,
          'ATTACHMENTS.FILE': null,
          'ATTACHMENTS.EXT': '',
        },
        binaryInputs: ['ATTACHMENTS.FILE'],
      });
      expect(keyComboDialog(cleared).values).toMatchObject({
        'ATTACHMENTS.FILE': null,
        'ATTACHMENTS.EXT': 'png',
      });
      // The normal browser SAVE echoes the whole draft, including a read-only EXT if present.
      const done = await h.reply(cleared, {
        action: 'save',
        values: keyComboDialog(cleared).values,
      });
      expect(done.status, done.error ?? done.pending?.dialog.message).toBe('completed');
      expect(done.result).toMatchObject({ ID: 1, EXT: 'png', AC_EXT: 'png' });
      expect(h.rows('ATTACHMENTS')).toMatchObject([{ ID: 1n, FILE: null, EXT: 'png'.padEnd(8) }]);
    } finally {
      await h.close();
    }
  },
);

test.each([false, true])(
  'RV-u4-11: a shared BYTEA companion follows the changed field through its scalar setter (imported=%s; XF200.java:436–439,2924–2930; XFUtility.java:4000–4044,4076–4095)',
  async (imported) => {
    const h = createHarness('U7SharedByteaCompanion' + imported, imported, (doc) => {
      const table = newTable('ATTACHMENTS', 'Attachments');
      const first = makeField('FILE_A', 'First file', 'BYTEA', 0, true);
      first.attributes.ByteaTypeField = 'EXT';
      const second = makeField('FILE_B', 'Second file', 'BYTEA', 0, true);
      second.attributes.ByteaTypeField = 'EXT';
      const ext = makeField('EXT', 'Extension', 'VARCHAR', 8, false);
      ext.attributes.TypeOptions = 'VALUES(pdf;pdf)';
      table.fields = [makeField('ID', 'ID', 'INTEGER', 9, false), first, second, ext];
      table.keys = [{ id: 'PK', type: 'PK', fields: ['ID'] }];
      const form = newFunction('ATTACH', table, 'XF200');
      form.attributes.KeyFields = 'ID;EXT';
      doc.tables.push(table);
      doc.functions.push(form);
    });
    try {
      let state = await h.start('ATTACH');
      state = await h.reply(state, {
        action: 'check',
        values: keyComboDialog(state).values,
        recordChoiceItems: { 'ATTACHMENTS.EXT': 1 },
      });
      expect(keyComboDialog(state).choiceItems).toMatchObject({ 'ATTACHMENTS.EXT': 1 });

      state = await h.reply(state, {
        action: 'check',
        values: {
          ...keyComboDialog(state).values,
          'ATTACHMENTS.ID': '1',
          'ATTACHMENTS.FILE_A': 'QVE9PQ==',
          'ATTACHMENTS.FILE_B': null,
          'ATTACHMENTS.EXT': 'pdf',
        },
        binaryInputs: ['ATTACHMENTS.FILE_A'],
      });
      expect(keyComboDialog(state).values).toMatchObject({
        'ATTACHMENTS.FILE_A': 'QVE9PQ==',
        'ATTACHMENTS.FILE_B': null,
        'ATTACHMENTS.EXT': 'pdf',
      });
      expect(keyComboDialog(state).choiceItems).toMatchObject({ 'ATTACHMENTS.EXT': 0 });
    } finally {
      await h.close();
    }
  },
);

test.each([false, true])(
  'U7 row 2: visible BYTEA uses the first matching hidden function-field companion before table fallback (imported=%s; XF200.java:434–438,565–570,773–777,2924–2930)',
  async (imported) => {
    const h = createHarness('U7ByteaFunctionFieldOrder' + imported, imported, (doc) => {
      const table = newTable('ATTACHMENTS', 'Attachments');
      const file = makeField('FILE', 'File', 'BYTEA', 0, true);
      file.attributes.ByteaTypeField = 'EXT';
      table.fields = [
        makeField('ID', 'ID', 'INTEGER', 9, false),
        file,
        makeField('EXT', 'Table extension', 'VARCHAR', 20, true),
        makeField('REF_ID', 'Reference ID', 'INTEGER', 9, true),
      ];
      table.keys = [{ id: 'PK', type: 'PK', fields: ['ID'] }];
      const reference = newTable('FILE_TYPES', 'File types');
      reference.fields = [
        makeField('ID', 'ID', 'INTEGER', 9, false),
        makeField('EXT', 'Reference extension', 'VARCHAR', 20, true),
      ];
      reference.keys = [{ id: 'PK', type: 'PK', fields: ['ID'] }];
      table.references = [
        {
          id: 'file-type',
          alias: 'R',
          target: reference.id,
          fields: ['REF_ID'],
          targetFields: ['ID'],
          displayFields: ['EXT'],
          enforce: false,
          attributes: {},
        },
      ];
      const form = newFunction('ATTACH', table, 'XF200');
      form.attributes.KeyFields = 'ID';
      form.fields = [
        { source: 'R.EXT', caption: 'Reference extension', options: '', visible: false },
        { source: 'ATTACHMENTS.FILE', caption: 'File', options: '', visible: true },
        { source: 'ATTACHMENTS.EXT', caption: 'Table extension', options: '', visible: true },
        { source: 'ATTACHMENTS.ID', caption: 'ID', options: '', visible: true },
        { source: 'ATTACHMENTS.REF_ID', caption: 'Reference ID', options: '', visible: true },
      ];
      doc.tables.push(table, reference);
      doc.functions.push(form);
    });
    try {
      h.insertDatabaseRow('FILE_TYPES', { ID: '1', EXT: 'reference-extension' });
      const state = await h.start('ATTACH');
      expect(keyComboDialog(state).controls['R.EXT']?.editable).toBe(false);
      const submitted = await h.reply(state, {
        action: 'check',
        values: {
          ...keyComboDialog(state).values,
          'ATTACHMENTS.ID': '1',
          'ATTACHMENTS.FILE': 'QVE9PQ==',
          'ATTACHMENTS.EXT': 'table',
          'R.EXT': 'ref',
        },
        binaryInputs: ['ATTACHMENTS.FILE'],
      });
      expect(submitted.error).toBeUndefined();
      expect(keyComboDialog(submitted).values).toMatchObject({
        'ATTACHMENTS.EXT': 'table',
      });
    } finally {
      await h.close();
    }
  },
);

test.each([false, true])(
  'U7 row 2: declared local T.EXT precedes script-only BYTEA companions (imported=%s; XF200.java:715–737,4001–4041)',
  async (imported) => {
    const h = createHarness('U7ByteaFunctionFieldOrder' + imported, imported, (doc) => {
      const table = newTable('ATTACHMENTS', 'Attachments');
      const file = makeField('FILE', 'File', 'BYTEA', 0, true);
      file.attributes.ByteaTypeField = 'EXT';
      table.fields = [
        makeField('ID', 'ID', 'INTEGER', 9, false),
        file,
        makeField('EXT', 'Table extension', 'VARCHAR', 20, true),
        makeField('REF_ID', 'Reference ID', 'INTEGER', 9, true),
      ];
      table.keys = [{ id: 'PK', type: 'PK', fields: ['ID'] }];
      const reference = newTable('FILE_TYPES', 'File types');
      reference.fields = [
        makeField('ID', 'ID', 'INTEGER', 9, false),
        makeField('EXT', 'Reference extension', 'VARCHAR', 20, true),
      ];
      reference.keys = [{ id: 'PK', type: 'PK', fields: ['ID'] }];
      table.references = [
        {
          id: 'file-type',
          alias: 'R',
          target: reference.id,
          fields: ['REF_ID'],
          targetFields: ['ID'],
          displayFields: ['EXT'],
          enforce: false,
          attributes: {},
        },
      ];
      table.scripts = [script('reference extension read', 'AD', 'R_EXT.value;')];
      const form = newFunction('ATTACH', table, 'XF200');
      form.attributes.KeyFields = 'ID;EXT';
      form.fields = [
        { source: 'ATTACHMENTS.FILE', caption: 'File', options: '', visible: true },
        { source: 'ATTACHMENTS.EXT', caption: 'Table extension', options: '', visible: true },
        { source: 'ATTACHMENTS.ID', caption: 'ID', options: '', visible: true },
        { source: 'ATTACHMENTS.REF_ID', caption: 'Reference ID', options: '', visible: true },
      ];
      doc.tables.push(table, reference);
      doc.functions.push(form);
    });
    try {
      h.insertDatabaseRow('FILE_TYPES', { ID: '1', EXT: 'reference-extension' });
      h.insertDatabaseRow('ATTACHMENTS', {
        ID: '1',
        FILE: null,
        EXT: 'stored',
        REF_ID: '1',
      });
      const state = await h.start('ATTACH', {
        INSTANCE_MODE: 'EDIT',
        'ATTACHMENTS.ID': '1',
        'ATTACHMENTS.EXT': 'stored',
      });
      expect(keyComboDialog(state).values).toMatchObject({
        'ATTACHMENTS.EXT': 'stored',
      });
      const submitted = await h.reply(state, {
        action: 'check',
        values: {
          ...keyComboDialog(state).values,
          'ATTACHMENTS.FILE': 'QVE9PQ==',
          'ATTACHMENTS.EXT': 'replacement',
        },
        binaryInputs: ['ATTACHMENTS.FILE'],
      });
      expect(submitted.error).toBeUndefined();
      expect(keyComboDialog(submitted).values).toMatchObject({
        'ATTACHMENTS.EXT': 'replacement',
      });
      const cleared = await h.reply(submitted, {
        action: 'check',
        values: {
          ...keyComboDialog(submitted).values,
          'ATTACHMENTS.FILE': null,
          'ATTACHMENTS.EXT': '',
        },
        binaryInputs: ['ATTACHMENTS.FILE'],
      });
      expect(cleared.error).toBeUndefined();
      expect(keyComboDialog(cleared).values).toMatchObject({
        'ATTACHMENTS.FILE': null,
        'ATTACHMENTS.EXT': '',
      });
    } finally {
      await h.close();
    }
  },
);

test.each([
  { priority: 'KeyFields', imported: false },
  { priority: 'KeyFields', imported: true },
  { priority: 'SK', imported: false },
  { priority: 'SK', imported: true },
])(
  'RV01 hidden $priority T.EXT loads and handles replace/clear ahead of script-only R.EXT (imported=$imported; XF200.java:715–737,4001–4041)',
  async ({ priority, imported }) => {
    const h = createHarness('U7ByteaHidden' + priority + imported, imported, (doc) => {
      const table = newTable('ATTACHMENTS', 'Attachments');
      const file = makeField('FILE', 'File', 'BYTEA', 0, true);
      file.attributes.ByteaTypeField = 'EXT';
      const extension = makeField('EXT', 'Extension', 'VARCHAR', 20, true);
      extension.attributes.TypeOptions = 'VALUES(pdf;png)';
      table.fields = [
        makeField('ID', 'ID', 'INTEGER', 9, false),
        file,
        extension,
        makeField('REF_ID', 'Reference ID', 'INTEGER', 9, true),
      ];
      table.keys = [
        { id: 'PK', type: 'PK', fields: ['ID'] },
        ...(priority === 'SK' ? [{ id: 'SK1', type: 'SK', fields: ['EXT'] }] : []),
      ];
      const reference = newTable('FILE_TYPES', 'File types');
      reference.fields = [
        makeField('ID', 'ID', 'INTEGER', 9, false),
        makeField('EXT', 'Reference extension', 'VARCHAR', 20, true),
      ];
      reference.keys = [{ id: 'PK', type: 'PK', fields: ['ID'] }];
      table.references = [
        {
          id: 'file-type',
          alias: 'R',
          target: reference.id,
          fields: ['REF_ID'],
          targetFields: ['ID'],
          displayFields: ['EXT'],
          enforce: false,
          attributes: {},
        },
      ];
      table.scripts = [
        script('reference extension read', 'AD', 'R_EXT.value;'),
        script(
          'loaded BYTEA companion',
          'BU',
          `if(instance.returnMap.get('BYTEA_INITIAL_CAPTURED')==null){var file=ATTACHMENTS_FILE.getValue();if(file==null||file.length!==4||file[0]!==65||file[1]!==81||file[2]!==61||file[3]!==61)throw Error('initial BYTEA native bytes mismatch');var type=ATTACHMENTS_EXT.getValue();instance.returnMap.put('BYTEA_INITIAL_CAPTURED',true);instance.returnMap.put('BYTEA_INITIAL_EXT',type);instance.returnMap.put('BYTEA_INITIAL_TYPE',type);}
else {var file=ATTACHMENTS_FILE.getValue();var expectedType=file==null?'':'png';if(instance.returnMap.get('BYTEA_INITIAL_EXT')!=='pdf'||instance.returnMap.get('BYTEA_INITIAL_TYPE')!=='pdf'||ATTACHMENTS_EXT.getValue()!==expectedType||(file!=null&&(file.length!==2||file[0]!==66||file[1]!==66)))throw Error('hidden BYTEA companion priority/load mismatch');}`,
        ),
        script(
          'after update',
          'AU',
          `instance.returnMap.put('AU_T_EXT',ATTACHMENTS_EXT.getValue());instance.returnMap.put('AU_R_EXT',R_EXT.getValue());instance.returnMap.put('AU_INITIAL_EXT',instance.returnMap.get('BYTEA_INITIAL_EXT'));instance.returnMap.put('AU_INITIAL_TYPE',instance.returnMap.get('BYTEA_INITIAL_TYPE'));`,
        ),
      ];
      const form = newFunction('ATTACH', table, 'XF200');
      form.attributes.KeyFields = priority === 'KeyFields' ? 'ID;EXT' : 'ID';
      form.fields = [
        { source: 'ATTACHMENTS.FILE', caption: 'File', options: '', visible: true },
        { source: 'ATTACHMENTS.ID', caption: 'ID', options: '', visible: true },
        { source: 'ATTACHMENTS.REF_ID', caption: 'Reference ID', options: '', visible: true },
      ];
      doc.tables.push(table, reference);
      doc.functions.push(form);
    });
    try {
      h.insertDatabaseRow('FILE_TYPES', { ID: '1', EXT: 'reference-extension' });
      h.insertDatabaseRow('ATTACHMENTS', {
        ID: '1',
        FILE: new Uint8Array([65, 81, 61, 61]),
        EXT: 'pdf',
        REF_ID: '1',
      });
      const state = await h.start('ATTACH', {
        INSTANCE_MODE: 'EDIT',
        ...(priority === 'KeyFields' ? { ID: '1', EXT: 'pdf' } : { 'ATTACHMENTS.ID': '1' }),
      });
      const startDetails = JSON.stringify(
        {
          status: state.status,
          result: state.result,
          returnMessage: state.result?.RETURN_MESSAGE,
          logs: state.logs,
          error: state.error,
          pending: state.pending,
        },
        null,
        2,
      );
      expect(state.pending?.dialog.kind, startDetails).toBe('record');
      expect(keyComboDialog(state).values).toMatchObject({
        'ATTACHMENTS.FILE': 'QVE9PQ==',
        'ATTACHMENTS.EXT': 'pdf',
        'R.EXT': 'reference-extension',
      });
      const replaced = await h.reply(state, {
        action: 'check',
        values: {
          ...keyComboDialog(state).values,
          'ATTACHMENTS.FILE': 'QkI=',
          'ATTACHMENTS.EXT': 'png',
        },
        binaryInputs: ['ATTACHMENTS.FILE'],
      });
      expect(replaced.error).toBeUndefined();
      expect(keyComboDialog(replaced).values).toMatchObject({
        'ATTACHMENTS.FILE': 'QkI=',
        'ATTACHMENTS.EXT': 'png',
        'R.EXT': 'reference-extension',
      });
      const cleared = await h.reply(replaced, {
        action: 'check',
        values: {
          ...keyComboDialog(replaced).values,
          'ATTACHMENTS.FILE': null,
          'ATTACHMENTS.EXT': '',
        },
        binaryInputs: ['ATTACHMENTS.FILE'],
      });
      const hiddenClearDetails = JSON.stringify(
        {
          status: cleared.status,
          result: cleared.result,
          returnMessage: cleared.result?.RETURN_MESSAGE,
          logs: cleared.logs,
          error: cleared.error,
          pending: cleared.pending,
        },
        null,
        2,
      );
      expect(cleared.pending?.dialog.kind, hiddenClearDetails).toBe('record');
      expect(cleared.error).toBeUndefined();
      expect(keyComboDialog(cleared).values).toMatchObject({
        'ATTACHMENTS.FILE': null,
        'ATTACHMENTS.EXT': '',
        'R.EXT': 'reference-extension',
      });
      const done = await h.reply(cleared, {
        action: 'save',
        values: keyComboDialog(cleared).values,
      });
      if (priority === 'KeyFields') {
        expect(done.status).toBe('waiting');
        expect(done.pending?.dialog.message).toBe(
          'ルールで登録済みの主キーを変更することはできません。',
        );
        expect(h.rows('ATTACHMENTS')).toMatchObject([
          { ID: 1n, FILE: new Uint8Array([65, 81, 61, 61]), EXT: 'pdf' },
        ]);
      } else {
        expect(done.status, done.error ?? done.pending?.dialog.message).toBe('completed');
        expect(done.result).toMatchObject({
          AU_T_EXT: '',
          AU_R_EXT: 'reference-extension',
          AU_INITIAL_EXT: 'pdf',
          AU_INITIAL_TYPE: 'pdf',
        });
        expect(h.rows('ATTACHMENTS')).toMatchObject([{ ID: 1n, FILE: null, EXT: '' }]);
      }
      expect(h.rows('FILE_TYPES')).toMatchObject([{ ID: 1n, EXT: 'reference-extension' }]);
    } finally {
      await h.close();
    }
  },
);

test.each([false, true])(
  'RV01 declared R.EXT BYTEA companion saves without changing the table key (imported=%s; comment 4703548066; XF200.java:434–438,715–737,4001–4041)',
  async (imported) => {
    const h = createHarness('U7DeclaredReferenceByteaKey' + imported, imported, (doc) => {
      const table = newTable('ATTACHMENTS', 'Attachments');
      const file = makeField('FILE', 'File', 'BYTEA', 0, true);
      file.attributes.ByteaTypeField = 'EXT';
      table.fields = [
        makeField('ID', 'ID', 'INTEGER', 9, false),
        file,
        makeField('EXT', 'Table extension', 'VARCHAR', 20, true),
        makeField('REF_ID', 'Reference ID', 'INTEGER', 9, true),
      ];
      table.keys = [{ id: 'PK', type: 'PK', fields: ['ID'] }];
      const reference = newTable('FILE_TYPES', 'File types');
      reference.fields = [
        makeField('ID', 'ID', 'INTEGER', 9, false),
        makeField('EXT', 'Reference extension', 'VARCHAR', 20, true),
      ];
      reference.keys = [{ id: 'PK', type: 'PK', fields: ['ID'] }];
      table.references = [
        {
          id: 'file-type',
          alias: 'R',
          target: reference.id,
          fields: ['REF_ID'],
          targetFields: ['ID'],
          displayFields: ['EXT'],
          enforce: false,
          attributes: {},
        },
      ];
      table.scripts = [
        script(
          'before update',
          'BU',
          `if(instance.returnMap.get('BYTEA_INITIAL_CAPTURED')==null){var file=ATTACHMENTS_FILE.getValue();if(file==null||file.length!==4||file[0]!==65||file[1]!==81||file[2]!==61||file[3]!==61)throw Error('declared BYTEA native bytes mismatch');var type=R_EXT.getValue();instance.returnMap.put('BYTEA_INITIAL_CAPTURED',true);instance.returnMap.put('BYTEA_INITIAL_EXT',ATTACHMENTS_EXT.getValue());instance.returnMap.put('BYTEA_INITIAL_TYPE',type);instance.returnMap.put('BYTEA_INITIAL_REF',type);}
else {var file=ATTACHMENTS_FILE.getValue();if(instance.returnMap.get('BYTEA_INITIAL_EXT')!=='table'||instance.returnMap.get('BYTEA_INITIAL_TYPE')!=='reference'||instance.returnMap.get('BYTEA_INITIAL_REF')!=='reference'||ATTACHMENTS_EXT.getValue()!=='table'||R_EXT.getValue()!=='reference'||file==null||file.length!==2||file[0]!==66||file[1]!==66)throw Error('declared R.EXT was not the loaded BYTEA type source');}`,
        ),
        script(
          'after update',
          'AU',
          `instance.returnMap.put('AU_R_EXT',R_EXT.getValue());instance.returnMap.put('AU_T_EXT',ATTACHMENTS_EXT.getValue());instance.returnMap.put('AU_FILE_TYPE',R_EXT.getValue());instance.returnMap.put('AU_INITIAL_EXT',instance.returnMap.get('BYTEA_INITIAL_EXT'));instance.returnMap.put('AU_INITIAL_TYPE',instance.returnMap.get('BYTEA_INITIAL_TYPE'));`,
        ),
      ];
      const form = newFunction('ATTACH', table, 'XF200');
      form.attributes.KeyFields = 'ID;EXT';
      form.fields = [
        { source: 'R.EXT', caption: 'Reference extension', options: '', visible: false },
        { source: 'ATTACHMENTS.FILE', caption: 'File', options: '', visible: true },
        { source: 'ATTACHMENTS.EXT', caption: 'Table extension', options: '', visible: true },
        { source: 'ATTACHMENTS.ID', caption: 'ID', options: '', visible: true },
        { source: 'ATTACHMENTS.REF_ID', caption: 'Reference ID', options: '', visible: true },
      ];
      doc.tables.push(table, reference);
      doc.functions.push(form);
    });
    try {
      h.insertDatabaseRow('FILE_TYPES', { ID: '1', EXT: 'reference' });
      h.insertDatabaseRow('ATTACHMENTS', {
        ID: '1',
        FILE: new Uint8Array([65, 81, 61, 61]),
        EXT: 'table',
        REF_ID: '1',
      });
      const state = await h.start('ATTACH', {
        INSTANCE_MODE: 'EDIT',
        'ATTACHMENTS.ID': '1',
        'ATTACHMENTS.EXT': 'table',
      });
      expect(
        state.pending?.dialog.kind,
        state.error ??
          state.pending?.dialog.message ??
          `Missing record dialog: status=${state.status} return=${String(state.result?.RETURN_CODE)}`,
      ).toBe('record');
      expect(keyComboDialog(state).values).toMatchObject({
        'ATTACHMENTS.EXT': 'table',
        'R.EXT': 'reference',
      });
      const replaced = await h.reply(state, {
        action: 'check',
        values: {
          ...keyComboDialog(state).values,
          'ATTACHMENTS.FILE': 'QkI=',
        },
        binaryInputs: ['ATTACHMENTS.FILE'],
      });
      expect(replaced.error).toBeUndefined();
      expect(keyComboDialog(replaced).values).toMatchObject({
        'ATTACHMENTS.EXT': 'table',
        'R.EXT': 'reference',
      });
      const done = await h.reply(replaced, {
        action: 'save',
        values: keyComboDialog(replaced).values,
      });
      expect(done.status, done.error ?? done.pending?.dialog.message).toBe('completed');
      expect(done.result).toMatchObject({
        'ATTACHMENTS.ID': '1',
        'ATTACHMENTS.EXT': 'table',
        AU_T_EXT: 'table',
        AU_R_EXT: 'reference',
        AU_FILE_TYPE: 'reference',
        AU_INITIAL_EXT: 'table',
        AU_INITIAL_TYPE: 'reference',
      });
      expect(h.rows('ATTACHMENTS')).toMatchObject([
        { ID: 1n, EXT: 'table', FILE: new Uint8Array([66, 66]) },
      ]);
      expect(h.rows('FILE_TYPES')).toMatchObject([{ ID: 1n, EXT: 'reference' }]);
    } finally {
      await h.close();
    }
  },
);

test.each([false, true])(
  'RV-d2u7-1111A-06: composite reference candidates refresh and reject stale selections (imported=%s; XF200.java:3271–3276,3499–3529)',
  async (imported) => {
    const h = createHarness('U7ReferenceListDependencyRefresh' + imported, imported, (document) => {
      const tasks = newTable('TASKS', 'Tasks');
      const owners = newTable('OWNERS', 'Owners');
      tasks.fields = [
        makeField('ID', 'ID', 'INTEGER', 9, false),
        makeField('GROUP_ID', 'Group ID', 'CHAR', 1, false),
        makeField('OWNER_CODE', 'Owner code', 'CHAR', 8, true),
        makeField('NOTES', 'Notes', 'VARCHAR', 24, true),
      ];
      tasks.keys = [{ id: 'PK', type: 'PK', fields: ['ID'] }];
      tasks.references = [
        {
          id: 'owner',
          target: owners.id,
          alias: 'OWNER',
          fields: ['GROUP_ID', 'OWNER_CODE'],
          targetFields: ['GROUP_ID', 'CODE'],
          displayFields: ['NAME'],
          enforce: true,
          attributes: {},
        },
      ];
      tasks.scripts = [
        script('initial-owner', 'BC', "TASKS_GROUP_ID.setValue('A');OWNER_NAME.setValue('Alpha');"),
      ];
      owners.fields = [
        makeField('GROUP_ID', 'Group ID', 'CHAR', 1, false),
        makeField('CODE', 'Code', 'CHAR', 8, false),
        makeField('NAME', 'Name', 'VARCHAR', 24, false),
      ];
      owners.keys = [{ id: 'PK', type: 'PK', fields: ['GROUP_ID', 'CODE'] }];
      const form = newFunction('FORM', tasks, 'XF200');
      form.attributes.KeyFields = 'ID';
      form.fields.push({
        source: 'OWNER.NAME',
        caption: 'Owner',
        options: 'PROMPT_LIST',
        visible: true,
      });
      document.tables.push(tasks, owners);
      document.functions.push(form);
    });
    try {
      h.insertDatabaseRow('OWNERS', { GROUP_ID: 'A', CODE: 'A1', NAME: 'Alpha' });
      h.insertDatabaseRow('OWNERS', { GROUP_ID: 'B', CODE: 'B1', NAME: 'Beta' });
      for (let index = 0; index < 1000; index++)
        h.insertDatabaseRow('OWNERS', {
          GROUP_ID: 'C',
          CODE: 'C' + String(index).padStart(7, '0'),
          NAME: 'Owner ' + index,
        });
      const initial = await h.start('FORM');
      const offered = keyComboDialog(initial);
      expect(offered.values).toMatchObject({
        'TASKS.GROUP_ID': 'A',
        'OWNER.NAME': 'Alpha',
      });
      expect(offered.recordLists?.['OWNER.NAME']?.map((candidate) => candidate.label)).toEqual([
        '',
        'Alpha',
      ]);
      expect(
        offered.recordLists?.['OWNER.NAME']?.find((candidate) => candidate.label === 'Alpha')?.key,
      ).toMatchObject({ 'TASKS.GROUP_ID': 'A', 'TASKS.OWNER_CODE': 'A1' });
      const staleChoice = offered.recordLists?.['OWNER.NAME']?.findIndex(
        (candidate) => candidate.label === 'Alpha',
      );
      expect(staleChoice).toBe(1);
      const refreshed = await h.reply(initial, {
        action: 'recordList',
        source: 'OWNER.NAME',
        choice: staleChoice,
        values: { ...offered.values, 'TASKS.GROUP_ID': 'B' },
      });
      const changed = keyComboDialog(refreshed);
      expect(changed.message).toContain('依存項目が変わりました');
      expect(changed.values['TASKS.GROUP_ID']).toBe('B');
      expect(changed.recordLists?.['OWNER.NAME']?.map((candidate) => candidate.label)).toEqual([
        '',
        'Beta',
      ]);
      const selected = await h.reply(refreshed, {
        action: 'recordList',
        source: 'OWNER.NAME',
        choice: 1,
      });
      expect(keyComboDialog(selected).values).toMatchObject({
        'TASKS.GROUP_ID': 'B',
        'TASKS.OWNER_CODE': 'B1',
        'OWNER.NAME': 'Beta',
      });
      const overLimit = await h.reply(selected, {
        action: 'recordList',
        source: 'OWNER.NAME',
        values: { 'TASKS.GROUP_ID': 'C', 'TASKS.NOTES': 'keep this edit' },
      });
      const crowded = keyComboDialog(overLimit);
      expect(crowded.values).toMatchObject({
        'TASKS.GROUP_ID': 'C',
        'TASKS.NOTES': 'keep this edit',
      });
      expect(crowded.recordLists?.['OWNER.NAME']).toEqual([]);
      expect(crowded.controls['OWNER.NAME']?.error).toBe(
        'PROMPT_LISTの候補は空行を含め1000件までです。キー条件で絞り込んでください。',
      );
      const corrected = await h.reply(overLimit, {
        action: 'recordList',
        source: 'OWNER.NAME',
        values: { 'TASKS.GROUP_ID': 'A' },
      });
      const smallAgain = keyComboDialog(corrected);
      expect(smallAgain.values).toMatchObject({
        'TASKS.GROUP_ID': 'A',
        'TASKS.NOTES': 'keep this edit',
      });
      expect(smallAgain.recordLists?.['OWNER.NAME']?.map((candidate) => candidate.label)).toEqual([
        '',
        'Alpha',
      ]);
      expect(smallAgain.controls['OWNER.NAME']?.error).toBe('');
    } finally {
      await h.close();
    }
  },
);

test.each([false, true])(
  'RV-u4-12: a hidden BC reference-list setter retains the prior linked key (imported=%s; XF200.java:431,466–467,3274–3276,3499–3529)',
  async (imported) => {
    const h = createHarness('U7ScriptedReferenceList' + imported, imported, (document) => {
      const tasks = newTable('TASKS', 'Tasks');
      const owners = newTable('OWNERS', 'Owners');
      tasks.fields = [
        makeField('ID', 'ID', 'INTEGER', 9, false),
        makeField('OWNER_CODE', 'Owner code', 'CHAR', 8, true),
      ];
      tasks.keys = [{ id: 'PK', type: 'PK', fields: ['ID'] }];
      tasks.references = [
        {
          id: 'owner',
          target: owners.id,
          alias: 'OWNER',
          fields: ['OWNER_CODE'],
          targetFields: ['CODE'],
          displayFields: ['NAME'],
          enforce: true,
          attributes: {},
        },
      ];
      tasks.scripts = [
        script(
          'select-owner',
          'BC',
          "OWNER_NAME.value='Beta';OWNER_NAME.value='Alpha';OWNER_NAME.value='Beta';OWNER_NAME.value='Beta';",
        ),
      ];
      owners.fields = [
        makeField('CODE', 'Code', 'CHAR', 8, false),
        makeField('NAME', 'Name', 'VARCHAR', 24, false),
      ];
      owners.keys = [{ id: 'PK', type: 'PK', fields: ['CODE'] }];
      const form = newFunction('FORM', tasks, 'XF200');
      form.fields.push({
        source: 'OWNER.NAME',
        caption: 'Owner',
        options: 'PROMPT_LIST',
        visible: true,
      });
      document.tables.push(tasks, owners);
      document.functions.push(form);
    });
    try {
      h.insertDatabaseRow('OWNERS', { CODE: 'A       ', NAME: 'Alpha' });
      h.insertDatabaseRow('OWNERS', { CODE: 'B       ', NAME: 'Beta' });
      h.insertDatabaseRow('OWNERS', { CODE: 'C       ', NAME: 'Beta' });
      const state = await h.start('FORM');
      expect(keyComboDialog(state).values['TASKS.OWNER_CODE']).toBeNull();
      expect(keyComboDialog(state).values['OWNER.NAME']).toBe('Beta');
    } finally {
      await h.close();
    }
  },
);

test.each([false, true])(
  'U7 row 3: a hidden BU reference-list setter retains the fetched linked key (imported=%s; XF200.java:420–425,466–467,3274–3276,3499–3529)',
  async (imported) => {
    const h = createHarness('U7ReferenceListBU' + imported, imported, (document) => {
      const tasks = newTable('TASKS', 'Tasks');
      const owners = newTable('OWNERS', 'Owners');
      tasks.fields = [
        makeField('ID', 'ID', 'INTEGER', 9, false),
        makeField('OWNER_CODE', 'Owner code', 'CHAR', 8, true),
      ];
      tasks.keys = [{ id: 'PK', type: 'PK', fields: ['ID'] }];
      tasks.references = [
        {
          id: 'owner',
          target: owners.id,
          alias: 'OWNER',
          fields: ['OWNER_CODE'],
          targetFields: ['CODE'],
          displayFields: ['NAME'],
          enforce: true,
          attributes: {},
        },
      ];
      tasks.scripts = [
        script(
          'select-owner',
          'BU',
          "OWNER_NAME.value='Beta';OWNER_NAME.value='Alpha';OWNER_NAME.value='Beta';OWNER_NAME.value='Beta';",
        ),
      ];
      owners.fields = [
        makeField('CODE', 'Code', 'CHAR', 8, false),
        makeField('NAME', 'Name', 'VARCHAR', 24, false),
      ];
      owners.keys = [{ id: 'PK', type: 'PK', fields: ['CODE'] }];
      const form = newFunction('FORM', tasks, 'XF200');
      form.fields.push({
        source: 'OWNER.NAME',
        caption: 'Owner',
        options: 'PROMPT_LIST',
        visible: true,
      });
      document.tables.push(tasks, owners);
      document.functions.push(form);
    });
    try {
      h.insertDatabaseRow('OWNERS', { CODE: 'A       ', NAME: 'Alpha' });
      h.insertDatabaseRow('OWNERS', { CODE: 'B       ', NAME: 'Beta' });
      h.insertDatabaseRow('OWNERS', { CODE: 'C       ', NAME: 'Beta' });
      h.insertDatabaseRow('TASKS', { ID: '1', OWNER_CODE: 'C' });
      const state = await h.start('FORM', { INSTANCE_MODE: 'EDIT', 'TASKS.ID': '1' });
      expect(String(keyComboDialog(state).values['TASKS.OWNER_CODE'] ?? '').trim()).toBe('C');
      expect(keyComboDialog(state).values['OWNER.NAME']).toBe('Beta');
    } finally {
      await h.close();
    }
  },
);

test.each([
  ['BC', false, 'ADD'],
  ['BC', true, 'ADD'],
  ['BU', false, 'EDIT'],
  ['BU', true, 'EDIT'],
] as const)(
  'U7 row 3: visible %s action reference-list setters refresh links synchronously (imported=%s, mode=%s; XF200.java:1568–1577,1675–1682,3271–3276,3499–3529)',
  async (event, imported, mode) => {
    const h = createHarness(
      'U7VisibleScriptedReferenceList' + imported + event,
      imported,
      (document) => {
        const tasks = newTable('TASKS', 'Tasks');
        const owners = newTable('OWNERS', 'Owners');
        tasks.fields = [
          makeField('ID', 'ID', 'INTEGER', 9, false),
          makeField('OWNER_CODE', 'Owner code', 'CHAR', 8, true),
        ];
        tasks.keys = [{ id: 'PK', type: 'PK', fields: ['ID'] }];
        tasks.references = [
          {
            id: 'owner',
            target: owners.id,
            alias: 'OWNER',
            fields: ['OWNER_CODE'],
            targetFields: ['CODE'],
            displayFields: ['NAME', 'ALIAS'],
            enforce: true,
            attributes: {},
          },
        ];
        tasks.scripts = [
          ...(event === 'BC'
            ? [
                script(
                  'initial-owner',
                  'BC',
                  "if(!globalThis.__u7VisibleRuns) TASKS_OWNER_CODE.value='C';",
                ),
              ]
            : []),
          script(
            'select-owner',
            event,
            `const previousAlias=OWNER_ALIAS.value;
globalThis.__u7VisibleRuns=(globalThis.__u7VisibleRuns||0)+1;
if(globalThis.__u7VisibleRuns===1) OWNER_NAME.setEditable(false);
if(globalThis.__u7VisibleRuns>1) {
  OWNER_NAME.setEditable(true);
  OWNER_NAME.value='Beta';
  if(TASKS_OWNER_CODE.value!=='B') throw Error('Re-enabled owner list did not set its key synchronously');
  TASKS_OWNER_CODE.setEditable(false);
  OWNER_NAME.value='Alpha';
  if(TASKS_OWNER_CODE.value!=='B' || OWNER_NAME.value!=='Beta') throw Error('Locked owner key was overwritten: '+JSON.stringify({key:TASKS_OWNER_CODE.value,name:OWNER_NAME.value}));
  TASKS_OWNER_CODE.setEditable(true);
}
OWNER_NAME.value='Beta';
if(globalThis.__u7VisibleRuns>1 && TASKS_OWNER_CODE.value!=='B') throw Error('Beta key was not set synchronously');
OWNER_NAME.value='Alpha';
if(globalThis.__u7VisibleRuns>1 && TASKS_OWNER_CODE.value!=='A') throw Error('Alpha key was not set synchronously');
OWNER_NAME.value='Beta';
if(globalThis.__u7VisibleRuns>1 && TASKS_OWNER_CODE.value!=='B') throw Error('Repeated Beta key was not set synchronously');
OWNER_NAME.value='Beta';
if(globalThis.__u7VisibleRuns>1 && TASKS_OWNER_CODE.value!=='B') throw Error('Same-label Beta key was not refreshed synchronously');
if(globalThis.__u7VisibleRuns>1 && OWNER_ALIAS.value!==previousAlias) throw Error('Reference-list setter changed its sibling prompt value');`,
          ),
        ];
        owners.fields = [
          makeField('CODE', 'Code', 'CHAR', 8, false),
          makeField('NAME', 'Name', 'VARCHAR', 24, false),
          makeField('ALIAS', 'Alias', 'VARCHAR', 24, false),
        ];
        owners.keys = [{ id: 'PK', type: 'PK', fields: ['CODE'] }];
        const form = newFunction('FORM', tasks, 'XF200');
        form.attributes.KeyFields = 'ID';
        form.fields.push({
          source: 'OWNER.NAME',
          caption: 'Owner',
          options: 'PROMPT_LIST',
          visible: true,
        });
        form.fields.push({
          source: 'OWNER.ALIAS',
          caption: 'Owner alias',
          options: 'PROMPT_LIST',
          visible: true,
        });
        document.tables.push(tasks, owners);
        document.functions.push(form);
      },
    );
    try {
      h.insertDatabaseRow('OWNERS', { CODE: 'A       ', NAME: 'Alpha', ALIAS: 'Alpha' });
      h.insertDatabaseRow('OWNERS', { CODE: 'B       ', NAME: 'Beta', ALIAS: 'Beta B' });
      h.insertDatabaseRow('OWNERS', { CODE: 'C       ', NAME: 'Beta', ALIAS: 'Beta C' });
      if (mode === 'EDIT') h.insertDatabaseRow('TASKS', { ID: '1', OWNER_CODE: 'C       ' });
      const state = await h.start(
        'FORM',
        mode === 'EDIT' ? { INSTANCE_MODE: 'EDIT', 'TASKS.ID': '1' } : {},
      );
      const dialog = keyComboDialog(state);
      expect(dialog.values['OWNER.NAME']).toBe('Beta');
      expect(
        new Set(
          dialog.recordLists?.['OWNER.NAME']
            ?.filter((candidate) => candidate.label === 'Beta')
            .map((candidate) => candidate.key['TASKS.OWNER_CODE']),
        ),
      ).toEqual(new Set(['B', 'C']));
      expect(dialog.choices['OWNER.NAME']).toBeUndefined();
      if (mode === 'ADD') expect(dialog.values['TASKS.OWNER_CODE']).toBe('C');
      const saved = await h.reply(state, {
        action: 'save',
        values: {
          ...dialog.values,
          ...(mode === 'ADD' ? { 'TASKS.ID': '2' } : {}),
        },
      });
      expect(saved.status).toBe('completed');
      expect(saved.result, JSON.stringify(saved)).toMatchObject({
        RETURN_CODE: mode === 'EDIT' ? '20' : '10',
      });
      const rows = h.rows('TASKS');
      expect(String(rows[rows.length - 1]?.OWNER_CODE).trimEnd()).toBe('B');
    } finally {
      await h.close();
    }
  },
);

test.each([
  [false, 'edit', 'EDIT'],
  [false, 'copy', 'COPY'],
  [true, 'edit', 'EDIT'],
  [true, 'copy', 'COPY'],
] as const)(
  'review: static PROMPT_LIST protection survives %s transition (imported=%s, mode=%s)',
  async (imported, action, mode) => {
    const h = createHarness('StaticPromptListProtection' + imported, imported, (document) => {
      const tasks = newTable('TASKS', 'Tasks');
      const owners = newTable('OWNERS', 'Owners');
      tasks.fields = [
        makeField('ID', 'ID', 'INTEGER', 9, false),
        makeField('OWNER_CODE', 'Owner code', 'CHAR', 8, true),
      ];
      tasks.keys = [{ id: 'PK', type: 'PK', fields: ['ID'] }];
      tasks.references = [
        {
          id: 'owner',
          target: owners.id,
          alias: 'OWNER',
          fields: ['OWNER_CODE'],
          targetFields: ['CODE'],
          displayFields: ['NAME'],
          enforce: true,
          attributes: {},
        },
      ];
      tasks.scripts = [
        script(
          'edit-list',
          'BU',
          "OWNER_NAME.value='Alpha';if(TASKS_OWNER_CODE.value!=='C') throw Error('static edit control overwrote locked key');",
        ),
        script(
          'copy-list',
          'BC',
          "OWNER_NAME.value='Alpha';if(TASKS_OWNER_CODE.value!=='C') throw Error('static copy control overwrote locked key');",
        ),
      ];
      owners.fields = [
        makeField('CODE', 'Code', 'CHAR', 8, false),
        makeField('NAME', 'Name', 'VARCHAR', 24, false),
      ];
      owners.keys = [{ id: 'PK', type: 'PK', fields: ['CODE'] }];
      const form = newFunction('FORM', tasks, 'XF200');
      form.attributes.KeyFields = 'ID';
      form.buttons = [
        { action: 'COPY', caption: 'Copy' },
        { action: 'EDIT', caption: 'Edit' },
      ];
      form.fields.push({
        source: 'OWNER.NAME',
        caption: 'Owner',
        options: 'PROMPT_LIST,NO_EDIT',
        visible: true,
      });
      document.tables.push(tasks, owners);
      document.functions.push(form);
    });
    try {
      h.insertDatabaseRow('OWNERS', { CODE: 'A       ', NAME: 'Alpha' });
      h.insertDatabaseRow('OWNERS', { CODE: 'C       ', NAME: 'Current' });
      h.insertDatabaseRow('TASKS', { ID: '1', OWNER_CODE: 'C       ' });
      const state = await h.reply(await h.start('FORM', { 'TASKS.ID': '1' }), { action });
      const dialog = keyComboDialog(state);
      expect(dialog.mode).toBe(mode);
      expect(dialog.controls['OWNER.NAME']?.editable).toBe(false);
      expect(String(dialog.values['TASKS.OWNER_CODE']).trim()).toBe('C');
      expect(dialog.values['OWNER.NAME']).toBe('Alpha');
    } finally {
      await h.close();
    }
  },
);

test.each([false, true])(
  'review: initialized linked key narrows record candidates before the 1000-row limit (imported=%s)',
  async (imported) => {
    const h = createHarness('ReferenceListCandidateLimit' + imported, imported, (document) => {
      const tasks = newTable('TASKS', 'Tasks');
      const owners = newTable('OWNERS', 'Owners');
      tasks.fields = [
        makeField('ID', 'ID', 'INTEGER', 9, false),
        makeField('OWNER_CODE', 'Owner code', 'CHAR', 8, true),
      ];
      tasks.keys = [{ id: 'PK', type: 'PK', fields: ['ID'] }];
      tasks.references = [
        {
          id: 'owner',
          target: owners.id,
          alias: 'OWNER',
          fields: ['OWNER_CODE'],
          targetFields: ['CODE'],
          displayFields: ['NAME'],
          enforce: true,
          attributes: {},
        },
      ];
      tasks.scripts = [
        script(
          'initialize-owner',
          'BC',
          "TASKS_OWNER_CODE.setEditable(false);TASKS_OWNER_CODE.value='K0000000';",
        ),
      ];
      owners.fields = [
        makeField('CODE', 'Code', 'CHAR', 8, false),
        makeField('NAME', 'Name', 'VARCHAR', 24, false),
      ];
      owners.keys = [{ id: 'PK', type: 'PK', fields: ['CODE'] }];
      const form = newFunction('FORM', tasks, 'XF200');
      form.fields.push({
        source: 'OWNER.NAME',
        caption: 'Owner',
        options: 'PROMPT_LIST',
        visible: true,
      });
      document.tables.push(tasks, owners);
      document.functions.push(form);
    });
    try {
      const db = openDatabase(join(h.store.root, h.projectId, 'data.sqlite3'));
      try {
        const table = quoteIdentifier(physicalTable(db, h.document.id, 'OWNERS'));
        const insert = db.prepare('INSERT INTO ' + table + ' (CODE, NAME) VALUES (?, ?)');
        db.exec('BEGIN');
        for (let index = 0; index < 1000; index++)
          insert.run('K' + String(index).padStart(7, '0'), 'Owner ' + index);
        db.exec('COMMIT');
      } finally {
        db.close();
      }
      const state = await h.start('FORM');
      const candidates = keyComboDialog(state).recordLists?.['OWNER.NAME'] ?? [];
      expect(candidates.map((candidate) => candidate.label)).toEqual(['', 'Owner 0']);
      expect(candidates[1]?.key['TASKS.OWNER_CODE']).toBe('K0000000');
    } finally {
      await h.close();
    }
  },
);

test.each([false, true])(
  'review: reference candidates do not project protected unused target fields (imported=%s)',
  async (imported) => {
    const h = createHarness('ReferenceListProtectedProjection' + imported, imported, (document) => {
      document.attributes.UserTable = 'OWNERS';
      const tasks = newTable('TASKS', 'Tasks');
      const owners = newTable('OWNERS', 'Owners');
      tasks.fields = [
        makeField('ID', 'ID', 'INTEGER', 9, false),
        makeField('OWNER_CODE', 'Owner code', 'CHAR', 8, true),
      ];
      tasks.keys = [{ id: 'PK', type: 'PK', fields: ['ID'] }];
      tasks.references = [
        {
          id: 'owner',
          target: owners.id,
          alias: 'OWNER',
          fields: ['OWNER_CODE'],
          targetFields: ['CODE'],
          displayFields: ['NAME'],
          enforce: true,
          attributes: {},
        },
      ];
      owners.fields = [
        makeField('CODE', 'Code', 'CHAR', 8, false),
        makeField('NAME', 'Name', 'VARCHAR', 24, false),
        makeField('TXPASSWORD', 'Password', 'VARCHAR', 64, false),
      ];
      owners.keys = [{ id: 'PK', type: 'PK', fields: ['CODE'] }];
      const form = newFunction('FORM', tasks, 'XF200');
      form.fields.push({
        source: 'OWNER.NAME',
        caption: 'Owner',
        options: 'PROMPT_LIST',
        visible: true,
      });
      document.tables.push(tasks, owners);
      document.functions.push(form);
    });
    let db: ReturnType<typeof openDatabase> | undefined;
    try {
      h.insertDatabaseRow('OWNERS', {
        CODE: 'A       ',
        NAME: 'Alpha',
        TXPASSWORD: 'private-digest',
      });
      db = openDatabase(join(h.store.root, h.projectId, 'data.sqlite3'));
      bindCredentialSqlPolicy(db, h.document, true);
      const table = h.document.tables.find((item) => item.id === 'TASKS')!;
      const form = h.document.functions.find((item) => item.id === 'FORM')!;
      const candidates = recordListCandidates(
        db,
        h.document,
        table,
        form,
        'OWNER.NAME',
        { 'TASKS.OWNER_CODE': null },
        {
          'TASKS.OWNER_CODE': {
            editable: true,
            selectable: true,
            enabled: true,
            visible: true,
            warning: '',
            error: '',
            color: 'black',
          },
        },
      );
      expect(candidates.map((candidate) => candidate.label)).toEqual(['', 'Alpha']);
      expect(candidates[1]).toEqual({ label: 'Alpha', key: { 'TASKS.OWNER_CODE': 'A' } });
    } finally {
      db?.close();
      await h.close();
    }
  },
);

test.each([false, true])(
  'review: primary numeric result-set choices keep the prior item on a scale mismatch (imported=%s; XF200.java:2868–2878,3499–3505,3534–3537)',
  async (imported) => {
    const h = createHarness('DecimalResultSetChoiceScale' + imported, imported, (document) => {
      const rates = newTable('RATES', 'Rates');
      rates.fields = [
        makeField('ID', 'ID', 'INTEGER', 9, false),
        makeField('AMOUNT', 'Amount', 'DECIMAL', 15, true, 2),
      ];
      rates.keys = [{ id: 'PK', type: 'PK', fields: ['ID'] }];
      document.tables.push(rates);
      document.functions.push(newFunction('FORM', rates, 'XF200'));
    });
    const db = openDatabase(join(h.store.root, h.projectId, 'data.sqlite3'));
    const rules = new RuleExecution(db, h.document, 'FORM');
    try {
      bindSession(db, newRuntimeSession(db, h.document, 1), h.document);
      const table = h.document.tables.find((item) => item.id === 'RATES')!;
      const scope = { 'RATES.ID': '1', 'RATES.AMOUNT': '1.20' };
      rules.configureInsertKeyChoices(
        {
          'RATES.AMOUNT': {
            kind: 'choice',
            items: [
              { value: '0.4', code: '0.4' },
              { value: '1.2', code: '1.2' },
            ],
          },
        },
        [],
      );
      rules.initialize(table, { ID: '1', AMOUNT: '1.20' }, scope);
      const assigned = rules.loadInsertKeyChoices(
        table,
        { ID: '1', AMOUNT: '1.20' },
        scope,
        new Set(['RATES.AMOUNT']),
        'resultSet',
      );
      expect(assigned.AMOUNT).toBe('0.4');
      expect(rules.insertKeyChoiceCodes(scope)['RATES.AMOUNT']).toBe('0.4');
    } finally {
      rules.close();
      db.close();
      await h.close();
    }
  },
);

test.each([false, true])(
  'RV-u4-12: PROMPT_CALL return to a reference-list field applies its first matching key (imported=%s; XF200.java:3271–3276,3518–3531,3814–3817,4677–4685)',
  async (imported) => {
    const h = createHarness('U7PromptCallReferenceList' + imported, imported, (document) => {
      const tasks = newTable('TASKS', 'Tasks');
      const owners = newTable('OWNERS', 'Owners');
      tasks.fields = [
        makeField('ID', 'ID', 'INTEGER', 9, false),
        makeField('GROUP_ID', 'Group ID', 'INTEGER', 9, true),
        makeField('OWNER_CODE', 'Owner code', 'CHAR', 8, true),
        makeField('PICK', 'Pick', 'CHAR', 8, true),
      ];
      tasks.keys = [{ id: 'PK', type: 'PK', fields: ['ID'] }];
      tasks.references = [
        {
          id: 'group',
          target: 'GROUPS',
          alias: 'GROUP',
          fields: ['TASKS.GROUP_ID'],
          targetFields: ['ID'],
          displayFields: ['ID'],
          enforce: true,
          attributes: {},
        },
        {
          id: 'owner',
          target: owners.id,
          alias: 'OWNER',
          fields: ['GROUP.ID'],
          targetFields: ['GROUP_ID'],
          displayFields: ['NAME'],
          enforce: true,
          attributes: {},
        },
      ];
      owners.fields = [
        makeField('ID', 'ID', 'INTEGER', 9, false),
        makeField('CODE', 'Code', 'CHAR', 8, false),
        makeField('NAME', 'Name', 'VARCHAR', 24, false),
        makeField('GROUP_ID', 'Group ID', 'INTEGER', 9, false),
      ];
      owners.keys = [{ id: 'PK', type: 'PK', fields: ['ID'] }];
      const form = newFunction('FORM', tasks, 'XF200');
      form.fields.find(({ source }) => source === 'TASKS.PICK')!.options =
        'PROMPT_CALL(OWNERS_LOOKUP),PROMPT_CALL_TO_GET(OWNERS.CODE;OWNERS.NAME),PROMPT_CALL_TO_GET_TO(TASKS.OWNER_CODE;OWNER.NAME)';
      form.fields.push({
        source: 'OWNER.NAME',
        caption: 'Owner',
        options: 'PROMPT_LIST',
        visible: true,
      });
      form.fields.push({ source: 'GROUP.ID', caption: 'Group ID', options: '', visible: false });
      const groups = newTable('GROUPS', 'Groups');
      groups.fields = [makeField('ID', 'ID', 'INTEGER', 9, false)];
      groups.keys = [{ id: 'PK', type: 'PK', fields: ['ID'] }];
      const lookup = newFunction('OWNERS_LOOKUP', owners, 'XF100');
      lookup.attributes.ParmType = 'COLUMNS';
      lookup.attributes.OrderBy = 'CODE';
      lookup.columns.push({ source: 'OWNERS.NAME', caption: 'Name', options: '', visible: true });
      document.tables.push(tasks, groups, owners);
      document.functions.push(form, lookup);
    });
    try {
      h.insertDatabaseRow('GROUPS', { ID: '1' });
      h.insertDatabaseRow('OWNERS', { ID: '1', CODE: 'A', NAME: 'Alpha', GROUP_ID: '1' });
      h.insertDatabaseRow('OWNERS', { ID: '2', CODE: 'B', NAME: 'Beta', GROUP_ID: '1' });
      h.insertDatabaseRow('OWNERS', { ID: '3', CODE: 'C', NAME: 'Beta', GROUP_ID: '1' });
      h.insertDatabaseRow('TASKS', { ID: '1', GROUP_ID: '1', OWNER_CODE: 'A', PICK: null });
      let state = await h.start('FORM', { ID: '1', INSTANCE_MODE: 'EDIT' });
      state = await h.reply(state, { action: 'prompt', source: 'TASKS.PICK' });
      const page = h.store.queryExecution(
        h.projectId,
        state.id,
        state.pending!.stepId,
        { search: 'Beta' },
        'owner',
      );
      state = await h.reply(state, {
        selection: { key: page.records[0]!.key, revision: page.records[0]!.revision },
      });
      expect(keyComboDialog(state).values).toMatchObject({
        'TASKS.ID': '1',
        'GROUP.ID': '1',
        'OWNER.NAME': 'Beta',
      });
      expect(() => h.reply(state, { action: 'save', values: { 'TASKS.ID': '9' } })).toThrow(
        '変更できない項目です: TASKS.ID',
      );
      expect(h.rows('TASKS')).toMatchObject([{ ID: 1n }]);
    } finally {
      await h.close();
    }
  },
);

test('an unreconstructable INSERT return slot does not veto the write or erase a typed sibling', async () => {
  const h = createHarness('U4FallbackSlots', false, (doc) => {
    const table = newTable('T', 'Record');
    const bytes = makeField('BYTES', 'Bytes', 'BYTEA', 0, true);
    const mask = makeField('MASK', 'Integer mask', 'BIGINT', 19, true);
    mask.attributes.TypeOptions = 'NO_EDIT';
    const scale = makeField('WIDE', 'Wide scale', 'DOUBLE', 18, true, 12);
    table.fields = [makeField('ID', 'ID', 'INTEGER', 9, false), bytes, mask, scale];
    table.keys = [{ id: 'PK', type: 'PK', fields: ['ID'] }];
    const form = newFunction('FORM', table, 'XF200');
    form.attributes.KeyFields = 'ID;BYTES;MASK;WIDE';
    doc.tables.push(table);
    doc.functions.push(form);
  });
  try {
    const done = await h.reply(await h.start('FORM'), {
      action: 'save',
      values: { 'T.ID': '7', 'T.BYTES': 'QVE9PQ==', 'T.MASK': '2147483648', 'T.WIDE': '1.5' },
      binaryInputs: ['T.BYTES'],
    });
    expect(done.status, done.error ?? done.pending?.dialog.message).toBe('completed');
    expect(done.result).toMatchObject({
      ID: 7,
      BYTES: { $xteaBytes: 'QVE9PQ==' },
      MASK: '2147483648',
      WIDE: 0,
    });
    expect(h.rows('T')).toMatchObject([
      { ID: 7n, BYTES: new Uint8Array(Buffer.from('AQ==')), MASK: 2147483648n, WIDE: 1.5 },
    ]);
  } finally {
    await h.close();
  }
});

test.each(['replace-number', 'replace-string', 'remove'] as const)(
  'AC script %s edit on published numeric INSERT key survives to caller and result',
  async (edit) => {
    const h = createHarness('U4AcEdit' + edit.replace('-', ''), false, (doc) => {
      const table = newTable('EDITS', 'Edits');
      table.fields = [
        makeField('ID', 'ID', 'INTEGER', 9, false),
        makeField('LABEL', 'Label', 'VARCHAR', 30, false),
      ];
      table.keys = [{ id: 'PK', type: 'PK', fields: ['ID'] }];
      table.scripts = [
        script(
          'ac',
          'AC',
          `
          if (typeof instance.returnMap.get('ID') !== 'number' || instance.returnMap.get('ID') !== 7)
            throw Error('AC expected numeric 7, got ' + typeof instance.returnMap.get('ID') + ':' + instance.returnMap.get('ID'));
          ${
            edit === 'replace-number'
              ? "instance.returnMap.put('ID', 999);"
              : edit === 'replace-string'
                ? "instance.returnMap.put('ID', 'override');"
                : "instance.returnMap.remove('ID');"
          }
          `,
        ),
      ];
      const form = newFunction('EDITS_FORM', table, 'XF200');
      form.fields = [];
      addScreenField(form, table, 'ID');
      addScreenField(form, table, 'LABEL');
      const caller = newFunction('EDITS_CALLER', table, 'XF000');
      caller.table = '';
      caller.fields = [];
      caller.columns = [];
      caller.filters = [];
      caller.scripts = [
        script(
          'run',
          'execute',
          `
          instance.callFunction('EDITS_FORM');
          instance.returnMap.put('CALLER_HAS_ID', instance.returnMap.containsKey('ID'));
          `,
        ),
      ];
      doc.tables.push(table);
      doc.functions.push(form, caller);
    });
    try {
      let state = await h.start('EDITS_CALLER', {});
      state = await h.reply(state, {
        action: 'save',
        values: { 'EDITS.ID': '7', 'EDITS.LABEL': edit },
      });
      expect(state.status, state.error).toBe('completed');
      if (edit === 'remove') {
        expect(state.result).toMatchObject({ RETURN_CODE: '10', CALLER_HAS_ID: false });
        expect(state.result).not.toHaveProperty('ID');
      } else {
        expect(state.result).toMatchObject({
          RETURN_CODE: '10',
          CALLER_HAS_ID: true,
          ID: edit === 'replace-number' ? 999 : 'override',
        });
      }
      expect(h.rows('EDITS')[0]).toMatchObject({ ID: 7n, LABEL: edit });
    } finally {
      await h.close();
    }
  },
);

test.each([false, true])(
  'XF200 UPDATE and DELETE preserve caller-supplied key types without overwriting returnMap (imported=%s)',
  async (imported) => {
    const h = createHarness('U4UpdDel', imported, (doc) => {
      const table = newTable('ROWS', 'Rows');
      table.fields = [
        makeField('ID', 'ID', 'INTEGER', 9, false),
        makeField('LABEL', 'Label', 'VARCHAR', 30, false),
      ];
      table.keys = [{ id: 'PK', type: 'PK', fields: ['ID'] }];
      const form = newFunction('ROWS_FORM', table, 'XF200');
      form.fields = [];
      addScreenField(form, table, 'ID');
      addScreenField(form, table, 'LABEL');
      const caller = newFunction('ROWS_CALLER', table, 'XF000');
      caller.table = '';
      caller.fields = [];
      caller.columns = [];
      caller.filters = [];
      caller.scripts = [
        script(
          'run',
          'execute',
          `
          instance.callFunction('ROWS_FORM');
          instance.returnMap.put('CALLER_ID_TYPE', typeof instance.returnMap.get('ID'));
          `,
        ),
      ];
      doc.tables.push(table);
      doc.functions.push(form, caller);
    });
    try {
      h.store.writeApplicationRecord(h.projectId, 'ROWS_FORM', 'create', {
        definitionRevision: 1,
        values: { ID: '1', LABEL: 'one' },
      });
      h.store.writeApplicationRecord(h.projectId, 'ROWS_FORM', 'create', {
        definitionRevision: 1,
        values: { ID: '2', LABEL: 'two' },
      });

      // UPDATE with string caller key '1' -> stays string '1'
      let s1 = await h.start('ROWS_CALLER', { ID: '1' });
      s1 = await h.reply(s1, { action: 'edit' });
      s1 = await h.reply(s1, { action: 'save', values: { 'ROWS.LABEL': 'one-edited' } });
      expect(s1.status, s1.error).toBe('completed');
      expect(s1.result).toMatchObject({ RETURN_CODE: '20', ID: '1', CALLER_ID_TYPE: 'string' });

      // UPDATE with numeric caller key 1 -> stays number 1
      let s2 = await h.start('ROWS_CALLER', { ID: 1 });
      s2 = await h.reply(s2, { action: 'edit' });
      s2 = await h.reply(s2, { action: 'save', values: { 'ROWS.LABEL': 'one-edited-2' } });
      expect(s2.status, s2.error).toBe('completed');
      expect(s2.result).toMatchObject({ RETURN_CODE: '20', ID: 1, CALLER_ID_TYPE: 'number' });

      // DELETE with string caller key '2' -> stays string '2'
      let s3 = await h.start('ROWS_CALLER', { ID: '2' });
      s3 = await h.reply(s3, { action: 'delete' });
      s3 = await h.reply(s3, { choice: 0 });
      expect(s3.status, s3.error).toBe('completed');
      expect(s3.result).toMatchObject({ RETURN_CODE: '30', ID: '2', CALLER_ID_TYPE: 'string' });

      // DELETE with numeric caller key 1 -> stays number 1
      let s4 = await h.start('ROWS_CALLER', { ID: 1 });
      s4 = await h.reply(s4, { action: 'delete' });
      s4 = await h.reply(s4, { choice: 0 });
      expect(s4.status, s4.error).toBe('completed');
      expect(s4.result).toMatchObject({ RETURN_CODE: '30', ID: 1, CALLER_ID_TYPE: 'number' });
    } finally {
      await h.close();
    }
  },
);

test.each([false, true])(
  'FunctionAfterInsert still receives string key while parent XF200 returns numeric key and ContinueAdd updates numeric key (imported=%s)',
  async (imported) => {
    const h = createHarness('U4AfterCont', imported, (doc) => {
      const table = newTable('EVENTS', 'Events');
      table.fields = [
        makeField('ID', 'ID', 'INTEGER', 9, false),
        makeField('LABEL', 'Label', 'VARCHAR', 30, false),
      ];
      table.keys = [{ id: 'PK', type: 'PK', fields: ['ID'] }];
      const successor = newFunction('EVENTS_AFTER', table, 'XF000');
      successor.table = '';
      successor.fields = [];
      successor.columns = [];
      successor.filters = [];
      successor.scripts = [
        script(
          'run',
          'execute',
          `
          var p = instance.parmMap.get('ID');
          if (typeof p !== 'string' || p !== '2')
            throw Error('FunctionAfterInsert expected string "2", got ' + typeof p + ':' + p);
          instance.setProcessLog('AFTER_PARAM_OK:' + typeof p + ':' + p);
          instance.returnMap.put('RETURN_CODE', '00');
          `,
        ),
      ];
      const withAfter = newFunction('EVENTS_WITH_AFTER', table, 'XF200');
      withAfter.attributes.FunctionAfterInsert = successor.id;
      withAfter.fields = [];
      addScreenField(withAfter, table, 'ID');
      addScreenField(withAfter, table, 'LABEL');

      const withContinue = newFunction('EVENTS_CONT', table, 'XF200');
      withContinue.attributes.ContinueAdd = 'T';
      withContinue.fields = [];
      addScreenField(withContinue, table, 'ID');
      addScreenField(withContinue, table, 'LABEL');

      doc.tables.push(table);
      doc.functions.push(successor, withAfter, withContinue);
    });
    try {
      // FunctionAfterInsert: child receives string '2', parent returns numeric 2
      let afterState = await h.start('EVENTS_WITH_AFTER', {});
      afterState = await h.reply(afterState, {
        action: 'save',
        values: { 'EVENTS.ID': '2', 'EVENTS.LABEL': 'with-after' },
      });
      expect(afterState.status, afterState.error).toBe('completed');
      expect(afterState.result).toMatchObject({ RETURN_CODE: '10', ID: 2 });
      expect(typeof afterState.result!.ID).toBe('number');
      expect(afterState.logs).toContain('AFTER_PARAM_OK:string:2');

      // ContinueAdd twice: ID updates 10 -> 11 as JS numbers
      let contState = await h.start('EVENTS_CONT', {});
      contState = await h.reply(contState, {
        action: 'save',
        values: { 'EVENTS.ID': '10', 'EVENTS.LABEL': 'first' },
      });
      expect(contState.pending!.dialog.kind).toBe('option');
      contState = await h.reply(contState, { choice: 1 });
      contState = await h.reply(contState, {
        action: 'save',
        values: { 'EVENTS.ID': '11', 'EVENTS.LABEL': 'second' },
      });
      expect(contState.pending!.dialog.kind).toBe('option');
      contState = await h.reply(contState, { choice: 0 });
      expect(contState.status, contState.error).toBe('completed');
      expect(contState.result).toMatchObject({ RETURN_CODE: '10', ID: 11 });
      expect(typeof contState.result!.ID).toBe('number');
    } finally {
      await h.close();
    }
  },
);

test('XF200 PROMPT_CALL exchanges wrapped 00 with numeric Long text and Double sign intact', async () => {
  const h = createHarness('U4Prompt', false, (doc) => {
    const parent = newTable('PARENT', 'Parent');
    parent.fields = [
      makeField('PID', 'PID', 'INTEGER', 9, false),
      makeField('REF_ID', 'RefID', 'INTEGER', 9, true),
      makeField('REF_RATE', 'RefRate', 'DOUBLE', 15, true, 2),
    ];
    parent.keys = [{ id: 'PK', type: 'PK', fields: ['PID'] }];
    const child = newTable('CHILD', 'Child');
    child.fields = [
      makeField('ID', 'ID', 'INTEGER', 9, false),
      makeField('LABEL', 'Label', 'VARCHAR', 30, false),
      makeField('RATE', 'Rate', 'DOUBLE', 15, true, 2),
    ];
    child.fields[2]!.attributes.TypeOptions = 'ACCEPT_MINUS';
    child.keys = [{ id: 'PK', type: 'PK', fields: ['ID'] }];
    const childForm = newFunction('CHILD_ADD', child, 'XF200');
    childForm.attributes.KeyFields = 'ID;RATE';

    const parentForm = newFunction('PARENT_FORM', parent, 'XF200');
    parentForm.fields = [];
    addScreenField(parentForm, parent, 'PID');
    const wrapper = newFunction('CHILD_PROMPT', child, 'XF000');
    wrapper.table = '';
    wrapper.fields = [];
    wrapper.columns = [];
    wrapper.filters = [];
    wrapper.scripts = [
      script(
        'run',
        'execute',
        `
        instance.callFunction('CHILD_ADD');
        if (instance.returnMap.get('RETURN_CODE') === '10') {
          if (instance.returnMap.get('ID') !== 55 || !Object.is(instance.returnMap.get('RATE'), -0))
            throw Error('expected numeric ID and signed Double zero from CHILD_ADD');
          instance.returnMap.put('RETURN_CODE', '00');
        }
        `,
      ),
    ];
    addScreenField(
      parentForm,
      parent,
      'REF_ID',
      'PROMPT_CALL(CHILD_PROMPT),PROMPT_CALL_TO_GET(ID;RATE),PROMPT_CALL_TO_GET_TO(PARENT.REF_ID;PARENT.REF_RATE)',
    );
    addScreenField(parentForm, parent, 'REF_RATE');

    doc.tables.push(parent, child);
    doc.functions.push(childForm, wrapper, parentForm);
  });
  try {
    let state = await h.start('PARENT_FORM', {});
    state = await h.reply(state, {
      action: 'prompt',
      source: 'PARENT.REF_ID',
      values: { 'PARENT.PID': '1' },
    });
    expect((state.pending!.dialog as RecordDialog).functionId).toBe('CHILD_ADD');
    state = await h.reply(state, {
      action: 'save',
      values: { 'CHILD.ID': '55', 'CHILD.LABEL': 'prompted', 'CHILD.RATE': '-0.0' },
    });
    expect((state.pending!.dialog as RecordDialog).functionId).toBe('PARENT_FORM');
    expect((state.pending!.dialog as RecordDialog).values).toMatchObject({
      'PARENT.REF_ID': '55',
      'PARENT.REF_RATE': '-0.0',
    });
    state = await h.reply(state, { action: 'save' });
    expect(state.status, state.error).toBe('completed');
    expect(state.result).toMatchObject({ RETURN_CODE: '10', PID: 1 });
    expect(h.rows('PARENT')[0]).toMatchObject({ PID: 1n, REF_ID: 55n });
  } finally {
    await h.close();
  }
});

test.each([false, true])(
  'U7 row 13: virtual BOOLEAN keys use the explicit STRING component path (imported=%s; XFUtility.java:843–876,1056–1098; XF200.java:2457–2458,3136–3163)',
  async (imported) => {
    const h = createHarness('U7DefaultStringKey' + imported, imported, (doc) => {
      const table = newTable('T', 'Record');
      const value = makeField('OPAQUE', 'Opaque', 'BOOLEAN', 1, true);
      value.virtual = true;
      value.attributes.TypeOptions = 'VIRTUAL';
      const empty = makeField('EMPTY', 'Empty', 'BOOLEAN', 1, true);
      empty.virtual = true;
      empty.attributes.TypeOptions = 'VIRTUAL';
      table.fields = [makeField('ID', 'Id', 'INTEGER', 9, false), value, empty];
      table.keys = [{ id: 'PK', type: 'PK', fields: ['ID'] }];
      table.scripts = [
        script('bc', 'BC', "T_OPAQUE.setValue('1');T_EMPTY.setValue(null);"),
        script(
          'ac',
          'AC',
          "instance.returnMap.put('AC_OPAQUE',T_OPAQUE.getValue());instance.returnMap.put('AC_EMPTY',T_EMPTY.getValue());",
        ),
      ];
      const form = newFunction('FORM', table, 'XF200');
      form.attributes.KeyFields = 'ID;OPAQUE;EMPTY';
      doc.tables.push(table);
      doc.functions.push(form);
    });
    try {
      const done = await h.reply(await h.start('FORM'), {
        action: 'save',
        values: { 'T.ID': '1' },
      });
      expect(done.status, done.error ?? done.pending?.dialog.message).toBe('completed');
      expect(done.result).toMatchObject({
        OPAQUE: '1',
        EMPTY: '',
        AC_OPAQUE: '1',
        AC_EMPTY: '',
      });
      expect(h.rows('T')).toHaveLength(1);
    } finally {
      await h.close();
    }
  },
);

test.each([false, true])(
  'U7 row 13: virtual unclassified keys use the default STRING component (imported=%s; XFUtility.java:843–876,1056–1098; XF200.java:2457–2458,3136–3163)',
  async (imported) => {
    const h = createHarness('U7DefaultStringFallback' + imported, imported, (doc) => {
      const table = newTable('T', 'Record');
      const value = makeField('OPAQUE', 'Opaque', 'UNCLASSIFIED', 20, true);
      value.virtual = true;
      value.attributes.TypeOptions = 'VIRTUAL';
      const empty = makeField('EMPTY', 'Empty', 'UNCLASSIFIED', 20, true);
      empty.virtual = true;
      empty.attributes.TypeOptions = 'VIRTUAL';
      table.fields = [makeField('ID', 'Id', 'INTEGER', 9, false), value, empty];
      table.keys = [{ id: 'PK', type: 'PK', fields: ['ID'] }];
      table.scripts = [
        script(
          'bc',
          'BC',
          "if(T_OPAQUE.getBasicType()!=='STRING'||T_EMPTY.getBasicType()!=='STRING')throw Error('Unclassified virtual field did not use the default STRING component.');T_OPAQUE.setValue('unclassified text');T_EMPTY.setValue(null);",
        ),
        script(
          'ac',
          'AC',
          "instance.returnMap.put('AC_OPAQUE',T_OPAQUE.getValue());instance.returnMap.put('AC_EMPTY',T_EMPTY.getValue());",
        ),
      ];
      const form = newFunction('FORM', table, 'XF200');
      form.attributes.KeyFields = 'ID;OPAQUE;EMPTY';
      doc.tables.push(table);
      doc.functions.push(form);
    });
    try {
      expect(
        h.document.tables
          .find(({ id }) => id === 'T')
          ?.fields.filter(({ id }) => id === 'OPAQUE' || id === 'EMPTY')
          .map(({ id, type, virtual }) => ({ id, type, virtual })),
      ).toEqual([
        { id: 'OPAQUE', type: 'UNCLASSIFIED', virtual: true },
        { id: 'EMPTY', type: 'UNCLASSIFIED', virtual: true },
      ]);
      const done = await h.reply(await h.start('FORM'), {
        action: 'save',
        values: { 'T.ID': '1' },
      });
      expect(done.status, done.error ?? done.pending?.dialog.message).toBe('completed');
      expect(done.result).toMatchObject({
        OPAQUE: 'unclassified text',
        EMPTY: '',
        AC_OPAQUE: 'unclassified text',
        AC_EMPTY: '',
      });
      expect(h.rows('T')).toHaveLength(1);
    } finally {
      await h.close();
    }
  },
);

test.each([false, true])(
  'review: numeric blank choice uses the native numeric duplicate-probe value (imported=%s)',
  async (imported) => {
    const h = createHarness('NumericBlankChoiceProbe' + imported, imported, (doc) => {
      const table = newTable('T', 'Record');
      const code = makeField('CODE', 'Code', 'INTEGER', 9, true);
      code.attributes.TypeOptions = 'VALUES(1)';
      table.fields = [makeField('ID', 'ID', 'INTEGER', 9, false), code];
      table.keys = [{ id: 'PK', type: 'PK', fields: ['ID'] }];
      const form = newFunction('FORM', table, 'XF200');
      form.attributes.KeyFields = 'CODE';
      doc.tables.push(table);
      doc.functions.push(form);
    });
    try {
      h.insertDatabaseRow('T', { ID: '2', CODE: '0' });
      const duplicate = await h.reply(await h.start('FORM'), {
        action: 'check',
        values: { 'T.ID': '3', 'T.CODE': null },
        recordChoiceItems: { 'T.CODE': -1 },
      });
      expect(keyComboDialog(duplicate).message).toContain('重複');
    } finally {
      await h.close();
    }
  },
);

test.each([false, true])(
  'review: FLOAT NO_EDIT and default FLOAT/BOOLEAN null component values (imported=%s)',
  async (imported) => {
    const h = createHarness('FloatNoEditBasicTypes' + imported, imported, (doc) => {
      const table = newTable('T', 'Record');
      const amount = makeField('AMOUNT', 'Amount', 'DOUBLE', 18, true, 2);
      amount.attributes.TypeOptions = 'NO_EDIT';
      const floatType = makeField('FLOAT_TYPE', 'Float type', 'FLOAT', 18, true, 2);
      floatType.virtual = true;
      floatType.attributes.TypeOptions = 'VIRTUAL';
      const flag = makeField('FLAG', 'Flag', 'BOOLEAN', 1, true);
      flag.virtual = true;
      flag.attributes.TypeOptions = 'VIRTUAL';
      table.fields = [makeField('ID', 'ID', 'INTEGER', 9, false), amount, floatType, flag];
      table.keys = [{ id: 'PK', type: 'PK', fields: ['ID'] }];
      table.scripts = [
        script(
          'bc',
          'BC',
          `if(T_FLOAT_TYPE.getBasicType()!=='FLOAT'||T_FLOAT_TYPE.getNullValue()!==0||!T_FLOAT_TYPE.isNull()) throw Error('FLOAT null state mismatch');var flagNull=T_FLAG.getNullValue();if(flagNull!=='') throw Error('BOOLEAN null value mismatch');T_FLAG.setValue(flagNull);if(!T_FLAG.isNull()) throw Error('BOOLEAN null state mismatch');T_AMOUNT.setValue('2147483648.00');if(T_AMOUNT.getValue()!==2147483648) throw Error('FLOAT NO_EDIT rejected a valid value');`,
        ),
        script(
          'ac',
          'AC',
          `instance.returnMap.put('AC_AMOUNT',T_AMOUNT.getValue());instance.returnMap.put('AC_FLAG_NULL',T_FLAG.isNull());`,
        ),
      ];
      const form = newFunction('FORM', table, 'XF200');
      form.attributes.KeyFields = 'ID';
      addScreenField(form, table, 'ID');
      addScreenField(form, table, 'AMOUNT');
      addScreenField(form, table, 'FLOAT_TYPE');
      doc.tables.push(table);
      doc.functions.push(form);
    });
    try {
      const saved = await h.reply(await h.start('FORM'), {
        action: 'save',
        values: { 'T.ID': '1' },
      });
      expect(saved.status, saved.error ?? saved.pending?.dialog.message).toBe('completed');
      expect(saved.result).toMatchObject({
        RETURN_CODE: '10',
        AC_AMOUNT: 2147483648,
        AC_FLAG_NULL: true,
      });
    } finally {
      await h.close();
    }
  },
);

test.each([false, true])(
  'review: BYTEA draft may update its table-only type companion (imported=%s)',
  async (imported) => {
    const h = createHarness('ByteaTableOnlyCompanion' + imported, imported, (doc) => {
      const table = newTable('T', 'Record');
      const file = makeField('FILE', 'File', 'BYTEA', 0, true);
      file.attributes.ByteaTypeField = 'EXT';
      table.fields = [
        makeField('ID', 'ID', 'INTEGER', 9, false),
        file,
        makeField('EXT', 'Extension', 'VARCHAR', 20, true),
      ];
      table.keys = [{ id: 'PK', type: 'PK', fields: ['ID'] }];
      const form = newFunction('FORM', table, 'XF200');
      form.attributes.KeyFields = 'ID';
      addScreenField(form, table, 'ID');
      addScreenField(form, table, 'FILE');
      doc.tables.push(table);
      doc.functions.push(form);
    });
    try {
      const saved = await h.reply(await h.start('FORM'), {
        action: 'save',
        values: { 'T.ID': '1', 'T.FILE': 'AP+A', 'T.EXT': 'png' },
        binaryInputs: ['T.FILE'],
      });
      expect(saved.status, saved.error ?? saved.pending?.dialog.message).toBe('completed');
      expect(saved.result).toMatchObject({ RETURN_CODE: '10' });
      expect(h.rows('T')).toMatchObject([{ ID: 1n, EXT: 'png' }]);
    } finally {
      await h.close();
    }
  },
);

test.each([false, true])(
  'RV-d2u7-1111A-02: scripted fixed local PROMPT_LIST selects and saves its value (imported=%s)',
  async (imported) => {
    const h = createHarness('LocalPromptList' + imported, imported, (doc) => {
      const table = newTable('T', 'Record');
      const code = makeField('CODE', 'Code', 'VARCHAR', 8, true);
      code.attributes.TypeOptions = 'VALUES(A;B)';
      table.fields = [makeField('ID', 'ID', 'INTEGER', 9, false), code];
      table.keys = [{ id: 'PK', type: 'PK', fields: ['ID'] }];
      table.scripts = [script('bc', 'BC', "T_CODE.value='B';")];
      const form = newFunction('FORM', table, 'XF200');
      form.attributes.KeyFields = 'ID';
      addScreenField(form, table, 'ID');
      addScreenField(form, table, 'CODE', 'PROMPT_LIST');
      doc.tables.push(table);
      doc.functions.push(form);
    });
    try {
      const state = await h.start('FORM');
      const dialog = keyComboDialog(state);
      expect(dialog.choices['T.CODE']?.items.map((item) => item.value)).toEqual(['A', 'B']);
      expect(dialog.values['T.CODE']).toBe('B');
      const saved = await h.reply(state, {
        action: 'save',
        values: { ...dialog.values, 'T.ID': '1' },
      });
      expect(saved.status, saved.error ?? saved.pending?.dialog.message).toBe('completed');
      expect(h.rows('T')).toMatchObject([{ ID: 1n, CODE: 'B' }]);
    } finally {
      await h.close();
    }
  },
);

test.each([false, true])(
  'local PROMPT_LIST without fixed choices or a reference is visibly unavailable (imported=%s)',
  async (imported) => {
    const h = createHarness('UnconfiguredLocalPromptList' + imported, imported, (doc) => {
      const table = newTable('T', 'Record');
      table.fields = [
        makeField('ID', 'ID', 'INTEGER', 9, false),
        makeField('NAME', 'Name', 'VARCHAR', 24, true),
      ];
      table.keys = [{ id: 'PK', type: 'PK', fields: ['ID'] }];
      const form = newFunction('FORM', table, 'XF200');
      form.attributes.KeyFields = 'ID';
      addScreenField(form, table, 'ID');
      addScreenField(form, table, 'NAME', 'PROMPT_LIST');
      doc.tables.push(table);
      doc.functions.push(form);
    });
    try {
      const state = await h.start('FORM');
      const dialog = keyComboDialog(state);
      expect(dialog.controls['T.NAME']).toMatchObject({
        editable: false,
        selectable: false,
        error: expect.stringContaining('PROMPT_LIST'),
      });
      expect(() =>
        h.reply(state, {
          action: 'save',
          values: { ...dialog.values, 'T.ID': '1', 'T.NAME': 'arbitrary text' },
        }),
      ).toThrow('変更できない項目です: T.NAME');
      expect(h.rows('T')).toEqual([]);
    } finally {
      await h.close();
    }
  },
);

test.each([false, true])(
  'review: DECIMAL VALUES exact-match preserves the prior item for result text 2.0 (imported=%s)',
  async (imported) => {
    const h = createHarness('DecimalResultSetExactChoice' + imported, imported, (doc) => {
      const rates = newTable('RATES', 'Rates');
      rates.fields = [
        makeField('ID', 'ID', 'INTEGER', 9, false),
        makeField('AMOUNT', 'Amount', 'DECIMAL', 15, true, 1),
      ];
      rates.keys = [{ id: 'PK', type: 'PK', fields: ['ID'] }];
      doc.tables.push(rates);
      doc.functions.push(newFunction('FORM', rates, 'XF200'));
    });
    const db = openDatabase(join(h.store.root, h.projectId, 'data.sqlite3'));
    const rules = new RuleExecution(db, h.document, 'FORM');
    try {
      bindSession(db, newRuntimeSession(db, h.document, 1), h.document);
      const table = h.document.tables.find((item) => item.id === 'RATES')!;
      const scope = { 'RATES.ID': '1', 'RATES.AMOUNT': '1' };
      rules.configureInsertKeyChoices(
        {
          'RATES.AMOUNT': {
            kind: 'choice',
            items: [
              { value: '1', code: '1' },
              { value: '2', code: '2' },
            ],
          },
        },
        [],
      );
      rules.initialize(table, { ID: '1', AMOUNT: '1' }, scope);
      const assigned = rules.loadInsertKeyChoices(
        table,
        { ID: '1', AMOUNT: '2.0' },
        scope,
        new Set(['RATES.AMOUNT']),
        'resultSet',
      );
      expect(assigned.AMOUNT).toBe('1');
    } finally {
      db.close();
      await h.close();
    }
  },
);

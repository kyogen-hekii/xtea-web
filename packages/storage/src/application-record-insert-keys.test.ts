import { expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import {
  newDocument,
  newField,
  newFunction,
  newTable,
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
import { physicalTable, quoteIdentifier as quote } from './application-store';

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
  const reply = (
    state: Awaited<ReturnType<typeof start>>,
    input: {
      cancel?: boolean;
      action?: 'save' | 'check' | 'edit' | 'copy' | 'delete' | 'prompt';
      source?: string;
      choice?: number;
      values?: Record<string, string | null>;
    },
  ) =>
    store.replyExecution(
      projectId,
      state.id,
      {
        stepId: state.pending!.stepId,
        cancel: input.cancel ?? false,
        action: input.action,
        source: input.source,
        choice: input.choice,
        values: input.values ?? {},
      },
      'owner',
    );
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
  const close = async () => {
    await store.closeExecutions();
    rmSync(rootPath, { recursive: true, force: true });
  };
  return { store, projectId, document, start, reply, rows, close };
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

test.each([false, true])(
  'XF200 INSERT normalizes integer -0 to +0 and publishes DOUBLE 0 as JS number (imported=%s)',
  async (imported) => {
    const h = createHarness('U4NegZero', imported, (doc) => {
      const table = newTable('NZ', 'NegZero');
      table.fields = [
        makeField('ID', 'ID', 'INTEGER', 9, false),
        makeField('DBL', 'Dbl', 'DOUBLE', 15, true, 2),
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
          instance.returnMap.put('AC_ID_POS_ZERO', Object.is(id, 0));
          instance.returnMap.put('AC_ID_NEG_ZERO', Object.is(id, -0));
          instance.returnMap.put('AC_DBL_IS_ZERO_NUM', typeof dbl === 'number' && dbl === 0);
          `,
        ),
      ];
      const form = newFunction('NZ_FORM', table, 'XF200');
      form.attributes.KeyFields = 'ID;DBL';
      form.fields = [];
      addScreenField(form, table, 'ID');
      addScreenField(form, table, 'DBL');
      addScreenField(form, table, 'LABEL');
      doc.tables.push(table);
      doc.functions.push(form);
    });
    try {
      let state = await h.start('NZ_FORM', {});
      state = await h.reply(state, {
        action: 'save',
        values: { 'NZ.ID': '0', 'NZ.DBL': '-0.0', 'NZ.LABEL': 'neg-zero' },
      });
      expect(state.status, state.error).toBe('completed');
      expect(state.result).toMatchObject({
        RETURN_CODE: '10',
        ID: 0,
        DBL: 0,
        AC_ID_POS_ZERO: true,
        AC_ID_NEG_ZERO: false,
        AC_DBL_IS_ZERO_NUM: true,
      });
      expect(Object.is(state.result!.ID, 0)).toBe(true);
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
      h.store.writeApplicationRecord(h.projectId, 'NUMS_SEED', 'create', {
        definitionRevision: 1,
        values: {
          IDNUMBER: 'SEQ_INT',
          NRCURRENT: '9',
          NRNUMDIGIT: '0',
          TXPREFIX: '',
          FGWITHCD: 'F',
        },
      });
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
  'XF200 INSERT nullable KeyFields preserve SQL NULL and map native empty numeric text to 0 (imported=%s)',
  async (imported) => {
    const h = createHarness('U4NullableKey', imported, (doc) => {
      const table = newTable('NKEYS', 'NullableKeys');
      table.fields = [
        makeField('ID', 'ID', 'INTEGER', 9, false),
        makeField('OPT_INT', 'OptInt', 'INTEGER', 9, true),
        makeField('OPT_DEC', 'OptDec', 'DECIMAL', 8, true, 2),
        makeField('MODE', 'Mode', 'VARCHAR', 16, false),
      ];
      table.keys = [{ id: 'PK', type: 'PK', fields: ['ID'] }];
      table.scripts = [
        script(
          'bc',
          'BC',
          `
          if (NKEYS_MODE.value === 'empty') {
            NKEYS_OPT_INT.value = '';
            NKEYS_OPT_DEC.value = '';
          }
          `,
        ),
        script(
          'ac',
          'AC',
          `
          var r = instance.returnMap;
          r.put('AC_HAS_INT', r.containsKey('OPT_INT'));
          r.put('AC_INT_IS_NULL', r.get('OPT_INT') === null);
          r.put('AC_INT_TYPE', typeof r.get('OPT_INT'));
          r.put('AC_DEC_TYPE', typeof r.get('OPT_DEC'));
          `,
        ),
      ];
      const form = newFunction('NKEYS_FORM', table, 'XF200');
      form.attributes.KeyFields = 'OPT_INT;OPT_DEC';
      form.fields = [];
      for (const field of table.fields) addScreenField(form, table, field.id);
      doc.tables.push(table);
      doc.functions.push(form);
    });
    try {
      // SQL NULL stays null
      let state = await h.start('NKEYS_FORM', {});
      state = await h.reply(state, {
        action: 'save',
        values: { 'NKEYS.ID': '1', 'NKEYS.MODE': 'null' },
      });
      expect(state.status, state.error).toBe('completed');
      expect(state.result).toMatchObject({
        RETURN_CODE: '10',
        OPT_INT: null,
        OPT_DEC: null,
        AC_HAS_INT: true,
        AC_INT_IS_NULL: true,
      });
      expect(state.result).not.toHaveProperty('ID');
      expect(h.rows('NKEYS')[0]).toMatchObject({ ID: 1n, OPT_INT: null, OPT_DEC: null });

      // Native empty string on numeric fields persists 0 and publishes 0
      state = await h.start('NKEYS_FORM', {});
      state = await h.reply(state, {
        action: 'save',
        values: { 'NKEYS.ID': '2', 'NKEYS.MODE': 'empty' },
      });
      expect(state.status, state.error).toBe('completed');
      expect(state.result).toMatchObject({
        RETURN_CODE: '10',
        OPT_INT: 0,
        OPT_DEC: 0,
        AC_INT_TYPE: 'number',
        AC_DEC_TYPE: 'number',
      });
      expect(h.rows('NKEYS')[1]).toMatchObject({ ID: 2n, OPT_INT: 0n });
    } finally {
      await h.close();
    }
  },
);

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

test('PROMPT_CALL receiving XF200 INSERT numeric INTEGER key populates parent field cleanly', async () => {
  const h = createHarness('U4Prompt', false, (doc) => {
    const parent = newTable('PARENT', 'Parent');
    parent.fields = [
      makeField('PID', 'PID', 'INTEGER', 9, false),
      makeField('REF_ID', 'RefID', 'INTEGER', 9, true),
    ];
    parent.keys = [{ id: 'PK', type: 'PK', fields: ['PID'] }];
    const child = newTable('CHILD', 'Child');
    child.fields = [
      makeField('ID', 'ID', 'INTEGER', 9, false),
      makeField('LABEL', 'Label', 'VARCHAR', 30, false),
    ];
    child.keys = [{ id: 'PK', type: 'PK', fields: ['ID'] }];
    const childForm = newFunction('CHILD_ADD', child, 'XF200');
    childForm.fields = [];
    addScreenField(childForm, child, 'ID');
    addScreenField(childForm, child, 'LABEL');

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
          if (typeof instance.returnMap.get('ID') !== 'number')
            throw Error('expected numeric ID from CHILD_ADD');
          instance.returnMap.put('RETURN_CODE', '00');
        }
        `,
      ),
    ];
    addScreenField(
      parentForm,
      parent,
      'REF_ID',
      'PROMPT_CALL(CHILD_PROMPT),PROMPT_CALL_TO_GET(ID),PROMPT_CALL_TO_GET_TO(PARENT.REF_ID)',
    );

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
      values: { 'CHILD.ID': '55', 'CHILD.LABEL': 'prompted' },
    });
    expect((state.pending!.dialog as RecordDialog).functionId).toBe('PARENT_FORM');
    expect((state.pending!.dialog as RecordDialog).values['PARENT.REF_ID']).toBe('55');
    state = await h.reply(state, { action: 'save' });
    expect(state.status, state.error).toBe('completed');
    expect(state.result).toMatchObject({ RETURN_CODE: '10', PID: 1 });
    expect(h.rows('PARENT')[0]).toMatchObject({ PID: 1n, REF_ID: 55n });
  } finally {
    await h.close();
  }
});

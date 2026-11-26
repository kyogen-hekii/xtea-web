import { expect, test } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  newDocument,
  newField,
  newFunction,
  newTable,
  nativeXf200ByteaCompanionSource,
  nativeXf200FieldSources,
  type ModelDocument,
} from '@xtea/model';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import { ProjectStore } from './index';
import { openDatabase, transaction } from './sqlite';
import { physicalTable, quoteIdentifier } from './application-store';
import { RuleExecution } from './application-rule-execution';
import { bindSession, newRuntimeSession } from './application-session';
import { headerDetailFixture } from '../../../tests/fixtures/header-detail';

function definition(imported: boolean, includeFunctionCompanion = true): ModelDocument {
  if (imported) {
    const xml = `<System Name="NativeBinary"><Table ID="RECORDS" Name="Records"><Field ID="ID" Name="Id" Type="CHAR" Size="8" Nullable="F"/><Field ID="RAW" Name="Raw" Type="BYTEA" Size="0" Nullable="T" ByteaTypeField="KIND"/><Field ID="KIND" Name="Type" Type="VARCHAR" Size="20" Nullable="T"/><Field ID="FIXED" Name="Fixed" Type="BINARY" Size="5" Nullable="T"/><Field ID="VARIABLE" Name="Variable" Type="VARBINARY" Size="5" Nullable="T"/><Field ID="BLOBVALUE" Name="Blob" Type="BLOB" Size="0" Nullable="T"/><Key Type="PK" Fields="ID"/></Table><Function ID="EDIT" Name="Edit" Type="XF200" PrimaryTable="RECORDS"><Field DataSource="RECORDS.ID"/><Field DataSource="RECORDS.RAW"/><Field DataSource="RECORDS.KIND"/><Field DataSource="RECORDS.FIXED"/><Field DataSource="RECORDS.VARIABLE"/><Field DataSource="RECORDS.BLOBVALUE"/><Tab Order="1" Caption="Main"><TabField Order="1" DataSource="RECORDS.RAW"/></Tab></Function></System>`;
    const definitionXml = includeFunctionCompanion
      ? xml
      : xml.replace('<Field DataSource="RECORDS.KIND"/>', '');
    const { bundle, sources } = importLegacyFiles({
      name: 'native',
      files: [{ name: 'native.xeaf', base64: Buffer.from(definitionXml).toString('base64') }],
    });
    return applicationFromLegacy(
      bundle,
      Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
    ).documents[0]!;
  }
  const document = newDocument('runtime', 'WebBinary', 'Web binary');
  const table = newTable('RECORDS', 'Records');
  table.fields = [
    { ...newField('ID', 'Id'), type: 'CHAR', size: 8, nullable: false },
    { ...newField('RAW', 'Raw'), type: 'BYTEA', size: 0, attributes: { ByteaTypeField: 'KIND' } },
    { ...newField('KIND', 'Type'), type: 'VARCHAR', size: 20 },
    { ...newField('FIXED', 'Fixed'), type: 'BINARY', size: 5 },
    { ...newField('VARIABLE', 'Variable'), type: 'VARBINARY', size: 5 },
    { ...newField('BLOBVALUE', 'Blob'), type: 'BLOB', size: 0 },
  ];
  table.keys = [{ type: 'PK', fields: ['ID'] }];
  document.tables = [table];
  const edit = newFunction('EDIT', table, 'XF200');
  if (!includeFunctionCompanion)
    edit.fields = edit.fields.filter((field) => field.source !== 'RECORDS.KIND');
  document.functions = [edit];
  return document;
}

function scriptOnlyByteaDocument(imported: boolean, referenceField = 'EXT'): ModelDocument {
  if (imported) {
    const xml =
      '<System Name="ScriptBytea"><Table ID="TASKS" Name="Tasks"><Field ID="ID" Name="Id" Type="CHAR" Size="8" Nullable="F"/><Field ID="RAW" Name="Raw" Type="BYTEA" Size="0" Nullable="T" ByteaTypeField="EXT"/><Field ID="EXT" Name="Table extension" Type="VARCHAR" Size="20" Nullable="T"/><Field ID="REF_ID" Name="Reference ID" Type="CHAR" Size="8" Nullable="T"/><Key Type="PK" Fields="ID"/><Refer Order="1" ToTable="FILE_TYPES" TableAlias="R" WithKeyFields="TASKS.REF_ID" ToKeyFields="ID" Fields="EXT"/><Script Name="Update" EventP="BU" EventR="BU()"><![CDATA[.value = null; R_EXT.value = null;]]></Script></Table><Table ID="FILE_TYPES" Name="File types"><Field ID="ID" Name="Id" Type="CHAR" Size="8" Nullable="F"/><Field ID="EXT" Name="Reference extension" Type="VARCHAR" Size="20" Nullable="T"/><Key Type="PK" Fields="ID"/></Table><Function ID="EDIT" Name="Edit" Type="XF200" PrimaryTable="TASKS"><Field DataSource="TASKS.ID"/><Field DataSource="TASKS.RAW"/><Field DataSource="TASKS.REF_ID"/></Function></System>';
    const importXml =
      referenceField === 'EXT'
        ? xml
        : xml.replace('Fields="EXT"/><Script', 'Fields="' + referenceField + '"/><Script');
    const { bundle, sources } = importLegacyFiles({
      name: 'script bytea',
      files: [{ name: 'script-bytea.xeaf', base64: Buffer.from(importXml).toString('base64') }],
    });
    return applicationFromLegacy(
      bundle,
      Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
    ).documents[0]!;
  }
  const document = newDocument('runtime', 'ScriptBytea', 'Script bytea');
  const table = newTable('TASKS', 'Tasks');
  const raw = { ...newField('RAW', 'Raw'), type: 'BYTEA' };
  raw.attributes.ByteaTypeField = 'EXT';
  table.fields = [
    { ...newField('ID', 'Id'), type: 'CHAR', nullable: false },
    raw,
    newField('EXT', 'Table extension'),
    newField('REF_ID', 'Reference ID'),
  ];
  table.keys = [{ type: 'PK', fields: ['ID'] }];
  table.references = [
    {
      id: 'file-types',
      target: 'FILE_TYPES',
      alias: 'R',
      fields: ['TASKS.REF_ID'],
      targetFields: ['ID'],
      displayFields: [referenceField],
      enforce: false,
      attributes: {},
    },
  ];
  table.scripts = [
    {
      id: 'update',
      name: 'Update',
      event: 'BU',
      phase: '',
      text: '.value = null; R_EXT.value = null;',
      attributes: {},
    },
  ];
  const reference = newTable('FILE_TYPES', 'File types');
  reference.fields = [
    { ...newField('ID', 'Id'), type: 'CHAR', nullable: false },
    newField('EXT', 'Reference extension'),
  ];
  reference.keys = [{ type: 'PK', fields: ['ID'] }];
  document.tables = [table, reference];
  const fn = newFunction('EDIT', table, 'XF200');
  fn.fields = fn.fields.filter((field) => field.source !== 'TASKS.EXT');
  document.functions = [fn];
  return document;
}

function importDocument(document: ModelDocument): ModelDocument {
  const xml = exportRuntimeFunctionsXml(document);
  const { bundle, sources } = importLegacyFiles({
    name: document.name,
    files: [{ name: `${document.id}.xeaf`, base64: Buffer.from(xml).toString('base64') }],
  });
  return applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
  ).documents[0]!;
}

test.each([false, true])(
  'script-only BYTEA reference companion precedes the primary fallback (authored/imported=%s; XF200.java:731–817; XFUtility.java:438–520)',
  (imported) => {
    const document = scriptOnlyByteaDocument(imported);
    const table = document.tables.find((item) => item.id === 'TASKS')!;
    const fn = document.functions.find((item) => item.id === 'EDIT')!;
    const sources = nativeXf200FieldSources(document, fn, table);
    expect(sources.indexOf('R.EXT')).toBeGreaterThanOrEqual(0);
    expect(sources.indexOf('R.EXT')).toBeLessThan(sources.indexOf('TASKS.EXT'));
    expect(nativeXf200ByteaCompanionSource(document, fn, table, 'EXT')).toBe('R.EXT');
  },
);

test.each([
  [false, 'function KeyFields'],
  [true, 'function KeyFields'],
  [false, 'table SK'],
  [true, 'table SK'],
] as const)(
  'XF200 KeyFields and SK precede script-only BYTEA companions (%s; %s; XF200.java:715–737,4001–4041)',
  (imported, priority) => {
    let document = scriptOnlyByteaDocument(false);
    const table = document.tables.find((item) => item.id === 'TASKS')!;
    const fn = document.functions.find((item) => item.id === 'EDIT')!;
    if (priority === 'function KeyFields') fn.attributes.KeyFields = 'ID;EXT';
    else table.keys.push({ type: 'SK', fields: ['EXT'] });
    if (imported) document = importDocument(document);
    const importedTable = document.tables.find((item) => item.id === 'TASKS')!;
    const importedFn = document.functions.find((item) => item.id === 'EDIT')!;
    const sources = nativeXf200FieldSources(document, importedFn, importedTable);
    expect(sources.indexOf('TASKS.EXT')).toBeGreaterThanOrEqual(0);
    expect(sources.indexOf('TASKS.EXT')).toBeLessThan(sources.indexOf('R.EXT'));
    expect(nativeXf200ByteaCompanionSource(document, importedFn, importedTable, 'EXT')).toBe(
      'TASKS.EXT',
    );
  },
);

test.each([false, true])(
  'a declared reference companion precedes hidden function-key and SK companions (imported=%s)',
  (imported) => {
    let document = scriptOnlyByteaDocument(false);
    const table = document.tables.find((item) => item.id === 'TASKS')!;
    const fn = document.functions.find((item) => item.id === 'EDIT')!;
    fn.fields.unshift({
      source: 'R.EXT',
      caption: 'Reference extension',
      options: '',
      visible: false,
    });
    fn.attributes.KeyFields = 'ID;EXT';
    table.keys.push({ type: 'SK', fields: ['EXT'] });
    if (imported) document = importDocument(document);
    const importedTable = document.tables.find((item) => item.id === 'TASKS')!;
    const importedFn = document.functions.find((item) => item.id === 'EDIT')!;
    const sources = nativeXf200FieldSources(document, importedFn, importedTable);
    expect(sources.indexOf('R.EXT')).toBeGreaterThanOrEqual(0);
    expect(sources.indexOf('R.EXT')).toBeLessThan(sources.indexOf('TASKS.EXT'));
    expect(nativeXf200ByteaCompanionSource(document, importedFn, importedTable, 'EXT')).toBe(
      'R.EXT',
    );
  },
);

test.each([
  [
    'put.from',
    false,
    'PROMPT_CALL(EDIT),PROMPT_CALL_TO_PUT(TASKS.EXT),PROMPT_CALL_TO_PUT_TO(INPUT)',
  ],
  [
    'put.from',
    true,
    'PROMPT_CALL(EDIT),PROMPT_CALL_TO_PUT(TASKS.EXT),PROMPT_CALL_TO_PUT_TO(INPUT)',
  ],
  [
    'get.to',
    false,
    'PROMPT_CALL(EDIT),PROMPT_CALL_TO_GET(OUTPUT),PROMPT_CALL_TO_GET_TO(TASKS.EXT)',
  ],
  ['get.to', true, 'PROMPT_CALL(EDIT),PROMPT_CALL_TO_GET(OUTPUT),PROMPT_CALL_TO_GET_TO(TASKS.EXT)'],
] as const)(
  'hidden PROMPT_CALL %s source precedes script-only BYTEA companions (imported=%s)',
  (exchange, imported, options) => {
    let document = scriptOnlyByteaDocument(false);
    const fn = document.functions.find((item) => item.id === 'EDIT')!;
    fn.fields[0]!.options = options;
    if (imported) document = importDocument(document);
    const table = document.tables.find((item) => item.id === 'TASKS')!;
    const importedFn = document.functions.find((item) => item.id === 'EDIT')!;
    expect(importedFn.fields[0]!.options).toContain(
      exchange === 'put.from' ? 'PROMPT_CALL_TO_PUT(' : 'PROMPT_CALL_TO_GET_TO(',
    );
    const sources = nativeXf200FieldSources(document, importedFn, table);
    expect(sources.indexOf('TASKS.EXT')).toBeGreaterThanOrEqual(0);
    expect(sources.indexOf('TASKS.EXT')).toBeLessThan(sources.indexOf('R.EXT'));
    expect(nativeXf200ByteaCompanionSource(document, importedFn, table, 'EXT')).toBe('TASKS.EXT');
  },
);

test.each([false, true])(
  'the effective KeyFields list falls back to the table PK before scripts (imported=%s)',
  (imported) => {
    let document = scriptOnlyByteaDocument(false);
    const table = document.tables.find((item) => item.id === 'TASKS')!;
    const fn = document.functions.find((item) => item.id === 'EDIT')!;
    table.keys[0]!.fields = ['ID', 'EXT'];
    delete fn.attributes.KeyFields;
    if (imported) document = importDocument(document);
    const importedTable = document.tables.find((item) => item.id === 'TASKS')!;
    const importedFn = document.functions.find((item) => item.id === 'EDIT')!;
    const sources = nativeXf200FieldSources(document, importedFn, importedTable);
    expect(sources.indexOf('TASKS.EXT')).toBeLessThan(sources.indexOf('R.EXT'));
    expect(nativeXf200ByteaCompanionSource(document, importedFn, importedTable, 'EXT')).toBe(
      'TASKS.EXT',
    );
  },
);

test.each([false, true])(
  'script references outside XF200 Refer Fields do not precede the primary BYTEA fallback (imported=%s; XF200.java:760–763,4404–4433)',
  (imported) => {
    const document = scriptOnlyByteaDocument(imported, 'ID');
    const table = document.tables.find((item) => item.id === 'TASKS')!;
    const fn = document.functions.find((item) => item.id === 'EDIT')!;
    const sources = nativeXf200FieldSources(document, fn, table);
    expect(sources).not.toContain('R.EXT');
    expect(nativeXf200ByteaCompanionSource(document, fn, table, 'EXT')).toBe('TASKS.EXT');
  },
);

test.each([false, true])(
  'RV-u4-11: BYTEA result reads and script setters retain visible companion links (imported=%s; XF200.java:436–439,2868–2916,2924–2930; XFUtility.java:4000–4044)',
  (imported) => {
    const document = definition(imported);
    const table = document.tables[0]!;
    const list = newFunction('LIST', table, 'XF100');
    const batch = newFunction('BATCH', table, 'XF110');
    document.functions.push(list, batch);
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-binary-guest-')));
    const id = store.create({ name: 'Guest bytes' }).id;
    store.saveApplication(id, 0, { formatVersion: 2, documents: [document], mappings: [] });
    store.applyApplication(id, 1, document.id);
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    bindSession(db, newRuntimeSession(db, document, 1), document);
    const values = {
      ID: 'A',
      RAW: 'AP+A',
      KIND: 'png',
      FIXED: null,
      VARIABLE: null,
      BLOBVALUE: null,
    };
    const scope = () =>
      Object.fromEntries(Object.entries(values).map(([key, value]) => ['RECORDS.' + key, value]));
    const run = (
      rules: RuleExecution,
      fn: typeof list,
      state: Record<string, string | null>,
      text: string,
    ) => {
      fn.scripts = [{ id: 'probe', name: 'probe', event: 'AR', phase: '', text, attributes: {} }];
      rules.evaluate(
        table,
        fn,
        Object.fromEntries(table.fields.map((f) => [f.id, state['RECORDS.' + f.id] ?? null])),
        'AR',
        '',
        undefined,
        state,
      );
    };
    try {
      const screen = document.functions.find((fn) => fn.id === 'EDIT')!;
      const screenScope = scope(),
        sr = new RuleExecution(db, document, screen.id);
      try {
        sr.initialize(table, values, screenScope, values);
        sr.setupByteaTypes(screenScope);
        run(
          sr,
          screen,
          screenScope,
          `
        const field=RECORDS_RAW, bytes=field.getValue();
        if(!(bytes instanceof Int8Array) || bytes.length!==3 || bytes[0]!==0 || bytes[1]!==-1 || field.isNull()) throw Error('screen bytes');
        var threw=false;try{field.getOldValue();}catch(e){threw=true;}if(!threw)throw Error('old getter must cast');
        field.setOldValue('ignored');threw=false;try{field.getOldValue();}catch(e){threw=true;}if(!threw)throw Error('BYTEA old setter must be ignored');
        instance.setVariant('heldBytes',bytes);bytes[0]=-128;
      `,
        );
        expect(screenScope['RECORDS.RAW']).toBe('gP+A');
        run(
          sr,
          screen,
          screenScope,
          `
        const field=RECORDS_RAW;if(field.getValue()!==instance.getVariant('heldBytes'))throw Error('byte identity');
        field.setValue(null);if(field.getValue()!==null || RECORDS_KIND.getValue()!=='')throw Error('clear link');
      `,
        );
        expect(screenScope).toMatchObject({ 'RECORDS.RAW': null, 'RECORDS.KIND': '' });
      } finally {
        sr.close();
      }
      const listScope = scope(),
        lr = new RuleExecution(db, document, list.id);
      try {
        lr.initialize(table, values, listScope, values);
        run(
          lr,
          list,
          listScope,
          `
        if(RECORDS_RAW.getValue().getInternalValue()!==null || RECORDS_RAW.getValue().getType()!=='null')throw Error('list read must omit bytes');
      `,
        );
        lr.setupByteaTypes(listScope);
        run(
          lr,
          list,
          listScope,
          `
        const field=RECORDS_RAW;if(field.value.getType()!=='png' || field.oldValue!==field.value || field.valueChanged)throw Error('list placeholder');
      `,
        );
        expect(lr.columnReplyValues(listScope)['RECORDS.RAW']).toMatch(
          /^xeadDriver\.XFByteArray@[0-9a-f]+$/,
        );
        expect(lr.binaryDisplayValues(listScope)['RECORDS.RAW']).toBe('<png>');
        expect(listScope['RECORDS.RAW']).toBe('AP+A');
      } finally {
        lr.close();
      }
      const detailScope = scope(),
        dr = new RuleExecution(db, document, batch.id);
      dr.setBatchEditing(true);
      try {
        dr.initialize(table, values, detailScope, values);
        run(
          dr,
          batch,
          detailScope,
          `
        const cell=RECORDS_RAW,v=cell.value;if(v!==cell.oldValue || v.getInternalValue()[1]!==-1 || cell.valueChanged)throw Error('detail read snapshot');
        instance.setVariant('heldBinary',v);v.getInternalValue()[2]=7;
      `,
        );
        expect(detailScope['RECORDS.RAW']).toBe('AP8H');
        dr.setupByteaTypes(detailScope);
        run(
          dr,
          batch,
          detailScope,
          `
        const cell=RECORDS_RAW,v=cell.value;if(v!==instance.getVariant('heldBinary') || cell.oldValue!==v || cell.valueChanged)throw Error('detail identity');
        if(v.getTypeColumn()!==RECORDS_KIND || v.getType()!=='png')throw Error('column link');
        v.setType('doc');if(RECORDS_KIND.value!=='doc')throw Error('write through link');
        cell.setOldValue(v);if(!cell.valueChanged || cell.oldValue.getInternalValue()!==v)throw Error('old setter wraps');
        const bytes=v.getInternalValue();v.setInternalValue(null);let threw=false;try{cell.valueChanged;}catch(e){threw=true;}if(!threw)throw Error('NULL comparison');
        v.setInternalValue(bytes);
      `,
        );
      } finally {
        dr.close();
      }
    } finally {
      db.close();
    }
  },
);

test.each([false, true])(
  'RV-u7-2: a visible BYTEA links a hidden primary-table companion omitted from function fields (imported=%s; XF200.java:565–570,773–777,2924–2930; XFUtility.java:4076–4095)',
  (imported) => {
    const document = definition(imported, false);
    const table = document.tables[0]!;
    const screen = document.functions.find((fn) => fn.id === 'EDIT')!;
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-bytea-field-order-')));
    const id = store.create({ name: 'BYTEA companion field list' }).id;
    store.saveApplication(id, 0, { formatVersion: 2, documents: [document], mappings: [] });
    store.applyApplication(id, 1, document.id);
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    bindSession(db, newRuntimeSession(db, document, 1), document);
    const values = {
      ID: 'A',
      RAW: 'AP+A',
      KIND: 'png',
      FIXED: null,
      VARIABLE: null,
      BLOBVALUE: null,
    };
    const scope = Object.fromEntries(
      Object.entries(values).map(([key, value]) => ['RECORDS.' + key, value]),
    );
    const rules = new RuleExecution(db, document, screen.id);
    try {
      rules.initialize(table, values, scope, values);
      rules.setupByteaTypes(scope);
      screen.scripts = [
        {
          id: 'clear',
          name: 'clear',
          event: 'AR',
          phase: '',
          text: 'RECORDS_RAW.setValue(null);',
          attributes: {},
        },
      ];
      rules.evaluate(
        table,
        screen,
        Object.fromEntries(
          table.fields.map((field) => [field.id, values[field.id as keyof typeof values] ?? null]),
        ),
        'AR',
        '',
        undefined,
        scope,
      );
      expect(scope['RECORDS.KIND']).toBe('');
    } finally {
      rules.close();
      db.close();
    }
  },
);

test.each([false, true])(
  'U7 row 11: ordinary KUBUN fields do not retain PROMPT_CALL code state (imported=%s; XF200.java:2373–2405,3681,3913–3923)',
  (imported) => {
    const document = imported
      ? (() => {
          const xml =
            '<System Name="PromptCode" UserVariantsTable="VARIANTS"><Table ID="RECORDS" Name="Records"><Field ID="ID" Name="Id" Type="CHAR" Size="8" Nullable="F"/><Field ID="CODE" Name="Code" Type="VARCHAR" Size="8" Nullable="T" TypeOptions="KUBUN(CATEGORY)"/><Field ID="PROMPT" Name="Prompt" Type="VARCHAR" Size="8" Nullable="T" TypeOptions="KUBUN(CATEGORY)"/><Key Type="PK" Fields="ID"/></Table><Table ID="VARIANTS" Name="Variants"><Field ID="IDUSERKUBUN" Name="Category" Type="CHAR" Size="8" Nullable="F"/><Field ID="KBUSERKUBUN" Name="Code" Type="CHAR" Size="8" Nullable="F"/><Field ID="TXUSERKUBUN" Name="Label" Type="VARCHAR" Size="20" Nullable="F"/><Field ID="SQLIST" Name="Order" Type="INTEGER" Size="9" Nullable="F"/><Key Type="PK" Fields="IDUSERKUBUN;KBUSERKUBUN"/></Table><Function ID="FORM" Name="Form" Type="XF200" PrimaryTable="RECORDS"><Field DataSource="RECORDS.ID"/><Field DataSource="RECORDS.CODE" FieldOptions=""/><Field DataSource="RECORDS.PROMPT" FieldOptions="PROMPT_CALL(LOOKUP)"/></Function><Function ID="SEED_VARIANTS" Name="Seed" Type="XF200" PrimaryTable="VARIANTS"><Field DataSource="VARIANTS.IDUSERKUBUN"/><Field DataSource="VARIANTS.KBUSERKUBUN"/><Field DataSource="VARIANTS.TXUSERKUBUN"/><Field DataSource="VARIANTS.SQLIST"/></Function></System>';
          const { bundle, sources } = importLegacyFiles({
            name: 'prompt-code',
            files: [{ name: 'prompt-code.xeaf', base64: Buffer.from(xml).toString('base64') }],
          });
          return applicationFromLegacy(
            bundle,
            Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
          ).documents[0]!;
        })()
      : (() => {
          const document = newDocument('runtime', 'PromptCode', 'Prompt code');
          const table = newTable('RECORDS', 'Records');
          const variants = newTable('VARIANTS', 'Variants');
          variants.fields = [
            { ...newField('IDUSERKUBUN', 'Category'), type: 'CHAR', size: 8, nullable: false },
            { ...newField('KBUSERKUBUN', 'Code'), type: 'CHAR', size: 8, nullable: false },
            { ...newField('TXUSERKUBUN', 'Label'), type: 'VARCHAR', size: 20, nullable: false },
            { ...newField('SQLIST', 'Order'), type: 'INTEGER', size: 9, nullable: false },
          ];
          variants.keys = [{ type: 'PK', fields: ['IDUSERKUBUN', 'KBUSERKUBUN'] }];
          document.attributes.UserVariantsTable = variants.id;
          const code = {
            ...newField('CODE', 'Code'),
            type: 'VARCHAR',
            size: 8,
            attributes: { TypeOptions: 'KUBUN(CATEGORY)' },
          };
          const prompt = {
            ...newField('PROMPT', 'Prompt'),
            type: 'VARCHAR',
            size: 8,
            attributes: { TypeOptions: 'KUBUN(CATEGORY)' },
          };
          table.fields = [
            { ...newField('ID', 'Id'), type: 'CHAR', size: 8, nullable: false },
            code,
            prompt,
          ];
          table.keys = [{ type: 'PK', fields: ['ID'] }];
          const form = newFunction('FORM', table, 'XF200');
          form.fields.find((field) => field.source === 'RECORDS.CODE')!.options = '';
          form.fields.find((field) => field.source === 'RECORDS.PROMPT')!.options =
            'PROMPT_CALL(LOOKUP)';
          document.tables = [table, variants];
          document.functions = [form, newFunction('SEED_VARIANTS', variants, 'XF200')];
          return document;
        })();
    const table = document.tables[0]!;
    const form = document.functions.find((fn) => fn.id === 'FORM')!;
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-prompt-code-scope-')));
    const id = store.create({ name: 'Prompt code scope' }).id;
    store.saveApplication(id, 0, { formatVersion: 2, documents: [document], mappings: [] });
    store.applyApplication(id, 1, document.id);
    store.writeApplicationRecord(id, 'SEED_VARIANTS', 'create', {
      definitionRevision: 1,
      values: { IDUSERKUBUN: 'CATEGORY', KBUSERKUBUN: 'A', TXUSERKUBUN: 'Alpha', SQLIST: '1' },
    });
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    bindSession(db, newRuntimeSession(db, document, 1), document);
    const values = { ID: 'A', CODE: 'A', PROMPT: 'B' };
    const scope = { 'RECORDS.ID': 'A', 'RECORDS.CODE': 'A', 'RECORDS.PROMPT': 'B' };
    const rules = new RuleExecution(db, document, form.id);
    try {
      rules.initialize(table, values, scope, values);
      expect(rules.states(scope, true).RECORDS_PROMPT?.promptCode).toBe('B');
      form.scripts = [
        {
          id: 'set-code',
          name: 'set-code',
          event: 'BC',
          phase: '',
          text: "RECORDS_CODE.value='A';RECORDS_CODE.value=null;",
          attributes: {},
        },
      ];
      rules.evaluate(table, form, values, 'BC', '', undefined, scope);
      expect(rules.states(scope, true).RECORDS_CODE?.promptCode).toBeUndefined();
      expect(rules.states(scope, true).RECORDS_PROMPT?.promptCode).toBe('B');
      rules.resetEditable(scope);
      expect(rules.states(scope, true).RECORDS_CODE?.promptCode).toBeUndefined();
      expect(rules.states(scope, true).RECORDS_PROMPT?.promptCode).toBe('B');
    } finally {
      rules.close();
      db.close();
    }
  },
);

test('XF100 missing BYTEA reference clears its row before the source-visible type-link failure', () => {
  const document = definition(false),
    table = document.tables[0]!;
  const lookup = newTable('FILES', 'Files');
  lookup.fields = [
    { ...newField('CODE', 'Code'), type: 'VARCHAR', size: 20, nullable: false },
    { ...newField('DATA', 'Data'), type: 'BYTEA', size: 0, attributes: { ByteaTypeField: 'EXT' } },
    { ...newField('EXT', 'Extension'), type: 'VARCHAR', size: 20 },
  ];
  lookup.keys = [{ type: 'PK', fields: ['CODE'] }];
  table.references = [
    {
      id: 'files',
      target: lookup.id,
      alias: 'ref',
      fields: ['KIND'],
      targetFields: ['CODE'],
      displayFields: ['DATA', 'EXT'],
      enforce: false,
      attributes: {},
    },
  ];
  const lookEdit = newFunction('FILE_EDIT', lookup, 'XF200'),
    list = newFunction('LIST', table, 'XF100');
  list.columns.push(
    { source: 'ref.DATA', caption: 'Referenced data', visible: true, options: '' },
    { source: 'ref.EXT', caption: 'Referenced type', visible: true, options: '' },
  );
  list.scripts = [
    {
      id: 'probe',
      name: 'probe',
      event: 'AR',
      phase: 'AR()',
      attributes: {},
      text: `
    if(RECORDS_ID.value==='A') {
      const found=ref_DATA.getValue();if(!found || found.getInternalValue()!==null)throw Error('found BYTEA placeholder');
      instance.setVariant('prior',found);
    } else if(RECORDS_ID.value==='B') {
      if(ref_DATA.getValue()!==null || !instance.getVariant('prior'))throw Error('missing BYTEA reference leaked prior row: '+String(ref_DATA.getValue())+'/'+String(!!instance.getVariant('prior')));
    }
  `,
    },
  ];
  document.tables.push(lookup);
  document.functions.push(lookEdit, list);
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-byte-reference-'))),
    id = store.create({ name: 'Binary references' }).id;
  store.saveApplication(id, 0, { formatVersion: 2, documents: [document], mappings: [] });
  store.applyApplication(id, 1, document.id);
  store.writeApplicationRecord(id, lookEdit.id, 'create', {
    definitionRevision: 1,
    values: { CODE: 'found', DATA: 'AQI=', EXT: 'png' },
  });
  for (const key of ['A', 'B'])
    store.writeApplicationRecord(id, 'EDIT', 'create', {
      definitionRevision: 1,
      values: { ID: key, RAW: null, KIND: 'found', FIXED: null, VARIABLE: null, BLOBVALUE: null },
    });
  const db = openDatabase(join(store.root, id, 'data.sqlite3'));
  try {
    const name = quoteIdentifier(physicalTable(db, document.id, table.id));
    db.prepare('UPDATE ' + name + ' SET KIND=? WHERE ID=?').run('missing', 'B'.padEnd(8));
  } finally {
    db.close();
  }
  // The terminal AR script above verifies the initialized NULL and prior-row
  // isolation. XF100 then casts the visible NULL to XFByteArray during type setup
  // (XF100.java:1076–1080,5406–5411), so this path fails rather than inventing a wrapper.
  expect(() => store.applicationList(id, list.id, {})).toThrow('BYTEA列値がありません');
});

test('XF300 retains header BYTEA identity and isolates native detail placeholders across tab changes', async () => {
  const definition = headerDetailFixture('BinaryTabs'),
    document = definition.documents[0]!;
  const header = document.tables[0]!,
    task = document.tables[1]!,
    note = document.tables[2]!;
  const fn = document.functions.find((item) => item.type === 'XF300')!;
  for (const [table, id, ext] of [
    [header, 'HBIN', 'HEXT'],
    [task, 'TBIN', 'TEXTTYPE'],
    [note, 'NBIN', 'NEXTTYPE'],
  ] as const) {
    table.fields.push(
      { ...newField(id, id), type: 'BYTEA', size: 0, attributes: { ByteaTypeField: ext } },
      { ...newField(ext, ext), type: 'VARCHAR', size: 20 },
    );
  }
  fn.fields.push({
    source: header.id + '.HBIN',
    caption: 'Header binary',
    visible: true,
    options: '',
  });
  fn.details[0]!.columns.push({
    source: task.id + '.TBIN',
    caption: 'Task binary',
    visible: true,
    options: '',
  });
  fn.details[1]!.columns.push({
    source: note.id + '.NBIN',
    caption: 'Note binary',
    visible: true,
    options: '',
  });
  fn.scripts.push({
    id: 'head',
    name: 'head',
    event: 'AR',
    phase: '',
    attributes: {},
    text: `
    const field=${header.id}_HBIN,value=field.getValue(),held=instance.getVariant('binaryHeader');
    if(!(value instanceof Int8Array) || value[0]!==9 || field.getOldValue()!==value || field.isValueChanged())throw Error('XF300 header bytes');
    if(held && held!==field)throw Error('header field replaced');instance.setVariant('binaryHeader',field);instance.setVariant('headerBytes',value);
  `,
  });
  for (const [index, table, id] of [
    [0, task, 'TBIN'],
    [1, note, 'NBIN'],
  ] as const)
    fn.details[index]!.scripts.push({
      id: 'detail',
      name: 'detail',
      event: 'AR',
      phase: 'AR()',
      attributes: {},
      text: `
      if(${header.id}_HBIN!==instance.getVariant('binaryHeader') || ${header.id}_HBIN.getValue()!==instance.getVariant('headerBytes'))throw Error('header binary lost across tab');
      const value=${table.id}_${id}.getValue();
      if(!value || value.getInternalValue()!==null || ${table.id}_${id}.getOldValue()!==value || ${table.id}_${id}.isValueChanged())throw Error('tab placeholder');
      const prior=instance.getVariant('otherTab');if(prior && prior===value)throw Error('detail wrapper leaked across tabs');instance.setVariant('otherTab',value);
    `,
    });
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-byte-tabs-'))),
    project = store.create({ name: 'Binary tabs' }).id;
  store.saveApplication(project, 0, definition);
  store.applyApplication(project, 1, document.id);
  store.writeApplicationRecord(project, 'BinaryTabs_PROJECT_EDIT', 'create', {
    definitionRevision: 1,
    values: { TENANT: '2026', CODE: 'A', TITLE: 'before' },
  });
  store.writeApplicationRecord(project, 'BinaryTabs_TASK_EDIT', 'create', {
    definitionRevision: 1,
    values: { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: 'task', COST: '1.50' },
  });
  store.writeApplicationRecord(project, 'BinaryTabs_NOTE_EDIT', 'create', {
    definitionRevision: 1,
    values: { DAY: '2026-10-01', REF: 'A', TEXT: 'note' },
  });
  const db = openDatabase(join(store.root, project, 'data.sqlite3'));
  try {
    transaction(db, () => {
      for (const [table, id, ext, type] of [
        [header, 'HBIN', 'HEXT', 'bin'],
        [task, 'TBIN', 'TEXTTYPE', 'png'],
        [note, 'NBIN', 'NEXTTYPE', 'txt'],
      ] as const) {
        const name = quoteIdentifier(physicalTable(db, document.id, table.id));
        db.prepare(
          'UPDATE ' + name + ' SET ' + quoteIdentifier(id) + '=?, ' + quoteIdentifier(ext) + '=?',
        ).run(Buffer.from([9]), type);
      }
    });
  } finally {
    db.close();
  }
  let state = await store.startExecution(
    project,
    fn.id,
    { requestId: randomUUID(), definitionRevision: 1, parameters: { TENANT: '2026', CODE: 'A' } },
    'owner',
  );
  expect(state.pending?.dialog.kind, state.error).toBe('header');
  if (state.pending?.dialog.kind !== 'header') throw Error('missing header');
  expect(state.pending.dialog.header.displayValues?.[header.id + '.HBIN']).toBe('<bin>');
  expect(state.pending.dialog.header.values[header.id + '.HBIN']).toBe('CQ==');
  expect(state.pending.dialog.page?.records[0]?.displayValues?.[task.id + '.TBIN']).toBe('<png>');
  expect(state.pending.dialog.page?.records[0]?.values[task.id + '.TBIN']).toBe('CQ==');
  state = await store.replyExecution(
    project,
    state.id,
    {
      stepId: state.pending.stepId,
      cancel: false,
      action: 'headerTab',
      source: 'notes',
      values: {},
    },
    'owner',
  );
  expect(state.pending?.dialog.kind, state.error).toBe('header');
  state = await store.replyExecution(
    project,
    state.id,
    {
      stepId: state.pending!.stepId,
      cancel: false,
      action: 'headerQuery',
      query: { search: '', offset: 0, direction: 'asc' },
      values: {},
    },
    'owner',
  );
  expect(state.pending?.dialog.kind, state.error).toBe('header');
  if (state.pending?.dialog.kind !== 'header') throw Error('missing notes');
  expect(state.pending.dialog.page?.records[0]?.displayValues?.[note.id + '.NBIN']).toBe('<txt>');
  expect(state.pending.dialog.page?.records[0]?.values[note.id + '.NBIN']).toBe('CQ==');
  expect(() => store.executionState(project, state.id, 'foreign')).toThrow();
  state = store.executionState(project, state.id, 'owner');
  state = await store.replyExecution(
    project,
    state.id,
    {
      stepId: state.pending!.stepId,
      cancel: false,
      action: 'headerTab',
      source: 'tasks',
      values: {},
    },
    'owner',
  );
  expect(state.pending?.dialog.kind, state.error).toBe('header');
  await store.cancelExecution(project, state.id, 'owner');
});

test('SQL NULL and zero-length BYTEA expose different script values without changing stored NULL', () => {
  const document = definition(false),
    table = document.tables[0]!,
    fn = document.functions[0]!;
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-binary-null-')));
  const id = store.create({ name: 'Binary nulls' }).id;
  store.saveApplication(id, 0, { formatVersion: 2, documents: [document], mappings: [] });
  store.applyApplication(id, 1, document.id);
  const db = openDatabase(join(store.root, id, 'data.sqlite3'));
  bindSession(db, newRuntimeSession(db, document, 1), document);
  try {
    for (const raw of [null, ''] as const) {
      const values = {
        ID: 'A',
        RAW: raw,
        KIND: 'bin',
        FIXED: null,
        VARIABLE: null,
        BLOBVALUE: null,
      };
      const scope = Object.fromEntries(
        Object.entries(values).map(([key, value]) => [table.id + '.' + key, value]),
      );
      fn.scripts = [
        {
          id: 'probe',
          name: 'probe',
          event: 'AR',
          phase: '',
          attributes: {},
          text:
            raw === null
              ? `
        if(RECORDS_RAW.getValue()!=='' || !RECORDS_RAW.isNull() || RECORDS_RAW.getOldValue()!=='' || RECORDS_RAW.isValueChanged())throw Error('NULL sentinel');
      `
              : `
        const value=RECORDS_RAW.getValue();if(!(value instanceof Int8Array) || value.length!==0 || RECORDS_RAW.isNull())throw Error('empty byte[]');
        let cast=false;try{RECORDS_RAW.getOldValue();}catch(e){cast=true;}if(!cast)throw Error('old byte cast');
      `,
        },
      ];
      const rules = new RuleExecution(db, document, fn.id);
      try {
        rules.initialize(table, values, scope, values);
        rules.evaluate(table, fn, values, 'AR', '', undefined, scope);
        expect(scope['RECORDS.RAW']).toBe(raw);
      } finally {
        rules.close();
      }
    }
  } finally {
    db.close();
  }
});

test('retained XF200 BYTEA bytes survive the child call and the field stays in its owner through recovery and save', async () => {
  const document = definition(false),
    table = document.tables[0]!;
  const edit = document.functions[0]!;
  const child = newFunction('CHILD', table, 'XF000');
  child.table = '';
  child.scripts = [
    {
      id: 'child',
      name: 'child',
      event: 'execute',
      phase: '',
      attributes: {},
      text: `
    const bytes=instance.parmMap.get('BYTES'),blob=instance.parmMap.get('BLOB');
    if(!(bytes instanceof Int8Array) || bytes[1]!==-1 || blob!==instance.parmMap.get('BLOB_AGAIN'))throw Error('child bytes, Blob or field identity');
    const replacement=blob.getBytes(1,1);replacement[0]=7;blob.setBytes(1,replacement);
    bytes[0]=-127;
  `,
    },
  ];
  document.functions.push(child);
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-binary-child-')));
  const id = store.create({ name: 'Binary child' }).id;
  store.saveApplication(id, 0, { formatVersion: 2, documents: [document], mappings: [] });
  store.applyApplication(id, 1, document.id);
  store.writeApplicationRecord(id, edit.id, 'create', {
    definitionRevision: 1,
    values: { ID: 'A', RAW: 'AP+A', KIND: 'bin', FIXED: null, VARIABLE: null, BLOBVALUE: 'AQID' },
  });
  edit.scripts = [
    {
      id: 'wait',
      name: 'wait',
      event: 'AR',
      phase: 'AR()',
      attributes: {},
      text: `
    const field=RECORDS_RAW,bytes=field.getValue();
    const read=instance.createTableOperator('Select','RECORDS');read.addKeyValue('ID','A');read.next();const blob=read.getValueOf('BLOBVALUE');
    instance.setVariant('heldBinary',bytes);instance.parmMap.put('BYTES',bytes);instance.parmMap.put('BLOB',blob);instance.parmMap.put('BLOB_AGAIN',blob);
    instance.callFunction('CHILD');
    if(field.getValue()!==bytes || bytes[0]!==-127 || blob.getBytes(1,1)[0]!==7 || blob!==instance.parmMap.get('BLOB'))throw Error('child did not merge in place');
    const dialog=session.getOptionDialog();dialog.addOption('OK');dialog.request('Binary wait');
    if(field.getValue()!==instance.getVariant('heldBinary') || bytes[0]!==-127 || blob.getBytes(1,1)[0]!==7)throw Error('wait lost identity');
  `,
    },
  ];
  store.saveApplication(id, 1, { formatVersion: 2, documents: [document], mappings: [] });
  store.applyApplication(id, 2, document.id);
  let state = await store.startExecution(
    id,
    edit.id,
    { requestId: randomUUID(), definitionRevision: 2, parameters: { ID: 'A' } },
    'owner',
  );
  expect(state.pending?.dialog.kind, state.error).toBe('option');
  expect(() => store.executionState(id, state.id, 'foreign')).toThrow();
  expect(store.executionState(id, state.id, 'owner')).toEqual(state);
  state = await store.replyExecution(
    id,
    state.id,
    { stepId: state.pending!.stepId, cancel: false, values: {}, choice: 0 },
    'owner',
  );
  expect(state.pending?.dialog.kind, state.error).toBe('record');
  if (state.pending?.dialog.kind !== 'record') throw Error('missing record dialog');
  expect(state.pending.dialog.values['RECORDS.RAW']).toBe('gf+A');
  const inspect = openDatabase(join(store.root, id, 'data.sqlite3'));
  try {
    const name = quoteIdentifier(physicalTable(inspect, document.id, table.id));
    expect(inspect.prepare('SELECT RAW FROM ' + name).get()!.RAW).toEqual(
      new Uint8Array([0, 255, 128]),
    );
  } finally {
    inspect.close();
  }
  state = await store.replyExecution(
    id,
    state.id,
    { stepId: state.pending.stepId, cancel: false, values: {}, action: 'edit' },
    'owner',
  );
  expect(state.pending?.dialog.kind, state.error).toBe('record');
  state = await store.replyExecution(
    id,
    state.id,
    { stepId: state.pending!.stepId, cancel: false, values: {}, action: 'save' },
    'owner',
  );
  expect(state.status, state.error).toBe('completed');
  const after = openDatabase(join(store.root, id, 'data.sqlite3'));
  try {
    const name = quoteIdentifier(physicalTable(after, document.id, table.id));
    expect(after.prepare('SELECT RAW FROM ' + name).get()!.RAW).toEqual(
      new Uint8Array([129, 255, 128]),
    );
  } finally {
    after.close();
  }
});

test.each([false, true])(
  'a read-only BYTEA companion can change only with its submitted binary field (workspace roots=%s)',
  async (workspaceRoots) => {
    const document = definition(false),
      table = document.tables[0]!,
      edit = document.functions[0]!;
    edit.fields.find((field) => field.source === 'RECORDS.KIND')!.options = 'NO_EDIT';
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-bytea-workspace-')));
    const id = store.create({ name: 'BYTEA workspace' }).id;
    if (workspaceRoots) store.enableSessionWorkspaceRoots();
    store.saveApplication(id, 0, { formatVersion: 2, documents: [document], mappings: [] });
    store.applyApplication(id, 1, document.id);
    store.writeApplicationRecord(id, edit.id, 'create', {
      definitionRevision: 1,
      values: { ID: 'A', RAW: 'AP+A', KIND: 'bin', FIXED: null, VARIABLE: null, BLOBVALUE: null },
    });
    let state = await store.startExecution(
      id,
      edit.id,
      {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: { ID: 'A', INSTANCE_MODE: 'EDIT' },
      },
      'owner',
    );
    expect(state.pending?.dialog.kind, state.error).toBe('record');
    if (state.pending?.dialog.kind !== 'record') throw Error('missing record dialog');
    expect(state.pending.dialog.controls['RECORDS.RAW']).toMatchObject({
      editable: true,
      enabled: true,
    });
    expect(state.pending.dialog.controls['RECORDS.KIND']?.editable).toBe(false);
    const stepId = state.pending.stepId;
    if (workspaceRoots) {
      let refusal: unknown;
      try {
        store.replyExecution(
          id,
          state.id,
          {
            stepId,
            cancel: false,
            action: 'save',
            values: { ...state.pending.dialog.values, 'RECORDS.ID': 'B' },
          },
          'owner',
        );
      } catch (error) {
        refusal = error;
      }
      expect(refusal).toMatchObject({ status: 422 });
      state = store.executionState(id, state.id, 'owner');
      expect(state.status).toBe('waiting');
      expect(state.pending?.stepId).toBe(stepId);
    }
    state = await store.replyExecution(
      id,
      state.id,
      {
        stepId,
        cancel: false,
        action: 'save',
        values: { ...state.pending!.dialog.values, 'RECORDS.RAW': 'AQ==', 'RECORDS.KIND': 'png' },
        binaryInputs: ['RECORDS.RAW'],
      },
      'owner',
    );
    expect(state.status, state.error).toBe('completed');
    expect(store.applicationRecord(id, edit.id, { ID: 'A' }).values).toMatchObject({
      'RECORDS.RAW': 'AQ==',
      'RECORDS.KIND': 'png',
    });
  },
);

test('cancelled native-byte edits roll back and a new row/user has an isolated object', async () => {
  const document = definition(false),
    table = document.tables[0]!,
    edit = document.functions[0]!;
  edit.scripts = [
    {
      id: 'mutate',
      name: 'mutate',
      event: 'AR',
      phase: 'AR()',
      attributes: {},
      text: `
    const bytes=RECORDS_RAW.getValue();
    if(instance.getVariant('previousOwner'))throw Error('binary object leaked across invocations');
    instance.setVariant('previousOwner',bytes);
    bytes[0]=RECORDS_ID.getValue()==='A'?7:9;
    instance.parmMap.put('CHILD_BYTES',bytes);instance.callFunction('ISOLATION_CHILD');
    if(instance.parmMap.get('CHILD_BYTES')!==bytes)throw Error('child replaced byte identity');
    const dialog=session.getOptionDialog();dialog.addOption('OK');dialog.request('binary isolation');
    if(bytes!==RECORDS_RAW.getValue())throw Error('wait replaced bytes');
  `,
    },
  ];
  const child = newFunction('ISOLATION_CHILD', table, 'XF000');
  child.table = '';
  child.scripts = [
    {
      id: 'child',
      name: 'child',
      event: 'execute',
      phase: '',
      attributes: {},
      text: `
    const bytes=instance.parmMap.get('CHILD_BYTES');if(!(bytes instanceof Int8Array))throw Error('missing child bytes');bytes[0]++;
  `,
    },
  ];
  document.functions.push(child);
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-byte-isolation-')));
  const id = store.create({ name: 'Binary isolation' }).id;
  store.saveApplication(id, 0, { formatVersion: 2, documents: [document], mappings: [] });
  store.applyApplication(id, 1, document.id);
  for (const [key, raw] of [
    ['A', 'AQ=='],
    ['B', 'Ag=='],
  ] as const)
    store.writeApplicationRecord(id, edit.id, 'create', {
      definitionRevision: 1,
      values: { ID: key, RAW: raw, KIND: 'bin', FIXED: null, VARIABLE: null, BLOBVALUE: null },
    });
  async function open(key: string, owner: string) {
    let state = await store.startExecution(
      id,
      edit.id,
      { requestId: randomUUID(), definitionRevision: 1, parameters: { ID: key } },
      owner,
    );
    expect(state.pending?.dialog.kind, state.error).toBe('option');
    state = await store.replyExecution(
      id,
      state.id,
      { stepId: state.pending!.stepId, cancel: false, values: {}, choice: 0 },
      owner,
    );
    expect(state.pending?.dialog.kind, state.error).toBe('record');
    return state;
  }
  const readRaw = (key: string) => {
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    try {
      const name = quoteIdentifier(physicalTable(db, document.id, table.id));
      return Buffer.from(
        db.prepare('SELECT RAW FROM ' + name + ' WHERE ID=?').get(key.padEnd(8))!.RAW as Uint8Array,
      ).toString('base64');
    } finally {
      db.close();
    }
  };
  const waiting = await store.startExecution(
    id,
    edit.id,
    { requestId: randomUUID(), definitionRevision: 1, parameters: { ID: 'A' } },
    'owner-a',
  );
  expect(waiting.pending?.dialog.kind, waiting.error).toBe('option');
  const cancelled = await store.cancelExecution(id, waiting.id, 'owner-a');
  expect(cancelled.status).toBe('cancelled');
  expect(readRaw('A')).toBe('AQ==');
  let first = await open('A', 'owner-a');
  expect(() => store.executionState(id, first.id, 'owner-b')).toThrow();
  first = await store.replyExecution(
    id,
    first.id,
    { stepId: first.pending!.stepId, cancel: true, values: {} },
    'owner-a',
  );
  expect(first.status, first.error).toBe('completed');
  expect(readRaw('A')).toBe('AQ==');
  let second = await open('B', 'owner-b');
  second = await store.replyExecution(
    id,
    second.id,
    { stepId: second.pending!.stepId, cancel: false, values: {}, action: 'edit' },
    'owner-b',
  );
  second = await store.replyExecution(
    id,
    second.id,
    { stepId: second.pending!.stepId, cancel: false, values: {}, action: 'save' },
    'owner-b',
  );
  expect(second.status, second.error).toBe('completed');
  expect(readRaw('A')).toBe('AQ==');
  expect(readRaw('B')).toBe('Cg==');
});

for (const imported of [false, true])
  test(`${imported ? 'imported' : 'Web'} XF200 native bytes survive create, copy, CHECK, save and delete`, async () => {
    const document = definition(imported),
      table = document.tables[0]!,
      edit = document.functions[0]!;
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-binary-modes-'))),
      id = store.create({ name: 'Binary modes' }).id;
    store.saveApplication(id, 0, { formatVersion: 2, documents: [document], mappings: [] });
    store.applyApplication(id, 1, document.id);
    store.writeApplicationRecord(id, edit.id, 'create', {
      definitionRevision: 1,
      values: { ID: 'A', RAW: 'AP+A', KIND: 'bin', FIXED: 'AQ==', VARIABLE: '', BLOBVALUE: null },
    });
    const start = (parameters: Record<string, string>) =>
      store.startExecution(
        id,
        edit.id,
        { requestId: randomUUID(), definitionRevision: 1, parameters },
        'owner',
      );
    const reply = (
      state: Awaited<ReturnType<typeof start>>,
      action: 'copy' | 'check' | 'save' | 'delete',
      values: Record<string, string | null> = {},
    ) =>
      store.replyExecution(
        id,
        state.id,
        { stepId: state.pending!.stepId, cancel: false, values, action },
        'owner',
      );
    let state = await start({ ID: 'A' });
    expect(state.pending?.dialog.kind, state.error).toBe('record');
    state = await reply(state, 'copy');
    expect(state.pending?.dialog.kind, state.error).toBe('record');
    if (state.pending?.dialog.kind !== 'record') throw Error('missing copy');
    expect(state.pending.dialog.mode).toBe('COPY');
    expect(state.pending.dialog.values['RECORDS.RAW']).toBe('AP+A');
    state = await reply(state, 'check', { 'RECORDS.ID': 'B' });
    expect(state.pending?.dialog.kind, state.error).toBe('record');
    state = await reply(state, 'save');
    expect(state.status, state.error).toBe('completed');
    const read = () => {
      const db = openDatabase(join(store.root, id, 'data.sqlite3'));
      try {
        const name = quoteIdentifier(physicalTable(db, document.id, table.id));
        return db
          .prepare('SELECT ID,RAW,FIXED,VARIABLE,BLOBVALUE FROM ' + name + ' ORDER BY ID')
          .all();
      } finally {
        db.close();
      }
    };
    expect(read().map((row) => row.RAW)).toEqual([
      new Uint8Array([0, 255, 128]),
      new Uint8Array([0, 255, 128]),
    ]);
    state = await start({ ID: 'B' });
    state = await reply(state, 'delete');
    expect(state.pending?.dialog.kind, state.error).toBe('option');
    state = await store.replyExecution(
      id,
      state.id,
      { stepId: state.pending!.stepId, cancel: false, values: {}, choice: 0 },
      'owner',
    );
    expect(state.status, state.error).toBe('completed');
    expect(read()).toHaveLength(1);
    state = await start({});
    expect(state.pending?.dialog.kind, state.error).toBe('record');
    state = await reply(state, 'save', {
      'RECORDS.ID': 'C',
      'RECORDS.RAW': 'AP8=',
      'RECORDS.KIND': 'bin',
      'RECORDS.FIXED': '',
      'RECORDS.VARIABLE': null,
      'RECORDS.BLOBVALUE': 'AQ==',
    });
    expect(state.status, state.error).toBe('completed');
    const rows = read();
    expect(rows).toHaveLength(2);
    expect(rows[1]!.RAW).toEqual(new Uint8Array([0, 255]));
    expect(rows[1]!.FIXED).toEqual(new Uint8Array());
    expect(rows[1]!.VARIABLE).toBeNull();
    expect(rows[1]!.BLOBVALUE).toEqual(new Uint8Array([1]));
  });

test('XF100 COLUMNS returns the same BYTEA wrapper seen by the read rule across a real child call', async () => {
  const document = definition(false),
    table = document.tables[0]!;
  const list = newFunction('PICK', table, 'XF100');
  list.attributes.ParmType = 'COLUMNS';
  list.scripts = [
    {
      id: 'remember',
      name: 'remember',
      event: 'AR',
      phase: 'AR()',
      attributes: {},
      text: `
    instance.returnMap.put('SEEN',RECORDS_RAW.getValue());
  `,
    },
  ];
  const root = newFunction('CALL_LIST', table, 'XF000');
  root.table = '';
  root.scripts = [
    {
      id: 'call',
      name: 'call',
      event: 'execute',
      phase: '',
      attributes: {},
      text: `
    instance.callFunction('PICK');
    const selected=instance.returnMap.get('RECORDS.RAW'),seen=instance.returnMap.get('SEEN');
    if(!selected || selected!==seen || selected.getInternalValue()!==null || selected.getType()!=='png')throw Error('selected BYTEA wrapper lost identity');
    selected.setType('jpg');if(seen.getType()!=='jpg')throw Error('returned wrapper is not mutable');
  `,
    },
  ];
  document.functions.push(list, root);
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-binary-selection-'))),
    id = store.create({ name: 'Binary selection' }).id;
  store.saveApplication(id, 0, { formatVersion: 2, documents: [document], mappings: [] });
  store.applyApplication(id, 1, document.id);
  store.writeApplicationRecord(id, 'EDIT', 'create', {
    definitionRevision: 1,
    values: { ID: 'A', RAW: 'AP+A', KIND: 'png', FIXED: null, VARIABLE: null, BLOBVALUE: null },
  });
  let state = await store.startExecution(
    id,
    root.id,
    { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
    'owner',
  );
  expect(state.pending?.dialog.kind, state.error).toBe('selection');
  const page = store.queryExecution(id, state.id, state.pending!.stepId, {}, 'owner');
  expect(page.records).toHaveLength(1);
  expect(page.records[0]!.displayValues?.['RECORDS.RAW']).toBe('<png>');
  state = await store.replyExecution(
    id,
    state.id,
    {
      stepId: state.pending!.stepId,
      cancel: false,
      values: {},
      selection: { key: page.records[0]!.key, revision: page.records[0]!.revision },
    },
    'owner',
  );
  expect(state.status, state.error).toBe('completed');
});

test('XF100 RETURN_ROWS stringifies each BYTEA wrapper rather than its display label or Base64', async () => {
  const document = definition(false),
    table = document.tables[0]!;
  const list = newFunction('PICK_MULTI', table, 'XF100');
  list.buttons = [{ action: 'RETURN_ROWS', caption: 'Return', number: '1', position: 0 }];
  const root = newFunction('CALL_MULTI', table, 'XF000');
  root.table = '';
  root.scripts = [
    {
      id: 'call',
      name: 'call',
      event: 'execute',
      phase: '',
      attributes: {},
      text: `
    instance.callFunction('PICK_MULTI');
    const text=instance.returnMap.get('RECORDS.RAW');
    if(!/^xeadDriver\\.XFByteArray@[0-9a-f]+<ListSeparator>xeadDriver\\.XFByteArray@[0-9a-f]+$/.test(text))throw Error('BYTEA RETURN_ROWS text: '+text);
  `,
    },
  ];
  document.functions.push(list, root);
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-binary-multiple-'))),
    id = store.create({ name: 'Binary multi' }).id;
  store.saveApplication(id, 0, { formatVersion: 2, documents: [document], mappings: [] });
  store.applyApplication(id, 1, document.id);
  for (const key of ['A', 'B'])
    store.writeApplicationRecord(id, 'EDIT', 'create', {
      definitionRevision: 1,
      values: { ID: key, RAW: 'AP+A', KIND: 'png', FIXED: null, VARIABLE: null, BLOBVALUE: null },
    });
  let state = await store.startExecution(
    id,
    root.id,
    { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
    'owner',
  );
  expect(state.pending?.dialog.kind, state.error).toBe('selection');
  const page = store.queryExecution(id, state.id, state.pending!.stepId, {}, 'owner');
  expect(page.records).toHaveLength(2);
  state = await store.replyExecution(
    id,
    state.id,
    {
      stepId: state.pending!.stepId,
      cancel: false,
      values: {},
      action: 'returnRows',
      selections: page.records.map((row) => ({ key: row.key, revision: row.revision })),
    },
    'owner',
  );
  expect(state.pending?.dialog.kind, state.error).toBe('selection');
  state = await store.replyExecution(
    id,
    state.id,
    { stepId: state.pending!.stepId, cancel: true, values: {} },
    'owner',
  );
  expect(state.status, state.error).toBe('completed');
});

test('XF100 processRow passes selected BYTEA wrapper aliases and child mutation without cloning', async () => {
  const document = definition(false),
    table = document.tables[0]!;
  const list = newFunction('PICK_DETAIL', table, 'XF100');
  list.attributes.ParmType = 'COLUMNS';
  list.attributes.DetailFunction = 'CHECK_CHILD';
  list.scripts = [
    {
      id: 'hold',
      name: 'hold',
      event: 'AR',
      phase: 'AR()',
      attributes: {},
      text: `instance.parmMap.put('HELD',RECORDS_RAW.getValue());`,
    },
  ];
  const child = newFunction('CHECK_CHILD', table, 'XF000');
  child.table = '';
  child.scripts = [
    {
      id: 'verify',
      name: 'verify',
      event: 'execute',
      phase: '',
      attributes: {},
      text: `
    const selected=instance.parmMap.get('RECORDS.RAW'),held=instance.parmMap.get('HELD');
    if(!selected || selected!==held || selected.getInternalValue()!==null || !['png','jpg'].includes(selected.getType()))throw Error('processRow lost BYTEA alias');
    selected.setType(selected.getType()==='png'?'jpg':'gif');if(held.getType()!==selected.getType())throw Error('processRow mutation lost');
    instance.returnMap.put('RETURN_MESSAGE',selected.getType());
  `,
    },
  ];
  const root = newFunction('CALL_PICK', table, 'XF000');
  root.table = '';
  root.scripts = [
    {
      id: 'call',
      name: 'call',
      event: 'execute',
      phase: '',
      attributes: {},
      text: `instance.callFunction('PICK_DETAIL');`,
    },
  ];
  document.functions.push(list, child, root);
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-binary-process-row-'))),
    id = store.create({ name: 'Binary processRow' }).id;
  store.saveApplication(id, 0, { formatVersion: 2, documents: [document], mappings: [] });
  store.applyApplication(id, 1, document.id);
  store.writeApplicationRecord(id, 'EDIT', 'create', {
    definitionRevision: 1,
    values: { ID: 'A', RAW: 'AP+A', KIND: 'png', FIXED: null, VARIABLE: null, BLOBVALUE: null },
  });
  let state = await store.startExecution(
    id,
    root.id,
    { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
    'owner',
  );
  expect(state.pending?.dialog.kind, state.error).toBe('selection');
  const page = store.queryExecution(id, state.id, state.pending!.stepId, {}, 'owner');
  state = await store.replyExecution(
    id,
    state.id,
    {
      stepId: state.pending!.stepId,
      cancel: false,
      values: {},
      selection: { key: page.records[0]!.key, revision: page.records[0]!.revision },
    },
    'owner',
  );
  expect(state.pending?.dialog.kind, state.error).toBe('selection');
  expect(state.pending!.dialog.message).toBe('jpg');
  state = await store.replyExecution(
    id,
    state.id,
    {
      stepId: state.pending!.stepId,
      cancel: false,
      values: {},
      selection: { key: page.records[0]!.key, revision: page.records[0]!.revision },
    },
    'owner',
  );
  expect(state.pending?.dialog.kind, state.error).toBe('selection');
  expect(state.pending!.dialog.message).toBe('gif');
  state = await store.replyExecution(
    id,
    state.id,
    { stepId: state.pending!.stepId, cancel: true, values: {} },
    'owner',
  );
  expect(state.status, state.error).toBe('completed');
});

test('XF100 LINKED passes native BYTEA wrapper as an own __proto__ slot and dotted aliases without cloning', async () => {
  const document = definition(false),
    table = document.tables[0]!;
  const list = newFunction('PICK_LINK', table, 'XF100');
  list.columns.find((item) => item.source === 'RECORDS.ID')!.options =
    'LINKED_CALL(LINK_CHILD),LINKED_CALL_TO_PUT(RECORDS.RAW;RECORDS.RAW),LINKED_CALL_TO_PUT_TO(NEST.BIN;__proto__)';
  const child = newFunction('LINK_CHILD', table, 'XF000');
  child.table = '';
  child.scripts = [
    {
      id: 'verify',
      name: 'verify',
      event: 'execute',
      phase: '',
      attributes: {},
      text: `
    const value=instance.parmMap.get('NEST.BIN'),alias=instance.parmMap.get('.BIN'),count=Number(session.getAttribute('ByteLinkCount')||0)+1;
    if(!value || value!==alias || !instance.parmMap.containsKey('__proto__') || instance.parmMap.get('__proto__')!==value || value.getInternalValue()!==null || value.getType()!==(count===1?'png':'jpg'))throw Error('LINKED BYTEA alias or mutation');
    value.setType('jpg');session.setAttribute('ByteLinkCount',String(count));
  `,
    },
  ];
  const root = newFunction('CALL_LINK', table, 'XF000');
  root.table = '';
  root.scripts = [
    {
      id: 'call',
      name: 'call',
      event: 'execute',
      phase: '',
      attributes: {},
      text: `
    instance.callFunction('PICK_LINK');if(session.getAttribute('ByteLinkCount')!=='2')throw Error('LINKED child failed');
  `,
    },
  ];
  document.functions.push(list, child, root);
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-binary-link-'))),
    id = store.create({ name: 'Binary linked' }).id;
  store.saveApplication(id, 0, { formatVersion: 2, documents: [document], mappings: [] });
  store.applyApplication(id, 1, document.id);
  store.writeApplicationRecord(id, 'EDIT', 'create', {
    definitionRevision: 1,
    values: { ID: 'A', RAW: 'AP+A', KIND: 'png', FIXED: null, VARIABLE: null, BLOBVALUE: null },
  });
  let state = await store.startExecution(
    id,
    root.id,
    { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
    'owner',
  );
  expect(state.pending?.dialog.kind, state.error).toBe('selection');
  const page = store.queryExecution(id, state.id, state.pending!.stepId, {}, 'owner'),
    selection = { key: page.records[0]!.key, revision: page.records[0]!.revision };
  for (let i = 0; i < 2; i++) {
    state = await store.replyExecution(
      id,
      state.id,
      {
        stepId: state.pending!.stepId,
        cancel: false,
        values: {},
        action: 'selectionLink',
        source: 'RECORDS.ID',
        selection,
      },
      'owner',
    );
    expect(state.pending?.dialog.kind, state.error).toBe('selection');
    expect(state.pending!.dialog.message).not.toContain('LINKED BYTEA');
  }
  state = await store.replyExecution(
    id,
    state.id,
    { stepId: state.pending!.stepId, cancel: true, values: {} },
    'owner',
  );
  expect(state.status, state.error).toBe('completed');
});

test('TableOperator returns typed native bytes and BLOBs, including SQL aliases and live write arguments', async () => {
  const document = definition(false),
    table = document.tables[0]!;
  const root = newFunction('OPERATOR_PROBE', table, 'XF000');
  root.table = '';
  root.scripts = [
    {
      id: 'probe',
      name: 'probe',
      event: 'execute',
      phase: '',
      attributes: {},
      text: `
    const read=instance.createTableOperator('Select','RECORDS');read.addKeyValue('ID','A');if(!read.next())throw Error('missing');
    const bytes=read.getValueOf('RAW'), blob=read.getValueOf('BLOBVALUE');
    if(!(bytes instanceof Int8Array) || bytes[1]!==-1 || blob.length()!==3 || read.getValueOf('VARIABLE')!=='')throw Error('operator types');
    const sql=instance.createTableOperator("SELECT RAW AS ALIAS, BLOBVALUE AS FILE, 'AP+A' AS RAW FROM RECORDS");
    if(!sql.next() || !(sql.getValueOf('ALIAS') instanceof Int8Array) || sql.getValueOf('FILE').length()!==3 || sql.getValueOf('RAW')!=='AP+A')throw Error('SQL origin typing');
    const update=instance.createTableOperator('Update','RECORDS');update.addKeyValue('ID','A');update.setValueOf('RAW',bytes);
    bytes[0]=7;if(update.execute()!==1)throw Error('operator write');instance.commit();
  `,
    },
  ];
  document.functions.push(root);
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-binary-operator-')));
  const id = store.create({ name: 'Binary operator' }).id;
  store.saveApplication(id, 0, { formatVersion: 2, documents: [document], mappings: [] });
  store.applyApplication(id, 1, document.id);
  store.writeApplicationRecord(id, 'EDIT', 'create', {
    definitionRevision: 1,
    values: { ID: 'A', RAW: 'AP+A', KIND: 'bin', FIXED: '', VARIABLE: null, BLOBVALUE: 'AQID' },
  });
  const state = await store.startExecution(
    id,
    root.id,
    { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
    'owner',
  );
  expect(state.status, state.error).toBe('completed');
  expect(store.applicationRecord(id, 'EDIT', { ID: 'A' }).values['RECORDS.RAW']).toBe('B/+A');
});

test('Evaluator retains mutable BLOB identity and writes bytes without changing the BYTEA field', async () => {
  const document = definition(false),
    table = document.tables[0]!;
  const root = newFunction('BLOB_PROBE', table, 'XF000');
  root.table = '';
  root.scripts = [
    {
      id: 'probe',
      name: 'probe',
      event: 'execute',
      phase: '',
      attributes: {},
      text: `
    const ev=instance.createTableEvaluator('RECORDS');ev.addKeyValue('ID','A');if(!ev.next())throw Error('missing row');
    const byteField=ev.getFieldOf('RECORDS_RAW'),byteText=byteField.getValue();
    if(typeof byteText!=='string' || !byteText.startsWith('[B@') || byteField.getOldValue()!==byteText || byteField.isValueChanged())throw Error('Evaluator BYTEA toString');
    const field=ev.getFieldOf('RECORDS_BLOBVALUE'),blob=field.getValue();
    if(blob!==field.getOldValue() || field.isValueChanged() || blob.length()!==3)throw Error('Blob snapshot');
    const bytes=blob.getBytes(1,3),tail=blob.getBytes(2,2);
    if(bytes[0]!==1 || bytes[1]!==2 || bytes[2]!==3 || blob.position(tail,1)!==2 || blob.position(tail,3)!==-1 || blob.position(blob,1)!==1)throw Error('Blob bytes or search');
    bytes[0]=-2;if(blob.setBytes(2,bytes,0,1)!==1)throw Error('Blob write');
    const stream=blob.getBinaryStream();if(stream.read()!==1 || stream.read()!==254 || stream.read()!==3 || stream.read()!==-1)throw Error('Blob stream');stream.close();
    const range=blob.getBinaryStream(2,2);if(range.available()!==2 || range.read()!==254 || range.skip(1)!==1 || range.read()!==-1)throw Error('Blob range stream');range.close();
    const output=blob.setBinaryStream(3);output.write(3);output.flush();output.close();
    const op=instance.createTableOperator('Select','RECORDS');op.addKeyValue('ID','A');op.next();const copy=op.getValueOf('BLOBVALUE');
    copy.truncate(2);if(copy.length()!==2)throw Error('Blob truncate');copy.free();let freed=false;try{copy.length();}catch(e){freed=true;}if(!freed)throw Error('Blob free');
    if(field.getValue()!==blob || field.getOldValue()!==blob || field.isValueChanged())throw Error('Blob identity changed');
    if(ev.update()!==1)throw Error('Blob update');instance.commit();
  `,
    },
  ];
  document.functions.push(root);
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-blob-evaluator-')));
  const id = store.create({ name: 'Blob evaluator' }).id;
  store.saveApplication(id, 0, { formatVersion: 2, documents: [document], mappings: [] });
  store.applyApplication(id, 1, document.id);
  store.writeApplicationRecord(id, 'EDIT', 'create', {
    definitionRevision: 1,
    values: { ID: 'A', RAW: 'AP+A', KIND: 'bin', FIXED: null, VARIABLE: null, BLOBVALUE: 'AQID' },
  });
  const state = await store.startExecution(
    id,
    root.id,
    { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
    'owner',
  );
  expect(state.status, state.error).toBe('completed');
  const row = store.applicationRecord(id, 'EDIT', { ID: 'A' });
  expect(row.values).toMatchObject({ 'RECORDS.RAW': 'AP+A', 'RECORDS.BLOBVALUE': 'Af4D' });
});

for (const direction of ['text-to-binary', 'binary-to-text'] as const)
  test(`${direction} schema change never reinterprets existing data`, () => {
    const document = definition(false),
      table = document.tables[0]!;
    const field = table.fields.find((item) => item.id === 'RAW')!;
    field.type = direction === 'text-to-binary' ? 'VARCHAR' : 'BYTEA';
    field.size = 100;
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-binary-migrate-')));
    const id = store.create({ name: 'Binary migration' }).id;
    store.saveApplication(id, 0, { formatVersion: 2, documents: [document], mappings: [] });
    store.applyApplication(id, 1, document.id);
    store.writeApplicationRecord(id, 'EDIT', 'create', {
      definitionRevision: 1,
      values: { ID: 'A', RAW: 'AA==', KIND: 'bin', FIXED: null, VARIABLE: null, BLOBVALUE: null },
    });
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    try {
      const name = quoteIdentifier(physicalTable(db, document.id, table.id));
      const before = db.prepare('SELECT RAW,typeof(RAW) AS kind FROM ' + name).get();
      field.type = direction === 'text-to-binary' ? 'BYTEA' : 'VARCHAR';
      store.saveApplication(id, 1, { formatVersion: 2, documents: [document], mappings: [] });
      expect(() => store.applyApplication(id, 2, document.id)).toThrow(/バイナリ/);
      expect(db.prepare('SELECT RAW,typeof(RAW) AS kind FROM ' + name).get()).toEqual(before);
      expect(store.application(id).activeRevision).toBe(1);
    } finally {
      db.close();
    }
  });

for (const imported of [false, true])
  test(`${imported ? 'imported' : 'Web'} native binary physical bytes, NULL/empty, rollback and backup/restore`, () => {
    const document = definition(imported);
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-native-bytes-')));
    const id = store.create({ name: 'Binary' }).id;
    store.saveApplication(id, 0, { formatVersion: 2, documents: [document], mappings: [] });
    store.applyApplication(id, 1, document.id);
    const values = {
      ID: 'A',
      RAW: 'AP+A',
      KIND: 'bin',
      FIXED: '',
      VARIABLE: null,
      BLOBVALUE: 'AQID',
    };
    const created = store.writeApplicationRecord(id, 'EDIT', 'create', {
      definitionRevision: 1,
      values,
    })!;
    const file = join(store.root, id, 'data.sqlite3');
    const db = openDatabase(file);
    const physical = quoteIdentifier(physicalTable(db, document.id, 'RECORDS'));
    try {
      const snapshot = () =>
        db
          .prepare(`SELECT RAW,FIXED,VARIABLE,BLOBVALUE,typeof(RAW) AS kind FROM ${physical}`)
          .get();
      const original = snapshot();
      expect(original).toMatchObject({
        RAW: new Uint8Array([0, 255, 128]),
        FIXED: new Uint8Array(),
        VARIABLE: null,
        BLOBVALUE: new Uint8Array([1, 2, 3]),
        kind: 'blob',
      });
      expect(store.applicationRecord(id, 'EDIT', created.key).values).toMatchObject({
        'RECORDS.RAW': 'AP+A',
        'RECORDS.FIXED': '',
        'RECORDS.VARIABLE': null,
        'RECORDS.BLOBVALUE': 'AQID',
      });
      for (const invalid of ['@@@', 'YQ', 'YR==', 'AAECAwQF'])
        expect(() =>
          store.writeApplicationRecord(id, 'EDIT', 'update', {
            definitionRevision: 1,
            key: created.key,
            revision: created.revision,
            values: { VARIABLE: invalid },
          }),
        ).toThrow();
      expect(snapshot()).toEqual(original);
      const updated = store.writeApplicationRecord(id, 'EDIT', 'update', {
        definitionRevision: 1,
        key: created.key,
        revision: created.revision,
        values: { RAW: '', FIXED: null, VARIABLE: '/wA=', BLOBVALUE: null },
      })!;
      expect(updated).toBeDefined();
      expect(snapshot()).toMatchObject({
        RAW: new Uint8Array(),
        FIXED: null,
        VARIABLE: new Uint8Array([255, 0]),
        BLOBVALUE: null,
        kind: 'blob',
      });
      const backup = store.exportBackup(id);
      const target = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-native-bytes-restore-')));
      const preview = target.previewBackup(Buffer.from(JSON.stringify(backup)));
      const restored = target.confirmRestore(preview.id);
      const copy = openDatabase(join(target.root, restored.id, 'data.sqlite3'));
      try {
        expect(
          copy
            .prepare(`SELECT RAW,FIXED,VARIABLE,BLOBVALUE,typeof(RAW) AS kind FROM ${physical}`)
            .get(),
        ).toEqual(snapshot());
      } finally {
        copy.close();
      }
    } finally {
      db.close();
    }
  });

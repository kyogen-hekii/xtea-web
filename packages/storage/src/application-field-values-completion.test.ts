import { expect, test } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  newDocument,
  newTable,
  newField,
  newFunction,
  newDetail,
  type RecordValues,
} from '@xtea/model';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { RuleExecution } from './application-rule-execution';
import { bindSession, newRuntimeSession } from './application-session';

type Owner = 'XF100' | 'XF110' | 'XF200' | 'XF300' | 'XF310' | 'XF390';
function fixture(
  imported: boolean,
  owner: Owner,
  visible: boolean,
  binaryType = 'BLOB',
  physicalClob = false,
) {
  let document = newDocument('runtime', imported ? 'ImportedObjects' : 'OtherObjects', 'Values');
  const row = newTable('Rows', 'Rows');
  row.fields = [
    { ...newField('ID', 'ID'), nullable: false },
    { ...newField('RAW', 'Bytes'), type: 'BYTEA', size: 0, attributes: { ByteaTypeField: 'EXT' } },
    { ...newField('EXT', 'Extension'), size: 20 },
    {
      ...newField('VIRTUAL', 'Virtual'),
      type: 'BYTEA',
      size: 0,
      virtual: true,
      attributes: { TypeOptions: 'VIRTUAL' },
    },
    {
      ...newField('NUMBER', 'Virtual number'),
      type: 'INTEGER',
      virtual: true,
      attributes: { TypeOptions: 'VIRTUAL' },
    },
    { ...newField('BLOBVALUE', 'Blob'), type: binaryType, size: binaryType === 'BLOB' ? 0 : 10 },
    {
      ...newField('VIRTUALBINARY', 'Virtual binary'),
      type: binaryType,
      size: 0,
      virtual: true,
      attributes: { TypeOptions: 'VIRTUAL' },
    },
    {
      ...newField('VCLOB', 'Virtual Clob'),
      type: 'CLOB',
      virtual: true,
      attributes: { TypeOptions: 'VIRTUAL' },
    },
  ];
  if (physicalClob) row.fields.push({ ...newField('CLOBVALUE', 'Clob'), type: 'CLOB', size: 0 });
  row.keys = [{ type: 'PK', fields: ['ID'] }];
  const lookup = { ...structuredClone(row), id: 'Files', name: 'Files', references: [] };
  row.references = [
    {
      id: 'file',
      target: lookup.id,
      alias: 'ref',
      fields: ['ID'],
      targetFields: ['ID'],
      displayFields: physicalClob ? ['RAW', 'EXT', 'CLOBVALUE'] : ['RAW', 'EXT'],
      enforce: false,
      attributes: {},
    },
  ];
  const header = newTable('Header', 'Header');
  header.fields = [{ ...newField('ID', 'ID'), nullable: false }];
  header.keys = [{ type: 'PK', fields: ['ID'] }];
  const edit = newFunction('Seed', row, 'XF200');
  const fn = newFunction(
    'Probe',
    ['XF300', 'XF310', 'XF390'].includes(owner) ? header : row,
    owner,
  );
  const columns = row.fields.map((field) => ({
    source: 'Rows.' + field.id,
    caption: field.name,
    visible,
    options: '',
  }));
  columns.push(
    ...['RAW', 'EXT'].map((id) => ({ source: 'ref.' + id, caption: id, visible, options: '' })),
  );
  if (['XF300', 'XF310', 'XF390'].includes(owner))
    fn.details = [{ ...newDetail('detail', header, row), columns }];
  else if (owner === 'XF200') fn.fields = columns;
  else fn.columns = columns;
  document.tables = [row, lookup, header];
  document.functions = [edit, newFunction('FileSeed', lookup, 'XF200'), fn];
  if (imported) {
    const { bundle, sources } = importLegacyFiles({
      name: 'Objects',
      files: [
        {
          name: 'objects.xeaf',
          base64: Buffer.from(exportRuntimeFunctionsXml(document)).toString('base64'),
        },
      ],
    });
    document = applicationFromLegacy(
      bundle,
      Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
    ).documents[0]!;
  }
  const table = document.tables.find((t) => t.id === 'Rows')!;
  const probe = document.functions.find((f) => f.id === 'Probe')!;
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-value-completion-')));
  const id = store.create({ name: document.name }).id;
  store.saveApplication(id, 0, { formatVersion: 2, documents: [document], mappings: [] });
  store.applyApplication(id, 1, document.id);
  const db = openDatabase(join(store.root, id, 'data.sqlite3'));
  bindSession(db, newRuntimeSession(db, document, 1), document);
  const rules = new RuleExecution(db, document, probe.id);
  if (owner === 'XF110') rules.setBatchEditing(true);
  const scope: RecordValues = {
    'Rows.ID': 'A',
    'Rows.RAW': 'AQI=',
    'Rows.EXT': 'bin',
    'Rows.VIRTUAL': null,
    'Rows.NUMBER': null,
    'Rows.BLOBVALUE': null,
    'Rows.VIRTUALBINARY': null,
    'Rows.VCLOB': null,
    'ref.RAW': 'AwQ=',
    'ref.EXT': 'txt',
  };
  if (physicalClob) {
    scope['Rows.CLOBVALUE'] = ' x 日本😀 ';
    scope['ref.CLOBVALUE'] = ' reference ';
  }
  if (owner === 'XF390') rules.setReportDetailScope(scope, ['ID'], Object.keys(scope));
  const values = () =>
    Object.fromEntries(table.fields.map((field) => [field.id, scope['Rows.' + field.id] ?? null]));
  const run = (text: string) => {
    probe.scripts = [
      { id: 'assert', name: 'assert', event: 'AR', phase: '', text, attributes: {} },
    ];
    return rules.evaluate(table, probe, values(), 'AR', '', undefined, scope);
  };
  const load = () => rules.initialize(table, values(), scope, values());
  return {
    document,
    table,
    probe,
    store,
    id,
    db,
    rules,
    scope,
    run,
    load,
    close() {
      rules.close();
      db.close();
    },
  };
}

for (const imported of [false, true]) {
  for (const owner of ['XF100', 'XF110', 'XF200', 'XF300', 'XF310', 'XF390'] as const) {
    test(`${imported ? 'imported' : 'Web'} ${owner} hidden BYTEA has owner-specific old and no visible type link`, () => {
      const f = fixture(imported, owner, false);
      const column = ['XF100', 'XF300', 'XF390'].includes(owner);
      try {
        f.load();
        f.rules.setupByteaTypes(f.scope);
        f.run(
          owner === 'XF200'
            ? `
          const field=Rows_RAW, value=field.getValue();
          if(!(value instanceof Int8Array) || value[1]!==2)throw Error('hidden physical bytes');
          let cast=false;try{field.getOldValue();}catch(e){cast=true;}if(!cast)throw Error('screen old cast');
          field.setValue(null);if(field.getValue()!==null || Rows_EXT.getValue()!=='bin')throw Error('hidden screen linked unexpectedly');
        `
            : `
          const field=Rows_RAW, value=field.getValue();
          if(!value || field.getOldValue()!==value || field.isValueChanged())throw Error('hidden read snapshot');
          if(value.getTypeColumn()!==${owner === 'XF110' ? 'Rows_EXT' : 'null'})throw Error('hidden link rule');
          if(value.getInternalValue()!==null && ${column})throw Error('column must omit bytes');
          ${
            !column
              ? `value.getInternalValue()[0]=9;
          if(field.isValueChanged())throw Error('in-place hidden mutation');
          field.setOldValue(value);
          if(!field.isValueChanged() || field.getOldValue().getInternalValue()!==value)throw Error('hidden wrapper equality');`
              : `
          field.setOldValue('ignored');if(field.getOldValue()!==value || field.isValueChanged())throw Error('column old setter');`
          }
          field.setValue(null);
          ${
            column
              ? `if(field.getValue().getInternalValue()!==null || field.getOldValue()!==field.getValue() || field.isValueChanged())throw Error('column setter wraps');`
              : `
          if(field.getValue()!==null)throw Error('detail direct setter');
          let failed=false;try{field.isValueChanged();}catch(e){failed=true;}if(!failed)throw Error('null comparison');`
          }
        `,
        );
      } finally {
        f.close();
      }
    });
  }

  for (const owner of ['XF200', 'XF110', 'XF310'] as const) {
    test(`${imported ? 'imported' : 'Web'} ${owner} virtual BYTEA physical-read boundary preserves current and captures only detail old`, () => {
      const f = fixture(imported, owner, false);
      try {
        f.load();
        f.run(`
          Rows_VIRTUAL.setValue(Rows_RAW.getValue());
          Rows_NUMBER.setValue(null);
          instance.setVariant('virtual',Rows_VIRTUAL.getValue());
          instance.setVariant('virtualField',Rows_VIRTUAL);
        `);
        f.load();
        f.run(`
          const field=Rows_VIRTUAL,value=instance.getVariant('virtual');
          if(field!==instance.getVariant('virtualField') || field.getValue()!==value)throw Error('virtual current replaced');
          ${
            owner === 'XF200'
              ? `
          if(field.getOldValue()!=='' || !field.isValueChanged())throw Error('virtual screen old advanced');`
              : `
          if(field.getOldValue()!==value || field.isValueChanged())throw Error('virtual detail old was not captured');
          if(Rows_NUMBER.getValue()!=='' || Rows_NUMBER.getOldValue()!=='' || Rows_NUMBER.isValueChanged())throw Error('virtual scalar setter origin lost');`
          }
        `);
      } finally {
        f.close();
      }
    });

    test(`${imported ? 'imported' : 'Web'} ${owner} BYTEA reference clear and reread retain field identity and primary old`, () => {
      const f = fixture(imported, owner, true);
      try {
        f.load();
        f.rules.captureOld(f.scope, ['ref.RAW', 'ref.EXT']);
        f.rules.setupByteaTypes(f.scope);
        f.run(`
          instance.setVariant('referenceField',ref_RAW);
          instance.setVariant('primary',Rows_RAW.getValue());
          ${
            owner === 'XF200'
              ? `
          if(ref_RAW.getValue()[0]!==3)throw Error('reference byte read');
          let failed=false;try{ref_RAW.getOldValue();}catch(e){failed=true;}if(!failed)throw Error('reference old cast');`
              : `
          if(ref_RAW.getValue()!==ref_RAW.getOldValue() || ref_RAW.isValueChanged())throw Error('reference physical snapshot');
          // Native setup matches the first field ID, not its alias (same-ID companion collision).
          if(ref_RAW.getValue().getTypeColumn()!==Rows_EXT)throw Error('first companion field');
          ref_RAW.getValue().setType('pdf');if(Rows_EXT.getValue()!=='pdf' || ref_EXT.getValue()!=='txt')throw Error('reference companion');`
          }
        `);
        f.rules.initializeCurrentNulls(f.scope, ['ref.RAW', 'ref.EXT']);
        f.run(`
          if(ref_RAW!==instance.getVariant('referenceField') || ref_RAW.getValue()!==null)throw Error('reference clear sentinel');
          if(Rows_RAW.getValue()!==instance.getVariant('primary'))throw Error('reference clear replaced primary');
          ${owner !== 'XF200' ? `if(Rows_RAW.getOldValue()!==Rows_RAW.getValue() || Rows_RAW.isValueChanged())throw Error('primary baseline advanced');` : ''}
        `);
        f.scope['ref.RAW'] = '';
        f.scope['ref.EXT'] = 'empty';
        f.rules.captureOld(f.scope, ['ref.RAW', 'ref.EXT']);
        f.run(
          owner === 'XF200'
            ? `
          if(ref_RAW!==instance.getVariant('referenceField') || !(ref_RAW.getValue() instanceof Int8Array) || ref_RAW.getValue().length!==0 || ref_RAW.isNull())throw Error('empty reference bytes');
        `
            : `
          const field=ref_RAW,value=field.getValue();
          if(field!==instance.getVariant('referenceField') || value!==field.getOldValue() || value.getInternalValue().length!==0 || field.isValueChanged())throw Error('reference empty-byte reread');
        `,
        );
      } finally {
        f.close();
      }
    });
  }

  for (const type of ['BINARY', 'VARBINARY', 'BLOB']) {
    for (const owner of ['XF100', 'XF110', 'XF200', 'XF300', 'XF310', 'XF390'] as const) {
      test(`${imported ? 'imported' : 'Web'} ${owner} physical ${type} follows JDBC bytes versus Blob before component conversion`, () => {
        const f = fixture(imported, owner, false, type);
        try {
          f.scope['Rows.BLOBVALUE'] = null;
          f.load();
          f.run(
            `if(Rows_BLOBVALUE.getValue()!=='' || Rows_BLOBVALUE.getOldValue()!=='' || Rows_BLOBVALUE.isValueChanged())throw Error('SQL NULL binary sentinel');`,
          );
          f.scope['Rows.BLOBVALUE'] = '';
          f.load();
          f.run(
            owner === 'XF200'
              ? type === 'BLOB'
                ? `
            let failed=false;try{Rows_BLOBVALUE.getValue();}catch(e){failed=true;}if(!failed)throw Error('empty Blob cast');
          `
                : `if(Rows_BLOBVALUE.getValue()!=='' || Rows_BLOBVALUE.isValueChanged())throw Error('empty byte array component cast');`
              : `
            const field=Rows_BLOBVALUE;
            if(typeof field.getValue()!=='string' || !field.getValue().startsWith(${JSON.stringify(type === 'BLOB' ? 'xtea.NativeBlob@' : '[B@')}) || field.getOldValue()!==field.getValue() || field.isValueChanged())throw Error('empty bytes are still an object');
          `,
          );
          expect(f.scope['Rows.BLOBVALUE']).toBe('');
          f.scope['Rows.BLOBVALUE'] = 'AQI=';
          f.load();
          f.run(
            owner === 'XF200'
              ? type === 'BLOB'
                ? `
            for(const read of [()=>Rows_BLOBVALUE.getValue(),()=>Rows_BLOBVALUE.getOldValue(),()=>Rows_BLOBVALUE.isValueChanged()]) {
              let failed=false;try{read();}catch(e){failed=true;}if(!failed)throw Error('Blob String cast');
            }
          `
                : `
            if(Rows_BLOBVALUE.getValue()!=='' || Rows_BLOBVALUE.getOldValue()!=='' || Rows_BLOBVALUE.isValueChanged())throw Error('byte[] must fail component Blob cast');
          `
              : `
            const field=Rows_BLOBVALUE,value=field.getValue();
            if(typeof value!=='string' || !value.startsWith(${JSON.stringify(type === 'BLOB' ? 'xtea.NativeBlob@' : '[B@')}) || field.getOldValue()!==value || field.isValueChanged())throw Error('physical binary read text');
            instance.setVariant('priorBinaryText',value);
          `,
          );
          // An independent physical load gets a distinct native object's text,
          // but recaptures old for editable detail and stays current-as-old for columns.
          f.load();
          if (owner !== 'XF200')
            f.run(`
            const field=Rows_BLOBVALUE;
            if(field.getValue()===instance.getVariant('priorBinaryText') || field.getOldValue()!==field.getValue() || field.isValueChanged())throw Error('physical reread identity/baseline');
          `);
          expect(f.scope['Rows.BLOBVALUE']).toBe('AQI=');
          f.run(
            `Rows_VIRTUALBINARY.setValue(Rows_RAW.getValue());instance.setVariant('virtualBinary',Rows_VIRTUALBINARY.getValue());`,
          );
          f.load();
          f.run(`
            const field=Rows_VIRTUALBINARY;
            if(field.getValue()!==instance.getVariant('virtualBinary') || field.getOldValue()!==field.getValue() || field.isValueChanged())throw Error('virtual binary object/baseline');
          `);
        } finally {
          f.close();
        }
      });
    }
  }

  for (const type of ['BINARY', 'VARBINARY', 'BLOB']) {
    for (const kind of ['XF300 header', 'XF110 batch', 'XF310 header']) {
      test(`${imported ? 'imported' : 'Web'} ${kind} physical ${type} keeps raw bytes apart from component casts`, () => {
        const f = fixture(imported, kind === 'XF110 batch' ? 'XF110' : 'XF200', false, type);
        if (kind !== 'XF110 batch') f.probe.type = kind === 'XF300 header' ? 'XF300' : 'XF310';
        else f.rules.setBatchFieldScope(f.scope);
        try {
          f.scope['Rows.BLOBVALUE'] = 'AQI=';
          f.load();
          f.run(`
            const field=Rows_BLOBVALUE;
            field.setValue('before-read');
            if(field.getValue()!=='' || field.getOldValue()!=='' || field.isValueChanged())throw Error('BINARY text component ignores current setter');
            field.setOldValue('ignored');
            ${
              kind === 'XF310 header'
                ? `
              if(field.getOldValue()!=='ignored' || !field.isValueChanged())throw Error('XF310 BINARY text old setter');
              let failed=false;try{field.setOldValue(null);}catch(e){failed=true;}
              if(!failed || field.getOldValue()!=='ignored')throw Error('XF310 old setter NULL atomicity');
              field.setOldValue('');if(field.isValueChanged())throw Error('XF310 reset old');
            `
                : `if(field.getOldValue()!=='' || field.isValueChanged())throw Error('current-as-old setter must be ignored');`
            }
          `);
          expect(f.scope['Rows.BLOBVALUE']).toBe('AQI=');
          f.run(`
            Rows_VCLOB.setValue('ignored');Rows_VCLOB.setOldValue('ignored');
            if(Rows_VCLOB.getValue()!=='' || Rows_VCLOB.getOldValue()!=='' || Rows_VCLOB.isValueChanged())throw Error('CLOB component setters are no-ops');
          `);
        } finally {
          f.close();
        }
      });
    }
  }

  for (const type of ['BINARY', 'VARBINARY'])
    test(`${imported ? 'imported' : 'Web'} Evaluator ${type} retains byte-array old identity, CHECK and NULL storage`, async () => {
      const f = fixture(imported, 'XF200', false, type);
      f.close();
      for (const key of ['A', 'B']) {
        f.store.writeApplicationRecord(f.id, 'FileSeed', 'create', {
          definitionRevision: 1,
          values: { ID: key },
        });
        f.store.writeApplicationRecord(f.id, 'Seed', 'create', {
          definitionRevision: 1,
          values: { ID: key, BLOBVALUE: key === 'A' ? 'AQI=' : null },
        });
      }
      const root = newFunction('ByteEvaluator', f.table, 'XF000');
      root.table = '';
      root.scripts = [
        {
          id: 'bytes',
          name: 'bytes',
          event: 'execute',
          phase: '',
          attributes: {},
          text: `
        const ev=instance.createTableEvaluator('Rows');ev.addKeyValue('ID','A');ev.next();
        const field=ev.getFieldOf('Rows_BLOBVALUE'),old=field.getValue();
        if(!(old instanceof Int8Array) || old[0]!==1 || field.getOldValue()!==old || field.isValueChanged())throw Error('Evaluator physical byte array');
        old[0]=7;if(field.isValueChanged() || ev.update(true)!==0 || field.getOldValue()!==old)throw Error('byte mutation CHECK');
        const read=instance.createTableOperator('Select','Rows');read.addKeyValue('ID','A');read.next();const next=read.getValueOf('BLOBVALUE');
        if(next[0]!==1)throw Error('CHECK changed bytes');next[0]=8;field.setValue(next);
        if(!field.isValueChanged() || field.getOldValue()!==old || ev.update()!==1 || field.getOldValue()!==old)throw Error('byte replacement/save old');
        ev.clear();if(field.getValue()!==null || field.getOldValue()!==old)throw Error('clear advanced byte old');
        const nullable=instance.createTableEvaluator('Rows');nullable.addKeyValue('ID','B');nullable.next();const nullField=nullable.getFieldOf('Rows_BLOBVALUE');
        if(nullField.getValue()!=='' || nullField.getOldValue()!=='' || nullField.isValueChanged() || nullField.toJSON().value!==null || nullable.update()!==1)throw Error('NULL bytes sentinel/raw');
        instance.commit();
      `,
        },
      ];
      f.document.functions.push(root);
      f.store.saveApplication(f.id, 1, { formatVersion: 2, documents: [f.document], mappings: [] });
      f.store.applyApplication(f.id, 2, f.document.id);
      const state = await f.store.startExecution(
        f.id,
        root.id,
        { requestId: randomUUID(), definitionRevision: 2, parameters: {} },
        'owner',
      );
      expect(state.status, state.error).toBe('completed');
      expect(f.store.applicationRecord(f.id, 'Seed', { ID: 'A' }).values['Rows.BLOBVALUE']).toBe(
        'CAI=',
      );
      expect(
        f.store.applicationRecord(f.id, 'Seed', { ID: 'B' }).values['Rows.BLOBVALUE'],
      ).toBeNull();
    });

  for (const type of ['BINARY', 'VARBINARY', 'BLOB'])
    test(`${imported ? 'imported' : 'Web'} public result-set assignment retains ${type}, BYTEA and CLOB values without advancing old`, async () => {
      const f = fixture(imported, 'XF200', false, type, true);
      f.close();
      for (const key of ['A', 'B']) {
        f.store.writeApplicationRecord(f.id, 'FileSeed', 'create', {
          definitionRevision: 1,
          values: { ID: key },
        });
        f.store.writeApplicationRecord(f.id, 'Seed', 'create', {
          definitionRevision: 1,
          values: {
            ID: key,
            RAW: key === 'A' ? 'AQI=' : 'AwQ=',
            BLOBVALUE: key === 'A' ? 'AQI=' : 'AwQ=',
            CLOBVALUE: key === 'A' ? 'first' : 'second',
          },
        });
      }
      const root = newFunction('PublicAssignment', f.table, 'XF000');
      root.table = '';
      root.scripts = [
        {
          id: 'assign',
          name: 'assign',
          event: 'execute',
          phase: '',
          attributes: {},
          text: `
        const ev=instance.createTableEvaluator('Rows');ev.addKeyValue('ID','A');ev.next();
        const op=instance.createTableOperator('Select','Rows');op.addKeyValue('ID','B');op.next();
        for(const id of ['RAW','BLOBVALUE','CLOBVALUE']) {
          const field=ev.getFieldOf('Rows_'+id),old=field.getOldValue(),value=op.getValueOf(id);
          field.setValueOfResultSet(op);
          if(field.getOldValue()!==old || field.getValue()!==(id==='RAW'?String(value):value) || !field.isValueChanged())throw Error('public native assignment '+id);
          field.setValueOfResultSet(op);
          if(field.getOldValue()!==old || field.getValue()!==(id==='RAW'?String(value):value))throw Error('repeated native assignment identity '+id);
        }
        if(ev.update()!==1)throw Error('assigned native update');instance.commit();
      `,
        },
      ];
      f.document.functions.push(root);
      f.store.saveApplication(f.id, 1, { formatVersion: 2, documents: [f.document], mappings: [] });
      f.store.applyApplication(f.id, 2, f.document.id);
      const state = await f.store.startExecution(
        f.id,
        root.id,
        { requestId: randomUUID(), definitionRevision: 2, parameters: {} },
        'owner',
      );
      expect(state.status, state.error).toBe('completed');
      expect(f.store.applicationRecord(f.id, 'Seed', { ID: 'A' }).values).toMatchObject({
        'Rows.RAW': 'AwQ=',
        'Rows.BLOBVALUE': 'AwQ=',
        'Rows.CLOBVALUE': 'second',
      });
    });

  for (const owner of ['XF100', 'XF110', 'XF200', 'XF300', 'XF310', 'XF390'] as const)
    test(`${imported ? 'imported' : 'Web'} ${owner} physical CLOB preserves text apart from script object text and component no-ops`, () => {
      const f = fixture(imported, owner, false, 'BLOB', true);
      try {
        f.load();
        f.rules.captureOld(f.scope, ['ref.CLOBVALUE']);
        f.run(`
          instance.setVariant('clobReference',ref_CLOBVALUE);
          ${owner === 'XF200' ? "if(ref_CLOBVALUE.getValue()!=='' || ref_CLOBVALUE.getOldValue()!=='' || ref_CLOBVALUE.isValueChanged())throw Error('reference component');" : "if(!ref_CLOBVALUE.getValue().startsWith('xtea.NativeClob@') || ref_CLOBVALUE.getOldValue()!==ref_CLOBVALUE.getValue() || ref_CLOBVALUE.isValueChanged())throw Error('reference Clob read');"}
        `);
        f.scope['ref.CLOBVALUE'] = null;
        f.rules.captureOld(f.scope, ['ref.CLOBVALUE']);
        f.run(
          `if(ref_CLOBVALUE!==instance.getVariant('clobReference') || ref_CLOBVALUE.getValue()!=='' || ref_CLOBVALUE.getOldValue()!=='' || ref_CLOBVALUE.isValueChanged())throw Error('reference Clob NULL reread');`,
        );
        f.run(
          owner === 'XF200'
            ? `
          const field=Rows_CLOBVALUE;
          field.setValue('ignored');field.setOldValue('ignored');
          if(field.getValue()!=='' || field.getOldValue()!=='' || field.isValueChanged())throw Error('CLOB component is not assigned by result-set/shared setters');
        `
            : `
          const field=Rows_CLOBVALUE,value=field.getValue();
          if(typeof value!=='string' || !value.startsWith('xtea.NativeClob@') || field.getOldValue()!==value || field.isValueChanged() || field.isNull())throw Error('CLOB physical object text');
        `,
        );
        expect(f.scope['Rows.CLOBVALUE']).toBe(' x 日本😀 ');
      } finally {
        f.close();
      }
    });

  test(`${imported ? 'imported' : 'Web'} local Clob carrier retains old identity, UTF-16 text, streams and child/wait updates without changing storage on CHECK`, async () => {
    const f = fixture(imported, 'XF200', false, 'BLOB', true);
    f.close();
    for (const key of ['A', 'B', 'C']) {
      f.store.writeApplicationRecord(f.id, 'FileSeed', 'create', {
        definitionRevision: 1,
        values: { ID: key },
      });
      f.store.writeApplicationRecord(f.id, 'Seed', 'create', {
        definitionRevision: 1,
        values: { ID: key, CLOBVALUE: key === 'A' ? ' x 日本😀 ' : key === 'B' ? '' : null },
      });
    }
    const root = newFunction('ClobProbe', f.table, 'XF000');
    root.table = '';
    root.scripts = [
      {
        id: 'clob',
        name: 'clob',
        event: 'execute',
        phase: '',
        attributes: {},
        text: `
      const read=instance.createTableOperator('Select','Rows');read.setOrderBy('ID');
      if(!read.next())throw Error('Clob row');const clob=read.getValueOf('CLOBVALUE'),label=String(clob);
      if(clob.length()!==8 || clob.getSubString(1,8)!==' x 日本😀 ' || clob.getSubString(8,100)!==' ' || read.getValueOf('CLOBVALUE')!==clob)throw Error('untrimmed UTF-16 Clob');
      let invalid=false;try{clob.setString(10,'bad');}catch(e){invalid=true;}if(!invalid || clob.getSubString(1,8)!==' x 日本😀 ')throw Error('Clob invalid write atomicity');
      const sql=instance.createTableOperator("SELECT CLOBVALUE AS OBJECT, 'literal' AS CLOBVALUE FROM Rows WHERE ID='A'");
      if(!sql.next() || sql.getValueOf('OBJECT').getSubString(1,8)!==' x 日本😀 ' || sql.getValueOf('CLOBVALUE')!=='literal')throw Error('Clob SQL origin');
      const extra=sql.getValueOf('OBJECT'),out=extra.setAsciiStream(1);out.write(255);out.close();
      const asciiExtra=extra.getAsciiStream();if(asciiExtra.read()!==255)throw Error('Derby Clob ASCII unsigned byte');asciiExtra.close();
      extra.setString(1,'日');const replaced=extra.getAsciiStream();if(replaced.read()!==63)throw Error('Derby Clob ASCII replacement');replaced.close();
      if(!read.next() || read.getValueOf('CLOBVALUE').length()!==0 || !read.next() || read.getValueOf('CLOBVALUE')!=='')throw Error('NULL versus empty Clob');
      read.setCursorAt(0);if(read.getValueOf('CLOBVALUE')!==clob || String(clob)!==label)throw Error('buffered Clob identity');
      const reader=clob.getCharacterStream(4,4),chars=new Array(4).fill('');
      if(reader.read(chars)!==4 || chars.join('')!=='日本😀' || reader.read()!==-1)throw Error('Clob character stream');reader.close();
      const ascii=clob.getAsciiStream();if(ascii.read()!==32 || ascii.read()!==120)throw Error('Clob ASCII read');ascii.close();
      const writer=clob.setCharacterStream(1);writer.write('hello');writer.flush();writer.close();
      if(clob.getSubString(1,5)!=='hello' || clob.position('hello',1)!==1 || String(clob)!==label)throw Error('Clob mutable identity');
      instance.parmMap.put('CLOB',clob);instance.parmMap.put('LABEL',label);instance.callFunction('ClobChild');
      if(instance.parmMap.get('CLOB')!==clob || String(clob)!==label || clob.getSubString(1,1)!=='!')throw Error('Clob child graph');
      const ev=instance.createTableEvaluator('Rows');ev.addKeyValue('ID','A');if(!ev.next())throw Error('Evaluator Clob row');
      const nullEv=instance.createTableEvaluator('Rows');nullEv.addKeyValue('ID','C');if(!nullEv.next())throw Error('NULL Clob row');
      const nullField=nullEv.getFieldOf('Rows_CLOBVALUE');
      if(nullField.getValue()!=='' || nullField.getOldValue()!=='' || nullField.isValueChanged() || nullEv.update()!==1)throw Error('NULL Clob sentinel/persistence');
      const field=ev.getFieldOf('Rows_CLOBVALUE'),original=field.getValue();
      if(original.length()!==8 || field.getOldValue()!==original || field.isValueChanged())throw Error('Evaluator Clob old');
      original.setString(1,'changed');if(field.isValueChanged())throw Error('Clob content is not object replacement');
      field.setValue(clob);if(!field.isValueChanged() || field.getOldValue()!==original)throw Error('Clob replacement');
      if(ev.update(true)!==0 || field.getOldValue()!==original || !field.isValueChanged())throw Error('Clob CHECK old');
      const before=instance.createTableOperator('Select','Rows');before.addKeyValue('ID','A');before.next();
      if(before.getValueOf('CLOBVALUE').getSubString(1,8)!==' x 日本😀 ')throw Error('Clob CHECK persisted');
      const wait=session.getOptionDialog();wait.addOption('OK');wait.request('Clob wait');
      if(field.getValue()!==clob || field.getOldValue()!==original || String(clob)!==label || !field.isValueChanged())throw Error('Clob wait baseline');
      if(ev.update()!==1)throw Error('Clob update');instance.commit();
      const empty=instance.createTableOperator('Select','Rows');empty.addKeyValue('ID','B');empty.next();const freed=empty.getValueOf('CLOBVALUE');
      freed.free();let failed=false;try{freed.length();}catch(e){failed=true;}if(!failed)throw Error('Clob free');
    `,
      },
    ];
    const child = newFunction('ClobChild', f.table, 'XF000');
    child.table = '';
    child.scripts = [
      {
        id: 'child',
        name: 'child',
        event: 'execute',
        phase: '',
        attributes: {},
        text: `
      const clob=instance.parmMap.get('CLOB');if(String(clob)!==instance.parmMap.get('LABEL'))throw Error('child Clob type');
      const copy=instance.createTableOperator('Select','Rows');copy.addKeyValue('ID','A');copy.next();
      if(String(copy.getValueOf('CLOBVALUE'))===String(clob))throw Error('cross-VM Clob identity text collision');
      clob.setString(1,'!');clob.truncate(5);
    `,
      },
    ];
    f.document.functions.push(root, child);
    f.store.saveApplication(f.id, 1, { formatVersion: 2, documents: [f.document], mappings: [] });
    f.store.applyApplication(f.id, 2, f.document.id);
    let state = await f.store.startExecution(
      f.id,
      root.id,
      { requestId: randomUUID(), definitionRevision: 2, parameters: {} },
      'owner',
    );
    expect(state.pending?.dialog.kind, state.error).toBe('option');
    await f.store.cancelExecution(f.id, state.id, 'owner');
    expect(f.store.applicationRecord(f.id, 'Seed', { ID: 'A' }).values['Rows.CLOBVALUE']).toBe(
      ' x 日本😀 ',
    );
    state = await f.store.startExecution(
      f.id,
      root.id,
      { requestId: randomUUID(), definitionRevision: 2, parameters: {} },
      'owner',
    );
    expect(state.pending?.dialog.kind, state.error).toBe('option');
    expect(f.store.executionState(f.id, state.id, 'owner')).toEqual(state);
    state = await f.store.replyExecution(
      f.id,
      state.id,
      { stepId: state.pending!.stepId, cancel: false, values: {}, choice: 0 },
      'owner',
    );
    expect(state.status, state.error).toBe('completed');
    expect(f.store.applicationRecord(f.id, 'Seed', { ID: 'A' }).values['Rows.CLOBVALUE']).toBe(
      '!ello',
    );
    expect(f.store.applicationRecord(f.id, 'Seed', { ID: 'B' }).values['Rows.CLOBVALUE']).toBe('');
    expect(
      f.store.applicationRecord(f.id, 'Seed', { ID: 'C' }).values['Rows.CLOBVALUE'],
    ).toBeNull();
    const backup = f.store.exportBackup(f.id);
    const restoredStore = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-clob-restore-')));
    const preview = restoredStore.previewBackup(Buffer.from(JSON.stringify(backup)));
    const restored = restoredStore.confirmRestore(preview.id);
    for (const [key, value] of [
      ['A', '!ello'],
      ['B', ''],
      ['C', null],
    ] as const)
      expect(
        restoredStore.applicationRecord(restored.id, 'Seed', { ID: key }).values['Rows.CLOBVALUE'],
      ).toBe(value);
    const narrowed = structuredClone(f.document);
    narrowed.tables
      .find((table) => table.id === 'Rows')!
      .fields.find((field) => field.id === 'CLOBVALUE')!.size = 2;
    f.store.saveApplication(f.id, 2, { formatVersion: 2, documents: [narrowed], mappings: [] });
    expect(() => f.store.applyApplication(f.id, 3, narrowed.id)).toThrow();
    expect(f.store.applicationRecord(f.id, 'Seed', { ID: 'A' }).values['Rows.CLOBVALUE']).toBe(
      '!ello',
    );
  });

  test(`${imported ? 'imported' : 'Web'} local Relation adapter buffers native object identity, not Blob content text`, async () => {
    const f = fixture(imported, 'XF200', false);
    f.close();
    for (const id of ['A', 'B']) {
      f.store.writeApplicationRecord(f.id, 'FileSeed', 'create', {
        definitionRevision: 1,
        values: { ID: id, RAW: null, EXT: '', BLOBVALUE: null },
      });
      f.store.writeApplicationRecord(f.id, 'Seed', 'create', {
        definitionRevision: 1,
        values: { ID: id, RAW: 'AQI=', EXT: 'bin', BLOBVALUE: 'AQI=' },
      });
    }
    const root = newFunction('Buffered', f.table, 'XF000');
    root.table = '';
    root.scripts = [
      {
        id: 'probe',
        name: 'probe',
        event: 'execute',
        phase: '',
        attributes: {},
        text: `
      const read=instance.createTableOperator('Select','Rows');read.setOrderBy('ID');
      if(!read.next() || read.getRowCount()!==2)throw Error('buffered rows');
      const bytes=read.getValueOf('RAW'),blob=read.getValueOf('BLOBVALUE'),label=String(blob),byteLabel=String(bytes);
      if(blob!==read.getValueOf('BLOBVALUE') || bytes!==read.getValueOf('RAW'))throw Error('same row object recreated');
      if(!read.next())throw Error('second row');
      const other=read.getValueOf('BLOBVALUE');
      if(other===blob || String(other)===label)throw Error('distinct Blob identities collapsed');
      if(!read.previous() || read.getValueOf('BLOBVALUE')!==blob || String(blob)!==label)throw Error('cursor lost object');
      blob.setBytes(1,bytes);if(String(blob)!==label)throw Error('mutation changed object text');
      read.resetCursor();if(!read.next() || read.getValueOf('BLOBVALUE')!==blob)throw Error('reset cloned object');
      instance.parmMap.put('BLOB',blob);instance.parmMap.put('LABEL',label);
      instance.parmMap.put('BYTES',bytes);instance.parmMap.put('BYTE_ALIAS',bytes);instance.parmMap.put('BYTE_LABEL',byteLabel);
      instance.callFunction('BlobChild');
      if(instance.parmMap.get('BLOB')!==blob || String(blob)!==label)throw Error('child lost Blob identity text');
      if(instance.parmMap.get('BYTES')!==bytes || String(bytes)!==byteLabel || bytes[0]!==9)throw Error('parent byte object text/alias lost');
      const wait=session.getOptionDialog();wait.addOption('OK');wait.request('buffered Blob');
      if(String(blob)!==label || read.getValueOf('BLOBVALUE')!==blob)throw Error('wait lost buffered Blob');
    `,
      },
    ];
    const child = newFunction('BlobChild', f.table, 'XF000');
    child.table = '';
    child.scripts = [
      {
        id: 'probe',
        name: 'probe',
        event: 'execute',
        phase: '',
        attributes: {},
        text: `
      const blob=instance.parmMap.get('BLOB');
      if(String(blob)!==instance.parmMap.get('LABEL'))throw Error('child changed object text');
      blob.truncate(1);
      const bytes=instance.parmMap.get('BYTES');
      if(bytes!==instance.parmMap.get('BYTE_ALIAS') || String(bytes)!==instance.parmMap.get('BYTE_LABEL'))throw Error('child byte object text/alias lost');
      const other=instance.createTableOperator('Select','Rows');other.addKeyValue('ID','A');other.next();
      if(String(other.getValueOf('RAW'))===String(bytes))throw Error('new child array shares old object text');bytes[0]=9;
    `,
      },
    ];
    f.document.functions.push(root, child);
    f.store.saveApplication(f.id, 1, { formatVersion: 2, documents: [f.document], mappings: [] });
    f.store.applyApplication(f.id, 2, f.document.id);
    let state = await f.store.startExecution(
      f.id,
      root.id,
      {
        requestId: randomUUID(),
        definitionRevision: 2,
        parameters: {},
      },
      'owner',
    );
    expect(state.pending?.dialog.kind, state.error).toBe('option');
    expect(f.store.executionState(f.id, state.id, 'owner')).toEqual(state);
    state = await f.store.replyExecution(
      f.id,
      state.id,
      {
        stepId: state.pending!.stepId,
        cancel: false,
        values: {},
        choice: 0,
      },
      'owner',
    );
    expect(state.status, state.error).toBe('completed');
    expect(f.store.applicationRecord(f.id, 'Seed', { ID: 'A' }).values['Rows.BLOBVALUE']).toBe(
      'AQI=',
    );
  });
}
